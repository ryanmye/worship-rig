# DRONESPEED midway review (core, commit 7fc80ecb on origin/v2-native a10871af)

Reviewer: a separate midway reviewer who did not write this code. Scope: the design, correctness, real-time safety
and test honesty of `git diff a10871af 7fc80ecb` before the store and UI are built on it. Scratch work (exported
copies, build dirs, logs, the fault-injection copy) is under
`/Users/pengye/Documents/projects/tier2/rigbuild/dronespeed-review/`. Nothing there is in the repo.

## Verdict: CONTINUE

The core design holds. The WSOLA is small, bounded and deterministic, and its edges are right: the first hop is the
input's first hop bit for bit, `padStretchInputFrames` gives exactly the requested output at every speed I tried,
and the level holds within 0.01 dB on tones and noise. Speed 1 takes D62's path: the fixtures are `cmp`-identical
and drone_pad's assertion count matches the base exactly. Nothing new runs on the audio thread.

The equal-coverage seam metric is honest. I injected faults at every wrap, and it catches everything drone_pad's 1×
metric catches at 1×, and some things it misses. Clicks were never this metric's job: the click detector and
`seamCheck` catch them at 2× as they do at 1×.

Fix before merge:

- M1: the 2× memory figures leave out the stretch's own work buffers.
- M2: the controller does not yet send `padSpeed`, and "absent keeps" will then hold a stale speed. This belongs to
  the UI half, but the contract already claims it is done.
- M3: stretched synth pads are never held in the engine by a test.

The rest are low.

## Gates I re-ran

All runs are on exported copies (`git archive`, the whole tree, `app/` and `test/` included), Apple clang, on this
Mac mini.

| Gate | Result |
| ---- | ------ |
| Release build, all targets | 0 warnings (252 steps) |
| Release ctest `-j2` | 127/127 passed (201.7 s); see the note below the table |
| drone_pad, lane | 25/25, 237,981 assertions |
| drone_pad, base a10871af | 25/25, 237,981 assertions (identical) |
| drone_speed | 13/13, 126,906 assertions |
| Fixtures (`rig_render`, `native/golden/manifest.json`) | 118/118 `cmp`-identical to a10871af |
| ASan+UBSan (RelWithDebInfo), drone suites | 5 suites clean, 0 reports (see the end of this file) |

The export trap: my first ctest run exported only `native/` and `app/`, and the node hostkit tests failed for a
missing `test/`. Export the whole tree; this is not a lane fault.

Claim 2 confirmed: the LFO pad measures 0.4 / 0.8 / 1.6 Hz with the fundamental at 196.00 Hz (196.001 at 2×). Noise
comes out at −0.008 dB (0.5×) and −0.014 dB (2×) against the input.

My own WSOLA probes (a test case added in the fault copy only):

| Input | Speed | Level L / R | Stretch corr mean / min | Time |
| ----- | ----- | ----------- | ----------------------- | ---- |
| LFO tone, 30 s | 0.5 … 2 (5 speeds) | −0.007 … +0.001 dB | ≥ 0.99995 / ≥ 0.9957 | 8–31 ms |
| Steady 98 Hz, 20 s | 0.5 / 2 | 0.000 / +0.001 dB | 0.99996 / 0.99994 | 5–19 ms |
| Anti-phase (R = −L), 20 s | 0.5 / 2 | −1.11 / +0.00 dB | 0 / 0 (mono sum silent) | 2–6 ms |
| 7 detuned saws (±15 cents), 45 s | 0.5 / 2 | +0.002 / −0.004 dB | 0.946 / 0.851, 0.64 / 0.34 | 12–46 ms |
| 3 s input at 2× | 2 | −0.05 dB | 0.9999 | 1 ms |

The LFO tone ran at 0.5, 0.999, 1.001, 1.5 and 2. For the saws, the corr column is mean then min, each at 0.5× / 2×.

