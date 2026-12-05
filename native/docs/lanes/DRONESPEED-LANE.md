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
   - The match is the normalized cross-correlation of the mono sum, coarse on a 4× box-decimated copy with prefix
     energies, then refined at full rate within ±4 frames. One position serves both channels, so the stereo image
     stays.
   - Each crossfade is correlation-matched per channel (makeSeamlessLoop's gain, 1 / √(fo² + fi² + 2 fo fi ρ), ρ
     clamped to [0, 1]), so two segments that match only partly keep the level (noise: within 0.3 dB, no hop dip).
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
  drone, My Pads, a drone that is off, or a pad that fell back to the synth drone (`effectiveMode` must be `'pad'`).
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
- **v6 Edit › Drone › My Pads:** a **Speed** row under the pad's name: a log slider 0.5× .. 2× (1× mid-track, steps
  of 0.05, double-click resets) and a **1×** button, with a hint. It shows only while a pad instrument is the sound
  (not Synth, My Pads or Off, even with a pad kept in `drone.instrument`). 1× writes `null` (absent). A speed changed
  since the song began dots My Pads and the Drone tab; the Perform page's change count does not watch it, like the
  drone's Movement and Width.
- **Pre-v6 Edit › Drone:** a read-only line under the note while a pad plays: "Pad speed: 1.5× (set in the new
  Edit)." No control.
- **Not changed:** the synth drone, My Pads, the sidebar Drone module, the browser engine (`app/js/engine` is frozen).

## Measurements

