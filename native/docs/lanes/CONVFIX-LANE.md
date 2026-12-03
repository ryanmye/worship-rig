# Lane CONVFIX (2026-12-02): My Samples bugs before the Sunday Keys conversion

Ryan: "fix the bugs before we start conversion". ~900 converted instruments go into
`~/Music/Worship Rig/Samples/sk-*/manifest.json` (AAC .m4a 48 kHz, `maxSec` 20 one-shots / 30 pre-extended loops,
`license: personal-use`). Branch `lane-convfix` from `origin/v2-native` d3064b82. Not pushed.
Interface notes: CONTRACT_CHANGES.md `## CONVFIX`.

## Bugs found and fixed

1. **Pack validator flags `maxSec`** (BACKLOG "Pack validator `maxSec`"): `tools/exs/validate-pack.mjs`
   `checkManifest` accepts only the keys `bundledKeys()` reads from `app/samples/manifest.json` plus
   `OPTIONAL = ['group','widthDefault','maxMonoLossDb']`. The bundled manifest has no `maxSec` and no `undampedFrom`
   (checked: its keys are id name category ext layers release gainTrim widthDefault maxMonoLossDb license source
   attribution group), so every converted pack got `key "maxSec" is not in app/samples/manifest.json's schema`.
   Fix: both optional, range-checked (`maxSec` 1..60 or null/false, as sampler.js `MAX_SEC_RANGE`; `undampedFrom`
   integer 0..128 or null/false). Test `test/unit/exs/validate-pack.test.mjs`: 2 of 3 fail before (the third, bad
   values still flagged, passes before and after). The two trial manifests (read-only) give `[]` now.
2. **500-pack cap, silent** (`server.js:76` `USER_PACKS_MAX = 500`, `:361` and `:461` `break`; rig_hostkit
   `patches.h:19` `kUserPacksMax = 500`, `samples.cpp:276`, `patches.cpp:56`). Both My Samples scans stopped at the
   500th folder by name without an error: with 900 `sk-*` packs ~400 instruments never reach the picker (native app
   and Electron alike), and `listPackDirs` (song packs) stops too, so a song pack sorted after the `sk-` folders is
   lost. Fix: 2000, and past it one error line per scan, same text in server.js and hostkit (`packsCapError`).
   Tests: `test/unit/server/packs-cap.test.mjs` (2/2 fail before: `500 !== 900`), ctest
   `hostkit-core` "CONVFIX: 900 converted packs…" (fails before: `500 == 900`, `sk-0499 == sk-0899`, no error line).
   Parity corpora (`samples-corpus.mjs`, `corpus.mjs`) follow the exported `USER_PACKS_MAX`.
   **Merge note:** this touches the server.js scan code (`scanUserSamples`, `listPackDirs`, the constants and
   `module.exports`) and hostkit `samples.cpp` / `patches.{h,cpp}`. MENU900 (`../wt-menu900`) had no change there when
   I looked.

## Checked, no bug (question 2 and 3 of the brief)

- **Native `maxSec`**: `native/core/src/samples/manifest.cpp:298-318` reads it for user packs exactly like sampler.js
  (`secondary` packs get no default; clamp [1, 60]; null/false = legacy); `sampler_service.cpp:179/188` builds with
  `decodeOpts.maxSec` (the long key); `process_sample.cpp:68` caps at it with the 1 s fade only when the file is
  longer. New ctest `hostkit-core` "CONVFIX: a user: sampler holds to its manifest maxSec": a generated 40 s C4 WAV per
  instrument, scanned by hostkit, played by the core, note held from 0.05 s, sends off:
  | manifest | level at 2 s | 1.5 s before the end | 0.5 s after |
  |---|---|---|---|
  | `maxSec` 20 | −20.13 dB | −20.14 dB (18.4 s) | −inf (20.5 s) |
  | `maxSec` 30 | −20.13 | −20.13 (28.4 s) | −inf (30.5 s) |
  | none (C4: legacy 16 s) | −20.13 | −20.14 (14.4 s) | −inf (16.5 s) |
  | `maxSec` 60 (40 s file) | −20.13 | −20.13 at 38 s (whole file) | |
  It passes before and after (a verification, not a fix). Note: one file per instrument on purpose. A legacy-cap
  request for a file whose long variant is decoded takes that long buffer (BufferCache `adoptLong`, as the web
  cache does), so the same file under maxSec 30 and under no maxSec plays 30 s for both once the long one is in.
- **AAC .m4a in the native app**: `decode.cpp` sends .m4a straight to `rig_host.decode_file`
  (`rig_apple_decode_file`, ExtAudioFile). A scratch harness (not committed) decoded the trial packs read-only:
  `sk-church-grand/v0-59/A0.m4a` 960000 frames, `v90-127/Bb7.m4a` 137301, `sk-juno-saw-pad/v0-127/C4.m4a` 1440000,
  all exactly afinfo's "valid frames" (priming and remainder dropped), 48000 Hz, 2 ch, signal from frame 0–2. The
  whole church grand (66 files, 1008 s) decodes in 0.42 s on 2 threads. The pad's last 0.1 s peaks at 0.0018 (the
  converter rendered a fade into the 30 s loop, so the uncapped end does not click).
