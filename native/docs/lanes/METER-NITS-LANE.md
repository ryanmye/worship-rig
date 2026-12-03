# LANE METER-NITS (builder)

Brief: fix four nits from native/docs/reviews/meter-skeptic-2.md, each with a test that fails without its fix.
N1 pin `METER_SLACK_MS` with an uneven-tick test (and centre the slack if the earlier review's off-centre point is
real); N2 track the pulse subscription separately so a source with no unsubscribe isn't re-subscribed on each `subs`;
N3 `remote-v2-meters` must record and require evidence the ordered-out page was hidden, and the `window == nil`
branch must not pass on the shown rate alone; N5 the meter gate on a monotonic clock (`performance.now()`), the
negative-age-is-due behaviour still tested. Engine frozen; full remote off by default; CONTRACT_CHANGES
`## METER-NITS`. Worktree wt-meter-nits, branch lane-meter-nits from origin/v2-native 18409ef9. Never push.

## Steps

- [x] N2 pulse subscription tracked separately + test (d9c3367f)
- [x] N5 monotonic meter clock + test (f898a3ba)
- [x] N1 slack test (uneven ticks) + centre the slack (0f135f77)
- [x] N3 self-test evidence of hidden + window == nil fails (3e12ccef, 7b76f9b7)
- [x] CONTRACT_CHANGES `## METER-NITS` (f849cd7b, bab0ca91)
- [x] Gate 1: node unit tests
- [x] Gate 2: run-all remote,remote-full (ports free first)
- [x] Gate 3: check.sh apple-mac,selftest + N3 negative controls
- [x] Final report here

## Next

Nothing: hand back. The orchestrator removes this file at merge.

## Report

Files: app/js/remote-host.js, test/unit/remote/remote-host.test.mjs, native/apple/Sources/Shared/RigSelfTest.swift,
CONTRACT_CHANGES.md. app/js/engine untouched (`git diff --stat 18409ef9 HEAD -- app/js/engine` empty); remote-mac.js
untouched; the full remote's default is unchanged.

### N2 (d9c3367f)
- `pulseTaken` is tracked apart from `pulseOff`. A source that returns no unsubscribe is subscribed once and kept
  until dispose (its calls send nothing while no remote subscribes; `disposed` guards after). A source that throws
  took nothing, so the next `subs` notice tries again. JSDoc of `o.pulse` says so.
