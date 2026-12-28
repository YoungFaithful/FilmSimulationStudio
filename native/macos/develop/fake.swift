// A simulated camera, for the self-test and for trying the app without hardware (FSS_FAKE_CAMERA=1).
// It draws its own pictures; nothing here can reach a device.
import CoreGraphics
import Foundation
import ImageIO

final class FakeCamera: CameraLink {
    enum Fault { case code(UInt16), data(Data), emptyResponse, badResponse, macError, macErrorEmpty, silent, late(Double) }
    let schedule: (Double, @escaping () -> Void) -> Void
    var faults: [Int: Fault] = [:]                    // by command number, first command is 1
    var listings: [[UInt32]] = [[]]                   // answers to successive list queries; the last one repeats
    var deviceInfo = Data(), profile = Data(), description = Data(), picture = Data()
    var results: [(description: Data, file: Data)] = []   // one per trigger
    /// Demo: develops the current profile and calls back; until then the object list stays empty.
    var develop: ((Data, @escaping (Data) -> Void) -> Void)?
    var uploadTime = 0.01
    var failingRender: Int?                           // demo: answers "busy" to this trigger
    private var handle: UInt32 = 1, triggers = 0
    var sent: [(command: Data, out: Data)] = []
    var closes = 0, confirmsClose = true
    init(schedule: @escaping (Double, @escaping () -> Void) -> Void) { self.schedule = schedule }

    static func response(_ code: UInt16) -> Data {
        Data(littleEndian(UInt32(12)) + littleEndian(UInt16(3)) + littleEndian(code) + littleEndian(UInt32(6)))
    }

    func transmit(_ command: Data, _ outData: Data, reply: @escaping (Data, Data, String?) -> Void) {
        sent.append((command, outData))
        let c = [UInt8](command), code = UInt16(c[6]) | UInt16(c[7]) << 8
        let first = c.count >= 16 ? UInt32(c[12]) | UInt32(c[13]) << 8 : 0
        var data = Data(), response = FakeCamera.response(responseOK), error: String?, delay = 0.01
        switch Op(rawValue: code) {
        case .getDeviceInfo: data = deviceInfo
        case .getObjectHandles:
            let list = listings.count > 1 ? listings.removeFirst() : listings[0]
            data = Data(littleEndian(UInt32(list.count)) + list.flatMap { littleEndian($0) })
        case .getDevicePropValue: data = first == propUSBMode ? Data([6, 0]) : profile
        case .setDevicePropValue:
            if first == propProfile { profile = Data(outData.prefix(readLength)) }
            if first == propTrigger { response = trigger() }
        case .getObjectInfo: data = description
        case .getObject: data = picture
        case .deleteObject: if develop != nil { listings = [[]] }
        case .uploadRaf: delay = uploadTime
        default: break
        }
        switch faults[sent.count] {
        case .code(let v): response = FakeCamera.response(v); data = Data()
        case .data(let d): data = d
        case .emptyResponse: response = Data()
        case .badResponse: response = response.dropLast()
        case .macError: error = "test 1"
        case .macErrorEmpty: error = "test 1"; response = Data()
        case .silent: return
        case .late(let s): delay = s
        case nil: break
        }
        schedule(delay) { reply(data, response, error) }
    }

    private func trigger() -> Data {
        triggers += 1
        if triggers == failingRender { return FakeCamera.response(0x2019) }
        if !results.isEmpty { (description, picture) = results.removeFirst() }
        handle += 1
        let type = Field.fileType.value(profile) == 18 ? OutputType.heif : .jpeg
        develop?(profile) { [self] file in
            picture = file
            description = fakeObjectInfo(file.count, format: type.format)
            listings = [[handle]]
        }
        return FakeCamera.response(responseOK)
    }

    func closeSession(_ done: @escaping (Bool) -> Void) {
        closes += 1
        if confirmsClose { schedule(0.01) { done(true) } }
    }
}

