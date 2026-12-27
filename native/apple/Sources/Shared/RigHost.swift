// RigHost: owns the core engine (rig_engine*), the WKWebView, and the glue between them. UNBUILT on Linux.
//
//   page JS --webkit.messageHandlers.rig--> RigBridgeHandler --JSON--> rig_post()            (main thread)
//   core event callback (control thread) --> pending batch --main--> window.__rigNative.receive([...])
//   core --rig_host vtable--> RigAudio (AUHAL/RemoteIO, C render callback) and RigMIDI (CoreMIDI)
//
//   page JS --webkit.messageHandlers.rigShell {m}--> RigShellRouter --> RigLibrary / RigInfo / RigFiles / RigSamples
//            (window.rig, lane N0: the JS is app/js/native-shell/*.js, injected at document start by RigShellScripts)
//
// What this deliberately does not do yet (native/docs/lanes/NATIVE-GAPS.md lanes N1-N9): the rest of
// window.rig (backupNow / latestBackup / onMenu / getInfo / saveText / My Samples + folders / My Pads exist;
// the GarageBand importer is lane N6b's RigImporter, the update check lane N9's RigUpdate). The menu bar, quit path
// and keep-awake are lane N5's (RigMenus, RigApp, RigAppDelegate, RigPower); menu-bar mode, the popover and Open at
// login lane N7's (RigMenuBar, RigLoginItem); global shortcuts lane N8's (RigHotkeys).
import Foundation
import SwiftUI
import WebKit

final class RigHost: NSObject, ObservableObject {
    private(set) var engine: OpaquePointer?
    let webView: WKWebView
    /// Lane N7: the popover's web view uses this one too (RigMenuBar.ensureMiniView).
    let scheme: RigSchemeHandler
    private let bridge: RigBridgeHandler
    private let navigation: RigNavigationDelegate
    let library: RigLibrary
    /// window.rig.saveText, WKDownloads and the open panel (lane N3, RigFiles.swift).
    let files: RigFiles
    /// The Mac command bus and the browser remote (remote lane, D45, RigBus.swift).
    let bus: RigBus
    /// My Samples (the launch scan, rescanUserSamples) and the folder members (lane N2, RigSamples.swift).
    let samples: RigSamples
    /// My Pads: the pad folder, choosePadFolder / listPads (lane N4, RigPads.swift).
    let pads: RigPads
    /// The window's visibility, the quit path and Reload Window (lane N5, RigApp.swift).
    let app: RigApp
    #if os(macOS)
    /// Menu-bar mode, the popover and Open at login (lane N7, RigMenuBar.swift / RigLoginItem.swift).
    let menuBar: RigMenuBar
    /// Global shortcuts: Carbon hot keys for the page's 60-hotkeys.js (lane N8, RigHotkeys.swift).
    let hotkeys: RigHotkeys
    /// The GarageBand / Logic importer: its hidden page, scoped primitives and converter (lane N6b, RigImporter.swift).
    let importer: RigImporter
    /// Audio Unit instruments (AUHOST, D90, RigAudioUnits.swift).
    let audioUnits: RigAudioUnits
    /// Plugins (lane PL2, RigPlugins.swift). PLUGINS21 (2.1, D65): made at every Mac launch (not in the self-test,
    /// which makes its own); the developer switch now gates only the Web Inspector (PLUGFOLDER, D66).
    private(set) var plugins: RigPlugins?
    /// Lane PL3: the importer kind (grants, fs, streams, staging, commit, convert), made with `plugins` only.
    private(set) var pluginImports: RigPluginImports?
    /// Lane PL7: the integration kind (rig.get / rig.subscribe, the net broker); with the switch on only.
    private(set) var pluginIntegrations: RigPluginIntegrations?
    /// PLAYNOTES (2.2): a plugin's notes (`play`, plugin API 1.1), made with `plugins`.
    private(set) var pluginPlay: RigPluginPlay?
    private(set) var pluginKeys: RigPluginHearing?
    let pageClock = RigPageClock() // FULLER (D82)
    private(set) var pluginPanels: RigPluginPanels?
    /// PAUSEKEY (D116): the Mac's play/pause key and Now Playing, while a plugin plays
    private(set) var pluginNowPlaying: RigPluginNowPlaying?
    private(set) var pluginSetlist: RigPluginSetlist?
    private(set) var pluginSongs: RigPluginSongs?
    private(set) var pluginPacks: RigPluginPacks?
    private(set) var pluginWindows: RigPluginWindows?
    private(set) var pluginSounds: RigPluginSounds?
    private(set) var pluginSurround: RigPluginSurround?
    #endif
    /// window.rig's message handler (`rigShell`); WeakReplyHandler holds it weakly, so the host keeps it.
    private let shellRouter: RigShellRouter
    #if os(macOS)
    /// The update check: the fetch, the cache and opening a release in the browser (lane N9, RigUpdate.swift).
    let update: RigUpdate
    #endif
    private(set) var audio: RigAudio!
    private(set) var midi: RigMIDI!
    private var lifecycle: RigLifecycle?
    /// Self-test mode (RigSelfTest.swift, E4): observation hooks, a non-persistent data store and the null output
    /// instead of RigAudio. nil in the normal app.
    let selfTest: RigSelfTestHooks?
    private let sinkLock = NSLock()
    private var nullSink: OpaquePointer? // rig_apple_null_sink*, self-test only; guarded by sinkLock
    private var nullSinkStarts = 0
    private var nullSinkClosed = false // set by stopNullSink(closing:): no audio_start may start another (E4 review E5)

