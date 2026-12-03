// The importer kind, wired to the plugin host (lane PL3; PLUGINS-PROPOSAL §3.3-3.6; PL1 spec/api.md §6, §9.3, §12;
// permissions.md `read` / `write` / `convert` / `quotaGB`). macOS only, behind the developer switch: RigHost makes one
// only in attachPlugins (RigPlugins exists), so with the switch off none of this exists, registers or loads.
//
//   grants      the user's picks (NSOpenPanel sheet, one per manifest `read` entry) kept as security-scoped
//               bookmarks in RigPluginStore (UserDefaults `rigPlugins`, in memory in the self-test); revocable
//               (pluginGrantRevoke stops a running importer with reason `revoked`)
//   a run       from grantsFor (the runner's session starting) to the runner's end: each grant opened once as an fd
//               (RigGrantRoot), random handles (RigHandleTable), fs.list cursors (RigCursorTable), staging under
//               <plugins>/<id>/.import-staging/<run>/<out>/<slug> (0700), the run's budget (RigRunBudget)
//   fs.*        lookups on the main thread, every file operation on the run's serial `io` queue (fds are only
//               touched there), never followed out of a grant (RigImportFS)
//   /~f/<h>     streams: RigStreamGate (per plugin and in all), Range clipped to 16 MiB per response, 1 MiB reads on
//               `streamIO`, a chunk is handed to WebKit only while the task is live (stopFile marks it)
//   out.*       staging writes; out.commit = walk, RigCommitRules, collision checks, stage into a dot-folder in the
//               destination, the app's own scanner (rig_hostkit) on that folder, then one RENAME_EXCL; anything
//               refused goes to <plugins>/<id>/.import-quarantine/<stamp>-<slug>-<rand>/ with reason.json
//   convert     /usr/bin/afconvert in a child process (posix_spawn, the source as fd 3), killed on timeout or cancel
//   drivers     importer.scan paging (RigScanTracker) and importer.import in chunks of 500, each chunk with an `out`
//               of its own, for Settings › Plugins (PL4) through the rigShell methods below
//   idle drop   a running importer with no message for RigPluginLimits.idleDrop (600 s) is stopped (`idle`)
//
// LANE.md (worktree root) has the design, the numbers and what is unverified.
#if os(macOS)
import AppKit
import Darwin
import Foundation
import UniformTypeIdentifiers
import WebKit

/// One item being staged (out.begin to out.commit / out.abort). `fd` is touched on the run's io queue only.
final class RigOutItem {
    let kind: String
    let slug: String
    var fd: Int32 = -1
    var cases = RigCaseIndex()
    /// Staging paths a conversion of this item is writing (main thread): out.write, out.mkdir and another convert on
    /// one answer `busy`, and a convert doesn't read one (skeptic review S3).
    var converting = Set<String>()
    init(kind: String, slug: String) {
        self.kind = kind
        self.slug = slug
    }
}

/// One staging area `out`, named by the host for one importer.import call.
final class RigOutArea {
    let id: String
    var fd: Int32 = -1
    var item: RigOutItem?
    var open = true
    init(id: String) { self.id = id }
}

/// One conversion (convert … → {bytes}).
final class RigImportConvertJob {
    let n: Int
    let item: RigOutItem
    let out: String
    let dst: String
    let srcEntry: RigHandleTable.Entry?
    let srcStaged: String?
    let format: String
    let rate: Int
    let done: (Result<Any, RigPluginCallError>) -> Void
    /// The child (main thread): set once it is spawned, 0 once it is reaped. Every kill is made on main while it is
    /// set, and the reap happens on main too, so a kill never reaches a reused pid (review N8).
    var pid: pid_t = 0
    var cancelled = false
    var timedOut = false
    /// Killed past its reservation (the size watch, or the child's own RLIMIT_FSIZE: SIGXFSZ).
    var overSize = false
    var timer: DispatchWorkItem?
    var watch: DispatchSourceTimer?
    /// The staging key's size before this job (restored when it fails), and the bytes reserved for it.
    var prevSize: Int64?
    var reserved: Int64 = 0
    init(n: Int, item: RigOutItem, out: String, dst: String, srcEntry: RigHandleTable.Entry?, srcStaged: String?,
         format: String, rate: Int, done: @escaping (Result<Any, RigPluginCallError>) -> Void) {
        self.n = n
        self.item = item
        self.out = out
        self.dst = dst
        self.srcEntry = srcEntry
        self.srcStaged = srcStaged
        self.format = format
        self.rate = rate
        self.done = done
    }
}

/// One importer run (see the header).
final class RigImportRun {
    let plugin: String
    let session: Int
    let token = RigHandleTable.random()
    let manifest: RigPluginManifest
    let outputs: Set<String>
    let writeKinds: Set<String>
    var roots: [RigGrantRoot] = []
    var rootHandles: [String] = []
    var welcomeRead: [[String: Any]] = []
    var handles: RigHandleTable
    var cursors: RigCursorTable
    var listings: [Int: [RigListEntry]] = [:]
    var listingSeq = 0
    var budget: RigRunBudget
    /// Free bytes on the staging volume as last seen on `io`.
    var free: Int64?
    var areas: [String: RigOutArea] = [:]
    var scan: RigScanTracker?
    let io: DispatchQueue
    /// io queue only: <plugins>/<id> and <plugins>/<id>/.import-staging/<token>.
    var baseFd: Int32 = -1
    var stagingFd: Int32 = -1
    var pendingIO = 0
    var converts: [Int: RigImportConvertJob] = [:]
    var convertWait: [RigImportConvertJob] = []
    var convertSeq = 0
    var lastActive: TimeInterval
    var ended = false
    var aborted: String?
    var cancelled = false
    var state = "idle"
    var progress: [String: [String: Any]] = [:]
    var installed: [[String: Any]] = []
    var hostWaits: [String: (Bool, Any?, [String: Any]?) -> Void] = [:]
    /// Each scan's number: an answer to an older scan's call is dropped (skeptic review N3).
    var scanGen = 0
    /// The importer.import call waiting for its answer (its host call id), and the timers that enforce a cancel.
    var importCall: String?
    var importTimers: [DispatchWorkItem] = []
    /// out.write calls in flight (their bytes held for the floor, RigRunBudget.writing).
    var writeSeq = 0

    init(plugin: String, session: Int, manifest: RigPluginManifest, limits: RigImportLimits, now: TimeInterval) {
        self.plugin = plugin
        self.session = session
        self.manifest = manifest
        let imp = manifest.raw["importer"] as? [String: Any]
        outputs = Set((imp?["outputs"] as? [String]) ?? [])
        writeKinds = Set((manifest.permissions["write"] as? [String]) ?? [])
        handles = RigHandleTable(max: limits.maxHandles)
        cursors = RigCursorTable(max: limits.maxCursors, ttl: limits.cursorTTL)
        let q = (manifest.permissions["quotaGB"] as? NSNumber)?.doubleValue ?? 2
        budget = RigRunBudget(quotaGB: q, filesMax: limits.runFilesMax, floor: limits.freeDiskFloor)
        io = DispatchQueue(label: "rig.plugin.import.\(plugin)", qos: .userInitiated)
        lastActive = now
    }
}

/// A /~f/ stream in flight (main thread state; its fd is used on `streamIO` and closed there).
final class RigFileStream {
    let task: any WKURLSchemeTask
    let key: ObjectIdentifier
    weak var runner: RigPluginRunner?
    let run: RigImportRun
    let entry: RigHandleTable.Entry
    var fd: Int32 = -1
    var pos: Int64 = 0
    var end: Int64 = -1
    init(task: any WKURLSchemeTask, runner: RigPluginRunner, run: RigImportRun, entry: RigHandleTable.Entry) {
        self.task = task
        key = ObjectIdentifier(task)
        self.runner = runner
        self.run = run
        self.entry = entry
    }
}

final class RigPluginImports: NSObject, RigShellFeature {
    let methods: [String] = ["pluginGrantPick", "pluginGrantList", "pluginGrantRevoke", "pluginImportScan",
                             "pluginImportRun", "pluginImportCancel", "pluginImportState"]
    static let pluginMethods = ["fs.list", "fs.stat", "fs.open", "out.begin", "out.write", "out.mkdir", "out.commit",
                                "out.abort", "convert", "convert.cancel"]
    weak var plugins: RigPlugins?
    var limits: RigImportLimits
    /// How often the idle check runs.
    var idleCheckEvery: TimeInterval = 30
    private let clock0 = Date()
    private var now: TimeInterval { Date().timeIntervalSince(clock0) }
    private(set) var runs: [String: RigImportRun] = [:]
    private var gate: RigStreamGate<ObjectIdentifier>
    private var streams: [ObjectIdentifier: RigFileStream] = [:]
    private let streamIO = DispatchQueue(label: "rig.plugin.import.streams", qos: .userInitiated,
                                         attributes: .concurrent)
    private var startWaiters: [String: [(RigImportRun?, String?) -> Void]] = [:]
    private var idleTimer: Timer?
    /// The free bytes on the staging volume, read when asked (on main: one statfs of the app's own support folder).
    /// The self-test replaces it to put the floor where it can test it (skeptic review S2).
    var freeProbe: (RigImportRun) -> Int64? = { _ in nil }
    /// The conversion children (skeptic review N7: recorded by the io thread that spawns them).
    private(set) var childLedger = RigChildLedger(url: nil)

    // counters for the self-test and LANE.md's measurements
    private(set) var stats: [String: Int] = [:]
    private(set) var streamPeak = (running: 0, total: 0)
    /// Streams answered on the main thread's read path (must stay 0: reads are on `streamIO`).
    private(set) var readsOnMain = 0
    /// Streams admitted and not finished (running or waiting).
    var activeStreams: Int { streams.count }

    init(plugins: RigPlugins, limits: RigImportLimits = RigImportLimits()) {
        self.plugins = plugins
        self.limits = limits
        gate = RigStreamGate(perPlugin: limits.streamsPerPlugin, waiting: limits.streamsWaiting,
                             total: limits.streamsTotal, rate: limits.streamRate, burst: limits.streamBurst)
        super.init()
        let root = plugins.store.root
        freeProbe = { _ in Self.freeBytes(near: root) }
        childLedger = RigChildLedger(url: root.appendingPathComponent(".import-children.json"))
        attach(plugins)
        cleanLeftovers()
        NotificationCenter.default.addObserver(self, selector: #selector(appWillTerminate(_:)),
                                               name: NSApplication.willTerminateNotification, object: nil)
        let t = Timer(timeInterval: idleCheckEvery, repeats: true) { [weak self] _ in self?.idleCheck() }
        RunLoop.main.add(t, forMode: .common)
        idleTimer = t
    }

    deinit {
        idleTimer?.invalidate()
        NotificationCenter.default.removeObserver(self)
    }

    /// The self-test's numbers (a lower disk floor; the rest are the app's).
    func setLimits(_ l: RigImportLimits) {
        limits = l
        gate = RigStreamGate(perPlugin: l.streamsPerPlugin, waiting: l.streamsWaiting, total: l.streamsTotal,
                             rate: l.streamRate, burst: l.streamBurst)
    }

    private func bump(_ k: String, _ n: Int = 1) { stats[k, default: 0] += n }

    private static func err(_ code: String, _ message: String) -> Result<Any, RigPluginCallError> {
        .failure(RigPluginCallError(code: code, message: message))
    }

    // MARK: wiring

