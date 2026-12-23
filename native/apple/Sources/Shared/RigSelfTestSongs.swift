// SONGMAKE (Rig 2.5, plugin API 1.4 `songs`): the self-test's songs row, through the real app: a tiny plugin, Swift's gate
// (RigPluginSession, RigPluginSongs), the main page's plugin-songs.js over the real store and the core's own instrument
// list. RigSelfTestPlugins runs it after the sounds row.
//
//   plugins-songs  (required on a Mac; reported, not required, on CI: RigSelfTestCI.ciReportedRows)
//                  find: instruments.find answers Rig's own pads, by kind and by name
//                  make: a song in the library, marked, with the instrument asked for, a missing one replaced and reported;
//                    the song on Perform, the setlists and every other song stay as they were
//                  edited: a level the user moves: the next songs.make answers `edited`; `force` is refused without the
//                    user's input, and replaces it with it; the toast's Undo brings the user's level back
//                  read: songs.read has that level, and sent back to songs.make with `force` it is the same song
//                  remove: `edited` while it is, then gone; the library is byte for byte what it was
// The `pluginSongs` section of the JSON has the plugin's log.
#if os(macOS)
import Foundation
import WebKit

final class RigSelfTestSongs {
    private let host: RigHost
    private let report: RigSelfTestReport
    private let plugins: RigPlugins
    private let tmp: URL
    private let deadline: Date
    private let allow: (String) -> Void
    private var section: [String: Any] = [:]
    private var bad: [String] = []
    static let id = "org.selftest.songs"
    static let row = "plugins-songs"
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

    private var src: URL { tmp.appendingPathComponent("plugin-src/songs", isDirectory: true) }
    private var left: TimeInterval { deadline.timeIntervalSinceNow }
    private func logs() -> [String] { plugins.runner(Self.id)?.logs ?? [] }

    func run(_ done: @escaping () -> Void) {
        let t = Date()
        guard left > Self.need else {
            report.check(Self.row, false, notRun: true,
                         "not run: \(Int(left)) s of the self-test's budget left, the row needs \(Int(Self.need))")
            return done()
        }
        guard let integ = host.pluginIntegrations, host.pluginSongs != nil, writePlugin() else {
            report.check(Self.row, false, "not run: no RigPluginSongs on the host, or the plugin could not be written")
            return done()
        }
        plugins.install(from: src) { [self] r in
            guard case .success = r else {
                report.check(Self.row, false, "not run: the songs plugin did not install: \(r)")
                return done()
            }
            allow(Self.id)
            // what the library was, to compare with at the end
            page("before", "window.__songsBefore = lib(); return { ok: !!window.__songsBefore };") { [self] in
                plugins.setEnabled(Self.id, true)
                if let why = plugins.start(Self.id, user: true) { bad.append("start: \(why)") }
                steps(integ, Self.script[...]) { [self] in
                    plugins.remove(Self.id) { [self] _ in finish(t, done) }
                }
            }
        }
    }

