// One camera session for the custom settings C1 to C7: reads all of them, writes one at a time, saves the settings file.
// Decides what is sent next and when to stop. Nothing is ever repeated.
import Foundation

/// The commands of one job, and what became of them so far.
struct SlotOutcome: Equatable {
    var written: [UInt32] = []           // accepted and read back as intended
    var refused: UInt32?                 // clearly refused by the camera: not stored
    var uncertain: UInt32?               // sent, but it is not known what the slot holds now
    var pointerBack: Bool?               // nil: the pointer was never moved
}

enum SlotEvent {
    case ready(model: String, firmware: String)
    case progress(id: Int, done: Int, total: Int)
    case slot(id: Int, slot: UInt16, state: SlotState)                        // one of seven
    case slotsRead(id: Int, pointer: UInt16)
    case slotWritten(id: Int, slot: UInt16, state: SlotState, written: [UInt32])
    case settingsSaved(id: Int, file: String, bytes: Int)
    case refused(id: Int, reason: String)                                     // nothing was sent, the session goes on
    case stopped(StopCode, reason: String, powerCycle: Bool, SlotOutcome)
    case closed
}

// THE STOP RULE. This is the only place that decides what may follow a failure. It is the rule of the tests on the camera.
//
//   1. The pointer goes back to where it was ONCE, is read back, and the session is closed, in exactly two cases:
//      a) The camera answers the write of a field or of the name with a complete, clear refusal.
//      b) Every answer so far was complete and good, and a value that was read after the pointer had moved is not the
//         expected one: pointer, name or field, before or after a write.
//   2. ANY other failure - no, late, short or malformed answer, error from macOS, camera gone, any other response code,
//      a pointer outside 1 to 7, or any failure during the restore of rule 1: send NOTHING more, not even a request to
//      close the session. The user switches the camera off and on.
//
// A wrong value is never corrected here. There are no retries.
enum SlotFailure { case refused(SlotStepID, response: UInt16, data: Data), wrongValue(SlotStepID), other }
enum AfterFailure { case restorePointerOnce, sendNothing }

/// "Invalid value" and "not supported". Other codes (busy, general error, access denied) do not say that nothing was stored.
let clearRefusals: Set<UInt16> = [0x201C, 0x2005]

func afterFailure(_ failure: SlotFailure) -> AfterFailure {
    switch failure {
    case .refused(let id, let response, let data):
        switch id {
        case .write, .writeName: return data.isEmpty && clearRefusals.contains(response) ? .restorePointerOnce : .sendNothing
        default: return .sendNothing
        }
    case .wrongValue(let id):
        switch id {
        case .pointer(.moved), .pointer(.beforeWrite), .pointer(.still), .name, .field, .verifyName, .verify: return .restorePointerOnce
        default: return .sendNothing
        }
    case .other: return .sendNothing
    }
}

extension SlotStepID: CustomStringConvertible {
    /// For the log: "field 0xD1A0 before".
    var description: String {
        switch self {
        case .info: return "info"
        case .mode: return "mode"
        case .pointer(let which): return "pointer, \(which.rawValue)"
        case .select(let n): return "select \(n)"
        case .restore: return "restore"
        case .name(let m): return "name \(m == .before ? "before" : "after")"
        case .field(let f, let m): return "field \(hex32(f.rawValue)) \(m == .before ? "before" : "after")"
        case .writeName: return "WRITE name"
        case .verifyName: return "verify name"
        case .write(let f): return "WRITE \(hex32(f.rawValue))"
        case .verify(let f): return "verify \(hex32(f.rawValue))"
        case .describeSettings: return "describe settings"
        case .downloadSettings: return "download settings"
        }
    }
}

final class SlotSession: SessionDriver {
    private let link: CameraLink
    private var gate: SlotGate
    private let save: (String, Data) -> String?        // path, content
    private let schedule: (Double, @escaping () -> Void) -> Void
    private let log: (String) -> Void
    private let emit: (SlotEvent) -> Void
    private let exitWith: (Int32) -> Void

    private var info: DeviceInfo?
    private var id = 0, out = ""                       // of the current job
    private var reading = SlotState()                  // the slot being read
    private var fresh: [UInt16: SlotState] = [:]       // read in this job
    private var outcome = SlotOutcome()
    private var pendingStop: (code: StopCode, reason: String)?   // set while the pointer is put back after a failure
    private var closing = false, ended = false, exited = false
    private var sentCount = 0                          // also identifies the one command being waited for

