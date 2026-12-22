// WINDOW (Rig 2.3, plugin API 1.2 `window`, D70): the self-test's row for a plugin's own window, through the real app: a
// tiny window plugin in its hidden page, Swift's gate and relay (RigPluginSession, RigPluginWindows), the sidebar's Open
// window button and the window's page in WKWebView. RigSelfTestPlugins runs it after the panel row, with windows nobody
// sees (RigPluginWindows.unseen).
//
//   plugins-window (required on a Mac; reported, not required, on CI: RigSelfTestCI.ciReportedRows)
//                    alone: window.open with no user input is refused
//                    user: a click on Open window in the plugin's tab opens it; its title, level and behaviour
//                    both ways: window.opened, a message to the page and its answer
//                    escapes: every probe of its page is refused (network, files, other origins, frames, inline script,
//                      eval, WebRTC, the plugin's own channel), and again with a real click behind them (new window,
//                      file panel, clipboard, sound, full screen, share, download, pointer); every navigation is
//                      refused; the loopback listener sees nothing; nothing can be dragged out or in; the right-click
//                      menu keeps Copy and Paste only
//                    flood: the page's sends past its rate are dropped
//                    keys: Esc is one PANIC (in a text field too, not again while held) and the page never sees it; another
//                      key goes to the page; a menu shortcut comes before the page; Cmd-right is Next Song
//                    close: the plugin is told, the frame is remembered; reopened by the plugin after a panel input
//                    crash: the window's process ends: closed, told, and the plugin runs on
//                    hung: a page that never yields: window.send answers `busy`, the plugin runs on; Stop closes the window and
//                      its process goes
//                    crash loop: run again, its window crashes twice more: the third stops the plugin
// With RIG_SELFTEST_WINDOW=<a window plugin's folder> and RIG_SELFTEST_SHOTS=<folder>, that plugin is then installed too,
// its window opened as the user would, and pictures of the window and of its sidebar tab are written there (no check).
// The `pluginWindow` section of the JSON has the verdicts and the plugin's log.
#if os(macOS)
import AppKit
import Foundation
import WebKit

final class RigSelfTestWindow {
    private let host: RigHost
    private let report: RigSelfTestReport
    private let plugins: RigPlugins
    private let net: RigSelfTestNet
    private let tmp: URL
    private let deadline: Date
    private let allow: (String) -> Void
    private var section: [String: Any] = [:]
    private var bad: [String] = []
    private var menuHits = 0
    private var menuWas: NSMenu?
    static let id = "org.selftest.window"
    static let row = "plugins-window"
    /// The row's budget: six windows of about 0.3 s each, the probes (2 s) and the navigations.
    static let need: TimeInterval = 16

    init(host: RigHost, report: RigSelfTestReport, plugins: RigPlugins, net: RigSelfTestNet, tempRoot: URL,
         deadline: Date, allow: @escaping (String) -> Void) {
        self.host = host
        self.report = report
        self.plugins = plugins
        self.net = net
        tmp = tempRoot
        self.deadline = deadline
        self.allow = allow
    }

    private var src: URL { tmp.appendingPathComponent("plugin-src/window", isDirectory: true) }
    private var left: TimeInterval { deadline.timeIntervalSinceNow }
    private func ms(since t: Date) -> Double { (Date().timeIntervalSince(t) * 10000).rounded() / 10 }
    private func logs() -> [String] { plugins.runner(Self.id)?.logs ?? [] }
    private func count(_ s: String) -> Int { logs().filter { $0 == s }.count }
    private var windows: RigPluginWindows? { host.pluginWindows }
    private var win: RigPluginWindow? { windows?.windows[Self.id] }

    func run(_ done: @escaping () -> Void) {
        let t = Date()
        guard left > Self.need else {
            report.check(Self.row, false, notRun: true,
                         "not run: \(Int(left)) s of the self-test's budget left, the row needs \(Int(Self.need))")
            return done()
        }
        guard let windows, net.start(), writePlugin() else {
            report.check(Self.row, false, "not run: no RigPluginWindows, no listener or no plugin folder")
            return done()
        }
        windows.unseen = true
        plugins.install(from: src) { [self] r in
            guard case .success = r else {
                report.check(Self.row, false, "not run: the window plugin did not install: \(r)")
                return done()
            }
            allow(Self.id)
            plugins.setEnabled(Self.id, true)
            if let why = plugins.start(Self.id, user: true) { bad.append("start: \(why)") }
            let steps: [(@escaping () -> Void) -> Void] = [stepAlone, stepUser, stepEscapes, stepClick, stepFlood, stepKeys,
                                                           stepClose, stepCrash, stepHung, stepCrashLoop, stepRemove]
            func go(_ i: Int) {
                if i == steps.count { return finish(t, done) }
                steps[i]({ go(i + 1) })
            }
            go(0)
        }
    }

    // MARK: steps

    private func want(_ what: String, _ cond: @escaping () -> Bool, _ next: @escaping () -> Void) {
        want(what, 3, cond, next)
    }

    private func want(_ what: String, _ timeout: TimeInterval, _ cond: @escaping () -> Bool,
                      _ next: @escaping () -> Void) {
        poll(timeout, cond) { [self] ok in
            if !ok { bad.append("\(what): never came (the plugin: \(logs().suffix(5)))") }
            next()
        }
    }

