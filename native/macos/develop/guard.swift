// The only place where operation codes exist: the list of allowed operations, the fixed order of steps, and the guard
// that checks every command immediately before it is handed to macOS. Other codes cannot be expressed and are named
// nowhere. Session open and close are left to macOS.
//
// A session does one of two jobs, and the job decides which commands it can send: `Gate` develops a RAF, `SlotGate`
// reads and writes the custom settings C1 to C7. Neither can send what belongs to the other.
import Foundation

enum Op: UInt16, CaseIterable {
    case getDeviceInfo = 0x1001
    case getObjectHandles = 0x1007
    case getObjectInfo = 0x1008
    case getObject = 0x1009
    case deleteObject = 0x100B
    case getDevicePropValue = 0x1015
    case setDevicePropValue = 0x1016
    case announceRaf = 0x900C
    case uploadRaf = 0x900D
}

let propUSBMode: UInt32 = 0xD16E
let propProfile: UInt32 = 0xD185
let propTrigger: UInt32 = 0xD183
let allObjects: [UInt32] = [.max, 0, 0]  // parameters of the list query only

enum StepID: CaseIterable {
    case info, mode, startList, announce, upload, readProfile                                                // once
    case writeProfile, verifyProfile, baseline, trigger, poll, describe, download, delete, confirmEmpty      // per render
}
enum Params { case fixed([UInt32]), resultHandle }
enum Payload { case none, uploadInfo, raf, profile, trigger }

struct Step {
    let id: StepID, op: Op, params: Params
    var payload = Payload.none
    let timeout: Double
    var render = -1              // position in Gate.renders
}

let conversionLimit = 60.0, pollInterval = 0.1, maxPolls = 600

/// Small requests: 5 s before the upload, 10 s afterwards, because from then on giving up too early costs a power cycle.
let startSteps = [
    Step(id: .info, op: .getDeviceInfo, params: .fixed([]), timeout: 5),
    Step(id: .mode, op: .getDevicePropValue, params: .fixed([propUSBMode]), timeout: 5),
    Step(id: .startList, op: .getObjectHandles, params: .fixed(allObjects), timeout: 5),
    Step(id: .announce, op: .announceRaf, params: .fixed([0, 0, 0]), payload: .uploadInfo, timeout: 10),
    Step(id: .upload, op: .uploadRaf, params: .fixed([]), payload: .raf, timeout: 180),
    Step(id: .readProfile, op: .getDevicePropValue, params: .fixed([propProfile]), timeout: 10)]
let renderSteps = [
    Step(id: .writeProfile, op: .setDevicePropValue, params: .fixed([propProfile]), payload: .profile, timeout: 10),
    Step(id: .verifyProfile, op: .getDevicePropValue, params: .fixed([propProfile]), timeout: 10),
    Step(id: .baseline, op: .getObjectHandles, params: .fixed(allObjects), timeout: 10),
    Step(id: .trigger, op: .setDevicePropValue, params: .fixed([propTrigger]), payload: .trigger, timeout: 10),
    Step(id: .poll, op: .getObjectHandles, params: .fixed(allObjects), timeout: 10),
    Step(id: .describe, op: .getObjectInfo, params: .resultHandle, timeout: 10),
    Step(id: .download, op: .getObject, params: .resultHandle, timeout: 60),
    Step(id: .delete, op: .deleteObject, params: .resultHandle, timeout: 10),
    Step(id: .confirmEmpty, op: .getObjectHandles, params: .fixed(allObjects), timeout: 10)]

struct GuardRefusal: Error { let reason: String }

struct Gate {
    let raf: Data
    private(set) var steps = startSteps
    private(set) var renders: [Render] = []

    // Conditions that must have been confirmed earlier in this session.
    var deviceConfirmed = false      // FUJIFILM X-T5 with firmware 4.31 or 4.32
    var modeConfirmed = false        // USB mode is 6
    var startListEmpty = false
    var profileRead: Data?           // exactly as received, already validated
    var profileVerified = false      // read-back equals what was written
    var baselineEmpty = false
    var resultDescribed = false
    var resultSaved = false          // complete picture on disk, re-read and compared
    var emptyAfterDelete = false     // list was empty again after this render's delete
    private(set) var seenBefore: Set<UInt32> = []   // every handle listed before the trigger, and every earlier result
    private(set) var result: UInt32?

