// Output device lifecycle for the core (rig_host.audio_start / audio_stop). The render callback itself is C
// (Sources/Audio/rig_apple_audio.c). UNBUILT on Linux.
import Foundation
#if os(macOS)
import AppKit
import CoreAudio
#else
import AVFoundation
#endif

final class RigAudio {
    private unowned let host: RigHost
    private var unit: OpaquePointer? // rig_apple_audio*
    private var lastRequest: (deviceId: String?, latency: Double, channels: UInt32, bufferFrames: UInt32)?
    /// True between rig_host.audio_start and rig_host.audio_stop: the core wants sound, so an interruption or a
    /// media-services reset is followed by a reopen. Only touched on `queue`.
    private var wantsRunning = false
    /// The device's buffer as granted (AUHOST, D90: a plugin's render thread has this long).
    private(set) var bufferFrames: UInt32 = 128
    private let queue = DispatchQueue(label: "rig.audio.control")
    #if os(macOS)
    private var listener: AudioObjectPropertyListenerBlock?
    private var wakeToken: NSObjectProtocol?
    /// On `queue`, like all it calls.
    private lazy var keeper = RigOutputKeeper(RigOutputKeeper.Hooks(
        target: { [weak self] in
            var id: UInt32 = 0, channels: UInt32 = 0, rate = 0.0
            let found = withOptionalCString(self?.lastRequest?.deviceId) {
                rig_apple_audio_target($0, &id, &channels, &rate)
            }
            return found != 0 ? RigOutputKeeper.Target(id: id, channels: channels, rate: rate) : nil
        },
        open: { [weak self] in self?.openUnit() ?? nil },
        close: { [weak self] in self?.closeUnit() },
        rendered: { [weak self] in rig_apple_audio_rendered(self?.unit) },
        say: { [weak self] why in
            NSLog("rig: %@", why)
            if let e = self?.host.engine { rig_host_audio_state(e, RIG_DEVICE_CLOSED, why) }
        },
        after: { [weak self] seconds, work in self?.queue.asyncAfter(deadline: .now() + seconds, execute: work) }))
    #endif

    init(host: RigHost) {
        self.host = host
        #if os(macOS)
        installDeviceListeners()
        #else
        installSessionObservers()
        #endif
    }

    /// rig_host.audio_start: open (or reopen) the device and report with rig_host_audio_started / _state.
    /// `async`: a device switch (AUHAL open, session activation) takes hundreds of ms and must not stall the core's
    /// control thread (SETUP_REVIEW 25); completion is reported by rig_host_audio_started / _state from `queue`.
    /// `bufferFrames` (T00c, DECISIONS D2; UNBUILT here): the Settings > Audio buffer size from
    /// rig_host.audio_start_frames (64 | 128 | 256 | 512), 0 = from `latency` / 128 frames.
    func start(deviceId: String?, latency: Double, channels: UInt32, bufferFrames: UInt32 = 0) {
        queue.async {
            self.wantsRunning = true
            self.lastRequest = (deviceId, latency, channels, bufferFrames)
            #if os(macOS)
            self.keeper.start()
            #else
            _ = self.reopen()
            #endif
        }
    }

    func stop() {
        queue.sync {
            wantsRunning = false
            #if os(macOS)
            keeper.stop()
            #endif
            closeUnit()
        }
        if let e = host.engine { rig_host_audio_state(e, RIG_DEVICE_SUSPENDED, nil) }
    }

    /// CHECK (D111): of the output Rig plays on: `muted` (its mute switch, or its own volume at 0) and `outputAway` (the
    /// chosen one isn't connected, so another plays). A device that doesn't say is left out; the iPad has nothing to say.
    /// Read on `queue` (a device being opened can hold it for a moment); `done` on the main thread.
    func outputState(_ done: @escaping ([String: Any]) -> Void) {
        #if os(macOS)
        queue.async { [self] in
            let r = readOutput()
            DispatchQueue.main.async { done(r) }
        }
        #else
        done([:])
        #endif
    }