    private func attach(_ p: RigPlugins) {
        for m in Self.pluginMethods {
            p.extraMethods[m] = { [weak self] r, method, args, done in
                guard let self else { return done(Self.err("failed", "\(method): not available")) }
                self.call(r, method, args, done)
            }
        }
        p.grantsFor = { [weak self] pl in self?.grantsFor(pl) ?? [:] }
        p.hostResult = { [weak self] r, id, method, ok, value, error in
            self?.hostResult(r, id, method, ok, value, error)
        }
        p.progress = { [weak self] r, prog in self?.progress(r, prog) }
        p.handleFile = { [weak self] r, h, task in self?.handleFile(r, h, task) ?? false }
        p.stopFile = { [weak self] r, task in self?.stopFile(r, task) }
        p.runEvent = { [weak self] r, name in self?.runEvent(r, name) }
    }

    /// Where an installed item goes: My Samples' first root for samples and patch packs (server.js userSamplesHome),
    /// "Worship Rig/Pads" next to it for pads (LANE.md: D60 Q2; the user's chosen pad folder is not written to).
    static func destination(_ kind: String) -> URL {
        if kind == "pads" {
            if let r = RigPaths.overrideRoot { return r.appendingPathComponent("Pads", isDirectory: true) }
            let music = FileManager.default.urls(for: .musicDirectory, in: .userDomainMask).first
                ?? URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Music")
            return music.appendingPathComponent("Worship Rig", isDirectory: true)
                .appendingPathComponent("Pads", isDirectory: true)
        }
        return RigPaths.userSamplesHome
    }

    static let commitPrefix = ".rig-plugin-commit-"

