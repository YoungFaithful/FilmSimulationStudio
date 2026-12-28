// Tests everything that can be tested without a camera: bytes, allow-list, state guards, file checks, and complete
// sessions against the simulated camera with a simulated clock. ImageCaptureCore is never touched.
import Foundation

/// Runs scheduled work in time order without waiting.
final class VirtualClock {
    private var queue: [(at: Double, order: Int, work: () -> Void)] = []
    private var order = 0
    private(set) var now = 0.0
    func schedule(_ delay: Double, _ work: @escaping () -> Void) { order += 1; queue.append((now + delay, order, work)) }
    func runAll() {
        while let i = queue.indices.min(by: { (queue[$0].at, queue[$0].order) < (queue[$1].at, queue[$1].order) }) {
            let item = queue.remove(at: i)
            now = item.at
            item.work()
        }
    }
}

func selfTest() -> Int32 {
    var passed = 0, failed = 0
    func check(_ ok: Bool, _ name: String) {
        if ok { passed += 1 } else { failed += 1 }
        say("\(ok ? "PASS" : "FAIL")  \(name)")
    }
    func u16(_ v: UInt16) -> Data { Data(littleEndian(v)) }
    func u32(_ v: UInt32) -> Data { Data(littleEndian(v)) }
    let kinds: [FakeCamera.Fault] = [.code(0x2019), .emptyResponse, .badResponse, .macError, .macErrorEmpty, .silent, .late(500)]

    // Test material
    func makeRaf(model: String = "X-T5", size: Int = 6_000_000) -> Data {
        func be(_ v: Int) -> Data { Data(littleEndian(UInt32(v)).reversed()) }
        var d = Data("FUJIFILMCCD-RAW 0201FF179502".utf8) + Data(model.utf8)
        d.append(Data(count: 84 - d.count))
        d += be(148) + be(1000) + be(1148) + be(1000) + be(2148) + be(size - 2148)
        d.append(Data(repeating: 7, count: size - d.count))
        return d
    }
    let smallRaf = Data([1, 2, 3, 4, 5]), profile = fakeProfile(), written = hostProfile(from: profile), info = fakeDeviceInfo()
    func render(_ kind: Render.Kind, _ text: String = "") -> Render { try! Render(kind, text) }
    func edit(_ text: String) -> Render { render(.smallJpeg, text) }
    let small = render(.smallJpeg), full = render(.fullJpeg), heifRender = render(.fullHeif)
    func box(_ type: String, _ content: [UInt8], size: Int? = nil) -> Data {
        Data(littleEndian(UInt32(size ?? 8 + content.count)).reversed()) + Data(type.utf8) + Data(content)
    }
    func box64(_ type: String, _ content: [UInt8], size: UInt64? = nil) -> Data {
        Data([0, 0, 0, 1]) + Data(type.utf8) + Data(littleEndian(size ?? UInt64(16 + content.count)).reversed()) + Data(content)
    }
    func be(_ v: Int, _ n: Int) -> [UInt8] { (0..<n).reversed().map { UInt8(truncatingIfNeeded: v >> (8 * $0)) } }
    func ftyp(_ major: String = "heix", _ compatible: [String] = ["mif1", "heix"]) -> Data {
        box("ftyp", Array(major.utf8) + [0, 0, 0, 0] + compatible.flatMap { Array($0.utf8) })
    }
    /// Item 1 = main image (grid description in idat), items 2 and 3 = the two halves of mdat.
    struct HeifParts {
        var major = "heix", compatible = ["mif1", "heix"], media = 3000, width = 7728, height = 5152
        var version = 1, main = 1, shift = 0, extra = 0, method = 1, reference = 0, repeated = false, dropped = "", ispe = true, tailBox = Data()
    }
    func makeHeif(_ change: (inout HeifParts) -> Void = { _ in }) -> Data {
        var q = HeifParts(); change(&q)
        let first = ftyp(q.major, q.compatible)
        func meta(_ mediaStart: Int) -> Data {
            let wide = q.version == 2 ? 4 : 2, half = q.media / 2
            var iloc: [UInt8] = [UInt8(q.version), 0, 0, 0, 0x44, 0] + be(3, wide)
            func item(_ id: Int, _ method: Int, _ offset: Int, _ length: Int) {
                iloc += be(id, wide)
                if q.version > 0 { iloc += be(method, 2) }
                iloc += be(q.reference, 2)
                iloc += be(1, 2)
                iloc += be(offset, 4)
                iloc += be(length, 4)
            }
            // Version 0 cannot use idat, so the main image points into mdat there.
            if q.version == 0 { item(1, 0, mediaStart, 8) } else { item(1, q.method, 0, 8) }
            item(2, 0, mediaStart, half)
            item(q.repeated ? 2 : 3, 0, mediaStart + half + q.shift, half + q.extra)
            let ispe = box(q.ispe ? "ispe" : "pasp", [0, 0, 0, 0] + be(q.width, 4) + be(q.height, 4))
            let tile = box("ispe", [0, 0, 0, 0] + be(3936, 4) + be(2592, 4))
            // 2 entries: item 1 has property 1 (essential), item 2 has property 2
            let ipma = box("ipma", [0, 0, 0, 0, 0, 0, 0, 2, 0, 1, 1, 0x81, 0, 2, 1, 2])
            let pitm = box("pitm", [0, 0, 0, 0] + be(q.main, 2)), idat = box("idat", [1, 2, 3, 4, 5, 6, 7, 8])
            let ipco = box("ipco", [UInt8](ispe + tile))
            let iprp = box("iprp", [UInt8](ipco + ipma))
            var body = Data(count: 4)
            for (name, part) in [("pitm", pitm), ("iloc", box("iloc", iloc)), ("idat", idat), ("iprp", iprp)] where name != q.dropped { body += part }
            return box("meta", [UInt8](body))
        }
        let start = first.count + meta(0).count + 8
        return first + meta(start) + box("mdat", [UInt8](repeating: 9, count: q.media)) + q.tailBox
    }
    func heifProblem(_ d: Data, minimum: Int = 1000) -> String? { inspectHeif(d, size: fullSize, minimumMedia: minimum).problem }
    let heif = makeHeif { $0.media = 1_200_000 }, smallHeif = makeHeif()


    // The documented settings written down a third time, for the tests: setting, value as typed, offset: cell value.
    let filmTable: [(film: Film, name: String, code: UInt8, tags: [Int])] = [
        (.provia, "provia", 1, [0x000]), (.velvia, "velvia", 2, [0x200, 0x400]), (.astia, "astia", 3, [0x120]), (.proNegHi, "pro-neg-hi", 4, [0x501]),
        (.proNegStd, "pro-neg-std", 5, [0x500]), (.classicChrome, "classic-chrome", 11, [0x600]), (.eterna, "eterna", 16, [0x700]),
        (.classicNeg, "classic-neg", 17, [0x800]), (.eternaBleachBypass, "eterna-bleach-bypass", 18, [0x900]),
        (.nostalgicNeg, "nostalgic-neg", 19, [0xA00]), (.realaAce, "reala-ace", 20, [0xB00])]
    var truth: [String: [String: [Int: Int32]]] = [:]
    func note(_ key: String, _ at: Int, _ names: [String], _ values: [Int32]) {
        precondition(names.count == values.count)
        truth[key] = Dictionary(uniqueKeysWithValues: zip(names, values).map { ($0, [at: $1]) })
    }
    let halves = ["-2", "-1.5", "-1", "-0.5", "0", "0.5", "1", "1.5", "2", "2.5", "3", "3.5", "4"], halfCells = (0...12).map { Int32(-20 + 5 * $0) }
    let whole = (-4...4).map { String($0) }, wholeCells = (Int32(-4)...4).map { $0 * 10 }
    note("film", 0x21D, filmTable.map(\.name), filmTable.map { Int32($0.code) })
    truth["film"]!["acros"] = [0x21D: 12, 0x245: 0, 0x259: 0, 0x265: 0]
    note("push-pull", 0x211, ["-2", "-1.67", "-1.33", "-1", "-0.67", "-0.33", "0", "0.33", "0.67", "1", "1.33", "1.67", "2", "2.33", "2.67", "3"],
         [-2000, -1667, -1333, -1000, -667, -333, 0, 333, 667, 1000, 1333, 1667, 2000, 2333, 2667, 3000])
    note("dynamic-range", 0x215, ["100", "200", "400"], [100, 200, 400])
    note("highlight", 0x23D, halves, halfCells)
    note("shadow", 0x241, halves, halfCells)
    note("colour", 0x245, whole, wholeCells)
    note("sharpness", 0x249, whole, wholeCells)
    note("nr", 0x24D, whole, [32768, 28672, 16384, 12288, 8192, 4096, 0, 24576, 20480])
    note("clarity", 0x269, (-5...5).map { String($0) }, (Int32(-5)...5).map { $0 * 10 })
    note("grain", 0x221, ["off", "weak-small", "strong-small", "weak-large", "strong-large"], [1, 2, 3, 4, 5])
    for (key, at) in [("colour-chrome", 0x225), ("fx-blue", 0x261), ("smooth-skin", 0x25D)] { note(key, at, ["off", "weak", "strong"], [1, 2, 3]) }
    note("lens-optimizer", 0x251, ["on", "off"], [1, 2])
    note("colour-space", 0x255, ["srgb", "adobe-rgb"], [1, 2])
    truth["wb"] = ["as-shot": [:]]
    let modeList: [(String, Int32)] = [("auto", 2), ("daylight", 4), ("incandescent", 6), ("underwater", 8), ("fluorescent-1", 32769), ("fluorescent-2", 32770), ("fluorescent-3", 32771),
                                       ("shade", 32774), ("auto-white-priority", 32800), ("auto-ambience-priority", 32801)]
    for (name, v) in modeList { truth["wb"]![name] = [0x229: 2, 0x22D: v, 0x239: 0] }
    let kelvins: [Int32] = [2500, 2550, 2650, 2700, 2800, 2850, 2950, 3000, 3100, 3200, 3300, 3400, 3600, 3700, 3800, 4000, 4200, 4300, 4500, 4800, 5000, 5300, 5600, 5900, 6300, 6700, 7100, 7700, 8300, 9100, 10000]
    truth["kelvin"] = Dictionary(uniqueKeysWithValues: kelvins.map { (String($0), [0x229: 2, 0x22D: 32775, 0x239: $0]) })
    truth["wb-shift"] = [:]
    for red in Int32(-9)...9 { for blue in Int32(-9)...9 { truth["wb-shift"]!["\(red):\(blue)"] = [0x231: red, 0x235: blue] } }
    func truthCells(_ text: String) -> [Int: Int32] {
        text.split(separator: ",").reduce(into: [:]) { all, part in
            let p = part.split(separator: "=").map(String.init)
            all.merge(truth[p[0]]![p[1]]!) { _, _ in fatalError("two settings share a cell") }
        }
    }


    /// Expected bytes, independent of Render: file type and size by hand, settings from the table above.
    func patched(_ x: Render, _ base: Data = written) -> Data {
        var d = base
        d[0x205] = x.kind == .fullHeif ? 18 : 7; d[0x209] = x.kind == .smallJpeg ? 1 : 7
        for (at, v) in truthCells(x.edit.text) { d.replaceSubrange(at..<at + 4, with: littleEndian(v)) }
        return d
    }

    say("-- Command and data bytes")
    func bytes(_ op: Op, _ p: [UInt32]) -> [UInt8] { [UInt8](buildCommand(code: op.rawValue, transaction: 0x01020304, params: p)) }
    func head(_ length: UInt8, _ low: UInt8, _ high: UInt8) -> [UInt8] { [length, 0, 0, 0, 1, 0, low, high, 4, 3, 2, 1] }
    check(bytes(.getDeviceInfo, []) == head(12, 0x01, 0x10) && bytes(.uploadRaf, []) == head(12, 0x0D, 0x90), "commands without parameters: 12 bytes")
    check(bytes(.setDevicePropValue, [propProfile]) == head(16, 0x16, 0x10) + [0x85, 0xD1, 0, 0] && bytes(.setDevicePropValue, [propTrigger]) == head(16, 0x16, 0x10) + [0x83, 0xD1, 0, 0]
          && bytes(.getDevicePropValue, [propUSBMode]) == head(16, 0x15, 0x10) + [0x6E, 0xD1, 0, 0], "property commands: 16 bytes")
    check(bytes(.announceRaf, [0, 0, 0]) == head(24, 0x0C, 0x90) + [UInt8](repeating: 0, count: 12) && bytes(.getObjectHandles, allObjects) == head(24, 0x07, 0x10) + [255, 255, 255, 255] + [UInt8](repeating: 0, count: 8), "announce and list: 24 bytes")
    check(bytes(.getObjectInfo, [2]) == head(16, 0x08, 0x10) + [2, 0, 0, 0] && bytes(.getObject, [2]) == head(16, 0x09, 0x10) + [2, 0, 0, 0]
          && bytes(.deleteObject, [2]) == head(16, 0x0B, 0x10) + [2, 0, 0, 0], "describe, download, delete (handle): 16 bytes each")
    var expectedInfo: [UInt8] = [0, 0, 0, 0, 0x02, 0xF8, 0, 0, 0x04, 0x03, 0x02, 0x01] + [UInt8](repeating: 0, count: 40) + [13]
    for c in "FUP_FILE.dat".utf8 { expectedInfo += [c, 0] }
    expectedInfo += [0, 0, 0, 0, 0]
    check([UInt8](buildUploadInfo(size: 0x01020304)) == expectedInfo && expectedInfo.count == 82, "upload description: 82 bytes, every byte as documented")

    say("-- Allow-list")
    /// `count` steps done and confirmed, every condition set as confirmed, i.e. the most permissive state.
    let mix = [small, full, heifRender, edit("film=acros,kelvin=3000,dynamic-range=200")]
    func gate(_ list: [Render] = mix, after count: Int, profile: Data = profile) -> Gate {
        var g = Gate(raf: smallRaf), queue = list
        func unlock() {
            g.deviceConfirmed = true; g.modeConfirmed = true; g.startListEmpty = true; g.profileRead = profile
            g.profileVerified = true; g.baselineEmpty = true; g.resultDescribed = true; g.resultSaved = true; g.emptyAfterDelete = true
        }
        unlock()
        for _ in 0..<count {
            if g.isIdle, !queue.isEmpty { try? g.add(queue.removeFirst()) }
            send(&g); g.answered()
            if g.current?.id == .poll { _ = g.adoptResult(100 + 7 * UInt32(g.current!.render)) }
            g.confirm(); unlock()
        }
        if g.isIdle, !queue.isEmpty { try? g.add(queue.removeFirst()) }
        return g
    }
    func send(_ g: inout Gate) {
        guard let s = g.current, let p = g.resolve(s.params), let d = g.expectedData(s.payload) else { return }
        try? g.authorize(code: s.op.rawValue, params: p, data: d)
    }
    func allowed(_ g: Gate, _ code: UInt16, _ params: [UInt32], _ data: Data = Data()) -> Bool {
        var copy = g
        return (try? copy.authorize(code: code, params: params, data: data)) != nil
    }
    let startCount = startSteps.count, perRender = renderSteps.count, total = startCount + perRender * mix.count
    func place(_ id: StepID, _ n: Int = 0) -> Int { startSteps.firstIndex { $0.id == id } ?? startCount + n * perRender + renderSteps.firstIndex { $0.id == id }! }
    let gates = (0...total).map { gate(after: $0) }, handles: [UInt32] = [100, 107, 114, 121]
    let known: Set<UInt16> = [0x1001, 0x1007, 0x1008, 0x1009, 0x100B, 0x1015, 0x1016, 0x900C, 0x900D]
    let paramSets: [[UInt32]] = [[], [0], [1], [2], [.max], [propUSBMode], [propProfile], [propTrigger], allObjects, [0, 0, 0], [0, 0], [2, 0]] + handles.map { [$0] }
    let one = Data([1, 0]), dataSets = [Data(), one, Data([0, 0]), smallRaf, written, buildUploadInfo(size: 5)] + mix.map { patched($0) }
    check(total == 42 && (0..<total).allSatisfy { i in let g = gates[i]; guard let s = g.current, let p = g.resolve(s.params), let d = g.expectedData(s.payload) else { return false }; return allowed(g, s.op.rawValue, p, d) },
          "4 renders: 42 steps, each allowed at its own position")
    // Decimal on purpose, so that no other operation code appears in this file as hex:
    let codes = Array(UInt16(4096)...4124) + Array(UInt16(36864)...37119)
    check(Set(codes.filter { c in gates.contains { g in paramSets.contains { p in dataSets.contains { allowed(g, c, p, $0) } } } }) == known, "of 285 standard and vendor codes only the 9 known operations ever pass, at any position")
    check((UInt16.min...UInt16.max).allSatisfy { c in known.contains(c) || (Op(rawValue: c) == nil && paramSets.allSatisfy { !Gate.isListed(code: c, params: $0) }) }, "all 65,527 other possible codes cannot be expressed and are rejected by the list")
    func props(_ op: Op) -> [UInt32] { (0...UInt32(131071)).filter { Gate.isListed(code: op.rawValue, params: [$0]) } }
    check(props(.setDevicePropValue) == [propTrigger, propProfile] && props(.getDevicePropValue) == [propUSBMode, propProfile], "writing only 0xD183 and 0xD185, reading only 0xD16E and 0xD185")
    check([Op.getObjectInfo, .getObject, .deleteObject].allSatisfy { op in [0, UInt32.max].allSatisfy { !Gate.isListed(code: op.rawValue, params: [$0]) } }, "handles 0 and 0xFFFFFFFF rejected for describe, download and delete")

    say("-- State guards")
    let set = Op.setDevicePropValue.rawValue, delete = Op.deleteObject.rawValue, get = Op.getObject.rawValue, listCode = Op.getObjectHandles.rawValue
    let deletes = mix.indices.map { place(.delete, $0) }, triggers = mix.indices.map { place(.trigger, $0) }, writes = mix.indices.map { place(.writeProfile, $0) }
    check((0...total).allSatisfy { i in handles.enumerated().allSatisfy { j, h in allowed(gates[i], delete, [h]) == (deletes[j] == i) } }, "delete: only the current render's own handle, only at its own position")
    var g = gate(after: deletes[0]); g.resultSaved = false
    check(!allowed(g, delete, [100]) && [1, 101, 0x10000001].allSatisfy { !allowed(gates[deletes[0]], delete, [$0]) }, "delete rejected for any other handle, and while the result is not saved and verified")
    check((0...total).allSatisfy { i in allowed(gates[i], set, [propTrigger], one) == triggers.contains(i) }, "trigger: allowed at exactly 4 of 43 positions, so never twice for one render")
    check((0...65535).allSatisfy { v in allowed(gates[triggers[1]], set, [propTrigger], u16(UInt16(v))) == (v == 1) } && [Data(), Data([1]), Data([1, 0, 0, 0])].allSatisfy { !allowed(gates[triggers[1]], set, [propTrigger], $0) }, "trigger: of all 65,536 values only 1 passes, and only as 2 bytes")
    for (name, change) in [("the profile is not verified", { $0.profileVerified = false }), ("there is no empty list right before", { $0.baselineEmpty = false })] as [(String, (inout Gate) -> Void)] {
        g = gate(after: triggers[1]); change(&g)
        check(!allowed(g, set, [propTrigger], one), "trigger rejected while \(name)")
    }
    g = gate(after: triggers[1]); g.noteListedBeforeTrigger([2])
    check(!g.adoptResult(5), "no result can be named before the trigger")
    send(&g); g.answered(); g.confirm()
    check([100, 2, 0, .max].allSatisfy { !g.adoptResult($0) } && g.adoptResult(3) && !g.adoptResult(4), "result: never an earlier render's handle, an earlier object, 0 or 0xFFFFFFFF; chosen once only")
    check(mix.indices.allSatisfy { i in let g = gates[writes[i]], good = patched(mix[i])
        return mix.indices.allSatisfy { allowed(g, set, [propProfile], patched(mix[$0])) == ($0 == i) } && (0..<629).allSatisfy { b in var d = good; d[b] ^= 1; return !allowed(g, set, [propProfile], d) } }, "profile write: only this render's own 629 bytes pass, none may differ")
    check(mix.indices.allSatisfy { i in [0x205, 0x209].allSatisfy { at in (0...255).allSatisfy { v in var d = patched(mix[i]); let was = d[at]; d[at] = UInt8(v); return allowed(gates[writes[i]], set, [propProfile], d) == (was == UInt8(v)) } } }, "profile write: each of the 255 other file types and sizes rejected")
    g = gate(after: writes[0]); g.profileRead = fakeProfile([.imageSize: 1])
    check(!allowed(g, set, [propProfile], g.expectedData(.profile)!), "the guard itself refuses the write if the photo is not suitable")
    g.profileRead = nil
    check(!allowed(g, set, [propProfile], patched(mix[0])), "profile write rejected if no profile was read")
    g = gate(after: place(.announce))
    check(!allowed(g, Op.announceRaf.rawValue, [0, 0, 0], buildUploadInfo(size: 6)) && !allowed(gate(after: place(.upload)), Op.uploadRaf.rawValue, [], smallRaf + [0]), "announcement of another size, or upload of anything but the loaded RAF, rejected")
    g.startListEmpty = false
    check(!allowed(g, Op.announceRaf.rawValue, [0, 0, 0], buildUploadInfo(size: 5)), "upload rejected while the list is not confirmed empty")
    g = gate(after: place(.download)); g.resultDescribed = false
    check(!allowed(g, get, [100]), "download rejected without a good description")
    g = gate(after: 1); g.deviceConfirmed = false
    var other = gate(after: 2); other.modeConfirmed = false
    check(!allowed(g, Op.getDevicePropValue.rawValue, [propUSBMode]) && !allowed(other, listCode, allObjects), "rejected while the model or the USB mode is unconfirmed")
    func nextAllowed(_ n: Int, _ change: (inout Gate) -> Void) -> Bool {
        var g = gates[n]
        change(&g)
        guard let s = g.current, let p = g.resolve(s.params), let d = g.expectedData(s.payload) else { return false }
        return allowed(g, s.op.rawValue, p, d)
    }
    check((0..<total).allSatisfy { !nextAllowed($0) { $0.close() } }, "every step rejected once the session is ending")
    check((0..<total).allSatisfy { !nextAllowed($0) { send(&$0); $0.confirm() } } && (0..<total).allSatisfy { !nextAllowed($0) { send(&$0); $0.answered() } }, "every step rejected while a command is unanswered or its answer was not accepted")
    g = gate(after: place(.poll, 1))
    var polls = 0
    while allowed(g, listCode, allObjects), polls < 5000 { send(&g); g.answered(); g.pollAgain(); polls += 1 }
    check(polls == 600, "at most 600 polls per render")
    g = gate(after: place(.confirmEmpty)); g.emptyAfterDelete = false; send(&g); g.answered(); g.confirm()
    check(g.current?.id == .confirmEmpty && !g.isIdle && (try? g.add(small)) == nil, "next render impossible until the list is confirmed empty after the delete")
    g = gate([small], after: place(.confirmEmpty)); g.profileVerified = true; send(&g); g.answered(); g.confirm()
    check(g.isIdle && !g.profileVerified && !g.baselineEmpty && !g.resultDescribed && !g.resultSaved && !g.emptyAfterDelete && g.result == nil && g.polls == 0, "nothing confirmed for one render counts for the next")
    check((0..<total).filter { i in var g = gates[i]; return (try? g.add(small)) != nil }.isEmpty && { var g = gate([], after: startCount); g.profileRead = nil; return (try? g.add(small)) == nil }(), "a render can only be added when idle and with a profile")

    say("-- Parsing and redaction")
    let parsed = parseDeviceInfo(info)
    check(parsed?.model == "X-T5" && parsed?.version == "4.31" && parsed.map { Set($0.operations) } == known, "device information parsed")
    check(!"\(String(describing: parsed))".lowercased().contains(fakeSerial.lowercased()) && parseDeviceInfo(fakeDeviceInfo(model: "X-T5 " + fakeSerial))?.model == "X-T5 [REDACTED]", "serial number is dropped, also inside other fields")
    check((0..<info.count).allSatisfy { parseDeviceInfo(info.prefix($0)) == nil } && parseDeviceInfo(info + [0]) == nil, "truncated or extended device information rejected")
    check(isXT5("X-T5") && !isXT5("X-T50") && !isXT5("X-T4") && isKnownFirmware("4.31") && isKnownFirmware("4.32") && ["4.30", "4.310", "14.31", "5.00"].allSatisfy { !isKnownFirmware($0) }, "model and firmware check")
    check(parseHandles(u32(0)) == [] && parseHandles(u32(2) + u32(7) + u32(8)) == [7, 8] && [Data(), u32(2) + u32(7), u32(0) + [0], u32(.max)].allSatisfy { parseHandles($0) == nil }, "object list parsed; missing, short or long data rejected")
    let good = FakeCamera.response(responseOK), described = fakeObjectInfo(206)
    check(parseResponse(good)?.code == responseOK && [Data(), good.dropLast(), good + [0, 0, 0, 0]].allSatisfy { parseResponse($0) == nil }, "missing or malformed response rejected")
    check(parseObjectInfo(described)?.size == 206 && (0..<described.count).allSatisfy { parseObjectInfo(described.prefix($0)) == nil }, "result description parsed, truncated ones rejected")
    check(blockingApps(["com.apple.Finder", "com.example.photos"]) == [] && blockingApps(["com.apple.Preview", "com.apple.Photos", "com.apple.Image_Capture", "com.fujifilm.denji.X-RAW-STUDIO"]) == ["preview", "photos", "imageCapture", "xRawStudio"], "programs that take hold of the camera are recognised")

    say("-- Settings: syntax and values")
    func accepts(_ text: String) -> Bool { (try? Edit(text)) != nil }
    let allValues: [(key: String, value: String, cells: [Int: Int32])] = truth.sorted { $0.key < $1.key }.flatMap { k in k.value.sorted { $0.key < $1.key }.map { (k.key, $0.key, $0.value) } }
    let singles = allValues.map { ($0, edit("\($0.key)=\($0.value)")) }
    check(Set(truth.keys) == Set(EditKey.allCases.map(\.rawValue)) && truth.count == 18, "exactly the 18 documented settings")
    for key in EditKey.allCases {
        let mine = EditKey.tables[key]!, notes = truth[key.rawValue]!
        let same = mine.allSatisfy { e in Dictionary(uniqueKeysWithValues: e.cells.map { ($0.field.rawValue, $0.value) }) == notes[e.name] }
        check(same && mine.count == notes.count, "\(key.rawValue): all \(mine.count) values set exactly the documented cells and numbers")
    }
    check(filmTable.count == 11 && filmTable.allSatisfy { $0.film.name == $0.name && $0.film.rawValue == Int32($0.code) && $0.film.photoTags == $0.tags }, "film table: 11 colour films with their codes and photo tags")
    let refusedValues: [String: [String]] = [
        "film": ["monochrome", "sepia", "acros-ye", "12", "Provia"], "push-pull": ["-2.33", "-3", "3.33", "0.5", "0.3", "0.34", "1000"],
        "dynamic-range": ["800", "-1", "0", "auto", "300"], "highlight": ["-2.5", "-3", "-4", "4.5", "0.25", "10"], "shadow": ["-2.5", "-3", "-4", "4.5", "0.25", "10"],
        "colour": ["-5", "5", "0.5", "40"], "sharpness": ["-5", "5", "0.5", "40"], "nr": ["-5", "5", "0.5", "0x8000"], "clarity": ["-6", "6", "0.5", "50"],
        "grain": ["on", "weak", "strong", "off-small", "6"], "colour-chrome": ["on", "1"], "fx-blue": ["on", "1"], "smooth-skin": ["on", "1"],
        "wb": ["custom-1", "custom1", "kelvin", "cloudy", "0", "2"], "kelvin": ["2490", "2400", "2510", "3500", "6500", "10010", "0"],
        "wb-shift": ["10:0", "0:-10", "2", "2:", ":2", "2:3:4", "40:0", "0.5:0"], "lens-optimizer": ["0", "1", "auto"], "colour-space": ["3", "sRGB", "adobe"]]
    check(refusedValues.count == 18 && refusedValues.allSatisfy { k, vs in vs.allSatisfy { !accepts("\(k)=\($0)") && recomputedCells("\(k)=\($0)") == nil } }, "every setting: values outside its range or grid refused, by the table and by the second check (\(refusedValues.values.map(\.count).reduce(0, +)) cases)")
    check(["", "+1", "01", "1.0", " 1", "1 ", "1=1", "one", "nan", "1e0", "\u{661}"].allSatisfy { v in truth.keys.allSatisfy { !accepts("\($0)=\(v)") } }, "one spelling per value: +1, 01, 1.0, spaces and other digits refused for every setting")
    let notOffered = ["d-range-priority=0", "teleconverter=on", "size=1", "quality=2", "file-type=18", "shooting-condition=1", "mono-warm-cool=1", "mono-magenta-green=1", "0x21D=12", "Film=provia"]
    check(notOffered.allSatisfy { !accepts($0) && recomputedCells($0) == nil }, "settings that are not offered cannot be named")
    check([",", "film", "film=", "=provia", "film=provia,", ",film=provia", "film=provia,,nr=0", "film=provia;nr=0", "nr=1,nr=1"].allSatisfy { !accepts($0) } && accepts(""), "incomplete, doubled or wrongly separated settings refused; empty = as shot")
    check(!accepts("wb=daylight,kelvin=5000") && !accepts("film=acros,colour=0") && !accepts("colour=2,film=acros") && accepts("film=velvia,colour=2"), "wb with kelvin, and colour with acros, refused")
    let everything = "push-pull=1,film=classic-chrome,highlight=-1.5,shadow=2,colour=-2,sharpness=-1,nr=2,clarity=-3,grain=weak-small,colour-chrome=weak,fx-blue=off,smooth-skin=strong,wb=shade,wb-shift=-4:7,lens-optimizer=off,colour-space=adobe-rgb,dynamic-range=200"
    check(accepts(everything), "17 settings at once accepted (Kelvin instead of a mode is the 18th)")

    say("-- Conversion profile")
    check(profile.count == 625 && photoProblem(profile) == nil && photoProblem(fakeProfile(code: "FA179502", length: 9)) == nil && [Data(), profile.dropLast(), profile + [0], written].allSatisfy { photoProblem($0) != nil }, "625-byte profile accepted, both known codes; any other length refused")
    check((0..<513).filter { $0 != 2 }.allSatisfy { at in var d = profile; d[at] ^= 1; return photoProblem(d) != nil } && photoProblem(fakeProfile(length: 7)) != nil, "any irregular header byte refused")
    func photoOK(_ f: Field, _ range: ClosedRange<Int32> = -100...900) -> [Int32] { range.filter { photoProblem(fakeProfile([f: $0])) == nil } }
    check(photoOK(.fileType) == [7, 9, 11, 18] && photoOK(.imageSize) == [7] && photoOK(.dynamicRange) == [100, 200, 400] && photoOK(.shootingCondition) == [2] && photoOK(.film) == Array(1...20), "photo conditions: file type, size L 3:2, no HDR, shooting condition, film")
    func differing(_ a: Data, _ b: Data) -> [Int] { a.indices.filter { a[$0] != b[$0] } }
    check(written.count == 629 && differing(written.prefix(625), profile) == [2] && written[2] == 9 && written.suffix(4) == Data(count: 4), "write-back: only the length byte and 4 zero bytes are new")
    let odd = fakeProfile(Dictionary(uniqueKeysWithValues: Field.allCases.map { ($0, Int32(0x61626364)) }))
    func cellsChanged(_ x: Render) -> Set<Int> { Set(differing(renderProfile(from: odd, x), hostProfile(from: odd)).map { $0 - ($0 - 0x201) % 4 }) }
    check([small, full, heifRender].allSatisfy { renderProfile(from: profile, $0) == patched($0) && cellsChanged($0) == [0x205, 0x209] }, "without settings only file type and size are replaced")
    check(singles.allSatisfy { t, x in renderProfile(from: profile, x) == patched(x) && cellsChanged(x) == Set(t.cells.keys).union([0x205, 0x209]) && recomputedCells(x.edit.text) == t.cells && renderChangeProblem(patched(x), read: profile, x) == nil }, "each of the \(singles.count) values: exactly its own cells change, the second calculation agrees")
    let sample = singles.filter { $0.0.key != "wb-shift" || ["-9:9", "0:0"].contains($0.0.value) }
    check(sample.allSatisfy { _, x in let good = patched(x); return (0..<629).allSatisfy { i in var d = good; d[i] ^= 1; return renderChangeProblem(d, read: profile, x) != nil } }, "second check: any other byte changed is refused, for \(sample.count) values")
    // Mixed settings from a fixed pseudo-random sequence.
    var seed: UInt64 = 20261227
    func random(_ n: Int) -> Int { seed = seed &* 6364136223846793005 &+ 1442695040888963407; return Int(seed >> 33) % n }
    var mixed: [Render] = []
    while mixed.count < 1500 {
        let text = (0..<1 + random(9)).map { _ in let v = allValues[random(4) == 0 ? random(allValues.count) : random(allValues.count - 361)]; return "\(v.key)=\(v.value)" }.joined(separator: ",")
        let kind = Render.Kind.allCases[random(3)]
        if let x = try? Render(kind, text), renderProblem(x, profile) == nil { mixed.append(x) }
    }
    check(mixed.allSatisfy { x in let good = patched(x); return renderProfile(from: profile, x) == good && renderChangeProblem(good, read: profile, x) == nil && cellsChanged(x) == Set(truthCells(x.edit.text).keys).union([0x205, 0x209]) }, "1500 mixed renders of all three kinds: exactly the cells of their settings change, both checks agree")
    let never = [0x1FD, 0x201, 0x20D, 0x219, 0x26D, 0x271]
    check(mixed.allSatisfy { x in var d = patched(x); d[never[random(6)]] ^= UInt8(1 + random(255)); return cellsChanged(x).isDisjoint(with: never) && renderChangeProblem(d, read: profile, x) != nil }, "header, shooting condition, quality, D-range priority, teleconverter and last cell never change")

    say("-- Conditions on the photo")
    func okFor(_ x: Render, _ change: [Field: Int32]) -> Bool { renderProblem(x, fakeProfile(change)) == nil }
    check([100, 200, 400].allSatisfy { shot in [100, 200, 400].allSatisfy { want in okFor(edit("dynamic-range=\(want)"), [.dynamicRange: Int32(shot)]) == (want <= shot) } }, "dynamic range: up to the as-shot value, never above")
    let low = fakeProfile([.dynamicRange: 100]), high = edit("dynamic-range=200")
    check(renderChangeProblem(renderProfile(from: low, high), read: low, high) != nil && renderChangeProblem(renderProfile(from: profile, high), read: profile, high) == nil, "also refused by the check of the bytes")
    check([1, 2, 3].allSatisfy { p in ["dynamic-range=100", "highlight=0", "shadow=1"].allSatisfy { !okFor(edit($0), [.rangePriority: p]) } && ["film=velvia", "colour=2", "push-pull=1", "nr=0"].allSatisfy { okFor(edit($0), [.rangePriority: p]) } }, "D-range priority not 0: dynamic range, highlight and shadow refused, others not affected")
    let mono: [Field: Int32] = [.film: 12, .monoWarmCool: 0, .monoMagentaGreen: 0], tinted: [Field: Int32] = [.film: 12, .monoWarmCool: 20, .monoMagentaGreen: 0]
    check((6...15).filter { $0 != 11 }.allSatisfy { !okFor(edit("colour=1"), mono.merging([.film: $0]) { $1 }) } && okFor(edit("film=velvia,colour=1"), mono) && okFor(edit("highlight=1"), mono), "colour refused on a black-and-white or Sepia photo unless a colour film is requested as well")
    check(!okFor(edit("film=velvia"), tinted) && okFor(edit("film=acros"), tinted) && okFor(edit("highlight=1"), tinted), "tinted black-and-white photo: not changed to a colour film")
    check(!okFor(heifRender, [.clarity: 10]) && !okFor(render(.fullHeif, "clarity=1"), [:]) && okFor(render(.fullHeif, "clarity=0"), [.clarity: 10]) && okFor(render(.fullJpeg, "clarity=1"), [:]) && okFor(full, [.clarity: 10]), "HEIF only with a final clarity of 0; clarity=0 makes it possible; JPEG not affected")
    check(!okFor(heifRender, [.colourSpace: 2]) && !okFor(render(.fullHeif, "colour-space=adobe-rgb"), [:]) && okFor(render(.fullHeif, "colour-space=srgb"), [.colourSpace: 2]), "HEIF only with sRGB")
    check(["clarity=1", "colour-space=adobe-rgb"].allSatisfy { let x = render(.fullHeif, $0); return renderChangeProblem(renderProfile(from: profile, x), read: profile, x) != nil }, "HEIF rules also in the check of the bytes")

    say("-- Read-back")
    func back(_ x: Render, _ change: [Field: Int32] = [:], from p: Data = profile) -> Data {
        var b = Data(renderProfile(from: p, x).prefix(625))
        for (f, v) in change { b.replaceSubrange(f.rawValue..<f.rawValue + 4, with: littleEndian(v)) }
        return b
    }
    func readBack(_ x: Render, _ change: [Field: Int32] = [:], from p: Data = profile) -> (problem: String?, notes: [String]) { renderReadback(back(x, change, from: p), written: renderProfile(from: p, x)) }
    check([small, full, heifRender].allSatisfy { x in let w = renderProfile(from: profile, x); var eight = w; eight[2] = 8
        return [w, w.prefix(625), eight, eight.prefix(625)].allSatisfy { let c = renderReadback(Data($0), written: w); return c.problem == nil && c.notes.isEmpty }
            && (0..<629).filter { $0 != 2 }.allSatisfy { i in var d = w; d[i] ^= 1; return renderReadback(d, written: w).problem != nil } }, "exact read-back accepted with 625 or 629 bytes; any other single byte stops")
    check([0, 624, 626, 628].allSatisfy { renderReadback(written.prefix($0), written: written).problem != nil }, "any other length stops")
    let off = fakeProfile([.grain: 1])
    check((Int32(-300)...300).allSatisfy { v in let c = readBack(small, [.grain: v], from: off); return (c.problem == nil) == [1, 6, 7].contains(v) && c.notes.count == ([6, 7].contains(v) ? 1 : 0) }, "grain written 1: only 6 and 7 are tolerated, and noted")
    check((2...7).allSatisfy { w in (0...9).allSatisfy { v in (readBack(small, [.grain: v], from: fakeProfile([.grain: w])).problem == nil) == (v == w) } }, "grain written as anything else: no tolerance")
    let tints = [Field.monoWarmCool, .monoMagentaGreen], noShift = fakeProfile([.wbShiftRed: 0, .wbShiftBlue: 0]), blackWhite = fakeProfile([.film: 12, .monoWarmCool: 20, .monoMagentaGreen: -20])
    check(tints.allSatisfy { f in (Int32(-300)...300).allSatisfy { v in (readBack(edit("film=classic-chrome"), [f: v]).problem == nil) == (v == 0 || v == f.value(profile)) } }
          && tints.allSatisfy { f in readBack(small, [f: 0], from: noShift).problem != nil && readBack(small, [f: 0], from: blackWhite).problem != nil && readBack(edit("film=acros"), [f: -1]).problem != nil }, "mono tint cells: only a reset to 0 on a colour film with a WB shift is tolerated")
    check(mixed.prefix(300).allSatisfy { x in readBack(x).problem == nil && x.edit.cells.allSatisfy { readBack(x, [$0.field: 0x7777]).problem?.contains($0.field.label) == true } }, "300 mixed renders: any requested cell not kept is named and stops")

    say("-- JPEG check")
    /// EXIF segment with an embedded thumbnail that has its own frame header, then tables, frame header, scan.
    func makeJpeg(_ width: Int, _ height: Int, count: Int = 400, frame: UInt8 = 0xC0, between: [UInt8] = [], exif: [UInt8]? = nil) -> Data {
        func segment(_ m: UInt8, _ c: [UInt8]) -> [UInt8] { [0xFF, m] + be(c.count + 2, 2) + c }
        func sof(_ m: UInt8, _ w: Int, _ h: Int) -> [UInt8] { segment(m, [8] + be(h, 2) + be(w, 2) + [3, 1, 0x21, 0, 2, 0x11, 1, 3, 0x11, 1]) }
        var b: [UInt8] = [0xFF, 0xD8]
        b += segment(0xE1, exif ?? [0xFF, 0xD8] + sof(0xC0, 160, 120) + [0xFF, 0xD9])
        b += segment(0xDB, [UInt8](repeating: 1, count: 65))
        b += segment(0xC4, [UInt8](repeating: 2, count: 30))
        b += between
        b += sof(frame, width, height)
        b += segment(0xDA, [3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0])
        return Data(b) + Data(repeating: 5, count: count - b.count - 2) + Data([0xFF, 0xD9])
    }
    func dims(_ d: Data) -> [Int]? { jpegSize(d).map { [$0.width, $0.height] } }
    check(dims(makeJpeg(7728, 5152)) == [7728, 5152] && dims(makeJpeg(5152, 7728)) == [5152, 7728] && dims(makeJpeg(3888, 2592)) == [3888, 2592], "dimensions read from the frame header, the embedded thumbnail is ignored")
    check((0xC0...0xCF).allSatisfy { m in (dims(makeJpeg(60, 40, frame: UInt8(m))) == [60, 40]) == ![0xC4, 0xC8, 0xCC].contains(m) }, "all 13 frame header types known; the 3 table types are not taken for one")
    check(dims(makeJpeg(60, 40, between: [0xFF, 0xFF, 0xFF, 0xFE, 0, 3, 9])) == [60, 40] && dims(Data(count: 7) + makeJpeg(60, 40)) == nil && dims((Data(count: 7) + makeJpeg(60, 40)).dropFirst(7)) == [60, 40], "fill bytes accepted; result does not depend on the place in memory")
    let smallJ = makeJpeg(60, 40), scanAt = 400 - 2 - (400 - 2 - [UInt8](smallJ).lastIndex(of: 0xDA)!) - 1
    check((0..<scanAt).allSatisfy { dims(smallJ.prefix($0)) == nil } && dims(smallJ.prefix(scanAt)) == [60, 40], "cut off anywhere before the end of the frame header: rejected")
    check(dims(makeJpeg(0, 40)) == nil && dims(makeJpeg(60, 0)) == nil && dims(makeJpeg(60, 40, between: [0xFF, 0xDA, 0, 2])) == nil && dims(makeJpeg(60, 40, between: [0xFF, 0xE2, 0, 1])) == nil && dims(makeJpeg(60, 40, between: [0xFF, 0xE2, 0xFF, 0xFF])) == nil && dims(makeJpeg(60, 40, between: [7])) == nil && dims(heif) == nil && dims(Data([0xFF, 0xD8, 0xFF, 0xD9])) == nil,
          "zero dimensions, scan before frame header, bad segment length, stray bytes, other files: rejected")
    check((0..<scanAt).allSatisfy { i in [UInt8(0), 0x7F, 0xFF].allSatisfy { v in var d = smallJ; d[i] = v; _ = jpegSize(d); return true } }, "every header byte damaged in turn: the parser always ends without a crash")
    let shortJpeg = makeJpeg(60, 40)
    check(isCompleteJPEG(shortJpeg) && [Data(), shortJpeg.dropLast(), shortJpeg.dropLast(50), shortJpeg.dropFirst(), shortJpeg + [0]].allSatisfy { !isCompleteJPEG($0) }, "complete JPEG accepted; empty, cut or extended file rejected")
    func fits(_ x: Render, _ w: Int, _ h: Int) -> Bool { checkResult(makeJpeg(w, h), x).problem == nil }
    check(fits(full, 7728, 5152) && fits(full, 5152, 7728) && !fits(full, 3888, 2592) && !fits(full, 7728, 5151), "full-jpeg must be 7728 x 5152 or upright")
    check(fits(small, 3888, 2592) && fits(small, 2592, 3888) && !fits(small, 7728, 5152) && !fits(small, 7728, 100), "small-jpeg must be smaller than full size on both sides")
    check(checkResult(heif, heifRender).problem == nil && checkResult(makeJpeg(7728, 5152), heifRender).problem != nil && checkResult(heif, small).problem != nil, "types are not interchangeable")
    let upright = checkResult(makeHeif { $0.media = 1_200_000; $0.width = 5152; $0.height = 7728 }, heifRender)
    check(upright.problem == nil && upright.width == 5152 && upright.height == 7728, "an upright HEIF is reported with its own dimensions")

    say("-- HEIF check")
    func padded(_ n: Int) -> Data { smallHeif + Data(count: n) }
    check(heifProblem(smallHeif) == nil && [0, 2].allSatisfy { v in heifProblem(makeHeif { $0.version = v }) == nil } && inspectHeif(smallHeif, size: fullSize, minimumMedia: 1).brands == ["heix", "mif1", "heix"], "good file accepted, item list versions 0, 1 and 2")
    check(heifProblem(makeHeif { $0.width = 5152; $0.height = 7728 }) == nil, "portrait dimensions accepted")
    check((1...511).allSatisfy { let r = inspectHeif(padded($0), size: fullSize, minimumMedia: 1000); return r.problem == nil && r.padding == $0 }, "1 to 511 zero bytes of padding accepted and counted")
    check([512, 513, 1024, 5000].allSatisfy { heifProblem(padded($0)) != nil }, "512 or more zero bytes rejected")
    check([1, 7, 8, 100, 511].allSatisfy { n in [0, n / 2, n - 1].allSatisfy { i in var t = Data(count: n); t[i] = 1; return heifProblem(smallHeif + t) != nil } }, "padding with any byte other than zero rejected")
    check(heifProblem(ftyp() + Data(count: 100)) != nil && heifProblem(makeHeif().dropLast(3008) + Data(count: 300)) != nil, "zero bytes before the box chain is complete rejected")
    check([("heic", ["mif1"]), ("mif1", ["heic"]), ("mif1", ["msf1", "heix"])].allSatisfy { b in heifProblem(makeHeif { $0.major = b.0; $0.compatible = b.1 }) == nil }, "heic or heix accepted as major or compatible brand")
    check([("mif1", ["msf1"]), ("isom", ["mp42"]), ("hevc", ["hevx"]), ("avif", ["mif1"])].allSatisfy { b in heifProblem(makeHeif { $0.major = b.0; $0.compatible = b.1 }) != nil }, "without heic or heix rejected")
    check((0..<smallHeif.count).allSatisfy { heifProblem(smallHeif.prefix($0)) != nil }, "cut off at any of its \(smallHeif.count) positions: rejected")
    let mdatAt = smallHeif.count - 3008
    func mdatSize(_ v: Int) -> Data { var d = smallHeif; d.replaceSubrange(mdatAt..<mdatAt + 4, with: be(v, 4)); return d }
    check(heifProblem(mdatSize(3008)) == nil && heifProblem(mdatSize(2_145_378_312)) != nil && heifProblem(mdatSize(3009)) != nil, "image data box claims more bytes than are present (the reported real fault): rejected")
    check(heifProblem(mdatSize(0)) != nil, "image data box of size 0 (to the end of the file) rejected")
    check([1, 2, 7, 8, 3007].allSatisfy { heifProblem(mdatSize($0)) != nil } && heifProblem(smallHeif + box("mdat", [])) != nil && heifProblem(smallHeif + box("free", [1], size: 0)) != nil, "impossible, empty or too short image data box, and any other box of size 0: rejected")
    check(heifProblem(smallHeif + box64("free", [1, 2])) == nil && [15, UInt64.max, 19].allSatisfy { heifProblem(smallHeif + box64("free", [1, 2], size: $0)) != nil }, "64-bit box size accepted if exact, rejected if not")
    check(heifProblem(smallHeif, minimum: 3000) == nil && heifProblem(smallHeif, minimum: 3001) != nil && inspectHeif(smallHeif, size: fullSize).problem != nil && inspectHeif(heif, size: fullSize).problem == nil, "less than 1,000,000 bytes of image data rejected")
    check([1, 1500, 1_000_000].allSatisfy { x in heifProblem(makeHeif { $0.shift = x }) != nil && heifProblem(makeHeif { $0.extra = x }) != nil } && heifProblem(makeHeif { $0.shift = -10_000 }) != nil && heifProblem(makeHeif { $0.extra = -1500 }) != nil, "item outside the image data, or of length 0: rejected")
    check(heifProblem(makeHeif { $0.method = 2 }) != nil && heifProblem(makeHeif { $0.reference = 1 }) != nil && heifProblem(makeHeif { $0.repeated = true }) != nil && heifProblem(makeHeif { $0.dropped = "idat" }) != nil && heifProblem(makeHeif { $0.version = 3 }) != nil,
          "item in another file, unknown storage or list version, item listed twice, missing idat: rejected")
    check(["pitm", "iloc", "iprp"].allSatisfy { x in heifProblem(makeHeif { $0.dropped = x }) != nil } && heifProblem(makeHeif { $0.main = 9 }) != nil && heifProblem(makeHeif { $0.ispe = false }) != nil, "main image, item list or dimensions missing: rejected")
    check([(7728, 5151), (3888, 2592), (0, 0)].allSatisfy { w in heifProblem(makeHeif { $0.width = w.0; $0.height = w.1 }) != nil }, "main image of any other size rejected")
    check(heifProblem(smallHeif + ftyp()) != nil && heifProblem(box("free", []) + smallHeif) != nil && heifProblem(Data([0]) + smallHeif) != nil && heifProblem((Data(count: 5) + smallHeif).dropFirst(5)) == nil, "second or late ftyp rejected; result does not depend on the place in memory")
    check((0..<mdatAt + 8).allSatisfy { i in [UInt8(0), 0x7F, 0xFF].allSatisfy { v in var d = smallHeif; d[i] = v; _ = heifProblem(d); return true } }, "every header byte damaged in turn: the check always ends without a crash")

    say("-- Tags in the photo")
    func taggedJpeg(_ text: String, count: Int = 60_000, _ size: (Int, Int) = (3888, 2592)) -> Data { makeJpeg(size.0, size.1, count: count, exif: makeExif { $0.extra = goodTags(text) }) }
    func warnings(_ text: String, photo: String) -> [String] { photoWarnings(taggedJpeg(photo, count: 2000), edit(text)) }
    let unchecked = Set(singles.filter { $0.0.key != "film" && settingChecks(photoTags(taggedJpeg("", count: 2000)), $0.1.edit) == [nil] }.map { $0.1.edit.text })
    check(unchecked == Set(truth["push-pull"]!.keys.map { "push-pull=" + $0 } + ["smooth-skin=off", "smooth-skin=weak", "smooth-skin=strong", "wb=as-shot", "wb=fluorescent-1", "wb=fluorescent-2", "wb=fluorescent-3"]), "not checked: push-pull, smooth-skin, wb as-shot and fluorescent-1 to 3; nothing else")
    let checkable = singles.map(\.1.edit.text).filter { !unchecked.contains($0) }
    check(checkable.allSatisfy { warnings($0, photo: $0) == [] }, "right tags accepted for all \(checkable.count) other values")
    check(checkable.filter { !$0.hasPrefix("wb-shift") }.allSatisfy { t in let key = String(t.split(separator: "=")[0]); return checkable.filter { $0.hasPrefix(key + "=") && $0 != t }.allSatisfy { warnings(t, photo: $0) == [key] } } && warnings("wb-shift=2:3", photo: "wb-shift=3:2") == ["wb-shift"], "the tags of every other value of the same setting: warning that names it")
    let tagged = taggedJpeg("wb-shift=9:-9,highlight=4", count: 2000), tagEnd = 4 + Int(tagged[4]) << 8 + Int(tagged[5])
    check((0..<tagEnd).allSatisfy { photoTags(tagged.prefix($0)) == nil } && (0..<tagEnd).allSatisfy { i in [UInt8(0), 0x7F, 0xFF].allSatisfy { v in var d = tagged; d[i] = v; _ = photoTags(d); return true } }, "tag reader: cut off anywhere not readable, every byte damaged in turn never a crash")
    check(photoWarnings(makeJpeg(3888, 2592), edit("nr=0,push-pull=1")) == ["nr"] && photoWarnings(heif, render(.fullHeif, "nr=0")) == [], "unreadable maker note: warning; HEIF: not checked")

    say("-- RAF input and output paths")
    let raf = makeRaf()
    check(rafProblem(raf) == nil && ["X-T50", "X-T4", "X100V", ""].allSatisfy { rafProblem(makeRaf(model: $0)) != nil }, "X-T5 RAF accepted, other models rejected, also X-T50")
    check([Data("X".utf8) + raf.dropFirst(), raf.dropLast(), raf + [0], makeRaf(size: 4_999_999), makeRaf(size: 90_000_001)].allSatisfy { rafProblem($0) != nil } && rafProblem(makeRaf(size: 90_000_000)) == nil, "wrong start, cut, extended, too small or too large RAF rejected")
    func refused(_ p: String, volumes: String = "/Volumes") -> Bool { (try? checkOutputPath(p, volumes: volumes)) == nil }
    check(["/Volumes/CARD/x.JPG", "/volumes/CARD/x.JPG", "//Volumes/./CARD/x.JPG", "/tmp/../Volumes/x.JPG"].allSatisfy { refused($0) } && refused("") && refused("/tmp/") && refused("/no-such-folder-xyz/x.JPG"), "output on /Volumes, without a name or folder refused")
    var template = Array((NSTemporaryDirectory() + "/fss-develop-selftest-XXXXXX").utf8CString)
    if mkdtemp(&template) != nil {
        let dir = String(decoding: template.dropLast().map { UInt8(bitPattern: $0) }, as: UTF8.self), fm = FileManager.default
        let real = (try? resolved(dir, volumes: "/Volumes")) ?? dir, file = dir + "/ok.JPG"
        for f in ["disks", "folder.RAF"] { try? fm.createDirectory(atPath: dir + "/" + f, withIntermediateDirectories: false) }
        try? fm.createSymbolicLink(atPath: dir + "/vol", withDestinationPath: dir + "/disks")
        check(refused(dir + "/vol/x.JPG", volumes: real + "/disks") && !refused(file), "output through a link into a refused folder refused, normal path accepted")
        var s = stat()
        check(savePrivately(shortJpeg, to: file) == nil && stat(file, &s) == 0 && s.st_mode & 0o777 == 0o600 && fm.contents(atPath: file) == shortJpeg, "file saved with permissions 0600 and read back")
        check(refused(file) && savePrivately(Data([9]), to: file) != nil && fm.contents(atPath: file) == shortJpeg, "existing file not overwritten")
        for (name, data) in [("a.RAF", raf), ("e.RAF", Data([1])), ("f.RAF", raf.dropLast())] { _ = fm.createFile(atPath: dir + "/" + name, contents: Data(data), attributes: [.posixPermissions: 0o400]) }
        check((try? loadRaf(dir + "/a.RAF")) == raf && fm.contents(atPath: dir + "/a.RAF") == raf, "write-protected RAF read completely and left unchanged")
        _ = mkfifo(dir + "/pipe.RAF", 0o600)
        check(["e.RAF", "f.RAF", "folder.RAF", "pipe.RAF", "missing.RAF"].allSatisfy { (try? loadRaf(dir + "/" + $0)) == nil }, "stub, cut file, folder, pipe and missing file refused")
        check(takeLock(dir + "/lock") == nil && takeLock(dir + "/lock") == .busy && takeLock(dir + "/missing/lock") == .disk, "the lock for one helper at a time is given once only")
        try? fm.removeItem(atPath: dir)
    } else { check(false, "temporary folder") }
    check(rafProblem(sampleRaf(seed: 3)) == nil, "drawn sample file passes the RAF check")

    say("-- Complete sessions against a simulated camera")
    struct Outcome {
        var sent: [(command: Data, out: Data)] = [], closes = 0, code: Int32?, exits = 0, files: [String: Data] = [:], published: [String] = []
        var events: [String] = [], stop: (code: StopCode, powerCycle: Bool)?, log = "", time = 0.0, warnings: [String] = [], sentAtStop = 0, endedBeforeBegin = false
    }
    func result(_ x: Render) -> Data {
        x.kind == .fullHeif ? heif : x.kind == .fullJpeg ? taggedJpeg(x.edit.text, count: 1_100_000, (7728, 5152)) : taggedJpeg(x.edit.text)
    }
    /// Renders are asked for one by one, each when the session reports that it is free, like the app does. `at` = extra actions by time.
    func run(_ l: [Render], _ faults: [Int: FakeCamera.Fault] = [:], saveError: String? = nil, publishError: String? = nil, closeFirst: Bool = false, at: [(Double, (Session) -> Void)] = [], _ setup: (FakeCamera) -> Void = { _ in }) -> Outcome {
        var out = Outcome(), queue = Array(l.enumerated()), session: Session!
        let clock = VirtualClock(), cam = FakeCamera(schedule: clock.schedule)
        cam.deviceInfo = info; cam.profile = profile; cam.faults = faults
        cam.listings = [[]] + l.indices.flatMap { [[], [], [UInt32(4 + 3 * $0)], []] }
        cam.results = l.map { let f = result($0); return (fakeObjectInfo(f.count, format: $0.type.format), f) }
        setup(cam)
        func next() { if out.stop != nil { return }; if queue.isEmpty { session.close() } else { let (i, x) = queue.removeFirst(); session.render(id: i, x, out: "f\(i)") } }
        session = Session(raf: smallRaf, link: cam, save: { if saveError == nil { out.files[$0] = $1 }; return saveError },
                          publish: { if publishError == nil { out.published.append($0) }; return publishError }, now: { clock.now }, schedule: clock.schedule,
                          log: { out.log += $0 + "\n" }, emit: { event in
                              switch event {
                              case .uploading: out.events.append("uploading")
                              case .ready: out.events.append("ready"); clock.schedule(0) { next() }
                              case .rendered(let f): out.events.append("rendered\(f.id)"); out.warnings += f.warnings; clock.schedule(0) { next() }
                              case .refused(let id, _): out.events.append("refused\(id)"); clock.schedule(0) { next() }
                              case .stopped(let code, _, let powerCycle): out.events.append("stopped"); out.stop = (code, powerCycle); out.sentAtStop = cam.sent.count
                              case .closed: out.events.append("closed")
                              }
                          }, exitWith: { out.code = $0; out.exits += 1; out.time = clock.now })
        for (time, action) in at { clock.schedule(time) { action(session) } }
        if closeFirst { session.close(); clock.runAll(); out.endedBeforeBegin = out.exits == 1 }
        session.begin()
        clock.runAll()      // also delivers every late answer after the end
        out.sent = cam.sent; out.closes = cam.closes
        return out
    }
    typealias Traffic = [(UInt16, [UInt32], Data)]
    /// The complete expected traffic, written out independently of the step lists. Two polls per render.
    func traffic(_ l: [Render]) -> Traffic {
        let list: (UInt16, [UInt32], Data) = (0x1007, [0xFFFFFFFF, 0, 0], Data())
        var t: Traffic = [(0x1001, [], Data()), (0x1015, [0xD16E], Data()), list, (0x900C, [0, 0, 0], buildUploadInfo(size: 5)), (0x900D, [], smallRaf), (0x1015, [0xD185], Data())]
        for (i, x) in l.enumerated() {
            let h = UInt32(4 + 3 * i)
            t += [(0x1016, [0xD185], patched(x)), (0x1015, [0xD185], Data()), list, (0x1016, [0xD183], one), list, list, (0x1008, [h], Data()), (0x1009, [h], Data()), (0x100B, [h], Data()), list]
        }
        return t
    }
    func isTraffic(_ o: Outcome, _ t: Traffic) -> Bool {
        o.sent.count == t.count && zip(o.sent, t).enumerated().allSatisfy { i, x in x.0.command == buildCommand(code: x.1.0, transaction: UInt32(i + 1), params: x.1.1) && x.0.out == x.1.2 }
    }
    /// Exactly the first n expected commands, nothing after them, the right number of close requests, right advice.
    func stopped(_ o: Outcome, _ code: StopCode, after n: Int, _ t: Traffic, closes: Int = 1) -> Bool {
        isTraffic(o, Array(t.prefix(n))) && o.closes == closes && o.code == 1 && o.exits == 1 && o.stop?.code == code && o.events.suffix(2) == ["stopped", "closed"] && o.events.filter { $0 == "stopped" }.count == 1
            && o.stop?.powerCycle == ((n >= 4 && code != .photo) || code == .leftover || [.camera, .timeout].contains(code))
    }
    func complete(_ o: Outcome, _ l: [Render]) -> Bool {
        isTraffic(o, traffic(l)) && o.closes == 1 && o.code == 0 && o.exits == 1 && o.stop == nil && o.warnings.isEmpty && o.published == l.indices.map { "f\($0)" }
            && l.indices.allSatisfy { o.files["f\($0)"] == result(l[$0]) } && o.events == ["uploading", "ready"] + l.indices.map { "rendered\($0)" } + ["closed"]
    }
    let pair = [small, full], t = traffic(pair)
    check(complete(run([]), []), "no render: upload, profile, close")
    check([[small], pair, [small, heifRender], [heifRender], [full, heifRender, small, small]].allSatisfy { complete(run($0), $0) }, "1 to 4 renders: every command exactly as planned, 1 upload, one trigger and one delete each, exit 0")
    let many = (0..<30).map { edit("highlight=\($0 % 5),film=\(filmTable[$0 % 11].name)") }
    check(complete(run(many), many), "30 renders of one RAF in one session")
    let all18 = [edit(everything), edit("film=acros,kelvin=3000"), render(.fullJpeg, "clarity=5,film=velvia"), render(.fullHeif, "film=reala-ace,highlight=2")]
    check(complete(run(all18), all18), "renders that together use all 18 settings: exactly as planned, tags in the photos right")
    check(mixed.prefix(250).allSatisfy { complete(run([$0]), [$0]) }, "250 mixed renders: complete session each")
    var o = run(pair)
    check(!o.log.lowercased().contains(fakeSerial.lowercased()) && !o.log.contains("DSCF") && o.log.contains("AS SHOT"), "log contains neither serial number nor the camera's file name")

    let stops: [(StopCode, Int, String, (FakeCamera) -> Void)] = [
        (.model, 1, "X-T50", { $0.deviceInfo = fakeDeviceInfo(model: "X-T50") }), (.model, 1, "other maker", { $0.deviceInfo = fakeDeviceInfo(maker: "OTHER") }),
        (.firmware, 1, "other firmware", { $0.deviceInfo = fakeDeviceInfo(version: "4.20") }), (.mode, 2, "USB mode not 6", { $0.faults = [2: .data(u16(5))] }),
        (.leftover, 3, "object list not empty at start", { $0.listings = [[1]] }), (.rejected, 6, "RAF not accepted (0x2002)", { $0.faults = [6: .code(0x2002)] }),
        (.camera, 6, "profile with wrong length", { $0.profile = profile.dropLast() }), (.camera, 6, "header byte 0x1FD not zero", { $0.profile[0x1FD] = 1 }), (.photo, 6, "photo not L 3:2", { $0.profile = fakeProfile([.imageSize: 1]) }),
        (.camera, 9, "object appears before the trigger", { $0.listings = [[], [1]] }), (.camera, 12, "two new objects", { $0.listings = [[], [], [], [2, 3]] }),
        (.camera, 12, "handle 0", { $0.listings = [[], [], [], [0]] }), (.camera, 16, "list not empty after the delete", { $0.listings = [[], [], [], [4], [4]] }),
        (.camera, 19, "object appears before the second trigger", { $0.listings = [[], [], [], [4], [], [6]] }),
        (.camera, 22, "second result with the first one's handle", { $0.listings = [[], [], [], [4], [], [], [], [4]] })]
    for (code, n, name, setup) in stops { check(stopped(run(pair) { setup($0) }, code, after: n, t), "\(name): stops after command \(n), code \(code.rawValue)") }
    check((known.map { $0 } + [0xD16E, 0xD183, 0xD185]).allSatisfy { m in stopped(run(pair) { $0.deviceInfo = fakeDeviceInfo(without: m) }, .mode, after: 1, t) }, "any missing camera function: stops after command 1")
    check([8, 18].allSatisfy { n in [Field.fileType, .imageSize, .quality, .clarity, .teleconverter].allSatisfy { f in stopped(run(pair, [n: .data(back(pair[(n - 8) / 10], [f: 77]))]), .camera, after: n, t) } }, "any value differs in the read-back: no trigger")
    check(complete(run([edit("grain=off")], [8: .data(back(edit("grain=off"), [.grain: 6]))]), [edit("grain=off")]), "grain off read back as 6: the session continues")
    for x in [small, full, heifRender] {
        func second(_ d: Data, _ f: Data = Data()) -> Outcome { run([small, x]) { $0.results[1] = (d, f) } }
        let t = traffic([small, x]), z = x.sizes
        check([z.lowerBound - 1, z.upperBound + 1, 0].allSatisfy { stopped(second(fakeObjectInfo($0, format: x.type.format)), .result, after: 23, t) } && [UInt16(0x3801), 0x3812, 0x380D, 0xF802].filter { $0 != x.type.format }.allSatisfy { stopped(second(fakeObjectInfo(2_000_000, format: $0)), .result, after: 23, t) }
              && stopped(second(fakeObjectInfo(2_000_000, format: x.type.format, protection: 1)), .result, after: 23, t), "\(x.kind.rawValue): other size, format or protection announced: not fetched, not deleted")
        var broken = result(x)
        if x.type == .heif { let at = broken.count - 1_200_008; broken.replaceSubrange(at..<at + 4, with: be(2_145_378_312, 4)) } else { broken.replaceSubrange(broken.count - 2..<broken.count, with: [0, 0]) }
        o = second(fakeObjectInfo(broken.count, format: x.type.format), broken)
        check(stopped(o, .result, after: 24, t) && o.files["f1"] == broken && o.published == ["f0"], "\(x.kind.rawValue): content broken: kept as .unverified, not deleted")
        o = second(fakeObjectInfo(broken.count, format: x.type.format), broken.dropLast())
        check(stopped(o, .result, after: 24, t) && o.files["f1"] == nil, "\(x.kind.rawValue): shorter than announced: not saved, not deleted")
    }
    check(stopped(run(pair, saveError: "disk full"), .disk, after: 14, t) && stopped(run(pair, publishError: "no"), .disk, after: 14, t), "saving or renaming fails: not deleted, no next render")
    for (n, k) in kinds.enumerated() {
        let code: StopCode = n < 5 ? .camera : .timeout, closes = [1, 0, 0, 1, 0, 0, 0][n]
        let bad = (1...26).filter { at in
            let o = run(pair, [at: k]), saved = at <= 14 ? 0 : at <= 24 ? 1 : 2
            return !(stopped(o, code, after: at, t, closes: closes) && o.published.count == saved && o.events.filter { $0.hasPrefix("rendered") } == (0..<saved).map { "rendered\($0)" })
        }
        check(bad.isEmpty, "failure kind \(n + 1) of \(kinds.count) at each of the 26 commands: nothing sent afterwards, saved results reported" + (bad.isEmpty ? "" : ", wrong at \(bad)"))
    }
    check([3, 9, 11, 12, 16, 19].allSatisfy { at in [Data(), u32(1), u32(0) + [0]].allSatisfy { stopped(run(pair, [at: .data($0)]), .camera, after: at, t) } }, "malformed object list with a good response: never taken for an empty one")
    check([(1, StopCode.camera), (2, .mode), (13, .camera)].allSatisfy { at, code in [Data(), Data([6])].allSatisfy { stopped(run(pair, [at: .data($0)]), code, after: at, t) } }, "unreadable device information, USB mode or result description with a good response: stops")
    o = run([small]) { $0.listings = [[]] }
    check((500...600).contains(o.sent.count - 10) && o.time > 60 && o.time < 61 && o.closes == 0 && o.stop?.code == .timeout && o.stop?.powerCycle == true, "no result: \(o.sent.count - 10) polls in 60 s, one trigger, no delete")
    check(complete(run(pair, [14: .late(59.5), 17: .late(9)]), pair) && complete(run(pair, [5: .late(170)]), pair), "slow answers within the limits are not cut short; the first render's limit does not stop the second")
    check([59.6, 59.9].allSatisfy { complete(run(pair, [14: .late($0)]), pair) }, "the conversion limit stops neither a later render nor a running download")
    func limit(_ n: Int) -> Double { (run([small], [n: .silent]).time - run([small], [n: .code(0x2019)]).time).rounded() }
    check([1, 2, 3].allSatisfy { limit($0) == 5 } && [4, 6, 7, 8, 9, 10, 11, 13, 15, 16].allSatisfy { limit($0) == 10 } && limit(5) == 180 && limit(14) == 60, "time limits: 5 s before the upload, 10 s after, upload 180 s, download 60 s")
    o = run([small]) { $0.confirmsClose = false }
    check(isTraffic(o, traffic([small])) && o.closes == 1 && o.code == 1 && o.stop?.powerCycle == true, "close not confirmed: asked once only, reported")
    let bad = (0...30).filter { i in let o = run(pair, at: [(Double(i) * 0.02 + 0.005, { $0.stop(.lost, "x") })]); return !stopped(o, .lost, after: o.sentAtStop, t) }
    check(bad.isEmpty, "connection lost at 31 moments: nothing sent afterwards" + (bad.isEmpty ? "" : ", wrong at \(bad)"))
    o = run(pair, at: [(0.15, { $0.stop(.lost, "x") })])
    check(stopped(o, .lost, after: 10, t) && o.stop?.powerCycle == true, "connection lost during a development: the camera has to be restarted")

    say("-- Requests while a session runs")
    o = run([small], at: [(0.1, { $0.render(id: 99, full, out: "x") })])
    check(o.events.contains("refused99") && isTraffic(o, traffic([small])) && o.code == 0, "a second request during a development is refused and changes nothing")
    o = run([render(.fullHeif, "clarity=3"), edit("highlight=1")]) { $0.results.removeFirst() }
    check(o.events == ["uploading", "ready", "refused0", "rendered1", "closed"] && o.sent.count == 16 && o.code == 0, "a render the photo does not allow is refused without sending anything; the session goes on")
    // Closing at any moment: before the upload it ends at once, afterwards the current work is completed.
    check((0...40).allSatisfy { i in
        let o = run(pair, at: [(Double(i) * 0.02, { $0.close() })])
        let n = o.sent.count
        return o.closes == 1 && o.code == 0 && o.stop == nil && isTraffic(o, Array(t.prefix(n))) && (n <= 3 || n == 6 || n == 16 || n == 26)
    }, "asked to close at 41 moments: never in the middle of an upload or a development")
    o = run(pair, closeFirst: true)
    check(o.endedBeforeBegin && o.sent.isEmpty && o.events == ["closed"] && o.closes == 1 && o.code == 0, "asked to close before the first command: ends at once")
    o = run([edit("highlight=1,shadow=1"), small]) { cam in let f = taggedJpeg("highlight=1,shadow=0"); cam.results[0] = (fakeObjectInfo(f.count), f) }
    check(o.warnings == ["shadow"] && o.published.count == 2 && o.code == 0, "a setting that is not in the photo's tags is reported with the file")

    slotSelfTest(check)

    say("SELF-TEST: \(passed) passed, \(failed) failed. No camera was contacted.")
    return failed == 0 ? 0 : 1
}
