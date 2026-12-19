# Lane DRONESPEED (D63): the pad drone's Speed

Issue #1, comment 7446484776. Ryan, after hearing the DRONEPAD auditions: "the pad itself has a certain speed. allow
fast/slower playing of instruments". A pad has its own motion (a pulse, a swell, a shimmer). `song.drone.padSpeed`
plays that motion faster or slower while the pitch stays.

Branch `lane-dronespeed`, from `origin/v2-native` a10871af. Decision: native/docs/DECISIONS.md D63. Interface log:
CONTRACT_CHANGES.md "## DRONESPEED (D63)". It builds on lane DRONEPAD (D62, native/docs/lanes/DRONEPAD-LANE.md).

## The setting

- `song.drone.padSpeed`: a number from 0.5 to 2.0. Absent means 1×. It is additive: no SCHEMA bump, `migrate()`
  stays idempotent and keeps unknown fields.
- It applies only while the drone plays a pad instrument (`drone.instrument` with mode `'synth'`). The synth drone,
  My Pads and the browser engine are unchanged; the frozen JS engine ignores the key.
- "Follow the song tempo" is not in this lane: a pad has no reference tempo, so it needs a choice of what 1× means.
  Speed for keyboard instruments is not in it either.

## The engine (native/core/src/drone/drone_stretch.*, drone_pad.cpp)

The stretch happens when a key is baked, on the drone worker (inline offline), never on the audio thread. The audio
thread plays the stretched loops exactly as it plays any baked pad loop.

1. **The part at pitch.** `padParts` renders each note at its pitch as D62 does (the sampler's sample and its linear
   interpolation over the file's body), but over (loop + seam) × speed of the body plus the stretch's margin
   (`padStretchInputFrames`): more source above 1×, less below. A built-in synth pad's note is rendered
   `padSynthSec` long: 26 s at 1× (D62's `kPadSynthSec`), plus (20 + 1.5) × (speed − 1) s and the margin, so 47.6 s
   at 2× and 15.4 s at 0.5×.
2. **The stretch.** `padStretch` is our own WSOLA (waveform-similarity overlap-add), about 150 lines, no third-party
   code:
   - Segments two hops long (hop 30 ms), Hann-windowed; output hop k crossfades segment k−1's second half into
     segment k's first half (sin² / cos², which sum to one).
   - Segment k sits near its nominal input place k × hop × speed. It may move by up to 15 ms (a period of 67 Hz:
     every note of the voicing, G2 and up, finds an in-phase place) to the position whose first half best matches
     what segment k−1 would have played next.
   - The match is the normalized cross-correlation over both channels (the two channels' products summed, over
     their energies summed; review M5: the mono sum cancels an out-of-phase pair), coarse on a 4× box average,
     then refined at full rate within ±4 frames of the coarse match (review M7: the template and the candidates
     are averaged from their own first frames, so coarse candidate j is exactly lo + 4 j). One position serves
     both channels, so the stereo image stays.
   - No copy of the input (review M1): each segment's coarse search box-averages only its template and its
     candidates' span into small scratch buffers, with sliding energies. The stretch holds its output (exactly the
     frames asked for) and about 20 KB besides, and reports what it holds (`PadStretchStats::heldSamples`).
   - Each crossfade is correlation-matched per channel (makeSeamlessLoop's gain, 1 / √(fo² + fi² + 2 fo fi ρ), ρ
     clamped to [0, 1]), so two segments that match only partly keep the level (noise: within 0.01 dB, no hop dip).
   - The output advances by a hop while the input advances by hop × speed, and every segment plays at its own rate:
     the motion runs `speed` times as fast and the pitch stays.
   - It asks the bake's generation (`padStale`) every 64 segments, so a superseded bake stops mid-stretch.
   - Deterministic: the same input gives the same output, bit for bit.
3. **The loop.** The loop search, the seam-level choice, `makeSeamlessLoop`, the level match and the int16 rule then
   run on the stretched part, unchanged. The part is exactly the longest loop and its seam (`padPartFrames`, 21.5 s)
   when the body is long enough. A body too short for that at 2× gives shorter loops (the search range follows the
   part, as with any short body); one under 1.5 s after the stretch fails as "too short", as at 1×.
4. **Speed 1 never stretches.** `padSpeedOf` rounds the speed to 1/1000, and 1 takes D62's path exactly: no stretch,
   the same synth render length, the same cache key. The fixtures and the drone_pad suite are unchanged.

### Speed changes, the cache and stale bakes

- **Speed change:** `drone.configure {padSpeed}` re-bakes the playing key and glides to it over `drone.fade`, the key
  change's path (`start` → `padTo`). The old loop plays on until the new one is baked. It does nothing for the synth
  drone, My Pads or a drone that is off.
- **A pad too short at a speed (skeptic S1):** a body that sustains at 1× can be under the loop floor at 2× (the
  stretched body must hold 1.5 × `kPadMinLoopSec`, 1.5 s); that bake fails and the synth drone takes over, as for
  any failed bake, with the warning once. The drone remembers that its last pad bake failed (`padFellBack_`, cleared
  by every start), so the next speed change bakes the pad again: back at 1× (or any speed it is long enough for) the
  pad glides back in. Before the fix it stayed on the synth drone at every speed until a key or song change. A
  shorter loop instead of the fallback was not taken: the floor is 1×'s own (a loop under 1 s with its seam is what
  `kPadMinLoopSec` refuses at every speed), and playing that note at 1× inside a 2× chord would mix two motions in
  one sound. The fallback at 2× stays; the warning says why.