    /// At launch no run exists: every plugin's staging goes, and a commit folder a crash left in a destination.
    /// Only what exists now is named here (on main: a rename and a readdir each), and removed in the background, so a
    /// run or a commit that starts meanwhile is never touched.
    private func cleanLeftovers() {
        guard let root = plugins?.store.root else { return }
        let killed = RigImportFS.killLeftoverChildren(root.appendingPathComponent(".import-children.json"))
        if killed > 0 { NSLog("rig plugins: killed %d conversions a crash left running", killed) }
        var gone: [(Int32, String)] = []
        for id in (try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? [] where !id.hasPrefix(".") {
            let fd = Darwin.open(root.appendingPathComponent(id).path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
            guard fd >= 0 else { continue }
            let old = ".import-staging-old-" + RigHandleTable.random()
            if renameatx_np(fd, ".import-staging", fd, old, UInt32(RENAME_EXCL)) == 0 { gone.append((dup(fd), old)) }
            for n in RigImportFS.names(fd) where n.hasPrefix(".import-staging-old-") && n != old {
                gone.append((dup(fd), n))
            }
            Darwin.close(fd)
        }
        for d in [Self.destination("samples"), Self.destination("pads")] {
            let fd = Darwin.open(d.path, O_RDONLY | O_DIRECTORY | O_CLOEXEC)
            guard fd >= 0 else { continue }
            for n in RigImportFS.names(fd) where n.hasPrefix(Self.commitPrefix) { gone.append((dup(fd), n)) }
            Darwin.close(fd)
        }
        guard !gone.isEmpty else { return }
        DispatchQueue.global(qos: .utility).async {
            for (fd, n) in gone where fd >= 0 {
                RigImportFS.removeTree(fd, n)
                Darwin.close(fd)
            }
        }
    }

    // MARK: runs

    /// The live run of this runner's current session, or nil (another run's handle is simply not found: `scope`).
    private func live(_ r: RigPluginRunner) -> RigImportRun? {
        guard let run = runs[r.id], !run.ended, run.session == r.runSession else { return nil }
        return run
    }

    /// welcome's grants for an importer (RigPlugins.grantsFor, called as each session starts): a new run.
    private func grantsFor(_ p: RigInstalledPlugin) -> [String: Any] {
        guard p.manifest.kind == .importer, let pl = plugins, let r = pl.runner(p.id) else { return [:] }
        endRun(p.id, why: "a new run")
        let run = RigImportRun(plugin: p.id, session: r.runSession, manifest: p.manifest, limits: limits, now: now)
        let reads = (p.manifest.permissions["read"] as? [[String: Any]]) ?? []
        // in read[i] order (skeptic review N2), at most 16 (api.md §8.1.1: grants.read ≤ 16 handles); resolved and
        // opened off the main thread, which waits for them at most grantOpenTimeout (skeptic review N6)
        let picks: [(Int, RigGrantOpen.Pick)] = validGrants(p.id, reads).prefix(16).compactMap { g in
            guard let i = g["index"] as? Int, let pick = reads[i]["pick"] as? String,
                  let bm = g["bookmark"] as? Data else { return nil }
            return (i, RigGrantOpen.Pick(bookmark: bm, folder: pick == "folder",
                                         types: (reads[i]["types"] as? [String]) ?? []))
        }
        let opened = RigGrantOpen.roots(picks.map(\.1), timeout: limits.grantOpenTimeout)
        for ((_, pk), root) in zip(picks, opened) {
            guard let root else {
                NSLog("rig plugin %@: a granted item can't be opened (gone, not mounted, too slow, or no longer a %@)",
                      p.id, pk.folder ? "folder" : "file")
                continue
            }
            let pick = pk.folder ? "folder" : "file"
            let idx = run.roots.count
            run.roots.append(root)
            guard let h = run.handles.add(.init(root: idx, path: [], kind: pick == "folder" ? .folder : .file,
                                                name: root.label)) else { continue }
            run.rootHandles.append(h)
            run.welcomeRead.append(["h": h, "label": root.label])
        }
        runs[p.id] = run
        // the free space now (statfs, on main: one call), so the floor holds from the first write (review N6); it is
        // read again before each write and each conversion's reservation (skeptic review S2)
        run.free = freeProbe(run)
        // the staging folder, on io
        let base = pl.store.root
        run.io.async { [token = run.token, id = p.id] in
            try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true,
                                                     attributes: [.posixPermissions: 0o700])
            let rfd = Darwin.open(base.path, O_RDONLY | O_DIRECTORY | O_CLOEXEC)
            guard rfd >= 0 else { return }
            run.baseFd = RigImportFS.mkdirs(rfd, [id])
            Darwin.close(rfd)
            guard run.baseFd >= 0 else { return }
            run.stagingFd = RigImportFS.mkdirs(run.baseFd, [".import-staging", token])
        }
        var out: [String: Any] = ["read": run.welcomeRead]
        for k in ["write", "convert", "quotaGB"] { if let v = p.manifest.permissions[k] { out[k] = v } }
        return out
    }

    /// Free bytes on the volume of `url` (or of the nearest folder above it that exists), or nil.
    static func freeBytes(near url: URL) -> Int64? {
        var u = url
        for _ in 0..<64 {
            var s = statfs()
            if statfs(u.path, &s) == 0 { return Int64(s.f_bavail) * Int64(s.f_bsize) }
            let up = u.deletingLastPathComponent()
            if up.path == u.path { break }
            u = up
        }
        return nil
    }

    /// The run ends with its runner's session: conversions killed, waiting streams dropped, every host wait answered,
    /// its staging deleted and its fds closed (on io, after what is queued there).
    private func endRun(_ id: String, why: String) {
        guard let run = runs.removeValue(forKey: id), !run.ended else { return }
        run.ended = true
        run.importTimers.forEach { $0.cancel() }
        run.importTimers.removeAll()
        for j in run.converts.values { kill(j) }
        for j in run.convertWait { j.done(Self.err("stopped", "convert: the run ended")) }
        run.convertWait.removeAll()
        for k in gate.drop(id) { streams[k] = nil } // waiting: never touched again (the view is going)
        let waits = run.hostWaits
        run.hostWaits.removeAll()
        for (_, w) in waits { w(false, nil, ["code": "stopped", "message": "the plugin stopped (\(why))"]) }
        let starts = startWaiters.removeValue(forKey: id) ?? []
        for s in starts { s(nil, "the plugin stopped (\(why))") }
        let roots = run.roots
        let areas = Array(run.areas.values)
        run.io.async {
            for a in areas where a.fd >= 0 {
                if let it = a.item, it.fd >= 0 { Darwin.close(it.fd) }
                Darwin.close(a.fd)
            }
            if run.stagingFd >= 0 { Darwin.close(run.stagingFd) }
            if run.baseFd >= 0 {
                let s = RigImportFS.mkdirs(run.baseFd, [".import-staging"])
                if s >= 0 {
                    RigImportFS.removeTree(s, run.token)
                    Darwin.close(s)
                }
                Darwin.close(run.baseFd)
            }
            for r in roots { r.close() }
        }
    }

    private func runEvent(_ r: RigPluginRunner, _ name: String) {
        switch name {
        case "ready":
            guard let run = live(r) else { return }
            let w = startWaiters.removeValue(forKey: r.id) ?? []
            w.forEach { $0(run, nil) }
        case "stopped", "failed", "suspended", "restarting":
            endRun(r.id, why: name)
        default:
            break
        }
    }

    private func touch(_ run: RigImportRun) { run.lastActive = now }

    func idleCheck() {
        guard let pl = plugins else { return }
        for (id, run) in runs where !run.ended && run.converts.isEmpty {
            guard let r = pl.runner(id), r.state == .running, now - run.lastActive >= pl.limits.idleDrop else {
                continue
            }
            NSLog("rig plugin %@: idle for %d s: stopped", id, Int(pl.limits.idleDrop))
            pl.stop(id, reason: RigPluginStopReason.idle)
        }
    }

    // MARK: plugin → host calls

    private func call(_ r: RigPluginRunner, _ method: String, _ raw: Any?,
                      _ done: @escaping (Result<Any, RigPluginCallError>) -> Void) {
        guard let run = live(r) else { return done(Self.err("stopped", "\(method): no run")) }
        touch(run)
        bump("call." + method)
        let a = raw as? [String: Any] ?? [:]
        switch method {
        case "fs.stat", "fs.open": fsStatOpen(run, method, a, done)
        case "fs.list": fsList(run, r, a, done)
        case "out.begin": outBegin(run, a, done)
        case "out.write": outWrite(run, a, done)
        case "out.mkdir": outMkdir(run, a, done)
        case "out.commit": outCommit(run, a, done)
        case "out.abort": outAbort(run, a, done)
        case "convert": convert(run, a, done)
        case "convert.cancel":
            cancelConverts(run)
            done(.success(NSNull()))
        default: done(Self.err("unknown-method", method))
        }
    }

    /// main → io → main, counted (out.write's `busy` past writesPending).
    private func onIO<T>(_ run: RigImportRun, _ work: @escaping () -> T, _ then: @escaping (T) -> Void) {
        run.pendingIO += 1
        run.io.async {
            let v = work()
            DispatchQueue.main.async {
                run.pendingIO -= 1
                then(v)
            }
        }
    }

    /// A handle argument: `invalid` when it isn't a string; `scope` when it is one this run never gave, a path or a
    /// URL where a handle goes included (api.md §11.1: "a handle or path outside what was granted"; review N11a: the
    /// same code as a staging path outside the item).
    private func handle(_ run: RigImportRun, _ a: [String: Any], _ m: String)
        -> Result<(String, RigHandleTable.Entry), RigPluginCallError> {
        guard let h = a["h"] as? String, !(a["h"] is NSNumber) else {
            bump("refused.invalidHandle")
            return .failure(.init(code: "invalid", message: "\(m) {h}: h is a handle from welcome or fs.list"))
        }
        guard RigHandleTable.validId(h), let e = run.handles.get(h) else {
            bump("refused.scope")
            return .failure(.init(code: "scope", message: "\(m): not a handle of this run"))
        }
        return .success((h, e))
    }

    private func fsStatOpen(_ run: RigImportRun, _ m: String, _ a: [String: Any],
                            _ done: @escaping (Result<Any, RigPluginCallError>) -> Void) {
        let h: String, e: RigHandleTable.Entry
        switch handle(run, a, m) {
        case .failure(let x): return done(.failure(x))
        case .success(let v): h = v.0; e = v.1
        }
        if m == "fs.open" && e.kind != .file { return done(Self.err("invalid", "fs.open: a folder")) }
        let root = run.roots[e.root]
        let id = run.plugin
        onIO(run, { () -> Int64? in
            let fd = RigImportFS.open(root, e.path, dir: e.kind == .folder)
            guard fd >= 0 else { return nil }
            defer { Darwin.close(fd) }
            return e.kind == .file ? RigImportFS.size(fd) : 0
        }, { bytes in
            guard let bytes else { return done(Self.err("scope", "\(m): it can no longer be read inside the grant")) }
            if m == "fs.stat" {
                done(.success(["name": e.name, "kind": e.kind.rawValue, "bytes": bytes] as [String: Any]))
            } else {
                done(.success(["url": "\(RigPluginRunner.scheme)://\(id)/~f/\(h)", "bytes": bytes] as [String: Any]))
            }
        })
    }

    private func fsList(_ run: RigImportRun, _ r: RigPluginRunner, _ a: [String: Any],
                        _ done: @escaping (Result<Any, RigPluginCallError>) -> Void) {
        let h: String, e: RigHandleTable.Entry
        switch handle(run, a, "fs.list") {
        case .failure(let x): return done(.failure(x))
        case .success(let v): h = v.0; e = v.1
        }
        guard e.kind == .folder else { return done(Self.err("invalid", "fs.list: not a folder")) }
        var limit = limits.listLimitMax
        if let l = a["limit"] {
            guard RigPluginSession.isInt(l), let n = (l as? NSNumber)?.intValue, (1...limits.listLimitMax).contains(n)
            else { return done(Self.err("invalid", "fs.list limit: 1 to \(limits.listLimitMax)")) }
            limit = n
        }
        let page = { [weak self] (n: Int, offset: Int) in
            guard let self, !run.ended else { return done(Self.err("stopped", "fs.list: the run ended")) }
            guard let snap = run.listings[n] else { return done(Self.err("scope", "fs.list: the cursor is gone")) }
            let slice = snap[min(offset, snap.count)...]
            switch RigListPage.build(slice, limit: limit, maxBytes: self.limits.pageMaxBytes, handleFor: { le in
                run.handles.add(.init(root: e.root, path: le.path, kind: le.kind, name: le.name))
            }) {
            case .failure(let x): done(Self.err(x.code, x.message))
            case .success(let (items, used)):
                var v: [String: Any] = ["entries": items]
                if offset + used < snap.count {
                    v["next"] = run.cursors.make(.init(handle: h, listing: n, offset: offset + used), now: self.now)
                }
                // listings no cursor pages any more go (and at most 16 are kept: the oldest one's cursors are `scope`)
                let keep = run.cursors.listings.union([n])
                run.listings = run.listings.filter { keep.contains($0.key) }
                while run.listings.count > 16, let old = run.listings.keys.min() { run.listings[old] = nil }
                done(.success(v))
            }
        }
        if let c = a["cursor"] {
            guard let cs = c as? String, !(c is NSNumber), RigScanTracker.validCursor(cs) else {
                return done(Self.err("invalid", "fs.list cursor: 1-256 printable ASCII characters"))
            }
            switch run.cursors.take(cs, handle: h, now: now) {
            case .failure(let why):
                bump("refused.cursor")
                let what = why == .expired ? "an expired" : why == .otherHandle ? "another handle's" : "an unknown"
                done(Self.err("scope", "fs.list: \(what) cursor"))
            case .success(let cur):
                page(cur.listing, cur.offset)
            }
            return
        }
        let root = run.roots[e.root]
        let max = limits.maxListEntries
        onIO(run, { RigImportFS.list(root, e.path, max: max) }, { res in
            switch res {
            case .failure(let x):
                done(Self.err(x.code, "fs.list: \(x.message)"))
            case .success(let list):
                run.listingSeq += 1
                run.listings[run.listingSeq] = list
                page(run.listingSeq, 0)
            }
        })
    }

    // MARK: out.*

    private func area(_ run: RigImportRun, _ a: [String: Any], _ m: String) -> Result<RigOutArea, RigPluginCallError> {
        if let why = run.aborted { return .failure(.init(code: "too-large", message: "\(m): the run aborted: \(why)")) }
        guard let out = a["out"] as? String, !(a["out"] is NSNumber), RigStagingRules.validOut(out) else {
            return .failure(.init(code: "invalid", message: "\(m) {out}: the out importer.import named"))
        }
        guard let ar = run.areas[out], ar.open else {
            bump("refused.scope")
            return .failure(.init(code: "scope", message: "\(m): not a staging area of a running importer.import"))
        }
        return .success(ar)
    }

    private func openItem(_ run: RigImportRun, _ a: [String: Any], _ m: String)
        -> Result<(RigOutArea, RigOutItem), RigPluginCallError> {
        switch area(run, a, m) {
        case .failure(let x): return .failure(x)
        case .success(let ar):
            guard let it = ar.item else { return .failure(.init(code: "invalid", message: "\(m): out.begin first")) }
            return .success((ar, it))
        }
    }

    /// A staging path argument: a path that isn't one (`..`, absolute, a dot name) is `scope` (api.md §11.1: a path
    /// outside what was staged).
    private func stagePath(_ a: [String: Any], _ m: String) -> Result<String, RigPluginCallError> {
        guard let p = a["path"] as? String, !(a["path"] is NSNumber) else {
            return .failure(.init(code: "invalid", message: "\(m) {path}"))
        }
        guard RigStagingRules.validPath(p) else {
            bump("refused.scope")
            return .failure(.init(code: "scope", message: "\(m): \(p.debugDescription) is not a staging path"))
        }
        return .success(p)
    }

    private func outBegin(_ run: RigImportRun, _ a: [String: Any],
                          _ done: @escaping (Result<Any, RigPluginCallError>) -> Void) {
        let ar: RigOutArea
        switch area(run, a, "out.begin") {
        case .failure(let x): return done(.failure(x))
        case .success(let v): ar = v
        }
        guard let kind = a["kind"] as? String, ["samples", "pads", "patches"].contains(kind) else {
            return done(Self.err("invalid", "out.begin kind: samples, pads or patches"))
        }
        guard run.writeKinds.contains(kind) else {
            return done(Self.err("no-permission", "out.begin: \(kind) is not in this importer's write permission"))
        }
        guard let slug = a["slug"] as? String, RigStagingRules.validSlug(slug) else {
            return done(Self.err("invalid", "out.begin slug: a-z 0-9 -, up to 64"))
        }
        guard ar.item == nil else { return done(Self.err("busy", "out.begin: commit or abort the open item first")) }
        let it = RigOutItem(kind: kind, slug: slug)
        ar.item = it
        onIO(run, { () -> Bool in
            guard ar.fd >= 0 else { return false }
            RigImportFS.removeTree(ar.fd, slug)
            it.fd = RigImportFS.mkdirs(ar.fd, [slug])
            return it.fd >= 0
        }, { ok in
            if ok { done(.success(NSNull())) } else {
                if ar.item === it { ar.item = nil }
                done(Self.err("failed", "out.begin: the staging folder could not be made"))
            }
        })
    }

    /// Over quotaGB, the free-disk floor or 2000 files: `too-large`, and the run aborts (api.md §9.3): the plugin is
    /// told to cancel, conversions are killed and staging is deleted; what was already installed stays (LANE.md).
    private func abortRun(_ run: RigImportRun, _ why: String) {
        guard run.aborted == nil else { return }
        run.aborted = why
        bump("runAborted")
        NSLog("rig plugin %@: the import run aborts: %@", run.plugin, why)
        cancelConverts(run)
        if let r = plugins?.runner(run.plugin), live(r) === run, let s = r.session {
            r.deliver(s.call("importer.cancel", [:]))
        }
        enforceCancel(run)
        let areas = Array(run.areas.values)
        for ar in areas { ar.item = nil }
        run.io.async {
            for ar in areas where ar.fd >= 0 {
                for n in RigImportFS.names(ar.fd) { RigImportFS.removeTree(ar.fd, n) }
            }
        }
    }

    private func outWrite(_ run: RigImportRun, _ a: [String: Any],
                          _ done: @escaping (Result<Any, RigPluginCallError>) -> Void) {
        let ar: RigOutArea, it: RigOutItem, path: String
        switch openItem(run, a, "out.write") {
        case .failure(let x): return done(.failure(x))
        case .success(let v): ar = v.0; it = v.1
        }
        switch stagePath(a, "out.write") {
        case .failure(let x): return done(.failure(x))
        case .success(let p): path = p
        }
        guard let b64 = a["b64"] as? String, !(a["b64"] is NSNumber) else {
            return done(Self.err("invalid", "out.write {b64}"))
        }
        let chunk = plugins?.limits.chunkBytes ?? (1 << 20)
        // the decode runs on io (review N5: off the main thread); its size is known from the length and the padding
        let count: Int
        switch RigStagingRules.writeSize(b64, chunk: chunk) {
        case .failure(let x): return done(Self.err(x.code, "out.write: \(x.message)"))
        case .success(let n): count = n
        }
        if let ap = a["append"], !RigPluginSession.isBool(ap) {
            return done(Self.err("invalid", "out.write append: true or false"))
        }
        let append = (a["append"] as? Bool) == true
        guard !it.converting.contains(path) else {
            return done(Self.err("busy", "out.write: a conversion is writing \(path)"))
        }
        guard it.cases.claim(path, dir: false) else {
            return done(Self.err("invalid", "out.write: \(path) clashes with another path (case, or file vs folder)"))
        }
        guard run.pendingIO < limits.writesPending else {
            return done(Self.err("busy", "out.write: \(limits.writesPending) writes are already waiting"))
        }
        let key = "\(ar.id)/\(it.slug)/\(path)"
        let prev = run.budget.staged[key]
        let size = (append ? (prev ?? 0) : 0) + Int64(count)
        run.free = freeProbe(run)
        if let why = run.budget.check(key, size: size, free: run.free) {
            abortRun(run, why)
            return done(Self.err("too-large", "out.write: \(why); the run aborts"))
        }
        run.budget.set(key, size: size)
        run.writeSeq += 1
        let wid = "w\(run.writeSeq)"
        run.budget.writing(wid, bytes: Int64(count))
        onIO(run, { () -> Result<Int64, RigImportError> in
            guard let data = RigStagingRules.decode(b64, max: chunk) else {
                return .failure(RigImportError("invalid", "b64: base64 of at most \(chunk) bytes"))
            }
            guard it.fd >= 0 else { return .failure(RigImportError("stopped", "the item is gone")) }
            return RigImportFS.write(it.fd, path, data, append: append)
        }, { [weak self] res in
            run.budget.landed(wid)
            switch res {
            case .failure(let x):
                // nothing was written: the file is as it was
                if run.aborted == nil, ar.item === it {
                    if let prev { run.budget.set(key, size: prev) } else { run.budget.remove(prefix: key) }
                }
                done(Self.err(x.code, "out.write: \(x.message)"))
            case .success(let n):
                if run.aborted == nil, ar.item === it { run.budget.set(key, size: n) }
                self?.bump("bytesWritten", count)
                done(.success(NSNull()))
            }
        })
    }

    private func outMkdir(_ run: RigImportRun, _ a: [String: Any],
                          _ done: @escaping (Result<Any, RigPluginCallError>) -> Void) {
        let ar: RigOutArea, it: RigOutItem, path: String
        switch openItem(run, a, "out.mkdir") {
        case .failure(let x): return done(.failure(x))
        case .success(let v): ar = v.0; it = v.1
        }
        switch stagePath(a, "out.mkdir") {
        case .failure(let x): return done(.failure(x))
        case .success(let p): path = p
        }
        guard !it.converting.contains(path) else {
            return done(Self.err("busy", "out.mkdir: a conversion is writing \(path)"))
        }
        guard it.cases.claim(path, dir: true) else {
            return done(Self.err("invalid", "out.mkdir: \(path) clashes with another path"))
        }
        if let why = run.budget.claimFolders("\(ar.id)/\(it.slug)", path) {
            abortRun(run, why)
            return done(Self.err("too-large", "out.mkdir: \(why); the run aborts"))
        }
        onIO(run, { () -> Bool in
            guard it.fd >= 0 else { return false }
            let fd = RigImportFS.mkdirs(it.fd, path.split(separator: "/").map(String.init))
            if fd >= 0 { Darwin.close(fd) }
            return fd >= 0
        }, { ok in ok ? done(.success(NSNull())) : done(Self.err("invalid", "out.mkdir: a file is in the way")) })
    }

    private func outAbort(_ run: RigImportRun, _ a: [String: Any],
                          _ done: @escaping (Result<Any, RigPluginCallError>) -> Void) {
        let ar: RigOutArea, it: RigOutItem
        switch openItem(run, a, "out.abort") {
        case .failure(let x): return done(.failure(x))
        case .success(let v): ar = v.0; it = v.1
        }
        ar.item = nil
        cancelConverts(run, of: it)
        run.budget.remove(prefix: "\(ar.id)/\(it.slug)")
        onIO(run, { () -> Void in
            if it.fd >= 0 { Darwin.close(it.fd); it.fd = -1 }
            if ar.fd >= 0 { RigImportFS.removeTree(ar.fd, it.slug) }
        }, { _ in done(.success(NSNull())) })
    }

    /// out.commit (api.md §9.3): everything from `raw/` going to the folder in place (or quarantined) runs in one
    /// block on the run's io queue, so nothing staged for this item can change in between.
    private func outCommit(_ run: RigImportRun, _ a: [String: Any],
                           _ done: @escaping (Result<Any, RigPluginCallError>) -> Void) {
        let ar: RigOutArea, it: RigOutItem
        switch openItem(run, a, "out.commit") {
        case .failure(let x): return done(.failure(x))
        case .success(let v): ar = v.0; it = v.1
        }
        ar.item = nil // no more writes; the next out.begin may start (it runs after this on io)
        cancelConverts(run, of: it)
        let manifest = a["manifest"]
        let lim = limits
        let agent = "Worship Rig plugin \(run.plugin)"
        let plugin = run.plugin
        let prefix = "\(ar.id)/\(it.slug)"
        let held = run.budget.committing(prefix: prefix)
        onIO(run, { () -> Result<Int64, RigImportError> in
            if lim.commitDelay > 0 { Thread.sleep(forTimeInterval: lim.commitDelay) }
            return Self.commit(run: run, area: ar, item: it, manifest: manifest, limits: lim, agent: agent)
        }, { [weak self] res in
            guard let self else { return }
            switch res {
            case .failure(let x):
                run.budget.refund(held)
                self.bump("commit.refused")
                // over the floor on the destination, or the item's file cap: the run aborts (api.md §9.3)
                if x.code == "too-large" { self.abortRun(run, x.message) }
                NSLog("rig plugin %@: out.commit %@ refused: %@ %@", plugin, it.slug, x.code, x.message)
                done(Self.err(x.code, "out.commit: \(x.message)"))
            case .success(let bytes):
                run.budget.refund(held - bytes) // raw/ and anything else not installed
                self.bump("commit.installed")
                let rec: [String: Any] = ["slug": it.slug, "kind": it.kind, "bytes": bytes,
                                          "at": Date().timeIntervalSince1970]
                self.ledger(plugin, rec)
                // the truth (review N11d): this commit did not rescan; Rig rescans My Samples once when the
                // importer.import call ends (finishImport), not once per item
                done(.success(["installed": it.slug, "rescanned": false] as [String: Any]))
                if run.ended || !ar.open {
                    // skeptic review N8 (ruled: it installs, and Rig catches up): the call that made this commit was
                    // already answered (the plugin answered early, or it stopped meanwhile). The item is in place and
                    // in the ledger; Rig rescans for it now and reports it on its own
                    self.lateInstall(run, rec)
                } else {
                    run.installed.append(rec)
                }
            }
        })
    }

    /// The commit itself (io queue). Refused before anything moves: the item goes to quarantine with its reason.
    /// Refused after staging into the destination: that folder goes to quarantine and the destination is as it was.
    private static func commit(run: RigImportRun, area ar: RigOutArea, item it: RigOutItem, manifest: Any?,
                               limits: RigImportLimits, agent: String) -> Result<Int64, RigImportError> {
        guard it.fd >= 0, ar.fd >= 0 else { return .failure(RigImportError("failed", "the item is gone")) }
        defer {
            if it.fd >= 0 { Darwin.close(it.fd); it.fd = -1 }
            RigImportFS.removeTree(ar.fd, it.slug)
        }
        RigImportFS.removeTree(it.fd, "raw")
        let entries = RigImportFS.walk(it.fd, max: limits.itemFilesMax + 1)
        let quarantineItem = { (why: RigImportError) -> RigImportError in
            Darwin.close(it.fd)
            it.fd = -1
            quarantine(run, from: ar.fd, name: it.slug, slug: it.slug, reason: why)
            return why
        }
        if entries.count > limits.itemFilesMax {
            return .failure(quarantineItem(RigImportError("too-large", "more than \(limits.itemFilesMax) files")))
        }
        let plan: RigCommitRules.Plan
        switch RigCommitRules.plan(kind: it.kind, entries: entries, manifest: manifest, limits: limits, read: {
            RigImportFS.readSmall(it.fd, $0, max: Int(RigCommitRules.patchFileMax))
        }) {
        case .failure(let r): return .failure(quarantineItem(RigImportError(r.code, r.reason)))
        case .success(let p): plan = p
        }
        // every audio file opens as its type (AudioToolbox, through its fd: review N10)
        if it.kind != "patches", let bad = plan.files.first(where: { !RigAudioProbe.opens(it.fd, $0) }) {
            let why = "\(bad) does not open as .\(RigCommitRules.ext(bad)) audio"
            return .failure(quarantineItem(RigImportError("invalid", why)))
        }
        // the destination root (the user's own folder, a link to another disk included: it is theirs)
        let dest = destination(it.kind)
        try? FileManager.default.createDirectory(at: dest, withIntermediateDirectories: true)
        let dfd = Darwin.open(dest.path, O_RDONLY | O_DIRECTORY | O_CLOEXEC)
        guard dfd >= 0 else { return .failure(quarantineItem(RigImportError("failed", "the destination is missing"))) }
        defer { Darwin.close(dfd) }
        // never over anything there (any case), nor a slug another My Samples root already has (an earlier root wins
        // a slug, so a new one there would hide the user's)
        let lower = it.slug.lowercased()
        var taken = RigImportFS.names(dfd).contains { $0.lowercased() == lower }
        if it.kind != "pads" {
            for r in RigPaths.userSampleRoots.dropFirst() {
                let fd = Darwin.open(r.path, O_RDONLY | O_DIRECTORY | O_CLOEXEC)
                if fd >= 0 {
                    if RigImportFS.names(fd).contains(where: { $0.lowercased() == lower }) { taken = true }
                    Darwin.close(fd)
                }
            }
        }
        if taken {
            let why = "exists: \(it.slug) is already in \(dest.lastPathComponent)"
            return .failure(quarantineItem(RigImportError("failed", why)))
        }
        // the floor on the destination's volume when the install copies there (review N6)
        var si = stat(), sd = stat()
        let same = fstat(it.fd, &si) == 0 && fstat(dfd, &sd) == 0 && si.st_dev == sd.st_dev
        let sizes = Dictionary(entries.map { ($0.path, $0.bytes) }, uniquingKeysWith: { a, _ in a })
        let need = plan.files.reduce(Int64(plan.manifest?.count ?? 0)) { $0 + (sizes[$1] ?? 0) }
        if let why = RigRunBudget.destinationRoom(sameVolume: same, free: RigImportFS.freeBytes(dfd), need: need,
                                                  floor: limits.freeDiskFloor) {
            return .failure(quarantineItem(RigImportError("too-large", why)))
        }
        let temp = commitPrefix + RigHandleTable.random()
        let staged = RigImportFS.stage(it.fd, files: plan.files, manifest: plan.manifest, dest: dfd, temp: temp,
                                       slug: it.slug, agent: agent)
        let abandon = { (why: RigImportError) -> RigImportError in
            let q = quarantineDir(run)
            let name = quarantineName(it.slug)
            RigImportFS.abandon(dest: dfd, temp: temp, slug: it.slug, into: q >= 0 ? q : nil, as: name)
            if q >= 0 {
                writeReason(q, name, why)
                prune(q, limits)
                Darwin.close(q)
            }
            return why
        }
        let bytes: Int64
        switch staged {
        case .failure(let x): return .failure(abandon(x))
        case .success(let n): bytes = n
        }
        // the app's own scanner on what is about to go in place (rig_hostkit: server.js's rules)
        let ids: Set<String>
        switch validate(kind: it.kind, root: dest.appendingPathComponent(temp).path, slug: it.slug, plan: plan) {
        case .failure(let why): return .failure(abandon(why))
        case .success(let v): ids = v
        }
        // the instrument ids checked and the folder put in place under one lock for every importer (skeptic review
        // N10); a collision with what the user has is `failed` (exists), like a taken slug
        let why = RigInstrumentIds.shared.claim(ids, known: installedIds,
                                                install: { RigImportFS.finish(dest: dfd, temp: temp, slug: it.slug) })
        if let why { return .failure(abandon(why)) }
        return .success(bytes)
    }

    /// Every instrument id My Samples has now (rig_hostkit over its roots).
    private static func installedIds() -> Set<String> {
        guard let raw = rig_hostkit_user_samples_manifest_json(RigPaths.userSampleRootsJSON) else { return [] }
        defer { rig_hostkit_free(raw) }
        let all = (try? JSONSerialization.jsonObject(with: Data(bytes: raw, count: strlen(raw)))) as? [String: Any]
        return Set(((all?["instruments"] as? [[String: Any]]) ?? []).compactMap { $0["id"] as? String })
    }

    /// rig_hostkit over the commit folder: the instrument ids it holds (none but for samples) when the app reads it
    /// exactly as planned, else why not.
    private static func validate(kind: String, root: String, slug: String,
                                 plan: RigCommitRules.Plan) -> Result<Set<String>, RigImportError> {
        let rootsJSON = String(decoding: (try? JSONSerialization.data(withJSONObject: [root])) ?? Data("[]".utf8),
                               as: UTF8.self)
        func no(_ why: String) -> Result<Set<String>, RigImportError> { .failure(RigImportError("invalid", why)) }
        func json(_ raw: UnsafeMutablePointer<CChar>?) -> Any? {
            guard let raw else { return nil }
            defer { rig_hostkit_free(raw) }
            return try? JSONSerialization.jsonObject(with: Data(bytes: raw, count: strlen(raw)))
        }
        switch kind {
        case "samples":
            guard let m = json(rig_hostkit_user_samples_manifest_json(rootsJSON)) as? [String: Any] else {
                return no("My Samples could not read it")
            }
            if let e = m["errors"] as? [Any], !e.isEmpty { return no("My Samples: \(e.first!)") }
            let want = ((try? JSONSerialization.jsonObject(with: plan.manifest ?? Data())) as? [String: Any])?[
                "instruments"] as? [Any]
            let packs = (m["packs"] as? [[String: Any]]) ?? []
            guard packs.count == 1, packs[0]["slug"] as? String == slug,
                  (packs[0]["count"] as? NSNumber)?.intValue == want?.count else {
                return no("My Samples does not read every instrument of it")
            }
            return .success(Set(((m["instruments"] as? [[String: Any]]) ?? []).compactMap { $0["id"] as? String }))
        case "patches":
            guard let m = json(rig_hostkit_scan_patches(rootsJSON, nil)) as? [String: Any] else {
                return no("patch packs could not read it")
            }
            if let e = m["errors"] as? [Any], !e.isEmpty { return no("patch packs: \(e.first!)") }
            let packs = (m["packs"] as? [[String: Any]]) ?? []
            guard packs.count == 1 else { return no("patch packs do not read it as one pack") }
            return .success([])
        case "pads":
            let raw = json(rig_hostkit_list_pads(root + "/" + slug))
            guard let list = raw as? [Any] else { return no("My Pads could not read it") }
            guard list.count == plan.files.count else {
                return no("My Pads reads \(list.count) of its \(plan.files.count) files")
            }
            return .success([])
        default:
            return no("unknown kind")
        }
    }

    // MARK: quarantine (io queue)

    private static func quarantineDir(_ run: RigImportRun) -> Int32 {
        guard run.baseFd >= 0 else { return -1 }
        return RigImportFS.mkdirs(run.baseFd, [".import-quarantine"])
    }

    private static func quarantineName(_ slug: String) -> String {
        let f = DateFormatter()
        f.dateFormat = "yyyyMMdd-HHmmss"
        f.locale = Locale(identifier: "en_US_POSIX")
        return "\(f.string(from: Date()))-\(slug)-\(RigHandleTable.randomToken(bytes: 4))"
    }

    private static func writeReason(_ q: Int32, _ name: String, _ why: RigImportError) {
        let fd = RigImportFS.mkdirs(q, [name])
        guard fd >= 0 else { return }
        defer { Darwin.close(fd) }
        let o: [String: Any] = ["code": why.code, "reason": why.message, "at": Date().timeIntervalSince1970]
        guard let d = try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]) else { return }
        let f = openat(fd, "reason.json", O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        if f >= 0 {
            _ = RigImportFS.writeAll(f, d)
            Darwin.close(f)
        }
    }