Edges: the first 1440 frames are the input's, exactly, in every case. For 5 speeds (including 1.001 and 1.999) × 5
output sizes (1, 1439, 1440, 1441, 1,032,001), `padStretchInputFrames` gave exactly `outFrames`. A 3600-frame input
at 2× gives one hop, a 3599-frame input gives 0, and a 1-frame or empty input returns true with an empty output.
Near 1 (0.999 / 1.001) the search finds the identity continuation, so the output is the input with an occasional
one-period skip, as it should be.

## Claim 3: the equal-coverage seam metric

**Judgement: honest. It does not hide a seam fault that drone_pad's 1× metric would catch at 1×.**

The author's diagnosis is right. On the clean lane, drone_pad's old figures fail at the extremes: at 2×, seam step
minus body step is +0.49 dB against a +0.25 bound; at 0.5×, lowest seam window minus body 1st percentile is
−1.46 dB against a −1 bound. The other figure passes at each speed.

The new metric is lenient by construction. It compares the worst of the wraps with the worst of nine controls, each
control covering as much as the wraps, so the controls see nine times the sample and their extreme runs higher.
Under the null hypothesis, the wraps beat all nine controls only 1 time in 10. So I tested what it lets through.

I put a fault at every wrap of every note's loop, at 2× only, after the level match and before `seamCheck`
(`RIG_FAULT` in `bakePadLoop`, fault copy only), then ran the 120 s hold:

| Fault at every wrap (2×) | New step metric | Click detector | seamCheck | Hold case |
| ------------------------ | --------------- | -------------- | --------- | --------- |
| none | 2.03 ≤ 1.92 + 0.25: pass | 0 | ok | passes |
| one-sample spike, 0.005 / 0.02 / 0.1 | unchanged (2.03) | 6 / 49 / 49 hits | fails | fails |
| loop 1 frame short (a 1-sample jump) | unchanged | 0 | fails | fails |
| loop 12 / 48 frames short | 1.97 / 2.52 (48: fails) | 28 / 49 | fails | fails |
| 5 ms / 20 ms of silence | 2.10 / 3.36 (20: fails) | 49 / 85 | fails | fails |
| −1 / −2 / −3 / −6 dB dip, 100 ms | 2.38 / 2.76 / 3.10 / 3.79: all fail | 0 | ok | fails |
| −3 / −6 dB dip, 300 ms | 2.29 / 2.64: fail | 0 | ok | fails |
| **−1.5 / −2 dB dip, 300 ms** | 2.11 / 2.16: pass | 0 | ok | **passes** |
| **+2 dB bump, 300 ms** | 2.04: pass | 0 | ok | **passes** |
| −1 dB step for the 1.5 s blend | 2.46: fails | 2 | fails | fails |

The same faults at 1× in drone_pad's own hold case (old metric; `RIG_FAULT_ALL`):

- −2 dB / 300 ms passes;
- +2 dB / 300 ms passes;
- −1.5 dB / 300 ms passes;
- −1 dB / 100 ms passes;
- −2 dB / 100 ms fails, but only just (1.53 against 1.50).

So the new 2× metric catches −1 dB / 100 ms, which the 1× metric misses, and both let slow ±2 dB bumps of 300 ms
through. **Seam clicks** pass the step metric at any speed (it reads 50 ms RMS), but the click detector and
`seamCheck` catch every click and jump I tried at 2×. I could not build a seam click that passes the 2× hold case as
a whole.

One thing to note, not a fault. On the clean lane, the real wraps' largest step at 2× (2.03 dB) is above all nine
controls (1.50 … 1.92), and the wraps are on average 0.12 dB steppier than the control positions. Around a wrap,
the level is about 0.2 dB above the 0.5 s before it, against −0.09 dB at the controls. That is within chance
(p ≈ 0.1) and far below audible, but it is the direction a seam fault would push.

**Suggestion (low):** the test comment says "a seam's click or gap steps by many dB". Say instead that clicks are
the detector's job and slow level bumps the bake's `seamErrDb`, and record the ±2 dB / 300 ms blind spot, which is
shared with 1×. A coverage-neutral statistic, such as the mean of each wrap's local step against the mean over the
controls, did not separate my faults from the clean run any better, so I do not ask for one.

