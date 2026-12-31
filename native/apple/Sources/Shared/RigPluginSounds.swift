// SOUNDS (Rig 2.3, plugin API 1.2, the `sounds` permission, D71): a plugin's recordings, bundled or added by the user.
// macOS only. Made by RigHost.attachPlugins (it chains runEvent).
//
//   sounds.* ─▶ RigPluginSession (the grant, its buckets, RigPluginSoundPolicy, the 2 s rule for .import) ─▶ here:
//     .play .set .stop  ─▶ the file (its SHA-256 for a bundled one) ─▶ the core: `sound {action:'file', ref, path}` ─▶
//                          the main page: __rigShell.pluginSound(from, req) (plugin-actions.js createSoundHost: Rig's
//                          stop rules, as for notes) ─▶ the core plays `ref`. No page and no plugin sees a path.
//     .list .remove     ─▶ the manifest's sounds and the user's own (RigPluginSoundStore)
//     .import           ─▶ Rig's file picker ─▶ copied and checked, one after another
//   the page's events (sounds.ended / sounds.stopped) ─▶ rigShell `pluginSoundEvent` ─▶ the plugin
//   a run that ends (Stop, Pause all, disable, remove, update, revocation, a crash, quit) ─▶ the core itself is told to
//       forget the plugin's sounds, whatever the page is doing: they stop at once
//   Settings › Plugins › Sounds: rigShell `pluginSounds`, `pluginSoundsAdd`, `pluginSoundRemove`,
//     `pluginSoundsFolder` (SOUNDFOLDER, D117: a folder that is followed; watched only while the plugin runs)
//
// Files are read, hashed, copied and decoded on `work`, one job at a time, so a stop never overtakes its play.
#if os(macOS)
import AppKit
import Foundation
import UniformTypeIdentifiers
import WebKit

final class RigPluginSounds: NSObject, RigShellFeature {
    let methods: [String] = ["pluginSoundEvent", "pluginSounds", "pluginSoundsAdd", "pluginSoundRemove",
                             "pluginSoundsFolder"]
    weak var plugins: RigPlugins?
    /// plugin id → its run's session number and the ids it plays (as the page and the core last said).
    private(set) var playing: [String: (session: Int, ids: Set<String>)] = [:]
    /// The self-test: the files "picked" instead of the open panel (nil = cancelled).
    var pick: ((@escaping ([URL]?) -> Void) -> Void)?
    /// PLUGCARD (D81): what it plays changed (why: the page's reason, nil = the plugin's own call).
    var sounding: ((String, String?) -> Void)?
    private(set) var stats: [String: Int] = [:]
    private func bump(_ k: String) { stats[k, default: 0] += 1 }
    private let work = DispatchQueue(label: "rig.plugins.sounds", qos: .userInitiated)
    private var picking = false
    /// SOUNDFOLDER: the folder "picked" instead of the open panel (tests), and the watched folders of running plugins.
    var pickFolder: ((@escaping (URL?) -> Void) -> Void)?
    private var watched: [String: DispatchSourceFileSystemObject] = [:]
    private var soon: [String: DispatchWorkItem] = [:]
    private var panel: NSOpenPanel?
    /// The plugin whose own call put the panel up: it goes with that plugin's run.
    private var pickingFor: String?
    /// On `work`: bundled files whose SHA-256 matched, by path (and what they were then).
    private var verified: [String: String] = [:]

    init(plugins: RigPlugins) {
        self.plugins = plugins
        super.init()
        for m in RigPluginSoundPolicy.methods.sorted() {
            plugins.extraMethods[m] = { [weak self] r, method, args, done in
                guard let self else { return done(.failure(RigPluginCallError(code: "failed", message: "not ready"))) }
                self.call(r, method, args as? [String: Any] ?? [:], done)
            }
        }
        let events = plugins.runEvent
        plugins.runEvent = { [weak self] r, name in
            events?(r, name)
            if ["stopping", "stopped", "failed", "suspended", "restarting"].contains(name) { self?.end(r) }
            if name == "ready", r.plugin.manifest.permissions["sounds"] != nil { self?.follow(r.id) }
        }
    }

