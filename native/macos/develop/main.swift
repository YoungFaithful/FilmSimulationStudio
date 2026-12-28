// filmsimulationstudio-develop: lets a FUJIFILM X-T5 in the USB mode "USB RAW CONV./BACKUP RESTORE" develop one RAF.
//
//   --develop FILE.RAF        one session for one RAF; ends when standard input ends
//   --selftest                tests everything below with a simulated camera, no device access
//   --table                   prints the look settings with their profile cells as JSON, no device access
//   --sample-raf FILE SEED    writes a synthetic file for tests and screenshots, no device access
//
// Standard input, one JSON object per line:  {"id":1,"kind":"small-jpeg","settings":"film=velvia,highlight=1","out":"/path/x.JPG"}
// Standard output, one JSON object per line: {"event":"uploading"|"ready"|"rendered"|"refused"|"stopped"|"closed", ...}
// Standard error: a log without file names, without serial number.
//
// With FSS_FAKE_CAMERA set to anything, a simulated camera is used and AppleLink is never created.
//
// Files: settings (what can be asked), guard (which commands may leave, and when), profile (the bytes written),
// ptp (packing), results (files and their checks), session (the sequence), link (ImageCaptureCore), fake, selftest.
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

/// Runs one camera session for one RAF, then exits.
func develop(_ path: String) -> Never {
    signal(SIGPIPE, SIG_IGN)
    let environment = ProcessInfo.processInfo.environment
    let isFake = !(environment["FSS_FAKE_CAMERA"] ?? "").isEmpty
    func refuse(_ code: StopCode, _ reason: String) -> Never {
        report(.stopped(code, reason: reason, powerCycle: false))
        report(.closed)
        exit(1)
    }
    let raf: Data
    do { raf = try loadRaf(path) } catch { refuse(.raf, (error as? Refusal)?.reason ?? "unknown") }
    if !isFake, let code = takeLock(NSTemporaryDirectory() + "/filmsimulationstudio-develop.lock") {
        refuse(code, code == .busy ? "another helper is still running" : "the lock file cannot be used")
    }
    var settings = ""
    let fakeLink = isFake ? demoCamera(raf: raf, speed: Double(environment["FSS_FAKE_SPEED"] ?? "") ?? 1, settings: { settings }) : nil
    let appleLink = isFake ? nil : AppleLink(log: log)            // the only place that creates one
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
    Thread.detachNewThread {
        while let line = readLine() { DispatchQueue.main.async { command(line) } }
        DispatchQueue.main.async { session.close() }
    }
    // Being asked to end never interrupts a development that has begun.
    let signals = [SIGINT, SIGTERM, SIGHUP].map { number -> DispatchSourceSignal in
        signal(number, SIG_IGN)
        let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
        source.setEventHandler { session.close() }
        source.resume()
        return source
    }
    let awake = ProcessInfo.processInfo.beginActivity(options: [.userInitiated, .idleSystemSleepDisabled], reason: "camera session")
    if let fakeLink {
        log("SIMULATED CAMERA")
        let fault = environment["FSS_FAKE_FAULT"] ?? ""         // a stop code, or "render2": the second development fails
        fakeLink.failingRender = fault.hasPrefix("render") ? Int(fault.dropFirst(6)) : nil
        if let code = StopCode(rawValue: fault) { session.stop(code, code == .apps ? "preview,photos" : "simulated") } else { session.begin() }
    } else {
        appleLink!.session = session
        appleLink!.start()
    }
    withExtendedLifetime((fakeLink, appleLink, session, signals, awake)) { RunLoop.main.run() }
    exit(1)
}

let arguments = Array(CommandLine.arguments.dropFirst())
switch (arguments.first, arguments.count) {
case ("--develop", 2): develop(arguments[1])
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
    say("Usage: --develop FILE.RAF | --selftest | --table | --sample-raf FILE SEED")
    exit(arguments.isEmpty ? 0 : 2)
}
