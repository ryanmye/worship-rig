// Menu-bar mode (lane N7; docs/menubar-mode.md contract v1 and "Native side: as built"; NATIVE-GAPS §1c / §1d).
// macOS only. UNBUILT on Linux (compiled only by CI mac-check). Page side: app/js/native-shell/90-menubar.js (main
// page) and app/js/native-mini/00-mini.js (the popover's own document-start script); the relay's rules are
// app/js/shared/bus-relay.js (test/unit/native-shell/menubar.test.mjs).
//
//   main page rig.setMenuBarMode(on) ──▶ apply(on): status item, Dock icon, hide-on-close, window events, the
//                                         `menubar` power reason; kept in UserDefaults (1.x rig-shell.json) so the
//                                         status item is there before the page boots and a login launch can start
//                                         hidden
//   main page rig.busPublish ──▶ RigBus (the one hub) ──onLocalState──▶ status menu rebuild + popover push
//   popover miniCommand / status menu item ──▶ RigBus.localCommand ──▶ main page __rigShell.bus (openMain: here)
//
// Hidden-page throttling (finding 9; CI mac-check: a hidden page's 100 ms timer got 6 of its 20 ticks in 2 s). In
// menu-bar mode the main page is hidden most of the time, so nothing here waits on one of its timers:
//   - commands reach it by evaluateJavaScript (RigBus.deliver), which runs at once in a throttled page;
//   - its state comes back by the page's own busPublish (a message, not a timer) for the leading edge, and the
//     trailing edge that bus.js holds back for its 250 ms throttle is pulled by the shell's pump
//     (__rigShell.busPump → controller.publishState({immediate}) → bus.flush): 50 ms and 300 ms after every local
//     command, and every 250 ms while the popover or the status menu is open, on this process's run loop;
//   - RigPower's `menubar` reason (.latencyCritical on the app's activity) is held only while the popover or the
//     status menu is open, or a command's pumps are still due (n7-skeptic N8): those are the moments this process's
//     own timers carry the state; the rest of the time nothing here runs on a timer, and the page's hidden-state
//     throttling is WebKit's, which no activity of this process reaches (CI: 6 of 20 ticks under the self-test's own
//     .latencyCritical activity).
// The self-test step `menubar-hidden` measures exactly this with the main window ordered out.
//
// The window. SwiftUI owns the main window and its delegate, so "close hides" is done the SwiftUI way: the window
// closes (willClose → RigApp: hidden), applicationShouldTerminateAfterLastWindowClosed says no while the mode is on
// (RigAppDelegate.keepsRunningWithoutWindow), the page and its web view live on in RigHost (audio is native), and
// Open Worship Rig / a Dock click / a second launch open a new window that takes the same web view (N5's openWindow
// path). The Dock icon goes while the window is closed (NSApp activation policy .accessory) and comes back with it.
// Closing still writes a library backup (1.x hideMainToMenuBar, M5), from RigApp's willClose hook (onClose), not from
// a visibility change: a window already counted hidden when it closes still gets it (n7-skeptic N3). Quit from the
// status menu is NSApp.terminate: N5's quit path (recording question, last backup); its Cancel leaves a window that
// was closed to the menu bar closed (N4).
//
// The popover: an NSPopover (320×440, transient: an outside click closes it, as 1.x's hide on blur) under the status
// item, holding a SECOND WKWebView on rig://app/mini.html with the main view's website data store (localStorage:
// the theme mirror) and scheme handler, inactiveSchedulingPolicy .throttle (n7-skeptic N7: 1.x let the hidden
// popover throttle; a shown one is never inactive), and a user content controller of its own: the native-mini
// script and a `rigShell` router that answers only the popover's six methods, only to rig://app (N9). It has no
// `rig` handler, so it cannot reach the core. Created on first use, then kept (hidden) until the mode goes off; one
// opened with the mode off (Rig › Open menu-bar panel) is dropped when it closes (N6). The status menu is rebuilt
// only while the mode is on and never while it is open (N5: a change waits for menuDidClose).
// popoverShown / popoverHidden go to the main page as menu ids (status only, lowres2-critic R2), never as
// windowShown / rig:window-visible.
//
// Tray hidden (L-30): a full menu bar gives the item no slot; macOS parks it off the bar. trayIsHidden(frame,
// screens) is 1.x tray-visibility.js's rule in AppKit coordinates (none or empty, parked at the main screen's top
// left, below or left of its screen; n7-skeptic S2: an auto-hidden or full-screen menu bar, with the item above the
// screen's top, is not hidden), or the item not visible; checked 0.5 s and 3 s after creation, on screen changes, on
// app activation and on every state change, and sent as trayHidden / trayShown only when a change holds for 1 s.
// While hidden, the popover opens at the top right of the screen under the pointer (an invisible 1 pt anchor
// window), and the Rig menu's Show Worship Rig / Open menu-bar panel stay the way back.
// Main thread only.
#if os(macOS)
import AppKit
import WebKit