// MARK: - What the simulated camera says

func fakeObjectInfo(_ size: Int, format: UInt16 = 0x3801, protection: UInt16 = 0) -> Data {
    var d = Data(littleEndian(UInt32(0x10000001)) + littleEndian(format))
    d += littleEndian(protection) + littleEndian(UInt32(size)) + [UInt8](repeating: 0, count: 40)
    for s in ["DSCF0006.jpg", "20261227T120000", "", ""] { d += ptpString(s) }
    return d
}

let fakeSerial = "TESTSERIAL12345"
func fakeDeviceInfo(maker: String = "FUJIFILM", model: String = "X-T5", version: String = "4.31", without: UInt16? = nil,
                    properties: [UInt32] = [propUSBMode, propTrigger, propProfile]) -> Data {
    func array(_ a: [UInt16]) -> [UInt8] { littleEndian(UInt32(a.count)) + a.flatMap { littleEndian($0) } }
    var d: [UInt8] = littleEndian(UInt16(100)) + littleEndian(UInt32(6)) + littleEndian(UInt16(100))
    d += ptpString("fujifilm.co.jp: 1.0; id " + fakeSerial.lowercased()) + [0, 0]
    d += array(Op.allCases.map(\.rawValue).sorted().filter { $0 != without }) + array([])
    d += array(properties.map { UInt16($0) }.filter { $0 != without }) + array([]) + array([])
    for s in [maker, model, version, fakeSerial] { d += ptpString(s) }
    return Data(d)
}

/// A Nostalgic Neg. photo with plausible values in all 28 cells.
let fakeCells: [Field: Int32] = [
    .shootingCondition: 2, .fileType: 7, .imageSize: 7, .quality: 2, .exposure: 0, .dynamicRange: 400, .rangePriority: 0, .film: 19,
    .grain: 5, .colourChrome: 3, .wbSource: 1, .wbMode: 0, .wbShiftRed: 2, .wbShiftBlue: -3, .kelvin: 0, .highlight: -5, .shadow: 15,
    .colour: 40, .sharpness: 10, .noiseReduction: 0x2000, .lensOptimizer: 1, .colourSpace: 1, .monoWarmCool: -1, .smoothSkin: 1,
    .chromeBlue: 2, .monoMagentaGreen: 0x004F4005, .clarity: 0, .teleconverter: 2]
/// As-shot profile; `change` replaces single values. The four header bytes before the first cell are 0.
func fakeProfile(code: String = "FF179502", length: UInt8 = 8, _ change: [Field: Int32] = [:]) -> Data {
    var d = Data([29, 0, length] + code.utf16.flatMap { littleEndian($0) })
    d.append(Data(count: readLength - d.count))
    for (f, v) in fakeCells.merging(change, uniquingKeysWith: { $1 }) { d.replaceSubrange(f.rawValue..<f.rawValue + 4, with: littleEndian(v)) }
    return d
}

private func bigEndian(_ v: Int, _ n: Int) -> [UInt8] { (0..<n).reversed().map { UInt8(truncatingIfNeeded: v >> (8 * $0)) } }

