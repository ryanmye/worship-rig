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
