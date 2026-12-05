# DRONEPAD midway review (core, commit 70bb6f0b on origin/v2-native d6ffb33e)

Reviewer: a separate midway reviewer who did not write this code. Scope: design, correctness, real-time safety and
security of `git diff d6ffb33e 70bb6f0b`. Scratch work is under
`/Users/pengye/Documents/projects/tier2/rigbuild/dronepad-review/` (build dirs, logs and the harnesses in `scratch/`).

## Verdict: CONTINUE

I found no blocker. The worker-to-audio-thread handoff is sound: the set is built on the worker, wrapped in a
`BufRef` on the control thread, and freed on the control thread. A deferred-bake harness confirms that the stale-bake
logic ends a fast C -> G -> D on D. The gates I re-ran match the author's claims. There are three majors to fix
before merge:

- M1: the async race is not covered by the test suite.
- M2: baked loops keep memory they do not use, and the int16 rule does not see it.
- M3: padParts builds a copy of the whole body for every note.

All three have small, local fixes.

## Findings

### M1 (major): the "fast C -> G -> D race" test does not test the race

- **Where:** `native/core/tests/test_drone_pad.cpp:521`; the code it should guard is
  `native/core/src/drone/drone_core.cpp:991-992` (padTo drops pending elements) and `:915-916` (the seq check).
- **Why the test misses it:** offline, `DroneServiceImpl::bakePad` bakes inline (`realtimeJobs()` is false for
  `RIG_MODE_OFFLINE`, and the `__freezeOptions.realtime` hook does not change that). So every bake finishes inside
  `droneKey()`, and no bake is ever pending when the next key arrives.
- **Repro:**
  - I deleted the two lines that release pending elements in `padTo`, in an exported copy of the commit. All 14
    `drone_pad` test cases still pass.
  - A deferred-bake harness (`scratch/race.cpp`) uses a `DroneHost` whose `bakePad` queues the job, then runs the
    queue FIFO the way the worker does.
  - With the lines deleted, the harness fails both scenarios. "C -> G -> D, all bakes in flight" ends on C, and
    "C playing, G then D requested" ends on G.
  - On the unmodified lane, the same harness passes all four scenarios: C -> G -> D in flight, G landing after D's
    request, a bake landing after drone off or after the instrument is cleared, and 40 key changes.
- **Fix:** add a deferred-bake mode to the tests, so the race test really has bakes in flight. Either:
  - a test-API hook such as `__padOptions {deferBakes}` plus a flush, or
  - a unit test on `DroneCore` with a fake host, as in `scratch/race.cpp`.

### M2 (major): float32 loops keep the whole body's capacity, and the int16 rule does not count it

- **Where:** `native/core/src/drone/drone_pad.cpp:346` (`v.resize(L)`), then `:351` (move), `:371` (move) and
  `:383` (`seal`). `AudioBuf::seal` does not shrink the vectors. `sealInt16` does free `data`, so only the float32
  path is affected.
- **Measured** (`scratch/cap.cpp`, a 3-note key from 26 s samples, one note pitched down):
  - `sb.bytes` reports 15.1 MB, but the vectors hold 26.9 MB.
  - Each part's capacity is about 1.08-1.14 M frames, against 0.48-0.83 M frames used.
  - The int16 decision (`f32Bytes` at `:366`) sees 15.1 MB, below 20 MiB, so the key stays float32 while it really
    holds 26.9 MB.
  - Up to three cached sets (`padLru_`, `drone_core.cpp:874`) plus the playing and fading ones carry this overhead.
    The stats under-report it.
- **Fix:** copy each loop into an exact-size vector, or call `shrink_to_fit()`, before `seal`. Capping the part
  length (M3) also removes most of the overhead.

### M3 (major): padParts builds a copy of the whole body for every note; there is no limit on decode size

- **Where:** `native/core/src/drone/drone_pad.cpp:133` (`len = avail`, the whole body divided by the pitch ratio) and
  `:106` (`decodeFile`, which reads the whole file).