- Test "METER (meter-skeptic-2 N2)": at the base code it fails with "5 subscriptions after 5 non-empty notices"
  (the review's number).

### N5 (f898a3ba)
- New option `o.monoNow` (default `globalThis.performance.now()`) is the meter gate's clock; `o.now` (wall clock) no
  longer touches it. The S1 rule (negative age is due) stays; its test now steps the meter clock back.
- Tests: with a stuck or a jumping wall clock the feed still runs at 28–32 frames in 2 s; at the base code (gate on
  `o.now`) it gives "1 frames in 2 s". Without `o.monoNow` the gate follows real time (3 bursts 81 ms apart → 3
  frames); fails at the base code. Mutation: dropping `age < 0` fails the S1 test ("0 frames in the second after the
  step").
- Interface change logged (CONTRACT_CHANGES "METER-NITS").

### N1 (0f135f77)
- The off-centre point is real (arithmetic, not a measurement): at a 56 ms gate a tick could be +23 / −10.7 ms off;
  a send on a tick ≥ 10.7 ms late then skipped to the 3rd tick (100 ms hole). `METER_SLACK_MS` 10 → 16 (gate 50 ms,
  ±16.7 ms). Visible cap 18 → 20/s; the "does not double" test's bound now follows the constant (≤ 60 in 3 s).
- Test "METER (meter-skeptic-2 N1)": 240 ticks delivered 0–15 ms late (fixed LCG), the page timer never firing,
  must send on exactly every 2nd tick. Swept by editing the constant: slack 0 FAIL (3rd-tick holes throughout),
  10 FAIL (8 three-tick holes in 8 s), 14–18 pass, 20 FAIL (3 sends on adjacent ticks). So it pins the slack to
  about 14–18 both ways, not exactly 16 (the theoretical window for 15 ms jitter is (14.3, 17.7]).
- Self-test rates did not change with the new slack (≈15/s ordered out, every 2nd tick).

### N3 (3e12ccef, 7b76f9b7)
- remoteV2Probe gets phases `meterwatch` / `meterread`: `document.visibilityState`, `document.hidden`, and a 100 ms
  page timer started / counted-and-stopped. Each counted span (shown, ordered out) runs inside them (`meterSpan`).
- Pass now needs shown ≥ 8/s, ordered out ≥ 5/s **and** the page hidden (`hidden` true and `visibilityState`
  'hidden') at both ends of the ordered-out span. Each span's page state and timer ticks are in the detail; if the
  ordered-out timers were not throttled the detail says the run doesn't isolate the core's ticks (reported, not
  required). `window == nil` now fails ("no window, ordered out not measured").
- Throttling is recorded, not required. Requiring it would turn the self-test red on a macOS that stops throttling,
  though the app would still be fine; that's a judgement call for the reviewer.

## Gates

1. `node --test test/unit/remote/*.test.mjs test/unit/engine-bridge/meters.test.mjs
   test/unit/engine-bridge/surface.test.mjs`: 220 tests, 215 pass, 0 fail, 5 skipped (same skips as the review:
   rig-remote-dev, python 3.13). node_modules is a symlink to the main checkout's (untracked, not committed).
   native-shell unit tests (read RigSelfTest.swift as text): 100/100.
2. Ports 8437/8438 free before each run. `RIG_REMOTE_DEV` = Release rig-remote-dev from wt-checksh-review
   (f629c96b; its native/core differs from 18409ef9 only in comments in remote_server.cpp), copied to `.probe/bin/`.
   `node test/run-all.mjs --only remote,remote-full` at HEAD:
   - run 1 (bab0ca91): remote 30/30, remote-full 49/49.
   - run 2 (same tree): remote 30/30; remote-full **TIMEOUT**: 44 passed, then hung in "round 6 S6-1" until
     run-all's 600 s kill. That's the review's hang, the same test after the same 44.
   - `remote` "zero console errors" / ERR_EMPTY_RESPONSE: not seen (30/30 both runs; the CHECKSH lane wasn't
     building at the time).
   - S6-1 comparison, `run-all --only remote-full` alternating, base = `git archive 18409ef9` in `.probe/base`:
     base 5 runs: 4 × 49/49, 1 FAIL in the next test, "steps 6–7: a view module that fails to load … reloads the
     page once" ("timed out waiting for the one reload"); no S6-1 hang. HEAD 2 more runs: 49/49 both.
     HEAD totals: 3 of 4 pass, 1 S6-1 hang.
   - **Guess:** the S6-1 hang is the pre-existing flake the review saw at 4c5acfc1 (before this lane). I did not
     reproduce it at base in 5 runs, so this rests on the review's sighting and on what the code touches: the test
     blocks a page module and waits for the reload; this lane's change is the meter gate in remote-host.js and
     the fake Mac's timer-only path still sends every 66 ms (≥ 50). Base did show the neighbouring reload test
     failing once.
3. `bash tools/mac/check.sh --rev HEAD --stage apple-mac,selftest --jobs 4 --cache .probe/check-cache`
   (Mac mini, macOS 27.0.1 26A434, WebKit 22625.1.29.11.28, Xcode 27.2 27B52):
   - apple-mac PASS at 3e12cce and 7b76f9b; 3 warnings, all pre-existing (RigApp.swift:423,
     RigAudioConvert.swift:467, RigSelfTest.swift:1798 = the review's :1781 moved by my added lines).
   - selftest PASS, 55 checks, every required one passed, 4 runs:

     | build | shown | ordered out | hidden at both ends | ordered-out timer ticks |
     |---|---|---|---|---|
     | 3e12cce | 14.8/s | 15.3/s | true | 7 of 20 |
     | 7b76f9b run 1 | 14.8/s | 15.2/s | true | 7 of 21 |
     | 7b76f9b run 2 | 15.2/s | 15.2/s | true | 7 of 21 |
     | 7b76f9b run 3 | 15.2/s | 14.8/s | true | 6 of 21 |

   - Negative controls (built app copied with ditto, bundled remote-mac.js edited, `codesign --force --deep -s -`,
     `check.sh --stage selftest --app <copy>`); each fails `remote-v2-meters` only:

     | control | build | result |
     |---|---|---|
     | A: `pulse: undefined` | 3e12cce | FAIL: shown 1.0/s, ordered out 1.0/s, hidden true |
     | A: `pulse: undefined` | 7b76f9b | FAIL: shown 1.0/s, ordered out 1.0/s, hidden both ends, timers 6–7 of 20–21 |
     | B: pulse kept; page says `hidden` false, 'visible' | 7b76f9b | FAIL: shown 14.8/s, out 15.2/s, "hidden at both ends: false" |

## Findings

- **This Mac's session is locked** (self-test `remote-session-lock`: "locked at launch"). So the "shown" span is
  hidden too (page hidden/hidden, timer throttled 6–7 of 20–21), and with the pulse disabled the shown rate is
  1.0/s here (the review saw 14.3/s shown, so its session was presumably unlocked). With the screen locked, the
  check's "shown" half is a second hidden measurement. The detail now shows this; I did not make the shown span's
  visibility a requirement (it would fail on a locked or headless box).
- `window-visible` (not required) fails in every run here: "rig:window-visible false false … ordered in: true
  false". That is consistent with the locked session. My lane doesn't touch stepWindow. I did not check it at base.
- `window-timers` (not required) fails as before (6–7 of 20–21 ticks); expected, that's the throttling METER works
  around.

## Unverified

- Negative control A with an **unlocked** screen, where the "shown" half passes and only the ordered-out half
  fails. I couldn't unlock the session. The review's control (ordered out 1.0/s with shown 14.3/s) covers the same
  path.
- The N1 rationale (late ticks of 10–17 ms actually happen on a busy Mac) is arithmetic plus the earlier review's
  reasoning, not a measurement. Self-test rates were the same at slack 10 and 16 here (~15/s).
- CI (`mac-check`, `remote-webkit`), a real phone, ⌘H / minimised / other Space / menu-bar mode: not run.
- Gate 2 ran on Chromium only (no Playwright WebKit here), with another lane's rig-remote-dev binary.
- Whether the S6-1 hang happens at base: not seen in 5 base runs (see Gate 2); its cause is not investigated.

## Open questions

- Should `remote-v2-meters` also *require* throttled ordered-out timers (so the check goes red if WebKit stops
  throttling and the check stops testing the pulse)? I left it as reported only.
