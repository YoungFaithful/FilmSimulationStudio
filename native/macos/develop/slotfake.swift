// The simulated camera's custom settings: seven slots, the pointer, side effects between fields, and faults. The state
// can be kept in a file, so that it survives a session like that of a real camera. Nothing here can reach a device.
import Foundation

final class FakeSlotCamera: CameraLink {
    typealias Fault = FakeCamera.Fault
    let schedule: (Double, @escaping () -> Void) -> Void
    var slots: [SlotState]
    var pointer: UInt16 = 5
    var faults: [Int: Fault] = [:]                      // by command number, first command is 1
    var usbMode: UInt16 = 6
    var deviceInfo = fakeDeviceInfo(properties: slotProperties)
    var settingsInfo = fakeObjectInfo(settingsSize, format: settingsFormat), settingsFile = fakeSettingsFile()
    /// Called before a command is carried out, with its number: somebody turns a dial, a value does not stick, ...
    var interfere: ((FakeSlotCamera, Int) -> Void)?
    /// These properties are accepted but keep their value; the answer to these is a refusal.
    var stuck: Set<UInt32> = [], refusing: [UInt32: UInt16] = [:], broken: [UInt32: Fault] = [:]
    var delay = 0.01
    /// Called after every change of a slot or of the pointer.
    var changed: ((FakeSlotCamera) -> Void)?
    private(set) var sent: [(command: Data, out: Data)] = []
    private(set) var closes = 0
    var confirmsClose = true

    init(slots: [SlotState] = fakeSlots(), schedule: @escaping (Double, @escaping () -> Void) -> Void) { self.slots = slots; self.schedule = schedule }

    func transmit(_ command: Data, _ outData: Data, reply: @escaping (Data, Data, String?) -> Void) {
        sent.append((command, outData))
        interfere?(self, sent.count)
        let c = [UInt8](command), code = UInt16(c[6]) | UInt16(c[7]) << 8
        let prop = c.count >= 16 ? UInt32(c[12]) | UInt32(c[13]) << 8 : 0
        var data = Data(), response = FakeCamera.response(responseOK), error: String?, wait = delay
        var fault = faults[sent.count]
        switch Op(rawValue: code) {
        case .getDeviceInfo: data = deviceInfo
        case .getObjectInfo: data = settingsInfo
        case .getObject: data = settingsFile
        case .getDevicePropValue: data = read(prop)
        case .setDevicePropValue:
            fault = fault ?? broken[prop] ?? refusing[prop].map { .code($0) }
            switch fault {                              // whether a write is stored although the answer is bad is not known; here it is
            case .code: break
            default: if !stuck.contains(prop), !write(prop, outData) { fault = .code(0x201C) }
            }
        default: response = FakeCamera.response(0x2005)
        }
        switch fault {
        case .code(let v): response = FakeCamera.response(v); data = Data()
        case .data(let d): data = d
        case .emptyResponse: response = Data()
        case .badResponse: response = response.dropLast()
        case .macError: error = "test 1"
        case .macErrorEmpty: error = "test 1"; response = Data()
        case .silent: return
        case .late(let s): wait = s
        case nil: break
        }
        schedule(wait) { reply(data, response, error) }
    }

    private func read(_ prop: UInt32) -> Data {
        let slot = slots[Int(pointer) - 1]
        switch prop {
        case propUSBMode: return Data(littleEndian(usbMode))
        case propPointer: return Data(littleEndian(pointer))
        case propSlotName: return slot.name
        default: return SlotField(rawValue: prop).flatMap { slot.values[$0] }.map { Data(littleEndian($0)) } ?? Data()
        }
    }

    /// Reported behaviour of the camera as far as it is known. @returns false when the camera refuses
    private func write(_ prop: UInt32, _ d: Data) -> Bool {
        defer { changed?(self) }
        if prop == propSlotName { slots[Int(pointer) - 1].name = d; return true }
        guard let v = value16(d) else { return false }
        if prop == propPointer { pointer = v; return true }
        guard let field = SlotField(rawValue: prop) else { return false }
        var values = slots[Int(pointer) - 1].values
        if slotLock(field, in: values) != nil { return false }
        values[field] = v
        if [.whiteBalance, .kelvin].contains(field) { values[.wbShiftRed] = 0; values[.wbShiftBlue] = 0 }
        slots[Int(pointer) - 1].values = values
        return true
    }

    func closeSession(_ done: @escaping (Bool) -> Void) {
        closes += 1
        if confirmsClose { schedule(0.01) { done(true) } }
    }
}

let slotProperties = [propUSBMode, propPointer, propSlotName] + SlotField.allCases.map(\.rawValue)

