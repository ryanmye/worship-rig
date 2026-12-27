// WINDOW (Rig 2.3, plugin API 1.2, D70): a plugin's own window. macOS only (the iPad and the remote run no plugins).
// Made by RigHost.attachPlugins after RigPluginPanels (it chains their runEvent).
//
//   the user's Open window (Perform's sidebar tab, Settings › Plugins)  ─▶ rigShell `pluginWindowOpen {id}` ─▶ open
//   window.open {}         ─▶ RigPluginSession (permission `window`, its bucket, within 2 s of the user's input on the
//                             plugin's panel, else `refused`) ─▶ here ─▶ open
//   window.send {data}     ─▶ the session ─▶ here ─▶ window-channel.js (isolated world) ─▶ window-page.js ─▶ the page
//   the page's send(data)  ─▶ window-channel.js (60/s) ─▶ RigPluginWindowInbox ─▶ `window.message` to the main page
//   window.opened / window.closed {reason} ─▶ the main page
//
// The page is a second WKWebView of the plugin, locked down as its hidden one is (RigPluginRunner.swift's header has
// each layer): its own WebContent process (checked after commit, fail closed) and non-persistent store, the plugin's
// content rule list, RigPluginScheme (package files only, each checked against its SHA-256) with the CSP on every
// response, RigPluginNavigation (its one page once; no new window, download, file panel, dialog, camera), and
// RigPluginSandbox's switches. Because this page is on screen and gets clicks and keys, more is off
// (RigPluginSandbox.windowFeaturesOff, a muted page), and the view (RigPluginWindowView) lets nothing be dragged out or
// dropped in and keeps the right-click menu to Copy and Paste. It has no host API: no `rigPlugin` handler, no
// rigShell; its one native handler is in an isolated world and takes messages for the plugin's main page only.
//
// The window is Rig's: its title is "<Name> (plugin)" whatever the page says, normal level, never full screen. Esc in
// it is PANIC (RigPluginNSWindow, before the page sees the key), and Rig's menu shortcuts come before the page.
#if os(macOS)
import AppKit
import Foundation
import WebKit

final class RigPluginWindows: NSObject, RigShellFeature {
    let methods: [String] = ["pluginWindowOpen"]
    static let pluginMethods = ["window.open", "window.close", "window.send"]
    weak var plugins: RigPlugins?
    private(set) var windows: [String: RigPluginWindow] = [:]
    private var crashes: [String: RigEventWindow] = [:]
    private let clock0 = Date()
    private var closeObserver: NSObjectProtocol?
    /// The self-test: windows that nobody sees and that never take the keyboard from the user's own app.
    var unseen = false
    /// For the self-test: PANICs sent for Esc, songs changed for ⌘→ / ⌘←.
    private(set) var stats: [String: Int] = [:]
    fileprivate func bump(_ k: String) { stats[k, default: 0] += 1 }

