// The only place where operation codes exist: the list of allowed operations, the fixed order of steps, and the guard
// that checks every command immediately before it is handed to macOS. Other codes cannot be expressed and are named
// nowhere. Session open and close are left to macOS.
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