/// Exif segment with one entry chain: first directory, Exif directory, maker note with some other tags.
struct ExifParts {
    var little = true, maker = "FUJIFILM", film: Int?, saturation: Int?, filmType = 3, filmCount = 1, twice = false, makerStart = 12, link = 0x8769, note = 0x927C
    var extra: [(tag: Tag, type: Int, values: [Int])] = []
}
func makeExif(_ change: (inout ExifParts) -> Void) -> [UInt8] {
    var q = ExifParts(); change(&q)
    func n(_ v: Int, _ size: Int, _ little: Bool) -> [UInt8] { little ? bigEndian(v, size).reversed() : bigEndian(v, size) }
    func entry(_ tag: Int, _ type: Int, _ count: Int, _ value: [UInt8], _ little: Bool) -> [UInt8] {
        var e = n(tag, 2, little)
        e += n(type, 2, little)
        e += n(count, 4, little)
        e += value
        e += [UInt8](repeating: 0, count: 4 - value.count)
        return e
    }
    var entries = [entry(0x1000, 7, 4, [65, 66, 67, 68], true)]
    if let v = q.saturation { entries.append(entry(0x1003, 3, 1, n(v, 2, true), true)) }
    entries.append(entry(0x1402, 3, 1, n(0x600, 2, true), true))
    if let v = q.film { for _ in 0..<(q.twice ? 2 : 1) { entries.append(entry(0x1401, q.filmType, q.filmCount, n(v, 2, true), true)) } }
    // Further tags. Values of more than 4 bytes are stored behind the directory; colour space belongs to the Exif directory.
    var behind: [UInt8] = []
    let inMaker = q.extra.filter { $0.tag != .colourSpace }, dataStart = 12 + 2 + 12 * (entries.count + inMaker.count) + 4
    for x in inMaker {
        let width = [1: 1, 3: 2, 4: 4, 9: 4][x.type]!
        var bytes = x.values.flatMap { n($0, width, true) }
        if bytes.count > 4 { let place = dataStart + behind.count; behind += bytes; bytes = n(place, 4, true) }
        entries.append(entry(x.tag.rawValue, x.type, x.values.count, bytes, true))
    }
    var maker = Array(q.maker.utf8)
    maker += n(q.makerStart, 4, true)
    maker += n(entries.count, 2, true)
    for e in entries { maker += e }
    maker += [0, 0, 0, 0]
    maker += behind
    let l = q.little, space = q.extra.first { $0.tag == .colourSpace }
    var t: [UInt8] = l ? [0x49, 0x49] : [0x4D, 0x4D]
    t += n(42, 2, l)
    t += n(8, 4, l)
    for (tag, type, count, position) in [(q.link, 4, 1, 26), (q.note, 7, maker.count, space == nil ? 44 : 56)] {   // directories at 8 and 26
        let extra = tag == q.note ? space : nil
        t += n(extra == nil ? 1 : 2, 2, l)
        t += entry(tag, type, count, n(position, 4, l), l)
        if let extra { t += entry(extra.tag.rawValue, extra.type, 1, n(extra.values[0], 2, l), l) }
        t += n(0, 4, l)
    }
    return Array("Exif".utf8) + [0, 0] + t + maker
}

/// The tags a well-behaved camera writes for these settings, stated independently of expectedTags(). Type: 3 = two bytes, 4 and 9 = four.
func goodTags(_ text: String) -> [(tag: Tag, type: Int, values: [Int])] {
    var film: Int? = 0xA00, saturation = 0xE0, more: [(tag: Tag, type: Int, values: [Int])] = []
    for part in text.split(separator: ",") {
        let p = part.split(separator: "=").map(String.init), v = p[1], level = ["off": 0, "weak": 32, "strong": 64][v] ?? 0
        let number = Double(v) ?? 0, at = Int(number) + 4
        switch p[0] {
        case "film":
            film = Film.allCases.first { $0.name == v }?.photoTags[0]
            if v == "acros" { saturation = 0x500 }
        case "highlight": more.append((.highlightTone, 9, [Int(number * -16)]))
        case "shadow": more.append((.shadowTone, 9, [Int(number * -16)]))
        case "clarity": more.append((.clarity, 9, [Int(number * 1000)]))
        case "colour": saturation = [1248, 1216, 1024, 384, 0, 128, 256, 192, 224][at]
        case "sharpness": more.append((.sharpness, 3, [[0, 1, 2, 130, 3, 132, 4, 5, 6][at]]))
        case "nr": more.append((.noiseReduction, 3, [[736, 704, 512, 640, 0, 384, 256, 448, 480][at]]))
        case "dynamic-range": more.append((.developmentDynamicRange, 3, [Int(number)]))
        case "grain":
            more.append((.grainRoughness, 9, [v == "off" ? 0 : v.hasPrefix("weak") ? 32 : 64]))
            more.append((.grainSize, 3, [v == "off" ? 0 : v.hasSuffix("small") ? 16 : 32]))
        case "colour-chrome": more.append((.colourChrome, 9, [level]))
        case "fx-blue": more.append((.chromeBlue, 9, [level]))
        case "smooth-skin": more.append((.smoothSkin, 4, [level]))
        case "wb":
            let codes = ["auto": 0, "auto-white-priority": 1, "auto-ambience-priority": 2, "daylight": 256, "shade": 512, "incandescent": 1024, "underwater": 1536]
            more.append((.whiteBalance, 3, [codes[v] ?? 768]))
        case "kelvin": more += [(.whiteBalance, 3, [4080]), (.colourTemperature, 3, [Int(number)])]
        case "wb-shift": more.append((.wbFineTune, 9, v.split(separator: ":").map { Int($0)! * 20 }))
        case "lens-optimizer": more.append((.lensOptimizer, 4, [v == "on" ? 1 : 0]))
        case "colour-space": more.append((.colourSpace, 3, [v == "srgb" ? 1 : 65535]))
        default: break
        }
    }
    if let film { more.append((.filmMode, 3, [film])) }
    return more + [(.saturation, 3, [saturation])]
}

