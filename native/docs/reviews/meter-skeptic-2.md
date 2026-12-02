# METER skeptic review 2 (independent, fresh read)

Scope: `git diff 7800d526..4c5acfc1` (5 commits, 11 files, +470/-6). Mac mini (macOS 27.0.1 26A434, Safari 27.0.1,
WebKit 22625.1.29.11.28, Xcode 27.2 27B52). Reviewer worktree `wt-meter-review`, branch `review-meter`. I read the
code before the earlier review (meter-skeptic.md) and did not rely on it.

## Verdict: MERGE

There is no must-fix. The design holds up:
- The page timer and the core-tick pulse share one gate, so the timer and the pulse never both send.
- The pulse is taken only while a phone subscribes, and it is given back on an empty union and on dispose.
- The frozen engine is untouched.
- The Swift compiles, and the self-test check fails without the fix.

**This is the first compile of METER's Swift.** CI run 46977835695 (4c5acfc1) cancelled `mac-check` and
`remote-webkit` before they ran, so CI has never compiled RigSelfTest.swift's `remoteV2Meters`. The local
`check.sh` compile below is the first proof that it builds. CI should still go green before the merge.

The nits below are worth doing, but none blocks.

## Findings

### S (must fix)

None.

### N (nits)

- **N1: the 10 ms slack is untested.** remote-host.js:25 `METER_SLACK_MS`.
  - Set to 0, every unit test still passes. The fake tick stream is exactly 33.3 ms (remote-host.test.mjs:1354), so
    two ticks are 66.7 ms ≥ 66 with or without slack.
  - Add a jittered stream to pin what the slack is for (for example tick pairs of 60–65 ms; without slack the rate
    drops toward 10/s).
  - The earlier review's N1 (the slack sits off-centre: it tolerates +23 / −10.7 ms of jitter) is still open. It is a
    judgement call; the self-test measured 15.2–15.3/s here.
- **N2: a pulse source that returns no off is subscribed again on every `subs` notice.** remote-host.js:409 documents
  `(cb) => (Function|void)`; :865-868 keeps `pulseOff = null` in that case, so the `!pulseOff` guard re-subscribes.
  - Measured: 5 non-empty `subs` notices gave 5 subscriptions (`.review-tmp/voidleak.mjs`, not committed).
  - It can't happen today: `_addTickListener` always returns a function. Either drop `|void` from the JSDoc, or
    keep a `pulseTaken` flag separate from the off function.
- **N3: `remote-v2-meters` does not prove the page was hidden.** RigSelfTest.swift:2140-2151.
  - The check counts frames, but it never confirms that `document.visibilityState` was `hidden`, or that the page
    timers were throttled during its ordered-out span.
  - If WebKit stopped throttling (a new macOS, or a different scheduling policy), the check would pass with the
    pulse removed and prove nothing. Today the same run's `window-visible` ("document hidden") and `window-timers`
    (6–7 of 20 ticks) show the page was throttled, but those checks are not tied to this one.
  - Suggestion: read `document.visibilityState` (or a page-timer count) through `v2js` inside the hidden span, and
    put it in the detail or the pass condition.
  - Also, the `window == nil` branch (:2134-2136) passes on the shown rate alone. Its detail says "no window", but
    the check is still green.
- **N4: MAC_CHECK 31's menu-bar step will read as a failure by design.** MAC_CHECK.md:1118.
  - In menu-bar mode with the window closed, the controller makes low-resource effective (`lowResourceWanted`).
    The bridge's `setLowResource(true)` nulls `_slots`, so `slotLevel` answers 0 (bridge-engine.js:739-744, 1512).
  - The phone's slot strips will sit at 0 there, and probably only the output meter moves (my reading of the code;
    not run on a phone). The item's "If one state stops … that's the lane METER fix to revisit" would send Ryan
    after the wrong cause.
  - Say what to expect in menu-bar mode: slot strips at 0 by design, the output meter smooth.
