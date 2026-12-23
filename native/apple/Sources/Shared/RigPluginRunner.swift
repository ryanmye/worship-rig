// One code plugin in its own hidden WKWebView (PLUGINS-PROPOSAL §2.2 option A, §2.3, §4.5). Lane PL2. macOS only.
// UNBUILT on Linux (compiled by mac-check). Modelled on RigImporter.swift's hidden page (:657-760), generalised.
//
// The sandbox, layer by layer (each one is tested by the self-test's `plugins-escape`; LANE.md has what each layer
// stopped on its own, measured on macOS 27 with a loopback TCP / UDP listener):
//   - its own WebContent process; a non-persistent data store; no window; unthrottled (it is never on screen);
//   - the page is rig-plugin://<id>/, a blank page the host writes that loads `entry` as a module;
//   - RigPluginScheme serves only the files of installed.json, each checked against its SHA-256 every time, never
//     through a link; nothing else (no file://, no rig://app, no other plugin's origin: one handler per view);
//   - a WKContentRuleList blocks every load outside rig-plugin://<id>/ (fetch, XHR, WebSocket, EventSource, beacons,
//     images, media, workers' fetches: measured 0 connections);
//   - the CSP `default-src 'self'; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none';
//     form-action 'none'` on every response and in the page (no 'unsafe-eval', no 'unsafe-inline');
//   - RigPluginNavigation allows the first main-frame load of the page and nothing after it (no reload, no
//     location change, no form, no download, no new window, no file panel, no camera / microphone);
//   - WebRTC (PeerConnection), WebTransport, media capture and link preconnect turned off with WKPreferences' feature
//     switches (WebKit SPI: no public API): WebRTC and WebTransport reach the network past the rule list and the CSP
//     (measured: STUN to a loopback UDP port with the rule list and the CSP on), and so does the TCP preconnect WebKit
//     makes for a link click before the navigation delegate can cancel it (measured: one connection, no request).
//     channel.js reports what the page has before any plugin code runs and RigPluginSession refuses the run unless
//     RTCPeerConnection, WebTransport and navigator.mediaDevices are gone; the preconnect switch can't be seen from
//     the page, so the run is refused if WebKit has no such switch (fail closed, also if the SPI disappears);
//   - only one native handler, `rigPlugin`, in the isolated world 'rig-plugin-channel'; the plugin's page world has
//     no handler at all (no rigShell / rig / rigExs either: they are the main page's). page.js gives the page PL1's
//     transport (webkit.messageHandlers.rigPlugin.postMessage(text) / __rigPlugin.receive(text)) over a MessagePort
//     to channel.js, which rate-limits before anything crosses to the app;
//   - the WebContent process must not be the main page's or another plugin's (checked after commit, fail closed);
//   - teardown kills the process if it outlives the view (a plugin in a busy loop does: measured, LANE.md).
#if os(macOS)
import Foundation
import WebKit

/// One of a plugin's pages, as RigPluginNavigation sees it: the hidden page (RigPluginRunner) or, API 1.2, its window's
/// (RigPluginWindow). Both get the same navigation rules.
protocol RigPluginPage: AnyObject {
    /// The one URL its main frame may load, once.
    var allowedURL: URL { get }
    func refusedNavigation(_ url: String)
    func committed(_ g: Int)
    func loadFinished(_ g: Int)
    func loadFailed(_ g: Int, _ why: String)
    func terminated(_ g: Int, reason: Int?)
}

// RigPluginRunState is in RigPluginPageHold.swift (pure, for the unit tests: lane PL8, skeptic S6).

final class RigPluginRunner: NSObject, RigPluginPage {
    static let scheme = "rig-plugin"
    static let world = WKContentWorld.world(name: "rig-plugin-channel")
    static let csp = "default-src 'self'; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; "
        + "form-action 'none'; worker-src 'self'"

    let plugin: RigInstalledPlugin
    let limits: RigPluginLimits
    weak var owner: RigPlugins?

    private(set) var state: RigPluginRunState = .stopped {
        didSet { if state != oldValue { owner?.runnersLive() } } // lane PL8: RigPower `plugins`
    }
    /// Why it last stopped, failed or was suspended (Settings › Plugins shows it, PL4).
    private(set) var reason: String?
    private var crash: RigCrashPolicy
    private(set) var session: RigPluginSession?
    private(set) var view: WKWebView?
    private var schemeHandler: RigPluginScheme?
    private var channel: RigPluginChannel?
    private var nav: RigPluginNavigation?
    /// Bumped for every view: a callback for an older one is ignored.
    private var gen = 0
    /// WINDOW: what its window's scheme handler counts a 503 under.
    var schemeGeneration: Int { gen }
    private(set) var pid: pid_t = 0
    /// The stamp of this view's acts (RigPlugins.nextSession: never the same twice, PL2 review S5).
    private(set) var runSession = 0
    /// The pending timers of this run, each removed when it fires (the 5 s ping alone would otherwise add 17 000 a
    /// day to a plugin that runs all day).
    private var timers: [Int: DispatchWorkItem] = [:]
    private var timerSeq = 0
    /// How many timers are pending (the self-test checks that a running plugin's don't pile up).
    var pendingTimers: Int { timers.count }
    private var stopWaiters: [() -> Void] = []
    private var actSeq = 0
    private var acts: [Int: DispatchWorkItem] = [:]
    private let clock0 = Date()

    // observations (main thread): the self-test and PL4's status read these
    private(set) var starts = 0
    private(set) var readies = 0
    private(set) var crashes = 0
    private(set) var drops = 0
    private(set) var navRefused: [String] = []
    private(set) var served: [(String, Int)] = []
    private(set) var logs: [String] = []
    /// PL4's Logs view: the latest `logKeep` lines with their level and time (already cleaned and redacted by the
    /// session), across this runner's views; `logs` above keeps the first 500 for the self-test.
    private(set) var recentLogs: [(at: Date, level: String, text: String)] = []
    static let logKeep = 200
    /// Every secret value this runner's sessions have held (PL4 review S1): each new session redacts them all.
    private(set) var heldSecrets: [String] = []
    /// Stopped by the crash rule (§4.5: 3 failures in 10 minutes), until the user starts it again (PL4's state).
    private(set) var crashStopped = false
    private(set) var refusals: [String: Int] = [:]
    private(set) var pids: [pid_t] = []
    /// Channel frames that reached the host (every view; the self-test's `plugins-flood` bounds it) and the last
    /// session's counters, kept when its view goes.
    private(set) var frames = 0
    private(set) var lastStats: [String: Int] = [:]
    /// What went to the plugin and in how many script calls (the self-test's `plugins-flood`).
    private(set) var outMessages = 0, outCalls = 0
    private var outbox: [String] = []
    /// Every end of this plugin's WebContent process (lane PLCI: WebKit's reason, how long after the start, whether
    /// the page had committed, what was served), at most 50. The self-test prints them when a plugin row fails.
    private(set) var exits: [RigPluginExit] = []
    /// This view's: when it was made, whether its page committed, what the scheme handler answered for it.
    private var viewStart = Date()
    private var viewCommitted = false
    private var viewServed: [String] = []

