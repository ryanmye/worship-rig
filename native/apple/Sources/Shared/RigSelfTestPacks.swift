// PLUGSOUNDS (Rig 2.8, D96): the self-test's row for the sampled sounds a plugin brings, through the real app: Available's
// install, the sheet's yes, the download, My Samples read again by the page and the engine, the plugin's events, updates,
// and Remove. Everything is made here: a plugin and two tones, signed with a key of this run, served on 127.0.0.1, into the
// temp root's Samples. RigSelfTestPlugins runs it after the update row.
//
//   plugins-packs   (required on a Mac; reported, not required, on CI: RigSelfTestCI.ciReportedRows)
//                   install: nothing comes before the yes; then the folder is there, the engine lists its instruments and the
//                     plugin hears both events
//                   update: made ready while a plugin plays, in place with the plugin at the quiet moment; a version with the
//                     same sounds downloads none
//                   2.14: Update while one waits: the copy that is here goes in, with its sounds, and nothing is fetched twice; not
//                     while Perform is locked; each step is said (download, check, install)
//                   2.14.1: an update downloads only what changed, of the plugin and of its sounds
//                   the user's hand in the folder: left alone; Replace puts the old one in the Trash
//                   a broken download: the plugin updates, its sounds stay, nothing is left behind
//                   from a folder that holds both; Remove with the sounds
//                   "Without the sounds", then the plugin's own button (soundPack.get): refused without the user's press;
//                     with it they come, and a folder the user changed stays
//                   PACKS (D100): two sound packs from the catalogue's `packs`: Get is all it takes, no sheet; the engine lists them;
//                     Remove. RIG_SELFTEST_PACK_ZIPS=<zip>:<zip> takes real ones instead of tones (a run by hand)
//                   a plugin that brought none, its sounds in place by hand: a version that brings them updates by itself and
//                     brings the folder up to date; with a file of the user's in it the plugin updates and the folder stays
#if os(macOS)
import CryptoKit
import Foundation
import WebKit

final class RigSelfTestPacks {
    private let host: RigHost
    private let report: RigSelfTestReport
    private let plugins: RigPlugins
    private let tmp: URL
    private let deadline: Date
    private var bad: [String] = []
    private var catalog: RigPluginCatalogHost?
    private let http = RigSelfTestFiles()
    private let key = Curve25519.Signing.PrivateKey()
    private var port: UInt16 = 0
    private var quiet = false
    private var busy = false
    private var seq = 0
    private let busyBefore: ((String) -> Bool)?
    static let id = "org.selftest.pack", keyId = "test-packs", name = "Selftest sounds"
    static let row = "plugins-packs"
    static let need: TimeInterval = 16

    init(host: RigHost, report: RigSelfTestReport, plugins: RigPlugins, tempRoot: URL, deadline: Date) {
        self.host = host
        self.report = report
        self.plugins = plugins
        tmp = tempRoot.appendingPathComponent("plugin-packs", isDirectory: true)
        self.deadline = deadline
        busyBefore = plugins.updateBusy
    }

    private var left: TimeInterval { deadline.timeIntervalSinceNow }
    private var samples: URL { RigPaths.userSamplesHome }
    private var folder: URL { samples.appendingPathComponent(Self.name, isDirectory: true) }

    func run(_ done: @escaping () -> Void) {
        let t = Date()
        guard left > Self.need else {
            report.check(Self.row, false, notRun: true,
                         "not run: \(Int(left)) s of the self-test's budget left, the row needs \(Int(Self.need))")
            return done()
        }
        let poll = RigPluginCatalogHost.quietPoll, floor = RigPluginPack.floor, retry = RigUpdateDownloader.retryDelay
        RigPluginCatalogHost.quietPoll = 0.1
        RigPluginPack.floor = 64 << 20 // the build machine's disk may be full
        RigUpdateDownloader.retryDelay = 0.05
        plugins.updateBusy = { [weak self] _ in self?.busy ?? false }
        let finish = { [self] in
            http.stop()
            plugins.remove(Self.id) { _ in }
            plugins.updateBusy = busyBefore
            plugins.onWork = nil
            plugins.catalog = nil
            catalog = nil
            RigPluginKeys.removeTestKeys()
            RigPluginCatalogHost.quietPoll = poll
            RigPluginPack.floor = floor
            RigUpdateDownloader.retryDelay = retry
            try? FileManager.default.removeItem(at: folder)
            let ms = (Date().timeIntervalSince(t) * 10000).rounded() / 10
            report.check(Self.row, bad.isEmpty, ms: ms, bad.isEmpty
                ? "installed from the catalogue with its sounds (the engine lists them, the plugin hears of it); updated at a "
                    + "quiet moment, none fetched when they are the same; a changed folder left alone, then replaced; a broken "
                    + "download leaves the old ones; an update downloads only what changed; added from one folder with them; removed with them, to the Trash; fetched on the plugin's own button after a press; a folder put there by hand "
                    + "brought up to date with the plugin, by itself, and left alone with a file of the user's in it; two sound packs "
                    + "without a plugin: Get brings them (the engine lists them), Remove takes them to the Trash"
                : bad.joined(separator: "; "))
            done()
        }
        http.start { [self] p in
            guard p > 0, host.pluginPacks != nil else {
                bad.append("the loopback server could not start")
                return finish()
            }
            port = p
            let c = RigPluginCatalogHost(plugins: plugins, persist: false, env: [
                "RIG_PLUGIN_CATALOG": tmp.appendingPathComponent("index.json").path,
                "RIG_PLUGIN_DOWNLOAD_BASE": "http://127.0.0.1:\(p)",
                "RIG_PLUGIN_TEST_KEY": "\(Self.keyId):\(key.publicKey.rawRepresentation.base64EncodedString())",
            ])
            c.host = host
            c.updatesEnabled = { true }
            c.quietForTest = { [weak self] in self?.quiet ?? false }
            catalog = c
            plugins.catalog = c
            stepInstall { [self] in stepUpdate { [self] in stepNow { [self] in stepLess { [self] in stepHands { [self] in stepBroken { [self] in stepFolder { [self] in stepAsk { [self] in stepByHand(extra: false) { [self] in
                stepByHand(extra: true) { [self] in stepShelf { finish() } } } } } } } } } } }
        }
    }