    /// The staged item `name` under `parent` moves into the plugin's quarantine with reason.json (never scanned, never
    /// installed: for the developer); removed when that can't be done.
    private static func quarantine(_ run: RigImportRun, from parent: Int32, name: String, slug: String,
                                   reason: RigImportError) {
        let q = quarantineDir(run)
        let qn = quarantineName(slug)
        if q >= 0, renameatx_np(parent, name, q, qn, UInt32(RENAME_EXCL)) == 0 {
            writeReason(q, qn, reason)
            let fd = openat(q, qn, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
            if fd >= 0 { _ = fchmod(fd, 0o700); Darwin.close(fd) }
            prune(q, RigImportLimits())
        } else {
            RigImportFS.removeTree(parent, name)
        }
        if q >= 0 { Darwin.close(q) }
    }

    /// The newest `quarantineKeep` items within `quarantineBytes` stay; the rest go.
    private static func prune(_ q: Int32, _ limits: RigImportLimits) {
        let names = RigImportFS.names(q).sorted(by: >)
        var total: Int64 = 0
        for (i, n) in names.enumerated() {
            let fd = openat(q, n, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
            var size: Int64 = 0
            if fd >= 0 {
                size = RigImportFS.walk(fd, max: 5000).reduce(0) { $0 + $1.bytes }
                Darwin.close(fd)
            }
            total += size
            if i >= limits.quarantineKeep || total > limits.quarantineBytes { RigImportFS.removeTree(q, n) }
        }
    }

    /// <plugins>/<id>/.imports.json: what this plugin installed (for PL4's "installed by" and a later lane's update),
    /// appended one record at a time (RigImportLedger: skeptic review N1).
    private func ledger(_ id: String, _ rec: [String: Any]) {
        guard let root = plugins?.store.root else { return }
        RigImportLedger.append(root.appendingPathComponent(id).appendingPathComponent(".imports.json"), rec)
    }

    /// A commit that landed after its importer.import call was answered (skeptic review N8): My Samples is rescanned
    /// for it, and an `imported` event reports it alone (`late: true`).
    private func lateInstall(_ run: RigImportRun, _ rec: [String: Any]) {
        bump("commit.late")
        if rec["kind"] as? String == "samples" { rescanSamples() }
        plugins?.onEvent?(run.plugin, "imported", ["ok": true, "imported": 1, "failed": 0, "installed": [rec],
                                                   "late": true, "error": NSNull()])
    }

    /// My Samples read again (the core gets the new manifest).
    private func rescanSamples() {
        bump("rescan")
        plugins?.host?.samples.handle("rescanUserSamples", [:]) { _, _ in }
    }

    // MARK: convert

    private func convert(_ run: RigImportRun, _ a: [String: Any],
                         _ done: @escaping (Result<Any, RigPluginCallError>) -> Void) {
        if let why = run.aborted { return done(Self.err("too-large", "convert: the run aborted: \(why)")) }
        guard let format = a["format"] as? String, format == "aac" || format == "wav" else {
            return done(Self.err("invalid", "convert format: aac or wav"))
        }
        var rate = 48000
        if let r = a["rate"] {
            guard RigPluginSession.isInt(r), let n = (r as? NSNumber)?.intValue, n == 44100 || n == 48000 else {
                return done(Self.err("invalid", "convert rate: 44100 or 48000"))
            }
            rate = n
        }
        guard let dstRaw = a["dst"] as? String, let dst = RigStagingRules.staged(dstRaw) else {
            bump("refused.scope")
            return done(Self.err("scope", "convert dst: \"<out>:<path>\" in staging"))
        }
        guard let ar = run.areas[dst.out], ar.open, let it = ar.item else {
            return done(Self.err("scope", "convert dst: not the open item of a staging area"))
        }
        let want = format == "aac" ? "m4a" : "wav"
        guard RigCommitRules.ext(dst.path) == want else {
            return done(Self.err("invalid", "convert dst: ends .\(want) for \(format)"))
        }
        guard let srcRaw = a["src"] as? String, !(a["src"] is NSNumber) else {
            return done(Self.err("invalid", "convert src: a file handle or \"<out>:<path>\""))
        }
        var srcEntry: RigHandleTable.Entry?
        var srcStaged: String?
        if RigHandleTable.validId(srcRaw) {
            guard let e = run.handles.get(srcRaw), e.kind == .file else {
                bump("refused.scope")
                return done(Self.err("scope", "convert src: not a file handle of this run"))
            }
            srcEntry = e
        } else if let s = RigStagingRules.staged(srcRaw), s.out == dst.out {
            guard !it.converting.contains(s.path) else {
                return done(Self.err("busy", "convert src: a conversion is still writing \(s.path)"))
            }
            srcStaged = s.path
        } else {
            bump("refused.scope")
            return done(Self.err("scope", "convert src: a file handle, or a path in the same open item"))
        }
        guard !it.converting.contains(dst.path) else {
            return done(Self.err("busy", "convert dst: a conversion is already writing \(dst.path)"))
        }
        guard it.cases.claim(dst.path, dir: false) else {
            return done(Self.err("invalid", "convert dst: \(dst.path) clashes with another path"))
        }
        guard run.converts.count < limits.convertsRunning || run.convertWait.count < limits.convertsWaiting else {
            let n = "\(limits.convertsRunning) running and \(limits.convertsWaiting) waiting"
            return done(Self.err("busy", "convert: \(n)"))
        }
        // the output counts toward the files cap now, before it runs (review S2); its bytes are reserved when the
        // source's length is known (startConvert)
        let key = "\(ar.id)/\(it.slug)/\(dst.path)"
        let prev = run.budget.staged[key]
        if let why = run.budget.check(key, size: prev ?? 0, free: run.free) {
            abortRun(run, why)
            return done(Self.err("too-large", "convert: \(why); the run aborts"))
        }
        run.budget.set(key, size: prev ?? 0)
        run.convertSeq += 1
        it.converting.insert(dst.path)
        let job = RigImportConvertJob(n: run.convertSeq, item: it, out: ar.id, dst: dst.path, srcEntry: srcEntry,
                                srcStaged: srcStaged, format: format, rate: rate, done: { [weak it] r in
            it?.converting.remove(dst.path)
            done(r)
        })
        job.prevSize = prev
        if run.converts.count < limits.convertsRunning {
            startConvert(run, job)
        } else if run.convertWait.count < limits.convertsWaiting {
            run.convertWait.append(job)
        } else {
            done(Self.err("busy", "convert: \(limits.convertsRunning) running and \(limits.convertsWaiting) waiting"))
        }
    }

    /// io: open the source and read its length (RigAudioProbe) → main: reserve the output's most bytes in the budget
    /// (refused past the quota or the floor: too-large, before anything runs) → io: spawn afconvert with that as its
    /// RLIMIT_FSIZE → main: the timeout, the size watch and the reap (review S2, N8).
    private func startConvert(_ run: RigImportRun, _ job: RigImportConvertJob) {
        run.converts[job.n] = job
        bump("convert.started")
        let roots = run.roots
        run.io.async { [weak self] in
            var src: Int32 = -1
            var name = ""
            if let e = job.srcEntry {
                src = RigImportFS.open(roots[e.root], e.path, dir: false)
                name = e.path.last ?? e.name
            } else if let p = job.srcStaged, job.item.fd >= 0 {
                src = RigImportFS.openChain(job.item.fd, p.split(separator: "/").map(String.init), dir: false)
                name = p
            }
            let info = src >= 0 ? RigImportFS.size(src).flatMap {
                RigAudioProbe.info(fd: src, size: $0, ext: RigCommitRules.ext(name))
            } : nil
            DispatchQueue.main.async {
                guard let self else { if src >= 0 { run.io.async { Darwin.close(src) } }; return }
                self.reserveAndSpawn(run, job, src: src, info: info)
            }
        }
    }

    private func reserveAndSpawn(_ run: RigImportRun, _ job: RigImportConvertJob, src: Int32,
                                 info: RigAudioProbe.Info?) {
        let closeSrc = { if src >= 0 { run.io.async { Darwin.close(src) } } }
        guard src >= 0, let info else {
            closeSrc()
            let why = src < 0 ? "the source can no longer be read" : "the source is not audio this Mac can read"
            return convertDone(run, job, status: -1, tmp: "", why: why)
        }
        if run.ended || job.cancelled || run.aborted != nil {
            closeSrc()
            return convertDone(run, job, status: -1, tmp: "", why: "cancelled before it started")
        }
        let cap = RigAudioProbe.outputCap(format: job.format, seconds: info.seconds, channels: info.channels,
                                          rate: job.rate)
        // skeptic review S2/S3: the free space read now, less what other conversions and writes have promised; the
        // reservation is kept apart from the staged sizes (an out.write can't shrink it)
        run.free = freeProbe(run)
        if let why = run.budget.reserve("c\(job.n)", size: cap, free: run.free) {
            closeSrc()
            bump("convert.refusedSize")
            job.overSize = true
            abortRun(run, why)
            return convertDone(run, job, status: -1, tmp: "", why: "its output (up to \(cap) bytes): \(why)")
        }
        job.reserved = cap
        let ext = job.format == "aac" ? "m4a" : "wav"
        let args = job.format == "aac" ? ["-f", "m4af", "-d", "aac@\(job.rate)", "-b", "192000"]
            : ["-f", "WAVE", "-d", "LEI16@\(job.rate)"]
        let cpu = Int(limits.convertTimeout * 2)
        let children = childLedger
        run.io.async { [weak self] in
            var pid: pid_t = 0
            var tmpPath = ""
            if run.stagingFd >= 0, !job.cancelled {
                let t = RigImportFS.mkdirs(run.stagingFd, [".tmp"])
                if t >= 0, let dir = RigImportFS.path(t) {
                    tmpPath = dir + "/c\(job.n).\(ext)"
                    _ = unlinkat(t, "c\(job.n).\(ext)", 0)
                    // recorded (for a quit or a crash) before it returns (skeptic review N7)
                    pid = children.spawn("/usr/bin/afconvert", args + ["/dev/fd/3", tmpPath], fd3: src,
                                         maxFileBytes: cap, cpuSeconds: cpu)
                }
                if t >= 0 { Darwin.close(t) }
            }
            Darwin.close(src)
            DispatchQueue.main.async {
                guard let self else {
                    // nobody will reap it: it goes now
                    if pid > 0 { Darwin.kill(-pid, SIGKILL); Darwin.kill(pid, SIGKILL) }
                    return
                }
                guard pid > 0 else {
                    return self.convertDone(run, job, status: -1, tmp: tmpPath, why: "afconvert did not start")
                }
                self.childStarted(run, job, pid: pid, tmp: tmpPath, cap: cap)
            }
        }
    }

    private func childStarted(_ run: RigImportRun, _ job: RigImportConvertJob, pid: pid_t, tmp: String, cap: Int64) {
        job.pid = pid
        if job.cancelled || run.ended { killChild(job) }
        let t = DispatchWorkItem { [weak self] in // job.timer is nil'd in convertDone: no cycle left
            guard job.pid > 0 else { return }
            job.timedOut = true
            self?.killChild(job)
        }
        job.timer = t
        DispatchQueue.main.asyncAfter(deadline: .now() + limits.convertTimeout, execute: t)
        // the size watch: the temp file past the reservation is killed (the child's RLIMIT_FSIZE stops it too)
        let w = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
        w.schedule(deadline: .now() + .milliseconds(100), repeating: .milliseconds(100))
        w.setEventHandler { [weak self] in
            var st = stat()
            guard lstat(tmp, &st) == 0, Int64(st.st_size) > cap else { return }
            DispatchQueue.main.async {
                guard let self, job.pid == pid else { return }
                job.overSize = true
                self.bump("convert.killedSize")
                self.killChild(job)
            }
        }
        job.watch = w
        w.resume()
        // wait without reaping (WNOWAIT): the pid stays ours until main reaps it, after the last kill could be made
        DispatchQueue.global(qos: .utility).async { [weak self] in
            var si = siginfo_t()
            while waitid(P_PID, id_t(pid), &si, WEXITED | WNOWAIT) < 0 && errno == EINTR {}
            DispatchQueue.main.async { [children = self?.childLedger] in
                var st: Int32 = 0
                job.pid = 0
                while waitpid(pid, &st, 0) < 0 && errno == EINTR {}
                children?.remove(pid)
                guard let self else { return }
                self.convertDone(run, job, status: st, tmp: tmp, why: nil)
            }
        }
    }

    /// The child's exit status (waitpid's), or -1 when it never started (`why`).
    private func convertDone(_ run: RigImportRun, _ job: RigImportConvertJob, status: Int32, tmp: String,
                             why: String?) {
        job.timer?.cancel()
        job.timer = nil
        job.watch?.cancel()
        job.watch = nil
        job.pid = 0
        run.converts[job.n] = nil
        if !run.ended, !run.convertWait.isEmpty, run.converts.count < limits.convertsRunning {
            startConvert(run, run.convertWait.removeFirst())
        }
        let key = "\(job.out)/\(job.item.slug)/\(job.dst)"
        run.budget.release("c\(job.n)")
        let discard = {
            if !tmp.isEmpty { run.io.async { _ = unlink(tmp) } }
            // nothing went into the item: the staged path is as it was (its reservation is given back)
            if run.aborted == nil, let ar = run.areas[job.out], ar.item === job.item {
                if let p = job.prevSize { run.budget.set(key, size: p) } else { run.budget.remove(prefix: key) }
            }
        }
        // SIGXFSZ: the child wrote past its RLIMIT_FSIZE (the reservation)
        let xfsz = (status & 0x7F) == SIGXFSZ
        if run.ended { discard(); return job.done(Self.err("stopped", "convert: the run ended")) }
        if job.overSize || xfsz {
            discard()
            if xfsz { bump("convert.killedSize") }
            // refused before it ran (`why`: the quota or the floor), or killed past its reservation
            let msg = why.map { "convert: \($0)" }
                ?? "convert: the output passed what its source's length allows (\(job.reserved) bytes)"
            return job.done(Self.err("too-large", msg))
        }
        if job.cancelled { discard(); return job.done(Self.err("cancelled", "convert: cancelled")) }
        if job.timedOut {
            discard()
            return job.done(Self.err("timeout", "convert: over \(Int(limits.convertTimeout)) s"))
        }
        if let why { discard(); return job.done(Self.err("failed", "convert: \(why)")) }
        guard status == 0 else {
            discard()
            bump("convert.failed")
            return job.done(Self.err("failed", "convert: the file could not be converted"))
        }
        guard let ar = run.areas[job.out], ar.item === job.item else {
            discard()
            return job.done(Self.err("cancelled", "convert: its item was committed or aborted"))
        }
        let it = job.item, dst = job.dst
        onIO(run, { () -> Int64? in
            // into the item: the temp file renamed over the staged path (never through a link: the parent is opened
            // link-free and rename replaces a name, it never follows one)
            guard it.fd >= 0 else { return nil }
            let comps = dst.split(separator: "/").map(String.init)
            let parent = RigImportFS.mkdirs(it.fd, Array(comps.dropLast()))
            guard parent >= 0 else { return nil }
            defer { Darwin.close(parent) }
            let dirPath = (tmp as NSString).deletingLastPathComponent
            let tfd = Darwin.open(dirPath, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
            guard tfd >= 0 else { return nil }
            defer { Darwin.close(tfd) }
            let name = (tmp as NSString).lastPathComponent
            guard renameatx_np(tfd, name, parent, comps.last!, 0) == 0 else {
                _ = unlinkat(tfd, name, 0)
                return nil
            }
            let f = openat(parent, comps.last!, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
            guard f >= 0 else { return nil }
            defer { Darwin.close(f) }
            return RigImportFS.size(f)
        }, { [weak self] bytes in
            guard let self else { return }
            guard let bytes else {
                if run.aborted == nil, ar.item === it { run.budget.remove(prefix: key) }
                return job.done(Self.err("failed", "convert: the output could not be staged"))
            }
            if bytes > job.reserved {
                // the size watch and RLIMIT_FSIZE make this unreachable; kept as the last word
                self.abortRun(run, "a conversion passed its reservation")
                return job.done(Self.err("too-large", "convert: over its reservation; the run aborts"))
            }
            // its real size in place of the path's, against the quota once more (skeptic review S3)
            if run.aborted == nil, ar.item === it, let why = run.budget.settle(key, size: bytes) {
                self.abortRun(run, why)
                return job.done(Self.err("too-large", "convert: \(why); the run aborts"))
            }
            self.bump("convert.done")
            job.done(.success(["bytes": bytes]))
        })
    }

    /// SIGKILL to the child's process group (bash, then afconvert, in it), on main, only while it is unreaped.
    private func killChild(_ j: RigImportConvertJob) {
        guard j.pid > 0 else { return }
        Darwin.kill(-j.pid, SIGKILL)
        Darwin.kill(j.pid, SIGKILL)
    }

    private func kill(_ j: RigImportConvertJob) {
        j.cancelled = true
        killChild(j)
    }

    private func cancelConverts(_ run: RigImportRun) {
        for j in run.converts.values { kill(j) }
        let w = run.convertWait
        run.convertWait.removeAll()
        for j in w { j.done(Self.err("cancelled", "convert: cancelled")) }
    }

    /// An item committed or aborted (or its area closed): its conversions are killed, its waiting ones answered
    /// `cancelled` (review S2: they kept writing for up to the timeout).
    private func cancelConverts(_ run: RigImportRun, of item: RigOutItem) {
        for j in run.converts.values where j.item === item { kill(j) }
        let w = run.convertWait.filter { $0.item === item }
        run.convertWait.removeAll { $0.item === item }
        for j in w { j.done(Self.err("cancelled", "convert: its item was committed or aborted")) }
    }

    // MARK: conversion children (review N8; RigChildLedger)

    /// The app quits: every child goes with it, one spawned a moment ago and not yet known on main included (skeptic
    /// review N7).
    @objc private func appWillTerminate(_ note: Notification) {
        for run in runs.values { for j in run.converts.values { kill(j) } }
        childLedger.killAll()
    }

    // MARK: /~f/ streams

    /// A /~f/ request: only while the plugin runs (not while it stops: a revoke's stop grace serves nothing: review
    /// N2).
    private func handleFile(_ r: RigPluginRunner, _ h: String, _ task: any WKURLSchemeTask) -> Bool {
        guard r.state == .running, let run = live(r), RigHandleTable.validId(h), let e = run.handles.get(h),
              e.kind == .file else {
            bump("stream.404")
            return false
        }
        let s = RigFileStream(task: task, runner: r, run: run, entry: e)
        switch gate.admit(run.plugin, s.key, now: now) {
        case .busy:
            bump("stream.503")
            respond(s, 503, Data("busy".utf8), [:])
            r.streamLimited() // after the answer: a suspension tears the view down
        case .wait:
            streams[s.key] = s
            bump("stream.waited")
        case .run:
            streams[s.key] = s
            begin(s)
        }
        streamPeak.running = max(streamPeak.running, gate.runningCount(run.plugin))
        streamPeak.total = max(streamPeak.total, gate.totalRunning)
        return true
    }

    private func stopFile(_ r: RigPluginRunner, _ task: any WKURLSchemeTask) {
        let k = ObjectIdentifier(task)
        guard streams[k] != nil else { return }
        bump("stream.stopped")
        if gate.stop(k) { streams[k] = nil } // was waiting: never read, never answered
    }

    /// The task may still be answered: its run is live and running (a stream stops when stopping starts: review N2),
    /// its view is there, WebKit hasn't stopped it.
    private func going(_ s: RigFileStream) -> Bool {
        guard !s.run.ended, gate.going(s.key), let r = s.runner, r.state == .running, r.view != nil,
              r.runSession == s.run.session else {
            return false
        }
        return true
    }

    private func respond(_ s: RigFileStream, _ status: Int, _ body: Data, _ extra: [String: String]) {
        var headers = ["Content-Type": "text/plain", "Content-Length": String(body.count), "Cache-Control": "no-store",
                       "X-Content-Type-Options": "nosniff", "Content-Security-Policy": RigPluginRunner.csp,
                       "Cross-Origin-Resource-Policy": "same-origin"]
        for (k, v) in extra { headers[k] = v }
        guard let url = s.task.request.url,
              let resp = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)
        else { return }
        s.task.didReceive(resp)
        if !body.isEmpty { s.task.didReceive(body) }
        s.task.didFinish()
    }

    private func begin(_ s: RigFileStream) {
        let root = s.run.roots[s.entry.root]
        let range = s.task.request.value(forHTTPHeaderField: "Range")
        let cap = Int64(limits.streamResponseMax)
        let method = s.task.request.httpMethod ?? "GET"
        streamIO.async { [weak self] in
            let fd = RigImportFS.open(root, s.entry.path, dir: false)
            let size = fd >= 0 ? RigImportFS.size(fd) : nil
            DispatchQueue.main.async {
                guard let self else { if fd >= 0 { Darwin.close(fd) }; return }
                s.fd = fd
                guard self.going(s) else { return self.finish(s) }
                guard method == "GET" else {
                    self.respond(s, 405, Data(), [:])
                    return self.finish(s)
                }
                guard let size else {
                    self.respond(s, 404, Data("not found".utf8), [:])
                    return self.finish(s)
                }
                let ans = RigByteRange.parse(range, size: size, cap: cap)
                switch ans.status {
                case 200, 206:
                    var h = ["Content-Type": "application/octet-stream", "Content-Length": String(ans.length),
                             "Accept-Ranges": "bytes"]
                    if ans.status == 206 { h["Content-Range"] = "bytes \(ans.first)-\(ans.last)/\(size)" }
                    self.respondHead(s, ans.status, h)
                    s.pos = ans.first
                    s.end = ans.last
                    self.bump("stream.served")
                    self.pump(s)
                case 416:
                    self.respond(s, 416, Data(), ["Content-Range": "bytes */\(size)"])
                    self.finish(s)
                default:
                    self.respond(s, ans.status, Data("use Range: bytes=a-b (at most \(cap) bytes)".utf8), [:])
                    self.finish(s)
                }
            }
        }
    }

    private func respondHead(_ s: RigFileStream, _ status: Int, _ extra: [String: String]) {
        var headers = ["Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
                       "Content-Security-Policy": RigPluginRunner.csp, "Cross-Origin-Resource-Policy": "same-origin"]
        for (k, v) in extra { headers[k] = v }
        guard let url = s.task.request.url,
              let resp = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)
        else { return }
        s.task.didReceive(resp)
    }

    /// One chunk at a time: read on streamIO, handed over on main only while the task is live.
    private func pump(_ s: RigFileStream) {
        guard going(s) else { return finish(s) }
        if s.pos > s.end {
            s.task.didFinish()
            return finish(s)
        }
        let n = Int(min(Int64(limits.streamChunk), s.end - s.pos + 1))
        let fd = s.fd, off = s.pos
        streamIO.async { [weak self] in
            let onMain = Thread.isMainThread
            let d = RigImportFS.read(fd, offset: off, count: n)
            DispatchQueue.main.async {
                guard let self else { return }
                if onMain { self.readsOnMain += 1 }
                guard self.going(s) else { return self.finish(s) }
                guard let d, d.count == n else {
                    // the file shrank under us: fail the task rather than send a short body
                    s.task.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorCannotDecodeContentData))
                    return self.finish(s)
                }
                s.task.didReceive(d)
                s.pos += Int64(n)
                self.bump("stream.bytes", n)
                self.pump(s)
            }
        }
    }

