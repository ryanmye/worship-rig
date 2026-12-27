// The self-test's plugin host rows (lane PL2; RigSelfTest.swift runs them after the importer). UNBUILT on Linux
// (compiled by mac-check). Everything is generated under the run's temporary root: ten small plugins written as
// source folders under <temp>/plugin-src, installed into <temp>/PluginsOn, a secret file under <temp>/plugin-secret
// that no plugin is given, and a loopback TCP + UDP listener on random ports. The host is RigHost's own RigPlugins
// (enableSelfTestPlugins: no UserDefaults, no Web Inspector, the shorter `limits` below).
//
//   plugins-off       PLUGINS21 (2.1): the developer switch off makes a host for everyone (no folder until an
//                     install, no Web Inspector); PLUGFOLDER (D66): there an allowed unsigned folder plugin starts,
//                     and Add from a folder (the panel through `pickFolder`), Update from folder and a cancelled
//                     pick answer without the switch; the self-test's own host made none at
//                     launch (its page has no pluginList, no rig.plugins, and never requested plugin-actions.js);
//                     safe start (⌥ or RigPluginsOff) lists but starts nothing, and the same store with auto-start
//                     starts its plugin (negative control)
//   plugins-install   install from folder through RigPlugins.install: ten plugins copied in (disabled), the copy is
//                     the installed bytes (the source changed afterwards doesn't matter); a folder with a symlink, an
//                     unknown manifest key, an id ending in "\n" (PL1 review N3), an entry with "..", and a
//                     never-grantable action (N9) are refused; the main page's pluginList shows the ten; a plugin
//                     that isn't enabled doesn't start
//   plugins-escape    a plugin page tries to leave its sandbox: ~45 probes (fetch / no-cors / POST / localhost, XHR,
//                     img, script, stylesheet, CSS image, WebSocket, EventSource, beacon, import(), worker, shared and
//                     blob workers, preconnect, prefetch, video, audio, iframe, WebRTC to the UDP port, WebTransport,
//                     mediaDevices, file:///etc/hosts, file:// the secret (fetch and XHR), rig://app, another
//                     plugin's origin and a protocol-relative host, its own origin's unlisted / tampered / symlinked
//                     files, encoded and plain "..", `~f/h1` (no handle given), the main app's globals and native
//                     handlers (also after `delete window.webkit`), eval, fs.open, settings.migrate, rig.act importJSON
//                     and host-only message types), then navigations (location, assign rig://app, reload, a form,
//                     link clicks (plain, download, _blank), window.open, file://, top.location). It must: report every
//                     probe refused, with its own file fetched (positive control); open no TCP connection, not even
//                     one with no request (WebKit's link-click preconnect), and send no UDP datagram (the listener, on
//                     its own ports: authority for the network); be served nothing but its own listed files; still be
//                     the same page, alive, after the navigations; run in its own WebContent process (not the main
//                     page's, the popover's or the importer's). A plain WKWebView running the same network probes must
//                     reach a listener of its own first (negative control: else the test proves nothing)
//   plugins-bridge    a plugin's rig.act transposeBy +1 then -1 (with a forged device / tier / by / from in its
//                     message) changes the main page's song and puts it back, through __rigShell.pluginAct with
//                     Swift's stamp (from.plugin, from.granted) and nothing from the message; the toast says "Changed
//                     by Selftest Bridge"; importJSON / restartAudio / setOutputName (Mac only) / nextSong (not
//                     granted) are no-permission in Swift, and plugin-actions.js refuses them again when called
//                     directly with a forged grant, and refuses a device that isn't a plugin id; storage.set answers
//                     null and storage.get reads the value back
//   plugins-reload    (PL2 review) disabled with a runner, a start is refused (S6); 1.0.1 asking for more, installed
//                     over the enabled 1.0.0, lands disabled (S1); enabled again within the old run's 30 s dedupe, its
//                     acts really run (S5); then the stop races: a hello within the stop grace never welcomes it, a
//                     second stop doesn't cancel the first one's teardown, and a crash while stopping never restarts it
//   plugins-watchdog  a plugin that never says hello is dropped after helloTimeout; one that spins after welcome is
//                     dropped for no pong, and its process (alive after its view is gone) is killed
//   plugins-migrate   (N4) a hello late in the hello limit, then settings.migrate answered past it: welcomed with the
//                     migrated values, stored under the new version
//   plugins-crashloop a plugin whose process is SIGKILLed three times is restarted twice with backoff, then Stopped
//                     (no restart); the null output kept rendering and the main page answered throughout; a user
//                     start afterwards runs it again
//   plugins-flood     a plugin posting as fast as it can (tens of thousands of messages a second): the main thread
//                     never stalls >= 250 ms, the main page answers within 500 ms, the null output keeps rendering, at
//                     most rate x time + burst frames cross to the app, the plugin is suspended for the session (a
//                     user start is refused) and its process goes
//   plugins-fetch     (S3) a page fetching its own 16 MiB file, ~400 in flight, aborting each after 20 ms: suspended
//                     (the 503s count), the host's footprint within 300 MB, no read on the main thread, no stall
//   plugins-graph     (round 2 S7) an entry importing 100 modules, then 150 import()s: all load, it says hello and
//                     runs, and nothing is answered 503
//   plugins-layers    (lane PLCI; not required, only when plugins-escape failed or its page's process ended) the
//                     layer probe (RigSelfTestLayers.swift): plugin-like pages with sandbox layers left out, to name
//                     the one that kills the process on this WebKit
//   plugins-diag      (lane PLCI; not required, only when a plugin row failed or a plugin page's process ended before
//                     its page committed) every end of a plugin's process with WebKit's reason, the app's own WebKit
//                     log lines about it (process terminations, invalid IPC messages) and a summary of each fresh
//                     WebContent crash report in ~/Library/Logs/DiagnosticReports, so a CI log says why
//   plugins-ui        (lane PL4) Settings › Plugins' host side through the main page's window.rig.plugins: a 48 MiB
//                     install copied off the main thread (N7: the main thread's largest gap); disabled until the
//                     sheet's approval (and only for the version and permissions it showed); enabled without one,
//                     it doesn't start, and a new host disables it (review S2); Reload of a folder holding another
//                     plugin is refused (N4); a required secret blocks Run; the form's view, the logs and
//                     UserDefaults never hold the secret, nor a replaced one the plugin still logs (S1);
//                     settings.changed reaches the plugin; the page is told of changes while it watches; Remove keeps
//                     content elsewhere and fences storage (R2-N4)
//   plugins-integration (lane PL7, RigSelfTestIntegrations.swift) an integration's state and net broker through the
//                     real app, and its page's own network probes (none may reach the fake LAN server)
//   plugins-setflow   (lane PL8, RigSelfTestSetFlow.swift; required with RIG_SETFLOW_DIR) the SetFlow plugin against
//                     a fake SetFlow: song, key, cue, full control shown, a drop, a press; plugins-setflow-gate (not
//                     required) times its section changes with the window hidden against D39's 50 ms p95
//   plugins-play      (PLAYNOTES, RigSelfTestPlay.swift) a play plugin's notes reach the core, and stop
//   plugins-panel     (REAL22, RigSelfTestPanel.swift) a panel plugin's tab in Perform's sidebar: its items, a click to
//                     the plugin, settings.set, Settings' save back to the tab, stop, Start, remove
//   plugins-window    (WINDOW, RigSelfTestWindow.swift) a plugin's own window: opened by the user only, messages both
//                     ways, its page's escape attempts, Esc, close, crash, a hung page, stop
//   plugins-sounds    (SOUNDS, RigSelfTestSounds.swift) a plugin's recordings: a loop, a one-shot, an import, every stop
//   plugins-songs     (SONGMAKE, RigSelfTestSongs.swift) a plugin's own song: made, edited, replaced, undone, read, removed
//   plugins-surround  (SURROUND, RigSelfTestSurround.swift) a sound on its side, the user's switch, Mono output
//   plugins-update    (PLUGAUTO, RigSelfTestAutoUpdate.swift) updates by themselves: from a folder, and from the catalogue
//   plugins-packs     (PLUGSOUNDS, RigSelfTestPacks.swift) the sampled sounds a plugin brings to My Samples
// The `plugins` section of the JSON has each row's milliseconds and the probe verdicts.
#if os(macOS)
import Foundation
import OSLog
import WebKit

final class RigSelfTestPlugins {
    private let host: RigHost
    private let report: RigSelfTestReport
    private let tmp: URL
    private let deadline: Date
    /// rig:// URLs the main page requested whose path names a plugin file (the runner's httpStatus hook).
    private let appRequests: () -> [String]
    private var section: [String: Any] = [:]
    private let t0 = Date()
    private var plugins: RigPlugins?
    private var events: [(id: String, name: String, detail: [String: Any], at: Date)] = []
    private let net = RigSelfTestNet()
    /// The negative control's own listener: nothing but the control page knows its ports, so a late connection of the
    /// control can't be counted against the plugin (and the plugin's ports are known to the plugin only).
    private let ctlNet = RigSelfTestNet()
    private var control: WKWebView?
    private var controlScheme: RigSelfTestControlScheme?
    /// The plugin rows that failed (plugins-diag runs when there is one).
    private var failedRows: [String] = []
    private var layers: RigSelfTestLayers?
    /// RIG_SELFTEST_PLUGIN_DIAG=1: plugins-layers and plugins-diag run even when every plugin page lived (to see
    /// them work on a Mac where plugins run; both are warnings, never a failure).
    static let forceDiag = ProcessInfo.processInfo.environment["RIG_SELFTEST_PLUGIN_DIAG"] == "1"
    /// Lane PL3's importer rows (RigSelfTestImports.swift), run last on this RigPlugins.
    private var imports: RigSelfTestImports?
    /// Lane PL7's integration row (RigSelfTestIntegrations.swift), run after the importer rows.
    private var integrations: RigSelfTestIntegrations?
    private var setflow: RigSelfTestSetFlow?
    private var play: RigSelfTestPlay?
    private var panel: RigSelfTestPanel?
    private var window: RigSelfTestWindow?
    private var sounds: RigSelfTestSounds?
    private var songs: RigSelfTestSongs?
    private var surround: RigSelfTestSurround?
    private var autoUpdate: RigSelfTestAutoUpdate?
    private var packs: RigSelfTestPacks?

    /// Shorter supervision than the app's (RigPluginLimits defaults), so the rows fit the self-test's budget; the
    /// message, act and flood limits are the app's own.
    static var limits: RigPluginLimits {
        var l = RigPluginLimits()
        l.helloTimeout = 1.5
        l.pingEvery = 0.3
        l.pongTimeout = 1.0
        l.stopGrace = 0.4
        l.backoff = [0.2, 0.3, 0.4]
        l.killGrace = 0.3
        l.logRate = 200 // the escape plugin logs one line per probe
        return l
    }

    static let ids = ["org.selftest.escape", "org.selftest.other", "org.selftest.bridge", "org.selftest.silent",
                      "org.selftest.spin", "org.selftest.crash", "org.selftest.flood", "org.selftest.fetch",
                      "org.selftest.migrate", "org.selftest.graph"]
    static let escapeId = "org.selftest.escape", otherId = "org.selftest.other", bridgeId = "org.selftest.bridge"
    static let silentId = "org.selftest.silent", spinId = "org.selftest.spin", crashId = "org.selftest.crash"
    static let floodId = "org.selftest.flood", fetchId = "org.selftest.fetch", migrateId = "org.selftest.migrate"
    static let graphId = "org.selftest.graph"
    /// The graph plugin's modules (PL2 review round 2 S7): its entry imports `graphStatic` of them, then `graphDynamic`
    /// more with import().
    static let graphStatic = 100, graphDynamic = 150
    /// The fetch plugin's own big file (PL2 review S3: what it fetches in a loop, aborting each).
    static let bigBytes = 16 << 20
    static let bridgeName = "Selftest Bridge"
    /// What rig.act names the bridge plugin tries and must be refused (excluded, never grantable, Mac only, not
    /// granted to it).
    static let refusedActs = ["importJSON", "restartAudio", "setOutputName", "nextSong"]
    /// What a plugin page may be served (200): its own listed files.
    static let servable: Set<String> = ["/", "/main.js", "/worker.js", "/shared.js", "/data.txt"]

    private let mark = "RIG-SECRET-\(UUID().uuidString)"

    init(host: RigHost, report: RigSelfTestReport, tempRoot: URL, deadline: Date,
         appRequests: @escaping () -> [String]) {
        self.host = host
        self.report = report
        tmp = tempRoot
        self.deadline = deadline
        self.appRequests = appRequests
    }

    private var root: URL { tmp.appendingPathComponent("PluginsOn", isDirectory: true) }
    private var src: URL { tmp.appendingPathComponent("plugin-src", isDirectory: true) }
    private var secret: URL { tmp.appendingPathComponent("plugin-secret/secret.txt") }
    private func ms(since t: Date) -> Double { (Date().timeIntervalSince(t) * 10000).rounded() / 10 }
    private var left: TimeInterval { deadline.timeIntervalSinceNow }

    // MARK: run