// MARK: - Demo camera with drawn pictures

let sampleMark = Data("FSS-SAMPLE ".utf8)

/// The as-shot values of a drawn photo. They differ, so that the rules that depend on the photo can be tried.
func demoProfile(_ seed: Int) -> Data {
    let films: [Int32] = [1, 11, 17, 19, 2, 20, 16, 12]
    var change: [Field: Int32] = [.film: films[seed % films.count], .dynamicRange: [400, 200, 100][seed % 3], .grain: 1, .colourChrome: 1, .chromeBlue: 1,
                                  .wbShiftRed: 0, .wbShiftBlue: 0, .highlight: 0, .shadow: 0, .colour: 0, .sharpness: 0, .monoWarmCool: 0, .monoMagentaGreen: 0]
    if seed == photoSeed { change[.film] = 19; change[.dynamicRange] = 400 }
    if seed % 5 == 4 { change[.rangePriority] = 1 }
    if seed % 6 == 5 { change[.clarity] = 20 }
    return fakeProfile(change)
}

/// The seed whose pictures come from the folder in FSS_FAKE_IMAGES instead of being drawn: velvia.JPG and so on by film.
/// For screenshots with a real photo; the folder is never part of the project.
let photoSeed = 100

private func scene(_ p: Data, width: Int, height: Int, seed: Int) -> CGImage {
    let film = Field.film.value(p), name = Film(rawValue: film)?.name ?? "acros"
    guard seed == photoSeed, let folder = ProcessInfo.processInfo.environment["FSS_FAKE_IMAGES"],
          let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: "\(folder)/\(name).JPG") as CFURL, nil), let photo = CGImageSourceCreateImageAtIndex(source, 0, nil),
          let c = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return drawScene(width: width, height: height, seed: seed, look: Look(p)) }
    c.interpolationQuality = .high
    c.draw(photo, in: CGRect(x: 0, y: 0, width: width, height: height))
    return c.makeImage()!
}

/// Works out the demo picture for a profile: the drawing in the profile's look, as JPEG with maker note or as HEIF.
func demoPicture(_ p: Data, seed: Int, settings: String) -> Data {
    let small = Field.imageSize.value(p) == 1, heif = Field.fileType.value(p) == 18
    let image = scene(p, width: small ? 3888 : 7728, height: small ? 2592 : 5152, seed: seed)
    let file = encode(image, type: heif ? "public.heic" : "public.jpeg", quality: heif ? 0.98 : 0.9) // a drawing compresses far better than a photo
    guard !heif else { return file }
    let exif = makeExif { $0.extra = goodTags(settings) }
    return file.prefix(2) + Data([0xFF, 0xE1] + bigEndian(exif.count + 2, 2) + exif) + file.dropFirst(2)
}

