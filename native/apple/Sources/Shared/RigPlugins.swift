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
// PLUGINS21 (2.1, D65): plugins for everyone. RigHost always makes RigPlugins on the Mac; Settings › Plugins shows
// Installed and Available (RigPluginCatalogHost: the signed catalogue, signed installs and updates). The developer
// switch (§4.3, RigPluginSwitch, read once at launch from UserDefaults `RigPluginDeveloper`) now gates only the
// Web Inspector for plugin pages. PLUGFOLDER (2.1.x, D66): "Add a plugin from a folder" (pluginInstallFromFolder)
// and "Update from folder" (pluginReload) are for everyone, and an unsigned plugin from a folder runs once the user
// allowed it on the permission sheet; a com.ryanmye.* id still needs Worship Rig's signature
// (RigPluginStore.reservedRule), a withdrawn version stays blocked, and a folder plugin and a catalogue plugin never
// replace each other (RigPluginStore.originClash), but for one: PLUGAUTO (2.6, D80) a signed plugin
// from a folder goes on from the catalogue (RigPluginAutoUpdate.swift: what updates by itself, and when).
// Safe start (⌥ held at launch, or `RigPluginsOff`): listed,
// nothing starts by itself. Pause all works as before.
//
// Seams for the next lanes (LANE.md "Seams"):
//   PL3 importer kind: `extraMethods` (fs.*, out.*, convert answered by PL3's code: the session already checks the
//       kind and the permission and says unknown-method until a handler is registered), `hostResult` (answers to
//       importer.scan / .import / .cancel the runner's deliver() sends), `progress`, `handleFile` (fs.open's
//       rig-plugin://<id>/~f/<h> stream URLs), `grantsFor` (the picked handles in `welcome`), and
//       RigPluginLimits.idleDrop for "dropped after 600 s idle".
//   PL4 Settings › Plugins (built: LANE.md, lane-pl4): the rigShell methods below (pluginList / Start /
//       Stop / SetEnabled / InstallFromFolder / Remove, and PL4's Approve / Reload / Settings / SetSettings / Logs),
//       window.rig.plugins (app/js/plugin-host/rig-plugins.js, injected by RigHost only with the switch on),
//       `changed()` → __rigShell.pluginChanged (the list redraws), RigPluginGrants (the sheet's approval),
//       RigPluginForm (the form; secrets never reach the page), an install staged off the main thread (N7).
//   2.1 signing (PLUGINS21): RigPluginStore.reservedIdPolicy (a com.ryanmye.* id needs a pinned key's signature),
//       RigPluginSignature (SIGNATURE.json, checked at install and at every load), RigPluginCatalogHost.
//   PL7 integration kind: `extraMethods` for rig.get / rig.subscribe / net.*, `runInfo` (list's connection line),
//       Pause all (`pluginPauseAll`: running integrations stop, none starts until it is off).
#if os(macOS)
import AppKit
import Foundation
import WebKit

/// A handler for a method a later lane answers: (runner, method, args, done) with a value or an error.
typealias RigPluginMethod = (RigPluginRunner, String, Any?, @escaping (Result<Any, RigPluginCallError>) -> Void) -> Void

final class RigPlugins: NSObject, RigShellFeature {
    let methods: [String] = ["pluginList", "pluginStart", "pluginStop", "pluginSetEnabled", "pluginInstallFromFolder",
                             "pluginRemove",
                             // lane PL4 (Settings › Plugins): the permission sheet, Reload, the form, the logs
                             "pluginApprove", "pluginReload", "pluginSettings", "pluginSetSettings", "pluginLogs",
                             "pluginWatch",
                             // lane PL7: Pause all plugins (PLUGINS-PROPOSAL §4.1, Q3)
                             "pluginPauseAll", "pluginExports",
                             // PLUGINS21 (2.1): the catalogue (Available) and a signed install from it
                             "pluginCatalog", "pluginInstallAvailable",
                             // PLUGAUTO (2.6): "Update automatically" on a plugin's page
                             "pluginSetAutoUpdate"]
    weak var host: RigHost?
    let store: RigPluginStore
    var limits: RigPluginLimits
    /// Start enabled integrations at launch (false in safe start).
    let autoStart: Bool
    /// The Web Inspector for plugin pages (the developer switch only; not in the self-test).
    var inspectable = true
    let rigVersion: String
    /// PLUGINS21: the developer switch at launch (§4.3). PLUGFOLDER (D66): it gates only the Web Inspector now.
    let developer: Bool
    /// PLUGINS21: the catalogue (Available, signed installs and updates, revocations); made by RigHost.
    var catalog: RigPluginCatalogHost?
    /// PLUGSOUNDS (2.8, D96): the sampled sounds plugins bring; made by RigHost.
    weak var packs: RigPluginPacks?
    /// PLUGFOLDER: picks the folder for "Add a plugin from a folder" (nil URL = cancelled). nil = the native panel;
    /// the self-test sets it, since it can't click a panel.
    var pickFolder: ((@escaping (URL?) -> Void) -> Void)?

