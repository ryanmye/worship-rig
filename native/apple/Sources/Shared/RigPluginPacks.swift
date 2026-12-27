// A plugin's own sampled sounds come with it (Rig 2.8, plugin API 1.6 `soundPack`, D96). Lane PLUGSOUNDS. macOS only. The
// app's half: when to get them, from where, and what Settings and the plugin hear; RigPluginPack.swift has the rules.
//
//   Allow and enable (the sheet's line said what comes along) ─▶ pluginApprove {sounds} ─▶ get
//   Get its sounds / Try again / Update its sounds             ─▶ pluginPackGet        ─▶ get
//   the plugin's own button (`soundPack.get`, 2 s after a press) ─▶ ask                  ─▶ get
//     get     what is in My Samples now? this version: nothing to do (whoever put it there). The user's own or changed: left
//             alone. Else the folder beside the plugin's own, if it is what the manifest names; else, for a signed plugin,
//             its zip from GitHub, by the size and SHA-256 its signed manifest names. Checked in a hidden folder of
//             My Samples (never scanned), then it changes places with the old one; My Samples is read again by itself
//   an automatic update (RigPluginCatalogHost)  the new version's sounds are made ready first, if they changed, and go in at
//             the same quiet moment, right after the plugin. Should they not come, the plugin updates alone and they are
//             tried again with the next check
//   wanted    the user's yes or no (RigPluginStore.packWanted). Never asked: only a folder that is there already is kept up
//             to date; nothing is fetched unasked
//   gone      a folder the user deleted stays deleted: "Get its sounds" is on the plugin's page
//   Remove    asks once; the folder goes to the Trash, and only if it is still what Rig knows
//
// The plugin hears `soundPack.changed {state}` and, once My Samples was read again, `instruments.changed`.
#if os(macOS)
import Foundation
import WebKit

final class RigPluginPacks: NSObject, RigShellFeature {
    let methods: [String] = ["pluginPackGet", "pluginPackReplace", "pluginDownloadCancel", "pluginInstrumentsChanged",
                             "pluginPackInstruments"]
    weak var plugins: RigPlugins?
    /// My Samples (where a new folder goes), and every folder it is read from.
    var home: () -> URL = { RigPaths.userSamplesHome }
    var roots: () -> [URL] = { RigPaths.userSampleRoots }
    /// To the Trash (nil: done).
    var trash: (URL) -> String? = { RigSamples.trash($0) }
    private let queue = DispatchQueue(label: "rig.plugins.packs", qos: .utility)

    enum State: String { case checking, ready, getting, waiting, missing, old, changed }

    final class Job {
        let id: String, spec: RigPluginPackSpec
        /// Quietly, into place at a quiet moment; false once the user asks for it too.
        var auto: Bool
        /// Bytes of the plugin's own download, when this goes on from its install: one bar for both.
        let base: Int64
        var got: Int64 = 0
        var total: Int64
        var step = RigPluginWork.Step.downloading
        var download: RigPluginDownload?
        var cancelled = false
        var done: [(String?) -> Void] = []
        init(_ id: String, _ spec: RigPluginPackSpec, auto: Bool, base: Int64) {
            self.id = id
            self.spec = spec
            self.auto = auto
            self.base = base
            total = Int64(spec.size ?? 0)
        }
    }
    /// Ready in its work folder, for a quiet moment.
    struct Held {
        let spec: RigPluginPackSpec
        let dir: URL
        let work: URL
        let contents: RigPluginPack.Contents
        let to: URL
    }

    private(set) var jobs: [String: Job] = [:]
    private(set) var held: [String: Held] = [:]
    /// id → what its folder is, for the installed version's spec.
    private var found: [String: (files: String, found: RigPluginPack.Found, dir: URL)] = [:]
    private var failed: [String: String] = [:]
    /// 2.14: sounds that were coming by themselves until the user pressed Cancel: not again in this run, unless they ask.
    private var declined: [String: String] = [:]
    private var told: [String: String] = [:]
    private var lastPush = Date.distantPast

    init(plugins: RigPlugins) {
        self.plugins = plugins
        super.init()
        plugins.packs = self
        plugins.extraMethods["soundPack.get"] = { [weak self] r, method, _, done in
            guard let self, r.state == .running else {
                return done(.failure(RigPluginCallError(code: "stopped", message: "the plugin is not running")))
            }
            self.ask(r.id) { done(.success(["state": $0])) }
        }
    }

