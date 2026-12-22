// The Mac command bus and the browser remote (remote lane, D34 / D45; native/docs/lanes/REMOTE.md §2.6). UNBUILT on
// Linux (compiled only by CI mac-check). JS side: app/js/native-shell/40-bus.js. Everything that decides is C++ in
// rig_hostkit (rig_bus.h: bus.js's checks; rig_remote.h: the server, pairing, limits, Lock); this file only passes
// messages along and keeps the on/off setting.
//
//   page rig.busPublish(json) --busPublish--> rig_bus_check_state --> last state --> rig_remote_publish_state
//                                                                       (changed: seq + 1) --> onLocalState (N7)
//   phone --LAN--> rig_remote (its own thread) --on_command--> main queue --> page __rigShell.bus(json)
//   popover / status menu (N7) --localCommand--> rig_bus_check_command, no `via` --> page __rigShell.bus(json)
//                                                (openMain: onOpenMain, the shell shows the window itself)
//
// Lane N7 (REMOTE-FULL §4.16: one hub): RigMenuBar subscribes through onLocalState (the popover's push and the
// status menu) and sends its commands through localCommand. A state equal to the last one (the shell's pump, a
// `hello` answered by bus.js) costs no seq and no local push, so the popover's seq only moves on news; the remote
// still gets every publish, as before (its Lock self-test relies on the page's next publish being the truth). The
// rules are app/js/shared/bus-relay.js's (test/unit/native-shell/menubar.test.mjs runs them on Linux).
//
// Remote commands come only from rig_remote's callback, which builds them itself with `via:"remote"`: nothing a page
// sends is ever relayed back as a command (the controller's Lock gate trusts `via` to come from here; skeptic note).
//
// Full remote (D49; REMOTE-FULL §4.6, §4.11, §4.15, §9 step 8), behind "Full remote (beta)" (v2Key, off by default):
//   rig_remote (v2 on) --v2 hook--> main queue --> re-stamp `from` with rig_remote_v2_tier (never above the server's
//       stamp; `now` = the reading) --> page __rigShell.remoteV2(from, msg) --> remote-host.js (app/js/remote-mac.js)
//   page rig.remote.remotePublish / remoteReply --> rig_remote_v2_publish / rig_remote_v2_reply
//   every registry change (on_info) and every Settings action --> __rigShell.remoteTiers(map) + remoteInfo(info):
//       remote-host's tierOf reads that map (round 2 N2-5), as fresh as the last delivery
//   com.apple.screenIsLocked / screenIsUnlocked (DistributedNotificationCenter, .deliverImmediately: also while the
//       app is inactive or in menu-bar mode, remote-mac-skeptic S1) --> rig_remote_set_screen_locked and
//       __rigShell.remoteScreenLocked (R12; control devices may then only PANIC, on the v1 paths too while v2 is on:
//       B1). At the first watch the session's own state (CGSSessionScreenIsLocked) is read; unreadable = locked until
//       the app becomes active or an unlock arrives (S2: fail closed)
//   Settings › Mac › Remote: remoteAllow (device, check: busv2-review S2), remoteDeny, remoteSetControl, remoteRemove,
//       remoteRemovePairing (round 2 S2-1). Only remoteAllow raises a tier, and only Settings calls it (R2).
// rig_remote_set_v2 is refused while the server runs, so switching v2 restarts a running server (pairings end: the
// phones pair again; Settings says so). The `remote` power reason stays held across that restart.
// Main thread only, like every shell feature (the RigFiles precedent: no actor annotations; C callbacks hop to the
// main queue).
import Foundation
import WebKit
#if os(macOS)
import AppKit
#endif