- **N5: the gate uses the wall clock.** remote-host.js:420 `now` defaults to `Date.now`, and remote-mac passes none.
  - The S1 fix (a negative age counts as due) covers a backward step: at most one early frame, then normal.
  - A forward step is harmless.
  - `performance.now()` for the meter gate alone would remove the case entirely. Optional.
- **N6: `_addTickListener` is a private (`_`) method used across modules** (remote-mac.js:271 duck-types it). It adds
  no contract surface: surface.test skips `_` names, and engine-api.json is unchanged. This is fine as a stopgap. If
  a second caller appears, make it a contracted hook.

### Checked and fine

- **`app/js/engine/**` (frozen): untouched.** `git diff --stat 7800d526..4c5acfc1 -- 'app/js/engine/*'` is empty.
  `app/js/engine-bridge/` is a separate module.
- **Double-sends.** One gate (`meterDue`) guards both sources, and `lastMeterAt` is set before the low-resource
  return. No path sends twice inside 56 ms, except once after a backward clock step (by design).
- **Starvation.** Each source sends as soon as the gate is due. The timer keeps rescheduling itself whatever the
  pulse does, so either source alone still paces the feed.
- **Pulse while visible.** It is subscribed regardless of visibility (by design). Shown rate in the self-test:
  14.8 / 15.2 / 14.8/s with the pulse, against 14.3/s with it disabled. No doubling; the unit cap is ≤ 18/s.
- **Core stops ticking.** `Engine::emitTick` returns while asleep or not started (engine.cpp:417), and the throttled
  timer still runs (≈1/s hidden). The bridge answers 0 then anyway. Idle rate is `kIdleTickHz` 8 (meter.h:53); the
  first remote read restores 30 Hz.
- **Listener lifetime.**
  - `_addTickListener` returns a per-entry delete. Deleting during Set iteration is safe.
  - remote-host releases the pulse on an empty union and on `dispose`.
  - remote-mac's `stopHost` calls `host.dispose()`.
  - Each of these is pinned by a test (see the mutation table).
- **The fake Mac in remote-full passes no `pulse`.** That suite exercises only the timer path through the new gate:
  METER_MS 66 ≥ 56, so it sends every time, as before.

## Do the tests fail without the fix? (each hunk reverted locally, `git checkout --` after; nothing committed)

Each row was run against remote-host, remote-mac, engine-bridge/meters, full-meters and meter-feed tests.

| Reverted | New tests failing |
|---|---|
| meterTick sends unconditionally (no `meterDue`) | 2 |
| no pulse subscription | 3 |
| negative age not due (S1) | 1 |
| `METER_SLACK_MS = 0` | **0** (N1) |
| no `stopPulse` in dispose / on an empty union | 1 / 1 |
| `!disposed` / `anySub()` guard in `meterPulse` | 0 / 0 (redundant with `stopPulse`; fine) |
| `meterPulse` without `meterDue` | 2 |
| no `!pulseOff` guard | 1 |
| remote-mac wiring removed | 1 |
| bridge: never calls listeners / calls them before the tick applies / no try-catch / warns every time / off is a no-op | 1 each |
| **Self-test, app copy with `pulse` disabled in the bundled remote-mac.js** | **`remote-v2-meters` FAIL: shown 14.3/s, ordered out 1.0/s**; the only failure |

## Verified (commands)

1. **Unit:** `node --test test/unit/remote/*.test.mjs test/unit/engine-bridge/meters.test.mjs
   test/unit/engine-bridge/surface.test.mjs` gave 216 tests: 211 pass, 0 fail, 5 skipped (3 need rig-remote-dev, 2
   need python 3.13).
   - It needs node_modules (acorn), symlinked from the main checkout (same package-lock).