    init(plugins: RigPlugins) {
        self.plugins = plugins
        super.init()
        for m in Self.pluginMethods {
            plugins.extraMethods[m] = { [weak self] r, method, args, done in
                guard let self else { return done(.failure(RigPluginCallError(code: "failed", message: "not ready"))) }
                self.call(r, method, args as? [String: Any] ?? [:], done)
            }
        }
        let events = plugins.runEvent
        plugins.runEvent = { [weak self] r, name in
            events?(r, name)
            // the run is going, however it ends (Stop, Pause all, disable, remove, update, revocation, crash)
            if ["stopping", "stopped", "failed", "suspended", "restarting"].contains(name) {
                self?.windows[r.id]?.close(nil)
            }
        }
        plugins.windowPids = { [weak self] in self?.windows.values.map(\.pid).filter { $0 > 0 } ?? [] }
        plugins.onStopAll = { [weak self] in self?.closeAll(nil) }
        // Rig's own window closes: the plugins' windows go with it, so closing it still quits (or hides to the menu
        // bar) as it always did
        closeObserver = NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: nil,
                                                               queue: .main) { [weak self] n in
            guard let self, let w = n.object as? NSWindow, w === self.plugins?.host?.webView.window else { return }
            self.closeAll("user")
        }
    }

    deinit {
        if let o = closeObserver { NotificationCenter.default.removeObserver(o) }
    }

    private func closeAll(_ reason: String?) {
        windows.values.forEach { $0.close(reason) }
    }

    /// PAUSEKEY (D116): a click or a key in the plugin's window.
    var used: ((String) -> Void)?

    // MARK: the plugin's calls (the session has checked them)

    private func call(_ r: RigPluginRunner, _ method: String, _ args: [String: Any],
                      _ done: @escaping (Result<Any, RigPluginCallError>) -> Void) {
        func fail(_ code: String, _ why: String) {
            done(.failure(RigPluginCallError(code: code, message: "\(method): \(why)")))
        }
        switch method {
        case "window.open":
            if let why = open(r.id) { fail("failed", why) } else { done(.success(NSNull())) }
        case "window.close":
            windows[r.id]?.close("plugin")
            done(.success(NSNull()))
        case "window.send":
            guard let w = windows[r.id], w.loaded else { return fail("failed", "no window is open") }
            w.send(args["data"] ?? NSNull()) { why in
                guard let why else { return done(.success(NSNull())) }
                fail(why, why == "busy" ? "the window isn't keeping up" : "the data can't be sent")
            }
        default:
            fail("unknown-method", "no such method")
        }
    }

    /// Open the plugin's window, or bring it to the front. nil, or why not. Only from the user's Open window, or a
    /// `window.open` the session let through.
    func open(_ id: String) -> String? {
        guard let pl = plugins, let r = pl.runner(id), r.state == .running else { return "the plugin isn't running" }
        guard let spec = r.plugin.manifest.window else { return "the plugin has no window" }
        if let w = windows[id] {
            w.front()
            return nil
        }
        let w = RigPluginWindow(id: id, spec: spec, runner: r, owner: self)
        windows[id] = w
        w.start()
        return nil
    }

    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        guard m == "pluginWindowOpen" else { return reply(["error": "unknown method \(m)"], nil) }
        let why = open(body["id"] as? String ?? "")
        reply(why == nil ? ["ok": true] : ["ok": false, "error": why!], nil)
    }

    // MARK: from the windows

    fileprivate func gone(_ w: RigPluginWindow, _ reason: String?) {
        if windows[w.id] === w { windows[w.id] = nil }
        guard let reason, let r = w.runner, r.state == .running else { return }
        if let ev = r.session?.windowEvent("window.closed", ["reason": reason]) { r.deliver(ev) }
        guard reason == "crash", let limits = plugins?.limits else { return }
        // one crash closes the window and no more; as many as the plugin's own crash rule allows stop the plugin
        var c = crashes[w.id] ?? RigEventWindow(window: limits.crashWindow)
        let n = c.add(Date().timeIntervalSince(clock0))
        crashes[w.id] = n >= limits.crashMax ? nil : c
        if n >= limits.crashMax { r.windowCrashLoop(n) }
    }

    /// Esc in a plugin's window: PANIC, by the way the menu's ⌘. takes (controller.onMenu 'panic'), so a second one
    /// stops the drone and whatever Perform is showing doesn't matter.
    fileprivate func panic() {
        bump("panic")
        plugins?.host?.library.emitMenu("panic")
    }

    fileprivate func song(_ by: Int) {
        bump(by > 0 ? "next" : "prev")
        plugins?.host?.library.emitMenu(by > 0 ? "nextSong" : "prevSong")
    }
}

/// One plugin's window: made, loaded, closed once.
final class RigPluginWindow: NSObject, NSWindowDelegate, WKScriptMessageHandler, RigPluginPage {
    static let world = WKContentWorld.world(name: "rig-plugin-window")

    let id: String
    let spec: RigPluginWindowSpec
    private(set) weak var runner: RigPluginRunner?
    private weak var owner: RigPluginWindows?
    private(set) var window: RigPluginNSWindow?
    private(set) var view: RigPluginWindowView?
    private(set) var pid: pid_t = 0
    /// Its page has loaded: it can be sent to (`window.opened` went out).
    private(set) var loaded = false
    private var closed = false
    private var checked = false
    private var inbox: RigPluginWindowInbox
    private var outbox = RigPluginWindowQueue()
    private let limits: RigPluginLimits
    private let speechGated: Bool
    /// JSON is made and checked here, in order, not on the main thread.
    private let work = DispatchQueue(label: "rig.plugin.window", qos: .userInitiated)
    private var nav: RigPluginNavigation?
    private var saving: DispatchWorkItem?
    private let clock0 = Date()
    private var now: TimeInterval { Date().timeIntervalSince(clock0) }
    private(set) var navRefused: [String] = []