    private(set) var position = 0           // the step that may be sent next
    private(set) var unconfirmed = false    // a step was sent and its answer is not yet accepted
    private(set) var inFlight = false
    private(set) var closed = false
    private(set) var uploadBegan = false
    private(set) var triggered = false      // in the current render
    private(set) var triggeredRenders: Set<Int> = []
    private(set) var polls = 0

    init(raf: Data) { self.raf = raf }

    var current: Step? { position < steps.count ? steps[position] : nil }
    /// Nil before the first render and between two renders.
    var render: Render? { current.flatMap { $0.render >= 0 ? renders[$0.render] : nil } }
    /// Everything so far is done and confirmed; only now may another render be added.
    var isIdle: Bool { current == nil && !unconfirmed && !inFlight && !closed }

    mutating func add(_ render: Render) throws {
        guard isIdle, let p = profileRead else { throw GuardRefusal(reason: "not ready for a render") }
        if let problem = renderProblem(render, p) { throw GuardRefusal(reason: problem) }
        renders.append(render)
        steps += renderSteps.map { var s = $0; s.render = renders.count - 1; return s }
    }

    static func isUsableHandle(_ h: UInt32) -> Bool { h != 0 && h != .max }

    func resolve(_ p: Params) -> [UInt32]? {
        switch p {
        case .fixed(let v): return v
        case .resultHandle: return result.map { [$0] }
        }
    }

    /// The only data this program can send. The guard rebuilds it and compares.
    func expectedData(_ p: Payload) -> Data? {
        switch p {
        case .none: return Data()
        case .uploadInfo: return buildUploadInfo(size: UInt32(raf.count))
        case .raf: return raf
        case .profile: return profileRead.flatMap { p in render.map { renderProfile(from: p, $0) } }
        case .trigger: return Data([1, 0])
        }
    }

    /// Layer 1: can this operation and parameter combination be on the list at all?
    static func isListed(code: UInt16, params: [UInt32]) -> Bool {
        guard let op = Op(rawValue: code) else { return false }
        switch op {
        case .getDeviceInfo, .uploadRaf: return params.isEmpty
        case .getObjectHandles: return params == allObjects
        case .getDevicePropValue: return params == [propUSBMode] || params == [propProfile]
        case .setDevicePropValue: return params == [propProfile] || params == [propTrigger]
        case .announceRaf: return params == [0, 0, 0]
        case .getObjectInfo, .getObject, .deleteObject: return params.count == 1 && isUsableHandle(params[0])
        }
    }

    /// Layers 1 to 4. Throws, and nothing is sent, unless every check passes.
    mutating func authorize(code: UInt16, params: [UInt32], data: Data) throws {
        func require(_ ok: Bool, _ reason: String) throws { if !ok { throw GuardRefusal(reason: reason) } }
        guard Gate.isListed(code: code, params: params), let op = Op(rawValue: code) else {
            throw GuardRefusal(reason: "not on the allow-list")
        }
        // Layer 2: conditions confirmed earlier in this session.
        try require(!closed, "session is already ending")
        try require(!inFlight, "another command is still unanswered")
        try require(!unconfirmed, "the previous step was not confirmed as good")
        try require(op == .getDeviceInfo || deviceConfirmed, "camera not confirmed as X-T5")
        try require(op == .getDeviceInfo || params == [propUSBMode] || modeConfirmed, "USB mode not confirmed")
        if op == .announceRaf || op == .uploadRaf { try require(startListEmpty, "object list not confirmed empty") }
        if op == .setDevicePropValue && params == [propProfile] {
            guard let p = profileRead, let render else { throw GuardRefusal(reason: "no profile was read") }
            try require(photoProblem(p) == nil && renderProblem(render, p) == nil, "the photo does not allow this")
        }
        if op == .setDevicePropValue && params == [propTrigger] {
            try require(!triggered && !triggeredRenders.contains(current?.render ?? 0), "a second trigger is never allowed")
            try require(triggeredRenders.count < renders.count, "too many triggers")
            try require(profileVerified, "profile not verified")
            try require(baselineEmpty, "no empty object list right before the trigger")
        }
        if op == .setDevicePropValue { try require(result == nil, "the previous result is not cleared yet") }
        if op == .getObjectInfo || op == .getObject || op == .deleteObject {
            try require(triggered && params == result.map { [$0] }, "not the result of this render")
            try require(!seenBefore.contains(params[0]), "handle existed before the trigger")
        }
        if op == .getObject || op == .deleteObject { try require(resultDescribed, "result not described") }
        if op == .deleteObject { try require(resultSaved, "result not saved and verified") }
        // Layer 3: exactly the next step.
        guard let step = current, step.op == op, resolve(step.params) == params else {
            throw GuardRefusal(reason: "not the next step")
        }
        if step.id == .poll { try require(polls < maxPolls, "too many polls") }
        // Layer 4: exactly the planned data.
        guard let expected = expectedData(step.payload), expected == data else {
            throw GuardRefusal(reason: "data is not the planned data")
        }
        if step.id == .writeProfile {   // second, independent look at the bytes that will really be sent
            guard let p = profileRead, let render, renderChangeProblem(data, read: p, render) == nil else {
                throw GuardRefusal(reason: "profile differs in more than the planned values")
            }
        }
        if step.id == .trigger { try require([UInt8](data) == [1, 0], "wrong trigger value") }
        if step.id == .announce { uploadBegan = true }
        if step.id == .trigger { triggered = true; triggeredRenders.insert(step.render) }
        if step.id == .poll { polls += 1 }
        unconfirmed = true
        inFlight = true
    }

