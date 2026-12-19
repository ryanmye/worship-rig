# PL8 host fix: midway review of the design (PL8-LANE.md "Host fix design", b2166a09)

Reviewer: a separate skeptic, before any code. Read: the design, "The gate", remote-host.js, RigPower/Host/Plugins/
PluginRunner/Bus, RigSelfTest(SetFlow), D37/D39/D49/D58/D60, the author's diag (`tier2/rigbuild/pl8/diag-src`), and
WebKit main's WebPageProxy, WebProcessProxy, ProcessThrottler, WebProcessPoolCocoa, WebProcessCocoa. Measured: a
scratch WKWebView probe (not Rig; two hidden views, the SPI toggled, IPC floods), one ~10 min run and one short run
on the mini (macOS 27.0.1): `tier2/rigbuild/pl8-midway/probe/` (`main.swift`, `run2.log`). Nothing committed.

**Verdict: CONTINUE WITH CHANGES.** Option (a) is the right shape and the SPI is the right switch. But the plugin
trigger as written never releases (M2), the security argument misses that acts arrive by IPC ahead of the probe
(M3), T2 is order-dependent (M4), and one run per variant can't carry a required gate (M1).

## Findings

**M1 (major): the switch is right; the mechanism and the numbers need more runs.**
- For the design: WebKit's source ties the SPI to the WebContent process's OS-level throttling. Off, the page keeps
  a near-suspended process assertion and never drops it (WebProcessProxy.cpp:1133-1143). App Nap is turned on for
  the WebContent run loop (WebProcessCocoa.mm:602). So "App Nap, not suppression" is a false choice: this SPI is
  WebKit's own opt-out of App Nap for that page. The fix removes the cause; it doesn't mask it. DOM timer
  throttling is a separate knob and stays on, as the lane says. Occlusion is the trigger, not a separate cause:
  the self-test's alpha-0 window reads hidden.
- Against it: in my minimal page, hidden with suppression on, p95 was 0 / 1 ms at 6, 26, 154 and 255 s; at 61 s
  and 571 s p50 stayed 0 but the worst of 20 waited ~186 ms, on both views. So the app's steady p50 ~100 ms (diag:
  uniform 0 to 189 ms) needs suppression plus something in the app or its long-hidden window, and the onset is
  time-dependent (none in the first 26 s). The diag runs are one each; the mid-span toggle is the only in-run A/B.
- Change: 3 runs of each diag variant (as today; off at launch; off mid-span; and new: off then on mid-span, the
  release). Time-series the idle probe from the moment of hiding. During one run, capture
  `log stream --predicate 'subsystem == "com.apple.WebKit" AND category == "ProcessSuspension"'` to show the
  assertion taken and dropped. Rewrite the lane's "Guess" and "Unverified" bullets with what the source shows,
  marked as read, not tested on this macOS's WebKit.

**M2 (major): "`.plugins` while `runners` is not empty" never lets go.** Runners stay in the dictionary after stop,
disable, failure and suspension (RigPlugins.swift:139 "keeps its runner"; states RigPluginRunner.swift:33-34). They
leave only at install or remove (RigPlugins.swift:230, 247). The hold would stay on until quit after any plugin ran.
- Change: hold while any runner is `starting`, `running` or `restarting`. Recompute from a `didSet` on
  `RigPluginRunner.state` (line 47) through `owner`. Don't use `changed()` (RigPlugins.swift:470, gated on
  Settings showing). Use an idempotent bool, as RigBus.setPowerHeld does (RigBus.swift:666-670).
- Scope note: integrations auto-start (RigPlugins.swift:130-131), so with one enabled the hold is all session.

**M3 (major, security): acts arrive by IPC and run ahead of the probe.** Measured in the probe, the same with the SPI
on or off: a MessageChannel task posted before 40 back-to-back `evaluateJavaScript` calls (5 ms busy each) ran after
all 40 (`afterN` 40, a 200 ms wait). At 20 ms each, it waited 801 ms. Remote acts come in that way (RigBus.swift:506
`remoteV2`), and plugin acts by `callAsyncJavaScript` (RigPlugins.swift:643).
- So the claim "an unsuppressed event loop … doesn't skip one running or queued ahead of the probe" holds for page
  tasks (async continuations, timers) but not for the acts themselves. A burst that has already arrived runs
  entirely on the previous reading. During a burst, the ms budgets bound it (remote-host.js:60-66, 824), not the
  governor.
- Fail-open: a reading older than 250 ms counts as none (remote-host.js:804), and `probing` stops a new probe (784).
  A probe starved for over 250 ms by IPC reads as "not lagging". This predates the fix. Today's constant ~100 ms
  readings covered for it by accident; after the fix nothing does.
- Answer to "does a flooder get more through?": yes, by design. Today's refusals are noise that breaks D49
  (DECISIONS.md:750-751: trusted works under the screen lock) and the intent of S4-2's unit test
  (remote-host.test.mjs:913). What stays: per device 100 ms/s (burst 200), the trusted pool 200 ms/s, SERIAL, and
  the plugin rates. That is the visible window's reach, which earlier reviews accepted, but it is unmeasured hidden.