    private func finish(_ s: RigFileStream) {
        if s.fd >= 0 {
            let fd = s.fd
            s.fd = -1
            streamIO.async { Darwin.close(fd) }
        }
        streams[s.key] = nil
        for n in gate.finish(s.run.plugin, s.key) {
            guard let next = streams[n.key] else { continue }
            begin(next)
        }
    }

    // MARK: host → plugin (importer.scan / .import / .cancel)

    private func hostResult(_ r: RigPluginRunner, _ id: Any, _ method: String, _ ok: Bool, _ value: Any?,
                            _ error: [String: Any]?) {
        guard let run = live(r) else { return }
        touch(run)
        guard let k = id as? String, let w = run.hostWaits.removeValue(forKey: k) else { return }
        w(ok, value, error)
    }

    /// Sends `method` to the run's plugin; `then` gets its answer (or `stopped` when the run ends first). The call's
    /// id (nil when it wasn't sent): `drop` forgets its wait.
    @discardableResult
    private func hostCall(_ run: RigImportRun, _ method: String, _ args: [String: Any],
                          _ then: @escaping (Bool, Any?, [String: Any]?) -> Void) -> String? {
        guard let r = plugins?.runner(run.plugin), live(r) === run, r.state == .running, let s = r.session else {
            then(false, nil, ["code": "stopped", "message": "the plugin is not running"])
            return nil
        }
        let msg = s.call(method, args)
        let id = msg["id"] as? String
        if let id { run.hostWaits[id] = then }
        r.deliver(msg)
        return id
    }