    init(id: String, spec: RigPluginWindowSpec, runner: RigPluginRunner, owner: RigPluginWindows) {
        self.id = id
        self.spec = spec
        self.runner = runner
        self.owner = owner
        limits = runner.limits
        speechGated = runner.session?.speechGated ?? false
        inbox = RigPluginWindowInbox(limits: runner.limits)
        super.init()
    }

    var allowedURL: URL { Self.pageURL(id, spec) }

    static func pageURL(_ id: String, _ spec: RigPluginWindowSpec) -> URL {
        let path = spec.entry.split(separator: "/").map {
            String($0).addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? ""
        }.joined(separator: "/")
        return URL(string: "\(RigPluginRunner.scheme)://\(id)/\(path)")!
    }

    // MARK: open

    fileprivate func start() {
        guard let pl = owner?.plugins else { return close("failed") }
        pl.ruleList(for: id) { [weak self] rules in
            guard let self, !self.closed else { return }
            guard let rules else { return self.fail("the content rule list could not be made") }
            self.make(rules)
        }
    }

    private func make(_ rules: WKContentRuleList) {
        guard let runner, let pl = owner?.plugins, runner.state == .running else { return close(nil) }
        guard let channel = pl.windowScript("window-channel.js"), let page = pl.windowScript("window-page.js"),
              let cfgData = try? JSONSerialization.data(withJSONObject: [
                  "rate": limits.windowSendRate, "burst": limits.windowSendBurst,
                  "maxBytes": limits.maxMessageBytes - RigPluginWindowInbox.wrap] as [String: Any],
                                                        options: [.sortedKeys]) else {
            return fail("its scripts are missing")
        }
        let cfg = "var __rigWindowChannelConfig = \(String(decoding: cfgData, as: UTF8.self));\n"
        let conf = WKWebViewConfiguration()
        conf.websiteDataStore = .nonPersistent()
        conf.preferences.javaScriptCanOpenWindowsAutomatically = false
        conf.preferences.inactiveSchedulingPolicy = WKPreferences.InactiveSchedulingPolicy.throttle
        conf.preferences.isElementFullscreenEnabled = false
        conf.preferences.isFraudulentWebsiteWarningEnabled = false
        conf.mediaTypesRequiringUserActionForPlayback = .all
        conf.allowsAirPlayForMediaPlayback = false
        let missing = RigPluginSandbox.harden(conf.preferences, window: true)
        guard missing.isEmpty else { return fail("WebKit has no switch for \(missing.joined(separator: ", "))") }
        conf.setURLSchemeHandler(RigPluginScheme(runner: runner, plugin: runner.plugin,
                                                 generation: runner.schemeGeneration, limits: limits, window: true),
                                 forURLScheme: RigPluginRunner.scheme)
        let ucc = WKUserContentController()
        ucc.add(rules)
        ucc.add(WeakScriptHandler(self), contentWorld: Self.world, name: "rigPluginWindow")
        // every frame: a frame the page makes itself (about:blank) may not drag either; only the main one can post
        ucc.addUserScript(WKUserScript(source: cfg + channel, injectionTime: .atDocumentStart,
                                       forMainFrameOnly: false, in: Self.world))
        ucc.addUserScript(WKUserScript(source: cfg + page, injectionTime: .atDocumentStart, forMainFrameOnly: true,
                                       in: .page))
        conf.userContentController = ucc
        let wv = RigPluginWindowView(frame: CGRect(origin: .zero, size: spec.size), configuration: conf)
        guard RigPluginWindowView.refusesOldDrags else { return fail("drags out can't be refused") }
        guard RigPluginSandbox.mute(wv) else { return fail("WebKit has no switch to mute it") }
        wv.isInspectable = pl.inspectable
        wv.allowsLinkPreview = false
        let n = RigPluginNavigation(page: self, generation: 0)
        wv.navigationDelegate = n
        wv.uiDelegate = n
        nav = n
        view = wv
        makeWindow(wv, name: runner.plugin.manifest.name)
        DispatchQueue.main.asyncAfter(deadline: .now() + limits.windowLoadTimeout) { [weak self] in
            guard let self, !self.loaded, !self.closed else { return }
            self.fail("its page did not load within \(Int(self.limits.windowLoadTimeout)) s")
        }
        wv.load(URLRequest(url: allowedURL))
    }