    private enum Step {
        /// Press the plugin's button; its next log line starts with this.
        case press(String, String)
        case input
        /// A script on the main page that must answer {ok: true}.
        case page(String, String)
        case started(String)
    }
    private static let script: [Step] = [
        .started("find ok synth:warm-pad Warm Pad pad Worship Rig; kind pad: true"),
        .press("make", "make ok created missing 1 kind"),
        .page("made", """
            const s = mine();
            const now = lib();
            return { ok: !!s && s.pluginMade.name === 'Selftest Songs' && s.patch.slots[0].instrument.id === 'warm-pad'
              && s.patch.slots[0].gain === 0.4 && !!s.patch.slots[1] && s.tempo === 71 && s.hearIn === 2
              && without(now, s.id) === window.__songsBefore, song: s };
            """),
        .page("move a level", """
            const s = mine();
            return { ok: window.__rig.store.set(`songs.${s.id}.patch.slots.0.gain`, 0.25) };
            """),
        .press("make", "make edited"),
        .press("force", "force refused"),
        .input,
        .press("force", "force ok"),
        .page("replaced", "return { ok: mine().patch.slots[0].gain === 0.4 };"),
        .page("undo", """
            const b = [...document.querySelectorAll('#toasts .toast')].filter((t) => /Selftest Songs updated/.test(t.textContent))
              .map((t) => t.querySelector('button')).pop();
            if (b) b.click();
            return { ok: !!b && mine().patch.slots[0].gain === 0.25, toasts: document.getElementById('toasts').innerText };
            """),
        .press("read", "read edited 0.25 D 71"),
        .input,
        .press("back", "back ok"),
        .page("sent back", "return { ok: mine().patch.slots[0].gain === 0.25 };"),
        .page("move it again", """
            return { ok: window.__rig.store.set(`songs.${mine().id}.patch.slots.0.gain`, 0.26) };
            """),
        .press("remove", "remove edited"),
        .page("and back", """
            return { ok: window.__rig.store.set(`songs.${mine().id}.patch.slots.0.gain`, 0.25) };
            """),
        .press("remove", "remove ok"),
        .page("as before", "return { ok: !mine() && lib() === window.__songsBefore };"),
        // LAST28: many songs at once are one message on the page, with one Undo for all
        .page("one message for many", """
            const from = { plugin: 'org.selftest.many', name: 'Selftest Many' };
            for (let i = 1; i <= 6; i += 1) {
              await window.__rigShell.pluginSongs(from, { op: 'make',
                args: { name: `Selftest many ${i}`, song: { places: [{ instrument: [{ kind: 'pad' }] }] } } });
            }
            const up = [...document.querySelectorAll('#toasts .toast:not(.leaving)')].filter((t) => /Selftest Many/.test(t.textContent));
            const said = up.map((t) => t.querySelector('.toast-msg').textContent);
            up[0]?.querySelector('button')?.click();
            return { ok: said.length === 1 && said[0] === 'Selftest Many added 6 songs' && lib() === window.__songsBefore, said };
            """),
    ]

    private func steps(_ integ: RigPluginIntegrations, _ rest: ArraySlice<Step>, _ done: @escaping () -> Void) {
        guard let s = rest.first else { return done() }
        let next = { [self] in steps(integ, rest.dropFirst(), done) }
        switch s {
        case .input:
            plugins.runner(Self.id)?.userInput() // as a click on the plugin's panel
            next()
        case .started(let line): wait(0, line, next)
        case .page(let name, let body): page(name, body, next)
        case .press(let button, let line):
            let n = logs().count
            let r = integ.invoke(Self.id, button)
            if (r["ok"] as? Bool) != true { bad.append("press \(button): \(r)") }
            // half a second a press: Rig's own bucket for songs.make and .remove (2 a second)
            wait(n, line) { DispatchQueue.main.asyncAfter(deadline: .now() + 0.3, execute: next) }
        }
    }

    private func finish(_ t: Date, _ done: @escaping () -> Void) {
        let ms = (Date().timeIntervalSince(t) * 10000).rounded() / 10
        section["ms"] = ms
        report.set("pluginSongs", section)
        report.check(Self.row, bad.isEmpty, ms: ms, bad.isEmpty
            ? "a plugin's song made, marked and removed; the user's level kept (edited), replaced only on their input, back "
                + "with Undo; read and sent back the same; the rest of the library untouched"
            : bad.joined(separator: "; "))
        done()
    }

    // MARK: helpers

    /// A log line after the first `n` that starts with `line`.
    private func wait(_ n: Int, _ line: String, _ next: @escaping () -> Void) {
        let end = Date().addingTimeInterval(max(0, min(4, left)))
        func tick() {
            let l = logs()
            if l.dropFirst(n).contains(where: { $0.hasPrefix(line) }) { section["logs"] = l; return next() }
            if Date() >= end {
                section["logs"] = l
                bad.append("no “\(line)”: \(l.dropFirst(n).suffix(4))")
                return next()
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) { tick() }
        }
        tick()
    }

