// Lane PL8 (the D39 gate's host fix, PL8-LANE.md "Host fix design" and the midway review,
// native/docs/reviews/pl8-hostfix-midway.md): the main page with its window hidden. WebKit's visibility-based process
// suppression held every task a hidden page queued (MessageChannel, postMessage, timers) for 100 to 200 ms while
// script from Swift ran at once (macOS 27), so remote-host's lag governor read an idle page as loaded and refused
// trusted work (the gate's misses). RigPower's `page` hold turns the suppression off while the remote is on or a
// plugin runs (RigHost). Run after the plugin rows (its acts load plugin-actions.js, which plugins-off checks the page
// never asked for before them), in this order:
//
//   page-hold-plugins     (T8, M2) after the plugin rows (stopped, suspended, failed runners stay in RigPlugins'
//                         list): `plugins` is released within its debounce, the hold is off, and it changed at most
//                         maxEdges times since launch (no flapping)
//   page-hidden-tasks     (T1, T9) the remote on: the window ordered out, then closed with the web view in no window
//                         (as menu-bar mode closes it): 20 idle probes each (Swift's script posts a MessageChannel
//                         task and times it), p95 <= probeMaxMs. Judged by the waits; the switch's read-back is only
//                         reported (M5: a copy of the preferences would read back what was set and do nothing).
//                         Then the remote off: the release takes effect, a probe (releaseGap s apart) waits
//                         >= releaseWaitMs within releaseWindow s (T9; WebKit lets the OS nap the page again in its
//                         own time, 5 to 10 s measured). Required when WebKit has the switch; a warning otherwise.
//   page-hidden-governor  (T2, M4) hidden and held, three load shapes, trusted plugin acts (Swift's path,
//                         __rigShell.pluginAct; `stopClick`, a no-op with the click off): (1) an 80 ms page task
//                         queued, an act (its probe queues behind it), then, once the governor's reading shows >= 50 ms
//                         (its read-only hook, __rigShell.pluginLag), an act in the same turn: rate-limited; 400 ms
//                         idle: ok.
//                         (2) a heavy act by IPC (M3): a script acts then works 80 ms, a second script queued at once
//                         acts: rate-limited (its probe is still out: the governor fails closed). (3) 60 ms page tasks
//                         back to back for 2 s, an act every 150 ms: every act after the first is rate-limited (the
//                         first is judged on the reading from before the load; that reading is made stale first, so
//                         the first act's probe is the first reading taken in the load); acts 400 ms after it run.
//   page-hidden-flood     (T5, M6) a trusted plugin sending heavy acts (each 20 ms of main thread: the controller's
//                         stopClick wrapped for the row) at 20/s for floodSecs, hidden and held, then with the window
//                         on screen: the acts' main-thread share <= maxShare (the per-device 100 ms/s budget plus its
//                         burst) and hidden <= visible + 10 %; the Mac's own input (script from Swift, the way a
//                         pedal's PANIC reaches the page) and a page task, p95 <= 50 ms while it lasts.
//   page-hidden-reload    (T7) closed and held again (the remote back on), the main page's WebContent process killed:
//                         after RigHost's reload the hidden page's tasks still wait <= probeMaxMs. A new WebContent
//                         process isn't napped for its first 20 s or more, fix or not, so this shows the reload works
//                         while held, not that the hold outlives the process (PL8-LANE.md). Required when WebKit has
//                         the switch, as page-hidden-tasks.
// On a WebKit without the switch (skeptic S5), page-hidden-tasks and page-hidden-reload are warnings, but the governor
// and flood rows (and RigSelfTestSetFlow's plugins-setflow-gate) stay required and FAIL: without the fix the hidden
// page's tasks wait 100 to 200 ms, the governor refuses, and the gate misses. That loud failure is the accepted
// fail-safe: such a WebKit needs a new host fix before the D39 gate can hold, not a quieter self-test.
// On CI (RIG_SELFTEST_CI=1 from check.sh) the page-hidden-* rows are reported, not required, and flip to required only
// once they pass there, not after any green run (RigSelfTestCI, skeptic S1, REDPL8); page-hold-plugins times no WebKit
// work and stays required (PL8B, skeptic R2-3), unless the page step is not run for time (R1-3).
#if os(macOS)
import AppKit
import WebKit