    // MARK: steps

    private func stepInstall(_ next: @escaping () -> Void) {
        release("1.0.0", sounds: 1)
        catalog?.refresh(reason: "self-test") { [self] in
            let offer = (catalog?.view()["available"] as? [[String: Any]])?.first?["soundPack"] as? [String: Any]
            if offer?["name"] as? String != Self.name { bad.append("Available doesn't say what comes with it: \(offer ?? [:])") }
            call("pluginInstallAvailable") { [self] r in
                guard r["ok"] as? Bool == true else {
                    bad.append("install: \(r)")
                    return next()
                }
                if FileManager.default.fileExists(atPath: folder.path) || http.hits("/s1.zip") != 0 { bad.append("sounds before the yes") }
                if state() != "missing" { bad.append("before the yes: \(state())") }
                approve(sounds: true)
                wait("the first sounds", { self.state() == "ready" && self.digest() == self.digests[1] }) { [self] in
                    // it may have said hello only then: its welcome has it too
                    wait("the plugin hears", { self.heard("ready") }) { [self] in
                        listed { [self] n in
                            if n != ["user:st-pack-a"] { bad.append("the engine lists \(n)") }
                            next()
                        }
                    }
                }
            }
        }
    }

    private func stepUpdate(_ next: @escaping () -> Void) {
        release("1.1.0", sounds: 2)
        quiet = true
        busy = true // as while a plugin plays
        catalog?.refresh(reason: "self-test")
        wait("the new sounds made ready", { self.host.pluginPacks?.waiting == true }) { [self] in
            after(0.3) { [self] in
                if version() != "1.0.0" || digest() != digests[1] { bad.append("changed while a plugin played") }
                busy = false
                wait("1.1.0 with its sounds", { self.version() == "1.1.0" && self.digest() == self.digests[2] && self.state() == "ready"
                    && self.plugins.store.isEnabled(Self.id) }) { [self] in
                    // the same sounds again: only the plugin comes
                    release("1.2.0", sounds: 2)
                    let before = http.hits("/s2.zip")
                    catalog?.refresh(reason: "self-test")
                    wait("1.2.0", { self.version() == "1.2.0" && self.state() == "ready" && self.heard("ready") }) { [self] in
                        if http.hits("/s2.zip") != before || before != 1 { bad.append("the same sounds came \(http.hits("/s2.zip")) times") }
                        next()
                    }
                }
            }
        }
    }