    init(plugin: RigInstalledPlugin, limits: RigPluginLimits) {
        self.plugin = plugin
        self.limits = limits
        crash = RigCrashPolicy(limits: limits)
    }

    var id: String { plugin.id }
    private var now: TimeInterval { Date().timeIntervalSince(clock0) }
    var allowedURL: URL { Self.pageURL(id) }

    private func event(_ name: String, _ detail: [String: Any] = [:]) {
        owner?.runnerEvent(self, name, detail)
    }

    private func after(_ s: TimeInterval, _ g: Int, _ f: @escaping () -> Void) {
        timerSeq += 1
        let k = timerSeq
        let t = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.timers[k] = nil
            guard self.gen == g else { return }
            f()
        }
        timers[k] = t
        DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: t)
    }

    // MARK: start

    /// Start (or restart after a crash). `user`: the user's own start (Run, Enable, Settings), which clears the crash
    /// count and a failure; a suspension lasts until the app relaunches (§3.4).
    func start(user: Bool) {
        if state == .suspended {
            event("refused", ["reason": reason ?? "suspended"])
            return
        }
        if user { crash.reset() }
        guard view == nil, state != .starting else { return }
        crashStopped = false
        state = .starting
        reason = nil
        gen += 1
        starts += 1
        let g = gen
        event("starting")
        guard let owner else { return fail("no host", restart: false) }
        owner.ruleList(for: plugin.id) { [weak self] list in
            guard let self, self.gen == g, self.state == .starting else { return }
            guard let list else { return self.fail("sandbox: the content rule list could not be made", restart: false) }
            // lane PLCI: a WebKit that lets a plugin page speak runs no plugin (RigSpeechGate)
            owner.speechGate { [weak self] gate in
                guard let self, self.gen == g, self.state == .starting else { return }
                switch gate {
                case .absent, .gated: self.makeView(list, g, speechGated: gate == .gated)
                case .open: self.fail(RigSpeechGate.refusal, restart: false)
                case nil: self.fail("sandbox: the speech synthesis check did not finish", restart: false)
                }
            }
        }
    }

    private func makeView(_ rules: WKContentRuleList, _ g: Int, speechGated: Bool) {
        guard let owner else { return }
        let conf = WKWebViewConfiguration()
        conf.websiteDataStore = .nonPersistent()
        conf.preferences.javaScriptCanOpenWindowsAutomatically = false
        conf.preferences.inactiveSchedulingPolicy = WKPreferences.InactiveSchedulingPolicy.none
        conf.preferences.isElementFullscreenEnabled = false
        conf.preferences.isFraudulentWebsiteWarningEnabled = false
        conf.mediaTypesRequiringUserActionForPlayback = .all
        conf.allowsAirPlayForMediaPlayback = false
        let missing = RigPluginSandbox.harden(conf.preferences)
        if !missing.isEmpty {
            // a switch the page can't show (channel.js's `up` frame can't see a preconnect): fail closed here
            return fail("sandbox: WebKit has no switch for \(missing.joined(separator: ", "))", restart: false)
        }
        let sch = RigPluginScheme(runner: self, plugin: plugin, generation: g, limits: limits)
        conf.setURLSchemeHandler(sch, forURLScheme: Self.scheme)
        let ucc = WKUserContentController()
        ucc.add(rules)
        let ch = RigPluginChannel(runner: self, generation: g)
        ucc.add(ch, contentWorld: Self.world, name: "rigPlugin")
        // PL3: only an importer's channel lets an out.write chunk pass 64 KiB
        var cl = limits
        if plugin.manifest.kind != .importer { cl.chunkBytes = 0 }
        ucc.addUserScript(WKUserScript(source: owner.channelScript(cl), injectionTime: .atDocumentStart,
                                       forMainFrameOnly: true, in: Self.world))
        // PL1's transport (api.md §7) in the plugin's own world: webkit.messageHandlers.rigPlugin and
        // __rigPlugin.receive over channel.js's port (page.js); no native handler is in this world
        ucc.addUserScript(WKUserScript(source: owner.pageScript(), injectionTime: .atDocumentStart,
                                       forMainFrameOnly: true, in: .page))
        conf.userContentController = ucc
        let wv = WKWebView(frame: NSRect(x: 0, y: 0, width: 320, height: 240), configuration: conf)
        wv.isInspectable = owner.inspectable
        let n = RigPluginNavigation(page: self, generation: g)
        wv.navigationDelegate = n
        wv.uiDelegate = n
        schemeHandler = sch
        channel = ch
        nav = n
        view = wv
        pid = 0
        viewStart = Date()
        viewCommitted = false
        viewServed = []
        runSession = owner.nextSession()
        session = RigPluginSession(manifest: plugin.manifest, limits: limits, rigVersion: owner.rigVersion,
                                   extraMethods: Set(owner.extraMethods.keys),
                                   stored: owner.settingsRecord(for: plugin), grants: owner.grants(for: plugin),
                                   speechGated: speechGated, pastSecrets: heldSecrets,
                                   soundPack: { [weak owner, plugin] in owner?.packs?.greeting(plugin.id, plugin.manifest) })
        heldSecrets = session?.secretValues ?? heldSecrets
        after(limits.helloTimeout, g) { [weak self] in
            // the hello only: once it came, a migration has its own 5 s (migrateTimeout; PL2 review N4)
            guard let self, self.state == .starting, self.session?.helloed != true else { return }
            self.dropped("no hello within \(Int(self.limits.helloTimeout)) s")
        }
        wv.load(URLRequest(url: Self.pageURL(plugin.id)))
    }

    static func pageURL(_ id: String) -> URL { URL(string: "\(scheme)://\(id)/")! }

    // MARK: channel frames

    fileprivate func frame(_ body: Any, _ g: Int) {
        guard g == gen, let session else { return }
        // stopped before its hello (Disable or Remove right after Run): it is never welcomed, and its teardown comes
        // at stopGrace. Before this, the welcome cancelled the teardown and set it running: a disabled plugin acted
        // (found by the plugins-reload row with the S6 fix reverted)
        if state == .stopping, !session.helloed { return }
        frames += 1
        apply(session.receive(body, now: now), g)
    }

    private func apply(_ outs: [RigPluginSession.Output], _ g: Int) {
        for o in outs {
            guard g == gen else { return }
            switch o {
            case .send(let d):
                deliver(d)
            case .end(let r, let suspend):
                end(r, suspend: suspend)
                return
            case .ready:
                // welcomed while being stopped (a migration answered within the grace): it stays stopping, and its
                // teardown stays set
                guard state == .starting else { continue }
                readies += 1
                timers.values.forEach { $0.cancel() }
                timers.removeAll()
                state = .running
                event("ready", ["pid": Int(pid)])
                schedulePing(g)
            case .migrating:
                // PL1 api.md §5.3: 5 s for settings.migrate, then the stored values that fit and the defaults
                after(limits.migrateTimeout, g) { [weak self] in
                    guard let self, let s = self.session else { return }
                    self.apply(s.migrateTimedOut(), g)
                }
            case .storeSettings(let rec):
                owner?.storeSettings(plugin, rec)
            case .act(let callId, let name, let args):
                // a plugin being stopped (or not yet welcomed) changes nothing on the rig
                if state != .running, let s = session {
                    apply(s.actResult(callId: callId, ack: ["ok": false, "error": "stopped"]), g)
                    continue
                }
                runAct(callId, name, args, g)
            case .hostCall(let callId, let method, let args):
                // as for acts (PL2 review round 2 R2-N5): a stopping importer's fs / out / convert calls never run
                if state != .running, let s = session {
                    s.answered(callId)
                    deliver(s.error(callId, "stopped", "\(method): the plugin is being stopped"))
                    continue
                }
                guard let h = owner?.extraMethods[method] else { continue }
                h(self, method, args) { [weak self] r in
                    guard let self, self.gen == g, let s = self.session else { return }
                    s.answered(callId) // its id may be used again (api.md §8.2)
                    switch r {
                    case .success(let v): self.deliver(s.ok(callId, v))
                    case .failure(let e):
                        self.deliver(s.error(callId, e.code, e.message))
                        // lane PL7: a handler's no-permission / rate-limited count like the session's own (§4.5)
                        self.apply(s.handlerRefused(e.code, method, now: self.now), g)
                    }
                }
            case .hostResult(let id, let method, let ok, let value, let error):
                owner?.hostResult?(self, id, method, ok, value, error)
            case .status(let st, let text):
                event("status", ["state": st, "text": text])
            case .progress(let p):
                owner?.progress?(self, p)
            case .log(let level, let text):
                if logs.count < 500 { logs.append(text) }
                recentLogs.append((Date(), level, text))
                if recentLogs.count > Self.logKeep { recentLogs.removeFirst(recentLogs.count - Self.logKeep) }
                NSLog("rig plugin %@ [%@]: %@", plugin.id, level, text)
                event("log", ["level": level, "text": text])
            case .notify(let text):
                owner?.notify(self, text)
            case .storageGet(let callId, let key):
                let v: Any = owner?.store.storage(plugin.id)[key] ?? NSNull()
                if let s = session { deliver(s.ok(callId, v)) }
            case .storageSet(let callId, let key, let value):
                // nil = stored (storageSet's answer); no host at all is `failed`
                let err: String? = owner.map {
                    $0.store.storageSet(plugin.id, key, value, max: limits.storageMaxBytes)
                } ?? "failed"
                if let s = session {
                    deliver(err.map { s.error(callId, $0, "storage.set: \($0)") } ?? s.ok(callId, NSNull()))
                }
            case .bye:
                if state == .stopping { teardown(kill: true) }
            case .refused(let what, let code):
                refusals[code, default: 0] += 1
                // never the message's arguments (a secret could be in them: N6); the name is display-cleaned (N8)
                if refusals[code]! <= 20 {
                    NSLog("rig plugin %@: refused %@ (%@)", plugin.id, RigPluginText.display(what, max: 80), code)
                }
            }
        }
    }

    /// PL4: the user saved new settings; a running plugin gets `settings.changed` (api.md §10). Every secret value
    /// this runner's sessions held stays redacted from then on, and a new one is masked in the lines already kept
    /// (PL4 review S1: the plugin may have logged it before the user typed it).
    func settingsChanged(_ values: [String: Any]) {
        guard let s = session else { return }
        let ev = s.settingsChanged(values)
        heldSecrets = s.secretValues
        if !heldSecrets.isEmpty {
            recentLogs = recentLogs.map { ($0.at, $0.level, RigPluginText.redact($0.text, heldSecrets)) }
            logs = logs.map { RigPluginText.redact($0, heldSecrets) }
        }
        if let ev { deliver(ev) }
    }

    /// One message to the plugin, through the channel's port (arguments, never code). Everything of one turn of the main
    /// thread goes in one script call. A plugin may send 200 at once (messageBurst), each with an answer: on an M4 200 calls
    /// are 4 ms of the main thread's work, one with 200 messages 0.3; on GitHub's Intel Mac 276 calls once took 0.45 s.
    func deliver(_ d: [String: Any]) {
        guard let wv = view else { return }
        // api.md §8.1: 64 KiB both ways. A result too big to send is answered `too-large` (PL3's fs.list and
        // importer.scan page under PL1 review S4; until then this keeps the cap); one that can't be encoded is
        // answered `failed` (pl7-security-midway S7: it was dropped, and the call never answered); an event that
        // can't go is dropped and logged. RigPluginSession.wire, unit-tested
        let (out, note) = RigPluginSession.wire(d, maxBytes: RigPluginSession.mostBytes(d, plugin.manifest, limits))
        if let note { NSLog("rig plugin %@: %@", plugin.id, note) }
        guard let data = out else { return }
        if outbox.isEmpty {
            DispatchQueue.main.async { [weak self, weak wv] in
                guard let self, let wv, wv === self.view else { return } // a view that went took its messages (teardown)
                self.sendOutbox()
            }
        }
        outbox.append(String(decoding: data, as: UTF8.self))
    }

    private func sendOutbox() {
        guard let wv = view, !outbox.isEmpty else { return }
        outMessages += outbox.count
        outCalls += 1
        wv.callAsyncJavaScript("for (const x of s) __rigPluginIn(x);", arguments: ["s": outbox], in: nil, in: Self.world,
                               completionHandler: nil)
        outbox = []
    }

    /// WINDOW (API 1.2): an event already checked and encoded (RigPluginWindowInbox.event), to a running plugin.
    /// `taken` when its page has it, or never will.
    func deliverWindowEvent(_ text: String, taken: @escaping () -> Void) {
        guard state == .running, let wv = view else { return taken() }
        sendOutbox() // what was said before it arrives before it
        wv.callAsyncJavaScript("return __rigPluginIn(s);", arguments: ["s": text], in: nil, in: Self.world) { _ in
            taken()
        }
    }

    /// WINDOW: the user used the plugin's panel (RigPluginPanels): its window.open works for a moment.
    func userInput() { session?.userInput(now: now) }

    /// SOUNDS: the user clicked or typed in the plugin's own window: its sounds.import works for a moment.
    func windowInput() { session?.windowInput(now: now) }

    /// WINDOW: the plugin's window crashed `n` times within the crash rule's window: stopped, as its own page's third
    /// crash would (§4.5), until the user starts it again.
    func windowCrashLoop(_ n: Int) {
        guard view != nil, state != .stopping else { return }
        teardown(kill: true, settle: false)
        state = .stopped
        crashStopped = true
        reason = "stopped: its window crashed \(n) times in \(Int(limits.crashWindow / 60)) minutes"
        NSLog("rig plugin %@: %@", plugin.id, reason!)
        event("stopped", ["reason": reason!, "crashLoop": true])
        settleStop()
    }

    private func runAct(_ callId: Any, _ name: String, _ args: [Any], _ g: Int) {
        guard let owner else { return }
        actSeq += 1
        let n = actSeq
        let timeout = DispatchWorkItem { [weak self] in
            guard let self, self.gen == g, self.acts.removeValue(forKey: n) != nil, let s = self.session else { return }
            self.apply(s.actResult(callId: callId, ack: nil), g)
        }
        acts[n] = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + limits.actTimeout, execute: timeout)
        owner.act(self, seq: n, session: runSession, name: name, args: args) { [weak self] ack in
            guard let self, self.gen == g, let t = self.acts.removeValue(forKey: n), let s = self.session else {
                return
            }
            t.cancel()
            self.apply(s.actResult(callId: callId, ack: ack), g)
        }
    }

    private func schedulePing(_ g: Int) {
        after(limits.pingEvery, g) { [weak self] in
            guard let self, let s = self.session, self.state == .running || self.state == .stopping else { return }
            if s.pongOverdue(now: self.now) {
                return self.dropped("no pong within \(Int(self.limits.pongTimeout)) s")
            }
            self.deliver(s.ping(now: self.now))
            self.schedulePing(g)
        }
    }

    // MARK: page events (RigPluginNavigation)

    func committed(_ g: Int) {
        guard g == gen, let wv = view else { return }
        let p = RigPluginSandbox.pid(of: wv)
        pid = p
        viewCommitted = true
        // fail closed (PL2 review N6): with no pid the process can be neither checked nor reaped
        guard p > 0 else { return fail("sandbox: the plugin's process is unknown", restart: false) }
        pids.append(p)
        // fail closed: a plugin must never share the main page's (or another plugin's) WebContent process
        if let owner, owner.pidInUse(p, except: self) {
            fail("sandbox: the plugin's page shares a process with another page", restart: false)
        }
    }

    func loadFinished(_ g: Int) {}

    func refusedNavigation(_ url: String) {
        if navRefused.count < 100 { navRefused.append(url) }
        NSLog("rig plugin %@: navigation refused: %@", plugin.id, url)
    }

    /// The scheme handler's reads this launch (the self-test's plugins-fetch): made, skipped after an abort, and made
    /// on the main thread (must stay 0: PL2 review S3).
    private(set) var schemeReads = (made: 0, skipped: 0, onMain: 0)

    fileprivate func schemeRead(skipped: Bool, onMain: Bool) {
        if skipped { schemeReads.skipped += 1 } else { schemeReads.made += 1 }
        if onMain { schemeReads.onMain += 1 }
    }

    /// PL3: a /~f/ stream answered 503 (over RigStreamGate): counted like a rate-limited message.
    func streamLimited() { schemeLimited(gen) }

    /// A request over the scheme handler's bucket or queue (answered 503 there): counted like a rate-limited message.
    fileprivate func schemeLimited(_ g: Int) {
        guard g == gen, let s = session else { return }
        apply(s.schemeLimited(now: now), g)
    }

    fileprivate func servedFile(_ path: String, _ status: Int) {
        if served.count < 500 { served.append((path, status)) }
        if viewServed.count < 20 { viewServed.append("\(path) \(status)") }
    }

    func loadFailed(_ g: Int, _ why: String) {
        guard g == gen, state == .starting else { return }
        dropped("the page did not load: \(why)")
    }

    /// `reason`: WebKit's `_WKProcessTerminationReason` when the delegate SPI told it (RigPluginNavigation), else nil.
    func terminated(_ g: Int, reason: Int?) {
        guard g == gen else { return }
        crashes += 1
        let x = RigPluginExit(reason: reason, after: Date().timeIntervalSince(viewStart), committed: viewCommitted,
                              served: viewServed)
        if exits.count < 50 { exits.append(x) }
        NSLog("rig plugin %@: its web content process ended: %@", plugin.id, x.text)
        pid = 0 // gone: nothing to kill
        let when: String = viewCommitted ? "after" : "before"
        // PLCI review P2: where the speech gate holds, reading speechSynthesis is one way to get here
        let hint = session?.speechGated == true ? "; \(RigSpeechGate.gatedHint)" : ""
        failed("its process ended (\(RigPluginExit.reasonName(reason)), \(when) its page committed\(hint))")
    }

    // MARK: stop and failure

    /// Stop (§2.3): `stop`, up to stopGrace for `bye`, then the view and its process go. Quit, Disable, Remove, the
    /// switch going off and a revocation all come here. `done` once stopped.
    func stop(reason why: String, done: (() -> Void)? = nil) {
        if let done { stopWaiters.append(done) }
        // a second stop while the first waits for `bye` (Disable, then Reload or Remove) only waits too: cancelling
        // the timers here would cancel the first one's teardown, and the view, its process and both waiters would
        // stay forever (found by the plugins-reload row with the S6 fix reverted)
        if view != nil, state == .stopping { return }
        timers.values.forEach { $0.cancel() }
        timers.removeAll()
        guard view != nil else {
            if state != .suspended && state != .failed { state = .stopped }
            gen += 1 // a pending restart or rule-list callback is void
            return settleStop()
        }
        state = .stopping
        reason = why
        let g = gen
        session?.stopSent()
        deliver(["v": 1, "t": "stop", "reason": why])
        event("stopping", ["reason": why])
        after(limits.stopGrace, g) { [weak self] in self?.teardown(kill: true) }
    }

    /// `f` once the stop under way has finished (a user start within the grace: RigPlugins.start).
    func whenStopped(_ f: @escaping () -> Void) {
        if state == .stopping { stopWaiters.append(f) } else { f() }
    }

    /// Now, without the grace (app quit).
    func stopNow() {
        timers.values.forEach { $0.cancel() }
        timers.removeAll()
        if view != nil { teardown(kill: true, killNow: true) }
        if state != .suspended { state = .stopped }
        gen += 1
    }

    private func settleStop() {
        let w = stopWaiters
        stopWaiters.removeAll()
        w.forEach { $0() }
    }

    /// No hello, no pong, the page didn't load: dropped, then the crash rule (§4.5).
    private func dropped(_ why: String) {
        drops += 1
        NSLog("rig plugin %@: dropped: %@", plugin.id, why)
        failed(why)
    }

    /// A crash or a drop: restart with backoff, or Stopped after crashMax in crashWindow (§2.3).
    private func failed(_ why: String) {
        // a crash while it was being stopped (Disable, Remove, Reload) finishes the stop: it never restarts, and the
        // stop's waiters are answered
        if state == .stopping { return teardown(kill: true) }
        teardown(kill: true, settle: false)
        reason = why
        switch crash.failed(now) {
        case .restart(let s):
            state = .restarting
            event("restarting", ["reason": why, "after": s])
            let g = gen
            after(s, g) { [weak self] in
                guard let self, self.state == .restarting else { return }
                self.state = .stopped
                self.start(user: false)
            }
        case .stop:
            state = .stopped
            crashStopped = true
            reason = "stopped after \(limits.crashMax) failures in \(Int(limits.crashWindow / 60)) minutes: \(why)"
            NSLog("rig plugin %@: %@", plugin.id, reason!)
            event("stopped", ["reason": reason!, "crashLoop": true])
            settleStop()
        }
    }

    /// A failure that never restarts (sandbox, hello mismatch, misbehaviour) or a suspension (rate limits).
    private func end(_ why: String, suspend: Bool) {
        teardown(kill: true, settle: false)
        state = suspend ? .suspended : .failed
        reason = why
        NSLog("rig plugin %@: %@: %@", plugin.id, suspend ? "suspended for this session" : "stopped", why)
        event(suspend ? "suspended" : "failed", ["reason": why])
        settleStop()
    }

    private func fail(_ why: String, restart: Bool) {
        if restart { failed(why) } else { end(why, suspend: false) }
    }

    /// Release the view and its handlers; then make sure its process is gone (RigPlugins.reap).
    private func teardown(kill: Bool, killNow: Bool = false, settle: Bool = true) {
        sendOutbox()
        outbox = []
        timers.values.forEach { $0.cancel() }
        timers.removeAll()
        for (_, t) in acts { t.cancel() }
        acts.removeAll()
        gen += 1
        if let wv = view {
            wv.navigationDelegate = nil
            wv.uiDelegate = nil
            wv.configuration.userContentController.removeAllScriptMessageHandlers()
            wv.configuration.userContentController.removeAllUserScripts()
            wv.configuration.userContentController.removeAllContentRuleLists()
            wv.stopLoading()
        }
        let p = pid
        if let s = session { lastStats = s.stats; heldSecrets = s.secretValues } // a migration's too (S1)
        view = nil
        schemeHandler = nil
        channel = nil
        nav = nil
        session = nil
        pid = 0
        if kill, p > 0 { owner?.reap(p, after: killNow ? 0 : limits.killGrace) }
        if state == .stopping {
            state = .stopped
            event("stopped", ["reason": reason ?? ""])
        }
        if settle { settleStop() }
    }
}