final class RigSelfTestPageTasks {
    static let holdRow = "page-hold-plugins"
    static let row = "page-hidden-tasks"
    static let govRow = "page-hidden-governor"
    static let floodRow = "page-hidden-flood"
    static let reloadRow = "page-hidden-reload"
    /// A hidden page's idle task, p95, while held (without the fix: p50 about 100 ms, PL8-LANE.md).
    static let probeMaxMs = 10.0
    static let probes = 20
    static let probeGap = 0.1
    /// T9: after the release, some idle task waits at least this long within `releaseWindow` s. WebKit then only
    /// stops opting the page out of App Nap; the OS naps it again in its own time (measured 6 to 11 s with probes
    /// 0.5 s apart; each probe is a script from Swift, which keeps the process up while it runs, so not faster).
    static let releaseWaitMs = 50.0
    static let releaseWindow = 25.0
    static let releaseGap = 0.5
    /// T8: the hold's changes since launch (the plugin rows start and stop about 20 plugins).
    static let maxEdges = 30
    /// remote-host LAG_MAX_MS is 50 (trusted); the busy task is well over it.
    static let busyMs = 80
    static let loadMs = 2000
    static let loadTaskMs = 60
    static let loadActGap = 0.15
    /// T5: 20 acts a second, each 20 ms of main thread.
    static let floodSecs = 6.0
    static let floodGap = 0.05
    static let floodActMs = 20
    /// The per-device budget (BUDGET.deviceMsPerSec 100 ms/s, 10 %) plus its 200 ms burst over the span, plus slack.
    static let maxShare = 0.16
    static let spi = "_pageVisibilityBasedProcessSuppressionEnabled"

    private let host: RigHost
    private let report: RigSelfTestReport
    private let window: () -> NSWindow?
    private let reopen: () -> Void
    private let killed: () -> Void
    private var section: [String: Any] = [:]

    /// `window`: the one holding the main web view now; `reopen`: a new window takes the web view back (as
    /// menubar-hidden does after its close); `killed`: the runner counts T7's WebContent kill as expected.
    init(host: RigHost, report: RigSelfTestReport, window: @escaping () -> NSWindow?, reopen: @escaping () -> Void,
         killed: @escaping () -> Void) {
        self.host = host
        self.report = report
        self.window = window
        self.reopen = reopen
        self.killed = killed
    }

    /// WebKit's switch as the main web view's preferences read it back now (reported, never judged: M5).
    private func suppression() -> String {
        let p = host.webView.configuration.preferences
        guard p.responds(to: NSSelectorFromString(Self.spi)) else { return "no switch" }
        return (p.value(forKey: Self.spi) as? NSNumber)?.boolValue == true ? "on" : "off"
    }

    private func page(_ body: String, _ done: @escaping (Any?) -> Void) {
        host.webView.callAsyncJavaScript(body, arguments: [:], in: nil, in: .page) { r in
            switch r {
            case .success(let v): done(v)
            case .failure(let e): done("error: \(e.localizedDescription)")
            }
        }
    }

    private static func pct(_ v: [Double], _ p: Double) -> Double {
        let o = v.sorted()
        guard !o.isEmpty else { return .infinity }
        return o[max(0, Int((p * Double(o.count)).rounded(.up)) - 1)]
    }

    private static func r1(_ x: Double) -> Double { x.isFinite ? (x * 10).rounded() / 10 : -1 }
    private static func ms(since t: Date) -> Double { (Date().timeIntervalSince(t) * 10000).rounded() / 10 }
    private static func fmt(_ w: [Double]) -> String { "p50 \(r1(pct(w, 0.5))) / p95 \(r1(pct(w, 0.95))) ms" }