    private func stepNow(_ next: @escaping () -> Void) {
        release("1.2.5", sounds: 3)
        busy = true // as while a plugin plays: it stays here and waits
        var steps: [String] = [], locked = true
        plugins.onWork = { id, w in if id == Self.id { steps.append(w?.step.rawValue ?? "over") } }
        catalog?.lockedForTest = { locked }
        let before = http.hits("/s3.zip")
        catalog?.refresh(reason: "self-test")
        let info = { self.item()?["update"] as? [String: Any] }
        wait("1.2.5 waits with its sounds", { self.host.pluginPacks?.waiting == true && info()?["ready"] as? Bool == true
            && info()?["pending"] as? Bool == true }) { [self] in
            if info()?["soundsToCome"] as? Int != 0 { bad.append("sounds that are here count as coming: \(info() ?? [:])") }
            if !steps.starts(with: ["downloading", "checking", "over", "downloading"]) { bad.append("the steps by itself: \(steps)") }
            call("pluginInstallAvailable") { [self] r in
                if r["code"] as? String != "locked" || version() != "1.2.0" || info()?["ready"] as? Bool != true {
                    bad.append("updated under Perform lock: \(r), \(version())")
                }
                locked = false
                steps = []
                call("pluginInstallAvailable") { [self] r in
                    if r["ok"] as? Bool != true { bad.append("Update now: \(r)") }
                    plugins.setEnabled(Self.id, true) // the page's part
                    _ = plugins.start(Self.id, user: true)
                    wait("1.2.5 now, though a plugin plays", { self.version() == "1.2.5" && self.state() == "ready"
                        && self.digest() == self.digests[3] && self.heard("ready") }) { [self] in
                        if http.hits("/1.2.5.zip") != 1 || http.hits("/s3.zip") != before + 1 {
                            bad.append("fetched again: \(http.hits("/1.2.5.zip")) and \(http.hits("/s3.zip") - before) times")
                        }
                        if steps != ["installing", "over"] { bad.append("the steps of Update now: \(steps)") }
                        if !plugins.work.isEmpty { bad.append("still at work: \(plugins.work)") }
                        plugins.onWork = nil
                        catalog?.lockedForTest = nil
                        busy = false
                        next()
                    }
                }
            }
        }
    }

    /// 5 MB of the plugin and 5 MB of its sounds are the same in both versions.
    private func stepLess(_ next: @escaping () -> Void) {
        release("1.2.6", sounds: 4)
        catalog?.refresh(reason: "self-test")
        wait("1.2.6 with its sounds", { self.version() == "1.2.6" && self.state() == "ready" && self.digest() == self.digests[4]
            && self.heard("ready") }) { [self] in
            release("1.2.7", sounds: 5)
            catalog?.refresh(reason: "self-test")
            wait("1.2.7 with its sounds", { self.version() == "1.2.7" && self.state() == "ready" && self.digest() == self.digests[5]
                && self.heard("ready") }) { [self] in
                let came = [http.bytes("/1.2.7.zip"), http.bytes("/s5.zip")]
                if came.contains(where: { $0 == 0 || $0 > 1 << 20 }) { bad.append("an update downloaded what is here: \(came) bytes") }
                next()
            }
        }
    }

    private func stepHands(_ next: @escaping () -> Void) {
        try? Data("mine".utf8).write(to: folder.appendingPathComponent("a/note.txt"))
        release("1.3.0", sounds: 1)
        catalog?.refresh(reason: "self-test")
        wait("1.3.0, the folder left alone", { self.version() == "1.3.0" && self.state() == "changed" && self.heard("changed") }) { [self] in
            if (try? String(contentsOf: folder.appendingPathComponent("a/note.txt"), encoding: .utf8)) != "mine" { bad.append("the user's file is gone") }
            call("pluginPackReplace") { _ in }
            wait("replaced", { self.state() == "ready" && self.digest() == self.digests[1] && self.heard("ready")
                    && self.plugins.runner(Self.id)?.logs.contains("event instruments.changed {}") == true }) { [self] in
                let bin = samples.deletingLastPathComponent().appendingPathComponent("Trash")
                let old = (try? FileManager.default.contentsOfDirectory(atPath: bin.path))?.filter { $0.hasSuffix(Self.name) } ?? []
                if old.count != 1 { bad.append("the Trash has \(old)") }
                next()
            }
        }
    }

    private func stepBroken(_ next: @escaping () -> Void) {
        release("1.4.0", sounds: 2)
        http.set("/s2.zip", Data("not what was signed".utf8))
        catalog?.refresh(reason: "self-test")
        wait("1.4.0 with the old sounds", { self.version() == "1.4.0" && self.state() == "old" && self.why() != nil }) { [self] in
            if digest() != digests[1] { bad.append("a broken download changed the folder") }
            http.set("/s2.zip", zips[2]!)
            catalog?.refresh(reason: "self-test") // the next check tries again by itself
            wait("they came the next time", { self.state() == "ready" && self.digest() == self.digests[2] }, next)
        }
    }