    /// importer.progress (validated by the session: known fields only). Only `name`, `state`, `done` and `total` of
    /// an item the scan listed are kept, so what is held is bounded by the scan's 2000 keys (review S3). Progress
    /// never counts as activity for the idle drop: a plugin that only reports progress is idle (calls, answers and
    /// running conversions are what keep a run alive).
    private func progress(_ r: RigPluginRunner, _ p: [String: Any]) {
        guard let run = live(r) else { return }
        bump("progress")
        for x in (p["items"] as? [[String: Any]]) ?? [] {
            guard let k = x["key"] as? String, run.scan?.has(k) == true else { continue }
            var cur = run.progress[k] ?? ["key": k]
            for f in ["name", "state", "done", "total"] {
                if let v = x[f] { cur[f] = v }
            }
            run.progress[k] = cur
        }
        plugins?.onEvent?(r.id, "importProgress", ["state": p["state"] ?? "", "items": run.progress.count])
    }

    /// The plugin running with a live run: started (the user's Run) when it isn't, then `then`.
    private func ensureRunning(_ id: String, _ then: @escaping (RigImportRun?, String?) -> Void) {
        guard let pl = plugins else { return then(nil, "no plugin host") }
        if let r = pl.runner(id), r.state == .running, let run = live(r) { return then(run, nil) }
        guard case .success(let p) = pl.store.load(id, rigVersion: pl.rigVersion), p.manifest.kind == .importer else {
            return then(nil, "not an installed importer")
        }
        let reads = (p.manifest.permissions["read"] as? [[String: Any]]) ?? []
        if validGrants(id, reads).isEmpty, !reads.isEmpty {
            return then(nil, "nothing picked: choose what it reads first")
        }
        startWaiters[id, default: []].append(then)
        if let why = pl.start(id, user: true) {
            let w = startWaiters.removeValue(forKey: id) ?? []
            w.forEach { $0(nil, why) }
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 15) { [weak self] in
            guard let self, let w = self.startWaiters.removeValue(forKey: id) else { return }
            w.forEach { $0(nil, "it did not start within 15 s") }
        }
    }