    private func makeWindow(_ wv: RigPluginWindowView, name: String) {
        let w = RigPluginNSWindow(contentRect: CGRect(origin: .zero, size: spec.size),
                                  styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered,
                                  defer: false)
        w.title = RigPluginWindowSpec.title(name: name)
        w.isReleasedWhenClosed = false
        w.isRestorable = false
        w.tabbingMode = .disallowed // never a tab of Rig's own window
        w.level = .normal
        // no full screen of its own; when Rig's window is full screen it opens there, not on another desktop
        w.collectionBehavior = [.fullScreenAuxiliary]
        w.contentMinSize = spec.minSize
        w.contentView = wv
        w.delegate = self
        w.onEsc = { [weak self] in self?.owner?.panic() }
        w.onInput = { [weak self] in
            guard let self else { return }
            self.runner?.windowInput()
            self.owner?.used?(self.id)
        }
        window = w
        // a saved frame is the user's own; screens: Rig's window's first
        let mine = owner?.plugins?.host?.webView.window?.screen ?? NSScreen.main
        let screens = NSScreen.screens.sorted { a, _ in a === mine }.map(\.visibleFrame)
        let saved = owner?.plugins?.store.windowFrame(id)
            .map { CGRect(x: $0[0], y: $0[1], width: $0[2], height: $0[3]) }
        let size = w.frameRect(forContentRect: CGRect(origin: .zero, size: spec.size)).size
        let least = w.frameRect(forContentRect: CGRect(origin: .zero, size: spec.minSize)).size
        w.setFrame(RigPluginWindowPlace.frame(saved: saved, size: size, least: least, screens: screens), display: false)
        front()
        w.makeFirstResponder(wv)
    }

    /// In front of Rig's window and key, at the user's request; a click on Rig's window puts that back in front.
    fileprivate func front() {
        guard let w = window else { return }
        if owner?.unseen == true {
            w.alphaValue = 0
            w.ignoresMouseEvents = true
            return w.orderFrontRegardless()
        }
        if w.isMiniaturized { w.deminiaturize(nil) }
        w.makeKeyAndOrderFront(nil)
    }

    // MARK: messages

