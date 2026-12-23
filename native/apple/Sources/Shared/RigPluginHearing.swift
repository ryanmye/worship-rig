// AFTERGLOW (Rig 2.9, plugin API 1.7, the `keys` permission, D97): the player's notes for a plugin that may hear them.
// macOS only. Made with RigPlugins (RigHost.attachPlugins).
//
//   keys.listen {on} ─▶ RigPluginSession (the `keys` grant, its bucket) ─▶ here ─▶ the main page: __rigShell.pluginKeys
//       (plugin-actions.js createKeysHost: the ear, which is there only while somebody listens)
//   the page's bundles (keys.notes, about a second late) and keys.forget ─▶ rigShell `pluginKeysEvent` ─▶
//       RigPluginKeysPolicy.data (built again field by field) ─▶ the plugin whose run listens
//   a run that ends (Stop, Pause all, disable, remove, update, revocation, a crash, quit) ─▶ {op: 'end'}
//
// While a run listens, Settings › Plugins says so in its row and on its page (RigPlugins.list `hearing`).
// Nothing here keeps, counts or logs a note.
#if os(macOS)
import Foundation
import WebKit

final class RigPluginHearing: NSObject, RigShellFeature {
    let methods: [String] = ["pluginKeysEvent"]
    weak var plugins: RigPlugins?
    private var runs = RigPluginKeysRuns()
    var listening: Set<String> { Set(runs.listening.keys) }

    init(plugins: RigPlugins) {
        self.plugins = plugins
        super.init()
        plugins.extraMethods["keys.listen"] = { [weak self] r, _, args, done in
            guard let self else { return done(.failure(RigPluginCallError(code: "failed", message: "not ready"))) }
            self.listen(r, (args as? [String: Any])?["on"] as? Bool == true, done)
        }
        plugins.hearing = { [weak self] id in self?.runs.listening[id] != nil }
        let events = plugins.runEvent
        plugins.runEvent = { [weak self] r, name in
            events?(r, name)
            guard ["stopping", "stopped", "failed", "suspended", "restarting"].contains(name),
                  let self, self.runs.ended(r.id) else { return }
            self.page(["plugin": r.id, "session": r.runSession], ["op": "end"]) { _ in }
            self.plugins?.changed()
        }
    }

    private func listen(_ r: RigPluginRunner, _ on: Bool, _ done: @escaping (Result<Any, RigPluginCallError>) -> Void) {
        guard r.state == .running else {
            return done(.failure(RigPluginCallError(code: "stopped", message: "the plugin is not running")))
        }
        let id = r.id, session = r.runSession
        // the sign first: there is no moment in which it hears and Rig doesn't say so
        if on, runs.answered(id, session, true) { plugins?.changed() }
        page(["plugin": id, "session": session], ["op": "listen", "on": on]) { [weak self] v in
            guard let self else { return }
            let ok = (v?["ok"] as? Bool) == true
            if !on || !ok, self.runs.answered(id, session, false) { self.plugins?.changed() }
            guard ok else {
                let code = RigPluginError.code(v?["error"] as? String)
                let msg = (v?["message"] as? String).map { RigPluginText.display($0, max: 200) } ?? "keys.listen: \(code)"
                return done(.failure(RigPluginCallError(code: code, message: msg)))
            }
            done(.success(v?["value"] ?? NSNull()))
        }
    }

    /// The main page reloaded (RigHost.pageDidCommit): the ear went with it. The plugins that listened forget too, and may
    /// ask again.
    func pageReloaded() {
        let was = runs.reloaded()
        for (id, session) in was {
            guard let r = plugins?.runner(id), r.runSession == session, r.state == .running else { continue }
            if let ev = r.session?.keysEvent("keys.forget", ["reason": "page"]) { r.deliver(ev) }
        }
        if !was.isEmpty { plugins?.changed() }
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
            "const s = window.__rigShell; if (!s || typeof s.pluginKeys !== 'function') return null; "
                + "return await s.pluginKeys(from, req);",
            arguments: ["from": from, "req": req], in: nil, in: .page) { res in
            if case .success(let v) = res { once(v as? [String: Any]) } else { once(nil) }
        }
    }

    // MARK: rigShell

    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        guard m == "pluginKeysEvent" else { return reply(["error": "unknown method \(m)"], nil) }
        guard let id = body["id"] as? String, let session = (body["session"] as? NSNumber)?.intValue,
              runs.listening[id] == session, let r = plugins?.runner(id), r.runSession == session, r.state == .running,
              let ev = r.session?.keysEvent(body["name"] as? String ?? "", body["data"] as? [String: Any] ?? [:]) else {
            return reply(["ok": false], nil)
        }
        r.deliver(ev)
        reply(["ok": true], nil)
    }
}
#endif