    // seams (see the header)
    var extraMethods: [String: RigPluginMethod] = [:]
    /// (runner, id, method, ok, value, error): `method` is the host's record of the call it answers.
    var hostResult: ((RigPluginRunner, Any, String, Bool, Any?, [String: Any]?) -> Void)?
    var progress: ((RigPluginRunner, [String: Any]) -> Void)?
    var handleFile: ((RigPluginRunner, String, any WKURLSchemeTask) -> Bool)?
    var grantsFor: ((RigInstalledPlugin) -> [String: Any])?
    /// Lane PL3 (RigPluginImports): every runner event (a run ends on stopped / failed / suspended / restarting), and
    /// WebKit stopping a /~f/ stream task `handleFile` took.
    var runEvent: ((RigPluginRunner, String) -> Void)?
    var stopFile: ((RigPluginRunner, any WKURLSchemeTask) -> Void)?
    /// (plugin id, event, detail) for the self-test and PL4's status light.
    var onEvent: ((String, String, [String: Any]) -> Void)?
    /// Lane PL7: a running integration's connection line for `list()` (RigPluginIntegrations.netStatus).
    var runInfo: ((String) -> [String: Any]?)?
    /// AFTERGLOW (2.9, RigPluginHearing): does this plugin hear the player's notes now?
    var hearing: ((String) -> Bool)?
    /// WINDOW (API 1.2, RigPluginWindows): the WebContent processes of the plugins' windows now, and "every plugin
    /// stops at once" (quit).
    var windowPids: (() -> [pid_t])?
    var onStopAll: (() -> Void)?
    /// PLUGAUTO (2.6): is a plugin playing, or `id` in the middle of something (a window, an import)? No update then.
    var updateBusy: ((_ id: String) -> Bool)?
    /// 2.14: why, for Settings: window | import | plays (this one) | others (another one plays).
    var updateWaits: ((_ id: String) -> [String])?
    /// 2.14: what is done for each plugin right now (its bar in Settings, also when that is opened later).
    private(set) var work: [String: RigPluginWork] = [:]
    /// The self-test listens.
    var onWork: ((String, RigPluginWork?) -> Void)?
    /// Lane PL7 (PLUGINS-PROPOSAL §4.1, Q3 (a)): Pause all plugins. While on, running integrations are stopped and
    /// none starts (Run, launch, a crash restart's next start), and no export fires. Kept for this launch only: a
    /// relaunch starts the enabled integrations as before [guess: the spec doesn't say; LANE.md asks].
    private(set) var paused = false

    /// SURROUND (D75): the mode that plays, as the page last said; nil: it has none, or hasn't loaded yet.
    var surroundMode: String?
    private(set) var runners: [String: RigPluginRunner] = [:] {
        didSet { runnersLive() }
    }
    /// Lane PL8: RigPower's `plugins` reason is held (one hold for all runners, an idempotent flag as RigBus's
    /// setPowerHeld) while any runner is live, and `pageReleaseDelay` after the last stops (midway review M2). The
    /// decisions are RigPluginPageHold's (pure, unit-tested: skeptic S6); this carries them out.
    private var pageHold = RigPluginPageHold()
    private var pageRelease: DispatchWorkItem?
    /// Lane PL8 (midway review M2, M8): a release waits this long, so a crash restart or a Stop then Run can't flap
    /// WebKit's switch.
    static var pageReleaseDelay: TimeInterval = 3
    private var rules: [String: WKContentRuleList] = [:]
    private var ruleWaiters: [String: [(WKContentRuleList?) -> Void]] = [:]
    /// Lane PLCI: can a plugin page make speech on this WebKit (RigSpeechGate)? Asked once, before the first start.
    private(set) var speechGate: RigSpeechGate?
    private var speechWaiters: [(RigSpeechGate?) -> Void] = []
    private var speechProbe: RigSpeechProbe?
    private var channelSource: String?
    private var pageSource: String?
    private var windowSources: [String: String] = [:]
    /// Processes the host killed after their view was gone (self-test: `plugins-watchdog`).
    private(set) var reaped: [pid_t] = []
    private var quitObserver: NSObjectProtocol?

