// filmsimulationstudio-develop: lets a FUJIFILM X-T5 in the USB mode "USB RAW CONV./BACKUP RESTORE" develop one RAF.
//
//   --develop FILE.RAF        one session for one RAF; ends when standard input ends
//   --slots                   one session for the custom settings C1 to C7; ends when standard input ends
//   --slots --allow-unproven  the same, but fields may be written that have never been written on a real camera. Only for the
//                             supervised test in scripts/slot-fieldtest.mts; the app never uses it
//   --slot-table              prints the fields of a slot, their values and what is proven as JSON, no device access
//   --selftest                tests everything below with a simulated camera, no device access
//   --table                   prints the look settings with their profile cells as JSON, no device access
//   --sample-raf FILE SEED    writes a synthetic file for tests and screenshots, no device access
//
// Standard input, one JSON object per line:  {"id":1,"kind":"small-jpeg","settings":"film=velvia,highlight=1","out":"/path/x.JPG"}
// Standard output, one JSON object per line: {"event":"uploading"|"ready"|"rendered"|"refused"|"stopped"|"closed", ...}
// With --slots, in:  {"id":1,"kind":"slots.read"} | {"id":2,"kind":"settings.backup","out":"/path/x.dat"} |
//                    {"id":3,"kind":"slot.write","slot":2,"expected":{"nameBytes":"..","bytes":".."},"values":[[53664,10]],"name":"X"}
//               out: "ready"|"progress"|"slot"|"slotsRead"|"slotWritten"|"settingsSaved"|"refused"|"stopped"|"closed", see slotReport()
// Standard error: a log without file names, without serial number.
//
// With FSS_FAKE_CAMERA set to anything, a simulated camera is used and AppleLink is never created. FSS_FAKE_SLOTS names a file
// that keeps its custom settings from one session to the next.
//
// Files: settings (what can be asked), guard (which commands may leave, and when), profile (the bytes written),
// ptp (packing), results (files and their checks), session (the sequence), link (ImageCaptureCore), fake, selftest.
// Custom settings: slots (fields, values, what is proven), slotsession (the sequence and the stop rule), slotfake, slotselftest.
import Foundation

func write(_ text: String, to fd: Int32) {
    let bytes = Array((text + "\n").utf8)
    var done = 0
    while done < bytes.count {
        let n = bytes[done...].withUnsafeBytes { Foundation.write(fd, $0.baseAddress!, $0.count) }
        if n <= 0 { return }          // the app is gone; the session still ends properly
        done += n
    }
}
func send(_ object: [String: Any]) {
    let data = try! JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes])
    write(String(decoding: data, as: UTF8.self), to: 1)
}
func say(_ text: String) { write(text, to: 1) }
let startTime = DispatchTime.now().uptimeNanoseconds
func seconds() -> Double { Double(DispatchTime.now().uptimeNanoseconds - startTime) / 1e9 }
func log(_ text: String) { write(String(format: "%8.3f  ", seconds()) + text, to: 2) }

func report(_ event: Event) {
    switch event {
    case .uploading: send(["event": "uploading"])
    case .ready(let model, let firmware, let p):
        send(["event": "ready", "model": printable(model), "firmware": printable(firmware), "cells": Field.allCases.map { [$0.rawValue, Int($0.value(p))] }])
    case .rendered(let r):
        send(["event": "rendered", "id": r.id, "file": r.file, "bytes": r.bytes, "width": r.width, "height": r.height, "ms": r.milliseconds, "warnings": r.warnings])
    case .refused(let id, let reason): send(["event": "refused", "id": id, "reason": reason])
    case .stopped(let code, let reason, let powerCycle): send(["event": "stopped", "code": code.rawValue, "reason": reason, "powerCycle": powerCycle])
    case .closed: send(["event": "closed"])
    }
}