func demoCamera(raf: Data, speed: Double, settings: @escaping () -> String) -> FakeCamera {
    let camera = FakeCamera { s, f in DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: f) }
    let seed = raf.range(of: sampleMark, in: max(0, raf.count - 64)..<raf.count).flatMap { Int(String(decoding: raf[$0.upperBound...].prefix { $0 != 0 }, as: UTF8.self)) }
        ?? raf.count % 7
    camera.deviceInfo = fakeDeviceInfo()
    camera.profile = demoProfile(seed)
    camera.uploadTime = 2 * speed
    camera.develop = { profile, done in
        let start = DispatchTime.now(), text = settings()
        let time = (Field.imageSize.value(profile) == 1 ? 0.35 : 0.9) + (Field.clarity.value(profile) == 0 ? 0 : 1)
        DispatchQueue.global().async {
            let file = autoreleasepool { demoPicture(profile, seed: seed, settings: text) }
            DispatchQueue.main.asyncAfter(deadline: start + time * speed) { done(file) }
        }
    }
    return camera
}

/// A file that passes the RAF check: header, embedded drawn preview, padding. For tests and screenshots only.
func sampleRaf(seed: Int) -> Data {
    let preview = encode(scene(demoProfile(seed), width: 1920, height: 1280, seed: seed), type: "public.jpeg", quality: 0.85, seed: seed)
    var d = Data("FUJIFILMCCD-RAW 0201FF179502X-T5".utf8)
    d.append(Data(count: 84 - d.count))
    let raw = 148 + preview.count + 1000, size = max(6_000_000, raw + 1000)
    for v in [148, preview.count, 148 + preview.count, 1000, raw, size - raw] { d += bigEndian(v, 4) }
    d.append(Data(count: 148 - d.count))
    d += preview
    d.append(Data(count: size - 64 - d.count))
    d += sampleMark + Data(String(seed).utf8)
    d.append(Data(count: size - d.count))
    return d
}

private func encode(_ image: CGImage, type: String, quality: Double, seed: Int? = nil) -> Data {
    let out = NSMutableData()
    let to = CGImageDestinationCreateWithData(out, type as CFString, 1, nil)!
    var properties: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: quality]
    if let seed {
        properties[kCGImagePropertyExifDictionary] = [
            kCGImagePropertyExifDateTimeOriginal: String(format: "2026:05:10 1%d:%02d:00", seed / 6 % 10, seed * 7 % 60), kCGImagePropertyExifFNumber: 5.6,
            kCGImagePropertyExifExposureTime: 1.0 / 250, kCGImagePropertyExifISOSpeedRatings: [400], kCGImagePropertyExifFocalLength: 35,
            kCGImagePropertyExifLensModel: "XF35mmF1.4 R"] as [CFString: Any]
        properties[kCGImagePropertyTIFFDictionary] = [kCGImagePropertyTIFFMake: "FUJIFILM", kCGImagePropertyTIFFModel: "X-T5"]
    }
    CGImageDestinationAddImage(to, image, properties as CFDictionary)
    CGImageDestinationFinalize(to)
    return out as Data
}

