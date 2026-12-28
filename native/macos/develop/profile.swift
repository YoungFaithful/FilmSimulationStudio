// The conversion profile: layout, conditions on the photo, the bytes that are written, and the read-back.
import Foundation

// Profile layout: u16 cell count, one length byte, model code in UTF-16, zeros up to the table,
// then signed 32-bit cells.
let cellCount = 29, tableStart = 0x1FD
let readLength = tableStart + 4 * cellCount               // 625
let writeLength = readLength + 4                          // 629
let profileCodes = ["FF179502", "FA179502"]
let fullSize = (width: 7728, height: 5152)
/// All 28 cells the X-T5 returns, as byte offsets. The 29th, 0x271, is only written, always 0.
enum Field: Int, CaseIterable {
    case shootingCondition = 0x201, fileType = 0x205, imageSize = 0x209, quality = 0x20D, exposure = 0x211, dynamicRange = 0x215
    case rangePriority = 0x219, film = 0x21D, grain = 0x221, colourChrome = 0x225, wbSource = 0x229, wbMode = 0x22D
    case wbShiftRed = 0x231, wbShiftBlue = 0x235, kelvin = 0x239, highlight = 0x23D, shadow = 0x241, colour = 0x245
    case sharpness = 0x249, noiseReduction = 0x24D, lensOptimizer = 0x251, colourSpace = 0x255, monoWarmCool = 0x259
    case smoothSkin = 0x25D, chromeBlue = 0x261, monoMagentaGreen = 0x265, clarity = 0x269, teleconverter = 0x26D
    func value(_ profile: Data) -> Int32 { cell(profile, (rawValue - tableStart) / 4) }

    var label: String {
        switch self {
        case .shootingCondition: return "shooting condition"
        case .fileType: return "file type"
        case .imageSize: return "image size"
        case .quality: return "quality"
        case .exposure: return "push/pull"
        case .dynamicRange: return "dynamic range"
        case .rangePriority: return "D-range priority"
        case .film: return "film simulation"
        case .grain: return "grain"
        case .colourChrome: return "colour chrome"
        case .wbSource: return "WB source"
        case .wbMode: return "WB mode"
        case .wbShiftRed: return "WB shift red"
        case .wbShiftBlue: return "WB shift blue"
        case .kelvin: return "Kelvin"
        case .highlight: return "highlight"
        case .shadow: return "shadow"
        case .colour: return "colour"
        case .sharpness: return "sharpness"
        case .noiseReduction: return "high-ISO NR"
        case .lensOptimizer: return "lens optimizer"
        case .colourSpace: return "colour space"
        case .monoWarmCool: return "mono warm/cool"
        case .smoothSkin: return "smooth skin"
        case .chromeBlue: return "colour chrome FX blue"
        case .monoMagentaGreen: return "mono magenta/green"
        case .clarity: return "clarity"
        case .teleconverter: return "teleconverter"
        }
    }
}

/// Codes 6-9 (Monochrome), 10 (Sepia) and 12-15 (Acros) are not colour films.
func isColourFilm(_ code: Int32) -> Bool { (1...5).contains(code) || code == 11 || (16...20).contains(code) }

func cell(_ profile: Data, _ i: Int) -> Int32 {
    let b = [UInt8](profile.dropFirst(tableStart + 4 * i).prefix(4))
    return Int32(bitPattern: UInt32(b[0]) | UInt32(b[1]) << 8 | UInt32(b[2]) << 16 | UInt32(b[3]) << 24)
}

/// Returns what is wrong with the form of a freshly read profile, or nil.
func shapeProblem(_ p: Data) -> String? {
    guard p.count == readLength else { return "length \(p.count), expected \(readLength)" }
    let b = [UInt8](p)
    guard b[0] == UInt8(cellCount), b[1] == 0 else { return "unexpected cell count" }
    guard b[2] == 8 || b[2] == 9 else { return "unexpected length byte" }
    guard profileCodes.contains(where: { Array(b[3..<19]) == $0.utf16.flatMap { littleEndian($0) } }) else {
        return "unknown model code"
    }
    guard b[19..<tableStart].allSatisfy({ $0 == 0 }) else { return "header padding is not zero" }
    return nil
}

/// Conditions of every development, checked once after the profile was read. Values are checked, never corrected.
func photoProblem(_ p: Data) -> String? {
    if let problem = shapeProblem(p) { return problem }
    guard cell(p, 0) == 0 else { return "the header bytes 0x1FD-0x200 are not zero" }
    guard Field.shootingCondition.value(p) == 2 else { return "shooting condition is \(Field.shootingCondition.value(p)), not 2" }
    guard (1...20).contains(Field.film.value(p)) else { return "film simulation \(Field.film.value(p)) is not a documented code" }
    guard [7, 9, 11, 18].contains(Field.fileType.value(p)) else { return "file type \(Field.fileType.value(p)) is not a documented value" }
    guard Field.imageSize.value(p) == 7 else { return "image size is \(Field.imageSize.value(p)), only 7 (L 3:2) is supported" }
    guard [100, 200, 400].contains(Field.dynamicRange.value(p)) else {
        return "dynamic range is \(Field.dynamicRange.value(p)), not 100, 200 or 400 (HDR shot or unknown)"
    }
    return nil
}

