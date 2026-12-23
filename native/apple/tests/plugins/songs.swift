// SONGMAKE (Rig 2.5, plugin API 1.4 `songs`): the calls' shape (songs-vectors.json, the page's own test runs the same
// file), the session's gate: the permission, the two buckets, and `force` only on the user's input. Compiled by
// swift-unit.sh.
import Foundation

private func songSession(_ perms: [String: Any] = ["songs": true]) -> RigPluginSession {
    let o: [String: Any] = ["api": "1.4", "id": "org.example.m", "name": "Moods", "version": "1.0.0",
                            "kind": "integration", "minRig": "2.5.0", "entry": "main.js", "author": "a", "license": "MIT",
                            "permissions": perms, "integration": [String: Any]()]
    guard case .success(let m) = RigPluginManifest.parse(try! JSONSerialization.data(withJSONObject: o),
                                                         rigVersion: "2.5.0") else { fatalError("songs manifest") }
    let s = RigPluginSession(manifest: m, limits: RigPluginLimits(), rigVersion: "2.5.0",
                             extraMethods: Set(RigPluginSongPolicy.methods))
    _ = s.receive(up, now: 0)
    _ = s.receive(msg(#"{"v":1,"t":"hello","api":"1.4","id":"org.example.m","version":"1.0.0"}"#), now: 0)
    return s
}

private func passed(_ out: [RigPluginSession.Output]) -> String? {
    for case .hostCall(_, let m, _) in out { return m }
    return nil
}

func testSongs(_ vectors: URL) {
    guard let d = try? Data(contentsOf: vectors),
          let list = (try? JSONSerialization.jsonObject(with: d)) as? [[String: Any]], list.count > 60 else {
        return expect(false, "songs-vectors.json")
    }
    for v in list {
        let method = v["method"] as? String ?? "", why = v["why"] as? String ?? ""
        let got = RigPluginSongPolicy.check(method, v["args"] as? [String: Any] ?? [:])
        expect(got?.code == v["code"] as? String, "songs: \(why): \(got.map { "\($0)" } ?? "fine")")
    }
    expect(RigPluginSongPolicy.kinds.count == 16, "songs: the kind words")
    // LEAN (D94): the two fields are API 1.6's
    for (field, song) in [("halfMemory", #"{"halfMemory":true,"places":[{"instrument":[{"kind":"pad"}]}]}"#),
                          ("reach", #"{"places":[{"instrument":[{"kind":"pad"}],"reach":[36,84]}]}"#)] {
        let a: [String: Any] = ["name": "x", "song": (try? JSONSerialization.jsonObject(with: Data(song.utf8))) ?? [:]]
        expect(RigPluginSongPolicy.check("songs.make", a, minor: 5)?.code == "invalid", "songs: \(field) below API 1.6")
        expect(RigPluginSongPolicy.check("songs.make", a, minor: 6) == nil, "songs: \(field) from API 1.6")
    }

    let make = #"{"name":"Cavern","song":{"places":[{"instrument":[{"kind":"pad"}]}]}}"#
    let force = #"{"name":"Cavern","force":true,"song":{"places":[{"instrument":[{"kind":"pad"}]}]}}"#
    var s = songSession()
    var n = 0
    func go(_ method: String, _ args: String, _ now: TimeInterval) -> [RigPluginSession.Output] {
        n += 1
        return s.receive(call(n, method, args), now: now)
    }
    // every method goes to RigPluginSongs; a refused shape doesn't
    expect(passed(go("songs.make", make, 1)) == "songs.make", "songs.make goes on")
    expect(passed(go("songs.list", "{}", 1)) == "songs.list", "songs.list goes on")
    expect(passed(go("songs.read", #"{"id":"a"}"#, 1)) == "songs.read", "songs.read goes on")
    expect(passed(go("songs.remove", #"{"id":"a"}"#, 1)) == "songs.remove", "songs.remove goes on")
    expect(passed(go("instruments.find", "{}", 1)) == "instruments.find", "instruments.find goes on")
    let bad = go("songs.make", #"{"name":"x","song":{"places":[]}}"#, 5)
    expect(errCode(bad) == "invalid" && passed(bad) == nil, "songs: a bad shape stops here")

    // force: only on the user's input, no older than 2 s, once for each; from the panel or the window
    expect(errCode(go("songs.make", force, 10)) == "refused", "force without the user's input")
    s.userInput(now: 20)
    expect(passed(go("songs.make", force, 21.9)) == "songs.make", "force after a click on the panel")
    expect(errCode(go("songs.make", force, 22)) == "refused", "one click, one force")
    s.windowInput(now: 30)
    expect(passed(go("songs.make", force, 31)) == "songs.make", "force after a click in the window")
    s.userInput(now: 40)
    expect(errCode(go("songs.make", force, 42.1)) == "refused", "a click 2.1 s ago is too old")
    s.userInput(now: 50)
    expect(passed(go("songs.make", make, 50.5)) == "songs.make", "no force, no input needed")
    expect(passed(go("songs.make", force, 51)) == "songs.make", "and it used none")

    // the buckets: make + remove 2 a second, burst 4; the three that read 4, burst 16
    s = songSession()
    var ok = 0
    for i in 0..<8 where passed(go(i % 2 == 0 ? "songs.make" : "songs.remove", i % 2 == 0 ? make : #"{"id":"a"}"#, 5)) != nil {
        ok += 1
    }
    expect(ok == 4, "songs.make and .remove: burst 4 (\(ok))")
    expect(errCode(go("songs.make", make, 5)) == "rate-limited", "then rate-limited")
    expect(passed(go("songs.make", make, 5.6)) != nil, "and again half a second later")
    ok = 0
    for _ in 0..<20 where passed(go("instruments.find", "{}", 6)) != nil { ok += 1 }
    expect(ok == 16, "the reading calls: burst 16 (\(ok))")

    // without the permission, and after stop
    s = songSession(["notify": true])
    for m in RigPluginSongPolicy.methods { expect(errCode(go(m, "{}", 1)) == "no-permission", "\(m) without songs") }
    expect(RigPluginManifest.permissionsByKind[.importer]?.contains("songs") == false, "importers: no songs")
    expect(RigPluginError.code("edited") == "edited", "the code `edited` reaches the plugin")
}
