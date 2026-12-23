// AUHOST (Rig 2.7, D90): the self-test's Audio Unit row, through the real app with Apple's own instruments (on every Mac),
// into the null output: nothing is heard. RigSelfTestRunner runs it after the note row; `RIG_SELFTEST_AU=<n>` runs only
// the first rows and this one, with n song switches (the soak: 30).
//
//   audio-units  (required on a Mac) off: a song with one is silent and says why; on: DLSMusicDevice from the scan plays
//                in its own process; its window opens (never shown); a setting changed there is in the song; its process
//                is killed: Rig plays on and loads it again, settings kept; it is stopped (a hang): Rig plays on, the place
//                says so, whoever asked for its window is answered, Try again brings it back; n switches between two songs with one each, a key held over
//                each: every one plays, nothing is left behind; off again: nothing runs
// The `audioUnits` section has the numbers: load, latency, render time, late blocks, memory.
#if os(macOS)
import AudioToolbox
import Foundation
import WebKit

final class RigSelfTestAudioUnits {
    private let host: RigHost
    private let report: RigSelfTestReport
    private let switches: Int
    private var bad: [String] = []
    private var section: [String: Any] = [:]
    static let row = "audio-units"
    static let dls = "646c7320-6170706c", sampler = "73616d70-6170706c"

    init(host: RigHost, report: RigSelfTestReport, switches: Int) {
        self.host = host
        self.report = report
        self.switches = switches
    }

