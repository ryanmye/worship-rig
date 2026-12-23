// AUHOST (D90): Audio Unit instruments on the Mac (rigbuild/27/AUHOST.md, DECISIONS D90; the core's half is
// native/core/src/inst/ext_*.{h,cpp}, the render thread Sources/Audio/rig_apple_au.m).
//
//   core  --rig_ext_host.open(source, id, settings)-->  here: load it in its own process, give it its settings,
//         <------------- rig_ext_ready ---------------  start its render thread
//
// Every plugin is loaded OUT of process (`.loadOutOfProcess`); one that can't be is not used. Nothing is scanned or
// loaded while Settings › Audio Units is off. The page asks through window.rig.audioUnits (app/js/native-shell/
// 95-audio-units.js), which only Rig's own page has (RigShellRouter.allowed): no plugin of Rig's, no phone.
// The table of instances is the main thread's; each instance's slow calls run on its own serial queue.
#if os(macOS)
import AppKit
import AudioToolbox
import AVFoundation
import CoreAudioKit

final class RigAudioUnits: NSObject, RigShellFeature, NSWindowDelegate {
    let methods: [String] = ["auEnable", "auList", "auOpenWindow", "auKeepWindows", "auStatus"]
    weak var host: RigHost?
    /// Settings › Audio Units (beta), told by the page before its first song (off until then).
    private(set) var enabled = false
    /// Self-test: its window is made but never shown.
    var showsWindows = true

    /// One instrument in one place of a song (or loaded ahead for a song near it).
    final class Instance {
        let id: UInt32
        let source: OpaquePointer // rig_ext_source*
        let instrument: String
        let thread: OpaquePointer // rig_apple_au*
        let queue: DispatchQueue
        var name = ""
        var state: String // the song's text for its settings, as last given or taken
        var rate: Double
        var closed = false
        var turn = 0 // a load that is overtaken (another rate, a crash) is dropped
        var loadedAt: Date?
        var crashes: [Date] = []
        var hung = false
        var tooBig = 0
        var window: NSWindow?
        var sizing: NSKeyValueObservation?
        var windowAsks: [(String?) -> Void] = [] // who waits for its window (nil = it is open); main thread
        var windowTurn = 0
        // `queue` only
        var au: AUAudioUnit?
        var settled: NSDictionary? // its settings as the song has them, to see a change

        init(id: UInt32, source: OpaquePointer, instrument: String, state: String, rate: Double) {
            self.id = id
            self.source = source
            self.instrument = instrument
            self.state = state
            self.rate = rate
            thread = rig_apple_au_create(source)
            queue = DispatchQueue(label: "rig.au.\(id)", qos: .userInitiated)
        }
    }
    private(set) var instances: [UInt32: Instance] = [:]
    private var watch: Timer?
    private var ticks = 0
    private static let loadLimit: TimeInterval = 30
    /// macOS promises no answer to "give me its window": none comes from a process that stopped or ended meanwhile, and once
    /// none came from one that played on (GitHub's Intel Mac). After this long the page is told; a late window still opens.
    private static let windowLimit: TimeInterval = 10

    // MARK: core -> shell

    func install(into engine: OpaquePointer) {
        var h = rig_ext_host()
        h.struct_size = UInt32(MemoryLayout<rig_ext_host>.size)
        h.user = Unmanaged.passUnretained(self).toOpaque()
        h.open = { user, src, info in
            guard let user, let src, let i = info?.pointee else { return }
            let me = Unmanaged<RigAudioUnits>.fromOpaque(user).takeUnretainedValue()
            let inst = Instance(id: i.id, source: src, instrument: String(cString: i.instrument),
                                state: String(cString: i.state), rate: i.sample_rate)
            DispatchQueue.main.async {
                me.instances[inst.id] = inst
                me.load(inst)
            }
        }
        h.close = { user, id in
            guard let user else { return }
            let me = Unmanaged<RigAudioUnits>.fromOpaque(user).takeUnretainedValue()
            DispatchQueue.main.async { me.close(id) }
        }
        h.rate = { user, id, sr in
            guard let user else { return }
            let me = Unmanaged<RigAudioUnits>.fromOpaque(user).takeUnretainedValue()
            DispatchQueue.main.async {
                guard let inst = me.instances[id] else { return }
                inst.rate = sr
                me.setUpAgain(inst)
            }
        }
        h.tempo = { _, bpm in rig_apple_au_tempo(bpm) }
        if rig_ext_install(engine, &h) != RIG_OK { NSLog("rig au: the core takes no external instruments") }
    }