    private func store(_ id: String) -> RigPluginSoundStore? {
        guard let pl = plugins, RigPluginManifest.validId(id) else { return nil }
        return RigPluginSoundStore(pluginFolder: pl.store.root.appendingPathComponent(id, isDirectory: true))
    }

    static func ref(_ plugin: String, _ sound: String) -> String { "\(plugin)/\(sound)" }

    /// One message straight to the core (never through the page).
    private func core(_ m: [String: Any]) {
        var o = m
        o["v"] = 1
        o["op"] = "sound"
        guard let d = try? JSONSerialization.data(withJSONObject: o) else { return }
        plugins?.host?.post(d)
    }

    // MARK: the run

    private func end(_ r: RigPluginRunner) {
        if pickingFor == r.id { panel?.cancel(nil) }
        unwatch(r.id)
        guard playing.removeValue(forKey: r.id) != nil else { return }
        bump("ended")
        core(["action": "forget", "owner": r.id, "fade": 0])
        page(["plugin": r.id, "session": r.runSession], ["op": "end"]) { _ in }
    }

    /// PAUSEKEY (D116): the Mac's pause key: `id`'s sounds fade away, and it hears sounds.stopped {reason: fade} from the page.
    /// `done`: whether the page took it. False: it plays none.
    func fade(_ id: String, secs: Double, _ done: @escaping (Bool) -> Void) -> Bool {
        guard let p = playing[id], !p.ids.isEmpty else { return false }
        page(["plugin": id, "session": p.session], ["op": "fade", "secs": secs]) { done($0?["ok"] as? Bool == true) }
        return true
    }

    /// The main page reloaded (RigHost.pageDidCommit): the core stopped every sound (`play panic`), each plugin is told.
    func pageReloaded() {
        for (id, p) in playing {
            guard !p.ids.isEmpty, let r = plugins?.runner(id), r.runSession == p.session else { continue }
            deliver(r, "sounds.stopped", ["reason": "page"])
            playing[id]?.ids = []
            sounding?(id, "page")
        }
    }

    private func deliver(_ r: RigPluginRunner, _ name: String, _ data: [String: Any]) {
        guard r.state == .running, let ev = r.session?.soundEvent(name, data) else { return }
        r.deliver(ev)
    }

    // MARK: the plugin's calls (the session has checked them)

    private typealias Done = (Result<Any, RigPluginCallError>) -> Void