    private static let lib = """
        const { store } = window.__rig;
        const mine = () => Object.values(store.get().songs).find((s) => s.plugin === '\(id)');
        const lib = () => {
          const { songs, songOrder, setlists, setlistOrder, settings } = store.get();
          return JSON.stringify({ songs, songOrder, setlists, setlistOrder, now: settings.currentSongId });
        };
        const without = (text, id) => {
          const o = JSON.parse(text);
          delete o.songs[id];
          o.songOrder = o.songOrder.filter((x) => x !== id);
          return JSON.stringify(o);
        };

        """
    private func page(_ name: String, _ body: String, _ next: @escaping () -> Void) {
        host.webView.callAsyncJavaScript(Self.lib + body, arguments: [:], in: nil, in: .page) { [self] r in
            switch r {
            case .success(let v):
                if (v as? [String: Any])?["ok"] as? Bool != true { bad.append("\(name): \(v)") }
            case .failure(let e):
                bad.append("\(name): \((e as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? e.localizedDescription)")
            }
            next()
        }
    }

    private func writePlugin() -> Bool {
        let exports = ["make", "force", "read", "back", "remove"].map { ["name": $0, "label": "Songs test: \($0)"] }
        let m: [String: Any] = [
            "api": "1.4", "id": Self.id, "name": "Selftest Songs", "version": "1.0.0", "kind": "integration",
            "minRig": plugins.rigVersion, "entry": "main.js", "author": "Worship Rig self-test", "license": "MIT",
            "permissions": ["songs": true, "exports": exports] as [String: Any], "integration": [String: Any](),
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
            return true
        } catch {
            return false
        }
    }

    static let body = #"""
        const name = 'Selftest Harbour';
        const song = { key: 'D', tempo: 71, places: [
          { instrument: [{ id: 'synth:warm-pad' }], level: 0.4, sends: { reverb: 0.5 } },
          { instrument: [{ name: 'Selftest Nose Flute' }, { kind: 'pad' }], level: 0.3 },
        ], fx: { reverb: { size: 0.8 } } };
        let last = null; // songs.read's answer
        const say = (what, r, more = '') => log(what + ' ' + (r.ok ? 'ok' + more : r.error.code));
        const steps = {
          make: async () => {
            const r = await call('songs.make', { name, song });
            const v = r.ok ? r.value : null;
            say('make', r, v && ` ${v.created ? 'created' : 'replaced'} missing ${v.missing.length} ${v.missing[0]?.used?.by}`);
          },
          force: async () => say('force', await call('songs.make', { name, song, force: true })),
          read: async () => {
            const l = await call('songs.list', {});
            const r = await call('songs.read', { id: l.value.songs[0].id });
            last = r.value;
            log(`read ${last.edited ? 'edited' : 'plain'} ${last.song.places[0].level} ${last.song.key} ${last.song.tempo}`);
          },
          back: async () => say('back', await call('songs.make', { name, song: last.song, force: true })),
          remove: async () => say('remove', await call('songs.remove', { id: last.id })),
        };
        const base = window.__rigPlugin.receive;
        window.__rigPlugin.receive = (text) => {
          const m = JSON.parse(text);
          if (m.t === 'call' && m.method === 'action.invoke') {
            const f = steps[m.args.name];
            send({ t: 'result', id: m.id, ok: true, value: null });
            if (f) f();
            return undefined;
          }
          return base.call(window.__rigPlugin, text);
        };
        onWelcome = async () => {
          const one = await call('instruments.find', { name: 'WARM pad', limit: 1 });
          const i = one.ok ? one.value.instruments[0] : {};
          const all = await call('instruments.find', { kind: 'pad' });
          log(`find ${one.ok ? 'ok' : one.error.code} ${i.id} ${i.name} ${i.kind} ${i.pack}; kind pad: `
            + (all.ok && all.value.instruments.length > 2 && all.value.instruments.every((x) => x.kind === 'pad')));
        };
        send({ t: 'hello', api: '1.4', id: '@ID@', version: '@VERSION@' });

        """#
}
#endif
