// One camera session for one RAF: upload it once, then develop it as often as asked, one development at a time.
// Decides what is sent next and when to stop. Any surprise ends the session; nothing is ever repeated.
import Foundation

/// What the session needs from a camera connection. Real: AppleLink. Tests and demo: FakeCamera.
protocol CameraLink: AnyObject {
    /// reply(data, response container, error text)
    func transmit(_ command: Data, _ outData: Data, reply: @escaping (Data, Data, String?) -> Void)
    /// Asks for the session to be closed; done(true) when confirmed.
    func closeSession(_ done: @escaping (Bool) -> Void)
}

/// What a camera connection needs from a session: Session or SlotSession.
protocol SessionDriver: AnyObject {
    /// Call once, when the session is open and ready.
    func begin()
    func stop(_ code: StopCode, _ reason: String)
    /// Ends the session once the camera is idle.
    func close()
}

enum StopCode: String {
    case raf, busy, apps, noCamera, severalCameras, open                // before anything was sent
    case model, firmware, mode, leftover                                // before the upload
    case photo                                                          // this photo cannot be developed here; the camera is fine
    case rejected, camera, timeout, lost, result, disk                  // the camera may be busy
    case slotChanged, slotPointer, slotRefused, slotDiffers             // custom settings; the pointer is confirmed back, see SlotSession
}

struct Finished {
    let id: Int, file: String, bytes: Int, width: Int, height: Int, milliseconds: Int
    let warnings: [String]
}

enum Event {
    case uploading, ready(model: String, firmware: String, profile: Data)
    case rendered(Finished)
    case refused(id: Int, reason: String)              // nothing was sent, the session goes on
    case stopped(StopCode, reason: String, powerCycle: Bool)
    case closed
}

final class Session: SessionDriver {
    private let link: CameraLink
    private var gate: Gate
    private let save: (String, Data) -> String?        // path, content; keeps the file as .unverified
    private let publish: (String) -> String?
    private let now: () -> Double                      // seconds, only for measuring
    private let schedule: (Double, @escaping () -> Void) -> Void
    private let log: (String) -> Void
    private let emit: (Event) -> Void
    private let exitWith: (Int32) -> Void

    private var info: DeviceInfo?
    private var job: (id: Int, out: String, started: Double)?
    private var finished: Finished?
    private var closing = false     // asked to end; happens as soon as the camera is idle
    private var ended = false, exited = false
    private var sentCount = 0       // also identifies the one command being waited for
    private var announcedSize = 0

    init(raf: Data, link: CameraLink, save: @escaping (String, Data) -> String?, publish: @escaping (String) -> String?,
         now: @escaping () -> Double, schedule: @escaping (Double, @escaping () -> Void) -> Void,
         log: @escaping (String) -> Void, emit: @escaping (Event) -> Void, exitWith: @escaping (Int32) -> Void) {
        self.link = link; gate = Gate(raf: raf); self.save = save; self.publish = publish; self.now = now
        self.schedule = schedule; self.log = log; self.emit = emit; self.exitWith = exitWith
    }

    /// Call once, when the session is open and ready.
    func begin() { if closing { finish() } else { sendCurrent() } }

    /// One development. Refused, without sending anything, while another one runs or if the photo does not allow it.
    func render(id: Int, _ render: Render, out: String) {
        guard !ended, !closing, gate.isIdle else { emit(.refused(id: id, reason: "not ready")); return }
        do { try gate.add(render) } catch {
            emit(.refused(id: id, reason: (error as? GuardRefusal)?.reason ?? "unknown")); return
        }
        log("RENDER \(render.text)")
        job = (id, out, now())
        sendCurrent()
    }

    /// Ends the session once the camera is idle. A development that has begun is always completed first.
    func close() {
        closing = true
        if gate.isIdle || sentCount == 0 { finish() }
    }

    func stop(_ code: StopCode, _ reason: String) { stop(code, reason, unreadable: false) }
    private func stop(_ code: StopCode, _ reason: String, unreadable: Bool) {
        guard !ended else { return }
        let unsure: Set<StopCode> = [.leftover, .rejected, .camera, .timeout, .result, .disk]
        finish((code, reason, unsure.contains(code) || (gate.uploadBegan && code != .photo)), mayClose: code != .timeout && !unreadable)
    }

    private func next() {
        guard !ended else { return }
        gate.confirm()
        if closing && !gate.uploadBegan { finish(); return }
        guard gate.current == nil else { sendCurrent(); return }
        if let finished {
            self.finished = nil
            job = nil
            emit(.rendered(finished))
        } else if let info, let p = gate.profileRead { emit(.ready(model: info.model, firmware: info.version, profile: p)) }
        if closing { finish() }
    }

