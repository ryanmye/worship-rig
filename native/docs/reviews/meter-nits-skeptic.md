# meter-nits-skeptic: independent review of lane METER-NITS

Reviewer: skeptic (Claude), 2026-12-02. Scope: `git diff 18409ef9..b4af1e82` (app/js/remote-host.js,
test/unit/remote/remote-host.test.mjs, native/apple/Sources/Shared/RigSelfTest.swift, CONTRACT_CHANGES
`## METER-NITS`). These fix N1, N2, N3 and N5 of meter-skeptic-2.md. Box: Mac mini, macOS 27.0.1, Xcode 27.2,
WebKit 22625.1.29.11.28. Branch `review-meter-nits` (local, not pushed).

**The session was not locked during my self-test runs.** The brief said the screen was locked, but all four of my
self-test runs read `remote-session-lock: … unlocked`. Their "shown" span had the page `visible/visible` with an
unthrottled timer (20 of 20–21 ticks). So unlike the builder's runs, mine are unlocked-Mac runs, and they cover the
two things LANE.md left unverified: the 0.5 s settle, and negative control A with a real shown span. I don't know
when or why the session state changed.

## Verdict: MERGE

Take this branch's N-R1 test with it. All three gates pass; gate 2's one failure is the known `remote` flake (30/30
on the rerun).

