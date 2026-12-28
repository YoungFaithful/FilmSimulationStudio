// Packing and parsing of PTP data (PIMA 15740). No device access.
import Foundation

let responseOK: UInt16 = 0x2001

func hex(_ v: UInt16) -> String { String(format: "0x%04X", Int(v)) }
func hex32(_ v: UInt32) -> String { v > 0xFFFF ? String(format: "0x%08X", v) : String(format: "0x%04X", v) }

func meaning(_ code: UInt16) -> String {
    switch code {
    case 0x2002: return " (general error; after an upload: RAF not accepted)"
    case 0x200F: return " (access denied)"
    case 0x2019: return " (device busy: leftover result or unfinished conversion; needs a power cycle)"
    case 0x201C: return " (invalid property value)"
    default: return ""
    }
}

func hexBytes<D: Collection>(_ d: D) -> String where D.Element == UInt8 { d.map { String(format: "%02X", $0) }.joined() }
/// Nil unless it is an even number of hexadecimal digits.
func bytes(fromHex text: String) -> Data? {
    let digits = text.utf8.map { Character(UnicodeScalar($0)).hexDigitValue }
    guard digits.count % 2 == 0, !digits.contains(nil) else { return nil }
    return Data(stride(from: 0, to: digits.count, by: 2).map { UInt8(digits[$0]! * 16 + digits[$0 + 1]!) })
}

func littleEndian<T: FixedWidthInteger>(_ v: T) -> [UInt8] { withUnsafeBytes(of: v.littleEndian) { Array($0) } }

/// PTP command container: length, type 1, operation, transaction number, parameters.
func buildCommand(code: UInt16, transaction: UInt32, params: [UInt32]) -> Data {
    var d = Data(littleEndian(UInt32(12 + 4 * params.count)))
    d.append(contentsOf: littleEndian(UInt16(1)))
    d.append(contentsOf: littleEndian(code))
    d.append(contentsOf: littleEndian(transaction))
    for p in params { d.append(contentsOf: littleEndian(p)) }
    return d
}

/// PTP string: one length byte (characters including the final zero), then UTF-16. Empty = one zero byte.
func ptpString(_ s: String) -> [UInt8] {
    s.isEmpty ? [0] : [UInt8(s.utf16.count + 1)] + (Array(s.utf16) + [0]).flatMap { littleEndian($0) }
}

struct Reader {
    private let bytes: [UInt8]
    private var pos = 0
    init(_ d: Data) { bytes = [UInt8](d) }
    var atEnd: Bool { pos == bytes.count }

    mutating func int<T: FixedWidthInteger>(_: T.Type) -> T? {
        let n = MemoryLayout<T>.size
        guard bytes.count - pos >= n else { return nil }
        var v: T = 0
        for i in (0..<n).reversed() { v = (v << 8) | T(truncatingIfNeeded: bytes[pos + i]) }
        pos += n
        return v
    }
    mutating func array<T: FixedWidthInteger>(_: T.Type) -> [T]? {
        guard let n = int(UInt32.self), Int(n) <= (bytes.count - pos) / MemoryLayout<T>.size else { return nil }
        return (0..<n).compactMap { _ in int(T.self) }
    }
    mutating func string() -> String? {
        guard bytes.count - pos >= 1 else { return nil }
        let n = Int(bytes[pos]); pos += 1
        guard bytes.count - pos >= 2 * n else { return nil }
        var units: [UInt16] = []
        for _ in 0..<n { guard let v = int(UInt16.self) else { return nil }; units.append(v) }
        while units.last == 0 { units.removeLast() }
        return String(decoding: units, as: UTF16.self)
    }
}

/// The response container must be complete and its length field must be exact.
/// The transaction number is not compared: macOS is reported to renumber it.
func parseResponse(_ d: Data) -> (code: UInt16, transaction: UInt32)? {
    var r = Reader(d)
    guard let len = r.int(UInt32.self), let type = r.int(UInt16.self),
          let code = r.int(UInt16.self), let tx = r.int(UInt32.self),
          Int(len) == d.count, d.count <= 32, d.count % 4 == 0, type == 3 else { return nil }
    return (code, tx)
}