- **48 kHz**: the engine rate on the Mac; another rate goes through the core's resampler as for any file.
- **Note names / layers / key ranges**: flats (`Ab1`, `Gb2`, `Bb7`) pass server.js S5 `SAFE_NOTE_RE`, hostkit's port
  and the core's `parseNoteName`; 3 velocity layers [0-59][60-89][90-127] take the layer path (−10 dB span); a note
  outside the sampled range repitches the nearest sample (no range limit), as in sampler.js.
- **category / gainTrim / license**: for user packs `category` only names a group when the entry has none and no
  default group applies; My Samples always passes `group: 'My Samples'`, so it is cosmetic. `gainTrim` 0 passes
  (clamped ±30). `personal-use` is not checked anywhere on the play path.
- **Live rescan**: Settings › Rescan → `rig.rescanUserSamples` (RigSamples.swift: hostkit scan, write, `rig_set_paths`)
  → `controller.rescanUserSamples` → `engine.reloadManifests()` (`get instruments {reload}`). Covered by the existing
  ctest round trip (a pack added after launch plays). No size cap on the merged manifest or the reply.
- **Errors for a bad pack**: scan errors go to the rescan answer and a `warn` toast ("My Samples: n problems (first
  one, …)"). The launch scan's errors are only `NSLog`ged (RigSamples.apply), as 1.x never showed them either: a bad
  pack is simply missing until Rescan shows why. Not changed (UI, not a play bug); worth a line in the conversion
  notes.

## Found, not fixed (needs a decision)

- **Song switch to a `maxSec` instrument decodes from scratch in the native core.** sampler.js `_load`
  (sampler.js:793-830, CONTRACT_CHANGES "sustain") starts a sample on its legacy-cap copy (the neighbour preload) and
  upgrades to the long variant in the background. The native `SamplerService::build` (sampler_service.cpp:170-200) has
  no such fallback: it requests the long key, while the neighbour preload pinned the legacy keys
  (cache_service.cpp:218: only the playing song is keyed long). Since a `prepare` is answered once its samples have
  settled (Lane F1), the switch waits for the long decodes. Measured parts: decode of church grand 0.42 s on 2
  threads, plus processSample. So an `sk-` song (every converted instrument has maxSec) switches ~0.5–1 s later than
  a warm one. Already true for the factory pianos (category piano → 30 s). Porting the upgrade needs the voices to
  keep a legacy buffer alive after a table swap (sampler.cpp `deferGarbage(zones_)` assumes the new table holds the
  same buffers), so it is a core change for its own lane. Not verified by a test here.
- **Memory budget at maxSec 20/30.** Decoded f32 sizes from the trial packs' frame counts: church grand 1008 s =
  369 MB, Juno saw pad 510 s = 186 MB. The desktop cache is 700 MB soft / 1050 MB hard (cache_service.cpp:69-74, f32).
  One song with both is 555 MB; a switch between two such songs protects both (≈1.1 GB) and passes the hard cap:
  "sample cache full", later samples refused (silent notes) until memory frees (30 s retry). Options for Ryan: int16
  storage on the desktop (halves it), a larger desktop cap (the mini has 16 GB), or mono/shorter conversions for
  multi-layer pianos. Not changed: a budget decision (ARCHITECTURE §7 D3), and the conversion settings are his.
- **No ffmpeg/ffprobe on the mini**: `import-garageband --validate` (validatePack) needs them on PATH
  (`brew install ffmpeg`). The manifest check alone (`checkManifest`) runs without.

## Gates

- Disk 55 GB free before the builds (53 GB after). Builds -j6, trees in the session scratchpad (deleted after).
- Fixtures: `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` empty; no fixture file is
  touched by the diff.
- Apple clang Release (`-Werror` is the project default): build OK; ctest 124/124 pass (golden.* 13 skipped:
  GOLDEN-MISSING renders, not in git, same on the base). Includes `unit.hostkit-core`, `unit.hostkit-samples-parity`
  and `unit.hostkit-parity` (server.js vs hostkit byte for byte, caps / edge trees at the new cap).
- llvm@20 20.1.8 clang++ `-Werror`, sysroot MacOSX26.5.sdk: build OK, 0 warnings; `rig_hostkit_tests` all pass.
- Apple clang ASan+UBSan (RelWithDebInfo, `RIG_SANITIZE=address;undefined`): build OK; ctest 124/124 pass (golden.*
  skipped as above), no `runtime error` / AddressSanitizer report in the log (250 s).
- Node: `node --test 'test/unit/**/*.test.mjs'` 1169 pass, 3 fail, none related: two need ffmpeg (absent) and a
  CPU-count string (×8 vs ×2), and `importer-host.test.mjs` "progress snapshots" is a timing flake (passes alone,
  fails one run in two under load; importer-host.js untouched). `test/phase1/shell/shell3.test.mjs` 20/20.
- UI suites: not run (no UI file changed; ports 8437/8438 were free).

## Review (convfix-skeptic: MERGE)
No S findings. Note N1: the converter now writes category packs (`sunday-keys-<category>/<slug>/`), so ~900
instruments are a handful of packs; the 2000 cap fix still holds for one-pack-per-instrument libraries. N4: the second
packs-cap test failed before because `USER_PACKS_MAX` wasn't exported, not with "500 !== 900". N2, N3, N5, N6 go to
BACKLOG; N9 (pianos without `undampedFrom`) goes to the conversion repo.