    private var store: RigPluginStore? { plugins?.store }

    private func installed(_ id: String) -> RigInstalledPlugin? {
        guard let p = plugins, case .success(let x) = p.store.load(id, rigVersion: p.rigVersion) else { return nil }
        return x
    }

    /// The folder `name` in My Samples, or where it would go.
    private func place(_ name: String) -> URL {
        roots().map { $0.appendingPathComponent(name, isDirectory: true) }
            .first { var st = stat(); return lstat($0.path, &st) == 0 } ?? home().appendingPathComponent(name, isDirectory: true)
    }

    // MARK: what there is

    /// At launch: what an earlier run left goes, every plugin's folder is looked at, and what was cut short starts again.
    func launch() {
        let all = roots()
        // 2.14: what was ready and waits stays for `fetch`, which checks it again; a hint of a plugin that is gone is gone with it
        let keep = Set((plugins.map { $0.store.list(rigVersion: $0.rigVersion) } ?? []).compactMap { x in
            store?.packWaiting(x.id).flatMap { RigPluginPack.waitingWork($0.dir, in: all)?.path }
        })
        queue.async { all.forEach { RigPluginPack.leftovers($0, keep: keep) } }
        examine {
            guard let store = self.store, let p = self.plugins else { return }
            for x in store.list(rigVersion: p.rigVersion) where x.manifest.pack != nil && store.packBusy(x.id) {
                NSLog("rig plugins: %@: its sounds were cut short, once more", x.id)
                self.get(x.id, auto: true) { _ in }
            }
        }
    }

    /// Look at the folder of every plugin that brings sounds (or of `only`), off the main thread, then `done` on it.
    func examine(only: String? = nil, _ done: @escaping () -> Void = {}) {
        guard let store, let p = plugins else { return done() }
        let todo = store.list(rigVersion: p.rigVersion).compactMap { x -> (String, RigPluginPackSpec, URL, RigPluginPackRecord?)? in
            guard let s = x.manifest.pack, only == nil || only == x.id else { return nil }
            return (x.id, s, place(s.name), store.packRecord(x.id))
        }
        guard !todo.isEmpty else { return done() }
        queue.async { [weak self] in
            let out = todo.map { id, s, dir, r in (id, s, dir, r, RigPluginPack.look(dir, spec: s, record: r)) }
            DispatchQueue.main.async {
                guard let self, let store = self.store else { return }
                for (id, s, dir, had, l) in out {
                    self.found[id] = (s.files, l.found, dir)
                    if let r = l.record, r != had { store.setPackRecord(id, r) }
                    if had != nil, l.found == .none, FileManager.default.fileExists(atPath: self.home().path) {
                        // the user deleted it: that stands until they ask for it again
                        store.setPackRecord(id, nil)
                        store.setPackWanted(id, false)
                    }
                    self.tell(id)
                }
                self.plugins?.changed()
                done()
            }
        }
    }

    func state(_ id: String, _ spec: RigPluginPackSpec) -> State {
        if let j = jobs[id], !j.auto { return .getting }
        guard let f = found[id], f.files == spec.files else { return .checking }
        if held[id]?.spec == spec { return .waiting } // not a newer version's, which waits with its plugin
        switch f.found {
        case .none: return .missing
        case .current: return .ready
        case .older: return .old
        case .changed: return .changed
        }
    }

    /// Settings' list: the pack of `p`, or nil.
    func info(_ p: RigInstalledPlugin) -> [String: Any]? {
        guard let s = p.manifest.pack else { return nil }
        let j = jobs[p.id]
        return ["name": s.name, "version": s.version, "size": s.size ?? Int(s.bytes), "bytes": NSNumber(value: s.bytes),
                "state": state(p.id, s).rawValue, "wanted": store?.packWanted(p.id) ?? NSNull(),
                "can": p.signed && s.downloads || beside(p, s) != nil,
                "got": NSNumber(value: j.map { $0.base + $0.got } ?? 0),
                "total": NSNumber(value: j.map { $0.download?.asking == true ? 0 : $0.base + $0.total } ?? 0), "why": failed[p.id] ?? NSNull()]
    }