final class RigBus: NSObject, RigShellFeature {
    let methods: [String] = [
        "busPublish", "remoteInfo", "remoteSetEnabled", "remoteNewCode", "remoteForgetAll",
        "remoteSetFull", "remoteAllow", "remoteDeny", "remoteSetControl", "remoteRemove", "remoteRemovePairing",
        "remotePublish", "remoteReply", "remoteAllowScope", "remoteSetCharts", "remoteSetPhonesCanApprove",
    ]
    weak var host: RigHost?
    /// UserDefaults key for Settings › Remote's switch. Off by default (D34).
    static let enabledKey = "rig.remote.enabled.v1"
    /// UserDefaults key for "Full remote (beta)" (D49, step 8). Off by default: the server runs bus v1 only.
    static let v2Key = "rig.remote.v2.v1"
    /// The Full remote setting (what the next start uses).
    private(set) var v2On = false
    /// D52 "Phones can approve requests" (UserDefaults; on by default, Ryan 2026-11-29), applied at every start.
    static let phonesApproveKey = "rig.remote.phonesCanApprove.v1"
    private(set) var phonesCanApprove = true
    /// The running server was started with v2 on (rig_remote_set_v2 only takes effect before a start).
    private(set) var v2Started = false
    /// The server is running (rig_remote_start succeeded and no stop since).
    private(set) var running = false
    /// The Mac's screen lock (R12): the session's state when the watch began (S2), then the distributed notifications.
    private(set) var screenLocked = false
    #if os(macOS)
    private var watchingLock = false
    #endif
    /// Self-test: every v2 message delivered to the page, after the re-stamp (from JSON, message JSON).
    var onV2ForTest: ((String, String) -> Void)?
    /// false in the self-test: it never reads or writes Ryan's real setting.
    var persist = true
    /// The page's last valid state (nil while none, or while its page reloads).
    private(set) var lastState: String?
    /// Lane N7: bumped by every accepted state that differs from the one before (bus-relay.js `seq`).
    private(set) var seq = 0
    /// Lane N7: a changed state for the local subscribers (RigMenuBar: popover push, status menu), main thread.
    var onLocalState: ((String, Int) -> Void)?
    /// Lane N7: an `openMain` command from a local page or the status menu (never forwarded, as 1.x main.js).
    var onOpenMain: (() -> Void)?
    /// Lane N7: a local command was delivered (RigMenuBar's pump: the state that follows must not wait on the
    /// hidden page's throttled timers).
    var afterLocalCommand: (() -> Void)?
    /// Self-test (N7 `menubar-hidden`): every accepted publish, changed or not, with its text (answers are matched
    /// by content, n7-skeptic S3 a).
    var onPublishForTest: ((String) -> Void)?
    /// The state set aside while a main-frame load is pending (pageLoading); back if that load fails (UI skeptic S6).
    private var parkedState: String?
    /// The pending main-frame load (R5): only its own failure restores the parked state.
    private var loading = false
    private var loadingNav: WKNavigation?
    /// A state arrived while that load was pending: the old page's, so it goes at commit (R5).
    private var stateWhileLoading = false
    private var remote: OpaquePointer? // rig_remote*, created on first use; main thread only
    /// Lane N5 / REMOTE-FULL §4.14: RigPower's `remote` reason, held while the server runs (the Mac stays reachable
    /// with the display asleep or the screen locked).
    private var holdsPower = false

    deinit {
        if let r = remote { rig_remote_destroy(r) } // stops the server thread before anything here goes away
        #if os(macOS)
        if watchingLock {
            DistributedNotificationCenter.default().removeObserver(self)
            NotificationCenter.default.removeObserver(self)
        }
        #endif
    }

