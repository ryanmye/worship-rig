// PLAYNOTES (Rig 2.2, plugin API 1.1 `play`, D67): the self-test's play row, through the real app: a tiny play plugin
// in its own hidden page, Swift's gate (RigPluginSession, RigPluginPlay), the main page's play host and controller,
// and the native core's render. RigSelfTestPlugins runs it after the SetFlow row.
//
//   plugins-play  (required on a Mac; reported, not required, on CI: RigSelfTestCI.ciReportedRows) an integration
//                 with read [song], play and one export per step (fired through RigPluginIntegrations.invoke, as a
//                 pedal would) installs and is approved as the sheet would:
//                   start: play.start answers {now: 0, caps} with caps.places true (the core has noteSlot)
//                   placed: a note aimed at the song's first filled place sounds there (its slot meter rises in the
//                     core's render) and on no other place
//                   unplaced: a note without a place sounds on at least one place
//                   player: a long note held (the core's held count > 0), then a note the player plays (through
//                     __rig.midi): play.stopped {player} reaches the plugin and the core lets go of the note
//                   heard (AFTERGLOW, D97): it listens (keys.listen): that note comes to it, none of its own does, and
//                     Rig's list says that it hears
//                   card (PLUGCARD, D81): with a session open the menu-bar popover's page opens on the plugin's card, its
//                     panel hears it is shown, a click on the next mood reaches the plugin and Rig's own tab; the
//                     player's note leaves it paused; the popover closed, the panel is hidden again
//                   phone (PHONECARD, D92): the same from a phone's messages, as RigBus hands them on
//                   panic: a new session, a long note, the controller's PANIC: play.stopped {panic}, nothing held
//                   run end: a new session, a long note, the plugin stopped: nothing held
//                   clock (FULLER, D82): with this window covered the page asked for RigPageClock while a session was open, and
//                     let it go after the last one
// The `pluginPlay` section of the JSON has each step's slot peaks, the held counts and the plugin's log.
#if os(macOS)
import AppKit
import Foundation
import WebKit

final class RigSelfTestPlay {
    private let host: RigHost
    private let report: RigSelfTestReport
    private let plugins: RigPlugins
    private let tmp: URL
    private let deadline: Date
    private let allow: (String) -> Void
    private var section: [String: Any] = [:]
    private var bad: [String] = []
    static let id = "org.selftest.play"
    static let row = "plugins-play"
    /// A slot's meter peak above this counts as sounding (linear; about -80 dBFS).
    static let floor = 1e-4
    /// The row's budget: about 12 s of steps (2 x 2.4 s of meter windows, the 2.3 s quiet rule, three stops); 9.4 s
    /// measured on the M4. It was 25, and there the row was "not run" with 21 s left after the other plugin rows.
    /// The card step: 0.6 s more.
    static let need: TimeInterval = 17

    init(host: RigHost, report: RigSelfTestReport, plugins: RigPlugins, tempRoot: URL, deadline: Date,
         allow: @escaping (String) -> Void) {
        self.host = host
        self.report = report
        self.plugins = plugins
        tmp = tempRoot
        self.deadline = deadline
        self.allow = allow
    }

    private var src: URL { tmp.appendingPathComponent("plugin-src/play", isDirectory: true) }
    private var left: TimeInterval { deadline.timeIntervalSinceNow }
    private func ms(since t: Date) -> Double { (Date().timeIntervalSince(t) * 10000).rounded() / 10 }
    private func logs() -> [String] { plugins.runner(Self.id)?.logs ?? [] }
    private func has(_ prefix: String) -> Bool { logs().contains { $0.hasPrefix(prefix) } }

