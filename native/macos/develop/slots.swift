// The custom settings C1 to C7: which fields a slot has, which values may be written, which fields depend on others, in
// which order they are written, and what has been tried on a real camera. The gate, the session, the fake camera and
// the self-test all use this one table. No device access.
import Foundation

let slotNumbers: ClosedRange<UInt16> = 1...7

/// What may be written in normal operation. Compiled in on purpose: a line is added here only after a supervised test on a
/// real camera (scripts/slot-fieldtest.mts). The app gets this table with the event "ready" and shows exactly what it says.
///
/// Tried on one X-T5 with firmware 4.31: the slot pointer, and sharpness 0 -> +1 -> 0 on a named slot that was not selected;
/// read back, still there after switching off and on, one byte of the settings file changed.
/// On 2027-01-01, same camera: every other field but clarity, and the name, one value each on a named slot, read back, seen
/// in the camera menu by the owner, still there after switching off and on, then put back; white balance and colour
/// temperature on the slot the camera was on. Clarity +1 (0x000A) was refused by the camera with 0x201C, so it stays out.
enum ProvenOnCamera {
    static let firmware = "4.31"
    static let fields: Set<SlotField> = Set(SlotField.writeOrder).subtracting([.clarity])
    static let name = true
    /// Writing to the slot the pointer was on when the session began. The camera may be shooting with that one.
    static let selectedSlot = true
}

/// Property numbers. Every field is one 16-bit number. The name (0xD18D) is text and handled apart.
/// 0xD1A5 is not a slot field but the camera's current image size, so it must not get in here.
enum SlotField: UInt32, CaseIterable {
    case imageSize = 0xD18E, quality = 0xD18F, dynamicRange = 0xD190, rangePriority = 0xD191, film = 0xD192
    case monoWarmCool = 0xD193, monoMagentaGreen = 0xD194, grain = 0xD195, colourChrome = 0xD196, chromeBlue = 0xD197
    case smoothSkin = 0xD198, whiteBalance = 0xD199, wbShiftRed = 0xD19A, wbShiftBlue = 0xD19B, kelvin = 0xD19C
    case highlight = 0xD19D, shadow = 0xD19E, colour = 0xD19F, sharpness = 0xD1A0, noiseReduction = 0xD1A1
    case clarity = 0xD1A2, lensOptimizer = 0xD1A3, colourSpace = 0xD1A4

    /// The complete list of values that may ever be written. Reading may give others: they are kept and shown, never written.
    var writable: Set<UInt16> {
        func signed(_ from: Int, _ to: Int, _ step: Int) -> Set<UInt16> {
            Set(stride(from: from, through: to, by: step).map { UInt16(bitPattern: Int16($0)) })
        }
        switch self {
        // The owner decides about these in the camera. Never written, not in a supervised test either.
        case .imageSize, .quality, .lensOptimizer, .colourSpace: return []
        case .dynamicRange: return [100, 200, 400, 0xFFFF]                   // last: auto
        case .rangePriority: return [0, 1, 2, 0x8000]                        // off, weak, strong, auto
        case .film: return Set(1...20)
        case .monoWarmCool, .monoMagentaGreen: return signed(-180, 180, 10)
        case .grain: return Set(1...5)                                       // off also reads as 6 or 7
        case .colourChrome, .chromeBlue, .smoothSkin: return [1, 2, 3]
        // 0 (as shot) has no meaning in a slot. 0x8008...0x800A (custom) refer to a measurement stored elsewhere.
        case .whiteBalance: return [2, 4, 6, 8, 0x8001, 0x8002, 0x8003, 0x8006, wbKelvin, 0x8020, 0x8021]
        case .wbShiftRed, .wbShiftBlue: return signed(-9, 9, 1)
        case .kelvin: return Set(EditKey.tables[.kelvin]!.compactMap { UInt16($0.name) })      // the values the photo lab uses
        case .highlight, .shadow: return signed(-20, 40, 5)
        case .colour, .sharpness: return signed(-40, 40, 10)
        case .noiseReduction: return [0x8000, 0x7000, 0x4000, 0x3000, 0x2000, 0x1000, 0, 0x6000, 0x5000]
        case .clarity: return signed(-50, 50, 10)
        }
    }

    /// The camera has more than one number for "grain off".
    func isSame(_ a: UInt16, _ b: UInt16) -> Bool {
        let off: Set<UInt16> = [1, 6, 7]
        return a == b || (self == .grain && off.contains(a) && off.contains(b))
    }

    /// Order of writing, without the four that are never written. A field comes after those that decide whether it can be set, or that change it as a side effect.
    static let writeOrder: [SlotField] = [
        .film, .rangePriority, .dynamicRange, .monoWarmCool, .monoMagentaGreen, .grain, .colourChrome, .chromeBlue, .smoothSkin,
        .whiteBalance, .kelvin, .wbShiftRed, .wbShiftBlue, .highlight, .shadow, .colour, .sharpness, .noiseReduction, .clarity]
}

let wbKelvin: UInt16 = 0x8007

typealias SlotValues = [SlotField: UInt16]

/// Everything read from one slot. `name` is kept as received.
struct SlotState: Equatable {
    var name: Data, values: SlotValues
    /// The 23 fields as they came, two bytes each, in the order of their numbers.
    var bytes: Data { Data(SlotField.allCases.flatMap { littleEndian(values[$0] ?? 0) }) }
    var isComplete: Bool { slotName(name) != nil && values.count == SlotField.allCases.count }