    /// The folder of sounds beside the one the plugin was added from.
    private func beside(_ p: RigInstalledPlugin, _ s: RigPluginPackSpec, source: URL? = nil) -> URL? {
        guard let from = source ?? store?.source(p.id) else { return nil }
        let d = from.deletingLastPathComponent().appendingPathComponent(s.name, isDirectory: true)
        guard !roots().contains(where: { $0.standardizedFileURL == d.deletingLastPathComponent().standardizedFileURL }),
              FileManager.default.fileExists(atPath: d.appendingPathComponent("manifest.json").path) else { return nil }
        return d
    }

    // MARK: getting them

    /// Make the installed version's sounds what is in My Samples. `replace`: the user said so about a folder that isn't
    /// Rig's (it goes to the Trash). `auto`: quietly, into place at a quiet moment. `done`: nil, or why not.
    func get(_ id: String, auto: Bool = false, replace: Bool = false, base: Int64 = 0, _ done: @escaping (String?) -> Void) {
        guard let p = installed(id), let s = p.manifest.pack else { return done("it brings no sounds") }
        if let j = jobs[id] {
            j.done.append(done)
            if j.auto, !auto, j.spec == s { // on its way already, now for the user: with a bar, and into place at once
                j.auto = false
                store?.setPackBusy(id, true)
                store?.setPackWanted(id, true)
                push(j)
                plugins?.changed()
            }
            return
        }
        if !auto, held[id]?.spec == s { // here already, waiting for a quiet moment: the user is asking for it now
            store?.setPackWanted(id, true)
            return putHeld(id) { done(nil) }
        }
        prepare(id, s, signed: p.signed, beside: beside(p, s), auto: auto, replace: replace, base: base, done)
    }

    /// The plugin's own button (soundPack.get), as "Get its sounds" on its page: the same download, one at a time. `answer`:
    /// the state after it; a folder the user changed stays as it is, and so does one that is up to date.
    func ask(_ id: String, _ answer: @escaping (String) -> Void) {
        examine(only: id) { [weak self] in
            guard let self, let m = self.installed(id)?.manifest, let s = m.pack else { return answer("missing") }
            let was = self.state(id, s)
            if [.missing, .old, .waiting].contains(was) {
                NSLog("rig plugins: %@ asks for its sounds, on the user's press", id)
                self.get(id) { _ in }
                self.tell(id)
            }
            answer(was == .waiting ? State.getting.rawValue : self.brief(id, m)?["state"] as? String ?? "missing")
        }
    }

    /// The user updated the plugin: its sounds follow, if they were wanted before (or an earlier version of them is here).
    /// Before the first Allow, and for sounds nobody was asked about, the sheet comes first.
    func follow(_ id: String) {
        if let h = held[id], h.spec == installed(id)?.manifest.pack { return putHeld(id) } // ready already, with its update
        guard let store, store.approved(id) != nil, let s = installed(id)?.manifest.pack else { return }
        let st = state(id, s), wanted = store.packWanted(id)
        guard st == .old && wanted != false || st == .missing && wanted == true else { return }
        get(id, base: plugins?.catalog?.takeDownloaded(id) ?? 0) { _ in }
    }

    /// RigPluginCatalogHost, an update that waits for a quiet moment: the new version's sounds, if they aren't here.
    /// `done` on the main thread, whatever came of it.
    func prepare(_ staged: RigPluginStore.Staged, base: Int64 = 0, _ done: @escaping () -> Void) {
        let id = staged.manifest.id
        guard let s = staged.manifest.pack, let p = installed(id), jobs[id] == nil, held[id]?.spec != s,
              declined[id] != s.files else { return done() }
        drop(id)
        prepare(id, s, signed: staged.keyId != nil, beside: beside(p, s, source: staged.keyId == nil ? staged.source : nil),
                auto: true, replace: false, base: base) { _ in done() }
    }