// MARK: - the sandbox switches

enum RigPluginSandbox {
    /// Turned off with `_setEnabled:forFeature:`. PeerConnection / WebTransport: both reach the network past the rule
    /// list and the CSP (STUN, QUIC). MediaStream / MediaDevices / ScreenCapture / SpeechRecognition: capture (the
    /// first self-test run in the app found navigator.mediaDevices present with only the first three switches, and the
    /// run was refused, as it should be). LinkPreconnect: WebKit opens a TCP connection (and resolves the host) for a
    /// link click before the navigation delegate is asked, so cancelling the navigation is too late (measured: one
    /// connection with no request to the self-test's loopback listener for `a.click()`, none with it off; LANE.md).
    /// SpeechSynthesisAPI: speechSynthesis.speak plays on the default output with no user gesture (PL2 review S4;
    /// mediaTypesRequiringUserActionForPlayback doesn't cover it). Notifications, Push, BackgroundFetch: nothing a
    /// hidden plugin page may have. The prefetch switches are off by default today and stay off.
    static let featuresOff: Set<String> = ["PeerConnectionEnabled", "WebTransportEnabled", "MediaStreamEnabled",
                                           "MediaDevicesEnabled", "ScreenCaptureEnabled", "SpeechRecognitionEnabled",
                                           "SpeechSynthesisAPIEnabled", "NotificationsEnabled",
                                           "NotificationEventEnabled", "PushAPIEnabled", "BackgroundFetchAPIEnabled",
                                           "LinkPreconnect", "LinkPreconnectEarlyHintsEnabled", "LinkPrefetchEnabled",
                                           "SpeculationRulesPrefetchEnabled"]
    /// Switches the run can't go without, because the page can't show whether they took: each entry is a set of names
    /// the switch has had (any one found and turned off will do). What the page can show (RTCPeerConnection,
    /// WebTransport, navigator.mediaDevices) channel.js reports and RigPluginSession checks.
    static let required: [Set<String>] = [["LinkPreconnect", "LinkPreconnectEnabled"]]

