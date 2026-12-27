// SURROUND (Rig 2.5, plugin API 1.4, D75): the self-test's surround row, through the real app: a tiny plugin with a spot and
// a tone, Swift's gate, the main page's setting, the core's field and the null output. RigSelfTestPlugins runs it after the
// sounds row.
//
//   plugins-surround  (required on a Mac; reported, not required, on CI: RigSelfTestCI.ciReportedRows)
//                     start: caps.surround is there and off; play.spots takes a spot; a note in one that isn't there is refused
//                     off: a tone placed at the right comes out of both sides alike
//                     set: refused without the user's input; right after it, Speakers: the tone is on the right
//                       (surround.changed {speakers}); it is Rig's own setting, kept for the output in use
//                     low: in low-resource mode a press of Headphones is Headphones (surround.changed {headphones})
//                     mono: Mono output turns it off (surround.changed {off}, both sides alike); a press turns that off
// The `pluginSurround` section of the JSON has the peaks of both sides and the plugin's log.
#if os(macOS)
import AudioToolbox
import Foundation
import WebKit

final class RigSelfTestSurround {
    private let host: RigHost
    private let report: RigSelfTestReport
    private let plugins: RigPlugins
    private let tmp: URL
    private let deadline: Date
    private let allow: (String) -> Void
    private var section: [String: Any] = [:]
    private var bad: [String] = []
    static let id = "org.selftest.surround"
    static let row = "plugins-surround"
    static let need: TimeInterval = 10

    init(host: RigHost, report: RigSelfTestReport, plugins: RigPlugins, tempRoot: URL, deadline: Date,
         allow: @escaping (String) -> Void) {
        self.host = host
        self.report = report
        self.plugins = plugins
        tmp = tempRoot
        self.deadline = deadline
        self.allow = allow
    }

    private var src: URL { tmp.appendingPathComponent("plugin-src/surround", isDirectory: true) }
    private var left: TimeInterval { deadline.timeIntervalSinceNow }
    private func logs() -> [String] { plugins.runner(Self.id)?.logs ?? [] }