    private func prepare(_ id: String, _ s: RigPluginPackSpec, signed: Bool, beside: URL?, auto: Bool, replace: Bool,
                         base: Int64, _ done: @escaping (String?) -> Void) {
        guard let store else { return done("closing") }
        let j = Job(id, s, auto: auto, base: base)
        j.done = [done]
        jobs[id] = j
        failed.removeValue(forKey: id)
        if !auto { declined.removeValue(forKey: id) }
        let to = place(s.name), record = store.packRecord(id), home = home()
        if !auto { push(j) } // by itself: once it is known that they come
        plugins?.changed()
        queue.async { [weak self] in
            let l = RigPluginPack.look(to, spec: s, record: record)
            DispatchQueue.main.async {
                guard let self, self.jobs[id] === j else { return }
                if j.cancelled { return self.end(j, "cancelled") }
                if self.installed(id)?.manifest.pack == s { self.found[id] = (s.files, l.found, to) }
                let auto = j.auto, wanted = store.packWanted(id) // the user may have asked since
                switch l.found {
                case .current:
                    if let r = l.record { store.setPackRecord(id, r) }
                    store.setPackWanted(id, true)
                    return self.end(j, nil)
                case .changed where !replace:
                    return self.end(j, "the folder “\(s.name)” in My Samples isn’t as it came, so it was left alone", quiet: true)
                case .none where auto && wanted != true, .older where auto && wanted == false:
                    return self.end(j, "not asked for", quiet: true)
                default: break
                }
                store.setPackBusy(id, !auto || store.packBusy(id))
                if !auto || wanted == nil { store.setPackWanted(id, true) }
                self.fetch(j, signed: signed, beside: beside, home: home, to: to, older: l.found != .none, replace: replace)
            }
        }
    }

    private func fetch(_ j: Job, signed: Bool, beside: URL?, home: URL, to: URL, older: Bool, replace: Bool) {
        let s = j.spec, roots = self.roots(), kept = store?.packWaiting(j.id)
        store?.setPackWaiting(j.id, nil)
        queue.async { [weak self] in
            if let kept { // 2.14: made ready in an earlier run
                if let c = RigPluginPack.reopen(kept.dir, spec: s, in: roots) {
                    NSLog("rig plugins: %@: its sounds, %@ %@, are here already", j.id, s.name, s.version)
                    self?.ready(j, .success((kept.dir, c)), work: kept.dir.deletingLastPathComponent(), to: to, replace: replace)
                    return
                }
                RigPluginPack.waitingWork(kept.dir, in: roots).map(Self.sweep)
            }
            guard let work = RigPluginPack.makeWork(home) else {
                return DispatchQueue.main.async { self?.end(j, "My Samples can’t be written to") }
            }
            let free = { () -> Int64? in
                let fd = Darwin.open(home.path, O_RDONLY | O_DIRECTORY | O_CLOEXEC)
                guard fd >= 0 else { return nil }
                defer { Darwin.close(fd) }
                return RigImportFS.freeBytes(fd)
            }()
            if let why = RigPluginPack.room(s.bytes + Int64(s.size ?? 0), free: free) {
                return self?.fail(j, work, why.message) ?? ()
            }
            if let beside, let r = RigPluginPack.copy(beside, spec: s, work: work) {
                return self?.ready(j, r, work: work, to: to, replace: replace) ?? ()
            }
            DispatchQueue.main.async {
                guard let self, self.jobs[j.id] === j else { return Self.sweep(work) }
                guard signed, let url = s.url, let size = s.size, let c = self.plugins?.catalog, c.networkAllowed else {
                    return self.fail(j, work, beside == nil ? "they aren’t beside the plugin’s folder"
                        : "the folder “\(s.name)” beside the plugin isn’t the one this version names")
                }
                NSLog("rig plugins: %@: downloading its sounds, %@ %@", j.id, s.name, s.version)
                // 2.14.1: from the folder that is in My Samples now (only read), what is the same in both
                let dl = RigPluginDownload(base: c.downloadBase, size: size, sha256: s.sha256 ?? "", userAgent: c.userAgent,
                                           resource: 6 * 3600, retries: 4, source: older ? RigDeltaSource(dir: to) : nil)
                j.download = dl
                self.push(j)
                let zip = work.appendingPathComponent("sounds.zip")
                dl.fetch(url, to: zip, progress: { [weak self] got, total in
                    j.got = got
                    j.total = total
                    self?.push(j)
                }, done: { [weak self] why in
                    guard let self else { return Self.sweep(work) }
                    if j.cancelled { return self.fail(j, work, "cancelled") }
                    if let why { return self.fail(j, work, Self.words(why)) }
                    j.step = .checking
                    self.push(j)
                    self.queue.async { self.ready(j, RigPluginPack.unpack(zip, spec: s, work: work), work: work, to: to, replace: replace) }
                })
            }
        }
    }

    /// A download's error, for people.
    static func words(_ why: String) -> String {
        if why.hasPrefix("HTTP 404") { return "they aren’t at the address the plugin names (404)" }
        if why.hasPrefix("HTTP") { return "the server answered \(why)" }
        var w = why
        while w.hasSuffix(".") { w.removeLast() }
        return w.prefix(1).lowercased() + w.dropFirst()
    }

