// App entry, shared by the macOS and iPadOS targets. UNBUILT on Linux (no Swift toolchain here).
import SwiftUI

/// Entry point: `--self-test` / RIG_SELFTEST=1 runs the UI-less check of RigSelfTest.swift (macOS only, E4) instead
/// of the SwiftUI app; everything else starts the app as before.
@main
@MainActor // App.main() is main-actor isolated in current SDKs; the entry point runs on the main thread anyway
enum RigEntry {
    static func main() {
        #if os(macOS)
        if RigSelfTest.requested { RigSelfTest.run() }
        #endif
        WorshipRigApp.main()
    }
}

struct WorshipRigApp: App {
    @StateObject private var host = RigHost()
    #if os(macOS)
    /// Lane N5: quit (recording question, last backup), quit after the last window, reopen (RigAppDelegate.swift).
    @NSApplicationDelegateAdaptor(RigAppDelegate.self) private var appDelegate
    #endif

    var body: some Scene {
        // id "main": RigAppDelegate opens it again after a Cancel left the app without a window (openWindow)
        WindowGroup(id: "main") {
            #if os(macOS)
            RigMainView(host: host, delegate: appDelegate)
            #else
            RigMainView(host: host)
            #endif
        }
        #if os(macOS)
        .windowResizability(.contentMinSize)
        #endif
        .commands {
            // lane N5: 1.x's menu bar (RigMenus.swift): App Settings…, File › Import Library Backup…, Rig, View, Help
            RigCommands(host: host)
        }
    }
}

/// The main window's content: the one WKWebView, plus (macOS) the delegate's way back to this window.
struct RigMainView: View {
    let host: RigHost
    #if os(macOS)
    let delegate: RigAppDelegate
    @Environment(\.openWindow) private var openWindow
    #endif

    var body: some View {
        RigWebView(host: host)
            #if os(macOS)
            .frame(minWidth: 1024, minHeight: 700)
            .onAppear { delegate.attach(host, openMain: { openWindow(id: "main") }) }
            #endif
            // a library .json from AirDrop / Files / Finder (CFBundleDocumentTypes in project.yml)
            .onOpenURL { host.library.handleOpen($0) }
    }
}