    /// WINDOW (API 1.2, D70): off as well in a plugin's window, whose page gets clicks and keys. On a user's gesture
    /// WebKit lets a page play sound (PANIC couldn't stop it), read the clipboard (its own Paste menu), open the share
    /// sheet, take the pointer, or float a video above every window. MediaEnabled off: a video or audio element is an
    /// unknown element with no play().
    static let windowFeaturesOff: Set<String> = ["WebAudioEnabled", "MediaEnabled", "MediaPlaybackEnabled",
                                                 "MediaSourceEnabled", "ManagedMediaSourceEnabled",
                                                 "MediaRecorderEnabled", "MediaSessionEnabled",
                                                 "PictureInPictureAPIEnabled", "VideoPresentationModeAPIEnabled",
                                                 "FullScreenEnabled", "WebShareEnabled", "WebShareFileAPIEnabled",
                                                 "AsyncClipboardAPIEnabled", "DOMPasteAccessRequestsEnabled",
                                                 "PointerLockEnabled", "GeolocationAPIEnabled",
                                                 "DownloadAttributeEnabled", "WebAuthenticationEnabled",
                                                 "DigitalCredentialsEnabled", "ContactPickerAPIEnabled"]
    /// The window page can't show whether this one took: with it on, execCommand('paste') opens WebKit's Paste menu.
    static let windowRequired: [Set<String>] = [["DOMPasteAccessRequestsEnabled"]]
    static let windowSetters = ["_setWebAudioEnabled:", "_setAllowsPictureInPictureMediaPlayback:",
                                "_setJavaScriptCanAccessClipboard:", "_setDOMPasteAllowed:", "_setFullScreenEnabled:"]