2. **Suites:** ports 8437/8438 were free each time. `RIG_REMOTE_DEV` was the K2CI lane's Release `rig-remote-dev`
   (wt-k2ci-fix 57b8f159, whose native/core differs from 4c5acfc1 only in a hostkit test file), copied to
   `.review-bin/`.
   - `node test/run-all.mjs --only remote,remote-full` at 4c5acfc1:
     - run 1: remote 30/30; remote-full 44 passed, then hung in "round 6 S6-1" until run-all's 600 s kill.
     - A direct rerun stopped at the same test, but a session restart killed it, so it is inconclusive.
     - Later runs: remote-full **49/49** twice (one direct, one via run-all).
     - remote 29/30 twice: "zero console errors" (`ERR_EMPTY_RESPONSE` on `/api/cmd` in the N1 PANIC burst) while
       the K2CI build loaded the box.
   - At 7800d526 (full `git archive` export): remote-full 49/49, and remote **29/30 with the same
     `ERR_EMPTY_RESPONSE`**.
   - The remote suite imports none of the changed files. S6-1 loads no meter code, and the fake Mac has no pulse.
   - **Guess:** the S6-1 hang (1 clear case in 4 head runs) is a pre-existing flake, not METER. I saw 1 base run only.
3. **The 3 "unrelated" unit files** at 7800d526 (full export) and 4c5acfc1:
   - `exs/core-parity`: fails the same at both (`ffmpeg ×8` against the golden's `×2`; `defaultJobs` follows
     `os.cpus()`, which is 10 here).
   - `exs/convert-vectors`: fails the same at both (`spawn ffmpeg ENOENT`).
   - `native-shell/update`: passes 13/13 at both (3 runs each). It reads RigSelfTest.swift as text and still passes
     at the head.
   - The diff touches none of tools/exs, test/unit/exs, test/unit/native-shell or app/js/native-shell. All three are
     unrelated.
4. **Swift compile:** `bash tools/mac/check.sh --rev 4c5acfc1 --stage apple-mac,selftest --jobs 4 --cache <wt>/.review-tmp/check-cache --out <wt>/.review-tmp/check-out`
   - apple-mac **PASS** (WorshipRig-macOS Debug compiled and linked). There were 3 warnings, none in METER's lines:
     RigApp.swift:423, RigAudioConvert.swift:467 and RigSelfTest.swift:1781.
   - This is the first compile of METER's Swift (CI cancelled `mac-check`).
5. **Self-test** (same build, 3 runs): every required check passed, 55 checks each run.

   | run | `remote-v2-meters` shown | ordered out | `window-timers` (hidden 100 ms timer) |
   |---|---|---|---|
   | 1 | 14.8/s | 15.3/s | 7 of 20 |
   | 2 | 15.2/s | 15.2/s | 6 of 21 |
   | 3 | 14.8/s | 15.3/s | 6 of 20 |
   | pulse disabled | 14.3/s | **1.0/s (FAIL)** | 6 of 21 |

   In the same runs, `window-visible` reported "document hidden" while ordered out.
   - The thresholds are ≥ 8 shown and ≥ 5 ordered out, against a measured ~15 and 1.0 without the fix. That is wide
     margin both ways.
   - The thresholds are not themselves a false-pass risk; N3 is the false-pass risk.
   - The self-test's `remote-v2-static` stamped the build "2.0.0-f5fcbce" (my branch's HEAD at the time), not 4c5acfc.
     It looks like check.sh takes the version from the repo HEAD rather than `--rev`. That is cosmetic and not METER,
     but it is worth a look by whoever owns check.sh. The exported source was 4c5acfc1 (export log).

## Not verified

- A real phone, or ⌘H, minimised, another Space, locked screen and menu-bar mode (MAC_CHECK 31). The self-test covers
  only "ordered out".
- The core stage (`check.sh` core: cmake and ctest) was not run. METER has no C++.
- WebKit (`remote-webkit`): Playwright's WebKit is not installed here, so remote-full ran on Chromium only.
- CI green: not checked.
- The claim that `evaluateJavaScript` is never throttled under other hidden states (App Nap, a locked screen). I did
  not measure it.
