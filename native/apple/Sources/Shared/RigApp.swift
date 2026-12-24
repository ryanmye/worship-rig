// The app window and the quit path (lane N5, NATIVE-GAPS §1c). UNBUILT on Linux (compiled only by CI mac-check). The
// page side is app/js/native-shell/35-app.js (test/unit/native-shell/app.test.mjs); the macOS delegate that calls the
// quit path is RigAppDelegate.swift.
//
//   window visibility   NSWindow occlusion / miniaturize / close and app hide (macOS), background / foreground (iPad)
//                       → __rigShell.windowVisible(v) → the page's 'rig:window-visible' event (main.js → controller
//                       setWindowVisible: meters stop, low-resource in menu-bar mode). Coalesced, sent on change only;
//                       a (re)loaded page asks `windowState` once. N7 hooks `onVisibility` for windowShown / Hidden
//                       (RigMenuBar: the Dock icon, the backup on close, the menu ids) and calls resendVisible.
//   quit (macOS)        ask the page (__rigShell.quitQuery, 1.5 s, as main.js finishClose) → a take in progress (the
//                       page's, or the core's own `rec` state when the page does not answer: n5-skeptic S4, as 1.x
//                       also asked for its open streams): "Stop Recording and Quit" / Cancel → __rigShell.quitStop
//                       (the controller's recorder.stop(): the core closes the WAV) → the last library backup (M5,
//                       RigBackups.write on RigBackups.io) → ALWAYS the core's `rec stop` (no-op when nothing records),
//                       then wait until the core says stopped (≤ 1 s) or 0.3 s → proceed (n5-skeptic S1: whatever the
//                       page said, no take is left open at exit, as 1.x closeAllStreams).
//   background (iPad)   the same query, no prompt (none is possible): the backup only, under a background task.
//   Reload Window       the same recording question, then RigHost.reloadPage (a reload stops the recording through
//                       pageDidCommit's `rec stop`, as a 1.x reload did).
// Main thread only.
import Foundation
import WebKit
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// A callback that may fire from a reply or from its timeout: only the first one counts.
final class RigOnce {
    private var fired = false
    func fire() -> Bool {
        if fired { return false }
        fired = true
        return true
    }
}

final class RigApp: NSObject, RigShellFeature {
    let methods: [String] = ["windowState"]
    weak var host: RigHost?
    /// The visibility the page was last told (it starts out visible).
    private(set) var visible = true
    /// N7: every change (menu-bar mode also sends the windowShown / windowHidden menu ids, as 1.x did).
    var onVisibility: ((Bool) -> Void)?
    /// N7 (n7-skeptic N3): the main window is closing (willClose), whatever its visibility was: menu-bar mode's
    /// backup on close and the Dock icon hang off this, not off a visibility change.
    var onClose: (() -> Void)?
    /// Non-nil: the recording question is answered with this instead of an alert (self-test).
    var autoAnswer: Bool?
    private var tokens: [NSObjectProtocol] = []
    private var recheckScheduled = false
    /// The core's own recording state, from its `rec` events (n5-skeptic S4): a hung page cannot hide a take.
    private(set) var coreRecording = false
    #if os(macOS)
    /// The main window SwiftUI closed (willClose). The web view may stay attached to it until it is released, so
    /// `webView.window != nil` does not mean there is a window (n5-skeptic S2).
    private weak var closedWindow: NSWindow?
    #endif
    #if os(iOS)
    private var backgroundTask: UIBackgroundTaskIdentifier = .invalid
    private var lastBackgroundBackup: Int?
    private var lastBackgroundBackupAt: Date?
    /// n5-skeptic N4: at most one background backup per this many seconds (a set's app switching must not churn
    /// the 10-file rotation, E5 item 4); the controller's own 30 s debounce backups still run.
    static let backgroundBackupGap: TimeInterval = 120
    #endif