    #if os(macOS)
    private func readOutput() -> [String: Any] {
        guard wantsRunning else { return [:] }
        var r: [String: Any] = [:]
        var id: UInt32 = 0, channels: UInt32 = 0, rate = 0.0
        let uid = lastRequest?.deviceId ?? ""
        guard withOptionalCString(uid.isEmpty ? nil : uid, { rig_apple_audio_target($0, &id, &channels, &rate) }) != 0 else { return r }
        func read<T>(_ selector: AudioObjectPropertySelector, _ element: UInt32, _ start: T) -> T? {
            var a = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioDevicePropertyScopeOutput, mElement: element)
            var v = start
            var size = UInt32(MemoryLayout<T>.size)
            guard AudioObjectHasProperty(id, &a) else { return nil }
            return AudioObjectGetPropertyData(id, &a, 0, nil, &size, &v) == noErr ? v : nil
        }
        let muted: UInt32? = read(kAudioDevicePropertyMute, kAudioObjectPropertyElementMain, 0)
        let main: Float32? = read(kAudioDevicePropertyVolumeScalar, kAudioObjectPropertyElementMain, 0)
        let left: Float32? = main ?? read(kAudioDevicePropertyVolumeScalar, 1, 0)
        if muted != nil || left != nil { r["muted"] = (muted ?? 0) != 0 || left == 0 }
        if !uid.isEmpty {
            var a = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyDeviceUID, mScope: kAudioObjectPropertyScopeGlobal,
                                               mElement: kAudioObjectPropertyElementMain)
            var on: Unmanaged<CFString>?
            var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
            if AudioObjectGetPropertyData(id, &a, 0, nil, &size, &on) == noErr, let on {
                r["outputAway"] = (on.takeRetainedValue() as String) != uid
            }
        }
        return r
    }
    #endif

    private func closeUnit() { // on `queue`
        if let u = unit {
            rig_apple_audio_close(u)
            unit = nil
        }
    }

    #if os(iOS)
    /// Reopens the output with the last request. `quiet`: do not report a failure to the core (a retry follows).
    @discardableResult
    private func reopen(quiet: Bool = false) -> Bool {
        guard let why = openUnit() else { return true }
        if !quiet, let e = host.engine { rig_host_audio_state(e, RIG_DEVICE_CLOSED, why) }
        return false
    }
    #endif

    /// Opens the output with the last request and tells the core. nil = done, else why not.
    private func openUnit() -> String? {
        guard let e = host.engine, let req = lastRequest else { return "the engine isn't running" }
        closeUnit()
        var r = rig_apple_audio_request()
        r.latency_sec = req.latency
        r.channels = req.channels
        r.buffer_frames = req.bufferFrames // T00c D2: macOS sets kAudioDevicePropertyBufferFrameSize from it
        var status: Int32 = 0
        var info = rig_apple_audio_info()
        #if os(macOS)
        let opened: OpaquePointer? = withOptionalCString(req.deviceId) { uid in
            r.device_uid = uid // valid for the duration of this call only; the C side copies what it needs
            return rig_apple_audio_open(e, &r, &info, &status)
        }
        #else
        let session = AVAudioSession.sharedInstance()
        do {
            // playback: sound with the silent switch on, continues in the background (UIBackgroundModes audio),
            // not mixable by default so a live rig owns the output; flip RigAudio.mixWithOthers to play over a
            // backing track from another app
            try session.setCategory(.playback, mode: .default,
                                    options: RigAudio.mixWithOthers ? [.mixWithOthers] : [])
            // T00c D2: the requested buffer (default 128 frames); the OS may round it, so the granted size is read
            // back from ioBufferDuration below and reported (state.bufferFrames, latency)
            let frames = Double(req.bufferFrames > 0 ? req.bufferFrames : 128)
            try session.setPreferredIOBufferDuration(frames / max(session.sampleRate, 44100))
            try session.setActive(true)
        } catch {
            return "AVAudioSession: \(error.localizedDescription)"
        }
        r.session_sample_rate = session.sampleRate
        r.session_latency_sec = session.outputLatency + session.ioBufferDuration
        r.session_buffer_frames = UInt32((session.ioBufferDuration * session.sampleRate).rounded())
        let opened = rig_apple_audio_open(e, &r, &info, &status)
        #endif
        guard let opened else { return "could not open the output device (OSStatus \(status))" }
        unit = opened
        if info.buffer_frames > 0 { bufferFrames = info.buffer_frames }
        let uid = withUnsafePointer(to: &info.device_uid) {
            $0.withMemoryRebound(to: CChar.self, capacity: 256) { String(cString: $0) }
        }
        let name = withUnsafePointer(to: &info.device_name) {
            $0.withMemoryRebound(to: CChar.self, capacity: 256) { String(cString: $0) }
        }
        uid.withCString { uidC in
            name.withCString { nameC in
                var di = rig_device_info()
                di.struct_size = UInt32(MemoryLayout<rig_device_info>.size)
                di.device_id = uidC
                di.device_name = nameC
                di.sample_rate = info.sample_rate
                di.channels = info.channels
                di.buffer_frames = info.buffer_frames
                di.output_latency_sec = info.output_latency_sec
                rig_host_audio_started(e, &di)
            }
        }
        return nil
    }

    static func listDevices(into buf: UnsafeMutablePointer<CChar>, cap: Int) -> Int {
        rig_apple_audio_list_devices(buf, cap)
    }

    // MARK: device and session changes

    #if os(macOS)
    private func installDeviceListeners() {
        let block: AudioObjectPropertyListenerBlock = { [weak self] _, _ in
            guard let self, let e = self.host.engine else { return }
            rig_host_devices_changed(e)
            self.queue.async { self.keeper.devicesChanged() }
        }
        listener = block
        for sel in [kAudioHardwarePropertyDevices, kAudioHardwarePropertyDefaultOutputDevice] {
            var addr = AudioObjectPropertyAddress(mSelector: sel, mScope: kAudioObjectPropertyScopeGlobal,
                                                  mElement: kAudioObjectPropertyElementMain)
            let system = AudioObjectID(kAudioObjectSystemObject)
            AudioObjectAddPropertyListenerBlock(system, &addr, DispatchQueue.main, block)
        }
        wakeToken = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification,
                                                                      object: nil, queue: .main) { [weak self] _ in
            guard let self else { return }
            self.queue.async { self.keeper.woke() }
        }
    }
    #else
    /// Set to true to let other apps' audio keep playing next to the rig (AVAudioSessionCategoryOptionMixWithOthers).
    static let mixWithOthers = false

    /// After an interruption, a media-services reset or a return to the foreground: reopen if the core wants sound
    /// and the unit is gone. Retries a few times: activating the session right after an interruption often fails
    /// (AVAudioSessionErrorCodeCannotInterruptOthers / insufficient priority) for a fraction of a second.
    func resumeIfNeeded(attempt: Int = 0) {
        queue.async {
            guard self.wantsRunning, self.unit == nil else { return }
            if self.reopen(quiet: attempt < 3) { return }
            if attempt < 3 {
                self.queue.asyncAfter(deadline: .now() + 0.5) { self.resumeIfNeeded(attempt: attempt + 1) }
            }
        }
    }

    private func installSessionObservers() {
        let nc = NotificationCenter.default
        let session = AVAudioSession.sharedInstance()
        // phone call, Siri, another app took the session: the OS has stopped our unit already
        nc.addObserver(forName: AVAudioSession.interruptionNotification, object: session,
                       queue: .main) { [weak self] n in
            guard let self, let e = self.host.engine,
                  let raw = n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
            if type == .began {
                self.queue.async { self.closeUnit() }
                rig_host_audio_state(e, RIG_DEVICE_INTERRUPTED, nil)
            } else {
                // .shouldResume is only a hint; a rig should come back whenever it can, so try regardless
                self.resumeIfNeeded()
            }
        }
        // headphones / USB / Bluetooth / AirPlay changes. categoryChange is excluded: our own setCategory posts it.
        nc.addObserver(forName: AVAudioSession.routeChangeNotification, object: session,
                       queue: .main) { [weak self] n in
            guard let self, let e = self.host.engine else { return }
            rig_host_devices_changed(e)
            let why = (n.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt)
                .flatMap { AVAudioSession.RouteChangeReason(rawValue: $0) }
            switch why {
            case .newDeviceAvailable?, .oldDeviceUnavailable?, .override?:
                // the new route may have another sample rate / latency: reopen so the core re-reads rig_device_info.
                // Unplugging headphones keeps playing on the built-in speaker (open question: pause instead?)
                self.queue.async { if self.wantsRunning, self.unit != nil { self.reopen() } }
            default:
                break
            }
        }
        // mediaserverd restarted: every AVAudioSession object and our audio unit are invalid
        nc.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session,
                       queue: .main) { [weak self] _ in
            guard let self else { return }
            self.queue.async { self.closeUnit() }
            self.resumeIfNeeded()
        }
    }
    #endif
}

private func withOptionalCString<R>(_ s: String?, _ body: (UnsafePointer<CChar>?) -> R) -> R {
    if let s, !s.isEmpty { return s.withCString { body($0) } }
    return body(nil)
}