    /// PLUGINS21: always made (decision.enabled is always true since 2.1); the switch is `developer`.
    static func make(decision: RigPluginSwitch.Decision, root: URL, persist: Bool) -> RigPlugins? {
        guard decision.enabled else { return nil }
        return RigPlugins(store: RigPluginStore(root: root, persist: persist), autoStart: decision.autoStart,
                          developer: decision.developer)
    }

    /// The switch as the app reads it at launch (UserDefaults and the ⌥ key now).
    static var launchDecision: RigPluginSwitch.Decision {
        let d = UserDefaults.standard
        return RigPluginSwitch.decide(developer: d.bool(forKey: RigPluginSwitch.developerKey),
                                      pluginsOff: d.bool(forKey: RigPluginSwitch.offKey),
                                      optionHeld: NSEvent.modifierFlags.contains(.option))
    }

    init(store: RigPluginStore, autoStart: Bool, developer: Bool = true, limits: RigPluginLimits = RigPluginLimits(),
         rigVersion: String? = nil) {
        self.store = store
        self.autoStart = autoStart
        self.developer = developer
        self.limits = limits
        inspectable = developer
        let bundled: String = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "2.0.0"
        self.rigVersion = rigVersion ?? bundled
        super.init()
        // PL4 review S2: nothing runs on an approval it doesn't have (an entry enabled before the permission sheet)
        let off = store.disableUnapproved(rigVersion: self.rigVersion)
        if !off.isEmpty { NSLog("rig plugins: %d enabled without approval, disabled until approved", off.count) }
        quitObserver = NotificationCenter.default.addObserver(forName: NSApplication.willTerminateNotification,
                                                              object: nil, queue: .main) { [weak self] _ in
            self?.stopAll(now: true)
            self?.store.flushStorage() // storage.set writes behind (PL2 review S2)
        }
    }

    deinit {
        if let o = quitObserver { NotificationCenter.default.removeObserver(o) }
        pageRelease?.cancel()
        if pageHold.holds { RigPower.shared.release(.plugins) }
    }

    /// Lane PL8 (midway review M2): a runner that runs plugin code, or will in a moment (RigPluginPageHold.live).
    static func live(_ s: RigPluginRunState) -> Bool { RigPluginPageHold.live(s) }

    private var anyLive: Bool { runners.values.contains { Self.live($0.state) } }

    /// Lane PL8 (the D39 gate's host fix): RigPower `plugins` while any runner is live, so the main page isn't
    /// process-suppressed when hidden (RigPower `page`). Each runner calls it on every state change
    /// (RigPluginRunner.state's didSet), and `runners` on each change of its own. Taken at once; given back
    /// `pageReleaseDelay` after the last live runner, unless one is live again by then (RigPluginPageHold).
    func runnersLive() {
        apply(pageHold.changed(anyLive: anyLive))
    }

    private func apply(_ steps: [RigPluginPageHold.Step]) {
        for step in steps {
            switch step {
            case .take: RigPower.shared.take(.plugins)
            case .release: RigPower.shared.release(.plugins)
            case .cancelRelease:
                pageRelease?.cancel()
                pageRelease = nil
            case .scheduleRelease:
                let w = DispatchWorkItem { [weak self] in
                    guard let self else { return }
                    self.pageRelease = nil
                    self.apply(self.pageHold.fired(anyLive: self.anyLive))
                }
                pageRelease = w
                DispatchQueue.main.asyncAfter(deadline: .now() + Self.pageReleaseDelay, execute: w)
            }
        }
    }

    /// Lane PL8: is the `plugins` hold taken now (self-test)?
    var holdsPageForTest: Bool { pageHold.holds }

    // MARK: launch and management

    /// At launch, once the engine is up: start the enabled integrations (§2.3), unless safe start. Importers start on
    /// Run (PL3), content packs never.
    func launch() {
        catalog?.launch() // PLUGINS21: the last catalogue's revocations apply before anything starts
        packs?.launch()
        let all = store.list(rigVersion: rigVersion)
        NSLog("rig plugins: developer switch %@, %d installed%@", developer ? "on" : "off", all.count,
              autoStart ? "" : " (safe start)")
        guard autoStart else { return }
        for p in all where p.enabled && p.manifest.kind == .integration && blocked(p) == nil {
            _ = start(p.id, user: false)
        }
    }