No S findings. The four fixes do what they say, each has a test that fails without it, and `window == nil` failing
is no CI risk (the branch can't be reached in the self-test). My one test gap (N-R1) is fixed by a test on this
branch: take it with the lane. The rest are nits and one open question for Ryan (throttling).

## Findings

No S (must-fix) findings.

- **N-R1: the "without o.monoNow" test doesn't pin performance.now().** remote-host.test.mjs:1500-1521.
  - Its stuck clock is `o.now`. A default of `() => Date.now()` (the wall clock again) still passes it: 0 failures
    with that mutation.
  - That default is what runs on the Mac: remote-mac.js:261-272 passes neither `now` nor `monoNow`.
  - **Fixed on this branch** (6de12c2d): a new test holds `Date.now` still and steps `performance.now` by hand
    (deterministic, no real sleeps). It passes at b4af1e82 and fails with the `Date.now` default.
- **N-R2: the N1 test pins a range, not 16.** remote-host.test.mjs (N1 jitter test); remote-host.js:28 says "Pinned
  by the N1 jitter test".
  - Sweep (constant edited, one file run): slack 0, 10, 11, 19, 20 fail; **12, 12.5, 13, 14, 15, 16, 17, 18, 18.3,
    18.5 pass**.
  - So it holds the slack to about 12–18.5. LANE.md says 14–18 pass; it didn't try 12–13 or 18.5. Over this fixed
    LCG the worst realised relative jitter is under 15, so the band is wider than the theoretical (14.3, 17.7].
  - That's fine for its purpose: any value in the band behaves the same on this jitter. To pin tighter, add two
    hand-placed edge cases (one tick 15 ms late then an on-time tick two on; an on-time tick then one 15 ms late
    next) next to the random stream.
- **N-R3: the slack is tuned to a 30 Hz tick, and nothing ties the two.** remote-host.js:30;
  bridge-engine.js:31 `METER_RATE_ACTIVE = 30`; native/core/src/meter/meter.h:53 `kMaxTickHz = 60`.
  - At a 60 Hz tick (16.7 ms) the 50 ms gate sends on every 3rd tick: 20/s. At the old 56 ms gate it was every
    4th: 15/s. This is arithmetic, not a run.
  - It can't happen today: the bridge only asks for 30 or 4 Hz. Add a one-line cross-reference in both places, or
    an assert in a test, so a change to `METER_RATE_ACTIVE` shows up here.
- **N-R4: JSDoc and CONTRACT_CHANGES say a no-unsubscribe source is kept "until dispose".** remote-host.js:416-418
  and :824-826; CONTRACT_CHANGES `## METER-NITS` N2.
  - It's kept for as long as the source lives. The host can't give it back; after dispose its calls are no-ops
    (`disposed` guard) but the source still holds `meterPulse` and the host's closure.
  - Wording only ("subscribed once; never given back; ignored after dispose"). Unreachable today:
    `_addTickListener` always returns a function.
- **N-R5: a source that subscribes and then throws gets subscribed twice.** remote-host.js:880-885.
  - The catch leaves `pulseTaken` false, so the next `subs` notice calls `o.pulse` again. The same happens if an
    `off` throws without removing the listener (`safe(off)` at :895 clears `pulseTaken` anyway).
  - It's harmless: `meterDue` gates both callbacks, so there's no double send, only an extra call per tick.
  - Unreachable: `_addTickListener` throws only before it adds anything. No change needed; noted for completeness.
- **N-R6: stale comment.** remote-host.js:821 still says "together they stay at ≤ 15 Hz plus slack"; :28 and the
  test now say the cap is 20/s.
- **N-R7 (now checked; no action): the 0.5 s settle before the ordered-out `meterwatch`.**
  RigSelfTest.swift:2158-2160.
  - The builder's runs were on a locked session, where the page is hidden before `orderOut`. So they proved nothing
    about how fast an unlocked page turns hidden.
  - My 3 unlocked runs plus the negative control: the page went `visible/visible` (shown) to `hidden/hidden`
    (ordered out) within the 0.5 s settle every time.
  - CI shows `document hidden` 2 s after `orderOut`.
  - Optional hardening: have `meterwatch` wait up to 1 s for `document.hidden`, as the `locked` phase does with its
    50 ms loop. That removes the timing race on a slower runner.
- **N-R8 (cosmetic): `page(hiddenAt)` is computed twice.** RigSelfTest.swift:2217-2218.

## Look-hard items

### N1: the 16 ms slack

- **Arithmetic: right.** Ticks are 33.3 ms apart; with a 50 ms gate:
  - The next tick (33.3 + Δ) must not send: Δ < 16.7.
  - The tick after (66.7 + Δ) must send: Δ ≥ −16.7.
  - So the tolerance is ±16.7 ms of relative delay. At 56 ms it was +22.7 / −10.7, as LANE.md says.
- **Visible cost on a busy LAN: about nothing.** The 20/s is a ceiling (sends are ≥ 50 ms apart), not the rate.
  - Simulated against the real remote-host.js (fake clock; page timer on time or 4–15 ms late; 30 Hz pulse with
    0–15 ms jitter; 34 phases × 3 seeds × 30 s): **slack 16: 15.0–15.5/s; slack 10: 14.6–15.2/s.** That's at most
    +0.3 frames/s per phone.
  - Frame sizes (`encodeMeters`): 59 B for out + 4 slots, 156 B with the spectrum. 20/s × 156 B is 3 KB/s per phone
    even at the ceiling.
  - Hidden (timer throttled), the 16 ms slack keeps every-2nd-tick up to about 15–20 ms jitter (15.0/s). Slack 10
    starts losing frames at 15 ms (14.5–14.8/s, 100 ms holes).
  - These are simulations. The N1 rationale (late ticks of 10–17 ms really happen) is unmeasured, as LANE.md says.
    The core's control loop runs every ≤ 4 ms (engine.cpp:327) and keeps an even tick cadence (engine.cpp:426), so
    most of the jitter would come from main-thread delivery.
- **Does the test pin the value?** A range, about 12–18.5 (N-R2).
- **Can 16 double-send on a 33 ms tick at the edge? No.**
  - One gate guards both sources, and `lastMeterAt` is set before the low-resource return, so no two sends are ever
    less than 50 ms apart.
  - Adjacent ticks send only when they are themselves ≥ 50 ms apart: a gap in the stream, not a doubling.
  - The sim's minimum gap was ≥ 50 ms in every run. The N1 test fails at 19–20 (adjacent sends), so the upper side
    is guarded.

### N2: `pulseTaken`

Lifecycle (code read, plus the mutations below):

| case | behaviour |
|---|---|
| subscribe | one call to `o.pulse` |
| changed union | no new call |
| empty union | `off()` called once; `pulseTaken` false |
| subscribe again | a new subscription |
| dispose | `stopPulse` (remote-host.js:1186) |
| after dispose | `setSubs` won't take it (`!disposed`); `meterPulse` sends nothing |
| source returns no `off` | taken once; never re-taken; no sends while nobody subscribes or after dispose |
| source throws | not taken; retried on the next non-empty notice (once per notice; cheap) |

- No leak in the host beyond N-R4's unavoidable one.
- No path keeps sending after dispose: `meterPulse` checks `disposed` first.

### N3: the self-test

- **Can it false-fail on a normal unlocked Mac? Not that I saw.**
  - Unlocked here, 3 of 3 passed:

    | run | shown | ordered out | page shown → ordered out | ordered-out timer |
    |---|---|---|---|---|
    | 1 | 15.2/s | 14.8/s | visible/visible → hidden/hidden | 6 of 20 |
    | 2 | 15.3/s | 14.8/s | visible/visible → hidden/hidden | 7 of 21 |
    | 3 | 14.8/s | 15.2/s | visible/visible → hidden/hidden | 7 of 20 |

  - The only way it could false-fail is the page not being `hidden` 0.5 s after `orderOut` on a slow runner (N-R7).
  - The shown span's state isn't required, so a transparent or occluded "shown" window can't fail it.
  - **Negative control A on an unlocked session** (which LANE.md could not run): the built app copied with ditto,
    its bundled remote-mac.js `pulse:` made falsy, `codesign --force --deep -s -`, then `check.sh --stage selftest
    --app <copy>`.
    - Result: **FAIL `remote-v2-meters` only: shown 14.3/s, ordered out 1.0/s**, page hidden at both ends, timer 6
      of 21.
    - This matches meter-skeptic-2's control (14.3 / 1.0), and isolates the ordered-out half.
- **Can it false-pass?**
  - Yes, in one case: WebKit stops throttling hidden pages. Then the page is hidden, the timer alone gives ~15/s, and
    the check passes with the pulse removed. The detail says so ("does not isolate the core's ticks"), but the check
    stays green.
  - Visibility is sampled at the two ends of the span only, not throughout. A flip back to visible mid-span isn't
    plausible with the window ordered out.
- **`window == nil` failing.** It's right as a rule: the ordered-out half is the point. In practice it's dead
  code (next section).

### Throttling: should `remote-v2-meters` require it?

My view: **don't require it. Make the loss of coverage visible with a separate `required: false` check.**

- **Against requiring it:**
  - A required check would test WebKit's scheduling policy, not the app. If a macOS update stops throttling hidden
    pages, the meters are fine (the timer alone gives 15/s), but mac-check goes red and blocks every merge until
    someone changes the check.
  - The pulse's logic is already guarded by unit tests that model the throttled timer (`meterRig({throttleMs:
    330})`; the review's mutations show each fails without its line).
  - The self-test's job is the wiring (remote-mac → `_addTickListener` → remote-host), and the negative control
    shows it does that while throttling holds.
- **Against reporting it in the detail only:** a green check with a sentence in its detail is invisible. Nobody
  reads the details of passing checks.
- **Suggestion:** add `report.check("remote-v2-meters-isolated", wasHidden && throttled, required: false, …)`.
  - check.sh and the CI summary already list "not required, did not pass" names. That way the day WebKit stops
    throttling shows up as a named warning.
  - Today `window-timers` warns every run for the opposite reason. It would flip to ok then, but a warn turning ok
    goes unnoticed.
- Ryan's call. Either way it's a follow-up, not a blocker.

### CI risk of `window == nil` failing: none

- **The branch can't be reached in the self-test.**
  - `RigSelfTestRunner` sets `window = makeHostWindow()` (RigSelfTest.swift:1249) before the first step, always.
    That's a borderless, transparent NSWindow; it needs no display configuration and is created on CI too.
  - `window` is replaced only in `stepMenuBarHidden` (:2847), which runs after the remote steps. Nothing sets it to
    nil.
  - The self-test never runs in menu-bar mode with no window: its menu-bar steps use their own window.
- **CI evidence.** mac-check, run 46989350875 (v2-native f53eeed1, macos-15, 2026-12-02), selftest PASS 55 checks:
  - `remote-session-lock`: unlocked at launch.
  - `remote-v2-meters`: shown 15.1/s, ordered out 14.6/s.
  - `window-visible`: "ordered out: rig:window-visible false true (Swift visible false, document hidden)".
  - `window-timers`: 7 of 21 (throttled).
  - So on the runner there is a window, ordering it out makes the page `hidden`, and its timers are throttled.
- **Remaining risk (low; a guess):**
  - The new requirement reads `hidden` 0.5 s after `orderOut`. CI's evidence is at 2 s; on this Mac, unlocked, 0.5 s
    was enough 4 times out of 4 (N-R7). A slower runner could be slower to turn the page hidden.
  - The CI job's 5-minute step timeout is unaffected: the change adds four short JS calls.
  - The first mac-check after merge settles it. If it fails there, the detail names the visibility at each end.

### N5: `o.monoNow`

- **Nothing else drives the gate from the wall clock.**
  - `lastMeterAt` is read and written only at remote-host.js:833 and :846, both `monoNow()`.
  - The 66 ms page timer (`timers.setTimeout`) isn't a clock read.
  - `o.now` is still used for dedupe, toasts and the lag governor, which is right.
- **CONTRACT_CHANGES is accurate:** new option `o.monoNow` (`() => number`, default `performance.now()`), `o.now` no
  longer touches the gate, and the S1 guard is kept.
- **Default.** In WKWebView `performance.now()` is monotonic. **Guess:** it doesn't advance during system sleep
  (mach time). After a wake the first frame can then wait up to 50 ms, which is harmless.
- The default isn't pinned by the builder's test. N-R1 fixes that.

## Do the tests fail without each fix?

Mutations applied to the working tree one at a time, run against remote-host.test.mjs, then restored with
`git checkout --`:

| mutation | failing tests |
|---|---|
| N2 reverted (base `!pulseOff` guard, `safe(o.pulse)`) | 1: the N2 test |
| N2: `stopPulse` keeps `pulseTaken` | 1: "taken only while a remote subscribes, once, …" |
| N2: a throw counts as taken | 1: the N2 test ("tried again") |
| N2: dispose skips `stopPulse` | 1: the lifecycle test |
| N5 reverted (gate and stamp on `now`) | 2: both N5 tests |
| N5 mixed (gate on `now`, stamp on `monoNow`) | 2: both N5 tests |
| N5: default `monoNow` = `o.now` | 1: "without o.monoNow …" |
| **N5: default `monoNow` = `Date.now`** | **0** at b4af1e82 (N-R1); 1 with this branch's test |
| S1: drop `age < 0` | 1: the S1 test |
| N1: slack 0 / 10 / 19 / 20 | the N1 test (slack 0 also fails "does not double") |
| N1: slack 12–18.5 | 0 (N-R2) |
| N3: pulse off in the bundled app (unlocked session) | `remote-v2-meters` only (shown 14.3/s, ordered out 1.0/s) |
| N3: page reporting visible | not repeated; the builder's control B failed `remote-v2-meters` only |

## Gates

1. **Unit:** `node --test test/unit/remote/*.test.mjs test/unit/engine-bridge/meters.test.mjs
   test/unit/engine-bridge/surface.test.mjs`
   - At b4af1e82: 220 tests; 215 pass, 0 fail, 5 skipped (they need rig-remote-dev and python 3.13).
   - With this branch's test: 221 tests; 216 pass, 0 fail, 5 skipped.
   - node_modules is a symlink to the main checkout's (untracked).
2. **Suites:**
   - Setup: ports 8437/8438 were free. `RIG_REMOTE_DEV` = Release `rig-remote-dev` built here from this worktree's
     native/core (ccache, `-j4`).
   - `node test/run-all.mjs --only remote,remote-full`:
     - **remote-full 49/49**, with no S6-1 hang this time.
     - **remote 29/30**: "zero console errors" (`ERR_EMPTY_RESPONSE` on `/api/cmd` in "N1: PANIC right after a burst
       of taps"). That is the failure meter-skeptic-2 saw at both 7800d526 and 4c5acfc1.
     - The remote suite (the basic remote) doesn't load remote-host.js.
   - A second `--only remote` run: **30/30**. So it's the known flake, not this lane.
   - Caveat: during the first run, one mutation of remote-host.js was in the working tree for about a second (the
     N-R1 check). That was while the `remote` suite ran, which doesn't load that file. remote-full ran after it
     was restored.
3. **Swift:** `bash tools/mac/check.sh --rev HEAD --stage apple-mac,selftest --jobs 4 --cache
   <wt>/.review-tmp/check-cache --out <wt>/.review-tmp/check-out`, at 826c3a4. The Swift there is identical to
   b4af1e82; only my test and this file differ.
   - **apple-mac PASS** (30 s). There are 3 warnings, all pre-existing: RigApp.swift:423, RigAudioConvert.swift:467,
     RigSelfTest.swift:1798.
   - **selftest PASS**: 55 checks, every required one passed.
   - "Not required, did not pass" listed `remote-v2-live` and `window-timers` only. `window-visible` was ok ("document
     hidden"), unlike the builder's locked runs.
   - It was rerun twice with `--stage selftest --app <that build>`: PASS both times (numbers in the N3 table).

## Unverified

- Why the session read unlocked when the brief said it was locked. I didn't touch the session.
- The first mac-check on a macos-15 runner with this change. I can't push.
- Real tick jitter on a busy Mac (N1's premise), a real phone, menu-bar mode, ⌘H, minimised.
- The 60 Hz case (N-R3) is arithmetic only.
- WebKit (Playwright) for gate 2: Chromium only here.
