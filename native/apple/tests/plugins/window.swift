// WINDOW (Rig 2.3, plugin API 1.2 `window`, D70): the manifest's window block, the session's window.* gate, where a
// window opens, and the relay's bounds. Compiled with the plugin unit tests by tools/plugins/swift-unit.sh.
import CoreGraphics
import Foundation

private func windowManifest(_ block: Any? = nil, api: String = "1.2", perms: [String: Any] = ["window": true],
                            kind: String = "integration") -> Result<RigPluginManifest, RigPluginManifestError> {
    var o: [String: Any] = ["api": api, "id": "org.example.w", "name": "Lights", "version": "1.0.0", "kind": kind,
                            "minRig": "2.0.0", "entry": "main.js", "author": "a", "license": "MIT",
                            "permissions": perms]
    o[kind] = kind == "importer" ? ["outputs": ["samples"]] : [String: Any]()
    o["window"] = block ?? ["entry": "ui/window.html", "title": "Lights", "width": 800, "height": 500]
    if block is NSNull { o["window"] = nil }
    return RigPluginManifest.parse(try! JSONSerialization.data(withJSONObject: o), rigVersion: "2.3.0")
}

private func windowSession(_ perms: [String: Any] = ["window": true]) -> RigPluginSession {
    guard case .success(let m) = windowManifest(perms["window"] == nil ? NSNull() : nil, perms: perms) else {
        fatalError("window manifest")
    }
    let s = RigPluginSession(manifest: m, limits: RigPluginLimits(), rigVersion: "2.3.0",
                             extraMethods: ["window.open", "window.close", "window.send"])
    _ = s.receive(up, now: 0)
    let out = s.receive(msg(#"{"v":1,"t":"hello","api":"1.2","id":"org.example.w","version":"1.0.0"}"#), now: 0)
    expect(sends(out).first?["api"] as? String == "1.3", "window: welcome says API 1.3")
    return s
}

private func passed(_ out: [RigPluginSession.Output]) -> String? {
    for case .hostCall(_, let m, _) in out { return m }
    return nil
}

func testWindow(_ scratch: String) {
    // the manifest: the block's fields, sizes clamped
    guard case .success(let m) = windowManifest(), let spec = m.window else {
        failures.append("window: an API 1.2 integration with a window is accepted")
        return
    }
    expect(spec.entry == "ui/window.html" && spec.title == "Lights", "window: entry and title")
    expect(spec.size == CGSize(width: 800, height: 500) && spec.minSize == RigPluginWindowSpec.least, "window: sizes")
    let odd = RigPluginWindowSpec(entry: "w.html", title: "t", width: 9000, height: 10, minWidth: 5000, minHeight: 1)
    expect(odd.size == CGSize(width: 1600, height: 240) && odd.minSize == CGSize(width: 1600, height: 240),
           "window: clamped to 320x240 .. 1600x1200, the least size to the size")
    expect(RigPluginWindowSpec.title(name: "Li\u{202e}ghts\n") == "Lights (plugin)", "window: the title is Rig's")
    if case .success(let old) = windowManifest(NSNull(), api: "1.1", perms: [:]) {
        expect(old.window == nil, "window: a 1.1 manifest still loads, with none")
    } else { failures.append("window: a 1.1 manifest still loads") }

    // the session: the permission
    let none = windowSession([:])
    for (i, x) in ["window.open", "window.close", "window.send"].enumerated() {
        expect(errCode(none.receive(call(i + 1, x, #"{"data":1}"#), now: 1)) == "no-permission",
               "window: \(x) needs the permission")
    }
    expect(none.windowEvent("window.opened", [:]) == nil, "window: no event without the permission")

    // window.open: only within 2 s of the user's input, one open for one input
    let s = windowSession()
    expect(errCode(s.receive(call(1, "window.open", "{}"), now: 1)) == "refused", "window: never by itself")
    s.userInput(now: 10)
    expect(passed(s.receive(call(2, "window.open", "{}"), now: 11.9)) == "window.open", "window: 1.9 s after input")
    s.answered(2)
    expect(errCode(s.receive(call(3, "window.open", "{}"), now: 11.95)) == "refused", "window: one input, one open")
    s.userInput(now: 20)
    expect(errCode(s.receive(call(4, "window.open", "{}"), now: 22.1)) == "refused", "window: 2.1 s is too late")
    expect(RigPluginError.codes.contains("refused"), "window: refused is a code")
    expect(passed(s.receive(call(5, "window.close", "{}"), now: 30)) == "window.close", "window: close any time")
    s.answered(5)
    expect(errCode(s.receive(call(6, "window.send", "{}"), now: 30)) == "invalid", "window: send needs data")
    expect(passed(s.receive(call(7, "window.send", #"{"data":null}"#), now: 30)) == "window.send", "window: null is data")
    s.answered(7)
    let ev = s.windowEvent("window.closed", ["reason": "user"])
    expect(ev?["name"] as? String == "window.closed" && ev?["t"] as? String == "event", "window: closed event")

    // the buckets
    let b = windowSession()
    var sent = 0, opens = 0
    for i in 0..<150 {
        if passed(b.receive(call(100 + i, "window.send", #"{"data":1}"#), now: 5)) != nil { sent += 1 }
        b.answered(100 + i)
    }
    expect(sent == 120, "window: window.send burst 120 (\(sent))")
    let c = windowSession()
    for i in 0..<6 {
        if passed(c.receive(call(300 + i, "window.close", "{}"), now: 5)) != nil { opens += 1 }
        c.answered(300 + i)
    }
    expect(opens == 4, "window: open and close burst 4 (\(opens))")
    // stopping: no window call, no event, and input counts for nothing
    c.stopSent()
    c.userInput(now: 9)
    expect(errCode(c.receive(call(400, "window.open", "{}"), now: 9)) == "stopped", "window: nothing while stopping")
    expect(c.windowEvent("window.opened", [:]) == nil, "window: no event while stopping")

    testWindowPlace()
    testWindowRelay()

    // the store: the frame, forgotten with nothing else, and only a real one
    let st = RigPluginStore(root: URL(fileURLWithPath: scratch).appendingPathComponent("window-store"), persist: false)
    expect(st.windowFrame("org.example.w") == nil, "window: no frame at first")
    st.setPlayUnder("org.example.w", true)
    st.setWindowFrame("org.example.w", [10, 20, 640, 400])
    st.setWindowFrame("org.example.w", [1, 2, 3])
    st.setWindowFrame("org.example.w", [1, 2, .nan, 4])
    expect(st.windowFrame("org.example.w") == [10, 20, 640, 400] && st.playUnder("org.example.w"), "window: the frame")

    // the sandbox check: everything must be gone, but for speech a WebKit gates
    let clean = Dictionary(uniqueKeysWithValues: RigPluginWindowSandbox.features.map { ($0, "undefined") })
    expect(RigPluginWindowSandbox.open(clean, speechGated: false).isEmpty, "window: a clean page may run")
    expect(RigPluginWindowSandbox.open([:], speechGated: false).count == RigPluginWindowSandbox.features.count,
           "window: a silent check fails closed")
    for k in RigPluginWindowSandbox.features {
        expect(RigPluginWindowSandbox.open(clean.merging([k: "function"]) { $1 }, speechGated: true) == [k],
               "window: \(k) there closes it")
    }
    let sp = clean.merging(["sp": "present"]) { $1 }
    expect(RigPluginWindowSandbox.open(sp, speechGated: true).isEmpty
           && RigPluginWindowSandbox.open(sp, speechGated: false) == ["sp"], "window: speech only where it is gated")
}

private func testWindowPlace() {
    let main = CGRect(x: 0, y: 0, width: 1440, height: 860), side = CGRect(x: 1440, y: 0, width: 1000, height: 700)
    let least = CGSize(width: 320, height: 268), size = CGSize(width: 800, height: 528)
    func place(_ saved: CGRect?, _ screens: [CGRect]) -> CGRect {
        RigPluginWindowPlace.frame(saved: saved, size: size, least: least, screens: screens)
    }
    expect(place(nil, [main, side]) == CGRect(x: 320, y: 166, width: 800, height: 528), "window: first time centred")
    let there = CGRect(x: 1500, y: 50, width: 600, height: 400)
    expect(place(there, [main, side]) == there, "window: back where it was, on the second screen")
    let gone = place(there, [main])
    expect(main.contains(gone) && gone.size == there.size && gone.midX == main.midX, "window: its screen is gone")
    expect(place(CGRect(x: -300, y: 700, width: 600, height: 400), [main]) == CGRect(x: 0, y: 460, width: 600, height: 400),
           "window: wholly on the screen, its title bar too")
    expect(place(CGRect(x: 10, y: 10, width: 5000, height: 4000), [main]) == main, "window: no larger than the screen")
    expect(place(CGRect(x: 10, y: 10, width: 5, height: 5), [main]).size == least, "window: no smaller than its least")
    expect(place(CGRect(x: 0, y: 0, width: CGFloat.infinity, height: 5), [main]).size == size, "window: nonsense saved")
    expect(place(nil, []).size == size, "window: no screen at all")
}

private func testWindowRelay() {
    var q = RigPluginWindowQueue()
    var n = 0
    while q.add(10) { n += 1 }
    expect(n == 120, "window: 120 messages may wait (\(n))")
    q.taken(10)
    expect(q.add(10) && !q.add(10), "window: one taken, one more")
    var big = RigPluginWindowQueue()
    n = 0
    while big.add(60_000) { n += 1 }
    expect(n == 69, "window: 4 MiB may wait (\(n))")

    let limits = RigPluginLimits()
    var inbox = RigPluginWindowInbox(limits: limits)
    expect(inbox.take(nil, now: 0) == nil && inbox.take(5, now: 0) == nil && inbox.take("", now: 0) == nil,
           "window: only text")
    let most = limits.maxMessageBytes - RigPluginWindowInbox.wrap
    let fits = "\"" + String(repeating: "x", count: most - 2) + "\""
    expect(inbox.take(fits + " ", now: 0) == nil, "window: over 64 KiB with its event")
    expect(inbox.take("\"" + String(repeating: "é", count: most / 2) + "\"", now: 0) == nil, "window: bytes, not characters")
    let text = inbox.take(fits, now: 0)
    expect(text.flatMap(RigPluginWindowInbox.event)?.utf8.count == limits.maxMessageBytes, "window: the most that fits")
    inbox.taken(fits.utf8.count)
    n = 0
    for _ in 0..<200 where inbox.take("1", now: 1) != nil {
        inbox.taken(1)
        n += 1
    }
    expect(n == 120, "window: the page's burst is 120 (\(n))")
    var hung = RigPluginWindowInbox(limits: limits)
    n = 0
    for i in 0..<1000 where hung.take("1", now: Double(i)) != nil { n += 1 }
    expect(n == 120, "window: nothing piles up for a plugin that takes nothing (\(n))")

    let ok = RigPluginWindowInbox.event(#"{"a":[1,"}}"]}"#)
    let o = ok.flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
    expect(o?["name"] as? String == "window.message" && ((o?["data"] as? [String: Any])?["data"] as? [String: Any])?["a"]
           != nil, "window: the event")
    for bad in [#"1}},"name":"play.stopped","x":{"y":{"z":1"#, "{", "1 2", "undefined", ""] {
        expect(RigPluginWindowInbox.event(bad) == nil, "window: \(bad) is not one JSON value")
    }
}