    private func call(_ r: RigPluginRunner, _ method: String, _ a: [String: Any], _ done: @escaping Done) {
        func fail(_ code: String, _ why: String) {
            bump("refused.\(code)")
            done(.failure(RigPluginCallError(code: code, message: "\(method): \(why)")))
        }
        guard r.state == .running else { return fail("stopped", "the plugin is not running") }
        guard let store = store(r.id) else { return fail("failed", "not ready") }
        bump(method)
        let p = r.plugin, session = r.runSession, id = a["id"] as? String ?? ""
        switch method {
        case "sounds.list":
            work.async { [weak self] in
                let mine = store.list()
                let there = Set(mine.filter(store.isThere).map(\.id))
                let gone = Set(p.manifest.sounds.filter { !Self.exists(p, $0) }.map(\.id))
                DispatchQueue.main.async {
                    guard let self else { return }
                    var v = Self.listAnswer(p, mine, there: there, gone: gone, playing: self.playing[r.id]?.ids ?? [])
                    // SURROUND (D75): as play.start's caps, for a plugin that only plays sounds
                    if RigPluginSurroundPolicy.minor(p.manifest) >= 4, let m = self.plugins?.surroundMode {
                        v["surround"] = ["mode": m]
                    }
                    done(.success(v))
                }
            }
        case "sounds.play":
            work.async { [weak self] in
                guard let self else { return }
                let f = self.resolve(p, store, id)
                DispatchQueue.main.async {
                    guard r.state == .running, r.runSession == session else { return fail("stopped", "it is stopping") }
                    switch f {
                    case .failure(let e): fail(e.code, e.message)
                    case .success(let s): self.play(r, id, s, a, fail, done)
                    }
                }
            }
        case "sounds.set", "sounds.stop":
            work.async { [weak self] in // behind a play still being checked
                DispatchQueue.main.async {
                    guard let self else { return }
                    guard r.state == .running, r.runSession == session else { return fail("stopped", "it is stopping") }
                    self.change(r, method, id, a, fail, done)
                }
            }
        case "sounds.remove":
            if p.manifest.sounds.contains(where: { $0.id == id }) {
                return fail("refused", "it came with the plugin")
            }
            remove(r.id, id) { $0 ? done(.success(NSNull())) : fail("invalid", "no sound \(id)") }
        case "sounds.import":
            if picking { return fail("busy", "a file picker is open") }
            pickingFor = r.id
            add(r.id) { [weak self] res in
                guard let self, let pl = self.plugins else { return }
                // the user chose these files, so Rig says itself which it couldn't take
                for f in (res["failed"] as? [[String: String]] ?? []).prefix(3) {
                    if let run = pl.runner(r.id) {
                        pl.notify(run, "“\(f["name"] ?? "")” was not added: \(f["why"] ?? "")")
                    }
                }
            }
            done(.success(NSNull()))
        default:
            fail("unknown-method", "no such method")
        }
    }

    private struct Playable {
        let path: String
        let info: RigSoundInfo
        let loop: Bool
        let gain: Double
    }

    private static func exists(_ p: RigInstalledPlugin, _ s: RigPluginSoundSpec) -> Bool {
        FileManager.default.isReadableFile(atPath: p.dir.appendingPathComponent(s.file).path)
    }

    /// On `work`. A bundled file is what was installed (its hash), checked again whenever it changed on disk.
    private func resolve(_ p: RigInstalledPlugin, _ store: RigPluginSoundStore,
                         _ id: String) -> Result<Playable, RigPluginCallError> {
        func no(_ code: String, _ why: String) -> Result<Playable, RigPluginCallError> {
            .failure(RigPluginCallError(code: code, message: why))
        }
        if let s = p.manifest.sounds.first(where: { $0.id == id }) {
            let url = p.dir.appendingPathComponent(s.file)
            guard let info = p.sounds[id], let sha = p.files[s.file] else { return no("failed", "\(id) can’t be read") }
            var st = stat()
            guard lstat(url.path, &st) == 0 else { return no("failed", "the file of \(id) is gone") }
            let mark = "\(st.st_ino) \(st.st_size) \(st.st_mtimespec.tv_sec).\(st.st_mtimespec.tv_nsec) \(sha)"
            if verified[url.path] != mark {
                guard RigPluginFiles.readVerified(p.dir, s.file, sha: sha,
                                                  max: RigPluginSoundPolicy.packageFileMax) != nil else {
                    return no("failed", "the file of \(id) changed since it was installed")
                }
                if verified.count > 256 { verified.removeAll() }
                verified[url.path] = mark
            }
            return .success(Playable(path: url.path, info: info, loop: s.loop, gain: s.gain))
        }
        guard let u = store.list().first(where: { $0.id == id }) else { return no("invalid", "no sound \(id)") }
        guard store.isThere(u) else { return no("failed", "the file of \(id) is gone") }
        return .success(Playable(path: store.url(u).path, info: u.info, loop: u.loop, gain: 1))
    }

    private func from(_ r: RigPluginRunner) -> [String: Any] {
        ["plugin": r.id, "session": r.runSession, "under": plugins?.store.playUnder(r.id) ?? false]
    }