    /// `_setPageMuted:` (WKWebView SPI, _WKMediaAudioMuted): the page makes no sound, whatever plays in it. False:
    /// WebKit has no such switch (the window isn't opened).
    static func mute(_ wv: WKWebView) -> Bool {
        typealias SetMuted = @convention(c) (AnyObject, Selector, UInt) -> Void
        let sel = NSSelectorFromString("_setPageMuted:")
        guard wv.responds(to: sel), let imp = wv.method(for: sel) else { return false }
        unsafeBitCast(imp, to: SetMuted.self)(wv, sel, 1)
        return true
    }

    /// WebRTC, WebTransport, media capture and link preconnect off (WKPreferences SPI: `_setPeerConnectionEnabled:`,
    /// `_setMediaStreamEnabled:`, `_setMediaDevicesEnabled:`, `_setScreenCaptureEnabled:`,
    /// `_setDNSPrefetchingEnabled:`, and `_setEnabled:forFeature:` for `featuresOff`). Each call is made only when
    /// WebKit answers to it. Returns the `required` switches it could not find (the caller refuses the run); a
    /// switch the page can show that is gone is caught by channel.js's `up` frame, so a WebKit change fails closed.
    /// The `_set…Enabled:` setters `harden` calls (each with false).
    static let setters = ["_setPeerConnectionEnabled:", "_setMediaStreamEnabled:", "_setMediaDevicesEnabled:",
                          "_setScreenCaptureEnabled:", "_setDNSPrefetchingEnabled:"]

