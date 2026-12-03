// Lane PL2: unit tests for the plugin host's pure Swift (RigPluginManifest.swift, RigPluginPolicy.swift,
// RigPluginFiles.swift and RigPluginStore.swift), compiled with swiftc on their own by tools/plugins/swift-unit.sh (no
// Xcode project, no app, no WebKit). test/unit/plugins/swift-unit.test.mjs runs that script on a Mac and skips
// elsewhere.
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
    expect(RigPluginSwitch.decide(developer: false, pluginsOff: false, optionHeld: false)
           == D(enabled: false, autoStart: false), "off")
    expect(RigPluginSwitch.decide(developer: false, pluginsOff: false, optionHeld: true)
           == D(enabled: false, autoStart: false), "off + ⌥")
    expect(RigPluginSwitch.decide(developer: true, pluginsOff: false, optionHeld: false)
           == D(enabled: true, autoStart: true), "on")
    expect(RigPluginSwitch.decide(developer: true, pluginsOff: false, optionHeld: true)
           == D(enabled: true, autoStart: false), "on + ⌥")
    expect(RigPluginSwitch.decide(developer: true, pluginsOff: true, optionHeld: false)
           == D(enabled: true, autoStart: false), "on + RigPluginsOff")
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
let up: [String: Any] = ["k": "up", "rtc": "undefined", "wt": "undefined", "md": "undefined"]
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
    let r = t.receive(["k": "up", "rtc": "function", "wt": "undefined", "md": "undefined"], now: 0)
    expect(ended(r)?.0.contains("rtc") == true, "WebRTC in the page ends the run: \(String(describing: ended(r)))")
    let u = RigPluginSession(manifest: manifest("integration"), limits: RigPluginLimits(), rigVersion: "2.0.0")
    expect(ended(u.receive(["k": "up"], now: 0)) != nil, "an up frame without the probe fails closed")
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
    let long = String(repeating: "é", count: 3000)
    let lo = q.receive(msg(#"{"v":1,"t":"log","level":"warn","text":"\#(long)"}"#), now: 1)
    var logged = ""
    for o in lo { if case .log(let l, let t) = o { logged = t; expect(l == "warn", "level") } }
    expect(logged.count == 2048, "log clipped to 2048 characters: \(logged.count)")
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
        #"{"v":1,"t":"status","state":"ok","text":"\#(String(repeating: "x", count: 200))"}"#), now: 30)
    expect(statuses(st).map(\.count) == [80], "status text ≤ 80: \(statuses(st))")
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
    expect(info?["rig"] as? String == "2.0.0" && info?["api"] as? String == "1.0", "rig.info {rig, api}")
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
    // ids: a string of 1-64 characters or an integer >= 0
    expect(RigPluginSession.validId(-1 as NSNumber) == nil, "a negative id")
    expect(RigPluginSession.validId(1.5 as NSNumber) == nil, "a fractional id")
    expect(RigPluginSession.validId(String(repeating: "é", count: 64)) != nil, "64 characters")
    expect(RigPluginSession.validId(String(repeating: "é", count: 65)) == nil, "65 characters")
    // error codes: the closed list of 14; remote-host's tier refusals are no-permission
    expect(RigPluginError.codes.count == 14, "14 codes")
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
    expect(hr.contains { if case .hostResult(_, true, _, _) = $0 { return true }; return false },
           "a host call's result")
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
    let p = try? store.install(from: src, rigVersion: "2.0.0")
    expect(p?.id == "com.ryanmye.t" && p?.enabled == false, "installed, disabled (a reserved id: ruling k)")
    expect(store.list(rigVersion: "2.0.0").map(\.id) == ["com.ryanmye.t"], "listed")
    store.reservedIdPolicy = { m, signed in m.reserved && !signed ? "reserved for Ryan's signed plugins" : nil }
    do { _ = try store.install(from: src, rigVersion: "2.0.0"); failures.append("the 2.1 seam did not refuse") }
    catch let e as RigPluginFilesError { expect(e.message.contains("reserved"), "the 2.1 seam: \(e.message)") }
    catch { failures.append("\(error)") }
    store.reservedIdPolicy = { _, _ in nil }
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
    let again = s.receive(msg(#"{"v":1,"t":"result","id":""# + hid + #"","ok":true}"#), now: 1)
    expect(again.contains { if case .refused(_, "invalid") = $0 { return true }; return false }, "S3: not twice")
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
    expect(!RigPluginManifest.matches("main.js\n", RigPluginManifest.entryPattern), "N3: entry with \\n")
    expect(!RigPluginManifest.matches("x\nmain.js", RigPluginManifest.entryPattern), "N3: \\n first")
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
    let st = s.receive(msg(#"{"v":1,"t":"status","state":"ok","text":"a\n\u202eb"}"#), now: 3)
    expect(st.contains { if case .status(_, "a b") = $0 { return true }; return false }, "N8: status text: \(st)")
    let lg = s.receive(msg(#"{"v":1,"t":"log","text":"line1\nFAKE: rig plugin x: ok"}"#), now: 3)
    expect(logTexts(lg) == ["line1 FAKE: rig plugin x: ok"], "N8: no forged log line: \(logTexts(lg))")
    // N6: secrets are redacted from what the plugin logs or shows, and never stored in UserDefaults
    let m = secretManifest()
    let sec = RigPluginSession(manifest: m, limits: RigPluginLimits(), rigVersion: "2.0.0",
                               stored: RigPluginSettingsRecord(version: 1, values: ["token": "hunter22"]))
    _ = sec.receive(up, now: 0)
    _ = sec.receive(msg(#"{"v":1,"t":"hello","api":"1.0","id":"org.example.t","version":"1.0.0"}"#), now: 0)
    let leak = sec.receive(msg(#"{"v":1,"t":"log","text":"token=hunter22"}"#), now: 1)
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

let args = CommandLine.arguments
if args.count > 2 && args[1] == "--classify" { classify(args[2]) }
runVectors(args.count > 1 ? args[1] : "manifest-vectors.json")
testSemver()
testBuckets()
testCrashPolicy()
testSwitch()
testActions()
testPaths()
testSessionSandbox()
testSessionHello()
testSessionRates()
testSessionBad()
testSessionPermissions()
testSessionAct()
testSessionMisc()
testSessionPL1()
testSessionMigrate()
testReview()
testFiles(args.count > 2 ? args[2] : NSTemporaryDirectory())
testStore(args.count > 2 ? args[2] : NSTemporaryDirectory())
testStoreSecrets(args.count > 2 ? args[2] : NSTemporaryDirectory())
if failures.isEmpty {
    print("ok \(passed)")
    exit(0)
}
for f in failures { print("FAIL \(f)") }
print("\(failures.count) failed, \(passed) passed")
exit(1)