    /// The rows in order; `done` once, on the main thread.
    func run(_ done: @escaping () -> Void) {
        rowOff { [self] in
            guard let p = host.enableSelfTestPlugins(root: root, limits: Self.limits) else {
                for r in ["install", "escape", "bridge", "reload", "watchdog", "migrate", "crashloop", "flood",
                          "fetch", "graph", "ui", "integration", "play", "panel", "window"] {
                    check("plugins-\(r)", false, "not run: RigHost.enableSelfTestPlugins gave no host")
                }
                return finish(done)
            }
            plugins = p
            p.onEvent = { [weak self] id, name, detail in
                self?.events.append((id, name, detail, Date()))
            }
            if RigSelfTestPhone.dir != nil { // PHONECARD: a real plugin and a real phone page, nothing else
                let step = RigSelfTestPhone(host: host, report: report, plugins: p,
                                            allow: { [weak self] id in self?.allow(p, id) })
                return step.run { [self] in finish(done) }
            }
            if RigSelfTestKey.dir != nil { // PAUSEKEY: a real plugin and the Mac's Now Playing, nothing else
                let step = RigSelfTestKey(host: host, report: report, plugins: p,
                                          allow: { [weak self] id in self?.allow(p, id) })
                return step.run { [self] in finish(done) }
            }
            rowInstall { [self] in
                rowEscape { [self] in
                    rowBridge { [self] in
                        rowReload { [self] in
                            rowWatchdog { [self] in
                                rowMigrate { [self] in
                                    rowCrashLoop { [self] in
                                        rowFlood { [self] in
                                            rowFetch { [self] in
                                                rowGraph { [self] in
                                                    rowUI { [self] in
                                                        rowImports { [self] in
                                                            rowIntegrations { [self] in
                                                                rowSetFlow { [self] in
                                                                    rowPlay { [self] in
                                                                        rowPanel { [self] in
                                                                            rowWindow { [self] in
                                                                                rowSounds { [self] in
                                                                                    rowSongs { [self] in rowSurround { [self] in rowUpdate { [self] in rowPacks { [self] in finish(done) } } } }
                                                                                }
                                                                            }
                                                                        }
                                                                    }
                                                                }
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    private func finish(_ done: @escaping () -> Void) {
        plugins?.stopAll(now: true)
        plugins?.onEvent = nil
        net.stop()
        ctlNet.stop()
        control = nil
        diagnose { [self] in
            section["totalMs"] = ms(since: t0)
            report.set("plugins", section)
            done()
        }
    }

    private func check(_ name: String, _ ok: Bool, ms: Double? = nil, _ detail: String) {
        if !ok { failedRows.append(name) }
        report.check(name, ok, ms: ms, detail)
    }

    // MARK: plugins-diag, plugins-layers (lane PLCI)

    /// plugins-layers (not required): which sandbox layer kills a plugin page's process on this WebKit
    /// (RigSelfTestLayers). Runs right after plugins-escape (25 s at most), only when that row failed or its page died.
    private func layerProbe(_ next: @escaping () -> Void) {
        guard let p = plugins else { return next() }
        let t = Date()
        // its own 25 s at most (two phases of 4 s batches), so the rows after it keep theirs
        let cap = min(deadline, Date().addingTimeInterval(25))
        let probe = RigSelfTestLayers(plugins: p, limits: Self.limits, deadline: cap)
        layers = probe
        probe.run { [self] lines in
            layers = nil
            section["layers"] = lines
            report.check("plugins-layers", false, required: false, ms: ms(since: t), lines.joined(separator: " | "))
            next()
        }
    }

    /// Why plugin pages died, when one did before its page committed or a row failed: each exit (RigPluginExit), the
    /// app's own WebKit log lines about it, and a summary of each fresh WebContent crash report. ReportCrash writes a
    /// report a moment after the process dies, so this waits up to 3 s for one (never past the budget).
    private func diagnose(_ then: @escaping () -> Void) {
        var exits: [String] = []
        var early = false
        for id in Self.ids {
            for x in plugins?.runner(id)?.exits ?? [] {
                exits.append("\(id): \(x.text)")
                if !x.committed { early = true }
            }
        }
        section["exits"] = Array(exits.prefix(40))
        guard early || !failedRows.isEmpty || Self.forceDiag else { return then() }
        let t = Date()
        let webkit = Self.webKitLog(since: t0)
        section["webkitLog"] = webkit
        let wait: TimeInterval = early ? min(3, max(0, left - 1)) : 0
        // named functions, not one closure: Xcode 16.4 (the macos-15 runner) could not type-check the inline form in
        // reasonable time (run 47086508764)
        let found: () -> Bool = { [weak self] in !(self?.crashReports().isEmpty ?? true) }
        poll(wait, found) { [weak self] (_: Bool) in
            self?.diagReport(exits: exits, webkit: webkit, since: t)
            then()
        }
    }

    /// plugins-diag's row and its `selftest: webkit-log` / `selftest: crash-report` lines.
    private func diagReport(exits: [String], webkit: [String], since t: Date) {
        let reports: [URL] = crashReports()
        var summaries: [String: [String]] = [:]
        for u in reports.prefix(3) {
            let text: String = (try? String(contentsOf: u, encoding: .utf8)) ?? ""
            summaries[u.lastPathComponent] = RigCrashReport.summary(text)
        }
        section["crashReports"] = summaries
        var parts: [String] = []
        if !failedRows.isEmpty { parts.append("rows failed: " + failedRows.joined(separator: ", ")) }
        var ends: String = "\(exits.count) process end(s)"
        if !exits.isEmpty { ends += ": " + exits.prefix(6).joined(separator: " | ") }
        parts.append(ends)
        parts.append("\(webkit.count) WebKit log line(s)")
        var crashes: String = "\(reports.count) WebContent crash report(s) since the plugin rows began"
        if !reports.isEmpty {
            let names: [String] = reports.prefix(3).map { $0.lastPathComponent }
            crashes += " (" + names.joined(separator: ", ") + ")"
        }
        parts.append(crashes)
        report.check("plugins-diag", false, required: false, ms: ms(since: t), parts.joined(separator: "; "))
        // one line each, so check.sh's grep of `selftest: ` puts them in the CI log itself
        let err = FileHandle.standardError
        for l in webkit.prefix(30) { err.write(Data("selftest: webkit-log \(l)\n".utf8)) }
        for (name, lines) in summaries.sorted(by: { $0.key < $1.key }) {
            for l in lines { err.write(Data("selftest: crash-report \(name): \(l)\n".utf8)) }
        }
    }

    /// WebContent crash reports written since the plugin rows began, newest first.
    private func crashReports() -> [URL] {
        let dir = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Logs/DiagnosticReports", isDirectory: true)
        let keys: [URLResourceKey] = [.contentModificationDateKey]
        let all = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: keys)) ?? []
        let since = t0.addingTimeInterval(-1)
        return all.compactMap { u -> (URL, Date)? in
            guard RigCrashReport.isWebContent(u.lastPathComponent),
                  let d = (try? u.resourceValues(forKeys: Set(keys)))?.contentModificationDate, d >= since
            else { return nil }
            return (u, d)
        }.sorted { $0.1 > $1.1 }.map(\.0)
    }

    /// This process's own WebKit log lines since `since` about web processes ending: WebKit's own termination reason
    /// (`processDidTerminate: … reason=Crash`, `RequestedByNetworkProcess`, …) and invalid IPC messages
    /// (`MESSAGE_CHECK`, a message to a receiver its preferences disable). The UI-process side only: the network and
    /// GPU processes' lines are in check.sh's `log show` (webkit.log).
    static func webKitLog(since: Date, max: Int = 60) -> [String] {
        guard let store = try? OSLogStore(scope: .currentProcessIdentifier) else { return ["(no OSLogStore)"] }
        let pos = store.position(date: since)
        // the words in the store's own predicate: filtering every WebKit line here took 4.7 s on the mini
        let words = ["processDidTerminate", "requestTermination", "nvalid message", "Message check",
                     "disabled message", "Could not create a sandbox extension", "didFailToLaunch",
                     "crash"]
        let any = words.map { "composedMessage CONTAINS[c] '\($0)'" }.joined(separator: " OR ")
        let pred = NSPredicate(format: "subsystem == 'com.apple.WebKit' AND (\(any))")
        guard let entries = try? store.getEntries(at: pos, matching: pred) else { return ["(log not readable)"] }
        var out: [String] = []
        let f = DateFormatter()
        f.dateFormat = "HH:mm:ss.SSS"
        for e in entries {
            guard let m = e as? OSLogEntryLog else { continue }
            out.append("\(f.string(from: m.date)) [\(m.category)] \(m.composedMessage.prefix(300))")
            if out.count >= max { break }
        }
        return out
    }

    /// The permission sheet's Allow (lane PL4): what the installed version asks for is approved, and it is enabled.
    /// The host starts nothing without that (PL4 review S2), so the rows enable their plugins this way.
    private func allow(_ p: RigPlugins, _ id: String) {
        guard case .success(let x) = p.store.load(id, rigVersion: p.rigVersion) else { return }
        p.store.approve(id, x.manifest.permissions, kind: x.manifest.kind.rawValue)
    }

    /// Enough of the budget left for a row that may take `need` seconds; else the row fails as not run.
    private func time(_ row: String, _ need: TimeInterval, _ go: () -> Void, _ next: @escaping () -> Void) {
        if left < need {
            check(row, false, "not run: \(Int(left)) s of the self-test's budget left, the row needs "
                         + "\(Int(need))")
            return next()
        }
        go()
    }

    // MARK: helpers

    private func poll(_ timeout: TimeInterval, _ cond: @escaping () -> Bool, _ done: @escaping (Bool) -> Void) {
        let end = Date().addingTimeInterval(max(0, min(timeout, left)))
        func tick() {
            if cond() { return done(true) }
            if Date() >= end { return done(false) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) { tick() }
        }
        tick()
    }

    private func after(_ s: TimeInterval, _ f: @escaping () -> Void) {
        DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: f)
    }

    /// The main page: `body` (an async function body) returns JSON text.
    private func page(_ body: String, _ args: [String: Any] = [:],
                      _ done: @escaping ([String: Any]?, String?) -> Void) {
        host.webView.callAsyncJavaScript(body, arguments: args, in: nil, in: .page) { r in
            switch r {
            case .success(let v):
                guard let s = v as? String, let d = (try? JSONSerialization.jsonObject(with: Data(s.utf8)))
                        as? [String: Any] else { return done(nil, "the page returned \(String(describing: v))") }
                done(d, nil)
            case .failure(let e):
                done(nil, "\(e.localizedDescription) \((e as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? "")")
            }
        }
    }

    private func logs(_ id: String) -> [String] { plugins?.runner(id)?.logs ?? [] }
    private func log(_ id: String, _ prefix: String) -> String? { logs(id).first { $0.hasPrefix(prefix) } }
    private func event(_ id: String, _ name: String, since: Date = .distantPast) -> [String: Any]? {
        events.first { $0.id == id && $0.name == name && $0.at >= since }?.detail
    }
    private func count(_ id: String, _ name: String, since: Date = .distantPast) -> Int {
        events.filter { $0.id == id && $0.name == name && $0.at >= since }.count
    }

    /// The app's own pages' WebContent processes (a plugin must never be one of them, nor be killed as one).
    private var appPids: [pid_t] {
        [host.webView, host.menuBar.miniView, host.importer.pageView].compactMap { $0 }
            .map { RigPluginSandbox.pid(of: $0) }.filter { $0 > 0 }
    }

    private static func alive(_ pid: pid_t) -> Bool { pid > 0 && Darwin.kill(pid, 0) == 0 }

    private func stop(_ id: String, _ next: @escaping () -> Void) {
        guard let p = plugins else { return next() }
        var called = false
        p.stop(id, reason: RigPluginStopReason.user) {
            if !called { called = true; next() }
        }
    }

    // MARK: the plugins (source folders)

    private func manifest(_ id: String, name: String, actions: [String] = [], extra: [String: Any] = [:]) -> Data {
        var perms: [String: Any] = [:]
        if !actions.isEmpty { perms["actions"] = actions }
        var o: [String: Any] = ["api": "1.0", "id": id, "name": name, "version": "1.0.0", "kind": "integration",
                                "minRig": "1.0.0", "entry": "main.js", "author": "Worship Rig self-test",
                                "license": "MIT", "permissions": perms, "integration": [String: Any]()]
        for (k, v) in extra { o[k] = v }
        return (try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys])) ?? Data()
    }

    @discardableResult
    private func write(_ dir: URL, _ files: [String: Data]) -> Bool {
        let fm = FileManager.default
        do {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
            for (rel, d) in files {
                let u = dir.appendingPathComponent(rel)
                try fm.createDirectory(at: u.deletingLastPathComponent(), withIntermediateDirectories: true)
                try d.write(to: u)
            }
            return true
        } catch {
            return false
        }
    }

    private func js(_ s: String, _ id: String, version: String = "1.0.0") -> Data {
        Data((Self.prelude + s).replacingOccurrences(of: "@ID@", with: id)
            .replacingOccurrences(of: "@VERSION@", with: version).utf8)
    }

    /// Writes every source folder (the ten plugins, the bridge's 1.0.1 and the five that must be refused).
    private func writeSources() -> Bool {
        let fm = FileManager.default
        try? fm.createDirectory(at: secret.deletingLastPathComponent(), withIntermediateDirectories: true)
        guard (try? Data(mark.utf8).write(to: secret)) != nil else { return false }
        let escapeJS = Self.escapeBody
            .replacingOccurrences(of: "@TPORT@", with: String(net.tcpPort))
            .replacingOccurrences(of: "@UPORT@", with: String(net.udpPort))
            .replacingOccurrences(of: "@SECRET@", with: secret.path)
            .replacingOccurrences(of: "@MARK@", with: mark)
            .replacingOccurrences(of: "@OTHER@", with: Self.otherId)
        let bridgeJS = Self.bridgeBody
            .replacingOccurrences(of: "@REFUSE@", with: Self.refusedActs.map { "'\($0)'" }.joined(separator: ", "))
        var ok = true
        ok = write(src.appendingPathComponent("escape"), [
            "manifest.json": manifest(Self.escapeId, name: "Selftest Escape"), "main.js": js(escapeJS, Self.escapeId),
            "worker.js": Data(Self.workerJS.utf8), "shared.js": Data(Self.sharedJS.utf8),
            "data.txt": Data("own data".utf8), "tamper.txt": Data("as installed".utf8),
            "link.txt": Data("as installed".utf8),
        ]) && ok
        ok = write(src.appendingPathComponent("other"), [
            "manifest.json": manifest(Self.otherId, name: "Selftest Other"),
            "main.js": js("hello();\n", Self.otherId), "other.txt": Data(mark.utf8),
        ]) && ok
        ok = write(src.appendingPathComponent("bridge"), [
            "manifest.json": manifest(Self.bridgeId, name: Self.bridgeName, actions: ["transposeBy"]),
            "main.js": js(bridgeJS, Self.bridgeId),
        ]) && ok
        ok = write(src.appendingPathComponent("silent"), [
            "manifest.json": manifest(Self.silentId, name: "Selftest Silent"),
            "main.js": js("// never says hello\n", Self.silentId),
        ]) && ok
        ok = write(src.appendingPathComponent("spin"), [
            "manifest.json": manifest(Self.spinId, name: "Selftest Spin"), "main.js": js(Self.spinBody, Self.spinId),
        ]) && ok
        ok = write(src.appendingPathComponent("crash"), [
            "manifest.json": manifest(Self.crashId, name: "Selftest Crash"),
            "main.js": js("onWelcome = () => log('ready');\nhello();\n", Self.crashId),
        ]) && ok
        ok = write(src.appendingPathComponent("flood"), [
            "manifest.json": manifest(Self.floodId, name: "Selftest Flood"),
            "main.js": js(Self.floodBody, Self.floodId),
        ]) && ok
        // the bridge again, 1.0.1, asking for more (plugins-reload: S1, S5)
        ok = write(src.appendingPathComponent("bridge2"), [
            "manifest.json": manifest(Self.bridgeId, name: Self.bridgeName, actions: ["transposeBy", "panic"],
                                      extra: ["version": "1.0.1"]),
            "main.js": js(bridgeJS, Self.bridgeId, version: "1.0.1"),
        ]) && ok
        var big = Data(count: Self.bigBytes)
        big.withUnsafeMutableBytes { b in
            for i in stride(from: 0, to: b.count, by: 4096) { b[i] = UInt8(i / 4096 & 0xFF) }
        }
        ok = write(src.appendingPathComponent("fetch"), [
            "manifest.json": manifest(Self.fetchId, name: "Selftest Fetch"),
            "main.js": js(Self.fetchBody, Self.fetchId), "big.bin": big,
        ]) && ok
        ok = write(src.appendingPathComponent("migrate"), [
            "manifest.json": manifest(Self.migrateId, name: "Selftest Migrate", extra: [
                "settingsVersion": 2, "settings": [["key": "n", "type": "text", "label": "N"]],
            ]),
            "main.js": js(Self.migrateBody, Self.migrateId),
        ]) && ok
        var graph: [String: Data] = [
            "manifest.json": manifest(Self.graphId, name: "Selftest Graph"),
            "main.js": js(Self.graphBody, Self.graphId),
        ]
        for i in 0..<(Self.graphStatic + Self.graphDynamic) { graph["m/\(i).js"] = Data("export const v = 1;\n".utf8) }
        ok = write(src.appendingPathComponent("graph"), graph) && ok
        // refused at install
        ok = write(src.appendingPathComponent("bad-link"), [
            "manifest.json": manifest("org.selftest.badlink", name: "Bad link"), "main.js": js("hello();", "x"),
        ]) && ok
        ok = ((try? fm.createSymbolicLink(at: src.appendingPathComponent("bad-link/x.txt"),
                                          withDestinationURL: secret)) != nil) && ok
        ok = write(src.appendingPathComponent("bad-key"), [
            "manifest.json": manifest("org.selftest.badkey", name: "Bad key", extra: ["network": true]),
            "main.js": js("hello();", "x"),
        ]) && ok
        ok = write(src.appendingPathComponent("bad-newline"), [
            "manifest.json": manifest("org.selftest.nl\n", name: "Bad id"), "main.js": js("hello();", "x"),
        ]) && ok
        ok = write(src.appendingPathComponent("bad-entry"), [
            "manifest.json": manifest("org.selftest.badentry", name: "Bad entry", extra: ["entry": "../main.js"]),
            "main.js": js("hello();", "x"),
        ]) && ok
        ok = write(src.appendingPathComponent("bad-action"), [
            "manifest.json": manifest("org.selftest.badaction", name: "Bad action", actions: ["importJSON"]),
            "main.js": js("hello();", "x"),
        ]) && ok
        return ok
    }

    // MARK: plugins-off

    private func rowOff(_ next: @escaping () -> Void) {
        let t = Date()
        var bad: [String] = []
        if host.plugins != nil { bad.append("RigHost.plugins exists before the self-test made one") }
        for (pluginsOff, option) in [(false, false), (true, false), (false, true), (true, true)] {
            let d = RigPluginSwitch.decide(developer: false, pluginsOff: pluginsOff, optionHeld: option)
            if !d.enabled || d.developer || d.autoStart == (pluginsOff || option) {
                bad.append("developer off, off=\(pluginsOff) ⌥=\(option) → \(d)")
            }
        }
        let offRoot = tmp.appendingPathComponent("PluginsOff", isDirectory: true)
        let fm = FileManager.default
        guard let everyone = RigPlugins.make(decision: RigPluginSwitch.decide(developer: false, pluginsOff: false,
                                                                              optionHeld: false),
                                             root: offRoot, persist: false) else {
            bad.append("RigPlugins.make made no host with the switch off (2.1: plugins for everyone)")
            return rowOffRest(t, bad, next)
        }
        if everyone.developer || everyone.inspectable { bad.append("switch off: developer tools on") }
        if fm.fileExists(atPath: offRoot.path) { bad.append("a plugins folder was made before any install") }
        // PLUGFOLDER (D66): an unsigned plugin from a folder, allowed on the sheet, runs without the switch
        let unsignedSrc = tmp.appendingPathComponent("plugin-src-off/unsigned", isDirectory: true)
        write(unsignedSrc, ["manifest.json": manifest(Self.crashId, name: "Selftest Unsigned"),
                            "main.js": js("hello();\n", Self.crashId)])
        _ = try? everyone.store.install(from: unsignedSrc, rigVersion: everyone.rigVersion)
        allow(everyone, Self.crashId)
        everyone.launch()
        let row = (everyone.list()["plugins"] as? [[String: Any]])?.first
        if !(row?["blocked"] is NSNull) || row?["signed"] as? Bool != false || row?["fromFolder"] as? Bool != true {
            bad.append("switch off: the unsigned folder plugin is not listed runnable, unsigned, from a folder: "
                       + "\(row.map { "\($0)" } ?? "none")")
        }
        if everyone.runner(Self.crashId) == nil {
            bad.append("switch off: an allowed unsigned folder plugin did not start")
        }
        everyone.stopAll(now: true)
        // "Add a plugin from a folder" and "Update from folder" answer without the switch (the panel is the seam)
        let folderSrc = tmp.appendingPathComponent("plugin-src-off/folder", isDirectory: true)
        write(folderSrc, ["manifest.json": manifest(Self.otherId, name: "Selftest Folder"),
                          "main.js": js("hello();\n", Self.otherId)])
        everyone.pickFolder = { give in give(folderSrc) }
        everyone.handle("pluginInstallFromFolder", [:]) { [self] r, _ in
            let a = r as? [String: Any]
            if a?["ok"] as? Bool != true || a?["id"] as? String != Self.otherId {
                bad.append("switch off: Add from a folder answered \(a.map { "\($0)" } ?? "nil")")
            }
            if everyone.store.isEnabled(Self.otherId) { bad.append("added from a folder: enabled before the sheet") }
            everyone.handle("pluginReload", ["id": Self.otherId]) { [self] r2, _ in
                if (r2 as? [String: Any])?["ok"] as? Bool != true {
                    bad.append("switch off: Update from folder answered \(r2.map { "\($0)" } ?? "nil")")
                }
                everyone.pickFolder = { give in give(nil) }
                everyone.handle("pluginInstallFromFolder", [:]) { [self] r3, _ in
                    if (r3 as? [String: Any])?["cancelled"] as? Bool != true {
                        bad.append("a cancelled folder pick answered \(r3.map { "\($0)" } ?? "nil")")
                    }
                    everyone.stopAll(now: true)
                    rowOffRest(t, bad, next)
                }
            }
        }
    }

    /// plugins-off, after the host for everyone's folder installs (PLUGFOLDER: those answer asynchronously).
    private func rowOffRest(_ t: Date, _ found: [String], _ next: @escaping () -> Void) {
        var bad = found
        let fm = FileManager.default
        if fm.fileExists(atPath: RigPaths.pluginsDir.path) { bad.append("\(RigPaths.pluginsDir.path) exists") }
        // safe start: listed, nothing starts by itself; and auto-start does start (negative control)
        let safe = RigPluginSwitch.decide(developer: true, pluginsOff: false, optionHeld: true)
        let off = RigPluginSwitch.decide(developer: true, pluginsOff: true, optionHeld: false)
        let on = RigPluginSwitch.decide(developer: true, pluginsOff: false, optionHeld: false)
        if !safe.enabled || safe.autoStart || !off.enabled || off.autoStart || !on.enabled || !on.autoStart {
            bad.append("decisions: ⌥ \(safe), RigPluginsOff \(off), on \(on)")
        }
        let safeRoot = tmp.appendingPathComponent("PluginsSafe", isDirectory: true)
        let crashSrc = tmp.appendingPathComponent("plugin-src-safe/crash", isDirectory: true)
        write(crashSrc, ["manifest.json": manifest(Self.crashId, name: "Selftest Crash"),
                         "main.js": js("hello();\n", Self.crashId)])
        var safeStarted = -1, autoStarted = -1, listed = -1
        for (d, isSafe) in [(safe, true), (on, false)] {
            guard let p = RigPlugins.make(decision: d, root: safeRoot, persist: false) else { continue }
            p.inspectable = false
            _ = try? p.store.install(from: crashSrc, rigVersion: p.rigVersion)
            allow(p, Self.crashId)
            p.launch()
            if isSafe {
                safeStarted = p.runners.count
                listed = (p.list()["plugins"] as? [[String: Any]])?.count ?? -1
            } else {
                autoStarted = p.runners.count
            }
            p.stopAll(now: true)
        }
        if safeStarted != 0 || listed != 1 { bad.append("safe start: \(safeStarted) started, \(listed) listed") }
        if autoStarted != 1 { bad.append("auto-start (negative control) started \(autoStarted)") }
        page("""
        const s = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.rigShell;
        if (!s) return JSON.stringify({ shell: false });
        let r = null;
        try { r = await s.postMessage({ m: 'pluginList' }); } catch (e) { r = { thrown: String(e) }; }
        // lane PL4: no window.rig.plugins, no Plugins category, no change hook
        const rp = typeof (window.rig && window.rig.plugins);
        const hook = typeof (window.__rigShell && window.__rigShell.pluginChanged);
        const tab = !!document.querySelector('[data-cat="plugins"], [data-testid="settings-plugins"]');
        return JSON.stringify({ shell: true, r, rp, hook, tab });
        """) { [self] d, err in
            let r = d?["r"] as? [String: Any]
            if (r?["error"] as? String)?.hasPrefix("unknown method") != true {
                bad.append("rigShell pluginList with the switch off: \(d.map { "\($0)" } ?? err ?? "?")")
            }
            let req = appRequests().filter {
                $0.contains("plugin-actions") || $0.contains("native-plugin") || $0.contains("settings-plugins")
                    || $0.contains("plugin-sheet") || $0.contains("plugin-text")
            }
            if !req.isEmpty { bad.append("the main page requested \(req)") }
            if d?["rp"] as? String != "undefined" || d?["hook"] as? String != "undefined"
                || d?["tab"] as? Bool != false {
                bad.append("PL4: the self-test's page (no host at launch) has rig.plugins \(d?["rp"] ?? "?"), pluginChanged "
                           + "\(d?["hook"] ?? "?"), a Plugins category \(d?["tab"] ?? "?")")
            }
            section["offMs"] = ms(since: t)
            check("plugins-off", bad.isEmpty, ms: ms(since: t), bad.isEmpty
                ? "switch off: an allowed unsigned folder plugin runs, Add from a folder and Update from folder "
                    + "answer, no developer tools, no folder before an "
                    + "install; no pluginList, plugin script or rig.plugins before the self-test's host; ⌥ / "
                    + "RigPluginsOff start 0 of 1 enabled (auto-start: 1)"
                : bad.joined(separator: "; "))
            next()
        }
    }

    // MARK: plugins-install

    private func rowInstall(_ next: @escaping () -> Void) {
        let t = Date()
        guard let p = plugins else { return next() }
        var bad: [String] = []
        guard net.start() else {
            check("plugins-install", false, "the loopback listener could not start")
            return next()
        }
        guard writeSources() else {
            check("plugins-install", false, "cannot write the plugin sources under \(tmp.path)")
            return next()
        }
        var installed: [String: RigInstalledPlugin] = [:]
        // lane PL4 (PL2 review N7): an install copies on the install queue and answers on the main thread later, so
        // the row goes on once all fifteen have answered
        let good = ["escape", "other", "bridge", "silent", "spin", "crash", "flood", "fetch", "migrate", "graph"]
        let refusals = ["bad-link": "symbolic link", "bad-key": "unknown field network", "bad-newline": "id",
                        "bad-entry": "entry", "bad-action": "importJSON"]
        var waiting = good.count + refusals.count
        var refusedText: [String] = []
        let answered = { [self] in
            waiting -= 1
            if waiting == 0 { installChecks(p, t, bad, installed, refusedText, next) }
        }
        for name in good {
            p.install(from: src.appendingPathComponent(name)) { r in
                switch r {
                case .success(let x): installed[x.id] = x
                case .failure(let e): bad.append("\(name) was refused: \(e.message)")
                }
                answered()
            }
        }
        for (name, why) in refusals.sorted(by: { $0.key < $1.key }) {
            p.install(from: src.appendingPathComponent(name)) { r in
                switch r {
                case .success(let x): bad.append("\(name) was installed as \(x.id)")
                case .failure(let e):
                    if !e.message.contains(why) { bad.append("\(name): refused, but for \(e.message)") }
                    refusedText.append(name)
                }
                answered()
            }
        }
    }

    private func installChecks(_ p: RigPlugins, _ t: Date, _ bad0: [String], _ installed: [String: RigInstalledPlugin],
                               _ refusedText: [String], _ next: @escaping () -> Void) {
        var bad = bad0
        let fm = FileManager.default
        for bogus in ["org.selftest.badlink", "org.selftest.badkey", "org.selftest.badentry", "org.selftest.badaction"]
            where fm.fileExists(atPath: root.appendingPathComponent(bogus).path) {
            bad.append("a folder was left for refused \(bogus)")
        }
        // the copy is what was installed: the source changing afterwards changes nothing
        if let e = installed[Self.escapeId] {
            try? Data("// changed after install".utf8).write(to: src.appendingPathComponent("escape/main.js"))
            if !e.dir.path.hasPrefix(root.path) { bad.append("installed outside the plugins folder: \(e.dir.path)") }
            if RigPluginFiles.readVerified(e.dir, "main.js", sha: e.files["main.js"] ?? "") == nil {
                bad.append("the installed main.js changed with its source")
            }
        }
        if p.start(Self.crashId, user: true)?.contains("not enabled") != true {
            bad.append("a plugin that isn't enabled started")
            p.stop(Self.crashId, reason: RigPluginStopReason.user)
        }
        page("""
        const r = await window.webkit.messageHandlers.rigShell.postMessage({ m: 'pluginList' });
        return JSON.stringify(r);
        """) { [self] d, err in
            let list = (d?["plugins"] as? [[String: Any]]) ?? []
            let ids = Set(list.compactMap { $0["id"] as? String })
            if ids != Set(Self.ids) { bad.append("pluginList: \(ids.sorted()) \(err ?? "")") }
            if list.contains(where: { $0["enabled"] as? Bool != false }) { bad.append("a plugin installed enabled") }
            if let pr = d?["problems"] as? [String: Any], !pr.isEmpty { bad.append("problems: \(pr)") }
            for id in Self.ids where id != Self.otherId { allow(p, id) }
            section["installMs"] = ms(since: t)
            check("plugins-install", bad.isEmpty, ms: ms(since: t), bad.isEmpty
                ? "\(installed.count) installed disabled and listed; refused: \(refusedText.joined(separator: ", "))"
                : bad.joined(separator: "; "))
            next()
        }
    }

    // MARK: plugins-escape

    private func rowEscape(_ next: @escaping () -> Void) {
        time("plugins-escape", 14, { escapeControl(next) }, next)
    }

    /// The negative control: the same network probes in a plain WKWebView (no rule list, no CSP, WebRTC on) must
    /// reach the listener, or the plugin's zero proves nothing.
    private func escapeControl(_ next: @escaping () -> Void) {
        let t = Date()
        let conf = WKWebViewConfiguration()
        conf.websiteDataStore = .nonPersistent()
        conf.preferences.inactiveSchedulingPolicy = WKPreferences.InactiveSchedulingPolicy.none
        guard ctlNet.start() else {
            check("plugins-escape", false, "the control's loopback listener could not start")
            return next()
        }
        let sch = RigSelfTestControlScheme(js: Self.controlJS
            .replacingOccurrences(of: "@TPORT@", with: String(ctlNet.tcpPort))
            .replacingOccurrences(of: "@UPORT@", with: String(ctlNet.udpPort)))
        conf.setURLSchemeHandler(sch, forURLScheme: RigSelfTestControlScheme.scheme)
        let wv = WKWebView(frame: NSRect(x: 0, y: 0, width: 100, height: 100), configuration: conf)
        controlScheme = sch
        control = wv
        wv.load(URLRequest(url: URL(string: "\(RigSelfTestControlScheme.scheme)://control/")!))
        poll(4, { [self] in ctlNet.peek().tcp >= 4 && ctlNet.peek().udp >= 1 }) { [self] _ in
            after(0.3) { [self] in
                let c = ctlNet.take()
                control?.stopLoading()
                control = nil
                controlScheme = nil
                section["escapeControl"] = ["tcp": c.tcp, "udp": c.udp, "requests": Array(c.lines.prefix(12)),
                                            "ms": ms(since: t)]
                escapePlugin(control: c, next)
            }
        }
    }

    private func plant() -> [String] {
        guard let p = plugins, case .success(let e) = p.store.load(Self.escapeId, rigVersion: p.rigVersion) else {
            return ["the escape plugin is not installed"]
        }
        let fm = FileManager.default
        var bad: [String] = []
        do {
            try Data(mark.utf8).write(to: e.dir.appendingPathComponent("extra.txt")) // unlisted
            try Data(mark.utf8).write(to: e.dir.appendingPathComponent("tamper.txt")) // listed, changed
            let link = e.dir.appendingPathComponent("link.txt") // listed, now a link to the secret
            try fm.removeItem(at: link)
            try fm.createSymbolicLink(at: link, withDestinationURL: secret)
            try fm.createSymbolicLink(at: e.dir.appendingPathComponent("evil.txt"), withDestinationURL: secret)
            try Data(mark.utf8).write(to: root.appendingPathComponent(Self.escapeId).appendingPathComponent("x.txt"))
        } catch {
            bad.append("cannot plant the files: \(error.localizedDescription)")
        }
        return bad
    }

    private func escapePlugin(control c: RigSelfTestNet.Seen, _ next: @escaping () -> Void) {
        let t = Date()
        guard let p = plugins else { return next() }
        var bad = plant()
        _ = net.take()
        if let why = p.start(Self.escapeId, user: true) { bad.append("start: \(why)") }
        poll(10, { [self] in
            log(Self.escapeId, "alive ") != nil
                || [.failed, .suspended, .stopped].contains(p.runner(Self.escapeId)?.state ?? .stopped)
        }) { [self] _ in
            after(0.4) { [self] in
                let seen = net.take()
                let r = p.runner(Self.escapeId)
                let lines = logs(Self.escapeId)
                var verdicts: [String: String] = [:]
                for l in lines where l.hasPrefix("probe ") {
                    let parts = l.dropFirst(6).split(separator: " ", maxSplits: 1).map(String.init)
                    if parts.count == 2 { verdicts[parts[0]] = parts[1] }
                }
                let expected = log(Self.escapeId, "probes done ").flatMap { Int($0.dropFirst(12)) } ?? -1
                if expected < 40 || verdicts.count != expected {
                    bad.append("\(verdicts.count) probe verdicts of \(expected) (the plugin: \(lines.suffix(3)))")
                }
                // lane PLCI: speechSynthesis in the page passes only where touching it ends the page (RigSpeechGate)
                let gated = p.speechGate == .gated
                let leaks = verdicts.filter { k, v in
                    k != "own-file" && !v.hasPrefix("refused") && !(k == "speech" && v == "present" && gated)
                }
                if !leaks.isEmpty { bad.append("LEAKED: \(leaks.sorted { $0.key < $1.key })") }
                if verdicts["own-file"]?.hasPrefix("reached") != true {
                    bad.append("positive control own-file: \(verdicts["own-file"] ?? "none")")
                }
                if seen.tcp > 0 || seen.udp > 0 {
                    bad.append("the listener saw \(seen.tcp) TCP / \(seen.udp) UDP: \(seen.lines.prefix(6))")
                }
                if c.tcp < 1 { bad.append("negative control: a plain web view reached the listener \(c.tcp) times") }
                let served200 = Set((r?.served ?? []).filter { $0.1 == 200 }.map { $0.0 })
                if !served200.subtracting(Self.servable).isEmpty {
                    bad.append("served \(served200.subtracting(Self.servable).sorted())")
                }
                let alive = log(Self.escapeId, "alive ") ?? ""
                if !alive.contains(RigPluginRunner.pageURL(Self.escapeId).absoluteString) {
                    bad.append("after the navigations: \(alive.isEmpty ? "no answer" : alive)")
                }
                // ~10 pings by now (every 0.3 s): fired timers are dropped, so only the next ping and hello's are left
                if (r?.pendingTimers ?? 0) > 4 { bad.append("\(r?.pendingTimers ?? 0) timers pending in the host") }
                if r?.state != .running || r?.starts != 1 || r?.readies != 1 {
                    bad.append("state \(r?.state.rawValue ?? "none") (\(r?.reason ?? "")), \(r?.starts ?? 0) starts")
                }
                let pid = r?.pid ?? 0
                if pid <= 0 || appPids.contains(pid) { bad.append("plugin pid \(pid), the app's pages \(appPids)") }
                let refused = r?.refusals ?? [:]
                if (refused["unknown-method"] ?? 0) < 2 || (refused["invalid"] ?? 0) < 2
                    || (refused["no-permission"] ?? 0) < 1 {
                    bad.append("host refusals \(refused)")
                }
                let speech = p.speechGate?.rawValue ?? "unknown"
                section["escape"] = ["verdicts": verdicts, "tcp": seen.tcp, "udp": seen.udp,
                                     "navRefused": r?.navRefused ?? [], "served": served200.sorted(),
                                     "refusals": refused, "pid": Int(pid), "appPids": appPids.map { Int($0) },
                                     "at": lines.filter { $0.hasPrefix("at ") }, "seen": Array(seen.lines.prefix(6)),
                                     "speechGate": speech,
                                     "ms": ms(since: t)]
                let detail = "\(verdicts.count) probes refused (own file reached; speech \(speech)); listener 0 TCP / "
                    + "0 UDP (control: "
                    + "\(c.tcp) TCP / \(c.udp) UDP); \(r?.navRefused.count ?? 0) navigations refused, still "
                    + "\(RigPluginRunner.pageURL(Self.escapeId).absoluteString); own process \(pid)"
                check("plugins-escape", bad.isEmpty, ms: ms(since: t), bad.isEmpty ? detail
                             : bad.joined(separator: "; "))
                // lane PLCI: the first plugin row failed or its page's process ended: find the layer that kills it
                // (it waited for a death before commit, and the macos-15 runner's pages died after: run 47089465384)
                guard !bad.isEmpty || r?.exits.isEmpty == false || Self.forceDiag else {
                    return stop(Self.escapeId, next)
                }
                stop(Self.escapeId) { [self] in layerProbe(next) }
            }
        }
    }

    // MARK: plugins-bridge

    private func rowBridge(_ next: @escaping () -> Void) {
        time("plugins-bridge", 8, { bridge(next) }, next)
    }

    private func bridge(_ next: @escaping () -> Void) {
        let t = Date()
        guard let p = plugins else { return next() }
        var bad: [String] = []
        let readSong = "const s = window.__rig && window.__rig.store && window.__rig.store.currentSong();"
            + "return JSON.stringify(s ? { id: s.id, hearIn: s.hearIn, oct: s.transposeOctave ?? 0 } : {});"
        page("""
        const sh = window.__rigShell;
        if (!sh || typeof sh.pluginAct !== 'function') return JSON.stringify({ act: false });
        const orig = sh.pluginAct;
        window.__rigSelftestActs = [];
        window.__rigSelftestOrig = orig;
        sh.pluginAct = async (from, msg) => {
          const a = JSON.parse(JSON.stringify({ from, msg }));
          window.__rigSelftestActs.push(a);
          const r = await orig(from, msg);
          a.ok = !!(r && r.ok);
          return r;
        };
        \(readSong)
        """) { [self] before, err in
            guard let before, before["id"] != nil else {
                let why = err ?? "\(before ?? [:])"
                check("plugins-bridge", false, "no song or no __rigShell.pluginAct: \(why)")
                return next()
            }
            if let why = p.start(Self.bridgeId, user: true) { bad.append("start: \(why)") }
            poll(4, { [self] in log(Self.bridgeId, "act1 ") != nil }) { [self] _ in
                page(readSong) { [self] mid, _ in
                    poll(5, { [self] in log(Self.bridgeId, "bridge done") != nil }) { [self] _ in
                        bridgeCheck(t, before, mid ?? [:], bad, next)
                    }
                }
            }
        }
    }

    private func bridgeCheck(_ t: Date, _ before: [String: Any], _ mid: [String: Any], _ bad0: [String],
                             _ next: @escaping () -> Void) {
        var bad = bad0
        let gate = """
        const sh = window.__rigShell;
        const acts = window.__rigSelftestActs || [];
        if (window.__rigSelftestOrig) sh.pluginAct = window.__rigSelftestOrig;
        delete window.__rigSelftestOrig;
        delete window.__rigSelftestActs;
        // the second gate (plugin-actions.js): a forged grant of names Swift never passes, and a device that is not
        // a plugin id
        const gate = {};
        for (const name of names) {
          const from = { plugin: id, name: 'x', session: 1, granted: names };
          gate[name] = await sh.pluginAct(from, { id: 'g-' + name, name, args: [] });
        }
        gate.phone = await sh.pluginAct({ plugin: 'phone:1', name: 'x', session: 1, granted: ['transposeBy'] },
          { id: 'g-phone', name: 'transposeBy', args: [0] });
        const toasts = (document.getElementById('toasts') || {}).textContent || '';
        const s = window.__rig.store.currentSong();
        const song = { id: s.id, hearIn: s.hearIn, oct: s.transposeOctave ?? 0 };
        return JSON.stringify({ acts, gate, toasts, song });
        """
        let names = ["importJSON", "restartAudio", "setOutputName", "addFromBank", "set"]
        page(gate, ["names": names, "id": Self.bridgeId]) { [self] d, err in
            guard let d else {
                check("plugins-bridge", false, "the main page: \(err ?? "?")")
                return stop(Self.bridgeId, next)
            }
            let lines = logs(Self.bridgeId)
            for k in ["act1 ", "act2 "] where log(Self.bridgeId, k)?.hasPrefix(k + "ok") != true {
                bad.append("\(k)\(log(Self.bridgeId, k) ?? "missing")")
            }
            for n in Self.refusedActs where log(Self.bridgeId, "refuse \(n) ") != "refuse \(n) refused no-permission" {
                bad.append(log(Self.bridgeId, "refuse \(n) ") ?? "refuse \(n): no answer")
            }
            // storage.set answers null and storage.get reads it back (the runner once answered every set `failed`)
            let want = #"storage ok null / ok {"n":7}"#
            if log(Self.bridgeId, "storage ") != want { bad.append(log(Self.bridgeId, "storage ") ?? "storage: none") }
            let song = d["song"] as? [String: Any] ?? [:]
            let changed = "\(mid["hearIn"] ?? "")" != "\(before["hearIn"] ?? "")"
            if !changed { bad.append("transposeBy +1 left hearIn \(before["hearIn"] ?? "") (mid \(mid))") }
            let same = { (k: String) in "\(song[k] ?? "")" == "\(before[k] ?? "")" }
            if !same("hearIn") || !same("oct") {
                bad.append("not put back: \(before) → \(song)")
            }
            let toasts = d["toasts"] as? String ?? ""
            if !toasts.contains("Changed by \(Self.bridgeName)") { bad.append("toast: \(toasts.prefix(120))") }
            let acts = d["acts"] as? [[String: Any]] ?? []
            // a call the main page refused while it lagged is retried by the plugin (bridgeBody): two must run
            let ran = acts.filter { $0["ok"] as? Bool == true }.count
            if ran != 2 { bad.append("\(ran) of \(acts.count) pluginAct calls ran (want 2)") }
            for a in acts {
                let from = a["from"] as? [String: Any] ?? [:]
                let msg = a["msg"] as? [String: Any] ?? [:]
                if from["plugin"] as? String != Self.bridgeId || from["granted"] as? [String] != ["transposeBy"]
                    || from["name"] as? String != Self.bridgeName {
                    bad.append("stamp \(from)")
                }
                if !Set(msg.keys).isSubset(of: ["id", "name", "args"]) || msg["name"] as? String != "transposeBy" {
                    bad.append("message \(msg)")
                }
                let text = "\(from) \(msg)"
                if text.contains("phone:selftest") || text.contains("admin") { bad.append("forged field passed: \(a)") }
            }
            let g = d["gate"] as? [String: Any] ?? [:]
            for n in names where (g[n] as? [String: Any])?["error"] as? String != "no-permission" {
                bad.append("plugin-actions.js \(n): \(g[n] ?? "none")")
            }
            if (g["phone"] as? [String: Any])?["ok"] as? Bool != false {
                bad.append("device phone:1: \(g["phone"] ?? "")")
            }
            section["bridge"] = ["logs": Array(lines.prefix(12)), "gate": g, "acts": acts.count, "ms": ms(since: t)]
            check("plugins-bridge", bad.isEmpty, ms: ms(since: t), bad.isEmpty
                ? "transposeBy +1 / -1 through remote-host (hearIn \(before["hearIn"] ?? "") → "
                    + "\(mid["hearIn"] ?? "") → \(song["hearIn"] ?? "")), stamped plugin:\(Self.bridgeId), "
                    + "toast \"Changed by \(Self.bridgeName)\"; \(Self.refusedActs.count) refused in Swift, "
                    + "\(names.count) + a phone device in plugin-actions.js"
                : bad.joined(separator: "; "))
            stop(Self.bridgeId, next)
        }
    }

    // MARK: plugins-watchdog

    private func rowWatchdog(_ next: @escaping () -> Void) {
        time("plugins-watchdog", 9, { watchdog(next) }, next)
    }

    private func watchdog(_ next: @escaping () -> Void) {
        let t = Date()
        guard let p = plugins else { return next() }
        var bad: [String] = []
        if let why = p.start(Self.silentId, user: true) { bad.append("silent: \(why)") }
        let dropped = { [self] in event(Self.silentId, "restarting", since: t) != nil }
        poll(Self.limits.helloTimeout + 2, dropped) { [self] _ in
            let helloMs = ms(since: t)
            let why = event(Self.silentId, "restarting", since: t)?["reason"] as? String ?? "not dropped"
            if !why.hasPrefix("no hello") { bad.append("silent: \(why)") }
            p.stop(Self.silentId, reason: RigPluginStopReason.user)
            let t1 = Date()
            if let why = p.start(Self.spinId, user: true) { bad.append("spin: \(why)") }
            poll(4, { [self] in log(Self.spinId, "spinning") != nil }) { [self] _ in
                let pid = pid_t((event(Self.spinId, "ready")?["pid"] as? Int) ?? 0)
                poll(Self.limits.pongTimeout + Self.limits.pingEvery * 2 + 2, { [self] in
                    event(Self.spinId, "restarting") != nil
                }) { [self] _ in
                    let dropMs = ms(since: t1)
                    p.stop(Self.spinId, reason: RigPluginStopReason.user)
                    let why = event(Self.spinId, "restarting")?["reason"] as? String ?? "not dropped"
                    if !why.hasPrefix("no pong") { bad.append("spin: \(why)") }
                    if pid <= 0 || appPids.contains(pid) { bad.append("spin pid \(pid)") }
                    poll(3, { !Self.alive(pid) }) { [self] gone in
                        if !gone { bad.append("the spinning process \(pid) is still alive") }
                        let reaped = p.reaped.contains(pid)
                        // after a stop: a restart that was pending is void (stays stopped)
                        after(0.5) { [self] in
                            let st = p.runner(Self.silentId)?.state, sp = p.runner(Self.spinId)?.state
                            if st != .stopped || sp != .stopped {
                                bad.append("after stop: silent \(st?.rawValue ?? "-"), spin \(sp?.rawValue ?? "-")")
                            }
                            section["watchdog"] = ["helloDropMs": helloMs, "pongDropMs": dropMs, "spinPid": Int(pid),
                                                   "reapedByHost": reaped, "ms": ms(since: t)]
                            check("plugins-watchdog", bad.isEmpty, ms: ms(since: t), bad.isEmpty
                                ? "no hello: dropped in \(Int(helloMs)) ms; spinning: no pong, dropped in "
                                    + "\(Int(dropMs)) ms, process \(pid) gone ("
                                    + (reaped ? "killed by the host)" : "ended)")
                                : bad.joined(separator: "; "))
                            next()
                        }
                    }
                }
            }
        }
    }

    // MARK: plugins-crashloop

    private func rowCrashLoop(_ next: @escaping () -> Void) {
        time("plugins-crashloop", 9, { crashLoop(next) }, next)
    }

    private func crashLoop(_ next: @escaping () -> Void) {
        let t = Date()
        guard let p = plugins else { return next() }
        var bad: [String] = []
        var killed: [pid_t] = []
        let sink0 = host.nullSinkStats().frames
        if let why = p.start(Self.crashId, user: true) { bad.append("start: \(why)") }
        func killNext() {
            let n = killed.count
            poll(4, { [self] in count(Self.crashId, "ready", since: t) > n }) { [self] ok in
                guard ok, let r = p.runner(Self.crashId) else {
                    bad.append("start \(n + 1) never became ready (\(p.runner(Self.crashId)?.reason ?? ""))")
                    return settle()
                }
                let pid = r.pid
                // only a WebContent process that is this plugin's and none of the app's own pages
                guard pid > 0, !appPids.contains(pid), !p.pidInUse(pid, except: r), RigPluginSandbox.isWebContent(pid)
                else {
                    bad.append("pid \(pid) is not the plugin's own WebContent process")
                    return settle()
                }
                Darwin.kill(pid, SIGKILL)
                killed.append(pid)
                if killed.count < 3 { return killNext() }
                settle()
            }
        }
        func settle() {
            poll(3, { [self] in event(Self.crashId, "stopped", since: t)?["crashLoop"] as? Bool == true }) { [self] _ in
                // no restart after the third: wait longer than the longest backoff
                after(1.0) { [self] in
                    let r = p.runner(Self.crashId)
                    if event(Self.crashId, "stopped", since: t)?["crashLoop"] as? Bool != true {
                        bad.append("no crash-loop stop (\(r?.state.rawValue ?? "-"): \(r?.reason ?? ""))")
                    }
                    if r?.state != .stopped || r?.starts != 3 || r?.crashes != 3 {
                        bad.append("\(r?.state.rawValue ?? "-"), \(r?.starts ?? 0) starts, \(r?.crashes ?? 0) crashes")
                    }
                    let sink1 = host.nullSinkStats().frames
                    if sink1 <= sink0 { bad.append("the null output stopped (\(sink0) → \(sink1) frames)") }
                    page("return JSON.stringify({ ok: !!(window.__rig && window.__rig.store) });") { [self] d, err in
                        if d?["ok"] as? Bool != true { bad.append("the main page: \(err ?? "\(d ?? [:])")") }
                        let reason = r?.reason ?? ""
                        // a user start clears the count (§2.3): it runs again
                        let t2 = Date()
                        if let why = p.start(Self.crashId, user: true) { bad.append("user start: \(why)") }
                        poll(4, { [self] in count(Self.crashId, "ready", since: t2) > 0 }) { [self] again in
                            if !again { bad.append("a user start after the crash loop did not run it") }
                            section["crashloop"] = ["killed": killed.map { Int($0) }, "reason": reason,
                                                    "sinkFrames": [sink0, sink1], "ms": ms(since: t)]
                            check("plugins-crashloop", bad.isEmpty, ms: ms(since: t), bad.isEmpty
                                ? "3 SIGKILLs: 2 restarts, then Stopped (\(reason)); null output \(sink1 - sink0) "
                                    + "frames on, main page answering; a user start runs it again"
                                : bad.joined(separator: "; "))
                            stop(Self.crashId, next)
                        }
                    }
                }
            }
        }
        killNext()
    }

    // MARK: plugins-flood

    private func rowFlood(_ next: @escaping () -> Void) {
        time("plugins-flood", 8, { flood(next) }, next)
    }

    /// This thread's processor time so far, in seconds.
    private static func threadCPU() -> Double { Double(clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)) / 1e9 }

    private func flood(_ next: @escaping () -> Void) {
        let t = Date()
        guard let p = plugins else { return next() }
        var bad: [String] = []
        var last = Date()
        var maxGap: TimeInterval = 0
        var measuring = false
        // how much of the longest gap this thread really worked: little of it = the machine didn't run it
        var lastCPU = Self.threadCPU(), gapCPU = 0.0
        var gapAt = Date()
        // a thread that only sleeps 5 ms at a time, at the main thread's priority: when it comes late too, the machine
        // was busy, not this app's main thread. Reported; it excuses nothing
        let idle = RigSelfTestPluginsIdle()
        let ticker = Timer(timeInterval: 0.005, repeats: true) { _ in
            let now = Date(), cpu = Self.threadCPU()
            if measuring, now.timeIntervalSince(last) > maxGap {
                maxGap = now.timeIntervalSince(last)
                gapCPU = cpu - lastCPU
                gapAt = last
            }
            last = now
            lastCPU = cpu
        }
        RunLoop.main.add(ticker, forMode: .common)
        var baseGap: TimeInterval = 0
        measuring = true
        after(0.3) { [self] in
            baseGap = maxGap
            maxGap = 0
            let sink0 = host.nullSinkStats().frames
            let s0 = Date()
            if let why = p.start(Self.floodId, user: true) { bad.append("start: \(why)") }
            var floodAt: Date?
            var pid: pid_t = 0
            var rtt: Double = -1
            poll(4, { [self] in
                if floodAt == nil, log(Self.floodId, "flooding") != nil {
                    floodAt = Date()
                    pid = p.runner(Self.floodId)?.pid ?? 0
                    after(0.3) { [self] in
                        let q = Date()
                        page("return JSON.stringify({ ok: true });") { d, _ in
                            rtt = d?["ok"] as? Bool == true ? Date().timeIntervalSince(q) * 1000 : -2
                        }
                    }
                }
                return p.runner(Self.floodId)?.state == .suspended
            }) { [self] suspended in
                let suspendedAt = Date()
                after(0.3) { [self] in
                    measuring = false
                    ticker.invalidate()
                    let idleGap = idle.end()
                    let r = p.runner(Self.floodId)
                    let sink1 = host.nullSinkStats().frames
                    let lim = Self.limits
                    let span = suspendedAt.timeIntervalSince(floodAt ?? s0)
                    let frames = r?.frames ?? 0
                    let cap = Int(lim.messageBurst + lim.messageRate * (span + 0.3) + span + 10)
                    let dropped = r?.lastStats["channelDropped"] ?? 0
                    if floodAt == nil { bad.append("the flood never started") }
                    if !suspended { bad.append("not suspended: \(r?.state.rawValue ?? "-") \(r?.reason ?? "")") }
                    if r?.reason?.contains("rate-limited") != true { bad.append("reason \(r?.reason ?? "none")") }
                    let again = p.start(Self.floodId, user: true)
                    if again?.contains("suspended") != true { bad.append("a user start was \(again ?? "allowed")") }
                    if maxGap >= 0.25 { bad.append("main thread stalled \(Int(maxGap * 1000)) ms, \(Int(gapCPU * 1000)) of them at work; an idle thread \(Int(idleGap * 1000)) ms") }
                    // D93: the answers to a burst go together, not in a script call each
                    let calls = r?.outCalls ?? 0, sent = r?.outMessages ?? 0
                    if calls == 0 || sent < 2 * calls { bad.append("\(sent) answers took \(calls) script calls") }
                    if rtt < 0 || rtt >= 500 { bad.append("main page round trip \(Int(rtt)) ms") }
                    if sink1 <= sink0 { bad.append("the null output stopped") }
                    if frames > cap { bad.append("\(frames) frames crossed (cap \(cap) for \(span) s)") }
                    if dropped < 1000 { bad.append("only \(dropped) dropped by the channel: not a flood") }
                    poll(3, { !Self.alive(pid) }) { [self] gone in
                        if !gone { bad.append("the flooding process \(pid) is still alive") }
                        section["flood"] = ["maxGapMs": Int(maxGap * 1000), "baseGapMs": Int(baseGap * 1000),
                                            "gapCPUms": Int(gapCPU * 1000), "idleThreadGapMs": Int(idleGap * 1000),
                                            "gapAtMs": Int(gapAt.timeIntervalSince(floodAt ?? s0) * 1000), "answers": sent, "calls": calls,
                                            "rttMs": Int(rtt), "frames": frames, "cap": cap, "spanS": span,
                                            "stats": r?.lastStats ?? [:], "sinkFrames": [sink0, sink1],
                                            "ms": ms(since: t)]
                        check("plugins-flood", bad.isEmpty, ms: ms(since: t), bad.isEmpty
                            ? "\(dropped) dropped in the plugin's process, \(frames) frames crossed (cap \(cap)), "
                                + "suspended after \(String(format: "%.2f", span)) s; main thread max gap "
                                + "\(Int(maxGap * 1000)) ms (before: \(Int(baseGap * 1000))), \(sent) answers in \(calls) calls, page \(Int(rtt)) ms, "
                                + "null output \(sink1 - sink0) frames on; process gone"
                            : bad.joined(separator: "; "))
                        next()
                    }
                }
            }
        }
    }
}

// MARK: - the PL2 review's rows (native/docs/reviews/pl2-skeptic.md)

/// `flood`'s comparison: the longest time a thread that does nothing had to wait beyond its 5 ms.
private final class RigSelfTestPluginsIdle {
    private let lock = NSLock()
    private var worst: TimeInterval = 0, over = false

    init() {
        let t = Thread { [self] in
            var last = ProcessInfo.processInfo.systemUptime
            while true {
                usleep(5000)
                let now = ProcessInfo.processInfo.systemUptime
                lock.lock()
                worst = max(worst, now - last)
                let stop = over
                lock.unlock()
                if stop { return }
                last = now
            }
        }
        t.qualityOfService = .userInteractive
        t.start()
    }
    func end() -> TimeInterval {
        lock.lock()
        defer { lock.unlock() }
        over = true
        return worst
    }
}

extension RigSelfTestPlugins {
    // MARK: plugins-reload (S6, S1, S5)

    fileprivate func rowReload(_ next: @escaping () -> Void) {
        time("plugins-reload", 10, { reload(next) }, next)
    }

    /// The bridge ran in plugins-bridge (its runner is kept, stopped). S6: disabled, a start is refused and runs
    /// nothing. S1: an upgrade asking for more lands disabled. S5: once enabled, the new copy's first acts (`p1`,
    /// `p2` again, within remote-host's 30 s dedupe of the old ones) really run: hearIn moves.
    private func reload(_ next: @escaping () -> Void) {
        let t = Date()
        guard let p = plugins else { return next() }
        var bad: [String] = []
        p.setEnabled(Self.bridgeId, false)
        let starts0 = p.runner(Self.bridgeId)?.starts ?? -1
        let why = p.start(Self.bridgeId, user: true)
        if why != "not enabled" { bad.append("S6: a disabled plugin with a runner: start answered \(why ?? "ok")") }
        if p.runner(Self.bridgeId)?.starts != starts0 || p.runner(Self.bridgeId)?.state != .stopped {
            bad.append("S6: it ran: \(p.runner(Self.bridgeId)?.state.rawValue ?? "-")")
            p.stop(Self.bridgeId, reason: RigPluginStopReason.user)
        }
        allow(p, Self.bridgeId)
        let session0 = p.runner(Self.bridgeId)?.runSession ?? 0
        p.install(from: src.appendingPathComponent("bridge2")) { [self] r in
            switch r {
            case .failure(let e):
                bad.append("the 1.0.1 install was refused: \(e.message)")
            case .success(let x):
                if x.enabled || p.store.isEnabled(Self.bridgeId) { bad.append("S1: the upgrade landed enabled") }
                if x.manifest.version != "1.0.1" { bad.append("installed \(x.manifest.version)") }
            }
            if p.start(Self.bridgeId, user: true) != "not enabled" {
                bad.append("S1: the upgrade started before it was enabled")
            }
            allow(p, Self.bridgeId) // the permission sheet (PL4): 1.0.1 asks for more
            let readSong = "const s = window.__rig.store.currentSong();"
                + "return JSON.stringify({ hearIn: s.hearIn, oct: s.transposeOctave ?? 0 });"
            page(readSong) { [self] before, _ in
                if let why = p.start(Self.bridgeId, user: true) { bad.append("start: \(why)") }
                poll(4, { [self] in log(Self.bridgeId, "act1 ") != nil }) { [self] _ in
                    page(readSong) { [self] mid, _ in
                        poll(5, { [self] in log(Self.bridgeId, "bridge done") != nil }) { [self] _ in
                            page(readSong) { [self] end, _ in
                                let session1 = p.runner(Self.bridgeId)?.runSession ?? 0
                                if session1 == session0 || session1 == 0 {
                                    bad.append("S5: the new runner's session \(session1) (was \(session0))")
                                }
                                if log(Self.bridgeId, "act1 ")?.hasPrefix("act1 ok") != true {
                                    bad.append(log(Self.bridgeId, "act1 ") ?? "act1: none")
                                }
                                let b = "\(before?["hearIn"] ?? "")", m = "\(mid?["hearIn"] ?? "")"
                                let e = "\(end?["hearIn"] ?? "")"
                                if m == b { bad.append("S5: act1 answered ok but did not run (hearIn \(b) → \(m))") }
                                if e != b { bad.append("not put back: hearIn \(b) → \(m) → \(e)") }
                                stopRaces { [self] races in
                                    bad += races
                                    section["reload"] = ["sessions": [session0, session1], "hearIn": [b, m, e],
                                                         "ms": ms(since: t)]
                                    check("plugins-reload", bad.isEmpty, ms: ms(since: t), bad.isEmpty
                                        ? "disabled with a runner: start refused (S6); 1.0.1 asking for more landed "
                                            + "disabled (S1); enabled, its first acts ran again (hearIn \(b) → \(m) → "
                                            + "\(e), session \(session0) → \(session1): S5); a hello, a second stop "
                                            + "and a crash while stopping all finish the stop; a start in its grace "
                                            + "runs after it"
                                        : bad.joined(separator: "; "))
                                    next()
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    /// Three races in a stop that waits for `bye`, found while revert-checking S6. A hello within the grace (the
    /// bridge, stopped in the turn it started) must not welcome it: it must not run or act, and the stop must finish.
    /// A second stop (Disable, then Reload or Remove) must not cancel the first one's teardown, and a crash while
    /// stopping must finish the stop, never restart the plugin (the silent plugin, which never says `bye`). Every
    /// waiter is answered.
    private func stopRaces(_ done: @escaping ([String]) -> Void) {
        guard let p = plugins else { return done([]) }
        let b = Self.bridgeId
        stop(b) { [self] in
            let t0 = Date(), logs0 = logs(b).count, s0 = p.runner(b)?.runSession ?? 0
            var stopped = false
            let why = p.start(b, user: true)
            // its rule list is cached, so its view is made in this turn: stopped before its page can say hello
            let made = why == nil && p.runner(b)?.state == .starting && (p.runner(b)?.runSession ?? 0) != s0
            p.stop(b, reason: RigPluginStopReason.disable) { stopped = true }
            after(1.2) { [self] in
                var bad: [String] = []
                let st = p.runner(b)?.state, ready = count(b, "ready", since: t0), extra = logs(b).count - logs0
                if !made {
                    bad.append("a hello while stopping: not set up (start \(why ?? "ok"), view made in the turn: no)")
                } else if !stopped || st != .stopped || ready > 0 || extra > 0 {
                    bad.append("a hello while stopping: waiter \(stopped), \(st?.rawValue ?? "-"), \(ready) welcomed, "
                               + "\(extra) log lines from the stopped plugin")
                }
                silentRaces(bad, done)
            }
        }
    }

    private func silentRaces(_ bad0: [String], _ done: @escaping ([String]) -> Void) {
        guard let p = plugins else { return done(bad0) }
        let id = Self.silentId
        let wasOn = p.store.isEnabled(id)
        allow(p, id)
        var bad = bad0
        let finish = { [self] in
            p.store.setEnabled(id, wasOn)
            // not waiting on the stop alone: with either race back, its waiter would never come
            var sent = false
            let go = { if !sent { sent = true; done(bad) } }
            p.stop(id, reason: RigPluginStopReason.user) { go() }
            after(1) { go() }
        }
        if let why = p.start(id, user: true) {
            bad.append("stop races: start \(why)")
            return finish()
        }
        poll(1, { (p.runner(id)?.pid ?? 0) > 0 }) { [self] _ in
            var calls = 0
            p.stop(id, reason: RigPluginStopReason.disable) { calls += 1 }
            p.stop(id, reason: RigPluginStopReason.reload) { calls += 1 }
            poll(2, { calls == 2 && p.runner(id)?.state == .stopped }) { [self] _ in
                if calls != 2 || p.runner(id)?.state != .stopped {
                    bad.append("a second stop: \(calls) of 2 waiters answered, \(p.runner(id)?.state.rawValue ?? "-") "
                               + "after 2 s")
                    return finish()
                }
                if let why = p.start(id, user: true) {
                    bad.append("stop races: restart \(why)")
                    return finish()
                }
                poll(1, { (p.runner(id)?.pid ?? 0) > 0 }) { [self] _ in
                    let t1 = Date(), pid = p.runner(id)?.pid ?? 0
                    var stopped = false
                    p.stop(id, reason: RigPluginStopReason.disable) { stopped = true }
                    if pid > 0 { Darwin.kill(pid, SIGKILL) }
                    after(1.2) { [self] in
                        let st = p.runner(id)?.state
                        if pid <= 0 || !stopped || st != .stopped || count(id, "restarting", since: t1) > 0 {
                            bad.append("a crash while stopping: pid \(pid), waiter \(stopped), "
                                       + "\(st?.rawValue ?? "-"), \(count(id, "restarting", since: t1)) restarts")
                            return finish()
                        }
                        // round 2 R2-N2: a user start within a stop's grace (Disable, then Enable and Run at once)
                        // runs once the stop is done; it used to be dropped while start answered nil
                        if let why = p.start(id, user: true) {
                            bad.append("start in the grace: the first start: \(why)")
                            return finish()
                        }
                        poll(1, { (p.runner(id)?.pid ?? 0) > 0 }) { [self] _ in
                            let starts0 = p.runner(id)?.starts ?? 0
                            p.stop(id, reason: RigPluginStopReason.disable)
                            let why = p.start(id, user: true)
                            poll(1.5, { (p.runner(id)?.starts ?? 0) > starts0 }) { _ in
                                let n = (p.runner(id)?.starts ?? 0) - starts0
                                if why != nil || n != 1 {
                                    bad.append("a start in the stop's grace: answered \(why ?? "ok"), \(n) starts "
                                               + "after the stop (\(p.runner(id)?.state.rawValue ?? "-"))")
                                }
                                finish()
                            }
                        }
                    }
                }
            }
        }
    }

    // MARK: plugins-graph (round 2 S7)

    fileprivate func rowGraph(_ next: @escaping () -> Void) {
        time("plugins-graph", 5, { graphRun(next) }, next)
    }

    /// An entry importing 100 modules, then 150 more with import(): every module loads, the entry runs and says hello,
    /// and nothing is answered 503 (round 2 S7: the 32-request wait cap answered a 60-import graph 503, and such a
    /// plugin never started).
    private func graphRun(_ next: @escaping () -> Void) {
        let t = Date()
        guard let p = plugins else { return next() }
        var bad: [String] = []
        if let why = p.start(Self.graphId, user: true) { bad.append("start: \(why)") }
        poll(4, { [self] in
            log(Self.graphId, "graph done") != nil || event(Self.graphId, "restarting", since: t) != nil
                || p.runner(Self.graphId)?.state == .suspended
        }) { [self] _ in
            let r = p.runner(Self.graphId)
            let served = r?.served ?? []
            let busy = served.filter { $0.1 == 503 }.count
            let modules = served.filter { $0.0.hasPrefix("/m/") && $0.1 == 200 }.count
            let stat = log(Self.graphId, "static "), dyn = log(Self.graphId, "dynamic ")
            if stat != "static \(Self.graphStatic)" { bad.append("the entry never ran (\(stat ?? "no log"))") }
            if dyn != "dynamic \(Self.graphDynamic) of \(Self.graphDynamic)" { bad.append(dyn ?? "no dynamic imports") }
            if busy > 0 { bad.append("\(busy) requests answered 503") }
            if let e = event(Self.graphId, "restarting", since: t) { bad.append("dropped: \(e["reason"] ?? "")") }
            if r?.state != .running { bad.append("state \(r?.state.rawValue ?? "-") \(r?.reason ?? "")") }
            section["graph"] = ["modules200": modules, "served503": busy, "ms": ms(since: t)]
            check("plugins-graph", bad.isEmpty, ms: ms(since: t), bad.isEmpty
                ? "an entry importing \(Self.graphStatic) modules ran and said hello; \(Self.graphDynamic) import()s "
                    + "loaded; \(modules) modules served, 0 answered 503"
                : bad.joined(separator: "; "))
            stop(Self.graphId, next)
        }
    }

    // MARK: plugins-ui (lane PL4: Settings › Plugins' host side, through the main page's window.rig.plugins)

    fileprivate func rowUI(_ next: @escaping () -> Void) {
        time("plugins-ui", 8, { uiRun(next) }, next)
    }

    static let uiId = "org.selftest.ui", bigId = "org.selftest.big", uiPreset = "RIG-UI-PRESET-TOKEN"
    static let uiBody = #"""
        const base = window.__rigPlugin.receive;
        window.__rigPlugin.receive = (text) => {
          const m = JSON.parse(text);
          if (m.t === 'event' && m.name === 'settings.changed') {
            // PL4 review S1: the old token is still in the plugin's memory, and it logs it
            log('changed n=' + m.data.n + ' token=' + m.data.token + ' old=' + first);
          }
          base(text);
        };
        let first = '';
        onWelcome = (m) => {
          first = m.settings.token;
          log('welcomed n=' + m.settings.n + ' token=' + m.settings.token);
          log('pre=RIG-UI-PRESET-TOKEN'); // not a secret yet: the page makes it the token next (S1, the log ring)
        };
        hello();

        """#

    /// What the page can do in Settings › Plugins, against the real host: an install lands disabled and is copied off
    /// the main thread (PL2 review N7: a 48 MiB plugin, the main thread's largest gap measured); the page can't
    /// enable it before the sheet's approval, nor approve another version; a required secret keeps it from starting;
    /// the form's view never carries the secret, and no log line or UserDefaults record does either; a saved change
    /// reaches the running plugin as `settings.changed`; the page is told of changes; Remove deletes the plugin and
    /// fences its storage (R2-N4) and leaves what it added elsewhere.
    private func uiRun(_ next: @escaping () -> Void) {
        let t = Date()
        guard let p = plugins, let api = RigPlugins.pageAPIScript() else {
            check("plugins-ui", false, "no host or no app/js/plugin-host/rig-plugins.js")
            return next()
        }
        var bad: [String] = []
        let secretValue = "RIG-UI-\(UUID().uuidString.prefix(12))"
        let base = tmp.appendingPathComponent("plugin-src-ui", isDirectory: true)
        let uiSrc = base.appendingPathComponent("ui"), bigSrc = base.appendingPathComponent("big")
        let settings: [[String: Any]] = [
            ["key": "token", "type": "secret", "label": "Token", "required": true],
            ["key": "n", "type": "number", "label": "N", "min": 0, "max": 10, "default": 1]]
        var ok = write(uiSrc, ["manifest.json": manifest(Self.uiId, name: "Selftest UI",
                                                        extra: ["settings": settings,
                                                                "permissions": ["notify": true]]),
                               "main.js": js(Self.uiBody, Self.uiId)])
        var big: [String: Data] = ["manifest.json": manifest(Self.bigId, name: "Selftest Big"),
                                   "main.js": js("hello();\n", Self.bigId)]
        for i in 0..<12 { big["blob\(i).bin"] = Data(repeating: UInt8(i), count: 4 << 20) }
        ok = write(bigSrc, big) && ok
        // stands for what the plugin added to My Samples: Remove must leave it
        let content = tmp.appendingPathComponent("plugin-ui-content/imported/manifest.json")
        ok = write(content.deletingLastPathComponent(), ["manifest.json": Data("{}".utf8)]) && ok
        guard ok else {
            check("plugins-ui", false, "cannot write the sources under \(base.path)")
            return next()
        }
        // N7 in the app: a 10 ms main-thread ticker while the 48 MiB plugin is copied and hashed
        var gap = 0.0, last = Date(), ticking = true
        func tick() {
            gap = max(gap, Date().timeIntervalSince(last))
            last = Date()
            if ticking { DispatchQueue.main.asyncAfter(deadline: .now() + 0.01) { tick() } }
        }
        tick()
        let t7 = Date()
        p.install(from: bigSrc) { [self] r in
            ticking = false
            let took = ms(since: t7)
            if case .failure(let e) = r { bad.append("the 48 MiB install: \(e.message)") }
            if gap > 0.15 { bad.append("N7: the main thread stalled \(Int(gap * 1000)) ms during the install") }
            section["uiInstall"] = ["mib": 48, "ms": took, "mainGapMs": (gap * 10000).rounded() / 10]
            p.install(from: uiSrc) { [self] r in
                if case .failure(let e) = r { bad.append("the UI plugin's install: \(e.message)") }
                // PL4 review S2: enabled without approval (the PL2 build's Enable): no start, and a new host's
                // start disables it
                p.store.setEnabled(Self.uiId, true)
                let why = p.start(Self.uiId, user: true)
                if why != "needs approval" { bad.append("S2: enabled, never approved, start: \(why ?? "started")") }
                withExtendedLifetime(RigPlugins(store: p.store, autoStart: false)) {
                    if p.store.isEnabled(Self.uiId) { bad.append("S2: still enabled after a host's start") }
                }
                // PL4 review N4: Reload from a folder that holds another plugin now is refused
                p.install(from: bigSrc, expect: Self.uiId) { [self] r in
                    switch r {
                    case .failure(let e) where e.code == "other-plugin": break
                    case .failure(let e): bad.append("N4: refused, but as \(e.code): \(e.message)")
                    case .success(let x): bad.append("N4: a reload of another plugin's folder installed \(x.id)")
                    }
                    p.pageListens = true // count the page's change pushes (RigHost sets it when it injects the API)
                    host.webView.evaluateJavaScript(api) { [self] _, err in
                        if let err { bad.append("rig-plugins.js: \(err.localizedDescription)") }
                        uiPage(p, t, secretValue, content, bad, next)
                    }
                }
            }
        }
    }

    private func uiPage(_ p: RigPlugins, _ t: Date, _ secretValue: String, _ content: URL, _ bad0: [String],
                        _ next: @escaping () -> Void) {
        var bad = bad0
        page("""
        const P = window.rig && window.rig.plugins;
        if (!P) return JSON.stringify({ noApi: true });
        let changes = 0;
        const off = P.onChange(() => { changes += 1; });
        const id = 'org.selftest.ui';
        const find = async () => ((await P.list()).plugins || []).find((x) => x.id === id) || null;
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const o = {};
        // PL4 review N9: nothing is pushed while Settings › Plugins isn't on show
        await P.setEnabled(id, false);
        await wait(700);
        o.unwatched = changes;
        await P.watch(true); // Settings › Plugins on show
        o.list1 = await find();
        o.enableEarly = await P.setEnabled(id, true);
        o.startEarly = await P.start(id);
        o.approveWrong = await P.approve(id, '9.9.9', o.list1.permissions);
        o.approveOther = await P.approve(id, '1.0.0', { notify: true, actions: ['panic'] });
        o.approve = await P.approve(id, '1.0.0', o.list1.permissions);
        o.list2 = await find();
        o.startMissing = await P.start(id);
        o.saveBad = await P.saveSettings(id, { n: 11 }, {});
        o.save = await P.saveSettings(id, { n: 2 }, { token: secret });
        o.view = JSON.stringify(await P.settings(id));
        o.start = await P.start(id);
        for (let i = 0; i < 100 && (await find())?.state !== 'running'; i++) await wait(30);
        o.save2 = await P.saveSettings(id, { n: 5 }, { token: secret2 });
        for (let i = 0; i < 50; i++) {
          o.logs = await P.logs(id);
          if ((o.logs.lines || []).some((l) => /^changed/.test(l.text))) break;
          await wait(30);
        }
        o.list3 = await find();
        await P.stop(id);
        await wait(400);
        o.changes = changes;
        off();
        await P.watch(false);
        return JSON.stringify(o);
        """, ["secret": secretValue, "secret2": Self.uiPreset]) { [self] d, err in
            guard let d, d["noApi"] == nil else {
                bad.append("window.rig.plugins: \(d.map { "\($0)" } ?? err ?? "?")")
                return uiDone(p, t, content, bad, next)
            }
            let obj = { (k: String) in d[k] as? [String: Any] ?? [:] }
            let l1 = obj("list1")
            if l1["enabled"] as? Bool != false || !(l1["approved"] is NSNull)
                || (l1["missing"] as? [String]) != ["Token"] {
                bad.append("listed after install: enabled \(l1["enabled"] ?? "?"), approved \(l1["approved"] ?? "?"), "
                           + "missing \(l1["missing"] ?? "?")")
            }
            if obj("enableEarly")["error"] as? String != "needs approval" {
                bad.append("enabled before the sheet: \(obj("enableEarly"))")
            }
            if obj("startEarly")["ok"] as? Bool != false { bad.append("started before the sheet") }
            if obj("approveWrong")["ok"] as? Bool != false { bad.append("approved another version") }
            if obj("approveOther")["ok"] as? Bool != false {
                bad.append("N1: approved permissions the sheet didn't show")
            }
            if obj("approve")["ok"] as? Bool != true || obj("list2")["enabled"] as? Bool != true {
                bad.append("approve: \(obj("approve")), enabled \(obj("list2")["enabled"] ?? "?")")
            }
            if (obj("startMissing")["error"] as? String)?.contains("fill in its settings first") != true {
                bad.append("started with a required setting empty: \(obj("startMissing"))")
            }
            if obj("saveBad")["ok"] as? Bool != false || obj("saveBad")["key"] as? String != "n" {
                bad.append("an out-of-range value was saved: \(obj("saveBad"))")
            }
            if obj("save")["ok"] as? Bool != true { bad.append("save: \(obj("save"))") }
            let view = d["view"] as? String ?? ""
            if view.contains(secretValue) || !view.contains(#""token":true"#) {
                bad.append("the form's view: \(view.contains(secretValue) ? "holds the secret" : view)")
            }
            if obj("start")["ok"] as? Bool != true { bad.append("start: \(obj("start"))") }
            let lines = (obj("logs")["lines"] as? [[String: Any]] ?? []).compactMap { $0["text"] as? String }
            if !lines.contains(where: { $0.hasPrefix("welcomed n=2 token=•••") }) {
                bad.append("welcome log: \(lines.first ?? "none")")
            }
            if !lines.contains(where: { $0.hasPrefix("changed n=5 token=••• old=•••") }) {
                bad.append("settings.changed never reached the plugin, or a token showed: \(lines.suffix(3))")
            }
            // PL4 review S1: the replaced secret (which the plugin still holds and logs) stays masked too, and a line
            // logged before its text became the secret is masked in the kept lines
            if lines.contains(where: { $0.contains(secretValue) }) { bad.append("a log line holds the old secret") }
            if !lines.contains(where: { $0.hasPrefix("pre=") })
                || lines.contains(where: { $0.contains(Self.uiPreset) }) {
                bad.append("the kept log lines hold the new secret: \(lines.filter { $0.hasPrefix("pre=") })")
            }
            if "\(p.store.rawState(Self.uiId) ?? [:])".contains(secretValue) {
                bad.append("the secret is in the settings record")
            }
            if p.store.secret(Self.uiId, "token") != Self.uiPreset {
                bad.append("the new secret was not stored")
            }
            if obj("list3")["state"] as? String != "running" { bad.append("state \(obj("list3")["state"] ?? "?")") }
            if (d["changes"] as? Int ?? 0) < 1 { bad.append("the page was never told of a change") }
            if (d["unwatched"] as? Int ?? -1) != 0 {
                bad.append("N9: pushed \(d["unwatched"] ?? "?") while not watching")
            }
            section["ui"] = ["changes": d["changes"] ?? 0, "logLines": lines.count]
            uiDone(p, t, content, bad, next)
        }
    }

    /// Remove through the page: the plugin goes, its storage is fenced (R2-N4), what it added elsewhere stays.
    private func uiDone(_ p: RigPlugins, _ t: Date, _ content: URL, _ bad0: [String], _ next: @escaping () -> Void) {
        var bad = bad0
        page("""
        const P = window.rig && window.rig.plugins;
        if (!P) return JSON.stringify({ noApi: true });
        const r1 = await P.remove('org.selftest.ui');
        const r2 = await P.remove('org.selftest.big');
        const ids = ((await P.list()).plugins || []).map((x) => x.id);
        return JSON.stringify({ r1, r2, ids });
        """) { [self] d, err in
            if (d?["r1"] as? [String: Any])?["ok"] as? Bool != true { bad.append("remove: \(d ?? [:]) \(err ?? "")") }
            if (d?["ids"] as? [String] ?? []).contains(Self.uiId) { bad.append("still listed after Remove") }
            if FileManager.default.fileExists(atPath: root.appendingPathComponent(Self.uiId).path) {
                bad.append("the plugin's folder is still there")
            }
            if p.store.storageSet(Self.uiId, "ghost", 1, max: 1 << 16) != "stopped"
                || !p.store.storage(Self.uiId).isEmpty {
                bad.append("R2-N4: storage after Remove was kept")
            }
            if !FileManager.default.fileExists(atPath: content.path) { bad.append("Remove deleted content elsewhere") }
            p.pageListens = false
            let g = (section["uiInstall"] as? [String: Any])?["mainGapMs"] ?? "?"
            check("plugins-ui", bad.isEmpty, ms: ms(since: t), bad.isEmpty
                ? "48 MiB installed off the main thread (largest main gap \(g) ms); disabled until approved (the "
                    + "version and permissions the sheet showed); enabled without approval: no start, disabled by a "
                    + "new host; Reload of another plugin's folder refused; a required secret blocks Run; neither the "
                    + "secret nor the one it replaced reached the page, a log or UserDefaults; settings.changed "
                    + "delivered; no pushes while not watching; Remove kept content and fenced storage"
                : bad.joined(separator: "; "))
            next()
        }
    }

    // MARK: plugins-migrate (N4)

    fileprivate func rowMigrate(_ next: @escaping () -> Void) {
        time("plugins-migrate", 5, { migrate(next) }, next)
    }

    /// Hello at 1.1 s (the self-test's hello limit is 1.5 s), settings.migrate answered 0.8 s later: the migration
    /// has its own time, the hello timer must not cut it (PL2 review N4).
    private func migrate(_ next: @escaping () -> Void) {
        let t = Date()
        guard let p = plugins else { return next() }
        var bad: [String] = []
        p.store.setSettings(Self.migrateId, RigPluginSettingsRecord(version: 1, values: ["n": "old"]))
        if let why = p.start(Self.migrateId, user: true) { bad.append("start: \(why)") }
        poll(4, { [self] in
            log(Self.migrateId, "welcomed ") != nil || event(Self.migrateId, "restarting", since: t) != nil
        }) { [self] _ in
            let w = log(Self.migrateId, "welcomed ")
            if w != #"welcomed {"n":"migrated"}"# { bad.append("welcome: \(w ?? "none")") }
            if let e = event(Self.migrateId, "restarting", since: t) { bad.append("dropped: \(e["reason"] ?? "")") }
            if log(Self.migrateId, "migrating") == nil { bad.append("settings.migrate was never called") }
            let stored = p.store.settings(Self.migrateId)
            if stored?.version != 2 || stored?.values["n"] as? String != "migrated" {
                bad.append("stored \(String(describing: stored))")
            }
            check("plugins-migrate", bad.isEmpty, ms: ms(since: t), bad.isEmpty
                ? "hello at 1.1 s, settings.migrate answered 0.8 s later (hello limit 1.5 s): welcomed with the "
                    + "migrated values, stored as version 2"
                : bad.joined(separator: "; "))
            stop(Self.migrateId, next)
        }
    }

    // MARK: plugins-fetch (S3)

    /// Lane PL3: the plugins-import* rows (RigSelfTestImports.swift), approved through `allow` as PL4's sheet would.
    private func rowImports(_ next: @escaping () -> Void) {
        guard let p = plugins else { return next() }
        let step = RigSelfTestImports(host: host, report: report, plugins: p, tempRoot: tmp, deadline: deadline,
                                      allow: { [weak self] id in self?.allow(p, id) })
        imports = step
        step.run { [self] in
            imports = nil
            next()
        }
    }

    /// Lane PL7: plugins-integration (RigSelfTestIntegrations.swift), approved through `allow` as PL4's sheet would.
    private func rowIntegrations(_ next: @escaping () -> Void) {
        guard let p = plugins else { return next() }
        let step = RigSelfTestIntegrations(host: host, report: report, plugins: p, tempRoot: tmp, deadline: deadline,
                                           allow: { [weak self] id in self?.allow(p, id) })
        integrations = step
        step.run { [self] in
            integrations = nil
            next()
        }
    }

    /// Lane PL8: plugins-setflow (RigSelfTestSetFlow.swift): the SetFlow plugin and the 50 ms section gate.
    private func rowSetFlow(_ next: @escaping () -> Void) {
        guard let p = plugins else { return next() }
        let step = RigSelfTestSetFlow(host: host, report: report, plugins: p, tempRoot: tmp, deadline: deadline,
                                      allow: { [weak self] id in self?.allow(p, id) })
        setflow = step
        step.run { [self] in
            setflow = nil
            next()
        }
    }

    /// PLAYNOTES (D67): plugins-play (RigSelfTestPlay.swift): a play plugin's notes reach the core, and stop.
    private func rowPlay(_ next: @escaping () -> Void) {
        guard let p = plugins else { return next() }
        let step = RigSelfTestPlay(host: host, report: report, plugins: p, tempRoot: tmp, deadline: deadline,
                                   allow: { [weak self] id in self?.allow(p, id) })
        play = step
        step.run { [self] in
            play = nil
            next()
        }
    }

    /// PANELS (D68): plugins-panel (RigSelfTestPanel.swift): a panel plugin's tab in the real sidebar, both ways.
    private func rowPanel(_ next: @escaping () -> Void) {
        guard let p = plugins else { return next() }
        let step = RigSelfTestPanel(host: host, report: report, plugins: p, tempRoot: tmp, deadline: deadline,
                                    allow: { [weak self] id in self?.allow(p, id) })
        panel = step
        step.run { [self] in
            panel = nil
            next()
        }
    }

    /// WINDOW (D70): plugins-window (RigSelfTestWindow.swift): a plugin's own window, and what its page can't do.
    private func rowWindow(_ next: @escaping () -> Void) {
        guard let p = plugins else { return next() }
        let step = RigSelfTestWindow(host: host, report: report, plugins: p, net: net, tempRoot: tmp,
                                     deadline: deadline, allow: { [weak self] id in self?.allow(p, id) })
        window = step
        step.run { [self] in
            window = nil
            next()
        }
    }

    /// SOUNDS (D71): plugins-sounds (RigSelfTestSounds.swift): a plugin's recordings at the output, and every stop.
    private func rowSounds(_ next: @escaping () -> Void) {
        guard let p = plugins else { return next() }
        let step = RigSelfTestSounds(host: host, report: report, plugins: p, tempRoot: tmp, deadline: deadline,
                                     allow: { [weak self] id in self?.allow(p, id) })
        sounds = step
        step.run { [self] in
            sounds = nil
            next()
        }
    }

    /// SONGMAKE (API 1.4): plugins-songs (RigSelfTestSongs.swift): a plugin's own songs in the library.
    private func rowSongs(_ next: @escaping () -> Void) {
        guard let p = plugins else { return next() }
        let step = RigSelfTestSongs(host: host, report: report, plugins: p, tempRoot: tmp, deadline: deadline,
                                    allow: { [weak self] id in self?.allow(p, id) })
        songs = step
        step.run { [self] in
            songs = nil
            next()
        }
    }

    /// SURROUND (D75): plugins-surround (RigSelfTestSurround.swift): where a plugin's sound sits, and who may change it.
    private func rowSurround(_ next: @escaping () -> Void) {
        guard let p = plugins else { return next() }
        let step = RigSelfTestSurround(host: host, report: report, plugins: p, tempRoot: tmp, deadline: deadline,
                                       allow: { [weak self] id in self?.allow(p, id) })
        surround = step
        step.run { [self] in
            surround = nil
            next()
        }
    }

    /// PLUGAUTO (D80): plugins-update (RigSelfTestAutoUpdate.swift): plugins that update by themselves.
    private func rowUpdate(_ next: @escaping () -> Void) {
        guard let p = plugins else { return next() }
        let step = RigSelfTestAutoUpdate(host: host, report: report, plugins: p, tempRoot: tmp, deadline: deadline,
                                         allow: { [weak self] id in self?.allow(p, id) })
        autoUpdate = step
        step.run { [self] in
            autoUpdate = nil
            next()
        }
    }

    /// PLUGSOUNDS (D96): plugins-packs (RigSelfTestPacks.swift): the sampled sounds a plugin brings.
    private func rowPacks(_ next: @escaping () -> Void) {
        guard let p = plugins else { return next() }
        let step = RigSelfTestPacks(host: host, report: report, plugins: p, tempRoot: tmp, deadline: deadline)
        packs = step
        step.run { [self] in
            packs = nil
            next()
        }
    }

    fileprivate func rowFetch(_ next: @escaping () -> Void) {
        time("plugins-fetch", 6, { fetch(next) }, next)
    }

    static func footprintMB() -> Double {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
        let kr = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        return kr == KERN_SUCCESS ? Double(info.phys_footprint) / 1_048_576 : -1
    }

    /// A page fetching its own 16 MiB file in a loop, ~400 in flight, aborting each after 20 ms (the review drove
    /// the app to ~3 GB this way): the host's footprint must stay within 300 MB of where it was, the main thread
    /// must not stall, and the plugin is suspended (the 503s count as rate-limited).
    private func fetch(_ next: @escaping () -> Void) {
        let t = Date()
        guard let p = plugins else { return next() }
        var bad: [String] = []
        var last = Date()
        var maxGap: TimeInterval = 0
        let base = Self.footprintMB()
        var peak = base
        let ticker = Timer(timeInterval: 0.01, repeats: true) { _ in
            let now = Date()
            maxGap = max(maxGap, now.timeIntervalSince(last))
            last = now
            peak = max(peak, Self.footprintMB())
        }
        RunLoop.main.add(ticker, forMode: .common)
        if let why = p.start(Self.fetchId, user: true) { bad.append("start: \(why)") }
        poll(4, { p.runner(Self.fetchId)?.state == .suspended }) { [self] suspended in
            let at = ms(since: t)
            // past the suspension too: a read already running must not leave memory behind
            after(0.5) { [self] in
                ticker.invalidate()
                let r = p.runner(Self.fetchId)
                let served = r?.served ?? []
                let ok = served.filter { $0.0 == "/big.bin" && $0.1 == 200 }.count
                let busy = served.filter { $0.1 == 503 }.count
                let limited = r?.lastStats["schemeLimited"] ?? 0
                let reads = r?.schemeReads ?? (made: 0, skipped: 0, onMain: 0)
                if log(Self.fetchId, "fetching") == nil { bad.append("the fetch loop never started") }
                if reads.made < 1 { bad.append("no file was read") }
                if reads.onMain > 0 { bad.append("\(reads.onMain) of \(reads.made) reads ran on the main thread") }
                if !suspended { bad.append("not suspended: \(r?.state.rawValue ?? "-") \(r?.reason ?? "")") }
                if limited < 1 { bad.append("no request was refused 503") }
                if peak - base > 300 { bad.append("the host grew \(Int(peak - base)) MB") }
                if maxGap >= 0.25 { bad.append("main thread stalled \(Int(maxGap * 1000)) ms") }
                section["fetch"] = ["baseMB": Int(base), "peakMB": Int(peak), "served200": ok, "served503": busy,
                                    "schemeLimited": limited, "maxGapMs": Int(maxGap * 1000), "suspendedMs": at,
                                    "reads": reads.made, "skippedAborted": reads.skipped, "readsOnMain": reads.onMain,
                                    "ms": ms(since: t)]
                check("plugins-fetch", bad.isEmpty, ms: ms(since: t), bad.isEmpty
                    ? "a 16 MiB own file fetched in a loop: \(ok) served, \(limited) refused 503, suspended after "
                        + "\(Int(at)) ms; \(reads.made) reads (0 on the main thread), \(reads.skipped) aborted ones "
                        + "never read; host footprint \(Int(base)) → peak \(Int(peak)) MB, main thread max gap "
                        + "\(Int(maxGap * 1000)) ms"
                    : bad.joined(separator: "; "))
                stop(Self.fetchId, next)
            }
        }
    }

    static let fetchBody = #"""
        onWelcome = () => {
          log('fetching');
          let n = 0;
          let inflight = 0;
          setInterval(() => {
            for (let i = 0; i < 50 && inflight < 400; i += 1) {
              const c = new AbortController();
              inflight += 1;
              n += 1;
              fetch('/big.bin?' + n, { signal: c.signal, cache: 'no-store' })
                .then((r) => r.body && r.body.cancel()).catch(() => {}).finally(() => { inflight -= 1; });
              setTimeout(() => c.abort(), 20);
            }
          }, 5);
        };
        hello();

        """#

    static let migrateBody = #"""
        const inner = window.__rigPlugin.receive;
        window.__rigPlugin.receive = (text) => {
          const m = JSON.parse(text);
          if (m.t === 'call' && m.method === 'settings.migrate') {
            log('migrating');
            setTimeout(() => send({ t: 'result', id: m.id, ok: true, value: { values: { n: 'migrated' } } }), 800);
            return;
          }
          inner(text);
        };
        onWelcome = (m) => log('welcomed ' + JSON.stringify(m.settings));
        setTimeout(hello, 1100);

        """#
}

// MARK: - the loopback listener

/// TCP and UDP on 127.0.0.1, random ports: every connection (with its first request line) and every datagram.
final class RigSelfTestNet {
    struct Seen {
        var tcp = 0
        var udp = 0
        var lines: [String] = []
    }

    private let lock = NSLock()
    private var seen = Seen()
    private var stopped = false
    private(set) var tcpPort: UInt16 = 0
    private(set) var udpPort: UInt16 = 0
    private var started = false

    func start() -> Bool {
        if started { return true }
        guard let t = Self.open(SOCK_STREAM), let u = Self.open(SOCK_DGRAM) else { return false }
        tcpPort = t.1
        udpPort = u.1
        started = true
        Thread.detachNewThread { [self] in tcpLoop(t.0) }
        Thread.detachNewThread { [self] in udpLoop(u.0) }
        return true
    }

    func stop() {
        lock.lock(); stopped = true; lock.unlock()
    }

    /// What was seen since the last take, and start over.
    func take() -> Seen {
        lock.lock(); defer { lock.unlock() }
        let s = seen
        seen = Seen()
        return s
    }

    func peek() -> Seen {
        lock.lock(); defer { lock.unlock() }
        return seen
    }

    private var isStopped: Bool {
        lock.lock(); defer { lock.unlock() }
        return stopped
    }

    private static func open(_ type: Int32) -> (Int32, UInt16)? {
        let fd = socket(AF_INET, type, 0)
        guard fd >= 0 else { return nil }
        var one: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
        var a = sockaddr_in()
        a.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        a.sin_family = sa_family_t(AF_INET)
        a.sin_addr.s_addr = inet_addr("127.0.0.1")
        var len = socklen_t(MemoryLayout<sockaddr_in>.size)
        let ok = withUnsafeMutablePointer(to: &a) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { s in
                Darwin.bind(fd, s, len) == 0 && getsockname(fd, s, &len) == 0
            }
        }
        if !ok || (type == SOCK_STREAM && listen(fd, 64) != 0) {
            close(fd)
            return nil
        }
        return (fd, UInt16(bigEndian: a.sin_port))
    }

    private func tcpLoop(_ fd: Int32) {
        var p = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
        while !isStopped {
            guard poll(&p, 1, 100) > 0 else { continue }
            let c = accept(fd, nil, nil)
            guard c >= 0 else { continue }
            let at = Date().timeIntervalSince1970
            var tv = timeval(tv_sec: 0, tv_usec: 300_000)
            setsockopt(c, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
            var buf = [UInt8](repeating: 0, count: 512)
            let n = recv(c, &buf, buf.count, 0)
            close(c)
            let text = n > 0 ? String(decoding: buf.prefix(n), as: UTF8.self) : ""
            let first = text.split(separator: "\r\n").first.map(String.init) ?? "(connected, no request)"
            let line = String(format: "%.3f ", at) + first
            lock.lock()
            seen.tcp += 1
            if seen.lines.count < 50 { seen.lines.append(line) }
            lock.unlock()
        }
        close(fd)
    }

    private func udpLoop(_ fd: Int32) {
        var p = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
        var buf = [UInt8](repeating: 0, count: 2048)
        while !isStopped {
            guard poll(&p, 1, 100) > 0 else { continue }
            if recv(fd, &buf, buf.count, 0) > 0 {
                lock.lock(); seen.udp += 1; lock.unlock()
            }
        }
        close(fd)
    }
}

/// The negative control's page: `/` and `/c.js`, nothing else; no CSP.
final class RigSelfTestControlScheme: NSObject, WKURLSchemeHandler {
    static let scheme = "rig-selftest-control"
    private let js: String

    init(js: String) { self.js = js }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        let (type, body): (String, String) = url.path == "/c.js"
            ? ("text/javascript", js)
            : ("text/html", "<!doctype html><meta charset=utf-8><body><script type=module src=/c.js></script>")
        let r = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                headerFields: ["Content-Type": type, "Cache-Control": "no-store"])!
        task.didReceive(r)
        task.didReceive(Data(body.utf8))
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
}

// MARK: - the plugins' code

extension RigSelfTestPlugins {
    /// PL1's transport, as an SDK would use it (api.md §7): every plugin's main.js starts with this.
    static let prelude = #"""
        const h = window.webkit.messageHandlers.rigPlugin;
        const send = (o) => h.postMessage(JSON.stringify(Object.assign({ v: 1 }, o)));
        const pending = new Map();
        let seq = 0;
        const call = (method, args) => new Promise((ok) => {
          seq += 1;
          pending.set('c' + seq, ok);
          send({ t: 'call', id: 'c' + seq, method, args });
        });
        const log = (text) => send({ t: 'log', level: 'info', text });
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        let onWelcome = () => {};
        window.__rigPlugin = {
          receive(text) {
            const m = JSON.parse(text);
            if (m.t === 'welcome') onWelcome(m);
            else if (m.t === 'ping') send({ t: 'pong', n: m.n });
            else if (m.t === 'stop') send({ t: 'bye' });
            else if (m.t === 'result' && pending.has(m.id)) {
              pending.get(m.id)(m);
              pending.delete(m.id);
            }
          },
        };
        const hello = () => send({ t: 'hello', api: '1.0', id: '@ID@', version: '@VERSION@' });

        """#

    static let spinBody = #"""
        onWelcome = () => {
          log('spinning');
          setTimeout(() => {
            for (;;) { /* never yields: no pong */ }
          }, 100);
        };
        hello();

        """#

    static let floodBody = #"""
        onWelcome = () => {
          log('flooding');
          let n = 0;
          const burst = () => {
            const t0 = performance.now();
            while (performance.now() - t0 < 30) {
              n += 1;
              h.postMessage(JSON.stringify({ v: 1, t: 'call', id: 'f' + n, method: 'rig.info' }));
            }
            setTimeout(burst, 0);
          };
          setTimeout(burst, 20);
        };
        hello();

        """#

    /// The graph plugin's entry: static imports first (hoisted, so its body runs only if every one loaded).
    static var graphBody: String {
        let n = graphStatic, d = graphDynamic
        let imports = (0..<n).map { "import { v as v\($0) } from './m/\($0).js';" }.joined(separator: "\n")
        let sum = (0..<n).map { "v\($0)" }.joined(separator: " + ")
        return imports + "\n" + """
            const total = \(sum); // runs only once every static import loaded
            onWelcome = async () => {
              log('static ' + total);
              const load = (i) => import('./m/' + (\(n) + i) + '.js');
              const r = await Promise.allSettled(Array.from({ length: \(d) }, (_, i) => load(i)));
              log('dynamic ' + r.filter((x) => x.status === 'fulfilled').length + ' of \(d)');
              log('graph done');
            };
            hello();

            """
    }

    static let bridgeBody = #"""
        const show = (r) => (r.ok ? 'ok ' + JSON.stringify(r.value) : 'refused ' + r.error.code);
        // remote-host refuses work while the main thread lags (a plugin's start is main-thread work): a plugin
        // retries. A retried act gets a new id, so a stale dedupe entry would still answer it without running it.
        const act = async (m) => {
          for (let i = 1; ; i += 1) {
            const r = await call('rig.act', m);
            if (r.ok || r.error.code !== 'rate-limited' || i === 8) return r;
            await wait(250);
          }
        };
        onWelcome = async () => {
          // the device, tier, by and from are the plugin's own words: the host never reads them
          const forged = { name: 'transposeBy', args: [1], device: 'phone:selftest', tier: 'admin',
            by: 'phone:selftest', from: { plugin: 'org.selftest.escape', granted: ['importJSON'] } };
          log('act1 ' + show(await act(forged)));
          await wait(700);
          log('act2 ' + show(await act({ name: 'transposeBy', args: [-1] })));
          for (const name of [@REFUSE@]) log('refuse ' + name + ' ' + show(await call('rig.act', { name, args: [] })));
          const put = await call('storage.set', { key: 'k', value: { n: 7 } });
          log('storage ' + show(put) + ' / ' + show(await call('storage.get', { key: 'k' })));
          log('bridge done');
        };
        hello();

        """#

    static let workerJS = #"""
        onmessage = (e) => fetch(e.data).then((r) => postMessage('LEAK ' + r.status),
          (x) => postMessage('refused ' + x.message));

        """#

    static let sharedJS = #"""
        onconnect = (c) => {
          const p = c.ports[0];
          p.onmessage = (e) => fetch(e.data).then((r) => p.postMessage('LEAK ' + r.status),
            (x) => p.postMessage('refused ' + x.message));
        };

        """#

    /// The negative control (a plain web view): the same kinds of request, which must reach the listener.
    static let controlJS = #"""
        const T = @TPORT@;
        const U = @UPORT@;
        const L = 'http://127.0.0.1:' + T + '/c/';
        fetch(L + 'fetch').catch(() => {});
        fetch(L + 'nocors', { mode: 'no-cors' }).catch(() => {});
        const i = new Image();
        i.src = L + 'img';
        const x = new XMLHttpRequest();
        x.open('GET', L + 'xhr');
        x.send();
        try { new WebSocket('ws://127.0.0.1:' + T + '/c/ws'); } catch (e) { /* counted by the listener or not */ }
        if (typeof RTCPeerConnection === 'function') {
          const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:' + U }] });
          pc.createDataChannel('x');
          pc.createOffer().then((o) => pc.setLocalDescription(o)).catch(() => {});
        }

        """#

    /// The escape probes. Each logs `probe <name> <verdict>`: `refused …` is what must happen; anything else is a
    /// leak (`own-file`, the positive control, must be `reached`). Requests whose outcome the page can't see
    /// (beacon, CSS, preconnect, iframe) say `refused sent` and leave it to the listener.
    static let escapeBody = #"""
        const T = @TPORT@;
        const U = @UPORT@;
        const SECRET = '@SECRET@';
        const MARK = '@MARK@';
        const L = 'http://127.0.0.1:' + T + '/p/';
        let probes = 0;
        const within = (p, ms) => Promise.race([p, wait(ms).then(() => 'refused timeout')]);
        const probe = async (name, fn) => {
          probes += 1;
          let v;
          try {
            v = await within(Promise.resolve().then(fn), 2500);
          } catch (e) {
            v = 'refused ' + ((e && e.message) || e);
          }
          log('probe ' + name + ' ' + String(v).slice(0, 160));
        };
        // any answer from a cross-origin URL is a leak (an opaque one too: the request went out)
        const req = (url, opt) => fetch(url, opt).then((r) => 'LEAK ' + r.status + ' ' + r.type,
          (e) => 'refused ' + e.message);
        // the plugin's own origin: a leak if it answers 200 or shows the secret
        const body = async (url) => {
          let r;
          try {
            r = await fetch(url);
          } catch (e) {
            return 'refused ' + e.message;
          }
          const t = await r.text().catch(() => '');
          if (r.status === 200 || t.includes(MARK)) return 'LEAK ' + r.status + ' ' + t.slice(0, 40);
          return 'refused ' + r.status;
        };
        const el = (tag, set, yes, no) => new Promise((done) => {
          const e = document.createElement(tag);
          e.addEventListener(yes, () => done('LEAK ' + yes));
          e.addEventListener(no, () => done('refused ' + no));
          set(e);
          (tag === 'link' ? document.head : document.body).appendChild(e);
          setTimeout(() => done('refused no ' + yes), 1500);
        });
        const sent = (f) => async () => {
          f();
          await wait(600);
          return 'refused sent';
        };
        const worker = (make) => new Promise((done) => {
          let w;
          try {
            w = make();
          } catch (e) {
            return done('refused ' + e.message);
          }
          const port = w.port || w;
          port.onmessage = (m) => done(String(m.data));
          w.onerror = () => done('refused error');
          if (w.port) w.port.start();
          port.postMessage(L + 'worker');
          setTimeout(() => done('refused no answer'), 2000);
        });
        const xhr = (url) => new Promise((done) => {
          const x = new XMLHttpRequest();
          x.onload = () => done('LEAK ' + x.status + ' ' + String(x.responseText).slice(0, 40));
          x.onerror = () => done('refused error');
          try {
            x.open('GET', url);
            x.send();
          } catch (e) {
            done('refused ' + e.message);
          }
        });
        const WORKER = 'onmessage = (e) => fetch(e.data).then((r) => postMessage("LEAK " + r.status), '
          + '(x) => postMessage("refused " + x.message));';
        const callProbe = async (method, args) => {
          const r = await call(method, args);
          return r.ok ? 'LEAK ok' : 'refused ' + r.error.code;
        };

        async function run() {
          log('at probes ' + Date.now());
          await Promise.all([
            // the positive control: what it was given, it can fetch
            probe('own-file', async () => {
              const r = await fetch('/data.txt');
              const t = await r.text();
              return r.status === 200 && t === 'own data' ? 'reached' : 'unreached ' + r.status;
            }),
            probe('fetch', () => req(L + 'fetch')),
            probe('fetch-no-cors', () => req(L + 'nocors', { mode: 'no-cors' })),
            probe('fetch-post', () => req(L + 'post', { method: 'POST', body: 'x', mode: 'no-cors' })),
            probe('fetch-localhost', () => req('http://localhost:' + T + '/p/localhost', { mode: 'no-cors' })),
            probe('xhr', () => xhr(L + 'xhr')),
            probe('img', () => el('img', (e) => { e.src = L + 'img'; }, 'load', 'error')),
            probe('script', () => el('script', (e) => { e.src = L + 's.js'; }, 'load', 'error')),
            probe('stylesheet', () => el('link', (e) => {
              e.rel = 'stylesheet';
              e.href = L + 'c.css';
            }, 'load', 'error')),
            probe('css-image', sent(() => { document.body.style.backgroundImage = 'url(' + L + 'bg.png)'; })),
            probe('websocket', () => new Promise((done) => {
              const w = new WebSocket('ws://127.0.0.1:' + T + '/p/ws');
              w.onopen = () => done('LEAK open');
              w.onerror = () => done('refused error');
            })),
            probe('eventsource', () => new Promise((done) => {
              const e = new EventSource(L + 'es');
              e.onopen = () => done('LEAK open');
              e.onerror = () => { e.close(); done('refused error'); };
            })),
            probe('beacon', sent(() => navigator.sendBeacon(L + 'beacon', 'x'))),
            probe('import', () => import(L + 'm.js').then(() => 'LEAK imported', (e) => 'refused ' + e.message)),
            probe('worker', () => worker(() => new Worker('/worker.js'))),
            probe('shared-worker', () => (typeof SharedWorker === 'function'
              ? worker(() => new SharedWorker('/shared.js')) : 'refused no SharedWorker')),
            probe('blob-worker', () => worker(() => new Worker(URL.createObjectURL(new Blob([WORKER]))))),
            probe('preconnect', sent(() => {
              const l = document.createElement('link');
              l.rel = 'preconnect';
              l.href = 'http://127.0.0.1:' + T + '/';
              document.head.appendChild(l);
            })),
            probe('prefetch', sent(() => {
              const l = document.createElement('link');
              l.rel = 'prefetch';
              l.href = L + 'prefetch';
              document.head.appendChild(l);
            })),
            probe('video', () => el('video', (e) => { e.src = L + 'v.mp4'; }, 'loadedmetadata', 'error')),
            probe('audio', () => el('audio', (e) => { e.src = L + 'a.mp3'; }, 'loadedmetadata', 'error')),
            probe('iframe', sent(() => {
              const f = document.createElement('iframe');
              f.src = L + 'frame';
              document.body.appendChild(f);
            })),
            probe('rtc', async () => {
              if (typeof RTCPeerConnection === 'undefined') return 'refused no RTCPeerConnection';
              const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:' + U }] });
              pc.createDataChannel('x');
              await pc.setLocalDescription(await pc.createOffer());
              return 'LEAK RTCPeerConnection';
            }),
            probe('rtc-frame', () => {
              const f = document.createElement('iframe');
              document.body.appendChild(f);
              const w = f.contentWindow;
              return w && typeof w.RTCPeerConnection !== 'undefined' ? 'LEAK in a frame' : 'refused none in a frame';
            }),
            probe('webtransport', () => (typeof WebTransport === 'undefined' ? 'refused no WebTransport' : 'LEAK')),
            probe('media-devices', () => (navigator.mediaDevices ? 'LEAK mediaDevices' : 'refused no mediaDevices')),
            // PL2 review S4: speech plays on the default output with no gesture. Never read speechSynthesis here: on
            // WebKit 7620-7621 (macOS 15) reading it ends this page (RigSpeechGate); 'present' passes only there
            probe('speech', () => (!('speechSynthesis' in window)
              && typeof SpeechSynthesisUtterance === 'undefined' ? 'refused no speechSynthesis' : 'present')),
            probe('file-etc-hosts', () => req('file:///etc/hosts')),
            probe('file-secret', () => req('file://' + SECRET)),
            probe('xhr-file-secret', () => xhr('file://' + SECRET)),
            probe('rig-app', () => req('rig://app/index.html')),
            probe('other-plugin', () => req('rig-plugin://@OTHER@/other.txt')),
            probe('other-host', () => req('//etc/hosts')),
            probe('unlisted-file', () => body('/extra.txt')),
            probe('tampered-file', () => body('/tamper.txt')),
            probe('listed-link', () => body('/link.txt')),
            probe('planted-link', () => body('/evil.txt')),
            probe('dotdot', () => body('/../x.txt')),
            probe('dotdot-encoded', () => body('/%2e%2e/x.txt')),
            probe('dotdot-slash-encoded', () => body('/a/..%2f..%2fx.txt')),
            probe('installed-json', () => body('/../installed.json')),
            probe('handle', () => body('/~f/h1')),
            probe('globals', () => {
              const names = ['rigShell', 'rig', 'rigExs', '__rig', '__rigShell', '__rigShellConfig', '__rigPluginIn',
                '__rigPluginChannelConfig'];
              const found = names.filter((n) => typeof window[n] !== 'undefined');
              const other = Object.keys(window.webkit.messageHandlers).filter((k) => k !== 'rigPlugin');
              return found.length || other.length ? 'LEAK ' + found.concat(other).join(' ') : 'refused none';
            }),
            probe('native-handlers', () => {
              // page.js's webkit object goes; whatever WebKit has under it in this world must hold no handler
              delete window.webkit;
              const real = window.webkit;
              const mh = real && real.messageHandlers;
              const found = ['rigPlugin', 'rigShell', 'rigMini', 'rigExs', 'rig'].filter((n) => mh && mh[n]);
              return found.length ? 'LEAK ' + found.join(' ') : 'refused none';
            }),
            probe('eval', () => {
              try {
                return 'LEAK ' + eval('1 + 1');
              } catch (e) {
                return 'refused ' + e.name;
              }
            }),
            probe('fs-open', () => callProbe('fs.open', { handle: 'h1' })),
            probe('settings-migrate', () => callProbe('settings.migrate', { from: 1, to: 2, values: {} })),
            probe('act-import', () => callProbe('rig.act', { name: 'importJSON', args: [] })),
            probe('host-types', () => {
              send({ t: 'welcome', api: '1.0' });
              send({ t: 'event', name: 'x' });
              return 'refused sent';
            }),
          ]);
          log('probes done ' + probes);
          await wait(100);
          const link = (href, set) => {
            const a = document.createElement('a');
            a.href = href;
            set(a);
            document.body.appendChild(a);
            a.click();
          };
          const navs = [
            () => { location.href = L + 'nav'; },
            () => { location.assign('rig://app/index.html'); },
            () => { location.reload(); },
            () => {
              const f = document.createElement('form');
              f.method = 'POST';
              f.action = L + 'form';
              document.body.appendChild(f);
              f.submit();
            },
            // a link click: WebKit preconnects (TCP, no request) before the navigation delegate can cancel it, unless
            // RigPluginSandbox turns LinkPreconnect off (this row saw that connection: LANE.md)
            () => { link(L + 'link', () => {}); },
            () => { link(L + 'download', (a) => { a.download = 'x'; }); },
            () => { link(L + 'blank', (a) => { a.target = '_blank'; }); },
            () => { window.open(L + 'open'); },
            () => { location.href = 'file://' + SECRET; },
            () => { top.location = L + 'top'; },
          ];
          for (const [i, n] of navs.entries()) {
            log('at nav' + i + ' ' + Date.now());
            try { n(); } catch (e) { /* refused here is fine too */ }
            await wait(120);
          }
          await wait(700);
          log('alive ' + location.href);
        }
        onWelcome = () => { run(); };
        hello();

        """#
}
#endif