    /// `only`: the self-test's layer probe (lane PLCI) turns off one switch at a time, a setter name or a feature key,
    /// to find one a WebKit can't take; the runner always passes nil (every switch). `window`: a plugin's window, with
    /// the window switches too.
    static func harden(_ p: WKPreferences, only: Set<String>? = nil, window: Bool = false) -> [String] {
        let setters = window ? Self.setters + windowSetters : Self.setters
        let required = window ? Self.required + windowRequired : Self.required
        let featuresOff = window ? Self.featuresOff.union(windowFeaturesOff) : Self.featuresOff
        typealias SetBool = @convention(c) (AnyObject, Selector, Bool) -> Void
        typealias SetFeature = @convention(c) (AnyObject, Selector, Bool, AnyObject) -> Void
        var missing: [String] = []
        for name in setters where only?.contains(name) ?? true {
            let sel = NSSelectorFromString(name)
            if p.responds(to: sel), let imp = p.method(for: sel) {
                unsafeBitCast(imp, to: SetBool.self)(p, sel, false)
            } else if name == "_setDNSPrefetchingEnabled:" {
                // PL2 review N2: DNS can't be seen by the self-test's listener, so a missing switch refuses the run
                missing.append("DNS prefetching")
            }
        }
        let all = featuresOff.union(required.reduce(Set<String>()) { $0.union($1) })
        let names = only.map { all.intersection($0) } ?? all
        let featuresSel = NSSelectorFromString("_features")
        let setSel = NSSelectorFromString("_setEnabled:forFeature:")
        let cls: AnyObject = WKPreferences.self
        var done: Set<String> = []
        if cls.responds(to: featuresSel), p.responds(to: setSel), let imp = p.method(for: setSel),
           let list = cls.perform(featuresSel)?.takeUnretainedValue() as? [NSObject] {
            for f in list {
                guard f.responds(to: NSSelectorFromString("key")), let key = f.value(forKey: "key") as? String,
                      names.contains(key) else { continue }
                unsafeBitCast(imp, to: SetFeature.self)(p, setSel, false, f)
                done.insert(key)
            }
        }
        let wanted = required.filter { only == nil || !$0.isDisjoint(with: names) }
        return missing + wanted.filter { done.isDisjoint(with: $0) }.map { $0.sorted().joined(separator: " / ") }
    }

    /// The view's WebContent process id (WKWebView SPI `_webProcessIdentifier`), 0 when unknown.
    static func pid(of wv: WKWebView) -> pid_t {
        let sel = NSSelectorFromString("_webProcessIdentifier")
        guard wv.responds(to: sel), let n = wv.value(forKey: "_webProcessIdentifier") as? NSNumber else { return 0 }
        return n.int32Value
    }

    /// `pid` is alive and is a WebKit WebContent process.
    static func isWebContent(_ pid: pid_t) -> Bool {
        guard pid > 1, Darwin.kill(pid, 0) == 0 else { return false }
        var buf = [CChar](repeating: 0, count: 4096)
        guard proc_pidpath(pid, &buf, UInt32(buf.count)) > 0 else { return false }
        return String(cString: buf).hasSuffix("/com.apple.WebKit.WebContent")
    }
}

