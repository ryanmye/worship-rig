// The macOS application delegate (lane N5, NATIVE-GAPS §1c "Close / quit"). UNBUILT on Linux (compiled only by CI
// mac-check). Thin: the work is RigApp's (RigApp.swift), which the self-test drives directly (it runs its own
// delegate, RigSelfTestDelegate, instead of this one).
//
//   applicationShouldTerminate                  RigApp.prepareQuit (recording question, last backup) → .terminateLater,
//                                               then reply. ⌘Q, the Dock's Quit, logout and closing the last window
//                                               all come here.
//   applicationShouldTerminateAfterLastWindowClosed   true (1.x window-all-closed → quit), unless menu-bar mode keeps
//                                               the app running without a window (lane N7 sets
//                                               keepsRunningWithoutWindow)
//   applicationShouldHandleReopen               a minimised window comes back; a closed one is opened afresh
//                                               (openWindow), n5-skeptic S2. In menu-bar mode (lane N7): RigMenuBar
//                                               .showMain (the Dock icon back first, then the window)
//   applicationDidFinishLaunching               the Chrome window check, once, after the page has had time to load;
//                                               lane N7: the launch kind (login item / --hidden) for the hidden start
// The iPad has no delegate here: RigApp watches UIApplication's notifications itself (background → backup).
#if os(macOS)
import AppKit

final class RigAppDelegate: NSObject, NSApplicationDelegate {
    private weak var host: RigHost?
    /// Opens the main window again (SwiftUI's openWindow(id: "main"), handed over by the window's view).
    private var openMain: (() -> Void)?
    private var quitApproved = false
    private var quitAsking = false
    private var launched = false
    /// Lane N7: true while menu-bar mode keeps the app alive with its window closed.
    static var keepsRunningWithoutWindow: () -> Bool = { false }
    /// AUTOUPDATE (2.0.2): RigUpdate's "Update and restart" quits through here; a cancelled quit (the recording
    /// question) tells it, so its waiting helper stops and nothing is installed.
    static var quitCancelled: (() -> Void)?

    /// Called by the main window's view when it appears (again after a reopen); idempotent.
    func attach(_ host: RigHost, openMain: @escaping () -> Void) {
        self.host = host
        self.openMain = openMain
        host.menuBar.openWindow = openMain // lane N7: Open Worship Rig after a close in menu-bar mode
        host.menuBar.windowAppeared()
    }

    /// Lane N7: the open-application event is current here and in didFinishLaunching (whichever has it).
    func applicationWillFinishLaunching(_ notification: Notification) {
        RigLoginItem.noteLaunchEvent()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard !launched else { return }
        launched = true
        RigLoginItem.noteLaunchEvent()
        RigLoginItem.launchDone = true
        host?.menuBar.launchFinished() // the window may not exist yet: windowAppeared does it then
        // 1.x ran it on the window's first did-finish-load; 4 s is about when the page is up
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in self?.host?.app.checkChromeWindow() }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        // WINDOW (2.3): a plugin's window closing never quits while Rig's own is there (minimised, say)
        if let host, !host.app.mainWindowIsGone() { return false }
        return !Self.keepsRunningWithoutWindow()
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if quitApproved { return .terminateNow }
        guard let host else { return .terminateNow }
        if quitAsking { return .terminateCancel } // a second ⌘Q while the first one is still asking
        quitAsking = true
        host.app.prepareQuit { [weak self] outcome in
            guard let self else { return sender.reply(toApplicationShouldTerminate: outcome.proceed) }
            self.quitAsking = false
            if outcome.proceed {
                // n5-skeptic N2: only for this quit; if the system aborts it (another app cancels a logout), the
                // next ⌘Q asks and backs up again
                self.quitApproved = true
                DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.quitApproved = false }
            }
            sender.reply(toApplicationShouldTerminate: outcome.proceed)
            if !outcome.proceed { Self.quitCancelled?() }
            // Cancel after the last window closed (the red button while recording): bring the window back, as 1.x
            // kept it open (the page never went away: RigHost owns the web view). S2: the web view may still sit in
            // the closed window, so ask RigApp, not `webView.window == nil`
            // n7-skeptic N4: in menu-bar mode a closed window was hidden to the menu bar on purpose (a Quit from the
            // status menu, then Cancel): it stays hidden, as 1.x
            if !outcome.proceed && host.app.mainWindowIsGone() && !host.menuBar.on { self.openMain?() }
        }
        return .terminateLater
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        guard !flag, let host else { return true }
        if host.menuBar.on { // lane N7: a closed (hidden-to-the-menu-bar) or minimised window, Dock icon first
            host.menuBar.showMain()
            return false
        }
        if !host.app.mainWindowIsGone(), let w = host.webView.window {
            if w.isMiniaturized { w.deminiaturize(nil) }
            w.makeKeyAndOrderFront(nil)
            return false
        }
        // closed (S2): a fresh window, which takes the web view over; without our way back, SwiftUI's default
        guard let open = openMain else { return true }
        open()
        return false
    }
}
#endif
