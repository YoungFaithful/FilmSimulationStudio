// Tests of the custom settings: the table, the exact commands of every job, the gate, and every kind of failure at every
// command. Runs against the simulated camera with a simulated clock.
import Foundation

func slotSelfTest(_ check: (Bool, String) -> Void) {
    func u16(_ v: UInt16) -> Data { Data(littleEndian(v)) }
    func s16(_ v: Int) -> UInt16 { UInt16(bitPattern: Int16(v)) }
    let all = SlotField.allCases, sharp = SlotField.sharpness, base = fakeSlots()

    say("-- Custom settings: table and encodings")
    check(all.map(\.rawValue) == Array(0xD18E...0xD1A4) && !all.map(\.rawValue).contains(0xD1A5), "23 fields 0xD18E to 0xD1A4; the camera's live image size is not among them")
    check(ProvenOnCamera.fields == Set(SlotField.writeOrder).subtracting([.clarity]) && ProvenOnCamera.name && ProvenOnCamera.selectedSlot && ProvenOnCamera.firmware == "4.31", "proven so far: everything but clarity, the name and the selected slot too, firmware 4.31")
    let never: [SlotField] = [.imageSize, .quality, .lensOptimizer, .colourSpace]
    check(Set(SlotField.writeOrder) == Set(all).subtracting(never) && SlotField.writeOrder.count == 19, "19 fields have one place in the order of writing, the other four are never written")
    func isBefore(_ a: SlotField, _ b: SlotField) -> Bool { SlotField.writeOrder.firstIndex(of: a)! < SlotField.writeOrder.firstIndex(of: b)! }
    check(isBefore(.film, .colour) && isBefore(.film, .monoWarmCool) && isBefore(.rangePriority, .dynamicRange) && isBefore(.rangePriority, .highlight) && isBefore(.rangePriority, .shadow)
          && isBefore(.whiteBalance, .kelvin) && isBefore(.kelvin, .wbShiftRed) && isBefore(.kelvin, .wbShiftBlue), "a field is written after those that it depends on")
    // Written down a second time, as raw numbers.
    let truth: [SlotField: [Int]] = [
        .imageSize: [], .quality: [], .dynamicRange: [100, 200, 400, 0xFFFF], .rangePriority: [0, 1, 2, 0x8000], .film: Array(1...20),
        .monoWarmCool: (-18...18).map { $0 * 10 }, .monoMagentaGreen: (-18...18).map { $0 * 10 }, .grain: [1, 2, 3, 4, 5], .colourChrome: [1, 2, 3], .chromeBlue: [1, 2, 3], .smoothSkin: [1, 2, 3],
        .whiteBalance: [2, 4, 6, 8, 0x8001, 0x8002, 0x8003, 0x8006, 0x8007, 0x8020, 0x8021], .wbShiftRed: Array(-9...9), .wbShiftBlue: Array(-9...9),
        .kelvin: [2500, 2550, 2650, 2700, 2800, 2850, 2950, 3000, 3100, 3200, 3300, 3400, 3600, 3700, 3800, 4000, 4200, 4300, 4500, 4800, 5000, 5300, 5600, 5900, 6300, 6700, 7100, 7700, 8300, 9100, 10000],
        .highlight: [-20, -15, -10, -5, 0, 5, 10, 15, 20, 25, 30, 35, 40], .shadow: [-20, -15, -10, -5, 0, 5, 10, 15, 20, 25, 30, 35, 40],
        .colour: [-40, -30, -20, -10, 0, 10, 20, 30, 40], .sharpness: [-40, -30, -20, -10, 0, 10, 20, 30, 40],
        .noiseReduction: [0x8000, 0x7000, 0x4000, 0x3000, 0x2000, 0x1000, 0, 0x6000, 0x5000], .clarity: [-50, -40, -30, -20, -10, 0, 10, 20, 30, 40, 50],
        .lensOptimizer: [], .colourSpace: []]
    for f in all { check(f.writable == Set(truth[f]!.map { UInt16(truncatingIfNeeded: $0) }), "\(hex32(f.rawValue)): exactly \(truth[f]!.count) values may be written") }
    let set = Op.setDevicePropValue.rawValue, get = Op.getDevicePropValue.rawValue
    func listed(_ code: UInt16, _ params: [UInt32], _ d: Data = Data()) -> Bool { SlotGate.isListed(code: code, params: params, data: d) }
    check(all.allSatisfy { f in (0...0xFFFF).allSatisfy { v in listed(set, [f.rawValue], u16(UInt16(v))) == f.writable.contains(UInt16(v)) } }, "all 65536 values of every field: only those in the table pass the allow-list")
    check((0...0xFFFF).allSatisfy { listed(set, [propPointer], u16(UInt16($0))) == (1...7).contains($0) }, "slot pointer: only 1 to 7")
    check((0xD000...0xD3FF).allSatisfy { p in listed(get, [UInt32(p)]) == (p == 0xD16E || (0xD18C...0xD1A4).contains(p)) }, "readable: USB mode, pointer, name and the 23 fields, nothing else")
    check((0xD000...0xD3FF).filter { !(0xD18C...0xD1A4).contains($0) }.allSatisfy { p in [0, 1, 2, 10].allSatisfy { !listed(set, [UInt32(p)], u16($0)) } }, "no other property can be written, not the profile or the trigger either")
    let shapes: [[UInt32]] = [[], [0], [propPointer], allObjects]
    let sendable = (0...0xFFFF).filter { (code: Int) -> Bool in shapes.contains { p in listed(UInt16(code), p) || listed(UInt16(code), p, u16(1)) } }
    check(sendable == [0x1001, 0x1008, 0x1009, 0x1015, 0x1016], "of all operation codes only the five of this job can be sent")
    check([[1], [0, 0], [.max], []].allSatisfy { (p: [UInt32]) in !listed(0x1008, p) && !listed(0x1009, p) } && !listed(0x1008, [0], u16(1)), "of the camera's objects only the settings file can be asked for")
    check([Data(), Data([1]), Data([1, 0, 0]), Data([1, 0, 0, 0])].allSatisfy { !listed(set, [propPointer], $0) && !listed(set, [sharp.rawValue], $0) }, "a value of another length than two bytes is refused")
    check(u16(s16(-40)) == Data([0xD8, 0xFF]) && u16(s16(-15)) == Data([0xF1, 0xFF]) && u16(s16(10)) == Data([0x0A, 0]) && u16(s16(-9)) == Data([0xF7, 0xFF]) && u16(0x8007) == Data([7, 0x80]), "negative and large values: little-endian two's complement")
    let names: [(String, Bool)] = [("ST", true), ("A", true), ("SUNDAY WALK 2", true), (String(repeating: "W", count: 25), true), (String(repeating: "W", count: 26), false), ("", false), (" A", false), ("A ", false),
                                   ("Grün", false), ("A\tB", false), ("A\nB", false), ("A\u{0}", false), ("東", false), ("🙂", false), ("a~!#", true)]
    check(names.allSatisfy { isWritableName($0) == $1 && listed(set, [propSlotName], Data(ptpString($0))) == $1 }, "names: 1 to 25 printable ASCII characters, no space at the ends")
    check(Data(ptpString("ST")) == Data([3, 0x53, 0, 0x54, 0, 0, 0]) && slotName(Data([3, 0x53, 0, 0x54, 0, 0, 0])) == "ST" && slotName(Data([0])) == "", "a name is packed as count, UTF-16, end mark")
    check([Data(), Data([3, 0x53, 0, 0x54, 0]), Data([1, 0, 0, 9]), Data([27]) + Data(count: 54)].allSatisfy { slotName($0) == nil } && !listed(set, [propSlotName], Data([2, 0x53, 0, 0, 0, 0, 0]))
          && !listed(set, [propSlotName], Data([2, 0x53, 0, 0x54, 0])), "incomplete, too long or padded names are neither read nor written")
    check(base.allSatisfy { SlotState(name: $0.name, bytes: $0.bytes) == $0 } && SlotState(name: Data([0]), bytes: Data(count: 45)) == nil, "a slot survives the way into bytes and back")
    check(bytes(fromHex: "0aFF") == Data([10, 255]) && bytes(fromHex: "0") == nil && bytes(fromHex: "0g") == nil && hexBytes(Data([10, 255])) == "0AFF", "hexadecimal text")

    say("-- Custom settings: which changes are possible")
    func change(_ n: UInt16, _ v: SlotValues, name: String? = nil) -> SlotChange { SlotChange(slot: n, before: base[Int(n) - 1], values: v, name: name) }
    func problem(_ c: SlotChange, selected: UInt16 = 5, unproven: Bool = true) -> String? { c.problem(selected: selected, allowUnproven: unproven) }
    check(problem(change(1, [.sharpness: 10]), unproven: false) == nil && sharp.writable.subtracting([0]).allSatisfy { problem(change(1, [.sharpness: $0]), unproven: false) == nil }, "proven: sharpness, on a slot that is not selected")
    check(all.filter { $0 != .clarity }.allSatisfy { f in
        f.writable.allSatisfy { v in problem(change(1, [f: v]), unproven: false)?.hasPrefix("unproven") != true }
    }, "without the flag every field but clarity is open")
    check(SlotField.clarity.writable.allSatisfy { v in let c = change(1, [.clarity: v]); return c.writes.isEmpty || problem(c, unproven: false) == "unproven: 0x0000D1A2" || problem(c, unproven: false)?.hasPrefix("unproven") == true },
          "without the flag clarity cannot be written, whatever the value")
    check(problem(change(1, [.sharpness: 10], name: "NEW"), unproven: false) == nil && problem(change(5, [.sharpness: 10]), unproven: false) == nil
          && problem(change(5, [.sharpness: 10])) == nil, "a name and the selected slot are open too")
    check(problem(change(1, [.sharpness: 0])) == "nothing to write" && problem(change(5, [.grain: 1])) == "nothing to write" && problem(change(1, [:], name: "HARBOUR")) == "nothing to write", "equal values are nothing to write; grain off 7 equals 1")
    check([0, 8].allSatisfy { problem(SlotChange(slot: $0, before: base[0], values: [.sharpness: 10], name: nil)) == "no such slot" }, "there is no slot 0 or 8")
    let locks: [(UInt16, SlotValues, Bool)] = [
        (1, [.monoWarmCool: 10], false), (3, [.monoWarmCool: 10], true), (1, [.film: 12, .monoWarmCool: s16(-20)], true), (1, [.film: 10, .monoMagentaGreen: 10], false), (3, [.film: 1, .monoWarmCool: 10], false),
        (3, [.colour: 10], false), (1, [.colour: 10], true), (3, [.film: 1, .colour: 10], true), (1, [.film: 12, .colour: 10], false), (1, [.film: 10, .colour: 10], false),
        (5, [.highlight: 5], false), (5, [.shadow: 5], false), (5, [.dynamicRange: 100], false), (5, [.rangePriority: 0, .highlight: 5, .dynamicRange: 100], true), (1, [.rangePriority: 1, .shadow: 10], false),
        (1, [.kelvin: 5600], false), (6, [.kelvin: 5600], true), (1, [.whiteBalance: wbKelvin, .kelvin: 5600], true), (6, [.whiteBalance: 2, .kelvin: 5600], false), (1, [.whiteBalance: wbKelvin], true),
        (1, [.kelvin: 5601, .whiteBalance: wbKelvin], false), (1, [.whiteBalance: 0], false), (1, [.whiteBalance: 0x8008], false), (1, [.grain: 6], false), (1, [.sharpness: 5], false), (1, [.imageSize: 1], false)]
    for (n, v, ok) in locks { check((problem(change(n, v)) == nil) == ok, "slot \(n), \(v.map { "\(hex32($0.key.rawValue))=\($0.value)" }.sorted().joined(separator: " ")): \(ok ? "possible" : "refused")") }
    var odd = base[0]; odd.values[.kelvin] = 0
    check(SlotChange(slot: 1, before: odd, values: [.whiteBalance: wbKelvin], name: nil).problem(selected: 5, allowUnproven: true) != nil, "white balance Kelvin needs a colour temperature that can be written")
    check(change(1, [.whiteBalance: 4]).writes == [.whiteBalance, .wbShiftRed, .wbShiftBlue] && change(6, [.kelvin: 5600]).writes == [.kelvin, .wbShiftRed, .wbShiftBlue]
          && change(1, [.whiteBalance: 2]).writes.isEmpty, "a new white balance or Kelvin value is followed by both shifts, although they do not differ")
    check(change(1, [.clarity: 10, .film: 1, .sharpness: 10, .grain: 1]).writes == [.film, .grain, .sharpness, .clarity], "only what differs, in the fixed order")
    check(never.allSatisfy { f in (0...0xFFFF).allSatisfy { v in
        let c = change(1, [f: UInt16(v), .sharpness: 10])
        return problem(c)?.hasSuffix("is never written") ?? (c.changed == [.sharpness])
    } }, "image size, quality, lens optimizer and colour space: refused with every value, also in a supervised test and next to other fields")

    // Sessions
    struct Outcome { let camera: FakeSlotCamera; var sent: [(command: Data, out: Data)] = [], events: [SlotEvent] = [], closes = 0, code: Int32? = nil, time = 0.0 }
    enum Work { case read, write(SlotChange), backup }
    /// All jobs in one session, one after the other. The first job always follows "ready".
    func run(_ jobs: [Work], unproven: Bool = false, saveError: String? = nil, end: Bool = true, at: [(Double, (SlotSession) -> Void)] = [], _ change: (FakeSlotCamera) -> Void = { _ in }) -> Outcome {
        let clock = VirtualClock(), camera = FakeSlotCamera(schedule: clock.schedule)
        change(camera)
        var o = Outcome(camera: camera), waiting = jobs, id = 0
        var session: SlotSession!
        func more() {
            guard !waiting.isEmpty else { if end { session.close() }; return }
            id += 1
            switch waiting.removeFirst() {
            case .read: session.readAll(id: id)
            case .write(let c): session.write(id: id, c)
            case .backup: session.backup(id: id, out: "backup")
            }
        }
        session = SlotSession(link: camera, allowUnproven: unproven, save: { _, _ in saveError }, schedule: clock.schedule, log: { _ in }, emit: { e in
            o.events.append(e)
            switch e {
            case .ready, .slotsRead, .slotWritten, .settingsSaved, .refused: clock.schedule(0, more)
            default: break
            }
        }, exitWith: { o.code = $0 })
        for (t, f) in at { clock.schedule(t) { f(session) } }
        session.begin()
        clock.runAll()
        o.sent = camera.sent; o.closes = camera.closes; o.time = clock.now
        return o
    }
    func stop(_ o: Outcome) -> (code: StopCode, powerCycle: Bool, outcome: SlotOutcome)? {
        for case .stopped(let c, _, let p, let x) in o.events { return (c, p, x) }
        return nil
    }
    // The commands, written down independently of SlotJob.steps: G = get, S = set.
    func command(_ code: UInt16, _ params: [UInt32], _ d: Data = Data()) -> String { "\(hex(code)) \(params.map(hex32)) \(hexBytes(d))" }
    func G(_ p: UInt32) -> String { command(0x1015, [p]) }
    func S(_ p: UInt32, _ v: UInt16) -> String { command(0x1016, [p], u16(v)) }
    let opening = [command(0x1001, []), G(0xD16E)], contents = (UInt32(0xD18D)...0xD1A4).map(G), P = G(0xD18C)
    func reading(_ p: UInt16 = 5) -> [String] {
        var c = [P]
        for n in UInt16(1)...7 { c += [S(0xD18C, n), P] + contents }
        return c + [S(0xD18C, p), P]
    }
    func writing(_ n: UInt16, _ w: [(UInt32, Data)], p: UInt16 = 5) -> [String] {
        var c = [P, S(0xD18C, n), P] + contents
        for (prop, data) in w { c += [P, command(0x1016, [prop], data), G(prop)] }
        c += [P] + contents
        return c + [S(0xD18C, p), P]
    }
    func lines(_ o: Outcome) -> [String] {
        o.sent.map { s -> String in
            var r = Reader(s.command)
            _ = r.int(UInt32.self); _ = r.int(UInt16.self)
            let code = r.int(UInt16.self) ?? 0
            _ = r.int(UInt32.self)
            var params: [UInt32] = []
            while let p = r.int(UInt32.self) { params.append(p) }
            return command(code, params, s.out)
        }
    }
    func wentWell(_ o: Outcome, _ script: [String]) -> Bool { lines(o) == script && o.closes == 1 && o.code == 0 && stop(o) == nil }

    say("-- Custom settings: the commands")
    let r0 = opening + reading(), plus = change(1, [.sharpness: 10]), minus = change(2, [.sharpness: s16(-40)])
    var o = run([.read])
    check(wentWell(o, r0) && r0.count == 187 && o.camera.pointer == 5 && o.camera.slots == base, "slots.read: 2 commands to open, then 185: pointer, seven times (set, read back, name, 23 fields), pointer back")
    var seen: [SlotState] = []
    for case .slot(_, _, let s) in o.events { seen.append(s) }
    check(seen == base, "the seven slots arrive as they are")
    check((UInt16(1)...7).allSatisfy { p in let o = run([.read]) { $0.pointer = p }; return wentWell(o, opening + reading(p)) && o.camera.pointer == p }, "the pointer ends where it was, from each of the seven slots")
    o = run([.read, .write(plus)])
    let w1 = writing(1, [(0xD1A0, Data([0x0A, 0]))])
    check(wentWell(o, r0 + w1) && w1.count == 57, "slot.write, sharpness: 57 commands, one of them the write")
    check(o.camera.slots[0].values[.sharpness] == 10 && Array(o.camera.slots.dropFirst()) == Array(base.dropFirst()) && o.camera.slots[0].values.filter { $0.key != sharp } == base[0].values.filter { $0.key != sharp },
          "afterwards one value of one slot is different")
    o = run([.read, .write(minus), .write(SlotChange(slot: 2, before: minus.after, values: [.sharpness: s16(-10)], name: nil))])
    check(wentWell(o, r0 + writing(2, [(0xD1A0, Data([0xD8, 0xFF]))]) + writing(2, [(0xD1A0, Data([0xF6, 0xFF]))])) && o.camera.slots == base, "written and put back in the same session, without reading everything again")
    let big = change(1, [.film: 12, .rangePriority: 0, .whiteBalance: wbKelvin, .kelvin: 5600, .grain: 1, .monoWarmCool: s16(-20), .highlight: 15, .clarity: s16(-30), .noiseReduction: 0], name: "EVENING")
    o = run([.read, .write(big)], unproven: true)
    let order: [(UInt32, Data)] = [(0xD18D, Data(ptpString("EVENING"))), (0xD192, u16(12)), (0xD193, u16(s16(-20))), (0xD195, u16(1)), (0xD199, u16(0x8007)), (0xD19C, u16(5600)), (0xD19A, u16(2)), (0xD19B, u16(s16(-4))),
                                   (0xD19D, u16(15)), (0xD1A1, u16(0)), (0xD1A2, u16(s16(-30)))]
    check(wentWell(o, r0 + writing(1, order)) && o.camera.slots[0] == big.after, "with the flag: name first, then the fields in their order, shifts after the white balance: \(54 + 3 * order.count) commands")
    o = run([.write(plus)])
    check(wentWell(o, opening) && o.events.contains { if case .refused = $0 { return true } else { return false } }, "a write without reading in the same session is refused, nothing is sent")
    o = run([.read, .write(SlotChange(slot: 1, before: base[1], values: [.sharpness: 10], name: nil))])
    check(wentWell(o, r0), "a write that expects something else than what was read is refused, nothing is sent")
    for (what, c) in [("clarity", change(1, [.clarity: s16(-30)])), ("nothing", change(1, [:]))] {
        check(wentWell(run([.read, .write(c)]), r0), "write of \(what) without the flag: refused, nothing is sent")
    }
    let backup = [command(0x1008, [0]), command(0x1009, [0])]
    o = run([.backup, .read])
    check(wentWell(o, opening + backup + reading()) && o.events.contains { if case .settingsSaved(_, "backup", 38780) = $0 { return true } else { return false } }, "settings.backup: 2 commands, file saved, the session goes on")

    say("-- Custom settings: failures")
    func isEnd(_ o: Outcome, _ code: StopCode, _ script: [String], closes: Int, powerCycle: Bool) -> Bool {
        lines(o) == script && o.closes == closes && o.code == 1 && stop(o)?.code == code && stop(o)?.powerCycle == powerCycle
    }
    let home = [S(0xD18C, 5), P]
    let jobs: [(String, [Work], [String])] = [("read", [.read], r0), ("write", [.read, .write(plus)], r0 + w1), ("backup", [.backup], opening + backup)]
    let kinds: [(String, FakeSlotCamera.Fault, StopCode)] = [
        ("busy", .code(0x2019), .camera), ("general error", .code(0x2002), .camera), ("access denied", .code(0x200F), .camera), ("no response", .emptyResponse, .camera), ("short response", .badResponse, .camera),
        ("error from macOS", .macError, .camera), ("error without response", .macErrorEmpty, .camera), ("no answer", .silent, .timeout), ("late answer", .late(500), .timeout)]
    for (name, work, script) in jobs {
        for (kind, fault, code) in kinds {
            let bad = (1...script.count).filter { at in !isEnd(run(work) { $0.faults[at] = fault }, code, Array(script.prefix(at)), closes: 0, powerCycle: true) }
            check(bad.isEmpty, "\(name), \(kind) at each of the \(script.count) commands: nothing more is sent, not even a close" + (bad.isEmpty ? "" : ", wrong at \(bad)"))
        }
        // A clear refusal counts as such only for the write itself.
        for refusal: UInt16 in [0x201C, 0x2005] {
            let bad = (1...script.count).filter { at in
                let o = run(work) { $0.faults[at] = .code(refusal) }
                if name == "write" && at == 187 + 29 { return !(isEnd(o, .slotRefused, Array(script.prefix(at)) + home, closes: 1, powerCycle: false) && stop(o)?.outcome == SlotOutcome(refused: 0xD1A0, pointerBack: true) && o.camera.slots == base) }
                return !isEnd(o, .camera, Array(script.prefix(at)), closes: 0, powerCycle: true)
            }
            check(bad.isEmpty, "\(name), \(hex(refusal)) at each command: the pointer is put back only after the refused write" + (bad.isEmpty ? "" : ", wrong at \(bad)"))
        }
        // Short data with a good response.
        let bad = (1...script.count).filter { at in
            let o = run(work) { $0.faults[at] = .data(Data([1])) }
            if at == 2 { return !isEnd(o, .mode, Array(script.prefix(2)), closes: 1, powerCycle: false) }
            return !isEnd(o, .camera, Array(script.prefix(at)), closes: 0, powerCycle: true)
        }
        check(bad.isEmpty, "\(name), one byte of data at each command: nothing more is sent" + (bad.isEmpty ? "" : ", wrong at \(bad)"))
    }
    // A wrong value with a good response: put back once, closed, no power cycle.
    let first = 187 + 1
    var wrong: [Int] = []
    for i in 1..<w1.count where w1[i].hasPrefix("0x1015") {     // the first reading is where the pointer goes back to
        let at = first + i, isName = w1[i] == G(0xD18D), value: UInt16 = w1[i] == P ? 3 : 0x1234
        let o = run([.read, .write(plus)]) { $0.faults[at] = .data(isName ? Data(ptpString("OTHER")) : u16(value)) }
        let head = Array((r0 + w1).prefix(at)), s = stop(o)
        switch i {
        case w1.count - 1: if !isEnd(o, .camera, head, closes: 0, powerCycle: true) { wrong.append(at) }
        case 2, 27, 30: if !isEnd(o, .slotPointer, head + home, closes: 1, powerCycle: false) { wrong.append(at) }
        case 3...26: if !(isEnd(o, .slotChanged, head + home, closes: 1, powerCycle: false) && s?.outcome == SlotOutcome(pointerBack: true) && o.camera.slots == base) { wrong.append(at) }
        case 29: if !(isEnd(o, .slotDiffers, head + home, closes: 1, powerCycle: false) && s?.outcome == SlotOutcome(uncertain: 0xD1A0, pointerBack: true)) { wrong.append(at) }
        default: if !(isEnd(o, .slotDiffers, head + home, closes: 1, powerCycle: false) && s?.outcome == SlotOutcome(written: [0xD1A0], pointerBack: true)) { wrong.append(at) }
        }
    }
    check(wrong.isEmpty, "write, a wrong value at each reading: the pointer is put back once, then closed; what was written is reported" + (wrong.isEmpty ? "" : ", wrong at \(wrong)"))
    let moved = (UInt16(1)...7).filter { n in let at = 2 + 1 + 26 * (Int(n) - 1) + 2; return !isEnd(run([.read]) { $0.faults[at] = .data(u16(n % 7 + 1)) }, .slotPointer, Array(r0.prefix(at)) + home, closes: 1, powerCycle: false) }
    check(moved.isEmpty, "read, the pointer does not follow at one of the slots: put back once, closed")
    check([0, 8, 0xFFFF].allSatisfy { v in [3, 5, 187, 188, 190, 215, 218].allSatisfy { at in isEnd(run([.read, .write(plus)]) { $0.faults[at] = .data(u16(v)) }, .camera, Array((r0 + w1).prefix(at)), closes: 0, powerCycle: true) } },
          "a pointer outside 1 to 7 at any reading: nothing more is sent")
    // Failures while the pointer is being put back.
    let head = Array((r0 + w1).prefix(first + 28))
    for (kind, fault, code) in kinds {
        check([1, 2].allSatisfy { k in isEnd(run([.read, .write(plus)]) { $0.refusing[0xD1A0] = 0x201C; $0.faults[first + 28 + k] = fault }, code, head + home.prefix(k), closes: 0, powerCycle: true) }, "\(kind) while the pointer is put back: nothing more is sent")
    }
    check(isEnd(run([.read, .write(plus)]) { $0.refusing[0xD1A0] = 0x201C; $0.faults[first + 30] = .data(u16(2)) }, .camera, head + home, closes: 0, powerCycle: true), "the pointer is not back where it was: nothing more is sent")
    // Real behaviour rather than a changed answer.
    o = run([.read, .write(plus)]) { $0.stuck = [0xD1A0] }
    check(isEnd(o, .slotDiffers, Array((r0 + w1).prefix(first + 29)) + home, closes: 1, powerCycle: false) && o.camera.slots == base, "a value that does not stick is noticed right after the write")
    o = run([.read, .write(plus)]) { $0.stuck = [0xD18C]; $0.pointer = 1 }
    check(stop(o)?.code == .slotPointer && o.sent.count == 2 + 1 + 26 + 2 + 2, "a pointer that does not move is noticed at the first slot that is not the current one")
    let turns = (0..<w1.count).filter { i in
        let o = run([.read, .write(plus)]) { $0.interfere = { c, n in if n == first + i { c.pointer = c.pointer % 7 + 1 } } }
        let others = o.camera.slots.dropFirst() == base.dropFirst()
        return !(others || i == 28)                       // between the check and the write itself nothing can be done
    }
    check(turns.isEmpty, "somebody turns the slot dial at any moment before or after the write: no other slot is changed" + (turns.isEmpty ? "" : ", wrong at \(turns)"))
    o = run([.read, .write(plus)]) { $0.interfere = { c, n in if n == first + 5 { c.slots[0].values[.highlight] = 40 } } }
    check(stop(o)?.code == .slotChanged && o.camera.slots[0].values[.sharpness] == 0 && o.camera.pointer == 5, "the slot was changed in the camera since it was read: nothing is written")
    o = run([.read, .write(plus)]) { $0.interfere = { c, n in if n == first { c.pointer = 1 } } }
    check(stop(o) == nil && o.camera.slots[0].values[.sharpness] == 10 && o.camera.pointer == 1, "the slot was selected in the camera since it was read: written all the same, the pointer stays where it was put")
    // Several fields: what was written before the failure is reported.
    let n = order.count, wBig = writing(1, order)
    let partial = (0..<n).filter { k in
        let at = 187 + 27 + 3 * k + 2
        let o = run([.read, .write(big)], unproven: true) { $0.faults[at] = .code(0x201C) }
        return !(isEnd(o, .slotRefused, Array((r0 + wBig).prefix(at)) + home, closes: 1, powerCycle: false)
                 && stop(o)?.outcome == SlotOutcome(written: order.prefix(k).map(\.0), refused: order[k].0, pointerBack: true) && o.camera.pointer == 5)
    }
    check(partial.isEmpty, "one of \(n) writes is refused: no further write, the report names what was written before" + (partial.isEmpty ? "" : ", wrong at \(partial)"))
    let lostWrites = (0..<n).filter { k in
        let at = 187 + 27 + 3 * k + 2
        let o = run([.read, .write(big)], unproven: true) { $0.faults[at] = .silent }
        return !(isEnd(o, .timeout, Array((r0 + wBig).prefix(at)), closes: 0, powerCycle: true) && stop(o)?.outcome == SlotOutcome(written: order.prefix(k).map(\.0), uncertain: order[k].0, pointerBack: false))
    }
    check(lostWrites.isEmpty, "one of \(n) writes is not answered: nothing more is sent, the report names it as uncertain" + (lostWrites.isEmpty ? "" : ", wrong at \(lostWrites)"))
    o = run([.read, .write(change(1, [.grain: 1]))], unproven: true) { $0.interfere = { c, n in if n == 187 + 30 { c.slots[0].values[.grain] = 6 } } }
    check(stop(o) == nil && o.camera.slots[0].values[.grain] == 6, "grain off that reads back as 6 is accepted")
    // Session
    for (d, code, what) in [(fakeDeviceInfo(model: "X-T50", properties: slotProperties), StopCode.model, "another camera"), (fakeDeviceInfo(maker: "OTHER", properties: slotProperties), .model, "another maker"),
                            (fakeDeviceInfo(version: "4.32", properties: slotProperties), .firmware, "firmware 4.32"), (fakeDeviceInfo(version: "4.30", properties: slotProperties), .firmware, "firmware 4.30"), (fakeDeviceInfo(), .mode, "the slot properties are missing")] {
        check(isEnd(run([.read]) { $0.deviceInfo = d }, code, Array(r0.prefix(1)), closes: 1, powerCycle: false), "\(what): stops after command 1")
    }
    check(slotProperties.allSatisfy { m in isEnd(run([.read]) { $0.deviceInfo = fakeDeviceInfo(without: UInt16(m), properties: slotProperties) }, .mode, Array(r0.prefix(1)), closes: 1, powerCycle: false) }, "any missing property: stops after command 1")
    check(isEnd(run([.read]) { $0.usbMode = 5 }, .mode, Array(r0.prefix(2)), closes: 1, powerCycle: false), "another USB mode: stops after command 2")
    check([fakeObjectInfo(38779, format: 0x5000), fakeObjectInfo(38780, format: 0x3801), fakeObjectInfo(38780, format: 0x5000, protection: 1)].allSatisfy { d in isEnd(run([.backup]) { $0.settingsInfo = d }, .camera, opening + backup.prefix(1), closes: 0, powerCycle: true) },
          "settings file of another size, format or protection: not requested")
    check([fakeSettingsFile(model: "X-T50"), Data(count: 38780), fakeSettingsFile().dropLast()].allSatisfy { d in isEnd(run([.backup]) { $0.settingsFile = d }, .camera, opening + backup, closes: 0, powerCycle: true) }, "not a settings file of an X-T5: not saved")
    check(isEnd(run([.backup], saveError: "disk full"), .disk, opening + backup, closes: 1, powerCycle: false), "the settings file cannot be saved: the session ends, the camera is fine")
    let whole = r0 + w1
    let closed = (0...160).filter { i in
        let o = run([.read, .write(plus)], at: [(Double(i) * 0.03, { $0.close() })]), n = o.sent.count
        return !(o.closes == 1 && o.code == 0 && stop(o) == nil && lines(o) == Array(whole.prefix(n)) && [0, 1, 2, 187, 244].contains(n) && o.camera.pointer == 5)
    }
    check(closed.isEmpty, "asked to end at 161 moments: a job that has begun is completed, the pointer is back" + (closed.isEmpty ? "" : ", wrong at \(closed)"))
    let lost = (1...160).filter { i in
        let o = run([.read, .write(plus)], at: [(Double(i) * 0.03 + 0.005, { $0.stop(.lost, "x") })])
        let isOver = stop(o) == nil && o.sent.count == whole.count
        return !(lines(o) == Array(whole.prefix(o.sent.count)) && (isOver ? o.closes == 1 : o.closes == 0 && stop(o)?.code == .lost))
    }
    check(lost.isEmpty, "connection lost at 160 moments: nothing is sent afterwards" + (lost.isEmpty ? "" : ", wrong at \(lost)"))
    o = run([.read], end: false, at: [(100, { $0.stop(.lost, "x") })])
    check(stop(o)?.code == .lost && stop(o)?.powerCycle == false && lines(o) == r0, "cable pulled while nothing is being done: no power cycle needed")
    o = run([.read], at: [(0.1, { $0.write(id: 99, plus) })])
    check(wentWell(o, r0) && o.events.contains { if case .refused(99, _) = $0 { return true } else { return false } }, "a second job while one is running is refused and changes nothing")
    o = run([.read]) { $0.confirmsClose = false }
    check(o.closes == 1 && o.code == 1 && stop(o)?.powerCycle == true, "close not confirmed: asked once only, reported")

    say("-- Custom settings: the gate on its own")
    var gate = SlotGate(allowUnproven: true)
    func refused(_ g: SlotGate, _ code: UInt16, _ p: [UInt32], _ d: Data = Data()) -> Bool { var g = g; do { try g.authorize(code: code, params: p, data: d); return false } catch { return true } }
    check(refused(gate, get, [propUSBMode]) && refused(gate, get, [propPointer]) && !refused(gate, 0x1001, []), "nothing before the device information")
    check((try? gate.begin(.readAll)) == nil && gate.job == nil, "no job before the camera is confirmed")
    func step(_ d: Data? = nil) { let s = gate.current!; try! gate.authorize(code: s.op.rawValue, params: s.params, data: d ?? gate.expectedData(s)!); gate.answered(); gate.confirm() }
    step(); gate.deviceConfirmed = true; step(); gate.modeConfirmed = true
    gate.known = Dictionary(uniqueKeysWithValues: base.enumerated().map { (UInt16($0 + 1), $1) }); gate.selected = 5
    check((try? gate.begin(.write(SlotChange(slot: 1, before: base[1], values: [.sharpness: 10], name: nil)))) == nil, "a job for a slot that looks different is refused")
    try! gate.begin(.write(change(1, [.sharpness: 10])))
    check(refused(gate, set, [propPointer], u16(1)), "the pointer is not moved before it was read")
    step(); gate.original = 5
    check((1...7).filter { !refused(gate, set, [propPointer], u16($0)) } == [1], "the pointer goes only to the slot of the job")
    step(); gate.pointerAt = 1; step()
    while case .name? = gate.current?.id { step() }
    while case .field(_, .before)? = gate.current?.id { step() }
    step()                                                 // the pointer once more
    check(refused(gate, set, [0xD1A0], u16(10)), "no write unless name and fields were confirmed")
    gate.contentsConfirmed = true
    check(refused(gate, set, [0xD1A0], u16(10)), "no write unless the pointer was read right before")
    gate.recheckedPointer = true
    check(!refused(gate, set, [0xD1A0], u16(10)), "then the planned write passes")
    check(sharp.writable.subtracting([10]).allSatisfy { refused(gate, set, [0xD1A0], u16($0)) } && refused(gate, set, [0xD19F], u16(10)) && refused(gate, set, [propPointer], u16(5)), "another value, another field or the pointer does not")
    var other = gate; other.pointerAt = 2
    check(refused(other, set, [0xD1A0], u16(10)), "not when the pointer is somewhere else")
    other = gate; other.known[1] = base[1]
    check(refused(other, set, [0xD1A0], u16(10)), "not when the slot is not what was read")
    try! gate.authorize(code: set, params: [0xD1A0], data: u16(10))
    check(refused(gate, set, [0xD1A0], u16(10)) && refused(gate, get, [0xD1A0]), "nothing while an answer is missing")
    gate.answered()
    check(refused(gate, get, [0xD1A0]), "nothing while the answer is not accepted")
    var again = gate
    check(again.skipToRestore() && !refused(again, set, [propPointer], u16(5)) && refused(again, set, [propPointer], u16(1)) && !again.skipToRestore(), "putting back: only to where the pointer was, only once")
    gate.close()
    check(refused(gate, set, [propPointer], u16(5)) && !gate.skipToRestore(), "nothing after the end")
}
