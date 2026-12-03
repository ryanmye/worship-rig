// The plugin host (PLUGINS-PROPOSAL §2, §3, §4; D58/D60/D61, cut C: everything behind the developer switch). Lane PL2.
// macOS only. UNBUILT on Linux (compiled by mac-check).
//
//   RigHost ──(switch on at launch)──▶ RigPlugins ──▶ RigPluginStore (folders, installed.json, enabled, data.json)
//                                                 └─▶ RigPluginRunner × n (a hidden WKWebView each)
//   plugin `rig.act` ─▶ RigPluginSession (permission, §3.4 buckets) ─▶ RigPlugins.act ─▶ main page
//            __rigShell.pluginAct(from, msg) (main.js) ─▶ plugin-actions.js ─▶ remote-host.js receive(), the phone's
//            path: remote-ops.js checks, the tier 'trusted' as the cap, the device stamped 'plugin:<id>' here, never
//            from the message; MAC_ONLY / R9 names never pass (not grantable, and remote-host refuses them again)
//
// The developer switch (§4.3): RigPluginSwitch, read once at launch from UserDefaults `RigPluginDeveloper`. Off: no
// RigPlugins exists (RigHost.plugins is nil), nothing is listed, read, compiled or started, and main.js never loads
// plugin-actions.js (only this file calls __rigShell.pluginAct). Safe start (⌥ held at launch, or `RigPluginsOff`):
// listed, nothing starts by itself.
//
// Seams for the next lanes (LANE.md "Seams"):
//   PL3 importer kind: `extraMethods` (fs.*, out.*, convert answered by PL3's code: the session already checks the
//       kind and the permission and says unknown-method until a handler is registered), `hostResult` (answers to
//       importer.scan / .import / .cancel the runner's deliver() sends), `progress`, `handleFile` (fs.open's
//       rig-plugin://<id>/~f/<h> stream URLs), `grantsFor` (the picked handles in `welcome`), and
//       RigPluginLimits.idleDrop for "dropped after 600 s idle".
//   PL4 Settings › Plugins: the rigShell methods below (pluginList / Start / Stop / SetEnabled /
//       InstallFromFolder / Remove), `onEvent` (status light), RigPluginStore.settings / setSettings (the form's
//       stored values and their settingsVersion: the session migrates them, PL1 api.md §5.3), `notify`.
//   2.1 signing (PL6): RigPluginStore.reservedIdPolicy (ruling (k): today every id installs under the switch).
//   PL7 integration kind: `extraMethods` for rig.get / rig.subscribe / net.*.
#if os(macOS)
import AppKit
import Foundation
import WebKit

/// A handler for a method a later lane answers: (runner, method, args, done) with a value or an error.
typealias RigPluginMethod = (RigPluginRunner, String, Any?, @escaping (Result<Any, RigPluginCallError>) -> Void) -> Void

struct RigPluginCallError: Error {
    let code: String
    let message: String
}

final class RigPlugins: NSObject, RigShellFeature {
    let methods: [String] = ["pluginList", "pluginStart", "pluginStop", "pluginSetEnabled", "pluginInstallFromFolder",
                             "pluginRemove"]
    weak var host: RigHost?
    let store: RigPluginStore
    var limits: RigPluginLimits
    /// Start enabled integrations at launch (false in safe start).
    let autoStart: Bool
    /// The Web Inspector for plugin pages (the developer switch is on whenever this object exists; not in the
    /// self-test).
    var inspectable = true
    let rigVersion: String

    // seams (see the header)
    var extraMethods: [String: RigPluginMethod] = [:]
    /// (runner, id, method, ok, value, error): `method` is the host's record of the call it answers.
    var hostResult: ((RigPluginRunner, Any, String, Bool, Any?, [String: Any]?) -> Void)?
    var progress: ((RigPluginRunner, [String: Any]) -> Void)?
    var handleFile: ((RigPluginRunner, String, any WKURLSchemeTask) -> Bool)?
    var grantsFor: ((RigInstalledPlugin) -> [String: Any])?
    /// (plugin id, event, detail) for the self-test and PL4's status light.
    var onEvent: ((String, String, [String: Any]) -> Void)?

