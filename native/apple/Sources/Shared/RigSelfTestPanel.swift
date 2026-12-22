// REAL22 (Rig 2.2, plugin API 1.1 `panel` / `settings.set`, D68): the self-test's panel row, through the real app: a
// tiny panel plugin in its own hidden page, Swift's gate (RigPluginSession, RigPluginPanels, RigPlugins.saveSettings),
// the main page's plugin-panels.js and the mounted sidebar in WKWebView. RigSelfTestPlugins runs it after the play row.
//
//   plugins-panel  (required on a Mac; reported, not required, on CI: RigSelfTestCI.ciReportedRows) an integration
//                  with a toggle, a slider and a line of text installs and is approved as the sheet would:
//                    tab: Perform's sidebar gets its tab, and the tab shows the plugin's items (panel.set)
//                    input: a click on the toggle reaches the plugin (panel.input); it writes its setting with
//                      settings.set (the stored setting changes) and answers with panel.update (the line of text)
//                    form: Settings' own save (RigPlugins.saveSettings) reaches the plugin (settings.changed) and the
//                      tab's slider and text follow
//                    stopped: the tab says it isn't running and offers Start; Start runs it again, the stored settings
//                      are drawn
//                    removed: the tab goes
// The `pluginPanel` section of the JSON has what the tab showed at each step and the plugin's log.
#if os(macOS)
import Foundation
import WebKit

final class RigSelfTestPanel {
    private let host: RigHost
    private let report: RigSelfTestReport
    private let plugins: RigPlugins
    private let tmp: URL
    private let deadline: Date
    private let allow: (String) -> Void
    private var section: [String: Any] = [:]
    private var bad: [String] = []
    static let id = "org.selftest.panel"
    static let row = "plugins-panel"
    /// The row's budget: every step is one round trip (well under 0.1 s each); two starts and two stops.
    static let need: TimeInterval = 8

    init(host: RigHost, report: RigSelfTestReport, plugins: RigPlugins, tempRoot: URL, deadline: Date,
         allow: @escaping (String) -> Void) {
        self.host = host
        self.report = report
        self.plugins = plugins
        tmp = tempRoot
        self.deadline = deadline
        self.allow = allow
    }

    private var src: URL { tmp.appendingPathComponent("plugin-src/panel", isDirectory: true) }
    private var left: TimeInterval { deadline.timeIntervalSinceNow }
    private func ms(since t: Date) -> Double { (Date().timeIntervalSince(t) * 10000).rounded() / 10 }
    private func logs() -> [String] { plugins.runner(Self.id)?.logs ?? [] }

    func run(_ done: @escaping () -> Void) {
        let t = Date()
        guard left > Self.need else {
            report.check(Self.row, false, notRun: true,
                         "not run: \(Int(left)) s of the self-test's budget left, the row needs \(Int(Self.need))")
            return done()
        }
        guard host.pluginPanels != nil else {
            report.check(Self.row, false, "not run: no RigPluginPanels on the host")
            return done()
        }
        guard writePlugin() else {
            report.check(Self.row, false, "not run: the plugin could not be written")
            return done()
        }
        plugins.install(from: src) { [self] r in
            guard case .success = r else {
                report.check(Self.row, false, "not run: the panel plugin did not install: \(r)")
                return done()
            }
            allow(Self.id)
            plugins.setEnabled(Self.id, true)
            if let why = plugins.start(Self.id, user: true) { bad.append("start: \(why)") }
            stepTab { [self] in
                stepInput { [self] in
                    stepForm { [self] in
                        stepStopped { [self] in
                            stepRemoved { [self] in finish(t, done) }
                        }
                    }
                }
            }
        }
    }

    // MARK: steps