    private func stepFolder(_ next: @escaping () -> Void) {
        plugins.handle("pluginRemove", ["id": Self.id, "sounds": true]) { [self] r, _ in
            if (r as? [String: Any])?["ok"] as? Bool != true || (r as? [String: Any])?["soundsStayed"] != nil { bad.append("remove: \(r ?? "nil")") }
            if FileManager.default.fileExists(atPath: folder.path) { bad.append("the sounds stayed") }
            if let l = try? FileManager.default.contentsOfDirectory(atPath: samples.path), l.contains(where: { $0.hasPrefix(".rig-pack-") }) {
                after(0.3) { [self] in
                    let l = (try? FileManager.default.contentsOfDirectory(atPath: samples.path)) ?? []
                    if l.contains(where: { $0.hasPrefix(".rig-pack-") }) { bad.append("left behind: \(l)") }
                }
            }
            // the folder a download makes: the plugin, not signed, and its sounds side by side
            let both = tmp.appendingPathComponent("both", isDirectory: true)
            write("2.0.0", sounds: 1, to: both.appendingPathComponent("Selftest Pack"), sign: false)
            try? FileManager.default.copyItem(at: source(1), to: both.appendingPathComponent(Self.name))
            plugins.install(from: both) { [self] r in
                guard case .success = r else {
                    bad.append("the folder with both did not install: \(r)")
                    return next()
                }
                approve(sounds: true)
                wait("its sounds from beside it", { self.state() == "ready" && self.digest() == self.digests[1] }, next)
            }
        }
    }

    /// The plugin calls soundPack.get when its settings change (its script below).
    private func ask(_ what: String, _ line: String, _ next: @escaping () -> Void) {
        let r = plugins.runner(Self.id), n = r?.logs.count ?? 0
        r?.settingsChanged([:])
        wait(what, { (r?.logs.dropFirst(n) ?? []).contains { $0.hasPrefix(line) } }, next)
    }

    /// The catalogue's `v`, installed fresh and allowed (`sounds`: the sheet's answer).
    private func fresh(_ v: String, sounds n: Int, allow: Bool, _ next: @escaping () -> Void) {
        plugins.handle("pluginRemove", ["id": Self.id, "sounds": true]) { [self] _, _ in
            try? FileManager.default.removeItem(at: folder)
            release(v, sounds: n)
            catalog?.refresh(reason: "self-test") { [self] in
                call("pluginInstallAvailable") { [self] r in
                    if r["ok"] as? Bool != true { bad.append("install \(v): \(r)") }
                    approve(sounds: allow)
                    wait("\(v) runs", { self.version() == v && self.plugins.runner(Self.id)?.logs.contains { $0.hasPrefix("up ") } == true }, next)
                }
            }
        }
    }

    private func stepAsk(_ next: @escaping () -> Void) {
        fresh("3.0.0", sounds: 1, allow: false) { [self] in
            ask("no press", "get refused") { [self] in
                if state() != "missing" || pack()?["wanted"] as? Bool != false { bad.append("asked without a press: \(pack() ?? [:])") }
                plugins.runner(Self.id)?.userInput() // as a click on the plugin's panel
                ask("a press", #"get {"state":"getting"}"#) { [self] in
                    wait("its sounds on its own button", { self.state() == "ready" && self.digest() == self.digests[1] && self.heard("ready")
                        && self.pack()?["wanted"] as? Bool == true }) { [self] in
                        let mine = folder.appendingPathComponent("a/note.txt")
                        try? Data("mine".utf8).write(to: mine)
                        plugins.runner(Self.id)?.userInput()
                        ask("a changed folder", #"get {"state":"changed"}"#) { [self] in
                            if (try? String(contentsOf: mine, encoding: .utf8)) != "mine" { bad.append("soundPack.get wrote over the user's folder") }
                            next()
                        }
                    }
                }
            }
        }
    }

    /// The version before had no soundPack; its folder came by hand. "Update automatically" is on, as for every plugin
    /// from the catalogue.
    private func stepByHand(extra: Bool, _ next: @escaping () -> Void) {
        let old = extra ? "5.0.0" : "4.0.0", new = extra ? "5.1.0" : "4.1.0"
        fresh(old, sounds: 0, allow: true) { [self] in
            try? FileManager.default.copyItem(at: source(1), to: folder)
            if extra { try? Data("mine".utf8).write(to: folder.appendingPathComponent("mine.txt")) }
            release(new, sounds: 2, earlier: [digests[1]!], exports: 8) // and new controls: they ask for nothing
            catalog?.refresh(reason: "self-test")
            wait("\(new) by itself, the folder \(extra ? "left alone" : "up to date")", {
                self.version() == new && self.plugins.store.isEnabled(Self.id) && self.plugins.runner(Self.id)?.state == .running
                    && self.state() == (extra ? "changed" : "ready") && self.heard(extra ? "changed" : "ready")
            }) { [self] in
                if extra ? !FileManager.default.fileExists(atPath: folder.appendingPathComponent("mine.txt").path) : digest() != digests[2] {
                    bad.append("\(new): the folder is \(pack() ?? [:])")
                }
                if plugins.liveExports().filter({ $0.hasPrefix("plugin:\(Self.id):") }).count != 8 { bad.append("\(new): its new controls can't be taught") }
                toasts { [self] t in
                    if !t.contains("8 new controls for MIDI Learn and pedals.") { bad.append("the notice: \(t)") }
                    next()
                }
            }
        }
    }

