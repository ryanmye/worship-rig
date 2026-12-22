// PANELS (Rig 2.2, plugin API 1.1; rigbuild/playnotes/PANEL.md): a plugin's tab in Perform's sidebar, between the
// plugin's runner and the main page. macOS only. UNBUILT on Linux (compiled by mac-check). Made by RigHost.attachPlugins
// after PL3 / PL7 (it chains their runEvent).
//
//   panel.set / panel.update  ─▶ RigPluginSession (permission `panel`, its §12 bucket, RigPluginPanel's checks: the
//                                session keeps the cleaned items) ─▶ here (extraMethods) ─▶ the main page:
//                                __rigShell.pluginPanel(id, {op:'set', items} | {op:'update', item})
//                                (app/js/plugin-panels.js draws them as a sidebar module)
//   settings.set {values}     ─▶ the session (permission `panel`, 4/s, RigPluginPanelModel.checkSettings) ─▶ here:
//                                RigPluginForm.merge over the stored values, stored, Settings › Plugins redraws
//                                (RigPlugins.changed), and the plugin gets settings.changed
//   the user's input          ◀─ rigShell `pluginPanelInput {id, item, value}` ─▶ the session (the item as it stands,
//                                30/s) ─▶ event panel.input to the plugin
//   shown / hidden            ◀─ rigShell `pluginPanelShown {id, shown}` ─▶ event panel.shown (and at each run's
//                                start, with the last state the page told)
//   the tabs                  ─▶ __rigShell.pluginPanels(list) whenever it changes: every enabled plugin with a panel,
//                                its title, name and run state, and whether Start can start it (RigPluginPanelTab);
//                                rigShell `pluginPanels` answers the same list with each running plugin's items (a
//                                page that loads or reloads asks once); `pluginPanelStart {id}` is the tab's Start
#if os(macOS)
import Foundation
import WebKit

final class RigPluginPanels: NSObject, RigShellFeature {
    let methods: [String] = ["pluginPanels", "pluginPanelInput", "pluginPanelShown", "pluginPanelStart"]
    weak var plugins: RigPlugins?
    private let clock0 = Date()
    private var now: TimeInterval { Date().timeIntervalSince(clock0) }
    /// The page's last word on whether each plugin's panel shows (plugin id → shown).
    private var shown: [String: Bool] = [:]
    /// The list last pushed (so an unchanged list costs the page nothing).
    private var pushed: [[String: Any]]?
    private var pushPending = false
    /// For the self-test and the log.
    private(set) var stats: [String: Int] = [:]
    private func bump(_ k: String, _ n: Int = 1) { stats[k, default: 0] += n }

    static let panelMethods = ["panel.set", "panel.update", "settings.set"]

    init(plugins: RigPlugins) {
        self.plugins = plugins
        super.init()
        attach(plugins)
    }

    private func attach(_ p: RigPlugins) {
        for m in Self.panelMethods {
            p.extraMethods[m] = { [weak self] r, method, args, done in
                guard let self else { return done(.failure(RigPluginCallError(code: "failed", message: "not ready"))) }
                self.call(r, method, args as? [String: Any] ?? [:], done)
            }
        }
        let events = p.runEvent
        p.runEvent = { [weak self] r, name in
            events?(r, name)
            self?.runEvent(r, name)
        }
        let changed = p.onChanged
        p.onChanged = { [weak self] in
            changed?()
            self?.listChanged()
        }
    }

    // MARK: plugin → page

    /// The session checked the call already (and kept the cleaned items); this carries it to the page.
    private func call(_ r: RigPluginRunner, _ method: String, _ args: [String: Any],
                      _ done: @escaping (Result<Any, RigPluginCallError>) -> Void) {
        guard let s = r.session else { return done(.failure(RigPluginCallError(code: "stopped", message: "stopped"))) }
        switch method {
        case "panel.set":
            bump("set")
            page(r.id, ["op": "set", "items": s.panel.items ?? []])
            done(.success(NSNull()))
        case "panel.update":
            bump("update")
            guard let id = args["id"] as? String, let item = Self.find(id, in: s.panel.items ?? []) else {
                return done(.failure(RigPluginCallError(code: "invalid", message: "panel.update: no such item")))
            }
            page(r.id, ["op": "update", "item": item])
            done(.success(NSNull()))
        case "settings.set":
            bump("settings")
            guard let pl = plugins else { return done(.failure(RigPluginCallError(code: "failed", message: "no host"))) }
            switch RigPluginPanelModel.checkSettings(args, r.plugin.manifest) {
            case .failure(let e):
                done(.failure(RigPluginCallError(code: e.code, message: e.message)))
            case .success(let v):
                let res = pl.saveSettings(r.id, values: v.set, secrets: [:], unset: v.unset)
                if res["ok"] as? Bool == true {
                    done(.success(NSNull()))
                } else {
                    let why = res["error"] as? String ?? "failed"
                    done(.failure(RigPluginCallError(code: "invalid", message: "settings.set: \(why)")))
                }
            }
        default:
            done(.failure(RigPluginCallError(code: "unknown-method", message: method)))
        }
    }