    private func stepTab(_ next: @escaping () -> Void) {
        // the tab, opened as a click on it does; what the sidebar showed before comes back at the end
        expect("tab", """
            const sb = window.__rig.views.perform && window.__rig.views.perform.sidebar;
            const tab = document.querySelector('[data-testid="v6-sb-tab-plugin:\(Self.id)"]');
            if (!sb || !tab) return { ok: false, why: sb ? 'no tab' : 'no sidebar' };
            if (!window.__panelBefore) window.__panelBefore = { tab: sb.tab };
            if (sb.tab !== 'plugin:\(Self.id)') tab.click();
            const s = read();
            return { ok: tab.textContent === 'Selftest' && s.on === 'false' && s.level === '2'
              && s.line === 'off at 2', ...s };
            """, next)
    }

    private func stepInput(_ next: @escaping () -> Void) {
        page("const b = document.querySelector('[data-testid=\"v6-plp-i-on\"]'); if (b) b.click(); return !!b;") {
            [self] _ in
            expect("input", """
                const s = read();
                return { ok: s.on === 'true' && s.line === 'on at 2', ...s };
                """) { [self] in
                poll(2, { [self] in stored("on") as? Bool == true }) { [self] ok in
                    if !ok { bad.append("input: settings.set never stored `on`: \(stored("on") ?? "nil")") }
                    if !logs().contains("input {\"id\":\"on\",\"value\":true}") {
                        bad.append("input: the plugin never saw it: \(logs().suffix(6))")
                    }
                    next()
                }
            }
        }
    }

    private func stepForm(_ next: @escaping () -> Void) {
        let r = plugins.saveSettings(Self.id, values: ["on": true, "level": 7], secrets: [:])
        if r["ok"] as? Bool != true { bad.append("form: \(r)") }
        expect("form", "const s = read(); return { ok: s.level === '7' && s.line === 'on at 7', ...s };", next)
    }

    private func stepStopped(_ next: @escaping () -> Void) {
        plugins.stop(Self.id, reason: RigPluginStopReason.user)
        expect("stopped", """
            const s = read();
            return { ok: /isn’t running/.test(s.off || '') && !!s.start && s.on === null, ...s };
            """) { [self] in
            page("const b = document.querySelector('[data-testid=\"v6-plp-start\"]'); if (b) b.click(); return !!b;") {
                [self] _ in
                expect("started again", """
                    const s = read();
                    return { ok: s.on === 'true' && s.level === '7' && s.line === 'on at 7', ...s };
                    """, next)
            }
        }
    }

    private func stepRemoved(_ next: @escaping () -> Void) {
        section["logs"] = Array(logs().suffix(30))
        plugins.remove(Self.id) { [self] e in
            if let e { bad.append("remove: \(e)") }
            expect("removed", """
                const ok = !document.querySelector('[data-testid="v6-sb-tab-plugin:\(Self.id)"]')
                  && !document.querySelector('[data-plugin="\(Self.id)"]');
                if (ok && window.__panelBefore) {
                  window.__rig.views.perform.sidebar.open(window.__panelBefore.tab);
                  delete window.__panelBefore;
                }
                return { ok };
                """, next)
        }
    }

    private func finish(_ t: Date, _ done: @escaping () -> Void) {
        section["ms"] = ms(since: t)
        report.set("pluginPanel", section)
        report.check(Self.row, bad.isEmpty, ms: ms(since: t), bad.isEmpty
            ? "a plugin's tab in Perform's sidebar with its items; a click reached it, settings.set stored the "
                + "setting; a save in Settings reached the tab; stopped it says so, Start ran it again; removed, the tab is gone"
            : bad.joined(separator: "; "))
        done()
    }

    // MARK: helpers

    private func stored(_ key: String) -> Any? {
        (plugins.settingsView(Self.id)["values"] as? [String: Any])?[key]
    }

    /// What the open tab shows, for each step's script.
    private static let read = """
        const q = (s) => document.querySelector('[data-plugin="\(id)"] [data-testid="v6-plp-' + s + '"]');
        const read = () => {
          // its range is Rig's own; its words are the value
          const level = q('i-level') && q('i-level').querySelector('input');
          return {
            on: q('i-on') ? q('i-on').getAttribute('aria-pressed') : null,
            level: level ? level.getAttribute('aria-valuetext') : null,
            line: q('i-line') ? q('i-line').textContent.trim() : null,
            off: q('off') ? q('off').textContent.trim() : null,
            start: q('start') ? q('start').textContent.trim() : null,
          };
        };

        """