    /// The only function that hands a command to the camera connection.
    private func sendCurrent() {
        guard !ended, let step = gate.current else { return }
        let code = step.op.rawValue
        guard let params = gate.resolve(step.params), let out = gate.expectedData(step.payload) else {
            stop(.camera, "step \(step.id) is not ready, it was not sent"); return
        }
        do { try gate.authorize(code: code, params: params, data: out) } catch {
            stop(.camera, "guard refused \(hex(code)): \((error as? GuardRefusal)?.reason ?? "unknown"), it was not sent")
            return
        }
        sentCount += 1
        let number = sentCount, sentAt = now()
        if step.id == .announce { emit(.uploading) }
        if step.id != .poll { log("SEND \(number) \(step.id) \(hex(code)) (\(params.map(hex32).joined(separator: ", ")))" + (out.isEmpty ? "" : " + \(out.count) bytes")) }
        schedule(step.timeout) { [weak self] in
            guard let self, !self.ended, self.sentCount == number, self.gate.inFlight else { return }
            self.stop(.timeout, "no answer to \(step.id) within \(Int(step.timeout)) s")
        }
        link.transmit(buildCommand(code: code, transaction: UInt32(truncatingIfNeeded: number), params: params), out) {
            [weak self] data, response, error in
            guard let self else { return }
            guard !self.ended, self.sentCount == number, self.gate.inFlight else {
                self.log("LATE answer to command \(number) ignored")
                return
            }
            self.gate.answered()
            self.received(step, data, response, error, self.now() - sentAt)
        }
    }

    private func received(_ step: Step, _ data: Data, _ response: Data, _ error: String?, _ elapsed: Double) {
        if let error { stop(.camera, "macOS reported an error for \(step.id): \(error)", unreadable: parseResponse(response) == nil); return }
        guard let r = parseResponse(response) else {
            stop(.camera, "missing or malformed response to \(step.id) (\(response.count) bytes)", unreadable: true); return
        }
        if step.id != .poll { log("RECV \(hex(r.code)), \(data.count) bytes, \(Int((elapsed * 1000).rounded())) ms") }
        guard r.code == responseOK else {
            stop(step.id == .readProfile && r.code == 0x2002 ? .rejected : .camera, "camera answered \(hex(r.code)) to \(step.id)\(meaning(r.code))"); return
        }
        switch step.id {
        case .info: deviceInfo(data)
        case .mode: usbMode(data)
        case .startList, .baseline: listBeforeTrigger(step.id, data)
        case .announce, .upload, .writeProfile, .delete: next()
        case .readProfile: profile(data)
        case .verifyProfile: readback(data)
        case .trigger:
            schedule(conversionLimit) { [weak self] in
                guard let self, !self.ended, self.gate.triggered, self.gate.current?.render == step.render, self.gate.result == nil else { return }
                self.stop(.timeout, "no result within \(Int(conversionLimit)) s after the trigger")
            }
            gate.confirm()
            pollLater()
        case .poll: polled(data)
        case .describe: resultInfo(data)
        case .download: resultData(data)
        case .confirmEmpty: listAfterDelete(data)
        }
    }

    private func deviceInfo(_ data: Data) {
        guard let info = parseDeviceInfo(data) else { stop(.camera, "device information could not be read (\(data.count) bytes)"); return }
        log("CAMERA \(printable(info.manufacturer)) \(printable(info.model)) \(printable(info.version))")
        guard info.manufacturer.uppercased() == "FUJIFILM", isXT5(info.model) else { stop(.model, printable(info.model)); return }
        guard isKnownFirmware(info.version) else { stop(.firmware, printable(info.version)); return }
        let missing = Set(Op.allCases.map(\.rawValue)).subtracting(info.operations).sorted()
            + [propUSBMode, propProfile, propTrigger].map { UInt16($0) }.filter { !info.properties.contains($0) }
        // In another USB mode the camera does not list these functions, so that is the likely cause.
        guard missing.isEmpty else { stop(.mode, "camera does not list: \(missing.map(hex).joined(separator: " "))"); return }
        self.info = info
        gate.deviceConfirmed = true
        next()
    }

    private func usbMode(_ data: Data) {
        var r = Reader(data)
        guard data.count == 2, let value = r.int(UInt16.self), value == 6 else { stop(.mode, "USB mode is not readable as 6"); return }
        gate.modeConfirmed = true
        next()
    }

    private func listBeforeTrigger(_ id: StepID, _ data: Data) {
        guard let handles = parseHandles(data) else { stop(.camera, "object list is malformed (\(data.count) bytes)"); return }
        gate.noteListedBeforeTrigger(handles)
        guard handles.isEmpty else { stop(id == .startList ? .leftover : .camera, "object list is not empty (\(handles.count) objects)"); return }
        if id == .startList { gate.startListEmpty = true } else { gate.baselineEmpty = true }
        next()
    }

