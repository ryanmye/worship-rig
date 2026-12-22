// SURROUND (Rig 2.5, plugin API 1.4, D75): the switch Off / Headphones / Speakers as a plugin sees it. macOS only. Made by
// RigHost.attachPlugins.
//
//   surround.set {mode} ─▶ RigPluginSession (its bucket, `play` or `sounds`, the user's own input just before) ─▶ here ─▶
//       the main page: __rigShell.pluginSurround (controller.setSurround: Rig's own setting for the output in use)
//   the page's `pluginSurroundEvent {mode}` (the mode that plays: another choice, another output, Mono output) ─▶ here ─▶
//       surround.changed for every running plugin that may play or have sounds
//
// Where the plugin's notes and sounds sit is not here: play.spots and `pos` go with the notes (RigPluginPlay) and the
// sounds (RigPluginSounds).
#if os(macOS)
import Foundation
import WebKit

final class RigPluginSurround: NSObject, RigShellFeature {
    let methods: [String] = ["pluginSurroundEvent"]
    weak var plugins: RigPlugins?

    init(plugins: RigPlugins) {
        self.plugins = plugins
        super.init()
        for m in RigPluginSurroundPolicy.methods {
            plugins.extraMethods[m] = { [weak self] r, method, args, done in
                guard let self else { return done(.failure(RigPluginCallError(code: "failed", message: "not ready"))) }
                self.set(r, method, args as? [String: Any] ?? [:], done)
            }
        }
    }

    private func set(_ r: RigPluginRunner, _ method: String, _ a: [String: Any],
                     _ done: @escaping (Result<Any, RigPluginCallError>) -> Void) {
        guard r.state == .running, let wv = plugins?.host?.webView else {
            return done(.failure(RigPluginCallError(code: "stopped", message: "the plugin is not running")))
        }
        var answered = false
        let once = { (v: [String: Any]?) in
            guard !answered else { return }
            answered = true
            guard let v, (v["ok"] as? Bool) == true, let m = (v["value"] as? [String: Any])?["mode"] as? String else {
                let words = (v?["message"] as? String).map { RigPluginText.display($0, max: 120) } ?? "it failed"
                return done(.failure(RigPluginCallError(code: RigPluginError.code(v?["error"] as? String),
                                                        message: "\(method): \(words)")))
            }
            done(.success(["mode": m]))
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + (plugins?.limits.actTimeout ?? 10)) { once(nil) }
        wv.callAsyncJavaScript(
            "const s = window.__rigShell; if (!s || typeof s.pluginSurround !== 'function') return null; "
                + "return await s.pluginSurround(from, req);",
            arguments: ["from": ["plugin": r.id], "req": ["op": "set", "mode": a["mode"] ?? NSNull()]],
            in: nil, in: .page) { res in
            if case .success(let v) = res { once(v as? [String: Any]) } else { once(nil) }
        }
    }

    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        guard m == "pluginSurroundEvent", let mode = body["mode"] as? String,
              RigPluginSurroundPolicy.modes.contains(mode), let pl = plugins else {
            return reply(["ok": false], nil)
        }
        let was = pl.surroundMode
        pl.surroundMode = mode
        if was != mode {
            for r in pl.runners.values {
                if let ev = r.session?.surroundEvent(mode) { r.deliver(ev) }
            }
        }
        reply(["ok": true], nil)
    }
}
#endif
