// The files: reading the RAF, saving a result, and the checks of a finished JPEG or HEIF. Pictures are never decoded.
import CommonCrypto
import Foundation

struct Refusal: Error { let reason: String }

func sha256(_ d: Data) -> String {
    var digest = [UInt8](repeating: 0, count: Int(CC_SHA256_DIGEST_LENGTH))
    d.withUnsafeBytes { _ = CC_SHA256($0.baseAddress, CC_LONG(d.count), &digest) }
    return digest.map { String(format: "%02x", $0) }.joined()
}

func isUnder(_ p: String, _ root: String) -> Bool {
    let a = p.lowercased(), b = root.lowercased()
    return a == b || a.hasPrefix(b + "/")
}

/// Absolute path without "." parts. Works on the text only and refuses `volumes` before the disk is touched.
func cleanPath(_ path: String, volumes: String) throws -> String {
    guard !path.isEmpty, !path.hasSuffix("/") else { throw Refusal(reason: "a file name is required") }
    let absolute = path.hasPrefix("/") ? path : FileManager.default.currentDirectoryPath + "/" + path
    let parts = absolute.split(separator: "/").map(String.init)
    guard let name = parts.last, name != ".", !parts.contains("..") else {
        throw Refusal(reason: "'..' is not accepted in the path")
    }
    let clean = "/" + parts.filter { $0 != "." }.joined(separator: "/")
    if isUnder(clean, volumes) { throw Refusal(reason: "paths under /Volumes are refused") }
    return clean
}

/// Resolves links, then refuses anything on a disk mounted under `volumes`.
func resolved(_ path: String, volumes: String) throws -> String {
    guard let real = realpath(path, nil) else { throw Refusal(reason: "file or folder does not exist") }
    defer { free(real) }
    let p = String(cString: real)
    var fs = statfs()
    guard !isUnder(p, volumes), statfs(p, &fs) == 0 else { throw Refusal(reason: "paths under /Volumes are refused") }
    let mount = withUnsafeBytes(of: fs.f_mntonname) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    if isUnder(mount, volumes) { throw Refusal(reason: "paths under /Volumes are refused") }
    return p
}

