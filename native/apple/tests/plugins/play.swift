// PLAYNOTES (Rig 2.2, plugin API 1.1 `play`): the manifest's `play` permission, the session's play.* gate (permission,
// buckets, RigPluginPlayPolicy's static checks) and the store's "Keep playing quietly while I play". Compiled with the
// plugin unit tests by tools/plugins/swift-unit.sh.
import Foundation

private func playManifest(api: String = "1.1", play: Any? = true, kind: String = "integration",
                          rig: String = "2.2.0") -> Result<RigPluginManifest, RigPluginManifestError> {
    var perms: [String: Any] = ["read": ["song"]]
    if let play { perms["play"] = play }
    var o: [String: Any] = ["api": api, "id": "org.example.ambient", "name": "Ambient", "version": "1.0.0",
                            "kind": kind, "minRig": "2.2.0", "entry": "main.js", "author": "a", "license": "MIT",
                            "permissions": perms]
    if kind == "integration" { o["integration"] = [String: Any]() }
    if kind == "importer" { o["importer"] = ["outputs": ["samples"]]; perms["write"] = ["samples"] }
    return RigPluginManifest.parse(try! JSONSerialization.data(withJSONObject: o), rigVersion: rig)
}

private func playSession(under perms: String = #"{"play":true}"#, api: String = "1.1") -> RigPluginSession {
    var o: [String: Any] = ["api": api, "id": "org.example.t", "name": "T", "version": "1.0.0",
                            "kind": "integration", "minRig": "2.2.0", "entry": "main.js", "author": "a",
                            "license": "MIT", "permissions": json(perms), "integration": [String: Any]()]
    o["settings"] = nil
    guard case .success(let m) = RigPluginManifest.parse(try! JSONSerialization.data(withJSONObject: o),
                                                        rigVersion: "2.2.0") else { fatalError("play manifest") }
    let s = RigPluginSession(manifest: m, limits: RigPluginLimits(), rigVersion: "2.2.0",
                             extraMethods: RigPluginPlayPolicy.methods)
    _ = s.receive(up, now: 0)
    let out = s.receive(msg(#"{"v":1,"t":"hello","api":"\#(api)","id":"org.example.t","version":"1.0.0"}"#), now: 0)
    expect(sends(out).first?["api"] as? String == "1.5", "play: welcome says API 1.5")
    return s
}

private func hostCalls(_ out: [RigPluginSession.Output]) -> [String] {
    out.compactMap { if case .hostCall(_, let m, _) = $0 { return m } else { return nil } }
}

func testPlay(_ scratch: String) {
    // the manifest
    expect(RigPluginAPI.version == "1.5", "play: the host speaks API 1.5")
    if case .success(let m) = playManifest() { expect(m.permissions["play"] as? Bool == true, "play: granted") } else {
        failures.append("play: an API 1.1 integration with play: true is accepted")
    }
    if case .failure(let e) = playManifest(api: "1.0") {
        expect(e.field == "permissions.play", "play: needs API 1.1 (\(e.message))")
    } else { failures.append("play: an API 1.0 manifest can't ask for play") }
    if case .failure(let e) = playManifest(play: false) {
        expect(e.field == "permissions.play", "play: false is refused")
    } else { failures.append("play: false is refused") }
    if case .failure(let e) = playManifest(play: ["song"]) {
        expect(e.field == "permissions.play", "play: a list is refused")
    } else { failures.append("play: a list is refused") }
    if case .success = playManifest(kind: "importer") { failures.append("play: an importer can't ask for play") }
    if case .failure(let e) = playManifest(api: "1.6") {
        expect(e.code == "api-version", "play: API 1.6 is newer than this host")
    } else { failures.append("play: API 1.6 refused") }
    // an API 1.0 manifest still loads, unchanged
    if case .failure(let e) = playManifest(api: "1.0", play: nil) { failures.append("play: 1.0 still loads: \(e)") }

    // the session: permission
    let none = session("integration", #"{"read":["song"]}"#, extra: RigPluginPlayPolicy.methods)
    expect(errCode(none.receive(call(1, "play.start", "{}"), now: 1)) == "no-permission", "play: needs the grant")

    let s = playSession()
    expect(hostCalls(s.receive(call(1, "play.start", "{}"), now: 1)) == ["play.start"], "play: start goes on")
    s.answered(1)
    let ok = #"{"events":[{"at":0.5,"note":60,"vel":60,"dur":2}]}"#
    expect(hostCalls(s.receive(call(2, "play.notes", ok), now: 1)) == ["play.notes"], "play: notes go on")
    s.answered(2)
    // the static checks, refused before the page
    let bad: [(String, String)] = [
        (#"{"events":[]}"#, "invalid"),
        (#"{}"#, "invalid"),
        (#"{"events":[{"at":0,"note":60,"vel":97,"dur":1}]}"#, "invalid"),
        (#"{"events":[{"at":0,"note":20,"vel":60,"dur":1}]}"#, "invalid"),
        (#"{"events":[{"at":0,"note":60.5,"vel":60,"dur":1}]}"#, "invalid"),
        (#"{"events":[{"at":-1,"note":60,"vel":60,"dur":1}]}"#, "invalid"),
        (#"{"events":[{"at":0,"note":60,"vel":60,"dur":61}]}"#, "invalid"),
        (#"{"events":[{"at":0,"note":60,"vel":60,"dur":0.01}]}"#, "invalid"),
        (#"{"events":[{"at":0,"note":60,"vel":true,"dur":1}]}"#, "invalid"),
        (#"{"events":[{"at":0,"note":60,"vel":60,"dur":1,"slot":2}]}"#, "invalid"),
        // place (12-21): one of the song's places, 0..15
        (#"{"events":[{"at":0,"note":60,"vel":60,"dur":1,"place":16}]}"#, "invalid"),
        (#"{"events":[{"at":0,"note":60,"vel":60,"dur":1,"place":-1}]}"#, "invalid"),
        (#"{"events":[{"at":0,"note":60,"vel":60,"dur":1,"place":1.5}]}"#, "invalid"),
        (#"{"events":[{"at":0,"note":60,"vel":60,"dur":1,"place":"1"}]}"#, "invalid"),
    ]
    var n = 10
    for (args, code) in bad {
        let out = s.receive(call(n, "play.notes", args), now: 2 + Double(n) * 0.3)
        expect(errCode(out) == code && hostCalls(out).isEmpty, "play: \(args) → \(code), got \(errCode(out) ?? "-")")
        n += 1
    }
    let many = "{\"events\":[" + Array(repeating: #"{"at":1,"note":60,"vel":60,"dur":1}"#, count: 65)
        .joined(separator: ",") + "]}"
    expect(errCode(s.receive(call(n, "play.notes", many), now: 20)) == "too-large", "play: 65 events a call")
    let max = "{\"events\":[" + Array(repeating: #"{"at":1,"note":60,"vel":96,"dur":60}"#, count: 64)
        .joined(separator: ",") + "]}"
    expect(hostCalls(s.receive(call(n + 1, "play.notes", max), now: 21)) == ["play.notes"], "play: 64 events pass")
    s.answered(n + 1)
    let aimed = #"{"events":[{"at":1,"note":60,"vel":60,"dur":1,"place":0},"#
        + #"{"at":1,"note":62,"vel":60,"dur":1,"place":15}]}"#
    expect(hostCalls(s.receive(call(n + 2, "play.notes", aimed), now: 22)) == ["play.notes"], "play: places 0 and 15")
    s.answered(n + 2)

    // ATTACK (Rig 2.4, API 1.3): a note's own fade-in, 0 to 8 s, only for a plugin written for 1.3
    let faded = #"{"events":[{"at":1,"note":60,"vel":60,"dur":1,"fade":0},"#
        + #"{"at":1,"note":62,"vel":60,"dur":9,"place":2,"fade":7.5}]}"#
    let old = s.receive(call(n + 3, "play.notes", faded), now: 23)
    expect(errCode(old) == "invalid" && hostCalls(old).isEmpty, "play: fade needs API 1.3")
    let s3 = playSession(api: "1.3")
    expect(hostCalls(s3.receive(call(1, "play.notes", faded), now: 1)) == ["play.notes"], "play: fade 0 and 7.5")
    s3.answered(1)
    for (i, f) in ["-0.1", "8.1", "true", "\"2\"", "null"].enumerated() {
        let out = s3.receive(call(2 + i, "play.notes",
                                  #"{"events":[{"at":0,"note":60,"vel":60,"dur":1,"fade":\#(f)}]}"#), now: 2 + Double(i))
        expect(errCode(out) == "invalid" && hostCalls(out).isEmpty, "play: fade \(f) is refused")
    }

    // ATTACK (API 1.3): play.level, its shape, its bucket (2 a second, burst 4)
    let lv = #"{"level":0.4,"secs":20,"place":1,"cut":2500}"#
    expect(errCode(playSession().receive(call(1, "play.level", lv), now: 1)) == "invalid", "play.level needs API 1.3")
    let l3 = playSession(api: "1.3")
    expect(hostCalls(l3.receive(call(1, "play.level", lv), now: 1)) == ["play.level"], "play.level goes on")
    l3.answered(1)
    for (i, a) in [#"{"level":1.51,"secs":1}"#, #"{"level":-0.1,"secs":1}"#, #"{"level":true,"secs":1}"#, #"{"secs":1}"#,
                   #"{"level":1}"#, #"{"level":1,"secs":0.04}"#, #"{"level":1,"secs":61}"#,
                   #"{"level":1,"secs":1,"place":16}"#, #"{"level":1,"secs":1,"place":1.5}"#,
                   #"{"level":1,"secs":1,"cut":999}"#, #"{"level":1,"secs":1,"cut":"2000"}"#].enumerated() {
        let out = l3.receive(call(2 + i, "play.level", a), now: 3 + Double(i))
        expect(errCode(out) == "invalid" && hostCalls(out).isEmpty, "play.level \(a) is refused")
    }
    var levels = 0
    for i in 0..<6 {
        if hostCalls(l3.receive(call(50 + i, "play.level", lv), now: 40)) == ["play.level"] { levels += 1 }
        l3.answered(50 + i)
    }
    expect(levels == 4, "play.level burst 4 (\(levels))")

    // ATTACK (2.4): which runs hear about PANIC and Fade out (RigPluginPlayRuns)
    var runs = RigPluginPlayRuns()
    expect(runs.everyone(reason: "panic", except: nil).isEmpty, "runs: nobody has played")
    runs.started("a", 1)
    runs.started("b", 7)
    runs.closed("b") // it waits: play.stop, or the player played
    expect(runs.playing == ["a": 1] && runs.heard == ["a": 1, "b": 7], "runs: b waits")
    expect(runs.everyone(reason: "panic", except: "a") == ["b": 7], "runs: PANIC also reaches the one that waits")
    expect(runs.everyone(reason: "fade", except: nil) == ["a": 1, "b": 7], "runs: Fade out too")
    expect(runs.everyone(reason: "player", except: nil).isEmpty && runs.everyone(reason: nil, except: nil).isEmpty,
           "runs: the player's notes are for the session only")
    expect(runs.ended("b") == false && runs.everyone(reason: "panic", except: nil) == ["a": 1], "runs: b's run is over")
    expect(runs.ended("a") && runs.heard.isEmpty, "runs: a had a session to end")
    runs.started("c", 2)
    runs.closed("c")
    expect(runs.reloaded() == ["c": 2] && runs.heard.isEmpty && runs.playing.isEmpty, "runs: a reload tells all, once")

    // the buckets: play.notes 4 a second, burst 8; play.start / stop 2 a second, burst 4
    let b = playSession()
    var passedNotes = 0
    for i in 0..<12 {
        if hostCalls(b.receive(call(100 + i, "play.notes", ok), now: 5)) == ["play.notes"] { passedNotes += 1 }
        b.answered(100 + i)
    }
    expect(passedNotes == 8, "play: play.notes burst 8 (\(passedNotes))")
    var starts = 0
    for i in 0..<6 {
        if !hostCalls(b.receive(call(200 + i, i % 2 == 0 ? "play.start" : "play.stop", "{}"), now: 5)).isEmpty {
            starts += 1
        }
        b.answered(200 + i)
    }
    expect(starts == 4, "play: start / stop burst 4 (\(starts))")
    // a stopping plugin plays nothing new
    b.stopSent()
    expect(errCode(b.receive(call(300, "play.notes", ok), now: 9)) == "stopped", "play: nothing while stopping")

    // the store: "Keep playing quietly while I play", off by default, forgotten with the plugin
    let st = RigPluginStore(root: URL(fileURLWithPath: scratch).appendingPathComponent("play-store"), persist: false)
    expect(st.playUnder("org.example.t") == false, "play: under is off by default")
    st.setPlayUnder("org.example.t", true)
    expect(st.playUnder("org.example.t"), "play: under on")
    st.setPlayUnder("org.example.t", false)
    expect(st.playUnder("org.example.t") == false, "play: under off again")

    // the numbers match the page's (app/js/shared/plugin-play.js; test/unit/plugins/play-mirror.test.mjs reads them)
    let caps = RigPluginPlayPolicy.caps
    expect(caps["velMax"] as? Int == 96 && caps["eventsPerCall"] as? Int == 64
           && caps["fadeMax"] as? Double == 8, "play: caps")
    // play.start's answer: {now, caps} with caps.places from the page (whether the engine aims at one place)
    let a1 = RigPluginPlayPolicy.startAnswer(["now": 0, "places": true, "extra": "x"])
    expect(Set(a1.keys) == ["now", "caps"] && (a1["caps"] as? [String: Any])?["places"] as? Bool == true
           && (a1["caps"] as? [String: Any])?["placeMax"] as? Int == 15, "play: start answer with places")
    let a2 = RigPluginPlayPolicy.startAnswer(["now": 0])
    let a3 = RigPluginPlayPolicy.startAnswer(["now": 0, "level": true])
    expect((a1["caps"] as? [String: Any])?["level"] as? Bool == false
           && (a3["caps"] as? [String: Any])?["level"] as? Bool == true, "play: caps.level from the page")
    expect((a2["caps"] as? [String: Any])?["places"] as? Bool == false, "play: places false when the page can't aim")

    // FULLER (D82): Swift keeps the notes' time only while a session is open and the main window isn't seen
    var pulsing = RigPluginPlayRuns()
    expect(!pulsing.pulses(seen: false) && !pulsing.pulses(seen: true), "play: no pulse without a session")
    pulsing.started("org.example.t", 1)
    expect(pulsing.pulses(seen: false) && !pulsing.pulses(seen: true), "play: a pulse while the window is hidden")
    pulsing.closed("org.example.t")
    expect(!pulsing.pulses(seen: false), "play: no pulse after the session")
}
