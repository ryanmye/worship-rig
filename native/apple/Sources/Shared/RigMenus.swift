// The menu bar (lane N5, NATIVE-GAPS §1c): 1.x's App / Rig / View / Help menus (main.js buildMenu) as SwiftUI
// Commands. UNBUILT on Linux (compiled only by CI mac-check). test/unit/native-shell/app.test.mjs reads the table below
// as text (one `RigMenuItem(...)` per line): every `page` id is one controller.js onMenu() handles (or main.js's
// openSettings), with 1.x's shortcut; every `shell` id has a case in `perform`.
//
//   page   host.library.emitMenu(id) → __rigShell.menu(id) → controller.onMenu, exactly as Electron's sendMenu(id)
//   shell  done here, as main.js did itself (folders, docs, the backup confirm, Reload Window)
//
// Shortcuts: on the Mac the menu binds ⌘. ⌘⇧F ⌘E ⌘R ⌘, and RigHost.shellConfig says menuOwnsShortcuts, so the page's
// keydown handler leaves them alone (controller.js) and a press acts once. ⌘→ / ⌘← stay the page's (text fields keep
// their arrows, REVIEW 1.17): the titles show them, nothing is bound (1.x registerAccelerator:false). On the iPad the
// page keeps its keys (menuOwnsShortcuts false), so those four are listed without a shortcut (the ⌘-hold HUD and the
// iPadOS menu bar list the commands); the Mac-only items (Finder folders, Reload, Help docs) are not there.
import SwiftUI

struct RigMenuItem {
    enum Kind {
        case page
        case shell
    }

    let id: String
    let title: String
    let key: Character?
    let mods: EventModifiers
    let kind: Kind
    var macOnly: Bool = false
}

enum RigMenus {
    /// App menu (Worship Rig): replaces SwiftUI's empty `.appSettings` group.
    static let app: [RigMenuItem] = [
        RigMenuItem(id: "openSettings", title: "Settings…", key: ",", mods: [.command], kind: .page),
    ]

    /// File menu, after Import / Export (kept from lane E5).
    static let file: [RigMenuItem] = [
        RigMenuItem(id: "importLibraryBackup", title: "Import Library Backup…", key: "i", mods: [.command, .shift],
                    kind: .shell),
    ]

    /// The Rig menu, in 1.x's order and sections (main.js:557-582). Show Worship Rig / Open menu-bar panel come with
    /// menu-bar mode (lane N7).
    static let rig: [[RigMenuItem]] = [
        [
            RigMenuItem(id: "panic", title: "Panic (All Notes Off)", key: ".", mods: [.command], kind: .page),
            RigMenuItem(id: "fadeOutAll", title: "Fade Out All", key: "f", mods: [.command, .shift], kind: .page),
        ],
        [
            RigMenuItem(id: "nextSong", title: "Next Song   ⌘→", key: nil, mods: [], kind: .page),
            RigMenuItem(id: "prevSong", title: "Previous Song   ⌘←", key: nil, mods: [], kind: .page),
        ],
        [
            RigMenuItem(id: "toggleView", title: "Perform / Edit", key: "e", mods: [.command], kind: .page),
            RigMenuItem(id: "record", title: "Record", key: "r", mods: [.command], kind: .page),
        ],
        [
            RigMenuItem(id: "restartAudio", title: "Restart Audio", key: nil, mods: [], kind: .page),
        ],
        [
            RigMenuItem(id: "openUserSamplesFolder", title: "Open My Samples Folder", key: nil, mods: [],
                        kind: .shell, macOnly: true),
            RigMenuItem(id: "rescanUserSamples", title: "Rescan My Samples", key: nil, mods: [], kind: .page),
        ],
        [
            RigMenuItem(id: "importLatestBackup", title: "Import Latest Backup…", key: nil, mods: [],
                        kind: .shell, macOnly: true),
        ],
    ]

    /// View menu, after the toolbar group (Enter Full Screen is AppKit's own item there). 1.x's Toggle DevTools: the
    /// hidden default `defaults write com.ryanmye.worshiprig.native RigInspectable -bool true` (RigHost) makes the page
    /// inspectable from Safari › Develop; WebKit has no public call to open the inspector from a menu.
    static let view: [RigMenuItem] = [
        RigMenuItem(id: "reloadWindow", title: "Reload Window", key: nil, mods: [], kind: .shell, macOnly: true),
    ]