Run on this Mac mini (Apple clang Release, the engine at 48 kHz unless noted). Memory figures are counted from the
buffers the bake holds (`PadParts::peakSrcSamples`, `peakStretchSamples`, the set's `sb.bytes`), not a process peak.

- **The motion and the pitch** (`drone_speed`, a synthetic G3 pad with a 0.8 Hz ±50 % amplitude LFO, 60 s file):

  | Speed | LFO rate | LFO depth | Fundamental | Stretch match (mean / min corr) | Loop | Seam error |
  | ----- | -------- | --------- | ----------- | ------------------------------- | ---- | ---------- |
  | 0.5× | 0.400 Hz | 0.494 | 196.00 Hz | 0.999998 / 0.99999 | 15.0 s = 6 cycles | −0.05 dB |
  | 1× | 0.800 Hz | 0.496 | 196.00 Hz | (no stretch) | 10.0 s = 8 cycles | 0.00 dB |
  | 2× | 1.600 Hz | 0.490 | 196.00 Hz | 0.999995 / 0.99996 | 11.9 s = 19 cycles | +0.09 dB |

- **Noise** (nothing matches): out within 0.02 dB of in at 0.5× and 2×; the lowest 15 ms window 0.45 dB under the
  whole (a plain sin² / cos² crossfade of uncorrelated segments loses 1.25 dB on average, 3 dB mid-hop).
- **Generated pad held 120 s in the engine** (the drone_pad suite's pad, key C; drone_pad's figures):
  - 0.5×: loops 14.8 / 15.5 / 18.0 s, 21 wraps; seam blends vs body −0.40 dB; no click; 10–30 s against 100–120 s
    within 0.02 dB; each note's loop corr ≥ 0.9997, seam error ≤ 0.06 dB.
  - 2×: loops 5.5 / 7.7 / 9.0 s, 49 wraps; seam blends vs body −0.19 dB; no click; early against late within 0.1 dB;
    loop corr ≥ 0.9998, seam error ≤ 0.14 dB.
  - The drone_pad hold's two extreme figures (largest 50 ms step at the seams against elsewhere, lowest window at a
    seam against the others' 1st percentile) depend on how much of the hold counts as seam: at 2× the three notes'
    seams cover about 3/4 of the time. Moving every seam by 0.5 .. 9.5 s gave the same 2.15 dB step and −34.86 dB
    window as the real seams, so those extremes are the pad's own movement. The suite takes them wrap by wrap
    instead, against the same figures with every wrap moved by 0.1 .. 0.9 of its loop (equal coverage), with
    drone_pad's bounds (+0.25 dB, −1 dB): 0.5× step 1.12 dB against 1.13, lowest −34.93 against −34.89 dB; 2× step
    2.03 against 1.92, lowest −33.78 against −33.79 dB.
- **Bake time and memory, generated pad** (4 notes from 26 s 44.1 kHz WAVs, keys C and D, best of 3):

  | Speed | Bake | Sources held | A note while stretching | The baked set | Loops |
  | ----- | ---- | ------------ | ----------------------- | ------------- | ----- |
  | 0.5× | 206 / 228 ms | 28.6 / 38.1 MiB | 11.8 MiB | 23.6 / 22.2 MiB | 11.0 – 19.8 s |
  | 1× | 167 / 191 ms | 28.6 / 38.1 MiB | — | 23.3 / 19.3 MiB | 9.9 – 18.5 s |
  | 2× | 182 / 206 ms | 28.6 / 38.1 MiB | 12.8 / 14.2 MiB | 12.5 / 9.7 MiB | 4.9 – 9.3 s |

  The 26 s files give about 11 s of body at 2×, so the loops are shorter there (the search range follows the part).
- **The six built-in synth pads, key D** (3 notes; the render is 15.4 / 26 / 47.6 s a note):

  | Pad | 0.5×: corr ≥, seam err ≤ | 1×: corr ≥, seam err ≤ | 2×: corr ≥, seam err ≤ |
  | --- | ------------------------ | ---------------------- | ---------------------- |
  | Warm Pad | 0.59, 1.89 dB | 0.75, 2.50 dB | 0.54, 2.35 dB |
  | Glass Pad | 0.97, 0.89 dB | 0.89, 1.43 dB | 0.89, 1.16 dB |
  | Strings | 0.71, 1.61 dB | 0.74, 2.00 dB | 0.43, 2.49 dB |
  | Supersaw Pad | 0.73, 1.82 dB | 0.81, 1.55 dB | 0.68, 1.34 dB |
  | Juno Pad | 0.98, 0.45 dB | 0.99, 0.44 dB | 0.95, 0.44 dB |
  | Shimmer Pad | 0.96, 1.51 dB | 0.995, 0.68 dB | 0.99, 0.61 dB |

  Every seam passes `seamCheck`, and every loop is at least 10 s (the render covers (loop + seam) × speed). Bake
  175–224 ms at 0.5×, 194–261 ms at 1×, 335–463 ms at 2× (the render doubles). While a note is stretched the bake
  holds its render (5.6 / 9.5 / 17.4 MiB at 0.5× / 1× / 2×), the part at pitch and its stretched copy (11.8 MiB at
  0.5×, 23.6 MiB at 2×).
- **Real converted pads** (`RIG_DRONEPAD_REAL`, the DRONEPAD lane's 11 pads × 12 keys, outside the repo; each pad also
  held a minute in D in the engine):

  | Speed | seamCheck failures | Loop corr ≥ | Shortest loop | Slowest bake | Sources held ≤ | Stretching ≤ |
  | ----- | ------------------ | ----------- | ------------- | ------------ | -------------- | ------------ |
  | 0.5× | 0 | 0.277 | 10.0 s | 163 ms | 33.0 MiB | 11.8 MiB |
  | 1× | 0 | 0.397 | 9.4 s | 93 ms | 33.0 MiB | — |
  | 2× | 0 | 0.213 | 5.1 s | 116 ms | 33.0 MiB | 23.6 MiB |

  Held a minute (the worst pad of the 11 for each figure):

  | Speed | Seam step − body step ≤ | Lowest seam window − body 1st percentile ≥ | Seam blends vs body (abs) ≤ |
  | ----- | ----------------------- | ------------------------------------------ | --------------------------- |
  | 0.5× | +0.46 dB | −2.01 dB | 1.17 dB |
  | 1× | +1.27 dB | −2.89 dB | 0.68 dB |
  | 2× | +1.08 dB | −2.30 dB | 0.84 dB |

  - The 1× row is D62's code (this run's 60 s hold at 48 kHz, fade 1 s; DRONEPAD's own figures were taken
    differently). 0.5× and 2× stay inside it on the steps and the lowest windows; the seam blends sit 0.5 dB further
    from the body at 0.5× (one pad, +1.17 dB: the blends a little louder than the body).
  - The click detector's hits per minute held match 1× on 9 pads; one pad went from 1 (1×) to 10 (2×) and 3 (0.5×).
    Four pads trip the detector by themselves at every speed (one at about 3000 a minute), as in DRONEPAD (R2-1).
    Whether the extra hits at 2× are a seam, the stretch or the pad's own grit is not known: listen (MAC_CHECK 39).
  - 0.5× bakes are slower than 2× on real pads: at 2× the ~27 s bodies give only ~13 s of output, at 0.5× the full
    21.5 s is stretched.
- **Memory, in short:** the 64 MiB file and 60 s caps are unchanged; the source a bake decodes is the same at every
  speed. At 2× each note is rendered at pitch over up to 43 s of its body (15.8 MiB stereo float at 48 kHz) and
  stretched into 21.5 s (7.9 MiB), one note at a time: about 16 MiB more than 1× at the peak, 24 MiB for a synth
  pad (its 47.6 s render). At 0.5× the part at pitch is 10.8 s, so the peak is about 4 MiB above 1×. The baked set
  is the same size or smaller (shorter loops at 2× when the body runs out).
- **Source read:** as D63 says, more source above 1× and less below: 0.5× reads (loop + seam) × 0.5 = 10.75 s of
  each note's body, 2× reads 43 s (or all there is). Both are measured above.
- **Auditions:** 12 renders (the six DRONEPAD audition cases at 0.5× and 2×, 40 s each, +12 dB) are in
  `tier2/archive/dronespeed-audition/`, with `index.txt`. Not listened to yet.

## Tests

