// SOUNDS (Rig 2.3, plugin API 1.2 `sounds`, D71): the self-test's sounds row, through the real app: a tiny plugin with two
// tones of its own (an AAC loop and a WAV one-shot, both made here), Swift's gate and file checks, the main page's sound
// host, the core's bed player and the null output. RigSelfTestPlugins runs it after the window row.
//
//   plugins-sounds  (required on a Mac; reported, not required, on CI: RigSelfTestCI.ciReportedRows)
//                   loop: heard at the output; quieter: sounds.set takes it down; hit: a one-shot plays and ends by itself
//                   import: refused without the user's input; then, with a stubbed picker, a file of "the user's" is
//                     copied, checked, listed and played, and a damaged one is refused
//                   player: a note the player plays fades them out (sounds.stopped {player})
//                   panic: the controller's PANIC stops them at once (sounds.stopped {panic})
//                   run end: the plugin stopped: the core plays nothing and holds no sound's memory; removed: no copies
// The `pluginSounds` section of the JSON has the output peaks and the plugin's log.
#if os(macOS)
import AudioToolbox
import Foundation
import WebKit

final class RigSelfTestSounds {
    private let host: RigHost
    private let report: RigSelfTestReport
    private let plugins: RigPlugins
    private let tmp: URL
    private let deadline: Date
    private let allow: (String) -> Void
    private var section: [String: Any] = [:]
    private var bad: [String] = []
    static let id = "org.selftest.sounds"
    static let row = "plugins-sounds"
    /// 4.6 s measured on the M4.
    static let need: TimeInterval = 14

    init(host: RigHost, report: RigSelfTestReport, plugins: RigPlugins, tempRoot: URL, deadline: Date,
         allow: @escaping (String) -> Void) {
        self.host = host
        self.report = report
        self.plugins = plugins
        tmp = tempRoot
        self.deadline = deadline
        self.allow = allow
    }

    private var src: URL { tmp.appendingPathComponent("plugin-src/sounds", isDirectory: true) }
    private var left: TimeInterval { deadline.timeIntervalSinceNow }
    private func logs() -> [String] { plugins.runner(Self.id)?.logs ?? [] }
    private func count(_ prefix: String) -> Int { logs().filter { $0.hasPrefix(prefix) }.count }

    func run(_ done: @escaping () -> Void) {
        let t = Date()
        guard left > Self.need else {
            report.check(Self.row, false, notRun: true,
                         "not run: \(Int(left)) s of the self-test's budget left, the row needs \(Int(Self.need))")
            return done()
        }
        guard let integ = host.pluginIntegrations, let sounds = host.pluginSounds, writePlugin() else {
            report.check(Self.row, false, "not run: no RigPluginSounds on the host, or the plugin could not be written")
            return done()
        }
        plugins.install(from: src) { [self] r in
            guard case .success = r else {
                report.check(Self.row, false, "not run: the sounds plugin did not install: \(r)")
                return done()
            }
            allow(Self.id)
            plugins.setEnabled(Self.id, true)
            if let why = plugins.start(Self.id, user: true) { bad.append("start: \(why)") }
            poll(6, { [self] in count("list ") > 0 }) { [self] ok in
                if !ok { bad.append("the plugin did not list its sounds: \(logs().suffix(6))") }
                stepPlay(integ) { [self] in
                    stepImport(integ, sounds) { [self] in
                        stepStops(integ) { [self] in stepRunEnd(integ) { [self] in finish(t, done) } }
                    }
                }
            }
        }
    }

    // MARK: steps