final class RigMenuBar: NSObject, RigShellFeature, NSPopoverDelegate, NSMenuDelegate {
    let methods: [String] = ["setMenuBarMode", "getMenuBarState", "setLoginItem", "getLoginItem"]
    /// What the popover's own router answers (RigMiniRouter); app/js/native-mini/00-mini.js calls exactly these.
    static let popoverMethods: [String] = ["miniCommand", "miniLastState", "miniPlugins", "miniPlugin",
                                           "getMenuBarState", "miniClose"]
    weak var host: RigHost?

    /// UserDefaults key of the mode (1.x rig-shell.json `menuBarMode`). The page's setMenuBarMode is the truth.
    static let modeKey = "rig.menuBarMode.v1"
    static let popoverSize = NSSize(width: 320, height: 440)
    static let miniPath = "/mini.html"
    static let miniDir = "js/native-mini"
    /// The status menu lists at most this many modes (main.js TRAY_MODES_MAX; the popover shows ≤ 6).
    static let menuModesMax = 12
    /// The pump while the popover or the status menu is open (bus.js throttles to 250 ms anyway).
    static let pumpEvery: TimeInterval = 0.25
    /// The pumps after a local command: the controller's own publish, then what its async work changed.
    static let pumpAfterCommand: [TimeInterval] = [0.05, 0.3]

    /// false in the self-test: never reads or writes Ryan's setting.
    var persist = true
    /// false in the self-test: no status item, no Dock or window changes, no login item writes.
    var managesApp = true
    /// SwiftUI's openWindow(id: "main"), handed over by RigAppDelegate.attach.
    var openWindow: (() -> Void)?

    private(set) var on = false
    private var statusItem: NSStatusItem?
    /// The status item's menu, rebuilt from the bus state (also without a status item: the self-test reads it).
    let menu = NSMenu(title: "Worship Rig")
    private var menuKey = ""
    private var menuOpen = false
    private var lastState: [String: Any]?
    private var popover: NSPopover?
    private(set) var miniView: WKWebView?
    private var miniRouter: RigMiniRouter?
    private var miniNav: RigMiniNavigation?
    /// The popover is on screen (or, in the self-test, its stand-in window): pushes go only then.
    private(set) var miniShown = false
    private var miniSentSeq = 0
    private var popoverClosedAt = Date.distantPast
    private var anchor: NSWindow?
    private var pumpTimer: Timer?
    private var lastWindowEvent: String?
    private var trayHiddenSent = false
    private var trayCheck: DispatchWorkItem?
    private var trayTimers: [DispatchWorkItem] = []
    private var holdsPower = false
    /// Pumps scheduled after local commands and not yet run (they hold the `menubar` power reason, N8).
    private var pumpsDue = 0
    /// A state change arrived while the status menu was open: rebuilt when it closes (n7-skeptic N5).
    private var menuDirty = false
    /// Self-test only: false stops the pump, the negative control of `menubar-hidden`: pump() posts nothing and the
    /// popover's 250 ms timer is stopped (N7 CI follow-up: the control needs a page that nothing here flushes).
    var pumpEnabled = true {
        didSet { if pumpEnabled != oldValue { updatePumpTimer() } }
    }
    private var dockRegular: Bool?
    private var windowAttached = false
    private var startHiddenDone = false
    /// The page called setMenuBarMode (the launch restore must not overrule it).
    private var pageSpoke = false
    private var tokens: [NSObjectProtocol] = []
    /// Self-test: every popover page load that finished (URL), and the pushes sent.
    var onMiniFinished: ((URL?) -> Void)?
    private(set) var pushes = 0

    deinit {
        tokens.forEach { NotificationCenter.default.removeObserver($0) }
        pumpTimer?.invalidate()
    }

    /// RigHost.init, after every feature has its host: join the hub, watch the window, restore the mode.
    func start() {
        guard let host else { return }
        menu.autoenablesItems = false
        menu.delegate = self
        host.bus.onLocalState = { [weak self] json, seq in self?.busState(json, seq) }
        host.bus.onOpenMain = { [weak self] in self?.showMain() }
        host.bus.afterLocalCommand = { [weak self] in self?.pumpSoon() }
        host.app.onVisibility = { [weak self] v in self?.visibilityChanged(v) }
        host.app.onClose = { [weak self] in self?.mainWindowClosing() }
        RigAppDelegate.keepsRunningWithoutWindow = { [weak self] in self?.on ?? false }
        let nc = NotificationCenter.default
        for n in [NSApplication.didChangeScreenParametersNotification, NSApplication.didBecomeActiveNotification] {
            tokens.append(nc.addObserver(forName: n, object: nil, queue: .main) { [weak self] _ in self?.checkTray() })
        }
        // the status item before the page boots (1.x: rig-shell.json); the page's setMenuBarMode confirms it. On the
        // next turn: RigHost may be created while NSApplication is still launching (SwiftUI's @StateObject) [U]
        if persist, UserDefaults.standard.bool(forKey: Self.modeKey) {
            DispatchQueue.main.async { [weak self] in
                guard let self, !self.pageSpoke else { return } // the page's own call wins
                self.apply(true)
            }
        }
    }