func slotJSON(_ number: UInt16, _ s: SlotState) -> [String: Any] {
    ["slot": Int(number), "name": printable(slotName(s.name) ?? ""), "nameBytes": hexBytes(s.name), "bytes": hexBytes(s.bytes),
     "values": SlotField.allCases.map { [Int($0.rawValue), Int(s.values[$0] ?? 0)] }]
}
func provenJSON() -> [String: Any] {
    ["fields": ProvenOnCamera.fields.map { Int($0.rawValue) }.sorted(), "name": ProvenOnCamera.name, "selectedSlot": ProvenOnCamera.selectedSlot]
}
func slotReport(_ event: SlotEvent) {
    switch event {
    case .ready(let model, let firmware): send(["event": "ready", "model": printable(model), "firmware": printable(firmware), "proven": provenJSON()])
    case .progress(let id, let done, let total): send(["event": "progress", "id": id, "done": done, "total": total])
    case .slot(let id, let slot, let state): send(["event": "slot", "id": id].merging(slotJSON(slot, state)) { a, _ in a })
    case .slotsRead(let id, let pointer): send(["event": "slotsRead", "id": id, "pointer": Int(pointer)])
    case .slotWritten(let id, let slot, let state, let written):
        send(["event": "slotWritten", "id": id, "written": written.map { Int($0) }].merging(slotJSON(slot, state)) { a, _ in a })
    case .settingsSaved(let id, let file, let bytes): send(["event": "settingsSaved", "id": id, "file": file, "bytes": bytes])
    case .refused(let id, let reason): send(["event": "refused", "id": id, "reason": reason])
    case .stopped(let code, let reason, let powerCycle, let o):
        var object: [String: Any] = ["event": "stopped", "code": code.rawValue, "reason": reason, "powerCycle": powerCycle, "written": o.written.map { Int($0) }]
        object["refused"] = o.refused.map { Int($0) }
        object["uncertain"] = o.uncertain.map { Int($0) }
        object["pointerBack"] = o.pointerBack
        send(object)
    case .closed: send(["event": "closed"])
    }
}

let environment = ProcessInfo.processInfo.environment
let isFake = !(environment["FSS_FAKE_CAMERA"] ?? "").isEmpty
let lockFile = NSTemporaryDirectory() + "/filmsimulationstudio-develop.lock"      // one session at a time, whatever its job

/// The only place that creates one.
func realLink() -> AppleLink? { isFake ? nil : AppleLink(log: log) }

/// Hands every line of standard input to `command`, starts the session, and returns only when the process ends.
/// Being asked to end never interrupts work that has begun.
func run(_ session: SessionDriver, _ appleLink: AppleLink?, _ command: @escaping (String) -> Void, begin: () -> Void) -> Never {
    Thread.detachNewThread {
        while let line = readLine() { DispatchQueue.main.async { command(line) } }
        DispatchQueue.main.async { session.close() }
    }
    let signals = [SIGINT, SIGTERM, SIGHUP].map { number -> DispatchSourceSignal in
        signal(number, SIG_IGN)
        let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
        source.setEventHandler { session.close() }
        source.resume()
        return source
    }
    let awake = ProcessInfo.processInfo.beginActivity(options: [.userInitiated, .idleSystemSleepDisabled], reason: "camera session")
    if let appleLink {
        appleLink.session = session
        appleLink.start()
    } else {
        log("SIMULATED CAMERA")
        begin()
    }
    withExtendedLifetime((appleLink, session, signals, awake)) { RunLoop.main.run() }
    exit(1)
}

/// Runs one camera session for one RAF, then exits.
func develop(_ path: String) -> Never {
    signal(SIGPIPE, SIG_IGN)
    func refuse(_ code: StopCode, _ reason: String) -> Never {
        report(.stopped(code, reason: reason, powerCycle: false))
        report(.closed)
        exit(1)
    }
    let raf: Data
    do { raf = try loadRaf(path) } catch { refuse(.raf, (error as? Refusal)?.reason ?? "unknown") }
    if !isFake, let code = takeLock(lockFile) { refuse(code, code == .busy ? "another helper is still running" : "the lock file cannot be used") }
    var settings = ""
    let fakeLink = isFake ? demoCamera(raf: raf, speed: Double(environment["FSS_FAKE_SPEED"] ?? "") ?? 1, settings: { settings }) : nil
    let appleLink = realLink()
    let session = Session(
        raf: raf, link: fakeLink ?? appleLink!, save: { savePrivately($1, to: $0 + ".unverified") },
        publish: { renamex_np($0 + ".unverified", $0, UInt32(RENAME_EXCL)) == 0 ? nil : "could not rename the file (errno \(errno))" },
        now: seconds, schedule: { s, f in DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: f) },
        log: log, emit: report, exitWith: { exit($0) })

    func command(_ line: String) {
        guard let c = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any], let id = c["id"] as? Int else { return }
        do {
            guard let kind = (c["kind"] as? String).flatMap(Render.Kind.init), let text = c["settings"] as? String, let out = c["out"] as? String else {
                throw Refusal(reason: "not understood")
            }
            let render = try Render(kind, text), target = try checkOutputPath(out)
            settings = text
            session.render(id: id, render, out: target)
        } catch { report(.refused(id: id, reason: (error as? Refusal)?.reason ?? "unknown")) }
    }
    run(session, appleLink, command) {
        let fault = environment["FSS_FAKE_FAULT"] ?? ""         // a stop code, or "render2": the second development fails
        fakeLink!.failingRender = fault.hasPrefix("render") ? Int(fault.dropFirst(6)) : nil
        if let code = StopCode(rawValue: fault) { session.stop(code, code == .apps ? "preview,photos" : "simulated") } else { session.begin() }
    }
}

