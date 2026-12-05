# DRONEPAD skeptic review (origin/v2-native 334910ce..f4ddc575)

Reviewer: a separate skeptic reviewer who did not write this code. Scope: the 5 commits 1d5dacdf, 81a95903, 82a2a529,
382f9af0 and f4ddc575 (29 files): core, store, controller, both Edit layouts, tests and docs. Scratch work (builds,
logs, probes) is under `tier2/rigbuild/dronepad-skeptic/`, outside the repo. No personal audio was read or played.

## Verdict: MERGE AFTER FIXES

The core is sound. I found no real-time, lifetime or stale-bake bug. Every fix from the midway review closes its
finding, and each fix's test fails when I take the fix out (spot-checked below). The gates I re-ran match the
reported figures. Three things should be fixed before merge: S1 and S2 in the v6 Edit, and S3 for the public repo. All
three are small.

## Findings

### S1 (major): Esc does not close the drone's pad chooser

- **Where:** `app/js/views/v6/edit/drone.js:158-191` (`choosePad`). The drone pane never registers `ctx.onEscape`.
  The instrument pane does (`instrument.js:1282-1295`: the first Esc empties the search box, the next one closes).
  `chooser.js` has no Esc handling of its own; it relies on its caller.
- **Repro (Chromium, scratch Playwright probe `scripts/esc.mjs`, web build with `?ui6=1`):**
  1. Edit › Drone › My Pads › **Pad instrument**: the chooser opens with the focus inside it.
  2. Press Esc twice: the chooser is still open after both, and the choice above it reads "Pad instrument".
  3. Nothing was written, but the only ways out are Cancel, Use or a click on the backdrop.
- **Why it matters:** Ryan's PREVIEW ruling ("Esc or a click outside acts as Cancel") holds for the instrument
  chooser, which shares this UI, but not for this one. The UI test (`dronepad.tests.mjs`) closes the chooser with
  Cancel only. A click outside the backdrop (top bar, sidebar) does not cancel either, because `outside` is wired only
  when `o.preview` is set (`chooser.js:651`).
- **Fix:** in `mountDrone`, register `ctx.onEscape(() => chooser?.clearSearch() || (chooser ? chooser.close('escape'),
  true : false))` (as `instrument.js` does) and drop it in `pane.offs`.
- **Test:** in `dronepad.tests.mjs`, open the chooser, type in the search box, press Esc (search cleared, still
  open), press Esc again (closed, nothing written, the choice back to Synth, focus back on the opener).

### S2 (major): the pads-only chooser offers built-in pads that the native drone cannot play yet

- **Where:** `app/js/views/v6/edit/drone.js:48-58` (`isDronePad` accepts `type === 'synth'`), with
  `native/core/src/drone/drone_service.cpp` `padInstrument` (samplers only) and `drone_core.cpp:980-984`.
- **What happens:** in the web build the probe lists exactly six tiles, all synth: warm-pad, glass-pad, strings,
  supersaw-pad, juno-pad, shimmer-pad. In the Mac app they are the first pads offered, and every one of them falls
  back:
  - Edit says "Pad: Warm Pad", and the source choice reads "Pad instrument";
  - the synth drone plays on;
  - the toast reads "The drone's pad instrument (warm-pad) is not available; using the synth drone." It shows the raw
    id, and "not available" is wrong for a built-in sound that is there.

  The lane doc and MAC_CHECK 38 say this is expected until coordinator ruling 1 lands. The UI does not say so, though,
  and the UI test even prefers `synth:warm-pad` (`dronepad.tests.mjs`). The first thing a user tries is likely to be
  one of these pads.