    /// The plugin's `window.send`: `done(nil)` once it is on its way, else `busy` / `failed`.
    fileprivate func send(_ data: Any, _ done: @escaping (String?) -> Void) {
        work.async { [weak self] in
            let opts: JSONSerialization.WritingOptions = [.fragmentsAllowed, .withoutEscapingSlashes]
            let d = try? JSONSerialization.data(withJSONObject: data, options: opts)
            DispatchQueue.main.async {
                guard let self, !self.closed, let wv = self.view, let d else { return done("failed") }
                guard self.outbox.add(d.count) else { return done("busy") }
                // arguments, never code; taken when the page's process has it (a hung page never does)
                wv.callAsyncJavaScript("return __rigWindowIn(s);", arguments: ["s": String(decoding: d, as: UTF8.self)],
                                       in: nil, in: Self.world) { [weak self] _ in self?.outbox.taken(d.count) }
                done(nil)
            }
        }
    }

    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        guard !closed, let v = view, message.webView === v, message.world.name == Self.world.name,
              message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.protocol == RigPluginRunner.scheme,
              message.frameInfo.securityOrigin.host == id, let f = message.body as? [String: Any] else { return }
        switch f["k"] as? String {
        case "up":
            let open = RigPluginWindowSandbox.open(f, speechGated: speechGated)
            if !open.isEmpty { return fail("sandbox: \(open.joined(separator: ", ")) available in its page") }
            checked = true
        case "msg":
            guard checked, let text = inbox.take(f["s"], now: now) else { return }
            work.async { [weak self] in
                let ev = RigPluginWindowInbox.event(text)
                DispatchQueue.main.async {
                    guard let self else { return }
                    let taken = { [weak self] in self?.inbox.taken(text.utf8.count) ?? () }
                    guard !self.closed, let ev, let r = self.runner else { return taken() }
                    r.deliverWindowEvent(ev, taken: taken)
                }
            }
        case "song":
            // only for a key this window had itself just now
            guard let by = (f["by"] as? NSNumber)?.intValue, by == 1 || by == -1,
                  window?.takeArrow(by) == true else { return }
            owner?.song(by)
        default:
            break
        }
    }

    // MARK: RigPluginPage

    func refusedNavigation(_ url: String) {
        if navRefused.count < 100 { navRefused.append(url) }
        NSLog("rig plugin %@: window: navigation refused: %@", id, RigPluginText.display(url, max: 200))
    }

    func committed(_ g: Int) {
        guard !closed, let wv = view else { return }
        // as for the plugin's hidden page: a process of its own, known, or nothing runs
        let p = RigPluginSandbox.pid(of: wv)
        guard p > 0, owner?.plugins?.pidInUse(p, except: nil) == false else {
            return fail("sandbox: its page shares a process with another page, or its process is unknown")
        }
        pid = p
    }

    func loadFinished(_ g: Int) {
        guard !closed, !loaded else { return }
        guard checked, pid > 0 else { return fail("sandbox: no channel check before its page loaded") }
        loaded = true
        if let r = runner, let ev = r.session?.windowEvent("window.opened", [:]) { r.deliver(ev) }
    }

    func loadFailed(_ g: Int, _ why: String) {
        if !loaded { fail("its page did not load: \(why)") }
    }

    func terminated(_ g: Int, reason: Int?) {
        NSLog("rig plugin %@: window: its web content process ended (%@)", id, RigPluginExit.reasonName(reason))
        pid = 0 // gone: nothing to kill
        close("crash")
    }

    // MARK: NSWindowDelegate

    func windowWillClose(_ notification: Notification) { close("user") }
    func windowDidMove(_ notification: Notification) { saveSoon() }
    func windowDidResize(_ notification: Notification) { saveSoon() }

    private func saveSoon() {
        guard saving == nil, !closed else { return }
        let w = DispatchWorkItem { [weak self] in self?.save() }
        saving = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 1, execute: w)
    }

    private func save() {
        saving?.cancel()
        saving = nil
        guard let f = window?.frame, window?.isMiniaturized == false else { return }
        owner?.plugins?.store.setWindowFrame(id, [f.minX, f.minY, f.width, f.height].map(Double.init))
    }

    // MARK: close

    private func fail(_ why: String) {
        NSLog("rig plugin %@: window: closed: %@", id, why)
        close("failed")
    }

    /// Close it, once. `reason`: what the plugin is told (nil: its run is ending, so nothing).
    func close(_ reason: String?) {
        guard !closed else { return }
        save()
        closed = true
        let p = pid
        pid = 0
        if let wv = view {
            wv.navigationDelegate = nil
            wv.uiDelegate = nil
            wv.stopLoading()
            let ucc = wv.configuration.userContentController
            ucc.removeAllScriptMessageHandlers()
            ucc.removeAllUserScripts()
            ucc.removeAllContentRuleLists()
        }
        if let w = window {
            w.delegate = nil
            w.onEsc = nil
            w.onInput = nil
            w.contentView = nil
            if w.isVisible || w.isMiniaturized { w.close() }
        }
        view = nil
        nav = nil
        window = nil
        owner?.gone(self, reason)
        // a page in a busy loop outlives its view: its process goes too
        if p > 0 { owner?.plugins?.reap(p, after: limits.killGrace) }
    }
}

/// The window: Esc is PANIC before anything in the page sees it (a text field, an input method), and Rig's menu
/// shortcuts come before the page, which could otherwise keep ⌘. for itself.
final class RigPluginNSWindow: NSWindow {
    var onEsc: (() -> Void)?
    /// SOUNDS: a click or a key meant for the page.
    var onInput: (() -> Void)?
    private var lastEsc: TimeInterval = -1
    private var arrow: (by: Int, at: Date)?
    private static let esc: UInt16 = 53
    /// Left to WebKit first, as in Rig's own window: undo, cut, copy, paste, select all.
    private static let editing: Set<String> = ["z", "x", "c", "v", "a"]

    private static func mods(_ e: NSEvent) -> NSEvent.ModifierFlags {
        e.modifierFlags.intersection([.command, .control, .option, .shift])
    }

    private func takeEsc(_ e: NSEvent) -> Bool {
        // a key of this window only: AppKit may offer another window's key equivalents round
        guard e.window === self, e.type == .keyDown || e.type == .keyUp, e.keyCode == Self.esc,
              Self.mods(e).isDisjoint(with: [.command, .control, .option]) else { return false }
        // one press may come by both ways below
        if e.type == .keyDown, !e.isARepeat, e.timestamp != lastEsc {
            lastEsc = e.timestamp
            onEsc?()
        }
        return true
    }