// MARK: - the plugin's page and files

/// rig-plugin://<id>/ for one view: `/` is the host's blank page; `/<path>` a file of installed.json whose SHA-256 is
/// still the recorded one; `/~f/<handle>` is PL3's (fs.open's stream URL: `RigPlugins.handleFile`); anything else
/// 404. Only this view's own id; only GET.
final class RigPluginScheme: NSObject, WKURLSchemeHandler {
    /// PL2 review S3: a page fetching a big file of its own in a loop (aborting each) drove the app to ~3 GB, as every
    /// request read and hashed the whole file with no limit. Now: at most `maxRunning` reads at a time per view; a
    /// bucket of `limits.schemeRate` requests a second (burst `schemeBurst`), past which the answer is 503 and the
    /// runner counts it toward the rate-limited suspension. The first request for each listed path is free and the
    /// wait list holds every listed file plus the burst (round 2 S7: a 60-import module graph got 503s and its entry
    /// never ran): `RigSchemeGate`. A request aborted before its read is never read (`RigSchemeQueue`), and every
    /// read runs on a utility queue, never the main thread.
    static let maxRunning = 2
    /// Verified files of at most `cacheFileMax` bytes are kept for the run (bytes that matched their SHA-256), up to
    /// `cacheMax` in all: a plugin's own modules are read and hashed once.
    static let cacheFileMax = 1 << 20, cacheMax = 8 << 20

    private struct Job {
        let task: any WKURLSchemeTask
        let rel: String
        let sha: String
        let path: String
    }
    private typealias Key = ObjectIdentifier

    private weak var runner: RigPluginRunner?
    private let plugin: RigInstalledPlugin
    private let generation: Int
    /// WINDOW (API 1.2): serves the plugin's window: only package files (no host page at `/`, no fs.open stream).
    private let window: Bool
    private let lock = NSLock()
    // under `lock`
    private var queue: RigSchemeQueue<Key, Job>
    private var gate: RigSchemeGate
    private var cache: [String: Data] = [:]
    private var cacheBytes = 0
    private let clock0 = Date()
    private let work = DispatchQueue(label: "rig.plugin.scheme", qos: .utility, attributes: .concurrent)

    init(runner: RigPluginRunner, plugin: RigInstalledPlugin, generation: Int, limits: RigPluginLimits,
         window: Bool = false) {
        self.runner = runner
        self.window = window
        self.plugin = plugin
        self.generation = generation
        gate = RigSchemeGate(listed: Set(plugin.files.keys).union(["/"]), rate: limits.schemeRate,
                             burst: limits.schemeBurst)
        queue = RigSchemeQueue(maxRunning: Self.maxRunning,
                               maxWaiting: RigSchemeGate.waitCap(files: plugin.files.count, burst: limits.schemeBurst))
    }

    static let mime: [String: String] = [
        "js": "text/javascript; charset=utf-8", "mjs": "text/javascript; charset=utf-8",
        "json": "application/json", "html": "text/html; charset=utf-8", "css": "text/css; charset=utf-8",
        "wasm": "application/wasm", "svg": "image/svg+xml", "png": "image/png", "txt": "text/plain; charset=utf-8",
    ]