    private func stepPlay(_ integ: RigPluginIntegrations, _ next: @escaping () -> Void) {
        peak(0.3) { [self] base in
            press(integ, "loop")
            wait("loop ok ", "loop") { [self] in
                peak(0.6) { [self] loud in
                    press(integ, "quieter")
                    after(0.4) { [self] in
                        peak(0.4) { [self] low in
                            section["peaks"] = ["base": base, "loop": loud, "quieter": low]
                            if loud < base + 0.02 { bad.append("loop: the output peak is \(loud) (\(base) before)") }
                            // above what else plays (the self-test's drone)
                            if low - base > (loud - base) * 0.5 {
                                bad.append("quieter: a tenth of the gain left the peak at \(low) of \(loud), \(base) before")
                            }
                            press(integ, "hit")
                            wait(#"event sounds.ended {"id":"hit","reason":"end"}"#, "hit", next)
                        }
                    }
                }
            }
        }
    }

    private func stepImport(_ integ: RigPluginIntegrations, _ sounds: RigPluginSounds, _ next: @escaping () -> Void) {
        let mine = tmp.appendingPathComponent("Selftest Sea.wav"), junk = tmp.appendingPathComponent("junk.wav")
        _ = Self.tone(mine, hz: 330, sec: 2, format: kAudioFormatLinearPCM)
        try? Data("not a recording".utf8).write(to: junk)
        var asked = 0
        sounds.pick = { picked in
            asked += 1
            picked([mine, junk])
        }
        press(integ, "import")
        wait("import refused refused", "import without the user's input") { [self] in
            if asked != 0 { bad.append("import: the picker opened by itself") }
            plugins.runner(Self.id)?.userInput() // as a click on the plugin's panel
            press(integ, "import")
            wait("event sounds.changed", "import") { [self] in
                press(integ, "mine")
                wait("mine ok ", "the user's own sound") { [self] in
                    sounds.pick = nil
                    let line = logs().last { $0.hasPrefix("mine ok ") } ?? ""
                    if asked != 1 || !line.contains("Selftest Sea") || line.contains("junk") {
                        bad.append("import: asked \(asked) times; \(line)")
                    }
                    if logs().contains(where: { $0.contains(tmp.path) }) { bad.append("import: the plugin saw a path") }
                    next()
                }
            }
        }
    }

    private func stepStops(_ integ: RigPluginIntegrations, _ next: @escaping () -> Void) {
        stats { [self] n, mb in
            if n < 2 || mb <= 0 { bad.append("before the stops the core says \(n) sounds, \(mb) MB") }
            page("const m = window.__rig.midi; m._inject([0x90, 50, 100]); m._inject([0x80, 50, 0]); return 'ok';") {
                [self] _ in
                wait(#"event sounds.stopped {"reason":"player"}"#, "player") { [self] in
                    silent(3.5, "player") { [self] in
                        press(integ, "loop") // the 2 s rule: about 2 s have passed; asked until it is let through
                        again(integ, 6) { [self] in
                            page("window.__rig.controller.panic(); return 'ok';") { [self] _ in
                                wait(#"event sounds.stopped {"reason":"panic"}"#, "panic") { [self] in
                                    silent(1, "panic", next)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    private func again(_ integ: RigPluginIntegrations, _ tries: Int, _ next: @escaping () -> Void) {
        let have = count("loop ok ")
        poll(0.5, { [self] in count("loop ok ") >= 2 }) { [self] ok in
            if ok { return next() }
            if tries == 0 {
                bad.append("panic: the loop did not start again (\(have) starts): \(logs().suffix(3))")
                return next()
            }
            press(integ, "loop")
            again(integ, tries - 1, next)
        }
    }

    private func stepRunEnd(_ integ: RigPluginIntegrations, _ next: @escaping () -> Void) {
        press(integ, "loop")
        poll(3, { [self] in count("loop ok ") >= 3 }) { [self] ok in
            if !ok { bad.append("run end: the loop did not start: \(logs().suffix(3))") }
            section["logs"] = Array(logs().suffix(40))
            plugins.stop(Self.id, reason: RigPluginStopReason.user) { [self] in
                silent(1, "run end") { [self] in
                    let own = plugins.store.root.appendingPathComponent(Self.id).appendingPathComponent(".sounds")
                    if !FileManager.default.fileExists(atPath: own.path) { bad.append("run end: the user's copy is gone") }
                    plugins.remove(Self.id) { [self] _ in
                        if FileManager.default.fileExists(atPath: own.path) { bad.append("remove: the copies stayed") }
                        next()
                    }
                }
            }
        }
    }

    private func finish(_ t: Date, _ done: @escaping () -> Void) {
        let ms = (Date().timeIntervalSince(t) * 10000).rounded() / 10
        section["ms"] = ms
        report.set("pluginSounds", section)
        report.check(Self.row, bad.isEmpty, ms: ms, bad.isEmpty
            ? "a bundled loop and a one-shot at the output (peaks \(section["peaks"] ?? [:])), sounds.set, an import through "
                + "a stubbed picker; the player's note, PANIC and the plugin's stop each silenced them and freed them"
            : bad.joined(separator: "; "))
        done()
    }

    // MARK: helpers

    private func press(_ integ: RigPluginIntegrations, _ name: String) {
        let r = integ.invoke(Self.id, name)
        if (r["ok"] as? Bool) != true { bad.append("press \(name): \(r)") }
    }

    private func wait(_ prefix: String, _ what: String, _ next: @escaping () -> Void) {
        poll(4, { [self] in count(prefix) > 0 }) { [self] ok in
            if !ok { bad.append("\(what): no “\(prefix)”: \(logs().suffix(4))") }
            next()
        }
    }

    /// The most the null output gave over `secs`.
    private func peak(_ secs: Double, _ done: @escaping (Double) -> Void) {
        _ = host.nullSinkPeak(reset: true)
        after(secs) { [self] in done(Double(host.nullSinkPeak(reset: true))) }
    }

    /// The core's own count of sounds and their memory.
    private func stats(_ done: @escaping (Int, Double) -> Void) {
        page("const s = await window.__rig.engine._link.request('get', { what: 'stats' }); "
             + "return [s.sounds ?? 0, s.soundMB ?? 0];") { v in
            let a = (v as? [Any] ?? []).map { ($0 as? NSNumber)?.doubleValue ?? -1 }
            done(a.count == 2 ? Int(a[0]) : -1, a.count == 2 ? a[1] : -1)
        }
    }

    private func silent(_ timeout: TimeInterval, _ what: String, _ next: @escaping () -> Void) {
        let end = Date().addingTimeInterval(min(timeout, max(0, left)))
        func tick() {
            stats { [self] n, mb in
                if n == 0 && mb == 0 { return next() }
                if Date() >= end {
                    bad.append("\(what): the core still has \(n) sounds, \(mb) MB")
                    return next()
                }
                after(0.05, tick)
            }
        }
        tick()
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

    private func after(_ s: TimeInterval, _ f: @escaping () -> Void) {
        DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: f)
    }

    private func page(_ body: String, _ done: @escaping (Any?) -> Void) {
        host.webView.callAsyncJavaScript(body, arguments: [:], in: nil, in: .page) { r in
            if case .success(let v) = r { done(v) } else { done(nil) }
        }
    }

    /// A loud stereo tone (well over the self-test's drone, whose level drifts) at 44.1 kHz: WAV, or AAC in an .m4a (what the core can't decode without the host).
    static func tone(_ url: URL, hz: Double, sec: Double, format: AudioFormatID) -> Bool {
        let pcm = format == kAudioFormatLinearPCM
        var file = AudioStreamBasicDescription(
            mSampleRate: 44100, mFormatID: format,
            mFormatFlags: pcm ? kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked : 0,
            mBytesPerPacket: pcm ? 4 : 0, mFramesPerPacket: pcm ? 1 : 0, mBytesPerFrame: pcm ? 4 : 0,
            mChannelsPerFrame: 2, mBitsPerChannel: pcm ? 16 : 0, mReserved: 0)
        var ref: ExtAudioFileRef?
        guard ExtAudioFileCreateWithURL(url as CFURL, pcm ? kAudioFileWAVEType : kAudioFileM4AType, &file, nil,
                                        AudioFileFlags.eraseFile.rawValue, &ref) == noErr, let f = ref else { return false }
        defer { ExtAudioFileDispose(f) }
        var client = AudioStreamBasicDescription(
            mSampleRate: 44100, mFormatID: kAudioFormatLinearPCM,
            mFormatFlags: kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked, mBytesPerPacket: 8, mFramesPerPacket: 1,
            mBytesPerFrame: 8, mChannelsPerFrame: 2, mBitsPerChannel: 32, mReserved: 0)
        guard ExtAudioFileSetProperty(f, kExtAudioFileProperty_ClientDataFormat,
                                      UInt32(MemoryLayout<AudioStreamBasicDescription>.size), &client) == noErr else {
            return false
        }
        let n = Int(sec * 44100)
        var x = [Float](repeating: 0, count: n * 2)
        for i in 0..<n {
            x[2 * i] = Float(0.9 * sin(2 * .pi * hz * Double(i) / 44100))
            x[2 * i + 1] = x[2 * i]
        }
        return x.withUnsafeMutableBytes { raw in
            var l = AudioBufferList(mNumberBuffers: 1, mBuffers: AudioBuffer(
                mNumberChannels: 2, mDataByteSize: UInt32(raw.count), mData: raw.baseAddress))
            return ExtAudioFileWrite(f, UInt32(n), &l) == noErr
        }
    }

    private func writePlugin() -> Bool {
        let exports = ["loop", "quieter", "hit", "import", "mine"].map { ["name": $0, "label": "Sounds test: \($0)"] }
        let m: [String: Any] = [
            "api": "1.2", "id": Self.id, "name": "Selftest Sounds", "version": "1.0.0", "kind": "integration",
            "minRig": plugins.rigVersion, "entry": "main.js", "author": "Worship Rig self-test", "license": "MIT",
            "permissions": ["sounds": true, "exports": exports] as [String: Any], "integration": [String: Any](),
            "sounds": [["id": "tone", "file": "tone.m4a", "label": "Tone", "loop": true],
                       ["id": "hit", "file": "hit.wav", "label": "Hit"]],
        ]
        let js = (RigSelfTestPlugins.prelude + Self.body)
            .replacingOccurrences(of: "@ID@", with: Self.id).replacingOccurrences(of: "@VERSION@", with: "1.0.0")
        do {
            let fm = FileManager.default
            try? fm.removeItem(at: src)
            try fm.createDirectory(at: src, withIntermediateDirectories: true)
            try JSONSerialization.data(withJSONObject: m, options: [.sortedKeys])
                .write(to: src.appendingPathComponent("manifest.json"))
            try Data(js.utf8).write(to: src.appendingPathComponent("main.js"))
        } catch {
            return false
        }
        return Self.tone(src.appendingPathComponent("tone.m4a"), hz: 220, sec: 3, format: kAudioFormatMPEG4AAC)
            && Self.tone(src.appendingPathComponent("hit.wav"), hz: 440, sec: 0.3, format: kAudioFormatLinearPCM)
    }

    static let body = #"""
        const show = (r) => (r.ok ? 'ok ' + JSON.stringify(r.value) : 'refused ' + r.error.code);
        const steps = {
          loop: async () => log('loop ' + show(await call('sounds.play', { id: 'tone', gain: 1, fade: 0 }))),
          quieter: async () => log('quieter ' + show(await call('sounds.set', { id: 'tone', gain: 0.1, fade: 0.1 }))),
          hit: async () => log('hit ' + show(await call('sounds.play', { id: 'hit', gain: 0.5 }))),
          import: async () => log('import ' + show(await call('sounds.import', {}))),
          mine: async () => {
            const l = await call('sounds.list', {});
            const own = l.ok ? l.value.sounds.filter((s) => s.user) : [];
            const r = own.length ? await call('sounds.play', { id: own[0].id, gain: 0.2, fade: 0, loop: true })
              : { ok: false, error: { code: 'none' } };
            log('mine ' + show(r) + ' ' + JSON.stringify(own));
          },
        };
        const base = window.__rigPlugin.receive;
        window.__rigPlugin.receive = (text) => {
          const m = JSON.parse(text);
          if (m.t === 'event') {
            log('event ' + m.name + ' ' + JSON.stringify(m.data, Object.keys(m.data).sort()));
          }
          if (m.t === 'call' && m.method === 'action.invoke') {
            const f = steps[m.args.name];
            send({ t: 'result', id: m.id, ok: true, value: null });
            if (f) f();
            return undefined;
          }
          return base.call(window.__rigPlugin, text);
        };
        onWelcome = async () => log('list ' + show(await call('sounds.list', {})));
        send({ t: 'hello', api: '1.2', id: '@ID@', version: '@VERSION@' });

        """#
}
#endif