    private func listAfterDelete(_ data: Data) {
        guard let handles = parseHandles(data) else { stop(.camera, "object list is malformed (\(data.count) bytes)"); return }
        guard handles.isEmpty else { stop(.camera, "object list is not empty after the delete (\(handles.count) objects)"); return }
        gate.emptyAfterDelete = true
        next()
    }

    private func profile(_ data: Data) {
        if let problem = shapeProblem(data) { stop(.camera, "profile is malformed: \(problem)"); return }
        if let problem = photoProblem(data) { stop(.photo, problem); return }
        gate.profileRead = Data(data)
        log("AS SHOT " + Field.allCases.map { "\($0.label) \($0.value(data))" }.joined(separator: ", "))
        next()
    }

    private func readback(_ data: Data) {
        guard let written = gate.expectedData(.profile) else { stop(.camera, "profile missing"); return }
        let comparison = renderReadback(data, written: written)
        comparison.notes.forEach { log("TOLERATED \($0)") }
        if let problem = comparison.problem { stop(.camera, "profile read back differs from what was written: \(problem)"); return }
        gate.profileVerified = true
        next()
    }

    private func pollLater() { schedule(pollInterval) { [weak self] in self?.sendCurrent() } }

    private func polled(_ data: Data) {
        guard let handles = parseHandles(data) else { stop(.camera, "object list is malformed (\(data.count) bytes)"); return }
        if handles.isEmpty { gate.pollAgain(); pollLater(); return }
        guard handles.count == 1 else { stop(.camera, "\(handles.count) new objects instead of exactly one"); return }
        guard gate.adoptResult(handles[0]) else { stop(.camera, "handle \(hex32(handles[0])) cannot be a new result"); return }
        next()
    }

    private func resultInfo(_ data: Data) {
        guard let o = parseObjectInfo(data) else { stop(.camera, "description of the result could not be read (\(data.count) bytes)"); return }
        guard let render = gate.render, o.format == render.type.format, o.protection == 0, render.sizes.contains(Int(o.size)) else {
            stop(.result, "format \(hex(o.format)), protection \(o.protection), \(o.size) bytes: not what was asked for. Not requested, not deleted"); return
        }
        announcedSize = Int(o.size)
        gate.resultDescribed = true
        next()
    }

    private func resultData(_ data: Data) {
        guard let render = gate.render, let job else { stop(.camera, "no render"); return }
        guard data.count == announcedSize else { stop(.result, "received \(data.count) bytes instead of \(announcedSize)"); return }
        // Saved first, so that a file that fails the check is still there to look at.
        if let problem = save(job.out, data) { stop(.disk, problem); return }
        let check = checkResult(data, render)
        if let problem = check.problem { stop(.result, "the file is not a complete \(render.type.rawValue): \(problem). Kept as .unverified"); return }
        if let problem = publish(job.out) { stop(.disk, problem); return }
        let warnings = photoWarnings(data, render)
        if !warnings.isEmpty { log("WARNING the photo's tags differ from the request: \(warnings.joined(separator: ", "))") }
        finished = Finished(id: job.id, file: job.out, bytes: data.count, width: check.width, height: check.height,
                            milliseconds: Int(((now() - job.started) * 1000).rounded()), warnings: warnings)
        gate.resultSaved = true  // the only place that unlocks deleting the camera's copy
        next()
    }

    /// Every ending goes through here, once: no more commands, at most one close request, exit.
    private func finish(_ problem: (code: StopCode, reason: String, powerCycle: Bool)? = nil, mayClose: Bool = true) {
        guard !ended else { return }
        ended = true
        gate.close()
        if let problem {
            if let finished {
                self.finished = nil
                emit(.rendered(finished))
            }
            log("STOPPED \(problem.code.rawValue): \(problem.reason)")
            emit(.stopped(problem.code, reason: problem.reason, powerCycle: problem.powerCycle))
        }
        guard mayClose else { leave(true, closed: nil); return }
        schedule(10) { [weak self] in self?.leave(problem != nil, closed: false) }
        link.closeSession { [weak self] confirmed in self?.leave(problem != nil, closed: confirmed) }
    }

    private func leave(_ stopped: Bool, closed: Bool?) {
        guard !exited else { return }
        exited = true
        log(closed.map { $0 ? "CLOSED" : "CLOSE NOT CONFIRMED" } ?? "CLOSE NOT REQUESTED")
        if closed == false && !stopped { emit(.stopped(.camera, reason: "closing was not confirmed", powerCycle: gate.uploadBegan)) }
        emit(.closed)
        exitWith(stopped || closed != true ? 1 : 0)
    }
}