    /// importer.scan, every page (RigScanTracker): the items, or why the scan failed.
    func scan(_ id: String, _ reply: @escaping ([String: Any]) -> Void) {
        ensureRunning(id) { [weak self] run, why in
            guard let self, let run else { return reply(["ok": false, "error": why ?? "failed"]) }
            if run.state == "scanning" || run.state == "importing" {
                return reply(["ok": false, "code": "busy", "error": "already \(run.state)"])
            }
            run.scan = RigScanTracker(limits: self.limits, outputs: run.outputs, now: self.now)
            run.state = "scanning"
            run.cancelled = false
            run.progress = [:]
            run.scanGen += 1
            let gen = run.scanGen
            var finished = false
            var waiting: String?
            let end = { (out: [String: Any]) in
                guard !finished else { return }
                finished = true
                reply(out)
            }
            let deadline = DispatchWorkItem { [weak self] in
                guard let self, !finished, run.scanGen == gen, run.state == "scanning" else { return }
                run.state = "failed"
                // its page call is forgotten: an answer that comes later finds no wait (skeptic review N3)
                if let w = waiting { run.hostWaits[w] = nil }
                self.hostCall(run, "importer.cancel", [:]) { _, _, _ in }
                end(["ok": false, "code": "timeout", "error": "the scan took over \(Int(self.limits.scanTimeout)) s"])
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + self.limits.scanTimeout, execute: deadline)
            self.scanPage(run, nil, gen: gen, sent: { waiting = $0 }) { out in
                deadline.cancel()
                end(out)
            }
        }
    }

    /// One page of scan `gen`; `sent` learns each page call's id. An answer to an older scan (one that timed out
    /// while a new scan runs) is dropped (skeptic review N3: it fed the new scan's tracker and ended it).
    private func scanPage(_ run: RigImportRun, _ cursor: String?, gen: Int, sent: @escaping (String?) -> Void,
                          _ end: @escaping ([String: Any]) -> Void) {
        var args: [String: Any] = ["roots": run.rootHandles, "limit": limits.scanPageMax]
        if let cursor { args["cursor"] = cursor }
        let id = hostCall(run, "importer.scan", args) { [weak self] ok, value, error in
            guard let self, run.scanGen == gen, run.state == "scanning", var tr = run.scan else {
                self?.bump("scan.stale")
                return
            }
            guard ok else {
                run.state = run.cancelled ? "cancelled" : "failed"
                return end(["ok": false, "code": error?["code"] ?? "failed",
                            "error": error?["message"] ?? "the scan failed"])
            }
            let res = tr.page(value, limit: self.limits.scanPageMax)
            run.scan = tr
            switch res {
            case .failure(let f):
                run.state = "failed"
                self.bump("scan.refused")
                self.hostCall(run, "importer.cancel", [:]) { _, _, _ in }
                end(["ok": false, "code": f.code, "error": f.message])
            case .success(let next):
                if let next { return self.scanPage(run, next, gen: gen, sent: sent, end) }
                run.state = "scanned"
                end(["ok": true, "items": tr.items, "pages": tr.pages])
            }
        }
        sent(id)
    }