/// One line of standard input for a slot session. Throws when it is not understood.
func slotChange(_ c: [String: Any]) throws -> SlotChange {
    guard let slot = c["slot"] as? Int, slotNumbers.contains(UInt16(clamping: slot)), let expected = c["expected"] as? [String: String],
          let name = expected["nameBytes"].flatMap(bytes(fromHex:)), let fields = expected["bytes"].flatMap(bytes(fromHex:)),
          let before = SlotState(name: name, bytes: fields), let pairs = c["values"] as? [[Int]] else { throw Refusal(reason: "not understood") }
    var values: SlotValues = [:]
    for pair in pairs {
        guard pair.count == 2, let field = UInt32(exactly: pair[0]).flatMap(SlotField.init), let v = UInt16(exactly: pair[1]), values[field] == nil else {
            throw Refusal(reason: "not understood")
        }
        values[field] = v
    }
    guard c["name"] == nil || c["name"] is String else { throw Refusal(reason: "not understood") }
    return SlotChange(slot: UInt16(slot), before: before, values: values, name: c["name"] as? String)
}

/// Runs one camera session for the custom settings, then exits.
func slots(allowUnproven: Bool) -> Never {
    signal(SIGPIPE, SIG_IGN)
    if !isFake, let code = takeLock(lockFile) {
        slotReport(.stopped(code, reason: code == .busy ? "another helper is still running" : "the lock file cannot be used", powerCycle: false, SlotOutcome()))
        slotReport(.closed)
        exit(1)
    }
    let fault = environment["FSS_FAKE_FAULT"] ?? ""             // a stop code, or see slotFault()
    let fakeLink = isFake ? demoSlotCamera(speed: Double(environment["FSS_FAKE_SPEED"] ?? "") ?? 1, state: environment["FSS_FAKE_SLOTS"], fault: fault) : nil
    let appleLink = realLink()
    if allowUnproven { log("UNPROVEN WRITES ALLOWED: supervised test") }
    let session = SlotSession(
        link: fakeLink ?? appleLink!, allowUnproven: allowUnproven, save: { savePrivately($1, to: $0) },
        schedule: { s, f in DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: f) }, log: log, emit: slotReport, exitWith: { exit($0) })
    func command(_ line: String) {
        guard let c = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any], let id = c["id"] as? Int else { return }
        do {
            switch c["kind"] as? String {
            case "slots.read": session.readAll(id: id)
            case "slot.write": session.write(id: id, try slotChange(c))
            case "settings.backup":
                guard let out = c["out"] as? String else { throw Refusal(reason: "not understood") }
                session.backup(id: id, out: try checkOutputPath(out))
            default: throw Refusal(reason: "not understood")
            }
        } catch { slotReport(.refused(id: id, reason: (error as? Refusal)?.reason ?? "unknown")) }
    }
    run(session, appleLink, command) {
        if let code = StopCode(rawValue: fault) { session.stop(code, code == .apps ? "preview,photos" : "simulated") } else { session.begin() }
    }
}

let arguments = Array(CommandLine.arguments.dropFirst())
switch (arguments.first, arguments.count) {
case ("--develop", 2): develop(arguments[1])
case ("--slots", 1): slots(allowUnproven: false)
case ("--slots", 2) where arguments[1] == "--allow-unproven": slots(allowUnproven: true)
case ("--slot-table", 1):
    send(["proven": provenJSON(), "order": SlotField.writeOrder.map { Int($0.rawValue) },
          "values": Dictionary(uniqueKeysWithValues: SlotField.allCases.map { (hexBytes(Data(littleEndian($0.rawValue).prefix(2).reversed())), $0.writable.map { Int($0) }.sorted()) })])
case ("--selftest", 1): exit(selfTest())
case ("--table", 1):
    let table = EditKey.allCases.map { key in
        (key.rawValue, Dictionary(uniqueKeysWithValues: EditKey.tables[key]!.map { v in (v.name, v.cells.map { [$0.field.rawValue, Int($0.value)] }) }))
    }
    send(Dictionary(uniqueKeysWithValues: table))
case ("--sample-raf", 3):
    guard let seed = Int(arguments[2]), (0...999).contains(seed), let out = try? checkOutputPath(arguments[1]),
          (try? sampleRaf(seed: seed).write(to: URL(fileURLWithPath: out), options: .withoutOverwriting)) != nil else { say("could not write the sample"); exit(1) }
default:
    say("Usage: --develop FILE.RAF | --slots | --slot-table | --selftest | --table | --sample-raf FILE SEED")
    exit(arguments.isEmpty ? 0 : 2)
}