    private(set) var runners: [String: RigPluginRunner] = [:]
    private var rules: [String: WKContentRuleList] = [:]
    private var ruleWaiters: [String: [(WKContentRuleList?) -> Void]] = [:]
    /// Lane PLCI: can a plugin page make speech on this WebKit (RigSpeechGate)? Asked once, before the first start.
    private(set) var speechGate: RigSpeechGate?
    private var speechWaiters: [(RigSpeechGate?) -> Void] = []
    private var speechProbe: RigSpeechProbe?
    private var channelSource: String?
    private var pageSource: String?
    /// Processes the host killed after their view was gone (self-test: `plugins-watchdog`).
    private(set) var reaped: [pid_t] = []
    private var quitObserver: NSObjectProtocol?

    /// nil unless the developer switch is on (§4.3): the only way RigHost makes one.
    static func make(decision: RigPluginSwitch.Decision, root: URL, persist: Bool) -> RigPlugins? {
        guard decision.enabled else { return nil }
        return RigPlugins(store: RigPluginStore(root: root, persist: persist), autoStart: decision.autoStart)
    }

    /// The switch as the app reads it at launch (UserDefaults and the ⌥ key now).
    static var launchDecision: RigPluginSwitch.Decision {
        let d = UserDefaults.standard
        return RigPluginSwitch.decide(developer: d.bool(forKey: RigPluginSwitch.developerKey),
                                      pluginsOff: d.bool(forKey: RigPluginSwitch.offKey),
                                      optionHeld: NSEvent.modifierFlags.contains(.option))
    }

    init(store: RigPluginStore, autoStart: Bool, limits: RigPluginLimits = RigPluginLimits()) {
        self.store = store
        self.autoStart = autoStart
        self.limits = limits
        rigVersion = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "2.0.0"
        super.init()
        quitObserver = NotificationCenter.default.addObserver(forName: NSApplication.willTerminateNotification,
                                                              object: nil, queue: .main) { [weak self] _ in
            self?.stopAll(now: true)
            self?.store.flushStorage() // storage.set writes behind (PL2 review S2)
        }
    }

    deinit {
        if let o = quitObserver { NotificationCenter.default.removeObserver(o) }
    }

    // MARK: launch and management

    /// At launch, once the engine is up: start the enabled integrations (§2.3), unless safe start. Importers start on
    /// Run (PL3), content packs never.
    func launch() {
        let all = store.list(rigVersion: rigVersion)
        NSLog("rig plugins: developer switch on, %d installed%@", all.count, autoStart ? "" : " (safe start)")
        guard autoStart else { return }
        for p in all where p.enabled && p.manifest.kind == .integration { _ = start(p.id, user: false) }
    }

    func runner(_ id: String) -> RigPluginRunner? { runners[id] }

    /// Start an installed, enabled plugin. nil = started (or starting); else why not.
    @discardableResult
    func start(_ id: String, user: Bool) -> String? {
        // PL2 review S6: a plugin that was disabled after it ran keeps its runner; the store decides, every time
        if let r = runners[id] {
            guard store.isEnabled(id) else { return "not enabled" }
            if r.state == .stopping {
                // a start within a stop's grace (Disable, then Enable and Run at once) runs once the stop is done,
                // asking the store again then; RigPluginRunner.start would drop it (PL2 review round 2 R2-N2)
                r.whenStopped { [weak self] in _ = self?.start(id, user: user) }
                return nil
            }
            r.start(user: user)
            return r.state == .suspended ? "suspended for this session" : nil
        }
        switch store.load(id, rigVersion: rigVersion) {
        case .failure(let e):
            return e.message
        case .success(let p):
            guard p.enabled else { return "not enabled" }
            guard p.manifest.kind != .content else { return "a content pack runs no code" }
            let r = RigPluginRunner(plugin: p, limits: limits)
            r.owner = self
            runners[id] = r
            r.start(user: user)
            return nil
        }
    }

    func stop(_ id: String, reason: String, done: (() -> Void)? = nil) {
        guard let r = runners[id] else {
            done?()
            return
        }
        r.stop(reason: reason, done: done)
    }

    func stopAll(now: Bool) {
        for r in runners.values {
            if now { r.stopNow() } else { r.stop(reason: RigPluginStopReason.quit) }
        }
    }