- Change: (1) correct the Security bullets. (2) Add T5 (M6). (3) In its own small review: make the governor fail
  closed: a probe still out after LAG_MAX_MS reads as a lag of that age (`probing && now() - sent > LAG_MAX_MS`),
  with a node unit test for a starved probe. Interface and thresholds unchanged.

**M4 (major): T2 as written passes or fails on timing.**
- `noteRemote` judges the act on the last reading, and its new probe is async (remote-host.js:799-805). `lagTick`
  is a DOM timer, still throttled when hidden (window-timers: 7 of 20). An act after an idle spell is judged on a
  stale reading and goes through.
- Change: script the order. Post the 80 ms busy task B. Send act 1 (its probe queues behind B; act 1 may pass).
  Send act 2 within 250 ms of the probe's reading, which must show ≥ 50 ms (read it through a test hook) →
  `rate-limited`. Then idle 300 ms → `ok`.
- Add a second load shape: a heavy act through IPC (M3's case) instead of a page task.

**M5 (medium): private API.**
- Risks: no App Store is fine under D37 (DECISIONS.md:605-614). A later Mac App Store build must replace or drop
  the call; list it with the other WebKit SPIs. The deployment target is 14.5 (project.yml:41). I did not check that
  the selector exists on 14.5.
- Missing or renamed selector: `responds(to:)` skips the call → today's behaviour: the governor over-refuses (the
  safe side) and the gate fails. Not covered: a meaning that changes while the selector stays. The diag sets it
  through `webView.configuration.preferences`; if WebKit ever hands back a deep copy there, the setter and the
  readback both hit the copy and "reads false" passes with no effect. T1 must judge by the measured waits, never
  by the readback. Keep T1 required, and log the state once at launch.
- Wider reach than "the main web view": with the SPI off, the page takes a pool-wide
  `processSuppressionDisabledForPageCount` token (WebPageProxy.cpp:4161-4162). The pool applies it to every Network
  process (WebProcessPoolCocoa.mm `updateProcessSuppressionState`). Add that to "Not touched" and to the CPU
  measurement. Effect on other WebContent processes: per process in the source. My probe was inconclusive (the
  other view wasn't throttled at that moment).
- No adequate public alternative: `ProcessInfo.beginActivity` is per process (RigPower.swift:17-19: it doesn't
  reach WebContent); an alpha-0 window ordered in still reads hidden (shownAtStart); `inactiveSchedulingPolicy
  .none` is measured not to cover it; page audio holds an assertion (`takeAudibleActivity`) but is a hack. Accept.

**M6 (medium): the test plan needs these.**
- T5, a sustained flood: hidden and held, then visible, a trusted test device sends heavy acts at 20/s for 10 s.
  Assert: remote work's main-thread share hidden ≤ visible + 10 % and ≤ the budget plus slack; a page heartbeat's
  p95 stays bounded; PANIC lands within 50 ms. Mutation: the budgets off → T5 fails.
- T6: remote restored at launch (RigBus.swift:117, before the page loads). The SPI is off from the first load.
  Mutation: RigHost doesn't apply the state on subscribe.
- T7: kill the main WebContent while held (RigNavigation.swift:81-86 reloads). Waits stay ≤ 10 ms after reload.
- T8: a plugin stopped, suspended or failed releases the hold (M2). Mutation: the hold reads `!runners.isEmpty`.
- T9: the release has an effect, by measurement or the ProcessSuspension log (M1), not only "reads true".
- T10: the iOS target compiles. RigPower is shared (RigPower.swift:27-31); `.plugins` and the page hold are no-ops
  there.
- The CPU measurement: 60 s is shorter than the onset I saw. Use 10 min hidden, and include the Network process.

**M7 (medium): scope.**
- Remote-or-plugins beats plugins-only. Plugins-only leaves trusted phones over-refused under the screen lock and in
  menu-bar mode, against D49 and MAC_CHECK 19b (MAC_CHECK.md:785-789).
- Against always: `.remote` is held whenever the server is on, phones or not (RigBus.swift:666-670). It already
  holds PreventUserIdleSystemSleep, likely far costlier than WebContent wakeups. So the extra battery cost is
  probably small, but get a number on a laptop on battery: menu-bar mode, remote on, no phones, 10 min, Energy
  Impact and idle wakeups.
- Open question: T4 keeps `menubar` out, yet a closed-window pedal song switch likely steps in 100-200 ms. Measure.

**M8 (minor): edge cases to write into the design.**
- The screen lock: unmeasured. MAC_CHECK 19b should say what to expect under the hold.
- The closed window: my probe read 0 / 1 ms in no window with the SPI off, but that run wasn't throttled with it on
  either, so it is inconclusive. T1's closed state is the real check.
- A release mid-act only slows the tail. Re-entry: a derived bool, applied on edges and on subscribe (T4 counts).
- Avoid flapping: count `restarting` as held, debounce the release a few seconds, bound the toggles in T8.

## Not verified (plainly)
- I did not build Rig, run check.sh or the self-test, or reproduce the 100 ms waits in Rig. My probe is a minimal
  WKWebView app, one long run; its sporadic waits may not be the app's mechanism.
- The WebKit source is the main branch, not macOS 27.0.1's WebKit; line numbers are from that checkout.
- Not tested: the screen lock, a laptop on battery, the iPad build, macOS 14.5, the SPI's reach on other WebContent.
