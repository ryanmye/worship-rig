// Lane PL2: unit tests for the plugin host's pure Swift (RigPluginManifest.swift, RigPluginPolicy.swift,
// RigPluginFiles.swift, RigPluginStore.swift and, lane PLCI, RigPluginDiag.swift), compiled with swiftc on their own
// by tools/plugins/swift-unit.sh (no Xcode project, no app, no WebKit). test/unit/plugins/swift-unit.test.mjs runs
// that script on a Mac and skips elsewhere.
//   plugin-unit <vectors.json> <scratch dir>   → prints "ok N" or the failures, exits 0 / 1
//   plugin-unit --classify <cases.json>        → for test/unit/plugins/manifest-schema.test.mjs: reads
//                                                [{rig, doc}], prints [{ok, code, field}] (one per case) as JSON
import Foundation

var failures: [String] = []
var passed = 0

func expect(_ ok: Bool, _ what: @autoclosure () -> String, file: StaticString = #file, line: UInt = #line) {
    if ok { passed += 1 } else { failures.append("line \(line): \(what())") }
}

func json(_ s: String) -> Any { try! JSONSerialization.jsonObject(with: Data(s.utf8), options: [.fragmentsAllowed]) }

// MARK: manifest vectors

func setPath(_ obj: Any, _ path: [String], _ value: Any?) -> Any {
    guard let head = path.first else { return value ?? NSNull() }
    let rest = Array(path.dropFirst())
    if var list = obj as? [Any], let i = Int(head) {
        if rest.isEmpty, value == nil { list.remove(at: i); return list }
        if i < list.count {
            list[i] = setPath(list[i], rest, value)
        } else {
            list.append(setPath([String: Any](), rest, value))
        }
        return list
    }
    var d = obj as? [String: Any] ?? [:]
    if rest.isEmpty {
        if let value { d[head] = value } else { d.removeValue(forKey: head) }
    } else {
        d[head] = setPath(d[head] ?? [String: Any](), rest, value)
    }
    return d
}

func runVectors(_ path: String) {
    guard let data = FileManager.default.contents(atPath: path),
          let doc = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let bases = doc["bases"] as? [String: Any], let cases = doc["cases"] as? [[String: Any]],
          let rig = doc["rigVersion"] as? String else {
        failures.append("cannot read \(path)")
        return
    }
    for c in cases {
        let name = c["name"] as? String ?? "?"
        var m: Any = bases[c["base"] as? String ?? ""] ?? [:]
        for (k, v) in (c["set"] as? [String: Any] ?? [:]).sorted(by: { $0.key < $1.key }) {
            m = setPath(m, k.split(separator: ".").map(String.init), v)
        }
        for k in c["del"] as? [String] ?? [] { m = setPath(m, k.split(separator: ".").map(String.init), nil) }
        let bytes = try! JSONSerialization.data(withJSONObject: m)
        let r = RigPluginManifest.parse(bytes, rigVersion: rig)
        check(name, r, c["expect"], reserved: c["reserved"] as? Bool)
    }
    for c in doc["raw"] as? [[String: Any]] ?? [] {
        let name = c["name"] as? String ?? "?"
        let bytes: Data
        if let pad = c["pad"] as? Int {
            bytes = Data(("{\"x\":\"" + String(repeating: "a", count: pad) + "\"}").utf8)
        } else {
            bytes = Data((c["text"] as? String ?? "").utf8)
        }
        check(name, RigPluginManifest.parse(bytes, rigVersion: rig), c["expect"], reserved: nil)
    }
}

func check(_ name: String, _ r: Result<RigPluginManifest, RigPluginManifestError>, _ want: Any?, reserved: Bool?) {
    switch (r, want) {
    case (.success(let m), let w as String) where w == "ok":
        passed += 1
        if let reserved { expect(m.reserved == reserved, "\(name): reserved \(m.reserved)") }
    case (.success, _):
        failures.append("\(name): accepted, wanted \(String(describing: want))")
    case (.failure(let e), let w as [String: Any]):
        let ok = e.code == w["code"] as? String && e.field == w["field"] as? String
            && (w["message"] as? String).map { e.message.contains($0) } ?? true
        expect(ok, "\(name): got \(e.code) \(e.field) '\(e.message)', wanted \(w)")
    case (.failure(let e), _):
        failures.append("\(name): refused \(e.code) \(e.field) '\(e.message)', wanted ok")
    }
}

// MARK: small pieces

func testSemver() {
    expect(RigPluginManifest.compareVersions("2.0.0", "2.0.0") == 0, "2.0.0 = 2.0.0")
    expect(RigPluginManifest.compareVersions("2.0.0", "2.1.0") == -1, "2.0.0 < 2.1.0")
    expect(RigPluginManifest.compareVersions("2.10.0", "2.9.9") == 1, "2.10.0 > 2.9.9")
    expect(RigPluginManifest.compareVersions("2.0.0-beta", "2.0.0") == -1, "pre-release sorts first")
    expect(RigPluginManifest.compareVersions("1.0", "1.0.0") == nil, "1.0 is not semver")
    expect(RigPluginManifest.semver("1.2.3+build.5")?.0 == 1, "build metadata")
    expect(RigPluginManifest.semver("1.2.3-") == nil, "empty pre-release")
}

func testBuckets() {
    var b = RigTokenBucket(rate: 10, burst: 10)
    var n = 0
    for _ in 0..<50 where b.take(0) { n += 1 }
    expect(n == 10, "burst 10, got \(n)")
    expect(!b.take(0.05), "half a token after 50 ms")
    expect(b.take(0.1), "one token after 100 ms")
    var w = RigEventWindow(window: 60)
    expect(w.add(0, 5) == 5, "window add")
    expect(w.add(59.9) == 6, "window keeps 59.9 s")
    expect(w.count(60) == 1, "window drops at 60 s")
}

func testCrashPolicy() {
    var p = RigCrashPolicy(limits: RigPluginLimits())
    expect(p.failed(0) == .restart(after: 1), "1st crash: 1 s")
    expect(p.failed(2) == .restart(after: 5), "2nd crash: 5 s")
    expect(p.failed(8) == .stop, "3rd crash in 10 minutes: stopped")
    var q = RigCrashPolicy(limits: RigPluginLimits())
    _ = q.failed(0)
    expect(q.failed(700) == .restart(after: 5), "spread: 2nd")
    expect(q.failed(1400) == .restart(after: 30), "spread: 3rd is 30 s")
    expect(q.failed(1401) == .restart(after: 30), "two in the window")
    expect(q.failed(1402) == .stop, "three in the window")
    q.reset()
    expect(q.failed(1403) == .restart(after: 1), "reset by the user")
}

func testSwitch() {
    typealias D = RigPluginSwitch.Decision
    // PLUGINS21 (2.1): plugins for everyone; the switch is `developer`; safe start (⌥, RigPluginsOff) either way
    expect(RigPluginSwitch.decide(developer: false, pluginsOff: false, optionHeld: false)
           == D(enabled: true, autoStart: true, developer: false), "off: plugins on, no developer tools")
    expect(RigPluginSwitch.decide(developer: false, pluginsOff: false, optionHeld: true)
           == D(enabled: true, autoStart: false, developer: false), "off + ⌥")
    expect(RigPluginSwitch.decide(developer: false, pluginsOff: true, optionHeld: false)
           == D(enabled: true, autoStart: false, developer: false), "off + RigPluginsOff")
    expect(RigPluginSwitch.decide(developer: true, pluginsOff: false, optionHeld: false)
           == D(enabled: true, autoStart: true, developer: true), "on")
    expect(RigPluginSwitch.decide(developer: true, pluginsOff: false, optionHeld: true)
           == D(enabled: true, autoStart: false, developer: true), "on + ⌥")
    expect(RigPluginSwitch.decide(developer: true, pluginsOff: true, optionHeld: false)
           == D(enabled: true, autoStart: false, developer: true), "on + RigPluginsOff")
}

func testActions() {
    expect(RigPluginActions.refusal("panic") == nil, "panic grantable")
    expect(RigPluginActions.refusal("droneOn") == nil, "page command grantable")
    expect(RigPluginActions.refusal("importJSON")?.contains("never") == true, "importJSON never")
    expect(RigPluginActions.refusal("x") != nil, "unknown")
    expect(RigPluginActions.grantable.isDisjoint(with: RigPluginActions.neverGrantable), "no overlap")
}

func testPaths() {
    for good in ["main.js", "a/b.js", "a b.js", "lib/x.mjs", "_a/b-c.d", "a/b..c"] {
        expect(RigPluginManifest.validRelativePath(good), "path ok: \(good)")
    }
    for bad in ["", "/a", "a/", "a//b", "./a", "a/../b", "..", ".git/x", "a\\b", "a\u{0}b", "a\nb", "main.js\n",
                "Ü.js", "a(b).js", "-a.js", "a/.b", "a:b", String(repeating: "a/", count: 600) + "a"] {
        expect(!RigPluginManifest.validRelativePath(bad), "path refused: \(bad.debugDescription)")
    }
}

// MARK: session

func manifest(_ kind: String, _ perms: String = "{}") -> RigPluginManifest {
    var o: [String: Any] = ["api": "1.0", "id": "org.example.t", "name": "T", "version": "1.0.0", "kind": kind,
                            "minRig": "2.0.0", "entry": "main.js", "author": "a", "license": "MIT",
                            "permissions": json(perms)]
    if kind == "importer" { o["importer"] = ["outputs": ["samples"]] }
    if kind == "integration" { o["integration"] = [String: Any]() }
    let r = RigPluginManifest.parse(try! JSONSerialization.data(withJSONObject: o), rigVersion: "2.0.0")
    if case .success(let m) = r { return m }
    fatalError("test manifest: \(r)")
}

func msg(_ s: String) -> [String: Any] { ["k": "msg", "s": s] }
let up: [String: Any] = ["k": "up", "rtc": "undefined", "wt": "undefined", "md": "undefined", "sp": "undefined"]
let hello = #"{"v":1,"t":"hello","api":"1.0","id":"org.example.t","version":"1.0.0"}"#

func sends(_ out: [RigPluginSession.Output]) -> [[String: Any]] {
    out.compactMap { if case .send(let d) = $0 { return d } else { return nil } }
}
func ended(_ out: [RigPluginSession.Output]) -> (String, Bool)? {
    for o in out { if case .end(let r, let s) = o { return (r, s) } }
    return nil
}
func logTexts(_ out: [RigPluginSession.Output]) -> [String] {
    out.compactMap { if case .log(_, let t) = $0 { return t } else { return nil } }
}
func statuses(_ out: [RigPluginSession.Output]) -> [String] {
    out.compactMap { if case .status(_, let t) = $0 { return t } else { return nil } }
}
func errCode(_ out: [RigPluginSession.Output]) -> String? {
    for d in sends(out) where d["t"] as? String == "result" && d["ok"] as? Bool == false {
        return (d["error"] as? [String: Any])?["code"] as? String
    }
    return nil
}
func session(_ kind: String, _ perms: String = "{}", extra: Set<String> = []) -> RigPluginSession {
    let s = RigPluginSession(manifest: manifest(kind, perms), limits: RigPluginLimits(), rigVersion: "2.0.0",
                             extraMethods: extra)
    _ = s.receive(up, now: 0)
    let o = s.receive(msg(hello), now: 0)
    expect(sends(o).first?["t"] as? String == "welcome", "welcome")
    return s
}

func testSessionSandbox() {
    let s = RigPluginSession(manifest: manifest("integration"), limits: RigPluginLimits(), rigVersion: "2.0.0")
    expect(ended(s.receive(msg(hello), now: 0)) != nil, "a message before the channel check ends the run")
    let t = RigPluginSession(manifest: manifest("integration"), limits: RigPluginLimits(), rigVersion: "2.0.0")
    let r = t.receive(["k": "up", "rtc": "function", "wt": "undefined", "md": "undefined", "sp": "undefined"], now: 0)
    expect(ended(r)?.0.contains("rtc") == true, "WebRTC in the page ends the run: \(String(describing: ended(r)))")
    // PL2 review N3 / S4: each of the four alone ends the run (a check that forgot one passed every test before)
    for (k, v) in [("wt", "function"), ("md", "object"), ("sp", "object")] {
        var f = up
        f[k] = v
        let x = RigPluginSession(manifest: manifest("integration"), limits: RigPluginLimits(), rigVersion: "2.0.0")
        let e = ended(x.receive(f, now: 0))
        expect(e?.0.contains(k) == true && e?.1 == false, "\(k) in the page ends the run: \(String(describing: e))")
    }
    let u = RigPluginSession(manifest: manifest("integration"), limits: RigPluginLimits(), rigVersion: "2.0.0")
    expect(ended(u.receive(["k": "up"], now: 0)) != nil, "an up frame without the probe fails closed")
    // lane PLCI: channel.js says sp "present" without reading it; that runs only where touching it ends the page
    var sp = up
    sp["sp"] = "present"
    let open = RigPluginSession(manifest: manifest("integration"), limits: RigPluginLimits(), rigVersion: "2.0.0")
    let e = ended(open.receive(sp, now: 0))
    expect(e?.0.contains("sp") == true, "sp present with no speech gate ends the run: \(String(describing: e))")
    let gated = RigPluginSession(manifest: manifest("integration"), limits: RigPluginLimits(), rigVersion: "2.0.0",
                                 speechGated: true)
    expect(ended(gated.receive(sp, now: 0)) == nil && gated.sandboxChecked, "sp present behind the speech gate runs")
    for v in ["object", "function", "?"] {
        sp["sp"] = v
        let g = RigPluginSession(manifest: manifest("integration"), limits: RigPluginLimits(), rigVersion: "2.0.0",
                                 speechGated: true)
        expect(ended(g.receive(sp, now: 0)) != nil, "sp \(v) ends the run even behind the speech gate")
    }
    var other = up
    other["rtc"] = "present"
    let g = RigPluginSession(manifest: manifest("integration"), limits: RigPluginLimits(), rigVersion: "2.0.0",
                             speechGated: true)
    expect(ended(g.receive(other, now: 0)) != nil, "the speech gate lets no other feature say present")
}

func testSpeechGate() {
    // lane PLCI: the probe page's reports, whether its process ended (and why), and the WebKit branch (RigSpeechProbe)
    typealias Row = (said: [String], ended: Bool, reason: Int?, branch: Int?, want: RigSpeechGate?)
    let rows: [Row] = [
        (["absent"], false, nil, 625, .absent), (["absent"], true, nil, 618, .absent),
        (["present"], true, 3, 621, .gated), (["present"], true, nil, 620, .gated), (["present"], true, 3, 620, .gated),
        // PLCI review P1: an end of the process on a WebKit not known to gate speech, or not a crash, is no verdict
        (["present"], true, 3, 618, nil), (["present"], true, nil, 619, nil), (["present"], true, 3, 622, nil),
        (["present"], true, 3, nil, nil), (["present"], true, 0, 621, nil), (["present"], true, 2, 621, nil),
        // P3: 'open' then an end within the grace is no verdict (a late kill on a gated WebKit)
        (["present", "open"], false, nil, 618, .open), (["present", "open"], true, 3, 621, nil),
        (["present"], false, nil, 621, nil), ([], true, 3, 621, nil), ([], false, nil, 621, nil),
    ]
    for r in rows {
        let got = RigSpeechGate.verdict(said: r.said, ended: r.ended, reason: r.reason, branch: r.branch)
        expect(got == r.want, "speech gate \(r.said) ended \(r.ended) reason \(String(describing: r.reason)) "
               + "branch \(String(describing: r.branch)): \(String(describing: got))")
    }
    let builds: [(String?, Int?)] = [("20621.3.11.11.3", 621), ("19618.1.15.11.14", 618), ("22625.1.29.11.28", 625),
                                     ("7621", 621), ("", nil), (nil, nil), ("x.1", nil)]
    for (v, want) in builds {
        expect(RigSpeechGate.branch(v) == want, "WebKit branch of \(String(describing: v))")
    }
    expect(RigSpeechGate.refusal.hasPrefix("sandbox: this macOS can't sandbox plugins"), "the refusal says why")
}

