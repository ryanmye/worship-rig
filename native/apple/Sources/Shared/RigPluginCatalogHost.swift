// Settings › Plugins › Available, signed installs and updates (Rig 2.1, D65; PLUGINS-PROPOSAL §4.4, §4.5, §5 flows 1,
// 3, 5). Lane PLUGINS21. macOS only (the iPad app has no plugins). The pure parts are RigPluginCatalog.swift and
// RigPluginSigning.swift; this is the app's glue.
//
//   refresh      the catalogue, fetched when Settings › Plugins opens (`pluginCatalog {refresh: true}`) and with the
//                daily update check (RigUpdate.onCheck), both only while Settings › Mac › Updates is on (the same
//                toggle: off = no request). At most one network request a minute. A catalogue is accepted only when
//                a pinned key signed it and its seq doesn't go back (RigPluginCatalog.accept); it is kept (UserDefaults
//                `RigPluginCatalog`) so the next launch applies its revocations before any plugin starts, offline.
//   revocations  an installed version the catalogue withdrew is stopped, disabled and marked (RigPluginStore
//                .setRevoked: it can't be enabled again until another version is installed), with a notice.
//   install      Available's Install / Installed's Update: the zip from the entry's URL (RigUpdateDownloader: https
//                to github.com / *.githubusercontent.com only), its size and SHA-256 against the entry, RigPluginZip's
//                check, ditto, then RigPluginStore.stage(requireSigned): SIGNATURE.json, every file, a pinned key.
//                Installed disabled, as every install (S1); the page then shows the permission sheet.
//   which release  Rig 2.2 (D69): an entry may list later releases for later Rigs (`newer`); everything here takes the
//                one this Rig works with (RigPluginCatalog.pick / update), never the entry's own fields.
//   updates      a signed installed plugin with a newer catalogue version is fetched and staged in the background.
//                Asking for no more than was approved, it is installed at a quiet moment (main.js
//                __rigShell.pluginQuiet: no input for 2 minutes, no drone, not recording; never mid-song), then
//                enabled and restarted as it was. Asking for more, it waits for the user's Update (the sheet again).
// Tests only, gated like RIG_UPDATE_FEED (RigUpdate.feedAllowed: a Debug build, the self-test, or the
// RigUpdateFeedAllowed default): RIG_PLUGIN_CATALOG (a file path / file URL, or an http://127.0.0.1 or https URL),
// RIG_PLUGIN_DOWNLOAD_BASE (packages from that origin instead of GitHub) and RIG_PLUGIN_TEST_KEY ("test-…:base64",
// an extra trusted key whose id can't be a pinned one).
#if os(macOS)
import AppKit
import Foundation

final class RigPluginCatalogHost {
    weak var plugins: RigPlugins?
    weak var host: RigHost?
    let persist: Bool
    static let defaultsKey = "RigPluginCatalog"
    static let minInterval: TimeInterval = 60
    /// How often a pending update asks whether now is a quiet moment.
    static var quietPoll: TimeInterval = 30

    let url: URL
    /// A test catalogue or download origin is set: nothing is kept in UserDefaults, no rate limit.
    let isTest: Bool
    let downloadBase: String
    private let testOrigin: String?
    /// Settings › Mac › Updates (RigUpdate.enabled, mirrored by the page).
    var updatesEnabled: () -> Bool = { false }
    /// May it touch the network at all (not in the self-test or with RIG_UPDATE_CHECK=0, unless a test catalogue).
    let networkAllowed: Bool

    private(set) var current: RigPluginCatalog?
    private var lastSeq: Int?
    private var lastDigest: String?
    private var memory: [String: Any] = [:]
    private(set) var fetchedAt: Date?
    private(set) var lastError: RigPluginCatalogError?
    private var client: RigPluginCatalogClient?
    private var waiters: [() -> Void] = []
    private var lastNetwork: Date?
    private var installing: [String: RigUpdateDownloader] = [:]
    /// Updates staged for a quiet moment (id → staged folder).
    private(set) var pending: [String: RigPluginStore.Staged] = [:]
    /// Updates that ask for more than was approved (id → version): Update shows the sheet.
    private(set) var needsOK: [String: String] = [:]
    private var quietTimer: Timer?
    private var quitObserver: NSObjectProtocol?