    /// The wait of one task the page queues now (a MessageChannel post, as remote-host's governor probes).
    static let probe = #"""
        const t = performance.now();
        return await new Promise((res) => {
          const m = new MessageChannel();
          m.port1.onmessage = () => { m.port1.close(); res(performance.now() - t); };
          m.port2.postMessage(0);
        });
        """#

    /// `n` idle probes `gap` s apart (Swift's clock); the waits in ms (-1: no answer). `stop`: end early.
    private func probeRun(_ n: Int = probes, gap: Double = probeGap, stop: (([Double]) -> Bool)? = nil,
                          _ done: @escaping ([Double]) -> Void) {
        var got: [Double] = []
        func one() {
            if got.count == n || (stop?(got) ?? false) { return done(got) }
            page(Self.probe) { v in
                got.append((v as? NSNumber)?.doubleValue ?? -1)
                DispatchQueue.main.asyncAfter(deadline: .now() + gap) { one() }
            }
        }
        one()
    }

    private func summary(_ w: [Double]) -> [String: Any] {
        let ok = w.filter { $0 >= 0 }
        return ["n": w.count, "p50": Self.r1(Self.pct(ok, 0.5)), "p95": Self.r1(Self.pct(ok, 0.95)),
                "max": Self.r1(ok.max() ?? .infinity), "unanswered": w.count - ok.count, "all": w.map(Self.r1)]
    }

    private func passes(_ w: [Double]) -> Bool {
        !w.isEmpty && !w.contains { $0 < 0 } && Self.pct(w, 0.95) <= Self.probeMaxMs
    }

    private var spiThere: Bool { suppression() != "no switch" }

    func run(_ done: @escaping () -> Void) {
        holdReleased { [self] in
            let t = Date()
            guard let w = window(), let port = host.bus.startForTest() else {
                // S5: the governor and flood rows are required with or without the switch, as when they run
                for (r, req) in [(Self.row, spiThere), (Self.govRow, true), (Self.floodRow, true),
                                 (Self.reloadRow, spiThere)] {
                    report.check(r, false, required: req, "not run: no window or the remote did not start")
                }
                return done()
            }
            section["port"] = port
            section["suppressionBefore"] = suppression()
            w.orderOut(nil)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [self] in
                page("return document.hidden;") { [self] hid in
                    let read1 = suppression()
                    probeRun { [self] ordered in
                        governor(hidden: (hid as? Bool) == true) { [self] in
                            flood("hidden") { [self] hiddenFlood in
                                closedAndReload(t, w, hid, read1, ordered, hiddenFlood, done)
                            }
                        }
                    }
                }
            }
        }
    }

    // MARK: T8

    /// The plugin rows have run (and stopped, suspended or failed their plugins): `plugins` is given back within
    /// RigPlugins.pageReleaseDelay, the hold is off, and it changed at most maxEdges times.
    private func holdReleased(_ done: @escaping () -> Void) {
        let t = Date()
        let power = RigPower.shared
        let end = Date().addingTimeInterval(RigPlugins.pageReleaseDelay + 2)
        func states() -> [String: Int] {
            var n: [String: Int] = [:]
            for r in (host.plugins?.runners.values).map(Array.init) ?? [] { n[r.state.rawValue, default: 0] += 1 }
            return n
        }
        func tick() {
            let free = power.count(.plugins) == 0 && !power.pageHeld && host.plugins?.holdsPageForTest != true
            if !free && Date() < end {
                return DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { tick() }
            }
            let st = states()
            let kept = st.values.reduce(0, +)
            let edges = power.pageEdges
            let ok = free && kept > 0 && edges <= Self.maxEdges && power.count(.remote) == 0
            let list = st.sorted { $0.key < $1.key }.map { "\($0.key) \($0.value)" }.joined(separator: ", ")
            var d = "after the plugin rows, \(kept) runner(s) kept (\(list)): `plugins` \(power.count(.plugins)), "
            d += "the hold \(power.pageHeld ? "on" : "off") after \(Self.ms(since: t)) ms (want off within "
            d += "\(RigPlugins.pageReleaseDelay + 2) s: the \(RigPlugins.pageReleaseDelay) s debounce), \(edges) "
            d += "change(s) since launch (want <= \(Self.maxEdges)), "
            d += "remote \(power.count(.remote)) (want 0), suppression reads \(suppression())"
            report.check(Self.holdRow, ok, ms: Self.ms(since: t), d)
            done()
        }
        tick()
    }

    // MARK: T1, T7, T9

    private func closedAndReload(_ t: Date, _ w: NSWindow, _ hid: Any?, _ read1: String, _ ordered: [Double],
                                 _ hiddenFlood: [String: Any], _ done: @escaping () -> Void) {
        // closed as menu-bar mode closes it: the web view in no window
        w.close()
        w.contentView = nil
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [self] in
            let read2 = suppression()
            probeRun { [self] closed in
                // T9 on the page's own process: the remote off, nothing else holds the page
                host.bus.setEnabled(false)
                let read3 = suppression()
                release(Self.releaseWindow) { [self] waits, relMs in
                    judgeTasks(t, hid, [read1, read2, read3], ordered, closed, waits, relMs)
                    // T7 held again (the remote back on). Whether the reloaded process naps again once let go isn't
                    // checked (skeptic S7: the row was dropped; PL8-LANE.md "Known")
                    _ = host.bus.startForTest()
                    reload { [self] in
                        host.bus.setEnabled(false)
                        report.set("pageHidden", section)
                        reopen()
                        flood("visible") { [self] visibleFlood in
                            judgeFlood(hiddenFlood, visibleFlood)
                            done()
                        }
                    }
                }
            }
        }
    }

    /// T9: idle probes `releaseGap` apart for up to `window` s after a release, until one waits >= releaseWaitMs;
    /// the waits and when that one came (nil: none did).
    private func release(_ window: Double, _ done: @escaping ([Double], Double?) -> Void) {
        let tRel = Date()
        let n = Int(window / Self.releaseGap)
        probeRun(n, gap: Self.releaseGap, stop: { $0.contains { $0 >= Self.releaseWaitMs } }) { w in
            done(w, w.contains { $0 >= Self.releaseWaitMs } ? Self.ms(since: tRel) : nil)
        }
    }

    private func judgeTasks(_ t: Date, _ hid: Any?, _ reads: [String], _ ordered: [Double], _ closed: [Double],
                            _ released: [Double], _ relMs: Double?) {
        section["hidden"] = hid ?? NSNull()
        section["suppression"] = ["orderedOut": reads[0], "closed": reads[1], "released": reads[2]]
        section["orderedOut"] = summary(ordered)
        section["closed"] = summary(closed)
        section["released"] = summary(released)
        section["releaseFirstLongMs"] = relMs ?? NSNull()
        report.set("pageHidden", section)
        var d = spiThere ? "" : "WebKit has no \(Self.spi) (not required); "
        d += "hidden \(hid ?? "?"), idle task wait with the remote on: ordered out \(Self.fmt(ordered)), closed "
        d += "\(Self.fmt(closed)) (want p95 <= \(Self.probeMaxMs) ms); remote off: a wait >= \(Self.releaseWaitMs) "
        d += relMs.map { "ms after \(Self.r1($0)) ms" } ?? "ms not within \(Self.releaseWindow) s"
        d += " (\(released.count) probes, max \(Self.r1(released.max() ?? -1)) ms); the switch reads back "
        d += "\(reads[0]) / \(reads[1]) / \(reads[2]) (reported only)"
        let ok = (hid as? Bool) == true && passes(ordered) && passes(closed) && relMs != nil
        report.check(Self.row, ok, required: spiThere, ms: Self.ms(since: t), d)
    }

    /// T7: closed and held, the main page's WebContent process killed; RigHost reloads the page; its idle tasks.
    private func reload(_ done: @escaping () -> Void) {
        let t = Date()
        let pid = RigPluginSandbox.pid(of: host.webView)
        guard pid > 0 else {
            report.check(Self.reloadRow, false, required: spiThere, "not run: no WebContent pid")
            return done()
        }
        killed()
        Darwin.kill(pid, SIGKILL)
        let end = Date().addingTimeInterval(20)
        func ready() {
            page("return !!(window.__rig && window.__rig.store) && await window.__rig.ready.then(() => true);") {
                [self] v in
                let pid2 = RigPluginSandbox.pid(of: host.webView)
                if (v as? Bool) == true, pid2 > 0, pid2 != pid { return after(pid2) }
                guard Date() < end else {
                    report.check(Self.reloadRow, false, required: spiThere, ms: Self.ms(since: t),
                                 "the page did not come back within 20 s after its process \(pid) was killed")
                    return done()
                }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { ready() }
            }
        }
        func after(_ pid2: pid_t) {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [self] in
                page("return document.hidden;") { [self] hid in
                    probeRun { [self] w in
                        section["reload"] = summary(w)
                        let ok = (hid as? Bool) == true && passes(w)
                        var d = "process \(pid) killed, the page back in process \(pid2) after "
                        d += "\(Self.ms(since: t)) ms, hidden \(hid ?? "?"), held: idle task wait \(Self.fmt(w)) "
                        d += "(want p95 <= \(Self.probeMaxMs) ms); the switch reads back \(suppression())"
                        report.check(Self.reloadRow, ok, required: spiThere, ms: Self.ms(since: t), d)
                        done()
                    }
                }
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { ready() }
    }

    // MARK: T2

    /// The act (a plugin's `rig.act` as Swift brings it), the governor's hook and the busy work, on the page.
    static let govSetup = #"""
        const from = { plugin: 'org.selftest.governor', name: 'Selftest Governor', session: 1,
          granted: ['stopClick'] };
        let k = 0;
        const G = window.__pl8gov = {
          act: async () => {
            const r = await window.__rigShell.pluginAct(from, { id: 'gov' + (++k), name: 'stopClick', args: [] });
            return r && r.ok ? 'ok' : String((r && r.error) || 'failed');
          },
          lag: async () => (window.__rigShell.pluginLag ? await window.__rigShell.pluginLag() : null),
          // PL8B (skeptic R1-1): shape 3's acts record the governor's reading as each arrives (the hook resolves
          // through promises only, so no task runs between the reading and the act it judges)
          actLogged: async () => { G.log.push(await G.lag()); return G.act(); },
          log: [],
          // page tasks for up to `ms` until `until()` holds (timers are throttled hidden; tasks are not)
          spin: async (ms, until) => {
            const t0 = performance.now();
            while (performance.now() - t0 < ms) { await G.task(); if (until && await until()) return true; }
            return false;
          },
          // until the governor's reading is over LAG_TICK_MS (100 ms) old with no probe out: the next act probes
          stale: () => G.spin(1000, async () => {
            const l = await G.lag();
            return l && l.outMs === null && l.ageMs > 120;
          }),
          busy: (ms) => { const end = performance.now() + ms; while (performance.now() < end) { /* the load */ } },
          task: () => new Promise((res) => {
            const m = new MessageChannel();
            m.port1.onmessage = () => { m.port1.close(); res(); };
            m.port2.postMessage(0);
          }),
          // one page task busy `ms`, queued now (ahead of any probe the next act posts)
          post: (ms) => {
            const m = new MessageChannel();
            m.port1.onmessage = () => { m.port1.close(); G.busy(ms); };
            m.port2.postMessage(0);
          },
          // page tasks busy `task` ms back to back for `total` ms: each queues the next before it works
          load: (total, task) => {
            const until = performance.now() + total;
            G.tasks = 0;
            const step = () => {
              if (performance.now() >= until) return;
              G.tasks++;
              const m = new MessageChannel();
              m.port1.onmessage = () => { m.port1.close(); step(); };
              m.port2.postMessage(0);
              G.busy(task);
            };
            step();
          },
        };
        return typeof window.__rigShell.pluginAct + ' ' + typeof window.__rigShell.pluginLag;
        """#

    /// Shape 1: the busy page task, act 1, then act 2 in the same turn as a reading of > 50 ms the hook showed. Act 1
    /// asks for a fresh reading only if the last is over LAG_TICK_MS (100 ms) old, so the shape first waits for that
    /// (page tasks, not timers: those are throttled hidden); up to 3 tries, in case remote-host's own tick probed.
    static let shapeTask = #"""
        const G = window.__pl8gov;
        let a1 = null, seen = null, tries = 0;
        while (!seen && tries < 3) {
          tries++;
          await G.stale();
          G.post(BUSY);
          a1 = await G.act(); // its probe queues behind the busy task
          await G.spin(600, async () => {
            const l = await G.lag();
            if (l && l.outMs === null && l.ms > 50 && l.ageMs < 200) seen = l;
            return !!seen;
          });
        }
        if (!seen) return { a1, seen: null, a2: 'not sent', tries };
        const a2 = await G.act(); // no task between the reading and this act: judged on it
        return { a1, seen, a2, tries };
        """#

    /// Shape 3's act: the governor's reading recorded as it arrives (R1-1).
    private func actLogged(_ done: @escaping (String) -> Void) {
        page("return await window.__pl8gov.actLogged();") { v in
            done(v as? String ?? "error: \(String(describing: v))")
        }
    }

    private func act(_ done: @escaping (String) -> Void) {
        page("return await window.__pl8gov.act();") { v in done(v as? String ?? "error: \(String(describing: v))") }
    }

    /// Hidden and held: the three load shapes (see the header).
    private func governor(hidden: Bool, _ done: @escaping () -> Void) {
        let t = Date()
        page(Self.govSetup) { [self] kind in
            guard (kind as? String) == "function function" else {
                report.check(Self.govRow, false,
                             "not run: __rigShell.pluginAct / pluginLag: \(String(describing: kind))")
                return done()
            }
            // warm-up: plugin-actions.js loaded, the instance made
            act { [self] warm in
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [self] in
                    page(Self.shapeTask.replacingOccurrences(of: "BUSY", with: "\(Self.busyMs)")) { [self] s1 in
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [self] in
                            act { [self] s1after in
                                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [self] in
                                    shapeIPC { [self] s2 in
                                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [self] in
                                            act { [self] s2after in
                                                shapeLoad(t, hidden, warm, s1, s1after, s2, s2after, done)
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    /// Shape 2: a heavy act by IPC: a script acts (its probe goes out: the reading was made stale first, and the script
    /// checks) then works busyMs; a second script, sent at once, acts while that probe is starved. Up to 3 tries, in
    /// case remote-host's own tick probed between the two scripts. [the heavy act, the second act, tries]
    private func shapeIPC(_ done: @escaping ([String]) -> Void) {
        func attempt(_ k: Int) {
            page("await window.__pl8gov.stale(); return 0;") { [self] _ in
                var r: [String] = ["?", "?"]
                var probed = false
                var n = 0
                let finish = { (i: Int, v: Any?) in
                    if i == 0, let a = v as? [Any] {
                        r[0] = a.first as? String ?? "?"
                        probed = (a.last as? Bool) == true
                    } else {
                        r[i] = v as? String ?? "error: \(String(describing: v))"
                    }
                    n += 1
                    guard n == 2 else { return }
                    if !probed && k < 3 {
                        return DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { attempt(k + 1) }
                    }
                    done(r + [probed ? "\(k)" : "no probe in \(k)"])
                }
                let heavy = "const G = window.__pl8gov; const a = await G.act(); const l = await G.lag(); "
                    + "G.busy(\(Self.busyMs)); return [a, !!l && l.outMs !== null];"
                page(heavy) { finish(0, $0) }
                page("return await window.__pl8gov.act();") { finish(1, $0) }
            }
        }
        attempt(1)
    }

    /// Shape 3: the reading made stale (as shapes 1 and 2), then page tasks back to back for loadMs with an act every
    /// loadActGap; acts once it is over. PL8B (skeptic R2-1): an act that arrives less than LAG_TICK_MS (100 ms) after
    /// the last reading sends no probe (remote-host noteRemote). Without the stale step the reading could be under
    /// 100 ms old when the load began (shape 2's last act probes an idle page just before; remote-host's own tick
    /// may probe too): then the first act sent no probe and the second sent the first one, ran on the pre-load
    /// reading (about 0 ms) with its probe just out, and got through. With the reading over 120 ms old when the load
    /// starts, in the same script (no task between the two, so no tick can probe in between), the first act always
    /// probes, and the second meets that probe still out or its reading of a 60 ms task: refused. Acts 3 and later
    /// can meet a reading up to about 240 ms old (skeptic R1-1, the instrumented runs: a tick's reading under 100 ms
    /// old makes an act post no probe, and the next act then meets it 240 ms old), 10 ms inside LAG_FRESH_MS (250
    /// ms); a reading over that counts as none and lets the act run. So each act's reading is recorded
    /// (`pageHidden.governor.loadReadings`), to show which reading let an act through, on CI too.
    static let loadScript = #"""
        const G = window.__pl8gov;
        const t0 = performance.now();
        let stale = false;
        for (let i = 0; i < 3 && !stale; i++) stale = await G.stale();
        const waited = performance.now() - t0;
        G.log = [];
        G.load(LOADMS, TASKMS);
        return [waited, stale];
        """#

    private func shapeLoad(_ t: Date, _ hidden: Bool, _ warm: String, _ s1: Any?, _ s1after: String, _ s2: [String],
                           _ s2after: String, _ done: @escaping () -> Void) {
        var during: [(Double, String)] = []
        var start = Date()
        let script = Self.loadScript.replacingOccurrences(of: "LOADMS", with: "\(Self.loadMs)")
            .replacingOccurrences(of: "TASKMS", with: "\(Self.loadTaskMs)")
        page(script) { [self] v in
            // the load starts after the stale wait: time the acts from there, as before the wait was added
            let r = v as? [Any]
            let waited = (r?.first as? NSNumber)?.doubleValue ?? 0
            let stale = (r?.last as? Bool) == true
            start = start.addingTimeInterval(waited / 1000)
            func next() {
                let at = Date().timeIntervalSince(start)
                // the last act leaves a task's length before the load's end
                guard at * 1000 < Double(Self.loadMs - Self.loadTaskMs) else { return after() }
                actLogged { r in
                    during.append(((at * 1000).rounded(), r))
                    DispatchQueue.main.asyncAfter(deadline: .now() + Self.loadActGap) { next() }
                }
            }
            func after() {
                let wait = max(0, Double(Self.loadMs) / 1000 - Date().timeIntervalSince(start)) + 0.4
                DispatchQueue.main.asyncAfter(deadline: .now() + wait) { [self] in
                    actLogged { [self] p1 in
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [self] in
                            actLogged { [self] p2 in
                                page("return [window.__pl8gov.tasks, window.__pl8gov.log];") { [self] v in
                                    let r = v as? [Any]
                                    let readings = (r?.count == 2 ? r?[1] as? [Any] : nil) ?? []
                                    judgeGov(t, hidden, warm, s1, s1after, s2, s2after, stale, during, [p1, p2],
                                             r?.first, readings)
                                    done()
                                }
                            }
                        }
                    }
                }
            }
            next()
        }
    }

    private func judgeGov(_ t: Date, _ hidden: Bool, _ warm: String, _ s1: Any?, _ s1after: String, _ s2: [String],
                          _ s2after: String, _ stale: Bool, _ during: [(Double, String)], _ after: [String],
                          _ tasks: Any?, _ readings: [Any]) {
        let d1 = s1 as? [String: Any] ?? [:]
        let seen = d1["seen"] as? [String: Any]
        let ok1 = d1["a2"] as? String == "rate-limited" && seen != nil && s1after == "ok"
        let ok2 = s2.count == 3 && Int(s2[2]) != nil && s2[1] == "rate-limited" && s2after == "ok"
        // the first act is judged on the reading from before the load. PL8B (skeptic R2-1): every act after it is
        // judged again; the stale reading before the load (shapeLoad) is what makes the second deterministic
        let rest = during.dropFirst()
        let ok3 = stale && rest.count >= 5 && rest.allSatisfy { $0.1 == "rate-limited" }
            && after.allSatisfy { $0 == "ok" }
        section["governor"] = ["warm": warm, "task": d1, "taskAfter": s1after, "ipc": s2, "ipcAfter": s2after,
                               "load": during.map { [$0.0, $0.1] }, "loadTasks": tasks ?? NSNull(), "loadAfter": after,
                               "loadStale": stale,
                               // R1-1: {ms, ageMs, outMs} as each act arrived: the load's acts, then the two after
                               "loadReadings": readings.map { Self.reading($0) },
                               "suppression": suppression()]
        let read = seen.map { "\($0["ms"] ?? "?") ms, \($0["ageMs"] ?? "?") ms old" } ?? "none seen"
        var d = "hidden \(hidden), suppression reads \(suppression()); (1) \(Self.busyMs) ms page task: act "
        d += "\(d1["a1"] ?? "?"), the reading \(read) (try \(d1["tries"] ?? "?") of 3), then an act "
        d += "\(d1["a2"] ?? "?") (want rate-limited), 0.4 s "
        d += "later \(s1after); (2) a heavy act by IPC \(s2.first ?? "?"), the next one \(s2.count > 1 ? s2[1] : "?") "
        d += "(want rate-limited; try \(s2.count > 2 ? s2[2] : "?") of 3), 0.4 s later \(s2after); (3) "
        d += "\(stale ? "the reading made stale" : "the reading NOT made stale in 3 s"), "
        d += "\(Self.loadMs) ms of \(Self.loadTaskMs) ms tasks "
        d += "(\(tasks ?? "?")): \(during.count) acts, the first \(during.first?.1 ?? "none"), then "
        d += "\(rest.filter { $0.1 == "rate-limited" }.count) of \(rest.count) rate-limited (want all, >= 5); after "
        d += "it \(after.joined(separator: ", ")) (want ok)"
        // R1-1: for an act after the first that ran, the reading it met (ms / age / probe out, "none": no probe out)
        let ran = rest.indices.filter { rest[$0].1 == "ok" && $0 < readings.count }
        if !ran.isEmpty {
            d += "; the ones that ran met " + ran.map { i in
                let x = Self.reading(readings[i])
                let f = { (k: String) in (x[k] as? Double).map { "\(Int($0))" } ?? "none" }
                return "act \(i + 1): \(f("ms")) / \(f("ageMs")) / \(f("outMs")) ms"
            }.joined(separator: ", ")
        }
        report.check(Self.govRow, hidden && ok1 && ok2 && ok3, ms: Self.ms(since: t), d)
    }

    /// One recorded reading, whole ms: {ms, ageMs, outMs (null: no probe out)}.
    static func reading(_ v: Any) -> [String: Any] {
        guard let l = v as? [String: Any] else { return ["none": true] }
        var out: [String: Any] = [:]
        for k in ["ms", "ageMs", "outMs"] {
            out[k] = (l[k] as? NSNumber).map { $0.doubleValue.rounded() } ?? NSNull()
        }
        return out
    }

    // MARK: T5

    /// The controller's stopClick wrapped to work floodActMs (put back by floodEnd); the main-thread time it took.
    static let floodSetup = #"""
        const c = window.__rig.controller;
        const F = window.__pl8flood = { orig: c.stopClick, busyMs: 0, acts: 0, t0: performance.now() };
        c.stopClick = function (...a) {
          const s = performance.now();
          while (performance.now() - s < WORK) { /* a heavy act */ }
          F.busyMs += performance.now() - s;
          F.acts++;
          return F.orig.apply(this, a);
        };
        return document.hidden;
        """#
    static let floodEnd = #"""
        const F = window.__pl8flood;
        window.__rig.controller.stopClick = F.orig;
        return { busyMs: F.busyMs, acts: F.acts, spanMs: performance.now() - F.t0 };
        """#

    /// One flood (`label`: hidden, held; or visible, the window on screen for it).
    private func flood(_ label: String, _ done: @escaping ([String: Any]) -> Void) {
        let visible = label == "visible"
        let w = window()
        if visible, let w {
            w.alphaValue = 1
            w.orderFrontRegardless()
        }
        let settle = visible ? 1.0 : 0.0
        DispatchQueue.main.asyncAfter(deadline: .now() + settle) { [self] in
            page(Self.govSetup) { [self] _ in
                page(Self.floodSetup.replacingOccurrences(of: "WORK", with: "\(Self.floodActMs)")) { [self] hid in
                    var results: [String] = []
                    var input: [Double] = []
                    var beat: [Double] = []
                    let start = Date()
                    func send() {
                        guard Date().timeIntervalSince(start) < Self.floodSecs else { return }
                        act { results.append($0) }
                        DispatchQueue.main.asyncAfter(deadline: .now() + Self.floodGap) { send() }
                    }
                    func sample() {
                        guard Date().timeIntervalSince(start) < Self.floodSecs else { return end() }
                        let sentAt = RigSelfTestClock.pageStampMs() // REDPL8: whole ms, as Date.now()
                        // the Mac's own input as it reaches the page (script from Swift), then a page task's wait
                        let body = "const late = Date.now() - \(sentAt);\n" + Self.probe.replacingOccurrences(
                            of: "res(performance.now() - t)", with: "res([late, performance.now() - t])")
                        page(body) { v in
                            let a = v as? [NSNumber] ?? []
                            if a.count == 2 {
                                input.append(a[0].doubleValue)
                                beat.append(a[1].doubleValue)
                            }
                        }
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { sample() }
                    }
                    func end() {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [self] in
                            page(Self.floodEnd) { v in
                                if visible, let w { w.alphaValue = 0 }
                                let f = v as? [String: Any] ?? [:]
                                let busy = (f["busyMs"] as? NSNumber)?.doubleValue ?? -1
                                let span = (f["spanMs"] as? NSNumber)?.doubleValue ?? 0
                                done(["hidden": hid ?? NSNull(), "sent": results.count, "ran": f["acts"] ?? -1,
                                      "ok": results.filter { $0 == "ok" }.count,
                                      "rateLimited": results.filter { $0 == "rate-limited" }.count,
                                      "share": span > 0 ? busy / span : -1, "busyMs": Self.r1(busy),
                                      "spanMs": Self.r1(span), "inputP95": Self.r1(Self.pct(input, 0.95)),
                                      "beatP95": Self.r1(Self.pct(beat, 0.95)), "samples": input.count])
                            }
                        }
                    }
                    send()
                    sample()
                }
            }
        }
    }

    private func judgeFlood(_ h: [String: Any], _ v: [String: Any]) {
        section["flood"] = ["hidden": h, "visible": v]
        report.set("pageHidden", section)
        let share = { (x: [String: Any]) in (x["share"] as? Double) ?? -1 }
        let p95 = { (x: [String: Any], k: String) in (x[k] as? Double) ?? -1 }
        let hShare = share(h), vShare = share(v)
        let vShown = (v["hidden"] as? Bool) == false
        let okH = (h["hidden"] as? Bool) == true && hShare >= 0 && hShare <= Self.maxShare
            && (0...50).contains(p95(h, "inputP95")) && (0...50).contains(p95(h, "beatP95"))
        let okCmp = !vShown || hShare <= vShare + 0.10
        let pc = { (x: Double) in "\(Self.r1(x * 100)) %" }
        var d = "\(Self.floodSecs) s of 20 acts/s, \(Self.floodActMs) ms each: hidden and held \(h["ran"] ?? "?") of "
        d += "\(h["sent"] ?? "?") ran, main-thread share \(pc(hShare)) (want <= \(pc(Self.maxShare))), the Mac's "
        d += "input p95 \(h["inputP95"] ?? "?") ms, a page task p95 \(h["beatP95"] ?? "?") ms (want <= 50); "
        d += vShown ? "on screen \(v["ran"] ?? "?") of \(v["sent"] ?? "?") ran, share \(pc(vShare)), input p95 "
            + "\(v["inputP95"] ?? "?") ms (want hidden <= on screen + 10 %)"
            : "on screen: not shown here (document.hidden \(v["hidden"] ?? "?")), not compared"
        report.check(Self.floodRow, okH && okCmp, d)
    }
}
#endif