    private func play(_ r: RigPluginRunner, _ id: String, _ s: Playable, _ a: [String: Any],
                      _ fail: @escaping (String, String) -> Void, _ done: @escaping Done) {
        func num(_ k: String) -> Double? { RigPluginPlayPolicy.number(a[k]) }
        let loop = a["loop"] as? Bool ?? s.loop
        let offset = num("offset") ?? 0
        guard offset < s.info.seconds else { return fail("invalid", "offset is past the end of \(id)") }
        let ref = Self.ref(r.id, id)
        core(["action": "file", "owner": r.id, "ref": ref, "path": s.path, "frames": NSNumber(value: s.info.frames)])
        let session = r.runSession
        if playing[r.id]?.session != session { playing[r.id] = (session, []) }
        playing[r.id]?.ids.insert(id)
        var req: [String: Any] = ["op": "play", "id": id, "ref": ref, "loop": loop, "gain": (num("gain") ?? 1) * s.gain,
                                  "room": num("room") ?? 0, "fade": num("fade") ?? (loop ? 2 : 0), "offset": offset]
        for k in ["pos", "secs"] { if let v = a[k] { req[k] = v } } // SURROUND (D75)
        page(from(r), req) {
            [weak self] v in
            guard let v, (v["ok"] as? Bool) == true else {
                if v?["was"] as? Bool != true { self?.playing[r.id]?.ids.remove(id) }
                self?.sounding?(r.id, nil)
                return fail(RigPluginError.code(v?["error"] as? String), v?["message"] as? String ?? "it can’t be played")
            }
            self?.sounding?(r.id, nil)
            done(.success(["duration": s.info.seconds, "loop": loop] as [String: Any]))
        }
    }

    private func change(_ r: RigPluginRunner, _ method: String, _ id: String, _ a: [String: Any],
                        _ fail: @escaping (String, String) -> Void, _ done: @escaping Done) {
        var req: [String: Any] = ["op": method == "sounds.set" ? "set" : "stop"]
        if !id.isEmpty { req["id"] = id }
        let trim = r.plugin.manifest.sounds.first { $0.id == id }?.gain ?? 1
        if let g = RigPluginPlayPolicy.number(a["gain"]) { req["gain"] = g * trim }
        if let x = RigPluginPlayPolicy.number(a["room"]) { req["room"] = x }
        if method == "sounds.set" { for k in ["pos", "secs"] { if let v = a[k] { req[k] = v } } } // SURROUND (D75)
        req["fade"] = RigPluginPlayPolicy.number(a["fade"]) ?? (method == "sounds.set" ? 0.2 : 2)
        if method == "sounds.stop" {
            if id.isEmpty { playing[r.id]?.ids = [] } else { playing[r.id]?.ids.remove(id) }
            sounding?(r.id, nil)
        }
        page(from(r), req) { v in
            guard let v, (v["ok"] as? Bool) == true else {
                return fail(RigPluginError.code(v?["error"] as? String), v?["message"] as? String ?? "it failed")
            }
            done(.success(method == "sounds.stop" ? NSNull()
                : ["playing": (v["value"] as? [String: Any])?["playing"] as? Bool ?? false]))
        }
    }

    static func listAnswer(_ p: RigInstalledPlugin, _ mine: [RigUserSound], there: Set<String>, gone: Set<String>,
                           playing: Set<String>, credits: Bool = false) -> [String: Any] {
        var out: [[String: Any]] = p.manifest.sounds.map { s in
            var e: [String: Any] = ["id": s.id, "label": s.label, "user": false, "loop": s.loop,
                                    "duration": p.sounds[s.id]?.seconds ?? 0,
                                    "bytes": NSNumber(value: p.sounds[s.id]?.bytes ?? 0),
                                    "playing": playing.contains(s.id)]
            if gone.contains(s.id) { e["missing"] = true }
            if credits, !s.credit.isEmpty { e["credit"] = s.credit }
            return e
        }
        out += mine.map { u in
            var e: [String: Any] = ["id": u.id, "label": u.label, "user": true, "loop": u.loop,
                                    "duration": u.info.seconds, "bytes": NSNumber(value: u.info.bytes),
                                    "playing": playing.contains(u.id)]
            if !there.contains(u.id) { e["missing"] = true }
            return e
        }
        return ["sounds": out, "used": NSNumber(value: RigPluginSoundStore.used(mine)),
                "quota": NSNumber(value: RigPluginSoundPolicy.userQuota), "maxPlaying": RigPluginSoundPolicy.playingMax]
    }