    /// On `queue`: the finished folder, checked as My Samples will read it.
    private func ready(_ j: Job, _ r: Result<(URL, RigPluginPack.Contents), RigPluginFilesError>, work: URL, to: URL,
                       replace: Bool) {
        switch r {
        case .failure(let e): return fail(j, work, e.message)
        case .success(let (dir, contents)):
            if let why = Self.readable(dir, among: roots(), place: to) { return fail(j, work, why) }
            let h = Held(spec: j.spec, dir: dir, work: work, contents: contents, to: to)
            DispatchQueue.main.async { [self] in
                guard jobs[j.id] === j, !j.cancelled else { return fail(j, work, "cancelled") }
                if j.auto {
                    held[j.id] = h
                    store?.setPackWaiting(j.id, (h.spec.files, h.dir)) // it is there after a restart too
                    plugins?.catalog?.packReady()
                    return end(j, nil)
                }
                j.step = .installing
                push(j)
                put(j.id, h, replace: replace) { [weak self] why in self?.end(j, why) }
            }
        }
    }

    private static func sweep(_ work: URL) { DispatchQueue.global(qos: .utility).async { try? FileManager.default.removeItem(at: work) } }

    private func fail(_ j: Job, _ work: URL, _ why: String) {
        Self.sweep(work)
        DispatchQueue.main.async { [self] in end(j, j.cancelled ? "cancelled" : why) }
    }

    /// `quiet`: it isn't a failure to show again.
    private func end(_ j: Job, _ why: String?, quiet: Bool = false) {
        guard jobs[j.id] === j else { return }
        jobs.removeValue(forKey: j.id)
        store?.setPackBusy(j.id, false)
        if let why, why != "cancelled", !quiet {
            failed[j.id] = why
            NSLog("rig plugins: %@: its sounds: %@", j.id, why)
        }
        if j.cancelled { if j.auto { declined[j.id] = j.spec.files } else { store?.setPackWanted(j.id, false) } }
        plugins?.setWork(j.id, nil)
        j.done.forEach { $0(why) }
        examine(only: j.id)
    }

    // MARK: into place

    /// Is something ready for a quiet moment?
    var waiting: Bool { !held.isEmpty }
    /// The new version of `id` waits for its sounds.
    func preparing(_ id: String) -> Bool { jobs[id]?.auto == true }

    /// At a quiet moment, after the plugin (if that was updated too).
    func putHeld(_ id: String, _ done: @escaping () -> Void = {}) {
        guard let h = held.removeValue(forKey: id) else { return done() }
        store?.setPackWaiting(id, nil)
        guard installed(id)?.manifest.pack == h.spec else { // the plugin's update didn't happen
            Self.sweep(h.work)
            return done()
        }
        put(id, h, replace: false) { [weak self] why in
            if let why {
                self?.failed[id] = why
                NSLog("rig plugins: %@: its sounds: %@", id, why)
            } else { NSLog("rig plugins: %@: its sounds are %@ now", id, h.spec.version) }
            self?.examine(only: id, done)
        }
    }

    private func put(_ id: String, _ h: Held, replace: Bool, _ done: @escaping (String?) -> Void) {
        let record = store?.packRecord(id), trash = trash
        queue.async { [weak self] in
            let end = { (why: String?, r: RigPluginPackRecord?) in
                Self.sweep(h.work)
                DispatchQueue.main.async {
                    guard let self else { return }
                    if let r {
                        self.store?.setPackRecord(id, r)
                        self.found[id] = (h.spec.files, .current, h.to)
                        self.rescan()
                    }
                    done(why)
                }
            }
            // looked at again: it may have changed since
            if RigPluginPack.look(h.to, spec: h.spec, record: record).found == .changed {
                guard replace else { return end("the folder “\(h.spec.name)” in My Samples was changed, so it was left alone", nil) }
                if let why = trash(h.to) { return end("the old folder could not go to the Trash: \(why)", nil) }
            }
            if let e = RigPluginPack.place(h.dir, to: h.to) { return end(e.message, nil) }
            end(nil, RigPluginPackRecord(name: h.spec.name, version: h.spec.version, digest: h.contents.digest,
                                         dir: h.to.path, files: h.contents.files))
        }
    }