    func run(_ done: @escaping () -> Void) {
        let t = Date()
        guard left > Self.need else {
            report.check(Self.row, false, notRun: true,
                         "not run: \(Int(left)) s of the self-test's budget left, the row needs \(Int(Self.need))")
            return done()
        }
        guard let integ = host.pluginIntegrations, host.pluginPlay != nil else {
            report.check(Self.row, false, "not run: no RigPluginIntegrations / RigPluginPlay on the host")
            return done()
        }
        guard writePlugin() else {
            report.check(Self.row, false, "not run: the plugin could not be written")
            return done()
        }
        plugins.install(from: src) { [self] r in
            guard case .success = r else {
                report.check(Self.row, false, "not run: the play plugin did not install: \(r)")
                return done()
            }
            allow(Self.id)
            plugins.setEnabled(Self.id, true)
            if let why = plugins.start(Self.id, user: true) { bad.append("start: \(why)") }
            poll(6, { [self] in has("places ") }) { [self] ok in
                if !ok { bad.append("the plugin did not read the song: \(logs().suffix(6))") }
                let place = placeOf(logs().first { $0.hasPrefix("places ") })
                section["place"] = place ?? -1
                stepStart(integ) { [self] in
                    stepPlaced(integ, place) { [self] in
                        stepUnplaced(integ) { [self] in
                            stepPlayer(integ) { [self] in
                                stepPanic(integ) { [self] in
                                    stepRunEnd(integ) { [self] in finish(t, done) }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // MARK: steps

    private func stepStart(_ integ: RigPluginIntegrations, _ next: @escaping () -> Void) {
        press(integ, "start")
        poll(3, { [self] in has("start ") }) { [self] _ in
            let line = logs().last { $0.hasPrefix("start ") } ?? "(none)"
            section["start"] = line
            if !line.hasPrefix("start ok ") || !line.contains("\"places\":true") || !line.contains("\"velMax\":96")
                || !line.contains("\"level\":true") {
                bad.append("play.start: \(line)")
            }
            next()
        }
    }

    private func stepPlaced(_ integ: RigPluginIntegrations, _ place: Int?, _ next: @escaping () -> Void) {
        guard let place else {
            bad.append("placed: the song has no filled place")
            return next()
        }
        levels(0.4) { [self] base in
            press(integ, "placed")
            levels(1.0) { [self] during in
                let rise = Self.rise(base, during)
                section["placed"] = ["base": base, "during": during]
                let on = rise.enumerated().filter { $0.element > Self.floor }.map(\.offset)
                if on != [place] { bad.append("placed at \(place): the places that sounded are \(on) (rise \(rise))") }
                if !has("placed ok ") {
                    bad.append("placed: \(logs().last { $0.hasPrefix("placed ") } ?? "no answer")")
                }
                after(1.0, next) // its 1.2 s note ends
            }
        }
    }

    private func stepUnplaced(_ integ: RigPluginIntegrations, _ next: @escaping () -> Void) {
        levels(0.4) { [self] base in
            press(integ, "unplaced")
            levels(1.0) { [self] during in
                let rise = Self.rise(base, during)
                section["unplaced"] = ["base": base, "during": during]
                let on = rise.enumerated().filter { $0.element > Self.floor }.map(\.offset)
                section["unplacedPlaces"] = on
                if on.isEmpty { bad.append("unplaced: no place sounded (rise \(rise))") }
                if !has("unplaced ok ") {
                    bad.append("unplaced: \(logs().last { $0.hasPrefix("unplaced ") } ?? "no answer")")
                }
                after(1.0, next)
            }
        }
    }

    /// A long note held, then the player's note: the session ends (player) and the core lets go.
    private func stepPlayer(_ integ: RigPluginIntegrations, _ next: @escaping () -> Void) {
        press(integ, "long")
        heldAbove(0, 2) { [self] held in
            if !held { bad.append("player: the long note never showed in the core's held count") }
            page("const m = window.__rig.midi; m._inject([0x90, 50, 100]); m._inject([0x80, 50, 0]); return 'ok';") {
                [self] _ in
                poll(2, { [self] in has("event play.stopped {\"reason\":\"player\"}") }) { [self] stopped in
                    if !stopped { bad.append("player: no play.stopped {player}: \(logs().suffix(4))") }
                    let cards = host.pluginPanels?.cards.list ?? []
                    if cards != [.init(id: Self.id, play: .paused)] { bad.append("player: the cards are \(cards)") }
                    heldZero(2) { [self] zero, n in
                        if !zero { bad.append("player: the core still holds \(n) note(s)") }
                        stepHeard { [self] in stepWaiting { [self] in after(1.2, next) } } // with `heard`'s second, the 2 s quiet rule after the player's note
                    }
                }
            }
        }
    }

    /// AFTERGLOW (D97): it listens: the player's note has come, a second late, and none of its own; Rig's list says so.
    private func stepHeard(_ next: @escaping () -> Void) {
        let told = { [self] in logs().filter { $0.hasPrefix("event keys.notes ") } }
        poll(2.5, { told().contains { $0.contains("\"note\":50") } }) { [self] ok in
            if !ok { bad.append("keys: the player's note was not heard: \(logs().suffix(4))") }
            if told().contains(where: { l in ["60", "64", "67"].contains { l.contains("\"note\":\($0)") } }) {
                bad.append("keys: it heard its own notes")
            }
            let row = (plugins.list()["plugins"] as? [[String: Any]])?.first { $0["id"] as? String == Self.id }
            if row?["hearing"] as? Bool != true { bad.append("keys: Rig's list doesn't say that it listens") }
            next()
        }
    }

    private var panics: Int { logs().filter { $0 == "event play.stopped {\"reason\":\"panic\"}" }.count }

    /// ATTACK (2.4): no session is open now; the plugin hears about PANIC all the same (it has played in this run).
    private func stepWaiting(_ next: @escaping () -> Void) {
        let before = panics
        page("window.__rig.controller.panic(); return 'ok';") { [self] _ in
            let forgot = { [self] in has("event keys.forget {\"reason\":\"panic\"}") }
            poll(2, { [self] in panics > before && forgot() }) { [self] _ in
                if panics == before { bad.append("waiting: no play.stopped {panic} without a session: \(logs().suffix(4))") }
                if !forgot() { bad.append("keys: PANIC, and no keys.forget") }
                next()
            }
        }
    }

    private func stepPanic(_ integ: RigPluginIntegrations, _ next: @escaping () -> Void) {
        let before = logs().filter { $0.hasPrefix("start ok ") }.count
        press(integ, "start")
        poll(3, { [self] in logs().filter { $0.hasPrefix("start ok ") }.count > before }) { [self] started in
            if !started { bad.append("panic: the second play.start: \(logs().last { $0.hasPrefix("start ") } ?? "-")") }
            stepCard { [self] in stepPhone { [self] in stepPanicNow(integ, next) } }
        }
    }

    /// PLUGCARD (D81): the popover's own page (no NSPopover here, as the menubar rows) while the plugin has a session.
    private func stepCard(_ next: @escaping () -> Void) {
        let bar = host.menuBar
        guard let wv = bar.ensureMiniView() else {
            bad.append("card: no popover page")
            return next()
        }
        let w = NSWindow(contentRect: NSRect(origin: .zero, size: RigMenuBar.popoverSize), styleMask: [.borderless],
                         backing: .buffered, defer: false)
        w.isReleasedWhenClosed = false
        w.isRestorable = false
        w.contentView = wv
        w.alphaValue = 0
        w.ignoresMouseEvents = true
        w.orderFrontRegardless()
        bar.miniBecameVisible(true)
        let t = Date()
        cardProbe(wv, 5) { [self] seen in
            section["card"] = seen
            section["cardMs"] = ms(since: t)
            if seen != "plugin | Rain | Still | Stop" { bad.append("card: the popover shows “\(seen)”") }
            let heard = { [self] in // the fields come in any order
                logs().contains { $0.hasPrefix("event panel.input ") && $0.contains("\"id\":\"mood\"")
                    && $0.contains("\"value\":\"still\"") }
            }
            poll(2, heard) { [self] ok in
                if !ok { bad.append("card: its click did not reach the plugin: \(logs().suffix(4))") }
                if !logs().contains("event panel.shown {\"shown\":true}") { bad.append("card: no panel.shown") }
                bar.miniBecameVisible(false)
                w.contentView = nil
                w.orderOut(nil)
                bar.dropPopover()
                poll(1, { [self] in logs().last { $0.hasPrefix("event panel.shown") }?.contains("false") == true }) {
                    [self] hidden in
                    if !hidden { bad.append("card: the panel is still shown with the popover closed") }
                    next()
                }
            }
        }
    }

    /// PHONECARD (D92): the server's messages as RigBus hands them on (the remote itself is off here: the `remote` rows'):
    /// a card opened on a phone has the items and the panel is shown; a mood from it reaches the plugin and Rig's own tab,
    /// a made-up item doesn't; closed, nothing is left of it.
    private func stepPhone(_ next: @escaping () -> Void) {
        guard let p = host.pluginPanels else { return next() }
        p.phone(#"{"do":"open","ids":["\#(Self.id)"]}"#)
        let open = p.phonesJSON() ?? ""
        if !open.contains("\"id\":\"mood\"") || !open.contains("\"play\":\"playing\"") || open.contains("\"other\"") {
            bad.append("phone: the open card is \(open)")
        }
        let mood = p.phone(#"{"do":"input","n":4,"device":"p1","id":"\#(Self.id)","item":"mood","value":"rain"}"#)
        let other = p.phone(#"{"do":"input","n":5,"device":"p1","id":"\#(Self.id)","item":"other"}"#)
        if !mood || other { bad.append("phone: mood \(mood), an item off the card \(other)") }
        if p.phonesJSON()?.contains("\"ack\":5") != true { bad.append("phone: no ack") }
        let heard = { [self] in
            logs().contains { $0.hasPrefix("event panel.input ") && $0.contains("\"value\":\"rain\"") }
        }
        poll(2, heard) { [self] ok in
            if !ok { bad.append("phone: its input did not reach the plugin: \(logs().suffix(4))") }
            p.phone(#"{"do":"open","ids":[]}"#)
            if p.phonesJSON()?.contains("\"items\"") == true { bad.append("phone: closed, and its items still go") }
            next()
        }
    }

    /// Waits for the card, clicks to the next mood: "<view> | <mood> | <mood after> | <button>".
    private func cardProbe(_ wv: WKWebView, _ timeout: TimeInterval, _ done: @escaping (String) -> Void) {
        let end = Date().addingTimeInterval(min(timeout, max(0, left)))
        let body = """
            const q = (id) => document.querySelector(`[data-testid="mini-card-${id}"]`);
            if (!q('mood') || !q('go')) return '';
            const was = q('mood').textContent;
            q('mood-next').click();
            return [document.getElementById('mini').dataset.view, was, q('mood').textContent, q('go').textContent]
              .join(' | ');
            """
        func tick() {
            wv.callAsyncJavaScript(body, arguments: [:], in: nil, in: .page) { [self] r in
                if case .success(let v) = r, let s = v as? String, !s.isEmpty { return done(s) }
                if Date() >= end { return done("nothing: \(r)") }
                after(0.05, tick)
            }
        }
        tick()
    }

    private func stepPanicNow(_ integ: RigPluginIntegrations, _ next: @escaping () -> Void) {
        press(integ, "long")
        heldAbove(0, 2) { [self] held in
            if !held { bad.append("panic: the long note never showed in the core's held count") }
            if !has("level ok {\"level\":0.5}") { // ATTACK (API 1.3): play.level, sent with the long note
                bad.append("play.level: \(logs().last { $0.hasPrefix("level ") } ?? "no answer")")
            }
            let panicsBefore = panics
            page("window.__rig.controller.panic(); return 'ok';") { [self] _ in
                poll(2, { [self] in panics > panicsBefore }) { [self] stopped in
                    if !stopped { bad.append("panic: no play.stopped {panic}: \(logs().suffix(4))") }
                    heldZero(2) { [self] zero, n in
                        if !zero { bad.append("panic: the core still holds \(n) note(s)") }
                        next()
                    }
                }
            }
        }
    }

    private func stepRunEnd(_ integ: RigPluginIntegrations, _ next: @escaping () -> Void) {
        let before = logs().filter { $0.hasPrefix("start ok ") }.count
        press(integ, "start")
        poll(3, { [self] in logs().filter { $0.hasPrefix("start ok ") }.count > before }) { [self] started in
            if !started { bad.append("run end: the third play.start was refused") }
            press(integ, "long")
            heldAbove(0, 2) { [self] held in
                if !held { bad.append("run end: the long note never showed in the core's held count") }
                section["logs"] = Array(logs().suffix(30))
                var called = false
                plugins.stop(Self.id, reason: RigPluginStopReason.user) { [self] in
                    guard !called else { return }
                    called = true
                    heldZero(2) { [self] zero, n in
                        if !zero { bad.append("run end: the core still holds \(n) note(s) after the plugin stopped") }
                        next()
                    }
                }
            }
        }
    }

    /// FULLER (D82): the page is hidden here (a transparent window), so its notes ran on the shell's clock.
    private func finish(_ t: Date, _ done: @escaping () -> Void) {
        page("return document.visibilityState;") { [self] v in
            let hidden = v as? String == "hidden", ticks = host.pageClock.ticks
            section["pageHidden"] = hidden
            section["clockTicks"] = ticks
            if hidden && ticks < 20 { bad.append("clock: \(ticks) ticks with the page hidden") }
            poll(3, { [self] in !host.pageClock.running }) { [self] off in
                if !off { bad.append("clock: it still runs with nothing waiting") }
                finishNow(t, done)
            }
        }
    }

    private func finishNow(_ t: Date, _ done: @escaping () -> Void) {
        if plugins.runner(Self.id)?.state == .running { plugins.stop(Self.id, reason: RigPluginStopReason.user) }
        section["ms"] = ms(since: t)
        if !bad.isEmpty { section["logs"] = Array(logs().suffix(30)) }
        report.set("pluginPlay", section)
        report.check(Self.row, bad.isEmpty, ms: ms(since: t), bad.isEmpty
            ? "play.start with caps.places; a note aimed at place \(section["place"] ?? "-") sounded there only, an "
                + "unaimed one on places \(section["unplacedPlaces"] ?? []) (the core's slot meters); the player's "
                + "note, PANIC and the plugin's stop each ended the session and the core let go of every note"
            : bad.joined(separator: "; "))
        done()
    }

    // MARK: helpers

    private func press(_ integ: RigPluginIntegrations, _ name: String) {
        let r = integ.invoke(Self.id, name)
        if (r["ok"] as? Bool) != true { bad.append("press \(name): \(r)") }
    }

    /// The first filled place from the plugin's "places [...]" line.
    private func placeOf(_ line: String?) -> Int? {
        guard let line, let d = line.dropFirst("places ".count).data(using: .utf8),
              let a = try? JSONSerialization.jsonObject(with: d) as? [[String: Any]] else { return nil }
        return a.first?["place"] as? Int
    }

    /// Each slot's meter peak, the most over `secs` (sampled every 50 ms in the main page: reading a slot's level
    /// subscribes its meter in the core's tick).
    private func levels(_ secs: Double, _ done: @escaping ([Double]) -> Void) {
        page("""
            const e = window.__rig.engine;
            if (typeof e.slotLevel !== 'function') return [];
            const most = new Array(16).fill(0);
            const end = performance.now() + \(Int(secs * 1000));
            while (performance.now() < end) {
              for (let i = 0; i < 16; i++) {
                const l = e.slotLevel(i);
                if (l && l.peak > most[i]) most[i] = l.peak;
              }
              await new Promise((r) => setTimeout(r, 50));
            }
            return most;
            """) { v in done((v as? [Any] ?? []).map { ($0 as? NSNumber)?.doubleValue ?? 0 }) }
    }

    static func rise(_ base: [Double], _ during: [Double]) -> [Double] {
        during.enumerated().map { i, x in max(0, x - (i < base.count ? base[i] : 0)) }
    }

    /// The core's held-note count (its tick's `held`) as the main page last saw it.
    private func held(_ done: @escaping (Int) -> Void) {
        page("const h = window.__rig.engine._held; return typeof h === 'number' ? h : -1;") { v in
            done((v as? NSNumber)?.intValue ?? -1)
        }
    }

    private func heldAbove(_ n: Int, _ timeout: TimeInterval, _ done: @escaping (Bool) -> Void) {
        let end = Date().addingTimeInterval(min(timeout, max(0, left)))
        func tick() {
            held { [self] h in
                if h > n { return done(true) }
                if Date() >= end { return done(false) }
                after(0.05, tick)
            }
        }
        tick()
    }

    private func heldZero(_ timeout: TimeInterval, _ done: @escaping (Bool, Int) -> Void) {
        let end = Date().addingTimeInterval(min(timeout, max(0, left)))
        func tick() {
            held { [self] h in
                if h == 0 { return done(true, 0) }
                if Date() >= end { return done(false, h) }
                after(0.05, tick)
            }
        }
        tick()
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

    private func after(_ s: TimeInterval, _ f: @escaping () -> Void) {
        DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: f)
    }

    private func page(_ body: String, _ done: @escaping (Any?) -> Void) {
        host.webView.callAsyncJavaScript(body, arguments: [:], in: nil, in: .page) { r in
            if case .success(let v) = r { done(v) } else { done(nil) }
        }
    }

    private func writePlugin() -> Bool {
        let exports = ["start", "placed", "unplaced", "long"].map { ["name": $0, "label": "Play test: \($0)"] }
        // minRig: this app's own version (like plugins-setflow), as the lane builds before MARKETING_VERSION is 2.2.0;
        // api 1.1 is what gates `play`
        let m: [String: Any] = ["api": "1.7", "id": Self.id, "name": "Selftest Play", "version": "1.0.0",
                                "kind": "integration", "minRig": plugins.rigVersion, "entry": "main.js",
                                "author": "Worship Rig self-test", "license": "MIT",
                                "permissions": ["read": ["song"], "play": true, "keys": true, "panel": true,
                                                "exports": exports],
                                "panel": ["title": "Play test"],
                                "integration": [String: Any]()]
        let js = (RigSelfTestPlugins.prelude + Self.body)
            .replacingOccurrences(of: "@ID@", with: Self.id).replacingOccurrences(of: "@VERSION@", with: "1.0.0")
        do {
            let fm = FileManager.default
            try? fm.removeItem(at: src)
            try fm.createDirectory(at: src, withIntermediateDirectories: true)
            try JSONSerialization.data(withJSONObject: m, options: [.sortedKeys])
                .write(to: src.appendingPathComponent("manifest.json"))
            try Data(js.utf8).write(to: src.appendingPathComponent("main.js"))
            return true
        } catch {
            return false
        }
    }

    /// The plugin's main.js (after the prelude, whose hello says API 1.0: this one says 1.7). Each export is one step;
    /// every answer and play.* event is logged.
    static let body = #"""
        const show = (r) => (r.ok ? 'ok ' + JSON.stringify(r.value) : 'refused ' + r.error.code);
        let place = 0;
        let now = 0;
        let t0 = 0;
        const at = (ahead) => now + (performance.now() - t0) / 1000 + ahead;
        const mark = (r) => {
          if (r.ok && r.value && typeof r.value.now === 'number') {
            now = r.value.now;
            t0 = performance.now();
          }
          return r;
        };
        const steps = {
          start: async () => log('start ' + show(mark(await call('play.start', {})))),
          placed: async () => log('placed ' + show(mark(await call('play.notes',
            { events: [{ at: at(0.1), note: 60, vel: 90, dur: 1.2, place }] })))),
          unplaced: async () => log('unplaced ' + show(mark(await call('play.notes',
            { events: [{ at: at(0.1), note: 64, vel: 90, dur: 1.2 }] })))),
          long: async () => {
            log('level ' + show(await call('play.level', { level: 0.5, secs: 0.1 })));
            log('long ' + show(mark(await call('play.notes',
              { events: [{ at: at(0.05), note: 67, vel: 60, dur: 20, place, fade: 0.05 }] }))));
          },
        };
        const base = window.__rigPlugin.receive;
        window.__rigPlugin.receive = (text) => {
          const m = JSON.parse(text);
          if (m.t === 'event') log('event ' + m.name + ' ' + JSON.stringify(m.data));
          if (m.t === 'call' && m.method === 'action.invoke') {
            const f = steps[m.args.name];
            send({ t: 'result', id: m.id, ok: true, value: null });
            if (f) f();
            return undefined;
          }
          return base.call(window.__rigPlugin, text);
        };
        onWelcome = async () => {
          const s = await call('rig.get', { what: 'song' });
          const places = s.ok && s.value && Array.isArray(s.value.places) ? s.value.places : [];
          if (places.length) place = places[0].place;
          await call('panel.set', { items: [{ type: 'button', id: 'other', label: 'Other', style: 'primary' },
            { type: 'choice', id: 'mood', label: 'Mood', value: 'rain', mini: true,
              options: [{ value: 'rain', label: 'Rain' }, { value: 'still', label: 'Still' }] },
            { type: 'button', id: 'go', label: 'Stop', mini: true }] });
          await call('keys.listen', { on: true });
          log('places ' + JSON.stringify(places));
        };
        send({ t: 'hello', api: '1.7', id: '@ID@', version: '@VERSION@' });

        """#
}
#endif
