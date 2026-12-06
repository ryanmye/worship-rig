# DRONESPEED skeptic review (a10871af..9b7f62d4, lane-dronespeed)

Reviewer: a separate skeptic reviewer who did not write this code. Scope: the 9 commits of lane DRONESPEED (D63), the
core, the store and controller, both Edits, the tests and the docs. Scratch work (exported trees, build dirs, logs,
the probe copy with its fault switches) is under `/Users/pengye/Documents/projects/tier2/rigbuild/dronespeed-skeptic/`.
Nothing there is in the repo. Real converted pads are named by index only (1..11, the registry's order).

## Verdict: MERGE AFTER FIXES

The core is sound. The WSOLA is small and bounded, its edges hold under ASan+UBSan, 1x is bit-identical (fixtures
`cmp`-identical), nothing new runs on the audio thread, and a full slider drag never piles up on the worker: the last
value always wins and the drone settles within half a second of the last step. The M1 memory rewrite is right and its
figures are conservative upper bounds.

Fix before merge:

- **S1 (major, edge case):** a pad that bakes at 1x but is too short at 2x falls back to the synth drone, and then no
  speed change brings the pad back (only a key or song change does). Reproduced.
- **S2 (minor):** the M3 synth-pad hold guards less than it reads. The glide-end click check runs on Warm Pad only
  (Supersaw is skipped too, not just Strings), the click-rate bound is void for Strings and loose for Supersaw, and
  the 1.5 dB early/late bound lets a real 1.3 dB fade through on 4 of 6 cases. Nothing is hidden today, but the test
  should be tightened (cheap fixes below).
- **S3 (minor, docs):** the real-pad seam reading is stated as a diagnosis; my probe supports it only partly. Two doc
  sentences are wrong (MAC_CHECK 39's "that speed is still baked", the lane doc's "Strings" skip).

The rest are nits.

## Gates I re-ran

All on exported copies (`git archive`, whole tree), Apple clang, this Mac mini, nothing else heavy running.

| Gate | Result |
| ---- | ------ |
| Release build, all targets (fresh) | 252 steps, 0 warnings |
| Release ctest `-j2` | 127/127 passed (231 s); the 13 `golden.*` skipped, as on the base |
| Fixtures (`rig_render`, native/golden/manifest.json) | 118/118 `cmp`-identical to a10871af (base built fresh) |
| drone_pad / drone_speed (Release) | 25/25, 237,981 assertions (as the base) / 17/17, 271,771 (as the lane doc) |
| ASan+UBSan (RelWithDebInfo, no recover), ctest alone | 127/127 (445 s), 0 sanitizer reports, 0 build warnings |
| padStretch edge sweep, standalone ASan+UBSan | 2,376 cases, 0 failures, 0 reports (below) |
| Shell phase-1 (`test/phase1/shell/run.mjs`) | all suites passed (unit 555/555) |
| ui-v6-edit (ports 8437/8438 free first) | 64/64, flag-off purity against a10871af included |
| edit-v2 drone | 1/1 file passed (8 tests) |
| node: preview, dronepad, dronespeed, song-diff | 48/48 |

Not built by me: llvm@20 `-Werror` (optional).

## Look-hardest items

### 1. The two bounds relaxed in 5c4bb480 (M3 synth-pad holds)

I added fault switches to a probe copy (`RIG_PROBE_*`, active only when padSpeed is not 1, so drone_pad's 1x cases
cannot see them) and printed the M3 figures for each:

- **Clean:** passes. Strings at 2x already has a hit at 9.98 s (within 20 ms of the glide end); it is skipped.
- **The pad's gain decays 2 dB (time constant 20 s) after the glide:** **passes on 5 of 6** (late - early -0.74 ..
  -1.37 dB). Only Supersaw 0.5x fails, because its clean figure is already -1.02.
- **Decays 3 dB:** fails on all six (five on early / late, Warm 2x on the level against the synth drone).
- **The old sound cut in 4 ms at the glide start:** **passes for Strings and Supersaw** (the hits at 8.007 s are
  found, the check is skipped); Warm Pad fails.
- **Hard splices on hops whose match is under 0.9:** Strings 2x goes from 15.5 to 21.8 hits/s, Supersaw 2x from 12.3
  to 25.3: **both pass** (`loopRate <= rawRate + 1`, raw 102 and 29 /s). Warm Pad 2x fails (17.9 > 6.7).

- **1 dB -> 1.5 dB:** the 1.02 dB is real level wander, not a fade. Held 190 s, Supersaw at 0.5x swings 1.3 dB peak to
  peak in 10 s windows with a period of about 60 s and comes back; at 1x it swings 0.2 dB. So the relaxation is
  honest, but it is not free: a genuine 1.3 dB fade over the minute passes. Note the wander itself is the stretch's
  (1x does not do it), at 0.5x and 2x alike: about +-0.65 dB, very slow. Probably inaudible; MAC_CHECK 39's ear.
