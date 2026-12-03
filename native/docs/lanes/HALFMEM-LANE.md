# Lane HALFMEM: half-memory (int16) storage for large samples and pads

Branch `lane-halfmem` (from `origin/v2-native` c11908d9), worktree `../wt-halfmem`. Not pushed: the orchestrator
merges after a skeptic review.

## Goal

Ryan (2026-12-02): "ok then some larger sounds at half memory storage. add this into the conversion settings", then
(via the orchestrator) "large drones etc." too. Converted Sunday Keys instruments decode to 100-370 MB float32; the
desktop cache (700 / 1050 MB) refuses samples when two such songs meet in a switch (CONVFIX). Contract (fixed, the
converter writes it in parallel): manifest instrument field `"storage": "int16"`; absent / `"float32"` = today;
anything else warns once and plays float32.

## Design

- The core already had int16 storage (iPad profile: `makeStored` int16 + scale, `wa::BufferSource::sampleAt` reads
  either), but per cache. This lane makes it per decode: `DecodeOpts::storeInt16` (manifest.cpp parses `storage`),
  `BufferCache::storageFor(opts)`; accounting was already in stored bytes, and estimates now take each url's declared
  storage (`bytesPerSampleOf`); `reloadManifests` declares the user entries' opts.
- Pads: `drone::decodePadFile` keeps a pad int16 (`AudioBuf::sealInt16`) from `kPadInt16MinBytes` = 20 MB decoded
  float32; `rig_config.sample_storage` F32 / I16 force float32 / int16 for every pad. No test pad crosses it.
- Validator accepts `storage` ∈ {int16, float32}; server.js / hostkit pass every key through already (tested); the web
  engine ignores it (tested, no change).
- Details and every number: CONTRACT_CHANGES "## HALFMEM".

- iPad: the sample cache was int16 already; pads were always float32 and now a pad of 20 MiB or more decoded is
  int16 there too (halfmem-skeptic N7). `"storage":"float32"` means the cache's own storage (int16 on the iPad), never
  a forced float32 (N5); only `rig_config.sample_storage = RIG_SAMPLES_F32` forces float32 everywhere (N2).

## Skeptic round (native/docs/reviews/halfmem-skeptic.md: MERGE AFTER FIXES)

- S1 fixed: `reloadManifests` → `refreshPinJobs()` gives the remembered pinned jobs the new entries' opts (storage,
  and `maxSec` for a long-cap job, whose pin moves to the new key). The reviewer's proof test is the fix test, plus a
  `maxSec` case; both failed with the fix disabled.
- N2 fixed (`Config::forceF32` from `RIG_SAMPLES_F32`), N3 reduced (decoded channels freed early), N4 sizes in MiB,
  N5 / N6 / N7 documented (CONTRACT_CHANGES, docs/garageband-import.md, validate-pack.mjs). N1 known.

## Also changed

- `native/devhost/src/devhost.cpp`: `#include <unistd.h>` for `::getpid` (the devhost tree did not build with the
  mini's CLT 26.5 SDK). The same line as lane MENU900's, so the two merge cleanly.

## Gates (tree 15d5a899 = the code; this commit only adds these notes)

- Disk 50 GB free before the builds (49 GB after). Builds -j6, trees in the session scratchpad (deleted after).
- Fixtures: `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` empty. Goldens: all 118
  fixtures of `native/golden/manifest.json` rendered with `rig_render` from the base (origin/v2-native ab376e60) and
  from this lane: 118 / 118 `cmp`-identical.
- Apple clang Release (devhost tree, `DEVHOST_CORE_TESTS=ON`, `-Werror` project default): build OK, 0 warnings;
  ctest 128 / 129 pass (golden.* 13 skipped: renders not in git). The one failure, `unit.devhost-relay` "a rescan adds
  a pack" (test_relay.cpp:185), is the mini's `TMPDIR` (`/var/folders/...` is a link to `/private/var/...`: the
  scanner's realpath differs from the test's path): it fails the same way on the base build and passes with
  `TMPDIR` under `/private/tmp`. Not this lane's.
- llvm@20 20.1.8 clang++ `-Werror`, sysroot MacOSX26.5.sdk (native/core): build OK, 0 warnings; `rig_tests`
  HALFMEM + suites samples_* / drone_files / sources pass; `rig_hostkit_tests` all pass.
- Apple clang ASan+UBSan (RelWithDebInfo, `RIG_SANITIZE=address;undefined`, native/core): ctest 124 / 124 pass
  (golden.* skipped), no `runtime error` / AddressSanitizer report.
- Node: `node --test 'test/unit/exs/*.test.mjs' 'test/unit/server/*.test.mjs'` 93 pass, 11 skipped, 2 fail; the
  2 failures need ffmpeg (absent on the mini; CONVFIX saw the same). `storage-field.test.mjs` 4 / 4.
- `bash tools/mac/check.sh --rev lane-halfmem --stage apple-mac,selftest`: apple-mac PASS (1 Swift warning,
  RigApp.swift:423, also on the base), selftest PASS 55 checks (window-timers not required, also on the base).
  Ports 8437 / 8438 were free. macOS 27.0.1, WebKit 22625.1.29.11.28.

## Gates, skeptic round (tree c1cab998)

- Fixtures: `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` empty; goldens 118 / 118
  `cmp`-identical to the base (origin/v2-native ab376e60, which has not moved) with `rig_render`.
- Apple clang Release (devhost tree): 0 warnings, ctest 128 / 129; `unit.devhost-relay` is the TMPDIR case above
  (passes with `TMPDIR` under /private/tmp).
- llvm@20 clang++ `-Werror`, MacOSX26.5.sdk (native/core): 0 warnings, full ctest 124 / 124.
- Apple clang ASan+UBSan (native/core): ctest 124 / 124, no sanitizer report.
- Node exs + server: 93 pass, 11 skipped, 2 fail (need ffmpeg, absent); `storage-field.test.mjs` 4 / 4.
- `check.sh --rev lane-halfmem --stage apple-mac,selftest` (ports free): apple-mac PASS (the same 1 Swift warning),
  selftest PASS 55 checks; not required and not passed: window-timers (as before) and window-visible (a warn: "ordered
  out: visible false; ordered in: true false", the window ordering, not touched by this lane).

## Unverified

- No real Sunday Keys pack was played with `storage:int16` (the converter writes it in parallel); the sizes are
  CONVFIX's frame counts, the renders generated files.
- The pad rule was tested with the 20 s test pads (forced by threshold) and a resampled render, not a real 120 s
  Tonic drone; the realtime (worker-thread) pad decode path takes the same function.
- CPU figures are one run of a micro-benchmark on the mini (BufferSource only, not a full song render).