    override func sendEvent(_ event: NSEvent) {
        if event.type == .keyDown || event.type == .keyUp {
            if takeEsc(event) { return }
            noteArrow(event)
        }
        // SOUNDS: the user's own act on the page (not the title bar, not a shortcut), so sounds.import may ask for files
        if (event.type == .leftMouseUp && contentLayoutRect.contains(event.locationInWindow))
            || (event.type == .keyDown && !event.isARepeat && Self.mods(event).isDisjoint(with: [.command, .control])) {
            onInput?()
        }
        super.sendEvent(event)
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if takeEsc(event) { return true }
        noteArrow(event)
        if event.window === self, event.type == .keyDown, Self.mods(event).contains(.command),
           !Self.editing.contains(event.charactersIgnoringModifiers?.lowercased() ?? ""),
           NSApp.mainMenu?.performKeyEquivalent(with: event) == true { return true }
        return super.performKeyEquivalent(with: event)
    }

    private func noteArrow(_ e: NSEvent) {
        guard e.window === self, e.type == .keyDown, !e.isARepeat, Self.mods(e) == .command,
              e.keyCode == 124 || e.keyCode == 123 else {
            return
        }
        arrow = (e.keyCode == 124 ? 1 : -1, Date())
    }

    /// The user pressed ⌘→ (1) / ⌘← (-1) here within the last second, and it hasn't been used.
    fileprivate func takeArrow(_ by: Int) -> Bool {
        guard let a = arrow, a.by == by, Date().timeIntervalSince(a.at) < 1 else { return false }
        arrow = nil
        return true
    }

    /// A key the page didn't want: no beep on stage.
    override func noResponder(for eventSelector: Selector) {}
}

/// The page's view: nothing dragged out or dropped in, no Look Up, and a right-click menu of Copy and Paste only
/// (Inspect Element too, with the developer switch).
final class RigPluginWindowView: WKWebView {
    static let menuItems: Set<String> = ["WKMenuItemIdentifierCopy", "WKMenuItemIdentifierPaste"]
    /// Drags WebKit asked for and didn't get (the self-test: the page's own listeners stop them earlier).
    private(set) var dragsRefused = 0

    static func trim(_ menu: NSMenu, inspect: Bool) {
        for i in menu.items {
            let name = i.identifier?.rawValue ?? ""
            let keep = menuItems.contains(name) || (inspect && name == "WKMenuItemIdentifierInspectElement")
            if !keep { menu.removeItem(i) }
        }
    }

    override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
        super.willOpenMenu(menu, with: event)
        Self.trim(menu, inspect: isInspectable)
    }

    override func registerForDraggedTypes(_ newTypes: [NSPasteboard.PasteboardType]) {}
    override func draggingEntered(_ sender: any NSDraggingInfo) -> NSDragOperation { [] }
    override func draggingUpdated(_ sender: any NSDraggingInfo) -> NSDragOperation { [] }
    override func prepareForDragOperation(_ sender: any NSDraggingInfo) -> Bool { false }
    override func performDragOperation(_ sender: any NSDraggingInfo) -> Bool { false }

    /// How WebKit starts a drag, now and in older releases (WebViewImpl::startDrag). The older one is unavailable in
    /// Swift, so its override is added at run time.
    override func beginDraggingSession(with items: [NSDraggingItem], event: NSEvent,
                                       source: any NSDraggingSource) -> NSDraggingSession {
        dragsRefused += 1
        return NSDraggingSession()
    }

    static let refusesOldDrags: Bool = {
        let sel = NSSelectorFromString("dragImage:at:offset:event:pasteboard:source:slideBack:")
        guard let m = class_getInstanceMethod(NSView.self, sel) else { return true } // gone: nothing can call it
        let refuse: @convention(block) (AnyObject, NSImage, NSPoint, NSSize, NSEvent, NSPasteboard, AnyObject, Bool)
            -> Void = { me, _, _, _, _, _, _, _ in (me as? RigPluginWindowView)?.dragsRefused += 1 }
        return class_addMethod(RigPluginWindowView.self, sel, imp_implementationWithBlock(refuse),
                               method_getTypeEncoding(m))
    }()

    override func quickLook(with event: NSEvent) {}
}
#endif