/// Seven invented slots. The fifth uses what a look of the app cannot hold; the last one was never named.
func fakeSlots() -> [SlotState] {
    let base: SlotValues = [
        .imageSize: 7, .quality: 4, .dynamicRange: 200, .rangePriority: 0, .film: 1, .monoWarmCool: 0, .monoMagentaGreen: 0, .grain: 1, .colourChrome: 1,
        .chromeBlue: 1, .smoothSkin: 1, .whiteBalance: 2, .wbShiftRed: 0, .wbShiftBlue: 0, .kelvin: 5000, .highlight: 0, .shadow: 0, .colour: 0, .sharpness: 0,
        .noiseReduction: 0x2000, .clarity: 0, .lensOptimizer: 1, .colourSpace: 1]
    func s(_ v: Int) -> UInt16 { UInt16(bitPattern: Int16(v)) }
    func slot(_ name: String, _ v: SlotValues) -> SlotState { SlotState(name: Data(ptpString(name)), values: base.merging(v) { $1 }) }
    return [
        slot("HARBOUR", [.film: 11, .grain: 2, .colourChrome: 3, .chromeBlue: 2, .wbShiftRed: 2, .wbShiftBlue: s(-4), .highlight: s(-10), .shadow: 5, .colour: 20, .noiseReduction: 0x8000]),
        slot("SUNDAY WALK", [.film: 17, .dynamicRange: 400, .grain: 4, .whiteBalance: 4, .highlight: s(-20), .colour: 10, .sharpness: s(-10), .clarity: s(-20)]),
        slot("QUIET B&W", [.film: 12, .grain: 5, .highlight: 15, .shadow: 20, .sharpness: 10, .clarity: 20]),
        slot("PORTRAIT SOFT", [.film: 5, .dynamicRange: 400, .smoothSkin: 2, .highlight: s(-10), .shadow: s(-15), .sharpness: s(-20)]),
        slot("NIGHT TRAM", [.film: 16, .rangePriority: 0x8000, .dynamicRange: 0xFFFF, .grain: 7, .whiteBalance: 0x8008, .wbShiftRed: s(-3), .wbShiftBlue: 5]),
        slot("WARM KELVIN", [.film: 19, .whiteBalance: wbKelvin, .kelvin: 6300, .colour: 20, .chromeBlue: 3]),
        slot("", [:])]
}

/// As long as the real file and with the same beginning. Without a serial number, without anything else.
func fakeSettingsFile(model: String = "X-T5") -> Data {
    var d = Data("FUJIFILMX-BACKUP".utf8) + Data(count: 4) + Data(model.utf8)
    d.append(Data(count: settingsSize - d.count))
    return d
}

/// For the app: `state` is a file that keeps the slots and the pointer. `fault` is described at slotFault().
func demoSlotCamera(speed: Double, state: String?, fault: String) -> FakeSlotCamera {
    let camera = FakeSlotCamera { s, f in DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: f) }
    camera.delay = 0.006 * speed
    if let state {
        if let saved = (try? JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: state)))) as? [String: Any],
           let texts = saved["slots"] as? [[String]], let pointer = saved["pointer"] as? Int, pointer >= 1, pointer <= 7 {
            let slots = texts.compactMap { t in t.count == 2 ? bytes(fromHex: t[0]).flatMap { n in bytes(fromHex: t[1]).flatMap { SlotState(name: n, bytes: $0) } } : nil }
            if slots.count == 7 { camera.slots = slots; camera.pointer = UInt16(pointer) }
        }
        camera.changed = { c in
            let object: [String: Any] = ["pointer": Int(c.pointer), "slots": c.slots.map { [hexBytes($0.name), hexBytes($0.bytes)] }]
            try? JSONSerialization.data(withJSONObject: object).write(to: URL(fileURLWithPath: state), options: .atomic)
        }
    }
    slotFault(camera, fault)
    return camera
}

/// "refuse:D1A0", "silent:D1A0", "short:D1A0" (answer to the write), "stuck:D1A0" (accepted, not stored), "turn:60" (the pointer moves
/// before command 60), "edit:60" (slot 1 changes its highlights before command 60).
func slotFault(_ camera: FakeSlotCamera, _ text: String) {
    let parts = text.split(separator: ":").map(String.init)
    guard parts.count == 2 else { return }
    let prop = UInt32(parts[1], radix: 16) ?? 0, number = Int(parts[1]) ?? 0
    switch parts[0] {
    case "refuse": camera.refusing[prop] = 0x201C
    case "silent": camera.broken[prop] = .silent
    case "short": camera.broken[prop] = .badResponse
    case "stuck": camera.stuck.insert(prop)
    case "turn": camera.interfere = { c, n in if n == number { c.pointer = c.pointer % 7 + 1 } }
    case "edit": camera.interfere = { c, n in if n == number { c.slots[0].values[.highlight] = 40 } }
    default: break
    }
}
