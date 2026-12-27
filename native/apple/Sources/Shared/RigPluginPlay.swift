// PLAYNOTES (Rig 2.2, plugin API 1.1, the `play` permission): a plugin's notes, on the user's own instruments.
// macOS only. Made with RigPlugins (RigHost.attachPlugins).
//
//   play.start / play.notes / play.stop ─▶ RigPluginSession (the `play` grant, its buckets, RigPluginPlayPolicy's
//       static checks) ─▶ here ─▶ the main page: __rigShell.pluginPlay(from, req) (plugin-actions.js
//       createPlayHost: Rig's caps again, the queue, controller.pluginNote with engine times; the only way the notes
//       reach the engine)
//   the page's events (play.stopped / play.released / play.player) ─▶ rigShell `pluginPlayEvent` ─▶ the plugin
//   a run that ends (Stop, Pause all plugins, disable, remove, update, revocation, a crash, quit) ─▶ {op:'end'}:
//       every note it started is released at once (the session's `stopping` already refuses new play calls)
//   "Keep playing quietly while I play" (rigShell `pluginSetPlayUnder`, RigPluginStore.playUnder) ─▶ stamped on
//       every call as `from.under`, and sent as {op:'config'} to a session that is playing
//
// `from` is made here (the plugin's id, its run's session number, the user's choice), never from the message. Safe
// start (⌥ at launch) starts no plugin, so nothing can play.
#if os(macOS)
import Foundation
import WebKit

final class RigPluginPlay: NSObject, RigShellFeature {
    let methods: [String] = ["pluginPlayEvent", "pluginSetPlayUnder"]
    weak var plugins: RigPlugins?
    /// The runs that have a play session open on the page, or have had one.
    private var runs = RigPluginPlayRuns()
    var playing: [String: Int] { runs.playing }
    /// SOUNDS (D71): the same choice holds for a plugin's recordings (RigPluginSounds).
    var underChanged: ((String, Bool) -> Void)?
    /// PLUGCARD (D81): a session began or ended (why: the page's reason, nil = the plugin's own call).
    var sounding: ((String, String?) -> Void)?
    /// For the self-test and LANE.md.
    private(set) var stats: [String: Int] = [:]
    private func bump(_ k: String, _ n: Int = 1) { stats[k, default: 0] += n }
    /// The events the page may send a plugin.
    static let events: Set<String> = ["play.stopped", "play.released", "play.player"]

    init(plugins: RigPlugins) {
        self.plugins = plugins
        super.init()
        for m in RigPluginPlayPolicy.methods.sorted() {
            plugins.extraMethods[m] = { [weak self] r, method, args, done in
                guard let self else { return done(.failure(RigPluginCallError(code: "failed", message: "not ready"))) }
                self.call(r, method, args as? [String: Any] ?? [:], done)
            }
        }
        let events = plugins.runEvent
        plugins.runEvent = { [weak self] r, name in
            events?(r, name)
            self?.runEvent(r, name)
        }
    }

    private func from(_ r: RigPluginRunner) -> [String: Any] {
        ["plugin": r.id, "session": r.runSession, "under": plugins?.store.playUnder(r.id) ?? false]
    }

    private func call(_ r: RigPluginRunner, _ method: String, _ a: [String: Any],
                      _ done: @escaping (Result<Any, RigPluginCallError>) -> Void) {
        guard r.state == .running else {
            return done(.failure(RigPluginCallError(code: "stopped", message: "the plugin is not running")))
        }
        var req: [String: Any] = ["op": String(method.dropFirst(5))] // start | notes | stop | level | spots
        if method == "play.notes" { req["events"] = a["events"] ?? [] }
        if method == "play.spots" { for k in ["spots", "secs"] { if let v = a[k] { req[k] = v } } }
        if method == "play.level" { for k in ["place", "level", "secs", "cut", "room"] { if let v = a[k] { req[k] = v } } }
        if method == "play.start", let v = a["away"] { req["away"] = v } // AFTERGLOW (API 1.7)
        bump(method)
        let session = r.runSession
        let id = r.id
        page(from(r), req) { [weak self] v in
            guard let self else { return }
            guard let v, (v["ok"] as? Bool) == true else {
                let code = RigPluginError.code(v?["error"] as? String)
                let msg = (v?["message"] as? String).map { RigPluginText.display($0, max: 200) } ?? "\(method): \(code)"
                self.bump("refused.\(code)")
                // a `rate-limited` (the page's caps: density, notes at once, notes waiting) counts toward the
                // suspension as the session's own buckets do: the runner applies handlerRefused (api.md §12)
                return done(.failure(RigPluginCallError(code: code, message: msg)))
            }
            switch method {
            case "play.start":
                self.runs.started(id, session)
                self.sounding?(id, nil)
                let page = v["value"] as? [String: Any] ?? [:]
                done(.success(RigPluginPlayPolicy.startAnswer(page)))
            case "play.stop":
                self.runs.closed(id)
                self.sounding?(id, nil)
                done(.success(NSNull()))
            default:
                done(.success(v["value"] ?? NSNull()))
            }
        }
    }