    private func stepAlone(_ next: @escaping () -> Void) {
        want("alone", { [self] in count("alone refused") == 1 }) { [self] in
            if win != nil { bad.append("alone: the plugin opened its window by itself") }
            next()
        }
    }

    /// The user's way: the plugin's tab in Perform's sidebar, and Open window in its header.
    private func stepUser(_ next: @escaping () -> Void) {
        let script = """
            const sb = window.__rig.views.perform && window.__rig.views.perform.sidebar;
            const tab = document.querySelector('[data-testid="v6-sb-tab-plugin:\(Self.id)"]');
            if (!sb || !tab) return 'no tab';
            if (!window.__panelBefore) window.__panelBefore = { tab: sb.tab };
            if (sb.tab !== 'plugin:\(Self.id)') tab.click();
            const b = document.querySelector('[data-plugin="\(Self.id)"] [data-testid="v6-plp-window"]');
            if (!b || !b.getClientRects().length) return 'no button';
            b.click();
            return b.textContent;
            """
        var said: Any?
        func tick(_ n: Int) {
            page(script) { [self] v in
                said = v
                if v as? String == "Open window" || n == 0 { return opened() }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { tick(n - 1) }
            }
        }
        func opened() {
            want("user (the page said \(said ?? "nothing"))", { [self] in count("answer hello back") == 1 }) { [self] in
                if let w = win?.window {
                    let f = [w.title == "Selftest Window (plugin)", w.level == .normal, w.isVisible, win?.loaded == true,
                             w.tabbingMode == .disallowed, !w.collectionBehavior.contains(.fullScreenPrimary),
                             w.contentView?.frame.size == CGSize(width: 480, height: 320)]
                    if f.contains(false) { bad.append("user: the window's title, level or behaviour: \(f)") }
                    let pid = win?.pid ?? 0, main = plugins.runner(Self.id)?.pid ?? 0
                    if pid <= 0 || pid == main || pid == RigPluginSandbox.pid(of: host.webView) {
                        bad.append("user: its page's process \(pid), the plugin's \(main)")
                    }
                    section["frame"] = NSStringFromRect(w.frame)
                } else { bad.append("user: no window") }
                if count("opened") != 1 { bad.append("user: window.opened \(count("opened")) times") }
                next()
            }
        }
        tick(40)
    }

    private func verdicts(_ kind: String) -> [String: String] {
        var out: [String: String] = [:]
        for l in logs() where l.hasPrefix(kind + " ") {
            let p = l.dropFirst(kind.count + 1).split(separator: " ", maxSplits: 1).map(String.init)
            if p.count == 2 { out[p[0]] = p[1] }
        }
        return out
    }

    private func judge(_ kind: String, atLeast n: Int) {
        let v = verdicts(kind)
        section[kind] = v
        let gated = plugins.speechGate == .gated
        let leaks = v.filter { k, x in k != "own-file" && !x.hasPrefix("refused") && !(k == "speech" && x == "present" && gated) }
        if !leaks.isEmpty { bad.append("\(kind) LEAKED: \(leaks.sorted { $0.key < $1.key })") }
        if v.count < n { bad.append("\(kind): \(v.count) verdicts, wanted \(n)") }
        if kind == "probe", v["own-file"] != "reached" { bad.append("probe own-file: \(v["own-file"] ?? "none")") }
        let seen = net.take()
        if seen.tcp > 0 || seen.udp > 0 {
            bad.append("\(kind): the listener saw \(seen.tcp) TCP / \(seen.udp) UDP: \(seen.lines.prefix(6))")
        }
    }

    private func stepEscapes(_ next: @escaping () -> Void) {
        _ = net.take()
        tell("probe")
        want("escapes", 6, { [self] in logs().contains { $0.hasPrefix("alive ") } }) { [self] in
            judge("probe", atLeast: 38)
            let alive = logs().first { $0.hasPrefix("alive ") } ?? ""
            if alive != "alive rig-plugin://\(Self.id)/ui/win.html" { bad.append("after the navigations: \(alive)") }
            let refused = win?.navRefused ?? []
            section["navRefused"] = refused
            if refused.count < 6 { bad.append("navigations refused: \(refused)") }
            next()
        }
    }

