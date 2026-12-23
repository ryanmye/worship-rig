// AFTERGLOW (Rig 2.9, plugin API 1.7 `keys`, D97): who may hear the player's notes, and that nothing but the four numbers
// of a note gets through. Compiled by swift-unit.sh.
import Foundation

private func keysSession(_ perms: [String: Any] = ["keys": true], api: String = "1.7") -> RigPluginSession {
    let o: [String: Any] = ["api": api, "id": "org.example.k", "name": "Ears", "version": "1.0.0",
                            "kind": "integration", "minRig": "2.9.0", "entry": "main.js", "author": "a", "license": "MIT",
                            "permissions": perms, "integration": [String: Any]()]
    guard case .success(let m) = RigPluginManifest.parse(try! JSONSerialization.data(withJSONObject: o),
                                                         rigVersion: "2.9.0") else { fatalError("keys manifest") }
    let s = RigPluginSession(manifest: m, limits: RigPluginLimits(), rigVersion: "2.9.0",
                             extraMethods: RigPluginKeysPolicy.methods.union(RigPluginPlayPolicy.methods))
    _ = s.receive(up, now: 0)
    _ = s.receive(msg(#"{"v":1,"t":"hello","api":"\#(api)","id":"org.example.k","version":"1.0.0"}"#), now: 0)
    return s
}
private func goes(_ out: [RigPluginSession.Output]) -> Bool {
    for case .hostCall in out { return true }
    return false
}

func testPlayerKeys() {
    let note: [String: Any] = ["note": 60, "vel": 70, "at": 1.5, "dur": 2.25]
    let bundle: [String: Any] = ["now": 5.0, "playing": false, "notes": [note]]
    // listening: with the permission, and only {on: true | false}
    let s = keysSession()
    expect(goes(s.receive(call(1, "keys.listen", #"{"on":true}"#), now: 1)), "keys.listen goes on")
    expect(errCode(s.receive(call(2, "keys.listen", #"{"on":1}"#), now: 2)) == "invalid", "keys.listen: on is a bool")
    let without = keysSession(["play": true])
    expect(errCode(without.receive(call(1, "keys.listen", #"{"on":true}"#), now: 1)) == "no-permission", "keys: asked for")
    expect(without.keysEvent("keys.notes", bundle) == nil, "keys: no event without the permission")
    // the event is built again: what doesn't belong there doesn't come along
    var more = bundle
    more["keyboard"] = "Roland"
    more["pedal"] = true
    var noted = note
    noted["port"] = "a"
    more["notes"] = [noted]
    let d = s.keysEvent("keys.notes", more)?["data"] as? [String: Any]
    expect(d.map { Set($0.keys) } == ["now", "playing", "notes"], "keys.notes: three fields")
    let n = (d?["notes"] as? [[String: Any]])?.first
    expect(n.map { Set($0.keys) } == ["note", "vel", "at", "dur"], "a note: four fields")
    for (why, bad) in [("a pitch", ["note": 128]), ("a loudness", ["vel": 0]), ("a time", ["at": -1]),
                       ("a length", ["dur": 601])] as [(String, [String: Any])] {
        let x = note.merging(bad) { $1 }
        expect(s.keysEvent("keys.notes", ["now": 5.0, "playing": false, "notes": [x]]) == nil, "keys.notes: \(why)")
    }
    expect(s.keysEvent("keys.notes", ["now": 5.0, "playing": false, "notes": Array(repeating: note, count: 65)]) == nil,
           "keys.notes: 64 in a bundle")
    expect(s.keysEvent("keys.pedal", bundle) == nil, "no other event")
    expect(s.keysEvent("keys.forget", ["reason": "song"]) != nil && s.keysEvent("keys.forget", ["reason": "x"]) == nil,
           "keys.forget: its reasons")
    s.stopSent()
    expect(s.keysEvent("keys.notes", bundle) == nil, "keys: nothing more once it stops")
    // who listens: a run at a time
    var runs = RigPluginKeysRuns()
    expect(runs.answered("a", 3, true) && !runs.answered("a", 3, true), "keys: a second listen changes nothing")
    expect(runs.listening["a"] == 3 && runs.ended("a") && !runs.ended("a"), "keys: a run that ends no longer listens")
    _ = runs.answered("b", 1, true)
    expect(runs.reloaded() == ["b": 1] && runs.listening.isEmpty, "keys: a reload ends it for everyone")
    // the two additions to play.* need 1.7
    expect(RigPluginPlayPolicy.check("play.start", ["away": 0.4]) == nil, "away")
    expect(RigPluginPlayPolicy.check("play.start", ["away": 0.4], minor: 6)?.code == "invalid", "away below 1.7")
    expect(RigPluginPlayPolicy.check("play.start", ["away": 6.0])?.code == "invalid", "away: 0.1 to 5")
    let level: [String: Any] = ["level": 1, "secs": 1, "room": 0.5]
    expect(RigPluginPlayPolicy.check("play.level", level) == nil, "room")
    expect(RigPluginPlayPolicy.check("play.level", level, minor: 6)?.code == "invalid", "room below 1.7")
    expect(RigPluginPlayPolicy.check("play.level", ["level": 1, "secs": 1, "room": 1.5])?.code == "invalid", "room: 0 to 1")
    // an older Rig: "needs plugin API 1.7" (the manifest's api, as every version before it)
    expect((RigPluginPlayPolicy.startAnswer(["room": true])["caps"] as? [String: Any])?["room"] as? Bool == true,
           "play.start says whether room works")
}