    private func runEvent(_ r: RigPluginRunner, _ name: String) {
        switch name {
        case "stopping", "stopped", "failed", "suspended", "restarting":
            // the run is going: release every note it started now (Pause all plugins and the rest come this way)
            guard runs.ended(r.id) else { return }
            bump("ended")
            page(["plugin": r.id, "session": r.runSession], ["op": "end"]) { _ in }
        default:
            break
        }
    }

    /// PAUSEKEY (D116): the Mac's pause key. What `id` plays fades away and it hears play.stopped {reason: fade}, from the
    /// page as at a Fade out. `done`: whether the page took it. False: it has no session open.
    func fade(_ id: String, secs: Double, _ done: @escaping (Bool) -> Void) -> Bool {
        guard let session = playing[id] else { return false }
        bump("faded")
        page(["plugin": id, "session": session], ["op": "fade", "secs": secs]) { done($0?["ok"] as? Bool == true) }
        return true
    }

    /// PAUSEKEY: a plugin that waits for the player to finish hears the same, as after a Fade out: it stays quiet until it is
    /// started again.
    func rest(_ id: String) {
        guard let session = runs.heard[id], playing[id] == nil, let r = plugins?.runner(id), r.runSession == session,
              r.state == .running else { return }
        bump("rested")
        r.deliver(["v": 1, "t": "event", "name": "play.stopped", "data": ["reason": "fade"]])
    }

    /// The main page reloaded (RigHost.pageDidCommit): its play sessions are gone with it, and the core released
    /// every note (`play panic`). Each plugin that plays, or waits to play again, is told.
    func pageReloaded() {
        guard let pl = plugins else { return }
        for (id, session) in runs.reloaded() {
            if let r = pl.runner(id), r.runSession == session, r.state == .running {
                r.deliver(["v": 1, "t": "event", "name": "play.stopped", "data": ["reason": "page"]])
            }
            sounding?(id, "page")
        }
    }

    private func page(_ from: [String: Any], _ req: [String: Any], _ done: @escaping ([String: Any]?) -> Void) {
        guard let wv = plugins?.host?.webView else { return done(nil) }
        var answered = false
        let once = { (v: [String: Any]?) in
            guard !answered else { return }
            answered = true
            done(v)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + (plugins?.limits.actTimeout ?? 10)) { once(nil) }
        wv.callAsyncJavaScript(
            "const s = window.__rigShell; if (!s || typeof s.pluginPlay !== 'function') return null; "
                + "return await s.pluginPlay(from, req);",
            arguments: ["from": from, "req": req], in: nil, in: .page) { res in
            if case .success(let v) = res { once(v as? [String: Any]) } else { once(nil) }
        }
    }

    // MARK: rigShell

    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        switch m {
        case "pluginPlayEvent":
            // ATTACK (2.4): PANIC or Fade out, for every run that has played, also with no session open
            if body["all"] as? Bool == true {
                let why = (body["data"] as? [String: Any])?["reason"] as? String
                guard body["name"] as? String == "play.stopped", let pl = plugins else { return reply(["ok": false], nil) }
                for (id, session) in runs.everyone(reason: why, except: body["except"] as? String) {
                    guard let r = pl.runner(id), r.runSession == session, r.state == .running else { continue }
                    bump("told")
                    sounding?(id, why)
                    r.deliver(["v": 1, "t": "event", "name": "play.stopped", "data": ["reason": why ?? ""]])
                }
                return reply(["ok": true], nil)
            }
            // the page's own event for a playing plugin: only to the run that is playing, only the known names
            guard let id = body["id"] as? String, let name = body["name"] as? String, Self.events.contains(name),
                  let session = (body["session"] as? NSNumber)?.intValue, playing[id] == session,
                  let r = plugins?.runner(id), r.runSession == session, r.state == .running else {
                return reply(["ok": false], nil)
            }
            if name == "play.stopped" { runs.closed(id) }
            var data: [String: Any] = [:]
            if let d = body["data"] as? [String: Any] {
                if let why = d["reason"] as? String, ["player", "panic", "fade", "audio", "song", "page"].contains(why) {
                    data["reason"] = why
                }
                if let p = d["playing"] as? Bool { data["playing"] = p }
            }
            bump("events")
            r.deliver(["v": 1, "t": "event", "name": name, "data": data])
            if name == "play.stopped" { // after the plugin: the key may have something more to tell it (rest)
                let d = body["data"] as? [String: Any]
                sounding?(id, d?["key"] as? Bool == true ? RigNowPlaying.byKey : d?["reason"] as? String ?? "")
            }
            reply(["ok": true], nil)
        case "pluginSetPlayUnder":
            guard let pl = plugins, let id = body["id"] as? String, RigPluginManifest.validId(id) else {
                return reply(["ok": false, "error": "not installed"], nil)
            }
            let on = body["on"] as? Bool == true
            pl.store.setPlayUnder(id, on)
            if let session = playing[id] {
                page(["plugin": id, "session": session, "under": on], ["op": "config", "under": on]) { _ in }
            }
            underChanged?(id, on)
            pl.changed()
            reply(["ok": true], nil)
        default:
            reply(["error": "unknown method \(m)"], nil)
        }
    }
}
#endif