    private func page(_ from: [String: Any], _ req: [String: Any], _ done: @escaping ([String: Any]?) -> Void) {
        guard let wv = plugins?.host?.webView else { return done(nil) }
        var answered = false
        let once = { (v: [String: Any]?) in
            guard !answered else { return }
            answered = true
            done(v)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + (plugins?.limits.actTimeout ?? 10)) { once(nil) }
        wv.callAsyncJavaScript(
            "const s = window.__rigShell; if (!s || typeof s.pluginSound !== 'function') return null; "
                + "return await s.pluginSound(from, req);",
            arguments: ["from": from, "req": req], in: nil, in: .page) { res in
            if case .success(let v) = res { once(v as? [String: Any]) } else { once(nil) }
        }
    }

    /// RigPluginPlay's "Keep playing quietly while I play" changed: the same choice holds for sounds.
    func underChanged(_ id: String, _ on: Bool) {
        guard let p = playing[id] else { return }
        page(["plugin": id, "session": p.session, "under": on], ["op": "config", "under": on]) { _ in }
    }

    // MARK: the user's own sounds

    /// The picker, then each file copied and checked. `done`: {ok, cancelled} or {ok, added: [id], failed: [{name, why}]}.
    private func add(_ id: String, _ done: @escaping ([String: Any]) -> Void) {
        guard !picking else {
            pickingFor = nil
            return done(["ok": false, "error": "a file picker is open"])
        }
        picking = true
        let picked: ([URL]?) -> Void = { [weak self] urls in
            guard let self else { return }
            self.panel = nil
            self.pickingFor = nil
            guard let urls, !urls.isEmpty, let store = self.store(id) else {
                self.picking = false
                return done(["ok": false, "cancelled": true])
            }
            self.work.async {
                var added: [String] = [], failed: [[String: String]] = []
                for u in urls {
                    switch store.add(u) {
                    case .success(let s): added.append(s.id)
                    case .failure(let e):
                        failed.append(["name": RigPluginText.display(u.lastPathComponent, max: 64), "why": e.message])
                    }
                }
                DispatchQueue.main.async {
                    self.picking = false
                    if !added.isEmpty { self.changed(id) }
                    done(["ok": true, "added": added, "failed": failed])
                }
            }
        }
        if let pick { return pick(picked) }
        let p = NSOpenPanel()
        p.canChooseDirectories = false
        p.canChooseFiles = true
        p.allowsMultipleSelection = true
        p.allowedContentTypes = [.audio]
        p.prompt = "Add"
        p.message = "Choose sounds for this plugin: WAV, AIFF, FLAC, M4A, MP3 or CAF, up to 15 minutes each. "
            + "Worship Rig keeps its own copies."
        panel = p
        p.begin { resp in picked(resp == .OK ? p.urls : nil) }
    }

    // MARK: SOUNDFOLDER (D117)