    /// PLUGINS21: why `p` may not run at all now, whatever its Enabled setting: a version the catalogue withdrew
    /// (§4.5). nil = it may. PLUGFOLDER (D66): unsigned no longer blocks (RigPluginStore.blockReason).
    func blocked(_ p: RigInstalledPlugin) -> String? { store.blockReason(p) }

    func runner(_ id: String) -> RigPluginRunner? { runners[id] }

    /// Start an installed, enabled plugin. nil = started (or starting); else why not.
    @discardableResult
    func start(_ id: String, user: Bool) -> String? {
        // PL2 review S6: a plugin that was disabled after it ran keeps its runner; the store decides, every time
        let pausedWhy = "Pause all plugins is on"
        if let r = runners[id] {
            if paused, r.plugin.manifest.kind == .integration { return pausedWhy }
            guard store.isEnabled(id) else { return "not enabled" }
            if let why = blocked(r.plugin) { return why }
            if let why = notApproved(r.plugin) { return why }
            if let why = needsSettings(r.plugin) { return why }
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
            guard p.manifest.kind != .content else { return "a sound pack runs no code" }
            if let why = blocked(p) { return why }
            if paused, p.manifest.kind == .integration { return pausedWhy }
            if let why = notApproved(p) { return why }
            if let why = needsSettings(p) { return why }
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
        onStopAll?()
        for r in runners.values {
            if now { r.stopNow() } else { r.stop(reason: RigPluginStopReason.quit) }
        }
    }

    /// Pause all plugins on or off. On: every integration's runner stops (`user`: the stop api.md §6 names for a
    /// person's Stop); `done` once all have. Importers keep running: an import the user started finishes or is
    /// cancelled from its own sheet. Off: nothing restarts by itself; Run starts one.
    func pauseAll(_ on: Bool, done: (() -> Void)? = nil) {
        paused = on
        let integ = on ? runners.values.filter { $0.plugin.manifest.kind == .integration } : []
        var left = integ.count
        if left == 0 { done?() }
        for r in integ {
            r.stop(reason: RigPluginStopReason.user) {
                left -= 1
                if left == 0 { done?() }
            }
        }
        changed()
    }

    func setEnabled(_ id: String, _ on: Bool) {
        defer { pushExports() }
        store.setEnabled(id, on)
        if !on { stop(id, reason: RigPluginStopReason.disable) }
    }

    /// Install from folder (§5 flow 2). The copy and its hashes run on the install queue, never the main thread (PL2
    /// review N7, lane PL4: up to 64 MiB); then, on the main thread, a running copy of the same id is stopped and its
    /// runner dropped (a reinstalled plugin starts with a clean slate, suspension included: the developer's Reload),
    /// and the staged folder is installed, disabled (S1).
    /// `expect` (Reload, PL4 review N4): the id the folder must still hold; another plugin there is refused.
    func install(from src: URL, expect: String? = nil,
                 done: @escaping (Result<RigInstalledPlugin, RigPluginFilesError>) -> Void) {
        // PLUGSOUNDS: the folder that holds a plugin and its sounds will do too
        let folder: URL
        switch RigPluginPack.pluginFolder(src) {
        case .failure(let e): return done(.failure(e))
        case .success(let d): folder = d
        }
        let bar = expect ?? "" // 2.14: its bar in Settings
        setWork(bar, RigPluginWork(step: .checking))
        let done = { [weak self] (r: Result<RigInstalledPlugin, RigPluginFilesError>) in
            self?.setWork(bar, nil)
            done(r)
        }
        store.stageAsync(from: folder, rigVersion: rigVersion) { [weak self] r in
            guard let self else { return }
            switch r {
            case .failure(let e):
                done(.failure(e))
            case .success(let staged):
                let id = staged.manifest.id
                if let expect, expect != id {
                    self.store.discard(staged)
                    return done(.failure(RigPluginFilesError(
                        code: "other-plugin", message: "that folder now holds \(id), not \(expect)")))
                }
                self.setWork(bar, RigPluginWork(step: .installing))
                self.commitStaged(staged, origin: "folder") { [weak self] r in
                    done(r)
                    if case .success(let p) = r { self?.packs?.follow(p.id) }
                }
            }
        }
    }

    /// The main-thread half of every install (a folder, Reload, the catalogue, an update): a running copy of the same
    /// id is stopped and its runner dropped, then the staged folder is installed, disabled (S1).
    /// `refuse` (PLUGAUTO, an automatic update): asked last, right before the install; an error installs nothing.
    func commitStaged(_ staged: RigPluginStore.Staged, origin: String,
                      refuse: (() -> RigPluginFilesError?)? = nil,
                      done: @escaping (Result<RigInstalledPlugin, RigPluginFilesError>) -> Void) {
        let id = staged.manifest.id
        let go = { [weak self] in
            guard let self else { return }
            self.runners.removeValue(forKey: id)
            if let e = refuse?() {
                self.store.discard(staged)
                done(.failure(e))
                return self.changed()
            }
            do {
                let p = try self.store.commit(staged, origin: origin)
                self.catalog?.installed(id)
                self.packs?.drop(id, unless: p.manifest.pack)
                if let packs = self.packs { packs.examine(only: id) { done(.success(p)) } } else { done(.success(p)) }
            } catch let e as RigPluginFilesError {
                done(.failure(e))
            } catch {
                done(.failure(RigPluginFilesError(code: "failed", message: "\(error)")))
            }
            self.changed()
            self.pushExports()
        }
        if runners[id] != nil { stop(id, reason: RigPluginStopReason.reload, done: go) } else { go() }
    }

    /// `alsoSounds` (PLUGSOUNDS): the folder it brought to My Samples goes to the Trash too; `done`'s second: why it didn't.
    func remove(_ id: String, alsoSounds: Bool = false, done: @escaping (String?, String?) -> Void) {
        stop(id, reason: RigPluginStopReason.remove) { [weak self] in
            guard let self else { return }
            self.runners.removeValue(forKey: id)
            self.catalog?.dropPending(id)
            let go = { (stayed: String?) in
                do {
                    try self.store.remove(id)
                    done(nil, stayed)
                } catch {
                    done("\(error)", stayed)
                }
                self.changed()
                self.pushExports()
            }
            if let packs = self.packs { packs.removing(id, alsoSounds: alsoSounds, go) } else { go(nil) }
        }
    }
    func remove(_ id: String, done: @escaping (String?) -> Void) { remove(id) { e, _ in done(e) } }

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
                    // PLUGINS21: the signing key, why it can't run at all (unsigned without the switch, withdrawn),
                    // where it came from, and a newer catalogue version (Update)
                    "keyId": p.keyId ?? NSNull(), "blocked": blocked(p) ?? NSNull(),
                    "revoked": store.revokedVersion(p.id) == m.version, "origin": store.origin(p.id) ?? NSNull(),
                    // PLUGFOLDER (D66): added from a folder (a 2.0 install has no origin: folders only then)
                    "fromFolder": !store.fromCatalogue(p.id),
                    "update": catalog?.updateInfo(p) ?? NSNull(), "work": work[p.id]?.view ?? NSNull(),
                    "soundPack": packs?.info(p) ?? NSNull(), // PLUGSOUNDS (D96)
                    // PLUGAUTO (D80): "Update automatically" (null: it can't), where from, and the last update
                    "autoUpdate": catalog?.autoUpdate(p) ?? NSNull(),
                    "updatesFrom": catalog?.route(p)?.rawValue ?? NSNull(),
                    "folderChanged": catalog?.folderChanged(p) ?? false, "lastUpdate": store.lastUpdate(p.id) ?? NSNull(),
                    "enabled": p.enabled, "state": (r?.state ?? .stopped).rawValue, "reason": r?.reason ?? NSNull(),
                    "permissions": m.permissions, "settings": m.settings,
                    // lane PL4: the sheet (what the user approved; nil = never), Reload, the crash rule's stop, the
                    // required settings still empty, the plugin's own status light, how many log lines there are
                    "approved": store.approved(p.id) ?? NSNull(),
                    "canReload": store.source(p.id) != nil && !store.fromCatalogue(p.id),
                    "crashStopped": r?.crashStopped ?? false,
                    "missing": missingSettings(p), "status": statusOf(r), "logs": r?.recentLogs.count ?? 0,
                    // PLAYNOTES (2.2): "Keep playing quietly while I play" (a plugin with `play`; off by default)
                    "playUnder": store.playUnder(p.id),
                    // AFTERGLOW (2.9): it hears the notes the player plays, now
                    "hearing": hearing?(p.id) ?? false,
                    // lane PL7 step 5: a running integration's sockets, last address and last refusal
                    "net": r?.state == .running ? (runInfo?(p.id) ?? NSNull()) : NSNull()]
        }
        return ["plugins": items, "problems": store.problems, "safeStart": !autoStart, "api": RigPluginAPI.version,
                "paused": paused, "developer": developer]
    }

    // MARK: rigShell (Settings › Plugins calls these; for everyone since 2.1)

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
            // lane PL4: the page enables only what the user approved on the permission sheet (S1: every install
            // lands disabled; an upgrade asking for more needs the sheet again, §5 flow 3)
            let on = body["on"] as? Bool == true
            if on, let why = notApproved(id) { return reply(["ok": false, "error": why], nil) }
            if on, case .success(let p) = store.load(id, rigVersion: rigVersion), let why = blocked(p) {
                return reply(["ok": false, "error": why], nil)
            }
            setEnabled(id, on)
            changed()
            reply(["ok": true], nil)
        case "pluginApprove":
            let r = approve(id, version: body["version"] as? String ?? "", shown: body["permissions"] as? [String: Any])
            // PLUGSOUNDS: the sheet's yes or no to the sounds that come with it
            if r["ok"] as? Bool == true, let yes = body["sounds"] as? Bool {
                store.setPackWanted(id, yes)
                if yes { packs?.get(id, base: catalog?.takeDownloaded(id) ?? 0) { _ in } }
            }
            reply(r, nil)
        case "pluginCatalog":
            guard let c = catalog else { return reply(["ok": false, "error": "no catalogue"], nil) }
            if body["refresh"] as? Bool == true {
                c.opened() // PLUGAUTO
                c.refresh(reason: "settings") { reply(c.view(), nil) }
            } else {
                reply(c.view(), nil)
            }
        case "pluginInstallAvailable":
            guard let c = catalog else { return reply(["ok": false, "error": "no catalogue"], nil) }
            c.install(id) { r in reply(Self.installAnswer(r), nil) }
        case "pluginSetAutoUpdate":
            guard let c = catalog, c.setAutoUpdate(id, body["on"] as? Bool == true) else {
                return reply(["ok": false, "error": "it can’t update by itself"], nil)
            }
            changed()
            reply(["ok": true], nil)
        case "pluginReload":
            // PLUGFOLDER (D66): "Update from folder", for everyone; only a plugin that came from a folder
            guard !store.fromCatalogue(id), let srcURL = store.source(id) else {
                return reply(["ok": false, "error": "not installed from a folder this Mac still knows"], nil)
            }
            install(from: srcURL, expect: id) { r in reply(Self.installAnswer(r), nil) }
        case "pluginSettings":
            reply(settingsView(id), nil)
        case "pluginSetSettings":
            reply(saveSettings(id, values: body["values"] as? [String: Any] ?? [:],
                               secrets: body["secrets"] as? [String: Any] ?? [:],
                               unset: (body["unset"] as? [Any] ?? []).compactMap { $0 as? String }), nil)
        case "pluginExports":
            reply(["controls": liveExports()], nil)
        case "pluginPauseAll":
            pauseAll(body["on"] as? Bool == true)
            reply(["ok": true, "paused": paused], nil)
        case "pluginWatch":
            // PL4 review N9: Settings › Plugins is on show (or not); only then is the page told of changes
            pageWatching = body["on"] as? Bool == true
            reply(["ok": true], nil)
        case "pluginLogs":
            let lines: [[String: Any]] = (runners[id]?.recentLogs ?? []).map {
                ["at": ($0.at.timeIntervalSince1970 * 1000).rounded(), "level": $0.level, "text": $0.text]
            }
            reply(["lines": lines], nil)
        case "pluginRemove":
            remove(id, alsoSounds: body["sounds"] as? Bool == true) { e, stayed in
                var r: [String: Any] = e == nil ? ["ok": true] : ["ok": false, "error": e!]
                if let stayed { r["soundsStayed"] = stayed }
                reply(r, nil)
            }
        case "pluginInstallFromFolder":
            // PLUGFOLDER (D66): "Add a plugin from a folder", for everyone (no developer switch)
            let picked: (URL?) -> Void = { [weak self] url in
                guard let self, let url else { return reply(["ok": false, "cancelled": true], nil) }
                self.install(from: url) { r in reply(Self.installAnswer(r), nil) }
            }
            if let pick = pickFolder { return pick(picked) }
            let panel = NSOpenPanel()
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.allowsMultipleSelection = false
            panel.prompt = "Add Plugin"
            panel.message = "Choose the plugin’s folder, or the one that holds it and its sounds. "
                + "Only add plugins you trust."
            panel.begin { resp in picked(resp == .OK ? panel.url : nil) }
        default:
            reply(["error": "unknown method \(m)"], nil)
        }
    }

    // MARK: Settings › Plugins (lane PL4)

    static func installAnswer(_ r: Result<RigInstalledPlugin, RigPluginFilesError>) -> [String: Any] {
        switch r {
        case .success(let p): return ["ok": true, "id": p.id, "version": p.manifest.version]
        case .failure(let e): return ["ok": false, "error": e.message, "code": e.code]
        }
    }

    /// Why the page may not enable `id` yet (never approved, or it asks for more than was approved), or nil.
    func notApproved(_ id: String) -> String? {
        guard case .success(let p) = store.load(id, rigVersion: rigVersion) else { return "not installed" }
        return notApproved(p)
    }

    /// The same for an installed plugin: `start` asks it too (PL4 review S2: not only the Enable switch).
    func notApproved(_ p: RigInstalledPlugin) -> String? {
        RigPluginGrants.covers(approved: store.approved(p.id), requested: p.manifest.permissions)
            ? nil : "needs approval"
    }

    /// The permission sheet's Enable: the permissions the sheet showed (`shown`), of the version it showed, are
    /// recorded as approved and the plugin is enabled. Another installed version, or the same version asking for
    /// other permissions (a developer's reinstall while the sheet was open: PL4 review N1), is refused.
    func approve(_ id: String, version: String, shown: [String: Any]?) -> [String: Any] {
        guard case .success(let p) = store.load(id, rigVersion: rigVersion) else {
            return ["ok": false, "error": "not installed"]
        }
        guard p.manifest.version == version else {
            return ["ok": false, "error": "version \(p.manifest.version) is installed now, not \(version)"]
        }
        guard let shown, RigPluginGrants.same(shown, p.manifest.permissions) else {
            return ["ok": false, "error": "it asks for other permissions now: look again"]
        }
        store.approve(id, p.manifest.permissions, kind: p.manifest.kind.rawValue)
        changed()
        pushExports()
        return ["ok": true]
    }

    /// The stored values (secrets included, from the Keychain), fitted to the manifest's fields.
    private func currentSettings(_ p: RigInstalledPlugin) -> [String: Any] {
        RigPluginSettings.fit(settingsRecord(for: p)?.values ?? [:], p.manifest)
    }

    func missingSettings(_ p: RigInstalledPlugin) -> [String] {
        RigPluginForm.missingRequired(currentSettings(p), p.manifest)
    }

    /// api.md §5.2: a plugin with a required field is not started until the field has a value.
    func needsSettings(_ p: RigInstalledPlugin) -> String? {
        let m = missingSettings(p)
        return m.isEmpty ? nil : "fill in its settings first: \(m.joined(separator: ", "))"
    }

    private func statusOf(_ r: RigPluginRunner?) -> Any {
        guard let r, r.state == .running, let st = r.session?.lastStatus else { return NSNull() }
        return ["state": st.state, "text": st.text]
    }

    /// The form: fields, values without secrets, which secrets are set (RigPluginForm.view).
    func settingsView(_ id: String) -> [String: Any] {
        guard case .success(let p) = store.load(id, rigVersion: rigVersion) else {
            return ["ok": false, "error": "not installed"]
        }
        var v = RigPluginForm.view(stored: settingsRecord(for: p)?.values, p.manifest)
        v["ok"] = true
        return v
    }

    /// The form's Save: checked field by field, stored (secrets to the Keychain) under the manifest's settingsVersion,
    /// and sent to a running plugin as `settings.changed`.
    func saveSettings(_ id: String, values: [String: Any], secrets: [String: Any],
                      unset: [String] = []) -> [String: Any] {
        guard case .success(let p) = store.load(id, rigVersion: rigVersion) else {
            return ["ok": false, "error": "not installed"]
        }
        switch RigPluginForm.merge(stored: settingsRecord(for: p)?.values, values: values, secrets: secrets,
                                   unset: unset, p.manifest) {
        case .failure(let e):
            return ["ok": false, "error": e.message, "key": e.key]
        case .success(let all):
            storeSettings(p, RigPluginSettingsRecord(version: p.manifest.settingsVersion, values: all))
            runners[id]?.settingsChanged(all)
            changed()
            return ["ok": true]
        }
    }

    /// pl7-skeptic S1: the `plugin:<id>:<name>` controls a learned button may fire: each export of an installed,
    /// enabled, approved integration. The main page keeps the list (rig.plugins.hasExport), so a key learned to an
    /// export that is gone (the plugin removed, disabled, or updated without it) plays its note again.
    func liveExports() -> [String] {
        store.list(rigVersion: rigVersion).filter { $0.enabled && $0.manifest.kind == .integration
            && notApproved($0) == nil && blocked($0) == nil }
            .flatMap { p in RigInvokeGate.exports(p.manifest.permissions).map { "plugin:\(p.id):\($0)" } }
            .sorted()
    }
    private var exportsPushed: [String]?
    /// Tells the page when the list changed (not gated on Settings being open: a press needs it on stage).
    func pushExports() {
        let now = liveExports()
        guard now != exportsPushed else { return }
        exportsPushed = now
        host?.webView.callAsyncJavaScript(
            "const s = window.__rigShell; if (s && typeof s.pluginExports === 'function') s.pluginExports(list);",
            arguments: ["list": now], in: nil, in: .page, completionHandler: nil)
    }

    /// Settings › Plugins redraws from `pluginList` when told (`__rigShell.pluginChanged`, from rig-plugins.js): at
    /// most one call every 0.3 s, so a plugin's log flood costs the main page nothing more.
    private var changePending = false
    /// Set by RigHost when it injected rig-plugins.js into the main page (not in the self-test).
    var pageListens = false
    /// Settings › Plugins is on show (`pluginWatch`, PL4 review N9): with it closed, a chatty plugin costs the main
    /// page nothing during a performance.
    var pageWatching = false

    /// PANELS: told of every change (before the Settings gate below): RigPluginPanels redraws Perform's tabs.
    var onChanged: (() -> Void)?

    func changed() {
        onChanged?()
        guard pageListens, pageWatching, !changePending else { return }
        changePending = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
            guard let self else { return }
            self.changePending = false
            self.host?.webView.callAsyncJavaScript(
                "const s = window.__rigShell; if (s && typeof s.pluginChanged === 'function') s.pluginChanged();",
                arguments: [:], in: nil, in: .page, completionHandler: nil)
        }
    }

    private var lastProgress = Date.distantPast
    /// What is done for `id` now (nil: nothing any more), and its bar in Settings (`__rigShell.pluginProgress`): each new step
    /// at once, the bytes at most five times a second. `id` "": a folder being added, whose plugin isn't known yet.
    func setWork(_ id: String, _ now: RigPluginWork?) {
        let was = work[id]
        guard was != now else { return }
        work[id] = now
        if was?.step != now?.step { onWork?(id, now) }
        guard pageListens, pageWatching,
              was?.step != now?.step || Date().timeIntervalSince(lastProgress) >= 0.2 else { return }
        lastProgress = Date()
        var p = (now ?? was)?.view ?? [:]
        p["id"] = id
        p["over"] = now == nil
        host?.webView.callAsyncJavaScript(
            "const s = window.__rigShell; if (s && typeof s.pluginProgress === 'function') s.pluginProgress(p);",
            arguments: ["p": p], in: nil, in: .page, completionHandler: nil)
    }

    /// app/js/plugin-host/rig-plugins.js (window.rig.plugins for Settings › Plugins), or nil when it can't be read.
    /// PLUGINS21: injected in every Mac launch (RigHost.attachPlugins); before 2.1 only with the switch on.
    static func pageAPIScript() -> String? {
        let url = RigPaths.appDir.appendingPathComponent("js/plugin-host/rig-plugins.js")
        guard let src = try? String(contentsOf: url, encoding: .utf8), !src.isEmpty else {
            NSLog("rig plugins: %@ is missing: Settings › Plugins will not show", url.path)
            return nil
        }
        return src
    }

    // MARK: what runners ask for

    func runnerEvent(_ r: RigPluginRunner, _ name: String, _ detail: [String: Any]) {
        runEvent?(r, name)
        onEvent?(r.id, name, detail)
        changed() // lane PL4: the state, the status light and the log count in Settings › Plugins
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

    /// WINDOW (API 1.2): app/js/native-plugin/<name>, the window page's two scripts; nil when it can't be read (no
    /// window opens).
    func windowScript(_ name: String) -> String? {
        if let s = windowSources[name] { return s }
        let url = RigPaths.appDir.appendingPathComponent("js/native-plugin/\(name)")
        guard let s = try? String(contentsOf: url, encoding: .utf8), !s.isEmpty else {
            NSLog("rig plugins: %@ is missing: no plugin window can open", url.path)
            return nil
        }
        windowSources[name] = s
        return s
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
        if windowPids?().contains(pid) == true { return true }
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