/// A rough imitation of the settings, applied to the colours of the drawing. Only meant to make changes visible.
struct Look {
    let film: Int32, exposure, highlight, shadow, colour, red, blue, grain, detail: Double
    init(_ p: Data) {
        func v(_ f: Field) -> Double { Double(f.value(p)) }
        film = Field.film.value(p)
        exposure = pow(2, v(.exposure) / 1000 * 0.6)
        highlight = v(.highlight) / 40; shadow = v(.shadow) / 40
        let films: [Int32: Double] = [2: 1.35, 11: 0.72, 16: 0.6, 17: 0.95, 18: 0.4, 5: 0.8, 12: 0]
        colour = (films[film] ?? 1) * (film == 12 ? 0 : 1 + v(.colour) / 100)
        let modes: [Int32: Double] = [6: -0.25, 0x8006: 0.2, 4: 0.05], mode = Field.wbMode.value(p)
        let kelvin = mode == 0x8007 ? (v(.kelvin) - 5500) / 9000 : modes[mode] ?? 0
        red = 1 + v(.wbShiftRed) / 45 + kelvin
        blue = 1 + v(.wbShiftBlue) / 45 - kelvin
        grain = [2: 0.10, 3: 0.18, 4: 0.13, 5: 0.24][Field.grain.value(p)] ?? 0.025
        detail = 0.5 + v(.sharpness) / 100 + v(.clarity) / 160
    }
    func color(_ r: Double, _ g: Double, _ b: Double, _ alpha: Double = 1) -> CGColor {
        var c = film == 12 ? [r, g, b] : [r * red, g, b * blue]
        let warm: [Int32: [Double]] = [17: [1.06, 0.98, 0.9], 19: [1.1, 0.98, 0.82], 11: [1, 0.98, 0.95], 18: [0.95, 0.98, 1.02]]
        for i in 0..<3 { c[i] *= exposure * (warm[film]?[i] ?? 1) }
        let grey = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]
        c = c.map { grey + ($0 - grey) * colour }.map { x in
            let y = min(max(x, 0), 1)
            return min(max(y + highlight * 0.35 * y * y * (1.1 - y) * 2 - shadow * 0.45 * y * (1 - y) * (1 - y), 0), 1)
        }
        return CGColor(srgbRed: c[0], green: c[1], blue: c[2], alpha: alpha)
    }
}

