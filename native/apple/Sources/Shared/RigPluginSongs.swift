// SONGMAKE (plugin API 1.4, Rig 2.5; rigbuild SONGMAKE.md, SDK spec/api.md §9.10). macOS only. UNBUILT on Linux.
//
//   songs.make / .list / .read / .remove, instruments.find
//     ─▶ RigPluginSession (kind integration, permission `songs`, songsGate: the buckets, RigPluginSongPolicy's shape
//        check, and for songs.make {force} the user's own input just before)
//     ─▶ here (an extraMethod) ─▶ the main page: __rigShell.pluginSongs(from, req) (app/js/plugin-songs.js),
//        `from` = {plugin, name} stamped here from the installed plugin, never read from the plugin's message
//
// The page is the authority on the library and writes through the store; a refusal comes back as {ok:false, error,
// message} and is answered with that api.md §11.1 code.
#if os(macOS)
import Foundation
import WebKit

final class RigPluginSongs {
    weak var plugins: RigPlugins?

    init(plugins: RigPlugins) {
        self.plugins = plugins
        for m in RigPluginSongPolicy.methods {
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
        // songs.make → make, …, instruments.find → find
        let req: [String: Any] = ["op": String(method.split(separator: ".").last ?? ""), "args": a]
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
            "const s = window.__rigShell; if (!s || typeof s.pluginSongs !== 'function') return null; "
                + "return await s.pluginSongs(from, req);",
            arguments: ["from": from, "req": req], in: nil, in: .page) { res in
            if case .success(let v) = res { once(v as? [String: Any]) } else { once(nil) }
        }
    }
}
#endif