- **Why it is waste:** the loop search, the seam and the level match read only `x[0, lmax + xf)`, at most
  (kPadLoopSec + kPadSeamSec) = 21.5 s. Every frame after that is computed and never used.
- **Measured** (`scratch/long.cpp`: 4 notes from 2 files, the same output set of 13.2 MB either way):

  | File length | Peak footprint |
  | ----------- | -------------- |
  | 30 s        | 92 MB          |
  | 180 s       | 512 MB         |

  Peak memory grows with the length of the file. A long My Samples recording, which a user can add, could get a bake
  killed for memory on an iPad. The sampler caps at most to `kMaxSecMax` (60 s) after decoding. The bake has no cap
  at all.
- **Fix:**
  - Cap `len` at `ceil((req.loopSec + req.seamSec) * sr) + 1`. The output is identical, because nothing past
    `lmax + xf` is read.
  - Optionally stop decoding or resampling past `body.start + (len + 1) * r`.
  - Refuse files over a size limit (for example about 60 s at the file's rate, as `kMaxSecMax`) with a clear warning.

### M4 (minor): the seam-level choice is untested, and it ignores correlation

- **Where:** `native/core/src/drone/drone_pad.cpp:311-318`; the test is `test_drone_pad.cpp:377`.
- **Repro:** I disabled the `|seamErrDb|` comparison (`if (false && ...)`) in an exported copy. All drone_pad tests
  still pass.
- **Why the test misses it:** in the vibrato test, the best-correlating candidate is already the exact 2-cycle loop
  (corr 1, seam error 5e-10 dB), so the selection loop never changes the answer. The real-pad measurements, which
  would exercise it, are skipped unless `RIG_DRONEPAD_REAL` is set.
- **Design concern:** the choice takes the smallest |seam error| among all 16 candidates, however far down the
  correlation ranking that candidate is. On material that "repeats only roughly", a candidate with low correlation
  can win on level alone and give a smeared, phasey seam. The correlation-matched gain keeps the level of a seam even
  when its correlation is low.
- **Fix:**
  - Add a fixture where the top-correlated length dips mid-seam and a slightly lower-ranked length does not, and
    check that the lower-ranked one is chosen.
  - Restrict the choice to candidates within a small margin of the best correlation (for example 0.01-0.02), or rank
    by a combined cost.

### M5 (minor): DroneUnit grew from 454 KB to 860 KB, partly for players that never play a set

- **Where:** `native/core/src/drone/drone_unit.h:117`. `more[kMaxPadParts - 1]` is on every `Player`, including the 4
  frozen-loop players.
- **Measured:** `sizeof(BufferSource)` is 13.5 KB. That is 30 extra sources; 12 of them (162 KB) sit on loop players
  that only ever get ordinary buffers.
- **The heap fix is needed:** the heap allocation in `renderDroneLoop` (`drone_freeze.cpp:157`) is required and is
  tested. When I reverted it to a stack `DroneUnit`, `unit.drone_freeze` died with a bus error, the 512 KB worker
  stack.
- **Fix:** keep the extra sources for the 6 pad players only, for example as a separate
  `wa::BufferSource padMore_[kMaxPads][kMaxPadParts - 1]`.

### M6 (minor): instrument strings have no length limit

- **Where:** `native/core/src/drone/drone_core.cpp:364`.
- **What happens:** `type` and `id` of any length are stored and used in three places:
  - the `warnOnce` key and message (`:977`): a multi-megabyte id becomes a multi-megabyte warning event;
  - `stateJson`;
  - `warned_`, which grows by one entry for each distinct unknown id.
- **Not a filesystem risk:** `padInstrument` accepts only `type == "sampler"` and looks the id up in the existing
  registry, so no path comes from the store or bridge.
- **What is handled correctly:** wrong types (`id: 123`, a string `instrument`, `{type}` with no id) clear the
  instrument, as documented.
- **Fix:** treat an id or type longer than a small limit (for example 256 bytes) as "clear", and quote a shortened
  id in the warning.

### M7 (minor): the cache key ignores the sample rate and the file contents

- **Where:** `padBakeKey`, `native/core/src/drone/drone_pad.cpp:74`; the cache insert is in `play()`,
  `drone_core.cpp:870`.
- **What happens:**
  - A bake requested before `rateChanged()` (which clears the cache) can land afterwards. It is then cached under a
    key with no rate, and later key changes reuse the old-rate loop. `BufferSource` resamples it, so the pitch is
    right, at some cost in quality.
  - If a My Samples re-import changes the files under the same id, up to 3 stale bakes are replayed.
- **Fix:** put `req.sampleRate` in the key, or drop results whose rate is no longer the engine's. Clear the
  `pad|` entries when the registry reloads.

### M8 (minor): sample choice differs from the sampler when a sample is missing

- **Where:** `native/core/src/drone/drone_pad.cpp:16-39`.
- **Matches the sampler:** `padNotes` follows the sampler's layer and nearest-sample rules: velocity .8 gives layer
  102, ties go to the lower layer and to the lower sample, and the registry is sorted like the zone table. A temporary
  `<` to `<=` break was caught by the padNotes test.
- **Where it differs:**
  - The sampler's zone table holds only the samples that decoded (`sampler_service.cpp` `makeTable`), so it plays the
    next nearest sample. The bake picks from the registry and fails the whole key, and the drone falls back to the
    synth.
  - The bake uses the raw file: no onset trim, no `maxSec` cap, no mono-loss limit. That is fine for a drone, but the
    header's phrase "as the sampler hears it" overstates it.
- **Fix:** document both differences in the lane doc, or fall back to the next nearest sample that decodes.

### M9 (nit): stale bakes are not cancelled

- **What happens:** a fast C -> G -> D runs three full bakes on the single FIFO drone worker. Only D is used. D waits
  behind the other two, and so do any freeze render or My Pads decode queued after them.
- **Measured:** about 80-120 ms per 3- or 4-note bake on this Mac (Release). It will be several times that on an iPad.
- **Fix:** an atomic generation number checked before the bake starts (and between notes). The control-thread seq
  check stays as it is.

### M10 (nit): documentation is missing

- `drone_pad.h:13` points to `native/docs/lanes/DRONEPAD-LANE.md`, which is not in the commit.
- D62 is not in `DECISIONS.md`.
- `ENGINE_CONTRACT.md:106` (`drone.configure`) and `CONTRACT_CHANGES.md` have no `instrument` entry, and no entry
  for the new `stateJson` field.

These are expected before merge.

### M11 (nit): small edges

- A silent or nearly silent sample reports "the samples are too short to sustain" (`padBody` finds no body).
  Distinguish the two cases.
- Chord-follow is off in pad mode (`notesChanged` requires `effectiveMode_ == "synth"`). That is reasonable, but the
  UI should say so.
- After pad -> synth, the files bus stays open (`fmG_ = 1`) with nothing on it. This is harmless.
- During a bake that follows synth -> pad, a key change leaves the old synth in the old key until the new bake lands.
  This is a short latency, worth knowing about on a slow device.

## Real-time safety: what I checked and found sound

- **Ownership of a bake:** the bake (decode, resample, FFT, seam) runs only on `DroneWorker`, or inline offline. The
  continuation runs on the control thread (`armPoll` / `drain`).
- **Handoff to the audio thread:**
  - The control thread wraps the set in a new `BufRef` and sends it as an owned payload.
  - The audio thread keeps raw `SampleBuffer*` pointers into the parts. The `BufRef`'s `shared_ptr` keeps them alive.
  - `stopPlayer` hands the `BufRef` back through `later()` / Garbage, so the last reference is dropped on the control
    thread.
  - No `shared_ptr` is released on the audio thread.
- **Audio-thread work:** `apply(PadStart)` for a set only calls `setBuffer`, `setLoop` and `start` on fixed members.
  `renderPlayer` uses 1 KB of stack scratch. The 120 s hold test asserts zero audio-thread allocations, and that
  includes the PadStart.
- **Thread-crossing captures:** the worker job's captures (`done`, which holds an `ElP` and std::functions) are
  destroyed on the worker after the job runs. These are atomic refcount drops of objects that `pool_` also owns, the
  same pattern as `renderLoop`. That is safe.
- **Stale results:** the `seq` check and `alive` checks drop stale results, including those for a core rebuilt in
  `buildUnit`. My harness confirms off, instrument-cleared and key races.
- **Freeze:** `freezable()` requires `effectiveMode_ == "synth"`, so freeze is suppressed in pad mode. While a bake is
  pending, the frozen loop keeps playing and is faded by `padTo`'s onStarted.
  - Frozen loops are not on the send bus, so there is no double reverb when the send gate reopens.
  - Back to synth: the drone plays live, then `freezeTick` freezes it again with the kept loop. The test checks
    `renders() == 1`.
  - A failed pad also goes back to the synth, and the same poll freezes it again.
- **Memory bounds:** the cache is bounded at 3 entries plus the playing and fading elements; the pool is at most 6.
  Over 40 key changes, the harness ended with one pad and a pool of 4. There is no leak: ASan is clean (see below).

## Checks run

- **Fixtures:** I built `rig_render` from `git archive d6ffb33e` and from the lane tree (Apple clang Release, -j3) and
  rendered `native/golden/manifest.json` with both. All 118 renders are `cmp`-identical. Golden inputs are not changed
  by the diff.
- **Apple clang Release** (lane): built with 0 warnings. `ctest -j2`: 126/126 pass (`golden.*` skipped, renders not
  in git).
- **Apple clang ASan+UBSan** (RelWithDebInfo, `RIG_SANITIZE=address;undefined`, built from `git archive 70bb6f0b`):
  built with 0 warnings. `ctest -j2`, run alone (no other build or browser job, 77 % memory free): 126/126 pass
  (`golden.*` skipped), with 0 `runtime error` / AddressSanitizer / LeakSanitizer lines in `LastTest.log`.
- **llvm@20.1.8** `clang++ -Werror -Wall -Wextra -Wpedantic -fsyntax-only`, MacOSX26.5.sdk, on the 6 changed or
  added sources (drone_pad, drone_core, drone_unit, drone_service, drone_freeze, test_drone_pad): clean. This is a
  syntax-only check, not a full build and ctest.
- **Break tests** (each in an exported copy, never in the worktree):

  | Change | Result |
  | ------ | ------ |
  | Tie rule `<` to `<=` | caught by padNotes |
  | Seam-level choice disabled | not caught (M4) |
  | Pending release in padTo removed | not caught by the suite; caught by `scratch/race.cpp` (M1) |
  | `renderDroneLoop`'s DroneUnit back on the stack | caught (unit.drone_freeze bus error) |

- **Scratch probes:** `race.cpp` (deferred bakes), `cap.cpp` (capacity and the int16 rule), `long.cpp` (peak memory
  against file length) and `sz.cpp` (`sizeof DroneUnit`, base and lane).

## Not verified

- **Real converted pads:** I did not run the real-pad measurements or the auditions (`RIG_DRONEPAD_REAL`). They use
  personal Sunday Keys audio, so I did not run or judge the seam quality on real material. The level-match constant
  (`kPadTargetRms`) is taken from the author's measurements.
- **Full llvm@20 build and ctest:** I ran syntax-only checks on the changed files.
- **Real-time engine:** I did not run it on a device, and I did not time a bake on an iPad. The real `DroneWorker`
  path is exercised only through my harness's FIFO model and the existing freeze tests.
- **Host decoder:** corrupt or truncated m4a/caf files through the host decoder (Apple's AudioToolbox) were not
  fuzzed. WAV/FLAC decoding goes through the existing `decodeFile`, which the sampler already uses.
- **Worktree note:** during the review, the author's uncommitted edits appeared in `test_drone_pad.cpp` in the
  worktree (an audition test case). My Release build and fixture renders used the worktree. The fixtures do not
  include that test file. The ASan gate and the break tests used `git archive 70bb6f0b`.