    private static func description(_ id: String) -> AudioComponentDescription? {
        guard let p = RigAudioUnitFormat.parse(id: id) else { return nil }
        return AudioComponentDescription(componentType: kAudioUnitType_MusicDevice, componentSubType: p.sub,
                                         componentManufacturer: p.maker, componentFlags: 0, componentFlagsMask: 0)
    }

    // MARK: loading (main thread, the slow parts on the instance's queue)

    private func load(_ inst: Instance) {
        guard !inst.closed else { return }
        inst.turn += 1
        let turn = inst.turn
        inst.hung = false
        guard enabled else { return rig_ext_failed(inst.source, "off") }
        guard var d = Self.description(inst.instrument), let found = AudioComponentFindNext(nil, &d) else {
            return rig_ext_failed(inst.source, "missing")
        }
        var cf: Unmanaged<CFString>?
        if AudioComponentCopyName(found, &cf) == noErr, let s = cf?.takeRetainedValue() { inst.name = s as String }
        startWatch()
        let began = Date()
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.loadLimit) { [weak self] in
            guard let self, !inst.closed, inst.turn == turn, inst.loadedAt == nil else { return }
            inst.turn += 1 // whatever arrives later is dropped
            NSLog("rig au: %@ took more than %.0f s to load", inst.name, Self.loadLimit)
            self.fail(inst, "failed")
        }
        inst.loadedAt = nil
        AUAudioUnit.instantiate(with: d, options: .loadOutOfProcess) { [weak self] au, err in
            inst.queue.async {
                let ok = au.map { !$0.isLoadedInProcess } ?? false
                if !ok { NSLog("rig au: %@ can't be loaded: %@", inst.name, err?.localizedDescription ?? "not out of process") }
                DispatchQueue.main.async {
                    guard let self, !inst.closed, inst.turn == turn else { return }
                    guard ok, let au else { return self.fail(inst, "failed") }
                    let text = inst.state
                    inst.queue.async {
                        inst.au = au
                        inst.settled = nil
                        self.prepare(inst, au, text: text, turn: turn, began: began)
                    }
                }
            }
        }
    }

    /// On inst.queue: settings, format, render resources, then the render thread.
    private func prepare(_ inst: Instance, _ au: AUAudioUnit, text: String?, turn: Int, began: Date) {
        if let text, !text.isEmpty, let p = RigAudioUnitFormat.parse(id: inst.instrument) {
            if let d = RigAudioUnitFormat.unpack(text, sub: p.sub, maker: p.maker) {
                au.fullStateForDocument = d
            } else {
                NSLog("rig au: %@: the song's settings for it can't be read; it starts with its own", inst.name)
            }
        }
        if inst.settled == nil { inst.settled = Self.settings(of: au) }
        au.deallocateRenderResources()
        let rate = inst.rate
        var channels: UInt32 = 2
        do {
            guard au.outputBusses.count > 0 else { throw NSError(domain: "rig.au", code: 1) }
            let bus = au.outputBusses[0]
            do {
                try bus.setFormat(AVAudioFormat(standardFormatWithSampleRate: rate, channels: 2)!)
            } catch {
                channels = 1
                try bus.setFormat(AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1)!)
            }
            au.maximumFramesToRender = AUAudioFrameCount(RIG_EXT_MAX_FRAMES)
            rig_apple_au_follow(inst.thread, au)
            try au.allocateRenderResources()
            let st = rig_apple_au_warm(au, channels)
            if st != noErr { throw NSError(domain: NSOSStatusErrorDomain, code: Int(st)) }
        } catch {
            NSLog("rig au: %@ can't play at %.0f Hz: %@", inst.name, rate, error.localizedDescription)
            return DispatchQueue.main.async { [weak self] in
                if !inst.closed, inst.turn == turn { self?.fail(inst, "failed") }
            }
        }
        DispatchQueue.main.async { [weak self] in
            guard let self, !inst.closed, inst.turn == turn else { return }
            inst.loadedAt = Date()
            let frames = self.host?.audio?.bufferFrames ?? 128
            let ok = rig_apple_au_start(inst.thread, au, channels, rate, frames) { [weak self] err in
                DispatchQueue.main.async { self?.crashed(inst, turn, err) }
            }
            NSLog("rig au: %@ %@ after %.0f ms", inst.name, ok == 1 ? "plays" : "does not start",
                  Date().timeIntervalSince(began) * 1000)
        }
    }

    /// Another sample rate: the same plugin with the settings it has, set up again.
    private func setUpAgain(_ inst: Instance) {
        guard !inst.closed, inst.loadedAt != nil, !inst.hung else { return } // still loading: `prepare` reads the rate
        inst.turn += 1
        let turn = inst.turn
        inst.queue.async { [weak self] in
            guard let self, let au = inst.au else { return }
            guard rig_apple_au_stop(inst.thread) == 1 else { return DispatchQueue.main.async { self.isHung(inst) } }
            self.prepare(inst, au, text: nil, turn: turn, began: Date())
        }
    }

    private func fail(_ inst: Instance, _ reason: String) {
        inst.loadedAt = nil
        windowAnswer(inst, "not ready")
        closeWindow(inst)
        rig_ext_failed(inst.source, reason)
    }

    /// Its process is gone. All plugins of one app share a process, so this comes for each of them. Loaded again by
    /// itself unless that was already needed in the last minute.
    private func crashed(_ inst: Instance, _ turn: Int, _ err: OSStatus) {
        guard !inst.closed, inst.turn == turn else { return }
        NSLog("rig au: %@ stopped working (%d)", inst.name, err)
        fail(inst, "crashed")
        let now = Date()
        inst.crashes = inst.crashes.filter { now.timeIntervalSince($0) < 60 } + [now]
        guard inst.crashes.count < 2 else { return }
        inst.turn += 1
        let next = inst.turn
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
            guard let self, !inst.closed, inst.turn == next else { return }
            inst.queue.async { inst.au = nil }
            self.load(inst)
        }
    }

    /// It has not answered for 1.5 s. Its thread is left where it hangs; "Try again" asks the core for a new one.
    private func isHung(_ inst: Instance) {
        guard !inst.closed, !inst.hung else { return }
        NSLog("rig au: %@ does not answer", inst.name)
        inst.hung = true
        inst.turn += 1
        fail(inst, "hung")
    }

    private func close(_ id: UInt32) {
        guard let inst = instances.removeValue(forKey: id) else { return }
        inst.closed = true
        windowAnswer(inst, "not ready")
        closeWindow(inst)
        if instances.isEmpty { stopWatch() }
        inst.queue.async {
            let ended = rig_apple_au_stop(inst.thread) == 1
            guard ended else { // its thread may still wake up one day: nothing it uses may go
                return NSLog("rig au: %@ left behind: it does not answer", inst.name)
            }
            inst.au?.musicalContextBlock = nil // it reads the thread's beat count
            inst.au?.deallocateRenderResources()
            inst.au = nil
            rig_apple_au_free(inst.thread)
            rig_ext_release(inst.source)
        }
    }

    // MARK: watching

    private func startWatch() {
        guard watch == nil else { return }
        let t = Timer(timeInterval: 0.5, repeats: true) { [weak self] _ in self?.tick() }
        RunLoop.main.add(t, forMode: .common)
        watch = t
    }

    private func stopWatch() {
        watch?.invalidate()
        watch = nil
    }

    static func stats(_ inst: Instance) -> rig_ext_stats {
        var s = rig_ext_stats()
        s.struct_size = UInt32(MemoryLayout<rig_ext_stats>.size)
        rig_ext_get_stats(inst.source, &s)
        return s
    }

    private func tick() {
        ticks += 1
        for inst in instances.values where inst.loadedAt != nil && !inst.hung {
            if rig_apple_au_busy_ms(inst.thread) > 1500 { isHung(inst) }
            if inst.window != nil, ticks % 6 == 0 { take(inst) }
        }
    }

    // MARK: its settings

    private static func settings(of au: AUAudioUnit) -> NSDictionary? {
        (au.fullStateForDocument ?? au.fullState).map { $0 as NSDictionary }
    }

    /// Read its settings; if they changed, they go into the song (rig_ext_state -> `ext` {saved} -> the page's store).
    func take(_ inst: Instance, then: (() -> Void)? = nil) {
        guard !inst.closed, inst.loadedAt != nil, !inst.hung else { then?(); return }
        inst.queue.async { [weak self] in
            defer { if let then { DispatchQueue.main.async(execute: then) } }
            guard let au = inst.au, let d = Self.settings(of: au), d != inst.settled else { return }
            inst.settled = d
            let packed = (d as? [String: Any]).map(RigAudioUnitFormat.pack) ?? .unusable
            DispatchQueue.main.async {
                guard let self else { return }
                switch packed {
                case .text(let s):
                    inst.tooBig = 0
                    inst.state = s
                    rig_ext_state(inst.source, s)
                case .tooBig(let chars):
                    inst.tooBig = chars
                    self.tell(["type": "tooBig", "source": Int(inst.id), "kb": chars / 1024])
                case .unusable:
                    NSLog("rig au: %@: its settings can't be kept", inst.name)
                }
            }
        }
    }

    // MARK: its window

    private func openWindow(_ inst: Instance, title: String, reply: @escaping (String?) -> Void) {
        if let w = inst.window {
            if showsWindows { w.makeKeyAndOrderFront(nil) }
            return reply(nil)
        }
        guard inst.loadedAt != nil, !inst.hung else { return reply("not ready") }
        let turn = inst.turn
        inst.windowAsks.append(reply)
        inst.windowTurn += 1
        let ask = inst.windowTurn
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.windowLimit) { [weak self] in
            guard let self, inst.windowTurn == ask, !inst.windowAsks.isEmpty else { return }
            NSLog("rig au: %@ gave no window in %.0f s", inst.name, Self.windowLimit)
            self.windowAnswer(inst, "no answer")
        }
        inst.queue.async { [weak self] in
            guard let au = inst.au else { return DispatchQueue.main.async { self?.windowAnswer(inst, "not ready") } }
            au.requestViewController { vc in
                DispatchQueue.main.async {
                    guard let self, !inst.closed, inst.turn == turn, inst.window == nil else { return }
                    var c = vc
                    if c == nil { // it has no window of its own: Apple's plain one, a slider for each setting
                        let g = AUGenericViewController()
                        g.auAudioUnit = au
                        g.view.frame = NSRect(x: 0, y: 0, width: 480, height: 420)
                        c = g
                    }
                    self.show(inst, c!, title: title)
                    self.windowAnswer(inst, nil)
                }
            }
        }
    }

    private func windowAnswer(_ inst: Instance, _ err: String?) {
        let asks = inst.windowAsks
        inst.windowAsks = []
        asks.forEach { $0(err) }
    }

    private func show(_ inst: Instance, _ vc: NSViewController, title: String) {
        let v = vc.view
        let size = v.frame.width > 40 && v.frame.height > 40 ? v.frame.size : NSSize(width: 480, height: 320)
        let w = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.titled, .closable, .miniaturizable],
                         backing: .buffered, defer: false)
        w.isReleasedWhenClosed = false
        w.contentViewController = vc
        w.setContentSize(size)
        w.title = title
        w.collectionBehavior = [.fullScreenAuxiliary]
        w.delegate = self
        v.postsFrameChangedNotifications = true
        inst.sizing = v.observe(\.frame, options: [.new]) { [weak w] view, _ in // a plugin that resizes itself
            guard let w, view.frame.width > 40, view.frame.height > 40,
                  let now = w.contentView?.frame.size, now != view.frame.size else { return }
            w.setContentSize(view.frame.size)
        }
        w.center()
        inst.window = w
        if showsWindows { w.makeKeyAndOrderFront(nil) }
        tell(["type": "window", "source": Int(inst.id), "open": true])
    }

    func windowWillClose(_ n: Notification) {
        guard let w = n.object as? NSWindow, let inst = instances.values.first(where: { $0.window === w }) else { return }
        takeLast(inst)
        drop(inst)
    }

    /// As its window closes, and once more: a change made just before reaches the plugin's process a moment later, on a
    /// busy Mac after the first look.
    private func takeLast(_ inst: Instance) {
        take(inst)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in self?.take(inst) }
    }

    private func closeWindow(_ inst: Instance) {
        guard let w = inst.window else { return }
        drop(inst)
        w.delegate = nil
        w.close()
    }

    private func drop(_ inst: Instance) {
        inst.sizing = nil
        inst.window?.contentViewController = nil
        inst.window = nil
        tell(["type": "window", "source": Int(inst.id), "open": false])
    }

    // MARK: page

    private func tell(_ e: [String: Any]) {
        guard let d = try? JSONSerialization.data(withJSONObject: e) else { return }
        host?.webView.evaluateJavaScript("window.__rigShell&&__rigShell.au&&__rigShell.au(\(String(decoding: d, as: UTF8.self)))",
                                         completionHandler: nil)
    }

    /// Names only: nothing is opened. Rig plays instruments (`aumu`).
    private static func list() -> [[String: Any]] {
        var any = AudioComponentDescription()
        any.componentType = kAudioUnitType_MusicDevice
        return AVAudioUnitComponentManager.shared().components(matching: any).map { c in
            let d = c.audioComponentDescription
            return ["id": RigAudioUnitFormat.id(sub: d.componentSubType, maker: d.componentManufacturer),
                    "name": String(c.name.prefix(80)), "maker": String(c.manufacturerName.prefix(80))]
        }
    }

    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        let source = (body["source"] as? NSNumber).map { UInt32(truncatingIfNeeded: $0.int64Value) }
        switch m {
        case "auEnable":
            let on = body["on"] as? Bool == true
            if on != enabled {
                enabled = on
                for inst in instances.values { on ? load(inst) : unload(inst) }
            }
            reply(["on": on], nil)
        case "auList":
            guard enabled else { return reply(["error": "off"], nil) }
            DispatchQueue.global(qos: .userInitiated).async {
                let l = Self.list()
                DispatchQueue.main.async { reply(["list": l], nil) }
            }
        case "auOpenWindow":
            guard enabled, let source, let inst = instances[source] else { return reply(["error": "not ready"], nil) }
            openWindow(inst, title: String((body["title"] as? String ?? inst.name).prefix(120))) { err in
                reply(err.map { ["error": $0] } ?? ["ok": true], nil)
            }
        case "auKeepWindows": // the places that play now; another song's windows close, their settings kept first
            let keep = Set((body["sources"] as? [NSNumber] ?? []).map { UInt32(truncatingIfNeeded: $0.int64Value) })
            for inst in instances.values where inst.window != nil && !keep.contains(inst.id) {
                takeLast(inst)
                closeWindow(inst)
            }
            reply(["ok": true], nil)
        case "auStatus":
            guard let source, let inst = instances[source] else { return reply(["error": "gone"], nil) }
            let s = Self.stats(inst)
            reply(["window": inst.window != nil, "tooBigKB": inst.tooBig / 1024, "latency": Int(s.latency), "late": Int(s.late),
                   "rate": inst.rate, "name": inst.name], nil)
        default:
            reply(["error": "unknown"], nil)
        }
    }

    /// The setting went off: every plugin goes, the places stay.
    private func unload(_ inst: Instance) {
        inst.turn += 1
        fail(inst, "off")
        inst.queue.async {
            if rig_apple_au_stop(inst.thread) == 1 { inst.au?.deallocateRenderResources() }
            inst.au = nil
        }
    }
}
#endif
