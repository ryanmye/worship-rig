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
//                Installed disabled, as every install (S1); the page then shows the permission sheet. 2.14: a copy of that
//                very package (id, version, SHA-256) that waits is installed instead, nothing is fetched twice; a plugin is
//                never updated while Perform is locked: an update that comes then waits
//   work         2.14: RigPlugins.setWork says what is done for a plugin, also when Rig began it: every bar in Settings.
//   waiting      2.14: a checked download that waits is kept over a quit (RigPluginStore.keepWaiting) and checked again from
//                nothing at launch (`reopen`); what the catalogue doesn't name any more goes. One a plugin
//                Cancel ends a download that Rig began too, and that version isn't fetched again by itself in this run
//   which release  Rig 2.2 (D69): an entry may list later releases for later Rigs (`newer`); everything here takes the
//                one this Rig works with (RigPluginCatalog.pick / update), never the entry's own fields.
//   updates      a signed installed plugin with a newer catalogue version is fetched and staged in the background.
//                Asking for no more than was approved, it is installed at a quiet moment (main.js
//                __rigShell.pluginQuiet: no input for 2 minutes, no drone, not recording, not locked), then
//                enabled and restarted as it was. Asking for more, it waits for the user's Update (the sheet again).
//   PLUGAUTO (Rig 2.6, D80; RigPluginAutoUpdate.swift has the rules):
//     from a folder, signed   a plugin added from a folder that a pinned key signed, listed in the catalogue and
//                unchanged since, follows the catalogue like one installed from there (`route`, `examine`); its first
//                catalogue update makes it one
//     from a folder, unsigned   only with "Update automatically" on for it: its folder is looked at at launch, when
//                Settings › Plugins opens and every 15 minutes (one lstat unless its manifest changed), never fetching a
//                file from the cloud; a newer version that has settled is staged and installed at the same quiet moment
//     the switch  "Update automatically" (RigPluginStore.autoUpdate): off, a catalogue plugin is only offered Update
//     last check  RigPluginAutoUpdate.check when an update is staged and again right before it is installed. Not while a
//                plugin plays or this one has a window or an import open (RigPlugins.updateBusy)
//     notice      "X updated to version 1.2.0.", not while Perform is locked (main.js __rigShell.pluginUpdated)
//   DELTA (Rig 2.14.1, D114): an update downloads only what changed (RigPluginDelta.swift); what is checked stays the same
//   PLUGSOUNDS (Rig 2.8, D96): an update's own sampled sounds are made ready before it is asked for a quiet moment, and go in
//                right after it (RigPluginPacks); an install's bar counts them too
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
    private var installing: [String: RigPluginDownload] = [:]
    /// Where each download is put together: gone when Rig is quit.
    private var works: [String: URL] = [:]
    /// An update staged for a quiet moment.
    struct Pending {
        let staged: RigPluginStore.Staged
        let route: RigPluginAutoUpdate.Route
        /// Of the package it came from (nil: a folder).
        var sha: String? = nil
    }
    /// id → its update.
    private(set) var pending: [String: Pending] = [:]
    /// 2.14: here, but only the user's Update installs it: it asks for more, or "Update automatically" is off.
    private(set) var aside: [String: Pending] = [:]
    /// 2.14: a download by itself that the user cancelled (id → version).
    private var declined: [String: String] = [:]
    /// 2.14: kept from the last run, being checked again; what came meanwhile.
    private var reopening = Set<String>()
    private var afterReopen: [() -> Void] = []
    /// Updates that ask for more than was approved (id → version): Update shows the sheet.
    private(set) var needsOK: [String: String] = [:]
    private var quietTimer: Timer?
    /// PLUGAUTO: a signed plugin from a folder → is it still what was added? By `examineKey`; absent: not known yet.
    private var untouched: [String: (key: String, ok: Bool)] = [:]
    /// On `lookQueue`: what each looked like when its files were last read, and the answer (a plugin with recordings is
    /// large: its files are read again only once one of them changes).
    private var examined: [String: (mine: RigPluginFolderLook?, folder: RigPluginFolderLook?, ok: Bool)] = [:]
    /// PLUGAUTO: the folders of the unsigned plugins that update from theirs.
    private var watches: [String: RigPluginFolderWatch] = [:]
    /// The manifest stamp a folder had when nothing newer was in it.
    private var stamps: [String: String] = [:]
    private var looking = Set<String>()
    private var lookAgain: [String: DispatchWorkItem] = [:]
    private var folderTimer: Timer?
    static var folderPoll: TimeInterval = 15 * 60
    private static let lookQueue = DispatchQueue(label: "rig.plugins.folders", qos: .utility)
    /// The self-test: asked instead of the page whether now is a quiet moment.
    var quietForTest: (() -> Bool)?
    /// The self-test: is Perform locked?
    var lockedForTest: (() -> Bool)?
    private var quitObserver: NSObjectProtocol?
    /// PLUGSOUNDS: how much came of each package (its sounds' bar goes on from there).
    private var downloaded: [String: Int64] = [:]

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
            self?.works.values.forEach { try? FileManager.default.removeItem(at: $0) }
        }
    }

    deinit {
        if let o = quitObserver { NotificationCenter.default.removeObserver(o) }
        quietTimer?.invalidate()
        folderTimer?.invalidate()
    }

    private var store: RigPluginStore? { plugins?.store }
    private var rigVersion: String { plugins?.rigVersion ?? "0.0.0" }
    var userAgent: String { "Worship-Rig/\(RigUpdate.currentVersion)" }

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
        reopen()
        checkFolders()
    }

    /// 2.14: the downloads that waited when Rig was quit.
    private func reopen() {
        guard let store else { return }
        let all = store.waitingAtLaunch(), rig = rigVersion, have = installedVersions()
        guard !all.isEmpty else { return }
        reopening.formUnion(all.keys)
        examine { [weak self] in // which plugins follow the catalogue is known then
            for (id, w) in all {
                guard let self else { return }
                let e = have[id].flatMap { self.current?.update(id, installed: $0, rigVersion: rig) }
                self.plugins?.setWork(id, RigPluginWork(step: .checking, auto: true))
                RigPluginStore.installQueue.async { [weak self] in
                    let r = store.reopen(id, w, entry: e, rigVersion: rig)
                    DispatchQueue.main.async {
                        guard let self else { return }
                        self.reopening.remove(id)
                        self.plugins?.setWork(id, nil)
                        switch r {
                        case .failure(let x): NSLog("rig plugins: %@ %@ that waited is not taken: %@", id, w.version, x.message)
                        case .success(let s):
                            NSLog("rig plugins: %@ %@ from the last run is checked and waits", id, w.version)
                            if case .install = self.verdict(s, .catalogue) {
                                self.offer(s, .catalogue, sha: w.sha)
                            } else if let e { self.keep(e, s) }
                        }
                        self.plugins?.changed()
                        guard self.reopening.isEmpty else { return }
                        let then = self.afterReopen
                        self.afterReopen = []
                        then.forEach { $0() }
                    }
                }
            }
        }
    }

    /// Settings › Plugins opened: the unsigned plugins' folders, and which signed ones follow the catalogue (also with
    /// update checks off).
    func opened() {
        checkFolders()
        examine()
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
            var fresh = false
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
                        fresh = true
                    }
                }
            }
            guard fresh else { return self.settle() }
            self.examine { [weak self] in
                self?.planUpdates()
                self?.plugins?.packs?.plan() // PLUGSOUNDS
                self?.settle()
            }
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

    /// PLUGFOLDER (D66): the installed ids that came from a folder and don't follow the catalogue (PLUGAUTO): never
    /// offered, updated or replaced from here.
    private func folderIds() -> Set<String> {
        guard let store else { return [] }
        return Set(store.list(rigVersion: rigVersion).filter { !store.fromCatalogue($0.id) && route($0) != .catalogue }
            .map(\.id))
    }

    // MARK: what updates by itself (PLUGAUTO, D80)

    func route(_ p: RigInstalledPlugin) -> RigPluginAutoUpdate.Route? {
        guard let store else { return nil }
        let known = untouched[p.id].map { $0.key == Self.examineKey(p) && $0.ok } ?? false
        return RigPluginAutoUpdate.route(signed: p.signed, fromCatalogue: store.fromCatalogue(p.id), listed: listed(p.id),
                                         untouched: known, hasFolder: store.source(p.id) != nil)
    }

    private func listed(_ id: String) -> Bool { current?.plugins.contains { $0.id == id } == true }

    /// The switch as it stands, or nil when `p` can't update by itself.
    func autoUpdate(_ p: RigInstalledPlugin) -> Bool? {
        route(p).map { RigPluginAutoUpdate.on($0, choice: store?.autoUpdate(p.id)) }
    }

    /// Signed and listed, but being worked on in its folder: it stays with that folder.
    func folderChanged(_ p: RigInstalledPlugin) -> Bool {
        guard p.signed, listed(p.id), store?.fromCatalogue(p.id) == false, let u = untouched[p.id] else { return false }
        return u.key == Self.examineKey(p) && !u.ok
    }

    private static func examineKey(_ p: RigInstalledPlugin) -> String { "\(p.manifest.version) \(p.installedAt)" }

    /// Every signed plugin from a folder that the catalogue lists, checked again (RigPluginFolderLook.untouched; off the
    /// main thread), then `done` on it.
    private func examine(_ done: @escaping () -> Void = {}) {
        guard let store else { return done() }
        let todo = store.list(rigVersion: rigVersion).filter { $0.signed && !store.fromCatalogue($0.id) && listed($0.id) }
            .map { ($0, store.source($0.id)) }
        guard !todo.isEmpty else { return done() }
        Self.lookQueue.async { [weak self] in
            let found = todo.map { p, dir -> (RigInstalledPlugin, Bool) in
                let mine = RigPluginFolderLook.at(p.dir), folder = dir.flatMap { RigPluginFolderLook.at($0) }
                if let e = self?.examined[p.id], e.mine == mine, e.folder == folder { return (p, e.ok) }
                let ok = RigPluginFolderLook.untouched(p, source: dir)
                self?.examined[p.id] = (mine, folder, ok)
                return (p, ok)
            }
            DispatchQueue.main.async {
                guard let self else { return }
                for (p, ok) in found { self.untouched[p.id] = (Self.examineKey(p), ok) }
                self.plugins?.changed()
                done()
            }
        }
    }

    /// The switch on a plugin's page. false: this one can't update by itself.
    func setAutoUpdate(_ id: String, _ on: Bool) -> Bool {
        guard let store, case .success(let p) = store.load(id, rigVersion: rigVersion), let r = route(p) else { return false }
        store.setAutoUpdate(id, on)
        if on { declined.removeValue(forKey: id) }
        if !on, let u = pending.removeValue(forKey: id), u.sha != nil { aside[id] = u } // Update still has it
        else if !on || r == .folder { dropPending(id) }
        guard on else { return true }
        if r == .folder { checkFolders() } else if networkAllowed, updatesEnabled() { planUpdates() }
        return true
    }

    /// RigPlugins: another version of `id` was installed, whoever asked.
    func installed(_ id: String) {
        dropPending(id)
        examine { [weak self] in
            guard let self, self.networkAllowed, self.updatesEnabled() else { return }
            self.planUpdates()
        }
    }

    /// What was staged or known about an update of `id` goes.
    func dropPending(_ id: String) {
        for u in [pending.removeValue(forKey: id), aside.removeValue(forKey: id)] { if let u { store?.discard(u.staged) } }
        needsOK.removeValue(forKey: id)
        watches.removeValue(forKey: id)
        stamps.removeValue(forKey: id)
        lookAgain.removeValue(forKey: id)?.cancel()
    }

    private func verdict(_ staged: RigPluginStore.Staged, _ route: RigPluginAutoUpdate.Route)
        -> RigPluginAutoUpdate.Verdict {
        let id = staged.manifest.id
        guard let store, case .success(let p) = store.load(id, rigVersion: rigVersion) else { return .no("not installed") }
        guard self.route(p) == route, autoUpdate(p) == true else { return .no("it no longer updates by itself") }
        return RigPluginAutoUpdate.check(p, staged, route: route, approved: store.approved(id),
                                         approvedKind: store.approvedKind(id),
                                         withdrawn: current?.isRevoked(id, staged.manifest.version) == true)
    }

    /// A staged update: installed at a quiet moment, or it waits for the user's Update, or it goes.
    /// PLUGSOUNDS: with the sounds it brings, if they changed: made ready first, so both go in at once. `then`: that is done.
    private func offer(_ staged: RigPluginStore.Staged, _ route: RigPluginAutoUpdate.Route, sha: String? = nil,
                       base: Int64 = 0, _ then: @escaping () -> Void = {}) {
        let id = staged.manifest.id, version = staged.manifest.version
        for old in [pending.removeValue(forKey: id), aside.removeValue(forKey: id)] { if let old { store?.discard(old.staged) } }
        needsOK.removeValue(forKey: id)
        switch verdict(staged, route) {
        case .install:
            pending[id] = Pending(staged: staged, route: route, sha: sha)
            if let sha { store?.keepWaiting(staged, sha: sha) }
            if let packs = plugins?.packs {
                packs.prepare(staged, base: base) { [weak self] in // before the quiet moment is asked about: that may be now
                    self?.tryQuiet()
                    then()
                }
            } else { then() }
            scheduleQuiet()
        case .ask:
            if let sha {
                aside[id] = Pending(staged: staged, route: route, sha: sha)
                store?.keepWaiting(staged, sha: sha)
            } else { store?.discard(staged) }
            needsOK[id] = version
            NSLog("rig plugins: %@ %@ asks for more: it waits for the user", id, version)
            then()
        case .no(let why):
            store?.discard(staged)
            NSLog("rig plugins: %@ %@ not taken: %@", id, version, why)
            then()
        }
        plugins?.changed()
    }

    // MARK: an unsigned plugin's own folder (PLUGAUTO)

    /// Every unsigned plugin whose switch is on: is something newer in its folder? Quiet about everything else: a folder
    /// that is gone, not readable or not all here yet is looked at again next time.
    func checkFolders() {
        guard let store else { return }
        let ids = store.autoUpdateIds()
        var any = false
        for id in ids {
            guard case .success(let p) = store.load(id, rigVersion: rigVersion), route(p) == .folder,
                  let dir = store.source(id) else { continue }
            any = true
            look(p, dir)
        }
        if any, folderTimer == nil {
            let t = Timer(timeInterval: Self.folderPoll, repeats: true) { [weak self] _ in self?.checkFolders() }
            t.tolerance = Self.folderPoll / 10
            RunLoop.main.add(t, forMode: .common)
            folderTimer = t
        } else if !any {
            folderTimer?.invalidate()
            folderTimer = nil
        }
    }

    private func look(_ p: RigInstalledPlugin, _ dir: URL) {
        guard looking.insert(p.id).inserted else { return }
        lookAgain.removeValue(forKey: p.id)?.cancel()
        let known = stamps[p.id]
        Self.lookQueue.async { [weak self] in
            let stamp = RigPluginFolderLook.manifestStamp(dir)
            let same = stamp != nil && stamp == known
            let now = same ? nil : RigPluginFolderLook.at(dir)
            let names = now?.waiting == nil && now != nil ? RigPluginFolderLook.names(dir) : nil
            let sizes = names == nil ? [:] : RigPluginFolderWatch.sizes(p)
            DispatchQueue.main.async {
                guard let self else { return }
                self.looking.remove(p.id)
                guard !same, let store = self.store, case .success(let q) = store.load(p.id, rigVersion: self.rigVersion),
                      Self.examineKey(q) == Self.examineKey(p), self.autoUpdate(q) == true else { return }
                var w = self.watches[p.id] ?? RigPluginFolderWatch()
                let step = w.look(now, names: names, id: p.id, version: p.manifest.version, installed: sizes,
                                  at: ProcessInfo.processInfo.systemUptime)
                self.watches[p.id] = w
                switch step {
                case .nothing: self.stamps[p.id] = stamp
                case .later: break
                case .again(let s): self.lookLater(p.id, s)
                case .take:
                    if let now, let names { self.take(q, dir, now, names.version) }
                }
            }
        }
    }

    private func lookLater(_ id: String, _ s: TimeInterval) {
        let w = DispatchWorkItem { [weak self] in
            guard let self, let store = self.store, let dir = store.source(id),
                  case .success(let p) = store.load(id, rigVersion: self.rigVersion), self.route(p) == .folder,
                  self.autoUpdate(p) == true else { return }
            self.lookAgain.removeValue(forKey: id)
            self.look(p, dir)
        }
        lookAgain[id]?.cancel()
        lookAgain[id] = w
        DispatchQueue.main.asyncAfter(deadline: .now() + s + 0.05, execute: w)
    }

    /// The folder settled: copied and checked as an install is, and only if nothing in it moved meanwhile.
    private func take(_ p: RigInstalledPlugin, _ dir: URL, _ seen: RigPluginFolderLook, _ version: String) {
        guard let store, looking.insert(p.id).inserted else { return }
        let rig = rigVersion
        RigPluginStore.installQueue.async { [weak self] in
            var r: Result<RigPluginStore.Staged, RigPluginFilesError>
            do {
                r = .success(try RigPluginFolderLook.withoutFetching { try store.stage(from: dir, rigVersion: rig) })
            } catch let e as RigPluginFilesError { r = .failure(e) } catch {
                r = .failure(RigPluginFilesError(code: "failed", message: "\(error)"))
            }
            let still = RigPluginFolderLook.at(dir) == seen
            DispatchQueue.main.async {
                guard let self else { return }
                self.looking.remove(p.id)
                var w = self.watches[p.id] ?? RigPluginFolderWatch()
                guard still else { // it moved while it was copied: once more from the start
                    if case .success(let s) = r { store.discard(s) }
                    w.forget()
                    self.watches[p.id] = w
                    return self.lookLater(p.id, RigPluginFolderWatch.settle)
                }
                w.settled = seen
                self.watches[p.id] = w
                switch r {
                case .failure(let e):
                    NSLog("rig plugins: %@ %@ in its folder not taken: %@", p.id, version, e.message)
                case .success(let s): self.offer(s, .folder)
                }
            }
        }
    }

    /// `pluginCatalog`: Available and the state of the catalogue.
    func view() -> [String: Any] {
        var v: [String: Any] = ["ok": true, "off": !updatesEnabled(), "fetching": client != nil,
                                "installing": plugins?.work.keys.filter { !$0.isEmpty }.sorted() ?? [], "rigVersion": rigVersion,
                                "work": plugins?.work.mapValues(\.view) ?? [:],
                                "available": (current?.offers(installed: installedVersions(), fromFolder: folderIds(),
                                                             rigVersion: rigVersion) ?? []).map(withSounds),
                                // PACKS (D100): Settings › Sounds & Samples › More sounds
                                "packs": current?.packOffers(installed: installedVersions(), rigVersion: rigVersion) ?? []]
        if let c = current {
            v["seq"] = c.seq
            v["generated"] = c.generated
        }
        if let f = fetchedAt { v["fetchedAt"] = (f.timeIntervalSince1970 * 1000).rounded() }
        if let e = lastError { v["error"] = ["code": e.code, "message": e.message] }
        return v
    }

    /// 2.14: how much of its sounds an offer would really bring (`soundsToCome`: 0 when they are here).
    private func withSounds(_ o: [String: Any]) -> [String: Any] {
        guard o["soundPack"] != nil, let id = o["id"] as? String, let e = current?.pick(id, rigVersion: rigVersion) else { return o }
        return o.merging(["soundsToCome": plugins?.packs?.toCome(e) ?? 0]) { $1 }
    }

    /// 2.14: what waits for `id`, if it is the very package the catalogue names now.
    private func copy(of e: RigPluginCatalogEntry) -> Pending? {
        [pending[e.id], aside[e.id]].compactMap { $0 }.first {
            RigPluginAutoUpdate.reuses($0.staged, sha: $0.sha, entry: e)
                && FileManager.default.fileExists(atPath: $0.staged.staging.path)
        }
    }

    /// Installed's Update: a newer catalogue version of `p`, or nil.
    func updateInfo(_ p: RigInstalledPlugin) -> [String: Any]? {
        let r = route(p)
        if r == .folder { // PLUGAUTO: only what waits (its page has Update from folder)
            guard let v = pending[p.id]?.staged.manifest.version ?? needsOK[p.id] else { return nil }
            return ["version": v, "pending": pending[p.id] != nil, "needsApproval": needsOK[p.id] == v, "folder": true]
        }
        // PLUGFOLDER (D66): else a plugin from a folder is updated from its folder only
        guard let c = current, r == .catalogue,
              let e = c.update(p.id, installed: p.manifest.version, rigVersion: rigVersion) else { return nil }
        // 2.14: `ready`: it is here, Update downloads nothing; `waits`: what of the plugins speaks against it now
        let here = copy(of: e) != nil, waiting = here && pending[p.id] != nil
        return ["version": e.version, "pending": waiting, "needsApproval": needsOK[p.id] == e.version, "ready": here,
                "canBeLess": RigPluginDownload.canBeLess(e.size),
                "size": e.size, "soundsToCome": plugins?.packs?.toCome(e) ?? 0,
                "waits": plugins?.updateWaits?(p.id) ?? []]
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
            notify(p.manifest.name, p.manifest.kind == .content // PACKS (D100): its sounds stay until the user takes them out
                ? "version \(p.manifest.version) was withdrawn. You can remove it in Settings › Sounds & Samples."
                : "version \(p.manifest.version) was withdrawn, so it is turned off. "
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
        if reopening.contains(id) { return afterReopen.append { [weak self] in self?.install(id, done) } }
        let have = installedVersions()[id]
        if let e = c.installCheck(id, installed: have, fromFolder: have != nil && folderIds().contains(id),
                                  rigVersion: rigVersion) {
            return done(.failure(RigPluginFilesError(code: e.code, message: e.message)))
        }
        guard installing[id] == nil, !updating.contains(id), let entry = c.pick(id, rigVersion: rigVersion) else {
            return done(.failure(RigPluginFilesError(code: "busy", message: "it is on its way already")))
        }
        declined.removeValue(forKey: id)
        // 2.14: the very package that waits here is installed; anything else that waits goes
        let ready = copy(of: entry)
        for u in [pending.removeValue(forKey: id), aside.removeValue(forKey: id)] {
            if let u, u.staged.staging != ready?.staged.staging { store.discard(u.staged) }
        }
        if let ready, let u = usable(ready) {
            NSLog("rig plugins: %@ %@ is here already: nothing to download", id, entry.version)
            return put(entry, u, have: have, done)
        }
        fetch(entry) { [weak self] r in
            guard let self else { return }
            switch r {
            case .failure(let e):
                self.plugins?.setWork(id, nil)
                self.plugins?.changed()
                done(.failure(e))
            case .success(let staged):
                self.put(entry, staged, have: have, done)
            }
        }
        plugins.changed()
    }

    /// The checks of an update by itself, for a copy that waits: withdrawn, not signed, or not above what is installed: gone.
    private func usable(_ u: Pending) -> RigPluginStore.Staged? {
        let id = u.staged.manifest.id
        guard let store, case .success(let p) = store.load(id, rigVersion: rigVersion) else { return u.staged }
        if case .no(let why) = RigPluginAutoUpdate.check(p, u.staged, route: .catalogue, approved: store.approved(id),
                                                         approvedKind: store.approvedKind(id),
                                                         withdrawn: current?.isRevoked(id, u.staged.manifest.version) == true) {
            NSLog("rig plugins: %@ %@ that waits is not taken: %@", id, u.staged.manifest.version, why)
            store.discard(u.staged)
            return nil
        }
        return u.staged
    }

    /// The user's install, once its files are here and checked. An update waits while Perform is locked (it may be the middle
    /// of a service by now: the download took its time).
    private func put(_ entry: RigPluginCatalogEntry, _ staged: RigPluginStore.Staged, have: String?,
                     _ done: @escaping (Result<RigInstalledPlugin, RigPluginFilesError>) -> Void) {
        let id = entry.id
        updating.insert(id)
        plugins?.setWork(id, RigPluginWork(step: .installing))
        isLocked { [weak self] locked in
            guard let self, let plugins = self.plugins, let store = self.store else { return }
            if locked, have != nil {
                self.updating.remove(id)
                plugins.setWork(id, nil)
                self.keep(entry, staged)
                return done(.failure(RigPluginFilesError(code: "locked", message: "Perform is locked. The update is here and waits")))
            }
            self.needsOK.removeValue(forKey: id)
            plugins.commitStaged(staged, origin: "catalogue") { [weak self] r in
                self?.updating.remove(id)
                plugins.setWork(id, nil)
                if case .success(let p) = r {
                    if p.manifest.kind == .content { // PACKS (D100): it asks for nothing: Get was the yes, to its sounds too
                        store.approve(p.id, p.manifest.permissions, kind: p.manifest.kind.rawValue)
                        store.setPackWanted(p.id, true)
                        plugins.packs?.get(p.id, base: self?.takeDownloaded(p.id) ?? 0) { _ in }
                    } else { plugins.packs?.follow(p.id) }
                }
                done(r)
                plugins.changed()
            }
        }
    }

    /// Checked, and it has to wait: by itself for a quiet moment, or for the user's Update.
    private func keep(_ entry: RigPluginCatalogEntry, _ staged: RigPluginStore.Staged) {
        let u = Pending(staged: staged, route: .catalogue, sha: entry.sha256)
        store?.keepWaiting(staged, sha: entry.sha256)
        switch verdict(staged, .catalogue) {
        case .install:
            pending[entry.id] = u
            scheduleQuiet()
        case .ask:
            aside[entry.id] = u
            needsOK[entry.id] = entry.version
        case .no: aside[entry.id] = u // it doesn't update by itself; `usable` looks again
        }
        plugins?.changed()
    }

    /// The page's word on Perform's lock.
    private func isLocked(_ done: @escaping (Bool) -> Void) {
        if let l = lockedForTest { return done(l()) }
        guard let wv = host?.webView else { return done(false) }
        wv.callAsyncJavaScript(
            "const s = window.__rigShell; return !!(s && typeof s.performLocked === 'function' && s.performLocked());",
            arguments: [:], in: nil, in: .page) { r in
            if case .success(let v) = r { done(v as? Bool == true) } else { done(false) }
        }
    }

    /// Updates that are going in right now.
    private var updating = Set<String>()

    /// PLUGSOUNDS: the package just downloaded for `id`, once.
    func takeDownloaded(_ id: String) -> Int64? { downloaded.removeValue(forKey: id) }

    func cancelInstall(_ id: String) {
        guard let d = installing[id] else { return }
        if plugins?.work[id]?.auto == true { declined[id] = coming[id] }
        d.cancel()
    }
    /// The version each download is.
    private var coming: [String: String] = [:]

    /// Its work (RigPlugins.setWork) stays at `checking` when it ends: the caller says what comes next, or that it is over.
    private func fetch(_ entry: RigPluginCatalogEntry, auto: Bool = false,
                       _ done: @escaping (Result<RigPluginStore.Staged, RigPluginFilesError>) -> Void) {
        guard let store else { return }
        let work = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            .appendingPathComponent("rig-plugin-\(UUID().uuidString)", isDirectory: true)
        NSLog("rig plugins: downloading %@ %@", entry.id, entry.version)
        // PLUGSOUNDS: one bar for the plugin and the sounds that will come after it
        let sounds = Int64(plugins?.packs?.toCome(entry, auto: auto) ?? 0)
        // 2.14.1: what the installed version has isn't downloaded; how much that leaves is known in a moment, and of the
        // sounds only when it is their turn
        let have = try? store.load(entry.id, rigVersion: rigVersion).get()
        let asks = have != nil && RigPluginDownload.canBeLess(entry.size)
        var now = RigPluginWork(step: .downloading, total: asks ? 0 : Int64(entry.size) + sounds, sounds: asks ? 0 : sounds,
                                auto: auto, atMost: sounds > 0 && plugins?.packs?.canBeLess(entry) == true)
        plugins?.setWork(entry.id, now)
        coming[entry.id] = entry.version
        works[entry.id] = work
        installing[entry.id] = RigPluginPackage.fetch(entry, store: store, rigVersion: rigVersion,
                                                      downloadBase: downloadBase, work: work, userAgent: userAgent,
                                                      source: have.map { RigDeltaSource(dir: $0.dir, files: $0.files.keys.sorted()) },
                                                      progress: { [weak self] got, total in
            now.got = got
            now.total = total + sounds
            now.sounds = sounds
            self?.plugins?.setWork(entry.id, now)
        }, checking: { [weak self] in
            now.step = .checking
            self?.plugins?.setWork(entry.id, now)
        }) { [weak self] r in
            try? FileManager.default.removeItem(at: work)
            let came = self?.installing.removeValue(forKey: entry.id)?.total
            if case .success = r { self?.downloaded[entry.id] = came }
            self?.coming.removeValue(forKey: entry.id)
            self?.works.removeValue(forKey: entry.id)
            if case .failure(let e) = r { NSLog("rig plugins: %@ not installed: %@", entry.id, e.message) }
            done(r)
        }
    }

    // MARK: updates

    /// After each accepted catalogue: every plugin that follows it, with a newer version and "Update automatically" on, is
    /// fetched, one at a time.
    private func planUpdates() {
        guard let c = current, let store else { return }
        guard reopening.isEmpty else { return afterReopen.append { [weak self] in self?.planUpdates() } }
        // 2.14: what waits and isn't what the catalogue names any more goes: a newer version is out, or it was withdrawn
        for (id, u) in pending.merging(aside, uniquingKeysWith: { a, _ in a }) where u.sha != nil {
            let e = installedVersions()[id].flatMap { c.update(id, installed: $0, rigVersion: rigVersion) }
            if let e, copy(of: e) != nil { continue }
            NSLog("rig plugins: %@ %@ that waited goes: %@", id, u.staged.manifest.version, e.map { "\($0.version) is out" } ?? "not offered any more")
            dropPending(id)
        }
        let todo = store.list(rigVersion: rigVersion).filter { p in
            guard route(p) == .catalogue, autoUpdate(p) == true,
                  installing[p.id] == nil, pending[p.id] == nil, !updating.contains(p.id),
                  let e = c.update(p.id, installed: p.manifest.version, rigVersion: rigVersion),
                  declined[p.id] != e.version else { return false }
            return needsOK[p.id] != e.version
        }
        // 2.14: one that is here already (the switch was off until now) isn't fetched again
        for p in todo {
            guard let e = c.update(p.id, installed: p.manifest.version, rigVersion: rigVersion), let u = copy(of: e) else { continue }
            aside.removeValue(forKey: p.id)
            offer(u.staged, .catalogue, sha: u.sha)
        }
        next(todo.filter { pending[$0.id] == nil && aside[$0.id] == nil }[...])
    }

    private func next(_ todo: ArraySlice<RigInstalledPlugin>) {
        guard let p = todo.first else { return }
        // asked again: the catalogue may have changed since planUpdates (CATALOG, D69: a withdrawn newer release leaves
        // an older one picked, which must never be staged as an update)
        guard let e = current?.update(p.id, installed: p.manifest.version, rigVersion: rigVersion) else {
            return next(todo.dropFirst())
        }
        guard installing[p.id] == nil, !updating.contains(p.id) else { return next(todo.dropFirst()) } // the user was quicker
        fetch(e, auto: true) { [weak self] r in
            guard let self else { return }
            self.plugins?.setWork(p.id, nil)
            guard case .success(let staged) = r else {
                self.plugins?.changed()
                return self.next(todo.dropFirst())
            }
            self.offer(staged, .catalogue, sha: e.sha256, base: self.takeDownloaded(p.id) ?? 0) { [weak self] in self?.next(todo.dropFirst()) }
        }
        plugins?.changed()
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
        guard !pending.isEmpty || soundsWait else {
            quietTimer?.invalidate()
            quietTimer = nil
            return
        }
        if let q = quietForTest {
            if q() { applyAtQuiet() }
            return
        }
        guard let wv = host?.webView else { return }
        wv.callAsyncJavaScript(
            "const s = window.__rigShell; return !!(s && typeof s.pluginQuiet === 'function' && s.pluginQuiet());",
            arguments: [:], in: nil, in: .page) { [weak self] r in
            if case .success(let v) = r, (v as? Bool) == true { self?.applyAtQuiet() }
        }
    }

    /// The folders of the ones that came from one are looked at once more first (nothing to do for the rest).
    private func applyAtQuiet() {
        examine { [weak self] in self?.applyPending() }
    }

    private func applyPending() {
        guard let plugins, let store else { return }
        for (id, u) in pending {
            // PLUGAUTO: not while a plugin plays, or this one has a window or an import open; it stays for the next time
            if plugins.updateBusy?(id) == true { continue }
            if plugins.packs?.preparing(id) == true { continue } // PLUGSOUNDS: its sounds are on their way
            if let s = plugins.runner(id)?.state, [.starting, .stopping, .restarting].contains(s) { continue }
            pending.removeValue(forKey: id)
            updating.insert(id)
            plugins.setWork(id, RigPluginWork(step: .installing, auto: true))
            let wasRunning = plugins.runner(id).map { RigPlugins.live($0.state) } ?? false
            var wasEnabled = store.isEnabled(id)
            let had = store.approved(id) == nil ? nil : (try? store.load(id, rigVersion: rigVersion).get())?.manifest.permissions
            plugins.commitStaged(u.staged, origin: u.route.rawValue, refuse: { [weak self] in
                wasEnabled = store.isEnabled(id) // the user may have turned it off while it stopped
                guard let v = self?.verdict(u.staged, u.route) else { return .init(code: "failed", message: "closing") }
                switch v {
                case .install: return nil
                case .ask: // (commitStaged discards it)
                    self?.needsOK[id] = u.staged.manifest.version
                    return .init(code: "ask", message: "it asks for more")
                case .no(let why): return .init(code: "refused", message: why)
                }
            }, done: { [weak self, weak plugins] r in
                self?.updating.remove(id)
                guard let plugins else { return }
                plugins.setWork(id, nil)
                switch r {
                case .success(let p):
                    NSLog("rig plugins: %@ updated to %@ at a quiet moment", id, p.manifest.version)
                    if wasEnabled, plugins.notApproved(p) == nil, plugins.blocked(p) == nil {
                        plugins.setEnabled(id, true)
                        if wasRunning { _ = plugins.start(id, user: false) }
                    }
                    self?.tellUpdated(p, had: had)
                case .failure(let e):
                    NSLog("rig plugins: %@ not updated: %@", id, e.message)
                    if wasEnabled, wasRunning { _ = plugins.start(id, user: false) } // as it was
                }
                plugins.packs?.putHeld(id) // PLUGSOUNDS: in the same moment (it goes, should the plugin not have changed)
                plugins.changed()
            })
        }
        // PLUGSOUNDS: sounds that were made ready by themselves (the plugin was updated before)
        for id in plugins.packs?.held.keys.sorted() ?? []
        where pending[id] == nil && aside[id] == nil && !updating.contains(id) && plugins.updateBusy?(id) != true {
            plugins.packs?.putHeld(id)
        }
        if pending.isEmpty, !soundsWait {
            quietTimer?.invalidate()
            quietTimer = nil
        }
    }

    /// Sounds that are ready for a quiet moment (not those of a version that waits for the user).
    private var soundsWait: Bool { plugins?.packs?.held.keys.contains { aside[$0] == nil } == true }

    /// PLUGSOUNDS: a plugin's sounds are ready and wait for a quiet moment.
    func packReady() { scheduleQuiet() }

    /// `had`: what the version before asked for, when the user had allowed it: new controls and lost ones are said too.
    private func tellUpdated(_ p: RigInstalledPlugin, had: [String: Any]?) {
        let x = had.map { RigPluginGrants.exportChange(from: $0, to: p.manifest.permissions) }
        host?.webView.callAsyncJavaScript(
            "const s = window.__rigShell; if (s && typeof s.pluginUpdated === 'function') s.pluginUpdated(name, version, controls);",
            arguments: ["name": RigPluginText.display(p.manifest.name, max: RigPluginText.nameMax),
                        "version": p.manifest.version,
                        "controls": ["plugin": p.id, "added": x?.added ?? 0, "gone": x?.gone ?? []] as [String: Any]], in: nil, in: .page, completionHandler: nil)
    }

    private func discardPending() {
        // 2.14: a download stays (keepWaiting); a copy of the user's own folder is made again
        for u in Array(pending.values) + Array(aside.values) where u.sha == nil { store?.discard(u.staged) }
        pending = [:]
        aside = [:]
    }
}
#endif
