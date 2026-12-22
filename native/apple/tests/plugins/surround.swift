// Lane SURROUND (Rig 2.5, API 1.4, D75): play.spots, a note's spot, a sound's position, surround.set (its user-input rule),
// surround.changed and the panel item; surround-vectors.json, which test/unit/plugins/surround.test.mjs runs too.
import Foundation

private func surroundSession(_ perms: [String: Any], api: String = "1.4") -> RigPluginSession? {
    var o: [String: Any] = ["api": api, "id": "org.example.t", "name": "T", "version": "1.0.0", "kind": "integration",
                            "minRig": "2.0.0", "entry": "main.js", "author": "a", "license": "MIT",
                            "permissions": perms, "integration": [String: Any]()]
    if perms["panel"] != nil { o["panel"] = ["title": "T"] }
    guard let d = try? JSONSerialization.data(withJSONObject: o),
          case .success(let m) = RigPluginManifest.parse(d, rigVersion: "2.5.0") else { return nil }
    let s = RigPluginSession(manifest: m, limits: RigPluginLimits(), rigVersion: "2.5.0",
                             extraMethods: RigPluginPlayPolicy.methods.union(RigPluginSoundPolicy.methods)
                                 .union(RigPluginSurroundPolicy.methods).union(["panel.set"]))
    _ = s.receive(up, now: 0)
    _ = s.receive(msg(#"{"v":1,"t":"hello","api":"\#(api)","id":"org.example.t","version":"1.0.0"}"#), now: 0)
    return s
}

private func calls(_ out: [RigPluginSession.Output]) -> [String] {
    out.compactMap { if case .hostCall(_, let m, _) = $0 { return m } else { return nil } }
}

func testSurround(_ vectors: URL) {
    guard let d = try? Data(contentsOf: vectors),
          let v = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
          let cases = v["cases"] as? [[String: Any]], cases.count > 50 else {
        return expect(false, "surround: surround-vectors.json")
    }
    for c in cases {
        let name = c["name"] as? String ?? "?", method = c["method"] as? String ?? "", args = c["args"] as? [String: Any] ?? [:]
        let why: (code: String, message: String)?
        switch method {
        case "surround.set": why = RigPluginSurroundPolicy.check(args)
        case "sounds.play", "sounds.set": why = RigPluginSoundPolicy.check(method, args, minor: 4)
        default: why = RigPluginPlayPolicy.check(method, args, minor: 4)
        }
        expect((why?.code ?? "ok") == c["expect"] as? String, "surround vector \(name): \(why?.message ?? "ok")")
        // the same call from a plugin written for 1.3 is refused, so an older Rig never gets it
        if why == nil, method != "surround.set" {
            let old = method.hasPrefix("sounds.") ? RigPluginSoundPolicy.check(method, args, minor: 3)
                : RigPluginPlayPolicy.check(method, args, minor: 3)
            expect(old?.code == "invalid", "surround vector \(name): needs API 1.4")
        }
    }

    // the session: spots go on, their bucket (4 a second, burst 8)
    guard let s = surroundSession(["play": true]), let snd = surroundSession(["sounds": true]),
          let old = surroundSession(["play": true, "panel": true], api: "1.3"),
          let none = surroundSession(["read": ["song"]]) else { return expect(false, "surround: sessions") }
    let spots = #"{"spots":[{"id":"a","az":-62}]}"#
    var n = 0
    for i in 0..<12 where calls(s.receive(call(i, "play.spots", spots), now: 1)) == ["play.spots"] {
        n += 1
        s.answered(i)
    }
    expect(n == 8, "play.spots burst 8 (\(n))")
    expect(errCode(snd.receive(call(1, "play.spots", spots), now: 1)) == "no-permission", "play.spots is for `play`")

    // surround.set: only right after the user's own input, once per input
    let head = #"{"mode":"headphones"}"#
    expect(errCode(s.receive(call(20, "surround.set", head), now: 10)) == "refused", "surround.set: not by itself")
    s.userInput(now: 11)
    expect(calls(s.receive(call(21, "surround.set", head), now: 12.5)) == ["surround.set"], "surround.set: after a click")
    s.answered(21)
    expect(errCode(s.receive(call(22, "surround.set", head), now: 13)) == "refused", "surround.set: once per input")
    s.windowInput(now: 14)
    expect(calls(s.receive(call(23, "surround.set", head), now: 14.5)) == ["surround.set"], "surround.set: from the window")
    s.answered(23)
    s.userInput(now: 20)
    expect(errCode(s.receive(call(24, "surround.set", head), now: 22.5)) == "refused", "surround.set: 2.5 s later")
    snd.userInput(now: 30)
    expect(calls(snd.receive(call(3, "surround.set", head), now: 30)) == ["surround.set"], "surround.set: `sounds` too")
    none.userInput(now: 1)
    expect(errCode(none.receive(call(1, "surround.set", head), now: 1)) == "no-permission", "surround.set: not without sound")
    old.userInput(now: 1)
    expect(errCode(old.receive(call(1, "surround.set", head), now: 1)) == "invalid", "surround.set needs API 1.4")

    // surround.changed, for those that may make sound and know it
    expect((s.surroundEvent("speakers")?["data"] as? [String: String]) == ["mode": "speakers"], "surround.changed: play")
    expect(snd.surroundEvent("off") != nil && old.surroundEvent("off") == nil && none.surroundEvent("off") == nil,
           "surround.changed: who hears it")

    // the panel item is API 1.4's
    let item = #"{"items":[{"type":"surround"}]}"#
    expect(errCode(old.receive(call(2, "panel.set", item), now: 2)) == "invalid", "panel: surround needs API 1.4")

    // play.start's caps: only what the page knows
    let caps = { (p: [String: Any]) in RigPluginPlayPolicy.startAnswer(p)["caps"] as? [String: Any] }
    let on = caps(["surround": ["mode": "headphones", "x": 1]])?["surround"] as? [String: Any]
    expect(on?["mode"] as? String == "headphones" && on?["spots"] as? Int == 16 && on?.count == 2, "caps.surround")
    expect(caps([:])?["surround"] == nil && caps(["surround": ["mode": "loud"]])?["surround"] == nil, "no caps.surround")
}
