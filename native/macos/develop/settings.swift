// What can be asked of the camera: the look settings with their profile cells, and the three kinds of render.
// Everything here is data; what is really sent is calculated a second time in profile.swift and compared by the guard.
import Foundation

enum OutputType: String, CaseIterable {
    case jpeg = "JPEG", heif = "HEIF"
    /// Value of the file-type cell in the conversion profile.
    var fileType: Int32 { self == .jpeg ? 7 : 18 }
    /// PTP object format of the result.
    var format: UInt16 { self == .jpeg ? 0x3801 : 0x3812 }
}

/// All 20 film codes of the conversion profile, only used to name what was read. Position 0 = code 1.
let filmNames = ["Provia", "Velvia", "Astia", "PRO Neg. Hi", "PRO Neg. Std", "Monochrome", "Monochrome + Ye", "Monochrome + R",
                 "Monochrome + G", "Sepia", "Classic Chrome", "Acros", "Acros + Ye", "Acros + R", "Acros + G", "Eterna",
                 "Classic Neg.", "Eterna Bleach Bypass", "Nostalgic Neg.", "Reala Ace"]
func filmName(_ code: Int32) -> String { (1...20).contains(code) ? filmNames[Int(code) - 1] : "undocumented" }

/// The colour films that can be requested. Value = code in the conversion profile.
enum Film: Int32, CaseIterable {
    case provia = 1, velvia = 2, astia = 3, proNegHi = 4, proNegStd = 5, classicChrome = 11
    case eterna = 16, classicNeg = 17, eternaBleachBypass = 18, nostalgicNeg = 19, realaAce = 20
    var name: String {
        switch self {
        case .provia: return "provia"
        case .velvia: return "velvia"
        case .astia: return "astia"
        case .proNegHi: return "pro-neg-hi"
        case .proNegStd: return "pro-neg-std"
        case .classicChrome: return "classic-chrome"
        case .eterna: return "eterna"
        case .classicNeg: return "classic-neg"
        case .eternaBleachBypass: return "eterna-bleach-bypass"
        case .nostalgicNeg: return "nostalgic-neg"
        case .realaAce: return "reala-ace"
        }
    }
    /// What the finished photo should carry in its maker note tag FilmMode.
    var photoTags: [Int] {
        switch self {
        case .provia: return [0x000]
        case .velvia: return [0x200, 0x400]
        case .astia: return [0x120]
        case .proNegHi: return [0x501]
        case .proNegStd: return [0x500]
        case .classicChrome: return [0x600]
        case .eterna: return [0x700]
        case .classicNeg: return [0x800]
        case .eternaBleachBypass: return [0x900]
        case .nostalgicNeg: return [0xA00]
        case .realaAce: return [0xB00]
        }
    }
}
let acrosCode: Int32 = 12, acrosPhotoTag = 0x500        // the second one in the tag Saturation

typealias CellValue = (field: Field, value: Int32)

/// The settings that can be changed.
enum EditKey: String, CaseIterable {
    case film, pushPull = "push-pull", dynamicRange = "dynamic-range", highlight, shadow, colour, sharpness, nr, clarity
    case grain, colourChrome = "colour-chrome", fxBlue = "fx-blue", smoothSkin = "smooth-skin"
    case wb, kelvin, wbShift = "wb-shift", lensOptimizer = "lens-optimizer", colourSpace = "colour-space"