    // MARK: JS -> Swift (main page)

    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        switch m {
        case "setMenuBarMode":
            guard let v = body["on"] as? Bool else { return reply(["error": "expected a boolean"], nil) }
            pageSpoke = true
            apply(v)
            reply(snapshot(), nil)
        case "getMenuBarState":
            reply(snapshot(), nil)
        case "setLoginItem":
            guard let v = body["on"] as? Bool else { return reply(["error": "expected a boolean"], nil) }
            guard managesApp else { return reply(["error": "not in the self-test"], nil) }
            if let err = RigLoginItem.set(v) {
                notifyState()
                return reply(["error": err], nil)
            }
            notifyState()
            reply(snapshot(), nil)
        case "getLoginItem":
            reply(["openAtLogin": RigLoginItem.isOn, "status": RigLoginItem.statusName()], nil)
        default:
            reply(["error": "unknown method \(m)"], nil)
        }
    }

    /// 1.x applyMenuBarMode: the one switch (the page calls it at start and on every change).
    func apply(_ next: Bool) {
        if next != on, persist { UserDefaults.standard.set(next, forKey: Self.modeKey) }
        on = next
        if next {
            ensureStatusItem()
            rebuildMenu(force: true)
            updateDock()
            sendWindowEvent(windowShownNow() ? "windowShown" : "windowHidden", force: true) // the page listens now
            applyStartHidden()
        } else {
            removeStatusItem()
            dropPopover()
            menuDirty = false
            // never leave a closed window without a way back (1.x)
            if managesApp, windowAttached, host?.app.mainWindowClosed() == true { showMain() } else { updateDock() }
            sendWindowEvent("windowFollowDocument", force: true)
        }
        host?.app.resendVisible()
        updatePower()
        notifyState()
    }

    /// RigPower `menubar` (n7-skeptic N8): only while this process's clock carries the state, i.e. the popover or the
    /// status menu is open or a command's pumps are due. Not for the mode's whole life: then nothing here is on a
    /// timer, and a hidden page's throttling is WebKit's (no activity of ours reaches the WebContent process).
    private func updatePower() {
        let v = miniShown || menuOpen || pumpsDue > 0
        guard v != holdsPower else { return }
        holdsPower = v
        if v { RigPower.shared.take(.menubar) } else { RigPower.shared.release(.menubar) }
    }

    /// 1.x menuBarStateSnapshot, plus the SMAppService status.
    func snapshot() -> [String: Any] {
        var bounds: Any = NSNull()
        if let f = statusItem?.button?.window?.frame {
            bounds = ["x": Double(f.origin.x), "y": Double(f.origin.y), "width": Double(f.size.width),
                      "height": Double(f.size.height)]
        }
        return [
            "on": on, "menuBarMode": on, "popoverOpen": miniShown, "loginItem": RigLoginItem.isOn,
            "loginItemStatus": RigLoginItem.statusName(), "windowVisible": windowShownNow(),
            "windowDestroyed": host?.app.mainWindowClosed() ?? true, "tray": statusItem != nil,
            "trayBounds": bounds, "trayHidden": trayHiddenSent,
        ]
    }

    /// onMenuBarState on both pages (1.x notifyMenuBarState), and a tray check.
    private func notifyState() {
        checkTray()
        guard let d = try? JSONSerialization.data(withJSONObject: snapshot()) else { return }
        let js = "window.__rigShell && window.__rigShell.menuBarState && window.__rigShell.menuBarState("
            + RigBus.jsString(String(decoding: d, as: UTF8.self)) + ")"
        host?.webView.evaluateJavaScript(js, completionHandler: nil)
        miniView?.evaluateJavaScript(js, completionHandler: nil)
    }

    // MARK: the main window

    private func windowShownNow() -> Bool { host?.app.currentVisible() ?? false }

    /// 1.x sendWindowEvent: windowShown / windowHidden while the mode is on (deduped), windowFollowDocument when it
    /// goes off. rig:window-visible itself is RigApp's, in every mode.
    private func sendWindowEvent(_ id: String, force: Bool) {
        if !force && (id == lastWindowEvent || (!on && id != "windowFollowDocument")) { return }
        lastWindowEvent = id
        host?.library.emitMenu(id)
    }

    /// RigApp.onVisibility: every change of the main window's visibility.
    private func visibilityChanged(_ v: Bool) {
        sendWindowEvent(v ? "windowShown" : "windowHidden", force: false)
        guard on else { return }
        updateDock()
        notifyState()
    }

    /// RigApp's willClose for the main window (n7-skeptic N3: whatever its visibility was before).
    private func mainWindowClosing() {
        guard on, managesApp else { return }
        backupOnClose()
        updateDock()
    }

    /// 1.x hideMainToMenuBar: closing in menu-bar mode still writes the library backup a real close would (M5).
    private func backupOnClose() {
        host?.app.queryPage { st in
            guard let lib = st?.library else { return }
            RigBackups.io.async { _ = RigBackups.write(lib, kind: "library") }
        }
    }

    /// The Dock icon: hidden only while the mode is on and the window is closed (1.x setDock(false) on hide only;
    /// a minimised window keeps its Dock tile). Only on a change, and not before SwiftUI's first window exists.
    private func updateDock() {
        guard managesApp, windowAttached, let host else { return }
        setDock(regular: !on || !host.app.mainWindowClosed())
    }

    private func setDock(regular: Bool) {
        guard managesApp, regular != dockRegular else { return }
        dockRegular = regular
        _ = NSApp.setActivationPolicy(regular ? .regular : .accessory)
    }

    /// Show and focus the main window: Open Worship Rig, openMain, a Dock click, a second launch, Rig › Show Worship
    /// Rig (1.x showMain). A closed one is opened afresh (it takes the same web view).
    func showMain() {
        closePopover()
        guard managesApp, let host else { return }
        setDock(regular: true)
        NSApp.unhide(nil)
        NSApp.activate()
        if !host.app.mainWindowIsGone(), let w = host.webView.window {
            if w.isMiniaturized { w.deminiaturize(nil) }
            w.makeKeyAndOrderFront(nil)
        } else if let open = openWindow {
            open()
        }
        sendWindowEvent("windowShown", force: false)
        notifyState()
    }

    /// RigAppDelegate.attach: SwiftUI's window exists (again).
    func windowAppeared() {
        windowAttached = true
        applyStartHidden()
        updateDock()
    }

    /// RigAppDelegate.applicationDidFinishLaunching (RigLoginItem knows the launch kind by then).
    func launchFinished() {
        applyStartHidden()
    }

    /// Login launch / `--hidden` with the mode on: close the first window once (1.x openAsHidden). Decided once per
    /// launch, as soon as both the window and the launch kind are known: switching the mode on later never hides.
    private func applyStartHidden() {
        guard !startHiddenDone, windowAttached, RigLoginItem.launchDone else { return }
        startHiddenDone = true
        // the stored mode too: the launch restore (start) runs a turn later and may not have applied yet
        let modeOn = on || (persist && UserDefaults.standard.bool(forKey: Self.modeKey))
        guard managesApp, modeOn, RigLoginItem.startsHidden else { return }
        NSLog("rig menu bar: login launch, starting hidden")
        DispatchQueue.main.async { [weak self] in
            self?.host?.webView.window?.close()
            self?.updateDock()
        }
    }

    // MARK: the bus (RigBus.onLocalState)

    private func busState(_ json: String, _ seq: Int) {
        if let d = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] { lastState = d }
        pushToMini()
        guard on else { return } // 1.x refreshTrayMenu: no menu without the mode (apply(true) builds it)
        if menuOpen { menuDirty = true } else { rebuildMenu(force: false) } // never while it tracks (N5)
    }

    /// bus-relay.js toMini: the newest state, once, to a popover on screen.
    private func pushToMini() {
        guard miniShown, let wv = miniView, let bus = host?.bus, let json = bus.lastState, miniSentSeq < bus.seq else {
            return
        }
        miniSentSeq = bus.seq
        pushes += 1
        wv.evaluateJavaScript("window.__rigShell && window.__rigShell.miniState && window.__rigShell.miniState("
            + "\(RigBus.jsString(json)), \(bus.seq))", completionHandler: nil)
    }

    /// PLUGCARD (D81): the plugin cards (RigPluginPanels), to a popover on screen.
    func pushCards(_ json: String) {
        guard miniShown, let wv = miniView else { return }
        wv.evaluateJavaScript("window.__rigShell && window.__rigShell.miniPlugins && window.__rigShell.miniPlugins("
            + "\(RigBus.jsString(json)))", completionHandler: nil)
    }

    /// One pump: the main page publishes now whatever bus.js still holds back (90-menubar.js busPump).
    func pump() {
        guard pumpEnabled else { return }
        host?.webView.evaluateJavaScript(
            "window.__rigShell && window.__rigShell.busPump && window.__rigShell.busPump()", completionHandler: nil)
    }

    private func pumpSoon() {
        for d in Self.pumpAfterCommand {
            pumpsDue += 1
            DispatchQueue.main.asyncAfter(deadline: .now() + d) { [weak self] in
                guard let self else { return }
                self.pump()
                self.pumpsDue -= 1
                self.updatePower()
            }
        }
        updatePower()
    }

    /// The 250 ms pump runs while the popover is open, in .common mode. Not for the status menu: it is not rebuilt
    /// while open (N5); a click on it pumps through pumpSoon.
    private func updatePumpTimer() {
        let want: Bool = miniShown && pumpEnabled
        if want && pumpTimer == nil {
            pump()
            let t = Timer(timeInterval: Self.pumpEvery, repeats: true) { [weak self] _ in self?.pump() }
            t.tolerance = 0.02
            RunLoop.main.add(t, forMode: .common)
            pumpTimer = t
        } else if !want, let t = pumpTimer {
            t.invalidate()
            pumpTimer = nil
        }
    }

    /// A command from the status menu (the popover's come through RigMiniRouter): the relay, as 1.x trayCommand.
    func sendCommand(_ cmd: [String: Any]) {
        var m = cmd
        m["v"] = 1
        guard let d = try? JSONSerialization.data(withJSONObject: m), let bus = host?.bus else { return }
        if let err = bus.localCommand(String(decoding: d, as: UTF8.self)) {
            NSLog("rig menu bar: command %@ refused: %@", "\(cmd["type"] ?? "?")", err)
        }
    }

    // MARK: the status item and its menu

    private func ensureStatusItem() {
        guard managesApp, statusItem == nil else { return }
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        item.autosaveName = "WorshipRigMenuBar" // macOS keeps a ⌘-dragged position for it
        if let b = item.button {
            if let img = Self.trayImage() {
                b.image = img
            } else {
                b.title = "♪"
            }
            b.toolTip = "Worship Rig"
            b.setAccessibilityLabel("Worship Rig")
            b.target = self
            b.action = #selector(statusClicked(_:))
            b.sendAction(on: [.leftMouseUp, .rightMouseUp])
        }
        statusItem = item
        rebuildMenu(force: true)
        scheduleTrayChecks()
    }

    private func removeStatusItem() {
        trayTimers.forEach { $0.cancel() }
        trayTimers = []
        trayCheck?.cancel()
        trayCheck = nil
        if let item = statusItem { NSStatusBar.system.removeStatusItem(item) }
        statusItem = nil
        if trayHiddenSent {
            trayHiddenSent = false
            host?.library.emitMenu("trayShown") // nothing is hidden now
        }
    }

    /// build/trayTemplate{,@2x}.png (1.x's icon, bundled by project.yml; the `Template` suffix makes it follow the
    /// menu bar's appearance), else the SF Symbol, else nil (the button shows a title).
    static func trayImage() -> NSImage? {
        if let img = NSImage(named: "trayTemplate") {
            img.isTemplate = true
            return img
        }
        if let img = NSImage(systemSymbolName: "pianokeys", accessibilityDescription: "Worship Rig") {
            img.isTemplate = true
            return img
        }
        return nil
    }

    /// Left click: the popover. Right click, or a click with ⌃ or ⌘: the menu (1.x tray 'click' / 'right-click').
    @objc private func statusClicked(_ sender: Any?) {
        let ev = NSApp.currentEvent
        let flags = ev?.modifierFlags ?? []
        if ev?.type == .rightMouseUp || flags.contains(.control) || flags.contains(.command) {
            popUpMenu()
        } else {
            togglePopover()
        }
    }

    private func popUpMenu() {
        guard let item = statusItem else { return }
        closePopover()
        rebuildMenu(force: false)
        item.menu = menu
        item.button?.performClick(nil) // tracks the menu until it closes
        item.menu = nil
    }

    /// One line of a name for the menu (main.js oneLine: a run of C0 controls or DEL becomes one space, trimmed, at
    /// most `max`). By grapheme cluster (n7-skeptic N2): an emoji family or a combining mark is never cut or split, and
    /// only C0 / DEL count (CharacterSet.controlCharacters would also take ZWJ and the soft hyphen, Cf).
    static func oneLine(_ s: Any?, max: Int = 80) -> String {
        let text = (s as? String) ?? ""
        var out = ""
        var inRun = false
        for ch in text {
            let control: Bool = ch.unicodeScalars.allSatisfy { $0.value < 0x20 || $0.value == 0x7f }
            if control {
                if !inRun { out.append(" ") }
                inRun = true
            } else {
                out.append(ch)
                inRun = false
            }
        }
        let trimmed: String = out.trimmingCharacters(in: .whitespaces)
        return String(trimmed.prefix(max))
    }

    /// main.js modeLabel: "Name  (D)".
    static func modeLabel(_ m: [String: Any]) -> String {
        let name = oneLine(m["name"])
        let key = oneLine(m["key"], max: 8)
        let n = name.isEmpty ? "Untitled" : name
        return key.isEmpty ? n : "\(n)  (\(key))"
    }

    /// main.js trayMenuTemplate without 1.x's memory line (Ryan 2026-11-29: dropped from the native menu), rebuilt
    /// only when what it shows changed (the state comes up to 4×/s).
    func rebuildMenu(force: Bool) {
        let s = lastState
        let cur = s?["current"] as? [String: Any]
        let modes = Array(((s?["modes"] as? [[String: Any]]) ?? []).prefix(Self.menuModesMax))
        let brief: ([String: Any]?) -> String = { m in
            guard let m else { return "-" }
            return "\(m["id"] ?? "")|\(m["name"] ?? "")|\(m["key"] ?? "")"
        }
        let low = (s?["lowResource"] as? Bool) == true
        // n7-skeptic N1 / compile risk 1: built in steps, no operator chain over a closure
        var parts: [String] = [s == nil ? "none" : brief(cur)]
        for m in modes { parts.append(brief(m)) }
        parts.append(low ? "low" : "full")
        let key: String = parts.joined(separator: "\n")
        if !force && key == menuKey { return }
        menuKey = key
        let ready = s != nil
        menu.removeAllItems()
        var now = "Worship Rig is starting…"
        if ready { now = cur.map { "Now: " + Self.modeLabel($0) } ?? "No song selected" }
        menu.addItem(info(now))
        menu.addItem(.separator())
        let curId = cur?["id"] as? String
        for m in modes {
            guard let id = m["id"] as? String else { continue }
            let it = item(Self.modeLabel(m), ["type": "selectMode", "id": id])
            it.state = id == curId ? .on : .off
            menu.addItem(it)
        }
        if !modes.isEmpty { menu.addItem(.separator()) }
        menu.addItem(item("Previous", ["type": "prevMode"], enabled: ready))
        menu.addItem(item("Next", ["type": "nextMode"], enabled: ready))
        menu.addItem(item("Panic (all notes off)", ["type": "panic"], enabled: ready))
        menu.addItem(.separator())
        let lowItem = item("Low-resource mode", ["type": "lowResource", "on": !low], enabled: ready)
        lowItem.state = low ? .on : .off
        menu.addItem(lowItem)
        menu.addItem(.separator())
        let open = NSMenuItem(title: "Open Worship Rig", action: #selector(openFromMenu(_:)), keyEquivalent: "")
        open.target = self
        menu.addItem(open)
        let quit = NSMenuItem(title: "Quit Worship Rig", action: #selector(quitFromMenu(_:)), keyEquivalent: "")
        quit.target = self
        menu.addItem(quit)
        statusItem?.button?.toolTip = cur.map { "Worship Rig: \(Self.modeLabel($0))" } ?? "Worship Rig"
    }

    private func info(_ title: String) -> NSMenuItem {
        let it = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        it.isEnabled = false
        return it
    }

    private func item(_ title: String, _ cmd: [String: Any], enabled: Bool = true) -> NSMenuItem {
        let it = NSMenuItem(title: title, action: #selector(menuCommand(_:)), keyEquivalent: "")
        it.target = self
        it.representedObject = cmd
        it.isEnabled = enabled
        return it
    }

    @objc private func menuCommand(_ sender: NSMenuItem) {
        guard let cmd = sender.representedObject as? [String: Any] else { return }
        sendCommand(cmd)
    }

    @objc private func openFromMenu(_ sender: Any?) { showMain() }

    /// N5's quit path: applicationShouldTerminate → RigApp.prepareQuit (recording question, last backup).
    @objc private func quitFromMenu(_ sender: Any?) { NSApp.terminate(nil) }

    func menuWillOpen(_ menu: NSMenu) {
        menuOpen = true
        updatePower()
    }

    func menuDidClose(_ menu: NSMenu) {
        menuOpen = false
        // on the next turn: AppKit is still finishing the tracking (and sending a clicked item's action)
        DispatchQueue.main.async { [weak self] in
            guard let self, !self.menuOpen else { return }
            if self.menuDirty && self.on { self.rebuildMenu(force: false) }
            self.menuDirty = false
        }
        updatePower()
    }

    // MARK: tray hidden (L-30)

    /// Is the status item off the menu bar? 1.x tray-visibility.js trayIsHidden, in AppKit coordinates (origin at the
    /// main screen's bottom left, y up; Electron's is the top left, y down: y_e = mainHeight - frame.maxY).
    /// `frame`: the button's window frame; `screens`: every screen's frame, the main one first. Hidden when there is no
    /// frame or an empty one; parked at the origin (y_e <= 0 and x <= 0, at its screen's left edge: a real item
    /// never sits where the Apple menu is); or below / left of the screen it belongs to (the one it overlaps most,
    /// else the main one, as screen.getDisplayMatching). n7-skeptic S2: nothing about "the top of its screen": an
    /// auto-hidden or full-screen-Space menu bar slides the item above the screen, and that is not hidden.
    static func trayIsHidden(_ frame: NSRect?, screens: [NSRect]) -> Bool {
        guard let f = frame, f.width > 0, f.height > 0 else { return true }
        guard let main = screens.first else { return false }
        var best: NSRect? = nil
        var bestArea: CGFloat = 0
        for sc in screens {
            let i = sc.intersection(f)
            let area: CGFloat = i.isNull ? 0 : i.width * i.height
            if area > bestArea {
                bestArea = area
                best = sc
            }
        }
        let d: NSRect = best ?? main
        let topY: CGFloat = main.maxY - f.maxY // Electron's b.y
        if f.minX <= 0 && topY <= 0 && f.minX <= d.minX { return true }
        let below: Bool = f.maxY <= d.minY // b.y >= d.y + d.height
        let left: Bool = f.maxX <= d.minX // b.x + b.width <= d.x
        return below || left
    }

    private func trayHiddenNow() -> Bool? {
        guard let item = statusItem else { return nil }
        if !item.isVisible { return true }
        return Self.trayIsHidden(item.button?.window?.frame, screens: NSScreen.screens.map { $0.frame })
    }

    private func scheduleTrayChecks() {
        trayTimers.forEach { $0.cancel() }
        trayTimers = [0.5, 3.0].map { d in
            let w = DispatchWorkItem { [weak self] in self?.checkTray() }
            DispatchQueue.main.asyncAfter(deadline: .now() + d, execute: w)
            return w
        }
    }

    /// trayHidden / trayShown on a change that still holds 1 s later. Cheap; safe to call often.
    private func checkTray() {
        guard let h = trayHiddenNow(), h != trayHiddenSent else {
            trayCheck?.cancel()
            trayCheck = nil
            return
        }
        guard trayCheck == nil else { return }
        let w = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.trayCheck = nil
            guard let now = self.trayHiddenNow(), now != self.trayHiddenSent else { return }
            self.trayHiddenSent = now
            NSLog("rig menu bar: status item %@ (%@)", now ? "hidden: no slot in the menu bar" : "visible again",
                  "\(self.statusItem?.button?.window?.frame ?? .zero)")
            self.host?.library.emitMenu(now ? "trayHidden" : "trayShown")
            self.notifyState()
        }
        trayCheck = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 1, execute: w)
    }

    // MARK: the popover

    /// The popover's web view (created once): the main view's data store and scheme handler, its own scripts.
    @discardableResult
    func ensureMiniView() -> WKWebView? {
        if let v = miniView { return v }
        guard let host else { return nil }
        let main = host.webView.configuration
        let conf = WKWebViewConfiguration()
        // the same store: localStorage on rig://app (the theme mirror) is shared. WebKit has one process pool for
        // every web view since macOS 12 (WKProcessPool is deprecated), so nothing to share there.
        conf.websiteDataStore = main.websiteDataStore
        conf.setURLSchemeHandler(host.scheme, forURLScheme: RigSchemeHandler.scheme)
        conf.preferences.javaScriptCanOpenWindowsAutomatically = false
        // n7-skeptic N7: the popover may throttle while hidden (1.x did); a shown popover is never inactive
        conf.preferences.inactiveSchedulingPolicy = WKPreferences.InactiveSchedulingPolicy.throttle
        let ucc = WKUserContentController()
        if let hooks = host.selfTest {
            // the popover's console counts toward the self-test's zero-errors check (1.x electron.boot)
            ucc.add(RigSelfTestMessageHandler(hooks), name: "rigSelfTest")
            ucc.addUserScript(WKUserScript(source: RigSelfTestScripts.pageHook, injectionTime: .atDocumentStart,
                                           forMainFrameOnly: true))
        }
        let router = RigMiniRouter(self)
        miniRouter = router
        ucc.addScriptMessageHandler(WeakReplyHandler(router), contentWorld: .page, name: "rigShell")
        let src = RigShellScripts.files(appDir: RigPaths.appDir, dirName: Self.miniDir)
            .joined(separator: RigShellScripts.separator)
        ucc.addUserScript(WKUserScript(source: src, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        conf.userContentController = ucc
        let wv = WKWebView(frame: NSRect(origin: .zero, size: Self.popoverSize), configuration: conf)
        if host.webView.isInspectable { wv.isInspectable = true }
        let nav = RigMiniNavigation(self)
        miniNav = nav
        wv.navigationDelegate = nav
        wv.uiDelegate = nav
        miniView = wv
        loadMini()
        return wv
    }

    func loadMini() {
        let url = URL(string: "\(RigSchemeHandler.scheme)://\(RigSchemeHandler.host)\(Self.miniPath)")!
        miniView?.load(URLRequest(url: url))
    }

    private func ensurePopover() -> NSPopover? {
        if let p = popover { return p }
        guard let wv = ensureMiniView() else { return nil }
        let vc = NSViewController()
        vc.view = wv
        vc.preferredContentSize = Self.popoverSize
        let p = NSPopover()
        p.contentViewController = vc
        p.contentSize = Self.popoverSize
        p.behavior = .transient
        p.animates = false
        p.delegate = self
        popover = p
        return p
    }

    /// Rig › Open menu-bar panel and a left click on the status item (1.x togglePopover).
    func togglePopover() {
        if popover?.isShown == true { return closePopover() }
        // the click on the status item closed the (transient) popover a moment ago: that click meant "close"
        if Date().timeIntervalSince(popoverClosedAt) < 0.3 { return }
        showPopover()
    }

    private func showPopover() {
        guard managesApp, let p = ensurePopover() else { return }
        NSApp.activate()
        if let b = statusItem?.button, b.window != nil, trayHiddenNow() == false {
            p.show(relativeTo: b.bounds, of: b, preferredEdge: .minY)
        } else if let v = anchorView() {
            p.show(relativeTo: v.bounds, of: v, preferredEdge: .minY)
        }
        p.contentViewController?.view.window?.makeKey()
    }

    /// No status item on screen (L-30, or the panel opened from the Rig menu with the mode off): an invisible 1 pt
    /// window at the top right of the screen under the pointer to hang the popover from (1.x fallbackPopoverBounds).
    private func anchorView() -> NSView? {
        let mouse = NSEvent.mouseLocation
        guard let screen = NSScreen.screens.first(where: { NSMouseInRect(mouse, $0.frame, false) }) ?? NSScreen.main
        else { return nil }
        let wa = screen.visibleFrame
        let w: NSWindow
        if let a = anchor {
            w = a
        } else {
            w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1, height: 1), styleMask: [.borderless],
                         backing: .buffered, defer: true)
            w.isReleasedWhenClosed = false
            w.isRestorable = false
            w.isOpaque = false
            w.backgroundColor = .clear
            w.ignoresMouseEvents = true
            w.level = .statusBar
            anchor = w
        }
        w.setFrameOrigin(NSPoint(x: wa.maxX - Self.popoverSize.width / 2 - 8, y: wa.maxY - 1))
        w.orderFrontRegardless()
        return w.contentView
    }

    func closePopover() {
        if popover?.isShown == true { popover?.performClose(nil) }
    }

    /// The mode went off: the popover and its page go (1.x popover.destroy()). Also the self-test's, after its card step.
    func dropPopover() {
        closePopover()
        if miniShown { miniBecameVisible(false) }
        popover = nil
        miniView?.navigationDelegate = nil
        miniView = nil
        miniRouter = nil
        miniNav = nil
        miniSentSeq = 0
        anchor?.orderOut(nil)
    }

    func popoverDidShow(_ notification: Notification) { miniBecameVisible(true) }

    func popoverDidClose(_ notification: Notification) {
        popoverClosedAt = Date()
        anchor?.orderOut(nil)
        miniBecameVisible(false)
        // n7-skeptic N6: opened from Rig › Open menu-bar panel with the mode off: nothing keeps its page (next turn:
        // not inside NSPopover's own callback)
        if !on { DispatchQueue.main.async { [weak self] in if self?.on == false { self?.dropPopover() } } }
    }

    /// The popover is on screen or not (NSPopover's delegate; the self-test's stand-in window calls it directly).
    func miniBecameVisible(_ v: Bool) {
        guard v != miniShown else { return }
        miniShown = v
        if v { pushToMini() }
        host?.pluginPanels?.popover(v) // PLUGCARD (D81): the cards of plugins that play go to it while it is open
        updatePumpTimer()
        updatePower()
        host?.library.emitMenu(v ? "popoverShown" : "popoverHidden") // lowres2-critic R2: status only
        notifyState()
    }

    /// The popover's page committed a load: it has seen no state (it asks miniLastState on subscribe).
    fileprivate func miniCommitted() { miniSentSeq = 0 }

    fileprivate func miniFinished(_ url: URL?) { onMiniFinished?(url) }

    /// The popover's WebContent process died: load it again (it has no audio and holds nothing).
    fileprivate func miniTerminated() {
        NSLog("rig menu bar: the popover's web content process terminated; reloading it")
        miniSentSeq = 0
        loadMini()
    }

    // MARK: the popover's router (RigMiniRouter)

    fileprivate func handleMini(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        switch m {
        case "miniCommand":
            guard let json = body["json"] as? String else { return reply(["error": "expected a JSON string"], nil) }
            guard let bus = host?.bus else { return reply(["error": "main window not ready"], nil) }
            if let err = bus.localCommand(json) { return reply(["error": err], nil) }
            reply(["ok": true], nil)
        case "miniLastState":
            guard let bus = host?.bus, let json = bus.lastState else { return reply(NSNull(), nil) }
            reply(["json": json, "seq": bus.seq], nil)
        case "miniPlugins":
            guard let json = host?.pluginPanels?.cardsJSON() else { return reply(NSNull(), nil) }
            reply(["json": json], nil)
        case "miniPlugin":
            let ok = miniShown && host?.pluginPanels?.card(body) == true
            reply(ok ? ["ok": true] : ["ok": false, "error": "refused"], nil)
        case "getMenuBarState":
            reply(snapshot(), nil)
        case "miniClose":
            closePopover()
            reply(["ok": true], nil)
        default:
            reply(["error": "unknown method \(m)"], nil)
        }
    }
}