    /// Help menu: replaces SwiftUI's "Worship Rig Help" (there is no help book).
    static let help: [RigMenuItem] = [
        RigMenuItem(id: "openReadme", title: "Open README", key: nil, mods: [], kind: .shell, macOnly: true),
        RigMenuItem(id: "openGarageBandGuide", title: "Importing GarageBand Sounds", key: nil, mods: [],
                    kind: .shell, macOnly: true),
        RigMenuItem(id: "openRecordingsFolder", title: "Open Recordings Folder", key: nil, mods: [],
                    kind: .shell, macOnly: true),
        RigMenuItem(id: "openBackupsFolder", title: "Open Backups Folder", key: nil, mods: [],
                    kind: .shell, macOnly: true),
    ]

    static var all: [RigMenuItem] { app + file + rig.flatMap { $0 } + view + help }

    /// The keys the page handles itself unless the shell's menu owns them (controller.js onKeyDown).
    static let pageHandledIds: Set<String> = ["panic", "fadeOutAll", "toggleView", "record"]

    static func item(_ id: String) -> RigMenuItem? { all.first { $0.id == id } }

    static func shown(_ item: RigMenuItem) -> Bool {
        #if os(macOS)
        return true
        #else
        return !item.macOnly
        #endif
    }

    /// The key equivalent to bind, if any (see the file header for the iPad rule).
    static func shortcut(_ item: RigMenuItem) -> KeyEquivalent? {
        guard let k = item.key else { return nil }
        #if os(iOS)
        if pageHandledIds.contains(item.id) { return nil }
        #endif
        return KeyEquivalent(k)
    }

    /// What a menu item does (main thread). The self-test calls this too.
    static func perform(_ id: String, host: RigHost) {
        guard let entry = Self.item(id) else { return NSLog("rig menu: unknown item %@", id) }
        if entry.kind == .page { return host.library.emitMenu(id) }
        switch id {
        case "importLibraryBackup":
            host.library.pickBackup()
        case "importLatestBackup":
            host.library.confirmLatestBackup()
        case "openUserSamplesFolder":
            call(host.samples, "openUserSamplesFolder", [:])
        case "reloadWindow":
            host.app.reloadWindow()
        case "openReadme":
            call(host.samples, "openDoc", ["name": "readme"])
        case "openGarageBandGuide":
            call(host.samples, "openDoc", ["name": "garageband-import"])
        case "openRecordingsFolder":
            call(host.samples, "openFolder", ["kind": "recordings"])
        case "openBackupsFolder":
            call(host.samples, "openFolder", ["kind": "backups"])
        default:
            NSLog("rig menu: no action for %@", id)
        }
    }

    /// A window.rig method run from the menu (the same code the page's call reaches); failures go to the log.
    private static func call(_ feature: RigShellFeature, _ m: String, _ body: [String: Any]) {
        feature.handle(m, body) { r, err in
            if let err {
                NSLog("rig menu: %@ failed: %@", m, err)
            } else if let d = r as? [String: Any], let e = d["error"] {
                NSLog("rig menu: %@: %@", m, "\(e)")
            }
        }
    }
}

/// The menu bar from the tables above (WorshipRigApp `.commands`).
struct RigCommands: Commands {
    let host: RigHost

    var body: some Commands {
        #if os(macOS)
        CommandGroup(replacing: .newItem) {} // one window: it holds the one WKWebView
        // SwiftUI's Find submenu ("Use Selection for Find" ⌘E) would take Perform / Edit's key, and nothing in the
        // WKWebView answers it (no find bar): the group goes, Cut / Copy / Paste / Undo (.pasteboard, .undoRedo) stay
        CommandGroup(replacing: .textEditing) {}
        #endif
        CommandGroup(replacing: .appSettings) { items(RigMenus.app) }
        CommandGroup(after: .importExport) { items(RigMenus.file) }
        CommandMenu("Rig") { sections(RigMenus.rig) }
        #if os(macOS)
        CommandGroup(after: .toolbar) { items(RigMenus.view) }
        CommandGroup(replacing: .help) { items(RigMenus.help) }
        #endif
    }

    @ViewBuilder
    private func items(_ list: [RigMenuItem]) -> some View {
        ForEach(list.filter { RigMenus.shown($0) }, id: \.id) { item in
            button(item)
        }
    }

    @ViewBuilder
    private func sections(_ list: [[RigMenuItem]]) -> some View {
        let shown = list.map { $0.filter { RigMenus.shown($0) } }.filter { !$0.isEmpty }
        ForEach(Array(shown.enumerated()), id: \.offset) { index, section in
            if index > 0 { Divider() }
            items(section)
        }
    }

    @ViewBuilder
    private func button(_ item: RigMenuItem) -> some View {
        if let k = RigMenus.shortcut(item) {
            Button(item.title) { RigMenus.perform(item.id, host: host) }
                .keyboardShortcut(k, modifiers: item.mods)
        } else {
            Button(item.title) { RigMenus.perform(item.id, host: host) }
        }
    }
}