    init(name: Data = Data(), values: SlotValues = [:]) { self.name = name; self.values = values }
    init?(name: Data, bytes: Data) {
        guard bytes.count == 2 * SlotField.allCases.count, slotName(name) != nil else { return nil }
        let b = [UInt8](bytes)
        self.init(name: name, values: Dictionary(uniqueKeysWithValues: SlotField.allCases.enumerated().map { ($1, UInt16(b[2 * $0]) | UInt16(b[2 * $0 + 1]) << 8) }))
    }
}

/// Exactly two bytes, otherwise unreadable.
func value16(_ d: Data) -> UInt16? {
    var r = Reader(d)
    return d.count == 2 ? r.int(UInt16.self) : nil
}

/// A slot name: one complete string and nothing after it, at most 25 characters and the end mark. Otherwise unreadable.
func slotName(_ d: Data) -> String? {
    var r = Reader(d)
    guard let first = d.first, first <= 26, let s = r.string(), r.atEnd else { return nil }
    return s
}

/// Names that may be written: 1 to 25 printable ASCII characters, no space at either end. That the camera takes 25 is reported by
/// others for the X-T5. Unknown: which signs beyond letters, digits and spaces it takes, and whether an empty name is possible.
func isWritableName(_ s: String) -> Bool {
    (1...25).contains(s.utf16.count) && s.unicodeScalars.allSatisfy { (0x20...0x7E).contains($0.value) } && !s.hasPrefix(" ") && !s.hasSuffix(" ")
}

/// Monochrome and ACROS with their filters. Sepia (10) cannot be tinted.
func isTintable(_ film: UInt16) -> Bool { (6...9).contains(film) || (12...15).contains(film) }

/// Why a field cannot be written while the slot has these values. Nil: possible.
/// HEIF without clarity cannot be checked: the file type is not one of the 23 fields. The camera then has to refuse clarity itself.
func slotLock(_ field: SlotField, in v: SlotValues) -> String? {
    switch field {
    case .monoWarmCool, .monoMagentaGreen: return isTintable(v[.film] ?? 0) ? nil : "only for Monochrome and ACROS"
    case .colour: return isColourFilm(Int32(v[.film] ?? 0)) ? nil : "only for colour films"
    case .dynamicRange, .highlight, .shadow: return v[.rangePriority] == 0 ? nil : "set by the D-range priority"
    case .kelvin: return v[.whiteBalance] == wbKelvin ? nil : "only with white balance Kelvin"
    default: return nil
    }
}

/// What is to become of one slot.
struct SlotChange {
    let slot: UInt16
    let before: SlotState
    let values: SlotValues          // the wanted fields; those equal to `before` are not written
    let name: String?

    var changed: [SlotField] { SlotField.allCases.filter { f in values[f].map { !f.isSame($0, before.values[f] ?? 0) } ?? false } }
    /// The intended result, with which everything is compared in the end.
    var after: SlotState {
        var s = before
        for f in changed { s.values[f] = values[f] }
        if let name { s.name = Data(ptpString(name)) }
        return s
    }
    var writesName: Bool { after.name != before.name }
    /// Fields in the order they are sent. Only what differs, with one exception: a new white balance mode brings its own stored
    /// shift, and a new Kelvin value sets the shift to 0. So after either of them both shifts are written as they should be.
    var writes: [SlotField] {
        var fields = Set(changed)
        if !fields.isDisjoint(with: [.whiteBalance, .kelvin]) { fields.formUnion([.wbShiftRed, .wbShiftBlue]) }
        return SlotField.writeOrder.filter(fields.contains)
    }

    /// Nil when everything may be written. `selected`: the slot the pointer was on when the slots were read.
    func problem(selected: UInt16, allowUnproven: Bool) -> String? {
        guard slotNumbers.contains(slot), before.isComplete else { return "no such slot" }
        if let f = changed.first(where: { $0.writable.isEmpty }) { return "\(hex32(f.rawValue)) is never written" }
        guard writesName || !writes.isEmpty else { return "nothing to write" }
        if let name, writesName, !isWritableName(name) { return "this name cannot be written" }
        let after = after.values
        for f in writes {
            guard let v = after[f], f.writable.contains(v) else { return "\(hex32(f.rawValue)) cannot be set to this value" }
            if let lock = slotLock(f, in: after) { return "\(hex32(f.rawValue)) cannot be set: \(lock)" }
        }
        if after[.whiteBalance] == wbKelvin, changed.contains(.whiteBalance), !SlotField.kelvin.writable.contains(after[.kelvin] ?? 0) {
            return "white balance Kelvin without a colour temperature"
        }
        guard !allowUnproven else { return nil }
        if slot == selected && !ProvenOnCamera.selectedSlot { return "unproven: the slot is selected in the camera" }
        if writesName && !ProvenOnCamera.name { return "unproven: name" }
        if let f = writes.first(where: { !ProvenOnCamera.fields.contains($0) }) { return "unproven: \(hex32(f.rawValue))" }
        return nil
    }
}

// The settings file, only ever downloaded. It holds the serial number and the Wi-Fi password.
let settingsFormat: UInt16 = 0x5000, settingsSize = 38780
func looksLikeSettingsFile(_ d: Data) -> Bool {
    let b = [UInt8](d)
    guard b.count == settingsSize, b.starts(with: Array("FUJIFILMX-BACKUP".utf8)) else { return false }
    return String(decoding: b[20..<52].prefix { $0 != 0 }, as: UTF8.self) == "X-T5"
}