    init(link: CameraLink, allowUnproven: Bool = false, save: @escaping (String, Data) -> String?,
         schedule: @escaping (Double, @escaping () -> Void) -> Void, log: @escaping (String) -> Void,
         emit: @escaping (SlotEvent) -> Void, exitWith: @escaping (Int32) -> Void) {
        self.link = link; gate = SlotGate(allowUnproven: allowUnproven); self.save = save
        self.schedule = schedule; self.log = log; self.emit = emit; self.exitWith = exitWith
    }

    func begin() { if closing { finish() } else { sendCurrent() } }

    func readAll(id: Int) { start(id, .readAll) }
    func write(id: Int, _ change: SlotChange) { start(id, .write(change)) }
    func backup(id: Int, out: String) { self.start(id, .backup, out: out) }

    /// Refused, without sending anything, while another job runs or if the gate does not allow it.
    private func start(_ id: Int, _ job: SlotJob, out: String = "") {
        guard !ended, !closing else { emit(.refused(id: id, reason: "not ready")); return }
        do { try gate.begin(job) } catch { emit(.refused(id: id, reason: (error as? GuardRefusal)?.reason ?? "unknown")); return }
        self.id = id; self.out = out
        fresh = [:]
        outcome = SlotOutcome()
        sendCurrent()
    }

    /// Ends the session once the camera is idle. A job that has begun is always completed first: that includes the pointer.
    func close() {
        closing = true
        if gate.isIdle || sentCount == 0 { finish() }
    }

    func stop(_ code: StopCode, _ reason: String) { stop(code, reason, .other) }

    /// Every failure ends here. afterFailure() decides, and the gate must agree, whether the pointer is put back.
    private func stop(_ code: StopCode, _ reason: String, _ failure: SlotFailure) {
        guard !ended else { return }
        if pendingStop == nil, afterFailure(failure) == .restorePointerOnce, gate.skipToRestore() {
            pendingStop = (code, reason)
            log("STOPPING \(code.rawValue): \(reason). Only the pointer is put back now.")
            sendCurrent()
            return
        }
        let text = (pendingStop.map { "\($0.reason). Then: " } ?? "") + reason
        // Before the first command, and with an idle camera, there is nothing that a power cycle would clear up.
        finish((code, text, sentCount > 0 && !(code == .lost && gate.isIdle)), mayClose: sentCount == 0)
    }

    /// The camera is fine, it is just not the one or not in the state that is needed. The pointer was not moved.
    private func decline(_ code: StopCode, _ reason: String) { finish((code, reason, false), mayClose: true) }

    private func next() {
        guard !ended else { return }
        gate.confirm()
        if gate.current != nil { sendCurrent(); return }
        if let pendingStop { finish((pendingStop.code, pendingStop.reason, false), mayClose: true); return }
        completed()
        if closing { finish() }
    }

    private func completed() {
        switch gate.job {
        case nil: emit(.ready(model: info?.model ?? "", firmware: info?.version ?? ""))
        case .readAll?:
            gate.known = fresh
            gate.selected = gate.original
            emit(.slotsRead(id: id, pointer: gate.original ?? 0))
        case .write(let c)?:
            gate.known[c.slot] = reading
            emit(.slotWritten(id: id, slot: c.slot, state: reading, written: outcome.written))
        case .backup?: emit(.settingsSaved(id: id, file: out, bytes: settingsSize))
        }
    }

    private func sendCurrent() {
        guard let step = gate.current else { return }
        if step.wait == 0 { send(step); return }
        let position = gate.position
        schedule(step.wait) { [weak self] in
            guard let self, !self.ended, self.gate.position == position else { return }
            self.send(step)
        }
    }

    /// The only function that hands a command to the camera connection.
    private func send(_ step: SlotStep) {
        guard !ended else { return }
        let code = step.op.rawValue
        guard let data = gate.expectedData(step) else { stop(.camera, "step \(step.id) is not ready, it was not sent"); return }
        do { try gate.authorize(code: code, params: step.params, data: data) } catch {
            stop(.camera, "guard refused \(hex(code)): \((error as? GuardRefusal)?.reason ?? "unknown"), it was not sent"); return
        }
        sentCount += 1
        let number = sentCount
        switch step.id {
        case .select: outcome.pointerBack = false
        case .write(let f): outcome.uncertain = f.rawValue
        case .writeName: outcome.uncertain = propSlotName
        default: break
        }
        log("SEND \(number) \(step.id) \(hex(code)) (\(step.params.map(hex32).joined(separator: ", ")))" + (data.isEmpty ? "" : " data \(hexBytes(data))"))
        schedule(step.timeout) { [weak self] in
            guard let self, !self.ended, self.sentCount == number, self.gate.inFlight else { return }
            self.stop(.timeout, "no answer to \(step.id) within \(Int(step.timeout)) s")
        }
        link.transmit(buildCommand(code: code, transaction: UInt32(truncatingIfNeeded: number), params: step.params), data) { [weak self] data, response, error in
            guard let self else { return }
            guard !self.ended, self.sentCount == number, self.gate.inFlight else { self.log("LATE answer to command \(number) ignored"); return }
            self.gate.answered()
            self.received(step, data, response, error)
        }
    }