    /// A failed step: the tabs plugin-panels.js holds, which one is open, and what the sidebar's panel says.
    private static let why = """
        const p = await window.__rig.pluginPanels;
        const el = document.querySelector('[data-plugin="\(id)"]');
        const sb = window.__rig.views.perform && window.__rig.views.perform.sidebar;
        return JSON.stringify({ entries: p ? p.entries() : null, tab: sb ? sb.tab : null,
          panel: el ? el.innerText : null, seen: document.visibilityState });
        """

    /// `body` (which returns {ok, ...}) on the main page until it is ok, 3 s at most; else the step failed.
    private func expect(_ name: String, _ body: String, _ next: @escaping () -> Void) {
        let end = Date().addingTimeInterval(max(0, min(3, left)))
        func tick() {
            page(Self.read + body) { [self] v in
                let d = v as? [String: Any]
                if d?["ok"] as? Bool == true || Date() >= end {
                    section[name] = d ?? NSNull()
                    if d?["ok"] as? Bool == true { return next() }
                    return page(Self.why) { [self] w in // what the page has, for the report
                        section["\(name)-page"] = w ?? NSNull()
                        bad.append("\(name): the page shows \(v ?? "nothing"), has \(w ?? "nothing")")
                        next()
                    }
                }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) { tick() }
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

    private func page(_ body: String, _ done: @escaping (Any?) -> Void) {
        host.webView.callAsyncJavaScript(body, arguments: [:], in: nil, in: .page) { r in
            switch r {
            case .success(let v): done(v)
            case .failure(let e):
                done("error: \((e as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? e.localizedDescription)")
            }
        }
    }

    private func writePlugin() -> Bool {
        let settings: [[String: Any]] = [
            ["key": "on", "type": "bool", "label": "On", "default": false],
            ["key": "level", "type": "number", "label": "Level", "min": 0, "max": 10, "default": 2],
        ]
        let m: [String: Any] = ["api": "1.1", "id": Self.id, "name": "Selftest Panel", "version": "1.0.0",
                                "kind": "integration", "minRig": plugins.rigVersion, "entry": "main.js",
                                "author": "Worship Rig self-test", "license": "MIT", "permissions": ["panel": true],
                                "panel": ["title": "Selftest"], "integration": [String: Any](), "settings": settings]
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

    /// The plugin's main.js (after the prelude, whose hello says API 1.0: this one says 1.1).
    static let body = #"""
        let s = { on: false, level: 2 };
        const text = () => (s.on ? 'on' : 'off') + ' at ' + s.level;
        const base = window.__rigPlugin.receive;
        const draw = async () => {
          await call('panel.update', { id: 'on', props: { value: s.on } });
          await call('panel.update', { id: 'level', props: { value: s.level } });
          await call('panel.update', { id: 'line', props: { text: text() } });
        };
        window.__rigPlugin.receive = (raw) => {
          const m = JSON.parse(raw);
          if (m.t === 'event' && m.name === 'panel.input') {
            log('input ' + JSON.stringify({ id: m.data.id, value: m.data.value })); // Swift's key order varies
            call('settings.set', { values: { [m.data.id]: m.data.value } })
              .then((r) => log('settings.set ' + (r.ok ? 'ok' : r.error.code)));
          }
          if (m.t === 'event' && m.name === 'settings.changed') {
            s = m.data;
            draw();
          }
          return base.call(window.__rigPlugin, raw);
        };
        onWelcome = async (m) => {
          s = m.settings;
          const r = await call('panel.set', { items: [
            { type: 'toggle', id: 'on', label: 'On', value: s.on },
            { type: 'slider', id: 'level', label: 'Level', min: 0, max: 10, step: 1, value: s.level },
            { type: 'text', id: 'line', text: text() },
          ] });
          log('panel.set ' + (r.ok ? 'ok' : r.error.code));
        };
        send({ t: 'hello', api: '1.1', id: '@ID@', version: '@VERSION@' });

        """#
}
#endif