- **Fix:** do one of these until the synth-pad bake lands:
  - `isDronePad` accepts `sampler` only;
  - or the synth pads show disabled with "coming soon".

  In both cases, give the synth-type fallback its own warning ("Built-in pads cannot be the drone yet; using the synth
  drone.") with the instrument's name, not its id.
- **Test:** the UI test asserts that no `synth:` tile is offered (or that they are disabled). The core fallback case
  asserts the new wording for `{type:'synth'}`.

### S3 (major, public repo): personal sample names in committed files

The repo is public, and RELEASE-LEGAL.md treats Sunday Keys as personal content. The brand name appeared before this
range. The individual converted pad names are new in it:

- `native/core/tests/test_drone_pad.cpp:1203-1205`: the audition case list (six `sk-…-pad` ids);
- `test/phase1/shell/dronepad.test.mjs:14`: `PAD` is a real converted pad's id;
- `native/docs/lanes/DRONEPAD-LANE.md:126-152`: the pad names in the AAC timings, the M4 note and the audition list;
- `native/docs/MAC_CHECK.md:1211`: "for example" a named Sunday Keys pad.

**Fix:**

- Use generic ids in the tests (`user:test-pad`). Read the audition list from the env-gated directory (for example a
  list file next to `RIG_DRONEPAD_AUDITION`), not from the source.
- In the docs, say "pad A..K" or "11 converted pads".

The commits are already on origin. Whether to rewrite history is the coordinator's call.

### S4 (minor): the pad row and the browser note show while My Pads or Off is chosen

- **Where:** `app/js/views/v6/edit/drone.js:236-240` (`padRow.hidden = !inst`; the note's visibility ignores the
  mode as well).
- **Repro (probe):** with an instrument kept and the mode set to `files`, the choice reads "My Pads". Below it the
  panel says "Pad: Warm Pad [Change pad…]" and "In this browser the drone plays the built-in synth drone…". The same
  happens with the drone off.
- **Fix:** show both only when `droneSound(view mode, instrument) === 'pad'`. If you want to keep the hint, add "kept
  for Synth" to the row.
- **Test:** extend `dronepad.tests.mjs`: set the mode to `files`, then check that the pad row and the note are hidden.

### S5 (minor, from reading the code only): the full remote says the pad plays only "in the Worship Rig app"

- **Where:** `app/js/views/v6/edit/drone.js:238` (`nativeEngine(ctx.engine)`).
- **What happens:** the full remote mounts the same v6 Edit with `createRemoteEngine()`, a stub with no
  `_req`/`_link` (`app/remote/full/views.js`). Only the native Mac app serves the full remote, and that app plays the
  pad. The remote still shows the browser note. I did not run this in a browser.
- **Fix:** have the remote's engine stub (or its ctx) report that its host plays pad drones, and check that flag
  before the duck typing.
- **Test:** the remote-full suite, with a song that has `drone.instrument`, checks that the note is hidden. The spy
  pass would also see the new member reads.

### S6 (minor): a pad change is not counted as a change

- **Where:** `app/js/shared/song-diff.js:22-41` (`DIFF_WATCH` has `drone.mode` but not `drone.instrument`).
- **Check (node):** `changedPaths()` is `[]` for a song whose only change is a new drone instrument. Synth → My
  Pads gives `['drone.mode']`.
- **What it affects:** Perform's Revert count ("levels only" instead of "1 changed") and the v6 Perform changed
  marks. Revert itself still restores the whole `drone` object. The v6 Edit Drone dot works (`DOT_RELS.pads`).
- **Fix:** add `'drone.instrument'` to `DIFF_WATCH`. Check whether the remote's `changedCount` should follow.
- **Test:** a song-diff unit case.

### S7 (minor, a test gap): two pieces of the core's stale and freeze logic have no test

Each mutation below was made in an exported copy, then the `drone_pad` suite was run:

| Mutation | drone_pad (20 cases) |
| -------- | -------------------- |
| `drone_core.cpp:1120`: the thaw guard `&& effectiveMode_ != "pad"` removed | 20/20 pass |
| `drone_core.cpp:820`: `releaseEl`'s `padGen_` bump removed | 20/20 pass |

- **The thaw guard** matters only while a bake is in flight and the drone is frozen. No test has that state:
  - offline bakes are inline;
  - `DeferredHost::offline()` is true, so freeze never runs there.

  Without the guard, a realtime synth → pad switch from a frozen drone would thaw into a live synth layer in the old
  key, for the length of the bake. This is a guess at the audible effect; I did not run it.
- **The gen bump** only stops a bake early after drone off, an instrument clear or a park. Without it the bake runs to
  the end and is then dropped by `seq`. That costs time on the worker but is not audible.
- **Test:** a `Deferred` variant with freeze running (`offline()` false, with a poll), and also a held bake: a frozen
  synth switched to a pad, the freeze poll stepped for 1 s, then check `layerCount() == 0`. Also count
  `superseded` after off or clear in the M9 case.

### S8 (minor, docs and memory): the memory bound is looser than the lane doc says

- **Where:** `native/core/src/drone/drone_pad.cpp:112-147`; lane doc lines 135-138 ("bounded by the decoded file
  plus 60 s at the engine rate").
- **The file-size limit does not bound decoding:**
  - the 64 MiB limit is on the file's bytes, and `decodeFile` decodes the whole file before the 60 s truncation
    (`:125-133`);
  - a compressed file under 64 MiB can be about an hour long (AAC at 128 kbit/s). Decoded in full, that is over
    1 GB of float. This is arithmetic, not a measurement.
  - The sampler decodes whole files too, so this exposure is not new. The doc reads as if M3 closed it.
- **All of a bake's files are held at once:** `srcs` keeps every distinct file of the key, each up to 60 s stereo at
  the engine rate (about 23 MB at 48 kHz), until the last part is rendered. A 4-note key drawn from 4 files peaks at
  about 92 MB of sources, plus about 33 MB of parts, plus one decoded file. That is an estimate from the code; I did not
  measure the peak.
- **Fix:**
  - free each source after its last use, or render each part as soon as its file is loaded;
  - cap decoding by duration where the decoder allows it;
  - say "per distinct file" in the doc.

### S9 (nit, MAC_CHECK 38)

- "a 9th joins with a short crossfade": the crossfade runs over `drone.fade`, 4 s by default, the same as a key
  change (`drone_core.cpp` setParam → `start(*key_, p_.fade, …)`).
- "with a warning in the log": the user sees a toast with the raw id (see S2), not a log entry.
- The rest of item 38 is doable as written. The steps are in the order the UI offers them, and Low-resource mode and
  the old-layout step say what to expect.

## What I checked and found sound

- **Real-time safety:**
  - Bakes run only on the drone worker, or inline offline.
  - The set reaches the audio thread in a `BufRef`, and `stopPlayer` hands it back through Garbage.
  - A probe build counted both allocations **and frees** inside render scope (the alloc trap counts only allocations
    today). Over C → G → D, a brightness crossing, clearing the instrument and drone off, it counted 0 allocations and
    0 frees.
  - `renderPlayer`'s extra parts use 1 KB of stack.
- **Stale bakes:**
  - `seq`, `alive` and `padGen_` drop a late result after a key change, drone off, an instrument clear or a rate change
    (the rate is in the cache key).
  - A stale old-rate bake can still sit in `padCache_` until it is evicted (3 entries). That is memory only.
- **Rapid changes** (my probe on `Deferred`, `drone.fade` 6 s, 10 key changes every 0.13 / 0.3 / 0.6 / 1.0 s, each
  bake landing):
  - pool at most 6;
  - 0 hard cuts and 0 clicks;
  - one pad left at the end.
  - The level dips 3-9 dB below steady during the run. The synth drone under the same sequence dips 6-12 dB, so this
    is the existing glide design, not a pad regression.
- **The M1 test (`DeferredHost`):** it honestly tests the control thread's ordering:
  - bakes really are in flight;
  - `keepGen=false` takes away the worker's own stale check.

  It does not model the steal delay or the 20 ms poll, and freeze never runs in it (S7).
- **Store:**
  - `normalizeDrone` keeps unknown fields, and migrate is idempotent (the test covers both).
  - An app from before this change keeps `instrument` because it spreads the drone object. Its controller sends it to
    a core that ignores it.
  - The frozen web engine ignores the key (`dronePadFallback`).
  - A future instrument type would be dropped by this version's `normalizeDrone`. That is acceptable; it is noted for
    D62.
- **PREVIEW:** the drone passes no `preview`, so a tile click only selects (`chooser.js:349`). The keyboard path
  (↓, Enter, Enter) picks and closes.
- **Chord follow** is disabled in pad mode in both layouts.

## Mutation spot-checks (exported copy, `drone_pad` suite)

| Mutation | Result |
| -------- | ------ |
| M1: `padTo` no longer releases pending loops | caught (2 cases fail) |
| M2: `v.resize(L)` in place of the exact copy | caught |
| M3: parts not capped at `padPartFrames` | caught |
| M4: no correlation margin in `padPickLoop` | caught (2) |
| M6: no length limit in `configure` | caught |
| M7: rate left out of `padBakeKey` | caught (2) |
| M9: `padStale` always false | caught |
| The files bus closing under a pad gliding out | caught |
| A brightness crossing in `configure` not restarting the pad | caught |
| The thaw guard removed; `releaseEl`'s gen bump removed | **not caught** (S7) |

## Gates I re-ran (f4ddc575, Apple clang)

- **Release:** `-j3` build with 0 warnings. `ctest -j2`: 126/126 pass (`golden.*` skipped: the renders are not in
  git). `rig_tests -ts=drone_pad`: 20/20, 80657 assertions.
- **ASan+UBSan:** RelWithDebInfo, `RIG_SANITIZE=address;undefined`, built from `git archive f4ddc575` with 0
  warnings. `ctest -j2` was run alone, after the author's own ASan run had finished, with 78 % of memory free:
  126/126 pass, with 0 `runtime error`, AddressSanitizer or LeakSanitizer lines in `LastTest.log`.
- **Fixtures:** `rig_render` built from `git archive 334910ce` and from f4ddc575. `native/golden/manifest.json` is
  identical in both. All 118 renders are `cmp`-identical.
- **JS:**
  - `node --test test/phase1/shell/preview.test.mjs`: 23/23;
  - `test/phase1/shell/dronepad.test.mjs`: 5/5;
  - `node test/phase1/shell/run.mjs --only unit`: 547/547;
  - `node test/phase2/ui-v6-edit/run.mjs`: 62/62;
  - `node test/phase2/edit-v2/run.mjs --only drone`: 8/8.

## Not verified

- **Real pads:** converted pads, AAC through AudioToolbox, the seams by ear and the level match on real material.
  These use personal audio; I did not run the env-gated cases.
- **Real time:** an iPad, or a live audio device with the real `DroneWorker` timing. My probes ran offline or on
  `Deferred`.
- **S5:** found by reading the code only; not run on the full remote.
- **S7:** the audible effect of the missing thaw guard is a guess.
- **S8:** the peak memory figures are estimates from the code.
- **llvm@20 `-Werror`:** not run (the author reports it clean).
- **The pre-v6 Edit:** checked through its edit-v2 test and by reading the code only; not by hand.

## Round 2 (334910ce..e80328a8, the squashed lane)

Scope: `git diff f4ddc575 e80328a8` (18 files, +1012/−80) and the squash itself. The lane is now 3 commits on
334910ce: bfc7642c (core), 42baa15b (JS) and e80328a8 (docs; Round 1 above is byte-identical to what I wrote).
Scratch work is outside the repo, as in Round 1. Spot-check mutations ran in an exported copy.

### Verdict: MERGE

Every Round 1 finding is fixed, and each fix has a test that fails when the fix is removed. Ruling 1 bakes on the
worker, never in the audio callback. It is deterministic, matched in level, and leaves the fixtures unchanged. I
found no use-after-free in the S8 change, and no path in S7 that drops a current bake. The findings below are
minor or nits, and none blocks the merge.

### Findings

#### R2-1 (minor, test strength): the six-pad click check cannot see a seam click on Strings or Supersaw

`test_drone_pad.cpp:1223` checks `loopRate <= rawRate + 1`. The raw rate is the synth's own note's click hits per
second. In my Release run it was 102/s for Strings and 28.9/s for Supersaw, against 16.4/s and 9.8/s held. So a
seam could add dozens of click hits per second on those two pads and still pass. The seam-step check (seam step at
most +0.5 dB above body step) is the real guard here. My probe below shows the wraps are continuous today.

Failure scenario: a later change to `makeSeamlessLoop` or `padChooseLoop` puts an audible tick at each wrap on
Strings. The seam step would still need to stay within +0.5 dB of the body step, but the click metric would not
help. Suggested: count click hits within ±20 ms of a wrap against the same number of windows away from wraps,
which is what my probe did.

#### R2-2 (minor, a guess, not measured): synth-pad bake latency on an iPad

A synth-pad key bake renders 3–4 notes of 26 s each. This took 204–385 ms on this Mac (Release; 264 ms for Warm, 3
notes, key D; 268–385 ms for 4-note keys). While a bake runs, the old key keeps sounding. That is the designed
behaviour, and file pads do the same. My guess is that an iPad takes several times longer, about 1–2 s. Not
measured.

Failure scenario: a leader changes key mid-song on an iPad with a synth pad. The pad stays in the old key for a
second or two before it glides. The cache of 3 keys hides this for a key used before. Suggested: add an iPad
timing line to MAC_CHECK 38, or a note in the lane doc that the number is Mac-only.

#### R2-3 (nit): `drone.configure` accepts any visible synth, not only the six pads

`drone_service.cpp:430-437` accepts any synth.js patch that is not hidden, and any synth-extra patch. The UI offers
only pads, but a hand-edited or imported song can name a plucked or decaying patch. I traced this in the code: the
bake fails the loop search ("too short") and the drone warns and plays the synth drone. That is safe.

Failure scenario: a song file names a decaying synth patch. The user hears the synth drone and sees a toast. There
is no crash and no silence. Noted only so the contract text ("a visible synth.js patch") is read as intended.

#### R2-4 (nit, docs): CONTRACT_CHANGES names pre-squash commits

CONTRACT_CHANGES.md cites `382f9af0's tree` (line 15968) and `b5632045's tree` (line 16016). Neither commit is on
any branch, and neither will reach origin. The first 8 lines of Round 1 above also name the old SHAs, which is
expected for a review of them.

Failure scenario: a later reader runs `git show b5632045` on a fresh clone and gets "bad object". Suggested: say
"the pre-squash tree (code identical to 42baa15b for this section)", or cite bfc7642c and 42baa15b.

### Ruling 1: the built-in synth pads (checked)

- **Where it runs:** `padRenderSynthNote` is called from `padParts`, inside `bakePad` on the `DroneWorker`. It never
  runs on the audio thread. `rt::RenderScope` is thread_local, so it marks only the worker's render calls, and the
  test checks that the scope makes no allocation. Garbage from the render is freed after each quantum, outside the
  scope.
- **Shared state:** `WaveBank::get` and `XWaveBank::get` take their mutex for lookup and insert, and build outside
  it. The worker asks for the engine's own rate, so it normally hits the cache.
- **Level match:** held 60 s in key D, the level against the synth drone was Warm +0.80, Glass −0.29, Strings +0.83,
  Supersaw +0.11, Juno +0.61 and Shimmer +0.75 dB (within the test's ±1.5 dB). Early and late in the hold differ by
  0.2 dB or less.
- **Determinism:** the seed is `h_.seed()` and the rng stream is `inst|0|synth|<id>|<note>`. In my probe two bakes
  of the same key were bit-identical for every pad.
- **Seams (my probe, 4-note keys, brightness 0.8):** the wrap step divided by the body's 99.9th-percentile step was
  0.30–0.73, so every wrap is continuous. Strings had 7 and Supersaw 4 click hits within 20 ms of a wrap. The other
  pads had none. The synth's own notes trip the detector at the same rate (R2-1). One baked key took 17.6–22.6 MiB as
  float. The engine converts to int16 above 20 MiB; the probe did not.
- **Fixtures:** `native/golden/manifest.json` is identical. All 118 renders are `cmp`-identical to my 334910ce build.
- **Patch params:** the slot carries no params, so each pad plays at its patch defaults. The drone's brightness and
  movement do not change a pad's tone. The lane doc says so. Edits a user made to that patch in a song slot are not
  carried over either. I read this as intended.

### Round 1 findings (each re-checked)

- **S1, fixed:**
  - `choosePad` registers `ctx.onEscape` and removes it in `onClose`. The first Esc clears the search, the next
    cancels.
  - `outsideCancels` adds the same capture-phase `pointerdown` listener that PREVIEW's choosers use, and only while
    the chooser is open. `OUTSIDE_KEEPS` still spares the bottom bar, notes and toasts. A click on another popover's
    trigger cancels the chooser first and then reaches its target, as with PREVIEW. I checked that last point by
    reading the code only.
  - My browser probe: Esc closes the chooser and the choice returns to Synth, with no console errors.
- **S2, fixed:** the toast is built from `instrumentName` and never shows the raw id. The wording matches the
  contract text. The fallbacks case covers drone-osc and an unknown id.
- **S3, fixed:** see "Names and the squash" below.
- **S4, fixed:** `paint` reads `drone.instrument` only when `shown(s) === 'pad'`. My probe found the row hidden for
  My Pads and for Off.
- **S5, fixed:** `browserEngine` excludes the native bridge and `remote: true`. The full remote's stub sets
  `remote: true` (`remote-engine.js:30`). Not run on a remote page.
- **S6, fixed:** `drone.instrument` is in `DIFF_WATCH`, and `SAME` treats absent as null. The song-diff test
  covers both.
- **S7, fixed:**
  - The `live` DeferredHost case and the off/clear "superseded" case both exist.
  - Can a current bake be dropped? The generation is bumped only when a pending pad element is released. `padTo`
    releases those before it reads its own `genAt`, so a bake started by the current `padTo` is never stale.
  - Both mutations (thaw guard, `releaseEl` bump) are now caught.
- **S8, fixed:**
  - `padParts` frees a source only when `laterUse(i, key)` is false. That means no later note uses it as its path
    or as an alternative.
  - The reference `s` is not used after the erase, so there is no use-after-free when two notes share a file. The
    shared-source test covers this, and ASan is clean.
  - Decoding is still uncapped, and the docs say so.
- **S9, fixed:** MAC_CHECK 38 now says "crossfades over `drone.fade`" and has the Esc and click-outside step.

### Names and the squash

- The coordinator's name grep over `git log -p 334910ce..e80328a8` gives 0. A broader grep finds only the
  generic `user:sk-pad` in a UI suite.
- The tests use `user:test-pad`. The audition list is read from `<RIG_DRONEPAD_REAL>/audition.txt`, outside the
  repo.
- `origin/v2-native` is still 334910ce. The GitHub API answers 422 ("No commit found") for all five old lane SHAs,
  so none of them was ever pushed. They remain in local objects (no branch holds them) until gc.
- Squash: every line that `git diff f4ddc575 e80328a8` removes is part of an intended change (the S1–S9 fixes, the
  doc rewording, the test-name changes). Nothing from f4ddc575 was dropped by mistake.

### Mutation spot-checks (exported copy of e80328a8)

| Mutation | Result |
|---|---|
| S7: the thaw guard removed | caught |
| S7: `releaseEl`'s generation bump removed | caught |
| S8: sources never freed | caught (`peakSrcSamples`) |
| S8: a source freed right after its first note | caught |
| Ruling 1: the service refuses synth | caught |

I did not re-run the author's other 8 mutations.

### Gates I re-ran (e80328a8, Apple clang)

- **Release:** 0 warnings. `ctest -j2`: 126/126. `rig_tests -ts=drone_pad`: 25/25, 237,981 assertions.
- **ASan+UBSan:** RelWithDebInfo, `RIG_SANITIZE=address;undefined`, built from `git archive e80328a8` with 0
  warnings. `ctest -j2` was run alone (a ps check before it found no other build or test job; 79 % of memory
  free): 126/126 pass, with 0 `runtime error`, AddressSanitizer or LeakSanitizer lines in `LastTest.log`.
- **Fixtures:** 118/118 `cmp`-identical to 334910ce, and the manifest is identical.
- **JS:**
  - song-diff 12/12;
  - dronepad and preview 29/29;
  - shell unit 548/548;
  - ui-v6-edit 63/63 (ports 8437 and 8438 free before the run);
  - edit-v2 drone 8/8;
  - `test/unit`: 1285 pass and 2 fail. Both failures are environment issues outside the lane: no ffmpeg for the
    EXS convert-vectors test, and the EXS core-parity importer.

### Not verified (Round 2)

- **iPad:** bake timing and the glide on an iPad (R2-2 is a guess).
- **Real pads:** the converted pads, and the author's claim that all 134 real bakes hash identical before and
  after S8. These use personal audio, and I did not run the env-gated cases.
- **llvm@20 `-Werror`:** not run.
- **By hand:** the seams and the synth pads' level by ear, and `outsideCancels` against every other popover. The
  popover point is from reading the code.
- **S5 on a real remote page:** not run.