    private func received(_ step: SlotStep, _ data: Data, _ response: Data, _ error: String?) {
        if let error { stop(.camera, "macOS reported an error for \(step.id): \(error)"); return }
        guard let r = parseResponse(response) else { stop(.camera, "missing or malformed response to \(step.id) (\(response.count) bytes)"); return }
        // The settings file and the device information hold the serial number, so only small answers are logged.
        log("RECV \(hex(r.code)), \(data.count) bytes" + (step.op == .getDevicePropValue ? " \(hexBytes(data.prefix(64)))" : ""))
        guard r.code == responseOK else {
            let failure = SlotFailure.refused(step.id, response: r.code, data: data)
            let isClear = afterFailure(failure) == .restorePointerOnce
            if isClear { outcome.refused = outcome.uncertain; outcome.uncertain = nil }
            stop(isClear ? .slotRefused : .camera, "camera answered \(hex(r.code)) to \(step.id)\(meaning(r.code))", failure)
            return
        }
        switch step.id {
        case .info: deviceInfo(data)
        case .mode:
            guard value16(data) == 6 else { decline(.mode, "USB mode is not readable as 6"); return }
            gate.modeConfirmed = true
            next()
        case .pointer(let which): pointer(step, which, data)
        case .select, .restore, .write, .writeName:
            guard data.isEmpty else { stop(.camera, "unexpected data in the answer to a write (\(data.count) bytes)"); return }
            next()
        case .name(let moment): name(step, moment, data)
        case .field(let f, let moment): field(step, f, moment, data)
        case .verifyName:
            guard slotName(data) != nil else { stop(.camera, "slot name is unreadable (\(data.count) bytes)"); return }
            guard data == gate.change?.after.name else { differs(step, "the name"); return }
            stored(propSlotName)
        case .verify(let f):
            guard let v = value16(data) else { stop(.camera, "\(hex32(f.rawValue)) is unreadable (\(data.count) bytes)"); return }
            guard let wanted = gate.change?.after.values[f], f.isSame(v, wanted) else { differs(step, hex32(f.rawValue)); return }
            stored(f.rawValue)
        case .describeSettings:
            guard let o = parseObjectInfo(data) else { stop(.camera, "description of the settings file is unreadable (\(data.count) bytes)"); return }
            guard o.format == settingsFormat, o.protection == 0, Int(o.size) == settingsSize else {
                stop(.camera, "settings file: format \(hex(o.format)), protection \(o.protection), \(o.size) bytes: not what is expected. Not requested"); return
            }
            gate.settingsDescribed = true
            next()
        case .downloadSettings:
            guard looksLikeSettingsFile(data) else { stop(.camera, "this is not a settings file of an X-T5 (\(data.count) bytes), nothing saved"); return }
            if let problem = save(out, data) { finish((.disk, problem, false), mayClose: true); return }
            next()
        }
    }

    /// A write was accepted and reads back as intended.
    private func stored(_ prop: UInt32) {
        outcome.uncertain = nil
        outcome.written.append(prop)
        reportProgress()
        next()
    }

    private func differs(_ step: SlotStep, _ what: String) {
        stop(.slotDiffers, "\(what) reads back differently from what was written", .wrongValue(step.id))
    }

    private func reportProgress() { emit(.progress(id: id, done: gate.position + 1, total: gate.steps.count)) }

    private func deviceInfo(_ data: Data) {
        guard let info = parseDeviceInfo(data) else { stop(.camera, "device information could not be read (\(data.count) bytes)"); return }
        log("CAMERA \(printable(info.manufacturer)) \(printable(info.model)) \(printable(info.version))")
        guard info.manufacturer.uppercased() == "FUJIFILM", isXT5(info.model) else { decline(.model, printable(info.model)); return }
        guard isKnownFirmware(info.version, [ProvenOnCamera.firmware]) else { decline(.firmware, printable(info.version)); return }
        let operations: [Op] = [.getDeviceInfo, .getObjectInfo, .getObject, .getDevicePropValue, .setDevicePropValue]
        let properties = [propUSBMode, propPointer, propSlotName] + SlotField.allCases.map(\.rawValue)
        let missing = operations.map(\.rawValue).filter { !info.operations.contains($0) } + properties.map { UInt16($0) }.filter { !info.properties.contains($0) }
        guard missing.isEmpty else { decline(.mode, "camera does not list: \(missing.map(hex).joined(separator: " "))"); return }
        self.info = info
        gate.deviceConfirmed = true
        next()
    }