    // C strings handed to rig_config / rig_host must outlive the engine.
    private var keep: [UnsafeMutablePointer<CChar>] = []
    private var hostPtr = UnsafeMutablePointer<rig_host>.allocate(capacity: 1)

    // event pump (core control thread -> main thread, one evaluateJavaScript per turn)
    private let pumpLock = NSLock()
    private var pending: [String] = []
    private var flushScheduled = false

    init(selfTest: RigSelfTestHooks? = nil) {
        // Phase 1 of a class init must not read `self` (scheme, bridge) before super.init: build locals first
        // (SETUP_REVIEW S1).
        self.selfTest = selfTest
        let conf = WKWebViewConfiguration()
        let schemeHandler = RigSchemeHandler(root: RigPaths.appDir, docs: RigPaths.docsDir)
        let bridgeHandler = RigBridgeHandler()
        let navDelegate = RigNavigationDelegate()
        let libraryHandler = RigLibrary()
        let filesHandler = RigFiles()
        let busHandler = RigBus()
        let samplesHandler = RigSamples()
        let padsHandler = RigPads()
        let appHandler = RigApp()
        #if os(macOS)
        let menuBarHandler = RigMenuBar()
        let hotkeysHandler = RigHotkeys()
        let importerHandler = RigImporter()
        let audioUnitsHandler = RigAudioUnits()
        audioUnitsHandler.showsWindows = selfTest == nil
        #endif
        let router = RigShellRouter()
        router.register(libraryHandler)
        let infoHandler = RigInfo()
        infoHandler.padsRoot = { [weak padsHandler] in padsHandler?.root?.path } // lane N4: the D11 pad check
        router.register(infoHandler)
        router.register(filesHandler)
        router.register(busHandler)
        router.register(samplesHandler)
        router.register(padsHandler)
        router.register(appHandler)
        #if os(macOS)
        router.register(menuBarHandler)
        menuBar = menuBarHandler
        router.register(hotkeysHandler)
        hotkeys = hotkeysHandler
        router.register(importerHandler) // lane N6b: window.rig.garageBand* (80-importer.js)
        importer = importerHandler
        router.register(audioUnitsHandler)
        audioUnits = audioUnitsHandler
        if selfTest != nil { // the self-test never touches Ryan's setting, the Dock, the menu bar or the login item
            menuBarHandler.persist = false
            menuBarHandler.managesApp = false
        }
        #endif
        shellRouter = router
        scheme = schemeHandler
        bridge = bridgeHandler
        navigation = navDelegate
        library = libraryHandler
        files = filesHandler
        bus = busHandler
        if selfTest != nil { busHandler.persist = false } // the self-test never reads or writes the remote setting
        samples = samplesHandler
        pads = padsHandler
        if selfTest != nil { padsHandler.persist = false } // the self-test never reads or writes the saved folder
        app = appHandler
        #if os(macOS)
        let updateHandler = RigUpdate()
        if selfTest != nil { // lane N9: never Ryan's cached result, never a browser (the step points it at a file)
            updateHandler.persist = false
            updateHandler.opensBrowser = false
            updateHandler.launchDelayMs = 600_000 // no automatic check during the run: the step's Check now is the one
            updateHandler.installsSelf = false // AUTOUPDATE: the run never quits or replaces the app
        }
        router.register(updateHandler)
        update = updateHandler
        #endif
        conf.setURLSchemeHandler(schemeHandler, forURLScheme: RigSchemeHandler.scheme)
        let ucc = WKUserContentController()
        if let hooks = selfTest {
            // E4: nothing of the run survives it (no localStorage left in the app's real data store), and the page
            // hook is the first document-start script, so it sees errors thrown by everything after it
            conf.websiteDataStore = .nonPersistent()
            schemeHandler.onStatus = { url, status in hooks.httpStatus?(url, status) }
            libraryHandler.autoOffer = false
            libraryHandler.persistAnswer = false
            ucc.add(RigSelfTestMessageHandler(hooks), name: "rigSelfTest")
            ucc.addUserScript(WKUserScript(source: RigSelfTestScripts.pageHook, injectionTime: .atDocumentStart,
                                           forMainFrameOnly: true))
        }
        ucc.add(WeakScriptHandler(bridgeHandler), name: "rig")
        ucc.addScriptMessageHandler(WeakReplyHandler(router), contentWorld: .page, name: "rigShell")
        let shellScript = RigShellScripts.documentStart(appDir: RigPaths.appDir, config: RigHost.shellConfig)
        ucc.addUserScript(WKUserScript(source: shellScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        conf.userContentController = ucc
        conf.preferences.javaScriptCanOpenWindowsAutomatically = false
        // lane N5 (1.x backgroundThrottling:false): a hidden / minimised / occluded window keeps its timers and bus
        // publishes running (macOS 14+ / iOS 17+, within the deployment targets). iOS still suspends a background
        // app's WebContent [U]; the audio is native, so only UI state lags there.
        conf.preferences.inactiveSchedulingPolicy = WKPreferences.InactiveSchedulingPolicy.none
        #if os(iOS)
        conf.allowsInlineMediaPlayback = true
        #endif
        let wv = WKWebView(frame: .zero, configuration: conf)
        #if DEBUG
        wv.isInspectable = true // Safari > Develop > <device> > Worship Rig
        #endif
        // lane N5: 1.x's View › Toggle DevTools, in a Release build: `defaults write com.ryanmye.worshiprig.native
        // RigInspectable -bool true`, relaunch, then Safari › Develop › <this Mac> › Worship Rig
        if UserDefaults.standard.bool(forKey: "RigInspectable") { wv.isInspectable = true }
        #if os(iOS)
        wv.scrollView.pinchGestureRecognizer?.isEnabled = false // WEBKIT_AUDIT 6: inputs < 16 px zoom the page
        wv.scrollView.bounces = false
        #endif
        wv.navigationDelegate = navDelegate
        wv.uiDelegate = navDelegate // target=_blank / window.open (RigNavigation)
        webView = wv
        super.init()
        bridge.host = self
        navigation.host = self
        library.host = self
        files.host = self
        bus.host = self
        samples.host = self
        pads.host = self
        app.host = self
        app.start()
        #if os(macOS)
        menuBar.host = self
        menuBar.start() // after bus and app have their host: it joins the hub and takes onVisibility
        hotkeys.host = self
        pageClock.host = self
        shellRouter.register(pageClock)
        importer.host = self
        audioUnits.host = self
        // lane PL2: the developer switch is read once, here (the self-test turns plugins on in its own step, on a
        // temporary root: enableSelfTestPlugins). PLUGINS21: plugins for everyone, with the catalogue
        if selfTest == nil,
           let p = RigPlugins.make(decision: RigPlugins.launchDecision, root: RigPaths.pluginsDir, persist: true) {
            attachPlugins(p)
            let c = RigPluginCatalogHost(plugins: p, persist: true)
            c.host = self
            c.updatesEnabled = { [weak self] in self?.update.enabled ?? false }
            p.catalog = c
            update.onCheck = { [weak c] in c?.refresh(reason: "daily check") }
        }
        // lane PL8: WebKit's visibility-based process suppression off for the main page while the remote is on or a
        // plugin runs (RigPower `page`; PL8-LANE.md "Host fix design")
        // (skeptic S9: on `conf.preferences`, the object the web view was made with. WebKit copies the configuration
        // shallowly, so `webView.configuration.preferences`, the way before S9, reaches the same object: the
        // self-test's readback through it shows the switch. A clearer reference, not a different object [PL8B,
        // skeptic R2-5]. S8: logged at launch and on every edge, so any log shows whether the switch was there)
        let prefs = conf.preferences
        var edges = 0
        RigPower.shared.onPageAwake = { on in
            let applied = Self.setProcessSuppression(prefs, !on)
            NSLog("rig host: page hold %@ (%@): WebKit process suppression %@, %@", on ? "on" : "off",
                  edges == 0 ? "launch" : "edge \(edges)", on ? "off" : "on",
                  applied ? "set" : "not set (WebKit has no \(Self.processSuppressionSPI))")
            edges += 1
        }
        #endif
        // lane N5: the display stays awake while the app runs (1.x powerSaveBlocker 'prevent-display-sleep')
        RigPower.shared.take(.display)
        RigPaths.ensureDirectories()
        audio = RigAudio(host: self)
        infoHandler.output = { [weak self] done in self?.audio?.outputState(done) ?? done([:]) } // CHECK (D111)
        midi = RigMIDI(host: self)
        createEngine()
        pads.restore() // lane N4: RIG_PADS_DIR or the saved folder, to the core before the page's first listPads
        lifecycle = RigLifecycle(host: self)
        // lane N2: the core gets the My Samples manifest before the page's first `get instruments` (RigSamples waits
        // at most launchWait, then the page loads anyway and is asked to rescan when the scan lands)
        samples.launchScan { [weak self] in
            self?.loadUI()
            #if os(macOS)
            self?.plugins?.launch() // lane PL2: enabled integrations start once the engine and the page are going
            #endif
        }
        bus.restore() // the remote on, if Settings › Remote left it on (D34: off by default)
    }

    /// View › Reload Window (lane N5, RigApp.reloadWindow): a fresh load of the UI, which pageDidCommit releases as
    /// any reload (panic, `rec stop`). loadUI, not webView.reload(): after the crash page the URL is not ours.
    #if os(macOS)
    private func attachPlugins(_ p: RigPlugins, pageAPI: Bool = true) {
        p.host = self
        shellRouter.register(p)
        plugins = p
        // lane PL4: window.rig.plugins (Settings › Plugins; PLUGINS21: every Mac launch); this runs before the
        // page's first load (init), so its first document has it. The self-test's mid-run host doesn't add it (its
        // `plugins-ui` row evaluates the same file into the page it checks)
        if pageAPI, let src = RigPlugins.pageAPIScript() {
            webView.configuration.userContentController.addUserScript(
                WKUserScript(source: src, injectionTime: .atDocumentStart, forMainFrameOnly: true))
            p.pageListens = true
        }
        let imp = RigPluginImports(plugins: p) // lane PL3
        shellRouter.register(imp)
        pluginImports = imp
        let integ = RigPluginIntegrations(plugins: p) // lane PL7 (after PL3: it chains PL3's grantsFor / runEvent)
        shellRouter.register(integ)
        pluginIntegrations = integ
        let play = RigPluginPlay(plugins: p) // PLAYNOTES (after PL7: it chains runEvent too)
        shellRouter.register(play)
        pluginPlay = play
        let keys = RigPluginHearing(plugins: p) // AFTERGLOW (API 1.7): the player's notes, for a plugin that may (chains runEvent)
        shellRouter.register(keys)
        pluginKeys = keys
        let panels = RigPluginPanels(plugins: p) // PANELS (2.2): plugin tabs in Perform's sidebar (chains runEvent)
        shellRouter.register(panels)
        pluginPanels = panels
        let windows = RigPluginWindows(plugins: p) // WINDOW (API 1.2): a plugin's own window (chains runEvent)
        shellRouter.register(windows)
        pluginWindows = windows
        let sounds = RigPluginSounds(plugins: p) // SOUNDS (API 1.2): a plugin's recordings (chains runEvent)
        shellRouter.register(sounds)
        pluginSounds = sounds
        p.updateWaits = { [weak play, weak sounds, weak windows, weak imp] id in // PLUGAUTO (D80), 2.14: and why
            let on = Set(play?.playing.keys.map { $0 } ?? []).union(sounds?.playing.filter { !$0.value.ids.isEmpty }.keys.map { $0 } ?? [])
            var out: [String] = []
            if windows?.windows[id] != nil { out.append("window") }
            if imp?.runs[id].map({ !$0.ended }) == true { out.append("import") }
            if on.contains(id) { out.append("plays") }
            if on.contains(where: { $0 != id }) { out.append("others") }
            return out
        }
        p.updateBusy = { [weak p] id in p?.updateWaits?(id).isEmpty == false }
        // PLUGCARD (D81): the popover's cards follow what plays
        play.sounding = { [weak panels] id, why in panels?.sounding(id, why) }
        sounds.sounding = { [weak panels] id, why in panels?.sounding(id, why) }
        let key = RigPluginNowPlaying(panels: panels, play: play, sounds: sounds) // PAUSEKEY (D116)
        panels.nowPlaying = key
        windows.used = { [weak key] id in key?.used(id) }
        integ.used = { [weak key] id in key?.used(id) }
        pluginNowPlaying = key
        play.underChanged = { [weak sounds] id, on in sounds?.underChanged(id, on) }
        let around = RigPluginSurround(plugins: p) // SURROUND (API 1.4): surround.set, surround.changed
        shellRouter.register(around)
        pluginSurround = around
        let packs = RigPluginPacks(plugins: p) // PLUGSOUNDS (API 1.6): the sampled sounds a plugin brings
        shellRouter.register(packs)
        pluginPacks = packs
        pluginSetlist = RigPluginSetlist(plugins: p) // SETLIST (API 1.1): setlist.set / setlist.undo
        pluginSongs = RigPluginSongs(plugins: p) // SONGMAKE (API 1.4): songs.*, instruments.find
    }

    /// The self-test's `plugins-*` step (RigSelfTestPlugins.swift): plugins on, mid-run, over a temporary store that
    /// touches no UserDefaults, no Web Inspector, and the given (shorter) limits. Once per run.
    func enableSelfTestPlugins(root: URL, limits: RigPluginLimits) -> RigPlugins? {
        guard selfTest != nil else { return nil }
        if let p = plugins { return p }
        let p = RigPlugins(store: RigPluginStore(root: root, persist: false), autoStart: false, limits: limits)
        p.inspectable = false
        // PLUGINS21: the self-test installs its unsigned copy of plugins/setflow (com.ryanmye.setflow) from a folder,
        // as a developer would before signing; the reserved-id rule is tested in the plugin unit tests
        p.store.reservedIdPolicy = { _, _ in nil }
        attachPlugins(p, pageAPI: false)
        return p
    }
    #endif

    func reloadPage() {
        loadUI()
    }

    private func loadUI() {
        let url = URL(string: "\(RigSchemeHandler.scheme)://\(RigSchemeHandler.host)/index.html")!
        webView.load(URLRequest(url: url))
    }

    /// What a page leaves behind in the core when it goes: its held notes and pedal, and its recording.
    private static let releasePage = Data(#"[{"v":1,"op":"play","e":"panic"},{"v":1,"op":"rec","action":"stop"}]"#.utf8)

    /// The web content process died (SETUP_REVIEW 27a). The core keeps running; the dead page can no longer release
    /// its notes or stop its recording, so do that here, drop events addressed to the dead page, and load the UI again.
    func webContentDidTerminate(loop: Bool) {
        pumpLock.lock()
        pending.removeAll()
        pumpLock.unlock()
        post(Self.releasePage)
        bus.pageGone() // the remote shows "Waiting for the Mac" until the reloaded page publishes (UI skeptic S6)
        #if os(macOS)
        hotkeys.pageGone() // lane N8: no page to take a press; nothing stays swallowed system-wide
        #endif
        if loop {
            webView.loadHTMLString(RigNavigationDelegate.crashLoopHTML, baseURL: nil)
        } else {
            loadUI() // reload() is unreliable here: webView.url may be nil after a termination
        }
    }

    /// NMA review O5 (lane N0): every main-frame load (a reload such as Settings › My Samples "Reload", the crash
    /// reload, the first load) gets the same release as a crash: the core outlives the page, and the new page's
    /// controller cannot release notes, a pedal or a recording the old one held. `play panic` keeps the drone
    /// (ENGINE_CONTRACT allNotesOff); `rec stop` with nothing recording is a no-op (SHELL.md "Recording ownership":
    /// a reload stops the recording, as a 1.x reload did). The pump queue is NOT dropped here: didCommit can arrive
    /// after the new page has already posted `hello`, whose reply must not be lost. The page side does its own
    /// allNotesOff after `hello` (skeptic NMA F1); this is the native belt.
    func pageDidCommit() {
        post(Self.releasePage)
        bus.pageCommitted()
        #if os(macOS)
        pageClock.pageCommitted()
        hotkeys.pageCommitted() // lane N8: another document's hot keys go (the new page mirrors its own)
        pluginIntegrations?.pageReloaded() // SETFLOWTEST: the new document watches nothing for integrations yet
        pluginPlay?.pageReloaded() // PLAYNOTES: the new document has no play session; the core released the notes
        pluginKeys?.pageReloaded() // AFTERGLOW: nobody listens there yet
        pluginSounds?.pageReloaded() // SOUNDS: and stopped the recordings
        #endif
    }

    deinit {
        audio?.stop()
        stopNullSink()
        rig_destroy(engine)
        hostPtr.deallocate()
        keep.forEach { free($0) }
    }

    /// window.__rigShellConfig for app/js/native-shell/00-core.js (which also parks early native -> JS deliveries in
    /// `__rigNative.queue` for webkitTransport()). Lane N5: on the Mac the menu bar binds ⌘. ⌘E ⌘R ⌘⇧F (RigMenus), so
    /// the page leaves them alone (a press acts once); the iPad keeps them in the page. Both hold the display awake
    /// (RigPower `display`), so the controller asks for no navigator.wakeLock.
    static var shellConfig: [String: Any] {
        #if os(macOS)
        let menuOwnsShortcuts = true
        #else
        let menuOwnsShortcuts = false
        #endif
        return ["platform": platformName, "menuOwnsShortcuts": menuOwnsShortcuts, "keepsAwake": true]
    }

    static var platformName: String {
        #if os(macOS)
        return "macos"
        #else
        return "ipados"
        #endif
    }

    // MARK: engine creation

    private func cstr(_ s: String) -> UnsafePointer<CChar> {
        let p = strdup(s)!
        keep.append(p)
        return UnsafePointer(p)
    }

    #if os(macOS)
    /// FULLER (D83): what one song's own samples may take when they alone pass the 700 MB cache: the core's 1050 MB on a
    /// Mac with 8 GB, a tenth of the memory above that (1638 MB with 16 GB), 3 GB at most.
    static func songMemoryMB(physical: UInt64) -> UInt32 {
        UInt32(min(3072, max(1050, physical / 1_048_576 / 10)))
    }
    #endif

    private func createEngine() {
        var cfg = rig_config()
        rig_config_init(&cfg)
        cfg.struct_size = UInt32(MemoryLayout<rig_config>.size)
        cfg.mode = RIG_MODE_REALTIME
        #if os(iOS)
        cfg.profile = RIG_PROFILE_IPAD
        #else
        cfg.profile = RIG_PROFILE_DESKTOP
        cfg.cache_hard_mb = Self.songMemoryMB(physical: ProcessInfo.processInfo.physicalMemory)
        #endif
        cfg.app_dir = cstr(RigPaths.appDir.path)
        cfg.recordings_dir = cstr(RigPaths.recordingsDir.path)
        cfg.on_event = { user, json, len in
            guard let user, let json else { return }
            let host = Unmanaged<RigHost>.fromOpaque(user).takeUnretainedValue()
            let bytes = UnsafeRawPointer(json).assumingMemoryBound(to: UInt8.self)
            let text = String(decoding: UnsafeBufferPointer(start: bytes, count: len), as: UTF8.self)
            host.enqueue(text)
        }
        cfg.event_user = Unmanaged.passUnretained(self).toOpaque()
        cfg.on_log = { _, level, msg in
            if let msg { NSLog("rig[%d] %@", level, String(cString: msg)) }
        }

        var host = rig_host()
        host.struct_size = UInt32(MemoryLayout<rig_host>.size)
        host.user = Unmanaged.passUnretained(self).toOpaque()
        host.audio_start = { user, deviceId, latency, channels in
            RigHost.from(user).audioStart(deviceId: deviceId.map { String(cString: $0) }, latency: latency,
                                          channels: channels, bufferFrames: 0)
        }
        // T00c D2 (UNBUILT here): the core prefers this over audio_start; it carries `audio {bufferFrames}`
        host.audio_start_frames = { user, deviceId, latency, channels, frames in
            RigHost.from(user).audioStart(deviceId: deviceId.map { String(cString: $0) }, latency: latency,
                                          channels: channels, bufferFrames: frames)
        }
        host.audio_stop = { user in RigHost.from(user).audioStop() }
        host.audio_list_devices = { _, buf, cap in
            guard let buf else { return rig_apple_audio_list_devices(nil, 0) }
            return RigAudio.listDevices(into: buf, cap: cap)
        }
        host.midi_listen = { user, idsJson in
            guard let idsJson else { return }
            RigHost.from(user).midi.listen(idsJSON: String(cString: idsJson))
        }
        host.midi_send = { user, port, bytes, len, hostNs in
            guard let port, let bytes else { return }
            RigHost.from(user).midi.send(port: String(cString: port), bytes: bytes, count: len, hostTimeNs: hostNs)
        }
        host.decode_file = { user, path, out in
            guard let path, let out else { return -1 }
            return rig_apple_decode_file(user, path, out)
        }
        host.free_decoded = { user, audio in
            guard let audio else { return }
            rig_apple_free_decoded(user, audio)
        }
        host.host_time_ns = { user in rig_apple_host_time_ns(user) }
        // SOUNDS (D71): the plugins' recordings are decoded in pieces as they play
        host.stream_open = { user, path, out in rig_apple_stream_open(user, path, out) }
        host.stream_read = { user, cookie, out, frames in rig_apple_stream_read(user, cookie, out, frames) }
        host.stream_seek = { user, cookie, frame in rig_apple_stream_seek(user, cookie, frame) }
        host.stream_close = { user, cookie in rig_apple_stream_close(user, cookie) }
        hostPtr.initialize(to: host)
        cfg.host = UnsafePointer(hostPtr)

        var status = RIG_OK
        engine = rig_create(&cfg, &status)
        if engine == nil {
            NSLog("rig_create failed: %@", String(cString: rig_status_string(status))) // %@: Swift String (S2)
        }
        #if os(macOS)
        if let engine { audioUnits.install(into: engine) }
        #endif
    }

    #if os(macOS)
    /// Lane PL8: WebKit's visibility-based process suppression for `p`'s pages (WKPreferences SPI
    /// `_setPageVisibilityBasedProcessSuppressionEnabled:`; no public API: `inactiveSchedulingPolicy` doesn't cover
    /// it). Called only when WebKit answers to it, as RigPluginRunner's switches. false = this WebKit has no such
    /// switch (the caller logs it): the page stays as WebKit has it, and remote-host's governor over-refuses as before
    /// (the self-test's governor, flood and gate rows FAIL then: skeptic S5). One of the WebKit SPIs the app uses
    /// (DECISIONS.md D37).
    @discardableResult
    static func setProcessSuppression(_ p: WKPreferences, _ on: Bool) -> Bool {
        typealias SetBool = @convention(c) (AnyObject, Selector, Bool) -> Void
        let sel = NSSelectorFromString(processSuppressionSPI)
        guard p.responds(to: sel), let imp = p.method(for: sel) else { return false }
        unsafeBitCast(imp, to: SetBool.self)(p, sel, on)
        return true
    }

    static let processSuppressionSPI = "_setPageVisibilityBasedProcessSuppressionEnabled:"
    #endif

    static func from(_ user: UnsafeMutableRawPointer?) -> RigHost {
        Unmanaged<RigHost>.fromOpaque(user!).takeUnretainedValue()
    }

    // MARK: output device (rig_host.audio_start / audio_stop, on the core's device thread)

    fileprivate func audioStart(deviceId: String?, latency: Double, channels: UInt32, bufferFrames: UInt32) {
        guard selfTest != nil else {
            return audio.start(deviceId: deviceId, latency: latency, channels: channels, bufferFrames: bufferFrames)
        }
        // E4 self-test: no device (the CI runner has none). The null output reports itself to the core and renders
        // on its own thread at 48 kHz; a restart (audio_stop then audio_start) replaces it.
        guard let e = engine else { return }
        sinkLock.lock()
        defer { sinkLock.unlock() }
        guard !nullSinkClosed else { return } // the run is ending: the process exits next (RigSelfTestRunner.finish)
        if let old = nullSink { rig_apple_null_sink_stop(old, 0) }
        nullSink = rig_apple_null_sink_start(e, 48000, channels, bufferFrames)
        nullSinkStarts += 1
    }

    fileprivate func audioStop() {
        guard selfTest != nil else { return audio.stop() }
        stopNullSink(report: true)
    }

    /// Self-test: stop the null output (joins its thread: no rig_render after this returns). `closing`: also refuse
    /// every later audio_start, so a restart the core issues on its device thread while the runner exits cannot
    /// start rendering again under exit()'s static destructors.
    func stopNullSink(report: Bool = false, closing: Bool = false) {
        sinkLock.lock()
        defer { sinkLock.unlock() }
        if closing { nullSinkClosed = true }
        if let s = nullSink { rig_apple_null_sink_stop(s, report ? 1 : 0) }
        nullSink = nil
    }

    /// Self-test: what the null output has rendered (zeros when it is not running).
    func nullSinkStats() -> (frames: UInt64, errors: UInt64, late: UInt64, starts: Int) {
        sinkLock.lock()
        defer { sinkLock.unlock() }
        guard let s = nullSink else { return (0, 0, 0, nullSinkStarts) }
        return (rig_apple_null_sink_frames(s), rig_apple_null_sink_errors(s), rig_apple_null_sink_late(s),
                nullSinkStarts)
    }

    /// Self-test: peak |sample| on the null output since the last reset.
    func nullSinkPeak(reset: Bool) -> Float {
        sinkLock.lock()
        defer { sinkLock.unlock() }
        guard let s = nullSink else { return 0 }
        return rig_apple_null_sink_peak(s, reset ? 1 : 0)
    }

    // MARK: JS -> core

    /// One BRIDGE v1 message or array, JSON bytes. Processed FIFO by the core's control queue.
    func post(_ data: Data) {
        guard let engine else { return }
        data.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return }
            let s = rig_post(engine, base.assumingMemoryBound(to: CChar.self), data.count)
            if s != RIG_OK { NSLog("rig_post: %@", String(cString: rig_status_string(s))) }
        }
    }

    // MARK: core -> JS

    fileprivate func enqueue(_ json: String) {
        pumpLock.lock()
        pending.append(json)
        let schedule = !flushScheduled
        flushScheduled = true
        pumpLock.unlock()
        if schedule { DispatchQueue.main.async { [weak self] in self?.flush() } }
    }

    private func flush() {
        pumpLock.lock()
        let batch = pending
        pending.removeAll(keepingCapacity: true)
        flushScheduled = false
        pumpLock.unlock()
        guard !batch.isEmpty else { return }
        selfTest?.incoming?(batch)
        app.sawCoreEvents(batch) // lane N5 (n5-skeptic S4): the core's own recording state, for the quit question
        // each entry is a message object or an array of them: nested arrays are flattened by BridgeLink._receive
        let js = "window.__rigNative.receive([\(batch.joined(separator: ","))]);"
        webView.evaluateJavaScript(js) { _, error in
            if let error { NSLog("receive failed: %@", error.localizedDescription) }
        }
    }
}

/// WKUserContentController retains its handlers: go through a weak proxy so RigHost can deinit.
final class WeakScriptHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        target?.userContentController(c, didReceive: m)
    }
}

final class RigBridgeHandler: NSObject, WKScriptMessageHandler {
    weak var host: RigHost?

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let host else { return }
        guard JSONSerialization.isValidJSONObject(message.body),
              let data = try? JSONSerialization.data(withJSONObject: message.body, options: [])
        else {
            NSLog("rig bridge: message is not JSON")
            return
        }
        host.selfTest?.outgoing?(message.body)
        host.post(data)
    }
}