    init(plugins: RigPlugins, persist: Bool, env: [String: String] = ProcessInfo.processInfo.environment,
         gated: Bool = RigUpdate.feedAllowed) {
        self.plugins = plugins
        self.persist = persist
        var url = URL(string: RigPluginCatalog.defaultURL)!
        var test = false
        if gated, let s = env["RIG_PLUGIN_CATALOG"], !s.isEmpty {
            if s.hasPrefix("/") {
                url = URL(fileURLWithPath: s)
                test = true
            } else if let u = URL(string: s), let c = URLComponents(url: u, resolvingAgainstBaseURL: false),
                      u.isFileURL || c.scheme == "https" || (c.scheme == "http" && c.host == "127.0.0.1") {
                url = u
                test = true
            } else {
                NSLog("rig plugins: RIG_PLUGIN_CATALOG must be a file, https or http://127.0.0.1; ignored")
            }
        }
        var base = RigUpdateRelease.defaultDownloadBase
        if gated, let s = env["RIG_PLUGIN_DOWNLOAD_BASE"], !s.isEmpty, let c = URLComponents(string: s),
           c.scheme == "https" || (c.scheme == "http" && c.host == "127.0.0.1") {
            base = s
            test = true
        }
        if gated, let k = env["RIG_PLUGIN_TEST_KEY"], !k.isEmpty {
            if RigPluginKeys.addTestKey(spec: k) {
                NSLog("rig plugins: RIG_PLUGIN_TEST_KEY: a test signing key is trusted for this run")
                test = true
            } else {
                NSLog("rig plugins: RIG_PLUGIN_TEST_KEY is not test-<name>:<base64 Ed25519 key>; ignored")
            }
        }
        if test { NSLog("rig plugins: test catalogue %@, packages from %@", url.absoluteString, base) }
        self.url = url
        isTest = test
        downloadBase = base
        testOrigin = RigDownloadHosts.testOrigin(base: base, defaultBase: RigUpdateRelease.defaultDownloadBase)
        networkAllowed = test || (!RigSelfTest.requested && env["RIG_UPDATE_CHECK"] != "0")
        loadStored()
        // PLUGFOLDER (D66): a withdrawn version is refused from a folder too, at install, not only at the next check
        plugins.store.revokedCheck = { [weak self] id, version in self?.current?.isRevoked(id, version) == true }
        quitObserver = NotificationCenter.default.addObserver(forName: NSApplication.willTerminateNotification,
                                                              object: nil, queue: .main) { [weak self] _ in
            self?.discardPending()
        }
    }

    deinit {
        if let o = quitObserver { NotificationCenter.default.removeObserver(o) }
        quietTimer?.invalidate()
    }

    private var store: RigPluginStore? { plugins?.store }
    private var rigVersion: String { plugins?.rigVersion ?? "0.0.0" }
    private var userAgent: String { "Worship-Rig/\(RigUpdate.currentVersion)" }

    // MARK: kept catalogue

    private var usesDefaults: Bool { persist && !isTest }

    private var saved: [String: Any] {
        get { usesDefaults ? (UserDefaults.standard.dictionary(forKey: Self.defaultsKey) ?? [:]) : memory }
        set { if usesDefaults { UserDefaults.standard.set(newValue, forKey: Self.defaultsKey) } else { memory = newValue } }
    }

    private func loadStored() {
        let s = saved
        lastSeq = (s["seq"] as? NSNumber)?.intValue
        lastDigest = s["digest"] as? String
        // checked again: a key the app no longer pins (rotation) leaves no catalogue, but the seq floor stays
        if let d = s["data"] as? Data, case .success(let c) = RigPluginCatalog.parse(d, testOrigin: testOrigin) {
            current = c
        }
    }

    private func keep(_ c: RigPluginCatalog) {
        current = c
        lastSeq = c.seq
        lastDigest = c.digest
        saved = ["seq": c.seq, "digest": c.digest, "data": c.raw]
    }

    // MARK: launch, refresh

    /// RigPlugins.launch: the kept catalogue's revocations, before any plugin starts.
    func launch() {
        applyRevocations()
    }

    /// Fetch, check and keep the catalogue (see the header); `done` on the main thread either way.
    func refresh(reason: String, _ done: @escaping () -> Void = {}) {
        guard networkAllowed else {
            lastError = .init(code: "unsupported", message: "the catalogue is not read in this build or run")
            return done()
        }
        guard updatesEnabled() else {
            lastError = .init(code: "off", message: "update checks are off")
            return done()
        }
        waiters.append(done)
        guard client == nil else { return }
        let now = Date()
        if !isTest, let l = lastNetwork, now.timeIntervalSince(l) < Self.minInterval {
            return settle() // the last answer stands (at most one request a minute)
        }
        lastNetwork = now
        let c = RigPluginCatalogClient(url: url)
        client = c
        NSLog("rig plugins: reading the catalogue (%@)", reason)
        c.fetch(userAgent: userAgent) { [weak self] r in
            guard let self else { return }
            self.client = nil
            switch r {
            case .failure(let e):
                self.lastError = e
            case .success(let data):
                switch RigPluginCatalog.parse(data, testOrigin: self.testOrigin) {
                case .failure(let e):
                    self.lastError = e
                    NSLog("rig plugins: catalogue refused: %@", e.message)
                case .success(let cat):
                    if let e = RigPluginCatalog.accept(cat, lastSeq: self.lastSeq, lastDigest: self.lastDigest) {
                        self.lastError = e
                        NSLog("rig plugins: catalogue refused: %@", e.message)
                    } else {
                        self.lastError = nil
                        self.fetchedAt = Date()
                        self.keep(cat)
                        self.applyRevocations()
                        self.planUpdates()
                    }
                }
            }
            self.settle()
        }
    }