/// New file only, readable and writable by the owner only. Flushed, then read back and compared.
func savePrivately(_ d: Data, to path: String) -> String? {
    let fd = open(path, O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
    guard fd >= 0 else { return "could not create the file (errno \(errno))" }
    defer { close(fd) }
    guard fchmod(fd, 0o600) == 0 else { return "could not set permissions (errno \(errno))" }
    let ok = d.withUnsafeBytes { buf -> Bool in
        var done = 0
        while done < buf.count {
            let n = write(fd, buf.baseAddress! + done, buf.count - done)
            if n <= 0 { return false }
            done += n
        }
        return true
    }
    guard ok, fsync(fd) == 0 else { return "could not write the file completely (errno \(errno))" }
    // Compared in pieces, so that the file is not held in memory twice.
    guard lseek(fd, 0, SEEK_SET) == 0 else { return "could not read the file back (errno \(errno))" }
    var piece = [UInt8](repeating: 0, count: 1 << 20)
    let same = d.withUnsafeBytes { buf -> Bool in
        var done = 0
        while done < buf.count {
            let n = read(fd, &piece, min(piece.count, buf.count - done))
            if n <= 0 || memcmp(piece, buf.baseAddress! + done, n) != 0 { return false }
            done += n
        }
        return read(fd, &piece, 1) == 0
    }
    return same ? nil : "the saved file does not match the download"
}

/// Exactly `count` bytes and then the end of the file, or nil.
func readAll(_ fd: Int32, count: Int) -> Data? {
    var d = Data(count: count)
    let ok = d.withUnsafeMutableBytes { buf -> Bool in
        var done = 0
        while done < count {
            let n = read(fd, buf.baseAddress! + done, count - done)
            if n <= 0 { return false }
            done += n
        }
        var extra: UInt8 = 0
        return read(fd, &extra, 1) == 0
    }
    return ok ? d : nil
}

/// Larger files are not reported to work; smaller ones are stubs.
let rafSizes = 5_000_000...90_000_000

/// Returns what is wrong with the file content, or nil.
func rafProblem(_ d: Data) -> String? {
    guard rafSizes.contains(d.count) else {
        return "size \(d.count) is outside \(rafSizes.lowerBound) to \(rafSizes.upperBound) bytes"
    }
    let h = [UInt8](d.prefix(148))
    guard h.starts(with: Array("FUJIFILMCCD-RAW ".utf8)) else { return "not a Fujifilm RAF file" }
    guard h[28..<60].prefix(while: { $0 != 0 }).elementsEqual("X-T5".utf8) else { return "not shot with an X-T5" }
    // Preview, header and raw data: position and length, big-endian. Observed on X-T5 files: the raw
    // data ends exactly at the end of the file, so a cut or extended copy is noticed.
    func number(_ at: Int) -> Int { h[at..<at + 4].reduce(0) { $0 << 8 | Int($1) } }
    let ends = [84, 92, 100].map { at -> Int? in
        let start = number(at), length = number(at + 4)
        return start >= h.count && length > 0 && start + length <= d.count ? start + length : nil
    }
    guard ends.allSatisfy({ $0 != nil }), ends[2] == d.count else { return "the file is incomplete or was altered" }
    return nil
}

/// Starts with the JPEG start marker and another marker, ends with the end marker.
func isCompleteJPEG(_ d: Data) -> Bool {
    d.count > 4 && d.prefix(3).elementsEqual([0xFF, 0xD8, 0xFF]) && d.suffix(2).elementsEqual([0xFF, 0xD9])
}

/// Pixel dimensions from the JPEG's frame header (SOF). Walks the segments from the start, so the embedded
/// thumbnail inside the EXIF segment is skipped and never read. Nil if there is no valid frame header.
func jpegSize(_ d: Data) -> (width: Int, height: Int)? {
    d.withUnsafeBytes { buf in
        let v = View(p: buf)
        do {
            guard try v.int(0, 2) == 0xFFD8 else { return nil }
            var at = 2
            while true {
                guard try v.int(at, 1) == 0xFF else { return nil }
                var marker = try v.int(at + 1, 1)
                at += 2
                while marker == 0xFF { marker = try v.int(at, 1); at += 1 }     // fill bytes
                let length = try v.int(at, 2)
                guard length >= 2, length <= buf.count - at else { return nil }
                switch marker {
                case 0xC4, 0xC8, 0xCC: break                                    // tables, not frame headers
                case 0xC0...0xCF:
                    let height = try v.int(at + 3, 2), width = try v.int(at + 5, 2), parts = try v.int(at + 7, 1)
                    guard length == 8 + 3 * parts, parts > 0, width > 0, height > 0 else { return nil }
                    return (width, height)
                case 0x00...0xBF, 0xD0...0xDA: return nil                       // picture data or end before a frame header
                default: break
                }
                at += length
            }
        } catch { return nil }
    }
}

/// The tags read from a finished JPEG, all from its maker note except the last one. PHOTO TAGS, NOT CAMERA COMMANDS:
/// some numbers happen to equal PTP operation codes, but this list is never used for sending and Op does not contain them.
enum Tag: Int, CaseIterable {
    case filmMode = 0x1401, saturation = 0x1003, sharpness = 0x1001, whiteBalance = 0x1002, colourTemperature = 0x1005, wbFineTune = 0x100A
    case noiseReduction = 0x100E, clarity = 0x100F, shadowTone = 0x1040, highlightTone = 0x1041, lensOptimizer = 0x1045
    case grainRoughness = 0x1047, grainSize = 0x104C, colourChrome = 0x1048, chromeBlue = 0x104E, smoothSkin = 0x104A
    case monoWarmCool = 0x1049, monoMagentaGreen = 0x104B, dynamicRangeSetting = 0x1402, developmentDynamicRange = 0x1403
    case colourSpace = 0xA001                                // in the Exif directory
    /// exiftool's names; 0x104A has none there.
    var label: String {
        switch self {
        case .filmMode: return "FilmMode"
        case .saturation: return "Saturation"
        case .sharpness: return "Sharpness"
        case .whiteBalance: return "WhiteBalance"
        case .colourTemperature: return "ColorTemperature"
        case .wbFineTune: return "WhiteBalanceFineTune"
        case .noiseReduction: return "NoiseReduction"
        case .clarity: return "Clarity"
        case .shadowTone: return "ShadowTone"
        case .highlightTone: return "HighlightTone"
        case .lensOptimizer: return "LensModulationOptimizer"
        case .grainRoughness: return "GrainEffectRoughness"
        case .grainSize: return "GrainEffectSize"
        case .colourChrome: return "ColorChromeEffect"
        case .chromeBlue: return "ColorChromeFXBlue"
        case .smoothSkin: return "SmoothSkin(0x104A)"
        case .monoWarmCool: return "BWAdjustment"
        case .monoMagentaGreen: return "BWMagentaGreen"
        case .dynamicRangeSetting: return "DynamicRangeSetting"
        case .developmentDynamicRange: return "DevelopmentDynamicRange"
        case .colourSpace: return "ColorSpace"
        }
    }
    /// Value types accepted: 1 = one byte, 3 = two bytes, 4 and 9 = four bytes. As found in this camera's files; the first is the usual one.
    var types: [Int] {
        switch self {
        case .wbFineTune, .clarity, .shadowTone, .highlightTone, .grainRoughness, .colourChrome, .chromeBlue: return [9]
        case .lensOptimizer, .smoothSkin: return [4]
        case .monoWarmCool, .monoMagentaGreen: return [1, 6]
        case .colourTemperature: return [3, 4]                // not seen in this camera's files yet
        default: return [3]
        }
    }
    var count: Int { self == .wbFineTune ? 2 : 1 }
    var isSigned: Bool { types[0] == 9 || self == .monoWarmCool || self == .monoMagentaGreen }
    func show(_ v: [Int]?) -> String {
        guard let v else { return "absent" }
        let inHex: Set<Tag> = [.filmMode, .saturation, .sharpness, .whiteBalance, .noiseReduction]
        return v.map { inHex.contains(self) ? hex(UInt16($0)) : String($0) }.joined(separator: "/")
    }
}

/// Missing key = tag absent. Irregular = doubled, of another type or count, or pointing outside.
struct PhotoTags {
    var values: [Tag: [Int]] = [:], irregular: Set<Tag> = []
    func text(_ t: Tag) -> String { irregular.contains(t) ? "irregular" : t.show(values[t]) }
    /// One line, numbers only.
    var summary: String { Tag.allCases.map { "\($0.label) \(text($0))" }.joined(separator: ", ") }
}

/// Finds the maker note: JPEG segment "Exif", first directory, Exif directory, maker note. Nil if that chain is irregular.
/// Reads nothing but the tags listed above.
func photoTags(_ d: Data) -> PhotoTags? {
    d.withUnsafeBytes { buf in
        do {
            let file = View(p: buf)
            guard try file.int(0, 2) == 0xFFD8 else { return nil }
            var at = 2
            while true {                                                         // segments up to the Exif one
                let marker = try file.int(at, 2), length = try file.int(at + 2, 2)
                guard (0xFFC0...0xFFFE).contains(marker), marker != 0xFFDA, length >= 2, length <= buf.count - at - 2 else { return nil }
                if marker == 0xFFE1, length >= 16, buf[at + 4..<at + 10].elementsEqual(Array("Exif".utf8) + [0, 0]) { break }
                at += 2 + length
            }
            let exif = UnsafeRawBufferPointer(rebasing: buf[at + 10..<at + 2 + (try file.int(at + 2, 2))])
            let little = exif[0] == 0x49 && exif[1] == 0x49
            guard little || (exif[0] == 0x4D && exif[1] == 0x4D) else { return nil }
            let v = View(p: exif, little: little)
            guard try v.int(2, 2) == 42 else { return nil }
            /// Position of the one entry with this tag, type and count. Nil if absent; throws if doubled or of another kind.
            func entry(_ v: View, _ directory: Int, _ tag: Int, types: [Int], count: Int?) throws -> Int? {
                var found: Int?
                for i in 0..<(try v.int(directory, 2)) {
                    let e = directory + 2 + 12 * i
                    guard try v.int(e, 2) == tag else { continue }
                    guard found == nil, types.contains(try v.int(e + 2, 2)), try v.int(e + 4, 4) == count ?? (try v.int(e + 4, 4)) else {
                        throw Refusal(reason: "irregular entry")
                    }
                    _ = try v.int(e + 8, 4)
                    found = e
                }
                return found
            }
            guard let link = try entry(v, try v.int(4, 4), 0x8769, types: [4], count: 1) else { return nil }
            let exifDirectory = try v.int(link + 8, 4)
            guard let note = try entry(v, exifDirectory, 0x927C, types: [7], count: nil) else { return nil }
            let start = try v.int(note + 8, 4), size = try v.int(note + 4, 4)
            guard start <= exif.count, size <= exif.count - start, size >= 14 else { return nil }
            // The maker note has its own byte order and its own positions, both counted from its start.
            let maker = View(p: UnsafeRawBufferPointer(rebasing: exif[start..<start + size]), little: true)
            guard maker.p[0..<8].elementsEqual("FUJIFILM".utf8) else { return nil }
            let makerDirectory = try maker.int(8, 4)
            var tags = PhotoTags()
            for tag in Tag.allCases {
                do {
                    let (view, directory) = tag == .colourSpace ? (v, exifDirectory) : (maker, makerDirectory)
                    guard let e = try entry(view, directory, tag.rawValue, types: tag.types, count: tag.count) else { continue }
                    let type = try view.int(e + 2, 2), width = type == 3 ? 2 : type == 4 || type == 9 ? 4 : 1
                    let place = width * tag.count <= 4 ? e + 8 : try view.int(e + 8, 4)
                    tags.values[tag] = try (0..<tag.count).map { i in
                        let n = try view.int(place + i * width, width)
                        return tag.isSigned && n >= 1 << (8 * width - 1) ? n - 1 << (8 * width) : n
                    }
                } catch { tags.irregular.insert(tag) }
            }
            return tags
        } catch { return nil }
    }
}

/// The two tags that name the film. Nil inside = tag absent. Nil = not readable.
struct FilmTags: Equatable { var filmMode, saturation: Int? }
func filmTags(_ d: Data) -> FilmTags? {
    guard let t = photoTags(d), t.irregular.isDisjoint(with: [.filmMode, .saturation]) else { return nil }
    return FilmTags(filmMode: t.values[.filmMode]?[0], saturation: t.values[.saturation]?[0])
}

/// Expected against found. Nil when the film stays as shot.
func filmCheck(_ d: Data, _ edit: Edit) -> (ok: Bool, text: String)? {
    func show(_ v: Int?) -> String { v.map { hex(UInt16($0)) } ?? "absent" }
    guard let name = edit.value(.film) else { return nil }
    let tags = filmTags(d)
    let found = tags.map { "FilmMode \(show($0.filmMode)), Saturation \(show($0.saturation))" } ?? "maker note not readable"
    if let f = Film.allCases.first(where: { $0.name == name }) {
        return (tags?.filmMode.map(f.photoTags.contains) ?? false,
                "expected FilmMode \(f.photoTags.map(show).joined(separator: " or ")) (\(f.name)), found \(found)")
    }
    return (tags == FilmTags(filmMode: nil, saturation: acrosPhotoTag),
            "expected FilmMode absent and Saturation \(show(acrosPhotoTag)) (acros), found \(found)")
}

/// The photo tags a setting must leave, each with the values that are accepted. Nil = no firmly documented tag, so the
/// setting is not checked. The film has its own check above.
func expectedTags(_ item: Edit.Item) -> [(tag: Tag, accepted: [[Int]])]? {
    let n = item.cells.first?.value ?? 0
    func pick(_ t: Tag, _ table: [String: Int]) -> [(tag: Tag, accepted: [[Int]])]? { table[item.value].map { [(t, [[$0]])] } }
    let level = ["off": 0, "weak": 32, "strong": 64]
    switch item.key {
    case .film, .pushPull, .smoothSkin: return nil
    case .dynamicRange: return [(.developmentDynamicRange, [[Int(n)]])]
    case .highlight: return [(.highlightTone, [[Int(n) * -8 / 5]])]       // value x -16
    case .shadow: return [(.shadowTone, [[Int(n) * -8 / 5]])]
    case .clarity: return [(.clarity, [[Int(n) * 100]])]                  // value x 1000
    case .colour: return pick(.saturation, ["-4": 0x4E0, "-3": 0x4C0, "-2": 0x400, "-1": 0x180, "0": 0, "1": 0x80, "2": 0x100, "3": 0xC0, "4": 0xE0])
    case .sharpness: return pick(.sharpness, ["-4": 0, "-3": 1, "-2": 2, "-1": 0x82, "0": 3, "1": 0x84, "2": 4, "3": 5, "4": 6])
    case .nr: return pick(.noiseReduction, ["-4": 0x2E0, "-3": 0x2C0, "-2": 0x200, "-1": 0x280, "0": 0, "1": 0x180, "2": 0x100, "3": 0x1C0, "4": 0x1E0])
    case .grain:                                                          // small grain: exiftool documents two spellings of the strength
        let strength: [String: [[Int]]] = ["off": [[0]], "weak-large": [[32]], "strong-large": [[64]], "weak-small": [[32], [16]], "strong-small": [[64], [48]]]
        return [(.grainRoughness, strength[item.value]!), (.grainSize, [[item.value == "off" ? 0 : item.value.hasSuffix("large") ? 32 : 16]])]
    case .colourChrome: return pick(.colourChrome, level)
    case .fxBlue: return pick(.chromeBlue, level)
    case .wb:                                                             // fluorescent: names differ between sources; as-shot: mode not known
        return pick(.whiteBalance, ["auto": 0, "auto-white-priority": 1, "auto-ambience-priority": 2, "daylight": 0x100, "shade": 0x200, "incandescent": 0x400, "underwater": 0x600])
    case .kelvin: return [(.whiteBalance, [[0xFF0]]), (.colourTemperature, [[Int(item.value)!]])]
    case .wbShift: return [(.wbFineTune, [item.cells.map { Int($0.value) * 20 }])]
    case .lensOptimizer: return pick(.lensOptimizer, ["on": 1, "off": 0])
    case .colourSpace: return pick(.colourSpace, ["srgb": 1, "adobe-rgb": 65535])
    }
}

/// One line per requested setting other than the film. ok nil = not checked.
func settingChecks(_ tags: PhotoTags?, _ edit: Edit) -> [(ok: Bool?, text: String)] {
    edit.items.filter { $0.key != .film }.map { item in
        guard let expected = expectedTags(item) else { return (nil, item.text) }
        guard let tags else { return (false, "\(item.text): maker note not readable") }
        let ok = expected.allSatisfy { e in !tags.irregular.contains(e.tag) && (tags.values[e.tag].map(e.accepted.contains) ?? false) }
        return (ok, "\(item.text): " + expected.map { e in
            "expected \(e.tag.label) \(e.accepted.map(e.tag.show).joined(separator: " or ")), found \(tags.text(e.tag))" }.joined(separator: "; "))
    }
}

/// Bounds-checked numbers from a file in memory, without copying it.
struct View {
    let p: UnsafeRawBufferPointer
    var little = false
    /// n bytes (0 to 8) as a number. Throws outside the file.
    func int(_ at: Int, _ n: Int) throws -> Int {
        guard at >= 0, at <= p.count, n <= p.count - at else { throw Refusal(reason: "a structure reaches beyond the file") }
        var v: UInt64 = 0
        for i in 0..<n { v = v << 8 | UInt64(p[at + (little ? n - 1 - i : i)]) }
        guard let result = Int(exactly: v) else { throw Refusal(reason: "impossible number") }
        return result
    }
}

let maxPadding = 511                    // zero bytes that fill up to a multiple of 512
let minMedia = 1_000_000                // least plausible amount of image data

struct HeifReport { var brands: [String] = [], padding = 0, problem: String? }

/// Checks the ISO BMFF structure: brands, boxes, padding, where every item lies, main image size.
/// The picture is not decoded. `size` nil = do not check the dimensions.
func inspectHeif(_ d: Data, size: (width: Int, height: Int)?, minimumMedia: Int = minMedia) -> HeifReport {
    var report = HeifReport()
    do { try d.withUnsafeBytes { try walkHeif(View(p: $0), size, minimumMedia, &report) } } catch {
        report.problem = (error as? Refusal)?.reason ?? "unknown"
    }
    return report
}

private func walkHeif(_ v: View, _ size: (width: Int, height: Int)?, _ minimumMedia: Int, _ report: inout HeifReport) throws {
    struct Box { let type: String; let body: Range<Int> }
    func require(_ ok: Bool, _ reason: String) throws { if !ok { throw Refusal(reason: reason) } }
    func box(_ at: Int, _ end: Int) throws -> Box {
        try require(end - at >= 8, "stray bytes after the last box")
        try require((at + 4..<at + 8).allSatisfy { (0x20...0x7E).contains(v.p[$0]) }, "invalid box name")
        var header = 8, length = try v.int(at, 4)
        if length == 1 {                                  // 64-bit size follows
            try require(end - at >= 16, "box header is cut off")
            header = 16
            length = try v.int(at + 8, 8)
        }
        // Size 0 would mean "to the end of the file" and could hide a truncated file.
        try require(length != 0, "box of size 0")
        try require(length >= header, "impossible box size")
        try require(length <= end - at, "a box is longer than the bytes present")
        return Box(type: String(decoding: v.p[at + 4..<at + 8], as: UTF8.self), body: at + header..<at + length)
    }
    func children(_ r: Range<Int>) throws -> [Box] {
        var out: [Box] = [], at = r.lowerBound
        while at < r.upperBound { out.append(try box(at, r.upperBound)); at = out.last!.body.upperBound }
        return out
    }
    func only(_ type: String, _ list: [Box]) throws -> Range<Int> {
        let found = list.filter { $0.type == type }
        try require(found.count == 1, "\(found.count) \(type) boxes instead of one")
        return found[0].body
    }

    // Top level
    var boxes: [Box] = [], at = 0
    while at < v.p.count {
        let left = v.p.count - at, types = Set(boxes.map(\.type))
        if left <= maxPadding, types.isSuperset(of: ["ftyp", "meta", "mdat"]), v.p[at...].allSatisfy({ $0 == 0 }) {
            report.padding = left
            break
        }
        let b = try box(at, v.p.count)
        if at == 0 {                                      // major brand, version, then compatible brands
            try require(b.type == "ftyp" && b.body.count >= 8 && b.body.count % 4 == 0 && b.body.count <= 4096, "does not start with a valid ftyp box")
            report.brands = stride(from: b.body.lowerBound, to: b.body.upperBound, by: 4).filter { $0 != b.body.lowerBound + 4 }
                .map { printable(String(decoding: v.p[$0..<$0 + 4], as: UTF8.self)) }
            try require(report.brands.contains("heic") || report.brands.contains("heix"), "neither heic nor heix brand")
        }
        boxes.append(b)
        at = b.body.upperBound
    }
    _ = try only("ftyp", boxes)
    let metaBody = try only("meta", boxes), media = boxes.filter { $0.type == "mdat" }.map(\.body)
    try require(!media.isEmpty, "mdat box is missing")
    try require(media.allSatisfy { !$0.isEmpty }, "empty mdat box")
    try require(media.reduce(0) { $0 + $1.count } >= minimumMedia, "too little image data")

    // Item locations: every piece of every item must lie in an mdat (or in the small idat box)
    try require(metaBody.count >= 4, "meta box is too short")
    let meta = try children(metaBody.lowerBound + 4..<metaBody.upperBound)
    let idat = meta.first { $0.type == "idat" }?.body
    let iloc = try only("iloc", meta)
    var at2 = iloc.lowerBound
    func take(_ n: Int) throws -> Int {
        try require(n <= iloc.upperBound - at2, "iloc box is cut off")
        defer { at2 += n }
        return try v.int(at2, n)
    }
    let version = try take(1)
    try require(version <= 2, "unknown iloc version")
    _ = try take(3)
    let a = try take(1), b = try take(1)
    let offsetSize = a >> 4, lengthSize = a & 15, baseSize = b >> 4, indexSize = version > 0 ? b & 15 : 0
    try require([offsetSize, lengthSize, baseSize, indexSize].allSatisfy { [0, 4, 8].contains($0) }, "invalid iloc field size")
    var located: Set<Int> = []
    for _ in 0..<(try take(version < 2 ? 2 : 4)) {
        let id = try take(version < 2 ? 2 : 4), method = version > 0 ? try take(2) & 15 : 0
        try require(method <= 1, "unsupported item storage")
        try require(try take(2) == 0, "item stored in another file")
        let base = try take(baseSize), pieces = try take(2)
        try require(pieces > 0, "item without data")
        for _ in 0..<pieces {
            _ = try take(indexSize)
            let offset = try take(offsetSize), length = try take(lengthSize)
            let (sum, overflow) = base.addingReportingOverflow(offset)
            let (start, overflow2) = sum.addingReportingOverflow(method == 1 ? idat?.lowerBound ?? 0 : 0)
            try require(!overflow && !overflow2 && length > 0, "item with impossible position or length 0")
            let homes = method == 1 ? [idat].compactMap { $0 } : media
            try require(homes.contains { $0.lowerBound <= start && start < $0.upperBound && length <= $0.upperBound - start },
                        "an item lies outside the image data")
        }
        try require(located.insert(id).inserted, "item listed twice")
    }

    // Main image: must exist and have the expected dimensions
    let pitm = try only("pitm", meta)
    let main = try v.int(pitm.lowerBound + 4, try v.int(pitm.lowerBound, 1) == 0 ? 2 : 4)
    try require(located.contains(main), "main image has no data")
    guard let size else { return }
    let iprp = try children(try only("iprp", meta)), properties = try children(try only("ipco", iprp))
    var found: [(Int, Int)] = []
    for ipma in iprp where ipma.type == "ipma" {
        var c = ipma.body.lowerBound
        func next(_ n: Int) throws -> Int {
            try require(n <= ipma.body.upperBound - c, "ipma box is cut off")
            defer { c += n }
            return try v.int(c, n)
        }
        let version = try next(1), wide = try next(3) & 1 == 1
        for _ in 0..<(try next(4)) {
            let id = try next(version == 0 ? 2 : 4)
            for _ in 0..<(try next(1)) {
                let index = try next(wide ? 2 : 1) & (wide ? 0x7FFF : 0x7F)
                guard id == main, index > 0 else { continue }
                try require(index <= properties.count, "unknown image property")
                let q = properties[index - 1]
                if q.type == "ispe" {
                    try require(q.body.count == 12, "invalid ispe box")
                    found.append((try v.int(q.body.lowerBound + 4, 4), try v.int(q.body.lowerBound + 8, 4)))
                }
            }
        }
    }
    try require(found.count == 1, "main image has no clear dimensions")
    try require(found[0] == (size.width, size.height) || found[0] == (size.height, size.width), "main image is not \(size.width) x \(size.height)")
}

/// Structure and pixel dimensions of a finished picture.
func checkResult(_ d: Data, _ render: Render) -> (problem: String?, width: Int, height: Int) {
    if render.type == .heif { return (inspectHeif(d, size: fullSize).problem, fullSize.width, fullSize.height) }
    guard isCompleteJPEG(d) else { return ("start or end marker missing", 0, 0) }
    guard let size = jpegSize(d) else { return ("pixel dimensions not readable", 0, 0) }
    let long = max(size.width, size.height), short = min(size.width, size.height)
    let ok = render.kind == .smallJpeg ? long < fullSize.width && short < fullSize.height : long == fullSize.width && short == fullSize.height
    return (ok ? nil : "\(size.width)x\(size.height) is not the size asked for", size.width, size.height)
}

/// What the maker note of a JPEG says against the request, as setting names. The file is good either way.
func photoWarnings(_ d: Data, _ render: Render) -> [String] {
    guard render.type == .jpeg else { return [] }
    let film = filmCheck(d, render.edit).map { [("film", $0.ok as Bool?)] } ?? []
    let others = zip(render.edit.items.filter { $0.key != .film }, settingChecks(photoTags(d), render.edit)).map { ($0.key.rawValue, $1.ok) }
    return (film + others).filter { $0.1 == false }.map(\.0)
}

/// Results are only ever written to a folder of the app on this Mac; the app copies them on. Returns the resolved path.
func checkOutputPath(_ path: String, volumes: String = "/Volumes") throws -> String {
    let clean = try cleanPath(path, volumes: volumes)
    let final = try resolved((clean as NSString).deletingLastPathComponent, volumes: volumes) + "/" + (clean as NSString).lastPathComponent
    var existing = stat()
    guard lstat(final, &existing) != 0, lstat(final + ".unverified", &existing) != 0 else { throw Refusal(reason: "the file already exists") }
    return final
}

/// Opens read-only, reads everything into memory, closes. The file may lie on a memory card, so nothing else happens to it.
func loadRaf(_ path: String) throws -> Data {
    let fd = open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
    guard fd >= 0 else { throw Refusal(reason: "the file cannot be opened (errno \(errno))") }
    defer { close(fd) }
    var s = stat()
    guard fstat(fd, &s) == 0, s.st_mode & S_IFMT == S_IFREG else { throw Refusal(reason: "not a regular file") }
    guard s.st_size <= Int64(rafSizes.upperBound), let d = readAll(fd, count: Int(s.st_size)) else { throw Refusal(reason: "the file could not be read completely") }
    if let problem = rafProblem(d) { throw Refusal(reason: problem) }
    return d
}
