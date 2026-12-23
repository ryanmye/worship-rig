// PANELS (Rig 2.2, PANEL.md): RigPluginPanel.swift's item rules (panel-vectors.json, shared with
// test/unit/plugins/panel.test.mjs), the session's routing and §12 buckets for panel.set / panel.update /
// settings.set, panel.input / panel.shown, settings.set's checks and the tab's state. Compiled with the plugin unit
// tests by tools/plugins/swift-unit.sh.
import Foundation

private func panelManifest(_ kind: String = "integration", api: String = "1.1", panel: Bool = true,
                           settings: [[String: Any]] = [], net: [[String: Any]]? = nil) -> RigPluginManifest {
    var perms: [String: Any] = panel ? ["panel": true] : [:]
    if let net { perms["net"] = net }
    var o: [String: Any] = ["api": api, "id": "org.example.t", "name": "T", "version": "1.0.0", "kind": kind,
                            "minRig": "2.0.0", "entry": "main.js", "author": "a", "license": "MIT",
                            "permissions": perms]
    if panel { o["panel"] = ["title": "Ambient"] }
    if !settings.isEmpty { o["settings"] = settings }
    if kind == "importer" { o["importer"] = ["outputs": ["samples"]]; perms["write"] = ["samples"] }
    if kind == "importer" { o["permissions"] = perms }
    if kind == "integration" { o["integration"] = [String: Any]() }
    let r = RigPluginManifest.parse(try! JSONSerialization.data(withJSONObject: o), rigVersion: "2.2.0")
    if case .success(let m) = r { return m }
    fatalError("panel test manifest: \(r)")
}