    /// Every message on the page.
    private func toasts(_ done: @escaping (String) -> Void) {
        after(0.2) { [self] in
            host.webView.callAsyncJavaScript("return document.getElementById('toasts').innerText;", arguments: [:], in: nil, in: .page) { r in
                if case .success(let v) = r { done(v as? String ?? "") } else { done("\(r)") }
            }
        }
    }

    private struct Shelf {
        let id: String, name: String, digest: String, zip: Data, instruments: [String]
    }

    /// A pack's folder `dir` as it is offered, with its zip (made here when there is none).
    private func shelf(_ id: String, _ dir: URL, zip z: Data? = nil) -> Shelf? {
        guard let c = RigPluginPack.contents(dir), let z = z ?? zip(dir, parent: true),
              let m = FileManager.default.contents(atPath: dir.appendingPathComponent("manifest.json").path),
              let o = (try? JSONSerialization.jsonObject(with: m)) as? [String: Any] else { return nil }
        return Shelf(id: id, name: dir.lastPathComponent, digest: c.digest, zip: z,
                     instruments: (o["instruments"] as? [[String: Any]] ?? []).compactMap { $0["id"] as? String })
    }

    private func shelves() -> [Shelf] {
        let given = (ProcessInfo.processInfo.environment["RIG_SELFTEST_PACK_ZIPS"] ?? "").split(separator: ":").map { URL(fileURLWithPath: String($0)) }
        if !given.isEmpty {
            return given.enumerated().compactMap { i, z in
                let d = tmp.appendingPathComponent("given\(i)"), p = Process()
                p.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
                p.arguments = ["-x", "-k", z.path, d.path]
                try? p.run()
                p.waitUntilExit()
                let top = (try? FileManager.default.contentsOfDirectory(atPath: d.path))?.first { !$0.hasPrefix(".") && $0 != "__MACOSX" }
                return top.flatMap { shelf("org.selftest.shelf\(i)", d.appendingPathComponent($0), zip: try? Data(contentsOf: z)) }
            }
        }
        return ["", " small"].enumerated().compactMap { i, more in
            let d = tmp.appendingPathComponent("shelf\(i)/Selftest shelf\(more)", isDirectory: true), id = "st-shelf-\(i)"
            try? FileManager.default.createDirectory(at: d.appendingPathComponent("a"), withIntermediateDirectories: true)
            try? Self.tone(330 * Double(i + 1)).write(to: d.appendingPathComponent("a/C4.wav"))
            let list: [String: Any] = ["instruments": [["id": id, "name": id, "ext": "wav", "layers": [["vel": [0, 127], "dir": "a", "notes": ["C4"]]]]]]
            try? JSONSerialization.data(withJSONObject: list).write(to: d.appendingPathComponent("manifest.json"))
            return shelf("org.selftest.shelf\(i)", d)
        }
    }

    private func stepShelf(_ next: @escaping () -> Void) {
        plugins.handle("pluginRemove", ["id": Self.id, "sounds": false]) { [self] _, _ in
            let all = shelves()
            var entries: [[String: Any]] = []
            for (i, s) in all.enumerated() {
                let d = tmp.appendingPathComponent("shelf-plugin\(i)", isDirectory: true)
                http.set("/shelf\(i).sounds.zip", s.zip)
                let pack: [String: Any] = ["name": s.name, "version": "1.0.0", "files": s.digest, "bytes": 1000, "size": s.zip.count,
                                           "url": "http://127.0.0.1:\(port)/shelf\(i).sounds.zip", "sha256": RigPluginFiles.sha256Hex(s.zip)]
                let m: [String: Any] = ["api": "1.7", "id": s.id, "name": "Selftest shelf", "version": "1.0.0", "kind": "content", "author": "Worship Rig self-test",
                                        "minRig": plugins.rigVersion, "license": "MIT", "permissions": [String: Any](), "soundPack": pack]
                guard signed(m, id: s.id, version: "1.0.0", in: d), let z = zip(d, parent: false) else { return bad.append("no sound pack \(i)") }
                http.set("/shelf\(i).zip", z)
                entries.append(["id": s.id, "name": "Selftest shelf", "version": "1.0.0", "minRig": plugins.rigVersion, "description": "Tones.", "kind": "content",
                                "group": "selftest", "label": i == 0 ? "Full" : "Small",
                                "zip": ["url": "http://127.0.0.1:\(port)/shelf\(i).zip", "sha256": RigPluginFiles.sha256Hex(z), "size": z.count],
                                "soundPack": ["name": s.name, "version": "1.0.0", "size": s.zip.count] as [String: Any]])
            }
            publish(plugins: [], packs: entries)
            catalog?.refresh(reason: "self-test") { [self] in
                let v = catalog?.view() ?? [:]
                if (v["packs"] as? [Any])?.count != 2 || (v["available"] as? [Any])?.isEmpty != true { bad.append("the sound packs: \(v)") }
                get(all[...], next)
            }
        }
    }