    /// Every value that is accepted, spelt exactly like this, and the cell value it stands for: "NAME=NUMBER NAME=NUMBER ...".
    private var list: String {
        switch self {
        case .film: return Film.allCases.map { "\($0.name)=\($0.rawValue)" }.joined(separator: " ") + " acros=\(acrosCode)"
        case .pushPull: return "-2=-2000 -1.67=-1667 -1.33=-1333 -1=-1000 -0.67=-667 -0.33=-333 0=0 0.33=333 0.67=667 1=1000 1.33=1333 1.67=1667 2=2000 2.33=2333 2.67=2667 3=3000"
        case .dynamicRange: return "100=100 200=200 400=400"
        case .highlight, .shadow: return "-2=-20 -1.5=-15 -1=-10 -0.5=-5 0=0 0.5=5 1=10 1.5=15 2=20 2.5=25 3=30 3.5=35 4=40"
        case .colour, .sharpness: return "-4=-40 -3=-30 -2=-20 -1=-10 0=0 1=10 2=20 3=30 4=40"
        case .nr: return "-4=0x8000 -3=0x7000 -2=0x4000 -1=0x3000 0=0x2000 1=0x1000 2=0x0000 3=0x6000 4=0x5000"
        case .clarity: return "-5=-50 -4=-40 -3=-30 -2=-20 -1=-10 0=0 1=10 2=20 3=30 4=40 5=50"
        case .grain: return "off=1 weak-small=2 strong-small=3 weak-large=4 strong-large=5"
        case .colourChrome, .fxBlue, .smoothSkin: return "off=1 weak=2 strong=3"
        case .wb: return "as-shot=0 auto=2 auto-white-priority=0x8020 auto-ambience-priority=0x8021 daylight=4 shade=0x8006 incandescent=6 "
            + "fluorescent-1=0x8001 fluorescent-2=0x8002 fluorescent-3=0x8003 underwater=8"
        case .kelvin: return [2500, 2550, 2650, 2700, 2800, 2850, 2950, 3000, 3100, 3200, 3300, 3400, 3600, 3700, 3800, 4000, 4200, 4300, 4500,
                              4800, 5000, 5300, 5600, 5900, 6300, 6700, 7100, 7700, 8300, 9100, 10000].map { "\($0)=\($0)" }.joined(separator: " ")
        case .wbShift: return ""                               // two numbers, see values()
        case .lensOptimizer: return "on=1 off=2"
        case .colourSpace: return "srgb=1 adobe-rgb=2"
        }
    }
    /// The cells that one accepted value sets.
    private func cells(_ name: String, _ v: Int32) -> [CellValue] {
        switch self {
        case .film:                                
            return v == acrosCode ? [(.film, v), (.colour, 0), (.monoWarmCool, 0), (.monoMagentaGreen, 0)] : [(.film, v)]
        case .pushPull: return [(.exposure, v)]
        case .dynamicRange: return [(.dynamicRange, v)]
        case .highlight: return [(.highlight, v)]
        case .shadow: return [(.shadow, v)]
        case .colour: return [(.colour, v)]
        case .sharpness: return [(.sharpness, v)]
        case .nr: return [(.noiseReduction, v)]
        case .clarity: return [(.clarity, v)]
        case .grain: return [(.grain, v)]
        case .colourChrome: return [(.colourChrome, v)]
        case .fxBlue: return [(.chromeBlue, v)]
        case .smoothSkin: return [(.smoothSkin, v)]
        // A mode has no effect unless the source cell is 2. The Kelvin cell is used only with mode 0x8007, otherwise 0.
        case .wb: return name == "as-shot" ? [] : [(.wbSource, 2), (.wbMode, v), (.kelvin, 0)]
        case .kelvin: return [(.wbSource, 2), (.wbMode, 0x8007), (.kelvin, v)]
        case .wbShift: return []
        case .lensOptimizer: return [(.lensOptimizer, v)]
        case .colourSpace: return [(.colourSpace, v)]
        }
    }
    private func values() -> [(name: String, cells: [CellValue])] {
        if self == .wbShift {
            var all: [(name: String, cells: [CellValue])] = []
            for red in Int32(-9)...9 { for blue in Int32(-9)...9 { all.append(("\(red):\(blue)", [(.wbShiftRed, red), (.wbShiftBlue, blue)])) } }
            return all
        }
        return list.split(separator: " ").map { entry in
            let pair = entry.split(separator: "=").map(String.init)
            let number = pair[1].hasPrefix("0x") ? Int32(pair[1].dropFirst(2), radix: 16)! : Int32(pair[1])!
            return (pair[0], cells(pair[0], number))
        }
    }
    static let tables: [EditKey: [(name: String, cells: [CellValue])]] = Dictionary(uniqueKeysWithValues: allCases.map { ($0, $0.values()) })
    /// For messages.
    var allowed: String {
        self == .wbShift ? "R:B, each a whole number from -9 to 9" : EditKey.tables[self]!.map(\.name).joined(separator: ", ")
    }
}

