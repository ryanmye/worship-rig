# PL8 host fix: skeptic review of the build (624de355..2c07f2a2)

Reviewer: a separate skeptic, after the build. Read: the six commits (7961e9e4, 000f7ee1, 21cba7c6, d2664c85,
8ccfacb9, 2c07f2a2), the midway review (`pl8-hostfix-midway.md`), PL8-LANE.md "Host fix: as built", CONTRACT_CHANGES
"PL8: the D39 gate's host fix", MAC_CHECK item 42 and the 19b note, and the code around them (RigPluginRunner's
states and stop/restart paths, RigBus.setPowerHeld, remote-host's governor, the self-test runner's budgets). Ran:
swift-unit, the remote and plugins node suites, one check.sh build and self-test of 2c07f2a2, two JS mutations and
two Swift mutations (below). Scratch only, on the tier-2 disk; nothing committed.

**Verdict: MERGE AFTER FIXES.** The fix is the right one and it works here: the gate passed again in my own run (p95
7.4 ms, 0 missed) and the SPI mutation fails it. Two things should not merge as they are: the newly required rows
have never run on the runner CI uses (S1), and the fail-closed governor has no way back from a probe that is never
answered (S2). Both are small. The rest is minor or docs.

## Findings

**S1 (major): CI's mac-check now requires rows that have only ever run on the screen-locked mini.**
`.github/workflows/native-core.yml:184` runs mac-check on `macos-15` (GitHub's 3-core virtual M1; MAC_CHECK.md
1486 measures it about 1.5x slower than the mini for the pre-plugin checks). After 8ccfacb9, `check.sh --stage
selftest` there requires `plugins-setflow-gate` (RigSelfTestSetFlow.swift:417, p95 ≤ 50 ms), `page-hidden-tasks`
(RigSelfTestPageTasks.swift:283: idle p95 ≤ 10 ms, and T9 needs the OS to nap the page again within 25 s),
`page-hidden-governor` and `page-hidden-flood`. None of them has run on macOS 15's WebKit or on that VM: lane-pl8 was
never pushed (`gh run list --branch lane-pl8` is empty), and PL8-LANE.md's own "Unverified" says "The gate on
GitHub's VM. Measured on the mini only." Failure scenario: the first push to v2-native turns mac-check red. Most
likely culprits: T9 (a VM whose WebContent isn't napped within 25 s of the release, or at all, while unlocked and
idle), the 10 ms p95 on a noisy VM, or the gate itself on a slower CPU (S3).
- Fix: before merging, run mac-check on the lane branch (the workflow already has a dispatch input, `mac_runner`,
  line 38-45; or push lane-pl8 and let it run) on macos-15 and, once, macos-26. If T9 doesn't re-nap there, make
  the release half of `page-hidden-tasks` its own row, required only where it has been seen to pass (as
  `page-hidden-reload-release` is reported). Record the CI numbers in PL8-LANE.md next to the mini's.
- Test that would fail without it: the CI run itself.

**S2 (major, low likelihood, high impact): a probe that never answers wedges every trusted and control act for good.**
`app/js/remote-host.js:788-795, 812`. `measure()` returns early while `probing`, and only the probe's callback clears
`probing`. Before the fix, a lost probe silently turned the governor off (fail open). Now `lagging()` returns true for
every tier on every later message, so every non-PANIC remote and plugin act is answered `rate-limited` until the page
reloads, with no log line. I checked this with a scratch test added to a copy of the suite: one held probe that is
never let go, then one act a second for 60 s: 60 of 60 refused, and no new probe was ever posted. Nothing I read
shows a WebKit MessageChannel probe getting lost (an entangled port with an `onmessage` listener is kept alive), so
the likelihood is low. But a lost probe would now take out the remote and every plugin for the rest of a set, and the
guard costs a few lines.
- Fix: give up on a probe that has been out past a bound well above any real starvation (say `LAG_FRESH_MS * 4` =
  1 s; the budgets make a real 1 s starvation by acts implausible). Count it as one reading of that age (still fail
  closed for that act), bump a generation so its late answer is ignored, and post a new probe. Log once.