    private func pointer(_ step: SlotStep, _ which: PointerRead, _ data: Data) {
        guard let v = value16(data) else { stop(.camera, "the slot pointer is unreadable (\(data.count) bytes)"); return }
        guard slotNumbers.contains(v) else { stop(.camera, "the slot pointer is \(v), outside 1 to 7"); return }
        gate.pointerAt = v
        switch which {
        case .original:
            // The slot may have been selected in the camera since all slots were read. The pointer was not moved yet.
            if let c = gate.change, let problem = c.problem(selected: v, allowUnproven: gate.allowUnproven) { decline(.slotChanged, problem); return }
            gate.original = v
        case .moved, .beforeWrite, .still:
            guard v == step.slot else {
                stop(.slotPointer, "the slot pointer is \(v) instead of \(step.slot)", .wrongValue(step.id)); return
            }
            if which == .beforeWrite { gate.recheckedPointer = true }
        case .restored:
            guard v == gate.original else { stop(.camera, "the slot pointer is \(v) after it was put back to \(gate.original ?? 0)"); return }
            outcome.pointerBack = true
        }
        next()
    }

    private func name(_ step: SlotStep, _ moment: SlotMoment, _ data: Data) {
        guard slotName(data) != nil else { stop(.camera, "slot name is unreadable (\(data.count) bytes)"); return }
        if let c = gate.change {
            guard data == (moment == .before ? c.before.name : c.after.name) else { mismatch(step, moment, "the name"); return }
        }
        reading = SlotState(name: data)
        next()
    }

    private func field(_ step: SlotStep, _ f: SlotField, _ moment: SlotMoment, _ data: Data) {
        guard let v = value16(data) else { stop(.camera, "\(hex32(f.rawValue)) is unreadable (\(data.count) bytes)"); return }
        if let c = gate.change {
            // Before the write exactly the same bytes, afterwards the same meaning.
            guard moment == .before ? v == c.before.values[f] : f.isSame(v, c.after.values[f] ?? 0) else { mismatch(step, moment, hex32(f.rawValue)); return }
        }
        reading.values[f] = v
        if f == SlotField.allCases.last {
            guard reading.isComplete else { stop(.camera, "slot \(step.slot) was not read completely"); return }
            if gate.change == nil {
                fresh[step.slot] = reading
                emit(.slot(id: id, slot: step.slot, state: reading))
            } else if moment == .before { gate.contentsConfirmed = true }
            reportProgress()
        }
        next()
    }

    private func mismatch(_ step: SlotStep, _ moment: SlotMoment, _ what: String) {
        if moment == .before { stop(.slotChanged, "\(what) of slot \(step.slot) is not what was read before. Nothing was written", .wrongValue(step.id)) } else {
            stop(.slotDiffers, "\(what) of slot \(step.slot) is not as intended after the write", .wrongValue(step.id))
        }
    }

    /// Every ending goes through here, once: no more commands, at most one close request, exit.
    private func finish(_ problem: (code: StopCode, reason: String, powerCycle: Bool)? = nil, mayClose: Bool = true) {
        guard !ended else { return }
        ended = true
        gate.close()
        if let problem {
            log("STOPPED \(problem.code.rawValue): \(problem.reason)")
            emit(.stopped(problem.code, reason: problem.reason, powerCycle: problem.powerCycle, outcome))
        }
        guard mayClose else { leave(true, closed: nil); return }
        schedule(10) { [weak self] in self?.leave(problem != nil, closed: false) }
        link.closeSession { [weak self] confirmed in self?.leave(problem != nil, closed: confirmed) }
    }

    private func leave(_ stopped: Bool, closed: Bool?) {
        guard !exited else { return }
        exited = true
        log(closed.map { $0 ? "CLOSED" : "CLOSE NOT CONFIRMED" } ?? "CLOSE NOT REQUESTED")
        if closed == false && !stopped { emit(.stopped(.camera, reason: "closing was not confirmed", powerCycle: true, outcome)) }
        emit(.closed)
        exitWith(stopped || closed != true ? 1 : 0)
    }
}