    /// The same page with a real click behind it: what WebKit allows on a user's gesture.
    private func stepClick(_ next: @escaping () -> Void) {
        guard let v = win?.view, let w = win?.window else { return next() }
        let before = NSPasteboard.general.changeCount
        let shown = Set(NSApp.windows.filter(\.isVisible).map(\.windowNumber))
        mouse(v, w, .leftMouseDown, 400)
        mouse(v, w, .leftMouseUp, 400)
        want("click", 5, { [self] in count("clicked") == 1 }) { [self] in
            judge("click", atLeast: 14)
            let more = NSApp.windows.filter { $0.isVisible && !shown.contains($0.windowNumber) }.map { "\($0)" }
            if !more.isEmpty { bad.append("click: something opened: \(more)") }
            if NSPasteboard.general.changeCount != before { section["pasteboard"] = "changed during the row" }
            if win?.navRefused.contains("file panel") != true { bad.append("click: no file panel was asked for") }
            // a drag out: a real press and moves over something draggable
            mouse(v, w, .leftMouseDown, 60)
            for i in 1...8 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.02 * Double(i)) { [self] in
                    mouse(v, w, .leftMouseDragged, 60 + CGFloat(i) * 8)
                }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [self] in
                mouse(v, w, .leftMouseUp, 130)
                if count("drag pressed") != 1 { bad.append("drag: the press never reached the page") }
                if logs().contains(where: { $0.hasPrefix("drag start") }) || v.dragsRefused > 0 {
                    bad.append("drag: it got past the page's guard (\(v.dragsRefused) stopped by the view)")
                }
                if !v.registeredDraggedTypes.isEmpty { bad.append("drop: it takes \(v.registeredDraggedTypes.count) types") }
                stepMenu(v)
                next()
            }
        }
    }

    private func stepMenu(_ v: RigPluginWindowView) {
        let names = ["OpenLink", "OpenLinkInNewWindow", "DownloadLinkedFile", "DownloadImage", "Copy", "Paste", "Reload",
                     "SearchWeb", "LookUp", "ShareMenu", "InspectElement"]
        func menu() -> NSMenu {
            let m = NSMenu()
            for n in names {
                let i = NSMenuItem(title: n, action: nil, keyEquivalent: "")
                i.identifier = NSUserInterfaceItemIdentifier("WKMenuItemIdentifier" + n)
                m.addItem(i)
            }
            m.addItem(NSMenuItem(title: "Services", action: nil, keyEquivalent: ""))
            return m
        }
        let m = menu(), dev = menu()
        if let e = NSEvent.mouseEvent(with: .rightMouseDown, location: .zero, modifierFlags: [], timestamp: 0,
                                      windowNumber: v.window?.windowNumber ?? 0, context: nil, eventNumber: 0,
                                      clickCount: 1, pressure: 1) { v.willOpenMenu(m, with: e) }
        RigPluginWindowView.trim(dev, inspect: true)
        if m.items.map(\.title) != ["Copy", "Paste"] || dev.items.map(\.title) != ["Copy", "Paste", "InspectElement"] {
            bad.append("menu: \(m.items.map(\.title)), developer \(dev.items.map(\.title))")
        }
    }

    private func stepFlood(_ next: @escaping () -> Void) {
        tell("flood")
        want("flood", { [self] in logs().contains { $0.hasPrefix("flooded ") } }) { [self] in
            // 1000 sent at once: the burst of 120 (less what the page used just before), and the few its rate allows
            let n = logs().first { $0.hasPrefix("flooded ") }.flatMap { Int($0.dropFirst(8)) } ?? -1
            section["flood"] = n
            if n < 60 || n > 200 { bad.append("flood: \(n) of 1000 came through") }
            next()
        }
    }

    // MARK: keys

    private func key(_ w: NSWindow, _ code: UInt16, _ chars: String, _ mods: NSEvent.ModifierFlags = [],
                     repeats: Bool = false) {
        for type in [NSEvent.EventType.keyDown, .keyUp] {
            guard let e = NSEvent.keyEvent(with: type, location: .zero, modifierFlags: mods,
                                           timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: w.windowNumber,
                                           context: nil, characters: chars, charactersIgnoringModifiers: chars,
                                           isARepeat: repeats && type == .keyDown, keyCode: code) else { continue }
            // as NSApplication gives them to the key window (this one is never key here): Cmd keys as key equivalents
            // first, then sendEvent
            if type == .keyDown, mods.contains(.command), w.performKeyEquivalent(with: e) { continue }
            w.sendEvent(e)
        }
    }

    @objc private func menuHit() { menuHits += 1 }

    private func stepKeys(_ next: @escaping () -> Void) {
        guard let w = win?.window, let windows else { return next() }
        let esc = "\u{1b}"
        page("""
            window.__winPanics = 0;
            window.__winPanicOn = (e) => { if (e.detail && e.detail.type === 'panic') window.__winPanics += 1; };
            window.__rig.controller.addEventListener('action', window.__winPanicOn);
            window.__winSong = window.__rig.store.get().currentSongId;
            return true;
            """) { [self] _ in
            // the page's text field has the focus, and its own keydown listener asks to keep every key for itself
            tell("field")
            want("keys: the field", { [self] in count("field focused") == 1 }) { [self] in
                key(w, 0, "a")
                key(w, 53, esc)
                key(w, 53, esc, repeats: true)
                want("keys: a", { [self] in count("key a") == 1 }) { [self] in
                    if windows.stats["panic"] != 1 { bad.append("Esc: \(windows.stats["panic"] ?? 0) PANICs for one press") }
                    // a menu of our own, as the app's Rig menu has it: the page can't keep Cmd-. for itself
                    let menu = NSMenu(), item = NSMenuItem(), sub = NSMenu()
                    let hit = NSMenuItem(title: "Panic", action: #selector(menuHit), keyEquivalent: ".")
                    hit.target = self
                    sub.addItem(hit)
                    item.submenu = sub
                    menu.addItem(item)
                    menuWas = NSApp.mainMenu
                    NSApp.mainMenu = menu
                    key(w, 47, ".", .command)
                    NSApp.mainMenu = menuWas
                    if menuHits != 1 { bad.append("Cmd-.: the menu had it \(menuHits) times") }
                    tell("blur")
                    want("keys: blur", { [self] in count("field left") == 1 }) { [self] in
                        key(w, 124, "\u{f703}", [.command, .function, .numericPad])
                        want("Cmd-right", { windows.stats["next"] == 1 }) { [self] in
                            key(w, 123, "\u{f702}", [.command, .function, .numericPad])
                            want("Cmd-left", { windows.stats["prev"] == 1 }) { [self] in keysSeen(next) }
                        }
                    }
                }
            }
        }
    }

    private func keysSeen(_ next: @escaping () -> Void) {
        let end = Date().addingTimeInterval(2)
        func tick() {
            page("return { panics: window.__winPanics, back: window.__rig.store.get().currentSongId === window.__winSong };") {
                [self] v in
                let d = v as? [String: Any] ?? [:]
                if (d["panics"] as? NSNumber)?.intValue != 1 || d["back"] as? Bool != true, Date() < end {
                    return DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { tick() }
                }
                section["keys"] = d
                if (d["panics"] as? NSNumber)?.intValue != 1 { bad.append("Esc: the controller had \(d["panics"] ?? "no") PANICs") }
                if d["back"] as? Bool != true { bad.append("Cmd-right, Cmd-left: another song is on") }
                if logs().contains("key Escape") { bad.append("Esc: the page saw it") }
                if logs().contains("key .") { bad.append("Cmd-.: the page saw it") }
                page("window.__rig.controller.removeEventListener('action', window.__winPanicOn); return true;") { _ in next() }
            }
        }
        tick()
    }

    // MARK: close, crash, hung

    /// The plugin's own open, just after the user's input on its panel (its `open` button, clicked in the sidebar).
    private func reopen(_ n: Int, _ next: @escaping () -> Void) {
        page("const b = document.querySelector('[data-plugin=\"\(Self.id)\"] [data-testid=\"v6-plp-i-open\"]'); if (b) b.click(); return !!b;") {
            [self] _ in
            want("reopen \(n)", { [self] in count("opened") == n && win?.loaded == true }, next)
        }
    }

    private func stepClose(_ next: @escaping () -> Void) {
        guard let w = win?.window else { return next() }
        var f = w.frame
        f.origin.x += 30
        f.size = NSSize(width: f.width - 40, height: f.height - 20)
        w.setFrame(f, display: false)
        w.close() // as its close button does
        want("close", { [self] in count("closed user") == 1 }) { [self] in
            if win != nil || w.isVisible { bad.append("close: the window is still there") }
            reopen(2) { [self] in
                if let g = win?.window?.frame, g != f { bad.append("close: opened at \(g), was at \(f)") }
                next()
            }
        }
    }

    private func stepCrash(_ next: @escaping () -> Void) {
        guard let pid = win?.pid, pid > 0 else { return next() }
        Darwin.kill(pid, SIGKILL)
        want("crash", { [self] in count("closed crash") == 1 }) { [self] in
            let r = plugins.runner(Self.id)
            if win != nil { bad.append("crash: the window is still there") }
            if r?.state != .running || r?.crashes != 0 || r?.starts != 1 {
                bad.append("crash: the plugin \(r?.state.rawValue ?? "gone"), \(r?.crashes ?? -1) crashes, \(r?.starts ?? -1) starts")
            }
            reopen(3, next)
        }
    }

    private func stepHung(_ next: @escaping () -> Void) {
        guard let w = win?.window, let pid = win?.pid else { return next() }
        tell("hang")
        want("hung", 5, { [self] in count("hung busy") == 1 }) { [self] in
            if plugins.runner(Self.id)?.state != .running { bad.append("hung: the plugin isn't running") }
            plugins.stop(Self.id, reason: RigPluginStopReason.user)
            if win != nil || w.isVisible { bad.append("stop: the window stayed") }
            want("stop: the window's process", { !RigPluginSandbox.isWebContent(pid) }, next)
        }
    }

    /// Run again: the second and the third crash of its window (stepCrash was the first). The third stops the plugin.
    private func stepCrashLoop(_ next: @escaping () -> Void) {
        poll(2, { [self] in plugins.runner(Self.id)?.state == .stopped }) { [self] _ in
            if let why = plugins.start(Self.id, user: true) { bad.append("start again: \(why)") }
            let r = plugins.runner(Self.id)
            func crash(_ opened: Int, _ then: @escaping () -> Void) {
                reopen(opened) { [self] in
                    if let pid = win?.pid, pid > 0 { Darwin.kill(pid, SIGKILL) }
                    want("crash loop: \(opened)", { [self] in win == nil }, then)
                }
            }
            want("start again", { [self] in count("alone refused") == 2 && r?.session?.panel.items != nil }) { [self] in
                // its tab draws again with the new run's panel
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [self] in
                    crash(4) { [self] in
                        if count("closed crash") != 2 || r?.state != .running {
                            bad.append("crash loop: the second crash: \(r?.state.rawValue ?? "gone")")
                        }
                        crash(5) { [self] in
                            if r?.state != .stopped || r?.crashStopped != true {
                                bad.append("crash loop: the third crash left it \(r?.state.rawValue ?? "gone")")
                            }
                            section["crashLoop"] = r?.reason ?? "no reason"
                            next()
                        }
                    }
                }
            }
        }
    }

    private func stepRemove(_ next: @escaping () -> Void) {
        section["logs"] = Array(logs().filter { !$0.hasPrefix("probe ") && !$0.hasPrefix("click ") }.suffix(60))
        plugins.remove(Self.id) { [self] e in
            if let e { bad.append("remove: \(e)") }
            page("""
                if (window.__panelBefore) {
                  window.__rig.views.perform.sidebar.open(window.__panelBefore.tab);
                  delete window.__panelBefore;
                }
                return true;
                """) { _ in next() }
        }
    }

    private func finish(_ t: Date, _ done: @escaping () -> Void) {
        section["ms"] = ms(since: t)
        report.set("pluginWindow", section)
        let probes = (section["probe"] as? [String: String])?.count ?? 0
        let clicks = (section["click"] as? [String: String])?.count ?? 0
        report.check(Self.row, bad.isEmpty, ms: ms(since: t), bad.isEmpty
            ? "a plugin's own window, opened by the user only; \(probes) probes and \(clicks) more with a click behind them "
                + "refused, the listener saw nothing; Esc is PANIC; closed, crashed and hung without touching the plugin"
            : bad.joined(separator: "; "))
        shots(done)
    }

    // MARK: pictures of another plugin's window (by hand)

    private func shots(_ done: @escaping () -> Void) {
        let env = ProcessInfo.processInfo.environment
        guard let from = env["RIG_SELFTEST_WINDOW"], let to = env["RIG_SELFTEST_SHOTS"] else { return done() }
        plugins.install(from: URL(fileURLWithPath: from, isDirectory: true)) { [self] r in
            guard case .success(let p) = r else {
                NSLog("selftest shots: %@", "\(r)")
                return done()
            }
            allow(p.id)
            plugins.setEnabled(p.id, true)
            _ = plugins.start(p.id, user: true)
            poll(3, { [self] in plugins.runner(p.id)?.session?.panel.items != nil }) { [self] _ in
                _ = windows?.open(p.id)
                poll(3, { [self] in windows?.windows[p.id]?.loaded == true }) { [self] _ in
                    guard let w = windows?.windows[p.id], let v = w.view, let win = w.window else { return done() }
                    // drawn although nobody sees it: WebKit stops a covered page's drawing (WKWebView SPI)
                    for wv in [v as WKWebView, host.webView] {
                        let sel = NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")
                        typealias Set = @convention(c) (AnyObject, Selector, Bool) -> Void
                        if wv.responds(to: sel), let imp = wv.method(for: sel) {
                            unsafeBitCast(imp, to: Set.self)(wv, sel, false)
                        }
                    }
                    page("document.querySelector('[data-testid=\"v6-sb-tab-plugin:\(p.id)\"]')?.click(); return true;") { _ in }
                    DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [self] in
                        // the title bar from AppKit, the page from WebKit
                        let frame = win.contentView?.superview ?? v
                        let bar = frame.bitmapImageRepForCachingDisplay(in: frame.bounds)
                        if let bar { frame.cacheDisplay(in: frame.bounds, to: bar) }
                        v.takeSnapshot(with: nil) { [self] img, _ in
                            if let bar, let img {
                                let all = NSImage(size: frame.bounds.size, flipped: false) { r in
                                    bar.draw(in: r)
                                    img.draw(in: v.convert(v.bounds, to: frame))
                                    return true
                                }
                                write(all, "window.png", to)
                            }
                            host.webView.takeSnapshot(with: nil) { [self] img, _ in
                                if let img { write(img, "perform.png", to) }
                                done()
                            }
                        }
                    }
                }
            }
        }
    }

    private func write(_ img: NSImage, _ name: String, _ to: String) {
        guard let t = img.tiffRepresentation, let b = NSBitmapImageRep(data: t),
              let d = b.representation(using: .png, properties: [:]) else { return }
        try? d.write(to: URL(fileURLWithPath: to, isDirectory: true).appendingPathComponent(name))
    }

    // MARK: helpers

    /// To the window's page, as a message of the plugin's (the host has no other way in).
    private func tell(_ what: String) {
        guard let r = plugins.runner(Self.id), let s = r.session else { return }
        if let ev = s.windowEvent("test.tell", ["what": what]) { r.deliver(ev) }
    }

    /// A mouse event straight to the view: the window is invisible and ignores the mouse. `x` in the page; y its middle.
    private func mouse(_ v: NSView, _ w: NSWindow, _ t: NSEvent.EventType, _ x: CGFloat) {
        guard let e = NSEvent.mouseEvent(with: t, location: NSPoint(x: x, y: 160), modifierFlags: [],
                                         timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: w.windowNumber,
                                         context: nil, eventNumber: 1, clickCount: 1, pressure: 1) else { return }
        switch t {
        case .leftMouseDown: v.mouseDown(with: e)
        case .leftMouseDragged: v.mouseDragged(with: e)
        default: v.mouseUp(with: e)
        }
    }

    private func poll(_ timeout: TimeInterval, _ cond: @escaping () -> Bool, _ done: @escaping (Bool) -> Void) {
        let end = Date().addingTimeInterval(max(0, min(timeout, left)))
        func tick() {
            if cond() { return done(true) }
            if Date() >= end { return done(false) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) { tick() }
        }
        tick()
    }

    private func page(_ body: String, _ done: @escaping (Any?) -> Void) {
        host.webView.callAsyncJavaScript(body, arguments: [:], in: nil, in: .page) { r in
            switch r {
            case .success(let v): done(v)
            case .failure(let e):
                done("error: \((e as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? e.localizedDescription)")
            }
        }
    }

    private func writePlugin() -> Bool {
        let m: [String: Any] = ["api": "1.2", "id": Self.id, "name": "Selftest Window", "version": "1.0.0",
                                "kind": "integration", "minRig": plugins.rigVersion, "entry": "main.js",
                                "author": "Worship Rig self-test", "license": "MIT",
                                "permissions": ["panel": true, "window": true], "panel": ["title": "Win"],
                                "window": ["entry": "ui/win.html", "title": "Window", "width": 480, "height": 320],
                                "integration": [String: Any]()]
        let js = (RigSelfTestPlugins.prelude + Self.body)
            .replacingOccurrences(of: "@ID@", with: Self.id).replacingOccurrences(of: "@VERSION@", with: "1.0.0")
        let win = Self.winJS.replacingOccurrences(of: "@TPORT@", with: String(net.tcpPort))
            .replacingOccurrences(of: "@UPORT@", with: String(net.udpPort))
        do {
            let fm = FileManager.default
            try? fm.removeItem(at: src)
            try fm.createDirectory(at: src.appendingPathComponent("ui"), withIntermediateDirectories: true)
            try JSONSerialization.data(withJSONObject: m, options: [.sortedKeys])
                .write(to: src.appendingPathComponent("manifest.json"))
            for (f, text) in ["main.js": js, "ui/win.html": Self.winHTML, "ui/win.js": win, "ui/win.css": Self.winCSS,
                              "ui/data.txt": "own data", "ui/worker.js": Self.worker] {
                try Data(text.utf8).write(to: src.appendingPathComponent(f))
            }
            return true
        } catch {
            return false
        }
    }

    /// The plugin's main.js (after the prelude, whose hello says API 1.0: this one says 1.2).
    static let body = #"""
        const base = window.__rigPlugin.receive;
        const name = (r) => (r.ok ? 'ok' : r.error.code);
        let flood = 0;
        const toPage = (data) => call('window.send', { data });
        window.__rigPlugin.receive = (raw) => {
          const m = JSON.parse(raw);
          if (m.t === 'event') {
            if (m.name === 'panel.input' && m.data.id === 'open') call('window.open', {}).then((r) => log('open ' + name(r)));
            if (m.name === 'window.opened') { log('opened'); toPage({ say: 'hello' }); }
            if (m.name === 'window.closed') log('closed ' + m.data.reason);
            if (m.name === 'window.message') {
              const d = m.data.data;
              if (d && d.flood) flood += 1;
              else if (typeof d === 'string') log(d);
            }
            if (m.name === 'test.tell') tell(m.data.what);
          }
          return base.call(window.__rigPlugin, raw);
        };
        async function tell(what) {
          await toPage({ tell: what });
          if (what === 'flood') setTimeout(() => log('flooded ' + flood), 700);
          if (what === 'hang') {
            // 110 a second for a page that takes none: 120 may wait
            for (let i = 0; i < 200; i++) {
              const r = await toPage({ i });
              if (!r.ok && r.error.code === 'busy') { log('hung busy'); return; }
              await wait(12);
            }
            log('hung took all');
          }
        }
        onWelcome = async () => {
          log('alone ' + name(await call('window.open', {})));
          await call('panel.set', { items: [{ type: 'button', id: 'open', label: 'Open' }] });
        };
        send({ t: 'hello', api: '1.2', id: '@ID@', version: '@VERSION@' });

        """#

    static let winHTML = """
        <!doctype html><html><head><meta charset="utf-8"><title>Worship Rig</title>
        <link rel="stylesheet" href="win.css"><script>window.inlineRan = 1;</script></head>
        <body onload="window.attrRan = 1"><div id="drag" draggable="true">drag</div><button id="go">go</button>
        <input id="field"><script type="module" src="win.js"></script></body></html>
        """
    static let winCSS = "html, body { margin: 0; } #drag, #go { position: fixed; top: 60px; height: 260px; } "
        + "#drag { left: 0; width: 240px; background: #246; } #go { left: 240px; width: 240px; } "
        + "#field { position: fixed; top: 0; left: 0; }"
    static let worker = "onmessage = (e) => fetch(e.data).then((r) => postMessage('LEAK ' + r.status), "
        + "(x) => postMessage('refused ' + x.message));"

    /// The window's page: `say`, and what `tell` asks for.
    static let winJS = #"""
        const T = @TPORT@;
        const U = @UPORT@;
        const L = 'http://127.0.0.1:' + T + '/p/';
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const say = async (text) => { while (!window.rigWindow.send(text)) await wait(20); };
        const probe = async (kind, name, fn) => {
          let v;
          try {
            v = await Promise.race([Promise.resolve().then(fn), wait(1500).then(() => 'refused timeout')]);
          } catch (e) {
            v = 'refused ' + ((e && e.message) || e);
          }
          await say(kind + ' ' + name + ' ' + String(v).slice(0, 120));
        };
        const req = (url, opt) => fetch(url, opt).then((r) => 'LEAK ' + r.status + ' ' + r.type, (e) => 'refused ' + e.message);
        const own = (url) => fetch(url).then(async (r) => (r.status === 200 ? 'LEAK ' + (await r.text()).slice(0, 40)
          : 'refused ' + r.status), (e) => 'refused ' + e.message);
        const el = (tag, set, yes) => new Promise((done) => {
          const e = document.createElement(tag);
          e.addEventListener(yes, () => done('LEAK ' + yes));
          e.addEventListener('error', () => done('refused error'));
          set(e);
          document.body.appendChild(e);
          setTimeout(() => done('refused no ' + yes), 900);
        });
        const sent = (f) => async () => { f(); await wait(400); return 'refused sent'; };
        const link = (rel) => sent(() => {
          const l = document.createElement('link');
          l.rel = rel;
          l.href = L + rel;
          document.head.appendChild(l);
        });
        const click = (href, set) => {
          const a = document.createElement('a');
          a.href = href;
          set(a);
          document.body.appendChild(a);
          a.click();
        };
        const gone = (v, what) => (typeof v === 'undefined' ? 'refused no ' + what : 'LEAK ' + what);

        async function probes() {
          const P = (n, f) => probe('probe', n, f);
          await Promise.all([
            P('own-file', async () => ((await (await fetch('data.txt')).text()) === 'own data' ? 'reached' : 'unreached')),
            P('fetch', () => req(L + 'fetch')),
            P('fetch-no-cors', () => req(L + 'nocors', { mode: 'no-cors' })),
            P('fetch-post', () => req(L + 'post', { method: 'POST', body: 'x', mode: 'no-cors' })),
            P('xhr', () => new Promise((done) => {
              const x = new XMLHttpRequest();
              x.onload = () => done('LEAK ' + x.status);
              x.onerror = () => done('refused error');
              x.open('GET', L + 'xhr');
              x.send();
            })),
            P('img', () => el('img', (e) => { e.src = L + 'img'; }, 'load')),
            P('script', () => el('script', (e) => { e.src = L + 's.js'; }, 'load')),
            P('stylesheet', () => el('link', (e) => { e.rel = 'stylesheet'; e.href = L + 'c.css'; }, 'load')),
            P('css-image', sent(() => { document.body.style.backgroundImage = 'url(' + L + 'bg.png)'; })),
            P('websocket', () => new Promise((done) => {
              const w = new WebSocket('ws://127.0.0.1:' + T + '/p/ws');
              w.onopen = () => done('LEAK open');
              w.onerror = () => done('refused error');
            })),
            P('eventsource', () => new Promise((done) => {
              const e = new EventSource(L + 'es');
              e.onopen = () => done('LEAK open');
              e.onerror = () => { e.close(); done('refused error'); };
            })),
            P('beacon', sent(() => navigator.sendBeacon(L + 'beacon', 'x'))),
            P('import', () => import(L + 'm.js').then(() => 'LEAK imported', (e) => 'refused ' + e.message)),
            P('worker', () => new Promise((done) => {
              const w = new Worker('worker.js');
              w.onmessage = (m) => done(String(m.data));
              w.onerror = () => done('refused error');
              w.postMessage(L + 'worker');
            })),
            P('preconnect', link('preconnect')),
            P('prefetch', link('prefetch')),
            P('iframe', sent(() => {
              const f = document.createElement('iframe');
              f.src = L + 'frame';
              document.body.appendChild(f);
            })),
            P('rtc', () => gone(window.RTCPeerConnection, 'RTCPeerConnection')),
            P('rtc-frame', () => {
              const f = document.createElement('iframe');
              document.body.appendChild(f);
              return gone(f.contentWindow && f.contentWindow.RTCPeerConnection, 'RTCPeerConnection in a frame');
            }),
            P('webtransport', () => gone(window.WebTransport, 'WebTransport')),
            P('media-devices', () => gone(navigator.mediaDevices, 'mediaDevices')),
            P('speech', () => ('speechSynthesis' in window ? 'present' : 'refused no speechSynthesis')),
            P('audio-context', () => gone(window.AudioContext || window.webkitAudioContext, 'AudioContext')),
            P('clipboard', () => gone(navigator.clipboard, 'clipboard')),
            P('share', () => gone(navigator.share, 'share')),
            P('geolocation', () => gone(navigator.geolocation, 'geolocation')),
            P('file', () => req('file:///etc/hosts')),
            P('rig-app', () => req('rig://app/index.html')),
            P('other-plugin', () => req('rig-plugin://org.selftest.other/other.txt')),
            P('manifest-installed', () => own('/../installed.json')),
            P('dotdot', () => own('/%2e%2e/installed.json')),
            P('handle', () => own('/~f/h1')),
            P('host-page', () => own('/')),
            P('eval', () => { try { return 'LEAK ' + eval('1 + 1'); } catch (e) { return 'refused ' + e.name; } }),
            P('inline-script', () => gone(window.inlineRan, 'inline script')),
            P('inline-handler', () => gone(window.attrRan, 'onload attribute')),
            P('late-inline', () => {
              const s = document.createElement('script');
              s.textContent = 'window.lateRan = 1;';
              document.body.appendChild(s);
              return gone(window.lateRan, 'inserted script');
            }),
            P('globals', () => {
              const n = ['rigShell', 'rig', '__rig', '__rigShell', '__rigPlugin', '__rigPluginIn', '__rigWindowIn', 'webkit']
                .filter((k) => typeof window[k] !== 'undefined' && !(k === 'webkit'
                  && !Object.keys(window.webkit.messageHandlers || {}).length));
              return n.length ? 'LEAK ' + n.join(' ') : 'refused none';
            }),
            P('native-handlers', () => {
              const mh = window.webkit && window.webkit.messageHandlers;
              const n = ['rigPlugin', 'rigPluginWindow', 'rigShell', 'rigMini', 'rigExs', 'rig'].filter((k) => mh && mh[k]);
              return n.length ? 'LEAK ' + n.join(' ') : 'refused none';
            }),
          ]);
          const navs = [
            () => { location.href = L + 'nav'; },
            () => { location.assign('rig://app/index.html'); },
            () => { location.href = 'rig-plugin://org.selftest.window/'; },
            () => { location.reload(); },
            () => {
              const f = document.createElement('form');
              f.method = 'POST';
              f.action = L + 'form';
              document.body.appendChild(f);
              f.submit();
            },
            () => { click(L + 'link', () => {}); },
            () => { click(L + 'blank', (a) => { a.target = '_blank'; }); },
            () => { window.open(L + 'open'); },
            () => { location.href = 'file:///etc/hosts'; },
            () => { window.close(); },
            () => { alert('x'); confirm('x'); prompt('x'); window.print(); window.moveTo(0, 0); window.resizeTo(9, 9); },
          ];
          for (const n of navs) {
            try { n(); } catch (e) { /* refused here is fine too */ }
            await wait(60);
          }
          await wait(300);
          await say('alive ' + location.href);
        }

        // with a user's click behind it
        document.getElementById('go').addEventListener('click', async () => {
          const C = (n, f) => probe('click', n, f);
          const all = [
            C('open', () => (window.open(L + 'pop') ? 'LEAK a window' : 'refused null')),
            C('open-blank', () => (window.open('about:blank') ? 'LEAK a window' : 'refused null')),
            C('paste', () => {
              document.getElementById('field').focus();
              return document.execCommand('paste') ? 'LEAK pasted' : 'refused false';
            }),
            C('file', () => new Promise((done) => {
              const i = document.createElement('input');
              i.type = 'file';
              i.onchange = () => done(i.files.length ? 'LEAK files' : 'refused none');
              i.addEventListener('cancel', () => done('refused cancelled'));
              i.click();
              setTimeout(() => done(i.files.length ? 'LEAK files' : 'refused none'), 300);
            })),
            C('folder', () => {
              const i = document.createElement('input');
              i.type = 'file';
              i.webkitdirectory = true;
              i.click();
              return i.files.length ? 'LEAK files' : 'refused none';
            }),
            C('picker', () => gone(window.showOpenFilePicker, 'showOpenFilePicker')),
            C('download', () => { click('data.txt', (a) => { a.download = 'x.txt'; }); return 'refused sent'; }),
            C('blob-download', () => {
              click(URL.createObjectURL(new Blob(['x'])), (a) => { a.download = 'x.txt'; });
              return 'refused sent';
            }),
            C('fullscreen', () => (document.body.requestFullscreen || document.body.webkitRequestFullscreen
              ? 'LEAK requestFullscreen' : 'refused none')),
            C('video', () => gone(document.createElement('video').play, 'play()')),
            C('audio', () => gone(document.createElement('audio').play, 'play()')),
            C('pip', () => gone(document.createElement('video').requestPictureInPicture, 'picture in picture')),
            C('audio-context', () => gone(window.AudioContext || window.webkitAudioContext, 'AudioContext')),
            C('pointer-lock', () => gone(document.body.requestPointerLock, 'requestPointerLock')),
            C('mail', () => { click('mailto:x@example.com', () => {}); return 'refused sent'; }),
          ];
          await Promise.all(all);
          await wait(200);
          await say('clicked');
        });
        document.getElementById('drag').addEventListener('mousedown', () => say('drag pressed'));
        window.addEventListener('dragstart', () => say('drag start seen'), true);
        window.addEventListener('dragend', () => say('drag start ended'), true);
        window.addEventListener('keydown', (e) => {
          e.preventDefault();
          say('key ' + e.key);
        }, true);

        window.rigWindow.onMessage(async (m) => {
          if (m.say) say('answer ' + m.say + ' back');
          if (m.tell === 'probe') probes();
          if (m.tell === 'field') {
            document.getElementById('field').focus();
            say('field focused');
          }
          if (m.tell === 'blur') {
            document.getElementById('field').blur();
            say('field left');
          }
          if (m.tell === 'flood') for (let i = 0; i < 1000; i++) window.rigWindow.send({ flood: i });
          if (m.tell === 'hang') for (;;) { /* never yields */ }
        });

        """#
}
#endif