    static func find(_ id: String, in items: [[String: Any]]) -> [String: Any]? {
        RigPluginPanelModel.flat(items).first { $0["id"] as? String == id }
    }

    private func page(_ id: String, _ msg: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(msg) else { return }
        plugins?.host?.webView.callAsyncJavaScript(
            "const s = window.__rigShell; if (s && typeof s.pluginPanel === 'function') s.pluginPanel(id, msg);",
            arguments: ["id": id, "msg": msg], in: nil, in: .page, completionHandler: nil)
    }

    private func runEvent(_ r: RigPluginRunner, _ name: String) {
        if name == "ready", let s = r.session, let ev = s.panelShown(shown[r.id] ?? false) { r.deliver(ev) }
        listChanged()
    }

    // MARK: the tabs

    /// Every enabled plugin with a panel, as the page draws its tab.
    func list() -> [[String: Any]] {
        guard let pl = plugins else { return [] }
        return pl.store.list(rigVersion: pl.rigVersion).compactMap { p -> [String: Any]? in
            guard let title = p.manifest.panelTitle, p.enabled else { return nil }
            let r = pl.runner(p.id)
            let info = RigPluginPanelTab.info(run: r?.state, kind: p.manifest.kind, blocked: pl.blocked(p),
                                              paused: pl.paused, missing: pl.missingSettings(p),
                                              approved: pl.notApproved(p) == nil)
            return ["id": p.id, "title": RigPluginText.display(title, max: RigPluginPanelRules.titleMax),
                    "name": RigPluginText.display(p.manifest.name, max: RigPluginText.nameMax),
                    "state": info.state, "canStart": info.canStart, "why": info.why,
                    // WINDOW (API 1.2): its window's title ("" without one): the tab's header has Open window
                    "window": p.manifest.window.map { RigPluginText.display($0.title, max: 24) } ?? ""]
        }.sorted { ($0["id"] as? String ?? "") < ($1["id"] as? String ?? "") }
    }

    /// Something changed (a run's state, an install, Enable, Remove, Pause all): the list goes to the page if it differs,
    /// at most every 0.1 s.
    private func listChanged() {
        guard !pushPending else { return }
        pushPending = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
            guard let self else { return }
            self.pushPending = false
            let l = self.list()
            if let p = self.pushed, NSArray(array: p).isEqual(to: l) { return }
            self.pushed = l
            self.plugins?.host?.webView.callAsyncJavaScript(
                "const s = window.__rigShell; if (s && typeof s.pluginPanels === 'function') s.pluginPanels(list);",
                arguments: ["list": l], in: nil, in: .page, completionHandler: nil)
        }
    }

    // MARK: rigShell (the main page)

    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        let id = body["id"] as? String ?? ""
        switch m {
        case "pluginPanels":
            // a page that (re)loads: the tabs, and the items of each running plugin's panel
            let l = list()
            pushed = l
            var items: [String: Any] = [:]
            for t in l {
                guard let pid = t["id"] as? String, let r = plugins?.runner(pid), r.state == .running,
                      let it = r.session?.panel.items else { continue }
                items[pid] = it
            }
            reply(["panels": l, "items": items], nil)
        case "pluginPanelInput":
            guard let r = plugins?.runner(id), r.state == .running, let s = r.session,
                  let item = body["item"] as? String else { return reply(["ok": false, "error": "not running"], nil) }
            guard let ev = s.panelInput(item, body["value"], now: now) else {
                bump("inputDropped")
                return reply(["ok": false, "error": "refused"], nil)
            }
            bump("input")
            r.userInput() // WINDOW: the user's own act, so the plugin may open its window now
            r.deliver(ev)
            reply(["ok": true], nil)
        case "pluginPanelShown":
            let on = body["shown"] as? Bool == true
            let was = shown[id]
            shown[id] = on
            if was != on, let r = plugins?.runner(id), r.state == .running, let ev = r.session?.panelShown(on) {
                r.deliver(ev)
            }
            reply(["ok": true], nil)
        case "pluginPanelStart":
            guard let pl = plugins else { return reply(["ok": false, "error": "no plugins"], nil) }
            // only a plugin that has a tab (enabled, with a panel); the same start as Settings › Plugins' Start
            guard list().contains(where: { $0["id"] as? String == id }) else {
                return reply(["ok": false, "error": "no such panel"], nil)
            }
            let why = pl.start(id, user: true)
            listChanged()
            reply(why == nil ? ["ok": true] : ["ok": false, "error": why!], nil)
        default:
            reply(["error": "unknown method \(m)"], nil)
        }
    }
}
#endif