    /// The folder's sounds as they are now; while the plugin runs, again whenever something in the folder changes (one
    /// file event of the system's, no timer). `done`: is the folder there?
    private func follow(_ id: String, _ done: ((Bool) -> Void)? = nil) {
        soon.removeValue(forKey: id)?.cancel()
        guard let store = store(id) else { done?(false); return }
        work.async { [weak self] in
            let at = store.folder()?.url()
            let f = store.follow()
            DispatchQueue.main.async {
                guard let self else { return }
                f.removed.forEach { self.gone(id, $0) }
                if !f.added.isEmpty || !f.removed.isEmpty { self.changed(id) }
                if let at, let r = self.plugins?.runner(id), RigPlugins.live(r.state) { self.watch(id, at) }
                if f.later { self.look(id) }
                done?(f.there)
            }
        }
    }
    private func look(_ id: String) {
        soon[id]?.cancel()
        let w = DispatchWorkItem { [weak self] in self?.follow(id) }
        soon[id] = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 3, execute: w)
    }
    private func watch(_ id: String, _ at: URL) {
        guard watched[id] == nil else { return }
        let fd = open(at.path, O_EVTONLY)
        guard fd >= 0 else { return }
        let s = DispatchSource.makeFileSystemObjectSource(fileDescriptor: fd, eventMask: [.write, .delete, .rename],
                                                          queue: .main)
        s.setEventHandler { [weak self, weak s] in
            if s?.data.isDisjoint(with: [.delete, .rename]) == false { self?.unwatch(id) }
            self?.look(id)
        }
        s.setCancelHandler { close(fd) }
        watched[id] = s
        s.resume()
    }
    private func unwatch(_ id: String) {
        watched.removeValue(forKey: id)?.cancel()
        soon.removeValue(forKey: id)?.cancel()
    }

    private func chooseFolder(_ id: String, _ done: @escaping ([String: Any]) -> Void) {
        guard !picking else { return done(["ok": false, "error": "a file picker is open"]) }
        picking = true
        let picked: (URL?) -> Void = { [weak self] url in
            guard let self else { return }
            self.picking = false
            self.panel = nil
            guard let url, let store = self.store(id) else { return done(["ok": false, "cancelled": true]) }
            self.unwatch(id)
            self.work.async {
                var f = RigSoundFolder(url)
                // the same folder again, or another one: what came from the one before is taken over by name
                f.files = store.folder()?.files ?? [:]
                let ok = store.setFolder(f)
                DispatchQueue.main.async {
                    guard ok else { return done(["ok": false, "error": "it can’t be saved"]) }
                    self.follow(id) { _ in
                        self.plugins?.changed()
                        done(["ok": true])
                    }
                }
            }
        }
        if let pickFolder { return pickFolder(picked) }
        let p = NSOpenPanel()
        p.canChooseDirectories = true
        p.canChooseFiles = false
        p.allowsMultipleSelection = false
        p.prompt = "Use this folder"
        p.message = "Worship Rig adds the sounds in this folder, and keeps up with it when they change."
        panel = p
        p.begin { resp in picked(resp == .OK ? p.url : nil) }
    }

    /// For Settings: its name, whether it is there, and what in it couldn't be used.
    private static func folderAnswer(_ f: RigSoundFolder) -> [String: Any] {
        let bad = f.files.filter { $0.value.why != nil }.sorted { $0.key < $1.key }
        return ["name": URL(fileURLWithPath: f.path).lastPathComponent, "there": f.url() != nil,
                "ids": f.files.values.map(\.id).filter { !$0.isEmpty }.sorted(),
                "failed": bad.map { ["name": RigPluginText.display($0.key, max: 64), "why": $0.value.why ?? ""] }]
    }

    /// A sound's file went away: when it plays, it stops, and the plugin is told.
    private func gone(_ plugin: String, _ sound: String) {
        guard playing[plugin]?.ids.remove(sound) != nil, let r = plugins?.runner(plugin) else { return }
        page(from(r), ["op": "stop", "id": sound, "fade": 0.3]) { _ in }
        deliver(r, "sounds.ended", ["id": sound, "reason": "removed"])
        sounding?(plugin, nil)
    }

    private func remove(_ plugin: String, _ sound: String, _ done: @escaping (Bool) -> Void) {
        guard let store = store(plugin) else { return done(false) }
        work.async { [weak self] in
            let ok = store.remove(sound) // a file that plays stays readable until it is closed
            DispatchQueue.main.async {
                guard let self else { return }
                if ok {
                    self.gone(plugin, sound)
                    self.changed(plugin)
                }
                done(ok)
            }
        }
    }

    private func changed(_ plugin: String) {
        if let r = plugins?.runner(plugin) { deliver(r, "sounds.changed", [:]) }
        plugins?.changed()
    }

    // MARK: rigShell

    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        let id = body["id"] as? String ?? ""
        switch m {
        case "pluginSoundEvent":
            // the page's own event for the run that plays; only the known names and words
            guard let name = body["name"] as? String, let session = (body["session"] as? NSNumber)?.intValue,
                  playing[id]?.session == session, let r = plugins?.runner(id), r.runSession == session else {
                return reply(["ok": false], nil)
            }
            let d = body["data"] as? [String: Any] ?? [:]
            let why = d["reason"] as? String ?? ""
            switch name {
            case "sounds.ended":
                guard let s = d["id"] as? String, playing[id]?.ids.remove(s) != nil, ["end", "error"].contains(why)
                else { return reply(["ok": false], nil) }
                sounding?(id, nil)
                deliver(r, name, ["id": s, "reason": why])
            case "sounds.stopped":
                guard ["player", "panic", "fade", "audio"].contains(why) else { return reply(["ok": false], nil) }
                playing[id]?.ids = []
                deliver(r, name, ["reason": why])
                sounding?(id, d["key"] as? Bool == true ? RigNowPlaying.byKey : why)
            default:
                return reply(["ok": false], nil)
            }
            bump("events")
            reply(["ok": true], nil)
        case "pluginSounds":
            guard let pl = plugins, let store = store(id),
                  case .success(let p) = pl.store.load(id, rigVersion: pl.rigVersion) else {
                return reply(["ok": false, "error": "not installed"], nil)
            }
            work.async { [weak self] in
                let mine = store.list()
                let there = Set(mine.filter(store.isThere).map(\.id))
                let gone = Set(p.manifest.sounds.filter { !Self.exists(p, $0) }.map(\.id))
                let folder = store.folder().map(Self.folderAnswer)
                DispatchQueue.main.async {
                    var v = Self.listAnswer(p, mine, there: there, gone: gone,
                                            playing: self?.playing[id]?.ids ?? [], credits: true)
                    v["ok"] = true
                    v["folder"] = folder ?? NSNull()
                    reply(v, nil)
                }
            }
        case "pluginSoundsAdd":
            guard let pl = plugins, case .success(let p) = pl.store.load(id, rigVersion: pl.rigVersion),
                  p.manifest.permissions["sounds"] != nil else {
                return reply(["ok": false, "error": "not installed"], nil)
            }
            add(id) { reply($0, nil) }
        case "pluginSoundsFolder":
            guard let pl = plugins, case .success(let p) = pl.store.load(id, rigVersion: pl.rigVersion),
                  p.manifest.permissions["sounds"] != nil, let store = store(id) else {
                return reply(["ok": false, "error": "not installed"], nil)
            }
            switch body["action"] as? String {
            case "choose": chooseFolder(id) { reply($0, nil) }
            case "look": follow(id) { there in
                self.plugins?.changed()
                reply(there ? ["ok": true] : ["ok": false, "error": "the folder isn’t there"], nil)
            }
            case "leave":
                unwatch(id)
                work.async {
                    store.setFolder(nil)
                    DispatchQueue.main.async { self.plugins?.changed(); reply(["ok": true], nil) }
                }
            default: reply(["ok": false, "error": "no such action"], nil)
            }
        case "pluginSoundRemove":
            remove(id, body["sound"] as? String ?? "") { ok in
                reply(ok ? ["ok": true] : ["ok": false, "error": "no such sound"], nil)
            }
        default:
            reply(["error": "unknown method \(m)"], nil)
        }
    }
}
#endif