    func run(_ done: @escaping () -> Void) {
        let t = Date()
        guard left > Self.need else {
            report.check(Self.row, false, notRun: true,
                         "not run: \(Int(left)) s of the self-test's budget left, the row needs \(Int(Self.need))")
            return done()
        }
        guard let integ = host.pluginIntegrations, host.pluginSurround != nil, writePlugin() else {
            report.check(Self.row, false, "not run: no RigPluginSurround on the host, or the plugin could not be written")
            return done()
        }
        plugins.install(from: src) { [self] r in
            guard case .success = r else {
                report.check(Self.row, false, "not run: the surround plugin did not install: \(r)")
                return done()
            }
            allow(Self.id)
            plugins.setEnabled(Self.id, true)
            // the player has been quiet for less than 2 s after the sounds row: a session may start all the same
            plugins.store.setPlayUnder(Self.id, true)
            if let why = plugins.start(Self.id, user: true) { bad.append("start: \(why)") }
            wait("ready ", "start") { [self] in
                let line = logs().last { $0.hasPrefix("ready ") } ?? ""
                for want in [#""mode":"off""#, #""spots":16"#, "spots ok {\"spots\":1}", "tone ok", "lost invalid"]
                where !line.contains(want) { bad.append("start: no \(want) in “\(line)”") }
                stepOff(integ) { [self] in stepSet(integ) { [self] in stepLow(integ) { [self] in stepMono(integ) { [self] in
                    finish(t, done)
                } } } }
            }
        }
    }

    // MARK: steps

    private func stepOff(_ integ: RigPluginIntegrations, _ next: @escaping () -> Void) {
        sides(0.5) { [self] l, r in
            section["off"] = [l, r]
            if l < 0.02 || abs(r - l) > 0.25 * max(l, r) { bad.append("off: the sides give \(l) and \(r)") }
            press(integ, "speakers")
            wait("set refused refused", "surround.set without the user's input", next)
        }
    }

    private func stepSet(_ integ: RigPluginIntegrations, _ next: @escaping () -> Void) {
        plugins.runner(Self.id)?.userInput() // as a click on the plugin's panel
        press(integ, "speakers")
        wait(#"event surround.changed {"mode":"speakers"}"#, "surround.set") { [self] in
            if !logs().contains(#"set ok {"mode":"speakers"}"#) { bad.append("surround.set: \(logs().suffix(3))") }
            after(0.4) { [self] in
                sides(0.5) { [self] l, r in
                    section["speakers"] = [l, r]
                    if r < 1.5 * l { bad.append("speakers: the tone at the right gives \(l) left and \(r) right") }
                    page("const c = window.__rig.controller, s = c.surroundState(); "
                         + "return [s.choice, (window.__rig.store.get().settings.surround || {})[s.deviceId] ?? ''];") {
                        [self] v in
                        if (v as? [String]) != ["speakers", "speakers"] { bad.append("the setting: \(v ?? "-")") }
                        next()
                    }
                }
            }
        }
    }

    private func stepLow(_ integ: RigPluginIntegrations, _ next: @escaping () -> Void) {
        page("window.__rig.controller.setLowResource(true); return 1;") { [self] _ in
            plugins.runner(Self.id)?.userInput()
            press(integ, "headphones")
            wait(#"event surround.changed {"mode":"headphones"}"#, "Headphones in low-resource mode") { [self] in
                page("""
                    const c = window.__rig.controller, s = c.surroundState(), low = c.status.lowResource;
                    c.setLowResource(false);
                    return [String(low), s.choice, s.mode];
                    """) { [self] v in
                    if (v as? [String]) != ["true", "headphones", "headphones"] { bad.append("low: \(v ?? "-")") }
                    next()
                }
            }
        }
    }

    private func stepMono(_ integ: RigPluginIntegrations, _ next: @escaping () -> Void) {
        page("window.__rig.store.set('settings.monoOutput', true); return 1;") { [self] _ in
            wait(#"event surround.changed {"mode":"off"}"#, "Mono output") { [self] in
                after(0.4) { [self] in
                    sides(0.4) { [self] l, r in
                        section["mono"] = [l, r]
                        if l < 0.02 || abs(r - l) > 0.05 * max(l, r) { bad.append("mono: the sides give \(l) and \(r)") }
                        plugins.runner(Self.id)?.userInput()
                        press(integ, "headphones")
                        wait(#"set ok {"mode":"headphones"}"#, "surround.set under Mono output", from: 1) { [self] in
                            page("""
                                const { store, controller } = window.__rig;
                                const now = [String(store.get().settings.monoOutput), controller.surroundState().mode];
                                store.set('settings.monoOutput', false);
                                controller.setSurround('off');
                                return now;
                                """) { [self] v in
                                if (v as? [String]) != ["false", "headphones"] { bad.append("mono: a press gives \(v ?? "-")") }
                                next()
                            }
                        }
                    }
                }
            }
        }
    }

    private func finish(_ t: Date, _ done: @escaping () -> Void) {
        if plugins.runner(Self.id)?.state == .running { plugins.stop(Self.id, reason: RigPluginStopReason.user) }
        let ms = (Date().timeIntervalSince(t) * 10000).rounded() / 10
        section["ms"] = ms
        if !bad.isEmpty { section["logs"] = Array(logs().suffix(30)) }
        report.set("pluginSurround", section)
        report.check(Self.row, bad.isEmpty, ms: ms, bad.isEmpty
            ? "a tone placed at the right: both sides alike while off, on the right with Speakers "
                + "(\(section["speakers"] ?? [])), both alike under Mono output, which a press turns off; Headphones in low-resource mode; surround.set only after "
                + "the user's input"
            : bad.joined(separator: "; "))
        done()
    }

    // MARK: helpers

    private func press(_ integ: RigPluginIntegrations, _ name: String) {
        let r = integ.invoke(Self.id, name)
        if (r["ok"] as? Bool) != true { bad.append("press \(name): \(r)") }
    }

    /// The plugin's log has a line that begins with `prefix`, after the first `from` of them.
    private func wait(_ prefix: String, _ what: String, from: Int = 0, _ next: @escaping () -> Void) {
        let end = Date().addingTimeInterval(max(0, min(4, left)))
        func tick() {
            if logs().filter({ $0.hasPrefix(prefix) }).count > from { return next() }
            if Date() >= end {
                bad.append("\(what): no “\(prefix)”: \(logs().suffix(4))")
                return next()
            }
            after(0.03, tick)
        }
        tick()
    }

    /// The most each side of the output gave over `secs` (the core's own meter, as the page hears it): the tone (0.3 of full
    /// scale) over what the song itself has sounding, about 0.1 as the sounds row measures it.
    private func sides(_ secs: Double, _ done: @escaping (Double, Double) -> Void) {
        page("""
            const e = window.__rig.engine, most = [0, 0];
            const at = (m) => { for (const c of [0, 1]) most[c] = Math.max(most[c], Number(m.out?.[c]) || 0); };
            const was = e._onTick;
            e._onTick = function (m) { at(m); return was.call(this, m); };
            await new Promise((r) => setTimeout(r, \(Int(secs * 1000))));
            e._onTick = was;
            return most;
            """) { v in
            let a = (v as? [Any] ?? []).map { ($0 as? NSNumber)?.doubleValue ?? 0 }
            done(a.count == 2 ? a[0] : 0, a.count == 2 ? a[1] : 0)
        }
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
        let m: [String: Any] = [
            "api": "1.4", "id": Self.id, "name": "Selftest Surround", "version": "1.0.0", "kind": "integration",
            "minRig": plugins.rigVersion, "entry": "main.js", "author": "Worship Rig self-test", "license": "MIT",
            "permissions": ["play": true, "sounds": true,
                            "exports": [["name": "speakers", "label": "Surround test: speakers"],
                                        ["name": "headphones", "label": "Surround test: headphones"]]] as [String: Any],
            "integration": [String: Any](),
            "sounds": [["id": "tone", "file": "tone.wav", "label": "Tone", "loop": true]],
        ]
        let js = (RigSelfTestPlugins.prelude + Self.body)
            .replacingOccurrences(of: "@ID@", with: Self.id).replacingOccurrences(of: "@VERSION@", with: "1.0.0")
        do {
            let fm = FileManager.default
            try? fm.removeItem(at: src)
            try fm.createDirectory(at: src, withIntermediateDirectories: true)
            try JSONSerialization.data(withJSONObject: m, options: [.sortedKeys])
                .write(to: src.appendingPathComponent("manifest.json"))
            try Data(js.utf8).write(to: src.appendingPathComponent("main.js"))
        } catch {
            return false
        }
        return RigSelfTestSounds.tone(src.appendingPathComponent("tone.wav"), hz: 880, sec: 3,
                                      format: kAudioFormatLinearPCM)
    }

    static let body = #"""
        const show = (r) => (r.ok ? 'ok ' + JSON.stringify(r.value) : 'refused ' + r.error.code);
        const base = window.__rigPlugin.receive;
        window.__rigPlugin.receive = (text) => {
          const m = JSON.parse(text);
          if (m.t === 'event') log('event ' + m.name + ' ' + JSON.stringify(m.data));
          if (m.t === 'call' && m.method === 'action.invoke') {
            send({ t: 'result', id: m.id, ok: true, value: null });
            call('surround.set', { mode: m.args.name }).then((r) => log('set ' + show(r)));
            return undefined;
          }
          return base.call(window.__rigPlugin, text);
        };
        onWelcome = async () => {
          const s = await call('play.start', {});
          const p = await call('play.spots', { spots: [{ id: 'right', az: 90 }] });
          const lost = await call('play.notes', { events: [{ at: 0, note: 60, vel: 60, dur: 0.1, spot: 'left' }] });
          const t = await call('sounds.play', { id: 'tone', gain: 1, fade: 0, pos: { az: 90, dist: 'near' } });
          log('ready ' + JSON.stringify(s.ok ? s.value.caps.surround || null : s.error) + ' spots ' + show(p)
            + ' tone ' + show(t) + ' lost ' + (lost.ok ? 'ok' : lost.error.code));
        };
        send({ t: 'hello', api: '1.4', id: '@ID@', version: '@VERSION@' });

        """#
}
#endif