## Findings

### M1 (medium): the 2× memory figures leave out the stretch's own buffers (~14 MiB)

- **Where:**
  - `native/core/src/drone/drone_stretch.cpp:92-102`: `mono` (n floats), `dm` (n/4 floats), `pre` (n/4 doubles);
  - `native/core/src/drone/drone_pad.cpp:366`: `peakStretchSamples` counts only the input and the output;
  - `native/docs/lanes/DRONESPEED-LANE.md:143`: "about 16 MiB more than 1× at the peak, 24 MiB for a synth pad".
- **From the code (computed, not a process peak):** at 48 kHz and 2× with a long body, n = 2,065,680 frames.
  - The part at pitch is 15.8 MiB, the output 7.9 MiB, `mono` 7.9 MiB, `dm` 2.0 MiB and `pre` 3.9 MiB: 37.4 MiB
    while a note is stretched, against 7.9 MiB for 1×'s part. That is **+29.6 MiB**, not +16.
  - A built-in synth pad also holds its 47.6 s render (17.4 MiB, against 9.5 MiB at 1×): **+37.4 MiB**, not +24.
  - `shrink_to_fit` at the end briefly copies each output channel (+3.9 MiB, one channel at a time).
- **Failure scenario:** an iPad bake at 2× on a synth pad holds ~55 MiB of transient worker memory, while the docs
  and the measurement table say ~41. HALFMEM-style budgets are planned against the wrong figure.
- **Fix:**
  - Drop the full-rate `mono` copy: the refine needs only H frames of the template and 9 candidates, so sum L+R into
    two small scratch buffers per segment. The coarse `dm` can be built straight from `in`.
  - `pre` can be `float`, or computed as a running sum per segment window.
  - Count whatever remains in `peakStretchSamples`, and correct the lane doc's figures and table.

### M2 (medium, for the UI half): the controller does not send `padSpeed`, and "absent keeps" then holds a stale speed

- **Where:** `app/js/controller.js:636-641` (change detection: `DRONE_OPTS` and `droneInstKey` only; the configure
  call adds `instrument: … || null`, not `padSpeed`). `native/docs/ENGINE_CONTRACT.md:106` already says "The
  controller always sends it (1 = absent)". `native/core/src/drone/drone_core.cpp:372-374` implements absent = keep.
- **Failure scenarios** (once the store writes `drone.padSpeed` and removes it at 1×, as the lane doc says the store
  does):
  1. A song at 2×, reset to 1×: the store deletes the key, so `d.padSpeed !== pd.padSpeed` is never looked at and
     no configure is sent. Even with a forced configure, `{...d}` has no `padSpeed`, and the core keeps 2×.
  2. Song A at 2×, then song B with no `padSpeed`: B plays at 2×.
  3. A Speed-only change while a pad plays triggers no configure, so nothing re-bakes.
