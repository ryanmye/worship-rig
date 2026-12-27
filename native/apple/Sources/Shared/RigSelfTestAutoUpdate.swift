// PLUGAUTO (Rig 2.6, D80): the self-test's update row, through the real app: Swift's catalogue host, the store, the
// runners and the page's notice, over a folder in the temp root and a signed catalogue served on 127.0.0.1 with a key made
// here. RigSelfTestPlugins runs it after the surround row.
//
//   plugins-update  (required on a Mac; reported, not required, on CI: RigSelfTestCI.ciReportedRows)
//                   folder: an unsigned plugin's switch is off at first, and a newer version in its folder is left alone;
//                     on, it is staged but not installed while a plugin plays; then it is installed, on and running as it
//                     was, and the page says so once. A version asking for more waits; one that isn't signed any more, or
//                     another id, is never taken
//                   catalogue: a signed plugin added from a folder gets the catalogue's next version by itself, on and
//                     approved as it was; with the switch off it is only offered
#if os(macOS)
import CryptoKit
import Foundation
import Network
import WebKit

final class RigSelfTestAutoUpdate {
    private let host: RigHost
    private let report: RigSelfTestReport
    private let plugins: RigPlugins
    private let tmp: URL
    private let deadline: Date
    private let allow: (String) -> Void
    private var bad: [String] = []
    private var catalog: RigPluginCatalogHost?
    private let http = RigSelfTestFiles()
    private let key = Curve25519.Signing.PrivateKey()
    private var quiet = false
    private var busy = false
    private let busyBefore: ((String) -> Bool)?
    static let free = "org.selftest.auto", signed = "org.selftest.autosigned"
    static let keyId = "test-selftest"
    static let row = "plugins-update"
    static let need: TimeInterval = 10

    init(host: RigHost, report: RigSelfTestReport, plugins: RigPlugins, tempRoot: URL, deadline: Date,
         allow: @escaping (String) -> Void) {
        self.host = host
        self.report = report
        self.plugins = plugins
        tmp = tempRoot.appendingPathComponent("plugin-auto", isDirectory: true)
        self.deadline = deadline
        self.allow = allow
        busyBefore = plugins.updateBusy
    }

    private var left: TimeInterval { deadline.timeIntervalSinceNow }
    private var index: URL { tmp.appendingPathComponent("index.json") }
    private func dir(_ id: String) -> URL { tmp.appendingPathComponent("src/\(id)", isDirectory: true) }

    func run(_ done: @escaping () -> Void) {
        let t = Date()
        guard left > Self.need else {
            report.check(Self.row, false, notRun: true,
                         "not run: \(Int(left)) s of the self-test's budget left, the row needs \(Int(Self.need))")
            return done()
        }
        let settle = RigPluginFolderWatch.settle, slow = RigPluginFolderWatch.slowSettle, poll = RigPluginCatalogHost.quietPoll
        RigPluginFolderWatch.settle = 0.3
        RigPluginFolderWatch.slowSettle = 0.5
        RigPluginCatalogHost.quietPoll = 0.1
        plugins.updateBusy = { [weak self] _ in self?.busy ?? false }
        let finish = { [self] in
            http.stop()
            for id in [Self.free, Self.signed] { plugins.remove(id) { _ in } }
            plugins.updateBusy = busyBefore
            plugins.catalog = nil
            catalog = nil
            RigPluginKeys.removeTestKeys()
            RigPluginFolderWatch.settle = settle
            RigPluginFolderWatch.slowSettle = slow
            RigPluginCatalogHost.quietPoll = poll
            let ms = (Date().timeIntervalSince(t) * 10000).rounded() / 10
            report.check(Self.row, bad.isEmpty, ms: ms, bad.isEmpty
                ? "unsigned, from its folder: off at first, then staged while a plugin plays and installed after it, running "
                    + "again; one asking for more waits; signed, from a folder: the catalogue's next version by itself, "
                    + "only offered with the switch off"
                : bad.joined(separator: "; "))
            done()
        }
        http.start { [self] port in
            guard port > 0 else {
                bad.append("the loopback server could not start")
                return finish()
            }
            stepFolder(port) { [self] in stepCatalogue(port) { finish() } }
        }
    }