- Test that would fail without it (node, remote-host.test.mjs): `heldProbe`, an act, then one act a second for 5
  s: assert a second probe was posted (`held.length >= 2`), then answer the newest one and assert the next act is
  `ok`. Today `held.length` stays 1 and every act is `rate-limited`.

**S3 (minor): by design, fail-closed now refuses the second act of a legitimate burst once the first act's own
synchronous work exceeds 50 ms.** remote-host.js:812. Act 1 posts the probe (noteRemote) and works W ms; act 2, already
queued by IPC, runs before the probe and sees it out W ms. On the mini a song switch is 14 to 28 ms (PL8-LANE.md
"A closed-window song switch"), so this never fired. On a slower Mac (the CI VM, an older Intel or 8 GB Mac), a
`selectSong` followed at once by the same change's `transposeBy` or `scenes.go` could be refused. SetFlow retries
after 260 ms (`plugins/setflow/lib/follower.js:41`), so the cost is a late step, not a lost one. Before the fix the
napped page refused these anyway; with the hold and fail-open it would have passed. That is the trade-off M3 asked
for, and T2 shape 2 tests it deliberately. Still, nobody has measured how long the follower's heavy acts take on
slower hardware.
- Fix: none in code. Add to MAC_CHECK 42: on the slowest Mac at hand, a song change from SetFlow with a key change
  and a section, and look at the plugin's status line for a retry. Keep the S1 CI run's gate numbers as the slow-Mac
  data point.

**S4 (minor): T7 can't fail, and MAC_CHECK 42 has nothing that covers it instead.** RigSelfTestPageTasks.swift:33-36,
286-326. The author says so plainly: a fresh WebContent process isn't napped for its first 20 s or more, so the
row passes with no SPI call. Whether WebKit keeps the page's suppression opt-out on a new process after a crash is
exactly the question T7 was asked to answer (midway T7). I judge this acceptable to merge, because the preference
lives on the UI-process side (WKPreferences / WebPageProxy) and survives the process. But that is a reading, not a
measurement, and none of MAC_CHECK 42's steps reloads the page.
- Fix: add a step to MAC_CHECK 42: remote on, window closed (menu-bar mode), View › Reload Window (or Activity
  Monitor › quit "Worship Rig Web Content"), wait 2 minutes hidden, then Next song and a fader from a trusted phone:
  both land at once, never "busy". Optionally a non-required soak row (hidden and held for 90 s after the reload,
  then probes) outside the 75 s budget, for a manual `--self-test` run only.
- Test that would fail without it: only that manual step (or the soak row), with the SPI call removed.

**S5 (minor): "a warning otherwise" is true only for `page-hidden-tasks` and `page-hidden-reload`.**
RigSelfTestPageTasks.swift:18, 155, 527, 627; RigSelfTestSetFlow.swift:417. With no SPI, `required: spiThere`
covers T1/T9 and T7. But `page-hidden-governor` and `page-hidden-flood` stay required, and so does the gate. All three
fail on a napped page: in my m1, one act got through during the governor's load shape, the flood's page task p95 was
191 ms, and the gate missed 17 of 40. So a macOS whose WebKit lacks the selector fails the self-test on three
required rows, while the header and RigHost.swift:414-417 suggest it degrades quietly. Failing loudly is arguably
right here, since check.sh runs on the build Macs, not users' Macs. But the code and the docs should agree. Also,
the not-run path at line 162 marks the governor and flood rows `required: spiThere` while their normal path is
always required.
- Fix: decide. Either say in the header and CONTRACT_CHANGES that a WebKit without the switch fails the page rows
  and the gate (my preference), and drop `spiThere` from line 162 for the governor and flood rows. Or make all four
  `required: spiThere`.
- Test: none needed beyond a reading. The mutation "`setProcessSuppression` returns false without calling" would
  show the rows' required flags.

**S6 (nit): T8's end state and edge count are the only tests of the debounce, and `restarting` has none.**
RigPlugins.swift:137-165. `runnersLive()` reads correctly to me:
- an edge-only bool, cancelled when a runner goes live;
- a work item that re-checks at fire time and holds `self` weakly;
- `restarting` counted live, so a crash restart's `.restarting → .stopped → .starting` (RigPluginRunner.swift:511-517)
  passes `.stopped` within one turn and only schedules and cancels a work item;