    func setEnabled(_ id: String, _ on: Bool) {
        store.setEnabled(id, on)
        if !on { stop(id, reason: RigPluginStopReason.disable) }
    }

    /// Install from folder (§5 flow 2). A running copy is stopped first and its runner dropped (a reinstalled plugin
    /// starts with a clean slate, suspension included: the developer's Reload).
    func install(from src: URL, done: @escaping (Result<RigInstalledPlugin, RigPluginFilesError>) -> Void) {
        let peek = RigPluginFiles.readSmall(src, "manifest.json", max: RigPluginManifest.maxBytes)
            .flatMap { try? RigPluginManifest.parse($0, rigVersion: rigVersion).get() }
        let go = { [weak self] in
            guard let self else { return }
            if let id = peek?.id { self.runners.removeValue(forKey: id) }
            do { done(.success(try self.store.install(from: src, rigVersion: self.rigVersion))) } catch let e
                as RigPluginFilesError { done(.failure(e)) } catch {
                done(.failure(RigPluginFilesError(code: "failed", message: "\(error)")))
            }
        }
        if let id = peek?.id, runners[id] != nil {
            stop(id, reason: RigPluginStopReason.reload, done: go)
        } else {
            go()
        }
    }

    func remove(_ id: String, done: @escaping (String?) -> Void) {
        stop(id, reason: RigPluginStopReason.remove) { [weak self] in
            guard let self else { return }
            self.runners.removeValue(forKey: id)
            do {
                try self.store.remove(id)
                done(nil)
            } catch {
                done("\(error)")
            }
        }
    }

    /// For Settings › Plugins (PL4): every installed plugin, its state and why, and the folders that failed.
    func list() -> [String: Any] {
        let items: [[String: Any]] = store.list(rigVersion: rigVersion).map { p in
            let r = runners[p.id]
            let m = p.manifest
            // PL1 review N8: what Settings › Plugins draws is capped and has no control or bidi characters
            return ["id": m.id, "name": RigPluginText.display(m.name, max: RigPluginText.nameMax),
                    "version": m.version, "kind": m.kind.rawValue,
                    "author": RigPluginText.display(m.author, max: RigPluginText.authorMax),
                    "description": RigPluginText.display(m.description, max: RigPluginText.descriptionMax),
                    "license": m.license, "signed": p.signed, "reserved": m.reserved,
                    "enabled": p.enabled, "state": (r?.state ?? .stopped).rawValue, "reason": r?.reason ?? NSNull(),
                    "permissions": m.permissions, "settings": m.settings]
        }
        return ["plugins": items, "problems": store.problems, "safeStart": !autoStart, "api": RigPluginAPI.version]
    }