    // MARK: steps

    private func stepFolder(_ port: UInt16, _ next: @escaping () -> Void) {
        let pub = key.publicKey.rawRepresentation.base64EncodedString()
        let c = RigPluginCatalogHost(plugins: plugins, persist: false, env: [
            "RIG_PLUGIN_CATALOG": index.path, "RIG_PLUGIN_DOWNLOAD_BASE": "http://127.0.0.1:\(port)",
            "RIG_PLUGIN_TEST_KEY": "\(Self.keyId):\(pub)",
        ])
        c.host = host
        c.updatesEnabled = { true }
        c.quietForTest = { [weak self] in self?.quiet ?? false }
        catalog = c
        plugins.catalog = c
        write(Self.free, "1.0.0")
        plugins.install(from: dir(Self.free)) { [self] r in
            guard case .success = r else {
                bad.append("the folder plugin did not install: \(r)")
                return next()
            }
            allow(Self.free)
            _ = plugins.start(Self.free, user: true)
            wait("it started", { self.ran(Self.free, "1.0.0") }) { [self] in
                if item(Self.free)?["autoUpdate"] as? Bool != false || item(Self.free)?["updatesFrom"] as? String != "folder" {
                    bad.append("the switch at first: \(item(Self.free)?["autoUpdate"] ?? "nil")")
                }
                write(Self.free, "1.1.0")
                quiet = true
                c.checkFolders()
                after(0.6) { [self] in
                    if version(Self.free) != "1.0.0" { bad.append("switch off: it was updated") }
                    busy = true // as while a plugin plays
                    plugins.handle("pluginSetAutoUpdate", ["id": Self.free, "on": true]) { [self] r, _ in
                        if (r as? [String: Any])?["ok"] as? Bool != true { bad.append("the switch answered \(r ?? "nil")") }
                    }
                    wait("1.1.0 staged", { self.update(Self.free)?["pending"] as? Bool == true }) { [self] in
                        after(0.4) { [self] in
                            if version(Self.free) != "1.0.0" { bad.append("installed while a plugin played") }
                            busy = false
                            wait("1.1.0 running", { self.ran(Self.free, "1.1.0") }) { [self] in
                                if !plugins.store.isEnabled(Self.free) { bad.append("1.1.0 is off") }
                                stepAsk(next)
                            }
                        }
                    }
                }
            }
        }
    }

    private func stepAsk(_ next: @escaping () -> Void) {
        host.webView.callAsyncJavaScript("""
            for (let i = 0; i < 40; i += 1) {
              if (/updated to version 1\\.1\\.0\\./.test(document.body.textContent)) return true;
              await new Promise((r) => setTimeout(r, 50));
            }
            return false;
            """, arguments: [:], in: nil, in: .page) { [self] r in
            if case .success(let v) = r, v as? Bool == true {} else { bad.append("no notice on the page: \(r)") }
            write(Self.free, "1.2.0", perms: ["notify": true, "actions": ["panic"]])
            catalog?.checkFolders()
            wait("1.2.0 asks", { self.update(Self.free)?["needsApproval"] as? Bool == true }) { [self] in
                if version(Self.free) != "1.1.0" || plugins.runner(Self.free)?.state != .running {
                    bad.append("a version asking for more: \(version(Self.free)) is installed")
                }
                // another plugin in that folder
                write(Self.free, "1.3.0", id: "org.selftest.autoother")
                catalog?.checkFolders()
                after(0.6) { [self] in
                    if version(Self.free) != "1.1.0" { bad.append("another id was taken") }
                    next()
                }
            }
        }
    }