    /// importer.import of the ticked keys, 500 per call, each call with a staging area `out` of its own (deleted,
    /// with anything left uncommitted in it, when the call answers).
    func runImport(_ id: String, keys raw: [Any], _ reply: @escaping ([String: Any]) -> Void) {
        guard let pl = plugins, let r = pl.runner(id), let run = live(r), r.state == .running else {
            return reply(["ok": false, "error": "scan first"])
        }
        guard run.state == "scanned" || run.state == "done" || run.state == "failed" || run.state == "cancelled",
              let tr = run.scan, tr.done else { return reply(["ok": false, "code": "busy", "error": "scan first"]) }
        var keys: [String] = []
        var seen = Set<String>()
        for k in raw {
            guard let s = k as? String, tr.has(s) else {
                return reply(["ok": false, "code": "invalid", "error": "a key that is not in the scan"])
            }
            if seen.insert(s).inserted { keys.append(s) }
        }
        guard !keys.isEmpty else { return reply(["ok": false, "code": "invalid", "error": "no keys"]) }
        run.state = "importing"
        run.cancelled = false
        run.installed = []
        var imported = 0, failed = 0
        var chunks: [[String]] = stride(from: 0, to: keys.count, by: limits.importKeysMax).map {
            Array(keys[$0..<min($0 + limits.importKeysMax, keys.count)])
        }
        func next() {
            guard !run.ended else { return finishImport(run, imported, failed, "stopped", reply) }
            if let why = run.aborted { return finishImport(run, imported, failed, "too-large: \(why)", reply) }
            if run.cancelled { return finishImport(run, imported, failed, "cancelled", reply) }
            guard !chunks.isEmpty else { return finishImport(run, imported, failed, nil, reply) }
            let ks = chunks.removeFirst()
            let ar = RigOutArea(id: RigHandleTable.random())
            run.areas[ar.id] = ar
            run.io.async {
                if run.stagingFd >= 0 { ar.fd = RigImportFS.mkdirs(run.stagingFd, [ar.id]) }
            }
            var answered = false
            let callId = hostCall(run, "importer.import", ["keys": ks, "out": ar.id]) { [weak self] ok, value, error in
                guard let self, !answered else { return }
                answered = true
                run.importCall = nil
                run.importTimers.forEach { $0.cancel() }
                run.importTimers.removeAll()
                self.closeArea(run, ar)
                if ok, let v = RigScanTracker.importValue(value) {
                    imported += v.imported
                    failed += v.failed
                } else {
                    failed += ks.count
                    if !ok, error?["code"] as? String == "cancelled" { run.cancelled = true }
                    if ok { self.bump("import.invalidAnswer") }
                }
                next()
            }
            if let callId, !answered {
                run.importCall = callId
                // skeptic review N4: a call past importTimeout is cancelled like the user's Cancel
                let t = DispatchWorkItem { [weak self] in
                    guard let self, run.importCall == callId else { return }
                    self.bump("import.timeout")
                    NSLog("rig plugin %@: importer.import over %d s: cancelled", run.plugin,
                          Int(self.limits.importTimeout))
                    self.cancel(run.plugin)
                }
                run.importTimers.append(t)
                DispatchQueue.main.asyncAfter(deadline: .now() + limits.importTimeout, execute: t)
            }
        }
        next()
    }

    /// skeptic review N4: importer.cancel is advice to the plugin; this is what makes it hold. The waiting
    /// importer.import call gets `cancelGrace` to answer; then Rig answers it `cancelled` itself and stops the plugin
    /// (reason `user`: api.md §8 has no word for it yet, LANE.md asks PL1): the driver's reply never waits on a plugin
    /// that ignores the cancel.
    private func enforceCancel(_ run: RigImportRun) {
        guard let callId = run.importCall else { return }
        let t = DispatchWorkItem { [weak self] in
            guard let self, run.importCall == callId, let w = run.hostWaits.removeValue(forKey: callId) else { return }
            self.bump("import.cancelIgnored")
            NSLog("rig plugin %@: importer.import unanswered %.0f s after importer.cancel: stopped", run.plugin,
                  self.limits.cancelGrace)
            w(false, nil, ["code": "cancelled", "message": "the plugin did not answer the cancel"])
            self.plugins?.stop(run.plugin, reason: RigPluginStopReason.user)
        }
        run.importTimers.append(t)
        DispatchQueue.main.asyncAfter(deadline: .now() + limits.cancelGrace, execute: t)
    }

    private func closeArea(_ run: RigImportRun, _ ar: RigOutArea) {
        ar.open = false
        if let it = ar.item { cancelConverts(run, of: it) }
        ar.item = nil
        run.areas[ar.id] = nil
        run.budget.remove(prefix: ar.id)
        run.io.async {
            guard ar.fd >= 0 else { return }
            Darwin.close(ar.fd)
            ar.fd = -1
            if run.stagingFd >= 0 { RigImportFS.removeTree(run.stagingFd, ar.id) }
        }
    }

    private func finishImport(_ run: RigImportRun, _ imported: Int, _ failed: Int, _ why: String?,
                              _ reply: @escaping ([String: Any]) -> Void) {
        run.state = why == nil ? "done" : (why == "cancelled" ? "cancelled" : "failed")
        let installed = run.installed
        // one rescan for the whole call (out.commit answers rescanned: false): the core gets the new My Samples
        // manifest; PL4 tells the page (patch packs, pads) from the `imported` event
        if installed.contains(where: { $0["kind"] as? String == "samples" }) { rescanSamples() }
        let out: [String: Any] = ["ok": why == nil, "imported": imported, "failed": failed, "installed": installed,
                                  "error": why ?? NSNull()]
        plugins?.onEvent?(run.plugin, "imported", out)
        reply(out)
    }

    func cancel(_ id: String) {
        guard let pl = plugins, let r = pl.runner(id), let run = live(r) else { return }
        run.cancelled = true
        cancelConverts(run)
        hostCall(run, "importer.cancel", [:]) { _, _, _ in }
        enforceCancel(run)
    }

    func state(_ id: String) -> [String: Any] {
        guard let pl = plugins, let r = pl.runner(id), let run = live(r) else { return ["state": "stopped"] }
        return ["state": run.state, "items": Array(run.progress.values), "installed": run.installed,
                "bytes": run.budget.bytes, "files": run.budget.files, "aborted": run.aborted ?? NSNull()]
    }

    // MARK: grants (rigShell; PL4's Settings › Plugins draws them)

    func grants(_ id: String) -> [[String: Any]] { plugins?.store.grants(id) ?? [] }

    /// The stored grants that still match the manifest's `read` entry at their index; any other is dropped from the
    /// store for good (an upgrade changed or moved what it was for: the user picks again; RigGrantRules).
    func validGrants(_ id: String, _ reads: [[String: Any]]) -> [[String: Any]] {
        let all = grants(id)
        let ok = RigGrantRules.valid(all, reads)
        if ok.count != all.count {
            NSLog("rig plugin %@: %d grant(s) no longer match the manifest's read list: dropped", id,
                  all.count - ok.count)
            plugins?.store.setGrants(id, ok)
        }
        return ok
    }

    /// Keep `url` as the pick for `read[index]` (the open panel's answer, or the self-test's own folder).
    @discardableResult
    func grant(_ id: String, index: Int, url: URL) -> String? {
        guard let pl = plugins, case .success(let p) = pl.store.load(id, rigVersion: pl.rigVersion),
              p.manifest.kind == .importer else { return "not an installed importer" }
        let reads = (p.manifest.permissions["read"] as? [[String: Any]]) ?? []
        guard index >= 0, index < reads.count, reads[index]["pick"] is String else {
            return "no such pick"
        }
        guard let bm = try? url.bookmarkData(options: [.withSecurityScope, .securityScopeAllowOnlyReadAccess],
                                             includingResourceValuesForKeys: nil, relativeTo: nil) else {
            return "the pick could not be kept"
        }
        let had = validGrants(id, reads)
        var list = had.filter { ($0["index"] as? Int) != index }
        var g = RigGrantRules.recorded(reads[index])
        g["index"] = index
        g["bookmark"] = bm
        g["name"] = url.lastPathComponent
        list.append(g)
        pl.store.setGrants(id, RigGrantRules.valid(list, reads))
        // skeptic review N5: a replaced pick ends the running run, as a revoke does (it read the old one through
        // its root fd until the run ended)
        if had.contains(where: { ($0["index"] as? Int) == index }),
           let r = pl.runner(id), r.state == .running || r.state == .starting {
            pl.stop(id, reason: RigPluginStopReason.revoked)
        }
        return nil
    }

    /// Revoke one pick (or all): a running importer stops (`revoked`); its next run has no handle for it.
    func revoke(_ id: String, index: Int?) {
        guard let pl = plugins else { return }
        let list = index.map { i in grants(id).filter { ($0["index"] as? Int) != i } } ?? []
        pl.store.setGrants(id, list)
        if let r = pl.runner(id), r.state == .running || r.state == .starting {
            pl.stop(id, reason: RigPluginStopReason.revoked)
        }
    }

    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        let id = body["id"] as? String ?? ""
        guard let pl = plugins, RigPluginManifest.validId(id) else { return reply(["error": "bad id"], nil) }
        switch m {
        case "pluginGrantList":
            guard case .success(let p) = pl.store.load(id, rigVersion: pl.rigVersion) else {
                return reply(["error": "not installed"], nil)
            }
            let reads = (p.manifest.permissions["read"] as? [[String: Any]]) ?? []
            let have = validGrants(id, reads)
            let rows: [[String: Any]] = reads.enumerated().map { i, r in
                let g = have.first { ($0["index"] as? Int) == i }
                return ["index": i, "pick": r["pick"] ?? "", "label": r["label"] ?? "", "types": r["types"] ?? [],
                        "picked": g?["name"] ?? NSNull()]
            }
            reply(["grants": rows], nil)
        case "pluginGrantPick":
            pick(id, index: (body["index"] as? NSNumber)?.intValue ?? -1) { reply($0, nil) }
        case "pluginGrantRevoke":
            revoke(id, index: (body["index"] as? NSNumber)?.intValue)
            reply(["ok": true], nil)
        case "pluginImportScan":
            scan(id) { reply($0, nil) }
        case "pluginImportRun":
            runImport(id, keys: body["keys"] as? [Any] ?? []) { reply($0, nil) }
        case "pluginImportCancel":
            cancel(id)
            reply(["ok": true], nil)
        case "pluginImportState":
            reply(state(id), nil)
        default:
            reply(["error": "unknown method \(m)"], nil)
        }
    }

    /// The open panel for `read[index]`, as a sheet on the main window: a file of the listed types, or a folder.
    private func pick(_ id: String, index: Int, _ reply: @escaping ([String: Any]) -> Void) {
        guard let pl = plugins, case .success(let p) = pl.store.load(id, rigVersion: pl.rigVersion),
              p.manifest.kind == .importer else { return reply(["ok": false, "error": "not an installed importer"]) }
        let reads = (p.manifest.permissions["read"] as? [[String: Any]]) ?? []
        guard index >= 0, index < reads.count, let pickKind = reads[index]["pick"] as? String else {
            return reply(["ok": false, "error": "no such pick"])
        }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = pickKind == "folder"
        panel.canChooseFiles = pickKind == "file"
        panel.allowsMultipleSelection = false
        panel.resolvesAliases = true
        panel.prompt = "Allow"
        let label = RigPluginText.display(reads[index]["label"] as? String ?? "", max: 80)
        let name = RigPluginText.display(p.manifest.name, max: RigPluginText.nameMax)
        panel.message = "\(name) asks to read: \(label)"
        if pickKind == "file" {
            let types = ((reads[index]["types"] as? [String]) ?? []).compactMap {
                UTType(filenameExtension: $0.hasPrefix(".") ? String($0.dropFirst()) : $0)
            }
            if !types.isEmpty { panel.allowedContentTypes = types }
        }
        let finish = { [weak self] (resp: NSApplication.ModalResponse) in
            guard let self, resp == .OK, let url = panel.url else { return reply(["ok": false, "cancelled": true]) }
            if let why = self.grant(id, index: index, url: url) { return reply(["ok": false, "error": why]) }
            reply(["ok": true, "picked": url.lastPathComponent])
        }
        if let w = pl.host?.webView.window { panel.beginSheetModal(for: w, completionHandler: finish) } else {
            panel.begin(completionHandler: finish)
        }
    }
}
#endif