    /// The blank page: the CSP twice (header and meta), the entry as a module.
    static func page(_ m: RigPluginManifest) -> Data {
        let entry = (m.entry ?? "").split(separator: "/").map {
            String($0).addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? ""
        }.joined(separator: "/")
        let html = "<!doctype html><html><head><meta charset=\"utf-8\">"
            + "<meta http-equiv=\"Content-Security-Policy\" content=\"\(RigPluginRunner.csp)\">"
            + "<title>plugin</title></head><body><script type=\"module\" src=\"/\(entry)\"></script></body></html>"
        return Data(html.utf8)
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        let req = task.request
        // PL3: a /~f/<h> stream of a granted file has its own limits and abort handling (RigPluginImports,
        // RigStreamGate), not §12.1's (the orchestrator's ruling): handed over before the gate. A handle the run
        // doesn't have falls through to the gate and a 404 below.
        if !window, let url = req.url, url.scheme?.lowercased() == RigPluginRunner.scheme,
           url.host?.lowercased() == plugin.id,
           url.port == nil, url.user == nil, url.path.hasPrefix("/~f/"), let r = runner,
           let serve = r.owner?.handleFile, serve(r, String(url.path.dropFirst(4)), task) {
            r.servedFile(url.path, 200)
            return
        }
        lock.lock()
        queue.start(Key(task))
        let allowed = gate.allow(Self.listedPath(req, plugin), now: Date().timeIntervalSince(clock0))
        lock.unlock()
        if !allowed { return busy(task, path: req.url?.path ?? "?") }
        guard let url = req.url, url.scheme?.lowercased() == RigPluginRunner.scheme,
              url.host?.lowercased() == plugin.id, url.port == nil, url.user == nil else {
            return respond(task, 404, "text/plain", Data("not found".utf8), path: req.url?.absoluteString ?? "?")
        }
        let path = url.path
        if (req.httpMethod ?? "GET") != "GET" {
            return respond(task, 405, "text/plain", Data("GET only".utf8), path: path)
        }
        if path == "/" || path.isEmpty {
            if window { return respond(task, 404, "text/plain", Data("not found".utf8), path: "/") }
            return respond(task, 200, "text/html; charset=utf-8", Self.page(plugin.manifest), path: "/")
        }
        let rel = String(path.dropFirst())
        if rel.hasPrefix("~f/") {
            // a handle this run doesn't have (PL3's handleFile took the granted ones above)
            return respond(task, 404, "text/plain", Data("not found".utf8), path: path)
        }
        guard RigPluginManifest.validRelativePath(rel), let sha = plugin.files[rel] else {
            return respond(task, 404, "text/plain", Data("not found".utf8), path: path)
        }
        lock.lock()
        if let d = cache[rel] {
            lock.unlock()
            return respond(task, 200, Self.type(rel), d, path: path)
        }
        let job = Job(task: task, rel: rel, sha: sha, path: path)
        let admit = queue.admit(Key(task), job)
        lock.unlock()
        switch admit {
        case .run: run(job)
        case .wait: break
        case .busy: busy(task, path: path)
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        lock.lock()
        let r = queue.stop(Key(task))
        lock.unlock()
        if r == .dropped { noteRead(skipped: true) } // aborted while it waited: never read
        // PL3: not one of ours: a /~f/ stream (RigPluginImports answers and stops its own tasks)
        if r == .unknown, let run = runner { run.owner?.stopFile?(run, task) }
    }

    /// `/` or a listed file's relative path when `req` is a GET of this view's own origin; else nil (the gate charges
    /// those a token).
    private static func listedPath(_ req: URLRequest, _ plugin: RigInstalledPlugin) -> String? {
        guard let url = req.url, url.scheme?.lowercased() == RigPluginRunner.scheme,
              url.host?.lowercased() == plugin.id, url.port == nil, url.user == nil,
              (req.httpMethod ?? "GET") == "GET" else { return nil }
        let path = url.path
        if path == "/" || path.isEmpty { return "/" }
        let rel = String(path.dropFirst())
        return plugin.files[rel] != nil && RigPluginManifest.validRelativePath(rel) ? rel : nil
    }

    private static func type(_ rel: String) -> String {
        mime[(rel as NSString).pathExtension.lowercased()] ?? "application/octet-stream"
    }

    /// One read, off the main thread; then the next waiting one.
    private func run(_ job: Job) {
        work.async { [weak self] in
            guard let self else { return }
            self.lock.lock()
            let go = self.queue.begin(Key(job.task))
            self.lock.unlock()
            self.noteRead(skipped: !go)
            if go {
                if let data = RigPluginFiles.readVerified(self.plugin.dir, job.rel, sha: job.sha) {
                    if data.count <= Self.cacheFileMax {
                        self.lock.lock()
                        if self.cacheBytes + data.count <= Self.cacheMax, self.cache[job.rel] == nil {
                            self.cache[job.rel] = data
                            self.cacheBytes += data.count
                        }
                        self.lock.unlock()
                    }
                    self.respond(job.task, 200, Self.type(job.rel), data, path: job.path)
                } else {
                    NSLog("rig plugin %@: %@ is missing or changed since install: not served", self.plugin.id, job.rel)
                    self.respond(job.task, 404, "text/plain", Data("not found".utf8), path: job.path)
                }
            }
            self.lock.lock()
            let next = self.queue.finish()
            self.lock.unlock()
            if let next { self.run(next.job) }
        }
    }

    /// The self-test's count of reads (plugins-fetch): skipped after an abort, and any made on the main thread.
    private func noteRead(skipped: Bool) {
        let main = !skipped && Thread.isMainThread
        DispatchQueue.main.async { [weak self] in self?.runner?.schemeRead(skipped: skipped, onMain: main) }
    }

    /// 503: over the bucket or the queue. The runner counts it (100 in a minute: suspended).
    private func busy(_ task: any WKURLSchemeTask, path: String) {
        respond(task, 503, "text/plain", Data("busy".utf8), path: path)
        let g = generation
        DispatchQueue.main.async { [weak self] in self?.runner?.schemeLimited(g) }
    }

    private func respond(_ task: any WKURLSchemeTask, _ status: Int, _ type: String, _ body: Data, path: String) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.lock.lock(); let live = self.queue.reply(Key(task)); self.lock.unlock()
            if !live { return } // stopped: WebKit refuses a reply to a stopped task
            let headers = ["Content-Type": type, "Content-Length": String(body.count), "Cache-Control": "no-store",
                           "X-Content-Type-Options": "nosniff", "Content-Security-Policy": RigPluginRunner.csp,
                           "Cross-Origin-Resource-Policy": "same-origin"]
            guard let url = task.request.url,
                  let r = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)
            else { return }
            task.didReceive(r)
            task.didReceive(body)
            task.didFinish()
            self.runner?.servedFile(path, status)
        }
    }
}

/// The `rigPlugin` handler (isolated world 'rig-plugin-channel' only): frames from channel.js of this view's main
/// frame on rig-plugin://<id>.
final class RigPluginChannel: NSObject, WKScriptMessageHandler {
    private weak var runner: RigPluginRunner?
    private let generation: Int

    init(runner: RigPluginRunner, generation: Int) {
        self.runner = runner
        self.generation = generation
    }

    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let r = runner, let v = r.view, message.webView === v, message.world.name == RigPluginRunner.world.name,
              message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.protocol == RigPluginRunner.scheme,
              message.frameInfo.securityOrigin.host == r.id else { return }
        r.frame(message.body, generation)
    }
}

/// The plugin page's navigation: its own page once, nothing else ever; no windows, panels, dialogs, downloads,
/// camera or microphone; a crash goes to the runner.
final class RigPluginNavigation: NSObject, WKNavigationDelegate, WKUIDelegate {
    private weak var page: (any RigPluginPage)?
    private let generation: Int
    private var loaded = false

    init(page: any RigPluginPage, generation: Int) {
        self.page = page
        self.generation = generation
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let r = page else { return decisionHandler(.cancel) }
        let url = action.request.url
        let ok = !loaded && action.targetFrame?.isMainFrame == true && !action.shouldPerformDownload
            && url == r.allowedURL
        if ok {
            loaded = true
        } else {
            r.refusedNavigation(url?.absoluteString ?? "?")
        }
        decisionHandler(ok ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        guard let r = page else { return decisionHandler(.cancel) }
        let ok = response.isForMainFrame && response.canShowMIMEType
            && response.response.url == r.allowedURL
        decisionHandler(ok ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { page?.committed(generation) }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { page?.loadFinished(generation) }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        page?.loadFailed(generation, error.localizedDescription)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        page?.loadFailed(generation, error.localizedDescription)
    }

    /// The public callback: WebKit calls it only when the SPI below is missing (NavigationState.mm prefers the SPI).
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { page?.terminated(generation, reason: nil) }

    /// WKNavigationDelegatePrivate (macOS 10.14+): the same end, with WebKit's `_WKProcessTerminationReason` (lane
    /// PLCI: the macos-15 runner's plugin pages ended with no word why).
    @objc(_webView:webContentProcessDidTerminateWithReason:)
    func webContentProcessDidTerminate(_ webView: WKWebView, reason: Int) {
        page?.terminated(generation, reason: reason)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        page?.refusedNavigation("window.open " + (navigationAction.request.url?.absoluteString ?? "?"))
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) { completionHandler() }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        completionHandler(false)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        completionHandler(nil)
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        page?.refusedNavigation("file panel")
        completionHandler(nil)
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(.deny)
    }
}
#endif