/// Hills, a house and trees; the seed varies light and layout. The same scene at any size.
private func drawScene(width: Int, height: Int, seed: Int, look: Look) -> CGImage {
    let c = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    c.scaleBy(x: Double(width) / 1500, y: Double(height) / 1000)
    var state = UInt64(seed + 1) &* 0x9E3779B97F4A7C15
    func random() -> Double { state = state &* 6364136223846793005 &+ 1442695040888963407; return Double(state >> 40) / Double(1 << 24) }
    let skies: [([Double], [Double])] = [([0.33, 0.6, 0.75], [1, 0.9, 0.68]), ([0.25, 0.45, 0.8], [0.8, 0.9, 1]), ([0.45, 0.3, 0.55], [1, 0.62, 0.42]), ([0.55, 0.65, 0.7], [0.93, 0.92, 0.88])]
    let sky = skies[seed % skies.count]
    let gradient = CGGradient(colorsSpace: nil, colors: [look.color(sky.1[0], sky.1[1], sky.1[2]), look.color(sky.0[0], sky.0[1], sky.0[2])] as CFArray, locations: [0, 1])!
    c.drawLinearGradient(gradient, start: CGPoint(x: 900, y: 400), end: CGPoint(x: 300, y: 1000), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
    let sunX = 300 + 900 * random()
    c.setFillColor(look.color(1, 0.96, 0.82))
    c.fillEllipse(in: CGRect(x: sunX, y: 700, width: 90, height: 90))
    let layers: [(base: Double, r: Double, g: Double, b: Double)] = [(520, 0.58, 0.68, 0.66), (430, 0.42, 0.57, 0.53), (330, 0.33, 0.54, 0.3), (230, 0.56, 0.64, 0.27), (70, 0.22, 0.37, 0.18)]
    var heights: [(Double) -> Double] = []
    for l in layers {
        let a = random() * 6.28, f = 0.003 + 0.003 * random(), h = 25 + 40 * random()
        let top: (Double) -> Double = { l.base + h * sin($0 * f + a) + h * 0.4 * sin($0 * f * 2.7 + a) }
        heights.append(top)
        c.setFillColor(look.color(l.r, l.g, l.b))
        c.move(to: CGPoint(x: 0, y: 0))
        for x in stride(from: 0.0, through: 1500, by: 5) { c.addLine(to: CGPoint(x: x, y: top(x))) }
        c.addLine(to: CGPoint(x: 1500, y: 0))
        c.fillPath()
        // Grass: fine strokes that only show at full size
        c.setLineWidth(0.5)
        for _ in 0..<5000 {
            let x = random() * 1500, y = random() * top(x), light = 0.8 + 0.5 * random()
            c.setStrokeColor(look.color(l.r * light, l.g * light, l.b * light, look.detail))
            c.move(to: CGPoint(x: x, y: y)); c.addLine(to: CGPoint(x: x + 3 * random() - 1.5, y: min(y + 3 + 4 * random(), top(x))))
            c.strokePath()
        }
    }
    for _ in 0..<34 {
        let x = random() * 1500, y = heights[2](x) - 30 - 150 * random(), s = 35 + 45 * random(), shade = 0.75 + 0.4 * random()
        for part in 0..<3 {
            let w = s * (0.5 - 0.11 * Double(part)), bottom = y + s * 0.42 * Double(part)
            c.setFillColor(look.color(0.15 * shade, 0.32 * shade, 0.2 * shade))
            c.move(to: CGPoint(x: x - w, y: bottom)); c.addLine(to: CGPoint(x: x + w, y: bottom)); c.addLine(to: CGPoint(x: x, y: bottom + s * 0.8))
            c.fillPath()
        }
    }
    let hx = 250 + 900 * random(), hy = 190.0
    c.setFillColor(look.color(0.96, 0.87, 0.7)); c.fill(CGRect(x: hx, y: hy, width: 120, height: 72))
    c.setFillColor(look.color(0.78, 0.25, 0.18))
    c.move(to: CGPoint(x: hx - 20, y: hy + 72)); c.addLine(to: CGPoint(x: hx + 140, y: hy + 72)); c.addLine(to: CGPoint(x: hx + 60, y: hy + 135)); c.fillPath()
    c.setStrokeColor(look.color(0.45, 0.12, 0.1, look.detail)); c.setLineWidth(0.7)
    for i in 1..<12 { let t = Double(i) / 12; c.move(to: CGPoint(x: hx - 20 + 80 * t, y: hy + 72 + 63 * t)); c.addLine(to: CGPoint(x: hx + 140 - 80 * t, y: hy + 72 + 63 * t)); c.strokePath() }
    for w in [18.0, 78] {
        c.setFillColor(look.color(0.2, 0.28, 0.36)); c.fill(CGRect(x: hx + w, y: hy + 28, width: 24, height: 26))
        c.setStrokeColor(look.color(1, 1, 1)); c.setLineWidth(1.5)
        c.stroke(CGRect(x: hx + w, y: hy + 28, width: 24, height: 26)); c.move(to: CGPoint(x: hx + w + 12, y: hy + 28)); c.addLine(to: CGPoint(x: hx + w + 12, y: hy + 54)); c.strokePath()
    }
    // Grain: a noise tile in device pixels
    let side = 256
    var noise = [UInt8](repeating: 0, count: side * side)
    for i in noise.indices { noise[i] = UInt8(255 * random()) }
    let tile = CGImage(width: side, height: side, bitsPerComponent: 8, bitsPerPixel: 8, bytesPerRow: side, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: [],
                       provider: CGDataProvider(data: Data(noise) as CFData)!, decode: nil, shouldInterpolate: false, intent: .defaultIntent)!
    c.setAlpha(look.grain); c.setBlendMode(.overlay)
    let step = Double(side) * 1500 / Double(width) * (look.grain > 0.12 ? 1.6 : 1)
    c.draw(tile, in: CGRect(x: 0, y: 0, width: step, height: step * 1000 / 1500 * Double(width) / Double(height)), byTiling: true)
    return c.makeImage()!
}