/// An empty list is the four-byte count 0. No data at all is malformed, not "empty".
func parseHandles(_ d: Data) -> [UInt32]? {
    var r = Reader(d)
    guard let list = r.array(UInt32.self), r.atEnd else { return nil }
    return list
}

func redact(_ text: String, serial: String) -> String {
    serial.isEmpty ? text : text.replacingOccurrences(of: serial, with: "[REDACTED]", options: .caseInsensitive)
}

/// Has no serial number field on purpose: the parser drops it.
struct DeviceInfo {
    let manufacturer, model, version: String
    let operations, properties: [UInt16]
}

func parseDeviceInfo(_ d: Data) -> DeviceInfo? {
    var r = Reader(d)
    guard d.count <= 65536,
          r.int(UInt16.self) != nil, r.int(UInt32.self) != nil, r.int(UInt16.self) != nil,
          r.string() != nil, r.int(UInt16.self) != nil,
          let ops = r.array(UInt16.self), r.array(UInt16.self) != nil, let props = r.array(UInt16.self),
          r.array(UInt16.self) != nil, r.array(UInt16.self) != nil,
          let maker = r.string(), let model = r.string(), let version = r.string(),
          let serial = r.string(), r.atEnd else { return nil }
    return DeviceInfo(manufacturer: redact(maker, serial: serial), model: redact(model, serial: serial),
                      version: redact(version, serial: serial), operations: ops, properties: props)
}

func printable(_ s: String) -> String {
    String(String.UnicodeScalarView(s.unicodeScalars.map { $0.value < 32 || $0.value == 127 ? "?" : $0 }))
}

/// Contains "X-T5", but not as the start of a longer name such as "X-T50".
func isXT5(_ model: String) -> Bool {
    guard let r = model.range(of: "X-T5") else { return false }
    guard r.upperBound < model.endIndex else { return true }
    let next = model[r.upperBound]
    return !(next.isLetter || next.isNumber)
}

/// The feature was proven on 4.31; for 4.32 other owners report the same behaviour.
func isKnownFirmware(_ version: String, _ known: [String] = ["4.31", "4.32"]) -> Bool {
    let parts = version.split { !($0.isNumber || $0 == ".") }.map { $0.trimmingCharacters(in: ["."]) }
    return known.contains { parts.contains($0) }
}

struct ObjectInfo { let format, protection: UInt16; let size: UInt32 }

func parseObjectInfo(_ d: Data) -> ObjectInfo? {
    var r = Reader(d)
    guard r.int(UInt32.self) != nil, let format = r.int(UInt16.self), let protection = r.int(UInt16.self),
          let size = r.int(UInt32.self), r.int(UInt16.self) != nil else { return nil }
    for _ in 0..<7 { guard r.int(UInt32.self) != nil else { return nil } }       // thumbnail, image, parent
    guard r.int(UInt16.self) != nil, r.int(UInt32.self) != nil, r.int(UInt32.self) != nil else { return nil }
    for _ in 0..<4 { guard r.string() != nil else { return nil } }               // name, dates, keywords
    return r.atEnd ? ObjectInfo(format: format, protection: protection, size: size) : nil
}

let rafFormat: UInt16 = 0xF802

/// PTP ObjectInfo with only format, size and file name filled in. 82 bytes.
func buildUploadInfo(size: UInt32) -> Data {
    var d = Data(littleEndian(UInt32(0)))                 // storage
    d.append(contentsOf: littleEndian(rafFormat))
    d.append(contentsOf: littleEndian(UInt16(0)))         // protection
    d.append(contentsOf: littleEndian(size))
    d.append(Data(count: 40))                             // thumbnail, image, parent, association, sequence: all 0
    d.append(contentsOf: ptpString("FUP_FILE.dat"))
    d.append(contentsOf: [0, 0, 0])                       // capture date, modification date, keywords: empty
    return d
}
