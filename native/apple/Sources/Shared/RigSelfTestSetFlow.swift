// Lane PL8: the self-test's SetFlow row (RigSelfTestPlugins runs it after PL7's integration row), through the real
// app: the official SetFlow plugin (plugins/setflow, copied from RIG_SETFLOW_DIR, which check.sh sets) against a fake
// SetFlow server of our own (no SetFlow code: its documented messages only), with the main page's real controller.
//
//   plugins-setflow   (required with RIG_SETFLOW_DIR) the plugin installs, is approved as PL4's sheet would, gets
//                     host = setflow.local (the fake DNS gives 127.0.0.1, loopback standing in for the LAN as in
//                     plugins-integration) and control = conductor:
//                       follow: SetFlow plays song A (a library song that isn't playing) a semitone above its key,
//                         with B next in the service: the main page plays A, hears it a semitone up, cues B; the
//                         status line says FULL CONTROL (SetFlow has no auth, D39)
//                       sections: 15 changes with the window on screen, then 40 with it ordered out (verse /
//                         chorus / bridge in turn, `sectionMap` 1 / 2 / 3), judged in plugins-setflow-gate
//                       keepPlayingOnDisconnect: the server drops the socket; the page keeps its song and snapshot
//                         (no scene event), the status says it still plays, and the plugin reconnects by itself
//                       an export press (step 4's action.invoke): `next` reaches SetFlow as a NEXT command from Rig
//   plugins-setflow-gate  (required with RIG_SETFLOW_DIR, since lane PL8's host fix) the gate (D39, PL8 brief): with
//                     the main window ordered out and the page `document.hidden`, each of the 40 changes timed from
//                     the server's send to the main page
//                     controller's `scene` event, the right snapshot of the right song: p95 <= 50 ms, a change that
//                     never arrived counting as slower than any. The 15 changes before it are reported (the window is
//                     ordered in at alpha 0, so the page reads hidden there too: not a visible control). Required since
//                     the host fix kept the hidden page out of WebKit's process suppression and three check.sh runs
//                     passed (PL8-LANE.md "The gate", "Host fix: as built")
// Clock: the server's send time and the page's Date.now() are the same machine's wall clock (ms). The `pluginSetFlow`
// section of the JSON has every latency, the server's request lines and the plugin's status lines.
#if os(macOS)
import AppKit
import Foundation
import Network
import WebKit