- stopGrace (2 s) is under the 3 s debounce, so a stopping plugin's last acts stay covered;
- `deinit` gives the hold back.

My mutation m2 (no debounce, and `restarting` not live) is caught, by T8's edge bound: 62 changes against 30 (see
"What I ran"). But that is the missing debounce. `restarting` alone, with a crash backoff under 3 s, is hidden by the
debounce. With a longer backoff no row watches the hold during a crash restart.
- Fix (optional): move the decision into a pure helper (`update(live:)` → take / schedule release / release),
  unit-tested in swift-unit beside power.swift: a restart storm (`running`, `restarting` for 5 s, `stopped`,
  `starting`, `running`, ×10) gives 1 take and 0 releases; the last stop gives 1 release after the delay.
- Test that would fail without it: that unit test, with `restarting` dropped from `live`.

**S7 (minor, docs): stale budget numbers and missing rows in the self-test docs.**
- MAC_CHECK.md:180 says check.sh kills the self-test "after 200 s", and MAC_CHECK.md:1482-1485 says "75 s of the
  plugin rows' own … `_exit(1)` at 165 s; `check.sh` adds 200 s". It is now 240 s and 275 s, with a third 75 s budget.
- RigSelfTest.swift:149-150's header gives the hard limit as "90 … then 75" and doesn't mention the page rows.
- RigSelfTest.swift:975-977 (`pageBudget`) says "about 45 s on the mini". Measured it is 53 s: my run went from the
  gate at 85.8 s to the last page row at 138.8 s, and the lane's own six runs took 138 to 139 s against 85 before.
  The 75 s budget still leaves about 22 s. But 15 s of the 53 is `page-hidden-reload-release` running its full
  window every time, because it has never passed (6 of 6, and mine). That buys a permanent warning in every check.sh
  summary and nothing else: drop it, or cut it to a few seconds and say it is informational.
- PL8-LANE.md "What was built" says the four adjusted tests' "fake probe never answered". It was the real
  MessageChannel (`o.probe` undefined), which node answers only on a later macrotask, never between the tests'
  awaits.

**S8 (nit): M5's "log the state once at launch" is only half done.** RigHost.swift:204-207, 419-430 log only when the
selector is missing. When the switch exists, nothing in the app's log says it was set, so a field report can't tell
"held" from "never applied". One `NSLog` per edge would do (the edges are a handful a session; `pageEdges` is 10 in
a whole self-test).

**S9 (nit): the SPI is set through `webView.configuration.preferences`, a fresh copy of the configuration on every
read.** RigHost.swift:206. This works because WebKit's configuration copy shares the WKPreferences object, and the
SPI mutation proves the effect on macOS 27. But that sharing is an implementation detail, and it is exactly M5's
"setter and readback both hit a copy" worry, at one remove. Keep a reference to `conf.preferences` from `init`
(line 163) and set it there. The readback in RigSelfTestPageTasks.swift:95-98 stays "reported only".

**S10 (nit): `__rigShell.pluginLag` and `holdsPageForTest` ship in the release build.** main.js:1724,
RigPlugins.swift:168. Both are read-only and only our own page and code can reach them (plugins run in their own
views), so there is no security issue. But the names say "test". Either gate them behind the self-test (as
`RigSelfTestScripts.pageHook` is) or drop "ForTest" from the name and keep them as diagnostics.

**S11 (nit): M5's "list it with the other WebKit SPIs" has no list to go in.** The three private selectors
(RigHost.swift:421; RigPluginRunner.swift:624-625, 643) are named only in CONTRACT_CHANGES and lane docs. Add one
line per SPI under DECISIONS D37's "Revisit when … App Store", so an App Store build has a checklist. Notarization
does not scan for private API, so D37's website download isn't at risk.

**S12 (nit): MAC_CHECK 42's self-test step has no command.** "run `Worship Rig --self-test`" gives no binary path and
no `RIG_SETFLOW_DIR`, so the gate won't run. `bash tools/mac/check.sh --stage apple-mac,selftest --jobs 3` on the
unlocked Mac does everything the step wants, including the gate, and writes `selftest.json`. Note also that the
self-test briefly shows an opaque 1280×800 window for the visible flood (about 7 s), so the person running it isn't
surprised.

## Coverage of the midway review