    /// main.js finishClose: 1.5 s for the page's answer.
    static let queryTimeout: TimeInterval = 1.5
    /// How long quitStop may wait for the recorder (ms); Swift gives up 1 s after that.
    static let stopTimeoutMs = 3000
    private static let recStop = Data(#"{"v":1,"op":"rec","action":"stop"}"#.utf8)
    /// MIDIOUT (D103): the external synths' notes end; the process goes without rig_destroy.
    private static let midiClose = Data(#"{"v":1,"op":"midi","action":"close"}"#.utf8)
    private static let queryJS =
        "const s = window.__rigShell; return s && typeof s.quitQuery === 'function' ? s.quitQuery() : null;"
    private static let stopJS =
        "const s = window.__rigShell; return s && typeof s.quitStop === 'function' ? await s.quitStop(ms) : null;"

    deinit {
        tokens.forEach { NotificationCenter.default.removeObserver($0) }
    }

    // MARK: JS -> Swift

    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        switch m {
        case "windowState":
            // no window yet (the first load runs before SwiftUI shows it): unknown, the page stays visible
            guard let v = currentVisible() else { return reply(["visible": NSNull()], nil) }
            visible = v
            reply(["visible": v], nil)
        default:
            reply(["error": "unknown method \(m)"], nil)
        }
    }

    // MARK: window visibility

    /// Start watching (RigHost.init, after super.init).
    func start() {
        let nc = NotificationCenter.default
        #if os(macOS)
        let names: [Notification.Name] = [
            NSWindow.didChangeOcclusionStateNotification, NSWindow.didMiniaturizeNotification,
            NSWindow.didDeminiaturizeNotification, NSWindow.didBecomeKeyNotification, NSWindow.willCloseNotification,
            NSApplication.didHideNotification, NSApplication.didUnhideNotification,
        ]
        for n in names {
            tokens.append(nc.addObserver(forName: n, object: nil, queue: .main) { [weak self] note in
                self?.windowEvent(note)
            })
        }
        #else
        tokens.append(nc.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil,
                                     queue: .main) { [weak self] _ in
            self?.setVisible(false)
            self?.backupInBackground()
        })
        tokens.append(nc.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil,
                                     queue: .main) { [weak self] _ in self?.setVisible(true) })
        tokens.append(nc.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil,
                                     queue: .main) { _ in RigPower.shared.reassert() })
        #endif
    }

    #if os(macOS)
    private func windowEvent(_ note: Notification) {
        let mine = host?.webView.window
        if let w = note.object as? NSWindow {
            guard w === mine else { return } // an alert, a panel, the popover (N7): not the main window
            if note.name == NSWindow.willCloseNotification {
                closedWindow = w
                setVisible(false)
                onClose?()
                return
            }
        }
        scheduleRecheck()
    }

    /// No main window to show: none, the one SwiftUI closed, or one that is neither on screen nor in the Dock.
    func mainWindowIsGone() -> Bool {
        guard let w = host?.webView.window else { return true }
        if w === closedWindow { return true }
        return !w.isVisible && !w.isMiniaturized
    }

    /// Lane N7: the main window was closed (or never opened), not just minimised, ordered out or hidden with the app.
    /// Menu-bar mode hides the Dock icon only then (1.x: setDock(false) on hide-to-menu-bar only).
    func mainWindowClosed() -> Bool {
        guard let w = host?.webView.window else { return true }
        return w === closedWindow
    }
    #endif

    // MARK: the core's recording state (n5-skeptic S4)

    /// Every core → page batch (RigHost.flush, main thread). Only texts holding a `rec` event are parsed.
    func sawCoreEvents(_ batch: [String]) {
        for text in batch where text.contains("\"ev\":\"rec\"") {
            guard let obj = try? JSONSerialization.jsonObject(with: Data(text.utf8)) else { continue }
            visitRec(obj)
        }
    }

    private func visitRec(_ obj: Any) {
        if let a = obj as? [Any] { return a.forEach { visitRec($0) } }
        guard let d = obj as? [String: Any], (d["ev"] as? String) == "rec", let st = d["state"] as? String else {
            return
        }
        if st == "recording" { coreRecording = true }
        if st == "stopped" || st == "error" { coreRecording = false }
    }

    /// Occlusion flickers while Spaces switch or ⌘-Tab cycles: decide once things settle (150 ms).
    private func scheduleRecheck() {
        guard !recheckScheduled else { return }
        recheckScheduled = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in
            guard let self else { return }
            self.recheckScheduled = false
            if let v = self.currentVisible() { self.setVisible(v) }
        }
    }

    /// Is the main window on screen? nil: the web view is in no window (not shown yet, or closed).
    func currentVisible() -> Bool? {
        #if os(macOS)
        guard let w = host?.webView.window else { return nil }
        return w.isVisible && !w.isMiniaturized && !NSApp.isHidden && w.occlusionState.contains(.visible)
        #else
        return UIApplication.shared.applicationState != .background
        #endif
    }

    /// Lane N7 (1.x applyMenuBarMode): tell the page the current visibility again, change or not, on every
    /// setMenuBarMode (the page is listening by then). No window: hidden.
    func resendVisible() {
        let v = currentVisible() ?? false
        visible = v
        host?.webView.evaluateJavaScript(
            "window.__rigShell && window.__rigShell.windowVisible && window.__rigShell.windowVisible(\(v), true)",
            completionHandler: nil)
    }

    private func setVisible(_ v: Bool) {
        guard v != visible else { return }
        visible = v
        let arg = v ? "true" : "false"
        host?.webView.evaluateJavaScript(
            "window.__rigShell && window.__rigShell.windowVisible && window.__rigShell.windowVisible(\(arg))",
            completionHandler: nil)
        onVisibility?(v)
    }

    // MARK: asking the page

    struct PageState {
        let hooked: Bool
        let recording: Bool
        let library: String?
        let error: String?
    }

    /// __rigShell.quitQuery(), or nil when the page does not answer within `timeout` (hung, crashed, not loaded).
    func queryPage(timeout: TimeInterval = RigApp.queryTimeout, _ done: @escaping (PageState?) -> Void) {
        guard let wv = host?.webView else { return done(nil) }
        let once = RigOnce()
        let finish: (PageState?) -> Void = { s in if once.fire() { done(s) } }
        DispatchQueue.main.asyncAfter(deadline: .now() + timeout) { finish(nil) }
        wv.callAsyncJavaScript(Self.queryJS, arguments: [:], in: nil, in: .page) { r in
            guard case .success(let v) = r, let text = v as? String,
                  let d = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] else {
                return finish(nil)
            }
            finish(PageState(hooked: (d["hooked"] as? Bool) == true, recording: (d["recording"] as? Bool) == true,
                             library: d["library"] as? String, error: d["error"] as? String))
        }
    }

    /// __rigShell.quitStop(ms): {stopped, recording, error?}, or nil without an answer.
    private func stopPageRecording(_ done: @escaping ([String: Any]?) -> Void) {
        guard let wv = host?.webView else { return done(nil) }
        let once = RigOnce()
        let finish: ([String: Any]?) -> Void = { d in if once.fire() { done(d) } }
        DispatchQueue.main.asyncAfter(deadline: .now() + Double(Self.stopTimeoutMs) / 1000 + 1) { finish(nil) }
        wv.callAsyncJavaScript(Self.stopJS, arguments: ["ms": Self.stopTimeoutMs], in: nil, in: .page) { r in
            guard case .success(let v) = r, let text = v as? String,
                  let d = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] else {
                return finish(nil)
            }
            finish(d)
        }
    }

    // MARK: quit

    /// What the quit path did (the delegate needs `proceed`; the self-test checks the rest).
    final class QuitOutcome {
        var proceed = true
        var answered = false
        var recording = false
        var asked = false
        var stopped: Bool?
        var stopDetail = ""
        var backupPath: String?
        var backupError: String?
        var pageError: String?
        var coreRecording = false
        var coreStopPosted = false
        var coreRecordingAtExit = false

        var dict: [String: Any] {
            ["proceed": proceed, "answered": answered, "recording": recording, "asked": asked,
             "stopped": stopped.map { $0 as Any } ?? NSNull(), "stopDetail": stopDetail,
             "backupPath": backupPath ?? "", "backupError": backupError ?? "", "pageError": pageError ?? "",
             "coreRecording": coreRecording, "coreStopPosted": coreStopPosted,
             "coreRecordingAtExit": coreRecordingAtExit]
        }
    }

    /// The quit path (see the file header). `done` runs once on the main thread; `proceed` false = Cancel.
    func prepareQuit(_ done: @escaping (QuitOutcome) -> Void) {
        let out = QuitOutcome()
        queryPage { [weak self] st in
            guard let self else { return done(out) }
            out.answered = st != nil
            out.coreRecording = self.coreRecording
            out.recording = (st?.recording ?? false) || self.coreRecording
            out.pageError = st?.error
            guard out.recording else { return self.finishQuit(out, library: st?.library, done) }
            out.asked = true
            guard self.askRecording(action: "Quit") else {
                out.proceed = false
                return done(out)
            }
            // a page that did not answer cannot stop it either: the core's `rec stop` in finishQuit does
            guard st != nil else {
                out.stopDetail = "the page did not answer"
                return self.finishQuit(out, library: nil, done)
            }
            self.stopPageRecording { [weak self] d in
                out.stopped = (d?["stopped"] as? Bool) == true
                out.stopDetail = d.map { "\($0)" } ?? "no answer"
                guard let self else { return done(out) }
                self.finishQuit(out, library: st?.library, done)
            }
        }
    }

    private func finishQuit(_ out: QuitOutcome, library: String?, _ done: @escaping (QuitOutcome) -> Void) {
        let closeTake: () -> Void = { [weak self] in
            // S1: always, whatever the page said (a take still starting, a stop that failed, a page that did not
            // answer); with nothing recording the core ignores it
            guard let self, let host = self.host else { return done(out) }
            host.post(Self.recStop)
            host.post(Self.midiClose)
            out.coreStopPosted = true
            self.waitCoreIdle(until: Date().addingTimeInterval(1.0), minimum: Date().addingTimeInterval(0.3)) {
                out.coreRecordingAtExit = self.coreRecording
                done(out)
            }
        }
        guard let lib = library else { return closeTake() }
        RigBackups.io.async {
            let r = RigBackups.write(lib, kind: "library")
            DispatchQueue.main.async {
                out.backupPath = r["path"] as? String
                out.backupError = r["error"] as? String
                closeTake()
            }
        }
    }

    /// Calls `done` on the main thread once the core has said `stopped` (or `error`) and `minimum` has passed, or at
    /// `until`: the control thread closes the file when it processes `rec stop`, and says so with a `rec` event.
    private func waitCoreIdle(until: Date, minimum: Date, _ done: @escaping () -> Void) {
        let now = Date()
        if now >= until || (!coreRecording && now >= minimum) { return done() }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in
            guard let self else { return done() }
            self.waitCoreIdle(until: until, minimum: minimum, done)
        }
    }

    /// "A recording is in progress." true = stop it and go on (1.x L10: Cancel is the default button).
    private func askRecording(action: String) -> Bool {
        if let a = autoAnswer { return a }
        #if os(macOS)
        NSApp.activate()
        if let w = host?.webView.window, w.isMiniaturized { w.deminiaturize(nil) }
        let a = NSAlert()
        a.alertStyle = .warning
        a.messageText = "A recording is in progress."
        let verb = action == "Quit" ? "Quitting" : "Reloading"
        a.informativeText = "\(verb) stops the recording. Everything recorded so far is kept in your recordings "
            + "folder."
        a.addButton(withTitle: "Cancel") // the first button is the default (Return), as 1.x's defaultId
        a.addButton(withTitle: "Stop Recording and \(action)")
        return a.runModal() == .alertSecondButtonReturn
        #else
        return true
        #endif
    }

    // MARK: View › Reload Window

    func reloadWindow() {
        queryPage { [weak self] st in
            guard let self else { return }
            if st?.recording == true, !self.askRecording(action: "Reload") { return }
            self.host?.reloadPage()
        }
    }

    // MARK: iPad: backup when the app goes to the background

    #if os(iOS)
    private func backupInBackground() {
        guard backgroundTask == .invalid else { return }
        backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Worship Rig backup") { [weak self] in
            self?.endBackgroundTask()
        }
        if let t = lastBackgroundBackupAt, Date().timeIntervalSince(t) < Self.backgroundBackupGap {
            return endBackgroundTask()
        }
        queryPage { [weak self] st in
            guard let self else { return }
            // unchanged since the last one (switching apps back and forth): no new rotation file
            guard let lib = st?.library, lib.hashValue != self.lastBackgroundBackup else {
                return self.endBackgroundTask()
            }
            self.lastBackgroundBackup = lib.hashValue
            self.lastBackgroundBackupAt = Date()
            RigBackups.io.async { [weak self] in
                _ = RigBackups.write(lib, kind: "library")
                DispatchQueue.main.async { self?.endBackgroundTask() }
            }
        }
    }

    private func endBackgroundTask() {
        guard backgroundTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTask)
        backgroundTask = .invalid
    }
    #endif

    // MARK: the Chrome window check (1.x main.js chromeWindowCheck; NATIVE-GAPS §1c, tier 2)

    /// macOS, once after launch: a Worship Rig page in Chrome (the 1.x server on 8437, `clientSeenMsAgo` < 45 s) plays
    /// every note too. RIG_CHROME_PORT overrides the port. No answer (nothing on the port): nothing.
    func checkChromeWindow() {
        #if os(macOS)
        let env = ProcessInfo.processInfo.environment
        let port = Int(env["RIG_CHROME_PORT"] ?? "") ?? 8437
        guard let url = URL(string: "http://127.0.0.1:\(port)/api/health") else { return }
        var req = URLRequest(url: url, timeoutInterval: 2)
        req.cachePolicy = .reloadIgnoringLocalCacheData
        URLSession.shared.dataTask(with: req) { data, resp, _ in
            guard (resp as? HTTPURLResponse)?.statusCode == 200, let data,
                  let d = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                  let seen = (d["clientSeenMsAgo"] as? NSNumber)?.doubleValue, seen < 45000 else { return }
            DispatchQueue.main.async { [weak self] in self?.warnChrome() }
        }.resume()
        #endif
    }

    #if os(macOS)
    private func warnChrome() {
        if autoAnswer != nil { return }
        let a = NSAlert()
        a.alertStyle = .warning
        a.messageText = "Worship Rig is also open in Google Chrome."
        a.informativeText = "Both windows play every note you play. Close the Chrome window of Worship Rig (and its "
            + "Terminal window) before you play."
        a.addButton(withTitle: "OK")
        _ = a.runModal()
    }
    #endif
}