    private func stepCatalogue(_ port: UInt16, _ next: @escaping () -> Void) {
        let id = Self.signed
        // 1.1.0 and 1.2.0 as the catalogue's packages; 1.0.0 stays in the folder it is added from
        var zips: [String: [String: Any]] = [:]
        for v in ["1.1.0", "1.2.0"] {
            write(id, v, sign: true)
            let z = tmp.appendingPathComponent("\(v).zip")
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
            p.arguments = ["-c", "-k", "--norsrc", "--noextattr", dir(id).path, z.path]
            try? p.run()
            p.waitUntilExit()
            guard let d = try? Data(contentsOf: z) else {
                bad.append("no package \(v)")
                return next()
            }
            http.set("/\(v).zip", d)
            zips[v] = ["url": "http://127.0.0.1:\(port)/\(v).zip", "sha256": RigPluginFiles.sha256Hex(d), "size": d.count]
        }
        write(id, "1.0.0", sign: true)
        writeIndex(1, "1.1.0", zips["1.1.0"]!)
        plugins.install(from: dir(id)) { [self] r in
            guard case .success(let p) = r, p.signed else {
                bad.append("the signed folder plugin did not install: \(r)")
                return next()
            }
            allow(id)
            catalog?.refresh(reason: "self-test")
            wait("the catalogue's 1.1.0", { self.version(id) == "1.1.0" && self.plugins.store.isEnabled(id) }) { [self] in
                let i = item(id)
                if i?["signed"] as? Bool != true || i?["fromFolder"] as? Bool != false || i?["autoUpdate"] as? Bool != true
                    || (i?["lastUpdate"] as? [String: Any])?["version"] as? String != "1.1.0" {
                    bad.append("after the update: \(i ?? [:])")
                }
                plugins.handle("pluginSetAutoUpdate", ["id": id, "on": false]) { _, _ in }
                writeIndex(2, "1.2.0", zips["1.2.0"]!)
                catalog?.refresh(reason: "self-test") { [self] in
                    after(0.5) { [self] in
                        if version(id) != "1.1.0" || update(id)?["version"] as? String != "1.2.0"
                            || update(id)?["pending"] as? Bool != false {
                            bad.append("switch off: \(version(id)), offered \(update(id) ?? [:])")
                        }
                        next()
                    }
                }
            }
        }
    }

    // MARK: helpers

    private func item(_ id: String) -> [String: Any]? {
        (plugins.list()["plugins"] as? [[String: Any]])?.first { $0["id"] as? String == id }
    }
    private func update(_ id: String) -> [String: Any]? { item(id)?["update"] as? [String: Any] }
    private func version(_ id: String) -> String { item(id)?["version"] as? String ?? "none" }
    private func ran(_ id: String, _ v: String) -> Bool {
        plugins.runner(id)?.state == .running && plugins.runner(id)?.logs.contains { $0.hasPrefix("up \(v)") } == true
    }

    private func after(_ s: TimeInterval, _ f: @escaping () -> Void) {
        DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: f)
    }

    private func wait(_ what: String, _ ok: @escaping () -> Bool, _ next: @escaping () -> Void) {
        let end = Date().addingTimeInterval(max(0, min(4, left)))
        func tick() {
            if ok() { return next() }
            if Date() >= end {
                bad.append("no “\(what)” in 4 s: \(item(Self.free)?["update"] ?? "-"), \(item(Self.signed)?["update"] ?? "-")")
                return next()
            }
            after(0.03, tick)
        }
        tick()
    }

    /// The plugin's folder with version `v` in it (`id`: what its manifest says it is).
    private func write(_ at: String, _ v: String, id: String? = nil, perms: [String: Any] = ["notify": true],
                       sign: Bool = false) {
        let id = id ?? at, d = dir(at)
        let m: [String: Any] = [
            "api": "1.0", "id": id, "name": "Selftest Auto", "version": v, "kind": "integration",
            "minRig": plugins.rigVersion, "entry": "main.js", "author": "Worship Rig self-test", "license": "MIT",
            "permissions": perms, "integration": [String: Any](),
        ]
        let js = (RigSelfTestPlugins.prelude + "onWelcome = () => log('up @VERSION@');\nhello();\n// \(UUID().uuidString)\n")
            .replacingOccurrences(of: "@ID@", with: id).replacingOccurrences(of: "@VERSION@", with: v)
        do {
            try? FileManager.default.removeItem(at: d)
            try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
            let md = try JSONSerialization.data(withJSONObject: m, options: [.sortedKeys])
            try Data(js.utf8).write(to: d.appendingPathComponent("main.js"))
            try md.write(to: d.appendingPathComponent("manifest.json"))
            guard sign else { return }
            let files = ["main.js": RigPluginFiles.sha256Hex(Data(js.utf8)), "manifest.json": RigPluginFiles.sha256Hex(md)]
            guard let msg = RigPluginSignature.message(id: id, version: v, files: files) else { return }
            try JSONSerialization.data(withJSONObject: [
                "alg": "ed25519", "keyId": Self.keyId, "files": files,
                "sig": try key.signature(for: msg).base64EncodedString(),
            ] as [String: Any]).write(to: d.appendingPathComponent(RigPluginSignature.fileName))
        } catch { bad.append("write \(at) \(v): \(error)") }
    }

    private func writeIndex(_ seq: Int, _ v: String, _ zip: [String: Any]) {
        var o: [String: Any] = ["seq": seq, "generated": "2026-12-22T00:00:00Z", "keyId": Self.keyId, "plugins": [
            ["id": Self.signed, "name": "Selftest Auto", "version": v, "minRig": plugins.rigVersion, "description": "",
             "kind": "integration", "zip": zip],
        ]]
        guard let canon = RigCanonicalJSON.encode(o), let sig = try? key.signature(for: canon) else { return }
        o["sig"] = sig.base64EncodedString()
        try? JSONSerialization.data(withJSONObject: o).write(to: index, options: [.atomic])
    }
}

