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
import Foundation
import WebKit

final class RigBus: NSObject, RigShellFeature {
    let methods: [String] = ["busPublish", "remoteInfo", "remoteSetEnabled", "remoteNewCode", "remoteForgetAll"]
    weak var host: RigHost?
    /// UserDefaults key for Settings › Remote's switch. Off by default (D34).
    static let enabledKey = "rig.remote.enabled.v1"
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
    }

    /// The app launched: switch the remote on if Settings left it on.
    func restore() {
        #if os(macOS)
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

    private func deliverInfo() {
        guard remote != nil, let text = infoText() else { return }
        host?.webView.evaluateJavaScript(
            "window.__rigShell && window.__rigShell.remoteInfo && window.__rigShell.remoteInfo(\(Self.jsString(text)))",
            completionHandler: nil)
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

    /// Switch the server on or off; nil, or the reason it could not start.
    @discardableResult
    func setEnabled(_ on: Bool) -> String? {
        if persist { UserDefaults.standard.set(on, forKey: Self.enabledKey) }
        if !on {
            if let r = remote { rig_remote_stop(r) }
            setPowerHeld(false)
            return nil
        }
        if remote == nil {
            remote = rig_remote_create(Self.onCommand, Self.onInfo, Unmanaged.passUnretained(self).toOpaque())
        }
        guard let r = remote else { return "out of memory" }
        let page = RigPaths.appDir.appendingPathComponent("remote/index.html")
        guard let html = try? Data(contentsOf: page) else { return "the remote page is missing from the app" }
        html.withUnsafeBytes { raw in
            rig_remote_set_page(r, raw.baseAddress?.assumingMemoryBound(to: CChar.self), raw.count)
        }
        var err: UnsafeMutablePointer<CChar>?
        let port = rig_remote_start(r, 0, &err)
        defer { rig_hostkit_free(err) }
        if port < 0 {
            if persist { UserDefaults.standard.set(false, forKey: Self.enabledKey) }
            return err.map { String(cString: $0) } ?? "could not start"
        }
        if let s = lastState { Self.publish(r, s) }
        setPowerHeld(true)
        return nil
    }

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

    /// rig_remote_info_json as a property list for the reply ({"on":false} before the first switch-on).
    func info() -> Any {
        guard let text = infoText(), let d = text.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: d) else { return ["on": false] }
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

    /// Self-test: start on a given port (0 = 8450..8459) without touching the setting. Returns the port or nil.
    func startForTest() -> Int? {
        let saved = persist
        persist = false
        defer { persist = saved }
        if setEnabled(true) != nil { return nil }
        return (info() as? [String: Any])?["port"] as? Int
    }
}