    private static let page = #"""
    const { store, controller, engine } = window.__rig || {};
    const au = controller && controller.audioUnits;
    if (!au) return JSON.stringify({ error: 'no controller.audioUnits' });
    const wait = async (f, ms) => {
      const t0 = performance.now();
      while (performance.now() - t0 < ms) { if (f()) return Math.round(performance.now() - t0); await new Promise((r) => setTimeout(r, 15)); }
      return -1;
    };
    const st = window.__auTest = window.__auTest || {};
    const settle = () => wait(() => au.status(0).state === 'ready', 12000);
    if (phase === 'begin') {
      st.was = store.get().settings.currentSongId;
      const song = (name, id, nm) => store.addSong({ name, patch: { slots: [{ instrument: { type: 'au', id, name: nm, maker: 'Apple' },
        gain: 1, sends: { reverb: 0, delay: 0, chorus: 0 } }, null, null, null] }, drone: { mode: 'off' } }, { setlistId: null });
      st.a = song('AU test A', dls, 'DLSMusicDevice');
      st.b = song('AU test B', sampler, 'AUSampler');
      await controller.selectSong(st.a);
      await wait(() => au.status(0).state === 'failed', 3000);
      return JSON.stringify({ off: au.status(0), listed: au.list() });
    }
    if (phase === 'on') {
      const t0 = performance.now();
      store.set('settings.audioUnits', true);
      const list = await au.load();
      const ms = await settle();
      return JSON.stringify({ found: list.map((x) => x.ref.id), count: list.length, readyMs: ms, state: au.status(0) });
    }
    if (phase === 'state') {
      return JSON.stringify({ state: store.getSong(st.a).patch.slots[0].instrument.state || '', status: au.status(0) });
    }
    if (phase === 'window') {
      const ok = await au.openWindow(0, 'DLSMusicDevice');
      const ms = ok ? await wait(() => au.status(0).window, 6000) : -1;
      return JSON.stringify({ ok, ms });
    }
    if (phase === 'ask') { // while its process is stopped: not waited for here
      st.asked = null;
      au.openWindow(0, 'DLSMusicDevice').then((ok) => { st.asked = ok; });
      return JSON.stringify({ ok: true });
    }
    if (phase === 'hung') return JSON.stringify({ state: au.status(0), asked: st.asked });
    if (phase === 'which') return JSON.stringify({ state: au.status(0) });
    if (phase === 'retry') {
      const was = au.status(0).source;
      au.retry();
      const ms = await wait(() => au.status(0).source !== was && au.status(0).state === 'ready', 12000);
      return JSON.stringify({ ms, state: au.status(0) });
    }
    if (phase === 'ready') return JSON.stringify({ ms: await settle(), state: au.status(0) });
    if (phase === 'switch') {
      const to = n % 2 ? st.b : st.a;
      const t0 = performance.now();
      const ok = await controller.selectSong(to);
      const ms = Math.round(performance.now() - t0);
      const r = await settle();
      return JSON.stringify({ ok, ms, ready: r, state: au.status(0) });
    }
    if (phase === 'end') {
      if (st.was) await controller.selectSong(st.was);
      store.deleteSong(st.a); store.deleteSong(st.b);
      store.set('settings.audioUnits', false);
      return JSON.stringify({ ok: true });
    }
    return JSON.stringify({ error: 'phase' });
    """#

    /// The page's answer, or after 45 s none (each phase has its own shorter limits): the rows after this one still run.
    private func js(_ phase: String, n: Int = 0, _ next: @escaping ([String: Any]) -> Void) {
        var waiting = true
        after(45) { [self] in
            guard waiting else { return }
            waiting = false
            bad.append("\(phase): no answer in 45 s")
            RigSelfTestHang.sample("audio-units-\(phase)", also: Self.ownHosts())
            next([:])
        }
        host.webView.callAsyncJavaScript(Self.page, arguments: ["phase": phase, "n": n, "dls": Self.dls, "sampler": Self.sampler],
                                         in: nil, in: .page) { [self] r in
            guard waiting else { return }
            waiting = false
            var out: [String: Any] = ["error": "no answer"]
            switch r {
            case .success(let v):
                if let s = v as? String, let d = try? JSONSerialization.jsonObject(with: Data(s.utf8)) as? [String: Any] { out = d }
            case .failure(let e): out = ["error": e.localizedDescription]
            }
            if let e = out["error"] { bad.append("\(phase): \(e)") }
            next(out)
        }
    }

    private func after(_ s: TimeInterval, _ f: @escaping () -> Void) {
        DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: f)
    }
    private func note(_ on: Bool, _ n: Int) {
        host.post(Data(#"{"v":1,"op":"play","e":"\#(on ? "on" : "off")","n":\#(n),"vel":100}"#.utf8))
    }
    /// The output's peak over `s` seconds from now, dBFS.
    private func peak(_ s: TimeInterval, _ next: @escaping (Double) -> Void) {
        _ = host.nullSinkPeak(reset: true)
        after(s) { [self] in
            let p = host.nullSinkPeak(reset: false)
            next(p > 0 && p.isFinite ? 20 * log10(Double(p)) : -200)
        }
    }
    private var live: [RigAudioUnits.Instance] { Array(host.audioUnits.instances.values) }
    /// The one the page says is playing. Others can be there too: loaded ahead, or fading out, which takes longer where the
    /// output runs late (GitHub's Macs, a third of full speed).
    private func playing(_ next: @escaping (RigAudioUnits.Instance?) -> Void) {
        js("which") { [self] r in
            let id = ((r["state"] as? [String: Any])?["source"] as? NSNumber)?.uint32Value
            next(id.flatMap { host.audioUnits.instances[$0] })
        }
    }

    func run(_ done: @escaping () -> Void) {
        let t = Date()
        js("begin") { [self] r in
            let off = r["off"] as? [String: Any] ?? [:]
            if off["reason"] as? String != "off" { bad.append("while off the place says \(off)") }
            if !(r["listed"] is NSNull) { bad.append("scanned while off") }
            if !live.allSatisfy({ $0.loadedAt == nil }) { bad.append("a plugin was loaded while off") }
            js("on") { [self] r in
                let ms = (r["readyMs"] as? NSNumber)?.intValue ?? -1
                section["found"] = r["count"]
                section["firstLoadMs"] = ms
                if !(((r["found"] as? [String]) ?? []).contains(Self.dls)) { bad.append("the scan has no DLSMusicDevice") }
                if ms < 0 { bad.append("DLSMusicDevice did not load: \(r["state"] ?? "?")") }
                if live.contains(where: { $0.au?.isLoadedInProcess == true }) { bad.append("a plugin runs inside Rig") }
                if Self.ownHosts().isEmpty { bad.append("no process of its own for the plugins") }
                plays("the first note") { [self] in measure { [self] in stepWindow { [self] in stepCrash { [self] in
                    stepHang { [self] in stepSwitches(0) { [self] in kept("after the switches") { [self] in finish(t, done) } } }
                } } } }
            }
        }
    }

    private func plays(_ what: String, _ next: @escaping () -> Void) {
        note(true, 60)
        peak(0.35) { [self] db in
            note(false, 60)
            if db < -60 { bad.append("\(what): \(Int(db)) dBFS") }
            section["db"] = Int(db)
            after(0.1, next)
        }
    }

    /// Two seconds of notes: latency, late blocks and the render thread's time per block.
    private func measure(_ next: @escaping () -> Void) {
        playing { [self] i in
            section["atStart"] = all(i)
            guard let i else { return next() }
            var avg = 0.0, worst = 0.0
            rig_apple_au_times(i.thread, &avg, &worst)
            for k in 0..<8 { after(Double(k) * 0.25) { [self] in note(true, 48 + k * 3) } }
            after(2.2) { [self] in
                rig_apple_au_times(i.thread, &avg, &worst)
                let s = RigAudioUnits.stats(i)
                section["latencyFrames"] = Int(s.latency)
                section["late"] = Int(s.late)
                section["renderAvgUs"] = (avg * 10).rounded() / 10
                section["renderWorstUs"] = worst.rounded()
                for k in 0..<8 { note(false, 48 + k * 3) }
                next()
            }
        }
    }

    /// `again`: macOS once gave no answer about the window (GitHub's Intel Mac). What the player sees is a sentence, and the
    /// button works a second time: so here, with both processes sampled for whoever looks for the reason.
    private func stepWindow(again: Bool = false, _ next: @escaping () -> Void) {
        js("window") { [self] r in
            section["windowMs"] = r["ms"]
            if r["ok"] as? Bool == false, !again {
                section["windowAskedTwice"] = true
                RigSelfTestHang.sample("audio-units-window", also: Self.ownHosts())
                return after(1) { [self] in stepWindow(again: true, next) }
            }
            if (r["ms"] as? NSNumber)?.intValue ?? -1 < 0 { bad.append("its window did not open") }
            guard let i = live.first(where: { $0.window != nil }) else {
                bad.append("no window on the Swift side")
                return next()
            }
            if i.window?.isVisible == true { bad.append("the self-test's window is on screen") }
            // what a hand on one of its sliders does
            let go = once("a change in its window") { [self] in
                i.window?.close() // takes its settings
                after(0.6) { [self] in js("state") { [self] r in
                    let s = r["state"] as? String ?? ""
                    section["stateChars"] = s.count
                    if !s.hasPrefix("z1:") { bad.append("the changed setting is not in the song") }
                    playing { [self] now in
                        section["afterChange"] = all(now)
                        if now !== i { bad.append("the change loaded it again") }
                        next()
                    }
                } }
            }
            i.queue.async { [self] in
                if let p = i.au?.parameterTree?.allParameters.first(where: { $0.flags.contains(.flag_IsWritable) }) {
                    p.value = p.value == p.maxValue ? p.minValue : p.maxValue
                    moved = (p.address, p.value)
                }
                after(0.2, go)
            }
        }
    }

    /// `next` once: when what it is given to calls it, or after 20 s without that. Main thread.
    private func once(_ what: String, _ next: @escaping () -> Void) -> () -> Void {
        var waiting = true
        after(20) { [self] in
            guard waiting else { return }
            waiting = false
            bad.append("\(what): no answer in 20 s")
            RigSelfTestHang.sample("audio-units-plugin", also: Self.ownHosts())
            next()
        }
        return { if waiting { waiting = false; next() } }
    }

    /// Only a process that macOS puts under whoever started this app (another host's plugins are not ours to stop).
    static func ownHosts() -> [pid_t] {
        typealias Responsible = @convention(c) (pid_t) -> pid_t
        guard let f = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_get_pid_responsible_for_pid") else { return [] }
        let responsible = unsafeBitCast(f, to: Responsible.self)
        var pids = [pid_t](repeating: 0, count: 8192)
        let n = Int(proc_listallpids(&pids, Int32(pids.count * MemoryLayout<pid_t>.size)))
        return pids.prefix(max(0, n)).filter { pid in
            guard pid > 1, pid != getpid(), responsible(pid) == responsible(getpid()) else { return false }
            var name = [CChar](repeating: 0, count: 256)
            proc_name(pid, &name, 256)
            return String(cString: name).hasPrefix("AUHostingService")
        }
    }

    private func stepCrash(_ next: @escaping () -> Void) {
        let own = Self.ownHosts()
        guard !own.isEmpty else {
            section["crash"] = "not tested: the plugins' process was not found"
            return next()
        }
        note(true, 64)
        after(0.2) { [self] in
            let before = host.nullSinkStats()
            own.forEach { kill($0, SIGKILL) }
            after(0.25) { [self] in
                note(false, 64)
                js("ready") { [self] r in
                    let s = host.nullSinkStats()
                    section["crash"] = ["killed": own.count, "backMs": r["ms"] ?? -1, "framesMeanwhile": Int(s.frames - before.frames)]
                    if (r["ms"] as? NSNumber)?.intValue ?? -1 < 0 { bad.append("not loaded again after its process ended: \(r["state"] ?? "?")") }
                    if s.frames == before.frames { bad.append("Rig's audio stopped with it") }
                    plays("the note after the crash") { [self] in kept("after the crash", next) }
                }
            }
        }
    }

    /// The setting changed in its window, and whether a plugin loaded since still has it.
    private var moved: (AUParameterAddress, AUValue)?
    private func kept(_ what: String, _ next: @escaping () -> Void) {
        playing { [self] i in
            section[what] = all(i)
            guard let (address, want) = moved, let i, i.instrument == Self.dls, i.loadedAt != nil else {
                bad.append("\(what): no setting to compare")
                return next()
            }
            let go = once("\(what): its setting", next)
            i.queue.async { [self] in
                let got = i.au?.parameterTree?.parameter(withAddress: address)?.value
                DispatchQueue.main.async { [self] in
                    if got != want { bad.append("\(what): its setting is \(got.map { "\($0)" } ?? "gone"), not \(want)") }
                    go()
                }
            }
        }
    }

    /// Its process stops answering (as a plugin in an endless loop): Rig's own sound goes on, the place says so, and
    /// "Try again" brings it back.
    private func stepHang(_ next: @escaping () -> Void) {
        let own = Self.ownHosts()
        guard !own.isEmpty else { return next() }
        speed(1) { [self] free in
            note(true, 62)
            after(0.1) { [self] in
                own.forEach { kill($0, SIGSTOP) }
                js("ask") { _ in }
                speed(2.6) { [self] hung in
                    note(false, 62)
                    js("hung") { [self] r in
                        own.forEach { kill($0, SIGCONT) }
                        let st = r["state"] as? [String: Any] ?? [:]
                        if st["reason"] as? String != "hung" { bad.append("a hung plugin: the place says \(st)") }
                        if r["asked"] as? Bool != false { bad.append("a hung plugin: no answer about its window") }
                        js("retry") { [self] r in
                            if (r["ms"] as? NSNumber)?.intValue ?? -1 < 0 { bad.append("Try again after a hang: \(r["state"] ?? "?")") }
                            plays("the note after the hang") { [self] in
                                speed(1) { [self] later in
                                    section["hang"] = ["framesPerSecond": Int(hung), "before": Int(free), "after": Int(later),
                                                       "says": st["reason"] ?? "?"] as [String: Any]
                                    // full speed; or, on a shared machine that is late by itself, no slower than without the hang.
                                    // Waiting for the plugin would be 0.
                                    if hung < 0.9 * 48000, hung < 0.6 * min(free, later) {
                                        bad.append("Rig's audio waited for a hung plugin (\(Int(hung)) frames a second, \(Int(free)) before)")
                                    }
                                    kept("after the hang", next)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    /// Frames a second that the output takes in the next `s` seconds, by the clock on the wall.
    private func speed(_ s: TimeInterval, _ next: @escaping (Double) -> Void) {
        let t0 = ProcessInfo.processInfo.systemUptime
        let f0 = host.nullSinkStats().frames
        after(s) { [self] in
            next(Double(host.nullSinkStats().frames - f0) / (ProcessInfo.processInfo.systemUptime - t0))
        }
    }

    private var switchMs: [Int] = []
    private var silent = 0
    private func stepSwitches(_ k: Int, _ next: @escaping () -> Void) {
        guard k < switches else {
            switchMs.sort()
            section["switches"] = ["count": switchMs.count, "medianMs": switchMs.isEmpty ? 0 : switchMs[switchMs.count / 2],
                                   "worstMs": switchMs.last ?? 0, "silent": silent, "residentMB": Self.residentMB()]
            if silent > 0 { bad.append("\(silent) of \(switches) switches were silent") }
            // the songs around are loaded ahead (at most 4), and one may still ring out
            after(2) { [self] in fewer(than: 7, tries: 12, next) }
            return
        }
        if k == 1 { section["residentMBAtStart"] = Self.residentMB() }
        note(true, 55) // held over the switch
        js("switch", n: k + 1) { [self] r in
            switchMs.append((r["ms"] as? NSNumber)?.intValue ?? -1)
            if r["ok"] as? Bool != true || (r["ready"] as? NSNumber)?.intValue ?? -1 < 0 {
                bad.append("switch \(k + 1): \(r["state"] ?? "?")")
            }
            note(false, 55)
            after(0.05) { [self] in
                note(true, 67)
                peak(0.2) { [self] db in
                    note(false, 67)
                    if db < -60 { silent += 1 }
                    stepSwitches(k + 1, next)
                }
            }
        }
    }

    /// A song that has gone closes its plugins when its last note is over, which is later where the output runs late.
    private func fewer(than n: Int, tries: Int, _ next: @escaping () -> Void) {
        let open = host.audioUnits.instances.count
        if open >= n, tries > 0 { return after(0.5) { [self] in fewer(than: n, tries: tries - 1, next) } }
        section["instancesLeft"] = open
        if open >= n { bad.append("\(open) plugins still loaded") }
        next()
    }
    /// For the report: every plugin there is, the playing one marked.
    private func all(_ playing: RigAudioUnits.Instance?) -> [String] {
        live.sorted { $0.id < $1.id }.map {
            "\($0.id) \($0.instrument)\($0.loadedAt == nil ? " not loaded" : "")\($0.window == nil ? "" : " window")\($0 === playing ? " plays" : "")"
        }
    }

    private static func residentMB() -> Int {
        var i = mach_task_basic_info()
        var n = mach_msg_type_number_t(MemoryLayout<mach_task_basic_info>.size / MemoryLayout<natural_t>.size)
        let ok = withUnsafeMutablePointer(to: &i) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(n)) {
                task_info(mach_task_self_, task_flavor_t(MACH_TASK_BASIC_INFO), $0, &n)
            }
        }
        return ok == KERN_SUCCESS ? Int(i.resident_size >> 20) : -1
    }

    private func finish(_ t: Date, _ done: @escaping () -> Void) {
        js("end") { [self] _ in
            after(1.5) { [self] in
                if live.contains(where: { $0.loadedAt != nil }) { bad.append("plugins still run after the setting went off") }
                section["bad"] = bad
                report.set("audioUnits", section)
                let num = { (k: String) in "\(self.section[k] ?? "?")" }
                report.check(Self.row, bad.isEmpty, ms: Date().timeIntervalSince(t) * 1000, bad.isEmpty
                    ? "\(num("found")) found, loaded in \(num("firstLoadMs")) ms, \(num("latencyFrames")) frames late by design, "
                        + "render \(num("renderAvgUs")) us (worst \(num("renderWorstUs"))), \(num("late")) late blocks, "
                        + "crash \(num("crash")), hang \(num("hang")), switches \(num("switches"))"
                    : bad.joined(separator: "; "))
                done()
            }
        }
    }
}
#endif