    mutating func answered() { inFlight = false }
    mutating func close() { closed = true }
    /// The answer to the current step was good: the next one becomes possible.
    mutating func confirm() {
        guard unconfirmed && !inFlight else { return }
        if current?.id == .confirmEmpty {
            guard emptyAfterDelete else { return }
            // Nothing that was confirmed for this render counts for the next one.
            if let result { seenBefore.insert(result) }
            result = nil; triggered = false; polls = 0
            profileVerified = false; baselineEmpty = false; resultDescribed = false; resultSaved = false; emptyAfterDelete = false
        }
        unconfirmed = false
        position += 1
    }
    /// The list was still empty: the same poll step may be sent again.
    mutating func pollAgain() { if unconfirmed && !inFlight && current?.id == .poll { unconfirmed = false } }
    mutating func noteListedBeforeTrigger(_ handles: [UInt32]) { if !triggered { seenBefore.formUnion(handles) } }
    /// The only place where a handle can become "the result". Works once per trigger, and only after it.
    mutating func adoptResult(_ h: UInt32) -> Bool {
        guard triggered, result == nil, Gate.isUsableHandle(h), !seenBefore.contains(h) else { return false }
        result = h
        return true
    }
}

// MARK: - Custom settings

let propPointer: UInt32 = 0xD18C       // the slot that name and fields refer to
let propSlotName: UInt32 = 0xD18D
let settingsHandle: UInt32 = 0         // the settings file of the whole camera; read only

/// Why the pointer is read.
enum PointerRead: String { case original, moved, beforeWrite = "before write", still, restored }
enum SlotMoment { case before, after }

enum SlotStepID: Equatable {
    case info, mode                                                          // once
    case pointer(PointerRead), select(UInt16), restore
    case name(SlotMoment), field(SlotField, SlotMoment)
    case writeName, verifyName, write(SlotField), verify(SlotField)
    case describeSettings, downloadSettings
}

struct SlotStep {
    let id: SlotStepID, op: Op, params: [UInt32]
    var wait = 0.0, timeout = 10.0
    /// The slot the pointer has to be on.
    var slot: UInt16 = 0

    static func get(_ id: SlotStepID, _ prop: UInt32, slot: UInt16 = 0, wait: Double = 0) -> SlotStep {
        SlotStep(id: id, op: .getDevicePropValue, params: [prop], wait: wait, slot: slot)
    }
    static func set(_ id: SlotStepID, _ prop: UInt32, slot: UInt16 = 0) -> SlotStep {
        SlotStep(id: id, op: .setDevicePropValue, params: [prop], slot: slot)
    }
}

let afterPointer = 0.1, afterWrite = 0.02     // pauses in seconds, as in the tests on the camera

enum SlotJob {
    case readAll, write(SlotChange), backup

