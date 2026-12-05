# Lane DRONEPAD (D62): the drone can play a pad instrument

Issue #1, comment 7421832252: the key drone can hold a pad instrument (for example a converted Sunday Keys pad from
My Samples) instead of the built-in synth drone. Key and Easy Transpose follow the song as the synth drone does. It
holds for as long as it runs, with no seam, gap or fade. Key and scene changes glide with no restart and no click.

Branch `lane-dronepad`, from `origin/v2-native` (now 334910ce). Interface log: CONTRACT_CHANGES.md "## DRONEPAD (D62)".
Decision: native/docs/DECISIONS.md D62. Reviews: native/docs/reviews/dronepad-midway.md (midway, CONTINUE).

## The store and the bridge

- `song.drone.instrument = {type: 'sampler' | 'synth', id}`. It is additive and absent unless set. `null` in a write
  removes it. Only `type` and `id` are kept, and an id longer than 256 UTF-8 bytes is refused (review M6).
  `normalizeDrone` drops a bad value. `migrate()` stays idempotent and keeps unknown fields. There is no SCHEMA bump.
- It applies while `drone.mode` is `'synth'`. The native core's effective mode is then `'pad'`. `'files'` (My Pads)
  and `'off'` win over it, and switching back to `'synth'` brings the pad back.
- The controller sends it in every `drone.configure` (`instrument: null` when there is none). A change of it alone
  reconfigures; a level move does not.
- Native core, `drone.configure`: an absent key keeps the instrument, `null` or anything that is not a `{type, id}`
  of non-empty strings of at most 256 bytes clears it, and an identical one is a no-op. `stateJson` carries
  `instrument` when one is set.
- There is no hello protocol bump. The UI tells the native engine by duck typing, the same check as
  `isBridgeEngine`.

## Where you choose it

- **v6 Edit › Drone › My Pads:** the sound choice is **Synth / My Pads / Pad instrument**. Pad instrument opens the
  Change instrument chooser through its existing API, with three additive options: `filter` (pads only: a sampler or
  synth whose group or name says pad), `place` ("for the drone") and `keepText`. The drone passes no `preview`, so
  the chooser behaves as it did before PREVIEW, with one more opt-in option, `outsideCancels` (skeptic S1): a click
  outside the dialog is Cancel, as it is with PREVIEW's preview. Esc goes through the Edit's Esc stack, as the
  instrument panel's chooser does: the first Esc empties the search box, the next is Cancel; the handler goes when
  the chooser closes. Cancel writes nothing. Use writes the instrument and sets the mode to synth. A "Pad: name"
  row with **Change pad…** follows, only while the pad is the sound (skeptic S4: not with My Pads or Off, which
  keep `drone.instrument` for a later Synth).
- **Edit from before v6 (still the default UI):** it names the pad ("Plays the pad instrument …"), says **Pad** in
  the title and the tab, and offers **Use the synth drone**, which clears it. Choosing a pad there would need that
  layout's own picker; that is left to D22's switch to the v6 UI.
- Chord follow is disabled while a pad plays, in both layouts (review M11: the core follows chords only with the
  synth drone).

## The engine (native/core/src/drone/drone_pad.*)

Each held note gets its own seamless loop, baked on the drone worker (inline offline), never on the audio thread.

1. `padNotes` picks the samples the sampler would play at velocity .8: the layer containing it, the nearest sample,
   ties to the lower one. The layer's other samples follow, nearest first (review M8). The voicing is the synth
   drone's (`staticVoicing`: root, fifth, octave, plus the 9th past brightness .6).
2. `padParts` decodes each file once and resamples it to the engine rate. Files over 64 MiB are not read, and only the
   first 60 s of a longer file is kept (review M3). If a sample does not decode, the next nearest one plays the note
   (review M8). The sustained body is found by `padBody`: from the first 50 ms block within 1.5 dB of the median
   level, plus 0.5 s, to the last such block. The note is rendered at its pitch (linear interpolation, as
   `BufferSource`), only as far as the longest loop and its seam: `padPartFrames`, 21.5 s (review M3).
