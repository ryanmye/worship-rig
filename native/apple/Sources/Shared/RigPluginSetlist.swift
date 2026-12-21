// SETLIST (plugin API 1.1, Rig 2.2; rigbuild SETLIST.md, SDK spec/api.md §9.7). macOS only. UNBUILT on Linux.
//
//   setlist.set {name, items, hands?} / setlist.undo {}
//     ─▶ RigPluginSession (kind integration, permission `setlist`, its bucket, RigPluginSetlistPolicy's shape check)
//     ─▶ here (an extraMethod) ─▶ the main page: __rigShell.pluginSetlist(from, req) (app/js/plugin-setlist.js),
//        `from` = {plugin, name} stamped here from the installed plugin, never read from the plugin's message
//
// The page is the authority on the library (song ids, the setlist's owner, key names) and writes through the store's
// helpers; a refusal comes back as {ok:false, error, message} and is answered with that api.md §11.1 code.
#if os(macOS)
import Foundation
import WebKit

final class RigPluginSetlist {
    weak var plugins: RigPlugins?
    static let methods = ["setlist.set", "setlist.undo"]

    init(plugins: RigPlugins) {
        self.plugins = plugins
        for m in Self.methods {
            plugins.extraMethods[m] = { [weak self] r, method, args, done in
                guard let self else { return done(.failure(RigPluginCallError(code: "failed", message: "not ready"))) }
                self.call(r, method, args as? [String: Any] ?? [:], done)
            }
        }
    }

    private func call(_ r: RigPluginRunner, _ method: String, _ a: [String: Any],
                      _ done: @escaping (Result<Any, RigPluginCallError>) -> Void) {
        guard r.state == .running else {
            return done(.failure(RigPluginCallError(code: "stopped", message: "the plugin is not running")))
        }
        guard let wv = plugins?.host?.webView else {
            return done(.failure(RigPluginCallError(code: "failed", message: "Rig's window is not ready")))
        }
        let from: [String: Any] = ["plugin": r.id,
                                   "name": RigPluginText.display(r.plugin.manifest.name, max: RigPluginText.nameMax)]
        var req: [String: Any] = ["op": method == "setlist.undo" ? "undo" : "set"]
        if method == "setlist.set" { req["args"] = a }
        var answered = false
        let once = { (v: [String: Any]?) in
            guard !answered else { return }
            answered = true
            guard let v else {
                return done(.failure(RigPluginCallError(code: "timeout", message: "\(method): Rig did not answer")))
            }
            if (v["ok"] as? Bool) == true { return done(.success(v["ret"] ?? NSNull())) }
            let code = RigPluginError.code(v["error"] as? String)
            let words = (v["message"] as? String).map { RigPluginText.display($0, max: 120) } ?? code
            done(.failure(RigPluginCallError(code: code, message: "\(method): \(words)")))
        }
        let limit = plugins?.limits.actTimeout ?? 10
        DispatchQueue.main.asyncAfter(deadline: .now() + limit) { once(nil) }
        wv.callAsyncJavaScript(
            "const s = window.__rigShell; if (!s || typeof s.pluginSetlist !== 'function') return null; "
                + "return await s.pluginSetlist(from, req);",
            arguments: ["from": from, "req": req], in: nil, in: .page) { res in
            if case .success(let v) = res { once(v as? [String: Any]) } else { once(nil) }
        }
    }
}
#endif