    /// The complete list of commands, fixed before the first one is sent.
    var steps: [SlotStep] {
        func contents(_ n: UInt16, _ m: SlotMoment) -> [SlotStep] {
            [.get(.name(m), propSlotName, slot: n)] + SlotField.allCases.map { .get(.field($0, m), $0.rawValue, slot: n) }
        }
        func moveTo(_ n: UInt16) -> [SlotStep] {
            [.set(.select(n), propPointer, slot: n), .get(.pointer(.moved), propPointer, slot: n, wait: afterPointer)]
        }
        let start = SlotStep.get(.pointer(.original), propPointer)
        let end = [SlotStep.set(.restore, propPointer), .get(.pointer(.restored), propPointer, wait: afterPointer)]
        switch self {
        case .readAll: return [start] + slotNumbers.flatMap { moveTo($0) + contents($0, .before) } + end
        case .write(let c):
            let n = c.slot, check = SlotStep.get(.pointer(.beforeWrite), propPointer, slot: n)
            let name: [SlotStep] = c.writesName ? [check, .set(.writeName, propSlotName, slot: n), .get(.verifyName, propSlotName, slot: n, wait: afterWrite)] : []
            let fields = c.writes.flatMap { [check, .set(.write($0), $0.rawValue, slot: n), .get(.verify($0), $0.rawValue, slot: n, wait: afterWrite)] }
            return [start] + moveTo(n) + contents(n, .before) + name + fields + [.get(.pointer(.still), propPointer, slot: n)] + contents(n, .after) + end
        case .backup:
            return [SlotStep(id: .describeSettings, op: .getObjectInfo, params: [settingsHandle]),
                    SlotStep(id: .downloadSettings, op: .getObject, params: [settingsHandle], timeout: 60)]
        }
    }
}

struct SlotGate {
    let allowUnproven: Bool
    private(set) var steps = [
        SlotStep(id: .info, op: .getDeviceInfo, params: [], timeout: 5), SlotStep(id: .mode, op: .getDevicePropValue, params: [propUSBMode], timeout: 5)]
    private(set) var job: SlotJob?
    private(set) var position = 0
    private(set) var unconfirmed = false, inFlight = false, closed = false

    // Conditions that must have been confirmed earlier in this session.
    var deviceConfirmed = false             // FUJIFILM X-T5 with the firmware the slots were tried on
    var modeConfirmed = false               // USB mode is 6
    var known: [UInt16: SlotState] = [:]    // slots read completely in this session
    var selected: UInt16?                   // the pointer when all slots were last read
    // Conditions of the current job.
    var original: UInt16?                   // the pointer when the job began
    var pointerAt: UInt16?                  // where the last reading saw the pointer; nil since it was last moved
    var contentsConfirmed = false           // name and all 23 fields are still those the change was made for
    var recheckedPointer = false            // the pointer was read since the last write
    var settingsDescribed = false
    private(set) var pointerSent = false    // the pointer may be somewhere else than at the start of the job
    private(set) var pointerAccepted = false
    private(set) var isRestoring = false
    private(set) var sentWrites: [SlotStepID] = []

    init(allowUnproven: Bool) { self.allowUnproven = allowUnproven }

    var current: SlotStep? { position < steps.count ? steps[position] : nil }
    var isIdle: Bool { current == nil && !unconfirmed && !inFlight && !closed }
    var change: SlotChange? { if case .write(let c)? = job { return c } else { return nil } }

    mutating func begin(_ next: SlotJob) throws {
        guard isIdle, deviceConfirmed, modeConfirmed else { throw GuardRefusal(reason: "not ready") }
        if case .write(let c) = next {
            guard let selected, let read = known[c.slot] else { throw GuardRefusal(reason: "the slot was not read in this session") }
            guard read == c.before else { throw GuardRefusal(reason: "not what was read in this session") }
            if let problem = c.problem(selected: selected, allowUnproven: allowUnproven) { throw GuardRefusal(reason: problem) }
        }
        job = next
        steps = next.steps
        position = 0
        original = nil; pointerAt = nil; contentsConfirmed = false; recheckedPointer = false; settingsDescribed = false
        pointerSent = false; pointerAccepted = false; sentWrites = []
    }