    // MARK: rigShell (PL4's Settings › Plugins calls these; registered only while the switch is on)

    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        let id = body["id"] as? String ?? ""
        switch m {
        case "pluginList":
            reply(list(), nil)
        case "pluginStart":
            let why = start(id, user: true)
            reply(why == nil ? ["ok": true] : ["ok": false, "error": why!], nil)
        case "pluginStop":
            stop(id, reason: RigPluginStopReason.user) { reply(["ok": true], nil) }
        case "pluginSetEnabled":
            setEnabled(id, body["on"] as? Bool == true)
            reply(["ok": true], nil)
        case "pluginRemove":
            remove(id) { e in reply(e == nil ? ["ok": true] : ["ok": false, "error": e!], nil) }
        case "pluginInstallFromFolder":
            let panel = NSOpenPanel()
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.allowsMultipleSelection = false
            panel.prompt = "Install"
            panel.message = "Choose a plugin folder (it has a manifest.json)"
            panel.begin { [weak self] resp in
                guard let self, resp == .OK, let url = panel.url else {
                    return reply(["ok": false, "cancelled": true], nil)
                }
                self.install(from: url) { r in
                    switch r {
                    case .success(let p): reply(["ok": true, "id": p.id, "version": p.manifest.version], nil)
                    case .failure(let e): reply(["ok": false, "error": e.message, "code": e.code], nil)
                    }
                }
            }
        default:
            reply(["error": "unknown method \(m)"], nil)
        }
    }

    // MARK: what runners ask for

    func runnerEvent(_ r: RigPluginRunner, _ name: String, _ detail: [String: Any]) {
        onEvent?(r.id, name, detail)
    }

    /// The stored settings and their settingsVersion (nil: never stored, so the manifest's defaults).
    func settingsRecord(for p: RigInstalledPlugin) -> RigPluginSettingsRecord? {
        store.settings(p.id, secretKeys: Self.secretKeys(p.manifest))
    }

    /// A migration's answer, checked by the session (PL1 api.md §5.3 step 3).
    func storeSettings(_ p: RigInstalledPlugin, _ r: RigPluginSettingsRecord) {
        store.setSettings(p.id, r, secretKeys: Self.secretKeys(p.manifest))
    }

    static func secretKeys(_ m: RigPluginManifest) -> Set<String> {
        Set(m.settings.filter { $0["type"] as? String == "secret" }.compactMap { $0["key"] as? String })
    }

    func grants(for p: RigInstalledPlugin) -> [String: Any] { grantsFor?(p) ?? [:] }

    /// channel.js with its config line; empty when it can't be read (the run then gets no `up` frame and fails).
    func channelScript(_ l: RigPluginLimits) -> String {
        if channelSource == nil {
            let url = RigPaths.appDir.appendingPathComponent("js/native-plugin/channel.js")
            channelSource = (try? String(contentsOf: url, encoding: .utf8)) ?? ""
            if channelSource!.isEmpty { NSLog("rig plugins: %@ is missing: no plugin can start", url.path) }
        }
        guard let src = channelSource, !src.isEmpty,
              let cfg = try? JSONSerialization.data(withJSONObject: l.channelConfig, options: [.sortedKeys]) else {
            return ""
        }
        return "var __rigPluginChannelConfig = \(String(decoding: cfg, as: UTF8.self));\n" + src
    }

    /// page.js (the page world's end of the channel); empty when it can't be read (no hello: the run is dropped).
    func pageScript() -> String {
        if pageSource == nil {
            let url = RigPaths.appDir.appendingPathComponent("js/native-plugin/page.js")
            pageSource = (try? String(contentsOf: url, encoding: .utf8)) ?? ""
            if pageSource!.isEmpty { NSLog("rig plugins: %@ is missing: no plugin can start", url.path) }
        }
        return pageSource ?? ""
    }

    /// The content rule list for `id`: block every load, then allow rig-plugin://<id>/ only. Compiled once per id
    /// into <root>/.rules (the self-test's is under its temp root).
    func ruleList(for id: String, _ done: @escaping (WKContentRuleList?) -> Void) {
        if let l = rules[id] { return done(l) }
        if ruleWaiters[id] != nil {
            ruleWaiters[id]!.append(done)
            return
        }
        ruleWaiters[id] = [done]
        guard RigPluginManifest.validId(id) else { return settleRules(id, nil) }
        let escaped = id.replacingOccurrences(of: ".", with: "\\\\.")
        let json = "[{\"trigger\":{\"url-filter\":\".*\"},\"action\":{\"type\":\"block\"}},"
            + "{\"trigger\":{\"url-filter\":\"^\(RigPluginRunner.scheme)://\(escaped)/\"},"
            + "\"action\":{\"type\":\"ignore-previous-rules\"}}]"
        let dir = store.root.appendingPathComponent(".rules", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true,
                                                 attributes: [.posixPermissions: 0o700])
        guard let ruleStore = WKContentRuleListStore(url: dir) else { return settleRules(id, nil) }
        ruleStore.compileContentRuleList(forIdentifier: "rig-plugin-\(id)", encodedContentRuleList: json) {
            [weak self] list, err in
            if let err { NSLog("rig plugins: rule list for %@: %@", id, err.localizedDescription) }
            DispatchQueue.main.async { self?.settleRules(id, list) }
        }
    }

    /// The speech verdict (RigSpeechGate): asked once in a hidden hardened page, then kept for the launch. nil: the
    /// probe found nothing (its page ended before it reported, or timed out): this start is refused, the next asks
    /// again.
    func speechGate(_ done: @escaping (RigSpeechGate?) -> Void) {
        if let v = speechGate { return done(v) }
        speechWaiters.append(done)
        guard speechProbe == nil else { return }
        let probe = RigSpeechProbe { [weak self] pid in !(self?.pidInUse(pid, except: nil) ?? true) }
        speechProbe = probe
        probe.run(timeout: 8) { [weak self] v, said in
            guard let self else { return }
            self.speechProbe = nil
            self.speechGate = v
            NSLog("rig plugins: speech synthesis in a plugin page: %@ (the probe page said %@)",
                  v?.rawValue ?? "unknown", said.joined(separator: ", "))
            let w = self.speechWaiters
            self.speechWaiters = []
            w.forEach { $0(v) }
        }
    }

    private func settleRules(_ id: String, _ l: WKContentRuleList?) {
        if let l { rules[id] = l }
        let w = ruleWaiters.removeValue(forKey: id) ?? []
        w.forEach { $0(l) }
    }

    /// `pid` belongs to one of the app's own pages (the main page, the menu-bar popover, the importer's hidden page)
    /// or to another running plugin.
    func pidInUse(_ pid: pid_t, except: RigPluginRunner?) -> Bool {
        let own = [host?.webView, host?.menuBar.miniView, host?.importer.pageView].compactMap { $0 }
        if own.contains(where: { RigPluginSandbox.pid(of: $0) == pid }) { return true }
        return runners.values.contains { $0 !== except && $0.pid == pid }
    }

    /// A released plugin view's process: killed if it is still there after `s` (a busy loop keeps it alive: LANE.md),
    /// and only if it is a WebContent process no page of ours uses.
    func reap(_ pid: pid_t, after s: TimeInterval) {
        let fire = { [weak self] in
            guard let self, !self.pidInUse(pid, except: nil), RigPluginSandbox.isWebContent(pid) else { return }
            if Darwin.kill(pid, SIGKILL) == 0 {
                self.reaped.append(pid)
                NSLog("rig plugins: killed plugin process %d (still running after its view was released)", pid)
            }
        }
        if s <= 0 { fire() } else { DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: fire) }
    }

    func notify(_ r: RigPluginRunner, _ text: String) {
        host?.webView.callAsyncJavaScript(
            "const s = window.__rigShell; if (s && typeof s.pluginNotify === 'function') s.pluginNotify(name, text);",
            arguments: ["name": RigPluginText.display(r.plugin.manifest.name, max: RigPluginText.nameMax),
                        "text": text], in: nil, in: .page, completionHandler: nil)
    }

    /// One granted action on the main page (plugin-actions.js over remote-host). `from` is made here: the plugin's
    /// message never names a device, a tier or a source (§4.1).
    /// remote-host dedupes by device + session + id for 30 s (DEDUPE_MS), and each runner numbers its acts from 1:
    /// a session must never repeat, or a new runner's `p1` is answered with the last one's ack and never runs (PL2
    /// review S5: after a Reload). Random start (another RigPlugins, a reloaded page), then +1 for every view.
    private var sessionSeq = Int.random(in: 1...(1 << 40))

    func nextSession() -> Int {
        sessionSeq += 1
        return sessionSeq
    }

    func act(_ r: RigPluginRunner, seq: Int, session: Int, name: String, args: [Any],
             done: @escaping ([String: Any]?) -> Void) {
        guard let wv = host?.webView else { return done(["ok": false, "error": "failed"]) }
        // PL1 review S3 / proposal §4.1: the source is stamped here (remote-host's device 'plugin:<id>', `by`); the
        // plugin's message only ever supplies `name` and `args`
        let from: [String: Any] = ["plugin": r.id,
                                   "name": RigPluginText.display(r.plugin.manifest.name, max: RigPluginText.nameMax),
                                   "session": session, "granted": r.plugin.manifest.actions]
        var msg: [String: Any] = ["id": "p\(seq)", "name": name]
        if !args.isEmpty, JSONSerialization.isValidJSONObject(["a": args]) { msg["args"] = args }
        wv.callAsyncJavaScript(
            "const s = window.__rigShell; if (!s || typeof s.pluginAct !== 'function') return null; "
                + "return await s.pluginAct(from, msg);",
            arguments: ["from": from, "msg": msg], in: nil, in: .page) { res in
            switch res {
            case .success(let v): done((v as? [String: Any]) ?? ["ok": false, "error": "busy"])
            case .failure: done(["ok": false, "error": "failed"])
            }
        }
    }
}