    /// Get, as Settings' button does it; then Remove.
    private func get(_ rest: ArraySlice<Shelf>, _ next: @escaping () -> Void) {
        guard let s = rest.first else { return next() }
        let dir = samples.appendingPathComponent(s.name, isDirectory: true), t = Date()
        func state() -> String? {
            ((plugins.list()["plugins"] as? [[String: Any]])?.first { $0["id"] as? String == s.id }?["soundPack"] as? [String: Any])?["state"] as? String
        }
        plugins.handle("pluginInstallAvailable", ["id": s.id]) { [self] r, _ in
            if (r as? [String: Any])?["ok"] as? Bool != true { bad.append("Get \(s.name): \(r ?? "nil")") }
            wait("\(s.name) by Get alone", { state() == "ready" && RigPluginPack.contents(dir)?.digest == s.digest }) { [self] in
                NSLog("rig self-test: %@, %d bytes: there in %.2f s", s.name, s.zip.count, Date().timeIntervalSince(t))
                listed(s.instruments.map { "user:\($0)" }) { [self] all in
                    if !all { bad.append("the engine doesn't list \(s.instruments)") }
                    plugins.handle("pluginRemove", ["id": s.id, "sounds": true]) { [self] r, _ in
                        if (r as? [String: Any])?["ok"] as? Bool != true || FileManager.default.fileExists(atPath: dir.path) {
                            bad.append("Remove \(s.name): \(r ?? "nil")")
                        }
                        get(rest.dropFirst(), next)
                    }
                }
            }
        }
    }

    /// Does the page's engine list all of `ids`?
    private func listed(_ ids: [String], _ done: @escaping (Bool) -> Void) {
        host.webView.callAsyncJavaScript("""
            for (let i = 0; i < 60; i += 1) {
              const l = new Set(window.__rig.engine.listInstruments().map((x) => x.ref.id));
              if (ids.every((x) => l.has(x))) return true;
              await new Promise((r) => setTimeout(r, 50));
            }
            return false;
            """, arguments: ["ids": ids], in: nil, in: .page) { r in
            if case .success(let v) = r { done(v as? Bool == true) } else { done(false) }
        }
    }

    /// A folder with this manifest alone, signed with this run's key.
    private func signed(_ m: [String: Any], id: String, version v: String, in d: URL) -> Bool {
        do {
            try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
            let md = try JSONSerialization.data(withJSONObject: m, options: [.sortedKeys])
            try md.write(to: d.appendingPathComponent("manifest.json"))
            let files = ["manifest.json": RigPluginFiles.sha256Hex(md)]
            guard let msg = RigPluginSignature.message(id: id, version: v, files: files) else { return false }
            try JSONSerialization.data(withJSONObject: ["alg": "ed25519", "keyId": Self.keyId, "files": files,
                                                        "sig": try key.signature(for: msg).base64EncodedString()] as [String: Any])
                .write(to: d.appendingPathComponent(RigPluginSignature.fileName))
            return true
        } catch { return false }
    }

    // MARK: helpers