/// Files over HTTP on 127.0.0.1, one GET a connection, whole or the one part it asks for (Range: bytes=a-b).
final class RigSelfTestFiles {
    private let queue = DispatchQueue(label: "rig.selftest.files")
    private var files: [String: Data] = [:]
    private var listener: NWListener?

    func set(_ path: String, _ d: Data) { queue.sync { files[path] = d } }
    private var asked: [String: Int] = [:]
    /// How often `path` was fetched.
    func hits(_ path: String) -> Int { queue.sync { asked[path] ?? 0 } }
    private var gone: [String: Int] = [:]
    /// How many bytes of `path` went out.
    func bytes(_ path: String) -> Int { queue.sync { gone[path] ?? 0 } }

    /// `done` on the main queue with the port, 0 when it could not start.
    func start(_ done: @escaping (UInt16) -> Void) {
        let p = NWParameters.tcp
        p.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        guard let l = try? NWListener(using: p) else { return done(0) }
        listener = l
        var told = false
        l.stateUpdateHandler = { s in
            let port: UInt16
            switch s {
            case .ready: port = l.port?.rawValue ?? 0
            case .failed, .cancelled: port = 0
            default: return
            }
            if told { return }
            told = true
            DispatchQueue.main.async { done(port) }
        }
        l.newConnectionHandler = { [weak self] c in
            guard let self else { return c.cancel() }
            c.start(queue: self.queue)
            self.head(c, Data())
        }
        l.start(queue: queue)
    }

    func stop() { listener?.cancel() }

    private func head(_ c: NWConnection, _ got: Data) {
        c.receive(minimumIncompleteLength: 1, maximumLength: 16384) { [weak self] d, _, end, err in
            guard let self, err == nil, got.count < 65536 else { return c.cancel() }
            let all = got + (d ?? Data())
            guard all.range(of: Data("\r\n\r\n".utf8)) != nil else { return end ? c.cancel() : self.head(c, all) }
            let text = String(decoding: all, as: UTF8.self)
            let path = text.split(separator: " ").dropFirst().first.map(String.init) ?? ""
            var body = self.files[path], how = body == nil ? "404 Not Found" : "200 OK"
            if let b = body, let r = text.range(of: #"(?i)\r\nrange: bytes=\d+-\d+"#, options: .regularExpression) {
                let n = text[r].split(separator: "=")[1].split(separator: "-").compactMap { Int($0) }
                if n.count == 2, n[0] <= n[1], n[1] < b.count {
                    how = "206 Partial Content\r\nContent-Range: bytes \(n[0])-\(n[1])/\(b.count)"
                    body = b.subdata(in: n[0]..<(n[1] + 1))
                }
            }
            self.asked[path, default: 0] += 1
            self.gone[path, default: 0] += body?.count ?? 0
            var out = Data(("HTTP/1.1 \(how)\r\nContent-Length: \(body?.count ?? 0)\r\n"
                + "Connection: close\r\n\r\n").utf8)
            out.append(body ?? Data())
            c.send(content: out, completion: .contentProcessed { _ in c.cancel() })
        }
    }
}
#endif