    /// My Samples read again, by the page, as its Rescan does: the pickers, the engine and the running song follow.
    private func rescan() {
        plugins?.host?.webView.evaluateJavaScript(RigSamples.lateRescanJS, completionHandler: nil)
    }

    /// What was made ready for `id` goes (`unless` it is this very one).
    func drop(_ id: String, unless s: RigPluginPackSpec? = nil) {
        guard let h = held[id], s == nil || h.spec != s else { return }
        held.removeValue(forKey: id)
        store?.setPackWaiting(id, nil)
        Self.sweep(h.work)
    }

    func cancel(_ id: String) {
        guard let j = jobs[id] else { return }
        j.cancelled = true
        j.download?.cancel()
    }

    /// The plugin goes (`alsoSounds`: its folder too, to the Trash). `done`: nil, or why the folder stayed.
    func removing(_ id: String, alsoSounds: Bool, _ done: @escaping (String?) -> Void) {
        let r = store?.packRecord(id), trash = trash
        cancel(id)
        drop(id)
        for k in [id] { found.removeValue(forKey: k); failed.removeValue(forKey: k); told.removeValue(forKey: k) }
        guard alsoSounds, let r else { return done(nil) }
        queue.async { [weak self] in
            let why = RigPluginPack.untouched(r) ? trash(URL(fileURLWithPath: r.dir)) : "the folder was changed"
            DispatchQueue.main.async {
                if why == nil { self?.rescan() }
                done(why)
            }
        }
    }

    // MARK: after a catalogue was read (RigPluginCatalogHost)

    /// Sounds the user has said yes to that are older than their plugin, or didn't come the last time.
    func plan() {
        guard let store, let p = plugins else { return }
        examine { [weak self] in
            guard let self else { return }
            for x in store.list(rigVersion: p.rigVersion) {
                guard let s = x.manifest.pack, self.jobs[x.id] == nil, self.held[x.id] == nil, self.declined[x.id] != s.files,
                      p.catalog?.autoUpdate(x) == true, x.signed, s.downloads, store.packWanted(x.id) != false else { continue }
                let st = self.state(x.id, s)
                if st == .old || (st == .missing && store.packWanted(x.id) == true) { self.get(x.id, auto: true) { _ in } }
            }
        }
    }

    // MARK: is it a good neighbour

    /// The finished folder as My Samples would read it: nil, or why it can't go in. An instrument another of the user's
    /// folders already has under the same id must be the same recordings, or one of the two would silently win.
    private static func readable(_ dir: URL, among roots: [URL], place: URL) -> String? {
        func scan(_ roots: [String]) -> [String: Any]? {
            let j = String(decoding: (try? JSONSerialization.data(withJSONObject: roots)) ?? Data("[]".utf8), as: UTF8.self)
            guard let raw = rig_hostkit_user_samples_manifest_json(j) else { return nil }
            defer { rig_hostkit_free(raw) }
            return (try? JSONSerialization.jsonObject(with: Data(bytes: raw, count: strlen(raw)))) as? [String: Any]
        }
        guard let mine = scan([dir.deletingLastPathComponent().path]),
              let instruments = mine["instruments"] as? [[String: Any]], !instruments.isEmpty,
              (mine["errors"] as? [Any])?.isEmpty != false else { return "My Samples can’t read what it holds" }
        let others = (scan(roots.map(\.path))?["instruments"] as? [[String: Any]] ?? [])
            .filter { $0["pack"] as? String != place.lastPathComponent }
        let theirs = Dictionary(others.compactMap { i in (i["id"] as? String).map { ($0, i) } }, uniquingKeysWith: { a, _ in a })
        var clash: [String: Int] = [:]
        for i in instruments {
            guard let id = i["id"] as? String, let t = theirs[id], prints(i) != prints(t) else { continue }
            clash[t["pack"] as? String ?? "?", default: 0] += 1
        }
        guard let (pack, n) = clash.max(by: { $0.value < $1.value }) else { return nil }
        return "your folder “\(RigPluginText.display(pack, max: 64))” has \(n) other sound\(n == 1 ? "" : "s") under the same "
            + "name\(n == 1 ? "" : "s"). Take it out of My Samples first"
    }