3. `padChooseLoop` takes the loop range [max(1 s, lmax/2), lmax] (lmax = 20 s, or less for a short body). An FFT
   normalized cross-correlation (pffft, decimated by 4) ranks the lags, and the top 16 peaks are refined at full rate.
   Of those within 0.05 of the best correlation (review M4), the one whose correlation-matched seam keeps the level
   best wins (`padSeamErrorDb`: the worst 50 ms window).
4. `makeSeamlessLoop` (the frozen drone's correlation-matched crossfade, 1.5 s) closes the loop. The loop is copied to
   an exact-size buffer (review M2).
5. The key is level-matched as a whole to `kPadTargetRms` = 0.0607 and kept under −1 dBFS if every note peaked at
   once. A key whose loops pass the 20 MiB pad threshold is stored as int16 (HALFMEM).

The notes play as a set from one pad player (`AudioBuf::parts`; extra sources on the 6 pad players only, review M5),
each looping its whole buffer. Their loop lengths differ, so they never line up into one audible period. There is no
re-trigger at all.

- **Key change:** the new key bakes while the old one plays, then crossfades over `drone.fade`. A bake still running
  for an older key is dropped (`padTo`), and a superseded bake stops before its next file or note (review M9,
  `PadBakeRequest::gen`).
- **Cache:** the last 3 keys, keyed by instrument, voicing and engine rate (review M7).
- **Synth ↔ pad:** a glide over `drone.fade`.
- **Failures:** the drone warns once per instrument (a toast in the app) and plays the synth drone. Failures are:
  not a sampler or a built-in synth (drone-osc included), unknown id, a sampler with no samples, nothing decodes, a
  body too short (< 1.5 s at pitch), or silent samples (review M11). The warning names the instrument, never its raw
  id (skeptic S2: the host's `instrumentName`): "<name> cannot be the drone's pad instrument" for one the engine has
  but the drone cannot play, "The drone's pad instrument is no longer among your instruments" for an unknown id.
- **Low-resource freeze:** a pad drone is never frozen (`freezable()` needs effective mode synth). A frozen synth drone
  switched to a pad fades out under the new loop and never thaws into a synth layer. Back to synth, the freeze poll
  freezes it again with the kept loop.
- **Fix found on the way:** `renderDroneLoop` now heap-allocates its `DroneUnit` (`drone_freeze.cpp`). The unit was
  0.86 MB with the set sources on every player, past a macOS worker thread's 512 KB stack, and `unit.drone_freeze`
  crashed with SIGBUS without it. It is 681 KB after review M5; the heap allocation stays.

### Which `drone.*` params apply to a pad

| Param | Pad drone |
| ----- | --------- |
| `gain` | yes (the drone's level) |
| `width` | yes (the same width matrix) |
| `fade` | yes (key and sound changes) |
| `brightness` | only past .6, where the voicing gains the 9th (a new bake, crossfaded); the pad's tone is its own |
| `movement` | no (the pad's own movement plays) |
| `chordFollow` | no (the UI disables it) |
| `continueAcrossSongs` | yes, as for the synth drone |
| `minorUsesRelativeMajorFile` | no (My Pads only) |

The reverb send: a pad is dry, so the drone's send gate stays at the synth drone's 0.4.

## Chrome and the web engine

`app/js/engine` is frozen. `drone.configure` ignores unknown keys, so with an instrument set the web engine plays the
synth drone and never throws (engine suite `dronePadFallback`). v6 Edit shows "In this browser the drone plays the
built-in synth drone; the pad instrument plays in the Worship Rig app." It shows only with the browser's own engine
(`browserEngine`, skeptic S5): not with the native bridge, and not on the full remote, whose engine stub
(`remote: true`) stands for the Mac app, which plays the pad.

## Built-in pads are synth-type (coordinator ruling 1)

The built-in pads are synth instruments, not samples: Warm Pad, Glass Pad and Strings (synth.js), and Supersaw Pad,
Juno Pad and Shimmer Pad (synth-extra.js), all in the group "Synth Pads". `app/samples/manifest.json` has no sampled
pads, so the brief's "6 sampled pads" did not hold.

They bake by offline render, and the loop path after that is unchanged:

- `DroneServiceImpl::padInstrument` accepts `{type: 'synth', id}` for a visible synth.js patch or a synth-extra.js
  one. drone-osc, the synth drone itself, is refused and warns as before.
- `padNotes` plays every note at its own pitch.
- On the worker, `padRenderSynthNote` builds the engine's own instrument through the `inst.synth` factory, as slot 0
  of a one-slot patch. Its rng stream is `inst|0|synth|<id>|<note>` on the engine seed, so a render is
  deterministic. The note is held for `kPadSynthSec` = 26 s at velocity 102 (gain .8), rendered quantum by quantum
  in a render scope (FTZ, no allocation: the test checks), with the voices' garbage freed outside the scope.
- `padParts` then takes the render as it takes a decoded file: body, loop choice, seam, level match.

The synth's own movement (drift, LFOs) is in the render. The loop repeats it about every 11–20 s, and the correlation
search picks a length where it lines up best (corr .75–.85 on Warm Pad).
## Measurements

These were run on this Mac mini (Apple clang Release, 48 kHz unless noted). The real pads are WAV copies of converted
Sunday Keys pads under `tier2/rigbuild/dronepad/real` (outside the repo; `RIG_DRONEPAD_REAL`).

- **Generated pad, 120 s hold (`drone_pad` suite):**
  - seam step 1.32 dB against 1.25 dB elsewhere;
  - seam blends against the body −0.01 dB;
  - early against late level −30.89 against −30.88 dB;
  - chosen-loop matched seam error 0.06 dB.
- **Real pads (11 pads, 132 keys), held one minute each in the engine:**
  - seam step minus body step at most +0.19 dB;
  - the lowest seam window against the body's 1st percentile at worst −2.92 dB;
  - seam blends against the body within ±0.70 dB.
  - Per note, raw worst 50 ms window: chosen loop 14.8 dB, best correlation alone 25.3 dB, a fixed 20 s loop 20.2 dB.
  - Level against the synth drone: −1.1 to +0.9 dB.
  - WAV bake ≤ 87 ms.
- **AAC through the Apple host decoder (coordinator ruling 3):** 7 pads × 12 keys = 84 bakes read from
  `~/Music/Worship Rig/Samples/sunday-keys-pad/` (read-only, never copied).
  - Before the review fixes: mean 114 ms, worst 140 ms (one pad, key 7).
  - After them: mean 110 ms, worst 131 ms (another pad, key 8). Decode alone is at most 51 ms.
  - All seams ok. The tool is `tier2/rigbuild/dronepad/aac-tool/aac_bake.cpp`. An iPad will be several times slower
    (not measured).
- **The review fixes leave the sound unchanged except M4:**
  - Every key of the 11 real pads, plus generated 30 s and 180 s files, was hashed before and after M2 and M3. All
    134 bakes are bit-identical, and every loop now holds exactly its bytes (one key held 50 MB while reporting 20 MB
    before M2).
  - The M4 margin changes the choice for 26 of 396 notes (18 keys of 3 pads). Each takes a candidate with a higher
    correlation and a seam error at most ~1 dB larger. The worst
    stays 14.7 dB; with a 0.02 margin it would be 25.9 dB. The in-engine figures above were re-run after M4.
- **Built-in synth pads (ruling 1), key D, 60 s held in the engine after a glide from the synth drone:**

  | Pad | Wraps | Seam step / body step (dB) | Seam blends vs body | Level vs synth drone | Bake (ms) |
  | --- | ----- | -------------------------- | ------------------- | -------------------- | --------- |
  | Warm Pad | 13 | 3.49 / 4.06 | −0.03 dB | +0.80 dB | 270 |
  | Glass Pad | 13 | 1.73 / 1.83 | +0.07 dB | −0.29 dB | 216 |
  | Strings | 13 | 2.92 / 2.90 | +0.02 dB | +0.83 dB | 210 |
  | Supersaw Pad | 12 | 3.12 / 2.90 | +0.08 dB | +0.11 dB | 235 |
  | Juno Pad | 15 | 1.09 / 1.37 | +0.39 dB | +0.61 dB | 204 |
  | Shimmer Pad | 9 | 1.13 / 1.38 | −0.93 dB | +0.75 dB | 231 |

  - The bake includes rendering 3 notes × 26 s; it is about 3 times a WAV bake. On an iPad it will be several times
    slower (not measured).
  - The click detector trips on Warm, Strings, Supersaw and Juno themselves. Held as loops they trip it less often
    per second than the synth's own note (for example Strings 16.4/s against 102/s), so the seams add none.
  - The voicing is at pitch (D3 and A3 more than 1000× the Eb3 bin), and the level holds (early against late within
    0.2 dB).
- **Memory (review M3, skeptic S8):** these are estimates from the code; the peak was not measured.
  - A file over 64 MiB is refused unread. A longer file is cut to its first 60 s, but only after it is decoded, and
    each note's part is capped at 21.5 s (about 8 MB stereo at 48 kHz; 33 MB for a 4-note key).
  - **Decoding is not capped.** The 64 MiB limit is on the file's bytes. dr_mp3, dr_wav and the host decoder (AAC and
    ALAC through Apple's) decode the whole file before the cut. A compressed file under 64 MiB can be about an hour
    long (128 kbit/s AAC), which decodes to over 1 GB of float32 for a moment. That is arithmetic, not a
    measurement. The sampler decodes whole files too, so the exposure is not new. A cap needs a length argument on
    the host hook (`rig_host.decode_file` has none): a follow-up.
  - Since S8 a note's part is rendered as soon as its source is there, and a source is freed after the last note
    that can use it (as its sample or an alternative). A key whose notes come from different files holds one file at
    a time (60 s stereo at 48 kHz is about 23 MB), plus the parts, plus the one file being decoded. Before S8 every
    distinct file of the key was held at once: about 92 MB of sources for a 4-file key. The `drone_pad` suite checks
    the held peak (`PadParts::peakSrcSamples`).

## Listening (coordinator ruling 4)

`tier2/archive/dronepad-audition/`, `index.txt` says what each file is and where each note's seams fall. There are
six converted pads, A to F:

1. pad A in D;
2. pad B in G;
3. pad C in E;
4. pad D in Bb;
5. pad E in C;
6. pad F in C, then F at 30 s.

Each is 60 s through the engine, written at +12 dB (peaks −4.6 to −6.4 dBFS). Ryan or the coordinator listens. These
were rendered before the review's M4 margin, so the seams of pads A and C may differ slightly from what plays now.
Renders come from the env-gated `audition:` case (`RIG_DRONEPAD_AUDITION`). Its list of cases is personal, so it is
read from `<RIG_DRONEPAD_REAL>/audition.txt` outside the repo (skeptic S3): one case a line,
`<My Samples id> <key> [<key at 30 s>]`.

## Known, not fixed

- **A note both keys share dips about 2 dB mid-glide** (coordinator ruling 2: accepted for now). The old and new
  loops of the same pitch are not phase-aligned, and the equal-power crossfade of two uncorrelated copies of one
  note sums to about −2 dB at the midpoint for that note.
- **A My Samples re-import under the same id** (review M7): up to 3 cached keys of the old files can play until the
  rate changes or the drone is rebuilt. Re-importing a pad while its drone plays is rare. A content stamp in the
  cache key is a follow-up.
- **The bake reads the raw file** (review M8): there is no onset trim, no `maxSec` cap and no mono-loss limit, unlike
  the sampler's processing. A drone wants the sustained body, which `padBody` finds itself.
- **Decoding a long compressed file is not capped** (skeptic S8): see Measurements, Memory. A cap needs a length
  argument on the host decoder hook.
- **A key change during a synth → pad bake** (review M11): the old synth stays in the old key until the new bake
  lands, about 0.1 s here (longer on an iPad).
- After pad → synth, the files bus stays open with nothing on it. This is harmless (review M11).
- **The six-pad click check is weak on Strings and Supersaw** (skeptic R2-1): their own notes click-count far above
  the held pad, so `loopRate <= rawRate + 1` would not see a tick at each wrap. The seam-step check is the real guard
  and the wraps are continuous today. A follow-up: count clicks near wraps against as many windows away from them.
- **A built-in pad bake takes 0.2–0.4 s on the Mac mini** (skeptic R2-2), and the old key sounds until it lands. An
  iPad is unmeasured (a guess: 1–2 s). MAC_CHECK 38 asks for the Mac timing.
- **The service accepts any visible synth**, not only the six pads (skeptic R2-3): a hand-edited song naming a decaying
  patch fails its bake with "too short to sustain", a toast and the synth drone. Safe.
- **Not verified:**
  - on an iPad, or on Ryan's Mac with a live audio device: the real-time worker path is covered by the deferred-bake
    tests and the existing freeze tests only;
  - corrupt or truncated m4a/caf through AudioToolbox (not fuzzed);
  - the seam quality by ear: **checked by Ryan on 6 converted pads (2026-12-05): the seams were clean.** The only
    click he heard was the audition page's own "Loop around seam" button, not the loops (noted in lane DRONESPEED,
    D63).

## Tests

- **`drone_pad` (native/core/tests/test_drone_pad.cpp):**
  - padNotes;
  - padBody;
  - the seam-error choice;
  - bakePadLoop;
  - a 120 s hold with no audio-thread allocations;
  - key glides and the C → G → D race;
  - Easy Transpose;
  - synth ↔ pad;
  - the store shape;
  - brightness;
  - fallbacks;
  - freeze;
  - ruling 1: the render (deterministic, stereo, at pitch, no allocation in the render scope), a synth key's bake,
    and the six built-in pads held 60 s each (seams, level, voicing, a key glide);
  - the review fixes:
    - M1 deferred bakes (C → G → D in flight; G landing after D's request; off or cleared while baking; 40 keys);
    - M9 and M7 (superseded bakes, the rate in the cache key);
    - M2 and M3 (exact sizes, the 21.5 s parts, a 70 s file, the file-size limit);
    - M4 (`padPickLoop`);
    - M5, M6, M8 and M11.
  - the skeptic's (native/docs/reviews/dronepad-skeptic.md):
    - S2 (the fallback names the instrument and says why);
    - S7 (a frozen synth drone switched to a pad with its bake in flight on a realtime host: the freeze poll never
      thaws it; drone off or a cleared instrument stops a bake in flight);
    - S8 (each source freed after its last note; a shared file kept until then; `peakSrcSamples`).
  - Env-gated measurement and audition cases. The audition's list of pads is read from
    `<RIG_DRONEPAD_REAL>/audition.txt`, outside the repo (S3).
- Each review fix was mutation-checked: the fix removed, its test fails (CONTRACT_CHANGES has the list).
- **JS:**
  - `test/phase1/shell/dronepad.test.mjs` (store, migrate, writes, the id limit, controller configure, the browser
    note's engine test, S5);
  - `test/unit/shared/song-diff.test.mjs`: a pad change counts as a change (`DIFF_WATCH` has `drone.instrument`, S6);
  - the engine suite `dronePadFallback`;
  - `test/phase2/ui-v6-edit/dronepad.tests.mjs` (with S1's Esc and click outside, S4's hidden row, S2's name);
  - `test/phase2/edit-v2/panels/drone.test.mjs` (the layout from before v6).