    private func item() -> [String: Any]? {
        (plugins.list()["plugins"] as? [[String: Any]])?.first { $0["id"] as? String == Self.id }
    }
    private func pack() -> [String: Any]? { item()?["soundPack"] as? [String: Any] }
    private func state() -> String { pack()?["state"] as? String ?? "none" }
    private func why() -> String? { pack()?["why"] as? String }
    private func version() -> String { item()?["version"] as? String ?? "none" }
    private func digest() -> String? { RigPluginPack.contents(folder)?.digest }
    private func heard(_ s: String) -> Bool { plugins.runner(Self.id)?.logs.contains { ($0.hasPrefix("up ") || $0.hasPrefix("event soundPack.changed ")) && $0.contains(#""state":"\#(s)""#) } == true }

    private func call(_ m: String, _ done: @escaping ([String: Any]) -> Void) {
        plugins.host?.pluginPacks.map { p in
            (p.methods.contains(m) ? p as RigShellFeature : plugins).handle(m, ["id": Self.id]) { r, _ in done(r as? [String: Any] ?? [:]) }
        }
    }

    private func approve(sounds: Bool) {
        guard case .success(let p) = plugins.store.load(Self.id, rigVersion: plugins.rigVersion) else { return bad.append("not installed") }
        plugins.handle("pluginApprove", ["id": Self.id, "version": p.manifest.version, "permissions": p.manifest.permissions,
                                         "sounds": sounds]) { [self] r, _ in
            if (r as? [String: Any])?["ok"] as? Bool != true { bad.append("approve: \(r ?? "nil")") }
        }
        _ = plugins.start(Self.id, user: true)
    }

    /// The instruments of this row as the page's engine lists them.
    private func listed(_ done: @escaping ([String]) -> Void) {
        host.webView.callAsyncJavaScript("""
            for (let i = 0; i < 60; i += 1) {
              const l = window.__rig.engine.listInstruments().map((x) => x.ref.id).filter((x) => /^user:st-pack-/.test(x));
              if (l.length) return l.sort();
              await new Promise((r) => setTimeout(r, 50));
            }
            return [];
            """, arguments: [:], in: nil, in: .page) { r in
            if case .success(let v) = r { done(v as? [String] ?? ["?"]) } else { done(["\(r)"]) }
        }
    }

    private func after(_ s: TimeInterval, _ f: @escaping () -> Void) { DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: f) }

    private func wait(_ what: String, _ ok: @escaping () -> Bool, _ next: @escaping () -> Void) {
        let end = Date().addingTimeInterval(max(0, min(5, left)))
        func tick() {
            if ok() { return next() }
            if Date() >= end {
                bad.append("no “\(what)” in 5 s: \(version()), \(pack() ?? [:]), log \(plugins.runner(Self.id)?.logs.suffix(3) ?? [])")
                return next()
            }
            after(0.05, tick)
        }
        tick()
    }

    // MARK: what is served

    private var digests: [Int: String] = [:]
    private var zips: [Int: Data] = [:]
    private func source(_ n: Int) -> URL { tmp.appendingPathComponent("sounds\(n)/\(Self.name)", isDirectory: true) }

    /// A short tone, 16-bit mono.
    private static func tone(_ hz: Double, times: Int = 1) -> Data {
        let one = 4800, n = one * times
        func le<T: FixedWidthInteger>(_ v: T) -> Data { withUnsafeBytes(of: v.littleEndian) { Data($0) } }
        var d = Data("RIFF".utf8) + le(UInt32(36 + n * 2)) + Data("WAVEfmt ".utf8) + le(UInt32(16)) + le(UInt16(1)) + le(UInt16(1))
        d += le(UInt32(48000)) + le(UInt32(96000)) + le(UInt16(2)) + le(UInt16(16)) + Data("data".utf8) + le(UInt32(n * 2))
        var t = Data()
        for i in 0..<one { t += le(Int16(3000 * sin(2 * .pi * hz * Double(i) / 48000))) }
        for _ in 0..<times { d += t }
        return d
    }

    /// Folder `n`: that many instruments of one tone. 4 and 5 (`stepLess`): one or two, and a long one that is the same in both.
    private func makeSounds(_ n: Int) {
        guard digests[n] == nil else { return }
        let d = source(n)
        do {
            var list: [[String: Any]] = []
            for (i, k) in (n > 3 ? ["a", "b"].prefix(n - 3) + ["long"] : ["a", "b", "c"].prefix(n)).enumerated() {
                try FileManager.default.createDirectory(at: d.appendingPathComponent(k), withIntermediateDirectories: true)
                try Self.tone(k == "long" ? 130.81 : 261.63 * Double(i + 1), times: k == "long" ? 550 : 1).write(to: d.appendingPathComponent("\(k)/C4.wav"))
                list.append(["id": "st-pack-\(k)", "name": "Selftest \(k)", "ext": "wav", "layers": [["vel": [0, 127], "dir": k, "notes": ["C4"]]]])
            }
            try JSONSerialization.data(withJSONObject: ["instruments": list], options: [.sortedKeys]).write(to: d.appendingPathComponent("manifest.json"))
            digests[n] = RigPluginPack.contents(d)?.digest
            zips[n] = zip(d, parent: true, stored: n > 3)
            http.set("/s\(n).zip", zips[n] ?? Data())
        } catch { bad.append("sounds \(n): \(error)") }
    }

    /// `stored`: not compressed, as rigp pack does it.
    private func zip(_ d: URL, parent: Bool, stored: Bool = false) -> Data? {
        let z = tmp.appendingPathComponent("\(UUID().uuidString).zip"), p = Process()
        p.executableURL = URL(fileURLWithPath: stored ? "/usr/bin/zip" : "/usr/bin/ditto")
        p.arguments = ["-c", "-k", "--norsrc", "--noextattr"] + (parent ? ["--keepParent"] : []) + [d.path, z.path]
        if stored {
            p.currentDirectoryURL = parent ? d.deletingLastPathComponent() : d
            p.arguments = ["-0", "-X", "-D", "-q", "-r", z.path, parent ? d.lastPathComponent : "."]
        }
        try? p.run()
        p.waitUntilExit()
        return try? Data(contentsOf: z)
    }

    /// `n` 0: without a soundPack.
    private func write(_ v: String, sounds n: Int, to d: URL, sign: Bool, earlier: [String] = [], exports: Int = 0) {
        if n > 0 { makeSounds(n) }
        let z = zips[n] ?? Data()
        var pack: [String: Any] = ["name": Self.name, "version": "\(n).0.0", "files": digests[n] ?? "", "bytes": 1000]
        if !earlier.isEmpty { pack["earlier"] = earlier }
        if sign { pack.merge(["url": "http://127.0.0.1:\(port)/s\(n).zip", "sha256": RigPluginFiles.sha256Hex(z), "size": z.count]) { $1 } }
        var m: [String: Any] = [
            "api": "1.6", "id": Self.id, "name": "Selftest Pack", "version": v, "kind": "integration", "minRig": plugins.rigVersion,
            "entry": "main.js", "author": "Worship Rig self-test", "license": "MIT",
            "permissions": ["songs": true].merging(exports == 0 ? [:] : ["exports": (1...exports).map { ["name": "m\($0)", "label": "Mood \($0)"] }]) { $1 } as [String: Any],
            "integration": [String: Any](), "soundPack": pack,
        ]
        if n == 0 { m["soundPack"] = nil }
        let js = (RigSelfTestPlugins.prelude + """
            const take = window.__rigPlugin.receive;
            window.__rigPlugin.receive = (t) => {
              const m = JSON.parse(t);
              if (m.t === 'event') log('event ' + m.name + ' ' + JSON.stringify(m.data));
              if (m.t === 'event' && m.name === 'settings.changed') {
                call('soundPack.get', {}).then((r) => log('get ' + (r.ok ? JSON.stringify(r.value) : r.error.code)));
              }
              take(t);
            };
            onWelcome = (m) => log('up @VERSION@ ' + JSON.stringify(m.soundPack));
            send({ t: 'hello', api: '1.6', id: '@ID@', version: '@VERSION@' });

            """).replacingOccurrences(of: "@ID@", with: Self.id).replacingOccurrences(of: "@VERSION@", with: v)
        do {
            try? FileManager.default.removeItem(at: d)
            try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
            let md = try JSONSerialization.data(withJSONObject: m, options: [.sortedKeys])
            try Data(js.utf8).write(to: d.appendingPathComponent("main.js"))
            try md.write(to: d.appendingPathComponent("manifest.json"))
            guard sign else { return }
            var files = ["main.js": RigPluginFiles.sha256Hex(Data(js.utf8)), "manifest.json": RigPluginFiles.sha256Hex(md)]
            if n > 3 {
                let pad = Self.tone(98, times: 550)
                try pad.write(to: d.appendingPathComponent("long.wav"))
                files["long.wav"] = RigPluginFiles.sha256Hex(pad)
            }
            guard let msg = RigPluginSignature.message(id: Self.id, version: v, files: files) else { return }
            try JSONSerialization.data(withJSONObject: ["alg": "ed25519", "keyId": Self.keyId, "files": files,
                                                        "sig": try key.signature(for: msg).base64EncodedString()] as [String: Any])
                .write(to: d.appendingPathComponent(RigPluginSignature.fileName))
        } catch { bad.append("write \(v): \(error)") }
    }

    /// Version `v` with sounds `n`, in the catalogue.
    private func release(_ v: String, sounds n: Int, earlier: [String] = [], exports: Int = 0) {
        let d = tmp.appendingPathComponent("plugin", isDirectory: true)
        write(v, sounds: n, to: d, sign: true, earlier: earlier, exports: exports)
        guard let z = zip(d, parent: false, stored: n > 3), n == 0 || zips[n] != nil else { return bad.append("no package \(v)") }
        http.set("/\(v).zip", z)
        var e: [String: Any] =
            ["id": Self.id, "name": "Selftest Pack", "version": v, "minRig": plugins.rigVersion, "description": "", "kind": "integration",
             "zip": ["url": "http://127.0.0.1:\(port)/\(v).zip", "sha256": RigPluginFiles.sha256Hex(z), "size": z.count]]
        if let s = zips[n] { e["soundPack"] = ["name": Self.name, "version": "\(n).0.0", "size": s.count] as [String: Any] }
        publish(plugins: [e])
    }

    /// The catalogue as it is now.
    private func publish(plugins: [[String: Any]], packs: [[String: Any]] = []) {
        seq += 1
        var o: [String: Any] = ["seq": seq, "generated": "2026-12-23T00:00:00Z", "keyId": Self.keyId, "plugins": plugins, "packs": packs]
        guard let canon = RigCanonicalJSON.encode(o), let sig = try? key.signature(for: canon) else { return }
        o["sig"] = sig.base64EncodedString()
        try? JSONSerialization.data(withJSONObject: o).write(to: tmp.appendingPathComponent("index.json"), options: [.atomic])
    }
}
#endif