    /// The recordings of an instrument as the scanner lists it, by their hashes.
    private static func prints(_ i: [String: Any]) -> Set<String> {
        var out = Set<String>()
        for l in i["layers"] as? [[String: Any]] ?? [] {
            var urls = (l["files"] as? [String: String]).map { Array($0.values) } ?? []
            if urls.isEmpty, let d = l["dir"] as? String {
                urls = ((try? FileManager.default.contentsOfDirectory(atPath: d)) ?? []).filter { !$0.hasPrefix(".") }.map { d + "/" + $0 }
            }
            for u in urls { if let h = try? RigUpdateSums.sha256(of: URL(fileURLWithPath: u)) { out.insert(h) } }
        }
        return out
    }

    // MARK: Settings and the plugin

    /// The bar in Settings, one for the plugin's own download and this.
    private func push(_ j: Job) {
        let asking = j.download?.asking == true // how much has to come isn't known yet
        plugins?.setWork(j.id, RigPluginWork(step: j.step, got: j.base + j.got, total: asking ? 0 : j.base + j.total, sounds: j.total, auto: j.auto))
    }

    /// 2.14: the size of the sounds that would come after the catalogue's `e`; nil: none.
    func toCome(_ e: RigPluginCatalogEntry, auto: Bool = false) -> Int? {
        RigPluginAutoUpdate.soundsToCome(e.pack, wanted: store?.packWanted(e.id), have: store?.packRecord(e.id),
                                         found: found[e.id]?.found, held: held[e.id]?.spec.version, auto: auto)
    }

    /// 2.14.1: may the sounds that come after `e` be less than `toCome` says: an earlier version of them is here.
    func canBeLess(_ e: RigPluginCatalogEntry) -> Bool {
        found[e.id]?.found == .older && toCome(e).map(RigPluginDownload.canBeLess) == true
    }

    /// api.md `soundPack`: what a plugin hears of its own sounds. nil: it brings none.
    func brief(_ id: String, _ m: RigPluginManifest) -> [String: Any]? {
        guard let s = m.pack else { return nil }
        let st = state(id, s)
        let known: State = st == .checking ? (store?.packRecord(id) == nil ? .missing : .ready) : st == .waiting ? .old : st
        return ["state": known.rawValue, "version": s.version]
    }

    /// The same for `welcome`, at the start of a run.
    func greeting(_ id: String, _ m: RigPluginManifest) -> [String: Any]? {
        let b = brief(id, m)
        told[id] = b?["state"] as? String
        return b
    }

    private func tell(_ id: String) {
        guard let r = plugins?.runners[id], let b = brief(id, r.plugin.manifest), let st = b["state"] as? String,
              told[id] != st, let ev = r.session?.packEvent(b) else { return }
        told[id] = st
        r.deliver(ev)
    }

    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        let id = body["id"] as? String ?? ""
        switch m {
        case "pluginPackGet", "pluginPackReplace":
            guard installed(id)?.manifest.pack != nil else { return reply(["ok": false, "error": "it brings no sounds"], nil) }
            get(id, replace: m == "pluginPackReplace") { _ in }
            tell(id)
            reply(["ok": true], nil)
        case "pluginDownloadCancel":
            cancel(id)
            plugins?.catalog?.cancelInstall(id)
            reply(["ok": true], nil)
        case "pluginPackInstruments":
            // what Remove asks about: the ids My Samples has from the folder (the page finds the songs that use them)
            guard let r = store?.packRecord(id) else { return reply(["ok": true, "ids": [String](), "known": false], nil) }
            let all = roots()
            queue.async {
                let j = String(decoding: (try? JSONSerialization.data(withJSONObject: all.map(\.path))) ?? Data("[]".utf8), as: UTF8.self)
                var ids: [String] = []
                if let raw = rig_hostkit_user_samples_manifest_json(j) {
                    let o = (try? JSONSerialization.jsonObject(with: Data(bytes: raw, count: strlen(raw)))) as? [String: Any]
                    rig_hostkit_free(raw)
                    ids = (o?["instruments"] as? [[String: Any]] ?? []).filter { $0["pack"] as? String == r.name }
                        .compactMap { $0["id"] as? String }
                }
                let ok = RigPluginPack.untouched(r)
                DispatchQueue.main.async { reply(["ok": true, "ids": ids, "known": ok, "name": r.name], nil) }
            }
        case "pluginInstrumentsChanged":
            for r in plugins?.runners.values ?? [:].values { if let ev = r.session?.instrumentsEvent() { r.deliver(ev) } }
            examine()
            reply(["ok": true], nil)
        default:
            reply(["error": "unknown method \(m)"], nil)
        }
    }
}
#endif