/// Conditions of one development on this photo.
func renderProblem(_ render: Render, _ p: Data) -> String? {
    if let problem = render.edit.problem(with: p) { return problem }
    // Tint values of a black-and-white photo must not reach a colour film.
    if !isColourFilm(Field.film.value(p)), Field.monoWarmCool.value(p) != 0 || Field.monoMagentaGreen.value(p) != 0,
       ![nil, "acros"].contains(render.edit.value(.film)) {
        return "a black-and-white photo with a tint cannot be changed to a colour film"
    }
    guard render.type == .heif else { return nil }
    let final = renderProfile(from: p, render)
    guard Field.clarity.value(final) == 0 else { return "clarity is \(Field.clarity.value(final)), HEIF needs 0 (a broken file is reported otherwise)" }
    guard Field.colourSpace.value(final) == 1 else { return "colour space is \(Field.colourSpace.value(final)), HEIF needs 1 (sRGB)" }
    return nil
}

/// The documented 629-byte form: same bytes, length byte 9, one zero cell appended. No setting value changes.
func hostProfile(from read: Data) -> Data {
    var d = Data(read)
    d[2] = 9
    d.append(Data(count: 4))
    return d
}

/// Always built from the as-shot bytes, never from the previous render.
func renderProfile(from read: Data, _ render: Render) -> Data {
    var d = hostProfile(from: read)
    for (field, value) in render.values {
        d.replaceSubrange(field.rawValue..<field.rawValue + 4, with: littleEndian(value))
    }
    return d
}

/// Used by the guard. Works out the cells from the settings text again, by calculation where possible,
/// without using EditKey, Edit or Field. Offset: value.
func recomputedCells(_ text: String) -> [Int: Int32]? {
    var cells: [Int: Int32] = [:]
    func put(_ at: Int, _ v: Int32?) -> Bool { guard let v, cells[at] == nil else { return false }; cells[at] = v; return true }
    /// value x factor, only on the grid `step` (counted in the result) and inside the range
    func scaled(_ s: String, _ factor: Double, _ range: ClosedRange<Int32>, _ step: Int32) -> Int32? {
        guard let d = Double(s), let v = Int32(exactly: d * factor), range.contains(v), v % step == 0 else { return nil }
        return v
    }
    let level: [String: Int32] = ["off": 1, "weak": 2, "strong": 3]
    let films: [String: Int32] = ["provia": 1, "velvia": 2, "astia": 3, "pro-neg-hi": 4, "pro-neg-std": 5, "classic-chrome": 11, "acros": 12, "eterna": 16,
                                  "classic-neg": 17, "eterna-bleach-bypass": 18, "nostalgic-neg": 19, "reala-ace": 20]
    let modes: [String: Int32] = ["auto": 2, "daylight": 4, "incandescent": 6, "underwater": 8, "fluorescent-1": 32769, "fluorescent-2": 32770,
                                  "fluorescent-3": 32771, "shade": 32774, "auto-white-priority": 32800, "auto-ambience-priority": 32801]
    for part in text.isEmpty ? [] : text.components(separatedBy: ",") {
        let pair = part.components(separatedBy: "=")
        guard pair.count == 2 else { return nil }
        let v = pair[1]
        let ok: Bool
        switch pair[0] {
        case "film":
            ok = put(0x21D, films[v]) && (v != "acros" || (put(0x245, 0) && put(0x259, 0) && put(0x265, 0)))
        case "push-pull":                          // to the nearest third of an EV
            let thirds = Double(v).map { ($0 * 3).rounded() } ?? 99
            ok = (-6...9).contains(thirds) && abs(Double(v)! - thirds / 3) < 0.004 && put(0x211, Int32((thirds * 1000 / 3).rounded()))
        case "dynamic-range": ok = ["100", "200", "400"].contains(v) && put(0x215, Int32(v))
        case "highlight": ok = put(0x23D, scaled(v, 10, -20...40, 5))
        case "shadow": ok = put(0x241, scaled(v, 10, -20...40, 5))
        case "colour": ok = put(0x245, scaled(v, 10, -40...40, 10))
        case "sharpness": ok = put(0x249, scaled(v, 10, -40...40, 10))
        case "clarity": ok = put(0x269, scaled(v, 10, -50...50, 10))
        case "nr":                                 // thousands (hex) for -4 to +4
            ok = put(0x24D, scaled(v, 1, -4...4, 1).map { [8, 7, 4, 3, 2, 1, 0, 6, 5][Int($0) + 4] * 4096 })
        case "grain": ok = put(0x221, ["off", "weak-small", "strong-small", "weak-large", "strong-large"].firstIndex(of: v).map { Int32($0) + 1 })
        case "colour-chrome": ok = put(0x225, level[v])
        case "fx-blue": ok = put(0x261, level[v])
        case "smooth-skin": ok = put(0x25D, level[v])
        case "wb": ok = v == "as-shot" || (put(0x229, 2) && put(0x22D, modes[v]) && put(0x239, 0))
        case "kelvin":
            let listed = "2500 2550 2650 2700 2800 2850 2950 3000 3100 3200 3300 3400 3600 3700 3800 4000 4200 4300 4500 4800 5000 5300 5600 5900 6300 6700 7100 7700 8300 9100 10000"
            ok = listed.components(separatedBy: " ").contains(v) && put(0x229, 2) && put(0x22D, 32775) && put(0x239, Int32(v))
        case "wb-shift":
            let two = v.components(separatedBy: ":")
            ok = two.count == 2 && put(0x231, scaled(two[0], 1, -9...9, 1)) && put(0x235, scaled(two[1], 1, -9...9, 1))
        case "lens-optimizer": ok = put(0x251, ["on": 1, "off": 2][v])
        case "colour-space": ok = put(0x255, ["srgb": 1, "adobe-rgb": 2][v])
        default: ok = false
        }
        guard ok else { return nil }
    }
    return cells
}