/// Lane PLCI: RigSpeechGate's probe. A hidden page with every sandbox switch a plugin page has off
/// (RigPluginSandbox.harden) says whether `speechSynthesis` is there; if it is, and only once the host has seen that
/// the page has a process of its own, the host asks it to touch it (which plays nothing: no utterance), and it says it
/// went on 1.5 s later. Its process ending between the two is WebKit refusing the page's speech messages (WebKit
/// 7620-7621).
///
/// The probe's process is ended on purpose, so it must share it with no other view (PLCI review P4): `ownProcess`
/// (RigPlugins.pidInUse: the app's pages, the menu-bar popover, the importer's page, plugin pages) is asked before
/// the touch, and a shared or unknown process gives no verdict.
final class RigSpeechProbe: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
    static let script = """
        const h = window.webkit.messageHandlers.rigSpeechGate;
        window.__rigSpeechTouch = () => {
          try { window.speechSynthesis.getVoices(); } catch (e) {}
          setTimeout(() => h.postMessage('open'), 1500);
        };
        h.postMessage('speechSynthesis' in window ? 'present' : 'absent');
        """
    /// After 'open', how long a late end of the process still counts (P3).
    static let openGrace: TimeInterval = 1.0
    private var view: WKWebView?
    private(set) var said: [String] = []
    private var ended = false
    private var reason: Int?
    private var done: ((RigSpeechGate?, [String]) -> Void)?
    private let ownProcess: (pid_t) -> Bool

    init(ownProcess: @escaping (pid_t) -> Bool) {
        self.ownProcess = ownProcess
        super.init()
    }

    func run(timeout: TimeInterval, _ done: @escaping (RigSpeechGate?, [String]) -> Void) {
        self.done = done
        let conf = WKWebViewConfiguration()
        conf.websiteDataStore = .nonPersistent()
        conf.preferences.inactiveSchedulingPolicy = WKPreferences.InactiveSchedulingPolicy.none
        let missing = RigPluginSandbox.harden(conf.preferences)
        if !missing.isEmpty { NSLog("rig plugins: speech probe: WebKit has no switch for %@", "\(missing)") }
        let ucc = WKUserContentController()
        ucc.add(self, name: "rigSpeechGate")
        conf.userContentController = ucc
        let wv = WKWebView(frame: NSRect(x: 0, y: 0, width: 10, height: 10), configuration: conf)
        wv.navigationDelegate = self
        view = wv
        wv.loadHTMLString("<!doctype html><title>speech</title><script>\(Self.script)</script>", baseURL: nil)
        DispatchQueue.main.asyncAfter(deadline: .now() + timeout) { [weak self] in self?.settle() }
    }

    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let s = message.body as? String, said.count < 4 else { return }
        said.append(s)
        switch s {
        case "present": touch()
        case "open": DispatchQueue.main.asyncAfter(deadline: .now() + Self.openGrace) { [weak self] in self?.settle() }
        default: settle()
        }
    }

    private func touch() {
        guard let wv = view else { return }
        let pid = RigPluginSandbox.pid(of: wv)
        guard pid > 0, ownProcess(pid) else {
            said.append("shared-process \(pid)")
            return settle()
        }
        wv.evaluateJavaScript("window.__rigSpeechTouch()", completionHandler: nil)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        ended = true
        settle()
    }

    /// WebKit calls this one instead of the public method when it is there (NavigationState.mm).
    @objc(_webView:webContentProcessDidTerminateWithReason:)
    func webContentProcessDidTerminate(_ webView: WKWebView, reason: Int) {
        self.reason = reason
        ended = true
        settle()
    }

    private func settle() {
        guard let d = done else { return }
        done = nil
        let branch = RigSpeechGate.branch(Bundle(for: WKWebView.self).infoDictionary?["CFBundleVersion"] as? String)
        let v = RigSpeechGate.verdict(said: said, ended: ended, reason: reason, branch: branch)
        if ended { said.append("ended (\(RigPluginExit.reasonName(reason)))") }
        said.append("WebKit branch \(branch.map(String.init) ?? "unknown")")
        if let wv = view {
            wv.navigationDelegate = nil
            wv.configuration.userContentController.removeAllScriptMessageHandlers()
            wv.stopLoading()
        }
        view = nil
        d(v, said)
    }
}
#endif