final class RigSelfTestSetFlow {
    private let host: RigHost
    private let report: RigSelfTestReport
    private let plugins: RigPlugins
    private let tmp: URL
    private let deadline: Date
    private let allow: (String) -> Void
    private var section: [String: Any] = [:]
    static let id = "com.ryanmye.setflow"
    static let row = "plugins-setflow"
    /// The gate (D39): a section change reaches a Rig snapshot within this, p95, with the window hidden.
    static let gateMs = 50.0
    static let changes = 40
    /// The control: changes with the window on screen before it is ordered out (shown, not gated).
    static let visibleChanges = 15
    /// After the song switch, before the first change.
    static let settle = 1.5
    static let gateRow = "plugins-setflow-gate"
    /// Changes 200 ms apart: a fast song is 2-4 s a section; this is the plugin's 10/s rig.act bucket at half.
    static let spacing = 0.2
    /// verse / chorus / bridge: the manifest's default sectionMap (1 / 2 / 3) as 0-based snapshots.
    static let types = ["verse", "chorus", "bridge"]
    static let keyNames = ["C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]

    init(host: RigHost, report: RigSelfTestReport, plugins: RigPlugins, tempRoot: URL, deadline: Date,
         allow: @escaping (String) -> Void) {
        self.host = host
        self.report = report
        self.plugins = plugins
        tmp = tempRoot
        self.deadline = deadline
        self.allow = allow
    }

    private var src: URL { tmp.appendingPathComponent("plugin-src/setflow", isDirectory: true) }
    private var left: TimeInterval { deadline.timeIntervalSinceNow }
    private func ms(since t: Date) -> Double { (Date().timeIntervalSince(t) * 10000).rounded() / 10 }
    private static func nowMs() -> Double { Date().timeIntervalSince1970 * 1000 }
    private func statusText() -> String { plugins.runner(Self.id)?.session?.lastStatus?.text ?? "" }

    func run(_ done: @escaping () -> Void) {
        let t = Date()
        guard let dir = ProcessInfo.processInfo.environment["RIG_SETFLOW_DIR"], !dir.isEmpty else {
            report.check(Self.row, false, required: false, ms: 0, "not run: no RIG_SETFLOW_DIR (plugins/setflow)")
            return done()
        }
        // about 14 s on the mini: 3 of set-up, 8 of changes, 3 for the drop and the press
        guard left > 25 else {
            report.check(Self.row, false, "not run: \(Int(left)) s of the self-test's budget left, the row needs 25")
            return done()
        }
        guard let integ = host.pluginIntegrations else {
            report.check(Self.row, false, "not run: no RigPluginIntegrations on the host")
            return done()
        }
        let srv = RigSelfTestSetFlowServer()
        guard srv.start() else {
            report.check(Self.row, false, "not run: the fake SetFlow server did not start")
            return done()
        }
        var hooks = RigNetHooks()
        hooks.loopbackAsLan = true
        hooks.resolve = { name in name == "setflow.local" ? RigNetHost.v4("127.0.0.1").map { [$0] } : nil }
        // an early stop still puts A back (restore does nothing before prepare has run) and reports the gate row,
        // so a failed run never hides it (review N3, N4)
        let fail = { (why: String) in
            srv.stop()
            integ.selfTestNet(RigNetHooks())
            self.page(Self.restore) { _ in
                self.report.check(Self.row, false, ms: self.ms(since: t), "not run: \(why)")
                self.report.check(Self.gateRow, false, ms: 0, "not run: \(Self.row) stopped early")
                done()
            }
        }
        guard integ.selfTestNet(hooks) else { return fail("selfTestNet was refused") }
        if let why = copyPlugin(from: URL(fileURLWithPath: dir), port: srv.port) { return fail(why) }
        page(Self.prepare) { [self] v in
            guard let p = v as? [String: Any], p["ok"] as? Bool == true, let a = p["a"] as? String,
                  let b = p["b"] as? String, let heard = p["heard"] as? Int else {
                return fail("the main page: \(String(describing: v))")
            }
            section["songs"] = p
            let key = Self.keyNames[(heard + 1) % 12]
            srv.setSong(title: p["aName"] as? String ?? "", key: key, next: p["bName"] as? String ?? "",
                        changes: Self.visibleChanges + Self.changes, types: Self.types)
            plugins.install(from: src) { [self] r in
                guard case .success = r else { return fail("the plugin did not install: \(r)") }
                allow(Self.id)
                plugins.setEnabled(Self.id, true)
                let saved = plugins.saveSettings(Self.id, values: ["host": "setflow.local", "control": "conductor"],
                                                 secrets: [:])
                if saved["ok"] as? Bool != true { return fail("settings: \(saved)") }
                if let why = plugins.start(Self.id, user: true) { return fail("start: \(why)") }
                follow(integ, srv, t, a: a, b: b, heard: heard, done)
            }
        }
    }

    /// Song, key and cue; then the gate, the drop and the press.
    private func follow(_ integ: RigPluginIntegrations, _ srv: RigSelfTestSetFlowServer, _ t: Date, a: String,
                        b: String, heard: Int, _ done: @escaping () -> Void) {
        var bad: [String] = []
        let t1 = Date()
        let want = (heard + 1) % 12
        let js = """
            const s = window.__rig.store, c = window.__rig.controller, cur = s.currentSong(), g = c.goTarget();
            const pc = cur ? (Number.isInteger(cur.hearIn) ? cur.hearIn : cur.playIn) : null;
            const ok = !!cur && cur.id === '\(a)' && (((pc % 12) + 12) % 12) === \(want) && !!g && g.cued
              && g.id === '\(b)' && c.scenes.state().id === '\(a)';
            return { ok, song: cur && cur.id, heard: pc, cue: g, applied: c.scenes.state().id };
            """
        pageUntil(8, js) { [self] v in
            section["followMs"] = ms(since: t1)
            section["follow"] = v ?? NSNull()
            if (v as? [String: Any])?["ok"] as? Bool != true {
                bad.append("follow (song A, a semitone up, B cued): \(String(describing: v)); "
                           + "status: \(statusText())")
            }
            // the sections come from GET /api/session/content, once per session: the gate needs them first
            poll(3, { srv.lines().contains { $0.hasPrefix("GET /api/session/content") } }) { [self] got in
                if !got { bad.append("the plugin never read /api/session/content: \(srv.lines())") }
                // "FULL CONTROL (the MD has it)" until the press takes control from the server's MD
                if !statusText().hasPrefix("FULL CONTROL") {
                    bad.append("full conductor is not on the status line: \(statusText())")
                }
                // the switch's own work (the song's load, the cued song warming) is over before the first change
                DispatchQueue.main.asyncAfter(deadline: .now() + Self.settle) { [self] in
                    gate(srv, a: a) { [self] gateBad in
                        drop(srv) { [self] more2 in
                            press(integ, srv) { [self] more3 in
                                finish(t, integ, srv, bad + more2 + more3, gateBad, done)
                            }
                        }
                    }
                }
            }
        }
    }

    // MARK: the gate

    /// A visible span first (the control: the same path with the window on screen), then the window ordered out and
    /// the gate's span. The page keeps each `scene` event and each act Swift brings it (`__rigShell.pluginAct`), so a
    /// slow change shows whether its time went before the main page (SetFlow → broker → plugin → Swift) or in it.
    private func gate(_ srv: RigSelfTestSetFlowServer, a: String, _ then: @escaping ([String]) -> Void) {
        guard let w = host.webView.window else { return then(["the gate: the main page has no window"]) }
        page("""
            const c = window.__rig.controller, sh = window.__rigShell;
            window.__pl8 = { ev: [], acts: [] };
            window.__pl8on = (e) => {
              window.__pl8.ev.push([Date.now(), e.detail ? e.detail.n : null, e.detail ? e.detail.id : null]);
              const last = window.__pl8.acts[window.__pl8.acts.length - 1];
              if (last && last[3] === null) last[3] = Math.round(performance.now() - window.__pl8scene);
            };
            c.addEventListener('scene', window.__pl8on);
            // the act's arrival on the main page (a wrapper for the row only; put back at its end)
            window.__pl8act = sh.pluginAct;
            // with how long the act's task held the page (what remote-host's lag governor reads after an act: over
            // 50 ms, its next act within 250 ms is refused) and how much of it came before the scene listeners ended
            window.__pl8scene = 0;
            sh.pluginAct = (from, msg) => {
              if (!msg || msg.name !== 'scenes.go') return window.__pl8act(from, msg);
              const row = [Date.now(), (msg.args || [])[0], null, null];
              window.__pl8.acts.push(row);
              const t = performance.now();
              window.__pl8scene = t;
              const m = new MessageChannel();
              m.port1.onmessage = () => {
                row[2] = Math.round(performance.now() - t);
                m.port1.close();
              };
              m.port2.postMessage(0);
              return window.__pl8act(from, msg);
            };
            return { hidden: document.hidden, vis: document.visibilityState };
            """) { [self] shown in
            var sent: [Double] = []
            var hidden: [Any] = []
            func change(_ i: Int, upTo end: Int, _ next: @escaping () -> Void) {
                if i == end { return next() }
                sent.append(Self.nowMs())
                srv.section(i)
                DispatchQueue.main.asyncAfter(deadline: .now() + Self.spacing) { change(i + 1, upTo: end, next) }
            }
            let v = Self.visibleChanges, all = Self.visibleChanges + Self.changes
            change(0, upTo: v) { [self] in
                w.orderOut(nil)
                // a moment for WebKit to tell the page (visibilitychange): it must say hidden before the first change
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [self] in
                    page("return { hidden: document.hidden, vis: document.visibilityState };") { [self] h0 in
                        hidden.append(h0 ?? NSNull())
                        change(v, upTo: all) { [self] in
                            // the last change's event, then the page's verdict at the end of the span
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [self] in
                                page("""
                                    const c = window.__rig.controller;
                                    c.removeEventListener('scene', window.__pl8on);
                                    window.__rigShell.pluginAct = window.__pl8act;
                                    return { ev: window.__pl8.ev, acts: window.__pl8.acts, hidden: document.hidden,
                                      vis: document.visibilityState };
                                    """) { [self] v1 in
                                    w.orderFrontRegardless()
                                    hidden.append(v1 ?? NSNull())
                                    then(judgeGate(shown, hidden, v1, sent, a: a))
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    /// Each change's first `scene` event for song `a` with the right snapshot, after its send and before the next;
    /// and the first scenes.go act for it on the main page. The gate is the hidden span's; the visible one is shown.
    private func judgeGate(_ shown: Any?, _ hidden: [Any], _ v1: Any?, _ sent: [Double], a: String) -> [String] {
        var bad: [String] = []
        let h0 = (hidden.first as? [String: Any])?["hidden"] as? Bool
        let h1 = (v1 as? [String: Any])?["hidden"] as? Bool
        if h0 != true || h1 != true {
            bad.append("the gate: the page was not hidden (start \(String(describing: hidden.first)), end "
                       + "\(String(describing: (v1 as? [String: Any])?["vis"])))")
        }
        func rows(_ key: String) -> [(Double, Int?, String?)] {
            ((v1 as? [String: Any])?[key] as? [[Any]] ?? []).compactMap { e in
                guard e.count >= 2, let t = (e[0] as? NSNumber)?.doubleValue else { return nil }
                return (t, (e[1] as? NSNumber)?.intValue, e.count > 2 ? e[2] as? String : a)
            }
        }
        let ev = rows("ev"), acts = rows("acts")
        let r1 = { (x: Double) in (x * 10).rounded() / 10 }
        func span(_ range: Range<Int>) -> [String: Any] {
            var lat: [Double] = [], toAct: [Double] = [], inPage: [Double] = []
            var missed: [Int] = []
            for i in range {
                let s = sent[i], end = i + 1 < sent.count ? sent[i + 1] : .infinity
                let want = i % Self.types.count
                // Date.now() is whole ms: an event in the send's ms may read up to 1 ms before it
                let inSpan = { (e: (Double, Int?, String?)) in e.0 >= s.rounded(.down) && e.0 < end && e.1 == want }
                guard let e = ev.first(where: { inSpan($0) && $0.2 == a }) else {
                    missed.append(i)
                    continue
                }
                lat.append(max(0, e.0 - s))
                if let x = acts.first(where: inSpan) {
                    toAct.append(max(0, x.0 - s))
                    inPage.append(max(0, e.0 - x.0))
                }
            }
            // nearest rank; a change that never reached its snapshot counts as slower than any (it is in the p95);
            // JSON gets "never" for that and null for an empty list (JSONSerialization refuses NaN and infinity)
            func pct(_ v: [Double], _ p: Double, never: Int = 0) -> Any {
                let o = v.sorted() + Array(repeating: Double.infinity, count: never)
                guard !o.isEmpty else { return NSNull() }
                let x = o[max(0, Int((p * Double(o.count)).rounded(.up)) - 1)]
                return x.isFinite ? r1(x) : "never"
            }
            let m = missed.count
            return ["n": range.count, "arrived": lat.count, "missed": missed, "p50": pct(lat, 0.5, never: m),
                    "p95": pct(lat, 0.95, never: m), "max": pct(lat, 1, never: m), "arrivedP95": pct(lat, 0.95),
                    "all": lat.map(r1), "toActP50": pct(toAct, 0.5), "toActP95": pct(toAct, 0.95),
                    "toActMax": pct(toAct, 1), "inPageP95": pct(inPage, 0.95), "inPageMax": pct(inPage, 1)]
        }
        let vis = span(0..<min(Self.visibleChanges, sent.count))
        let hid = span(min(Self.visibleChanges, sent.count)..<sent.count)
        section["gate"] = hid.merging(["hiddenStart": h0 ?? NSNull(), "hiddenEnd": h1 ?? NSNull(),
                                       "spacingMs": Self.spacing * 1000, "events": ev.count]) { x, _ in x }
        section["visible"] = vis
        let t0 = sent.first ?? 0
        section["shownAtStart"] = shown ?? NSNull()
        section["sentMs"] = sent.map { r1($0 - t0) }
        // each scenes.go on the page: ms after the first change, n, its task's ms, ms of it until the scene listeners
        section["pageActs"] = ((v1 as? [String: Any])?["acts"] as? [[Any]] ?? []).map { e -> [Any] in
            var x = e
            if let t = (e.first as? NSNumber)?.doubleValue { x[0] = r1(t - t0) }
            return x
        }
        let missed = hid["missed"] as? [Int] ?? []
        if !missed.isEmpty {
            bad.append("\(missed.count) of \(hid["n"] ?? 0) changes never reached their snapshot (\(missed))")
        }
        if !((hid["p95"] as? Double ?? .infinity) <= Self.gateMs) {
            bad.append("p95 over \(Int(Self.gateMs)) ms")
        }
        return bad
    }

    // MARK: keepPlayingOnDisconnect, a press

    private func drop(_ srv: RigSelfTestSetFlowServer, _ then: @escaping ([String]) -> Void) {
        // the gate's last change may still be on its way (a refused scenes.go is retried 260 ms later): wait for it,
        // or its late snapshot would look like the drop moving Rig (seen once in the review round's runs)
        let last = (Self.visibleChanges + Self.changes - 1) % Self.types.count
        pageUntil(2, "return { ok: window.__rig.controller.scenes.state().n === \(last) };") { [self] _ in
            dropNow(srv, then)
        }
    }

    private func dropNow(_ srv: RigSelfTestSetFlowServer, _ then: @escaping ([String]) -> Void) {
        var bad: [String] = []
        page("""
            window.__pl8drop = 0;
            window.__pl8d = () => { window.__pl8drop += 1; };
            window.__rig.controller.addEventListener('scene', window.__pl8d);
            const st = window.__rig.controller.scenes.state();
            return { song: window.__rig.store.currentSong().id, n: st.n };
            """) { [self] before in
            let accepted = srv.sockets
            srv.dropSockets()
            poll(2, { [self] in statusText().contains("still playing") }) { [self] said in
                if !said { bad.append("drop: the status did not say it still plays: \(statusText())") }
                poll(4, { srv.sockets > accepted && srv.openSockets > 0 }) { [self] back in
                    if !back { bad.append("drop: no reconnect (sockets \(srv.sockets), status \(statusText()))") }
                    // the status SetFlow sends on the new socket must not move Rig (the same session and section)
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [self] in
                        page("""
                            window.__rig.controller.removeEventListener('scene', window.__pl8d);
                            const st = window.__rig.controller.scenes.state();
                            return { song: window.__rig.store.currentSong().id, n: st.n, events: window.__pl8drop };
                            """) { [self] after in
                            let b = before as? [String: Any], x = after as? [String: Any]
                            if b == nil || x == nil || b?["song"] as? String != x?["song"] as? String
                                || (b?["n"] as? Int) != (x?["n"] as? Int) || (x?["events"] as? Int ?? -1) != 0 {
                                bad.append("drop: Rig moved: \(String(describing: before)) → "
                                           + String(describing: after))
                            }
                            section["drop"] = ["before": before ?? NSNull(), "after": after ?? NSNull()]
                            then(bad)
                        }
                    }
                }
            }
        }
    }

    private func press(_ integ: RigPluginIntegrations, _ srv: RigSelfTestSetFlowServer,
                       _ then: @escaping ([String]) -> Void) {
        var bad: [String] = []
        let ok0 = integ.stats["invokeOk"] ?? 0
        let r = integ.invoke(Self.id, "next")
        if r["ok"] as? Bool != true { bad.append("press: \(r)") }
        // the first press takes control (POST, spaced 1.1 s after the plugin's last request), then the command
        poll(5, { srv.commands().contains { $0.contains("\"NEXT\"") } && (integ.stats["invokeOk"] ?? 0) > ok0 }) {
            [self] ok in
            if !ok {
                bad.append("press: no NEXT reached SetFlow (\(srv.commands()), \(srv.lines().suffix(4)), "
                           + "\(integ.stats))")
            }
            if let c = srv.commands().first(where: { $0.contains("\"NEXT\"") }), !c.contains(srv.controller ?? "?") {
                bad.append("press: the command is not from the controller that took control: \(c)")
            }
            section["commands"] = srv.commands()
            then(bad)
        }
    }

    private func finish(_ t: Date, _ integ: RigPluginIntegrations, _ srv: RigSelfTestSetFlowServer,
                        _ bad: [String], _ gateBad: [String], _ done: @escaping () -> Void) {
        section["status"] = statusText()
        section["serverLines"] = srv.lines()
        if !bad.isEmpty || !gateBad.isEmpty {
            section["logs"] = Array((plugins.runner(Self.id)?.logs ?? []).suffix(60))
        }
        plugins.stop(Self.id, reason: "self-test") { [self] in
            srv.stop()
            integ.selfTestNet(RigNetHooks()) // the hooks end with the row
            // the library as it was: A's key and snapshots (the plugin transposed A; the row saved its snapshots)
            page(Self.restore) { [self] _ in
                section["ms"] = ms(since: t)
                report.set("pluginSetFlow", section)
                report.check(Self.row, bad.isEmpty, ms: ms(since: t), bad.isEmpty
                    ? "SetFlow's song, key (+1) and next song followed; full control on the status line; a drop "
                        + "kept Rig where it was and reconnected; a press sent NEXT (the sections: "
                        + "\(Self.gateRow))"
                    : bad.joined(separator: "; "))
                // the gate (D39) on its own row: what it measures is mostly the main page's scheduling with the window
                // ordered out; required since lane PL8's host fix (PL8-LANE.md "Host fix: as built")
                let g = section["gate"] as? [String: Any] ?? [:], v = section["visible"] as? [String: Any] ?? [:]
                let fmt = { (x: Any?) in x is Double ? "\(x!) ms" : "\(x ?? "?")" }
                // lane PL8 (phase 2a): the self-test's window has alpha 0, so the page reads hidden in this span too
                let shownHidden = ((section["shownAtStart"] as? [String: Any])?["hidden"]).map { "\($0)" } ?? "?"
                let numbers = "window hidden, \(g["n"] ?? 0) section changes → snapshots: p50 \(fmt(g["p50"])), p95 "
                    + "\(fmt(g["p95"])), max \(fmt(g["max"])) (gate p95 <= \(Int(Self.gateMs)) ms; of those that "
                    + "arrived: p95 \(fmt(g["arrivedP95"]))); before it, the window ordered in (alpha 0, so not a "
                    + "visible control: document.hidden \(shownHidden)): p95 \(fmt(v["p95"])) of \(v["n"] ?? 0)"
                report.check(Self.gateRow, gateBad.isEmpty, ms: 0,
                             gateBad.isEmpty ? numbers : gateBad.joined(separator: "; ") + "; " + numbers)
                done()
            }
        }
    }

    // MARK: helpers

    /// The plugin folder into the row's temp dir, its manifest pointed at the fake server's port, its minRig at
    /// most this app's (the app is 2.0.x until 2.1 ships); nil or why not.
    private func copyPlugin(from dir: URL, port: UInt16) -> String? {
        let fm = FileManager.default
        do {
            try? fm.removeItem(at: src)
            try fm.createDirectory(at: src.deletingLastPathComponent(), withIntermediateDirectories: true)
            try fm.copyItem(at: dir, to: src)
            let mURL = src.appendingPathComponent("manifest.json")
            guard var m = try JSONSerialization.jsonObject(with: Data(contentsOf: mURL)) as? [String: Any],
                  var perms = m["permissions"] as? [String: Any], let net = perms["net"] as? [[String: Any]] else {
                return "the copied manifest.json is not an object with permissions.net"
            }
            perms["net"] = net.map { e -> [String: Any] in
                var x = e
                x["port"] = Int(port)
                return x
            }
            m["permissions"] = perms
            if let min = m["minRig"] as? String, (RigPluginManifest.compareVersions(min, plugins.rigVersion) ?? 1) > 0 {
                m["minRig"] = plugins.rigVersion
                section["minRigPatched"] = "\(min) → \(plugins.rigVersion)"
            }
            try JSONSerialization.data(withJSONObject: m, options: [.sortedKeys]).write(to: mURL)
            return nil
        } catch {
            return "copying \(dir.path): \(error.localizedDescription)"
        }
    }

    private func poll(_ timeout: TimeInterval, _ cond: @escaping () -> Bool, _ done: @escaping (Bool) -> Void) {
        let end = Date().addingTimeInterval(max(0, min(timeout, left)))
        func tick() {
            if cond() { return done(true) }
            if Date() >= end { return done(false) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) { tick() }
        }
        tick()
    }

    /// `body` on the main page until it answers {ok: true} or `timeout`; `done` gets the last answer.
    private func pageUntil(_ timeout: TimeInterval, _ body: String, _ done: @escaping (Any?) -> Void) {
        let end = Date().addingTimeInterval(max(0, min(timeout, left)))
        func tick() {
            page(body) { v in
                if (v as? [String: Any])?["ok"] as? Bool == true || Date() >= end { return done(v) }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) { tick() }
            }
        }
        tick()
    }

    private func page(_ body: String, _ done: @escaping (Any?) -> Void) {
        host.webView.callAsyncJavaScript(body, arguments: [:], in: nil, in: .page) { r in
            switch r {
            case .success(let v): done(v)
            case .failure(let e): done("error: \(e.localizedDescription)")
            }
        }
    }

    /// Two library songs with names no other song shares (the plugin matches by title), neither playing: A gets
    /// three snapshots (saved while it plays, then the song that played comes back), so SetFlow's verse / chorus /
    /// bridge have somewhere to go. What it changes is kept in `window.__pl8restore` for `restore`.
    static let prepare = #"""
        const s = window.__rig.store, c = window.__rig.controller;
        const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        const all = s.songsInOrder().filter(Boolean);
        const count = new Map();
        for (const g of all) count.set(norm(g.name), (count.get(norm(g.name)) || 0) + 1);
        const cur = s.currentSong();
        const pick = all.filter((g) => g.id !== (cur && cur.id) && norm(g.name) && count.get(norm(g.name)) === 1);
        if (!cur || pick.length < 2) return { ok: false, why: 'fewer than 3 songs with names of their own' };
        const [a, b] = pick;
        const until = async (f, ms) => {
          const end = Date.now() + ms;
          while (Date.now() < end) {
            if (f()) return true;
            await new Promise((r) => setTimeout(r, 20));
          }
          return f();
        };
        const scenes = Array.isArray(a.scenes) ? a.scenes.slice() : null;
        const heard = Number.isInteger(a.hearIn) ? a.hearIn : (Number.isInteger(a.playIn) ? a.playIn : 0);
        // the key exactly as it was (store.js keeps both as integers), whatever the plugin did to it
        window.__pl8restore = { a: a.id, scenes, back: cur.id, hearIn: a.hearIn, octave: a.transposeOctave };
        c.selectSong(a.id);
        if (!(await until(() => c.scenes.state().id === a.id, 6000))) return { ok: false, why: 'A did not load' };
        for (let n = c.scenes.state().count; n < 3; n++) {
          if (!c.scenes.save(n, { name: 'PL8 ' + (n + 1) })) return { ok: false, why: 'snapshot ' + n + ' not saved' };
        }
        c.scenes.go(null);
        c.selectSong(cur.id);
        if (!(await until(() => c.scenes.state().id === cur.id, 6000))) return { ok: false, why: 'back did not load' };
        return { ok: true, a: a.id, aName: a.name, b: b.id, bName: b.name, heard: ((heard % 12) + 12) % 12,
          back: cur.id, scenesBefore: scenes ? scenes.length : 0 };
        """#

    /// A's key back as `prepare` saved it (the plugin moved it +1 with transposeBy, or didn't), its snapshots as they
    /// were, and the song that played. Run on every path after `prepare`; before it, it does nothing.
    static let restore = #"""
        const r = window.__pl8restore, s = window.__rig.store, c = window.__rig.controller;
        if (!r) return 'nothing';
        window.__pl8restore = null;
        if (Number.isInteger(r.hearIn)) s.set('songs.' + r.a + '.hearIn', r.hearIn);
        if (Number.isInteger(r.octave)) s.set('songs.' + r.a + '.transposeOctave', r.octave);
        if (r.scenes) s.set('songs.' + r.a + '.scenes', r.scenes);
        else s.set('songs.' + r.a + '.scenes', []);
        c.selectSong(r.back);
        return 'ok';
        """#
}

// MARK: - the fake SetFlow server

/// 127.0.0.1, a random port; a model of SetFlow's documented live surface, nothing more (no SetFlow code):
///   GET /ws                   WebSocket: on connect {type: status} and {type: inputs}; `section(i)` sends a status
///                             with occurrence i current; a {type: command} is answered {type: ack, accepted}
///   GET /api/session/content  {sessionId, sections: [{id, type, sourceLabel, ...}]}
///   POST /api/session/control {controllerId} takes control (SetFlow has no auth); the status is the answer
/// Everything else is 404. Every request line is kept.
final class RigSelfTestSetFlowServer {
    private let queue = DispatchQueue(label: "rig.selftest.setflow")
    private var listener: NWListener?
    private let lock = NSLock()
    private var seen: [String] = []
    private var got: [String] = []
    private var socks: [NWConnection] = []
    private var accepted = 0
    private var state: [String: Any]? // SetFlow's PerformanceState
    private var service: [String: Any] = [:]
    private var title = ""
    private var ctl: String? = "selftest-md"
    private(set) var port: UInt16 = 0
    static let session = "sess-pl8"

    func lines() -> [String] { lock.lock(); defer { lock.unlock() }; return seen }
    func commands() -> [String] { lock.lock(); defer { lock.unlock() }; return got }
    var sockets: Int { lock.lock(); defer { lock.unlock() }; return accepted }
    var openSockets: Int { lock.lock(); defer { lock.unlock() }; return socks.count }
    var controller: String? { lock.lock(); defer { lock.unlock() }; return ctl }

    func start() -> Bool {
        let p = NWParameters.tcp
        p.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        guard let l = try? NWListener(using: p) else { return false }
        listener = l
        let ready = DispatchSemaphore(value: 0)
        l.stateUpdateHandler = { st in
            switch st {
            case .ready, .failed, .cancelled: ready.signal()
            default: break
            }
        }
        l.newConnectionHandler = { [weak self] c in self?.accept(c) }
        l.start(queue: queue)
        guard ready.wait(timeout: .now() + 3) == .success, let n = l.port?.rawValue else { return false }
        port = n
        return true
    }

    func stop() {
        listener?.cancel()
        listener = nil
        dropSockets()
    }

    /// The session: `changes` + 1 occurrences cycling `types` (sections sec-<type>), none current yet (Ready); the
    /// service has the song and `next` after it.
    func setSong(title t: String, key: String, next: String, changes: Int, types: [String]) {
        let seq: [[String: Any]] = (0...changes).map {
            ["id": "occ-\($0 + 1)", "sectionId": "sec-\(types[$0 % types.count])", "origin": "plan"]
        }
        lock.lock()
        title = t
        state = ["sessionId": Self.session, "revision": 0, "songId": "song-pl8-a", "status": "ready",
                 "performanceKey": key, "sequence": seq, "currentOccurrenceId": NSNull(), "vamping": false,
                 "nextOccurrenceId": "occ-1", "repetition": 0, "liveDeviations": [Any]()]
        service = ["setlistId": "set-pl8", "name": "Self-test", "index": 0,
                   "items": [["itemId": "i1", "title": t, "arrangementName": NSNull(), "performanceKey": key],
                             ["itemId": "i2", "title": next, "arrangementName": NSNull(), "performanceKey": NSNull()]]]
        lock.unlock()
    }

    /// Occurrence `i` (0-based) is current: one status to every socket (what SetFlow broadcasts on a section change).
    func section(_ i: Int) {
        lock.lock()
        if var s = state {
            s["status"] = "active"
            s["currentOccurrenceId"] = "occ-\(i + 1)"
            s["nextOccurrenceId"] = "occ-\(i + 2)"
            s["revision"] = ((s["revision"] as? Int) ?? 0) + 1
            state = s
        }
        let all = socks
        lock.unlock()
        let text = statusText()
        for c in all { sendText(c, text) }
    }

    func dropSockets() {
        lock.lock()
        let all = socks
        socks = []
        lock.unlock()
        all.forEach { $0.cancel() }
    }

    private func liveStatus() -> [String: Any] {
        lock.lock(); defer { lock.unlock() }
        return ["state": state ?? NSNull(), "controllerId": ctl ?? NSNull(), "title": title, "recovery": NSNull(),
                "service": service]
    }

    private func statusText() -> String { Self.json(["type": "status", "status": liveStatus()]) }

    static func json(_ o: Any) -> String {
        let d = (try? JSONSerialization.data(withJSONObject: o, options: [.withoutEscapingSlashes])) ?? Data("{}".utf8)
        return String(decoding: d, as: UTF8.self)
    }

    private func accept(_ c: NWConnection) {
        c.start(queue: queue)
        var buf = Data()
        func head() {
            c.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] d, _, end, err in
                guard let self else { return }
                if let d { buf.append(d) }
                if let r = buf.range(of: Data("\r\n\r\n".utf8)) {
                    let text = String(decoding: buf[..<r.lowerBound], as: UTF8.self)
                    let lines = text.components(separatedBy: "\r\n")
                    let len = lines.first { $0.lowercased().hasPrefix("content-length:") }
                        .flatMap { Int($0.split(separator: ":")[1].trimmingCharacters(in: .whitespaces)) } ?? 0
                    let rest = Data(buf[r.upperBound...])
                    if rest.count >= len || len > 65536 {
                        self.lock.lock(); self.seen.append(String(lines.first?.prefix(200) ?? "")); self.lock.unlock()
                        return self.answer(c, lines, rest)
                    }
                }
                if end || err != nil || buf.count > 131072 { return c.cancel() }
                head()
            }
        }
        head()
    }

    private func reply(_ c: NWConnection, _ status: String, _ body: String = "") {
        let s = "HTTP/1.1 \(status)\r\nContent-Type: application/json\r\nContent-Length: \(body.utf8.count)\r\n"
            + "Connection: close\r\n\r\n" + body
        c.send(content: Data(s.utf8), completion: .contentProcessed { _ in c.cancel() })
    }

    private func answer(_ c: NWConnection, _ lines: [String], _ body: Data) {
        let parts = lines.first?.split(separator: " ").map(String.init) ?? []
        let method = parts.first ?? "", path = parts.count > 1 ? parts[1] : ""
        switch (method, path) {
        case ("GET", "/api/session/content"):
            let sections = RigSelfTestSetFlow.types.map { t -> [String: Any] in
                let label = t.prefix(1).uppercased() + t.dropFirst()
                return ["id": "sec-\(t)", "token": t, "sourceLabel": label, "displayLabel": label, "type": t,
                        "lineCount": 0, "lines": [Any]()]
            }
            return reply(c, "200 OK", Self.json(["sessionId": Self.session, "sections": sections]))
        case ("POST", "/api/session/control"):
            let o = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
            guard let id = o?["controllerId"] as? String, !id.isEmpty else { return reply(c, "400 Bad Request") }
            lock.lock(); ctl = id; let all = socks; lock.unlock()
            let text = statusText()
            for s in all { sendText(s, text) }
            return reply(c, "200 OK", Self.json(liveStatus()))
        case ("GET", "/ws"):
            guard let k = lines.first(where: { $0.lowercased().hasPrefix("sec-websocket-key:") }) else {
                return reply(c, "400 Bad Request")
            }
            let key = k.split(separator: ":", maxSplits: 1)[1].trimmingCharacters(in: .whitespaces)
            let up = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                + "Sec-WebSocket-Accept: \(RigWS.accept(key))\r\n\r\n"
            c.send(content: Data(up.utf8), completion: .contentProcessed { _ in })
            lock.lock(); socks.append(c); accepted += 1; lock.unlock()
            c.stateUpdateHandler = { [weak self] st in
                switch st {
                case .cancelled, .failed:
                    guard let self else { return }
                    self.lock.lock(); self.socks.removeAll { $0 === c }; self.lock.unlock()
                default: break
                }
            }
            sendText(c, statusText())
            sendText(c, Self.json(["type": "inputs", "inputs": ["approved": [Any](), "pending": [Any]()]]))
            frames(c, body)
        default:
            reply(c, "404 Not Found")
        }
    }

    /// A text frame (server frames are not masked).
    private func sendText(_ c: NWConnection, _ text: String) {
        let p = Array(text.utf8)
        var f = Data([0x81])
        if p.count < 126 {
            f.append(UInt8(p.count))
        } else if p.count < 65536 {
            f.append(contentsOf: [126, UInt8(p.count >> 8), UInt8(p.count & 0xFF)])
        } else {
            f.append(127)
            f.append(contentsOf: (0..<8).reversed().map { UInt8((p.count >> ($0 * 8)) & 0xFF) })
        }
        f.append(contentsOf: p)
        c.send(content: f, completion: .contentProcessed { _ in })
    }

    /// The client's frames (masked): text is kept and a command answered; a ping is ponged; a close ends it.
    private func frames(_ c: NWConnection, _ start: Data) {
        var buf = start
        func parse() {
            while buf.count >= 2 {
                let b = [UInt8](buf.prefix(2))
                var len = Int(b[1] & 0x7F), at = 2
                if len == 126 {
                    guard buf.count >= 4 else { return }
                    let x = [UInt8](buf.dropFirst(2).prefix(2))
                    len = Int(x[0]) << 8 | Int(x[1])
                    at = 4
                } else if len == 127 {
                    return c.cancel() // nothing the plugin sends is that long
                }
                guard buf.count >= at + 4 + len else { return }
                let mask = [UInt8](buf.dropFirst(at).prefix(4))
                var p = [UInt8](buf.dropFirst(at + 4).prefix(len))
                for i in 0..<p.count { p[i] ^= mask[i & 3] }
                buf = Data(buf.dropFirst(at + 4 + len))
                switch b[0] & 0x0F {
                case 8: return c.cancel()
                case 9: c.send(content: Data([0x8A, UInt8(min(p.count, 125))] + p.prefix(125)),
                               completion: .contentProcessed { _ in })
                case 1: text(c, String(decoding: p, as: UTF8.self))
                default: break
                }
            }
        }
        func read() {
            c.receive(minimumIncompleteLength: 1, maximumLength: 65536) { d, _, end, err in
                if let d { buf.append(d); parse() }
                if end || err != nil { c.cancel() } else { read() }
            }
        }
        parse()
        read()
    }

    private func text(_ c: NWConnection, _ s: String) {
        guard let o = (try? JSONSerialization.jsonObject(with: Data(s.utf8))) as? [String: Any],
              o["type"] as? String == "command", let env = o["envelope"] as? [String: Any],
              let id = env["commandId"] as? String else { return }
        lock.lock()
        got.append(String(s.prefix(400)))
        let st = state ?? [:]
        lock.unlock()
        // accepted, the state unchanged: the row checks that the press arrives, not SetFlow's rules
        sendText(c, Self.json(["type": "ack", "ack": ["commandId": id, "accepted": true, "state": st]]))
    }
}
#endif