func testSessionHello() {
    let s = RigPluginSession(manifest: manifest("integration"), limits: RigPluginLimits(), rigVersion: "2.0.0")
    _ = s.receive(up, now: 0)
    let r = s.receive(msg(#"{"v":1,"t":"call","id":1,"method":"rig.info"}"#), now: 0)
    expect(errCode(r) == nil && r.contains { if case .refused(_, "invalid") = $0 { return true }; return false },
           "a call before hello is invalid")
    let bad = s.receive(msg(#"{"v":1,"t":"hello","api":"1.0","id":"org.example.other","version":"1.0.0"}"#), now: 0)
    expect(ended(bad) != nil, "hello for another id ends the run")
    let t = RigPluginSession(manifest: manifest("integration"), limits: RigPluginLimits(), rigVersion: "2.0.0")
    _ = t.receive(up, now: 0)
    let newer = t.receive(msg(#"{"v":1,"t":"hello","api":"1.1","id":"org.example.t","version":"1.0.0"}"#), now: 0)
    expect(ended(newer) != nil, "hello asking for API 1.1 ends the run")
    let w = session("integration")
    expect(w.helloed, "hello ok")
    let again = w.receive(msg(hello), now: 0)
    expect(again.contains { if case .refused(_, "invalid") = $0 { return true }; return false }, "a second hello")
}

func testSessionRates() {
    let s = session("integration")
    var accepted = 0, limited = 0
    var end: (String, Bool)?
    for i in 0..<400 {
        let o = s.receive(msg(#"{"v":1,"t":"call","id":\#(i),"method":"rig.info"}"#), now: 0)
        if errCode(o) == "rate-limited" { limited += 1 } else if !sends(o).isEmpty { accepted += 1 }
        if let e = ended(o) { end = e; break }
    }
    expect(accepted == 199, "burst: 200 messages a run (hello took one), got \(accepted)")
    expect(limited == 100 && end?.1 == true,
           "100 rate-limited → suspended for the session (\(limited), \(String(describing: end)))")
    expect(s.receive(msg(#"{"v":1,"t":"call","id":"x","method":"rig.info"}"#), now: 2).isEmpty, "nothing after the end")

    let d = session("integration")
    let r = d.receive(["k": "drop", "n": 150], now: 1)
    expect(ended(r)?.1 == true, "the channel's drop report counts: 150 → suspended")
}

func testSessionBad() {
    let s = session("integration")
    var end: (String, Bool)?
    let big = #"{"v":1,"t":"log","text":""# + String(repeating: "x", count: 70_000) + #""}"#
    for i in 0..<25 {
        let text = i % 3 == 0 ? "{not json" : i % 3 == 1 ? big : #"{"v":1,"t":"teleport"}"#
        if let e = ended(s.receive(msg(text), now: 1)) { end = e; break }
    }
    expect(end != nil && end?.1 == false, "20 bad messages in a minute → stopped")
    let v = session("integration")
    let o = v.receive(msg(#"{"v":true,"t":"log","text":"x"}"#), now: 1)
    expect(o.contains { if case .refused(_, "invalid") = $0 { return true }; return false }, "v must be the number 1")
}

func testSessionPermissions() {
    let imp = session("importer", #"{"read":[{"pick":"file","label":"x","types":[".pkg"]}],"write":["samples"]}"#)
    expect(errCode(imp.receive(msg(#"{"v":1,"t":"call","id":1,"method":"rig.act","args":{"name":"panic"}}"#), now: 1))
           == "unknown-method",
           "an importer has no rig.act (api.md §11.1: not for this kind)")
    expect(errCode(imp.receive(msg(#"{"v":1,"t":"call","id":2,"method":"fs.open","args":{"h":"h1"}}"#), now: 1))
           == "unknown-method",
           "fs.open waits for PL3")
    expect(errCode(imp.receive(msg(#"{"v":1,"t":"call","id":3,"method":"convert","args":{}}"#), now: 1))
           == "no-permission",
           "convert without the permission")
    expect(errCode(imp.receive(msg(#"{"v":1,"t":"call","id":4,"method":"shell.exec","args":{}}"#), now: 1))
           == "unknown-method",
           "not in the API")
    let pl3 = session("importer", #"{"read":[{"pick":"file","label":"x","types":[".pkg"]}],"write":["samples"]}"#,
                      extra: ["fs.open"])
    let o = pl3.receive(msg(#"{"v":1,"t":"call","id":"a","method":"fs.open","args":{"h":"h1"}}"#), now: 1)
    expect(o.contains { if case .hostCall(_, "fs.open", _) = $0 { return true }; return false }, "PL3's seam")

    let none = session("importer", #"{"write":["samples"]}"#)
    var end: (String, Bool)?
    for i in 0..<20 {
        if let e = ended(none.receive(msg(
            #"{"v":1,"t":"call","id":\#(i),"method":"fs.list","args":{"path":"/etc"}}"#), now: 1)) {
            end = e
        }
    }
    expect(end != nil && end?.1 == false, "20 calls without permission → stopped (probing)")
}

func testSessionAct() {
    let s = session("integration", #"{"actions":["transposeBy","panic","cueSong"]}"#)
    let ok = s.receive(msg(
        #"{"v":1,"t":"call","id":1,"method":"rig.act","args":{"name":"transposeBy","args":[1]}}"#), now: 1)
    expect(ok.contains { if case .act(_, "transposeBy", _) = $0 { return true }; return false }, "a granted action")
    expect(errCode(s.receive(msg(
        #"{"v":1,"t":"call","id":2,"method":"rig.act","args":{"name":"selectSong"}}"#), now: 1)) == "no-permission",
           "an action not granted")
    expect(errCode(s.receive(msg(
        #"{"v":1,"t":"call","id":3,"method":"rig.act","args":{"name":"importJSON"}}"#), now: 1)) == "no-permission",
           "never grantable")
    var acts = 0
    for i in 0..<15 {
        let o = s.receive(msg(
            #"{"v":1,"t":"call","id":\#(i + 10),"method":"rig.act","args":{"name":"transposeBy","args":[0]}}"#), now: 2)
        if o.contains(where: { if case .act = $0 { return true }; return false }) { acts += 1 }
    }
    expect(acts == 10, "rig.act 10/s: \(acts)")
    var panics = 0
    for i in 0..<8 {
        let o = s.receive(msg(
            #"{"v":1,"t":"call","id":\#(i + 40),"method":"rig.act","args":{"name":"panic"}}"#), now: 2)
        if o.contains(where: { if case .act = $0 { return true }; return false }) { panics += 1 }
    }
    expect(panics == 5, "PANIC has its own 5/s: \(panics)")
    let h = session("integration", #"{"actions":["cueSong"]}"#)
    var heavy = 0
    for i in 0..<8 {
        let o = h.receive(msg(
            #"{"v":1,"t":"call","id":\#(i),"method":"rig.act","args":{"name":"cueSong","args":["s"]}}"#), now: 1)
        if o.contains(where: { if case .act = $0 { return true }; return false }) { heavy += 1 }
    }
    expect(heavy == 4, "HEAVY_OPS burst 4: \(heavy)")
    expect(errCode(s.actResult(callId: 1, ack: ["ok": false, "error": "mac-only"])) == "mac-only", "ack error kept")
    expect(errCode(s.actResult(callId: 1, ack: ["ok": false, "error": "<script>"])) == "failed", "free text → failed")
    expect(errCode(s.actResult(callId: 1, ack: nil)) == "timeout", "no answer → timeout")
    expect(sends(s.actResult(callId: 1, ack: ["ok": true, "ret": 3])).first?["value"] as? Int == 3, "ret")
}

func testSessionMisc() {
    let s = session("integration", #"{"notify":true}"#)
    let n1 = s.receive(msg(#"{"v":1,"t":"call","id":1,"method":"ui.notify","args":{"text":"hi"}}"#), now: 1)
    expect(n1.contains { if case .notify("hi") = $0 { return true }; return false }, "notify")
    expect(errCode(s.receive(msg(#"{"v":1,"t":"call","id":2,"method":"ui.notify","args":{"text":"again"}}"#), now: 5))
           == "rate-limited",
           "one notice every 10 s")
    let q = session("integration")
    expect(errCode(q.receive(msg(#"{"v":1,"t":"call","id":1,"method":"ui.notify","args":{"text":"hi"}}"#), now: 1))
           == "no-permission",
           "notify needs the permission")
    // fromPlugin's log (review round 1): text of at most 2048 characters, level and text required
    let long = String(repeating: "é", count: 2048)
    let lo = q.receive(msg(#"{"v":1,"t":"log","level":"warn","text":"\#(long)"}"#), now: 1)
    var logged = ""
    for o in lo { if case .log(let l, let t) = o { logged = t; expect(l == "warn", "level") } }
    expect(logged.count == 2048, "a 2048-character log: \(logged.count)")
    let over = q.receive(msg(#"{"v":1,"t":"log","level":"warn","text":"\#(long)x"}"#), now: 1)
    let overRefused = over.contains { if case .refused(_, "invalid") = $0 { return true }; return false }
    expect(logTexts(over).isEmpty && overRefused,
           "a 2049-character log is invalid")
    expect(logTexts(q.receive(msg(#"{"v":1,"t":"log","text":"no level"}"#), now: 1)).isEmpty, "log needs a level")
    expect(logTexts(q.receive(msg(#"{"v":1,"t":"log","level":"loud","text":"x"}"#), now: 1)).isEmpty,
           "log level from the enum")
    expect(logTexts(q.receive(msg(#"{"v":1,"t":"log","level":"info"}"#), now: 1)).isEmpty, "log needs text")
    let p1 = q.ping(now: 10)
    expect(!q.pongOverdue(now: 20), "pong not due")
    _ = q.ping(now: 15)
    expect(q.pongOverdue(now: 25), "oldest ping 15 s old")
    _ = q.receive(msg(#"{"v":1,"t":"pong","n":\#(p1["n"] as! Int)}"#), now: 25)
    expect(q.pongOverdue(now: 25), "a pong for an older ping doesn't clear a newer one")
    _ = q.receive(msg(#"{"v":1,"t":"pong","n":2}"#), now: 25)
    expect(!q.pongOverdue(now: 40), "pong clears it")
    expect(RigPluginSession.validId(true as NSNumber) == nil, "a boolean is no id")
    expect(RigPluginSession.validId("") == nil, "an empty id")
    let st = q.receive(msg(
        #"{"v":1,"t":"status","state":"ok","text":"\#(String(repeating: "x", count: 81))"}"#), now: 30)
    expect(statuses(st).isEmpty, "status text over 80 is invalid: \(statuses(st))")
    let st80 = q.receive(msg(
        #"{"v":1,"t":"status","state":"ok","text":"\#(String(repeating: "x", count: 80))"}"#), now: 30)
    expect(statuses(st80).map(\.count) == [80], "status text of 80: \(statuses(st80))")
    expect(q.receive(msg(#"{"v":1,"t":"pong"}"#), now: 30).contains {
        if case .refused(_, "invalid") = $0 { return true }; return false
    }, "a pong without n is invalid")
}


func call(_ id: Any, _ method: String, _ args: String? = nil) -> [String: Any] {
    let idText = id is String ? "\"\(id)\"" : "\(id)"
    let a = args.map { #","args":"# + $0 } ?? ""
    return msg(#"{"v":1,"t":"call","id":"# + idText + #","method":""# + method + "\"" + a + "}")
}
func value(_ out: [RigPluginSession.Output]) -> Any? {
    for d in sends(out) where d["t"] as? String == "result" && d["ok"] as? Bool == true { return d["value"] }
    return nil
}

/// PL1 alignment (api.md §8–§11, messages.schema.json): method results, keys, ids, codes.
func testSessionPL1() {
    let s = session("integration", #"{"notify":true,"actions":["go"]}"#)
    let info = value(s.receive(call(1, "rig.info", "{}"), now: 1)) as? [String: Any]
    expect(info?["rig"] as? String == "2.0.0" && info?["api"] as? String == RigPluginAPI.version, "rig.info {rig, api}")
    expect((info?["methods"] as? [String])?.contains("rig.act") == true, "rig.info methods")
    expect(value(s.receive(call(2, "status.set", #"{"state":"warning","text":"x"}"#), now: 1)) is NSNull,
           "status.set → null; warning is a state")
    expect(errCode(s.receive(call(3, "status.set", #"{"state":"busy"}"#), now: 1)) == "invalid", "busy is no state")
    expect(errCode(s.receive(call(4, "ui.notify", "{\"text\":\"\(String(repeating: "x", count: 81))\"}"), now: 1))
           == "invalid", "ui.notify over 80 characters")
    expect(value(s.receive(call(5, "ui.notify", #"{"text":"hi"}"#), now: 1)) is NSNull, "ui.notify → null")
    let g = s.receive(call(6, "storage.get", #"{"key":"a b/é"}"#), now: 1)
    expect(g.contains { if case .storageGet(_, "a b/é") = $0 { return true }; return false }, "any key of 1-128")
    expect(errCode(s.receive(call(7, "storage.get", "{}"), now: 1)) == "invalid", "storage.get needs a key")
    expect(errCode(s.receive(call(8, "storage.get", "{\"key\":\"\(String(repeating: "k", count: 129))\"}"), now: 1))
           == "invalid", "a key over 128")
    let del = s.receive(call(9, "storage.set", #"{"key":"a","value":null}"#), now: 1)
    expect(del.contains { if case .storageSet(_, "a", nil) = $0 { return true }; return false }, "null deletes")
    expect(errCode(s.receive(call(10, "storage.set", #"{"key":"a"}"#), now: 1)) == "invalid", "storage.set needs value")
    expect(errCode(s.receive(call(11, "settings.migrate", "{}"), now: 1)) == "unknown-method",
           "settings.migrate is host → plugin")
    expect(errCode(s.receive(call(12, "rig.act", #"{"name":"go","args":{"x":1}}"#), now: 1)) == "invalid",
           "rig.act args is an array")
    let a = s.receive(call(13, "rig.act", #"{"name":"go"}"#), now: 1)
    expect(a.contains { if case .act(_, "go", let x) = $0 { return x.isEmpty }; return false }, "args default []")
    expect(errCode(s.receive(call(14, "settings.get", "[1]"), now: 1)) == "invalid", "args is an object")
    // ids (review round 1 S3): 1-64 printable ASCII characters (! to ~) or an integer 0...2^53-1
    expect(RigPluginSession.validId(-1 as NSNumber) == nil, "a negative id")
    expect(RigPluginSession.validId(1.5 as NSNumber) == nil, "a fractional id")
    expect(RigPluginSession.validId(9_007_199_254_740_991 as NSNumber) != nil, "2^53-1")
    expect(RigPluginSession.validId(9_007_199_254_740_992 as NSNumber) == nil, "2^53")
    expect(RigPluginSession.validId(String(repeating: "~", count: 64)) != nil, "64 characters")
    expect(RigPluginSession.validId(String(repeating: "~", count: 65)) == nil, "65 characters")
    expect(RigPluginSession.validId("é") == nil, "S3: not ASCII")
    expect(RigPluginSession.validId("a b") == nil, "S3: no space")
    expect(RigPluginSession.validId("a\n") == nil, "S3: no control character")
    // error codes: the closed list of 16; remote-host's tier refusals are no-permission
    expect(RigPluginError.codes.count == 16, "16 codes")
    for (raw, want) in [("not-trusted", "no-permission"), ("not-allowed", "no-permission"), ("locked", "locked"),
                        ("mac-only", "mac-only"), ("stale", "failed"), ("need-confirm", "failed"),
                        ("history-full", "failed"), ("wrong-pick", "failed")] {
        expect(errCode(s.actResult(callId: 1, ack: ["ok": false, "error": raw])) == want, "\(raw) → \(want)")
    }
    expect((sends([.send(s.error(1, "bogus", "x"))]).first?["error"] as? [String: Any])?["code"] as? String == "failed",
           "a code outside the 14 is never sent")
    // a status message with a state outside the list is refused
    let st = s.receive(msg(#"{"v":1,"t":"status","state":"idle"}"#), now: 1)
    expect(st.contains { if case .refused(_, "invalid") = $0 { return true }; return false }, "idle is no state")
    // a result nobody asked for
    let r = s.receive(msg(#"{"v":1,"t":"result","id":"rig.99","ok":true,"value":1}"#), now: 1)
    expect(r.contains { if case .refused(_, "invalid") = $0 { return true }; return false }, "an unasked result")
    let hc = s.call("importer.scan", ["roots": ["h1"]])
    let hr = s.receive(msg(
        #"{"v":1,"t":"result","id":""# + (hc["id"] as! String) + #"","ok":true,"value":{}}"#), now: 1)
    expect(hr.contains { if case .hostResult(_, "importer.scan", true, _, _) = $0 { return true }; return false },
           "a host call's result, with the method the host called (a result doesn't name it: PL1 round 2)")
    // unknown fields are ignored in messages (PL1: readers ignore what they don't know)
    expect(value(s.receive(msg(#"{"v":1,"t":"call","id":20,"method":"settings.get","later":1}"#), now: 1)) != nil,
           "an unknown field in a message")
    // hello mismatch: stop reason `mismatch`
    let m = RigPluginSession(manifest: manifest("integration"), limits: RigPluginLimits(), rigVersion: "2.0.0")
    _ = m.receive(up, now: 0)
    let mm = m.receive(msg(#"{"v":1,"t":"hello","api":"1.0","id":"org.example.t","version":"1.0.1"}"#), now: 0)
    expect(sends(mm).first?["reason"] as? String == "mismatch" && ended(mm) != nil, "hello version mismatch")
    expect(RigPluginStopReason.all.count == 10, "the ten stop reasons")
}

func settingsManifest(_ version: Int) -> RigPluginManifest {
    let o: [String: Any] = [
        "api": "1.0", "id": "org.example.t", "name": "T", "version": "1.0.0", "kind": "integration",
        "minRig": "2.0.0", "entry": "main.js", "author": "a", "license": "MIT", "permissions": [String: Any](),
        "integration": [String: Any](), "settingsVersion": version,
        "settings": [
            ["key": "seconds", "type": "number", "label": "S", "min": 0, "max": 10, "default": 5, "off": true],
            ["key": "mode", "type": "choice", "label": "M", "choices": [["value": "a", "label": "A"],
                                                                         ["value": "b", "label": "B"]]],
            ["key": "host", "type": "lan-host", "label": "H"],
        ] as [Any],
    ]
    let r = RigPluginManifest.parse(try! JSONSerialization.data(withJSONObject: o), rigVersion: "2.0.0")
    if case .success(let m) = r { return m }
    fatalError("settings manifest: \(r)")
}

/// PL1 api.md §5.3: settings.migrate after hello, before welcome; values checked; 5 s fallback.
func testSessionMigrate() {
    func start(_ stored: RigPluginSettingsRecord?, _ v: Int) -> (RigPluginSession, [RigPluginSession.Output]) {
        let s = RigPluginSession(manifest: settingsManifest(v), limits: RigPluginLimits(), rigVersion: "2.0.0",
                                 stored: stored)
        _ = s.receive(up, now: 0)
        return (s, s.receive(msg(hello), now: 0))
    }
    // no stored values: the defaults, no migration
    let (_, a) = start(nil, 2)
    let w = sends(a).first
    expect(w?["t"] as? String == "welcome", "first install: welcome at once")
    expect((w?["settings"] as? [String: Any])?["seconds"] as? Int == 5, "defaults in welcome")
    // same version: the stored values that fit; a value that doesn't takes the default
    let (_, b) = start(RigPluginSettingsRecord(version: 2, values: ["seconds": 50, "mode": "b", "x": 1]), 2)
    let bs = sends(b).first?["settings"] as? [String: Any]
    expect(bs?["seconds"] as? Int == 5 && bs?["mode"] as? String == "b" && bs?["x"] == nil, "fit: \(bs ?? [:])")
    let (_, off) = start(RigPluginSettingsRecord(version: 2, values: ["seconds": NSNull()]), 2)
    expect((sends(off).first?["settings"] as? [String: Any])?["seconds"] is NSNull, "a number switched off is null")
    // older version: settings.migrate {from, to, values} before welcome
    let (c, co) = start(RigPluginSettingsRecord(version: 1, values: ["secs": 3]), 2)
    let mc = sends(co).first
    expect(mc?["t"] as? String == "call" && mc?["method"] as? String == "settings.migrate", "migrate first")
    let margs = mc?["args"] as? [String: Any]
    expect(margs?["from"] as? Int == 1 && margs?["to"] as? Int == 2 && (margs?["values"] as? [String: Any])?["secs"]
           as? Int == 3, "migrate args: \(margs ?? [:])")
    expect(co.contains { if case .migrating = $0 { return true }; return false }, "the runner arms the 5 s timer")
    expect(!co.contains { if case .ready = $0 { return true }; return false }, "not ready before welcome")
    expect(errCode(c.receive(call(1, "settings.get"), now: 0.5)) == "invalid", "no calls before welcome")
    let id = mc?["id"] as? String ?? ""
    let done = c.receive(msg(
        #"{"v":1,"t":"result","id":""# + id + #"","ok":true,"value":{"values":{"seconds":3,"mode":"z"}}}"#), now: 1)
    var storedRec: RigPluginSettingsRecord?
    for o in done { if case .storeSettings(let r) = o { storedRec = r } }
    expect(storedRec?.version == 2 && storedRec?.values["seconds"] as? Int == 3 && storedRec?.values["mode"] == nil,
           "the answer checked and stored under the new version: \(String(describing: storedRec?.values))")
    let readyAfter = done.contains { if case .ready = $0 { return true }; return false }
    expect(sends(done).first?["t"] as? String == "welcome" && readyAfter,
           "welcome after the migration")
    expect(value(c.receive(call(2, "settings.get"), now: 1)).map { ($0 as? [String: Any])?["seconds"] as? Int } == 3,
           "settings.get has the migrated values")
    // a failed migration: the stored values that fit the new fields, defaults for the rest, nothing stored
    let (f, fo) = start(RigPluginSettingsRecord(version: 1, values: ["seconds": 7, "mode": "q"]), 2)
    let fid = sends(fo).first?["id"] as? String ?? ""
    let fd = f.receive(msg(
        #"{"v":1,"t":"result","id":""# + fid + #"","ok":false,"error":{"code":"failed","message":"x"}}"#), now: 1)
    expect(!fd.contains { if case .storeSettings = $0 { return true }; return false }, "a failure stores nothing")
    let fs = sends(fd).first?["settings"] as? [String: Any]
    expect(fs?["seconds"] as? Int == 7 && fs?["mode"] == nil, "fallback: \(fs ?? [:])")
    // a timeout
    let (t, _) = start(RigPluginSettingsRecord(version: 1, values: [:]), 2)
    let to = t.migrateTimedOut()
    expect(sends(to).first?["t"] as? String == "welcome", "timeout → welcome")
    expect(t.migrateTimedOut().isEmpty, "once")
    // a downgrade (stored newer than the manifest): no call
    let (_, dn) = start(RigPluginSettingsRecord(version: 3, values: ["seconds": 2]), 2)
    expect(sends(dn).first?["t"] as? String == "welcome", "downgrade: no migration")
    // settingsVersion defaults to 1
    expect(manifest("integration").settingsVersion == 1, "settingsVersion defaults to 1")
}

/// PL1 review round 1 (92cf504): repeated ids, method before schema, result shapes, value.settings.migrate, progress,
/// ui.notify text, stored-settings caps, case clashes.
func testRound1() {
    let isInvalid = { (o: [RigPluginSession.Output]) in
        o.contains { if case .refused(_, "invalid") = $0 { return true }; return false }
    }
    // S3: an id the plugin is still waiting on can't be used again; once answered it can
    let s = session("integration", #"{"actions":["go"]}"#)
    let a1 = s.receive(call("k", "rig.act", #"{"name":"go"}"#), now: 1)
    expect(a1.contains { if case .act = $0 { return true }; return false }, "the first rig.act")
    let a2 = s.receive(call("k", "rig.act", #"{"name":"go"}"#), now: 1)
    expect(isInvalid(a2) && sends(a2).isEmpty && !a2.contains { if case .act = $0 { return true }; return false },
           "S3: a repeated unanswered id is refused, not answered: \(a2)")
    let a3 = s.receive(call(7, "rig.act", #"{"name":"go"}"#), now: 1)
    expect(a3.contains { if case .act = $0 { return true }; return false }, "S3: 7 and \"k\" are different ids")
    let a4 = s.receive(call("7", "rig.act", #"{"name":"go"}"#), now: 1)
    expect(a4.contains { if case .act = $0 { return true }; return false }, "S3: \"7\" is not 7")
    _ = s.actResult(callId: "k", ack: ["ok": true])
    let a5 = s.receive(call("k", "rig.act", #"{"name":"go"}"#), now: 2)
    expect(a5.contains { if case .act = $0 { return true }; return false }, "S3: an answered id may be used again")
    // a later lane's method: pending until the runner says it was answered
    let x = session("importer", #"{"read":[{"pick":"folder","label":"L","types":[".x"]}],"write":["samples"]}"#,
                    extra: ["fs.list"])
    let h1 = x.receive(call(1, "fs.list", #"{"h":"h1"}"#), now: 1)
    expect(h1.contains { if case .hostCall = $0 { return true }; return false }, "hostCall")
    expect(isInvalid(x.receive(call(1, "fs.list", #"{"h":"h1"}"#), now: 1)), "S3: repeated while pending")
    x.answered(1 as NSNumber)
    expect(x.receive(call(1, "fs.list", #"{"h":"h1"}"#), now: 1).contains {
        if case .hostCall = $0 { return true }; return false
    }, "S3: free again once answered")
    // bounded: at most maxPendingCalls unanswered at once, then busy (nothing more is held in the app)
    let b = session("importer", #"{"read":[{"pick":"folder","label":"L","types":[".x"]}],"write":["samples"]}"#,
                    extra: ["fs.list"])
    var held = 0
    for i in 0..<300 where b.receive(call(i, "fs.list", #"{"h":"h1"}"#), now: 1 + Double(i) * 0.011).contains(where: {
        if case .hostCall = $0 { return true }; return false
    }) { held += 1 }
    expect(held == RigPluginSession.maxPendingCalls, "at most 256 pending: \(held)")
    expect(errCode(b.receive(call(301, "fs.list", #"{"h":"h1"}"#), now: 5)) == "busy", "the 257th is busy")
    b.answered(0 as NSNumber)
    expect(b.receive(call(302, "fs.list", #"{"h":"h1"}"#), now: 5).contains {
        if case .hostCall = $0 { return true }; return false
    }, "one answered: room again")
    // N5: the method name is checked before the args (wrong direction with bad args → unknown-method)
    expect(errCode(s.receive(call(20, "importer.scan", "[1]"), now: 3)) == "unknown-method",
           "N5: unknown-method before the schema")
    expect(errCode(s.receive(call(21, "settings.migrate", "7"), now: 3)) == "unknown-method",
           "N5: a host → plugin method")
    // results: ok false needs {code, message}; ok true carries no error
    let r = session("integration")
    let hc = r.call("importer.scan", [:])
    let hid = hc["id"] as! String
    expect(isInvalid(r.receive(msg(#"{"v":1,"t":"result","id":""# + hid + #"","ok":false}"#), now: 1)),
           "a failed result without error")
    expect(isInvalid(r.receive(msg(
        #"{"v":1,"t":"result","id":""# + hid + #"","ok":true,"value":1,"error":{"code":"x","message":"y"}}"#),
        now: 1)), "ok true with an error")
    expect(r.receive(msg(#"{"v":1,"t":"result","id":""# + hid + #"","ok":false,"error":{"code":"new","message":"y"}}"#),
                     now: 1).contains { if case .hostResult(_, _, false, _, _) = $0 { return true }; return false },
           "an error code outside 1.0's set is still a result (readers don't enforce the enum)")
    // value.settings.migrate: at most 32 values, else the fallback
    let mm = RigPluginSession(manifest: settingsManifest(2), limits: RigPluginLimits(), rigVersion: "2.0.0",
                              stored: RigPluginSettingsRecord(version: 1, values: ["seconds": 7]))
    _ = mm.receive(up, now: 0)
    let mo = mm.receive(msg(hello), now: 0)
    let mid = sends(mo).first?["id"] as? String ?? ""
    let many = (0..<33).map { "\"k\($0)\":1" }.joined(separator: ",")
    let md = mm.receive(msg(#"{"v":1,"t":"result","id":""# + mid + #"","ok":true,"value":{"values":{"#
                            + many + "}}}"), now: 1)
    expect(!md.contains { if case .storeSettings = $0 { return true }; return false }
           && (sends(md).first?["settings"] as? [String: Any])?["seconds"] as? Int == 7,
           "S4: 33 migrated values are a failure (fallback, nothing stored): \(sends(md))")
    // progress: at most 100 items, each {key, state}; names plainText ≤ 128
    let p = session("importer", #"{"read":[{"pick":"folder","label":"L","types":[".x"]}],"write":["samples"]}"#)
    let item = #"{"key":"k1","state":"done"}"#
    let ok100 = p.receive(msg(#"{"v":1,"t":"progress","state":"importing","items":["#
                              + Array(repeating: item, count: 100).joined(separator: ",") + "]}"), now: 1)
    expect(ok100.contains { if case .progress = $0 { return true }; return false }, "100 progress items")
    let p101 = p.receive(msg(#"{"v":1,"t":"progress","state":"importing","items":["#
                             + Array(repeating: item, count: 101).joined(separator: ",") + "]}"), now: 2)
    expect(isInvalid(p101), "S4: 101 progress items are invalid")
    expect(isInvalid(p.receive(msg(
        #"{"v":1,"t":"progress","state":"importing","items":[{"key":"a b","state":"done"}]}"#),
                               now: 3)), "progress item key: printable ASCII")
    expect(isInvalid(p.receive(msg(
        #"{"v":1,"t":"progress","state":"importing","items":[{"key":"k","state":"done","name":"a\u202eb"}]}"#),
        now: 4)), "N8: progress item name is plainText")
    // ui.notify text is plainText
    let n = session("integration", #"{"notify":true}"#)
    expect(errCode(n.receive(call(1, "ui.notify", #"{"text":"a\u202eb"}"#), now: 1)) == "invalid",
           "N8: ui.notify with a bidi control")
    expect(errCode(n.receive(call(2, "status.set", #"{"state":"ok","text":"a\tb"}"#), now: 1)) == "invalid",
           "N8: status.set text with a tab")
    // stored settings caps (api.md §5.1): text / secret ≤ 1024, lan-host pattern, map ≤ 64 of ≤ 256, 16 KiB in all
    let f = { (type: String, v: Any) in RigPluginSettings.fits(v, ["key": "k", "type": type, "label": "L"]) }
    expect(f("text", String(repeating: "x", count: 1024)) && !f("text", String(repeating: "x", count: 1025)),
           "text ≤ 1024")
    expect(!f("secret", String(repeating: "x", count: 1025)), "secret ≤ 1024")
    expect(f("lan-host", "192.168.1.2") && !f("lan-host", "a b") && !f("lan-host", "") && !f("lan-host", "x\n"),
           "lan-host pattern")
    var map64: [String: Any] = [:]
    for i in 0..<64 { map64["k\(i)"] = 1 }
    expect(f("map", map64), "a map of 64")
    map64["k64"] = 1
    expect(!f("map", map64), "a map of 65")
    expect(!f("map", ["k": String(repeating: "x", count: 257)]) && f("map", ["k": String(repeating: "x", count: 256)]),
           "map values ≤ 256")
    expect(!f("map", ["": 1]) && !f("map", ["a\u{202E}": 1]), "map names plainText 1-64")
    var big: [[String: Any]] = []
    for i in 0..<20 { big.append(["key": "t\(i)", "type": "text", "label": "T"]) }
    var o = manifestDict("integration")
    o["settings"] = big
    let bm = RigPluginManifest.parse(try! JSONSerialization.data(withJSONObject: o), rigVersion: "2.0.0")
    if case .success(let m) = bm {
        var vals: [String: Any] = [:]
        for i in 0..<20 { vals["t\(i)"] = String(repeating: "x", count: 1000) }
        expect(RigPluginSettings.fit(vals, m).isEmpty, "over 16 KiB of values together: the defaults (none)")
        vals = ["t0": "small"]
        expect(RigPluginSettings.fit(vals, m)["t0"] as? String == "small", "under the cap: kept")
    } else {
        expect(false, "big settings manifest: \(bm)")
    }
    // N7 / N12: case clashes (tested directly: this volume can't hold both)
    expect(RigPluginFiles.caseClash(["a.js", "lib/A.js", "lib/a.js"]).map { [$0.0, $0.1] } == ["lib/A.js", "lib/a.js"],
           "N7: a case clash")
    expect(RigPluginFiles.caseClash(["a.js", "b.js"]) == nil, "no clash")
    // N12: path segments
    expect(RigPluginManifest.validRelativePath(String(repeating: "a", count: 255)), "a 255-character segment")
    expect(!RigPluginManifest.validRelativePath(String(repeating: "a", count: 256)), "a 256-character segment")
    expect(!RigPluginManifest.validRelativePath("a /b") && !RigPluginManifest.validRelativePath("a./b"),
           "N12: no segment ends in a space or '.'")
    let deep = Array(repeating: String(repeating: "a", count: 200), count: 6).joined(separator: "/")
    expect(!RigPluginManifest.validRelativePath(deep), "N12: at most 1024 characters")
    expect(!RigPluginManifest.validRelativePath("~f/h1"), "N7: '~' is the host's")
}

/// RigPluginStore: install copies and records, refusals, the settings record, storage, the reserved-id seam.
func testStore(_ scratch: String) {
    let fm = FileManager.default
    let root = URL(fileURLWithPath: scratch).appendingPathComponent("store-\(getpid())")
    try? fm.removeItem(at: root)
    let src = root.appendingPathComponent("src")
    try! fm.createDirectory(at: src, withIntermediateDirectories: true)
    let man: [String: Any] = ["api": "1.0", "id": "com.ryanmye.t", "name": "T", "version": "1.0.0",
                              "kind": "integration", "minRig": "2.0.0", "entry": "main.js", "author": "a",
                              "license": "MIT", "permissions": [String: Any](), "integration": [String: Any]()]
    try! JSONSerialization.data(withJSONObject: man).write(to: src.appendingPathComponent("manifest.json"))
    try! Data("x".utf8).write(to: src.appendingPathComponent("main.js"))
    let store = RigPluginStore(root: root.appendingPathComponent("Plugins"), persist: false)
    // PLUGINS21 (2.1): the default refuses a reserved id unsigned; the self-test's relaxed seam accepts it
    do { _ = try store.install(from: src, rigVersion: "2.0.0"); failures.append("2.1: a reserved id installed unsigned") }
    catch let e as RigPluginFilesError { expect(e.message.contains("reserved"), "2.1 reserved rule: \(e.message)") }
    catch { failures.append("\(error)") }
    store.reservedIdPolicy = { _, _ in nil }
    let p = try? store.install(from: src, rigVersion: "2.0.0")
    expect(p?.id == "com.ryanmye.t" && p?.enabled == false, "installed, disabled (the relaxed seam)")
    expect(store.list(rigVersion: "2.0.0").map(\.id) == ["com.ryanmye.t"], "listed")
    expect(store.settings("com.ryanmye.t") == nil, "no settings stored")
    store.setSettings("com.ryanmye.t", RigPluginSettingsRecord(version: 2, values: ["a": NSNull(), "b": 1]))
    let rec = store.settings("com.ryanmye.t")
    expect(rec?.version == 2 && rec?.values["a"] is NSNull && rec?.values["b"] as? Int == 1, "settings record")
    expect(store.storageSet("com.ryanmye.t", "k", ["x": 1], max: 1000) == nil, "storage.set")
    expect((store.storage("com.ryanmye.t")["k"] as? [String: Any])?["x"] as? Int == 1, "storage.get")
    expect(store.storageSet("com.ryanmye.t", "big", String(repeating: "x", count: 2000), max: 1000) == "too-large",
           "storage over its size")
    expect(store.storageSet("com.ryanmye.t", "k", nil, max: 1000) == nil && store.storage("com.ryanmye.t")["k"] == nil,
           "null deletes")
    // a file the manifest doesn't name may be in the folder; a name outside the pattern refuses the folder
    try! Data("x".utf8).write(to: src.appendingPathComponent("é.js"))
    expect((try? store.install(from: src, rigVersion: "2.0.0")) == nil, "a non-ASCII file name refuses the folder")
    try! fm.removeItem(at: src.appendingPathComponent("é.js"))
    // a tampered manifest after install: listed as a problem, not run
    let installed = root.appendingPathComponent("Plugins/com.ryanmye.t/1.0.0/manifest.json")
    var tampered = man
    tampered["name"] = "Changed"
    try! JSONSerialization.data(withJSONObject: tampered).write(to: installed)
    expect(store.list(rigVersion: "2.0.0").isEmpty && store.problems["com.ryanmye.t"] != nil, "a changed manifest")
    try? store.remove("com.ryanmye.t")
    expect(!fm.fileExists(atPath: root.appendingPathComponent("Plugins/com.ryanmye.t").path), "removed")
    try? fm.removeItem(at: root)
}

/// The PL2 skeptic review (native/docs/reviews/pl2-skeptic.md): S1 (a reinstall lands disabled), S2 (storage: its
/// own bucket; parsed once, written behind), N1 (a secret split by invisible characters is still redacted).
func testReviewPL2(_ scratch: String) {
    let fm = FileManager.default
    let root = URL(fileURLWithPath: scratch).appendingPathComponent("review-\(getpid())")
    try? fm.removeItem(at: root)
    defer { try? fm.removeItem(at: root) }
    let src = root.appendingPathComponent("src")
    try! fm.createDirectory(at: src, withIntermediateDirectories: true)
    var man: [String: Any] = ["api": "1.0", "id": "org.example.r", "name": "R", "version": "1.0.0",
                              "kind": "integration", "minRig": "2.0.0", "entry": "main.js", "author": "a",
                              "license": "MIT", "permissions": [String: Any](), "integration": [String: Any]()]
    try! JSONSerialization.data(withJSONObject: man).write(to: src.appendingPathComponent("manifest.json"))
    try! Data("x".utf8).write(to: src.appendingPathComponent("main.js"))
    let pluginsDir = root.appendingPathComponent("Plugins")
    let store = RigPluginStore(root: pluginsDir, persist: false)
    _ = try? store.install(from: src, rigVersion: "2.0.0")
    store.setEnabled("org.example.r", true)
    // S1: the same id again, asking for more: installed disabled; the user's sheet (PL4) enables it
    man["version"] = "1.0.1"
    man["permissions"] = ["actions": ["panic", "selectSong", "transposeBy"]]
    try! JSONSerialization.data(withJSONObject: man).write(to: src.appendingPathComponent("manifest.json"))
    let up2 = try? store.install(from: src, rigVersion: "2.0.0")
    let loaded = try? store.load("org.example.r", rigVersion: "2.0.0").get()
    expect(up2?.enabled == false && !store.isEnabled("org.example.r") && loaded?.enabled == false
           && loaded?.manifest.actions.count == 3, "S1: an upgrade over an enabled copy lands disabled")
    store.setEnabled("org.example.r", true)
    _ = try? store.install(from: src, rigVersion: "2.0.0")
    expect(!store.isEnabled("org.example.r"), "S1: a reinstall of the same version lands disabled")

    // S2: the session's storage bucket: 20 at once, then rate-limited (10/s after)
    let s = session("integration")
    var limited = 0
    for i in 0..<25 {
        let o = s.receive(call(100 + i, "storage.set", #"{"key":"k","value":1}"#), now: 5)
        if errCode(o) == "rate-limited" { limited += 1 }
    }
    expect(limited == 5, "S2: storage.* over 20 at once is rate-limited: \(limited) of 25")
    let later = s.receive(call(200, "storage.get", #"{"key":"k"}"#), now: 6)
    expect(errCode(later) == nil, "S2: a second later, storage again: \(later)")
    // S2: a 250 KB data.json is parsed once; 100 sets cost little (they used to re-read and rewrite it each time:
    // ~1.6 s with -O on the review's Mac mini)
    let id = "org.example.r"
    let big = (0..<25_000).map { $0 % 10 }
    for k in ["a", "b", "c", "d", "e"] {
        expect(store.storageSet(id, k, big, max: 256 * 1024) == nil, "S2: fill \(k)")
    }
    store.flushStorage()
    let fresh = RigPluginStore(root: pluginsDir, persist: false)
    let t0 = Date()
    for i in 0..<100 { _ = fresh.storageSet(id, "n", i, max: 256 * 1024) }
    for _ in 0..<100 { _ = fresh.storage(id)["n"] }
    let took = Date().timeIntervalSince(t0)
    expect(took < 0.15, "S2: 100 sets and 100 gets over a ~250 KB store: \(Int(took * 1000)) ms")
    expect(fresh.storage(id)["n"] as? Int == 99 && (fresh.storage(id)["a"] as? [Any])?.count == 25_000,
           "S2: the values")
    // what was answered is what data.json holds once written, and the size rule is data.json's size
    fresh.flushStorage()
    let onDisk = (try? Data(contentsOf: pluginsDir.appendingPathComponent(id).appendingPathComponent("data.json")))
    let parsed = onDisk.flatMap { (try? JSONSerialization.jsonObject(with: $0)) as? [String: Any] }
    expect(parsed?["n"] as? Int == 99 && parsed?.count == 6, "S2: written behind: \(parsed?.keys.sorted() ?? [])")
    let size = onDisk?.count ?? 0
    expect(fresh.storageSet(id, "pad", String(repeating: "x", count: 256 * 1024 - size - 9), max: 256 * 1024) == nil,
           "S2: up to exactly the cap (\(size) bytes before)")
    expect(fresh.storageSet(id, "pad2", 1, max: 256 * 1024) == "too-large", "S2: one more byte is too large")
    fresh.flushStorage()
    let full = (try? Data(contentsOf: pluginsDir.appendingPathComponent(id).appendingPathComponent("data.json")))?.count
    expect(full == 256 * 1024, "S2: the counted size is data.json's: \(full ?? -1)")
    // a write behind never brings a removed plugin's data back
    _ = fresh.storageSet(id, "late", 1, max: 256 * 1024)
    try? fresh.remove(id)
    Thread.sleep(forTimeInterval: fresh.writeDelay + 0.2)
    expect(!fm.fileExists(atPath: pluginsDir.appendingPathComponent(id).path), "S2: removed stays removed")

    // N1: a secret split by an invisible character or a combining mark is still not logged
    let sec = RigPluginSession(manifest: secretManifest(), limits: RigPluginLimits(), rigVersion: "2.0.0",
                               stored: RigPluginSettingsRecord(version: 1, values: ["token": "hunter22"]))
    _ = sec.receive(up, now: 0)
    _ = sec.receive(msg(#"{"v":1,"t":"hello","api":"1.0","id":"org.example.t","version":"1.0.0"}"#), now: 0)
    for split in [#"hunter​22"#, #"hunt́er22"#, #"hun‍ter22"#, #"hunter﻿22"#] {
        let o = sec.receive(msg(#"{"v":1,"t":"log","level":"info","text":"token "# + split + #""}"#), now: 1)
        let shown = logTexts(o).first ?? ""
        expect(!RigPluginText.skeleton(shown).contains("hunter22") && !shown.isEmpty,
               "N1: \(split) logged as \(shown.debugDescription)")
    }
}

/// PL1 review round 2 (worship-rig-plugins 44cbddd, R2-N2): plainText also refuses invisible characters, interlinear
/// annotation, tag characters and more than 4 combining marks in a row; ZWJ / ZWNJ, accents and emoji stay fine. The
/// same vectors as PL1's test/review-round1.test.mjs "R2-N2", through the manifest and a status message.
/// PL2 review S3: the scheme handler's caps, aborts and marks (`RigSchemeQueue`).
func testSchemeQueue() {
    var q = RigSchemeQueue<Int, String>(maxRunning: 2, maxWaiting: 32)
    var admits: [RigSchemeQueue<Int, String>.Admit] = []
    for k in 0..<40 {
        q.start(k)
        admits.append(q.admit(k, "job\(k)"))
    }
    expect(admits.filter { $0 == .run }.count == 2, "S3 cap: 2 run at once")
    expect(admits.filter { $0 == .wait }.count == 32, "S3 cap: 32 wait")
    expect(admits.filter { $0 == .busy }.count == 6, "S3 cap: the rest are busy (503)")
    for k in 34..<40 { _ = q.reply(k) } // the busy ones are answered 503
    // an abort while it waits: dropped, never handed out to read
    expect(q.stop(5) == .dropped, "S3 abort of a waiting read drops it")
    // an abort of a running one before its read: the read is skipped, and it is done (never answered)
    expect(q.stop(0) == .marked, "S3 abort of a running read marks it")
    expect(!q.begin(0), "S3 a read aborted before it began is never made")
    expect(!q.open.contains(0) && !q.stopped.contains(0), "S3 a skipped read leaves no mark")
    // an abort after the read began: the reply is dropped (WebKit refuses a reply to a stopped task)
    expect(q.begin(1), "S3 a live read begins")
    expect(q.stop(1) == .marked, "S3 abort during a read marks it")
    expect(!q.reply(1), "S3 no reply to an aborted read")
    // the queue hands out the waiting ones in order, never the dropped one, and the running count falls to 0
    var order: [Int] = []
    while let n = q.finish() {
        order.append(n.key)
        expect(q.begin(n.key), "S3 queued read \(n.key) begins")
        expect(q.reply(n.key), "S3 queued read \(n.key) is answered")
    }
    _ = q.finish()
    expect(order == Array(2..<34).filter { $0 != 5 }, "S3 queue order without the aborted one: \(order)")
    expect(q.running == 0 && q.waitingCount == 0, "S3 nothing running: \(q.running) \(q.waitingCount)")
    // stops for requests that are done (or were never ours) never add a mark: the set can't grow
    let unknown = (0..<1000).filter { q.stop($0) == .unknown }.count
    expect(unknown == 1000, "S3 stops of finished requests are ignored: \(unknown) of 1000")
    expect(q.stopped.isEmpty && q.open.isEmpty, "S3 no marks left: \(q.stopped.count) \(q.open.count)")
    // handed on (PL3's /~f/ streams): no longer ours, so a later stop is not marked
    q.start(7000)
    q.close(7000)
    expect(q.stop(7000) == .unknown && q.stopped.isEmpty, "S3 a handed-on request is not marked")
}

/// PL2 review round 2: S7 (a module graph's requests), R2-N1 / R2-N5 (nothing visible or rig-changing while stopping).
func testReviewRound2() {
    // S7: the page, the entry and 100 static imports arrive at once; with 2000 listed files, all load even with the
    // bucket drained, each once
    var files = Set((0..<2000).map { "m\($0).js" })
    files.insert("main.js")
    var g = RigSchemeGate(listed: files.union(["/"]), rate: 20, burst: 100)
    var drained = 0
    while g.allow(nil, now: 0) { drained += 1 }
    expect(drained == 100, "S7: unlisted requests take the burst: \(drained)")
    let graph = ["/", "main.js"] + (0..<100).map { "m\($0).js" }
    let graphOk = graph.filter { g.allow($0, now: 0) }.count
    expect(graphOk == 102, "S7: a 100-import graph's first requests are free: \(graphOk) of 102")
    let all = (100..<2000).filter { g.allow("m\($0).js", now: 0) }.count
    expect(all == 1900, "S7: every listed file once: \(all) of 1900")
    expect(!g.allow("m5.js", now: 0), "S7: a repeat takes a token (none left)")
    expect(!g.allow("unlisted.js", now: 0), "S7: an unlisted path takes a token")
    expect(g.allow("m5.js", now: 0.05), "S7: a repeat after the refill")
    // the queue holds a whole graph: nothing but the gate answers 503
    let cap = RigSchemeGate.waitCap(files: 2001, burst: 100)
    var q = RigSchemeQueue<Int, Int>(maxRunning: 2, maxWaiting: cap)
    var busy = 0
    for k in 0..<(2 + 2001 + 100) {
        q.start(k)
        if q.admit(k, k) == .busy { busy += 1 }
    }
    expect(busy == 0, "S7: 2 reading, 2001 files and the burst waiting, without 503: \(busy) busy")
    expect(q.admit(9999, 0) == .busy, "S7: past files + burst the queue is full")

    // R2-N1 / R2-N5: once the host sent stop, notify, acts and a later lane's calls are refused; storage and log aren't
    let s = session("integration", #"{"notify":true,"actions":["transposeBy"]}"#)
    expect(s.receive(call(1, "ui.notify", #"{"text":"hi"}"#), now: 1).contains {
        if case .notify = $0 { return true }; return false
    }, "R2-N1: notify while running")
    s.stopSent()
    expect(errCode(s.receive(call(2, "ui.notify", #"{"text":"later"}"#), now: 20)) == "stopped",
           "R2-N1: no notify while stopping")
    expect(errCode(s.receive(call(3, "rig.act", #"{"name":"transposeBy","args":[1]}"#), now: 20)) == "stopped",
           "R2-N1: no act while stopping")
    let set = s.receive(call(4, "storage.set", #"{"key":"k","value":1}"#), now: 20)
    expect(errCode(set) == nil && set.contains { if case .storageSet = $0 { return true }; return false },
           "R2-N1: storage still works while stopping (tidying up)")
    let x = session("importer", #"{"read":[{"pick":"folder","label":"L","types":[".x"]}],"write":["samples"]}"#,
                    extra: ["fs.list"])
    x.stopSent()
    let h = x.receive(call(1, "fs.list", #"{"h":"h1"}"#), now: 1)
    expect(errCode(h) == "stopped" && !h.contains { if case .hostCall = $0 { return true }; return false },
           "R2-N5: no host call while stopping")
}

func testRound2() {
    let nameOK = { (name: String) -> Bool in
        var o = manifestDict("integration")
        o["name"] = name
        let r = RigPluginManifest.parse(try! JSONSerialization.data(withJSONObject: o), rigVersion: "2.0.0")
        if case .success = r { return true }
        return false
    }
    let s = session("integration")
    let statusOK = { (text: String) -> Bool in
        let o = s.receive(msg(String(data: try! JSONSerialization.data(withJSONObject: ["v": 1, "t": "status",
                                                                                        "state": "ok", "text": text]),
                                     encoding: .utf8)!), now: 1)
        return !statuses(o).isEmpty
    }
    for v: UInt32 in [0xFEFF, 0x200B, 0x2060, 0x2064, 0xFFF9, 0xFFFB, 0xE0001, 0xE007F] {
        let ch = String(Unicode.Scalar(v)!)
        expect(!nameOK("a\(ch)b"), "R2-N2: name with U+\(String(v, radix: 16))")
        expect(!statusOK("a\(ch)"), "R2-N2: status with U+\(String(v, radix: 16))")
    }
    expect(!nameOK("e" + String(repeating: "\u{0301}", count: 5)), "R2-N2: 5 combining marks in a row")
    expect(nameOK("e" + String(repeating: "\u{0301}", count: 4)), "R2-N2: 4 combining marks are fine")
    for ok in ["a\u{200D}b", "a\u{200C}b", "\u{1F469}\u{200D}\u{1F4BB} Keys", "Caf\u{E9}", "\u{1F3B9}"] {
        expect(nameOK(ok), "R2-N2: \(ok.debugDescription) is fine")
    }
    // a lone surrogate never reaches the check: the JSON is refused
    let lone = s.receive(msg(#"{"v":1,"t":"status","state":"ok","text":"a\ud800"}"#), now: 2)
    expect(statuses(lone).isEmpty && lone.contains { if case .refused = $0 { return true }; return false },
           "R2-N2: a lone surrogate is refused: \(lone)")
    let lm = RigPluginManifest.parse(Data(#"{"name":"a\udfff"}"#.utf8), rigVersion: "2.0.0")
    if case .success = lm { failures.append("R2-N2: a manifest with a lone surrogate parsed") } else { passed += 1 }
    // what a log line shows: the same characters dropped, marks past the 4th dropped, ZWJ kept
    let shown = RigPluginText.display("a\u{E0041}\u{FFF9}\u{2063}b" + "e" + String(repeating: "\u{0301}", count: 9)
                                      + "\u{1F469}\u{200D}\u{1F4BB}", max: 64)
    expect(shown == "ab" + "e" + String(repeating: "\u{0301}", count: 4) + "\u{1F469}\u{200D}\u{1F4BB}",
           "R2-N2: display: \(shown.unicodeScalars.map { String($0.value, radix: 16) })")
}

/// PL1 skeptic review round 1 (worship-rig-plugins a39d208, docs/reviews/pl1-skeptic.md): S3, N3, N6, N8, N9.
func testReview() {
    // S3: messages only the host sends are refused from a plugin, and count toward 20 a minute
    let s = session("integration", #"{"actions":["go"]}"#)
    for t in ["welcome", "stop", "event", "ping"] {
        let o = s.receive(msg(#"{"v":1,"t":""# + t + #"","api":"1.0","rig":"2.0.0","reason":"quit","n":1}"#), now: 1)
        expect(o.contains { if case .refused(_, "invalid") = $0 { return true }; return false }, "S3: \(t) refused")
    }
    expect(s.stats["bad"] == 4, "S3: counted as bad: \(s.stats["bad"] ?? 0)")
    for m in ["importer.scan", "importer.import", "importer.cancel", "settings.migrate", "action.invoke"] {
        expect(errCode(s.receive(call(m, m, "{}"), now: 1)) == "unknown-method", "S3: \(m) is host → plugin")
    }
    // S3: a result answers the host's own call once; 1 never answers "1"; ids are bounded
    let hc = s.call("action.invoke", ["name": "next"])
    let hid = hc["id"] as! String
    let numeric = s.receive(msg(#"{"v":1,"t":"result","id":1,"ok":true}"#), now: 1)
    expect(numeric.contains { if case .refused(_, "invalid") = $0 { return true }; return false }, "S3: a number id")
    let first = s.receive(msg(#"{"v":1,"t":"result","id":""# + hid + #"","ok":true}"#), now: 1)
    expect(first.contains { if case .hostResult = $0 { return true }; return false }, "S3: answered once")
    // pl7-skeptic round 2 R2-2 (the coordinator's ruling): a repeat of an id Rig made is a late answer, dropped
    // quietly rather than counted as bad; it still never answers twice
    let late0 = s.stats["lateResult"] ?? 0
    let again = s.receive(msg(#"{"v":1,"t":"result","id":""# + hid + #"","ok":true}"#), now: 1)
    expect(again.isEmpty && s.stats["lateResult"] == late0 + 1, "S3: not twice (a repeat is dropped): \(again)")
    for bad in [#"9007199254740993"#, #"1e300"#, #"-1"#, #""""#, #"null"#, #"true"#, #"[1]"#] {
        let o = s.receive(msg(#"{"v":1,"t":"call","id":"# + bad + #","method":"rig.info"}"#), now: 1)
        expect(errCode(o) == nil && o.contains { if case .refused(_, "invalid") = $0 { return true }; return false },
               "S3: id \(bad) refused")
    }
    expect(RigPluginSession.validId(9_007_199_254_740_991 as NSNumber) != nil, "S3: 2^53-1 is an id")
    // S3: a source, tier or by field in a call is never read (the act carries name and args only)
    let spoof = s.receive(call(30, "rig.act", #"{"name":"go","by":"mac","tier":"mac","source":"local","device":"x"}"#),
                          now: 2)
    expect(spoof.contains { if case .act(_, "go", let a) = $0 { return a.isEmpty }; return false },
           "S3: spoof fields ignored")
    // N3: whole-value matching, no ICU "$ before a final newline"
    for v in ["com.example.x\n", "com.example.x\r\n", "com.example.x\u{2028}"] {
        expect(!RigPluginManifest.validId(v), "N3: id \(v.debugDescription)")
    }
    expect(!RigPluginManifest.validRelativePath("main.js\n"), "N3: entry with \\n")
    expect(!RigPluginManifest.validRelativePath("x\nmain.js"), "N3: \\n first")
    expect(!RigPluginManifest.validRelativePath("a\n"), "N3: path with \\n")
    expect(!RigPluginManifest.matches("1.0\n", RigPluginManifest.apiPattern), "N3: api with \\n")
    expect(RigPluginManifest.matches("1.0", RigPluginManifest.apiPattern), "N3: api")
    // N9: one test per excluded name; the allowlist is inside ACTIONS ∪ PAGE_COMMANDS and misses every excluded one
    let all = Set(RigPluginActions.actions).union(RigPluginActions.pageCommands)
    expect(RigPluginActions.grantable.isSubset(of: all), "N9: grantable ⊆ ACTIONS ∪ PAGE_COMMANDS")
    expect(Set(RigPluginActions.excluded.keys).isSubset(of: all), "N9: excluded ⊆ ACTIONS")
    expect(all.subtracting(RigPluginActions.excluded.keys) == RigPluginActions.grantable,
           "N9: grantable = ACTIONS ∪ PAGE_COMMANDS − excluded")
    for name in RigPluginActions.excluded.keys.sorted() {
        expect(RigPluginActions.refusal(name)?.contains("never grantable") == true, "N9: \(name) refused")
        var o = manifestDict("integration")
        o["permissions"] = ["actions": [name]]
        let r = RigPluginManifest.parse(try! JSONSerialization.data(withJSONObject: o), rigVersion: "2.0.0")
        if case .failure(let e) = r { expect(e.field == "permissions.actions", "N9: \(name) field") }
        else { failures.append("N9: a manifest granting \(name) was accepted") }
        // and the session refuses it even if a manifest somehow had it
        let t = session("integration", #"{"actions":["go"]}"#)
        expect(errCode(t.receive(call(1, "rig.act", #"{"name":""# + name + #""}"#), now: 1)) == "no-permission",
               "N9: rig.act \(name)")
    }
    for name in ["importJSON", "setMidiLearn", "setKeyboard", "trashUserSamples", "deletableSamples", "addSong",
                 "applyDeviceSettings", "setReadOnly"] {
        expect(RigPluginActions.refusal(name)?.contains("never grantable") == true, "N9/R9: \(name)")
    }
    // N8: display text
    let evil = "\u{202E}Official\nRig\u{200B}\t\u{0007}" + String(repeating: "x", count: 100)
    let shown = RigPluginText.display(evil, max: 64)
    expect(!shown.unicodeScalars.contains { $0.value < 0x20 || RigPluginText.isBidiOrInvisible($0.value) },
           "N8: no control or bidi: \(shown.debugDescription)")
    expect(shown.count == 64 && shown.hasPrefix("Official Rig x") && shown.hasSuffix("…"), "N8: capped: \(shown)")
    expect(RigPluginText.display("a\u{0085}b\u{2028}c", max: 10) == "a b c", "N8: C1 and line separators")
    // review round 1 N8: status text is plainText (refused, not cleaned); a log line may hold anything, cleaned
    let st = s.receive(msg(#"{"v":1,"t":"status","state":"ok","text":"a\n\u202eb"}"#), now: 3)
    expect(statuses(st).isEmpty && st.contains { if case .refused(_, "invalid") = $0 { return true }; return false },
           "N8: status text with control / bidi is invalid: \(st)")
    let bidi = s.receive(msg(#"{"v":1,"t":"status","state":"ok","text":"a\u2066b"}"#), now: 3)
    expect(statuses(bidi).isEmpty, "N8: an isolate is bidi too")
    let lg = s.receive(msg(#"{"v":1,"t":"log","level":"info","text":"line1\nFAKE: rig plugin x: ok"}"#), now: 3)
    expect(logTexts(lg) == ["line1 FAKE: rig plugin x: ok"], "N8: no forged log line: \(logTexts(lg))")
    // N6: secrets are redacted from what the plugin logs or shows, and never stored in UserDefaults
    let m = secretManifest()
    let sec = RigPluginSession(manifest: m, limits: RigPluginLimits(), rigVersion: "2.0.0",
                               stored: RigPluginSettingsRecord(version: 1, values: ["token": "hunter22"]))
    _ = sec.receive(up, now: 0)
    _ = sec.receive(msg(#"{"v":1,"t":"hello","api":"1.0","id":"org.example.t","version":"1.0.0"}"#), now: 0)
    let leak = sec.receive(msg(#"{"v":1,"t":"log","level":"info","text":"token=hunter22"}"#), now: 1)
    expect(logTexts(leak) == ["token=•••"], "N6: redacted log: \(logTexts(leak))")
    let leak2 = sec.receive(call(1, "status.set", #"{"state":"ok","text":"hunter22"}"#), now: 1)
    expect(statuses(leak2) == ["•••"], "N6: redacted status: \(statuses(leak2))")
    expect(RigPluginText.redact("abc", ["abc"]) == "abc", "N6: values under 4 characters aren't redacted")
}

func manifestDict(_ kind: String) -> [String: Any] {
    var o: [String: Any] = ["api": "1.0", "id": "org.example.t", "name": "T", "version": "1.0.0", "kind": kind,
                            "minRig": "2.0.0", "entry": "main.js", "author": "a", "license": "MIT",
                            "permissions": [String: Any]()]
    if kind == "integration" { o["integration"] = [String: Any]() }
    return o
}

func secretManifest() -> RigPluginManifest {
    var o = manifestDict("integration")
    o["settings"] = [["key": "token", "type": "secret", "label": "Token"], ["key": "n", "type": "text", "label": "N"]]
    let r = RigPluginManifest.parse(try! JSONSerialization.data(withJSONObject: o), rigVersion: "2.0.0")
    if case .success(let m) = r { return m }
    fatalError("secret manifest: \(r)")
}

func testStoreSecrets(_ scratch: String) {
    let root = URL(fileURLWithPath: scratch).appendingPathComponent("secrets-\(getpid())")
    let store = RigPluginStore(root: root, persist: false)
    store.setSettings("org.example.t", RigPluginSettingsRecord(version: 1, values: ["token": "hunter22", "n": "x"]),
                      secretKeys: ["token"])
    let raw = store.rawState("org.example.t")
    expect(!"\(raw ?? [:])".contains("hunter22"), "N6: the secret is not in UserDefaults' record: \(raw ?? [:])")
    expect(store.secret("org.example.t", "token") == "hunter22", "N6: the secret is in the (memory) Keychain")
    let back = store.settings("org.example.t", secretKeys: ["token"])
    expect(back?.values["token"] as? String == "hunter22" && back?.values["n"] as? String == "x", "N6: read back")
    try? store.remove("org.example.t")
    expect(store.secret("org.example.t", "token") == nil, "N6: removed with the plugin")
    try? FileManager.default.removeItem(at: root)
}


/// `--classify <file>`: the PL1 schema cross-check (manifest-schema.test.mjs).
func classify(_ path: String) -> Never {
    guard let data = FileManager.default.contents(atPath: path),
          let list = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] else {
        print("cannot read \(path)")
        exit(2)
    }
    var out: [[String: Any]] = []
    for c in list {
        let bytes = (try? JSONSerialization.data(withJSONObject: c["doc"] ?? NSNull(), options: [.fragmentsAllowed]))
            ?? Data()
        switch RigPluginManifest.parse(bytes, rigVersion: c["rig"] as? String ?? "2.0.0") {
        case .success: out.append(["ok": true])
        case .failure(let e): out.append(["ok": false, "code": e.code, "field": e.field, "message": e.message])
        }
    }
    let d = try! JSONSerialization.data(withJSONObject: out)
    FileHandle.standardOutput.write(d)
    exit(0)
}


// MARK: files

func testFiles(_ scratch: String) {
    let fm = FileManager.default
    let root = URL(fileURLWithPath: scratch).appendingPathComponent("files-\(getpid())")
    try? fm.removeItem(at: root)
    let src = root.appendingPathComponent("src Ü")
    try! fm.createDirectory(at: src.appendingPathComponent("lib"), withIntermediateDirectories: true)
    try! fm.createDirectory(at: src.appendingPathComponent(".git"), withIntermediateDirectories: true)
    try! Data("main".utf8).write(to: src.appendingPathComponent("main.js"))
    try! Data("lib".utf8).write(to: src.appendingPathComponent("lib/a.js"))
    try! Data("x".utf8).write(to: src.appendingPathComponent(".git/HEAD"))
    try! Data("x".utf8).write(to: src.appendingPathComponent(".DS_Store"))
    let outside = root.appendingPathComponent("secret.txt")
    try! Data("secret".utf8).write(to: outside)

    let l = try? RigPluginFiles.list(src)
    expect(l?.files == ["lib/a.js", "main.js"], "list: \(String(describing: l?.files))")
    expect(l?.skipped.sorted() == [".DS_Store", ".git"], "dot entries skipped: \(String(describing: l?.skipped))")

    try! fm.createSymbolicLink(at: src.appendingPathComponent("lib/link.js"), withDestinationURL: outside)
    do {
        _ = try RigPluginFiles.list(src)
        failures.append("a symlink in the folder was listed")
    } catch let e as RigPluginFilesError {
        expect(e.message.contains("symbolic link"), "symlink refused: \(e.message)")
    } catch { failures.append("\(error)") }
    try! fm.removeItem(at: src.appendingPathComponent("lib/link.js"))
    mkfifo(src.appendingPathComponent("pipe").path, 0o600)
    expect((try? RigPluginFiles.list(src)) == nil, "a FIFO refuses the folder")
    try! fm.removeItem(at: src.appendingPathComponent("pipe"))

    let dst = root.appendingPathComponent("dst")
    let hashes = try? RigPluginFiles.copy(src, ["lib/a.js", "main.js"], to: dst)
    expect(hashes?["main.js"] == RigPluginFiles.sha256Hex(Data("main".utf8)), "copy hashes the bytes")
    expect(RigPluginFiles.readVerified(dst, "main.js", sha: hashes?["main.js"] ?? "") == Data("main".utf8),
           "verified read")
    expect(RigPluginFiles.readVerified(dst, "lib/a.js", sha: hashes?["main.js"] ?? "") == nil, "wrong hash refused")
    expect(RigPluginFiles.readVerified(dst, "../secret.txt", sha: RigPluginFiles.sha256Hex(Data("secret".utf8))) == nil,
           "'..' refused")
    try! Data("tampered".utf8).write(to: dst.appendingPathComponent("main.js"))
    expect(RigPluginFiles.readVerified(dst, "main.js", sha: hashes?["main.js"] ?? "") == nil,
           "a changed file is refused")
    // a link swapped in after install: never followed, even when the target's hash is the recorded one
    try! fm.removeItem(at: dst.appendingPathComponent("lib/a.js"))
    try! Data("lib".utf8).write(to: root.appendingPathComponent("a-copy.js"))
    try! fm.createSymbolicLink(at: dst.appendingPathComponent("lib/a.js"),
                                 withDestinationURL: root.appendingPathComponent("a-copy.js"))
    expect(RigPluginFiles.readVerified(dst, "lib/a.js", sha: hashes?["lib/a.js"] ?? "") == nil,
           "a link is never followed")
    try! fm.removeItem(at: dst.appendingPathComponent("lib/a.js"))
    try! fm.removeItem(at: dst.appendingPathComponent("lib"))
    try! fm.createSymbolicLink(at: dst.appendingPathComponent("lib"),
                                 withDestinationURL: src.appendingPathComponent("lib"))
    expect(RigPluginFiles.readVerified(dst, "lib/a.js", sha: hashes?["lib/a.js"] ?? "") == nil,
           "a linked folder is never followed")
    // copy refuses a source file that became a link after the listing
    try! fm.removeItem(at: src.appendingPathComponent("main.js"))
    try! fm.createSymbolicLink(at: src.appendingPathComponent("main.js"), withDestinationURL: outside)
    expect((try? RigPluginFiles.copy(src, ["main.js"], to: root.appendingPathComponent("dst2"))) == nil,
           "copy never follows a link swapped in")
    try? fm.removeItem(at: root)
}

// MARK: lane PLCI: plugin process ends and crash reports (RigPluginDiag.swift)

func testDiag() {
    // WebKit's _WKProcessTerminationReason in words; nil (the public callback only) and an unknown value still say so
    expect(RigPluginExit.reasonName(3).hasPrefix("crash"), "reason 3")
    expect(RigPluginExit.reasonName(0) == "over its memory limit", "reason 0")
    expect(RigPluginExit.reasonName(nil) == "no reason given", "reason nil")
    expect(RigPluginExit.reasonName(9) == "reason 9", "reason 9")
    let x = RigPluginExit(reason: 3, after: 0.314, committed: false, served: ["/ 200"])
    expect(x.text.contains("0.31 s after its start, before its page committed; served / 200"), x.text)
    let many = RigPluginExit(reason: nil, after: 1, committed: true, served: (0..<9).map { "/f\($0).js 200" })
    expect(many.text.contains("after its page committed") && many.text.hasSuffix("/f5.js 200 and 3 more"), many.text)
    expect(RigPluginExit(reason: 2, after: 0, committed: false, served: []).text.hasSuffix("nothing served"), "none")

    expect(RigCrashReport.isWebContent("com.apple.WebKit.WebContent-2026-12-03-095700.ips"), "an .ips")
    expect(RigCrashReport.isWebContent("com.apple.WebKit.WebContent_2020-01-01-000000_mac.crash"), "a .crash")
    expect(RigCrashReport.isWebContent("ExcUserFault_com.apple.WebKit.WebContent-2026-12-03-095700.ips"), "a fault")
    expect(!RigCrashReport.isWebContent("com.apple.WebKit.WebContent-2026-12-03-095700.diag"), "not a report")
    expect(!RigCrashReport.isWebContent("Worship Rig-2026-12-03-095700.ips"), "the app's own")
    expect(!RigCrashReport.isWebContent("com.apple.WebKit.Networking-2026-12-03-095700.ips"), "the network process")

    // the .ips shape: a JSON header line, then the report as JSON (a cut-down WebContent RELEASE_ASSERT)
    let ips = #"{"app_name":"com.apple.WebKit.WebContent","bug_type":"309","os_version":"macOS 15.8.2 (24H232)"}"#
        + "\n" + #"""
        {"procName":"com.apple.WebKit.WebContent","pid":7301,"parentProc":"launchd",
         "exception":{"type":"EXC_BREAKPOINT","signal":"SIGTRAP","codes":"0x1, 0x1a2b"},
         "termination":{"namespace":"SIGNAL","indicator":"Trace/BPT trap: 5","byProc":"exc handler"},
         "asi":{"WebCore":["RELEASE_ASSERT(isMainThread()) failed"]},
         "faultingThread":1,
         "usedImages":[{"name":"WebCore"},{"name":"JavaScriptCore"}],
         "threads":[{"frames":[{"imageIndex":1,"imageOffset":16}]},
                    {"triggered":true,"queue":"com.apple.main-thread","frames":[
                      {"imageIndex":1,"imageOffset":4096,"symbol":"WTFCrashWithInfo","symbolLocation":20},
                      {"imageIndex":0,"imageOffset":255},
                      {"imageIndex":7,"imageOffset":1}]}]}
        """#
    let sum = RigCrashReport.summary(ips)
    expect(sum.first == "process com.apple.WebKit.WebContent pid 7301, macOS 15.8.2 (24H232), parent launchd",
           "\(sum.first ?? "-")")
    expect(sum.contains("exception EXC_BREAKPOINT SIGTRAP 0x1, 0x1a2b"), "\(sum)")
    expect(sum.contains("termination SIGNAL Trace/BPT trap: 5 by exc handler"), "\(sum)")
    expect(sum.contains("asi WebCore: RELEASE_ASSERT(isMainThread()) failed"), "\(sum)")
    expect(sum.contains("crashing thread 1 (com.apple.main-thread):"), "\(sum)")
    expect(sum.contains("  0 JavaScriptCore WTFCrashWithInfo + 20"), "\(sum)")
    expect(sum.contains("  1 WebCore +0xff"), "\(sum)")
    expect(sum.contains("  2 ? +0x1"), "an image index out of range: \(sum)")
    expect(RigCrashReport.summary(ips, maxLines: 3).count == 3, "maxLines")
    // not an .ips (or one that does not parse): its first lines as they are
    let plain = (1...60).map { "line \($0)" }.joined(separator: "\n")
    expect(RigCrashReport.summary(plain) == (1...40).map { "line \($0)" }, "plain text")
    expect(RigCrashReport.summary("{\"a\":1}\n{broken").count == 2, "a broken body")
}

// MARK: lane PL4 (Settings › Plugins)

func perms(_ s: String) -> [String: Any] { json(s) as! [String: Any] }

/// The permission sheet's rule (RigPluginGrants; shared/plugin-sheet.js addedPermissions mirrors it): an upgrade shows
/// only what is new, and the page can't enable what was never approved.
func testGrants() {
    let imp = perms(#"{"read":[{"pick":"folder","label":"L","types":[".wav"]}],"write":["samples"],"convert":true}"#)
    expect(!RigPluginGrants.covers(approved: nil, requested: [:]), "never approved: not covered, even {}")
    expect(RigPluginGrants.covers(approved: [:], requested: [:]), "{} approved covers {}")
    expect(RigPluginGrants.added(approved: nil, requested: imp).count == 3, "never approved: all of it")
    expect(RigPluginGrants.covers(approved: imp, requested: imp), "the same permissions")
    // the same read entry with its keys in another order is the same grant
    let reordered = perms(#"{"write":["samples"],"read":[{"types":[".wav"],"label":"L","pick":"folder"}],"#
                          + #""convert":true}"#)
    expect(RigPluginGrants.covers(approved: imp, requested: reordered), "key order doesn't matter")
    var more = imp
    more["write"] = ["samples", "pads"]
    let a = RigPluginGrants.added(approved: imp, requested: more)
    expect((a["write"] as? [String]) == ["pads"] && a.count == 1, "only the new write kind: \(a)")
    let fewer = perms(#"{"write":["samples"]}"#)
    expect(RigPluginGrants.covers(approved: imp, requested: fewer), "fewer is covered")
    var bigger = imp
    bigger["quotaGB"] = 40
    expect((RigPluginGrants.added(approved: imp, requested: bigger)["quotaGB"] as? Double) == 40,
           "a quota over the default 2 is new")
    var smaller = bigger
    smaller["quotaGB"] = 10
    expect(RigPluginGrants.covers(approved: bigger, requested: smaller), "a smaller quota is covered")
    let integ = perms(#"{"actions":["panic","nextSong"],"notify":true}"#)
    let integ2 = perms(#"{"actions":["panic","nextSong","go"],"notify":true,"#
                       + #""net":[{"proto":"ws","host":"h","port":1,"scope":"lan"}]}"#)
    let b = RigPluginGrants.added(approved: integ, requested: integ2)
    expect((b["actions"] as? [String]) == ["go"] && (b["net"] as? [Any])?.count == 1 && b["notify"] == nil,
           "actions and net: only the new: \(b)")
    expect(RigPluginGrants.added(approved: perms(#"{"notify":false}"#), requested: perms(#"{"notify":true}"#))["notify"]
           as? Bool == true, "notify switched on is new")
    let label2 = perms(#"{"read":[{"pick":"folder","label":"Other","types":[".wav"]}],"write":["samples"],"#
                       + #""convert":true}"#)
    expect(!RigPluginGrants.covers(approved: imp, requested: label2), "a changed read entry is a new one")

    // PL4 review S3 (PL3 review N1): the same label with wider `types`, or another `pick`, is a new read entry;
    // N3: read entries bind by position (PL3's picks), so a reorder asks again; fewer entries at the end don't
    let wider = perms(#"{"read":[{"pick":"folder","label":"L","types":[".wav",".plist",".sqlite"]}],"#
                      + #""write":["samples"],"convert":true}"#)
    let wa = RigPluginGrants.added(approved: imp, requested: wider)
    expect(((wa["read"] as? [[String: Any]])?.first?["types"] as? [String]) == [".wav", ".plist", ".sqlite"]
           && wa.count == 1, "S3: the same label with wider types is new: \(wa)")
    let file = perms(#"{"read":[{"pick":"file","label":"L","types":[".wav"]}],"write":["samples"],"convert":true}"#)
    expect(!RigPluginGrants.covers(approved: imp, requested: file), "S3: the same label, another pick, is new")
    let two = perms(#"{"read":[{"pick":"folder","label":"A","types":[".exs"]},{"pick":"file","label":"B"}]}"#)
    let swapped = perms(#"{"read":[{"pick":"file","label":"B"},{"pick":"folder","label":"A","types":[".exs"]}]}"#)
    expect((RigPluginGrants.added(approved: two, requested: swapped)["read"] as? [Any])?.count == 2,
           "N3: read entries that moved ask again (PL3 binds a pick to its index)")
    let first = perms(#"{"read":[{"pick":"folder","label":"A","types":[".exs"]}]}"#)
    expect(RigPluginGrants.covers(approved: two, requested: first), "N3: the same first entry, one fewer: covered")
    let three = perms(#"{"read":[{"pick":"folder","label":"A","types":[".exs"]},{"pick":"file","label":"B"},"#
                      + #"{"pick":"file","label":"C"}]}"#)
    expect((RigPluginGrants.added(approved: two, requested: three)["read"] as? [[String: Any]])?
           .map { $0["label"] as? String } == ["C"], "N3: an entry added at the end is the only new one")
    // N1: the sheet's Allow names what it showed; the same grants in another order are the same
    expect(RigPluginGrants.same(integ, perms(#"{"notify":true,"actions":["nextSong","panic"]}"#)), "N1: same")
    expect(!RigPluginGrants.same(integ, integ2) && !RigPluginGrants.same(integ2, integ), "N1: not the same")
    expect(!RigPluginGrants.same(two, swapped), "N1: read order matters")
}

func formManifest() -> RigPluginManifest {
    var o = manifestDict("integration")
    o["settings"] = [["key": "token", "type": "secret", "label": "Token", "required": true],
                     ["key": "host", "type": "lan-host", "label": "Host", "required": true],
                     ["key": "n", "type": "number", "label": "N", "min": 0, "max": 10, "default": 3, "off": true],
                     ["key": "on", "type": "bool", "label": "On", "default": false]]
    let r = RigPluginManifest.parse(try! JSONSerialization.data(withJSONObject: o), rigVersion: "2.0.0")
    if case .success(let m) = r { return m }
    fatalError("form manifest: \(r)")
}

/// The settings form (RigPluginForm): a secret's value never reaches the page; Save is checked field by field.
func testForm() {
    let m = formManifest()
    let v = RigPluginForm.view(stored: ["token": "hunter22", "host": "pc.local", "n": 5], m)
    let text = "\(v)"
    expect(!text.contains("hunter22"), "the form's view never holds a secret: \(text)")
    expect((v["secrets"] as? [String: Bool])?["token"] == true && (v["values"] as? [String: Any])?["token"] == nil,
           "the secret is reported set, without its value")
    expect(((v["values"] as? [String: Any])?["n"] as? NSNumber)?.intValue == 5, "values")
    let empty = RigPluginForm.view(stored: nil, m)
    expect((empty["secrets"] as? [String: Bool])?["token"] == false
           && ((empty["values"] as? [String: Any])?["n"] as? NSNumber)?.intValue == 3, "defaults, secret not set")
    // Save: a new secret, a value, a secret left alone keeps its stored value, a clear removes it
    let stored: [String: Any] = ["token": "hunter22", "host": "pc.local", "n": 5]
    if case .success(let all) = RigPluginForm.merge(stored: stored, values: ["n": 7], secrets: [:], m) {
        expect(all["token"] as? String == "hunter22" && (all["n"] as? NSNumber)?.intValue == 7, "kept + changed")
    } else { failures.append("merge refused a good value") }
    if case .success(let all) = RigPluginForm.merge(stored: stored, values: [:], secrets: ["token": NSNull()], m) {
        expect(all["token"] == nil, "a cleared secret")
    } else { failures.append("merge refused a clear") }
    if case .success(let all) = RigPluginForm.merge(stored: stored, values: ["n": NSNull()],
                                                    secrets: ["token": "new-one"], m) {
        expect(all["token"] as? String == "new-one" && all["n"] is NSNull, "a new secret; a number switched off")
    } else { failures.append("merge refused a new secret") }
    // PL4 review N7: a host or number left empty is dropped (the default, or no key: api.md §5.2)
    if case .success(let all) = RigPluginForm.merge(stored: stored, values: ["n": 6], secrets: [:],
                                                    unset: ["host"], m) {
        expect(all["host"] == nil && (all["n"] as? NSNumber)?.intValue == 6 && all["token"] as? String == "hunter22",
               "N7: an empty host is dropped: \(all.keys.sorted())")
        expect((RigPluginSettings.fit(all, m)["host"]) == nil, "N7: no key once fitted (no default)")
    } else { failures.append("N7: merge refused an empty optional host") }
    for bad in ["token", "nope"] {
        if case .success = RigPluginForm.merge(stored: stored, values: [:], secrets: [:], unset: [bad], m) {
            failures.append("N7: unset \(bad) accepted")
        }
    }
    for (values, secrets, key) in [(["n": 11], [:], "n"), (["host": "a b"], [:], "host"),
                                   (["token": "x"], [:], "token"), (["nope": 1], [:], "nope"),
                                   ([:], ["n": "1"], "n"), ([:], ["token": ""], "token"),
                                   ([:], ["token": String(repeating: "x", count: 1025)], "token")]
        as [([String: Any], [String: Any], String)] {
        if case .failure(let e) = RigPluginForm.merge(stored: stored, values: values, secrets: secrets, m) {
            expect(e.key == key, "refused for \(key): \(e)")
        } else { failures.append("merge accepted bad \(values) \(secrets)") }
    }
    let huge = String(repeating: "y", count: 1000)
    var many = manifestDict("integration")
    many["settings"] = (0..<20).map { ["key": "t\($0)", "type": "text", "label": "T"] }
    if case .success(let mm) = RigPluginManifest.parse(try! JSONSerialization.data(withJSONObject: many),
                                                       rigVersion: "2.0.0") {
        let vals = Dictionary(uniqueKeysWithValues: (0..<20).map { ("t\($0)", huge as Any) })
        if case .failure(let e) = RigPluginForm.merge(stored: nil, values: vals, secrets: [:], mm) {
            expect(e.message.contains("16 KiB"), "over 16 KiB: \(e.message)")
        } else { failures.append("merge accepted 20 KB of settings") }
    }
    // api.md §5.2: required fields without a value
    expect(RigPluginForm.missingRequired(RigPluginSettings.fit([:], m), m) == ["Token", "Host"], "both missing")
    expect(RigPluginForm.missingRequired(["token": "t", "host": ""], m) == ["Host"], "an empty host is no value")
    expect(RigPluginForm.missingRequired(["token": "t", "host": "h"], m).isEmpty, "all there")
}

/// api.md §10 settings.changed: a running plugin gets the whole new object; nothing before welcome or while stopping;
/// the new secret is redacted from then on.
func testSettingsChanged() {
    let m = formManifest()
    let s = RigPluginSession(manifest: m, limits: RigPluginLimits(), rigVersion: "2.0.0",
                             stored: RigPluginSettingsRecord(version: 1, values: ["token": "hunter22", "host": "h"]))
    expect(s.settingsChanged(["token": "early-one", "host": "h"]) == nil, "no event before welcome")
    _ = s.receive(up, now: 0)
    _ = s.receive(msg(#"{"v":1,"t":"hello","api":"1.0","id":"org.example.t","version":"1.0.0"}"#), now: 0)
    let ev = s.settingsChanged(["token": "brand-new", "host": "h2", "n": 9])
    expect(ev?["t"] as? String == "event" && ev?["name"] as? String == "settings.changed"
           && ((ev?["data"] as? [String: Any])?["n"] as? NSNumber)?.intValue == 9, "the event: \(ev ?? [:])")
    let got = value(s.receive(call(1, "settings.get"), now: 1)) as? [String: Any]
    expect(got?["host"] as? String == "h2", "settings.get has the new values")
    let o = s.receive(msg(#"{"v":1,"t":"log","level":"info","text":"tok brand-new"}"#), now: 1)
    expect(!(logTexts(o).first ?? "").contains("brand-new"), "the new secret is redacted: \(logTexts(o))")
    // PL4 review S1: the plugin still holds the secrets it was given before; replaced or cleared, each stays masked
    let logged = { (t: String) -> String in
        logTexts(s.receive(msg(#"{"v":1,"t":"log","level":"info","text":"\#(t)"}"#), now: 2)).first ?? "" }
    let afterReplace = logged("old one hunter22")
    expect(!afterReplace.contains("hunter22"), "a replaced secret stays redacted: \(afterReplace)")
    _ = s.settingsChanged(["host": "h2"]) // Clear: the token is gone from the settings
    let afterClear = logged("cleared brand-new hunter22")
    expect(!afterClear.contains("brand-new") && !afterClear.contains("hunter22"),
           "a cleared secret stays redacted: \(afterClear)")
    expect(s.secretValues.contains("hunter22") && s.secretValues.contains("brand-new"), "held: \(s.secretValues)")
    // a later session of the same runner gets them (a restart; the plugin's storage may hold an old token)
    let s2 = RigPluginSession(manifest: m, limits: RigPluginLimits(), rigVersion: "2.0.0",
                              stored: RigPluginSettingsRecord(version: 1, values: ["host": "h"]),
                              pastSecrets: s.secretValues)
    _ = s2.receive(up, now: 0)
    _ = s2.receive(msg(#"{"v":1,"t":"hello","api":"1.0","id":"org.example.t","version":"1.0.0"}"#), now: 0)
    let o2 = logTexts(s2.receive(msg(#"{"v":1,"t":"log","level":"info","text":"kept hunter22"}"#), now: 1))
    expect(!(o2.first ?? "hunter22").contains("hunter22"), "a past session's secret: \(o2)")
    // a new secret that holds an old one is masked whole (longest first), not as "•••-longer"
    _ = s.settingsChanged(["token": "hunter22-longer", "host": "h"])
    let whole = logged("tok hunter22-longer")
    expect(whole == "tok •••", "the longer secret masked whole: \(whole)")
    s.stopSent()
    expect(s.settingsChanged(["host": "h3"]) == nil, "nothing while stopping")
}

/// Write a plugin folder (`n` filler files of `each` bytes besides manifest.json and main.js).
func writePlugin(_ dir: URL, id: String, version: String = "1.0.0", perms: [String: Any] = [:], n: Int = 0,
                 each: Int = 0) {
    let fm = FileManager.default
    try? fm.removeItem(at: dir)
    try! fm.createDirectory(at: dir, withIntermediateDirectories: true)
    var man = manifestDict("integration")
    man["id"] = id
    man["version"] = version
    man["permissions"] = perms
    try! JSONSerialization.data(withJSONObject: man).write(to: dir.appendingPathComponent("manifest.json"))
    try! Data("hello();".utf8).write(to: dir.appendingPathComponent("main.js"))
    for i in 0..<n {
        var d = Data(count: each)
        d.withUnsafeMutableBytes { raw in
            for j in stride(from: 0, to: raw.count, by: 4096) { raw[j] = UInt8(i & 0xff) }
        }
        try! d.write(to: dir.appendingPathComponent("blob\(i).bin"))
    }
}

func spinMain(until cond: () -> Bool, timeout: TimeInterval = 20) {
    let end = Date().addingTimeInterval(timeout)
    while !cond() && Date() < end { _ = RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.005)) }
}

/// PL2 review N7: Install from folder copies and hashes off the main thread (stageAsync), and installs on it (commit).
/// R2-N4: after a Remove, storage is fenced until the next install, so a reinstall never inherits the old data.
func testInstallAndFence(_ scratch: String) {
    let fm = FileManager.default
    let root = URL(fileURLWithPath: scratch).appendingPathComponent("pl4-\(getpid())")
    try? fm.removeItem(at: root)
    defer { try? fm.removeItem(at: root) }
    let store = RigPluginStore(root: root.appendingPathComponent("Plugins"), persist: false)
    let id = "org.example.big"
    let src = root.appendingPathComponent("src-big")
    writePlugin(src, id: id, n: 12, each: 4 << 20) // 48 MiB: the N7 case (up to 64 MiB)

    // N7: the call returns at once; the copy runs on another thread; `done` comes on the main thread
    var result: Result<RigPluginStore.Staged, RigPluginFilesError>?
    var doneOnMain = false
    var listedWhileStaging = -1
    let t0 = Date()
    store.stageAsync(from: src, rigVersion: "2.0.0") { r in
        doneOnMain = Thread.isMainThread
        result = r
    }
    let callMs = Date().timeIntervalSince(t0) * 1000
    listedWhileStaging = store.list(rigVersion: "2.0.0").count
    // the copy goes on while the main thread is blocked (not one turn of its run loop), so it isn't main-thread work
    // queued for later either; up to 20 s for a slow disk
    let idDir = root.appendingPathComponent("Plugins").appendingPathComponent(id)
    func stagedFiles() -> Int {
        guard let st = (try? fm.contentsOfDirectory(atPath: idDir.path))?.first(where: { $0.hasPrefix(".staging-") }),
              let e = fm.enumerator(atPath: idDir.appendingPathComponent(st).path) else { return 0 }
        return e.allObjects.count
    }
    let blockEnd = Date().addingTimeInterval(20)
    while stagedFiles() < 14 && Date() < blockEnd { Thread.sleep(forTimeInterval: 0.01) }
    expect(stagedFiles() == 14, "N7: copied while the main thread was blocked (\(stagedFiles()) of 14 files)")
    var gap = 0.0
    var last = Date()
    while result == nil && Date().timeIntervalSince(t0) < 30 {
        _ = RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.002))
        gap = max(gap, Date().timeIntervalSince(last))
        last = Date()
    }
    let stageMs = Date().timeIntervalSince(t0) * 1000
    expect(callMs < 10, "N7: stageAsync returned after \(Int(callMs)) ms (the copy must not run on the caller)")
    expect(doneOnMain, "N7: done on the main thread")
    expect(listedWhileStaging == 0 && !store.isEnabled(id), "N7: nothing is installed while it stages")
    print("note: N7 48 MiB staged in \(Int(stageMs)) ms; the call took \(String(format: "%.2f", callMs)) ms; "
          + "the main run loop's largest gap \(Int(gap * 1000)) ms")
    guard case .success(let staged)? = result else {
        failures.append("N7: staging failed: \(String(describing: result))")
        return
    }
    expect(staged.hashes.count == 14 && staged.staging.lastPathComponent.hasPrefix(".staging-"), "N7: staged")
    expect(store.list(rigVersion: "2.0.0").isEmpty, "N7: a staged folder is not listed")
    let p = try? store.commit(staged)
    expect(p?.enabled == false && store.list(rigVersion: "2.0.0").map(\.id) == [id], "N7: committed, disabled (S1)")
    expect(store.source(id)?.path == src.path, "the source folder is recorded for Reload")
    expect(!fm.fileExists(atPath: staged.staging.path), "the staging folder became the version folder")
    // a failed stage leaves no staging folder behind
    let bad = root.appendingPathComponent("src-bad")
    writePlugin(bad, id: "org.example.bad")
    try! fm.createSymbolicLink(at: bad.appendingPathComponent("link.js"), withDestinationURL: src)
    var badR: Result<RigPluginStore.Staged, RigPluginFilesError>?
    store.stageAsync(from: bad, rigVersion: "2.0.0") { badR = $0 }
    spinMain(until: { badR != nil })
    if case .failure(let e)? = badR { expect(e.message.contains("symbolic link"), "a link refuses: \(e.message)") }
    else { failures.append("a folder with a link staged") }

    // approval: kept over an install asking for more (the upgrade sheet's base), forgotten with the plugin
    expect(store.approved(id) == nil, "not approved yet")
    store.approve(id, ["notify": true], kind: "integration")
    expect(store.isEnabled(id) && store.approved(id)?["notify"] as? Bool == true, "approved and enabled")
    let more = root.appendingPathComponent("src-more")
    writePlugin(more, id: id, version: "1.1.0", perms: ["notify": true, "actions": ["panic"]])
    _ = try? store.install(from: more, rigVersion: "2.0.0")
    expect(!store.isEnabled(id) && store.approved(id)?["notify"] as? Bool == true && store.approved(id)?.count == 1,
           "an upgrade asking for more lands disabled (S1) and keeps what was approved (the sheet's base)")
    // PL4 review N2: a version asking for less installs quietly and the approval shrinks to it, so asking again
    // for what it dropped shows the sheet
    _ = try? store.install(from: src, rigVersion: "2.0.0") // asks for nothing
    expect(store.approved(id).map { $0.isEmpty } == true, "N2: the approval shrank to {}: \(store.approved(id) ?? [:])")
    expect(!RigPluginGrants.covers(approved: store.approved(id), requested: ["notify": true]),
           "N2: asking again for notify is new")
    // PL4 review N5: content that becomes code (both asking for nothing) is new to the sheet. 2.0 installs no
    // content pack ("installed by Worship Rig 2.0.x"), so the approval a pack would have is written as it would be
    let pack = root.appendingPathComponent("src-pack")
    let pid = "org.example.pack"
    writePlugin(pack, id: pid)
    _ = try? store.install(from: pack, rigVersion: "2.0.0")
    store.approve(pid, [:], kind: "content")
    expect(store.approvedKind(pid) == "content", "N5: approved as a pack")
    _ = try? store.install(from: pack, rigVersion: "2.0.0")
    expect(store.approved(pid) == nil && !store.isEnabled(pid), "N5: a content pack that now runs code asks again")
    store.approve(pid, [:], kind: "integration")
    _ = try? store.install(from: pack, rigVersion: "2.0.0")
    expect(store.approved(pid) != nil, "N5: the same kind keeps its approval")
    // PL4 review S2: an entry enabled without (enough) approval is disabled at the host's start; an approved one
    // stays enabled
    let legacy = root.appendingPathComponent("src-legacy")
    let lid = "org.example.legacy"
    writePlugin(legacy, id: lid)
    _ = try? store.install(from: legacy, rigVersion: "2.0.0")
    store.setEnabled(lid, true) // enabled on the PL2 build, before the sheet existed
    store.approve(id, [:], kind: "integration")
    let off = store.disableUnapproved(rigVersion: "2.0.0")
    expect(off == [lid] && !store.isEnabled(lid) && store.isEnabled(id), "S2: disabled \(off)")

    // R2-N4: the review's repro, then the reinstall
    let small = root.appendingPathComponent("src-small")
    let sid = "org.example.fence"
    writePlugin(small, id: sid)
    _ = try? store.install(from: small, rigVersion: "2.0.0")
    expect(store.storageSet(sid, "k", "old", max: 1 << 18) == nil, "R2-N4: storage before")
    try? store.remove(sid)
    let late = store.storageSet(sid, "ghost", 1, max: 1 << 18)
    expect(late == "stopped", "R2-N4: a storage.set after Remove is refused: \(late ?? "stored")")
    expect(store.storage(sid).isEmpty, "R2-N4: nothing is kept for a removed id: \(store.storage(sid).keys.sorted())")
    store.flushStorage()
    expect(!fm.fileExists(atPath: root.appendingPathComponent("Plugins/\(sid)").path), "R2-N4: the folder stays gone")
    _ = try? store.install(from: small, rigVersion: "2.0.0")
    expect(store.storage(sid).isEmpty, "R2-N4: the reinstall inherits nothing: \(store.storage(sid).keys.sorted())")
    expect(store.storageSet(sid, "k", "new", max: 1 << 18) == nil && store.storage(sid)["k"] as? String == "new",
           "R2-N4: the fence is lifted by the install")
    expect(store.approved(sid) == nil && store.source(sid)?.path == small.path, "Remove forgot the approval")
    // Remove deletes the plugin's own folder only: content beside it (what it installed elsewhere) stays
    let content = root.appendingPathComponent("My Samples/imported-by-plugin")
    try! fm.createDirectory(at: content, withIntermediateDirectories: true)
    try! Data("x".utf8).write(to: content.appendingPathComponent("manifest.json"))
    try? store.remove(sid)
    expect(fm.fileExists(atPath: content.appendingPathComponent("manifest.json").path), "Remove keeps content")
}

let args = CommandLine.arguments
if args.count > 2 && args[1] == "--classify" { classify(args[2]) }
if args.count > 2 && args[1] == "--sign-vectors" { signVectors(args[2]) } // lane PLUGINS21 (signing.swift)
if args.count > 3 && args[1] == "--install" { installFile(args[2], args[3], key: args.count > 4 ? args[4] : nil) } // D95 (pack.swift)
if args.count > 4 && args[1] == "--sound-pack" { packFile(args[2], args[3], args[4]) } // PLUGSOUNDS (pack.swift)
if args.count > 7 && args[1] == "--delta" { deltaRun(Array(args[2...])) } // lane DELTA (delta.swift)
if args.count > 7 && args[1] == "--catalog-e2e" { catalogE2E(Array(args[2...7])) }
runVectors(args.count > 1 ? args[1] : "manifest-vectors.json")
testSemver()
testBuckets()
testCrashPolicy()
testSwitch()
testActions()
testPaths()
testSessionSandbox()
testSpeechGate()
testSessionHello()
testSessionRates()
testSessionBad()
testSessionPermissions()
testSessionAct()
testSessionMisc()
testSessionPL1()
testSessionMigrate()
testReview()
testRound1()
testRound2()
testSchemeQueue()

// MARK: SETLIST (API 1.1): the `setlist` permission, setlist.set / setlist.undo in the session

func setlistManifest(_ perms: String, api: String = "1.1") -> Result<RigPluginManifest, RigPluginManifestError> {
    let o: [String: Any] = ["api": api, "id": "org.example.t", "name": "T", "version": "1.0.0", "kind": "integration",
                            "minRig": "2.2.0", "entry": "main.js", "author": "a", "license": "MIT",
                            "permissions": json(perms), "integration": [String: Any]()]
    return RigPluginManifest.parse(try! JSONSerialization.data(withJSONObject: o), rigVersion: "2.2.0")
}

func testSetlist() {
    expect(RigPluginAPI.version == "1.7", "Rig 2.9 speaks plugin API 1.7")
    guard case .success(let m) = setlistManifest(#"{"setlist":true,"read":["library.index"]}"#) else {
        return expect(false, "an API 1.1 integration may ask for setlist")
    }
    if case .failure(let e) = setlistManifest(#"{"setlist":true}"#, api: "1.0") {
        expect(e.field == "permissions.setlist", "setlist with api 1.0 is refused on permissions.setlist: \(e)")
    } else { expect(false, "setlist needs api 1.1") }
    if case .success = setlistManifest(#"{"setlist":false}"#) { expect(false, "setlist false is refused") }
    let s = RigPluginSession(manifest: m, limits: RigPluginLimits(), rigVersion: "2.2.0",
                             extraMethods: ["setlist.set", "setlist.undo"])
    _ = s.receive(up, now: 0)
    let hello11 = hello.replacingOccurrences(of: #""api":"1.0""#, with: #""api":"1.1""#)
    expect(sends(s.receive(msg(hello11), now: 0)).first?["t"] as? String == "welcome", "welcome (API 1.1)")
    let ok = #"{"name":"Sunday","items":[{"song":"s1","key":"G"},{"song":"s2"}],"hands":"keep"}"#
    let h = s.receive(call(1, "setlist.set", ok), now: 1)
    expect(h.contains { if case .hostCall(_, "setlist.set", _) = $0 { return true }; return false },
           "setlist.set goes to RigPluginSetlist")
    expect(s.receive(call(2, "setlist.undo", "{}"), now: 1).contains {
        if case .hostCall(_, "setlist.undo", _) = $0 { return true }; return false
    }, "setlist.undo goes to RigPluginSetlist")
    // the shape, before the page sees it
    for (i, bad) in [#"{"items":[]}"#, #"{"name":"x","items":{}}"#, #"{"name":"x","items":[{"song":3}]}"#,
                     #"{"name":"x","items":[{"song":"a","sounds":1}]}"#, #"{"name":"x","items":[],"hands":"both"}"#,
                     #"{"name":"x","items":[{"song":"a","key":"Gmajor"}]}"#, #"{"name":"x","items":[],"select":true}"#]
        .enumerated() {
        expect(errCode(s.receive(call(10 + i, "setlist.set", bad), now: Double(10 + 2 * i))) == "invalid",
               "setlist.set refuses \(bad)")
    }
    let many = "[" + Array(repeating: #"{"song":"a"}"#, count: 101).joined(separator: ",") + "]"
    expect(errCode(s.receive(call(30, "setlist.set", #"{"name":"x","items":"# + many + "}"), now: 40)) == "too-large",
           "over 100 items: too-large")
    expect(errCode(s.receive(call(31, "setlist.undo", #"{"x":1}"#), now: 50)) == "invalid", "undo takes no args")
    // the bucket: 1 a second, burst 3
    var limited = 0
    for i in 0..<6 where errCode(s.receive(call(40 + i, "setlist.undo", "{}"), now: 60)) == "rate-limited" {
        limited += 1
    }
    expect(limited == 3, "setlist bucket: burst 3 then rate-limited (\(limited))")
    // no permission: an integration without `setlist`
    let n = session("integration", #"{"notify":true}"#, extra: ["setlist.set", "setlist.undo"])
    expect(errCode(n.receive(call(1, "setlist.set", ok), now: 1)) == "no-permission", "setlist without permission")
    // an importer can't ask for it
    expect(RigPluginManifest.permissionsByKind[.importer]?.contains("setlist") == false, "importers: no setlist")
}

testReviewRound2()
testDiag()
testFiles(args.count > 2 ? args[2] : NSTemporaryDirectory())
testStore(args.count > 2 ? args[2] : NSTemporaryDirectory())
testStoreSecrets(args.count > 2 ? args[2] : NSTemporaryDirectory())
testReviewPL2(args.count > 2 ? args[2] : NSTemporaryDirectory())
testGrants()
testForm()
testSettingsChanged()
testInstallAndFence(args.count > 2 ? args[2] : NSTemporaryDirectory())
testImport(args.count > 2 ? args[2] : NSTemporaryDirectory()) // lane PL3 (import.swift)
testNet() // lane PL7 (net.swift)
testOutputKeeper() // output.swift: which output, and when to try again (2.10, D101)
testPagePower() // lane PL8 (power.swift): the D39 gate's host fix
testSelftestCI() // lane PL8 (selftest-ci.swift): skeptic S1
testSelftestClock() // lane REDPL8 (selftest-clock.swift): page-hidden-flood's input stamp
testPluginPageHold() // lane PL8 (page-hold.swift): skeptic S6
testPluginStateWatch() // lane SETFLOWTEST (state-watch.swift): the launch race
testPlay(args.count > 2 ? args[2] : NSTemporaryDirectory()) // lane PLAYNOTES (play.swift): API 1.1 `play`
testSetlist() // lane PCO (SETLIST): API 1.1 `setlist`
testSigningAll(args.count > 2 ? args[2] : NSTemporaryDirectory()) // lane PLUGINS21 (signing.swift): 2.1 signing
// lane PANELS (panel.swift): plugin panels, settings.set
testPanelVectors(URL(fileURLWithPath: args.count > 1 ? args[1] : "manifest-vectors.json").deletingLastPathComponent()
    .appendingPathComponent("panel-vectors.json").path)
testPanelManifest()
testPanelSession()
testPanelSettings()
testPanelTab()
testPanelCard()
testNowPlaying()
testNowPlayingOrders()
testPluginPicture()
testPhoneCards()
testWindow(args.count > 2 ? args[2] : NSTemporaryDirectory()) // lane WINDOW (window.swift): API 1.2 `window`
testSounds(args.count > 2 ? args[2] : NSTemporaryDirectory()) // lane SOUNDS (sounds.swift): API 1.2 `sounds`
testPlayerKeys() // lane AFTERGLOW (keys.swift): API 1.7 `keys`
testPacks(args.count > 2 ? args[2] : NSTemporaryDirectory()) // lane PLUGSOUNDS (pack.swift): API 1.6 `soundPack`
testDelta() // lane DELTA (delta.swift): 2.14.1, only what changed
testSongs(URL(fileURLWithPath: args.count > 1 ? args[1] : "manifest-vectors.json").deletingLastPathComponent()
    .appendingPathComponent("songs-vectors.json")) // lane SONGMAKE (songs.swift): API 1.4 `songs`
testSurround(URL(fileURLWithPath: args.count > 1 ? args[1] : "manifest-vectors.json").deletingLastPathComponent()
    .appendingPathComponent("surround-vectors.json")) // lane SURROUND (surround.swift): API 1.4 spots and positions
testPublishedVectors(URL(fileURLWithPath: args.count > 1 ? args[1] : "manifest-vectors.json").deletingLastPathComponent()
    .appendingPathComponent("sign-vectors", isDirectory: true), args.count > 2 ? args[2] : NSTemporaryDirectory())
if failures.isEmpty {
    print("ok \(passed)")
    exit(0)
}
for f in failures { print("FAIL \(f)") }
print("\(failures.count) failed, \(passed) passed")
exit(1)