| Item | Addressed? | Where (2c07f2a2) | Notes |
|---|---|---|---|
| M1 switch right; 3 runs each, off-then-on, onset, ProcessSuspension log, rewrite | Yes (docs) | PL8-LANE.md 633-678 | 3 runs × 4 variants, the release variant included. Onset not measurable (screen lock; said). The log was captured and is reported honestly as not showing the suppression. Evidence is in scratch builds (`tier2/rigbuild/pl8/diag3-src`), not reproducible from the repo: claimed, plausible, and consistent with the SPI mutation |
| M2 hold only while starting/running/restarting, didSet via owner, idempotent | Yes | RigPluginRunner.swift:47-49; RigPlugins.swift:137-165 | T8 catches `!runners.isEmpty` (author's mutation). `restarting` alone untested (S6) |
| M3 (1) security bullets | Yes | PL8-LANE.md 619-631 | Accurate |
| M3 (2) T5 | Yes | RigSelfTestPageTasks.swift:551-628 | See M6/T5 |
| M3 (3) fail closed + node test | Yes, with a gap | remote-host.js:785-814; remote-host.test.mjs:936-959 | My mutation A (rule removed) fails the new test. No recovery from a lost probe (S2). Was not "its own small review", as M3 asked: it rode in with the host fix |
| M4 T2 scripted order, read hook, IPC shape | Yes | remote-host.js:1250-1259; plugin-actions.js:212; main.js:1724; RigSelfTestPageTasks.swift:385-470 | Shape 1 waits for a stale reading, then acts in the same turn as a seen > 50 ms reading. Shape 2 checks that a probe went out, up to 3 tries. Sound |
| M5 risks, missing selector, judge by waits, Network reach, log at launch | Mostly | RigHost.swift:413-433; CONTRACT_CHANGES PL8 | Waits judged, readback reported only. Network reach documented and in the CPU table. Not done: the launch log (S8) and the SPI list (S11). 14.5 unchecked (admitted) |
| M6 T5 flood | Partly | RigSelfTestPageTasks.swift:610-628 | Share and page-task p95 are judged. "hidden ≤ visible + 10 %" was skipped in every committed run and in mine (the window read hidden): only claimed, from one uncommitted run. "PANIC within 50 ms" is proxied by a script from Swift's arrival, not an actual PANIC. Reasonable, but say so |
| M6 T6 restored at launch | Yes | power.swift:49-57; RigPower.swift:88-90 | The author's mutation gave 3 failures. In RigHost the subscription (line 204) precedes `bus.restore()` anyway |
| M6 T7 kill WebContent while held | Row exists, cannot fail | RigSelfTestPageTasks.swift:286-326 | Admitted. See S4 |
| M6 T8 stopped/suspended/failed releases | Yes | RigSelfTestPageTasks.swift:188-216 | End state plus edge bound. My m2 (no debounce) caught: 62 edges against 30 |
| M6 T9 release has an effect, measured | Yes | RigSelfTestPageTasks.swift:257-265, 282 | Re-nap 6.4 s in my run. CI unknown (S1) |
| M6 T10 iOS compiles | Yes (by the author) | RigPower.swift:105-112 (`#if os(macOS)`) | The author's `check.sh` core + apple-sim on 8ccfacb passed (`tier2/rigbuild/pl8/final-core-sim/check.out`). The Swift is unchanged since. I read the log; I didn't rerun it |
| M6 CPU 10 min incl. Network | Yes, one run each | PL8-LANE.md 802-825 | Desktop on mains. Battery is MAC_CHECK 42 |
| M7 remote-or-plugins; battery number; closed-window switch | Yes / deferred / yes | RigPower.swift:80; MAC_CHECK 42; PL8-LANE.md 680-699 | Menubar kept out with a measurement (14 to 28 ms either way) |
| M8 screen lock note; closed window; re-entry on edges + subscribe; anti-flap | Yes | MAC_CHECK 19b (790-792); T1 closed half; RigPower.swift:106-111; RigPlugins.swift:85, 137-165 | The edge bound caught my no-debounce mutation (m2) |
| T1 hidden waits ordered out and closed | Yes | RigSelfTestPageTasks.swift:157-182, 220-284 | p95 1 ms in my run. The author's SPI mutation gave 158 / 197 ms. My m1: see "What I ran" |
| T2 | Yes | as M4 | All three shapes refused in my run, "after" acts ok |
| T3 the gate required | Yes | RigSelfTestSetFlow.swift:417 | Required on the mini's evidence only (S1) |
| T4 menubar doesn't hold | Yes | power.swift:16-18 | |
| T5 | Partly | as M6 | |
| T6 | Yes | as M6 | |
| T7 | No (cannot fail) | as M6 | S4 |
| T8 | Yes (end state) | as M6 | S6 |
| T9 | Yes | as M6 | |
| T10 | Yes (author's run) | as M6 | |

Were the four older tests weakened? No. Mutation B (the old default probe put back) fails exactly those four:
`ctl: on change…` :432, `Edited from…` :471, `round 2 N2-7…` :773 and `N7-6…` :1365. Under the old default the
probe never answered between the tests' awaits, so the governor never acted in them (fail open). Under the new
`(cb) => cb()` it reads 0 ms. Either way they test the budgets and ctl/toast logic, not the governor, so they test
the same thing as before. The governor tests pass their own probes and are unchanged.

## Admitted gaps: acceptable with MAC_CHECK 42, or blocking?

- **T7 can't fail**: acceptable, if MAC_CHECK 42 gets the reload step (S4).
- **The SPI on macOS 14.5 unverified**: acceptable. From memory (unverified here), the selector has been in
  WKPreferencesPrivate for many macOS releases. If it is missing, RigHost changes nothing and the governor
  over-refuses, a little more than before because it now fails closed. That is the safe side. The self-test fails
  loudly on such a WebKit (S5), so any older CI runner would show it.
- **Unlocked/visible window, battery, other WebContent processes untested**: acceptable. An unlocked, visible window
  is the case WebKit doesn't suppress in the first place. Battery cost was measured small on a desktop and goes to
  MAC_CHECK 42. Other WebContent processes are not touched by a per-page switch, by the source reading.
- **The gate and page rows on CI's macOS 15 VM**: not in the author's list, and the one I would not merge without (S1).

## What I ran (the mini, macOS 27.0.1, 2026-12-06; memory ≥ 75 % free, 41 GB free on Data)

- `bash tools/plugins/swift-unit.sh`: ok 1576 (power.swift included).
- `node --test test/unit/remote/remote-host.test.mjs`: 65 pass, 0 fail. `node --test test/unit/remote/*.test.mjs`:
  229 tests, 224 pass, 0 fail, 5 skipped. `node --test test/unit/plugins/*.test.mjs` (setflow-*, plugin-ops, topics,
  swift-unit and the rest): 147 pass, 0 fail.
- `tools/mac/check.sh --rev 2c07f2a2 --stage apple-mac,selftest --jobs 3` (own cache on tier 2): apple-mac PASS (40 s,
  1 warning, pre-existing in RigApp.swift:423). Selftest PASS in 139.4 s, 86 checks, every required one passed.
  Not required, did not pass: window-visible, window-timers, page-hidden-reload-release. The rows:
  - `plugins-setflow-gate` p50 6.2 / p95 7.4 / max 7.8 ms, 0 missed.
  - `page-hold-plugins`: off after 2.99 s, 10 edges, 12 runners kept.
  - `page-hidden-tasks`: ordered out and closed p95 1.0 ms; re-nap after 6.4 s.
  - `page-hidden-governor`: all three shapes refused as wanted, "after" acts ok.
  - `page-hidden-flood`: 41 of 116 ran, share 12.6 %, page task p95 1.0 ms; on-screen comparison not made (window
    read hidden).
  - `page-hidden-reload`: back in 3.1 s, p95 1.0 ms.
  - `webcontent`: 1 termination, 1 on purpose.
- Mutation A (JS): the fail-closed line removed. The new M3 test fails (1 of 65). Restored.
- Mutation B (JS): the test setup's default probe back to the real MessageChannel. 4 of 65 fail, the four above.
  With the fail-closed line also removed, they pass again and only the M3 test fails: the four depended on fail-open.
- Scratch test (JS, S2): a never-answered probe → 60 of 60 acts over 60 s `rate-limited`, 1 probe ever posted.
- Mutation m1 (Swift, check.sh `--src`): RigHost's `onPageAwake` doesn't call the SPI. Selftest FAIL, 4 required
  rows:
  - `plugins-setflow-gate`: 17 of 40 missed.
  - `page-hidden-tasks`: ordered out p95 188 ms, closed 194 ms.
  - `page-hidden-flood`: page task p95 191 ms.
  - `page-hidden-governor`: one load-shape act got through.

  `page-hidden-reload` passed (p95 1 ms), which confirms T7 can't fail. `page-hold-plugins` passed (expected: it
  doesn't look at the SPI). This matches the author's table, and backs S5: the governor row is required and fails
  on a page with no switch.
- Mutation m2 (Swift, check.sh `--src`): `pageReleaseDelay` 0 and `restarting` not live. Selftest FAIL, 1
  required row: `page-hold-plugins`, 62 hold changes since launch against a bound of 30. Every other row
  passed, the gate included (p95 7.9 ms).
- Not run: check.sh `core` / `apple-sim` (the author's 8ccfacb log read instead), the Electron/UI suites (not touched
  by this delta: the only app/js changes are remote-host.js, plugin-actions.js and two lines of main.js, covered by
  the node suites), CI.

## Unverified (said plainly)

- How the rows behave on GitHub's macos-15 / macos-26 VMs (S1): not run.
- That a MessageChannel probe can actually be lost in WebKit (S2). I believe not, from how WebKit keeps an entangled
  port with a listener alive, but I didn't test it.
- That WebKit keeps the page's suppression opt-out on a new WebContent process after a crash (S4): a reading of where
  the preference lives, not a measurement.
- How long SetFlow's heavy acts take on a slower Mac (S3).
- That the selector exists on macOS 14.5's WebKit: from memory only.
- The WebKit source line numbers in the lane: the midway reviewer's, not re-read by me.
- The author's diag runs, CPU table and mutation table: scratch evidence I did not rerun, except the SPI mutation
  (m1) and the fail-closed mutation (A).

## Round 2 (8bc8747d..5493db75: the fixes for S1 to S12, rebased onto V6ONLY)

**Verdict: MERGE.** Every S-finding is addressed in code or docs, and each fix I tested does what it says. The shape 3
question has an answer. Its second act gets through because of a rule that predates S2: an act within LAG_TICK_MS
of the last reading posts no probe. It happens with S2 reverted too, so it is not a regression hidden by a weaker
test. "From the third on" is still a real check, though a one-line change would make shape 3 deterministic again
(R2-1). Nothing below blocks. R2-1 and R2-2 are worth doing before or soon after merge.

### Shape 3's second act (the coordinator's question)

**Mechanism.** `noteRemote()` posts a probe only when the last reading is more than LAG_TICK_MS (100 ms) old
(remote-host.js:824). Shape 3 starts right after the act 0.4 s after shape 2 (`s2after`), whose probe on the idle page
gives a fresh reading of about 0 ms. If shape 3's first act arrives less than 100 ms after that reading, it posts no
probe. The 60 ms busy load script and four IPC hops sit in between, and here they measured 120 ms. The second act,
about 210 ms later, then posts the first probe taken under load. It is judged with that probe out 0 ms and the
pre-load reading (about 0 ms, or older than LAG_FRESH_MS and so none), so it runs. From the third act on, a reading
taken under load (60 ms) or a probe starved past 50 ms refuses every act. The gap is
20 ms from the threshold, and remote-host's own throttled `lagTick` can probe at any moment and make the reading
fresher. That is enough to flip it now and then, which is how the 2 of 5 against 0 of 10 came about. S2 changes
nothing on this path: `giveUpLost()` (remote-host.js:806) acts only on a probe out more than 1 s, and the generation
only filters callbacks.

**Evidence.**
- Node, a scratch copy of the suite: idle reading, then act 1 after 70 / 95 / 105 / 130 ms, then act 2 210 ms
  later under load. Act 2 runs at 70 and 95 and is refused at 105 and 130. The results were identical with S2's
  remote-host.js changes reverted (`git show 7ae8fcfd | patch -R`).
- The app, check.sh `--src` builds instrumented to log `lag()` just before and after each shape 3 act (scratch, not
  committed).
  - With S2, 4 runs: act 1 saw a reading 120 to 218 ms old and posted a probe. Act 2 was refused, 4 of 4.
  - S2 reverted, 3 runs: act 1 saw a reading 120 to 144 ms old. Act 2 was refused, 3 of 3.
  - S2 reverted, with a fresh reading forced just before the load: act 1 saw a reading 61 ms old, posted no probe
    (`outMs` null after it), and act 2 ran (`ok`, the first two `["ok", "ok"]`). That is the passing case,
    reproduced without S2.
  - The same forcing with S2 happened to give a 121 ms age, so act 2 was refused.
  - In all 8 runs, act 2 got through exactly when act 1's reading was under 100 ms old.
- **(a) A weakened test hiding an S2 regression?** No. **(b) Chance, and harmless?** Yes: a timing coin-flip in the
  test's setup. As a governor property it means up to two acts can run in the first ~250 ms after the load starts,
  instead of one. The ms budgets still bound them, and it predates PL8 (round 4's LAG_TICK_MS rule).

**R2-1 (minor): make shape 3 deterministic instead of skipping an act.** RigSelfTestPageTasks.swift:476, 511-513.
Precede the load with `await G.stale()` in the same script, as shapes 1 and 2 already do. Then the last reading is
more than 120 ms old, so act 1 always posts a probe, and the row can judge "every act after the first" again. Update
the comment at :511-512 and PL8-LANE.md:890-895 ("Not explained") with the mechanism above.
- Test that would fail without it: none directly. The instrumented run with a forced fresh reading is the reproducer,
  and with `stale()` it would show act 2 refused.

### Findings on the fixes

**R2-2 (minor): S2's warning doesn't flag a lost probe.** remote-host.js:829-834. The `console.warn` fires on the first
refusal while any probe is out more than 50 ms. That is routine: any act queued behind a heavy act does it, and T2
shape 2 does it in every self-test. So the line shows up in most sessions with load and says nothing about the
give-up. Log in `giveUpLost()` when it actually gives up (that should be close to never), and keep or drop the
refusal one.
- Test: the S2 node test asserts one warning; make it count the give-up message (2 lost probes → 1 or 2 lines,
  depending on once-per-host) and assert no give-up line in the M3 test, where the probe is starved but answered.

**R2-3 (minor): the CI relaxation is wider than it needs to be, and the flip has no tracker.**
RigSelfTestCI.swift:12-15.
- `page-hold-plugins` checks the debounce's end state and edge count, not WebKit timing. It ran green in every Mac
  run, and nothing about a VM should change it, so it could stay required on CI.
- "Flip to required after the first green macos-15 run" lives only in comments and the lane doc. Add a BACKLOG row,
  so a forgotten flip doesn't leave the gate reported-only for good.

**R2-4 (nit): the restart-storm unit test skips the real transient.** tests/plugins/page-hold.swift:21. The runner goes
`restarting → stopped → starting` (RigPluginRunner.swift:509, 514-515), but the test cycles `starting, running,
restarting`. Add `.stopped` to the cycle and assert that no `.release` is ever returned (the steps will then include
`scheduleRelease` / `cancelRelease` pairs). The code handles it; the test just doesn't show it.

**R2-5 (nit): S9's comment overstates the difference.** RigHost.swift:204-207 (comment), 207. `WKWebView` copies the configuration it
is given, so `conf.preferences` is the web view's preferences through the same shallow copy that `webView.configuration`
relied on. Either is fine, and the self-test's readback (`suppression reads off` through `webView.configuration`)
shows they are one object. Say "the object the web view was made with (the same object WebKit's configuration copies
share)" rather than implying the old way only happened to work.

**R2-6 (nit): MAC_CHECK 42's reload step.** MAC_CHECK.md:1330-1331, "quit 'Worship Rig Web Content'". With plugins or
the menu-bar mini page there are several processes of that name (and I didn't verify the name Activity Monitor
shows). Say which one, for example the largest, or keep only View › Reload Window plus a forced crash in the
self-test.

### S1 to S12: status

| | Status | Checked how |
|---|---|---|
| S1 CI | Addressed differently (relaxed on CI, not run there first), acceptable with R2-3 | check.sh with `GITHUB_ACTIONS=true` on 5493db75: log `RIG_SELFTEST_CI=1`; the six rows `required:false`, `marker:"ci-reported"`; run PASS. The workflow's warning snippet, run under `bash -eo pipefail` on a copy of that log with one row turned into `warn (ci-reported)`, printed the `::warning` line, and it exits 0 with no log. swift-unit and the check-sh / selftest-scripts node tests pass |
| S2 lost probe | Fixed | My round 1 scenario now recovers (the author's test). Read: the give-up makes a fail-closed reading, the generation drops the late answer, and the tick posts a fresh probe at once. R2-2 on the warning |
| S3 | Docs (MAC_CHECK 42 step) | Read |
| S4 | Docs (MAC_CHECK 42 reload step) | Read; R2-6 |
| S5 | Fixed (docs say what code does; the not-run path is required) | Read. No test needed: a two-value literal |
| S6 | Fixed (pure `RigPluginPageHold`, unit-tested) | Read; swift-unit ok 1636; R2-4 |
| S7 | Fixed | Budget text and "fake probe" corrected. reload-release dropped: page rows 37 s, self-test 122.5 to 124.5 s in my 9 runs |
| S8 | Fixed | 15 `rig host: page hold …` lines in my CI-mode run, the first `(launch)`, each `set`. No test needed |
| S9 | Fixed | Readback through `webView.configuration` shows the switch, so it is one object. No test needed: T1 (required on a Mac) fails if it weren't. R2-5 |
| S10 | Docs (kept, said in CONTRACT_CHANGES) | Read |
| S11 | Fixed (D37 list) | Compared with the code: every `NSSelectorFromString` / `_`-key use in Sources is listed |
| S12 | Fixed (MAC_CHECK 42 command, the 7 s window) | Read |

On the coordinator's question: S5's not-run path, S8 and S9 don't need tests of their own. Each is a log line, a
literal, or something an existing required row already catches.

### Docs and hygiene

- CONTRACT_CHANGES, PL8-LANE "Phase 2c", MAC_CHECK (selftest stage row, the Budget paragraph, item 42) and DECISIONS
  D37 match the code. The exception is PL8-LANE's "Not explained" for shape 3 (R2-1).
- No personal paths, no Sunday Keys, and every added line is within 120 characters.

### What I ran (the mini, macOS 27.0.1, 2026-12-07; memory 74 % free, 42 GB free on Data, ports 8437/8438 free)

- Node, at 5493db75 (after the rebase):

  | Suite | Pass | Fail | Skipped |
  |---|---|---|---|
  | remote | 225 | 0 | 5 |
  | plugins | 147 (setflow included) | 0 | 0 |
  | shell | 89 | 0 | 0 |
  | native-shell | 102 | 0 | 0 |
  | selftest | 24 | 0 | 0 |
  | mac-check | 6 | 0 | 0 |
  | shared | 328 | 0 | 0 |
  | v6 | 4 | 0 | 0 |

  The rebase base touched main.js; `__rigShell.pluginLag` is still there (main.js:1711).
- `tools/plugins/swift-unit.sh`: ok 1636.
- `GITHUB_ACTIONS=true tools/mac/check.sh --rev 5493db75 --stage apple-mac,selftest --jobs 3`: apple-mac PASS, selftest
  PASS in 124.5 s, 85 checks. Gate p50 / p95 / max 5.6 / 6.5 / 13.8 ms, 0 missed. Shape 3's first two acts were
  `["ok", "rate-limited"]`, then 9 of 9 refused. The CI markers are as above.
- Instrumented `--src` builds (scratch): 4 with S2, 4 with S2 reverted, as in "Shape 3's second act". Every required
  row passed in all 8, including the governor row under its new rule.
- The node simulation of shape 3, with and without S2.
- Not run: apple-sim (the author reports PASS; RigPluginPageHold.swift and RigSelfTestCI.swift are pure Foundation,
  so they compile for iOS by reading), a real GitHub Actions run, and the Electron/UI suites.

### Unverified

- How the six rows do on GitHub's VMs: still never run there. They are reported there now, so a failure won't block.
- The Activity Monitor process name in MAC_CHECK 42's reload step (R2-6).
- That `lagTick` is what made the reading fresher in the author's two passing runs: inferred from the mechanism, not
  logged in those runs.