- **Glide-end check:** `if (loopRate < 5)` skips Supersaw (11.3 / 12.3 hits/s) as well as Strings, so it runs on Warm
  Pad alone. The shared glide code is covered at 1x for all six pads by drone_pad, and no glide code branches on the
  speed today, so nothing is hidden now; but the M3 case does not guard what its comment says.
- **Click rate:** `loopRate <= rawRate + 1` was carried over from drone_pad, where it guards the seams. For the
  stretch it is the wrong reference: the raw note trips the detector 102 /s (Strings) and 29 /s (Supersaw), while the
  same pads held at 1x trip it 16.4 and 9.8 /s (drone_pad's own run). A stretch that adds clicks only where the match
  is poor (the chorus-heavy pads, exactly M4's risk) passes on the two pads it would hit.

See S2 for the fixes.

### 2. Real-pad seam figures that got worse after the fixes

I reverted M5 and M7 separately in the probe copy (`RIG_PROBE_MONO`: candidates scored on the mono sum;
`RIG_PROBE_GRID`: the template and candidates on the input's 4-frame grid, as 7fc80ecb) and held each real pad 64 s in
D at 0.5x and 2x (the lane's real-pad hold), then 124 s in A at 0.5x, 1x and 2x on the lane head.

Worst raw figure (seam step - body step, the lane's table):

| Variant | 0.5x | 2x |
| ------- | ---- | -- |
| lane head (M5 + M7) | +1.26 (pad 2) | +1.39 (pad 7) |
| M5 reverted (mono score) | +1.03 | +1.45 |
| M7 reverted (grid) | +0.16 | +1.11 |
| both reverted (= 7fc80ecb's search) | +0.46 | +1.08 |
| lane head, key A, 124 s | +0.23 | +0.63 |

- Both reverted reproduces the author's "before" figures exactly, so the probe copy is faithful.
- Neither fix makes the seams worse in a consistent way. The worst pad changes with every variant, and single pads
  move by up to 4 dB between variants (pad 1 at 0.5x: -1.81 head, +1.03 mono, -3.81 grid). The raw figure is a max
  over noisy per-pad numbers, as the author says.
- **But the lane's own equal-coverage metric, applied to the real pads, is not a clean pass.** Wraps against nine
  controls of equal coverage (`wrapFigures`, the generated-pad hold's metric): at 2x the wraps beat every control on
  5 of 22 pad-keys (chance: 2.2; at 1x: 2 of 22; at 0.5x: 3 of 22), and on average they are 0.57 dB (D) and 0.29 dB
  (A) steppier than the mean control, against -0.15 and +0.14 at 1x. Binomial p is about 0.06. Three pad-keys would
  fail the generated pad's own +0.25 dB bound (2x: pad 3 +0.48, pad 8 +0.26 in D; pad 4 +0.81 in A), one at 0.5x
  (pad 2 +0.50 in D). The pad with the largest excess (pad 6) is as steppy at its wraps at 1x, so it is D62's.
- **Reading (a guess):** at most a few tenths of a dB of extra 50 ms step at the 2x wraps, against the pads' own 4-9 dB
  steps. Not separated from chance with 11 pads, not a click (no seam-near hits), and not caused by M5 or M7. The lane
  doc should say "not separated from chance" rather than "not a seam fault", and the real-pad case should print the
  wrap-by-wrap figures (S3).

### 3. The M1 memory rewrite

- **Edges:** a standalone ASan+UBSan sweep of `padStretch` (8 speeds incl. 0.5, 0.5001, 0.999, 1.001, 1.999, 2 x 11
  input lengths from 0 to 100,003 x 9 output requests incl. 0, 1, partial hops and 2^30 x noise / silence / a second
  channel one frame short): 2,376 runs, 0 reports. Every output has exactly min(request, what the input gives)
  frames, its first hop is the input's own bit for bit, nothing is non-finite or above 2, and
  `padStretchInputFrames` is always enough.
- **The claimed peak:** I measured this thread's live heap (`malloc_size` on every new and delete, probe copy) over
  a whole `bakePadLoop`:

  | Bake | 1x | 0.5x | 2x | 2x over 1x | Doc |
  | ---- | -- | ---- | -- | ---------- | --- |
  | one 60 s sampler note | 46.3 MiB | 48.1 | 60.1 | +13.8 | +15.8 |
  | Strings (3 notes) | 46.7 | 37.1 | 58.5 | +11.8 | +23.7 |
  | Warm Pad (3 notes) | 41.0 | 37.1 | 58.5 | +17.5 | +23.7 |
  | generated pad (26 s files) | 84.3 | 88.4 | 82.4 | -1.9 | - |

  The doc's figures are upper bounds (they add the stretch's holdings to 1x's part, while the 1x bake peaks elsewhere).
  Not an overclaim. The whole bake's peak at 2x (about 59-60 MiB on one thread) is not in the doc; "a peak of about
  41 MiB for the note" can be misread as the bake's (nit N3).
- **The allocator tally:** `g_tlBytes` is `thread_local` and the test sets it around the one call on its own thread,
  so another thread cannot add to it. It sees `operator new` / `new[]` (plain and nothrow) only: the aligned overloads
  (`std::align_val_t`) and direct `malloc` bypass it. `padStretch` uses neither today, and the check is equality, so
  a new plain allocation fails it; an over-aligned one would slip by (nit N4). It is a cumulative tally, which equals
  the peak only because `padStretch` frees nothing before it returns; true today.

### 4. Real-time safety and slider drags

- No new code runs on the audio thread: the audio side plays the baked buffer as D62 does; the 120 s and synth-pad
  holds count 0 audio-thread allocations.
- **A full drag** (probe: a FIFO worker thread running `bakePadLoop` with the drone's generation, 31 steps 0.5 -> 2
  and 2 -> 0.5, one step every ~25 ms or ~60 ms):

  | Pad | Steps | Worker busy | Bakes finished | Settled after the last step | Last value |
  | --- | ----- | ----------- | -------------- | --------------------------- | ---------- |
  | generated sampler pad | 31, fast / slow | 0.9-1.0 s / 1.9-2.0 s | 1 | 0.19-0.24 s | always |
  | Strings | 31, fast / slow | 0.9-1.1 s / 2.0-2.2 s | 1 | 0.20-0.42 s | always |
  | Supersaw Pad | 31, fast / slow | 0.9-1.1 s / 2.0-2.3 s | 1 | 0.20-0.48 s | always |

  A superseded bake stops within 30-75 ms (its first file decode or a synth note render, 81-94 ms at 2x, cannot be
  interrupted); queued ones stop at once. The worker is busy for about the drag's length, never longer. No pile-up.
- Not tested through the real `DroneServiceImpl` worker and bridge (the probe calls `bakePadLoop` as the worker does).

### 5. The JS side

- **Store:** `dronePadSpeed` clamps and rounds as the core does; 1x / `null` are absent; non-numbers are refused and
  dropped. `migrate()` is idempotent (rounding and clamping are idempotent; the test checks it). Two mutations of mine
  (no clamp; `normalizeDrone` keeps `null`) are caught by dronespeed.test.mjs.
- **Controller:** always sends `padSpeed` (1 when absent), and its change alone reconfigures. Right.
- **v6 row:** shown only for a pad instrument; log track, 31 distinct values, mid-track exactly 1x; double-click and
  1x reset. Keyboard works but is coarse: an arrow key moves the track by 1/1000 and the value only changes every
  10-36 presses (the 0.05 quantum on a log track), with no change in `aria-valuetext` meanwhile (nit N1).
- **Pre-v6 label:** reads "Pad speed: 1× (as recorded) (set in the new Edit)." at 1x: two brackets in a row (nit N2).
- **U5b guard (c9003142):** narrowly scoped: `extra` must equal `['drone.padSpeed']` exactly, for the drone kind only;
  every other kind still expects `[]`.
- **Perform change count:** song-diff.js leaves continuous controls out (Movement, Width, levels) and Revert compares
  the whole `drone` object, so a Speed-only change enables Revert with a count of 0, as Movement does. Consistent.
- **Browser engine / remote:** the frozen engine ignores the key (engine suite); no other code reads `padSpeed`.

### 6. Tests that fail without their fix

- Core (probe copy): the M5 test fails with M5 reverted (`RIG_PROBE_MONO`: corr, positions, R = -L) and the M7 test
  with M7 reverted (`RIG_PROBE_GRID`: min corr 0.9999). The splice fault above is caught only by Warm Pad's M3 case.
- JS (export): the two store mutations above fail dronespeed.test.mjs. Two v6 Edit
  mutations (the slider's `default: 1` removed; the 1x button never disabled) fail the DRONESPEED UI test.
- I did not re-run the author's 25 core / 15 JS mutations.

### 7. Docs

- No real pad names in the diff (checked against the real manifest's ids and names, case-insensitive: 0 hits).
- MAC_CHECK 39 is doable, with one wrong step (S3).

## Findings

### S1 (major, edge case): a pad too short at the new speed falls back, and no speed change brings it back

- **Where:** `native/core/src/drone/drone_core.cpp:411` (`speedRestart = speedChanged && effectiveMode_ == "pad"`)
  with `padFailed` (`:1052`), which sets `effectiveMode_ = "synth"`.
- **Scenario (reproduced, probe P1):** a sampler pad whose note body is ~5 s (it sustains at 1x; at 2x the C4 note,
  played from a C3 sample at twice the rate, has ~1.3 s of stretched body, under the 1.5 s floor).
  1. 1x: the pad plays. 2. Speed 2x: "could not play ... (the samples are too short to sustain); using the synth
     drone". 3. Speed back to 1x, or 1.2x: **still the synth drone**. 4. A key change: the pad again.
  The same happens mid-drag: the first speed that fails parks the drone on the synth drone for the rest of the drag
  and after it, and the warning is shown once only (`warnOnce`). The Speed row stays on screen (it follows the store).
- **Fix:** remember that the last pad bake failed for a speed-dependent reason (too short at a speed other than 1) and
  let a speed change restart the pad in that state too, e.g. `speedRestart = speedChanged && (effectiveMode_ == "pad"
  || padShortAtSpeed_)`. Better still for the user: when a bake is too short at `speed`, bake the longest loop the
  body allows (or fall back to 1x for that note) instead of the synth drone. Either way, say which in the lane doc.
- **Test:** a 6 s single-sample pad, key C, 1x -> 2x (synth drone, warned) -> 1x: `effectiveMode() == "pad"` and one
  audible element. The probe case is in the scratch copy (`skeptic_probe` "P1").

### S2 (minor): the M3 hold's click and fade guards are weaker than they read

- **Where:** `native/core/tests/test_drone_speed.cpp:731` (`loopRate <= rawRate + 1`), `:738` (1.5 dB), `:744`
  (`if (loopRate < 5)`); lane doc lines 161-162.
- **Scenarios (probe faults, above):** hard splices on poorly matched hops pass on Strings and Supersaw; a 4 ms cut of
  the old sound at the glide start passes on Strings and Supersaw; a 2 dB decay passes on 5 of 6 cases.
- **Fix:**
  - Click rate: compare with the same pad held at 1x in the same case (one more 58 s render per pad), e.g.
    `loopRate <= rate1x * 1.25 + 1`. Measured: Strings 16.4 /s at 1x, 15.5 at 0.5x and 2x; the splice fault gives 21.8.
  - Glide ends: instead of skipping, count hits within 20 ms of the two ends and compare with the pad's held rate
    (Poisson: e.g. at most 2 where 1.3 are expected for Strings), or compare with the 1x run's hits at the same ends.
  - Fade: check the engine side directly, which loop wander cannot disturb: the incoming element's level
    (`elLevel` / its gain param) is 1 from the glide's end to 70 s. Keep the acoustic 1.5 dB as a backstop.
  - Lane doc: "glide ends checked on Warm Pad only (Strings and Supersaw trip the detector 11-16 times a second)".
- **Tests:** the three probe faults above, each must fail the case.

### S3 (minor, docs): the real-pad reading and two wrong sentences

- `native/docs/lanes/DRONESPEED-LANE.md:185` and CONTRACT_CHANGES ("not a seam fault"): my probe agrees that M5 and M7
  did not cause it and that the raw figure is coverage-noisy, but the equal-coverage metric shows a weak 2x excess
  (p about 0.06, a few tenths of a dB). Say "not separated from chance", record the wrap-by-wrap figures, and make the
  real-pad case print them (`wrapFigures` against nine controls, as `holdAt` does).
- `native/docs/MAC_CHECK.md:1252`: "Press 1×: it glides back ... (quickly: that speed is still baked)". The step before
  changed the key at 2x, and the cache key holds the voicing, so 1x in the new key was never baked: it is a fresh
  bake. Either press 1x before the key change, or drop "quickly".
- Lane doc lines 161-162: the glide-end skip covers Supersaw too (S2).

### Nits

- **N1** `app/js/views/v6/edit/drone.js:247`: arrow keys need 10-36 presses per 0.05 step and the announced value does
  not move meanwhile. A keydown handler that steps to the next quantum (or an input `step` that maps to it) fixes it.
- **N2** `app/js/views/edit/panels/drone.js:18`: "1× (as recorded) (set in the new Edit)." Drop "(as recorded)" here.
- **N3** Lane doc "Memory, in short": add the measured whole-bake peak (about 47 MiB at 1x, 59-60 MiB at 2x for a
  built-in pad or a long sampler note, one bake on one thread) so the 41 MiB "for the note" is not read as the peak.
- **N4** `native/core/tests/alloc_trap.cpp`: the aligned `operator new` overloads are not replaced, so an over-aligned
  allocation would escape `g_tlBytes`. Replace them too, or say so in the comment.
- **N5** The stretched Supersaw (0.5x and 2x) wanders about +-0.65 dB with a ~60 s period where 1x wanders +-0.1 dB.
  Worth a line in "Known, not fixed" next to M4, for the ear test.

## Not verified

- Anything by ear (the stretched pads, the 2x wraps, the M6 pad's hits). The audition renders were not listened to.
- The author's 25 core and 15 JS mutations (I ran my own, listed above).
- llvm@20 `-Werror`, TSan.
- Slider drags through the real `DroneServiceImpl` worker, the bridge and the UI (the probe drives `bakePadLoop`).
- The heap figures are this thread's live bytes via `malloc_size`; memory a decoder takes with `malloc` is not in them.
- iPad timing and a live audio device.
- My readings of the real-pad statistics are guesses at p about 0.06, on 11 pads and two keys.

## Round 2 (9b7f62d4..8947f07d)

Four commits: e0d426df (core: S1, S2, S3, N4), 38808cf9 (JS: N1, N2), 1dd281e2 (docs, this review committed as it
was), 8947f07d (gate figures). Scratch for this round: `r2-*` under the same tier2 folder.

### Verdict, round 2: MERGE AFTER FIXES (one small fix: R2-1)

S1, S2, N1, N2, N4 are fixed and their tests are real; S3, N3, N5 are documented honestly. One new problem comes
with the S1 fix (R2-1): the retry is too wide. It is small and easy to close; the rest is nits.

### Gates I re-ran (8947f07d, exported tree, nothing else heavy running)

| Gate | Result |
| ---- | ------ |
| Release build, all targets (fresh) | 0 warnings |
| Release ctest `-j2` | 127/127 (233 s); the 13 `golden.*` skipped, as on the base |
| Fixtures (`rig_render`) | 118/118 `cmp`-identical to a10871af |
| drone_pad / drone_speed (Release) | 25/25, 237,981 assertions / 18/18, 358,427 (as the lane doc says) |
| ASan+UBSan ctest, run alone | 127/127 (449 s), 0 sanitizer reports, 0 build warnings |
| ui-v6-edit (ports free first) | 64/64, flag-off purity against a10871af included |
| Shell phase-1 | all suites passed (unit 555/555) |

### S1: the fix works, but it retries more than the speed-dependent failure (R2-1)

- The fix does what it says: my round-1 probe and the new "skeptic S1" case end on the pad at 1x, and in the drag.
- Races: `padFellBack_` is set only in `padFailed`, after its seq check (a stale bake's result never gets there) and
  after its own early return; every `start()` clears it. A speed change while a retry is still baking goes through
  `effectiveMode_ == "pad"` (start set it), so nothing new there. A fallback that is not a bake failure
  (`padSource()` refusing the instrument, a sampler with no samples) never sets it. Turning the drone off, another
  instrument, My Pads, an unpark: each goes through `start()`. I found no path where it outlives its fallback.
- **R2-1 (minor):** but every bake failure sets it, not only "too short at this speed". A pad whose file is missing
  or undecodable, or whose samples are too short at every speed, now re-bakes on every Speed move, fails again, and
  `padFailed` glides the synth drone into itself (`fadeOutAll` + `synthTo`). Probe (R2 P6, the drone_pad pack's
  `missing-pad` and `short-pad`, a 10-step drag at 50 ms then one more change; the same run without the speed
  changes as the control):

  | 1 s windows, 8-24 s, against held | With the speed changes | Control |
  | --------------------------------- | ---------------------- | ------- |
  | lowest 1 s level | -4.8 dB after the drag, -3.5 dB after the single change | within -1.0 dB |
  | lowest / highest 50 ms | -7.6 / +3.8 dB | -5.3 / +3.3 dB |
  | detector hits, 16 s | 32 | 29 |

  Both pads give the same figures (the synth drone plays in both). Before the fix a speed change did nothing here.
  The Speed row stays on screen for such a pad (it follows the store), so a user who tries it hears the drone dip
  by 3-5 dB on each move.
- **Fix:** set `padFellBack_` only when the failure can depend on the speed: the bake was at a speed other than 1
  and its error is the "too short" one (or: retry only if `padParts` at 1x would not fail the same way). Or, in
  `padFailed`, when the synth drone that took over before is still the sound, keep it instead of gliding it into
  itself. **Test:** `missing-pad` (and `short-pad`) at 1x, then Speed 2x and 0.8x: no new synth layers, 1 s
  windows within 1 dB of held.

### S2: the reference at 1x is honest

I re-ran my round-1 fault switches (probe copy of 8947f07d, active only when the speed is not 1) against the new M3
case:

| Fault | Caught (of 6) | By |
| ----- | ------------- | -- |
| the old sound cut in 4 ms at the glide start | 6 | the gap in the glide (-9 to -12 dB); Warm also the glide ends |
| the incoming loop faded in over half the fade | 6 | the gain half way (1.000 against 1x's 0.706) |
| hard splices on hops matched under 0.9 | 5 | the click rate against 1x; Strings 0.5x passes (16.8 against 21.5) |
| the drone's own level decays 2 dB after the glide | 1 | only the 1.5 dB backstop (Supersaw 0.5x) |

- The splice fault on Strings 2x is caught by 0.29 hits/s (21.81 against 21.52): the author says so. A milder
  version would pass on Strings; it still fails Supersaw and Warm. Acceptable; noted (R2-N1).
- The decay row is a new switch of mine: it ramps the drone's level (`kDroneLevel`), not the loop's gain. The new
  "gain exactly 1" check reads only the loop element's gain, so a fade elsewhere in the drone's path is caught only
  by the acoustic backstop. Nothing speed-specific touches that param, and the synth drone's level is tested
  elsewhere, so this is a note, not a finding (R2-N2).
- The Poisson glide-end bound and the 1x gain reference are sound: 1x reads 0.706 (equal power) in all three pads,
  and the glide-end counts at 1x are 0.

### S3, N3, N5: docs

- The lane doc's new wording ("a little steppier than chance would make them, at the edge of what 11 pads can
  show") matches my numbers; the author's own rerun (D and A, 64 s) found 6 of 22. The pad list names pads by number
  only. Accepted.
- MAC_CHECK 39's "fresh bake" sentence is right now, and the new keyboard step is doable.
- No real pad names anywhere in the delta (checked against the real manifest's ids and names: 0 hits).

### N1: the key handler

- One press is one 0.05 step, Page keys five, Home / End the ends, a value between steps goes to the next step that
  way; `aria-valuetext` follows (`ws.set` repaints it). The input stays a native range, so screen readers keep its
  role. It is the only v6 slider with a value step, so its keys differ from the others on purpose.
- With Ctrl / Alt / Cmd held the handler steps aside and the native one-position step runs, which changes nothing
  visible on this track (R2-N3, nit).
- **The JS survivor is equivalent:** without `ws.set(v)` the binder repaints the slider from the store, and the
  store notifies in a microtask (`store.js` `queueMicrotask(flushNotify)`), which runs before the next key event's
  task. So even a held key steps from the shown value. Equivalent as claimed.
- **The baseline guard is sound:** my round-1 UI mutations had hit the same trap. My first run filtered to
  "DRONESPEED" failed unmutated, so I re-ran them with "DRONEPAD|DRONESPEED" and a passing unmutated run first (both
  were caught then). The author's 'DRONE' filter plus an unmutated pass first is the right rule.

### N4

The aligned `new` / `delete` forms are replaced and counted, with a direct test. `posix_memalign` memory is freed
with `free`: correct.

### Round 2 findings

- **R2-1 (minor):** above. Narrow `padFellBack_` to speed-dependent failures, or keep the fallback synth drone
  when a retry fails again. `native/core/src/drone/drone_core.cpp:412` and `:1063`.
- **R2-N1 (nit):** Strings 2x's splice fault is caught by 0.29 hits/s; a comment saying the Strings bound is near
  its noise would keep someone from loosening it.
- **R2-N2 (nit):** the "gain exactly 1" check reads the loop element only; say so in the comment (a fade in the
  drone's own level is left to the 1.5 dB backstop).
- **R2-N3 (nit):** modifier + arrow falls through to the native one-position step (no visible change).
- **R2-N4 (nit):** two new prose lines in DRONESPEED-LANE.md are over 120 characters (the Speed-row bullet, 164; the
  S1 test bullet, 122).

### Not verified, round 2

- Anything by ear; llvm@20 `-Werror`; TSan.
- R2-1 through the realtime worker (the probe is offline; the glide is the same code).
- The author's 34 core and 20 JS mutations (I ran my 4 fault switches and checked the survivor's equivalence by
  reading).

## Round 3 (be752a09..367909cf)

Five commits: 4447fad8 (my Round 2 section, byte-identical to my uncommitted copy; checked with `git diff` before
the switch), 208075c6 (R2-1 core and tests), bf8e3030 (R2-N3), 14ff76cc (docs), 367909cf (gate figures). The lane
was later rebased onto f6b1773b (head 9c7376dc): `git diff 367909cf 9c7376dc -- native/core app test` is empty, so
the code checks below hold for 9c7376dc; 9c7376dc's own docs are reviewed at the end. Scratch: `r3-*` and the
updated `r2-src`, `r2-rel`, `r2-asan`, `r2-probe` under the same tier2 folder.

### Verdict, round 3: MERGE

R2-1 is fixed, both halves. I could not fool `synthHolds` with a key change mid-glide, a mode switch or a stale
bake. My P6 probe now matches its no-speed control in every figure it prints. The documented frozen-loop limit is
real but small, and it is fine to merge with it as written. One more case like it (chord follow, R3-N1) should get
a line in the docs. The rest are nits.

### Gates I re-ran (367909cf, exported tree; at most two heavy jobs, ASan alone)

| Gate | Result |
| ---- | ------ |
| Release build (incremental on round 2's tree, the changed files rebuilt) | 0 warnings |
| Release ctest `-j2` | 127/127 (235 s); the 13 `golden.*` skipped, as on the base |
| Fixtures (`rig_render`) | 118/118 `cmp`-identical to a10871af |
| drone_pad / drone_speed (Release) | 25/25, 237,981 assertions / 19/19, 409,520 (as the lane doc says) |
| ASan+UBSan build and ctest, run alone | 0 warnings; 127/127 (465 s); 0 sanitizer reports |
| ui-v6-edit (ports free first) | 64/64, flag-off purity against a10871af included |
| Shell phase-1 | all suites passed (unit 555/555) |

### R2-1 (a): only "too short" retries

- `padFellBack_ = why == kPadTooShort`. `kPadTooShort` is the only error `padParts` gives when the stretched body
  is too short to loop (`drone_pad.cpp` 331). The other failures cannot change with speed:
  - no notes;
  - a decode failure, or a file too large (cached per path in `failed`);
  - a synth render failure;
  - silent samples.
- "superseded" never reaches `padFailed`: the element's seq check drops it first.
- The new test shows the missing pad's last bake is still its 1x one, and the short pad's is at 0.8x.

### R2-1 (b): can `synthHolds` be fooled?

`synthHolds` is true when a layer is not dead, has a key, and matches the current key's pc and minor flag. A layer is
`dead` from the moment `fadeOutLayer` starts its fade. While a pad is still baking, `start()` fades nothing, and
the pad's glide (`padTo`'s `onStarted`) runs `fadeOutAll`. So a live layer in the key means no pad loop has taken
over since that layer started. Probe P9 (Deferred bakes, a 6 s single-sample pack that is long enough at 1x and too
short at 2x):

- **Side effect:** the pad picked at 2x over a same-key synth keeps the synth (1 layer before and after, no glide).
  Then 1x: the pad glides in, so S1 still works with (b).
- **In flight:** from the fallback at 2x, key C → D → C with both bakes in flight: synth C is kept, with no new
  layer and no pad (keepGen on and off).
- **Stale order:** pad C at 1.3x, then key D (fails at 1.3x) and C (ok), both in flight. The D failure is dropped by
  seq and pad C stays: no layer, no hard cut (keepGen on and off).

- **Key change mid-glide:** a fallback in D that fails glides to D. Going back to C before D's bake lands holds C
  (P9, "In flight"), because C's layer is still live. If D's fallback has already run, C's layer is dead and C glides in
  anew. Both are right.
- **Mode switch:** Off, My Pads, or a mode change with a file all go through `fadeOutAll` in `start()`, so no live
  layer survives into a later pad. Synth (no instrument) → pad instrument is the documented side effect.
- **Minor flag:** a mutant that ignores the minor flag survives the suites. It is equivalent in sound
  (`staticVoicing` uses the pitch class only, so the C and C minor synth drones are the same notes). The real check
  is stricter than it needs to be (C → C minor while fallen back glides). That is harmless.

**P6 re-run** (missing pad and short pad, a 10-step drag then one change, against the no-speed control): identical
to the control in every printed figure. That covers 50 ms extremes (−5.31 / +3.32 dB), 29 detector hits and every
1 s level. Round 2 had −4.8 dB 1 s dips. The new test prints max sample difference 0 for all four runs
(sample-identical, as claimed).

### The documented limit: a frozen fallback (P7)

Low resource with `__freezeOptions.realtime`, the short pad fallen back and frozen, then one Speed move (2x) at 20 s,
against the same run with no move:

- The retry fails and glides the frozen loop out and a live synth in. 1 s windows: −0.7, −3.0, +0.1, −2.0 dB over
  20–24 s.
- It refreezes at 24.6 s, reusing the kept loop (renders 1). Its 4 s loop then sits at another phase than the
  control's, so later windows differ by ±1.2 dB in a 4 s cycle: phase, not level.
- Lowest 50 ms over 18–28 s: −36.33 vs −36.11 dB. Detector hits: 21 vs 22. Send gate back at 0. No hard cut.

**Judgement:** acceptable as documented. It needs low-resource mode, a pad too short at the new speed, and a Speed
move: a 2–3 dB dip for 1–2 s per move, about R2-1's size but far rarer. If it is ever fixed, letting
`synthHolds` count a non-fading `frozen_` in the key is the obvious route. Note that `start()` has already cleared
`sendMuted_` by then (without touching the gate), so that path would have to set it again or the next thaw leaves
the live synth without its reverb send. (I did not build that fix; this is from reading the code.)

### R3-N1: chord follow on the fallback glides at each Speed move (P8)

`synthHolds` counts static layers only, and chord-follow voices have no key. A song with `chordFollow` still true (the
v6 toggle is disabled while a pad is the sound, but it keeps its value) and a pad too short at every speed works
like this:

- The fallback synth follows chords; P8 holds C E G.
- A Speed move retries, fails, and `fadeOutAll` + `synthTo` replace the follow voices with the static drone.
  - P8: targets 4 → 0; 1 s windows −0.6, −3.1, −1.1 dB.
  - The voicing then differs from the control (+1.2 to +2.1 dB) until the next chord change re-enters follow.

This is the same size and rarity as the frozen limit. Suggested: one line next to the frozen-loop limit in the lane
doc. A fix could hold when `follow_.voices` is non-empty and the key is unchanged, but a doc line is enough for this
merge.

### R2-N3

The modifier early-return is gone, so Alt, Ctrl, Cmd and Shift + key take the same step. The v6 test presses each
(Alt+End too) and passes. Taking Cmd+Left in a focused range is fine in the app's web view. In desktop Chrome,
`preventDefault` keeps it from going Back while the slider has focus, which is the right outcome there. (Not tried
with VoiceOver; its own keys are VO+arrow, which the page never sees.)

### Mutations I ran (the probe copy; drone_speed + drone_pad suites)

Seven mutants of my own on the R2-1 code (`drone_core.cpp`), in the probe copy, each built and run against the
drone_speed and drone_pad suites, then the copy restored and rebuilt (`cmp` against the saved original):

| Mutant | Result |
| ------ | ------ |
| every failure sets `padFellBack_` | killed: skeptic R2-1 |
| no failure sets it | killed: skeptic S1, skeptic R2-1 |
| the `synthHolds` early return removed | killed: skeptic R2-1 (15 checks) |
| a dead (fading) layer counts as holding | killed: skeptic S1 (the new step) |
| any key counts as holding | killed: skeptic R2-1 (the key change) |
| the minor flag ignored | survived: equivalent in sound (`staticVoicing` takes the pitch class only) |
| the `hasKey` test dropped | survived: equivalent (every push into `layers_` sets `hasKey`) |

So the five the author lists for R2-1 match mine, and the two survivors are equivalent.

### Docs (14ff76cc, 367909cf)

Accurate against the code, with one nit:

- The lane doc says `synthHolds` means the synth sounds "in full (a static layer not fading out)". The code also
  counts a layer still fading in. That is the right behaviour (the fade-in just continues), but "in full" overstates
  it (R3-N2).
- No real pad names in the delta (0 hits against the real folder's file names).

### 9c7376dc (release notes and checklist B4), as public text

Checked against the code:

| Claim | Status |
| ----- | ------ |
| 0.5x–2x | right |
| Pitch kept | right |
| 1x mid-track | right |
| The 1× button and double-click reset | right |
| A change glides over the Key fade | right |
| 0.05x per arrow press | right |
| Only for a pad instrument | right |
| A slower speed brings a too-short pad back | right |
| The pre-v6 line text ("Pad speed: 1.5× (set in the new Edit).") | right |
| Chrome ignores it | right |
| Banner line ≤120 characters | right |
| Checklist B4 lists 39 and marks it not yet tried | right |

Three wording issues:

- **R3-N3, "My Pads" twice:** yes, reword. "In Edit › Drone › My Pads … the synth drone and My Pads ignore it"
  reads as a contradiction in one paragraph. Suggest: "the synth drone and your own pad files (the My Pads sound)
  ignore it", or name the source as in the DRONEPAD entry ("Synth / My Pads / Pad instrument": "...and **My Pads**
  pad files ignore it").
- **R3-N4, "the row shows only while a pad instrument plays":** the row shows while a pad instrument is the
  song's drone sound, including while the synth stands in after a failed bake. The next bullet relies on that
  ("a slower speed brings the pad back"). Suggest "while a pad instrument is the drone's sound".
- **R3-N5, "At 2× a pad's loops are shorter, so they repeat more often":** true only when a pad's recorded notes
  are short. A built-in pad is rendered longer at higher speeds (`padSynthSec`), and a long sample still gives the
  full 20 s loop. The lane doc says it right ("A body too short for that at 2× gives shorter loops"). Suggest: "At 2×
  a pad whose notes are short gets shorter loops, which repeat more often."
- Banner nit: it still says "everything merged on `v2-native` up to ac89caea" while naming DRONESPEED. Whoever
  merges should bump the hash.

### Round 3 findings

- **R3-N1 (note):** chord follow on a fallback glides at each Speed move; document it beside the frozen limit.
- **R3-N2 (nit):** "in full" in the `synthHolds` docs; the check also counts a layer fading in.
- **R3-N3 (public text):** reword "My Pads" in the Speed section's second bullet.
- **R3-N4 (public text):** "while a pad instrument plays" → "is the drone's sound".
- **R3-N5 (public text):** the 2× shorter-loops line applies only to short recordings.
- **R3-N6 (nit, test output):** the R2-1 test's MESSAGE prints a pointer, "missing-pad0x…: 1 s windows…". The
  `std::string(id) << (run == 1 ? "…" : "…")` streams the `const char *` address under doctest's decomposition.
  Wrapping it as `std::string(id) + (run == 1 ? … : …)` fixes the label; the check itself is unaffected.

### Not verified (round 3)

- Nothing was heard.
- I did not run the llvm@20 `-Werror` build, TSan, or the author's JS mutations (21/22).
- I re-ran only 7 core mutations of my own, not the author's 38.
- The frozen and chord-follow cases were measured on the offline engine with the realtime freeze flag, not through
  the realtime worker.
- I did not run the real-pad case or the edit-v2 drone suite.
- The `frozen_` fix route under the frozen-fallback limit is from reading the code, not built.