private func panelSession(_ m: RigPluginManifest, limits: RigPluginLimits = RigPluginLimits()) -> RigPluginSession {
    let s = RigPluginSession(manifest: m, limits: limits, rigVersion: "2.2.0",
                             extraMethods: Set(["panel.set", "panel.update", "settings.set"]))
    _ = s.receive(up, now: 0)
    let o = s.receive(msg(#"{"v":1,"t":"hello","api":"\#(m.api)","id":"org.example.t","version":"1.0.0"}"#), now: 0)
    expect(sends(o).first?["t"] as? String == "welcome", "panel: welcome")
    return s
}

private func callMsg(_ id: Int, _ method: String, _ args: Any) -> [String: Any] {
    let d = try! JSONSerialization.data(withJSONObject: ["v": 1, "t": "call", "id": id, "method": method, "args": args])
    return msg(String(decoding: d, as: UTF8.self))
}

private func hostCalled(_ out: [RigPluginSession.Output]) -> String? {
    for o in out { if case .hostCall(_, let method, _) = o { return method } }
    return nil
}

/// `want` ⊆ `got` (JSON values compared as NSObjects).
private func has(_ got: [String: Any], _ want: [String: Any]) -> Bool {
    want.allSatisfy { k, v in (got[k] as? NSObject)?.isEqual(v) == true }
}

func testPanelVectors(_ path: String) {
    guard let data = FileManager.default.contents(atPath: path),
          let doc = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
        return failures.append("cannot read \(path)")
    }
    for c in doc["cases"] as? [[String: Any]] ?? [] {
        let name = "panel vector \(c["name"] as? String ?? "?")"
        let r = RigPluginPanelModel.check(c["items"])
        switch (r, c["expect"]) {
        case (.success(let items), let w as String) where w == "ok":
            passed += 1
            for (i, want) in (c["clean"] as? [[String: Any]] ?? []).enumerated() {
                let flat = RigPluginPanelModel.flat(items)
                let got = (want["id"] as? String).flatMap { id in flat.first { $0["id"] as? String == id } } ?? items[i]
                expect(has(got, want), "\(name): cleaned \(got), wanted \(want)")
            }
        case (.failure(let e), let w as [String: Any]):
            expect(e.code == w["code"] as? String, "\(name): \(e.code) (\(e.message)), wanted \(w)")
        default:
            failures.append("\(name): \(r), wanted \(String(describing: c["expect"]))")
        }
    }
    let base = doc["updateBase"] as? [Any] ?? []
    for c in doc["updates"] as? [[String: Any]] ?? [] {
        let name = "panel update \(c["name"] as? String ?? "?")"
        var m = RigPluginPanelModel()
        _ = m.set(["items": base])
        let before = m.items.map { NSArray(array: $0) }
        let r = m.update(["id": c["id"] ?? NSNull(), "props": c["props"] ?? NSNull()])
        switch (r, c["expect"]) {
        case (.success(let item), let w as String) where w == "ok":
            expect(has(item, c["clean"] as? [String: Any] ?? [:]), "\(name): \(item)")
        case (.failure(let e), let w as [String: Any]):
            expect(e.code == w["code"] as? String, "\(name): \(e.code)")
            expect(m.items.map { NSArray(array: $0) } == before, "\(name): a refused update changes nothing")
        default:
            failures.append("\(name): \(r)")
        }
    }
    for c in doc["inputs"] as? [[String: Any]] ?? [] {
        let name = "panel input \(c["name"] as? String ?? "?")"
        var m = RigPluginPanelModel()
        _ = m.set(["items": base])
        let got = m.input(c["id"] as? String ?? "", c["value"])
        if let want = c["expect"] as? [String: Any] {
            expect(got.map { NSDictionary(dictionary: $0) } == NSDictionary(dictionary: want), "\(name): \(String(describing: got))")
        } else {
            expect(got == nil, "\(name): accepted \(String(describing: got))")
        }
    }
}

func testPanelManifest() {
    let m = panelManifest()
    expect(m.panelTitle == "Ambient", "panel: title")
    expect(panelManifest(panel: false).panelTitle == nil, "panel: none without the block")
    expect(panelManifest("importer").panelTitle == "Ambient", "panel: an importer may have one")
    expect(RigPluginAPI.version == "1.6", "panel: this host speaks API 1.6")
}

func testPanelSession() {
    // permission: a plugin without `panel` gets no-permission for all three
    let none = panelSession(panelManifest(panel: false))
    for (i, method) in ["panel.set", "panel.update", "settings.set"].enumerated() {
        let o = none.receive(callMsg(i + 1, method, ["items": []]), now: 1)
        expect(errCode(o) == "no-permission", "panel: \(method) without the permission: \(String(describing: errCode(o)))")
    }

    // a good panel.set reaches the handler; the session keeps the cleaned items
    let s = panelSession(panelManifest())
    let items: [Any] = [["type": "toggle", "id": "rain", "label": "Rain\u{202e}", "value": false],
                        ["type": "status", "id": "st", "text": "Ready"]]
    var o = s.receive(callMsg(1, "panel.set", ["items": items]), now: 1)
    expect(hostCalled(o) == "panel.set", "panel: set goes to the handler")
    expect(s.panel.items?.first?["label"] as? String == "Rain", "panel: kept cleaned")
    s.answered(1)
    // a refused panel.set changes nothing and never reaches the handler
    o = s.receive(callMsg(2, "panel.set", ["items": [["type": "video"]]]), now: 1)
    expect(errCode(o) == "invalid" && hostCalled(o) == nil, "panel: bad set refused")
    expect(s.panel.items?.count == 2, "panel: the old panel stays")
    o = s.receive(callMsg(3, "panel.update", ["id": "rain", "props": ["value": true]]), now: 1)
    expect(hostCalled(o) == "panel.update", "panel: update goes to the handler")
    s.answered(3)
    expect(s.panel.items?.first?["value"] as? Bool == true, "panel: updated")
    o = s.receive(callMsg(4, "panel.update", ["id": "nope", "props": ["value": true]]), now: 1)
    expect(errCode(o) == "invalid", "panel: unknown id")

    // input from the page: only what the item takes; then panel.input
    let ev = s.panelInput("rain", false, now: 2)
    expect(ev?["name"] as? String == "panel.input"
           && NSDictionary(dictionary: ev?["data"] as? [String: Any] ?? [:]) == ["id": "rain", "value": false],
           "panel: input event \(String(describing: ev))")
    expect(s.panelInput("rain", "yes", now: 2) == nil, "panel: a value the toggle can't have")
    expect(s.panelInput("st", nil, now: 2) == nil, "panel: status takes no input")
    expect((s.panelShown(true)?["data"] as? [String: Any])?["shown"] as? Bool == true, "panel: shown event")
    expect(panelSession(panelManifest(panel: false)).panelShown(true) == nil, "panel: no shown without a panel")

    // §12: panel.set 2/s burst 4 (5 at once: the 5th is rate-limited); panel.update 20/s burst 40
    let r = panelSession(panelManifest())
    var limited = 0
    for i in 0..<5 {
        let x = r.receive(callMsg(100 + i, "panel.set", ["items": []]), now: 5)
        if errCode(x) == "rate-limited" { limited += 1 } else { r.answered(100 + i) }
    }
    expect(limited == 1, "panel: panel.set burst 4: \(limited) limited")
    expect(errCode(r.receive(callMsg(110, "panel.set", ["items": []]), now: 5.6)) == nil, "panel: refills at 2/s")
    r.answered(110)
    limited = 0
    _ = r.receive(callMsg(199, "panel.set", ["items": [["type": "status", "id": "st", "text": "x"]]]), now: 20)
    r.answered(199)
    for i in 0..<41 {
        let x = r.receive(callMsg(200 + i, "panel.update", ["id": "st", "props": ["text": "\(i)"]]), now: 20)
        if errCode(x) == "rate-limited" { limited += 1 } else { r.answered(200 + i) }
    }
    expect(limited == 1, "panel: panel.update burst 40: \(limited) limited")
    // input from the page: 30 a second
    var taken = 0
    _ = r.receive(callMsg(300, "panel.set", ["items": [["type": "button", "id": "b", "label": "B"]]]), now: 30)
    r.answered(300)
    for _ in 0..<40 where r.panelInput("b", nil, now: 31) != nil { taken += 1 }
    expect(taken == 30, "panel: input 30 a second: \(taken)")
    // a 1.0 manifest can't have a panel at all (the parser refuses it)
    let o10: [String: Any] = ["api": "1.0", "id": "org.example.t", "name": "T", "version": "1.0.0",
                              "kind": "integration", "minRig": "2.0.0", "entry": "main.js", "author": "a",
                              "license": "MIT", "permissions": ["panel": true], "panel": ["title": "X"],
                              "integration": [String: Any]()]
    if case .failure(let e) = RigPluginManifest.parse(try! JSONSerialization.data(withJSONObject: o10),
                                                       rigVersion: "2.2.0") {
        expect(e.field == "permissions.panel" && e.message.contains("API 1.1"), "panel: 1.0 refused: \(e)")
    } else { failures.append("panel: a 1.0 manifest with a panel was accepted") }
}

func testPanelSettings() {
    let fields: [[String: Any]] = [
        ["key": "mood", "type": "choice", "label": "Mood", "choices": [["value": "rain", "label": "Rain"],
                                                                     ["value": "night", "label": "Night"]],
         "default": "rain"],
        ["key": "level", "type": "number", "label": "Level", "min": 0, "max": 1, "default": 0.5],
        ["key": "on", "type": "bool", "label": "On", "default": true],
        ["key": "note", "type": "text", "label": "Note"],
        ["key": "host", "type": "lan-host", "label": "Host"],
        ["key": "addr", "type": "text", "label": "Address"],
        ["key": "token", "type": "secret", "label": "Token"],
        ["key": "need", "type": "text", "label": "Need", "required": true],
    ]
    let m = panelManifest(settings: fields, net: [["proto": "ws", "host": "$setting:addr", "port": 5280,
                                                    "scope": "lan"]])
    func check(_ v: [String: Any]) -> Result<(set: [String: Any], unset: [String]), RigPanelError> {
        RigPluginPanelModel.checkSettings(["values": v], m)
    }
    if case .success(let r) = check(["mood": "night", "level": 0.2, "on": false, "note": NSNull()]) {
        expect(r.set.count == 3 && r.unset == ["note"], "settings.set: ok \(r)")
    } else { failures.append("settings.set: good values refused") }
    for (what, v, word) in [("unknown key", ["zz": 1] as [String: Any], "not a setting"),
                            ("bad choice", ["mood": "sun"], "doesn't fit"),
                            ("over max", ["level": 2], "doesn't fit"),
                            ("wrong type", ["on": "yes"], "doesn't fit"),
                            ("lan-host", ["host": "10.0.0.2"], "network grant"),
                            ("net setting", ["addr": "evil.example"], "network grant"),
                            ("secret", ["token": "x"], "secret"),
                            ("clear required", ["need": NSNull()], "required"),
                            ("empty", [:], "1 to 32")] {
        if case .failure(let e) = check(v) {
            expect(e.code == "invalid" && e.message.contains(word), "settings.set \(what): \(e.message)")
        } else { failures.append("settings.set \(what): accepted") }
    }
    // all or nothing: one bad key refuses the call, and the session never hands it on
    let s = panelSession(m)
    let o = s.receive(callMsg(1, "settings.set", ["values": ["mood": "night", "host": "10.0.0.9"]]), now: 1)
    expect(errCode(o) == "invalid" && hostCalled(o) == nil, "settings.set: refused whole")
    let ok = s.receive(callMsg(2, "settings.set", ["values": ["mood": "night"]]), now: 1)
    expect(hostCalled(ok) == "settings.set", "settings.set: a good one goes to the handler")
    s.answered(2)
    // 4 a second, burst 8
    var limited = 0
    for i in 0..<9 {
        let x = s.receive(callMsg(10 + i, "settings.set", ["values": ["on": true]]), now: 10)
        if errCode(x) == "rate-limited" { limited += 1 } else { s.answered(10 + i) }
    }
    expect(limited == 1, "settings.set: burst 8: \(limited) limited")
}

/// PLUGCARD (2.6, D81): which items the menu-bar popover's card has, which plugins it lists, and `mini`'s API.
func testPanelCard() {
    typealias Items = [[String: Any]]
    func ids(_ x: Items) -> [String] { RigPluginCard.pick(x).map { $0["id"] as? String ?? "?" } }
    let choice: (String) -> [String: Any] = { ["type": "choice", "id": $0, "options": [], "value": NSNull()] }
    let slider: (String) -> [String: Any] = { ["type": "slider", "id": $0, "label": "S"] }
    // Ambient 1.0 and 1.1: status, a primary button, texts, the mood, more choices, sliders, rows
    let ambient: Items = [["type": "status", "id": "status", "text": "x"],
                          ["type": "button", "id": "toggle", "label": "Stop", "style": "primary"],
                          ["type": "text", "id": "chord", "text": "Bm"], choice("mood"), choice("key"),
                          slider("mix-pad"), slider("mix-bells"),
                          ["type": "row", "items": [["type": "button", "id": "mutate", "label": "Mutate"]]]]
    expect(ids(ambient) == ["status", "toggle", "mood", "mix-pad"], "card: a released plugin's panel: \(ids(ambient))")
    let late: Items = [["type": "row", "items": [["type": "toggle", "id": "t", "label": "T"]]],
                       ["type": "button", "id": "p", "label": "P", "style": "primary"]]
    expect(ids(late) == ["p"], "card: the primary button before an earlier one")
    expect(ids([late[0]]) == ["t"], "card: else the first button or toggle, in a row too")
    var marked = ambient
    marked[2]["mini"] = true
    marked[6]["mini"] = true
    expect(ids(marked) == ["chord", "mix-bells"], "card: the marked ones and no others: \(ids(marked))")
    expect(ids([]).isEmpty, "card: an empty panel")

    // what plays: the one that started last first
    var c = RigPluginCards()
    func now() -> String { c.list.map { "\($0.id):\($0.play.rawValue)" }.joined(separator: " ") }
    c.heard("a", on: true, why: nil)
    c.heard("b", on: true, why: nil)
    c.heard("a", on: true, why: nil) // another sound of a plugin that plays already
    expect(now() == "b:playing a:playing", "card: \(now())")
    expect(c.shown.isEmpty, "card: a closed popover gets nothing")
    c.popover(true)
    expect(c.shown.count == 2 && c.opens == 1, "card: open")
    // the player's note: its notes stop, then the plugin stops its rain itself; still paused by the player
    c.heard("b", on: true, why: "player")
    expect(now().hasPrefix("b:playing"), "card: its rain goes on: \(now())")
    c.heard("b", on: false, why: nil)
    expect(now() == "b:paused a:playing", "card: paused: \(now())")
    c.heard("b", on: true, why: nil)
    expect(now() == "b:playing a:playing", "card: back, in its place: \(now())")
    // PANIC, a paused one too; an open popover keeps the cards, with Start
    c.heard("b", on: false, why: "player")
    c.heard("b", on: false, why: "panic")
    c.heard("a", on: false, why: nil)
    expect(now() == "b:stopped a:stopped", "card: stopped, kept while open: \(now())")
    c.heard("a", on: true, why: nil)
    expect(now() == "a:playing b:stopped", "card: started again, last: \(now())")
    c.popover(false)
    expect(now() == "a:playing", "card: closed, the stopped one goes: \(now())")
    c.heard("a", on: false, why: "ended")
    expect(now() == "", "card: nothing is kept: \(now())")
    for x in ["a", "b", "d", "e"] { c.heard(x, on: true, why: nil) }
    c.popover(true)
    expect(c.shown.map(\.id) == ["e", "d", "b"], "card: at most three")

    // the mark is API 1.5's
    let mini: [String: Any] = ["items": [["type": "row", "items": [["type": "button", "id": "b", "label": "B",
                                                                    "mini": true]]]]]
    for (api, code) in [("1.4", "invalid"), ("1.5", nil)] as [(String, String?)] {
        let s = panelSession(panelManifest(api: api))
        expect(errCode(s.receive(callMsg(1, "panel.set", mini), now: 1)) == code, "card: mini from API \(api)")
        s.answered(1)
        _ = s.receive(callMsg(2, "panel.set", ["items": [["type": "button", "id": "b", "label": "B"]]]), now: 1)
        s.answered(2)
        expect(errCode(s.receive(callMsg(3, "panel.update", ["id": "b", "props": ["mini": true]]), now: 1)) == code,
               "card: mini by an update from API \(api)")
    }
    // LEAN (D95): so are 25 to 48 options API 1.6's, also in an update
    let long = (0..<48).map { ["value": "v\($0)", "label": "Mood \($0)"] }
    for (api, code) in [("1.5", "invalid"), ("1.6", nil)] as [(String, String?)] {
        let s = panelSession(panelManifest(api: api))
        let choice: [String: Any] = ["type": "choice", "id": "m", "options": long, "value": "v47"]
        expect(errCode(s.receive(callMsg(1, "panel.set", ["items": [choice]]), now: 1)) == code, "48 options from API \(api)")
        s.answered(1)
        let few: [String: Any] = ["type": "choice", "id": "m", "options": Array(long.prefix(24)), "value": "v1"]
        expect(errCode(s.receive(callMsg(2, "panel.set", ["items": [few]]), now: 1)) == nil, "24 from API \(api)")
        s.answered(2)
        expect(errCode(s.receive(callMsg(3, "panel.update", ["id": "m", "props": ["options": long]]), now: 1)) == code,
               "48 options by an update from API \(api)")
    }
}

/// PHONECARD (D92): the card on the phones: what they get and when, what a phone's press may do and what it never counts as.
func testPhoneCards() {
    var c = RigPhoneCards()
    func now() -> String { c.list.map { "\($0.id):\($0.play.rawValue)\($0.open ? "+" : "")" }.joined(separator: " ") }
    c.setAble(["amb", "bed"])
    expect(now() == "" && c.can == ["amb", "bed"], "phone: nothing while nothing plays; asked, what could")
    c.setOpen(["amb"])
    expect(now() == "amb:stopped+", "phone: opened to start it: \(now())")
    c.heard("bed", on: true, why: nil)
    c.heard("amb", on: true, why: nil)
    expect(now() == "amb:playing+ bed:playing" && c.can == ["amb", "bed"], "phone: both play: \(now())")
    c.heard("amb", on: false, why: "player")
    expect(now() == "amb:paused+ bed:playing", "phone: paused by the player: \(now())")
    c.heard("amb", on: false, why: "panic")
    c.setOpen([])
    expect(now() == "bed:playing" && c.can == ["bed", "amb"], "phone: stopped and closed, it goes: \(now())")
    c.heard("bed", on: false, why: nil)
    expect(now() == "", "phone: and nothing again")
    c.setOpen(["amb", "old"])
    c.setAble(["bed"])
    expect(now() == "" && c.gone == ["amb", "old"], "phone: open there and disabled here: \(c.gone)")
    c.saw(7)
    c.saw(5)
    expect(c.ack == 7, "phone: the last message seen")

    // a phone's press: an item of the card, while the button is still what the phone showed
    let perms: [String: Any] = ["panel": true, "window": true, "sounds": true, "songs": true, "play": true]
    let o: [String: Any] = ["api": "1.6", "id": "org.example.t", "name": "T", "version": "1.0.0", "kind": "integration",
                            "minRig": "2.0.0", "entry": "main.js", "author": "a", "license": "MIT", "permissions": perms,
                            "panel": ["title": "T"], "window": ["entry": "w.html", "title": "T", "width": 400, "height": 300],
                            "integration": [String: Any](),
                            "soundPack": ["name": "T sounds", "version": "1.0.0", "files": String(repeating: "a", count: 64), "bytes": 1]]
    let r = RigPluginManifest.parse(try! JSONSerialization.data(withJSONObject: o), rigVersion: "2.6.0")
    guard case .success(let m) = r else { return failures.append("phone: the manifest: \(r)") }
    let gated: [(String, Any)] = [
        ("window.open", [String: Any]()), ("sounds.import", [String: Any]()), ("surround.set", ["mode": "headphones"]),
        ("soundPack.get", [String: Any]()),
        ("songs.make", ["name": "C", "force": true, "song": ["places": [["instrument": [["kind": "pad"]]]]]]),
    ]
    func run() -> RigPluginSession {
        let s = RigPluginSession(manifest: m, limits: RigPluginLimits(), rigVersion: "2.6.0",
                                 extraMethods: Set(gated.map(\.0) + ["panel.set"]))
        _ = s.receive(up, now: 0)
        _ = s.receive(msg(#"{"v":1,"t":"hello","api":"1.6","id":"org.example.t","version":"1.0.0"}"#), now: 0)
        let items: [[String: Any]] = [
            ["type": "status", "id": "s", "text": "x"],
            ["type": "button", "id": "go", "label": "Stop", "style": "primary", "pressed": true],
            ["type": "slider", "id": "pad", "label": "Pad", "min": 0, "max": 1, "value": 0.5],
            ["type": "slider", "id": "other", "label": "O", "min": 0, "max": 1, "value": 0.5]]
        _ = s.receive(callMsg(1, "panel.set", ["items": items]), now: 0.1)
        s.answered(1)
        return s
    }
    let s = run()
    expect(s.phoneInput("go", nil, seen: true, now: 1) != nil, "phone: Stop, while it is a Stop")
    expect(s.phoneInput("go", nil, seen: false, now: 1) == nil, "phone: a Start pressed late is no Stop")
    expect(s.phoneInput("go", nil, seen: nil, now: 1) != nil, "phone: one that says nothing")
    expect((s.phoneInput("pad", 2, seen: nil, now: 1)?["data"] as? [String: Any])?["value"] as? Double == 1,
           "phone: a slider, clamped")
    expect(s.phoneInput("other", 0.1, seen: nil, now: 1) == nil, "phone: an item that isn't on the card")
    expect(s.phoneInput("s", nil, seen: nil, now: 1) == nil, "phone: words take no press")
    expect(!RigPhoneCards.same(["type": "button", "label": "Stop"], "Start")
        && RigPhoneCards.same(["type": "button", "label": "Stop"], "Stop"), "phone: without `pressed`, by its label")

    // …and it is never the user's input at the Mac
    for (i, (method, args)) in gated.enumerated() {
        let t = run()
        expect(t.phoneInput("go", nil, seen: true, now: 5) != nil, "phone: pressed before \(method)")
        expect(errCode(t.receive(callMsg(10 + i, method, args), now: 5.1)) == "refused",
               "phone: a phone's press doesn't let \(method) through")
        t.answered(10 + i)
        t.userInput(now: 6)
        expect(hostCalled(t.receive(callMsg(20 + i, method, args), now: 6.1)) == method,
               "phone: a press at the Mac does: \(method)")
    }
}

func testPanelTab() {
    let i = RigPluginPanelTab.info
    expect(i(.running, .integration, nil, false, [], true) == .init(state: "running", canStart: false, why: ""),
           "tab: running")
    expect(i(nil, .integration, nil, false, [], true).canStart, "tab: stopped can start")
    expect(i(.failed, .integration, nil, false, [], true).canStart, "tab: failed can start")
    expect(!i(.suspended, .integration, nil, false, [], true).canStart, "tab: suspended can't")
    expect(!i(.stopped, .integration, nil, true, [], true).canStart, "tab: paused can't")
    expect(i(.stopped, .importer, nil, true, [], true).canStart, "tab: pause all leaves importers")
    expect(!i(.stopped, .integration, nil, false, ["Host"], true).canStart, "tab: settings missing")
    expect(!i(.stopped, .integration, "withdrawn", false, [], true).canStart, "tab: blocked")
    expect(i(.restarting, .integration, nil, false, [], true).state == "starting", "tab: restarting")
}