- **Only that failure retries, and a retry that fails again changes nothing (skeptic R2-1):** `padFellBack_` is set only
  when the bake failed because a body was too short to loop (`kPadTooShort`, the one failure the stretch's length can
  change); a missing, undecodable or silent file never bakes again on a speed change. And when a pad bake fails while
  the synth drone already sounds in that key (a static layer in that key not fading out, one still fading in included,
  skeptic R3-N2: `synthHolds`; a key change bakes for the new key and, failing, glides to the synth drone in it),
  `padFailed` leaves it as it is instead of gliding it into itself. Before this, a pad that fails at every speed
  re-baked on each Speed move and glided the synth drone into itself: a 3–5 dB dip in 1 s windows at each move (the
  skeptic's probe). The same rule keeps the synth drone when a pad chosen over it fails at once. In low-resource mode,
  once the synth drone is frozen into a loop, its layers are gone and a failed retry glides as before (the frozen loop's
  state is the freeze's own; not changed here; Known, below).
- **Cache key:** `padBakeKey` adds `|x<speed × 1000>` for a speed other than 1, so 1× keeps D62's key. Going back to a
  speed baked before (among the last 3 keys) is a cache hit: no bake, just the glide.
- **Stale bakes:** dropped exactly as key changes are: `padTo` releases a pending loop (the control thread's seq
  check), and the generation bump stops the worker's bake before its next file or note and inside the stretch.
- **configure:** a number is clamped to 0.5 .. 2 and rounded to 1/1000; `null` or anything that is not a number is 1;
  an absent key keeps the speed. `stateJson` carries `padSpeed` when it is not 1, and a rebuilt drone unit (a rate
  change) keeps it, as it keeps the instrument.

## The store, the controller and the Edit

- **Store (app/js/store.js):** `dronePadSpeed` clamps to 0.5 .. 2 and rounds to 1/1000, as the native core does.
  1× and `null` are absent; anything that is not a finite number is dropped by `normalizeDrone` and refused as a
  write (`songs.<id>.drone.padSpeed` and the `song.drone.padSpeed` alias). No schema bump; `migrate()` stays
  idempotent and keeps unknown drone fields.
- **Controller (app/js/controller.js):** every `drone.configure` carries `padSpeed` (1 when absent, so the native core
  drops a speed it had), and a change of it reconfigures. It never goes through `setParam`. The browser engine
  ignores the key (engine suite `dronePadSpeedIgnored`).
- **v6 Edit › Drone › My Pads:** a **Speed** row under the pad's name: a log slider 0.5× .. 2× (1× mid-track,
  steps of 0.05, double-click resets; one arrow-key press is one step, Page Up / Down five, Home / End the ends, with or
  without a modifier held: skeptic N1 and R2-N3, the track's 1000 log positions made a native press move less than a
  step) and a **1×** button, with a hint. It shows only while a pad instrument is the sound (not Synth, My Pads or Off,
  even with a pad kept in `drone.instrument`). 1× writes `null` (absent). A speed changed since the song began dots My
  Pads and the Drone tab; the Perform page's change count does not watch it, like the drone's Movement and Width.
- **Pre-v6 Edit › Drone:** a read-only line under the note while a pad plays: "Pad speed: 1.5× (set in the new
  Edit)." No control.
- **Not changed:** the synth drone, My Pads, the sidebar Drone module, the browser engine (`app/js/engine` is frozen).

## Measurements