/// The popover's `rigShell` handler: only its own page (rig://app), only RigMenuBar.popoverMethods.
final class RigMiniRouter: NSObject, WKScriptMessageHandlerWithReply {
    private weak var bar: RigMenuBar?
    init(_ bar: RigMenuBar) { self.bar = bar }

    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let bar, message.frameInfo.isMainFrame,
              message.frameInfo.securityOrigin.protocol == RigSchemeHandler.scheme,
              message.frameInfo.securityOrigin.host == RigSchemeHandler.host else { // n7-skeptic N9
            return replyHandler(nil, "not allowed")
        }
        guard let body = message.body as? [String: Any], let m = body["m"] as? String,
              RigMenuBar.popoverMethods.contains(m) else {
            return replyHandler(["error": "unknown method"], nil)
        }
        bar.handleMini(m, body, reply: replyHandler)
    }
}

/// The popover's navigation: only rig://app/mini.html loads in it; http(s) / mailto open outside; no new windows.
final class RigMiniNavigation: NSObject, WKNavigationDelegate, WKUIDelegate {
    private weak var bar: RigMenuBar?
    private var terminations: [Date] = []
    init(_ bar: RigMenuBar) { self.bar = bar }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { return decisionHandler(.cancel) }
        let scheme = url.scheme?.lowercased() ?? ""
        if scheme == RigSchemeHandler.scheme && url.host == RigSchemeHandler.host && url.path == RigMenuBar.miniPath {
            return decisionHandler(.allow)
        }
        if ["http", "https", "mailto"].contains(scheme) { RigExternal.open(url) }
        NSLog("rig menu bar: the popover may not load %@", url.absoluteString)
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        let external = ["http", "https", "mailto"]
        if let url = navigationAction.request.url, external.contains(url.scheme?.lowercased() ?? "") {
            RigExternal.open(url)
        }
        return nil
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { bar?.miniCommitted() }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { bar?.miniFinished(webView.url) }

    /// A crash reloads it, but not in a loop (3 in 60 s: it stays blank; the main window is unaffected).
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        let now = Date()
        terminations = terminations.filter { now.timeIntervalSince($0) < 60 } + [now]
        if terminations.count < 3 { bar?.miniTerminated() }
    }
}
#endif