    /// The app launched: switch the remote on if Settings left it on (with Full remote if that was left on too).
    func restore() {
        #if os(macOS)
        watchScreenLock()
        if persist { v2On = UserDefaults.standard.bool(forKey: Self.v2Key) }
        if persist, let stored = UserDefaults.standard.object(forKey: Self.phonesApproveKey) as? Bool {
            phonesCanApprove = stored // absent: on (D52)
        }
        if persist, UserDefaults.standard.bool(forKey: Self.enabledKey) { _ = setEnabled(true) }
        #endif
    }

    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        switch m {
        case "busPublish":
            guard let json = body["json"] as? String else { return reply(["error": "expected a JSON string"], nil) }
            if let why = Self.checkState(json) { return reply(["error": why], nil) }
            let changed = json != lastState
            lastState = json
            parkedState = nil
            if loading { stateWhileLoading = true } // the old page is still alive until the commit
            if let r = remote { Self.publish(r, json) }
            if changed { localPublish(json) }
            onPublishForTest?(json)
            reply(["ok": true, "seq": seq], nil) // 1.x answered {ok, seq} too
        #if os(macOS)
        case "remoteInfo":
            reply(info(), nil)
        case "remoteSetEnabled":
            let on = body["on"] as? Bool ?? false
            if let err = setEnabled(on) { return reply(["error": err], nil) }
            reply(info(), nil)
        case "remoteNewCode":
            if let r = remote { rig_remote_new_code(r) }
            reply(info(), nil)
        case "remoteForgetAll":
            if let r = remote { rig_remote_forget_all(r) }
            reply(info(), nil)
        case "remoteSetFull":
            let on = body["on"] as? Bool ?? false
            if let err = setV2(on) { return reply(["error": err], nil) }
            reply(info(), nil)
        case "remoteAllow", "remoteDeny", "remoteSetControl", "remoteRemove", "remoteRemovePairing",
             "remoteAllowScope", "remoteSetCharts":
            settingsAction(m, body, reply: reply)
        case "remoteSetPhonesCanApprove":
            setPhonesCanApprove(body["on"] as? Bool ?? true)
            reply(info(), nil)
        case "remotePublish":
            guard let json = body["json"] as? String else { return reply(["error": "expected a JSON string"], nil) }
            var ok = false
            if let r = remote, v2Started {
                ok = json.withCString { rig_remote_v2_publish(r, $0, json.utf8.count) } == 1
            }
            reply(["ok": ok], nil)
        case "remoteReply":
            guard let device = body["device"] as? String, let json = body["json"] as? String else {
                return reply(["error": "expected device and json"], nil)
            }
            var ok = false
            if let r = remote, v2Started { ok = Self.replyV2(r, device, json) }
            reply(["ok": ok], nil)
        #endif
        default:
            reply(["error": "not available here"], nil)
        }
    }

    // MARK: the page's lifetime (UI skeptic S6)
    //
    // The bus state belongs to one page. While a page reloads, navigates or after its WebContent process died, a phone
    // must not see "Connected" with the old song and have its commands acked and dropped (40-bus.js has no subscriber
    // until the new controller starts): rig_remote_clear_state puts the remote back to "Waiting for the Mac" (every
    // command but PANIC answers not-ready) until the new page publishes. Cleared when the load starts; a state the old
    // page publishes after that is shown until the commit, then dropped, and the new page is asked to publish (R5).

    /// A main-frame load is starting (RigNavigationDelegate didStartProvisionalNavigation).
    func pageLoading(_ nav: WKNavigation?) {
        if let s = lastState { parkedState = s }
        lastState = nil
        loading = true
        loadingNav = nav
        stateWhileLoading = false
        if let r = remote { rig_remote_clear_state(r) }
    }

    /// A load failed before it replaced the page. Only the pending one counts (R5: a load superseded by a newer one
    /// fails too, possibly after the newer one started): then the old page and its state are still there.
    func pageLoadFailed(_ nav: WKNavigation?) {
        guard loading, nav === loadingNav else { return }
        loading = false
        loadingNav = nil
        stateWhileLoading = false
        guard lastState == nil, let s = parkedState else { return }
        parkedState = nil
        lastState = s
        if let r = remote { Self.publish(r, s) }
        localPublish(s)
    }

    /// The load committed: the old page is gone, with its parked state and anything it published since the load
    /// started (R5; a new document's script messages come after its own commit). If that was a state, ask the new
    /// page to publish its own now: it publishes only on change (a page whose controller isn't up yet does on start).
    func pageCommitted() {
        let stale = loading && stateWhileLoading
        loading = false
        loadingNav = nil
        stateWhileLoading = false
        parkedState = nil
        guard stale else { return }
        lastState = nil
        if let r = remote { rig_remote_clear_state(r) }
        host?.webView.evaluateJavaScript(
            "window.__rig && window.__rig.controller && window.__rig.controller.publishState"
                + " && void window.__rig.controller.publishState({force: true, immediate: true})",
            completionHandler: nil)
    }

    /// The old page is gone for good: its WebContent process died.
    func pageGone() {
        parkedState = nil
        lastState = nil
        loading = false
        loadingNav = nil
        stateWhileLoading = false
        if let r = remote { rig_remote_clear_state(r) }
    }

    // MARK: the bus

    /// rig_bus_check_state: nil when valid, else the reason (bus.js's words).
    static func checkState(_ json: String) -> String? {
        var reason: UnsafeMutablePointer<CChar>?
        let rc = json.withCString { rig_bus_check_state($0, json.utf8.count, &reason) }
        defer { rig_hostkit_free(reason) }
        if rc == 0 { return nil }
        return reason.map { String(cString: $0) } ?? "invalid"
    }

    /// rig_bus_check_command: nil when valid, else the reason (lane N7: the popover's and the status menu's commands
    /// go through the same 4 KB cap and rules as Electron main.js's).
    static func checkCommand(_ json: String) -> String? {
        var reason: UnsafeMutablePointer<CChar>?
        let rc = json.withCString { rig_bus_check_command($0, json.utf8.count, &reason) }
        defer { rig_hostkit_free(reason) }
        if rc == 0 { return nil }
        return reason.map { String(cString: $0) } ?? "invalid"
    }

    /// Lane N7: a changed state to the local subscribers.
    private func localPublish(_ json: String) {
        seq += 1
        onLocalState?(json, seq)
    }

    /// Lane N7 (bus-relay.js `command`): a command from the popover page or the status menu. nil when relayed (or
    /// handled: openMain), else the reason. `via` is this relay's mark for the browser remote's commands (D45); a
    /// local page never sets it, so a command that carries one is refused rather than passed on.
    func localCommand(_ json: String) -> String? {
        if let why = Self.checkCommand(json) { return why }
        guard let obj = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] else {
            return "not JSON"
        }
        if obj["via"] != nil { return "via is set by the relay only" }
        if (obj["type"] as? String) == "openMain" {
            onOpenMain?()
            return nil
        }
        deliver(json)
        afterLocalCommand?()
        return nil
    }

    private static func publish(_ r: OpaquePointer, _ json: String) {
        _ = json.withCString { rig_remote_publish_state(r, $0, json.utf8.count) }
    }

    /// A relayed command into the page (main thread). `json` comes from rig_remote or (lane N7) from localCommand,
    /// which checked it; never from the main page itself. evaluateJavaScript, not a page timer: it reaches a hidden,
    /// throttled page at once (finding 9).
    private func deliver(_ json: String) {
        host?.webView.evaluateJavaScript(
            "window.__rigShell && window.__rigShell.bus && window.__rigShell.bus(\(Self.jsString(json)))",
            completionHandler: nil)
    }

    /// What Settings shows changed (the server's on_info, or a change made here): the tier map first, then the info
    /// (with `fullRemote` and `screenLocked`), so remote-host's tierOf never lags Settings.
    private func deliverInfo() {
        guard remote != nil else { return }
        let obj: [String: Any] = (info() as? [String: Any]) ?? [:]
        guard let text = Self.jsonText(obj) else { return }
        pushTiers(obj)
        host?.webView.evaluateJavaScript(
            "window.__rigShell && window.__rigShell.remoteInfo && window.__rigShell.remoteInfo(\(Self.jsString(text)))",
            completionHandler: nil)
    }

    /// deliverInfo on the next main-queue turn (after a reply that already carries the same info).
    private func deliverInfoSoon() {
        DispatchQueue.main.async { [weak self] in self?.deliverInfo() }
    }

    /// JSON text of a property list (nil when it isn't one).
    static func jsonText(_ obj: Any) -> String? {
        guard JSONSerialization.isValidJSONObject(obj), let d = try? JSONSerialization.data(withJSONObject: obj) else {
            return nil
        }
        return String(decoding: d, as: UTF8.self)
    }

    /// A JS string literal for `s` (JSON quoting, plus U+2028 / U+2029, which old JS parsers end a line at).
    static func jsString(_ s: String) -> String {
        guard let d = try? JSONSerialization.data(withJSONObject: s, options: [.fragmentsAllowed]) else { return "''" }
        return String(decoding: d, as: UTF8.self)
            .replacingOccurrences(of: "\u{2028}", with: "\\u2028")
            .replacingOccurrences(of: "\u{2029}", with: "\\u2029")
    }

    // MARK: the remote (macOS)

    /// rig_remote calls these on its own thread (on_info also on the caller's); both hop to the main queue.
    private static let onCommand: rig_remote_command_fn = { ctx, json in
        guard let ctx = ctx, let json = json else { return }
        let s = String(cString: json)
        let bus = Unmanaged<RigBus>.fromOpaque(ctx).takeUnretainedValue()
        DispatchQueue.main.async { [weak bus] in bus?.deliver(s) }
    }
    private static let onInfo: rig_remote_info_fn = { ctx in
        guard let ctx = ctx else { return }
        let bus = Unmanaged<RigBus>.fromOpaque(ctx).takeUnretainedValue()
        DispatchQueue.main.async { [weak bus] in bus?.deliverInfo() }
    }
    /// Bus v2 (D49): a gated device message (or a server notice) for remote-host. Copied before the hop: the C strings
    /// belong to the server's thread.
    private static let onV2: rig_remote_v2_fn = { ctx, from, msg in
        guard let ctx = ctx, let from = from, let msg = msg else { return }
        let f = String(cString: from)
        let m = String(cString: msg)
        let bus = Unmanaged<RigBus>.fromOpaque(ctx).takeUnretainedValue()
        DispatchQueue.main.async { [weak bus] in bus?.deliverV2(f, m) }
    }

    /// PHONECARD (D92): a phone's message about a plugin's card, already gated by the server; RigPluginPanels checks the
    /// plugin and the item.
    private static let onPlugin: rig_remote_plugin_fn = { ctx, json in
        guard let ctx = ctx, let json = json else { return }
        let s = String(cString: json)
        let bus = Unmanaged<RigBus>.fromOpaque(ctx).takeUnretainedValue()
        DispatchQueue.main.async { [weak bus] in bus?.deliverPlugin(s) }
    }

    private func deliverPlugin(_ json: String) {
        #if os(macOS)
        if running { host?.pluginPanels?.phone(json) }
        #endif
    }

    /// The server started or stopped: what the phones may see goes to a new one, and no card is open on an old one's.
    private func pluginsRemoteChanged() {
        #if os(macOS)
        host?.pluginPanels?.remoteChanged()
        #endif
    }

    /// PHONECARD: what the phones may see of the plugins (rig_remote.h).
    func publishPlugins(_ json: String) {
        guard let r = remote, running else { return }
        if json.withCString({ rig_remote_publish_plugins(r, $0, json.utf8.count) }) != 1 {
            NSLog("rig remote: a plugin card was refused (%d bytes)", json.utf8.count)
        }
    }

    /// Switch the server on or off; nil, or the reason it could not start. On with a Full remote setting other than
    /// the running server's: stopped and started again with it (rig_remote_set_v2 is refused while running).
    @discardableResult
    func setEnabled(_ on: Bool) -> String? {
        if persist { UserDefaults.standard.set(on, forKey: Self.enabledKey) }
        if !on {
            if let r = remote { rig_remote_stop(r) }
            running = false
            v2Started = false
            pluginsRemoteChanged() // PHONECARD
            setPowerHeld(false)
            deliverInfoSoon()
            return nil
        }
        #if os(macOS)
        watchScreenLock()
        #endif
        if remote == nil {
            remote = rig_remote_create(Self.onCommand, Self.onInfo, Unmanaged.passUnretained(self).toOpaque())
        }
        guard let r = remote else { return "out of memory" }
        var restarted = false
        if running && v2Started != v2On {
            rig_remote_stop(r) // every pairing ends (rig_remote.h): the phones pair again
            running = false
            v2Started = false
            restarted = true
        }
        let fresh = !running
        if !running {
            let ctx = Unmanaged.passUnretained(self).toOpaque()
            let wantV2: Int32 = v2On ? 1 : 0
            _ = rig_remote_set_plugins(r, Self.onPlugin, ctx) // PHONECARD
            if rig_remote_set_v2(r, wantV2, Self.onV2, ctx) != 1 { NSLog("rig remote: rig_remote_set_v2 refused") }
            // REMOTE-FULL §4.12 (step 4): the full page's static route over the bundle's app/ folder, its files under
            // /v/<build>/ (immutable for a year: version + core sha, staticBuild). Inert with v2 off.
            let appDir: String = RigPaths.appDir.path
            let build: String = Self.staticBuild
            let staticOK: Int32 = appDir.withCString { dir in build.withCString { rig_remote_set_static(r, dir, $0) } }
            if staticOK != 1 { NSLog("rig remote: rig_remote_set_static refused (%@, build %@)", appDir, build) }
        }
        let page = RigPaths.appDir.appendingPathComponent("remote/index.html")
        guard let html = try? Data(contentsOf: page) else { return "the remote page is missing from the app" }
        html.withUnsafeBytes { raw in
            rig_remote_set_page(r, raw.baseAddress?.assumingMemoryBound(to: CChar.self), raw.count)
        }
        var err: UnsafeMutablePointer<CChar>?
        let port = rig_remote_start(r, 0, &err)
        defer { rig_hostkit_free(err) }
        if port < 0 {
            // remote-mac-skeptic N7: a failed restart (Full remote switched) keeps the Remote setting on, so the next
            // launch tries again, and says that the remote is off now
            if persist && !restarted { UserDefaults.standard.set(false, forKey: Self.enabledKey) }
            setPowerHeld(false) // a failed restart leaves nothing running
            deliverInfoSoon()
            let why = err.map { String(cString: $0) } ?? "could not start"
            return restarted ? "the remote stopped to switch Full remote and could not start again (\(why))" : why
        }
        running = true
        v2Started = v2On
        rig_remote_set_screen_locked(r, screenLocked ? 1 : 0)
        rig_remote_set_phones_can_approve(r, phonesCanApprove ? 1 : 0) // D52: every start
        if let s = lastState { Self.publish(r, s) }
        if fresh { pluginsRemoteChanged() } // PHONECARD
        setPowerHeld(true)
        deliverInfoSoon() // the page's remote-host starts or stops on it (remote-mac.js)
        return nil
    }

    /// The id the static route caches the full page's files under (`/v/<build>/…`, immutable for a year), so it must
    /// change whenever a served file can (round 5 follow-up: CFBundleVersion stays "1" in project.yml, which would
    /// never bust the cache). The marketing version plus the core's git sha from rig_version_string
    /// ("worship-rig-core 2.0.0 (abc1234)" → "2.0.0-abc1234"; the release script rebuilds the core from the same
    /// commit as app/); without a sha the marketing version alone; else "dev". Each candidate must pass
    /// rig_remote_set_static's rule (1–32 of [A-Za-z0-9._-], not starting with '.').
    static var staticBuild: String {
        let info: [String: Any] = Bundle.main.infoDictionary ?? [:]
        let short: String = (info["CFBundleShortVersionString"] as? String) ?? ""
        let sha: String = coreGitSha(String(cString: rig_version_string()))
        var candidates: [String] = []
        if !short.isEmpty && !sha.isEmpty { candidates.append(short + "-" + sha) }
        // a core built without a sha ("(nogit)": tools/mac/check.sh --src, a tree outside any checkout; --rev builds
        // get the exported sha since lane CHECKSH) still gets a per-build id, the app executable's mtime, so a new
        // build busts the immutable /v/<build>/ cache (dfdc61c CI follow-up)
        let stamp: String = executableStamp()
        if !short.isEmpty && sha.isEmpty && !stamp.isEmpty { candidates.append(short + "-t" + stamp) }
        candidates.append(short)
        for c in candidates where isBuildId(c) { return c }
        return "dev"
    }

    /// The sha in rig_version_string's "(…)", at most 7 characters; "" when absent or "nogit".
    static func coreGitSha(_ version: String) -> String {
        guard let open = version.lastIndex(of: "("), let close = version.lastIndex(of: ")"), open < close else {
            return ""
        }
        let inner: String = String(version[version.index(after: open)..<close])
        if inner.isEmpty || inner == "nogit" { return "" }
        return String(inner.prefix(7))
    }

    /// The app executable's modification time in seconds, base 36; "" when it can't be read.
    static func executableStamp() -> String {
        guard let url: URL = Bundle.main.executableURL else { return "" }
        let attrs: [FileAttributeKey: Any]? = try? FileManager.default.attributesOfItem(atPath: url.path)
        guard let date: Date = attrs?[.modificationDate] as? Date else { return "" }
        let secs: Int = Int(date.timeIntervalSince1970)
        if secs <= 0 { return "" }
        return String(secs, radix: 36)
    }

    static func isBuildId(_ s: String) -> Bool {
        guard !s.isEmpty, s.utf8.count <= 32, !s.hasPrefix(".") else { return false }
        for b in s.utf8 {
            let alnum: Bool = (b >= 48 && b <= 57) || (b >= 65 && b <= 90) || (b >= 97 && b <= 122)
            let mark: Bool = b == 46 || b == 95 || b == 45 // . _ -
            if !alnum && !mark { return false }
        }
        return true
    }

    /// "Full remote (beta)": the setting, and a running server restarted with it. nil, or why it could not restart.
    @discardableResult
    func setV2(_ on: Bool) -> String? {
        if persist { UserDefaults.standard.set(on, forKey: Self.v2Key) }
        v2On = on
        guard running else {
            deliverInfoSoon()
            return nil
        }
        return setEnabled(true)
    }

    // MARK: Full remote (D49, step 8)

    /// A v2 message into the page (main thread). The tier is read again here (round 2 N2-5: the last native hop): a
    /// device removed meanwhile is dropped (as remote-host would, round 4 N4-4), one made control meanwhile goes as
    /// control; never above the server's stamp. `now` is the reading itself, for the page's tier map.
    private func deliverV2(_ fromText: String, _ msg: String) {
        guard let r = remote, v2Started else { return }
        guard let d = fromText.data(using: .utf8),
              var from = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { return }
        if let device = from["device"] as? String {
            let now: Int32 = device.withCString { rig_remote_v2_tier(r, $0) }
            if now == 0 { return }
            // D52: rank control < charts < trusted; the message goes at the lower of its stamp and the reading
            let reading: String = Self.tierName(now)
            let stamped: String = (from["tier"] as? String) ?? "control"
            let stampRank: Int = Self.tierRank(stamped)
            let readRank: Int = Self.tierRank(reading)
            let tier: String = stampRank < readRank ? Self.tierFromRank(stampRank) : reading
            from["tier"] = tier
            from["now"] = reading
        }
        guard let fromJSON = Self.jsonText(from) else { return }
        onV2ForTest?(fromJSON, msg)
        let call = "window.__rigShell && window.__rigShell.remoteV2 && window.__rigShell.remoteV2("
            + Self.jsString(fromJSON) + ", " + Self.jsString(msg) + ")"
        host?.webView.evaluateJavaScript(call, completionHandler: nil)
    }

    /// rig_remote_v2_tier's number as a name: 2 trusted, 3 charts (D52), else control.
    static func tierName(_ n: Int32) -> String {
        if n == 2 { return "trusted" }
        if n == 3 { return "charts" }
        return "control"
    }

    /// D52 rank: control 1 < charts 2 < trusted 3 (an unknown name is control).
    static func tierRank(_ t: String) -> Int {
        if t == "trusted" { return 3 }
        if t == "charts" { return 2 }
        return 1
    }

    static func tierFromRank(_ k: Int) -> String {
        if k >= 3 { return "trusted" }
        if k == 2 { return "charts" }
        return "control"
    }

    /// D52 "Phones can approve requests": the setting (persisted) and the running server.
    func setPhonesCanApprove(_ on: Bool) {
        phonesCanApprove = on
        if persist { UserDefaults.standard.set(on, forKey: Self.phonesApproveKey) }
        if let r = remote { rig_remote_set_phones_can_approve(r, on ? 1 : 0) }
        deliverInfoSoon()
    }

    private static func replyV2(_ r: OpaquePointer, _ device: String, _ json: String) -> Bool {
        let rc: Int32 = device.withCString { dev in
            json.withCString { rig_remote_v2_reply(r, dev, $0, json.utf8.count) }
        }
        return rc == 1
    }

    /// The device → tier map remote-host's tierOf reads (round 2 N2-5), from an info object (the registry then).
    static func tierMap(_ obj: [String: Any]) -> [String: String] {
        var map: [String: String] = [:]
        guard let list = obj["devices"] as? [[String: Any]] else { return map }
        for dev in list {
            guard let id = dev["id"] as? String, let tier = dev["tier"] as? String else { continue }
            map[id] = tier
        }
        return map
    }

    private func pushTiers(_ obj: [String: Any]) {
        guard let text = Self.jsonText(Self.tierMap(obj)) else { return }
        let call = "window.__rigShell && window.__rigShell.remoteTiers && window.__rigShell.remoteTiers("
            + Self.jsString(text) + ")"
        host?.webView.evaluateJavaScript(call, completionHandler: nil)
    }

    /// Settings › Mac › Remote's buttons (the request card, the devices and basic-page lists). The reply is the info
    /// with `ok`: false when the server refused (a stale card, a check number that isn't the request's, a second
    /// decision within 1 s: busv2-review S2). The tier map goes to the page before the reply.
    private func settingsAction(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        let id: String = (body["device"] as? String) ?? (body["id"] as? String) ?? ""
        guard let r = remote, !id.isEmpty else { return reply(["error": "the remote is off"], nil) }
        var rc: Int32 = 0
        switch m {
        case "remoteAllow":
            guard let n = body["check"] as? NSNumber else { return reply(["error": "expected a check number"], nil) }
            let check = Int32(clamping: n.intValue)
            rc = id.withCString { rig_remote_allow(r, $0, check) }
        case "remoteDeny":
            rc = id.withCString { rig_remote_deny(r, $0) }
        case "remoteSetControl":
            rc = id.withCString { rig_remote_set_control(r, $0) }
        case "remoteRemove":
            rc = id.withCString { rig_remote_remove(r, $0) }
        case "remoteAllowScope": // D52: grant less than asked ("Charts & notes only")
            guard let n = body["check"] as? NSNumber else { return reply(["error": "expected a check number"], nil) }
            let check = Int32(clamping: n.intValue)
            let scope: String = (body["scope"] as? String) ?? ""
            guard scope == "charts" || scope == "full" else { return reply(["error": "expected a scope"], nil) }
            rc = id.withCString { dev in scope.withCString { rig_remote_allow_scope(r, dev, check, $0) } }
        case "remoteSetCharts": // D52: Make charts (lowering only)
            rc = id.withCString { rig_remote_set_charts(r, $0) }
        default: // remoteRemovePairing
            rc = id.withCString { rig_remote_remove_pairing(r, $0) }
        }
        let ok: Bool = rc == 1
        var obj: [String: Any] = (info() as? [String: Any]) ?? [:]
        pushTiers(obj)
        obj["ok"] = ok
        reply(obj, nil)
    }

    /// The Mac's screen lock changed (the distributed notifications; the self-test calls this directly).
    func screenLockChanged(_ locked: Bool) {
        guard locked != screenLocked else { return }
        screenLocked = locked
        if let r = remote { rig_remote_set_screen_locked(r, locked ? 1 : 0) }
        let arg = locked ? "true" : "false"
        host?.webView.evaluateJavaScript(
            "window.__rigShell && window.__rigShell.remoteScreenLocked && window.__rigShell.remoteScreenLocked(\(arg))",
            completionHandler: nil)
    }

    #if os(macOS)
    /// com.apple.screenIsLocked / screenIsUnlocked [U: names as REMOTE-FULL §4.11 says; MAC_CHECK item 19 checks
    /// them]. Selector observers with .deliverImmediately (remote-mac-skeptic S1): AppKit suspends distributed
    /// delivery while the app is not active, and the block-based observer can't opt out. Watched for the app's life
    /// once the remote is first switched on or restored; the first watch also reads the session's state (S2).
    private func watchScreenLock() {
        guard !watchingLock else { return }
        watchingLock = true
        let dnc = DistributedNotificationCenter.default()
        let lockedName = Notification.Name("com.apple.screenIsLocked")
        let unlockedName = Notification.Name("com.apple.screenIsUnlocked")
        dnc.addObserver(self, selector: #selector(screenDidLock(_:)), name: lockedName, object: nil,
                        suspensionBehavior: .deliverImmediately)
        dnc.addObserver(self, selector: #selector(screenDidUnlock(_:)), name: unlockedName, object: nil,
                        suspensionBehavior: .deliverImmediately)
        // S2: becoming active is a chance to read the session again (the fail-closed reading below can end there);
        // switch-on A N2: activation alone never unlocks (an AppleScript `activate` can run under the lock screen)
        NotificationCenter.default.addObserver(self, selector: #selector(appDidBecomeActive(_:)),
                                               name: NSApplication.didBecomeActiveNotification, object: nil)
        let now: Bool? = Self.sessionScreenLocked()
        sessionReading = now
        screenLockChanged(now ?? true)
    }

    /// What the session dictionary said when the watch began (nil: unreadable). Self-test / diagnostics.
    private(set) var sessionReading: Bool?

    @objc private func screenDidLock(_ note: Notification) { onMain { $0.screenLockChanged(true) } }
    @objc private func screenDidUnlock(_ note: Notification) { onMain { $0.screenLockChanged(false) } }
    /// Switch-on A N2: the app became active. Clear the assumed-locked state only when the session dictionary now
    /// reads unlocked (false); locked or unreadable (nil) keeps it, until the unlock notification arrives.
    @objc private func appDidBecomeActive(_ note: Notification) {
        onMain { bus in
            let reading: Bool? = RigBus.sessionScreenLocked()
            if reading == false { bus.screenLockChanged(false) }
        }
    }

    /// Distributed notifications come on the main thread [U]; hop if one doesn't.
    private func onMain(_ f: @escaping (RigBus) -> Void) {
        if Thread.isMainThread { return f(self) }
        DispatchQueue.main.async { [weak self] in
            if let bus = self { f(bus) }
        }
    }

    /// S2: the session's screen lock now, from CGSessionCopyCurrentDictionary's "CGSSessionScreenIsLocked" (an
    /// undocumented key in common use [U]: present and 1 while locked, absent while unlocked; MAC_CHECK item 19
    /// confirms it). nil when there is no session dictionary (no GUI session): the caller then assumes locked.
    static func sessionScreenLocked() -> Bool? {
        guard let raw = CGSessionCopyCurrentDictionary() else { return nil }
        let dict = raw as NSDictionary
        guard let value = dict["CGSSessionScreenIsLocked"] as? NSNumber else { return false }
        return value.boolValue
    }
    #endif

    private func setPowerHeld(_ on: Bool) {
        guard on != holdsPower else { return }
        holdsPower = on
        if on { RigPower.shared.take(.remote) } else { RigPower.shared.release(.remote) }
    }

    private func infoText() -> String? {
        guard let r = remote, let p = rig_remote_info_json(r) else { return nil }
        defer { rig_hostkit_free(p) }
        return String(cString: p)
    }

    /// rig_remote_info_json as a property list for the reply ({"on":false} before the first switch-on), plus
    /// `fullRemote` (the setting) and `screenLocked` (step 8).
    func info() -> Any {
        var obj: [String: Any] = ["on": false]
        if let text = infoText(), let d = text.data(using: .utf8),
           let parsed = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] {
            obj = parsed
        }
        obj["fullRemote"] = v2On
        obj["screenLocked"] = screenLocked
        if obj["phonesCanApprove"] == nil { obj["phonesCanApprove"] = phonesCanApprove } // the setting while off
        return obj
    }

    /// Self-test (N9): the page's last state with `locked: true`, straight to the remote (not kept as lastState, so
    /// the page's next publish is the truth again). false when there is no state or no remote.
    func publishLockedForTest() -> Bool {
        guard let r = remote, let s = lastState, let d = s.data(using: .utf8),
              var obj = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { return false }
        obj["locked"] = true
        guard let out = try? JSONSerialization.data(withJSONObject: obj) else { return false }
        let json = String(decoding: out, as: UTF8.self)
        if Self.checkState(json) != nil { return false }
        return json.withCString { rig_remote_publish_state(r, $0, json.utf8.count) } == 1
    }

    /// The port the browser remote listens on, while it runs (LOOPBACK, 2.1: plugins never reach it on this Mac).
    var listeningPort: Int? {
        guard running else { return nil }
        return (info() as? [String: Any])?["port"] as? Int
    }

    /// Self-test: start on a given port (0 = 8450..8459) without touching the setting. Returns the port or nil.
    func startForTest() -> Int? {
        let saved = persist
        persist = false
        defer { persist = saved }
        if setEnabled(true) != nil { return nil }
        return (info() as? [String: Any])?["port"] as? Int
    }

    /// Self-test: Full remote on / off without touching the setting (restarts a running server).
    func setV2ForTest(_ on: Bool) -> String? {
        let saved = persist
        persist = false
        defer { persist = saved }
        return setV2(on)
    }
}