    /// The only data this program can send in this job. The guard rebuilds it and compares.
    func expectedData(_ step: SlotStep) -> Data? {
        switch step.id {
        case .select(let n): return Data(littleEndian(n))
        case .restore: return original.map { Data(littleEndian($0)) }
        case .writeName: return change?.after.name
        case .write(let f): return change?.after.values[f].map { Data(littleEndian($0)) }
        default: return step.op == .setDevicePropValue ? nil : Data()
        }
    }

    /// Layer 1: can this command, with this data, be on the list at all?
    static func isListed(code: UInt16, params: [UInt32], data: Data) -> Bool {
        guard let op = Op(rawValue: code) else { return false }
        switch op {
        case .getDeviceInfo: return params.isEmpty && data.isEmpty
        case .getDevicePropValue:
            return params.count == 1 && data.isEmpty && ([propUSBMode, propPointer, propSlotName].contains(params[0]) || SlotField(rawValue: params[0]) != nil)
        case .setDevicePropValue:
            guard params.count == 1 else { return false }
            if params[0] == propSlotName { return slotName(data).map { isWritableName($0) && Data(ptpString($0)) == data } ?? false }
            guard let v = value16(data) else { return false }
            return params[0] == propPointer ? slotNumbers.contains(v) : SlotField(rawValue: params[0])?.writable.contains(v) ?? false
        case .getObjectInfo, .getObject: return params == [settingsHandle] && data.isEmpty
        case .getObjectHandles, .deleteObject, .announceRaf, .uploadRaf: return false
        }
    }

    /// Layers 1 to 4, as in Gate. Throws, and nothing is sent, unless every check passes.
    mutating func authorize(code: UInt16, params: [UInt32], data: Data) throws {
        func require(_ ok: Bool, _ reason: String) throws { if !ok { throw GuardRefusal(reason: reason) } }
        guard SlotGate.isListed(code: code, params: params, data: data), let op = Op(rawValue: code) else {
            throw GuardRefusal(reason: "not on the allow-list")
        }
        // Layer 2: conditions confirmed earlier.
        try require(!closed, "session is already ending")
        try require(!inFlight, "another command is still unanswered")
        try require(!unconfirmed, "the previous step was not confirmed as good")
        try require(op == .getDeviceInfo || deviceConfirmed, "camera not confirmed as X-T5")
        try require(op == .getDeviceInfo || params == [propUSBMode] || modeConfirmed, "USB mode not confirmed")
        if op == .getObject { try require(settingsDescribed, "settings file not described") }
        if op == .setDevicePropValue { try require(original != nil, "the pointer was not read first") }
        if op == .setDevicePropValue && params != [propPointer] {
            guard let c = change, let selected else { throw GuardRefusal(reason: "no change was asked for") }
            try require(pointerAt == c.slot && pointerAccepted && !isRestoring, "the pointer is not confirmed on the slot")
            try require(contentsConfirmed && known[c.slot] == c.before, "the slot was not confirmed unchanged")
            try require(recheckedPointer, "the pointer was not read right before")
            if let problem = c.problem(selected: selected, allowUnproven: allowUnproven) { throw GuardRefusal(reason: problem) }
        }
        // Layer 3: exactly the next step.
        guard let step = current, step.op == op, step.params == params else { throw GuardRefusal(reason: "not the next step") }
        // Layer 4: exactly the planned data.
        guard let expected = expectedData(step), expected == data else { throw GuardRefusal(reason: "data is not the planned data") }
        switch step.id {
        case .select: pointerSent = true; pointerAccepted = false; pointerAt = nil
        case .restore: pointerAt = nil
        case .write, .writeName:
            try require(!sentWrites.contains(step.id), "a second write is never allowed")
            sentWrites.append(step.id)
            recheckedPointer = false
        default: break
        }
        unconfirmed = true
        inFlight = true
    }

    mutating func answered() { inFlight = false }
    mutating func close() { closed = true }
    mutating func confirm() {
        guard unconfirmed && !inFlight else { return }
        if case .select? = current?.id { pointerAccepted = true }
        unconfirmed = false
        position += 1
    }
    /// After certain failures the pointer is put back once, and nothing else happens. See afterFailure().
    mutating func skipToRestore() -> Bool {
        guard pointerSent, pointerAccepted, !isRestoring, !inFlight, !closed, let at = steps.firstIndex(where: { $0.id == .restore }), at > position else { return false }
        isRestoring = true
        unconfirmed = false
        position = at
        return true
    }
}