    private func settle() {
        let w = waiters
        waiters = []
        plugins?.changed()
        w.forEach { $0() }
    }

    private func installedVersions() -> [String: String] {
        var out: [String: String] = [:]
        for p in store?.list(rigVersion: rigVersion) ?? [] { out[p.id] = p.manifest.version }
        return out
    }

    /// PLUGFOLDER (D66): the installed ids that came from a folder (never offered, updated or replaced from here).
    private func folderIds() -> Set<String> {
        guard let store else { return [] }
        return Set(store.list(rigVersion: rigVersion).map(\.id).filter { !store.fromCatalogue($0) })
    }

    /// `pluginCatalog`: Available and the state of the catalogue.
    func view() -> [String: Any] {
        var v: [String: Any] = ["ok": true, "off": !updatesEnabled(), "fetching": client != nil,
                                "installing": installing.keys.sorted(), "rigVersion": rigVersion,
                                "available": current?.offers(installed: installedVersions(), fromFolder: folderIds(),
                                                             rigVersion: rigVersion)
                                    ?? []]
        if let c = current {
            v["seq"] = c.seq
            v["generated"] = c.generated
        }
        if let f = fetchedAt { v["fetchedAt"] = (f.timeIntervalSince1970 * 1000).rounded() }
        if let e = lastError { v["error"] = ["code": e.code, "message": e.message] }
        return v
    }

    /// Installed's Update: a newer catalogue version of `p`, or nil.
    func updateInfo(_ p: RigInstalledPlugin) -> [String: Any]? {
        // PLUGFOLDER (D66): a plugin from a folder is updated from its folder only
        guard let c = current, store?.fromCatalogue(p.id) == true,
              let e = c.update(p.id, installed: p.manifest.version, rigVersion: rigVersion) else { return nil }
        return ["version": e.version, "pending": pending[p.id] != nil, "needsApproval": needsOK[p.id] == e.version]
    }

    // MARK: revocations

    func applyRevocations() {
        guard let c = current, let store, let plugins else { return }
        var changed = false
        for p in store.list(rigVersion: rigVersion) where c.isRevoked(p.id, p.manifest.version)
            && store.revokedVersion(p.id) != p.manifest.version {
            store.setRevoked(p.id, p.manifest.version)
            store.setEnabled(p.id, false)
            plugins.stop(p.id, reason: RigPluginStopReason.disable)
            changed = true
            NSLog("rig plugins: %@ %@ was withdrawn: stopped and disabled", p.id, p.manifest.version)
            notify(p.manifest.name, "version \(p.manifest.version) was withdrawn, so it is turned off. "
                   + "Update or remove it in Settings › Plugins.")
        }
        if changed {
            plugins.pushExports()
            plugins.changed()
        }
    }

    private func notify(_ name: String, _ text: String) {
        host?.webView.callAsyncJavaScript(
            "const s = window.__rigShell; if (s && typeof s.pluginNotify === 'function') s.pluginNotify(name, text);",
            arguments: ["name": RigPluginText.display(name, max: RigPluginText.nameMax), "text": text], in: nil,
            in: .page, completionHandler: nil)
    }

    // MARK: install

    /// Available's Install (and Installed's Update): see the header. Installed disabled; the page shows the sheet.
    func install(_ id: String, _ done: @escaping (Result<RigInstalledPlugin, RigPluginFilesError>) -> Void) {
        guard let c = current, let store, let plugins else {
            return done(.failure(RigPluginFilesError(code: "not-found", message: "the catalogue isn't loaded yet")))
        }
        let have = installedVersions()[id]
        if let e = c.installCheck(id, installed: have, fromFolder: have != nil && !store.fromCatalogue(id),
                                  rigVersion: rigVersion) {
            return done(.failure(RigPluginFilesError(code: e.code, message: e.message)))
        }
        if let s = pending.removeValue(forKey: id) { store.discard(s) } // the user's install replaces it
        guard installing[id] == nil, let entry = c.pick(id, rigVersion: rigVersion) else {
            return done(.failure(RigPluginFilesError(code: "busy", message: "it is being installed already")))
        }
        fetch(entry) { [weak self] r in
            guard let self else { return }
            switch r {
            case .failure(let e): done(.failure(e))
            case .success(let staged):
                self.needsOK.removeValue(forKey: id)
                plugins.commitStaged(staged, origin: "catalogue", done: done)
            }
            self.plugins?.changed()
        }
        plugins.changed()
    }