/// "KEY=VALUE,KEY=VALUE", empty = as shot. Exists only if every rule that needs no camera is met.
struct Edit: Hashable {
    struct Item: Hashable {
        let key: EditKey, value: String
        var cells: [CellValue] { EditKey.tables[key]!.first { $0.name == value }!.cells }
        var text: String { "\(key.rawValue)=\(value)" }
    }
    let items: [Item]
    var text: String { items.map(\.text).joined(separator: ",") }
    var cells: [CellValue] { items.flatMap(\.cells) }
    func value(_ key: EditKey) -> String? { items.first { $0.key == key }?.value }

    init(_ text: String) throws {
        var items: [Item] = []
        for part in text.isEmpty ? [] : text.split(separator: ",", omittingEmptySubsequences: false) {
            let pair = part.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
            guard pair.count == 2, let key = EditKey(rawValue: pair[0]) else {
                throw Refusal(reason: "'\(printable(String(part)))' is not KEY=VALUE with a known KEY: \(EditKey.allCases.map(\.rawValue).joined(separator: ", ")).")
            }
            guard EditKey.tables[key]!.contains(where: { $0.name == pair[1] }) else {
                throw Refusal(reason: "'\(printable(pair[1]))' is not a value for \(key.rawValue). Allowed: \(key.allowed).")
            }
            guard !items.contains(where: { $0.key == key }) else { throw Refusal(reason: "\(key.rawValue) is given twice in one render.") }
            items.append(Item(key: key, value: pair[1]))
        }
        self.items = items
        if value(.wb) != nil && value(.kelvin) != nil { throw Refusal(reason: "wb and kelvin exclude each other: kelvin is a white balance mode of its own.") }
        if value(.film) == "acros" && value(.colour) != nil { throw Refusal(reason: "colour does not apply to acros.") }
    }

    /// What this edit needs from the as-shot profile, beyond the conditions of every render.
    func problem(with p: Data) -> String? {
        if Field.rangePriority.value(p) != 0, let key = [EditKey.dynamicRange, .highlight, .shadow].first(where: { value($0) != nil }) {
            return "D-range priority is \(Field.rangePriority.value(p)), not 0: the camera then sets \(key.rawValue) by itself"
        }
        if let wanted = value(.dynamicRange).flatMap(Int32.init), wanted > Field.dynamicRange.value(p) {
            return "dynamic-range=\(wanted) is above the as-shot value \(Field.dynamicRange.value(p)) (reported to give a green picture)"
        }
        if value(.colour) != nil, value(.film) == nil, !isColourFilm(Field.film.value(p)) {
            return "colour does not apply to the as-shot film \(filmName(Field.film.value(p)))"
        }
        return nil
    }
}

/// One development: a kind, which fixes file type and image size, plus look settings. Nothing else can vary.
struct Render: Hashable {
    enum Kind: String, CaseIterable { case smallJpeg = "small-jpeg", fullJpeg = "full-jpeg", fullHeif = "full-heif" }
    let kind: Kind, edit: Edit
    init(_ kind: Kind, _ settings: String = "") throws { self.kind = kind; edit = try Edit(settings) }

    /// Read again by the guard's second check, so it has to say everything: "small-jpeg:highlight=1,shadow=-1"
    var text: String { "\(kind.rawValue):\(edit.text)" }
    var type: OutputType { kind == .fullHeif ? .heif : .jpeg }
    /// 1 = S 3:2, 7 = L 3:2
    var imageSize: Int32 { kind == .smallJpeg ? 1 : 7 }
    /// Every profile value this render sets.
    var values: [CellValue] { [(.fileType, type.fileType), (.imageSize, imageSize)] + edit.cells }
    /// Announced size that is accepted.
    var sizes: ClosedRange<Int> { kind == .smallJpeg ? 50_000...20_000_000 : 1_000_000...60_000_000 }
}
