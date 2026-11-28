// The app window and the quit path (lane N5, NATIVE-GAPS §1c). UNBUILT on Linux (compiled only by CI mac-check). The
// page side is app/js/native-shell/35-app.js (test/unit/native-shell/app.test.mjs); the macOS delegate that calls the
// quit path is RigAppDelegate.swift.
//
//   window visibility   NSWindow occlusion / miniaturize / close and app hide (macOS), background / foreground (iPad)
//                       → __rigShell.windowVisible(v) → the page's 'rig:window-visible' event (main.js → controller
//                       setWindowVisible: meters stop, low-resource in menu-bar mode). Coalesced, sent on change only;
//                       a (re)loaded page asks `windowState` once. N7 hooks `onVisibility` for windowShown / Hidden.
//   quit (macOS)        ask the page (__rigShell.quitQuery, 1.5 s, as main.js finishClose) → a running recording:
//                       "Stop Recording and Quit" / Cancel → __rigShell.quitStop (the controller's recorder.stop(): the
//                       core closes the WAV) → the last library backup (M5, RigBackups.write) → proceed. A page that
//                       does not answer still gets the core's `rec stop` (no-op when nothing records) before the exit.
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
    /// Non-nil: the recording question is answered with this instead of an alert (self-test).
    var autoAnswer: Bool?
    private var tokens: [NSObjectProtocol] = []
    private var recheckScheduled = false
    #if os(iOS)
    private var backgroundTask: UIBackgroundTaskIdentifier = .invalid
    private var lastBackgroundBackup: Int?
    #endif

    /// main.js finishClose: 1.5 s for the page's answer.
    static let queryTimeout: TimeInterval = 1.5
    /// How long quitStop may wait for the recorder (ms); Swift gives up 1 s after that.
    static let stopTimeoutMs = 3000
    private static let recStop = Data(#"{"v":1,"op":"rec","action":"stop"}"#.utf8)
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
            if note.name == NSWindow.willCloseNotification { return setVisible(false) }
        }
        scheduleRecheck()
    }
    #endif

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

        var dict: [String: Any] {
            ["proceed": proceed, "answered": answered, "recording": recording, "asked": asked,
             "stopped": stopped.map { $0 as Any } ?? NSNull(), "stopDetail": stopDetail,
             "backupPath": backupPath ?? "", "backupError": backupError ?? "", "pageError": pageError ?? ""]
        }
    }

    /// The quit path (see the file header). `done` runs once on the main thread; `proceed` false = Cancel.
    func prepareQuit(_ done: @escaping (QuitOutcome) -> Void) {
        let out = QuitOutcome()
        queryPage { [weak self] st in
            guard let self else { return done(out) }
            out.answered = st != nil
            out.recording = st?.recording ?? false
            out.pageError = st?.error
            guard out.recording else { return self.finishQuit(out, library: st?.library, unknown: st == nil, done) }
            out.asked = true
            guard self.askRecording(action: "Quit") else {
                out.proceed = false
                return done(out)
            }
            self.stopPageRecording { [weak self] d in
                out.stopped = (d?["stopped"] as? Bool) == true
                out.stopDetail = d.map { "\($0)" } ?? "no answer"
                guard let self else { return done(out) }
                self.finishQuit(out, library: st?.library, unknown: false, done)
            }
        }
    }

    private func finishQuit(_ out: QuitOutcome, library: String?, unknown: Bool,
                            _ done: @escaping (QuitOutcome) -> Void) {
        if let lib = library {
            let r = RigBackups.write(lib, kind: "library")
            out.backupPath = r["path"] as? String
            out.backupError = r["error"] as? String
        }
        // the core closes whatever the page could not (no answer, a timeout); with nothing recording it is a no-op
        guard (out.recording || unknown) && out.stopped != true else { return done(out) }
        host?.post(Self.recStop)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { done(out) } // the control thread closes the file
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
        queryPage { [weak self] st in
            guard let self else { return }
            // the same library as last time (switching apps back and forth): no new rotation file
            guard let lib = st?.library, lib.hashValue != self.lastBackgroundBackup else {
                return self.endBackgroundTask()
            }
            self.lastBackgroundBackup = lib.hashValue
            DispatchQueue.global(qos: .utility).async { [weak self] in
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