    private func fetch(_ entry: RigPluginCatalogEntry,
                       _ done: @escaping (Result<RigPluginStore.Staged, RigPluginFilesError>) -> Void) {
        guard let store else { return }
        let work = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            .appendingPathComponent("rig-plugin-\(UUID().uuidString)", isDirectory: true)
        NSLog("rig plugins: downloading %@ %@", entry.id, entry.version)
        installing[entry.id] = RigPluginPackage.fetch(entry, store: store, rigVersion: rigVersion,
                                                      downloadBase: downloadBase, work: work, userAgent: userAgent) {
            [weak self] r in
            try? FileManager.default.removeItem(at: work)
            self?.installing.removeValue(forKey: entry.id)
            if case .failure(let e) = r { NSLog("rig plugins: %@ not installed: %@", entry.id, e.message) }
            done(r)
        }
    }

    // MARK: updates

    /// After each accepted catalogue: every signed installed plugin with a newer version is fetched, one at a time.
    private func planUpdates() {
        guard let c = current, let store else { return }
        let todo = store.list(rigVersion: rigVersion).filter { p in
            guard p.signed, store.fromCatalogue(p.id), // PLUGFOLDER: a folder plugin updates from its folder
                  installing[p.id] == nil, pending[p.id] == nil,
                  let e = c.update(p.id, installed: p.manifest.version, rigVersion: rigVersion) else { return false }
            return needsOK[p.id] != e.version
        }
        next(todo[...])
    }

    private func next(_ todo: ArraySlice<RigInstalledPlugin>) {
        guard let p = todo.first, let store else { return }
        // asked again: the catalogue may have changed since planUpdates (CATALOG, D69: a withdrawn newer release leaves
        // an older one picked, which must never be staged as an update)
        guard let e = current?.update(p.id, installed: p.manifest.version, rigVersion: rigVersion) else {
            return next(todo.dropFirst())
        }
        fetch(e) { [weak self] r in
            guard let self else { return }
            if case .success(let staged) = r {
                let approved = store.approved(p.id)
                let sameKind = store.approvedKind(p.id) == nil || store.approvedKind(p.id) == staged.manifest.kind.rawValue
                if approved == nil || (sameKind && RigPluginGrants.covers(approved: approved,
                                                                          requested: staged.manifest.permissions)) {
                    self.pending[p.id] = staged
                    self.scheduleQuiet()
                } else {
                    store.discard(staged)
                    self.needsOK[p.id] = e.version
                    NSLog("rig plugins: %@ %@ asks for more: it waits for Update", p.id, e.version)
                }
                self.plugins?.changed()
            }
            self.next(todo.dropFirst())
        }
    }

    private func scheduleQuiet() {
        guard quietTimer == nil else { return }
        let t = Timer(timeInterval: Self.quietPoll, repeats: true) { [weak self] _ in self?.tryQuiet() }
        RunLoop.main.add(t, forMode: .common)
        quietTimer = t
        tryQuiet()
    }

    /// Asks the page whether now is a quiet moment; applies the pending updates if so.
    private func tryQuiet() {
        guard !pending.isEmpty else {
            quietTimer?.invalidate()
            quietTimer = nil
            return
        }
        guard let wv = host?.webView else { return }
        wv.callAsyncJavaScript(
            "const s = window.__rigShell; return !!(s && typeof s.pluginQuiet === 'function' && s.pluginQuiet());",
            arguments: [:], in: nil, in: .page) { [weak self] r in
            if case .success(let v) = r, (v as? Bool) == true { self?.applyPending() }
        }
    }

    private func applyPending() {
        guard let plugins, let store else { return }
        let all = pending
        pending = [:]
        quietTimer?.invalidate()
        quietTimer = nil
        for (id, staged) in all {
            let wasEnabled = store.isEnabled(id)
            let wasRunning = plugins.runner(id).map { RigPlugins.live($0.state) } ?? false
            plugins.commitStaged(staged, origin: "catalogue") { [weak plugins] r in
                guard let plugins, case .success(let p) = r else { return }
                NSLog("rig plugins: %@ updated to %@ at a quiet moment", id, p.manifest.version)
                if wasEnabled, plugins.notApproved(p) == nil, plugins.blocked(p) == nil {
                    plugins.setEnabled(id, true)
                    if wasRunning { _ = plugins.start(id, user: false) }
                }
                plugins.changed()
            }
        }
    }

    private func discardPending() {
        for s in pending.values { store?.discard(s) }
        pending = [:]
    }
}
#endif