/// Used by the guard. Compares with the unchanged form and with literal numbers, without using Film, Kind or renderProfile().
func renderChangeProblem(_ d: Data, read: Data, _ render: Render) -> String? {
    let new = [UInt8](d), old = [UInt8](hostProfile(from: read))
    guard new.count == 629, old.count == 629 else { return "wrong length" }
    // Never changed: header, shooting condition and last cell.
    guard new[..<0x205] == old[..<0x205], new[0x201...0x204] == [2, 0, 0, 0], new[0x271...0x274] == [0, 0, 0, 0] else {
        return "header, shooting condition or last cell is changed"
    }
    let parts = render.text.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
    let kinds: [String: [Int: Int32]] = ["small-jpeg": [0x205: 7, 0x209: 1], "full-jpeg": [0x205: 7, 0x209: 7], "full-heif": [0x205: 18, 0x209: 7]]
    guard parts.count == 2, let base = kinds[parts[0]], let cells = recomputedCells(parts[1]) else { return "render not understood by the second check" }
    let planned = cells.merging(base) { _, _ in -1 }        // settings must not touch file type and size. Offset: value
    for at in stride(from: 0x205, to: 0x271, by: 4) {
        let expected = planned[at].map { littleEndian($0) } ?? Array(old[at..<at + 4])
        guard Array(new[at..<at + 4]) == expected else { return "cell \(hex(UInt16(at))) is not as planned" }
    }
    // Already covered above; stated again on the bytes alone, whatever the render asks for.
    func same(_ at: Int) -> Bool { new[at..<at + 4] == old[at..<at + 4] }
    guard same(0x20D), same(0x219), same(0x26D) else { return "quality, D-range priority or teleconverter is changed" }
    guard new[0x21D] == 12 || (same(0x259) && same(0x265)) else { return "mono tint is changed on a film other than Acros" }
    func number(_ b: [UInt8]) -> Int { Int(b[0x215]) + Int(b[0x216]) << 8 }
    guard same(0x215) || (new[0x217] == 0 && new[0x218] == 0 && [100, 200, 400].contains(number(new)) && number(new) <= number(old)) else {
        return "dynamic range is above the as-shot value"
    }
    guard new[0x205] != 18 || (new[0x269...0x26C] == [0, 0, 0, 0] && new[0x255...0x258] == [1, 0, 0, 0]) else {
        return "HEIF with clarity or a colour space other than sRGB"
    }
    return nil
}

/// Compares the read-back cell by cell. The only differences accepted are the two that are documented;
/// each one used is returned as a note for the log.
func renderReadback(_ back: Data, written: Data) -> (problem: String?, notes: [String]) {
    guard back.count == readLength || back.count == writeLength else { return ("length \(back.count)", []) }
    let b = [UInt8](back), w = [UInt8](written)
    guard b[2] == 8 || b[2] == 9 else { return ("unexpected length byte", []) }
    guard (0..<Field.shootingCondition.rawValue).allSatisfy({ $0 == 2 || b[$0] == w[$0] }) else { return ("the header differs", []) }
    guard b[readLength...] == w[readLength..<b.count] else { return ("the last cell differs", []) }
    var notes: [String] = [], different: [String] = []
    for field in Field.allCases {
        let sent = field.value(written), got = field.value(back)
        if sent == got { continue }
        let text = "\(field.label) (\(hex(UInt16(field.rawValue)))): written \(sent), read \(got)"
        switch field {
        case .grain where sent == 1 && (got == 6 || got == 7):
            notes.append("\(text). Accepted: all three mean off.")
        // On colour films these cells hold no tint; reported to go to 0 when a white balance shift is set.
        case .monoWarmCool where got == 0 && tintMayReset(written), .monoMagentaGreen where got == 0 && tintMayReset(written):
            notes.append("\(text). Accepted: not a tint on a colour film, reported to be reset with a WB shift.")
        default: different.append(text)
        }
    }
    return (different.isEmpty ? nil : different.joined(separator: "; "), notes)
}

private func tintMayReset(_ written: Data) -> Bool {
    isColourFilm(Field.film.value(written)) && (Field.wbShiftRed.value(written) != 0 || Field.wbShiftBlue.value(written) != 0)
}
