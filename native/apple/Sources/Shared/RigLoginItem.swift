// Open at login and the login launch (lane N7, NATIVE-GAPS §1d "Open at login"). macOS only; UNBUILT on Linux
// (compiled only by CI mac-check).
//
//   Settings › Mac › Open at login → rig.setLoginItem(on) (native-shell 90-menubar.js) → RigMenuBar → set(on):
//   SMAppService.mainApp.register() / unregister() (macOS 13+; no helper app, no LaunchAgent plist). 1.x used
//   app.setLoginItemSettings({openAtLogin, openAsHidden: true}); the hidden start is ours here (below).
//   A first register can leave the item `.requiresApproval` (the user turned Worship Rig off in System Settings ›
//   General › Login Items before): then System Settings opens there and the call answers the state with
//   loginItemStatus 'requiresApproval'; Settings turns its switch off and says to allow it there (n7-skeptic N10).
//
//   Start hidden: a launch is a login launch when its open-application Apple event carries keyAELaunchedAsLogInItem
//   (the classic check; whether SMAppService.mainApp launches still set it on an ad-hoc signed app is [U], NATIVE-GAPS
//   §3 item 3), or with `--hidden` (1.x's flag, for a test from Terminal). RigMenuBar closes the first window then,
//   only while menu-bar mode is on (1.x: openAsHidden + menuBarMode).
// The self-test only reads the status (`login-item`): it never registers or unregisters anything.
#if os(macOS)
import AppKit
import CoreServices
import ServiceManagement

enum RigLoginItem {
    /// The status as Settings and getMenuBarState report it.
    static func statusName() -> String {
        switch SMAppService.mainApp.status {
        case .enabled: return "enabled"
        case .requiresApproval: return "requiresApproval"
        case .notRegistered: return "notRegistered"
        case .notFound: return "notFound"
        @unknown default: return "unknown"
        }
    }

    /// Opens at login now (1.x getLoginItemSettings().openAtLogin).
    static var isOn: Bool { SMAppService.mainApp.status == .enabled }

    /// Register (on) or unregister (off). nil when done, else the reason (the page gets it as {error}).
    static func set(_ on: Bool) -> String? {
        let service = SMAppService.mainApp
        do {
            if on {
                try service.register()
            } else {
                try service.unregister()
            }
        } catch {
            // unregistering what is not registered is the state we wanted
            if !on && service.status != .enabled { return nil }
            NSLog("rig login item: %@ failed: %@", on ? "register" : "unregister", error.localizedDescription)
            return error.localizedDescription
        }
        // n7-skeptic N10: registered, but macOS waits for the user's OK: System Settings opens there, and the
        // answer is the state (loginItemStatus 'requiresApproval'), which Settings explains, not an error
        if on && service.status == .requiresApproval { SMAppService.openSystemSettingsLoginItems() }
        return nil
    }

    // MARK: the login launch

    /// true / false once the launch's open event was seen; nil before (or when the launch had none).
    private(set) static var launchedAtLogin: Bool?
    /// RigAppDelegate's applicationDidFinishLaunching has run: the launch kind is as known as it will be.
    static var launchDone = false

    /// Read the current Apple event (call from applicationWillFinishLaunching / applicationDidFinishLaunching, while
    /// the open-application event is the current one). The constants are converted with truncatingIfNeeded so the
    /// code compiles whether the SDK imports them as Int or as the four-char UInt32 types.
    static func noteLaunchEvent() {
        guard launchedAtLogin == nil, let ev = NSAppleEventManager.shared().currentAppleEvent else { return }
        let open = ev.eventID == AEEventID(truncatingIfNeeded: kAEOpenApplication)
        let prop = ev.paramDescriptor(forKeyword: AEKeyword(truncatingIfNeeded: keyAEPropData))
        let login = prop?.enumCodeValue == OSType(truncatingIfNeeded: keyAELaunchedAsLogInItem)
        launchedAtLogin = open && login
    }

    /// `--hidden` on the command line (1.x main.js launchedHidden).
    static var hiddenFlag: Bool { CommandLine.arguments.contains("--hidden") }

    /// Start with the window hidden (when menu-bar mode is on).
    static var startsHidden: Bool { launchedAtLogin == true || hiddenFlag }
}
#endif