Run on this Mac mini (Apple clang Release, the engine at 48 kHz unless noted). Memory figures are counted from the
buffers the bake holds (`PadParts::peakSrcSamples`, `peakStretchSamples`, the set's `sb.bytes`), not a process peak.

- **The motion and the pitch** (`drone_speed`, a synthetic G3 pad with a 0.8 Hz ±50 % amplitude LFO, 60 s file):

  | Speed | LFO rate | LFO depth | Fundamental | Stretch match (mean / min corr) | Loop | Seam error |
  | ----- | -------- | --------- | ----------- | ------------------------------- | ---- | ---------- |
  | 0.5× | 0.400 Hz | 0.495 | 196.00 Hz | 0.999998 / 0.99998 | 20.0 s = 8 cycles | −0.05 dB |
  | 1× | 0.800 Hz | 0.496 | 196.00 Hz | (no stretch) | 10.0 s = 8 cycles | 0.00 dB |
  | 2× | 1.600 Hz | 0.489 | 196.00 Hz | 0.999995 / 0.99997 | 18.8 s = 30 cycles | −0.12 dB |

- **Noise** (nothing matches): out within 0.01 dB of in at 0.5× and 2× (the test guards 0.1 dB, review M8); the
  lowest 15 ms window 0.4–0.5 dB under the whole (a plain sin² / cos² crossfade of uncorrelated segments loses
  1.25 dB on average, 3 dB mid-hop).
- **Generated pad held 120 s in the engine** (the drone_pad suite's pad, key C; drone_pad's figures):
  - 0.5×: loops 14.8 / 15.5 / 18.0 s, 21 wraps; seam blends vs body −0.43 dB; no click; 10–30 s against 100–120 s
    within 0.01 dB; each note's loop corr ≥ 0.999, seam error ≤ 0.06 dB.
  - 2×: loops 7.4 / 5.8 / 6.8 s, 53 wraps; seam blends vs body −0.20 dB; no click; early against late within
    0.02 dB; loop corr ≥ 0.999, seam error ≤ 0.15 dB.
  - The drone_pad hold's two extreme figures (largest 50 ms step at the seams against elsewhere, lowest window at a
    seam against the others' 1st percentile) depend on how much of the hold counts as seam: at 2× the three notes'
    seams cover about 3/4 of the time. Moving every seam by 0.5 .. 9.5 s gave the same 2.15 dB step and −34.86 dB
    window as the real seams, so those extremes are the pad's own movement. The suite takes them wrap by wrap
    instead, against the same figures with every wrap moved by 0.1 .. 0.9 of its loop (equal coverage), with
    drone_pad's bounds (+0.25 dB, −1 dB): 0.5× step 0.97 dB against 1.10, lowest −34.37 against −34.40 dB; 2× step
    2.02 against 2.25, lowest −33.87 against −33.82 dB. What it guards (review M8 and claim 3): slow level steps at
    the wraps. Clicks are the click detector's and `seamCheck`'s; a slow ±2 dB bump over 300 ms passes it, as it
    passes drone_pad's 1× figure.
- **Bake time and memory, generated pad** (4 notes from 26 s 44.1 kHz WAVs, keys C and D, best of 3):

  | Speed | Bake | Sources held | A note while stretching | The baked set | Loops |
  | ----- | ---- | ------------ | ----------------------- | ------------- | ----- |
  | 0.5× | 234 / 258 ms | 28.6 / 38.1 MiB | 11.9 MiB | 23.5 / 22.2 MiB | 11.0 – 19.8 s |
  | 1× | 168 / 191 ms | 28.6 / 38.1 MiB | — | 23.3 / 19.3 MiB | 9.9 – 18.5 s |
  | 2× | 195 / 219 ms | 28.6 / 38.1 MiB | 12.8 / 14.2 MiB | 8.8 / 10.1 MiB | 5.2 – 8.3 s |

  "A note while stretching" is everything the stretch holds besides the sources: the part at pitch, the output and
  the work buffers (review M1; before it, a full-rate mono copy and two quarter-rate ones, 1.75 × the part's frames,
  went uncounted). The bake times include the review fixes (both channels scored: about 10 % slower).

  The 26 s files give about 11 s of body at 2×, so the loops are shorter there (the search range follows the part).
- **The six built-in synth pads, key D** (3 notes; the render is 15.4 / 26 / 47.6 s a note):

  | Pad | 0.5×: corr ≥, seam err ≤ | 1×: corr ≥, seam err ≤ | 2×: corr ≥, seam err ≤ |
  | --- | ------------------------ | ---------------------- | ---------------------- |
  | Warm Pad | 0.59, 2.02 dB | 0.75, 2.50 dB | 0.59, 1.60 dB |
  | Glass Pad | 0.98, 0.88 dB | 0.89, 1.43 dB | 0.89, 1.17 dB |
  | Strings | 0.71, 1.71 dB | 0.74, 2.00 dB | 0.71, 1.36 dB |
  | Supersaw Pad | 0.74, 1.66 dB | 0.81, 1.55 dB | 0.74, 1.01 dB |
  | Juno Pad | 0.97, 0.45 dB | 0.99, 0.44 dB | 0.98, 0.44 dB |
  | Shimmer Pad | 0.98, 1.64 dB | 0.995, 0.68 dB | 0.98, 0.64 dB |

  Every seam passes `seamCheck`, and every loop is at least 10 s (the render covers (loop + seam) × speed). Scoring
  both channels (review M5) lifted Strings' worst 2× loop corr from 0.43 to 0.71 (its chorus is wide). Bake
  195–232 ms at 0.5×, 193–261 ms at 1×, 355–481 ms at 2× (the render doubles). While a note is stretched the bake
  holds its render (5.6 / 9.5 / 17.4 MiB at 0.5× / 1× / 2×) and what the stretch holds: the part at pitch, the
  output and the work buffers (11.9 MiB at 0.5×, 23.7 MiB at 2×).
- **Stretched synth pads held in the engine** (review M3; drone_pad's synth-pad hold, key D, 58 s, at 0.5× and 2×):

  | Pad | Speed | Wrap step (controls) | Seam blends vs body | Level vs synth drone | Clicks /s held (1×) |
  | --- | ----- | -------------------- | ------------------- | -------------------- | ------------------- |
  | Strings | 0.5× | 1.60 dB (2.43) | +0.40 dB | +1.39 dB | 15.5 (16.4) |
  | Strings | 2× | 4.39 dB (6.35) | +0.11 dB | +0.80 dB | 15.5 (16.4) |
  | Supersaw Pad | 0.5× | 1.92 dB (2.09) | +0.22 dB | +0.45 dB | 11.3 (9.8) |
  | Supersaw Pad | 2× | 3.30 dB (4.80) | +0.25 dB | +0.61 dB | 12.3 (9.8) |
  | Warm Pad | 0.5× | 1.72 dB (2.23) | −0.03 dB | +0.87 dB | 0.7 (1.2) |
  | Warm Pad | 2× | 3.58 dB (4.73) | +0.25 dB | +0.41 dB | 1.9 (1.2) |

  No audio-thread allocation, no hard cut, the voicing at pitch. The 50 ms steps are the patches' own movement
  (larger at 2×, where it runs twice as fast), and the wraps sit below their controls. The case holds each pad at
  1× the same way first (skeptic S2) and compares with that, not with the raw note: the click rate held at most
  1.25 × 1×'s + 1 a second (1×: Strings 16.4, Supersaw 9.8, Warm 1.2 a second); hits within 20 ms of the glide's
  two ends no more than two 40 ms windows hold by chance at 1×'s rate (Poisson mean + 2 sd; Strings 2× has 1 where
  1.3 are expected, the others 0); the incoming loop's gain half way through the glide equal to 1×'s (0.706, equal
  power); no gap in the glide (its lowest 50 ms within 3 dB of held). A fade is checked on the loop's own gain,
  which reads exactly 1 from the glide's end to 70 s in all nine runs. Supersaw at 0.5× wanders 1.0 dB between
  12–30 s and 52–70 s: its three loops' levels, not a fade (the skeptic held it 190 s: about ±0.65 dB with a period
  of about a minute, ±0.1 dB at 1×; N5), so the acoustic early / late bound stays at 1.5 dB as a backstop
  (drone_pad's 1 dB is its 1× figure).
- **Real converted pads** (`RIG_DRONEPAD_REAL`, the DRONEPAD lane's 11 pads × 12 keys, outside the repo; each pad also
  held a minute in D and in A in the engine; rerun after the skeptic's fixes, which do not change a bake):

  | Speed | seamCheck failures | Loop corr ≥ | Shortest loop | Slowest bake | Sources held ≤ | Stretching ≤ |
  | ----- | ------------------ | ----------- | ------------- | ------------ | -------------- | ------------ |
  | 0.5× | 0 | 0.313 | 10.0 s | 163 ms | 33.0 MiB | 11.9 MiB |
  | 1× | 0 | 0.397 | 9.4 s | 87 ms | 33.0 MiB | — |
  | 2× | 0 | 0.220 | 4.4 s | 133 ms | 33.0 MiB | 23.7 MiB |

  Held a minute (the worst of the 22 pad-keys for each figure; the last two columns are the wraps against nine
  controls of equal coverage, `wrapFigures` as in the generated pad's hold, which the case now prints wrap by wrap
  for each pad-key, skeptic S3):

  | Speed | Seam − body step | Seam low − body 1st pct | Blends vs body | Wraps > all controls | − mean control |
  | ----- | ---------------- | ----------------------- | -------------- | -------------------- | -------------- |
  | 0.5× | +1.26 dB | −2.36 dB | 1.28 dB | 2 of 22 | +0.05 dB on average |
  | 1× | +1.27 dB | −2.98 dB | 1.76 dB | 2 of 22 | −0.07 dB |
  | 2× | +1.39 dB | −2.62 dB | 0.61 dB | 6 of 22 | +0.49 dB (D +0.57, A +0.40) |

  - The 1× row is D62's code (60 s held at 48 kHz, fade 1 s; DRONEPAD's own figures were taken differently). The
    lowest seam windows stay inside 1×'s at both speeds.
  - **The wraps at 2× are a little steppier than chance would make them, at the edge of what 11 pads can show.**
    By chance a pad-key's wraps beat all nine controls 2.2 times in 22; at 2× they do 6 times (binomial p ≈ 0.02;
    taking the 11 pads as the units, their mean excess +0.49 dB gives t = 2.4, p ≈ 0.04). The skeptic's run (key A
    held 124 s instead of 64 s) gave 5 of 22 and +0.29 dB in A (p ≈ 0.06). At 0.5× and 1× there is nothing (2 of
    22, ±0.07 dB). So: a few tenths of a dB of extra 50 ms step at the 2× wraps on some pads, against the pads' own
    4–9 dB steps; not a click (no detector hit within 20 ms of a wrap); not caused by the midway review's M5 or M7
    (the skeptic reverted each). Earlier versions of this doc called it "not a seam fault"; that was too strong:
    it is not separated clearly enough from chance to call it a fault, nor small enough to dismiss. Not verified
    by ear (MAC_CHECK 39 holds a pad 2 minutes at 2×).
  - The pad-keys whose 2× wraps beat every control (pad numbers are the lane's anonymous order): pad 3 in D
    (+1.61 dB against the mean control), pad 4 in A (+1.11), pad 6 in A (+1.65; at 1× its wraps are as steppy,
    +0.63 in D and +1.27 in A: D62's), pad 8 in D (+1.63), pad 9 in A (+1.26), pad 11 in A (+2.07).
  - Click-detector hits per minute held: none on 6 pads at any speed. One pad goes from 1 (1×) to 12 (2×) and 0
    (0.5×); the midway review traced its 2× hits to the stretch, not a seam (M6, "Not verified" below). Four pads
    trip the detector by themselves at every speed (one at about 3000 a minute), as in DRONEPAD (R2-1); one of them
    goes from 81 (1×) to 119 (2×) and 58 (0.5×).
  - 0.5× bakes are slower than 2× on real pads: at 2× the ~27 s bodies give only ~13 s of output, at 0.5× the full
    21.5 s is stretched.
- **Memory, in short** (review M1: counted from every buffer the stretch holds, and the test checks the count
  against what it allocates): the 64 MiB file and 60 s caps are unchanged; the source a bake decodes is the same at
  every speed. At 2× each note is rendered at pitch over up to 43 s of its body (15.8 MiB stereo float at 48 kHz)
  and stretched into 21.5 s (7.9 MiB), one note at a time, with about 20 KB of work buffers: 23.7 MiB while a note
  is stretched, against 7.9 MiB for 1×'s part, so **+15.8 MiB** at the peak for a sampler pad. A built-in synth pad
  also holds its 47.6 s render (17.4 MiB against 9.5 MiB): **+23.7 MiB**, a peak of about 41 MiB for the note
  (render, part, output). These are the stretch's own holdings; the **whole bake** peaks higher (skeptic N3, its
  live heap measured on the bake's thread): about 47 MiB at 1× and 59–60 MiB at 2× for a built-in pad or a 60 s
  sampler note (37–48 MiB at 0.5×), one bake on one thread; a pad whose sources are many files holds those too (the
  generated pad, seven 26 s files: 84 MiB at 1×, 82 MiB at 2×). The figures above are upper bounds of 2×'s extra
  over 1× (the 1× bake peaks elsewhere): measured, +12 to +18 MiB. The midway review counted +29.6 / +37.4 MiB (a
  peak of ~55 MiB) for the first version, whose full-rate mono copy, quarter-rate copy and double prefix energies were
  not in the figure; they are gone. At 0.5× the part at pitch is 10.8 s, so the peak is about 4 MiB above 1× (and a
  synth pad's render is smaller). The baked set is the same size or smaller (shorter loops at 2× when the body runs
  out).
- **Source read:** as D63 says, more source above 1× and less below: 0.5× reads (loop + seam) × 0.5 = 10.75 s of
  each note's body, 2× reads 43 s (or all there is). Both are measured above.
- **Auditions:** 12 renders (the six DRONEPAD audition cases at 0.5× and 2×, 40 s each, +12 dB) are in
  `tier2/archive/dronespeed-audition/`, with `index.txt`, rendered again after the midway review's fixes (the
  skeptic's change no bake). Not listened to yet.

## Tests

- **`drone_speed` (native/core/tests/test_drone_speed.cpp; its helpers are drone_pad's, moved unchanged into
  `test_drone_pad_util.h` so both suites measure the same way):**
  - `padSpeedOf` (clamp, rounding, NaN), the cache key (1× keeps D62's), the stretch's input / output frames, the
    synth render length (26 s exactly at 1×);
  - the pitch kept and the motion scaled: the synthetic LFO pad at 0.5×, 1× and 2× (LFO rate within 2 %, depth
    within 10 % of 1×, fundamental within 0.3 % at two places), and its loop a whole number of LFO cycles;
  - `padStretch`: a stale bake stops mid-stretch, a short input gives what it can, deterministic; noise keeps its
    level within 0.1 dB (the correlation-matched crossfade);
  - review M1: the stretch's own count (`heldSamples`) equals the bytes it asks operator new for (the test
    allocator's per-thread tally, tests/alloc_trap.cpp, which counts the over-aligned `operator new` forms too:
    skeptic N4), its output has no slack, its work buffers are under 4 hops at any length, and the bake's
    `peakStretchSamples` is the part at pitch plus that count;
  - review M5: an out-of-phase pair (R = −L) splices exactly where L alone does, keeps R = −L, corr ≥ 0.99, the
    level within 0.25 dB (the mono sum: corr 0, −1.1 dB);
  - review M7: a looped noise (997 frames, a match only at whole periods) splices exactly in step at 0.5×, 0.73×,
    1.37× and 2× (min corr > 0.9999; a refine window off-centre by the template's grid misses it);
  - the seams at 0.5× and 2×: the generated pad held 120 s (drone_pad's hold figures and bounds, the two extremes
    taken wrap by wrap against equal-coverage controls), no click, no gap, no fade, the voicing at pitch, zero
    audio-thread allocations;
  - 1× bit-identical: padSpeed absent, 1, null, 1.0004 and "x" render the same samples; a bake at 1 is D62's;
  - a speed change mid-hold: two loops during the glide, one after, no hard cut, no click, the dip within 3 dB of
    held, the level within 1 dB; back to 1× is a cache hit; the same speed again does nothing;
  - skeptic S1: a 6 s single-sample pad (its own manifest; key C plays its C4 an octave up, about 2.5 s of body at 1×)
    at 1× → 2× (too short: the synth drone, warned) → 1×: the pad again, one loop audible, no gap, no click at
    the glide ends or in the pad held; a drag 1.4 → 2 → 1.8 → 1.3 → 1.2 ends on the pad at 1.2×; with the
    instrument removed while fallen back a speed change restarts nothing; the pad back while that synth drone still
    glides out, then too short again, glides in a new synth drone and the pad goes (R2-1: a fading layer does not
    hold);
  - skeptic R2-1: the pack's missing pad and short pad (too short at every speed), each fallen back to the synth
    drone, then 2× and 0.8×, and a 10-step drag (50 ms apart) then 0.8×: no new synth layer at any move, the 1 s
    windows within 1 dB of the same fallback held without a speed change (measured: sample-identical); the missing
    pad's last bake is still its 1× one (no retry), the short pad's is at 0.8× (a retry that failed); a key change
    while fallen back glides to the synth drone in the new key;
  - stale bakes: 1× → 2× → 0.5× with both bakes in flight ends on the 0.5× loop alone, on the control thread's drop
    alone and with the worker's generation check (the 2× bake stops before its files); a speed change with no pad
    starts no bake, and the next pad bakes at the speed set;
  - `drone.configure padSpeed`: clamp, null, a string or a boolean = 1, absent keeps it, `stateJson`; the synth
    drone's render is sample-identical with and without speed changes;
  - a rebuilt drone unit keeps the speed;
  - the six built-in synth pads at 0.5×, 1× and 2× (seams, loops ≥ 10 s);
  - review M3: Strings, Supersaw Pad and Warm Pad held 58 s in the engine at 1×, 0.5× and 2× (drone_pad's
    synth-pad hold; skeptic S2: the click rate held and the hits at the glide's ends against the same pad at 1×,
    the incoming loop's gain half way through the glide equal to 1×'s, its gain exactly 1 from the glide's end to
    70 s, no gap in the glide; the level against the synth drone, the wraps against equal-coverage controls, the
    voicing, no hard cut, no audio-thread allocation);
  - measurements (bake time, memory) and the env-gated real-pad case with its audition renders.
- **drone_speed**: 19 cases, 409,520 assertions (skeptic S1's and R2-1's cases are new; the M3 hold runs each pad
  at 1× too).
  **drone_pad** (25 cases) is unchanged and passes: 237,981 assertions, as before.
- **Mutations** (each in a copy of native/core under tier2, never the worktree; the named case fails with it), 38/38
  caught, all re-run on the code after the skeptic's round 2 fixes, rebased onto ac89caea (the two restart mutations
  rewritten for the new condition; "the fallback never remembered" is now R2-1 (a)'s "no failure retries"):

  | Mutation | Caught by |
  | -------- | --------- |
  | never stretch | the LFO case |
  | stretch at 1× too | 1× bit-identical |
  | speed left out of the cache key | the speed change (the cached 1× loop comes back) |
  | no re-bake on a speed change | the speed change |
  | a speed change restarts the synth drone too | configure (the synth render differs) |
  | `padTo` does not pass the speed | the speed change |
  | `padTo` keeps pending loops | stale bakes |
  | `releaseEl`'s generation bump removed | drone_pad's S7 case (the speed case's 2× bake is stale anyway) |
  | the stretch ignores `stale` | padStretch |
  | no similarity search (plain overlap-add) | the LFO case |
  | no correlation-matched gain | padStretch (noise) |
  | a synth pad rendered 26 s at every speed | the six synth pads (loops under 10 s at 2×) |
  | the part at pitch not longer at 2× | the LFO case |
  | no clamp | configure |
  | `null` keeps the speed | configure |
  | `stateJson` without `padSpeed` | configure |
  | a rebuilt unit drops the speed | the rebuild case |
  | no seam on stretched loops | the 2× hold |
  | review M1: a full-rate mono copy again | review M1 (its bytes are not in the count) |
  | review M1: the work buffers left out of the count | review M1 |
  | review M1: the bake's old figure (part + output only) | review M1 |
  | review M1: a `shrink_to_fit` copy of the output | review M1 |
  | review M5: candidates scored on the mono sum | review M5 (R = −L: corr 0, the level drops) |
  | review M7: the template averaged on the input's grid | review M7 (the looped noise misses its step) |
  | review M3: no similarity search | review M3 (the synth-pad holds) |
  | skeptic S1: a speed change after a fallback restarts nothing (the old condition) | skeptic S1 |
  | skeptic S1: the memory never cleared by a start | skeptic S1 (a restart after the instrument is gone) |
  | skeptic S2: the old sound cut in 4 ms at the glide's start, at speeds other than 1 | review M3 |
  | skeptic S2: the incoming loop faded in over 4 ms, at speeds other than 1 | review M3 |
  | skeptic S2: the loop's gain decays 2 dB after the glide (time constant 20 s), at speeds other than 1 | review M3 |
  | skeptic S2: the same decaying 0.5 dB (inside the old 1.5 dB bound) | review M3 |
  | skeptic S2: a hard splice where a hop's match is under 0.9 | review M3 |
  | skeptic N4: the aligned `operator new` not counted | review M1 |
  | skeptic R2-1 (a): every bake failure retries on a speed change | skeptic R2-1 (the missing pad bakes again) |
  | skeptic R2-1 (a): no failure retries | skeptic S1 |
  | skeptic R2-1 (b): a failed retry glides the synth drone into itself | skeptic R2-1 (a new layer at each move; the 1 s windows) |
  | skeptic R2-1 (b): the synth drone in another key counts as holding | skeptic R2-1 (the key change) |
  | skeptic R2-1 (b): a fading synth layer counts as holding | skeptic S1 (the pad back, then too short again) |

- **JS (node):** test/phase1/shell/dronespeed.test.mjs (7): `dronePadSpeed`, `normalizeDrone`, `migrate` idempotent
  with no schema bump, the writes (clamp, 1× / `null` remove it, non-numbers refused, the `song.` alias), the
  controller's configure (1 when absent, a Speed change alone reconfigures, never a `setParam`; review M2: 2× then
  reset, the key deleted, sends 1; song A at 2× then song B without the key sends 1, and back to A sends 2) and the
  My Pads dot.
  controller.test.mjs and panic2.test.mjs expect `padSpeed: 1` in their configure payloads.
- **Browser engine:** test/phase1/engine suite `dronePadSpeedIgnored`: the synth drone renders the same with and
  without `padSpeed` (any value), never throws.
- **v6 Edit:** test/phase2/ui-v6-edit/dronepad.tests.mjs "DRONESPEED (D63)": the row hidden for Synth, My Pads (a pad
  kept) and Off, shown for the pad instrument; the slider's ends write 0.5 and 2, mid-track removes the key, three
  quarters is about 1.41× (log); double-click and the 1× button remove it; an outside write shows; the keyboard
  (skeptic N1): one arrow press is one 0.05 step and `aria-valuetext` follows, Page Up / Down five, Home / End the
  ends, a value between two steps (1.37×) goes to the next step that way (1.35× / 1.4×), and with Alt, Ctrl, Cmd or
  Shift held a press steps the same (skeptic R2-N3). U5b's guard (the
  v6 binds no address today's panels don't) names `drone.padSpeed` as the one extra, compared exactly.
- **Pre-v6 Edit:** test/phase2/edit-v2/panels/drone.test.mjs, the DRONEPAD case: the label at 1× ("Pad speed: 1× (set
  in the new Edit).", one bracket: skeptic N2) and 1.5×, no control in it, hidden once the pad goes.
- **JS mutations** (the worktree, each restored after its run; the named test fails with it): 21 of 22 caught, re-run
  on the code after the skeptic's round 2 fixes, each test first run unmutated and passing. The earlier 15/15 had
  run the v6 test filtered to "DRONESPEED" alone, which skips the DRONEPAD case it builds on, so the five v6
  catches then were not meaningful; filtered to "DRONE" they are real now. The one survivor is equivalent: the
  keyboard handler repaints the slider at once and the binder repaints it again from the store, so dropping the
  first repaint changes nothing the test can see (it is kept so a held arrow key steps from the shown value).

  | Mutation | Caught by |
  | -------- | --------- |
  | the store does not clamp | dronespeed (node) |
  | a write stores the raw value | dronespeed (node) |
  | `normalizeDrone` keeps a non-number | dronespeed (node) |
  | a Speed change does not reconfigure | dronespeed (node) |
  | configure without `padSpeed` | dronespeed (node) |
  | configure sends the song's raw `padSpeed` (absent stays absent) | dronespeed (node, review M2) |
  | a change is looked at only when the song has a speed | dronespeed (node, review M2) |
  | the dot does not watch `padSpeed` | dronespeed (node) |
  | the Speed row always shown / never shown | ui-v6-edit DRONESPEED (two mutations) |
  | the slider writes nothing | ui-v6-edit DRONESPEED |
  | the 1× button does nothing | ui-v6-edit DRONESPEED |
  | a linear slider | ui-v6-edit DRONESPEED |
  | the pre-v6 label hidden / always 1× | edit-v2 drone (two mutations) |
  | skeptic N1: the keyboard handler off (native one-position steps) | ui-v6-edit DRONESPEED |
  | skeptic N1: a key press repaints but writes nothing | ui-v6-edit DRONESPEED |
  | skeptic N1: a value between steps goes to the nearest, not the next that way | ui-v6-edit DRONESPEED |
  | skeptic N1: no clamp at the ends | ui-v6-edit DRONESPEED |
  | skeptic N1: no immediate repaint (equivalent: the binder repaints) | survives |
  | skeptic N2: "(as recorded)" back in the pre-v6 label | edit-v2 drone |
  | skeptic R2-N3: a modifier held lets the native one-position step through | ui-v6-edit DRONESPEED |

## Known, not fixed

- **Follow the song tempo** is a follow-up (D63): a pad has no reference tempo, so 1× would need a meaning first.
- **Fixed in 2.0.2 (lane SMALLFIX, CONTRACT_CHANGES "SMALLFIX"):** `synthHolds` now counts a frozen loop of the key
  that is not fading out (the hold also shuts the send gate's flag again) and chord-follow voices that began in the
  key. Tests: drone_speed "skeptic P7 (2.0.2)" and "skeptic R3-N1 (2.0.2)". As it was before:
- **Two fallbacks `synthHolds` doesn't see (skeptic round 3, P7 and R3-N1; BACKLOG "2.0.x: engineering leftovers"):**
  both need a pad too short at the new speed, and each Speed move then glides the synth drone into itself.
  - A frozen fallback (low-resource mode): the frozen loop glides out and a live synth in, 2–3 dB dips in 1 s
    windows for 1–2 s per move (P7: −0.7, −3.0, +0.1, −2.0 dB), then it freezes again. Acceptable as documented.
  - Chord follow on the fallback (`chordFollow` still true in the song; the v6 toggle is only disabled while a pad
    is the sound): `synthHolds` counts static layers only, so the follow voices give way to the static drone (P8:
    1 s windows −0.6, −3.1, −1.1 dB), and the voicing differs from a run with no move until the next chord change.
- **Thin margins in the M3 hold (skeptic R2-N1, R2-N2):** the splice fault on Strings at 2× fails the click-rate
  bound by only 0.29 hits a second (21.81 against 21.52): that bound sits near Strings' own noise, so loosening it
  would let a milder splice fault through on Strings (Supersaw and Warm Pad still catch it). And the "gain exactly 1"
  check reads the loop element's gain only: a fade elsewhere in the drone's path (its own level) is left to the
  acoustic 1.5 dB backstop. Nothing speed-specific touches that level, and the synth drone's level is tested
  elsewhere.
- **Stretched Supersaw Pad wanders in level (skeptic N5):** at 0.5× and 2× it swells and sinks about ±0.65 dB with a
  period of about a minute, where 1× wanders about ±0.1 dB: its three stretched loops' levels drifting against each
  other. Probably inaudible; MAC_CHECK 39 asks.
- **Chorus-heavy synth pads at 2× (review M4):** WSOLA splices every 30 ms hop on the strongest common periodicity,
  so detuned voices change their relative phases at each splice and the chorus beating no longer repeats; the loop
  search then finds weaker repeats. Every seam passes `seamCheck` and the holds above pass, so it stays; the ear
  decides (MAC_CHECK 39). Follow-up, not tried: for the built-in synth pads, whose motion is the patch's own LFO
  and chorus, render the note with those rates × speed instead of stretching it (exact, no WSOLA, and a 26 s
  render at every speed); longer hops (60–80 ms) for synth pads would at least halve the splices.
- **Short bodies at 2×:** a converted pad's ~27 s body gives about 13 s at 2×, so its loops are 5–12 s instead of
  10–20 s (seams come twice as often). The seams measure as at 1× (above).
- **Dragging the Speed slider** writes the store as it moves, and every new speed starts a bake. Superseded bakes
  stop at their next note or within 64 stretch segments (about 2 s of output), and a built-in pad's note render in
  progress finishes first (a fraction of a second here). Only the last speed plays.
- **Not verified:**
  - the stretched pads by ear (WSOLA can sound phasey on chorus-heavy material such as Supersaw or Strings; the
    numbers do not say how it sounds): the audition renders wait for a listener, MAC_CHECK 39;
  - whether the extra click-detector hits on one real pad at 2× are audible. The midway review (M6) traced them to
    the stretch, not a seam: none is within 20 ms of a wrap, they recur once a loop (6.7 s) at a fixed mid-loop
    place, and they are as weak as the pad's own hits at 1× (12–15× the local median). The stretch changes the
    local texture this relative detector measures, and the shorter 2× loops repeat the spot more often;
  - an iPad (bake times several times the Mac's, a guess) and a live audio device.