- **`drone_speed` (native/core/tests/test_drone_speed.cpp; its helpers are drone_pad's, moved unchanged into
  `test_drone_pad_util.h` so both suites measure the same way):**
  - `padSpeedOf` (clamp, rounding, NaN), the cache key (1× keeps D62's), the stretch's input / output frames, the
    synth render length (26 s exactly at 1×);
  - the pitch kept and the motion scaled: the synthetic LFO pad at 0.5×, 1× and 2× (LFO rate within 2 %, depth
    within 10 % of 1×, fundamental within 0.3 % at two places), and its loop a whole number of LFO cycles;
  - `padStretch`: a stale bake stops mid-stretch, a short input gives what it can, deterministic; noise keeps its
    level (the correlation-matched crossfade);
  - the seams at 0.5× and 2×: the generated pad held 120 s (drone_pad's hold figures and bounds, the two extremes
    taken wrap by wrap against equal-coverage controls), no click, no gap, no fade, the voicing at pitch, zero
    audio-thread allocations;
  - 1× bit-identical: padSpeed absent, 1, null, 1.0004 and "x" render the same samples; a bake at 1 is D62's;
  - a speed change mid-hold: two loops during the glide, one after, no hard cut, no click, the dip within 3 dB of
    held, the level within 1 dB; back to 1× is a cache hit; the same speed again does nothing;
  - stale bakes: 1× → 2× → 0.5× with both bakes in flight ends on the 0.5× loop alone, on the control thread's drop
    alone and with the worker's generation check (the 2× bake stops before its files); a speed change with no pad
    starts no bake, and the next pad bakes at the speed set;
  - `drone.configure padSpeed`: clamp, null, a string or a boolean = 1, absent keeps it, `stateJson`; the synth
    drone's render is sample-identical with and without speed changes;
  - a rebuilt drone unit keeps the speed;
  - the six built-in synth pads at 0.5×, 1× and 2× (seams, loops ≥ 10 s);
  - measurements (bake time, memory) and the env-gated real-pad case with its audition renders.
- **drone_pad** (25 cases) is unchanged and passes: 237,981 assertions, as before.
- **Mutations** (each in a copy of native/core under tier2, never the worktree; the named case fails with it):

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

- **JS (node):** test/phase1/shell/dronespeed.test.mjs (6): `dronePadSpeed`, `normalizeDrone`, `migrate` idempotent
  with no schema bump, the writes (clamp, 1× / `null` remove it, non-numbers refused, the `song.` alias), the
  controller's configure (1 when absent, a change reconfigures, never a `setParam`) and the My Pads dot.
  controller.test.mjs and panic2.test.mjs expect `padSpeed: 1` in their configure payloads.
- **Browser engine:** test/phase1/engine suite `dronePadSpeedIgnored`: the synth drone renders the same with and
  without `padSpeed` (any value), never throws.
- **v6 Edit:** test/phase2/ui-v6-edit/dronepad.tests.mjs "DRONESPEED (D63)": the row hidden for Synth, My Pads (a pad
  kept) and Off, shown for the pad instrument; the slider's ends write 0.5 and 2, mid-track removes the key, three
  quarters is about 1.41× (log); double-click and the 1× button remove it; an outside write shows. U5b's guard (the
  v6 binds no address today's panels don't) names `drone.padSpeed` as the one extra, compared exactly.
- **Pre-v6 Edit:** test/phase2/edit-v2/panels/drone.test.mjs, the DRONEPAD case: the label at 1× and 1.5×, no control
  in it, hidden once the pad goes.
- **JS mutations** (the worktree, each restored after its run; the named test fails with it): 13/13 caught.

  | Mutation | Caught by |
  | -------- | --------- |
  | the store does not clamp | dronespeed (node) |
  | a write stores the raw value | dronespeed (node) |
  | `normalizeDrone` keeps a non-number | dronespeed (node) |
  | a Speed change does not reconfigure | dronespeed (node) |
  | configure without `padSpeed` | dronespeed (node) |
  | the dot does not watch `padSpeed` | dronespeed (node) |
  | the Speed row always shown / never shown | ui-v6-edit DRONESPEED (two mutations) |
  | the slider writes nothing | ui-v6-edit DRONESPEED |
  | the 1× button does nothing | ui-v6-edit DRONESPEED |
  | a linear slider | ui-v6-edit DRONESPEED |
  | the pre-v6 label hidden / always 1× | edit-v2 drone (two mutations) |

## Known, not fixed

- **Follow the song tempo** is a follow-up (D63): a pad has no reference tempo, so 1× would need a meaning first.
- **Short bodies at 2×:** a converted pad's ~27 s body gives about 13 s at 2×, so its loops are 5–12 s instead of
  10–20 s (seams come twice as often). The seams measure as at 1× (above).
- **Dragging the Speed slider** writes the store as it moves, and every new speed starts a bake. Superseded bakes
  stop at their next note or within 64 stretch segments (about 2 s of output), and a built-in pad's note render in
  progress finishes first (a fraction of a second here). Only the last speed plays.
- **Not verified:**
  - the stretched pads by ear (WSOLA can sound phasey on chorus-heavy material such as Supersaw or Strings; the
    numbers do not say how it sounds): the audition renders wait for a listener, MAC_CHECK 39;
  - the extra click-detector hits on one real pad at 2× (1 → 10 a minute): a seam, the stretch, or the pad's grit;
  - an iPad (bake times several times the Mac's, a guess) and a live audio device.