- **Semantics themselves:** "null or non-number = 1, absent = keep" mirrors `instrument` ("null or anything else
  clears, absent keeps"), so it is consistent with D62. It differs from the numeric drone keys: for `gain`, a string
  is refused and the value kept, and `false` is 0. Here `false` → 1 and `"x"` → 1. That is defensible for a field
  the controller will always send, but the contract should say it differs from `gain`.
- **Fix (UI half):** send `padSpeed: d.padSpeed ?? null` with every drone configure, as `instrument` is sent. Add
  `padSpeed` to the configure trigger at :636. Add a shell test for 2× → reset → 1× and for a song switch. Until
  then, the ENGINE_CONTRACT sentence is ahead of the code. The lane doc also cites a CONTRACT_CHANGES "DRONESPEED
  (D63)" section that this commit does not contain.

### M3 (medium): no test holds a stretched synth pad in the engine

- **Where:** `native/core/tests/test_drone_speed.cpp:559-588` checks only `seamOk` and loop ≥ 10 s for the six
  synth pads at 0.5× / 2×. drone_pad's 1× case (`test_drone_pad.cpp:754`) also holds each pad 58 s and checks the
  click rate against the raw synth (`loopRate <= rawRate + 1`), the hold figures and the level against the synth
  drone.
- **Failure scenario:** chorus-heavy pads at 2× are where WSOLA is weakest. Strings' loop corr falls to 0.43, and my
  7-saw chorus probe reaches a stretch min corr of 0.34. A stretched synth pad that clicked, pumped or lost level in
  the engine would pass every test.
- **Fix:** run the drone_pad synth-pad hold body at 2× (and 0.5×) for at least strings, supersaw-pad and warm-pad,
  with the click-rate and level checks. It is about 3 × 60 s of offline render per speed.

### M4 (low): the 2× quality drop on chorus-heavy synth pads is inherent to WSOLA; acceptable for now

- **Where:** `drone_stretch.cpp:118-163` (one splice per 30 ms hop).
- **Why:** each splice re-aligns on the strongest periodicity of the mono sum, so detuned voices change their
  relative phases at every hop, and the chorus beating no longer repeats. The loop search then finds weaker repeats.
  The probe shows this: 7 saws over ±15 cents give a stretch mean corr of 0.85 at 2×, against 0.99995 for a single
  tone.
- **Acceptable?** Yes for this lane. Every seam passes `seamCheck`, and Strings' 2× seam error (2.49 dB) is within
  what D62 accepted at 1× (Warm Pad, 2.50 dB). The ear has to decide (MAC_CHECK 39).
- **Fixable (a guess, not tried):** for built-in synth pads, the motion is the patch's own LFO and chorus. Rendering
  the note with those rates × speed would be exact: no WSOLA, no 47.6 s render, and it would also remove most of M1
  for synth pads. Longer hops (60–80 ms) for synth pads would at least halve the splices. Worth one experiment
  before the skeptic review.

### M5 (low): one shared position found on the mono sum fails for side-heavy stereo

- **Where:** `drone_stretch.cpp:93` (`mono = 0.5 (L + R)`), `:124` and `:141` (all correlation on `mono`).
- **Failure scenario:** with R = −L the mono sum is silent, so every NCC is 0 and every segment sits at its nominal
  place with no alignment: −1.1 dB at 0.5× in the probe, with comb-like splices. A real pad with a strong
  out-of-phase stereo spread (a wide chorus or Haas width) is partly in this case. Decorrelated L/R (my chorus probe)
  was fine.
- **Fix:** score candidates by the summed per-channel correlations (dot(L,L') + dot(R,R') over the energies), still
  one position for both channels. It costs about the same with per-channel prefix energies.

### M6 (low): the extra click-detector hits on one real pad at 2× come from the stretch, not a seam

- I ran the env-gated real pads (11 pads, key D, 64 s held, read-only; the pads are not named here). On the one pad
  that goes from 1 to 10 hits a minute at 2×:
  - none of the 10 hits is within 20 ms of any note's wrap;
  - 2 of the 10 are in a seam blend, which cover 46 % of the time;
  - they recur every 6.72 s, one note's loop length, at a fixed mid-loop phase.
- Per note, before looping: the 1× part has hits at source 0.81 s and 17.51 s. The 2× stretched part has hits at
  source positions 1.75, 5.09 and 15.11 s, where 1× has none. They are weak (12–15× the local median, the same as
  the pad's own 1× hits).
- **Reading:** the stretch changes the local texture this relative detector measures. Shorter loops at 2× (6.7 s
  against 13–17 s) then repeat the spot more often. Not a seam fault. Whether it is audible is MAC_CHECK 39's to
  decide.
- On the other pads, hits in seam blends track coverage and wraps show nothing special. The four pads that trip the
  detector by themselves do so at every speed, as the author reports.

### M7 (low): the coarse search's template is offset by up to 3 frames

- **Where:** `drone_stretch.cpp:126` (template `dm[q / D]` starts at `q − q % D`), `:139` (refine around `bj D`).
- The coarse best `bj` maps to the full-rate position `bj D + q % D`, so the ±D refine window is off-centre by up to
  3 frames and can miss the true peak by a frame or two. This costs quality only. **Fix:** refine around
  `bj D + q % D`.

### M8 (nit): docs

- The lane doc says noise keeps its level "within 0.02 dB", and the test bounds it at 0.3. I measured 0.014. Fine,
  but say which number the test guards.
- The `wrapFigures` comment repeats the "steps by many dB" rationale (see claim 3 above).

## Things I checked and found sound

- **Speed 1 is bit-identical:**
  - `padSpeedOf` rounds 1.0004 to 1;
  - `padSynthSec` returns `kPadSynthSec`;
  - `availOut = avail`;
  - `len = outLen`;
  - `bodyStartSec / 1` is exact;
  - the key is unchanged.
  The fixtures and drone_pad's assertion count confirm it.
- **Real-time safety:** no audio-thread code changed. The audio thread plays stretched loops through the same
  `BufRef` path, and the hold case counts 0 audio allocations.
- **Stale and supersede paths:** a speed change goes `configure` → `start` → `padTo`, which releases pending
  elements and bumps `padGen_`. The worker checks before each note and every 64 segments, about 2 s of output and,
  by my timing, under 10 ms of work.
  - The deferred-bake case covers 1× → 2× → 0.5× in flight.
  - 0.5 → 2 → 1 is the same path, and the last speed is a cache hit when it was baked before.
  - A synth note's render is not interruptible, as in D62. At 2× the render is twice as long; it is part of the
    author's 335–463 ms bake for three notes.
- **Bounded:** `regions` ≤ `padPartFrames / H` (717 at 48 kHz). Per segment the work is about 360 coarse lags × 360
  plus 9 × 1440 refine MACs, and every buffer is sized from the input. The probes ran 45 s inputs in ≤ 46 ms.
- **Deterministic:** same input, same output (the test's `maxAbsDiff == 0`, and my repeat runs). The 8-lane float
  dot may differ across ISAs (FMA contraction), but no fixture runs at a speed other than 1, so it does not matter.
- **Short bodies:** `availOut` and `padStretchOutputFrames` keep the input read within `avail` (`len ≤ avail` holds,
  because `inputFor` is monotonic), and a body under 1.5 s after the stretch fails as "too short", as at 1×.
- **The drone_pad helpers moved unchanged:** I diffed the removed block against `test_drone_pad_util.h`. Only the
  namespace, re-indentation and the deferred host's `speeds` vector differ.
- **`buildUnit` and `stateJson`** carry the speed, and the rebuild case covers them.

## Not verified

- **By ear:** any stretched pad, including the M6 pad and the chorus-heavy synth pads at 2×.
- **Process-level peak memory:** M1's figures are computed from the code, not measured with a heap profiler.
- **The author's 18 mutations:** I did not re-run them. My fault injections stand in for the seam-related ones.
- **llvm@20 `-Werror`:** not built by me. Apple clang showed 0 warnings.
- **My probes under ASan:** not run. The edge inputs (empty, 1 frame, 3599 frames) return before any read, by
  `padStretchOutputFrames`.
- **TSan:** not run.
- **iPad timing and a live audio device.**
- **M4's alternative** (scaling the synth patches' modulation rates): a guess, not tried.

## ASan+UBSan

Lane 7fc80ecb, `RIG_SANITIZE=address;undefined`, RelWithDebInfo, `rig_tests` target, 0 build warnings. Each suite
was run alone with `halt_on_error=1`:

| Suite | Assertions | Sanitizer reports |
| ----- | ---------- | ----------------- |
| drone_speed | 126,906 passed | 0 |
| drone_pad | 237,981 passed | 0 |
| drone | 28,737 passed | 0 |
| drone_files | 52,355 passed | 0 |
| drone_vectors | 5,923 passed | 0 |

My probe and real-pad cases ran under Release only, not under the sanitizers.
