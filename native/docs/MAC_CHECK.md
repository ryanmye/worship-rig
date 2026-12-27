# Mac checks with as little Mac time as possible

Goal (Ryan, 2026-11-20): the Mac push agent tests the Mac things, and Ryan's own hands-on Mac time is spent only on
what cannot be automated. Everything that can run without a human runs in tier 0 (GitHub CI) or tier 1 (one
unattended command on the Mac). Tier 2 is one short checklist for Ryan, done once, after songs play.

| tier | where | who | cost to Ryan | covers |
|---|---|---|---|---|
| 0 | GitHub Actions `macos-15` (`.github/workflows/native-core.yml`) | CI, on every push touching native/ or tools/mac/ | none | core build + ctest + goldens under Apple clang (`build-test`), Apple compile of both targets and the macOS app's UI-less first launch, `--self-test` (`mac-check`) |
| 1 | Ryan's Mac, `bash tools/mac/check.sh` | the push agent, one `RUN` | none after the one-time setup below | tier 0 again on the real Mac, plus the audio probe on the real output device (D2, D4 numbers) |
| 2 | Ryan's Mac and iPad, by hand | Ryan | about 25 minutes, once, after the tier-1 re-run on the integration commit | what needs ears, hands, a MIDI keyboard, his real library, an iPad |

Status: `tools/mac/check.sh` and `rig-probe` are tested on Linux (argument parsing and usage errors, `git archive`
export and reuse, `--src`, the core stage from a clean export, the probe stage on the null audio backend, missing-tool
and bad-revision paths, `summary.json` parsed back, Apple stages SKIPPED with a reason; shellcheck clean). The skeptic
review (`native/docs/reviews/mackit.md`) also ran the macOS code paths on Linux behind stub `uname`/`xcodebuild`/
`xcodegen`/`sw_vers`/`sysctl`/`libtool` commands (compile error capture, scheme fallback, simulator platform missing,
Xcode license), the timeout watchdog and a TERM in the middle of the core build (summary still written, no process
left behind). The script
was written for `/bin/bash` 3.2 but only run under bash 5 here. The macOS-only
parts ran for the first time in Mac check #2 (tier 1, see Results: Core Audio probe, `build-core.sh`, `xcodegen` and
the macOS `xcodebuild` PASS; the simulator build needs the iOS platform installed). The `mac-check` CI job was first
read back by the scoped integrator (2026-11-24, "CI Mac check" below).

## Results

### CI Mac check (GitHub Actions `native-core`, `650df77` and `f4869e3`; read back 2026-11-24)

Read with `env -u GH_TOKEN gh run list -R ryanmye/worship-rig -b v2-native` and `gh run view --job ... --log`. Both
runs are push runs on `v2-native` and concluded **success**, every job green. This is CI's `macos-15` runner (Apple
clang from the runner's Xcode), not Ryan's Mac: no Core Audio device, no probe, no launch.

| job | `650df77` (run 45113813640, CORE3 builder finish pass) | `f4869e3` (run 45543732316, CORE3 VERIFIED, HEAD) |
|---|---|---|
| `goldens` (renders the non-committed goldens with the pinned Chromium) | success | success |
| `build-test (macos-15)` | success, ctest **84/84** | success, ctest **84/84** |
| `build-test (ubuntu-latest)` | success | success |
| `mac-check` (`check.sh --rev HEAD --stage tools,apple-mac,apple-sim`) | success: `tools` PASS, `apple-mac` PASS (0 compiler warnings), `apple-sim` PASS (1 compiler warning) | success: `tools` PASS, `apple-mac` PASS (0 compiler warnings), `apple-sim` PASS (1 compiler warning) |
| `sanitizers` (Linux) | success: ASan 84/84, TSan 31/31 | success: ASan 84/84, TSan 38/38 (regex + `core3\|synth\|organ`) |

What it shows: the core with MACFIX and CORE3 builds and passes all 84 ctests (goldens included) under Apple clang on
macOS, and both Apple targets compile and link from a `check.sh` export. The `apple-sim` warning was not read here
(one warning, both runs). Not shown: anything on Ryan's M2 Pro (the probe, Core Audio, the app's first launch).
The commits between the two (`9b96f13`..`db15e0e`: docs, the chart lanes in `app/`) have no run of their own. The
three CORE3 / MACFIX checkpoints before `650df77` (`6045199`, `a26c191`, `7f2e9a8`) failed `build-test (macos-15)`;
at `7f2e9a8` the one failure was `unit.core3`'s old tick-gap bound (`test_core3.cpp:344`, 145.8 ms vs 80), the bound
the finish pass and CORE3 review O2 reworked. So the macOS runner is a place where `unit.core3`'s timing bounds can
trip (CORE3 O2 follow-up, T13).

### Mac check #3 (2026-11-22, tier 1, `b9a0c27`, the CORE2 integration commit)

Ryan's M2 Pro, Apple clang 21.0.0 (clang-2100.1.1.101). The run started at 23:36:09Z and failed (exit 1) at
23:40:14Z. Logs are in `~/Projects/worship-rig-v2/outbox/logs/20261122T233551Z-check/`.

| stage | result |
|---|---|
| `export`, `tools` | PASS |
| `core` | **FAIL, 68/70.** <ul><li>`unit.synth` fails at `test_synth.cpp:260-261`: the reply for `synth:juno-pad` contains neither the instrument name nor `"code":"unsupported"`.</li><li>`unit.synth-extra` fails at `test_synth_extra.cpp:86`: `REQUIRE(synthExtraFactory() != nullptr)`; the factory is null.</li></ul>Linux passes 82/82. Owner: **MACFIX**, fixed (below): a test-order bug, not a Mac or linker bug; the app was never affected. The 70 vs 82 is the 12 `golden.*` tests, excluded by design. |
| `probe` | PASS: 64 frames safe; desktop auto voice-limit suggestion 288. |
| `apple-mac` | PASS, 0 warnings |
| `apple-sim` | FAIL, environment only: the iOS 26.5 simulator platform is not installed. |

Hands-on: **on hold** until MACFIX and CORE3 land and Mac check #4 passes `core`. (2026-11-24: both landed and
VERIFIED, scoped re-check green, CI Mac check green at `f4869e3`; Mac check #4 is next: "Mac check #4: the stages it
needs" under Tier 1.)

**MACFIX (root cause, reproduced on Linux).** The "ld64 drops a static-initializer registration" hypothesis is
wrong. Nothing in `native/core` registers from a static initializer. `api/registry.cpp`'s `ensureModulesRegistered()`
calls every `rig_register_*` by name (from the generated `rig_modules.inc`), and `rig_create` calls it, so a linker
that pulls `rig_create` pulls every register object. A public-API-only program linked against `librig_core.a` with
`ld.lld --gc-sections` plays all ten synth-extra ids and the organ, and keeps all 17 `rig_register_*`. The real cause:
the registration runs at the **first `rig_create`** in the process, and ctest runs each suite as its own process
(`rig_tests -ts=<suite>`). In `unit.synth-extra` and `unit.synth`, the cases that normally create the first engine are
the golden-fixture cases. Without `native/golden/out` (git-ignored, so absent from the check's export) they `continue`
before any engine exists. Then:
- `test_synth_extra.cpp:86` read the hook before any engine existed, so it saw nullptr.
- `test_synth.cpp:255` saved the hook (nullptr) and set nullptr for the "T15 absent" path. The next `rig_create`
  registered T15 over that override, so the warning never came.

On Linux, `./rig_tests -ts=synth-extra -tc='inst.synth dispatch*'` and `-ts=synth -tc='synth-extra ids*'` reproduce
both failures exactly, and so do the two suites in a Mac-like tree (`git archive` of `b9a0c27`, no
`native/golden/out`, the `check.sh` devhost configuration). After the fix that tree passes 71/71 (`-LE devhost|golden`)
with g++ 13 and clang++-20. Fix:
`synthExtraFactory()` / `makeSynthExtra()` run `ensureModulesRegistered()` first. `test_synth` registers before it
overrides. The new suite `unit.registry-link` covers the rest: it fails if `rig_create` stops registering or a module
drops out (checked by mutation). The count: Linux registers 82 ctests = 70 + 12 `golden.*`; `check.sh` runs
`-LE devhost|golden` without `native/golden/out`, so 70. No suite is missing, and the golden-WAV cases inside the
unit suites skip too. `check.sh` now states the excluded count. Details: `INTERFACE_LOG.md` "MACFIX".
Skeptic (`reviews/MACFIX.md`): VERIFIED. A new first case of `unit.synth-extra` reads the hook before any engine
exists, so the Linux gate (goldens present) now fails if the fix is reverted. Expected at Mac check #4 on the tree
with CORE3: **72** core ctests (70 + `unit.registry-link` + `unit.core3`), 12 `golden.*` not run.

### Mac check #2 (2026-11-21, tier 1, `b0bf81a`)

Ryan's M2 Pro, macOS 26.4, Xcode 26.6, Apple clang 21; output through a ThinkPad USB-C dock at 44.1 kHz. Summary:
`~/Projects/worship-rig-v2/outbox/logs/20261121T060249Z-check/summary.json` (on the Mac; numbers below as relayed
by the orchestrator, not re-read from the file by the wave-2 integrator).

| stage | result | numbers |
|---|---|---|
| `tools` | PASS | |
| `core` | PASS | ctest **46/46** under Apple clang 21 (the 3 `unit.samples_*` dump cases absent in the export: known gap 2, fixed after this run: they now skip, `INTERFACE_LOG` 38; goldens excluded as designed) |
| `probe` | PASS | Core Audio. **D2**: 64 / 128 / 256 / 512 frames granted exactly, 0 late callbacks, 0 xruns at every size, reported latency 2.9 / 5.8 / 11.6 / 23.2 ms; `d2_64_frames.safe` true. **D4**: synth warm-pad **4.82 µs per voice per quantum** (Linux box ≈ 9 µs); `auto_voice_limit_suggestion.desktop` **256** (raw 271) |
| `apple-mac` | PASS | `WorshipRig-macOS` compiles and links, 0 warnings (first build of the Apple shell anywhere) |
| `apple-sim` | FAIL (environment only) | the iOS 26.5 simulator platform is not installed and CoreSimulator is older than Xcode's. Not a code result: install the platform (Xcode > Settings > Components, or `xcodebuild -downloadPlatform iOS`) and re-run `--stage apple-sim`. The script should report this as SKIPPED (it matches only the "is not installed" wording today): `tools/mac/check.sh` follow-up |

What it settles and what it does not:
- D2: 64 frames is measured safe on this Mac with this device (a USB dock, not the built-in output; the probe note
  above prefers the built-in output for latency figures). Default stays 128 (DECISIONS D2).
- D4: the Mac supports a desktop Auto of 256, but `kAutoVoiceLimitDesktop` stays **128** for now: the burst caveat
  (D4 review R1, ARCHITECTURE 7.1) is not measured on the Mac yet, and `unit.voice-limit-cpu` sizes against the Linux
  box. Raising it is an orchestrator / Ryan decision (DECISIONS D4). The iPad profile (64) is still unmeasured.
- Mac check #1 (earlier) failed the core build under Apple clang on an unused private field (`-Werror`); since then
  every gate also builds with clang++-20 `-Werror` on Linux as a stand-in.
- Still open on the Mac: a tier-1 re-run on the integration commit (engine + UI wave + CORE1 / CORE2), then tier 2
  (Ryan's hands-on checklist below), `apple-sim`, the iPad probe, reading back the CI `mac-check` result.

## Tier 0: CI (no Mac)

- `build-test` (matrix `ubuntu-latest`, `macos-15`): `cmake --preset release`, build, `ctest` incl. the golden
  comparisons (the `goldens` job renders them with the pinned Chromium).
- `mac-check` (`macos-15`): `bash tools/mac/check.sh --rev HEAD --stage tools,apple-mac,apple-sim --out check-out`,
  then `bash tools/mac/check.sh --rev HEAD --stage selftest --out check-out/selftest` (E4, "Self-test" below;
  `continue-on-error` while new, with an `::error` annotation and a "Self-test result" step that prints the JSON),
  all uploaded as the `mac-check` artifact. It builds the xcframework slices, generates the project and compiles
  `WorshipRig-macOS` and `WorshipRig-iPad` (iOS Simulator). `summary.json` carries the first 80 compiler errors per
  stage (`file:line: error: ...`, repo-relative), so the cloud can fix Swift from the artifact alone.
- The workflow triggers on `native/core`, `native/golden`, `native/contract`, `native/apple`, `native/devhost`,
  `tools/golden`, `tools/mac`, `app/js/engine` and the workflow itself.

When tier 0 is green, tier 1 is mostly a confirmation on Ryan's machine plus the probe numbers.

## Tier 1: `tools/mac/check.sh` through the push agent (one RUN, unattended)

```sh
bash tools/mac/check.sh [--rev <ref>] [--stage tools,core,probe,apple-mac,selftest,apple-sim] [--out <dir>] [--quick]
                        [--jobs N] [--cache <dir>] [--repo <dir>] [--src <tree>] [--app <Worship Rig.app>]
```

`--app` makes the `selftest` stage launch that app instead of the Debug build `apple-mac` made (the Release app of
"2.0 release checklist" step 2; release-native.yml uses it).

Run from `~/Projects/worship-rig`. Defaults: `--rev` = the local branch `v2-native` (the push agent fast-forwards it),
else `origin/v2-native`; all six stages; `--out` = `~/Projects/worship-rig-v2/outbox/logs/<UTC>-check/` (when the
outbox exists, else `./mac-check-<UTC>/`); `--jobs` = all CPUs. `--quick` = `core` + `apple-mac`, the compile-fix loop.
`--src <tree>` copies an uncommitted tree (minus build dirs) into `<cache>/local/src` instead of exporting a revision:
for testing the script itself, or a change before it is pushed.

What it guarantees:

- **The working tree, index and branches are never touched.** The revision is exported with read-only git
  (`git archive <sha> -- native app docs test tools/golden package.json server.js … | tar -x`: `EXPORT_PATHS` in the
  script) into `~/Library/Caches/worship-rig-check/<sha7>/src` (reused when present); the engine's version string
  names `<sha7>` (`RIG_GIT_DESCRIBE`, lane CHECKSH; `--src` builds say `nogit`). Everything builds there: CMake trees,
  `native/apple/build`, the generated `.xcodeproj`, Xcode's DerivedData (`-derivedDataPath`). The cache keeps the three
  most recent revisions (about 1-2 GB each) and deletes older ones; nothing else is deleted.
- **Nothing is installed, no admin rights, no UI.** Missing tools are reported with the exact brew line and the stages
  that need them are SKIPPED. If `xcode-select` points at the Command Line Tools while `/Applications/Xcode.app`
  exists, the script sets `DEVELOPER_DIR` for its own process only. The app is launched only by `selftest`
  (transparent window, no audio device opened, nothing kept: "Self-test" below). The probe opens the
  default output device and writes zeros to it; it never changes the volume or the default device (the I/O buffer
  size it asks for, 64-512 frames, is Core Audio's per-client setting and ends with the process).
- **One machine-readable result.** `<out>/summary.json` plus one log per stage; a one-screen table at the end.
  Exit 0 = no stage FAILED (SKIPPED is not a failure), 1 = something failed, 2 = usage.
- **It keeps going.** A failed stage does not stop the stages that do not depend on it (core, probe and the two Apple
  stages are independent; all need the export).
- **It never waits forever.** Every external command that can take long runs under a timeout (macOS has no
  `timeout(1)`: a watchdog kills the command's whole process tree): configure 10 min, each build 40 min, ctest 30 min
  (900 s per test), the probe 5 min, xcodegen 5 min, each xcodebuild 40 min, the `xcodebuild -version/-showsdks`
  queries 1 min. Every command gets stdin from `/dev/null`, so nothing can sit at a prompt. A timeout is a FAIL with
  `check.sh: timed out after Ns` in the stage log.

| stage | what | M-series estimate (first run / same sha again) |
|---|---|---|
| (export) | `git archive` of the revision, ~145 MB | 5-15 s / 0 s |
| `tools` | macOS, CPU (performance + efficiency cores), Xcode, Apple clang, cmake, ninja, xcodegen, node versions; SDK list; first-launch status | < 5 s |
| `core` | `cmake -G Ninja -DCMAKE_BUILD_TYPE=Release` of `native/devhost` with `-DDEVHOST_CORE_TESTS=ON` (the core and its tests in the same tree the probe uses: the core compiles once), build `core/all` (every native/core target, so every test ctest lists has its binary: lane CHECKSH), `ctest -LE devhost -j<ncpu>`; failures are re-run once serially (timing tests) and reported as `flaky` if they pass. Golden tests are excluded when `native/golden/out` is absent (it is git-ignored, so always in an export): CI's `goldens` + `build-test` cover them on macos-15. `unit.samples_decode`, `unit.samples_process` and `unit.samples_service` read `tools/golden/decode-dump/data/raw*`, which is git-ignored too: without it their failures are listed as `NoData` and not counted (see "Known gaps"). Per-test results in `stages.core.tests`. | 1.5-3 min / 30-60 s |
| `probe` | build `rig-probe` + the dev host tests in the same tree, `ctest -L devhost` (null backend), then `rig-probe` on the default output (below), killed after 300 s | 2-3 min / 2 min |
| `apple-mac` | `scripts/build-core.sh --mac-only` (Ninja), `xcodegen generate`, `xcodebuild -scheme WorshipRig-macOS -configuration Debug -destination 'platform=macOS' CODE_SIGN_IDENTITY=- ARCHS=arm64 build` (compile and link only; arm64 because the xcframework slices are arm64 only) | 2-4 min / 1 min |
| `selftest` | runs the app `apple-mac` built (this run or an earlier one on the same sha: it stays in `<cache>/<sha7>/dd-apple-mac`) as `Worship Rig --self-test` with `RIG_ELECTRON_BACKUPS` = the exported fixture, killed after 295 s (the app's own watchdog is 260 s); `selftest.json` + `stages.selftest.result` in `summary.json`; crash reports copied. On GitHub Actions (`GITHUB_ACTIONS=true`) it passes `RIG_SELFTEST_CI=1`: lane PL8's four `page-hidden-*` rows and `plugins-setflow-gate` are then reported, not required (marker `ci-reported`; `page-hold-plugins` stays required, PL8B). SKIPPED without a built app ("Self-test" below) | about 2 min on the mini (lane PL8, measured) |
| `apple-sim` | `scripts/build-core.sh --sim --no-device`, `xcodegen`, `xcodebuild -scheme WorshipRig-iPad -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO ARCHS=arm64 build` (a generic destination otherwise also builds x86_64, which the arm64-only simulator slice cannot link); SKIPPED with a note if this Xcode has no iOS Simulator SDK | 2-4 min / 1 min |

Estimated total: 8-12 min for a new revision, about 3 min for a rerun of the same one, 1-3 min for `--quick` after a
Swift-only change. Measured on the 2-vCPU Linux box (`--jobs 2`, clean export of e2b5219): export 1 s, core 153 s
(build + 49 tests), probe 61 s (devhost build + tests + the probe in `--quick` mode on the null backend). The Apple
stages are estimates; the first real run replaces them (`summary.json` has `seconds` per stage).

If XcodeGen's project has no scheme that xcodebuild can auto-create, the Apple stages fall back to a target build
(`-target <name> -sdk <sdk> -arch arm64`); the log says so.

### Mac check #4: the stages it needs (scoped integrator, 2026-11-24)

Ryan's rule is "only check affected sections", so Mac check #4 runs only the stages that `git diff b9a0c27..f4869e3`
(the Mac check #3 commit to HEAD) affects:

```sh
bash tools/mac/check.sh --rev f4869e3 --stage tools,core,probe
```

(Or the PROTOCOL.md RUN line with `--stage tools,core,probe`.)

- `core`: affected. CORE3 and MACFIX changed `native/core` (the build worker, graph_build, song, the bridge, synth
  dispatch, the catalogue configure check). This is the stage that failed in Mac check #3. Expect **72/72**
  (`-LE devhost|golden`): the 70 from Mac check #3, plus `unit.registry-link`, plus `unit.core3`. The note says "12
  golden.* tests not run" (the 4-line `check.sh` change). Linux runs the same 72 plus 12 goldens: 84/84, and so does
  CI's `macos-15`. `unit.core3` is a timing test (`RUN_SERIAL`). If it fails only on its gap bound and passes on the
  serial re-run, it is reported as `flaky`: record the numbers for T13 (CORE3 O2 follow-up).
- `tools`: affected, because `tools/mac/check.sh` changed. It is also the first stage and costs under 5 s.
- `probe`: affected. It builds `rig-devhost` and `rig-probe` against the changed core. The probe's D2 / D4 songs go
  through the realtime `prepare` that CORE3 changed: a synth song's units are now built on a build lane, and the reply
  waits for them. Hands-on part A runs that same `rig-devhost` from `<cache>/<sha7>/build/` (only this stage builds it).
- `apple-mac`: not affected.
  - `native/apple` is unchanged, and so is the link layout. The core gained one object (`model/build_worker.o`) in the
    same `librig_core.a`. There are no new libraries and no link-line change. `std::thread` is in libc++, and MACFIX
    confirmed that every register object is still pulled through `rig_create`.
  - CI's `mac-check` compiled and linked `WorshipRig-macOS` at `f4869e3`.
  - Add it (`--stage tools,core,probe,apple-mac`) only if Ryan does hands-on part B in the same sitting. Part B opens
    the app from this commit's `dd-apple-mac` build directory.
- `apple-sim`: not affected. It still needs the iOS platform installed, and CI's `macos-15` builds it.

### summary.json

```json
{"tool": "tools/mac/check.sh", "schema": 1, "rev": "v2-native", "sha": "<40 hex>", "started": "...Z", "finished": "...Z",
 "host": {"os", "arch", "cpu", "cores", "xcode", "cxx", "cmake", "ninja", "xcodegen", "node", "jobs", "missing_brew"},
 "export": {"status", "seconds", "details", "src"},
 "out": "<dir>", "interrupted": "\"\" or \"signal during <stage>\"",
 "stages": {"<name>": {"status": "PASS|FAIL|SKIPPED", "seconds": 0, "details": "...", "log": "<name>.log",
                       "errors": ["native/apple/Sources/Shared/RigHost.swift:42:9: error: ...", "..."]},
            "core": {"...": "...", "tests": {"unit.bridge": "Passed", "...": "..."}, "flaky": "", "golden": "..."}},
 "probe": {"...": "rig-probe's report, below; null when the probe did not run"}}
```

`errors` is at most 80 entries: compiler and linker errors with paths relative to the repo (`native/...`), failing
ctest names (`unit.x: Failed`) followed by their doctest assertion lines, or the brew line for missing tools.

### The probe (`native/devhost`, `rig-probe`)

Built from `native/devhost/src/probe*.cpp` (UNTESTED on macOS: the Core Audio latency query in `probe_apple.cpp` and
the run against a real device have never executed). It answers the two open Mac questions in DECISIONS:

1. **D2, buffer size.** For 64, 128, 256 and 512 frames: `audio restart {bufferFrames}`, the granted period, rate,
   periods and latency, Core Audio's own `kAudioDevicePropertyBufferFrameSize` during the window, then 10 s of the
   real core rendering a typical 4-slot song (sampler + warm-pad + strings + sub-bass, a held C major chord) with the
   output muted. Per size: callbacks vs expected, late callbacks (start-to-start gap > 1.5 x the callback's
   duration), the core's own xrun counter, callback time p50 / p99 / max in microseconds and as % of the period.
   `d2_64_frames.safe` = granted 64, no late callback, no xrun, max < period, p99 < 60 %.
2. **D4, 'auto' total voice limit.** At 128 frames, per kind (`synth` = `warm-pad`, the costliest synth.js voice so
   far; `sampler` = `upright-piano`): 16 slots of it, polyphony 128, voice limit off, then 0, 1, 2, 4, 6, 8, 12, 16,
   24, 32, 48, 64, 96, 128 held notes per slot (x 16 voices each), 0.4 s settle (the note-on burst is excluded) and a
   1 s window per step, until the p99 per quantum is above 80 %. Fit `quantum time = fixed16 + per_voice x voices`;
   `max_voices_60` / `max_voices_80` from the p99 line; the measured 60 % / 80 % crossings are interpolated.
   `auto_voice_limit_suggestion.desktop = floor16((0.60 x quantum - fixed16_p99) / per_voice)` with the costliest
   kind, next to the provisional `kAutoVoiceLimitDesktop` (128) / `kAutoVoiceLimitIpad` (64). That number replaces
   `kAutoVoiceLimitDesktop` (and the mock's `AUTO_VOICE_LIMIT`) per ARCHITECTURE 7.1; the iPad needs its own run.

Total probe time about 90-120 s. Run it with the built-in output selected (the report names the device and its Core
Audio transport, `bltn` = built-in; Bluetooth output has its own large latency and makes the D2 numbers meaningless).
On Linux the same binary runs on miniaudio's null backend (`ctest probe.null`, ~10 s): that proves the plumbing and the
JSON, not the numbers.

The probe preloads each song (`cache preload`) before `prepare`; `--no-preload` skips that and exercises the cold
path. (When the probe was built, a cold realtime `prepare` left samplers silent because the control loop never pumped
the cache; CORE1 fixed that, see "Known gaps".)

### One-time setup on the Mac (Ryan, once, before the first RUN)

```sh
brew install cmake ninja xcodegen node
```

(`node` is optional: only the core's `unit.params-drift` test needs it.) Xcode 15.4+ from the App Store, opened once
(or `sudo xcodebuild -runFirstLaunch`, which also covers the license), and the iOS Simulator platform if Xcode did not
install it (Xcode > Settings > Components, or `xcodebuild -downloadPlatform iOS`); without it `apple-sim` is SKIPPED,
not failed (either `-showsdks` lists no simulator SDK, or xcodebuild says the iOS platform "is not installed").
An unaccepted Xcode license shows up in `tools` as "Xcode license not accepted", not as a missing Xcode.

### PROTOCOL.md: the RUN allow-list line to add

Add this line to the RUN allow-list in `~/Projects/worship-rig-v2/PROTOCOL.md`:

```
- bash -c "$(git -C ~/Projects/worship-rig show v2-native:tools/mac/check.sh)" check.sh --repo ~/Projects/worship-rig [--rev <v2-native|origin/v2-native|7-40 hex sha>] [--stage <comma list of tools,core,probe,apple-mac,selftest,apple-sim>] [--quick] [--out ~/Projects/worship-rig-v2/outbox/logs/<UTC>-check]   (read-only git; builds only under ~/Library/Caches/worship-rig-check; installs nothing; no sudo; 3-20 min, so start it with the Bash tool's run_in_background and wait for it: the foreground limit is 10 min; reply with the exit code and the summary.json path)
```

Why this form and not `bash tools/mac/check.sh`: the script is read from the `v2-native` branch with `git show`
(read-only), so the RUN works whatever branch `~/Projects/worship-rig` has checked out (it may be on a 1.x branch,
where `tools/mac/` does not exist; the push agent only fast-forwards `v2-native`), and the script matches the
revision it builds by default. When the
working tree is on `v2-native`, `bash tools/mac/check.sh [flags]` from `~/Projects/worship-rig` is the same thing.

Why in the background: a first run takes 8-15 min, and a Claude Code foreground Bash call is killed at 10 min.
If the run is killed anyway (TERM/INT/HUP), `check.sh` stops the command it was running (the whole process tree) and
still writes `summary.json`, with `"interrupted": "signal during <stage>"` and that stage FAILED; exit 143.

The cloud then sends `inbox/<UTC>-RUN.md` (first line `VERB: RUN`, then the command exactly as above) and reads
`outbox/logs/<UTC>-check/summary.json` back through the device tools. The loop for Swift compile errors is: read
`stages.apple-*.errors`, fix, push, RUN the same line with `--quick` (or wait for CI's `mac-check`).

## Tier 2: Ryan hands-on checklist (integrator, 2026-11-22: engine and UI wave done)

**When:** after Mac check #4 (`--stage tools,core,probe`, see "Mac check #4: the stages it needs" above) shows
`core` and `probe` PASS. Part A needs only those (`rig-devhost` is built by the `probe` stage). Part B opens the app
from that commit's `apple-mac` build directory, so it also needs `--stage apple-mac` on the same commit (`apple-sim`
may stay FAILED/SKIPPED for the missing iOS platform). About 25 minutes, MIDI keyboard with a sustain pedal,
headphones or the usual speakers. The 2.0 UI runs in Chrome on top of the native engine through `rig-devhost` (the dev host: real UI, real C++ engine, Core Audio output, Chrome's Web MIDI). The Apple app itself has
compiled but never been launched; it is part B.

**Part A: 2.0 in Chrome on the M2 Pro (`rig-devhost`)**

1. **Start.** Quit the 1.x app. In Terminal (keep it open; `<sha7>` = the commit the check built, the folder name under
   `~/Library/Caches/worship-rig-check/`):
   `~/Library/Caches/worship-rig-check/<sha7>/build/rig-devhost --log ~/Desktop/rig-bridge.jsonl`
   Open `http://127.0.0.1:8440/` in Chrome (one tab only: a second tab takes the engine over). Click once to start
   audio. Look for: the page loads, the top bar reaches Ready, no red banner.
2. **Your library.** In the 1.x app beforehand: **Export library** in Settings (its library / backup section). In
   the 2.0 page: Settings › Library & Backup › **Import…** and pick that file. Look for: "Imported N songs", your setlist as
   in 1.x.
3. **MIDI keyboard.** Plug it in; allow MIDI if Chrome asks. Play fast repeated notes on one key, then a chord held
   with the pedal, pedal up. Listen for: no lag or flams compared to 1.x, nothing stuck after pedal-up. Look for: the
   Perform pedal lamp stays lit the whole time the pedal is down and goes dark on release.
4. **Buffer size.** Settings › Sound › Buffer size **128** (the line next to it shows the size the Mac gave). Play a
   pad song with a piano for one minute: no clicks, crackles or dropouts. Then **64**, the same minute; then back to
   128.
5. **Switching songs while playing (the main thing to check).** Hold a chord with the pedal down and press **Next**
   (or click the next chip in the setlist) while still holding; keep playing for 10 s. Do it through the whole set,
   then once more backwards with Prev, and once with a jump to a song you have not opened in this session (its samples
   load cold). Listen for: the old song lets go cleanly, the new one sounds within about a second, no slot stays
   silent (a piano that never comes in), notes you play during the switch are not late or swallowed. Look for: the
   meters keep moving during the switch. Since CORE3 (`reviews/CORE3.md`) synth and organ sounds are built off the
   engine's control thread, and the songs next to the current one in the setlist (Next, Prev and one further each
   way) are built ahead of time, so the old "input held back up to ~0.3 s" (CORE2A O2) is gone on the Linux box
   (scoped integrator, 3 ui-core runs: no tick gap over 150 ms; next to a synth / organ switch at most 73 ms). Say
   whether anything still feels held on the Mac. What to listen for now:
   - **Next / Prev** into a synth / organ song: the new sound is there at once (it was built ahead).
   - **A jump** to a song that is not a neighbour (a setlist chip further away, or a song from the library): its synth
     / organ sounds are built when you switch, so the new song may take a moment to come in (up to ~1.5 s for a
     16-organ song on the Linux box; a 4-slot song is ~0.1 s), but the old song and the notes you play meanwhile must
     stay on time. Say if a jump is ever late by more than a second, or if a note is swallowed.
   - Sampler songs that have not been loaded this session still load cold (CORE2A, unchanged): up to ~2 s before the
     piano comes in; the rest of the song plays meanwhile.
   - Rare: the first time a sampler song's size is estimated, the engine can pause for ~0.15 s (CORE3 review O6, open).
     If you hear one small hitch right after selecting a sampler song for the first time, note the clock time.
6. **Perform controls.** On a few songs: Swell (rises; press again returns), mod wheel / expression pedal, Fade-out,
   transpose − / +, the Click chip on a song with a tempo, drone on / off and a key change, Panic (Esc) silences
   everything. Each does what 1.x does.
7. **More than 4 sounds.** In Edit, use **Slots** (rig bar) › add a slot until the song has 8; give Sound 5-8
   different instruments; in Perform the strips scroll sideways and all 8 play and meter.
8. **By ear against 1.x.** Pick 3 songs you know well; play each in 1.x and in 2.0 back to back (quit one before
   starting the other). Note anything clearly louder, quieter, duller or different.
9. **Stop** with Ctrl-C in Terminal.

Not in part A (the dev host does not serve them, so they do not count as failures here): pad files (the drone uses
the synth drone; the warning "No pad file for C" is expected), My Samples / GarageBand instruments, recording files,
CoreMIDI timing (Chrome's Web MIDI adds a hop that the app will not have).

**Part B: the Mac app (`WorshipRig-macOS`), when the Mac check build launches**

1. Open the build `check.sh` made: `open ~/Library/Caches/worship-rig-check/<sha7>/dd-apple-mac/Build/Products/Debug/`
   and double-click the app there (or Product › Run in Xcode). The window opens and the page loads (`rig://app/`),
   not a blank window.
2. Repeat part A steps 3-5 there (CoreMIDI is the app's own path).
   **MIDI in the app (lane NMA; only the Mac can check this, the cloud has no CoreMIDI).** With the keyboard
   plugged in before launch: the top bar's MIDI lamp names it within a second of the page loading (not "Not
   supported" / "Off"); Settings › MIDI lists it (and, greyed or not chosen, the IAC / network ports). Then:
   a. Play: notes and the sustain pedal sound; fast repeats on one key do not hang notes. Compare the feel with part A
      (Chrome's Web MIDI): the app is one WebView round trip per note (contract 5 "v1 default", open question 2);
      say if it feels later or less even than Chrome.
   b. Hot-plug: unplug the USB cable while holding a chord with the pedal down: the chord stops at once (no stuck
      notes) and a toast names the fallback; plug it back: the lamp names it again and it plays.
   c. MIDI Learn on one control (Perform › Learn, or Settings › MIDI), and a Program Change from the keyboard with
      Settings › Program change on: both act.
   d. Settings › Metronome › MIDI clock out: pick an output (a DAW on the IAC bus, or a drum machine); start the click
      on a song with a tempo: the receiver follows the tempo (the clock goes out natively to the chosen port by name).
   e. Settings › Diagnostics or Safari's Web Inspector (Develop › <Mac> › Worship Rig) console:
      `navigator.requestMIDIAccess.nativeMidi.access.stats` shows `messages` counting up and `dropped` 0 while
      playing; `__rig.midi.inputs` lists the keyboard as `hardware`.
   f. Reload with notes held (skeptic NMA F1): hold a chord with the sustain pedal down and reload the page (Web
      Inspector console `location.reload()`, or Settings › My Samples › Reload when it shows). The chord stops when
      the page comes back, and with the pedal still down a new note does not ring on after its key-up once the pedal
      is lifted (the new page's boot sends one `play panic`). The drone keeps playing.
   g. 1.x choices carry over by name (skeptic NMA O7, unverified): the keyboard chosen in 1.x Settings › MIDI and the
      keyboards marked "remember" (with their own touch curve) show the same names here and are still chosen /
      remembered. The app names a port by CoreMIDI's display name; if 1.x (Chrome) showed another name for the same
      keyboard, say both names.
   h. Listen set follows the choice (skeptic NMA): with two keyboards plugged in, Settings › MIDI › pick one: only it
      plays; pick "All": both play; unplug the chosen one while 'first' is on: the other takes over within a second
      (toast) and plays.
3. Switch through the six themes: each renders.
4. One real GarageBand / Logic instrument through Settings › My Samples imports and plays.

The iPad install (`native/apple/README.md` steps 7-10) comes after part B. On the iPad, repeat B2 a-c and f with a USB
keyboard (USB-C or the camera adapter). A Bluetooth MIDI keyboard shows up only once it is paired in an app that
offers the Bluetooth MIDI pairing view (GarageBand, for example): Worship Rig has no pairing view yet (lane NMA).

**How to report.** For each step number: **OK**, or **not OK** + one line (what you heard or saw, which song, the
clock time). Send that list in the chat with the cloud session, with `~/Desktop/rig-bridge.jsonl` and the last ~50
lines of the Terminal window attached (the bridge log has every message with a timestamp, so a glitch at a given clock
time can be traced). A screenshot for anything visual.

Everything else on the README's "Mac / iPad verification list" (WebContent crash recovery, memory-pressure simulation,
AVAudioSession interruptions) is optional for Ryan; it can be scripted into tier 1 later on top of the `--self-test` mode ("Self-test" below), which
now covers launch, load, `hello`, boot and quit from `check.sh`.

## 2.0 release checklist (Lane R, 2026-11-27; nothing here is done yet)

Every step that publishes something (merging to `main`, a tag, a GitHub release, the site, uploading anything) is tier
1: **Ryan does it, or says "go" for it**. The cloud prepares; it never tags, releases or pushes `main`. The design calls
for the review are in `native/docs/lanes/U9-review-list.md` (numbered there; the checkboxes in step 5 use those
numbers). The player-facing notes are `docs/release-notes-2.0.md` (a draft with a banner and "Editor's notes").

### Blockers found while writing the notes (code read at d35b788, not run on a Mac)

- [ ] **B1 MIDI keyboard input in the app.** At d35b788 (code read, not run): WKWebView has no Web MIDI; the
  `requestMIDIAccess` polyfill over the native `midi` op (ENGINE_CONTRACT §5 "v1 default", WEBKIT_AUDIT §7 A item 5)
  is not in `app/js`; `RigMIDI.listen` connects only the source ids a `midi listen` op names, and nothing in `app/js`
  sends one. If that reading holds, a keyboard plays nothing in the Mac and iPad app, and the MIDI lamp, MIDI Learn,
  Program Change, touch fitting and MIDI clock out don't work. **Being built on lane-nma** (builder + skeptic, with a
  mock-native test). Tick this box only when that lane is merged and VERIFIED **and** step 4 item 1 passes on the Mac.
  Part A of Tier 2 (Chrome + `rig-devhost`) doesn't catch it: Chrome has Web MIDI.
- [ ] **B2 Export and file import from the page.** Settings › Export library, Edit's Export song and the v6 song menu's
  Export click an `<a download>` on a `blob:` URL; `RigNavigation.swift` answers `.allow` for `blob:` (not
  `.download`) and has no `WKDownload` handling, so expect nothing saved, or the file shown in the app's window in
  place of the app. The page's file inputs (Settings › Import…, the chart's Import file, Choose pad files) need the
  UI delegate's `runOpenPanelWith` on macOS, which `RigNavigationDelegate` doesn't implement, so expect no file panel
  on the Mac (the iPad shows its own picker). File › Import Library Backup… (NSOpenPanel) is not affected. Check on
  the Mac (step 4 item 5); fix with a download delegate (save panel on the Mac, the Files picker on the iPad) and an
  open panel.
  **Built on lane-n3 (2026-11-27, not run on a Mac yet):** `rig.saveText` (both download() helpers try it first) →
  `RigFiles` (NSSavePanel / `UIDocumentPickerViewController(forExporting:)`), a page listener that takes over every
  other `<a download>` on `blob:` / `data:`, `.download` + WKDownload for what it cannot see, main-frame `blob:` /
  `data:` loads cancelled, and NSOpenPanel through `runOpenPanelWith`. The self-test's `files` step checks the save
  paths and that nothing navigates during a recording. Tick this box after the CI self-test passes **and** step 4
  item 5 and step 5's B2 item pass.
- [ ] **B3 No native release build.** `.github/workflows/release.yml` builds the **Electron** app on any `v*` tag
  (and, on `main`, on a release published from the web UI). Today a `v2.0.0` tag stops at its "Tag matches
  package.json version" step (package.json says 1.1.0 here, 1.1.1 on main), so nothing is published; but once step 7
  sets package.json to 2.0.0, the same tag publishes Electron arm64 + x64 builds of the 1.x shell under the 2.0 name.
  Before step 7 and any 2.0 tag: replace or gate that workflow (step 3).
  **Prepared on lane-n10 (not run on GitHub yet):** release.yml runs only for `v1.*` tags (push, a release published
  from the web UI, or a dispatch), and the new `release-native.yml` builds the native app for `v2.*` tags (step 3).
  Tick this box after step 3's dry run is green.

### Step 0: before starting

- [ ] Every 2.0 lane is merged on `v2-native` and VERIFIED: the core3 CI flake + CAP size rule (lane-core3f), Lane E2
  leftovers (built on `lane-e2`: three flaky tests, the open-items triage in `reviews/E2-triage.md`; its skeptic
  next), this lane (R) after its skeptic, and B1 / B2 above.
- [ ] Ryan's answers to `U9-review-list.md` are applied (each answered item: built, reviewed, merged) or moved to 2.0.x.
- [ ] Ryan's tier-1 answers: U9 list items 1–5 and 7 (release scope, Intel / old macOS, Electron's future, who
  builds, PANIC and the drone).

### Step 1: gates on the release commit

- [ ] CI `native-core` green on the commit (`build-test` macos-15 + ubuntu, `goldens`, `mac-check` incl. `selftest`,
  `sanitizers`): `env -u GH_TOKEN gh api repos/ryanmye/worship-rig/actions/runs?branch=v2-native`.
- [ ] `node test/run-all.mjs` on the cloud box with `node tools/cloud/gates.mjs` (every suite, one at a time;
  `PLAYWRIGHT_BROWSERS_PATH=/root/.cache/rig-pw`), incl. build-lint (Electron size, fails > 480 MB).
- [ ] Tier 1 on Ryan's Mac, all stages on that commit: `bash tools/mac/check.sh --rev <sha> --stage
  tools,core,probe,apple-mac,selftest,apple-sim` (install the iOS platform first so `apple-sim` runs). Record it under
  "Results" as Mac check #5.

### Step 2: build the Release app (Ryan's Mac or CI; the same signing as 1.x)

1.x is **ad-hoc signed and not notarized** (`build/afterPack.js` runs `codesign --sign -`; release.yml sets
`CSC_IDENTITY_AUTO_DISCOVERY=false`). 2.0 keeps that: `project.yml` has `CODE_SIGN_IDENTITY: "-"` and the hardened
runtime off. Notarizing needs a paid Apple Developer ID; that is a separate tier-1 decision, not part of 2.0.

One script does the build and the packing, on the Mac and in `release-native.yml` alike (lane N10; UNRUN as written):

```sh
bash native/apple/scripts/package-release.sh --clean [--expect-version 2.0.0]
#   build-core.sh --mac-only, xcodegen, xcodebuild WorshipRig-macOS -configuration Release CODE_SIGN_IDENTITY=-
#   ARCHS=arm64 into native/apple/build/dd-release; then codesign --force --deep --sign - (as afterPack.js) and the
#   gates below; then native/apple/build/release-dist/: Worship-Rig-arm64.zip (ditto), Worship-Rig-arm64.dmg (hdiutil
#   UDZO, with an Applications link), SHA256SUMS, release.json, release-summary.md, app-path.txt
bash tools/mac/check.sh --rev HEAD --stage selftest --app "$(cat native/apple/build/release-dist/app-path.txt)"
#   the self-test ("Self-test" above) on the Release app instead of the Debug one
```

The script fails (exit 1) unless: the bundle id is `com.ryanmye.worshiprig.native` and the version is a number (and
equals `--expect-version` when given; CI passes the tag's); the executable is arm64 only; `Resources/app/index.html`
is in the bundle; no `user-samples` / `sound-packs` / `pack.json` and no Apple or pack audio / instrument file
(`.exs .caf .aif(f/c) .m4a .wav .flac .ogg .sfz .aupreset .cst .pst .patch .band .logicx`) is anywhere in it, and every
file in `Resources/app` and `Resources/docs` is tracked in git (so a GarageBand conversion or a pack copied into `app/`
fails the build even as an `.mp3`; N10 skeptic F3); `codesign --verify --deep --strict` passes and `codesign -dv` says
`Signature=adhoc` with that identifier; the app is at most 480 MB, counted in KB as build-lint does (the 500 MB rule;
a warning above 400 MB); the app inside the zip and inside the mounted dmg verifies too.

- [ ] The Release configuration has never been built: fix what it shows (the Debug build is what CI and `check.sh`
  compile).
  - 2026-12-04, Mac mini, `package-release.sh` at f8f70cc2: built and packaged with every gate passing (2.0.0 (1),
    `Signature=adhoc`, app 95 MB, zip 76.8 MB, dmg 87.5 MB); `check.sh --stage selftest --app` on it: PASS, 78
    checks, 67.9 s. Not yet done: the AirDrop first-open on another Mac (below).
- [ ] `release-summary.md` says `Signature=adhoc`, identifier `com.ryanmye.worshiprig.native`, version 2.0.0, and an
  app size under 500 MB (estimate ~100 MB, not measured).
- [ ] Asset names stay `Worship-Rig-arm64.dmg` / `.zip`: 1.1's update check (`update-check.js` `pickAsset`) looks for
  exactly those (checked by `test/unit/release/release-workflows.test.mjs`). There is no `x64` file (the core is
  built arm64 only), so an Intel 1.1 install is shown the release page, not a download.
- [ ] Copy the `.zip` to another account or Mac through AirDrop and do the first-open steps (macOS 15+: Done › System
  Settings › Privacy & Security › Open Anyway). The README's wording must match what macOS 26 shows. (issue #1
  WALKTHROUGH item 5: this needs a real quarantined copy; a copy built or unzipped on the same Mac has no
  quarantine flag and opens at once, so it proves nothing. Check `xattr -l` on the copy shows
  `com.apple.quarantine` first.) Note the exact alert text, whether **Open Anyway** appears under Privacy &
  Security, and that the README's `xattr -dr` line also works.

### Step 3: the release workflow (cloud prepares, Ryan approves)

Prepared on lane-n10 (UNVERIFIED until it runs on GitHub; actionlint + shellcheck clean, and
`test/unit/release/release-workflows.test.mjs` evaluates every trigger and job `if:` per event):

- `release.yml` (Electron 1.x) runs only for `v1.*` tags: `push: tags: ['v1.*']`, and both jobs check
  `refs/tags/v1.` themselves because the `release: published` event (main's 261ea8d, folded in) and
  `workflow_dispatch` can't be filtered by tag. A branch dispatch is still a dry run. A 2.x tag, by any event, builds
  and publishes no Electron app.
- `release-native.yml` (the native app) runs on a `v2.*` tag push, on a `v2-native` push that changes the release
  files (`release-native.yml`, `package-release.sh`, `stage-licenses.sh`, `native/VERSION`, `tools/release/`), and
  on `workflow_dispatch` (inputs `publish`, `latest`, both off by default). Jobs:
  - `mac` (macos-15): `brew install xcodegen ninja`; `native/VERSION` must equal `project.yml` `MARKETING_VERSION`,
    and on a tag the tag (minus `v` and any `-pre`) must equal both (lane small2); step 2's `package-release.sh
    --clean`, which also fails unless `Resources/Licenses` holds LICENSE, LICENSES.md and every shipped third-party
    licence text byte for byte (LIC-F1, `stage-licenses.sh --check`; the `ipad` job checks its archive the same
    way); the self-test on the Release app
    (`check.sh --stage selftest --app`, fails the job); the release-notes preview; the summary (sizes, sha256,
    self-test JSON, whether the notes are final). Artifacts: `Worship-Rig-arm64.dmg`, `Worship-Rig-arm64.zip`,
    `release-native-meta` (SHA256SUMS, release.json, release-summary.md, release-notes-preview.md),
    `release-native-logs`.
  - `ipad` (macos-15, `continue-on-error`, never needed by `release`): `build-core.sh` (macOS + iphoneos), xcodegen,
    `xcodebuild archive` of `WorshipRig-iPad`, Release, `generic/platform=iOS`, `CODE_SIGNING_ALLOWED=NO`. An
    unsigned archive (artifact `WorshipRig-iPad-unsigned.xcarchive.zip`, 7 days) proves the Release configuration
    compiles and links for a device; it is not installable. There is no export or `.ipa`: that needs a team id, and
    the iPad install stays Xcode with Ryan's Personal Team (step 5).
  - `release` (ubuntu): only when the run is a `workflow_dispatch` **and** `publish` is ticked **and** the ref is a
    `v2.*` tag **and** `mac` passed. It checks the files against the build's SHA256SUMS, makes the body with
    `tools/release/release-notes.mjs --require-final` (docs/release-notes-<version>.md without the banner, "Editor's
    notes" and editor comments, links made absolute, a sha256 list; it refuses a file that is still a draft), and
    creates the release with the dmg, the zip, SHA256SUMS and the starter library (or attaches them to a release made
    earlier). With `latest` ticked it is the latest release (U9 item 3: "latest" makes every 1.1 install offer 2.0,
    Intel ones included, and the site's Download button, `/releases/latest/download/…`, serves it). Unticked, a plain
    `vX.Y.Z` tag is a **full release that is not latest** (2.x installs are offered it, 1.1 installs and the site's
    button are not), and an `-rc` / `-beta` tag is a **pre-release** (n9-skeptic S1); `latest` on an `-rc` / `-beta`
    tag is refused, before the build and again in `release` (RELPREP).

**The dry run** (publishes nothing; the orchestrator may start it with Ryan's OK, Ryan otherwise):

1. Until the 2.0 merge, `release-native.yml` is only on `v2-native`, and GitHub offers `workflow_dispatch` only for
   workflow files on the default branch. So the first dry run is the push of lane-n10 to `v2-native` (its files
   match the path filter). To run it again before the merge, push a change to one of those files, or (Ryan, tier 1)
   put `release-native.yml` on `main` alone: it does nothing there but wait for a dispatch or a `v2.*` tag.
2. Once the file is on `main`: GitHub › Actions › release-native › Run workflow › "Use workflow from" `v2-native`,
   `publish` unticked › Run. Or `gh workflow run release-native.yml --ref v2-native` (both inputs default off).
3. Find and fetch it: `env -u GH_TOKEN gh run list --workflow release-native.yml --limit 3`, then
   `gh run view <id> --log-failed` if red, and `gh run download <id> -n release-native-meta -D /tmp/rn` (add
   `-n Worship-Rig-arm64.zip` to fetch the app).

What to check on the run (and write under "Results"):

- [ ] `mac` green: package-release.sh passed every gate (version, arm64, adhoc, identifier, bundle contents, zip and
  dmg verify) and the **self-test passed** on the Release app ("Self-test: success" and the JSON with `"pass":true` in
  the summary; a failure is an `::error` "Release app self-test").
- [ ] Sizes in the summary / `release.json`: the app under **500 MB** (the gate fails above 480; a warning above
  400 MB), and the dmg and zip sizes for step 7's release notes and site.
- [ ] `release` was **skipped** (a branch or a tag push never publishes).
- [ ] `ipad`: green, or a warning with its reason (a red `ipad` doesn't block 2.0; note what it says).
- [ ] `release-notes-preview.md` reads right (step 7 makes it final).

**Publishing** is step 8 (tier 1, Ryan).

### Step 4: Mac hands-on (Ryan, about 40 minutes; after step 2's app)

Tier 2 parts A and B above, then these 2.0 items. Report as in Tier 2 ("How to report").

- [ ] 1. **MIDI keyboard in the app** (B1): the lamp lights, notes play, the pedal holds, Settings › Keyboards & MIDI
  lists the keyboard, Learn takes a knob.
- [ ] 2. **First launch with your real 1.x library**: quit 1.x, open 2.0, "Import your Worship Rig library?" ›
  Import; songs, setlists, MIDI Learn and theme as in 1.x. Confirm the Electron backups folder name
  (`ls ~/Library/Application Support`; `RigLibrary` scans `*/backups`).
- [ ] 3. **1.1.1 device settings** come over by themselves from this Mac's backups (touch curves, click, audio output).
- [ ] 4. **Song changes while holding notes** (Tier 2 A5) in the app, with **cue, then Go**: tap a chip (cued), Go,
  a footswitch on Next Song plays the cue, Prev clears it; a cold song shows "loading" until ready.
- [ ] 5. **Export and import** (B2, lane N3):
  - Settings › Export library: a **save panel** (a sheet on the window) with `Worship Rig library <date>.json`;
    Save writes it (open it in TextEdit: JSON). Cancel writes nothing and the app stays as it was. Save over an
    existing file: macOS asks Replace, then the file is the new one.
  - Edit › Library file › Export library and Export song, and the new layout's song menu › Export this song…: the
    same panel, names `<song>.rig-song.json`.
  - Settings › Import… opens a **file panel** (every file is offered: WebKit gives no type filter), pick the song
    file from above: "Imported 1 songs". Pick a library file: it imports (or offers its device settings, D11).
    Edit › Import… the same. The chart's Import file (Chord chart › Import, a ChordPro `.cho` / `.txt`) opens one too
    and imports.
  - **During a recording**: REC, then Settings › Export library › Save, then Edit's Export song › Save, then stop
    REC: the recording is one file in Music › Worship Rig that plays to the end (an export must never stop it), and
    the app never flashed or reloaded (held notes keep sounding through the panel).
  - A second Export while the panel is open does nothing (one panel at a time).
  - (n3-skeptic F1) Edit's Export library and the song menu's Export this song…: **Cancel** in the panel shows no
    "Library exported" / "Exported …" toast; Save shows it after the panel closes.
  - (n3-skeptic F2) A song whose name is very long and non-ASCII (paste ~120 characters of 你好 into its name):
    Export song suggests a name that still ends in `.rig-song.json` and saves.
- [ ] 6. **Recording**: REC, 30 s, stop; the WAV is in Music › Worship Rig and plays.
- [ ] 7. **Buffer size 64 / 128** and **Voices per sound 128** with a big pedalled chord: no clicks. Optional: time a
  large layered chord (data for raising desktop Auto later; Ryan kept it at 128, D5 follow-up).
- [ ] 8. **8 sounds**: Edit › Slots to 8; all 8 play and meter; Chrome on the same library says 5–8 are silent there.
- [ ] 9. **Scenes with Space / Echo / drone**: save two that differ in room and drone on / off; switch with a held
  chord: glides, no restart, no click. Easy Transpose moves the scenes' drone.
- [ ] 10. **MIDI Learn any setting**: right-click a Space send in Edit › Learn MIDI knob; the knob moves it with
  pickup; Revert undoes it.
- [ ] 11. **Chord chart**: import a ChordPro file, transpose follows, auto-scroll, A− / A+; ⌘+ / ⌘− reach the page.
- [ ] 12. **Themes**: all **eight** (not six) render in the app; colour-blind colours Red–green and Blue–yellow in a
  dark theme and in Sanctuary Day.
- [ ] 13. **PANIC / Esc / Lock**: Esc closes a menu then panics; ⌘. panics at once; Esc always panics on; Lock taps on,
  holds off. On a song with its drone on: one PANIC leaves the drone; PANIC twice quickly (also the button then
  ⌃⌥⌘P) fades it out without a click and its ON tile goes off; tap it on again; the next song plays its drone.
  With the full remote on a phone: after a double PANIC on the Mac its Drone tile shows off, one tap brings the drone
  back, and the song is not edited (Perform shows no change); one PANIC tap on the phone leaves the drone. A learned
  PANIC footswitch: stomp **once** (hold it a moment, then let go) and check the drone keeps going (release bounce).
- [ ] 14. **Sleep / wake and an audio device change** (headphones ↔ interface) while the app plays.
- [ ] 15. **The new layout** (Settings › Look › Perform view › Try the new layout): go through U9-review-list.md
  sections 2–9 and answer each numbered item:
  - [ ] Perform: 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 52, 53, 54
  - [ ] Song bank and Try it: 26, 28 (in the app now: item 29 sets up a pack)
  - [ ] MIDI Learn: 29, 30, 31, 32, 33
  - [ ] Edit: 34, 35, 36, 37
  - [ ] Settings: 38
  - [ ] iPad and small windows: 51, 39, 40, 41
  - [ ] Themes and colour: 42, 43, 44, 45, 46, 47
  - [ ] Esc: 48; design passes: 49, 50
- [ ] 16. **Native shell surface** (lane N0):
  - Settings › About shows `Version 2.0.0 (Mac app)`, a Build line and the Backups / Recordings folders, and no
    Electron or "Local server" row. No Settings panel says "In Chrome", "Chrome and the Mac app" or "mini panel";
    there is no Mac category (it comes with menu-bar mode / shortcuts / the update check); Look ends with
    "Low-resource mode". Library & Backup › Back up now says "Backup saved" and a new `rig-*.json` is in
    `~/Library/Application Support/Worship Rig Native/backups`.
  - Reload with notes held: hold a chord with the pedal down, then reload the page (Develop › Reload Page with the
    Debug build, or Settings › My Samples › Reload when it shows): nothing keeps sounding after the reload, the
    drone (if on) keeps going, and a recording that was running is closed in Music › Worship Rig and plays.
  - ⌘. ⌘E ⌘R ⌘⇧F still work (the page handles them until the menu binds them, lane N5): each acts once.
  - MIDI that starts late: quit the app, unplug the keyboard, open the app, plug it in while the lamp says
    "Starting…" or "Waiting…": it connects without a reload (the first-listen retry only shows if CoreMIDI is slow;
    nothing to force here, note it if the lamp ever stays on "Starting…").

- [ ] 29. **Patch packs and the Song bank in the app** (lane N1; was a second "16" until RELPREP). Copy one of your
  real packs (or the `docs/patch-packs.md` example) into `~/Music/Worship Rig/Samples/`, with a bank pack (`pack.json`
  `"mode": "bank"`) and an auto pack; a folder name with a space and an accent if you have one. Open the app: the auto pack's songs are
  at the end of the library (once: quit and reopen, no duplicates); Settings › Sounds & Samples shows "Folder:
  …/Music/Worship Rig/Samples" and "n ready-made songs"; Song bank › Try it plays one, Keep adds it. Add a song file
  while the app is open, Rescan: it appears. With Chrome (1.x server) on the same folder, the same songs come in with
  the same ids (no second copy when you import a Chrome library backup into the app). A pack song that uses a My
  Samples instrument plays that part too (lane N2, item 18).

- [ ] 18. **My Samples sound in the app** (lane N2):
  - Your real packs (made by 1.x's Import from GarageBand / Logic… or the CLI) in `~/Music/Worship Rig/Samples/`:
    open the app with **no re-import**. The instrument picker (Edit › a slot, the v6 strip) has a **My Samples** group
    with each pack's instruments; Settings › Sounds & Samples says "n sample instruments in the instrument picker
    under “My Samples”". Play each: m4a packs (afconvert) and mp3 packs (ffmpeg) both sound (m4a goes through the
    shell's host decoder, `rig_apple_decode_file`: never run on Linux), with the same level and attack as in 1.x.
  - A pack folder with a space and an accent in its name plays (the manifest the app writes holds absolute paths).
  - Copy a new pack in while the app is open, Settings › Rescan: "n sample instruments ready in My Samples", it is in
    the picker at once, it plays; **no Reload button** appears. Remove it, Rescan: gone from the picker.
  - Settings › Sounds & Samples › **Open folder** opens Finder at `~/Music/Worship Rig/Samples` (on a Mac without
    that folder: it is created with a README.txt). "Open the GarageBand guide" opens `garageband-import.md` in the
    Mac's app for `.md` files (no blank window, the app page stays). Library & Backup › **Open backups folder**
    opens `~/Library/Application Support/Worship Rig Native/backups`. After a recording, the toast's **Show**
    reveals the WAV in Finder.
  - A bank song whose slot is a `user:` instrument (item 29) sounds in Try it; its pack shows no "will not sound"
    error. A pack song naming an instrument you don't have says so in Settings' pack errors.
  - Quit and reopen with 20+ packs: the window shows within about a second (the launch scan runs before the page
    loads, capped at 3 s; Console shows "My Samples scan took longer…" if it ever runs over).

- [ ] 17. **Touch on your Roland FP-10** (lane TOUCH, D43; CONTRACT_CHANGES "TOUCH (D43)"). Settings › Keyboards &
  MIDI › Your keyboards › FP-10 › Touch…:
  - Play a few notes: "Last note: n → plays m" follows, and the bars under the curve fill in (your last 200 notes).
  - **Key Touch Light vs Medium** (the FP-10's own Key Touch setting; its manual gives the button combination):
    play the same soft / loud phrase on each and watch the bars. Which one sends 127 on your hardest notes? Keep that
    one for the steps below.
  - **Calibrate…**: the five steps (silence, p, mp, f, fff), six notes each. Does the result say "full level from"
    a velocity above your fff, and do notes harder than your fff still get louder?
  - **Dynamics**: try 30, 45 and 60 dB with a piano (past 30 dB the span grows downwards only, as in 1.1.2: the
    hardest notes stay as loud as at 30 dB). Are soft notes quiet enough now, and do medium notes need the master
    raised at 60 dB (velocity ≈ 96 plays 7.5 dB quieter there)? A 1.1.2 backup with Range 6× should sound the same.
  - **A community FP-10 curve**: paste `Velocity = [0, 1, 18, 32, 50, 108, 127; 0, 0, 30, 57, 84, 127, 127]` (or
    one from the Pianoteq forum) into "Pianoteq text", Use pasted. Compare it with your own calibration; Copy writes
    the text back out (paste it into a note to check it reads the same).
  - Back to standard: the keyboard plays as before.

- [ ] 19. **Menus, quit and keep-awake** (lane N5; CONTRACT_CHANGES "N5"). Supersedes item 16's "⌘. ⌘E ⌘R ⌘⇧F still
  work" line: the menu owns them now.
  - Every menu item once: Worship Rig › Settings… (⌘,) opens Settings; **Rig** › Panic, Fade Out All, Next / Previous
    Song (the titles only show ⌘→ / ⌘←), Perform / Edit, Record, Restart Audio, Open My Samples Folder (Finder),
    Rescan My Samples (the toast), Import Latest Backup… (names a `rig-*.json` and its date; Import replaces the
    library, Cancel changes nothing); **View** › Reload Window (while recording it asks first), Enter Full Screen;
    **Help** › Open README (GitHub), Importing GarageBand Sounds, Open Recordings / Backups Folder (Finder);
    File › Import Library Backup… (⇧⌘I).
  - **No shortcut acts twice**: ⌘R once starts and once stops a recording; ⌘E once toggles Perform / Edit (also with
    the cursor in a text field: the menu acts, as 1.x); ⌘. panics; ⌘⇧F fades out; ⌘→ / ⌘← change the song but move the
    cursor inside a text field. Holding ⌘R or ⌘E acts once (repeats are ignored). The Edit menu has no Find submenu
    (removed so ⌘E is ours) but has Spelling and Grammar, Substitutions, Transformations and Speech: select a song
    name and try Speech › Start Speaking and Transformations › Make Upper Case (note any item that does nothing);
    Cut / Copy / Paste / Undo work in a song name.
  - **Quit while recording**: REC, then ⌘Q: "A recording is in progress." Cancel keeps recording; ⌘Q again › Stop
    Recording and Quit: the app quits, the WAV in Music › Worship Rig plays to the end, and a new `rig-*.json` is in
    `~/Library/Application Support/Worship Rig Native/backups` (after an edit; a pristine library writes none). The
    same with the window's red close button (the window may go first; Cancel brings it back, and so does a Dock
    click after a Cancel).
  - Close the window (not recording): the app quits. Minimise it, click the Dock icon: it comes back.
  - **Display stays on**: `pmset -g assertions | grep -i "worship"` shows "Worship Rig" (PreventUserIdleDisplaySleep)
    while the app runs; Settings › Remote on adds "Worship Rig remote" (PreventUserIdleSystemSleep), off removes it.
    Leave the app open 15 minutes with no input (Energy settings shorter than that): the display does not sleep.
  - Minimise the window for a minute while a song plays: the sound is unaffected; restored, the meters move again
    (rig:window-visible). With the remote on, phone commands keep working while minimised and with the screen locked.
  - **Full remote**: its checks are items **19a** (switch-on, about 17 minutes) and **19b** (the rarer checks, for a
    later sitting), below (switch-on review B, native/docs/reviews/remote-switchon-b.md).
  - With the 1.x Chrome page open (`npm run serve`), launch the app: "Worship Rig is also open in Google Chrome."
  - Release build only: `defaults write com.ryanmye.worshiprig.native RigInspectable -bool true`, relaunch: Safari ›
    Develop › this Mac lists the page.
- [ ] 19a. **Full remote: switch-on** (about 17 minutes; switch-on review B's plan, adapted to what is built;
  REMOTE-FULL, D49, D52). You need the Mac, your iPhone (Safari) and your laptop on the same Wi-Fi. A laptop private
  window counts as a third device (it has its own pairing). Note anything that differs, with the step number.
  1. **Switch on (1 min).** Settings › Mac › Remote: Remote on, then Full remote (beta) on. Scan the QR with the
     iPhone's camera; it opens in **Safari**.
     - Look for: the full page (a header with PANIC; tabs Play · Setlist · Chart · Edit · More) and "Control".
     - Note the load time and anything unstyled or missing. If Safari shows the basic page instead, note the iOS
       version (the full page needs iOS 17.5 or later).
  2. **Full access (2 min).** On the iPhone tap the **Control** badge (it should open Device; if it doesn't, use More
     › Device, and note it: review B B1), then ask for Full access.
     - At the Mac (Settings › Mac › Remote, or the banner's Open) the card says "<phone> asks for full access." with
       three numbers, each reading "Allow full access", and "Picking the number gives: Full access".
     - Pick a **wrong** number first: the phone is told, and asking again at once waits about 30 s.
     - Then pick the right one: the badge turns brass "Full access" and the Devices row says so.
  3. **Play (2 min).** Next twice, then move a fader. The Mac follows within about ¼ s and toasts "Edited from
     <phone>". Hold Revert on the phone: the fader goes back on both.
     - Rotate the phone: the tabs go down the left, and PANIC and the faders stay on screen.
  4. **Edit (2 min).** Edit › an instrument › More… › Tone EQ. Drag a point on the curve (not the number field): the
     Mac's EQ moves. Hold a chord on the Mac: the spectrum shows behind the curve on the phone.
  5. **Notes and the iOS keyboard (1 min).** More › Notes: type two lines and they appear in the Mac's Notes. With
     the iOS keyboard up, check that **PANIC is still on screen and tappable** (views review N9).
  6. **Laptop (2 min).** Open the address on the laptop and pair (the code is in Settings). Ask for full access,
     allow it at the Mac, and check the layout (the rail plus the Mac layout).
     - Import a `.cho` file into a song that is **not** playing: it appears on the Mac.
     - Press ⌘. (PANIC), ⌘→ (Next) and ⌘E: say whether Safari or Chrome swallowed any of them (views review N8).
  7. **Lock (1 min).** On the phone tap Lock: the Mac is locked, and the phone keeps working. On the laptop press
     "Drop full access": it says Mac locked · PANIC only, its Next is greyed, and PANIC works. Unlock from the phone.
     - Then ⌃⌘Q the Mac's screen: the laptop (Control) can only PANIC, and the phone still edits. Unlock the Mac.
  8. **Helper, D52 (3 min).** In a laptop private window open the address and type the code the **phone** shows
     (Device › Pairing code). Ask for **Full access**.
     - On the phone a request card shows. Tick "Charts & notes only" if it isn't, and pick the number the private
       window shows: it becomes "Charts & notes", and the Mac toasts "Allowed by <phone>: <guest> has charts & notes".
       Settings' Devices row for the guest says "allowed by <phone>", and the phone's row lists it.
     - (The Mac's own card does the same: its "☐ Charts & notes only" turns "☑" with an accent look, and every number
       then reads "Allow charts & notes".)
     - In the private window, Chart › Edit chart… on the **playing** song, change a line, Save (D56). The private
       window asks "This song is on the Mac’s screen now. Update it live?" with Update and Cancel.
     - Tap **Cancel**: nothing changes on the Mac, and the editor still has the text. Save again and tap **Update**:
       the Mac's chart changes in place at once, and the Mac toasts "Chart updated by <guest>" (note whether the toast
       covers the song name or key, review B N9). There is no chooser on the Mac or on the phone.
     - Turn Lock on and do the same: Update still writes it at once (D52/S5, D56). Notes typed in the private window
       never ask.
     - **History (D55, 2 min; added at the handoff, thread 7335808245 §5.1).** The playing song now has more than one
       chart version, so its chart view on the **Mac** shows a **History** button (Lock off for this part).
       - Open it. The versions read "<who> · <when>": the guest's edit and "this Mac". Tap each to preview it.
       - **Undo**: the Mac's chart goes back one version, and the phone's and the private window's charts follow.
         **Redo** brings it back.
       - Pick the oldest version and **Restore this version**. It becomes the newest version, and Undo steps back
         from it.
       - On the **phone** (Full access), Chart › History shows the same list. Undo there on the playing song asks
         "Update it live?" (D56). Cancel changes nothing. Update steps the Mac's chart.
       - Perform Lock on: the Mac's History is frozen, as chart edits are. A song with only one version shows no
         History button.
  9. **Remove and Forget (1 min).** Remove the private window at the Mac: it says so and doesn't re-pair after a
     reload. Then Forget phones: the phone and the laptop say so.
  10. **Wi-Fi drop (1 min).** Pair the phone again (and allow it). Turn its Wi-Fi off for about 10 s, then on: it
      shows "Connecting…", then it is back. Say whether it still had full access (it should, unless its address
      changed: then it pairs again, O4).
  11. **Full remote off, and an update (1 min).** With the phone on the page, switch Full remote off: the phone should
      land on the basic page, not "not found" (review B S3). Switch it on again and pair again.
      - The next time a new build is installed while a phone is on the page: it reloads into the new build and asks
        for the code (trust is never saved). Note whether it says why (review B N6).
  12. **Awake.** `pmset -g assertions | grep -i worship` lists "Worship Rig remote" while the remote is on, and not
      after Remote off.
  13. Quit with a trusted phone, relaunch: the phone has to pair and be allowed again (D49).
- [ ] 19b. **Full remote: the rarer checks** (a later sitting): item 19's full-remote text from before switch-on review
  B, unchanged. The switch, the main Allow, Edited from and the D52 helper flow are in 19a too; here they have their
  finer points (the times, `<b>Test</b>` names, Make charts / Make control, "Phones can approve" off and its question,
  the Mac cap, the chip's other states, the screen lock with another app in front, in menu-bar mode and at launch,
  the basic page under the screen lock, 15 minutes trusted under the screen lock, the APFS curl matrix).
  - **Full remote, trusted under screen lock** (busv2-review round 4 S4-2; only once the full page is wired, §9 step
    8 of REMOTE-FULL; manual: it needs the real screen lock): pair a phone on the full page, Allow it at the Mac
    (Settings › Mac › Remote), lock the Mac's screen (⌃⌘Q) and leave it locked 15 minutes. Then from the phone move a
    fader and rename a song. Look for: both apply (the phone shows no "busy" / rate-limited), and on unlock the Mac
    shows the change and an "Edited from" toast. A control phone's Next / PANIC work too; its edits stay refused.
    Since lane PL8's host fix (item 42) the remote keeps the locked Mac's page on time, so a trusted phone's edits
    should never be refused as busy here. Before it, the same governor refused the SetFlow plugin's acts on a locked
    Mac (PL8's gate); phones were not measured.
  - **Full remote: Mac wiring** (REMOTE-FULL §9 step 8; CONTRACT_CHANGES "Full remote: Mac wiring (step 8)"; once the
    full page exists, step 5). Settings › Mac › Remote:
    - **Full remote (beta)** is off on a fresh install. Remote on, then Full remote on: phones already paired have to
      pair again (the server restarted); `pmset -g assertions` still lists "Worship Rig remote" (and drops it only when
      the remote goes off).
    - **Allow** (Ryan 2026-11-29: the 'pick' card): on the phone ask for full access. The Mac shows a card "<phone>
      asks for full access. From 192.168.…", "Which number does the phone show?" and three two-digit numbers, one of
      them the phone's (the Mac does not show which), and a banner if Settings is closed ("…: Settings › Mac › Remote",
      Open); with Lock on the banner says "unlock, then Settings › Mac › Remote". The numbers and Not now are greyed
      for about a second after the card appears. Pick a **wrong** number: nothing is allowed, Settings says it isn't
      the number on the phone, and the phone may ask again only after a wait. Ask again, pick the phone's number: the
      phone shows Full access, the Devices row says "Full access · <address>". Double-click the number on a card that
      just appeared: nothing is allowed twice. The three numbers stay in the same order while the card is open.
    - **Times** (Ryan 2026-11-29): each Devices row has "last seen …"; a Full access row also "full access since …
      · ends in …" (hover: 12 h without use, or 24 h after Allow, whichever comes first). Leave Settings open a
      minute with the phone idle: "last seen" moves on (it is read again every 30 s). Use the phone: it goes back to
      "just now" within 30 s.
    - **Not now**: the phone is told; asking again at once waits (cooldown). **Make control** drops it back, still
      paired. **Remove**: the phone is told and has to enter the code again (it must not re-pair by itself). A phone
      on the basic page is listed under "Basic page · <address>" with Remove.
    - **Names**: name a phone (or rename it on the full page) `<b>Test</b>`: Settings, the banner, the toast and the
      Revert line show the text literally.
    - **Screen lock** (the notifications are [U]): with a control phone (paired, not allowed) lock the screen
      (⌃⌘Q): within a second its Next is refused (Mac locked) and PANIC still works; unlock: Next works again. With a
      trusted phone both keep working. Note any delay.
      - remote-mac-skeptic B1: with Full remote on, a phone on the **basic page** (`/basic/`, or today's `/`) shows
        "Mac locked" while the screen is locked, its Next and drone are refused and PANIC works. With Full remote off
        the basic page is exactly as before (D34): it keeps working under the screen lock.
      - S1: the same with **another app in front** (click Finder, then ⌃⌘Q) and in **menu-bar mode with the window
        closed**: the phone's Next is refused within a second, not only after the unlock. Note any delay.
      - S2: **launch while locked**: lock the screen, then over ssh `open -a "Worship Rig"` (Remote and Full remote left
        on): a control phone that pairs is refused Next until you unlock. Also run `python3 -c 'import Quartz;
        print(Quartz.CGSessionCopyCurrentDictionary())'` over ssh once locked and once unlocked: the key
        `CGSSessionScreenIsLocked` should be 1 while locked and absent while unlocked (what RigBus assumes; note what
        it prints). The self-test's `remote-session-lock` line reports what the app read at launch.
      - Switch-on A N2: **activate while locked**: with the screen locked and the app running, over ssh
        `osascript -e 'tell application "Worship Rig" to activate'`: a control phone's Next stays refused (the app
        becoming active no longer counts as an unlock) until you really unlock.
    - **D52 Charts & notes** (Settings › Mac › Remote): on a phone ask for **Charts & notes**: the card says "<phone>
      asks for charts & notes." with the three numbers; pick the phone's: the row says "Charts & notes · <address>"
      with Make control (no Make charts). On a second phone ask for **full access** and press "Charts & notes only"
      before picking: it gets charts & notes. On a full-access row, Make charts drops it to Charts & notes.
    - **D52 phone approval**: with "Phones can approve requests" on (the default; it stays as set after a relaunch),
      a third phone asks; on the full-access phone (allowed here at the Mac) its request shows; approve it there with
      the number the asking phone shows: the Mac toasts "Allowed by <phone>: <guest> has …", the guest's row says
      "allowed by <phone>", and the approving phone's row lists it ("Allowed by this phone: … Removing <phone> also
      ends what it allowed"). Remove the approving phone: the guest drops to Control too, and the Mac toasts "<guest>
      lost access: <phone> was removed or timed out". Switch "Phones can approve" off while a guest has access: the
      Mac asks first ("This ends access given by phones (1 device)"); Keep on changes nothing, Turn off drops the
      guest and toasts "Phones can approve was turned off: <guest> lost access".
    - **D52 Mac cap** (REVIEW-7): allow a phone "Charts & notes only" at the Mac: its row says "Mac: charts only";
      a full-access phone's Allow to full access for it is refused on that phone; the Mac's own Allow to full still
      works and the cap goes.
    - **D56 Update it live?**: while a song plays, have the charts phone change its chart and press Done. The phone
      asks "This song is on the Mac’s screen now. Update it live?" Cancel changes nothing. Update changes the Mac's
      chart at once, in both layouts (Settings › Look › Try the new layout), with the toast "Chart updated by
      <phone>" and no chip. The same holds under Lock and the screen lock, and for History's Undo / Redo / Restore on
      that song. A chart of another song never asks.
    - **Edited from**: move a fader on the trusted phone: one "Edited from <phone>" toast (not again within 30 s for
      that song), and "Last change from <phone>" over Revert. Hold Revert on the Mac, or change songs: the line goes.
    - Quit with a trusted phone, relaunch: the phone has to pair (and be allowed) again: trust is never saved (D49).
  - **Full remote, static route on APFS** (round 5 S5-3; once step 8 calls `rig_remote_set_static`): with the remote
    on, from a laptop on the same Wi-Fi, for each PATH run
    `curl -s -o /dev/null -w '%{http_code}\n' http://<Mac>:<port>/v/<build>/PATH`: `js/store.js` (200), then
    `JS/store.js`, `js/STORE.js`, `js/Engine/audio.js`, `js/engine/audio.js`, `js/Native-Shell/40-bus.js` and
    `js/Engine-Bridge/bridge-engine.js` (all 404). Look for: every case variant is 404 (APFS is case-insensitive; the
    server refuses whatever `realpath` resolves to another name), and `curl -sI …/v/<build>/icons/icon.svg` shows
    `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox` (N5-1).
- [ ] 20. **Two keyboards, one layer each** (lane KBD, D42; CONTRACT_CHANGES "KBD (D42)"). FP-10 and Keystation
  both plugged in; Settings › Keyboards & MIDI › **All inputs**. The pedal on the FP-10 only.
  - Edit › a song with piano + pad: piano › Range (new layout) or Where it plays (old) › **Played from**: Keyboard
    FP-10; pad: Keystation. Chrome on the same library shows no Played from row (and plays both from either).
  - Each keyboard plays only its own layer; a layer left on Any keyboard plays from both.
  - **The same note on both keyboards**, on a layer set to Any: hold C on the FP-10, press and let go of the same C on
    the Keystation: the FP-10's C keeps sounding (it never cuts itself off), and lets go when you let go of it.
  - **The pedal, one pedal** (D50, lane KBD2; CONTRACT_CHANGES "KBD2 (D50)"): the pedal on the FP-10 only, the
    Keystation with nothing in its pedal jack. Quit and relaunch Rig first (the pedal memory is per app launch).
    FP-10 pedal down, play and let go of a pad chord on the Keystation: **the FP-10's pedal holds it**, as it holds
    the FP-10's piano; lift the pedal: both stop together. The same with a layer on Any played from the Keystation.
    Then press the Keystation's octave / transpose buttons and replug its USB, and try again (kbd2-skeptic). **If
    the FP-10's pedal ever stops holding the Keystation's notes**, the Keystation sent a pedal message by itself (at
    connect or from a button): say when, since Rig then treats it as having its own pedal until a relaunch.
  - **The pedal, two pedals** (D50): plug a second pedal into the Keystation (or, without one: skip, and say so).
    Press and lift the Keystation's pedal once (now Rig knows it has one). FP-10 pedal down, Keystation pedal up:
    a pad chord on the Keystation stops when you let go of its keys, the FP-10's piano rings. Keystation pedal down
    too: the pad chord rings; lift **only the Keystation's** pedal: the pad stops, the FP-10's piano still rings;
    lift the FP-10's: the piano stops.
  - **Two pedals, one shared note** (D50 amendment, lane KBD3): both pedals known as above, a pad on Any. FP-10
    pedal down, Keystation pedal up; hold the same C on both, let go of the FP-10's C, then the Keystation's: **the
    pad's C rings** (the FP-10's pedal still holds it) and stops when you lift the FP-10's pedal. Both pedals down,
    the same C on both, let go of both: it rings until the **last** of the two pedals is up, in either lift order.
  - **Pedal memory over a re-plug** (D50): with the two pedals as above, unplug the Keystation's USB and plug it back
    in, then FP-10 pedal down and a Keystation chord: it is still not held by the FP-10's pedal (Rig remembers the
    Keystation has a pedal, by its name). Known: moving your one pedal from one keyboard to the other mid-session
    leaves the first keyboard "with a pedal" until you relaunch (its notes then aren't held by the other's pedal).
  - **Settings › Keyboards & MIDI › Sustain pedal › Reversed** (if your pedal needs it): with it on, the one-pedal
    and two-pedal checks above behave the same.
  - **Preview from the screen** (D50, Ryan: "Play every layer"): in that song, the on-screen keyboard and the
    computer keys play every layer, the piano set to the FP-10 and the pad set to the Keystation included (Edit can
    audition any layer from the bottom keyboard); they use their own touch, not the FP-10's. With the FP-10's pedal
    down they ring on too (the on-screen keys have no pedal of their own until you use the on-screen pedal or
    Space).
  - With every layer on Any (no filter in the song), every pedal holds every note, as in 1.x and before D50.
  - **Unplug the Keystation** while holding a pad chord on it: the chord stops; the FP-10 keeps playing. Rig says
    once "Keystation … isn't connected, so the layers set to it play from any keyboard", and the pad now plays from
    the FP-10. Plug it back in: the pad plays only from the Keystation again (no restart).
  - **Channel**: if the Keystation can send on another MIDI channel (its own setting), set the pad's Channel to
    that channel: only notes on it play the pad.
  - Settings › Keyboards & MIDI back on **First**: Rig says it listens to one keyboard and the layer set to the
    other plays from any keyboard (the song is never silent).
  - A song with every layer on Any sounds and holds exactly as before (2.0 without KBD).
- [ ] 20a. **Mono bass under a busy pad** (lane MONO; CONTRACT_CHANGES "MONO: mono line after a stolen voice"). A song
  with a Bass layer set to Single note (lowest) and two or three pad / piano layers; Settings › Sound › Total voice
  limit **128**. Hold a low bass key with the left hand, pedal down, and play fast runs over many notes with the right
  hand for about 10 s, so the voice limit fills (the held bass note is the oldest voice, so it is the first taken).
  Still holding that key, press a **lower** bass key: it must sound at once, and letting it go glides back to the first
  key. Before the fix it stayed silent until you let go of every bass key. A lead layer on Single note (highest) the
  same way, pressing a **higher** key.
- [ ] 21. **Multiple outputs on your audio interface** (lane OUT, D42; CONTRACT_CHANGES "OUT"). Needs an interface
  with 4 or more outputs, with something listening to 3–4 (headphones on a monitor out, or a second pair of speakers /
  a mixer). Settings › Audio › Output = the interface.
  - **First, with nothing routed** (every layer, the drone and the click on Main): the music still comes out of 1–2
    only, exactly as loud as before 2.0's outputs, and 3–4 is silent. (Rig now opens every output of the interface,
    up to 16, instead of 2; an interface whose main pair isn't 1–2 in Audio MIDI Setup › Configure Speakers would show
    up here.)
  - Settings › Audio shows **Output names** with one row per extra pair (Out 3–4, Out 5–6, … as many as the
    interface has). Name Out 3–4 "Pads to FOH"; the Edit pickers then say "Out 3–4: Pads to FOH".
  - Edit › a pad layer › **Output** = Out 3–4. Hold a chord: the pad comes out of 3–4 only, with its reverb and echo
    (its tail rings on 3–4 after you let go); the other layers stay on 1–2 with theirs. Rig's own level meter still
    moves with the pad (it shows the whole mix).
  - Switch to a song where that layer is on Main while the pad still rings: the old pad's tail stays on 3–4, the new
    song plays on 1–2 (also when both songs use the same pad sound). Back again: the pad goes to 3–4 at the switch.
  - Switch to a song with a layer on 3–4 and play it **straight away**: the first chord on 3–4 is as loud as the
    next ones (no swell in over the first quarter second).
  - Edit › Drone › **Output** = Out 3–4: the drone moves there with its own reverb.
  - Settings › Click › Click output: the list shows every pair; pick Out 3–4 (and Out 5–6 if you have it): the click
    plays there only.
  - Unplug the interface (or pick the built-in output): everything plays on the Mac's speakers, with one message
    "This audio output has no Out 3–4…". Plug it back in and pick it: the layer is on 3–4 again.
  - Activity Monitor: CPU with a layer on 3–4 vs everything on Main (the extra pair costs about one more set of
    effects; the CONTRACT_CHANGES "OUT" numbers are from the Linux box).
- [ ] 22. **Menu-bar mode and Open at login** (lane N7; docs/menubar-mode.md "Native side: as built"; CONTRACT_CHANGES
  "N7"). Item 21 is lane OUT's.
  - Settings › Mac › Menu bar shows Menu-bar mode, Menu-bar songs, Low-resource and Open at login (no "mini panel").
    **Keep in the menu bar** on: the Worship Rig icon appears in the menu bar (the 1.x icon, light or dark with the
    bar).
  - **The menu**: right click (or ⌃-click) the icon: "Now: <song>  (<key>)" (no memory line: Ryan 2026-11-29), the
    menu-bar songs with the current one checked, Previous, Next, Panic (all notes off), Low-resource mode, Open
    Worship Rig, Quit Worship Rig. Click a song: the app switches to it; Next / Previous step the songs (they wrap); Low-resource mode toggles
    (the check mark follows). Open the menu again: it shows the new song. A song name with an emoji family (👨‍👩‍👧)
    shows whole.
  - With "Automatically hide and show the menu bar" on, or a full-screen app's Space in front: no "icon hidden"
    toast (n7-skeptic S2).
  - **The popover**: left click the icon: the panel opens right under it (320×440, with macOS's popover frame
    around the card; note anything clipped). Mode buttons, master fader, drone and key, Fade, Panic (hold), Rec, Eco,
    Open all act at once; the status line shows audio and MIDI. Click elsewhere, press Esc, or click the icon again:
    it closes. The theme follows Settings › Look.
  - **Close hides, sound on**: hold a pad, close the window (red button or ⌘W): the sound keeps playing, the
    **Dock icon goes**, and a new `rig-*.json` is in the backups folder (after an edit). Open Worship Rig (menu, the
    popover's Open, or open the app again from Finder): the window and the Dock icon come back. Minimise the window:
    the Dock tile stays.
  - **Hidden for an hour** (finding 9): close the window with a song playing and the popover closed; after an hour,
    open the popover: it shows the right song at once; switch modes from it and from the menu several times, press
    the global shortcuts if N8 is in: every press acts once and at once, nothing missed or doubled, no audio drift.
    Note any delay you can feel.
  - **Quit from the menu while recording**: REC, close the window, Quit Worship Rig: "A recording is in progress."
    (the alert may come up without the window); Cancel keeps recording; Quit again › Stop Recording and Quit: the WAV
    plays to the end.
  - **A full menu bar** (L-30): with many menu-bar items (or a narrow screen), turn the mode on: if the icon has no
    room, one toast says the icon is hidden and Settings › Menu bar shows the note; Rig › Show Worship Rig and Rig ›
    Open menu-bar panel still work (the panel then opens at the top right). ⌘-drag the icon into view once: it stays
    there after a relaunch.
  - **Open at login**: switch it on (if macOS asks, System Settings › General › Login Items opens: the switch turns
    off and Settings says to allow Worship Rig there; allow it, then switch it on again). Log out and in, or restart: the app starts
    **with no window and no Dock icon**, only the menu-bar icon (with the mode on), and the sound is ready. Report
    whether the window flashed up first. With the mode off it starts with its window. Switch Open at login off: the
    item is gone from Login Items.
  - Turn Keep in the menu bar off: the icon goes, the window stays; closing it now quits the app (N5).
- [ ] 23. **A fuller custom touch on the FP-10** (lane TOUCH2, D48; CONTRACT_CHANGES "TOUCH2 (D48)"). Settings ›
  Keyboards & MIDI › Your keyboards › FP-10 › **Touch…** (item 17's curve, or a pasted community curve, in place).
  - **Shape**: Lighter ↔ Heavier at ±25 %: a medium note gets clearly louder / softer, the hardest notes still reach
    full. Squeeze 30 %: soft and loud come closer (worship pads under a piano). Spread: the opposite. **Silent
    below** about 10: the lightest grazes of a key make no sound (no ghost notes). **Loudest** 110: fff chords stop
    driving the master as hard. **Reset shape** brings the points back as they were. Say which of the four you
    would keep and where.
  - **Key balance**: pick a key that sounds hotter than its neighbours (play it: the strip marks it), lower it a few
    steps, play the run again. **Even out…**: play every key once at one medium strength (as evenly as you can,
    the whole keyboard), Done, look at the dashed bars (FP-10 keys are said to be even: if the suggestion is mostly
    ±1–2, that's noise from the playing, so press Discard), Keep / Undo. **Black keys** ±: do the black keys feel
    heavier than the white on the FP-10?
  - **Saved curves**: Save this curve as "FP-10 light", turn Key Touch on the FP-10 to Heavy and make a second one,
    switch between them with Use; Copy as text and paste it into Pianoteq (if you have it): it reads it as is.
  - **Fixed**: on at 100, every note the same; off: the curve comes back. Edit › an organ or pad layer › Response
    (old) / Touch (new layout) › **Fixed** › **Plays at** 70: that layer stays at one level while the piano follows
    your touch. A song saved before this build with a Fixed layer sounds as it did (100).
  - Nothing set (a fresh keyboard): plays exactly as with item 17.
  - (touch2-skeptic) With **Silent below** on and a Fixed pad layer: a graze under the cut-off is silent on the pad
    too (no note is sent). Say if a Fixed layer should sound on every press instead. Pianoteq: the copied text can
    have decimals (e.g. 33.73): check it reads them. With the FP-10's own Transpose on, the key balance follows the
    note the FP-10 sends, not the key you press.
  - (TOUCH3, D51; CONTRACT_CHANGES "TOUCH3 (D51)") **Starter curves.** Write down the name the FP-10 shows in the
    Your keyboards row (USB, and over Bluetooth if you use it): "FP-10" or "Roland Digital Piano"? With a name that
    has "FP-10" in it and no curve of its own yet: (TOUCH3B, D60) plug it in **on Perform** (classic and the new
    layout): **no** toast. Open Settings: one toast "This looks like a Roland FP-10: start from its touch curve?";
    close Settings while it's up: it goes. Only once: Settings again, unplug / replug or relaunch shows nothing more.
    (On Edit, a first connection shows it at once, as before.) If
    the name is "Roland Digital Piano", there's no toast (several Roland models send it) and the Touch… editor says
    "Several Roland models send the name …: pick yours" instead: say which name you saw.
  - **Pick the FP-10 starter curve**: Touch… › **Start from a keyboard model** › Roland FP-10 › Start from it, with
    the FP-10's own Key Touch at **Medium** (what the poster used). Play soft, medium and hard: compare with
    Standard and with your own calibration; then the second FP-10 curve (its post doesn't say the Key Touch). Both
    are forum numbers made for Pianoteq, not checked on real hardware: say whether either is a better start than
    Calibrate… alone. **Undo** brings back the curve before; your Shape sliders and Key balance stay as they were,
    and with a slider off its middle "Shape is on" shows next to Calibrate….

- [ ] 24. **Global shortcuts** (lane N8; docs/menubar-mode.md "Native side: global shortcuts"; CONTRACT_CHANGES "N8:
  global shortcuts (native shell)").
  - Settings › Mac › Menu bar › **Global shortcuts** › Work in any app on. macOS asks for **no** permission. The rows
    show ⌃⌥⌘] ⌃⌥⌘[ ⌃⌥⌘P ⌃⌥⌘= ⌃⌥⌘- ⌃⌥⌘. ⌃⌥⌘, (symbols, not "Ctrl+Alt+Super"), and the line "macOS can't tell apps
    when another app … uses a shortcut" is there.
  - **From another app**: put Safari or Finder in front and press each one. ⌃⌥⌘] / [ step the setlist's songs (the
    sound switches, Perform follows), ⌃⌥⌘P panics, ⌃⌥⌘= / - move the master by 2 dB a press (two quick presses make
    4 dB), ⌃⌥⌘. / , step the scenes. Each press acts once. Say if the other app also reacted to any of them.
  - **Window closed in menu-bar mode** (item 22): the same presses act at once, and the popover shows the new song
    when opened.
  - **Test**: press Test on a row. It says "Press ⌃⌥⌘] in any app…". Press the keys and it says Works, without
    switching songs. Press nothing and after 5 s it says "Nothing came through". Esc cancels a test.
  - **Record a new one**: click a row's keys, press ⌃⌥⌘N. Meanwhile the old shortcuts don't act, and the new one works
    after. Esc while recording keeps the old one.
  - **A clash**: give one row a combination another app of yours uses (Rectangle, Raycast, a DAW). Say what the row
    shows (macOS is expected not to report it: the row stays plain) and what Test says.
  - **A non-US layout**, if one is at hand (System Settings › Keyboard › Text Input: add German). With German active,
    the shortcuts sit on the same physical keys as on a US keyboard: ⌃⌥⌘ü (the key right of P, where US has `[`) is
    Previous song and ⌃⌥⌘+ (where US has `]`) is Next song. Do both act? The rows still say ⌃⌥⌘[ and ⌃⌥⌘]: say
    whether that is confusing enough to want the German key caps shown. Record a new one with German active and press
    it again: it acts.
  - **1.x open too** (n8-skeptic N7): open 1.x with its shortcuts on, press ⌃⌥⌘]: both apps step a song (expected:
    macOS tells neither app). Quit 1.x, or turn its shortcuts off, before using 2.0's.
  - Off: the shortcuts do nothing, and the keys reach the app in front again.
  - Reload Window (View menu) with shortcuts on: they still work after the reload.

- [ ] 25. **Update check** (lane N9; CONTRACT_CHANGES "N9: update check (native shell)" and "N9 review fixes"). On the
  Release app from step 2 (a Debug build says "Update checks run in the installed Mac app.").
  - **What 2.x users are told about (n9-skeptic S1, fixed in release-native.yml):** the 2.x check skips GitHub
    pre-releases. An unticked plain `vX.Y.Z` is now published as a full, non-latest release, so 2.0.x installs hear
    about it and 1.1 installs don't; `-rc` / `-beta` tags stay pre-releases. 2.0.0 is ticked "latest" (D57), so 1.1
    installs are offered it.
  - Settings › Mac › **Updates** › **Check for updates** is on. Settings › About › **Check now**: with no 2.x
    (non-pre-)release on GitHub yet it says "You have the latest version (2.0.0), checked today", although 1.1.x
    releases exist (a 1.x release is never offered to the 2.0 app).
  - **Fake feed**: a Release build reads `RIG_UPDATE_FEED` only with a default set (n9-skeptic N5). In Terminal,
    quit the app, then
    ```sh
    defaults write com.ryanmye.worshiprig.native RigUpdateFeedAllowed -bool true
    R=https://github.com/ryanmye/worship-rig/releases
    printf '[{"tag_name":"v1.9.9","html_url":"%s/tag/v1.9.9","assets":[]},{"tag_name":"v2.0.9","html_url":"%s","assets":[{"name":"Worship-Rig-arm64.dmg","browser_download_url":"%s/download/v2.0.9/Worship-Rig-arm64.dmg"}]}]' "$R" "$R" "$R" > /tmp/feed.json
    RIG_UPDATE_FEED=/tmp/feed.json "/Applications/Worship Rig.app/Contents/MacOS/Worship Rig"
    ```
    About › Check now says "Version 2.0.9 is available. You have 2.0.0." **Download** opens the browser at
    `…/releases/download/v2.0.9/Worship-Rig-arm64.dmg` (GitHub's 404 page is expected: there is no such release),
    and the "When the download has finished…" line appears. **What's new** opens the releases page. Nothing
    installs, the app doesn't quit, no dialog appears. Terminal shows "reading the test feed /tmp/feed.json".
  - Switch **Check for updates** off (Settings › Mac › Updates): About's Check now goes. Relaunch the same way and
    wait a minute: no "available" line appears (no request is made while it is off). Say if the About line or its
    buttons read oddly. Afterwards: `defaults delete com.ryanmye.worshiprig.native RigUpdateFeedAllowed`.
  - **Once a day**, without the fake feed (Updates on). The very first launch on a Mac (no `RigUpdateCheck` yet)
    holds its check 5 minutes, so the first-launch 1.x import lands first (n9-skeptic N8). Launch, wait 6 minutes,
    quit; `defaults read com.ryanmye.worshiprig.native RigUpdateCheck` shows an `attemptAt`. Launch again, wait
    30 s: the same `attemptAt`. Check now twice within a minute: the second answers at once with the same result
    (Swift sends at most one request a minute, 10 an hour).
  - Release candidates (n9-skeptic N7): an rc build reports its final version (v2.0.0-rc.1 builds as 2.0.0), so rc
    testers are not told when v2.0.0 ships. release-native always publishes an `-rc` tag as a pre-release (it refuses
    `latest` on one, RELPREP); one turned into a normal release by hand on GitHub would be offered to 2.0.x users.
- [ ] 26. **Privacy: no Local Network prompt, and the policy link** (lane-privacy; native/docs/RELEASE-LEGAL.md).
  - On macOS 15 or later: Settings › Mac › Remote on, pair a phone, press Next. macOS should **not** show "Allow
    "Worship Rig" to find devices on local networks?" (listening needs no Local Network permission, Apple TN3179).
    System Settings › Privacy & Security › Local Network: say whether Worship Rig is listed. If the prompt does
    appear, say what you did just before it (the app's text is the `NSLocalNetworkUsageDescription` in project.yml).
    The firewall's "accept incoming network connections?" (only with the macOS firewall on) is a different prompt:
    allow it, as REMOTE.md says.
  - Settings › About › Privacy › **Privacy policy** opens https://ryanmye.github.io/worship-rig/privacy.html in your
    browser, and the app window stays where it was. Same in the iPad app (Safari opens).
- [ ] 27. **My Pads in the app** (lane N4, D54; CONTRACT_CHANGES "N4: My Pads (native)"). Use your real 1.x pad
  folder (one file per key, ideally on the USB drive you play from).
  - First launch with this Mac's 1.1.1 backup (item 2/3): Settings › Sounds & Samples › My Pads already says
    "Folder: <your 1.x pad folder>" and "n of m pad files matched to a key" (D54 adopted it; with the drive unplugged
    at that moment the import says "Not found on this computer … the My Pads folder" instead, which is right).
  - Otherwise: **Choose pad folder…** opens a **folder panel** (a sheet; folders only, no file picker), pick the
    folder: the same two lines; a song on **My Pads** plays the pad of its key (a minor key without its own file plays
    the relative major's when "Minor keys use the major pad" is on), switching songs crossfades between pads as in 1.x.
  - **Unplug the drive** while the app runs, then Perform's pad line **Rescan** (or Settings › Reload): the warning
    "Pad folder not found — is the drive plugged in? Using the synth drone." and Settings says "My Pads folder not
    found — is the drive plugged in?"; the song plays the synth drone. Plug it back in, Rescan: the pads again, with
    no Choose.
  - Quit and reopen: the folder is still chosen and the pads play with no Rescan (UserDefaults `RigPadsRoot`).
  - A folder with a space and an accent in its name, and a sub-folder of pads, both work; a pad that is a Finder
    alias / symlink to a file outside the folder is not listed (1.x's rule).
- [ ] 28. **Import from GarageBand / Logic in the app** (lane N6b; docs/garageband-import.md "In the Mac app";
  CONTRACT_CHANGES "N6b: importer in the native app"). Real Apple content stays on this Mac: never commit or share
  what it makes. Have the 1.x import of the same instruments at hand (`~/Music/Worship Rig/Samples/`, or import them
  with 1.1.1 first into another folder with `RIG_USER_SAMPLES`) to compare.
  - Settings › Sounds & Samples › My Samples › **Import from GarageBand / Logic…**: the list appears with sizes (the
    first look over a big library can take a minute). Say how long it took, and whether the instrument count and the
    sizes match 1.x's dialog on this Mac (there is no "ffmpeg isn't installed" note: the Mac app always writes AAC
    .m4a with its own converter, ffmpeg or not).
  - Tick **Yamaha Grand Piano** and a **Wurli** (Flea Market Wurli), Import. Each shows its own progress bar; when
    done the line says they are in My Samples and the picker lists them under My Samples with no restart.
  - **Play** both, and the same notes on the 1.x import (or 1.x itself): same pitch, same velocity layers, no clicks
    at the start, no missing notes; the m4a may sound a hair different from 1.x's mp3 (say if it is louder or softer:
    NATIVE-GAPS §3 item 12, `LOSSY_HEADROOM_DB`). The highest Yamaha notes must not crackle (clipping).
  - **During an import, keep playing**: hold a pad and play the keys while it converts (a big instrument, about 10 s).
    No dropouts or clicks; afterwards Settings › Audio (or the status line) shows no new xruns / late renders.
  - **Stop mid-run**: start Yamaha + another big one, press **Stop** during the first: "Stopped. …", the first is not
    in My Samples, no `.yamaha-grand-piano.importing` folder is left in `~/Music/Worship Rig/Samples` (Finder: ⌘⇧.
    shows hidden files), and importing it again works.
  - **Index cache**: delete `~/Library/Caches/worship-rig-exs-index.json`, Import… › **Scan again**: the list comes
    back (slower), the file is there again; a second Scan again is quick.
  - Quit during an import: the app quits; the next import of that instrument resumes or redoes it and ends done.
  - Nothing was written outside `~/Music/Worship Rig/Samples` and the cache file: `find ~ -newer <a file you touch
    before the import> -not -path "*/Library/*" 2>/dev/null | head` lists only the new packs.
- [ ] 30. **Organ drawbars while playing** (e2-skeptic "Items for Ryan" 2; E2-triage, T15). Each drawbar step
  rebuilds the organ's sound on the thread that also takes your key presses (about 60 ms on the slow cloud box, never
  measured on a Mac). Edit › a song with an organ layer (Gospel Organ) › that layer › Advanced: its drawbar sliders
  (16′, 5⅓′, 8′ …). Play fast repeated notes (or a quick run) with one hand and drag a drawbar up and down with the
  other for about 10 s. Say whether any note comes late, flams or is swallowed while you drag, and whether the organ's
  sound follows the drawbar smoothly. A lag you can feel makes it a 2.0 fix (moving the rebuild off that thread);
  otherwise it stays on the 2.0.x list.
- [ ] 31. **Phone meters with the Mac window hidden** (lane METER; CONTRACT_CHANGES "METER: hidden-window meters").
  WebKit throttles a hidden window's page timers. The phones' meters are now paced by the core's ticks instead,
  and the self-test's `remote-v2-meters` covers only "ordered out" (shown 14.8/s, ordered out 15.2/s; 1.0/s
  before the fix). About 10 minutes, with an iPhone on the same Wi-Fi.
  - Settings › Mac › Remote: **Remote** on, **Full remote (beta)** on. Pair the iPhone (Safari, the QR code or the
    address) and let it make **control** (full access is not needed for levels). On the phone, open the mixer (the
    slot strips and the output meter).
  - Hold a pad chord with the pedal so the meters move steadily. Watch the phone's meters for about 15 s in each of
    these states, and say for each whether they keep moving smoothly, go jerky (a few updates a second) or stop:
    1. the Mac window **visible**;
    2. **⌘H** (hidden);
    3. **minimised** (⌘M, in the Dock);
    4. the window on **another Space** (a full-screen app or Mission Control, with the app's window left behind);
    5. the **screen locked** (⌃⌘Q). The trusted remote works through the lock (D49), and the meters should too.
       Unlock before saying.
  - Same in **menu-bar mode** (Settings › Mac › Menu bar) with the main window closed and the popover shut.
    Expect the **slot strips to read 0 there, by design**: closing the window in menu-bar mode switches low-resource
    mode on, and that stops the per-slot levels (`bridge-engine.js` low-resource path; meter-skeptic-2 N4). That
    isn't a METER failure. Judge this state by the **output meter** only.
  - All smooth is a pass. If one state stops or goes jerky, note which; that's the lane METER fix to revisit
    (a RigBus timer instead of the core's ticks).
- [ ] 32. **Delete sounds** (lane DELSOUNDS; CONTRACT_CHANGES "DELSOUNDS"). About 5 minutes. Use something you can
  lose: re-import one GarageBand instrument (item 28), or copy a Sunday Keys category folder, e.g.
  `~/Music/Worship Rig/Samples/sunday-keys-pad`, to the Desktop first so you can put it back by hand. **Don't delete
  while a Sunday Keys conversion is running**: the converter rewrites the category lists at its end and would list
  the deleted sound again.
  - Settings › Sounds & Samples › My Samples › **Delete sounds…**: the list shows only sounds you added (no
    built-in piano or pad), each with its pack. Put one of them on a slot of a song that is not playing first.
  - Tick **one instrument inside a Sunday Keys category pack** (e.g. one pad of `sunday-keys-pad`) and the
    GarageBand one, **Delete…**: each names the songs that use it ("Used in “…”"), then **Move to Trash**. The
    toast says "Moved 2 sounds to the Trash", the list and the instrument picker no longer have them, and the other
    sounds of that pack still play.
  - Finder › Trash: the instrument's folder (`<slug>`, with its `.done.json`), a `manifest.json` (the pack's old
    list) and the GarageBand pack folder are there. `sunday-keys-pad/manifest.json` no longer names the deleted one.
    Note whether Finder offers **Put Back** on them (delsounds-skeptic N4: not sure `trashItem` records it).
  - Keyboard only: Tab from Delete sounds… → Return opens the panel with the search box focused; Tab to a sound,
    Space ticks it and focus stays there; Tab never reaches Settings behind the panel.
  - The song you used it in shows the slot as "… (not available)"; nothing else in the song changed.
  - Undo: Put Back the folder and the `manifest.json` (Replace), then Settings › **Rescan**: the sound is back.
    (Re-running the converter would also bring it back: deleting removes its `.done.json`.)
  - A phone on the full remote has no way to delete sounds (nothing to tap; the Mac refuses it at every level).
- [ ] 33. **Tapping a song: Cue it / Play it at once** (lane TAPGO; CONTRACT_CHANGES "TAPGO"). About 5 minutes.
  - Settings › Look › Perform view (new layout: Perform layout › Perform) › **Tapping a song**: the default is
    **Cue it (press GO to play)**, and a setlist tap behaves as item 4.
  - Switch to **Play it at once**. A tap on another song switches at once; a tap on the playing song does nothing;
    a song that was cued is no longer cued.
  - A song that is not loaded yet (a big piano you haven't played since launch): tap it, then press **GO** (or Next)
    while it says loading. It plays **the song you tapped**, not the one after it (skeptic T1).
  - Same with the new layout's sidebar setlist (if it is on) and, on a paired iPad's full remote, the Setlist: a
    tap switches the Mac. Tap two songs quickly on the iPad: the Mac never keeps a stray "cued" song. The iPad may
    flash "cued" for a moment before it switches (known, accepted).
  - Perform locked: a tap still switches in Play it at once (as Prev / Next do under lock). Say if you want it to
    cue instead. Switch back to Cue it and the next tap cues again.
- [ ] 34. **A large My Samples library and a patch pack** (personal content: copy `~/Music/Worship Rig/Samples`
  from the other Mac first; never upload it). Settings › Sounds & Samples › My Samples lists every pack, and the
  instrument picker has them all, by group.
  - Play a few converted pianos up and down the whole keyboard, black keys included: every key is a piano note at a
    steady level (no quiet or noisy key).
  - A patch pack's songs (`<pack>/songs/*.json`, `pack.json` mode `auto`) are in the library on first launch, and
    their layers play together as saved.
  - Known, after 2.0: a soft note after a loud one on the same key, pedal down, cuts the loud one short
    (BACKLOG "Re-strike under the pedal").
- [ ] 35. **Plugins with the developer switch** (lanes PL1–PL5, PL7; optional, only if you want to try plugins).
  With the switch off, nothing in this item shows and item 26 holds as written.
  - Turn the switch on: `defaults write com.ryanmye.worshiprig.native RigPluginDeveloper -bool true`, then relaunch
    (PLUGINS-PROPOSAL §4.3). Settings › Plugins appears. **Pause all** stops every running integration and no
    export fires until **Resume**. Off again: the same command with `false`, then relaunch.
  - A plugin that connects to a device on your network shows a connection line in Settings › Plugins naming it.
    The first outgoing connection can show macOS's Local Network prompt: note its text (it still only mentions the
    remote; the proposed wording is in native/docs/lanes/PL7-LANE.md) and allow it.
  - MIDI Learn can map a plugin's export to a button or pad; with the plugin removed or the switch off, that button
    plays its normal note again.
- [ ] 36. **Status lamps fully round** (lane LAMPS; WALKTHROUGH item 1). With the new layout on, on the big monitor:
  the MIDI, Sound and Ready lamps in the top bar are whole circles, their glow (or Daylight's ring) not cut flat.
  Same with a narrow window (about 1100 px wide), in both layouts.
- [ ] 37. **Hear a sound before you pick it** (lane PREVIEW; WALKTHROUGH item 2; native/docs/lanes/PREVIEW-LANE.md).
  New layout on, Edit › an instrument › **Change instrument**. About 5 minutes, on the Mac with your keyboard.
  - Click a tile: the sound changes at once and that tile says **playing now**. Play it, then click two or three more
    tiles; each one plays.
  - Hold a chord with the **sustain pedal down**, then click another tile: the held chord rings on with the old sound,
    and new keys play the new one. Let go of the keys and the pedal: no note keeps sounding. Do the same, then press
    **Cancel** while the pedal is still down, then let go: again no stuck note.
  - **Cancel**, **Esc** or a click outside the dialog (the top bar): the old sound is back exactly (its own settings
    too: Advanced and Tone EQ look and sound as before), and no changed dot appears.
  - **Use**: the new sound stays, with the usual 8 s Undo, just as before this change.
  - A big piano from My Samples that you haven't played since launch (a converted **Sunday Keys** piano if you have
    one): click it. The tile says **loading…** and the footer says you still hear the old sound until it is ready;
    then it says **playing now**. Note roughly how many seconds it took, and whether anything went silent or
    glitched at the switch.
  - After previewing two or three big pianos, press Cancel, go to Perform and press Next: the setlist's next song
    switches at once, with no "loading".
  - A My Samples instrument whose files are missing (if you have one): on the Mac its tile says **playing now**, even
    though the missing notes make no sound. That is known, not a failure of this check: the core's samples report
    has no failure flag, so the app cannot tell (PREVIEW-LANE.md "Samples that do not load" and "Follow-ups"). Only
    the Chrome version says **could not load** or **partly loaded**. Just check that nothing else goes wrong: the
    notes that did load play, and Cancel brings the old sound back.
  - Paired iPad (optional): the iPad keeps showing the old sound while the Mac previews (by design).
- [ ] 38. **The drone plays a pad instrument** (lane DRONEPAD, D62; native/docs/lanes/DRONEPAD-LANE.md). About 10
  minutes, with a converted pad in My Samples (any of your converted Sunday Keys pads), on speakers or good
  headphones.
  - New layout on, Edit › Drone › My Pads: choose **Pad instrument**. The chooser shows pads only and says "for the
    drone". Pick your converted pad and press **Use**: within about a second the drone glides from the synth to the
    pad, with no click. Cancel instead: nothing changes.
  - **Hold it 2 minutes** without touching anything: listen for any seam, bump, gap, swell or fade. It should sound
    like one long held pad. Note anything you hear and roughly when.
  - **Change the song key** while it plays (Song › Key), then **Easy Transpose** up and down: each time the pad
    glides to the new key over the drone's Key fade, with no restart and no click.
  - **Change scene** (or the next song with "Keep across songs" on): the drone carries on or glides, never restarts.
  - Brightness past about 60 %: a 9th joins. It crossfades over the drone's Key fade (`drone.fade`, 4 s by default),
    as a key change does. Level and Width act as for the synth drone; Chord follow is greyed out.
  - **Low-resource mode** on (Settings): the pad keeps playing (a pad drone is never frozen). Switch back to Synth:
    the synth drone returns and freezes as before.
  - Back to **Synth** in Edit › Drone: the pad goes away with a glide. Old layout (new layout off): the Drone panel
    names the pad and its **Use the synth drone** button clears it.
  - Compare the level with the synth drone: about the same (within ~1 dB on the pads measured).
  - A **built-in pad** (Warm Pad, Glass Pad, Strings, Supersaw Pad, Juno Pad or Shimmer Pad): choose it the same way.
    It takes a moment longer to start (it is rendered first, 0.2–0.4 s on the Mac mini), then holds like the
    converted pad. Hold one for a minute and listen for a seam, as above. Change the key once with a built-in pad
    on: note roughly how long before the glide starts (Mac timing only; the iPad is unmeasured, skeptic R2-2).
  - Press **Esc** while the pad chooser is open: the first Esc empties the search box, the next one closes it with
    nothing changed. A click outside the chooser (the top bar) closes it the same way.
  - If the drone ever cannot play the chosen pad (its My Samples folder gone, say), a **toast** names the pad, or says
    it is no longer among your instruments, and the synth drone plays instead. Note the wording if you see one.
- [ ] 39. **The pad drone's Speed** (lane DRONESPEED, D63; native/docs/lanes/DRONESPEED-LANE.md). About 10 minutes,
  after item 38, with the same converted pad, on speakers or good headphones.
  - New layout on, Edit › Drone › My Pads with the pad instrument playing: a **Speed** row shows under the pad's name
    (slider 0.5×–2×, a **1×** button). Choose Synth or My Pads: the row goes. Back to the pad: it is back.
  - Drag Speed to **2×** and let go: within about a second (a little longer for a built-in pad) the pad glides over
    the Key fade into a faster version of itself, at the **same pitch** (hum along or check with a tuner app). The
    pulse, swell or shimmer runs twice as fast. No click, no gap at the change.
  - **Hold 2× for 2 minutes** without touching anything: listen for seams, bumps, gaps, a hollow or "phasey" sound,
    flutter or a metallic edge that 1× does not have. Note anything you hear and roughly when. The loops are shorter
    at 2×, so a seam comes about every 5–10 s.
  - Do the same at **0.5×** (the motion half as fast, the pitch the same) and hold it 2 minutes.
  - Change the song key while at 2×: the pad glides to the new key at the same speed. Press **1×**: it glides back to
    the pad as recorded (a fresh bake, as at 2×: 1× was never baked in the new key, so allow the same second).
  - Click the slider, then press the right arrow a few times: each press moves Speed 0.05× (1.05×, 1.1×, ...) and the
    pad glides each time; Home and End go to 0.5× and 2×. Press **1×** to finish.
  - Drag the slider back and forth for a few seconds, then let go: the drone settles on the last speed, nothing
    stutters or stops, and the app stays responsive.
  - Old layout (new layout off): the Drone panel says "Pad speed: 2× (set in the new Edit)." with no control.
  - If you can, also try a **built-in pad** (Strings or Supersaw Pad are the likeliest to sound phasey when stretched)
    at 2×, and say whether it is acceptable. Supersaw Pad at 0.5× or 2× also swells and sinks very slowly, about
    ±0.65 dB over roughly a minute (at 1× about ±0.1 dB; skeptic N5): hold it a minute and say whether you notice.
  - Optional, at the desk: the 12 audition renders in `tier2/archive/dronespeed-audition/` (`index.txt` lists them:
    the six DRONEPAD audition cases at 0.5× and 2×). One converted pad had more click-detector hits at 2×
    (DRONESPEED-LANE.md, "Not verified"): note whether you hear anything in its 2× renders.
- [ ] 40. **Plugins: plugin #1, the crash stop and safe start** (lanes PL2–PL5; PLUGINS-PROPOSAL §5
  "RELEASE-CHECKLIST-2.0 rows (cut C)", which item 35 doesn't repeat; CONTRACT_CHANGES "PL4"). Optional, like
  item 35, and needs the developer switch on (item 35's command). About 20 minutes, plus the import's own time.
  (39 is DRONESPEED's.)
  - Switch off first: Settings has no **Plugins** category, and nothing of a plugin shows anywhere.
  - Switch on, relaunch. Settings › Plugins › **Install from folder…**: pick plugin #1's folder (from the private
    conversion repo). The sheet says "If you allow it, it can:" and lists what it asks for; **Allow and enable**.
  - **Run** it and import one library you own, following plugin #1's own notes. When it ends, its instruments are in
    the instrument picker (a Rescan if they aren't) and play.
  - **Remove…** › **Remove**: the plugin leaves the list, and what it imported stays in My Samples and still plays.
  - **Three crashes stop it.** Install and run any small integration plugin (none ships with the app; ask for one
    if you have none), then end its process three times within 10 minutes (Activity Monitor › its web content
    process › Force Quit; which process is the plugin's was not checked by hand). After the first two it restarts
    by itself (after about 1 s, then 5 s). After the third its row says **Stopped after crashing**, and it stays
    stopped until you press Run. Keep a pad chord held the whole time: the sound never drops out or clicks. If you
    can't tell which process is the plugin's, skip this step and say so. If Worship Rig's own window goes blank,
    that was the app's page: relaunch and skip this step.
  - **Safe start.** Use the integration plugin from the crash step (plugin #1 is an importer, which only ever starts
    on Run, so it can't show this). With it enabled and running, quit and open Worship Rig normally: it is running
    again by itself. Quit again, then hold **⌥** while you open Worship Rig until the window shows. Settings ›
    Plugins says "Safe start: plugins were not started automatically this time …", the plugin is listed but not
    running, and **Run** starts it.
  - Say which steps passed, any wording that read oddly, and how long the import took.
- [ ] 41. **Favorite sounds** (lane MENU900; CONTRACT_CHANGES "MENU900", "Favorites"). About 10 minutes. The
  release notes' "(Favorites not yet tried on a real Mac.)" comes off with this item.
  - Today's Edit: open a sound's instrument menu and click the **☆** next to two sounds (one built-in, one from My
    Samples). Each turns to **★** at once; the list re-sorts when the mouse leaves the menu. A **Favorites** group is
    now at the top, and each starred sound is first in its own group.
  - New layout on: Edit › an instrument › **Change instrument**. The **Favorites** row is first, with the same two
    sounds, and the ★ marks match. Star a third there, Cancel, and check it is starred in today's Edit menu too.
  - Search for a word that matches a starred and an unstarred sound equally: the starred one comes first.
  - Quit and reopen: the stars are still there. Settings › Export library, open the file in TextEdit and find
    `favoriteInstruments`: it lists the three sounds. Unstar one in the app afterwards to tidy up.
  - Paired phone on the full remote with **Full access**: Edit › an instrument › Change instrument shows the
    Favorites row and the ★ marks, but has no star buttons, so the phone can't change them.
  - Say whether anything didn't stick, sorted oddly, or jumped under the mouse when you starred.
- [ ] 42. **The hidden page keeps time while the remote or a plugin is on** (lane PL8's host fix; PL8-LANE.md "Host
  fix: as built"; CONTRACT_CHANGES "PL8: the D39 gate's host fix"). About 45 minutes, on a Mac that is not locked
  (the mini that ran the self-tests was locked, so none of this was seen there). The developer switch on (item 35's
  command) for the plugin part.
  - **Menu-bar mode, window closed.** Remote on, a trusted phone on the full page. Close the window (menu-bar mode).
    From the phone: Next song five times, then move a fader. Look for: each step lands within about a tenth of a
    second, as with the window open, and the phone never shows "busy" or rate-limited. Then switch the remote off,
    wait a minute, switch it on again and repeat: the same.
  - **A plugin with the window closed.** With an integration plugin running (item 40's) and the remote off, close
    the window and drive it from its own side (for SetFlow: change the section on the SetFlow device). The Mac
    follows within about a tenth of a second.
  - **The self-test's flood with the window on screen** (the mini could only run it hidden; skeptic S12): on the
    unlocked Mac, from the repo, run `bash tools/mac/check.sh --stage apple-mac,selftest --jobs 3` (it builds the app,
    then runs the self-test with the SetFlow gate) and leave the Mac alone until it ends (about 10 minutes the first
    time, the self-test itself about 2). Near the end an opaque 1280×800 window shows at the screen's corner for
    about 7 seconds: that is the flood on screen, expected; don't click it. In `selftest.json` (the path is in the
    output), `pageHidden.flood.visible.hidden` should read `false` and the `page-hidden-flood` row should compare the
    two shares (its text says "on screen … ran, share"). Paste the row's text and the summary line.
  - **Two quick changes on the slowest Mac at hand** (skeptic S3; an older or 8 GB Mac if there is one). With SetFlow
    following (item 40) and the window closed, change the song on the SetFlow device to one in another key and pick
    a section straight away, then two sections within half a second. Look for: the Mac ends on the right song, key
    and section within about a second. On a slow Mac the second of two back-to-back steps may be refused as busy at
    first (the page counts a step's own work as load) and SetFlow sends it again 260 ms later; the plugin's status
    line may show the retry. Say whether any step was late or lost.
  - **After a reload, hidden for 2 minutes** (skeptic S4; the self-test can't check this: a new page process isn't
    slowed for its first 20 s or more). Remote on, a trusted phone on the full page. View › Reload Window, wait for
    the page, then close the window (menu-bar mode) and leave it for 2 minutes. Then Next song and a fader from the
    phone: both land at once and are never "busy". Then the same after a page crash, set up so the main page's is
    the app's only web process (PL8B, skeptic R2-6: each running plugin, the menu-bar popover once opened, and
    Settings › My Samples' import each have one of their own, and nothing in Activity Monitor says which is the
    main page's). Turn the developer switch off (item 35's command with `false`) and relaunch; don't open the
    popover or Settings › My Samples. Remote on, close the window, then Activity Monitor: search "Web Content" and
    quit the one row that belongs to Worship Rig (the app reloads the page). The row's name is unverified: we expect
    "Worship Rig Web Content", but it may show as "com.apple.WebKit.WebContent". If more than one row could be
    Worship Rig's, quit none and say so. Wait 2 minutes, then the phone: the same.
  - **Battery** (MacBook only, on battery, menu-bar mode, the window closed, no phones connected): remote on for 10
    minutes, then off for 10. Activity Monitor › Energy, "Worship Rig" and its Web Content and Networking rows (the
    names unverified, as above): note the Energy Impact and Idle Wake Ups in each half. The fix should cost little
    next to the remote's own keep-awake; say if the remote-on half is clearly worse.
  - **The screen lock with a phone** (MAC_CHECK 19b's 15 minutes trusted under the lock): with the remote on, lock
    the screen (⌃⌘Q) for 15 minutes, then Next song and a fader from the phone. They apply at once and are never
    refused as busy. That is what the hold is for; under the lock the page always reads hidden.
  - Say which parts were slow or refused, and the battery numbers.
- [ ] 43. **The iPad upright and turning** (lane PORTRAIT; U9 item 51; CONTRACT_CHANGES "PORTRAIT"; 42 is lane
  PL8's). Needs the iPad install (step 5). About 10 minutes, with the new layout on. If you can, use a 10.2" or
  9.7" iPad (or the mini) as well as a big one: their short upright screens are where the faders were squeezed.
  - Hold the iPad upright. Perform: the song bar takes two rows and shows the whole song name. The sidebar (Drone,
    Setlist, Notes, Click, Chart) is a band under the instruments, the full width of the screen (on the 10.2", 9.7"
    and mini at most 180 px tall; it scrolls). The keyboard has its own row, with Revert · Fade out · PANIC · Lock
    under it. Four instruments show side by side, nothing is cut at the right edge (the Drone's My Pads, its Level /
    Bright / Move values), and each fader has room to drag (at least about 100 px of track). Try Learn and Arrange
    upright too: the faders still have room. On the smaller iPads, open Setlist in the band: the songs, Prev, Up
    next and + Add song share one row, and you can scroll to a song and tap it; Drone shows all twelve keys.
  - Edit upright: the rig row shows your instruments and + Add on one row and Drone · Effects · Master on a second,
    none cut to "D…". Open each tab, Change instrument, and ☰ Songs. Settings: open three categories and Back.
  - Turn the iPad while playing: hold a pad chord and turn to landscape and back, and upside down. The sound keeps
    going, no note sticks, and an open Quick sheet, the sidebar tab and the Settings category stay as they were.
  - Xcode's console at launch may still warn that UIRequiresFullScreen is deprecated: expected. 2.0 keeps the app
    full screen (no Split View, Slide Over or Stage Manager windows; a 2.0.x BACKLOG row lays those out).
  - Say which iPad you used and anything cut, overlapping or too small to tap.

### Step 5: iPad install (Ryan; needs his Apple ID)

- [ ] `native/apple/README.md` steps 7–10: `./scripts/build-core.sh` (with the iOS slice), `xcodegen`, team = his
  Personal Team, Developer Mode on, Run to the iPad, trust the developer profile.
- [ ] Launch, the page loads, a song plays (B1 decides MIDI over USB-C).
- [ ] AirDrop a 1.x backup › "Import this library?" › Import; Files › On My iPad › Worship Rig shows Backups and
  Recordings.
- [ ] **B2 on the iPad (lane N3)**: Settings › Export library opens the **Files export picker** (Move / Save to Files,
  the name `Worship Rig library <date>.json`); save it to On My iPad › Worship Rig; Cancel closes it with nothing
  saved. Edit's Export song and the song menu's Export this song… the same. Settings › Import… shows the iPad's own
  picker; the exported song comes back ("Imported 1 songs"). The chart's Import file picks a ChordPro file from
  Files. During a recording, an export does not stop it (the take in Files › Recordings plays to the end).
  (n3-skeptic F3) Open the Files export picker and **swipe it down** (or tap outside it) instead of Cancel: a second
  Export afterwards opens the picker again (not refused as "busy"); Cancel shows no "exported" toast.
- [ ] The README's verification list items 6–7 (memory warning, AVAudioSession: silent switch, screen lock, a call,
  headphones in and out).
- [ ] Landscape and portrait in the new layout (U9 items 39–40, 35). U9 item 51 is answered: the app turns to
  portrait and stays full screen. Info-iPad allows all four orientations and keeps UIRequiresFullScreen
  (`project.yml`, lane PORTRAIT; item 41's narrow windows are a 2.0.x BACKLOG row). Check rotation on the iPad itself
  in step 4 item 43.
- [ ] Settings › About says `(iPad app)`; no Mac category; no Chrome wording (lane N0, as step 4 item 16).
- [ ] **Screen and background** (lane N5): with the app in front and no touches for longer than Auto-Lock, the screen
  does not dim. A hardware keyboard: hold ⌘ to see the Rig commands; ⌘. / ⌘E / ⌘R act once (the page's own keys). Edit
  a song, swipe home: a new `rig-*.json` is in Files › On My iPad › Worship Rig › Backups.
- [ ] Note the free-account limits for the release notes (7-day expiry, data kept on re-install).
- [ ] The iPad memory budget and its Auto voice limit (Lane E6) stay for 2.0.x unless Ryan wants them first.
- [ ] **Patch packs on the iPad** (lane N1): Files › On My iPad › Worship Rig shows a **Samples** folder after the
  first launch; Settings › Sounds & Samples says "Folder: On My iPad › Worship Rig › Samples" (n1-skeptic O3); copy
  (or AirDrop to Files) a pack folder into it; Settings › Rescan; the Song bank lists its bank
  songs, Try it / Keep work, the auto songs join the library. An iCloud Drive or USB folder is not read (only the
  app's own Samples folder; picking another folder by bookmark is not built yet, NATIVE-GAPS N2 tier 2).
- [ ] **My Samples sound on the iPad** (lane N2): AirDrop or copy a pack (made on the Mac by 1.x or the CLI; your
  own use, NATIVE-GAPS §3 Q8) into Files › On My iPad › Worship Rig › Samples, Settings › Rescan: it is in the picker
  under My Samples and plays (m4a through the host decoder). Quit (swipe away) and reopen: still there without a
  Rescan (the launch scan). Settings › Open folder: does Files open at the Samples folder (`shareddocuments://`,
  unverified)? Note what happens if it does not. There is no "Show" on the recording toast on the iPad.
- [ ] **My Pads on the iPad** (lane N4): Settings › Sounds & Samples › My Pads › **Choose pad folder…** opens the
  Files **folder** picker; pick a folder of pad files (On My iPad, iCloud Drive, or a USB drive): "Folder: <name>"
  and "n of m pad files matched to a key"; a My Pads song plays its pad. Then **quit (swipe away) and reopen**: still
  "Folder: <name>", the pad still plays with no Choose (the security-scoped bookmark, kept open for the app's life).
  Report: does an **iCloud Drive** folder whose files are not downloaded yet list them, and do they play (iCloud
  placeholders are unverified)? A USB drive unplugged, then Rescan: "not found"; plugged back, Rescan: the pads again
  (the bookmark is re-resolved). If a relaunch ever says "not found" for a folder that is there, note it (a stale
  bookmark that did not refresh).

### Step 6: switch the new layout on by default (U9, tier 1: Ryan says when)

- [ ] After step 4 item 15's answers are built and reviewed.
- [ ] `settings.uiV6`: absent = on, `false` = off (as `settings.chartView` did in C-SHIP, D33), so libraries that never
  touched it get the new layout and anyone can still turn it off. Update `store.js` validation, `main.js`
  (`?ui6=`, `__rig.setUiV6`, the Perform / Edit mounts), the Settings row's words ("Use the classic layout"?), the
  purity probes (they then test "off" as an explicit `false`), and the release notes' "New layout" marks.
- [ ] Decide when today's views are retired (2.0 or 2.0.x); retiring them is a separate lane.
- [ ] Re-run ui-v6, ui-v6-edit, ui-v6-ipad, ui-v6-bank, ui-v6-themes, settings, ui-core, chart, edit-v2 with the
  default flipped.

### Step 7: version bumps (cloud prepares, on `v2-native`)

- [ ] `native/apple/project.yml`: `MARKETING_VERSION` is already `2.0.0` (= `native/VERSION`; change both together);
  set `CURRENT_PROJECT_VERSION` to the build number of the release build (1 for the first).
- [ ] `package.json` `version` (1.1.0 on `v2-native`; main has 1.1.1): release.yml's tag check
  (`tag == v<package.json version>`) now applies to `v1.*` tags only, so 2.0 doesn't need it; set it to 2.0.0 only
  if the Electron shell, if kept, should say 2.0.0. `release-native.yml` checks the tag against `project.yml`
  `MARKETING_VERSION` instead.
- [ ] Settings › About in the app: check what it shows as the version (the native `window.rig` has no `getInfo`).
- [x] The engine's version string (lane small2): `rig_version_string()` is `worship-rig-core <native/VERSION> (<git>)`,
  no longer `0.1.0-skeleton` (seen in the first release-native dry run, 030562e). `native/VERSION` (2.0.0) is the one
  2.x version; `project.yml` `MARKETING_VERSION` must equal it (CMake configure, release-native.yml's Version step and
  package-release.sh fail otherwise), so a version bump edits both. Check the self-test's `core` line says 2.0.0.
- First release-native dry run (030562e, 2026-11-27, build only): macOS Release app **89 MB** installed, zip 77.2 MB,
  dmg 86.1 MB; self-test ok (load, hello, boot, store); unsigned iPad archive 78.1 MB. Re-measure on the release commit.
- [ ] `docs/release-notes-2.0.md`: remove the banner and "Editor's notes", fill in the file names and sizes, and
  re-check "Known gaps" against what B1–B3 and U9 items 1–2 decided. The publish job refuses the file until the
  banner and "Editor's notes" are gone (`release-notes.mjs --require-final`); the dry run's summary says whether it
  would accept it.
- [ ] `docs/site/index.html`: put the measured download / installed sizes in the `download` section (the HTML comment
  there), check the What's new cards against the final scope, check the two Download links are
  `releases/latest/download/Worship-Rig-arm64.dmg` (2.0.0 is ticked "latest", D57), bump `style.css?v=` if style.css
  changed.

### Step 8: tag and release (instructions for Ryan; the cloud does none of this)

The ordered list, with Ryan's release decisions (D57), is `native/docs/RELEASE-CHECKLIST-2.0.md`
(RELPREP); the steps below are its detail.

1. Merge `v2-native` into `main` (main has 1.x-only commits: `release.yml`'s `release: published` trigger, the site's
   1.1.1 and 1.1.2 lines, `docs/release-notes-1.1.1.md` / `-1.1.2.md` and the 1.1.2 touch code; the site's 1.1.x
   lines are folded into `v2-native` by Lane R and RELPREP, and the workflow part by lane-n10: take v2-native's
   release.yml, which has main's `release: published` path gated to `v1.*`). Push `main`.
   - `pages.yml` deploys `docs/site/` on that push. The site's two "Download for Mac" buttons are
     `releases/latest/download/Worship-Rig-arm64.dmg`: 2.0.0 is ticked "latest" (D57), so they serve 2.0 once it is
     published and 1.1.2's arm64 file until then (never a 404). `release-native.yml` must be on `main` before the
     publish dispatch (item 3: Run workflow only lists default-branch workflows), so this push comes first; do items
     2–4 straight after.
   - relprep-skeptic: this merge conflicts in about a dozen files, app code included. RELEASE-CHECKLIST-2.0 C5 has a
     cloud lane merge `main` into `v2-native` first (gated and reviewed), so this step becomes a fast-forward of
     `main` to the tested release commit.
2. Tag: `git tag -a v2.0.0 -m "Worship Rig 2.0.0" <release commit> && git push origin v2.0.0`. GitHub reads the
   workflows from the tagged commit, so tag a commit that has lane-n10's release.yml and release-native.yml (an older
   commit's release.yml would build Electron for any `v*` tag). The push runs `release-native` (build, self-test,
   files on the run; no release) and not `release`. Don't make the 2.0 release in the web UI (Releases › Draft a new
   release): nothing would attach files to it.
3. When that run is green: Actions › release-native › Run workflow › "Use workflow from" **tag `v2.0.0`**, tick
   `publish` and `latest` (D57: 2.0.0 is the latest release) › Run. Or
   `gh workflow run release-native.yml --ref v2.0.0 -f publish=true -f latest=true`. It rebuilds, runs the
   self-test again and then creates the release.
4. Check the release page: title "Worship Rig v2.0.0", `Worship-Rig-arm64.dmg`, `Worship-Rig-arm64.zip`,
   `Worship-Rig-arm64.files.gz` (2.14.2), `SHA256SUMS` and the starter library, the notes, and the "Latest" badge (never "Pre-release").
5. Download `Worship-Rig-arm64.dmg` from the site's button on a clean account and do the first open.
6. On a Mac with 1.1.2: Settings › About says 2.0.0 is available and Download
   opens the arm64 `.dmg`.
7. Tell the dashboard; revoke the away-week token if it is still live (AWAY_WEEK_PLAN §0).

### Screenshots for the 2.0 site

The site keeps today's screenshots (`docs/site/img/*.webp`): today's screens stay the default until step 6. New
shots, if wanted, from these (paths only; nothing over 1 MB goes into `docs/site/img`, and webp at 1440×900 like the
existing ones):

- 16 sounds, today's screens: `native/docs/reviews/UIA-shots/after-perform-16-1440x900.png`,
  `after-edit-16-1440x900.png` (`*-820x1180.png` are Chromium's iPad-portrait emulation; the iPad app turns upright
  since lane PORTRAIT).
- Settings › Sound with the 2.0 choices: `native/docs/reviews/UIB-shots/after-sound-1440x900.png`,
  `after-sound-advanced-1440x900.png`; the categories: `native/docs/reviews/settings-shots/after-*-1440x900.png`.
- Chord chart: `native/docs/reviews/chart-view-shots/classic-1280.png`, `sanctuary-day-1280.png`, `import-1024.png`.
- Colour-blind colours, new layout: `native/docs/reviews/UI6-cvd-shots/v6-perform-16-sanctuary-rg-1280.png`,
  `v6-edit-16-split-sanctuary-rg-1280.png`; swatches `palettes.svg`.
- New layout (not in git; on the cloud box, regenerate with `node tools/themes/shoot-v6.mjs`):
  `/home/claude/design-out/` `u1`…`u8b` (`u7a/u7a-browse-1280.png` Song bank, `u7a/u7a-trying-1280.png` Try it, `u7b/u7b-stage-1280.png`
  chart on the stage, `u7c/u7c-savesnap-1280.png` Save snapshot, `u8a/` iPad).
- To retake for the release: Perform with a cued song in the setlist (cue, then Go) and the Chart button, in
  Sanctuary at 1440×900; the iPad in landscape once installed (step 5).

## Self-test (`Worship Rig --self-test`, E4)

A UI-less launch of the macOS app (`native/apple/Sources/Shared/RigSelfTest.swift`), so that the app's first launch
can happen on CI without Ryan. **UNBUILT as written:** none of the Swift had been compiled when this section was
written; the first `mac-check` run after it lands is its first build and first launch, and is the test of this text.

Run: `"<app>/Contents/MacOS/Worship Rig" --self-test` (or `RIG_SELFTEST=1`). `check.sh --stage selftest` does it
for the app the `apple-mac` stage built. Options (environment): `RIG_ELECTRON_BACKUPS=<dir>` adds the migration
step; `RIG_SELFTEST_IMPORT_MARKER` changes the song name it looks for (default "E4 self-test import", the fixture's);
`RIG_SELFTEST_SHOW=1` makes the window visible (debugging on a Mac).

What the run is like:
- `NSApplication` with the `.accessory` policy (no Dock icon, no menu bar), no SwiftUI scene. A borderless 1280×800
  window at the screen origin holds the web view, with alpha 0 and mouse events ignored: WebKit throttles timers and
  `requestAnimationFrame` in windowless or occluded views, and an off-screen window counts as occluded (a guess about
  WebKit, not measured; the result records `document.visibilityState` in `boot.visibility`).
- Audio: the core runs in realtime mode as in the app, but `rig_host.audio_start[_frames]` start
  `rig_apple_null_sink` (a pthread calling `rig_render` at 48 kHz, 128 frames, paced to the wall clock, output
  thrown away after measuring it). No Core Audio device is opened; the runner has none.
- Isolation, so a run on Ryan's Mac leaves nothing behind: a non-persistent `WKWebsiteDataStore` (no localStorage in
  the app's real store), backups, recordings and the My Samples root (`Samples/`, lane N1) under
  `$TMPDIR/worship-rig-selftest-<pid>` (deleted at the end; RIG_USER_SAMPLES is ignored in the self-test),
  the migration answer not written to UserDefaults, Application Support never scanned (only
  `RIG_ELECTRON_BACKUPS`), every RigLibrary dialog answered Yes without being shown. CoreMIDI is created as in the
  app (a client and two ports; no source is connected).
- Budget: 90 s inside the app for every check before the plugin rows, then 75 s of the plugin rows' own, then 75 s for
  lane PL8's page rows (lane PLCI: a `budget` failure when the first part runs over; a watchdog thread prints a
  `timedOut` result and `_exit(1)` at 260 s, 240 until 2.3); `check.sh` kills it at 295 s from outside. PLCI: the plugin rows used what
  was left of one 90 s budget, and on macos-26 (run 47082754809) they began at 67.2 s and five were "not run"; on the
  mini they take about 30 s.
  Measured (MAC26FIX): 55.46 s on GitHub's 3-core virtual M1 with macOS 15 (run 47005573897); on the
  same runner with macOS 26 (run 47007279280) the old 60 s budget ran out at importer-cuts, with about 4 s of checks
  left (about 64 s in all); about 37 s on Ryan's M4. It was 60 s until then; 90 s is the 26 worst case plus 40 %.
  At least 16 s of a run is fixed waiting, the same on any Mac (remote-v2: B's 5.3 s trust-bucket wait, the 1.1 s
  decision gap, two 2.1 s meter spans; the 2 s hidden-timer span, pads-note 2.1 s, samples-note 1 s, note 0.6 s). Each check's `at` is when it was reported, in seconds since start.

Checks, in order (`required: false` ones are reported, not gated):

| check | passes when |
|---|---|
| `engine` | `rig_create` returned an engine |
| `load` | `didFinish` for `rig://app/index.html` within 20 s (no navigation failure, no WebContent crash) |
| `hello` | the page's `hello` (seen on `webkit.messageHandlers.rig`) got `ok:true`, `protocol` 1, `minor` ≥ 5 within 15 s |
| `boot` | `await window.__rig.ready` resolved within 25 s and `__rig.engine` is a `BridgeEngine` (the scheme handler's `main.js` patch worked, so the page uses the native core, not Web Audio) |
| `store` | `__rig.store` exists, `get().schema === 2`, at least one song, `loadInfo.status` `ok` or `fresh` |
| `shell` | (lane N0) `window.rig.shell === 'native'`, `isElectron` false, `getInfo().version` equals the bundle's `CFBundleShortVersionString`, `__rigShell.menu` exists and `menuReady()` is true (the controller's onMenu), and the controller merged `recording` / `library` into the shell's `__rigShell` (not replaced it). Also the first proof that RigShellScripts found and injected `app/js/native-shell/*.js` from the bundle |
| `audio` | the page's `audio start` reached the shell: ≥ 12000 frames on the null output within 5 s, 0 render errors, a `state` event `running` |
| `note` (not required) | `play {e:'input'}` + note 60 vel 100 through `rig_post` on the song the page committed: peak > -100 dBFS within 0.6 s |
| `packs` (lane N1) | no `/api/user-patches` request before any pack exists; then the probe builds four files from the current song's export (an auto pack `N1 Auto Ä`, a bank pack `N1 Bank` with `pack.json` and two songs: spaces and non-ASCII on purpose), the shell writes them under `<temp>/Samples` (the self-test's My Samples root), and `controller.rescanPatchPacks()`: `/api/health` says `userPatches: true`, the auto song is in the library, the Song bank has 2 songs, Add to library works, no pack errors (`rig_hostkit` through `RigSchemeHandler`) |
| `samples` (lane N2) | the probe generates a pack (`N2 Keys Ü`: a manifest and a 0.8 s sine WAV in `c 4/`, spaces and non-ASCII on purpose), the shell writes it under `<temp>/Samples`; `controller.rescanUserSamples()` goes through `window.rig.rescanUserSamples` (RigSamples: `rig_hostkit_scan_samples` writes `<temp>/user-samples.json` with file paths, `rig_set_paths`) then `engine.reloadManifests()`: count 1, reloaded, no errors, `user:n2-selftest-keys` listed with group `My Samples`, the manifest file exists, and after slot 0 of the current song takes it (the other slots at gain 0) the core has decoded its sample (`engine.cache.has`) |
| `samples-delete` (lane DELSOUNDS) | a two-sound pack (`DS Cat Ü`: `ds-a/`, `ds-b/`, each with a `.done.json`) written under `<temp>/Samples`; through the page, `rig.deletableSamples()` lists `user:ds-a` as deletable alone, `rig.trashUserSamples(['user:ds-a', '../N2 Keys Ü', '/etc'])` trashes `ds-a/` and refuses the other two (not found), `controller.rescanUserSamples()` reloads; the folder and the old pack manifest are in `<temp>/Trash` (the self-test never uses the real Trash), the pack manifest lists only `ds-b`, `N2 Keys Ü` is untouched, and the list afterwards has `ds-b` and the N2 sampler but not `ds-a` |
| `samples-note` (not required) | note 60 vel 110 on that sampler: the null output peaks > -100 dBFS and 3 dB over the floor measured just before it |
| `pads` (lane N4) | before the host exists the runner writes generated WAVs named by key under `<temp>/Pads Ü` (`C pad`, `F# warm`, `Minor Ü/Am pad Ü`, `Ambience`: no key) beside a `.txt` and a link to a WAV outside the folder, and sets `RIG_PADS_DIR` to it (RigPads.restore's launch path). Then `getInfo().padsRoot` is that folder, `rig.listPads()` lists exactly the 4 pad files (rig_hostkit_list_pads: not the .txt, not the link), the controller's start-up attach and a Rescan (`controller.reloadPads()`) both put the 3 keyed files in the bridge's drone files, 3 of 4 matched. Nothing in it waits on timing |
| `pads-note` (not required) | the current song's drone in files mode, key C, every slot at gain 0: the null output peaks > -100 dBFS after the fade-in (then the drone goes off again) |
| `files` (lane N3, B2) | with a recording started by `controller.record()`: `rig.saveText` and an in-page `<a download>` blob click each write the exact UTF-8 bytes (`é ü — 💡`) into `<temp>/Saves` (`RigFiles.saveDir`: no panel), a plain `location.href = blob:` is cancelled (RigNavigation), and afterwards there was no main-frame commit, `webView.url` is unchanged and the page is the same page |
| `files-recording` (required when the recording started) | the recording is still running after the exports (n0-skeptic O1: a commit would have sent `rec stop`) |
| `files-download` (not required) | 30-files.js `handOff`'s `<a download>` (attached, hidden, `data-rig-handoff`, so the page's listener lets it through; E2, was a detached anchor) arrives as a WKDownload in `<temp>/Saves` with the exact bytes, polled for up to 5 s; a warn here means WebKit did not turn that click into a download (nothing navigates either way) |
| `setlist-file` (SHARE, D110) | a `.rigset` handed to `RigLibrary.handleOpen`, as Finder does: the dialog with its song's name; nothing is added; `rig.shareText` is there |
| `tone-knob` (D109) | `slots.<i>.knob` to 1: the core's own `width` of that place changes; back to 0: it is the old number to the last digit and the song has no `knob`; the dial is on the strip |
| `ready-for-sunday` (D111) | `rig.readiness()` says `lowPower` and `freeBytes`; `readyCheck()` never says ready under a lamp that isn't green; the dialog shows the same and closes |
| `even-out` (D112) | the core measures a song of synths: loudness and peak are numbers, the song is unchanged |
| `remote` (remote lane, D45) | `RigBus.startForTest()` starts `rig_remote` (8450–8459, the setting untouched); over `http://127.0.0.1:<port>`: `/` is the remote page, `/api/pair` with the code gives a 32-hex token, `/api/state` says `ready:true` (the controller's bus state reached the server through `rig.busPublish`), `/api/cmd` PANIC answers `ok:true` and reaches the page's `rig.onBusCommand` with `via:"remote"`; then switched off. A failure on the HTTP calls first suspects ATS for `http://127.0.0.1` |
| `remote-v2` (full remote, REMOTE-FULL step 8) | `RigBus.setV2ForTest(true)` + `startForTest()`: info says `v2` and `fullRemote`; the page's remote-host is up (`__rig.remoteMac.host`, the `rig.remote` v2 members there); a fake phone (`RigSelfTestSocket`, URLSessionWebSocketTask on `ws://127.0.0.1:<port>/ws`, Origin set to the Host) pairs over `/api/pair`, sends `{"auth"}`, gets the v1 view, says `hello` and gets `welcome` (tier control) and a `snap` the page built; `trust` → `pending` with a check number, listed in `info.requests`; `rig.remote.allow` with another number answers `ok:false`, with the card's number `ok:true`, the phone gets `tier trusted` and the page's map says trusted; a trusted `op set settings.monoOutput` is acked ok with its patch (and set back); `rig.remote.remove` → `bye` "removed", tier null; `setV2ForTest(false)` restarts without v2 and the page's remote-host is gone. A failure at the WebSocket first suspects ATS or the Origin check |
| `remote-v2-lock` | Make control (`rig.remote.setControl`) → `tier control`; `RigBus.screenLockChanged(true)` (the DistributedNotificationCenter handler, called directly; the real notifications are MAC_CHECK item 19): `rig.remote.screenLocked()` true in the page, a `ctl` with `screenLocked:true` reaches the phone, a control `cmd droneOff` is acked `locked`; unlocked again |
| `remote-v2-static` (full remote, step 4 + 8) | With Full remote on (`rig_remote_set_static(r, RigPaths.appDir, RigBus.staticBuild)`, CFBundleVersion): `/` is the browser detector (links `/full/`, not the basic page), `/full/` answers 200 with `/v/<build>/` in it, `/v/<build>/remote/full/remote.css` answers 200; after Full remote off, `/` is the basic page again ("Worship Rig Remote") |
| `remote-session-lock` (not required) | remote-mac-skeptic S2: what `CGSessionCopyCurrentDictionary()`'s `CGSSessionScreenIsLocked` said at launch (locked / unlocked / unreadable, which RigBus treats as locked until the app is active or an unlock arrives); the remote-v2 steps then start from unlocked (`screenLockChanged(false)`) |
| `remote-v2-d52` (D52) | A second fake phone B asks for full access and the Mac grants charts only (`rig.remote.allowScope` → `rig_remote_allow_scope`): B is told `charts` and its row has `macLimited` (REVIEW-7 N7-2). B is made control; after its 5 s trust bucket it asks for charts & notes; phone A (full access, allowed at the Mac) gets `{"t":"requests"}` naming B (picks, no check), sends `allow` with B's check and is acked ok; B is told `charts`, info's `lastApproval.by` is A and B's row has `approvedBy` A. B is removed |
| `remote-v2-live` (not required) | D56: with the current song playing, B's (charts) `setChart` for it without `live` is refused `need-confirm` and the Mac's chart is unchanged; sent again with `live: true` it is acked ok and the chart is the new one. Not required: it needs the runner's song to be playing |
| `remote-v2-power` | RigPower's `remote` count is 1 with Full remote on, after the Remove and after the v2-off restart, and 0 once the remote is off |
| `update` (lane N9) | The update check against a fake release list in `<temp>/update-feed.json` (`RigUpdate.feedURL`; no network, and no browser: `opensBrowser` false, the cache in memory, no launch check during the run). The list holds `<major+1>.0.0`, a pre-release `<major>.1000.0`, `<major>.999.0` and `<major-1>.999.0`. Through `window.rig` (70-update.js): `checkForUpdate()` reaches state `update` with latest `<major>.999.0` (the other majors and the pre-release are skipped), current = `CFBundleShortVersionString` and the download URL of `Worship-Rig-arm64.dmg`, and `checking` was seen. The cache is saved. `openUpdate('download')` answers ok and RigUpdate recorded exactly that URL. `updateOpen` of another host and of a github.com path outside the releases is refused |
| `update-urls` (lane N9) | `RigUpdate.safeOpenUrl` (Swift) against the page's `safeOpenUrl` on the probe's 40 URL vectors (R-5's escapes, other hosts / repos / ports, credentials, a query, non-ASCII): it accepts the page's `href` of each of the 7 the page accepts and refuses each of the other 33; and it refuses 5 the page accepts (n9-skeptic N4: `…/tag/v1?`, `…/tag/v1#` and the characters `\|`, `^`, `[`, `]`). The percent-decoding and UTF-8 check are Swift's own (no `removingPercentEncoding`). Lane UPDURL: 17 Swift-only vectors (no page, no WebKit): `\| ^ [ ]` refused raw and percent-encoded in either hex case (`%5E`, `%7c`, `%5B`, `%5D`…; Safari 26's WebKit sends `…/a%5Eb` for `…/a^b`), 6 plain release URLs accepted unchanged. The detail prints the page's hrefs of the 5 stricter cases and the WebKit version |
| `update-off` (lane N9) | The off switch: `settings.updateCheck` set false through the store (shell-mirror → `rig.setUpdateCheck(false)` → `updateSetEnabled`), then `checkForUpdate()` answers `enabled: false`, an `updateFetch` sent past the page is refused by Swift (`off`), and `RigUpdate.fetchCount` shows exactly 1 request for the whole `update` step (the Check now while on). Switched on again after (Swift's `enabled` true) |
| `update-url-parse` (lane N9, not required) | Foundation's `URL(string:)` takes every href `RigUpdate.safeOpenUrl` accepts (updateOpen needs it to open the browser; safeOpenUrl itself uses no Foundation parser) |
| `power` (lane N5) | RigPower: the `display` reason has been held since launch (its IOPM assertion created), the `remote` one only while `startForTest()` runs the remote and not after `setEnabled(false)`; the web view's `inactiveSchedulingPolicy` is `.none` |
| `power-os` (not required) | the same through the OS: IOPMCopyAssertionsByProcess lists "Worship Rig" throughout and "Worship Rig remote" only while the remote runs (what `pmset -g assertions` prints) |
| `menu` (lane N5) | the page has `menuOwnsShortcuts` and `keepsAwake` true and the quit hooks (`quitQuery`, `quitStop`, `windowVisible`, the controller's `stopRecording`); the compiled `RigMenus` table binds ⌘. ⌘⇧F ⌘E ⌘R ⌘, and not ⌘→; `RigMenus.perform("panic")` (Rig › Panic) reaches the page's `rig.onMenu` and the page posts `play panic` to the core. The SwiftUI menu bar itself is only built in the app (step 4 item 19) |
| `quit` (lane N5; required when the recording started) | with a recording from `controller.record()`: `RigApp.prepareQuit` answered Cancel does not proceed and the take keeps running; answered "Stop Recording and Quit" it proceeds, the page's recorder stops (a new WAV > 44 bytes in `<temp>/Recordings`) and the last library backup is written into `<temp>`. Nothing quits |
| `window`, `window-timers` (not required) | the self-test window ordered out: the page gets `rig:window-visible` false and its 100 ms timer keeps at least 70 % of its ticks over 2 s (`inactiveSchedulingPolicy .none`); ordered in again: true. A warn on the first may only mean the transparent test window counts as occluded from the start |
| `menubar` (lane N7) | `RigMenuBar.apply(true)` (no status item, Dock or window change in the self-test): the popover's web view loads `rig://app/mini.html` in a transparent 320×440 stand-in window; its page has the popover shell (`rig.mini`, no `rig` core handler, no `busPublish`, bus transport `rig` both ways) and took a state with seq > 0; a `selectMode` sent by the popover's own bus reaches the controller (`bus-command`) and the new song comes back to the popover; `popoverShown` set the controller's `status.popoverOpen`; the status menu was built from the state ("Now: …", one mode checked, Panic, Quit) and its Next item reached the controller as `nextMode`; a command with `via` from the popover is refused; RigPower holds `menubar` with `.latencyCritical` while the popover is shown |
| `menubar-tray` (lane N7) | `RigMenuBar.trayIsHidden` on nine fixed frames, each with 1.x `tray-visibility.js`'s answer (none, empty, parked at the origin, below the screens: hidden; in either screen's menu bar, either menu bar slid up (auto-hide, full screen), mid-screen: shown) |
| `menubar-hidden` (lane N7, n7-skeptic S3) | the popover shown and the runner's own activity ended: the main window **closed** (willClose, then the web view in no window, as SwiftUI's teardown; a new window takes it back after): after a warm-up, 20 `master` commands 150 ms apart from the app's own clock through `RigBus.localCommand` all reach the controller, matched by value; a trailing state (an explicit flush, 300 ms without a publish, A, then B 30 ms after A's publish is seen; measured from A's send to B's on the page's clock, where bus.js sends B at A + 250 ms at the earliest) takes at most 200 ms with the shell's pump and more than 200 ms (or never) with the pump off (negative control: `RigMenuBar.pumpEnabled` false, the popover's 250 ms timer stopped; a run without its quiet or A's send is tried again, 3 attempts). Then 10 commands with the window ordered out (reported). `menubarHidden` in the JSON has the latencies, the answers matched by value, and the page's own 100 ms timer ticks (finding 9's number) |
| `menubar-latency` (not required) | the closed run: command p95 ≤ 250 ms, every command answered by a published state carrying its value, answer p95 ≤ 300 ms |
| `login-item` (not required) | `SMAppService.mainApp.status` reads as a known value. Read only: nothing is registered or unregistered |
| `menubar-off` (lane N7) | `RigMenuBar.apply(false)`: the `menubar` reason is released once the pumps due have run (the activity stays, without `.latencyCritical`) and the popover's page is dropped; the detail also says whether its web view was released once the stand-in window let go of it |
| `hotkeys` (lane N8) | `RigHotkeys.parseFailures()` is empty (fixed accelerator cases, the R-4 rule); a Carbon `RegisterEventHotKey` of ⌃⌥⇧F9 is `ok`, released (none held) and registered again; through the page's `window.rig` (60-hotkeys.js): `setHotkeys` with ⌃⌥⇧F9 / F10, `Control+Alt+Shift+Banana` (Swift refuses it), `A` (the page refuses it) and two empty rows gives ok / ok / invalid / invalid / none ×3 with two hot keys held; a second spelling of one combination (`Shift+Alt+Control+F9`) is `invalid` without Carbon; `RigHotkeys.deliver` (what the Carbon handler calls) of F9 reaches the page's bus as `nextSong`; under `testHotkey('prevSong')` the F10 press reaches onHotkeyTest (`fired`) and not the bus; `pageCommitted()` keeps this document's keys; pause holds none, unpause two, off none with every state `off` |
| `hotkeys-exists` (not required) | `RigHotkeys.registerRawForTest`: the same combination registered twice in this process, past the swap's own repeat check: the second answers `taken` (`eventHotKeyExistsErr`, −9878). A warn means this macOS lets one process hold one combination twice (NATIVE-GAPS §3 item 4); the swap never does this itself (n8-skeptic N3) |
| `hotkeys-synth` (not required) | only with `RIG_SELFTEST_SYNTH=1` (CI never sets it: a real key press) and `CGPreflightPostEventAccess()` (Accessibility; never requested): a CGEvent ⌃⌥⇧F9 posted at the HID tap reaches the Carbon handler within 1.5 s. Otherwise "skipped". The real key press is step 4 item 24 |
| `importer-scope` (lane N6b; with `RIG_EXS_DIR`, check.sh sets it) | `tools/exs/scope-vectors.json`: every lexical case through `RigImporterScope.classify` and every root list through `libraryRoots` gives the JS mirror's answer (test/unit/native-exs/scope.test.mjs). Pure: no timing |
| `importer-vectors` (lane N6b; with `RIG_EXS_DIR`) | `tools/exs/convert-vectors.json` through `RigConvertMath` (cut, the 10 Hz HPF per segment in double, join, gain, fade): frames and cut maps exact, every check and RMS within `tolerances.native` (1e-5); plus 6 `toFixed` values, a fade start and a gain equal to V8's (n6b-skeptic M1). Pure |
| `importer-escape` (lane N6b) | `RigImporterFS` with links planted in `<temp>/Samples`: a write, mkdir and read through a link to `<temp>/Outside` are ESCOPE, `/etc/hosts` and `/` are ESCOPE, the home itself and a `..` path are refused, a write to a hard link of `Outside/keep.txt` is ESCOPE and a `manifest.json` that is not JSON is EINVAL (n6b-skeptic S1 / S4); remove deletes the link, a tree holding a link and the hard link, and `Outside/keep.txt` stays unchanged |
| `importer` (lane N6b) | a generated library under `<temp>/GB Library Ü` (the .exs of test/unit/native-exs/selftest-library.mjs, a 48 kHz s16be CAF and a 44.1 kHz WAV of the frame-index signal), `RIG_GB_LIBRARY` set to it: through the main page's `window.rig` (80-importer.js → RigImporter → the hidden importer page), the scan lists "Selftest Keys" with 2 of 2 sounds and the native encoder; the import ends `done` (1 imported, m4a); `<temp>/Samples/selftest-keys/manifest.json` lists C3 C4 C5 and the .m4a files exist; no work, probe or old folder is left; every path the primitives wrote is under the temp root; `controller.rescanUserSamples()` then lists `user:selftest-keys`. The detail has the scan and import times. The probe's wait (scan included) ends 5 s before the 90 s budget (MAC26FIX) at the latest (n6b-skeptic T1) |
| `importer-cuts` (lane N6b; not required until two mac-check runs have measured it, n6b-skeptic T2) | the m4a files decoded with AVAudioFile: C3 and C4 have 40000 frames and C5 48000 (44.1 → 48 kHz), each within the AAC priming (2112); the lag that best matches RigConvertMath's expectation at the three ch0 wraps (C3 at 32768, C4 in segment 1 and after the join) is one value within ±2112: cuts and join frame-exact |
| `hotkeys-frame` (not required) | n8-skeptic S1: a hidden about:blank subframe posts `hotkeysApply` through its own `rigShell` handler: refused by `RigShellRouter.allowed` (main frame, rig://app only), nothing held after. "no rigShell handler" in the detail means WebKit gave the subframe none (also safe) |
| `migration` (with `RIG_ELECTRON_BACKUPS`) | `RigLibrary.offerFirstLaunchImport` (newest backup there that parses: the fixture's newer truncated file is skipped, review E5 item 3; pristine library, auto Yes) staged the file, `controller.onMenu('importLatestBackup')` imported it, and a song named the marker is in the library with schema 2 within 10 s |
| `midi` (not required) | `MIDIClientCreateWithBlock` returned 0 |
| `webcontent` | no WebContent process termination |
| `console` | zero page errors: `console.error` calls, uncaught errors, failed resource loads, unhandled rejections, CSP violations (a document-start hook posts each one to `rigSelfTest`) |
| `http` | zero rig:// responses with status ≥ 400 (`RigSchemeHandler.onStatus`) |

Exit 0 only when every required check passed and nothing timed out. `check.sh` also fails the stage when the JSON
says pass but the process exited non-zero: the self-test quits with `exit()`, the path `NSApp.terminate` takes, so
a crash in the core's or WebKit's teardown shows up here (the null output is stopped first).

The result (one line on stdout, keys sorted; check.sh copies it to `selftest.json`):

```json
{"audio":{"engineTime":0,"frames":0,"lateBlocks":0,"renderErrors":0,"sinkStarts":1,"stateRunning":true,"states":[]},
 "boot":{"engineKind":"BridgeEngine","loadStatus":"fresh","ms":0,"phase":"ok","pristine":true,"schema":2,"songs":19,
         "store":true,"userAgent":"...","visibility":"visible"},
 "shell":{"infoError":null,"isElectron":false,"menu":true,"menuOwnsShortcuts":false,"menuReady":true,"merged":true,
          "platform":"macos","shell":"native","version":"2.0.0"},
 "checks":[{"at":0.1,"detail":"...","ms":0,"name":"engine","ok":true,"required":true}],
 "failed":[],"hello":{"caps":[],"engine":"worship-rig-core ...","minor":5,"protocol":1,"sampleRate":48000,"seed":0},
 "host":{"apiVersion":65537,"app":"2.0.0 (1)","core":"...","os":"macOS 15.x","tempRoot":"...","webkit":"..."},
 "migration":{"dir":"...","outcome":"staged","probe":{"hit":true,"schema":2,"songs":2}},
 "note":{"peak":0,"peakDb":0},"page":{"errorCount":0,"errors":[],"http":[],"httpResponses":0},
 "pass":true,"schema":1,"seconds":0,"timedOut":false,"tool":"worship-rig-selftest"}
```

Each check is also logged to stderr as `selftest: ok|FAIL|warn <name>: <detail>` (in `selftest.log`; `check.sh`
echoes them into its own output, so they are in the CI log).

What it covers that nothing else did: the app's first launch (SwiftUI entry point, bundle resources, `rig://`
scheme handler, ES modules over a custom scheme, the `main.js` engine patch, the `window.rig` files
(`app/js/native-shell`, lane N0) and the document-start scripts, localStorage on `rig://app`), the BRIDGE v1 round trip through `WKScriptMessageHandler` and
`evaluateJavaScript`, the realtime core rendering inside the app process, the controller's boot on the native
engine, the RigLibrary first-launch import end to end against a fixture, and a clean quit.

What it cannot cover (stays on the Tier 2 list):
- **Real audio**: AUHAL, the device rate, buffer sizes, xruns, latency (RigAudio.swift and rig_apple_audio.c never
  run; the probe stage covers them on Ryan's Mac).
- **MIDI**: no device, so no CoreMIDI input, timestamps or hot-plug. The page's MIDI comes up "available" with no
  ports (lane NMA adapter: one `midi listen` request at boot, answered by the core).
- **Ryan's ears**: whether anything sounds right; the `note` check only says "not silence".
- **His real library**: the fixture is a synthetic 1.x-shaped backup (two factory songs), not a real export (Lane E 5);
  the real scan of `~/Library/Application Support/*/backups` and the native dialog are skipped.
- **The visible UI**: themes, layout, input; the window is transparent.
- The SwiftUI scene path itself (`WindowGroup`, `RigWebView`, `.onOpenURL`, the menu commands): the self-test builds
  its own window around the same `RigHost`.
- The iPad target (the mode is macOS only).

Lane N3 (2026-11-27): the `files` step's JS (`filesProbe`) runs in `test/unit/selftest/selftest-scripts.test.mjs`
over the real `app/js/native-shell` files; the Swift (RigFiles, the RigNavigation policy, WKDownload) is unbuilt
until mac-check. What the self-test cannot see: the save panel, the open panel, the iPad's Files picker (step 4
item 5, step 5).

Lane N2 (2026-11-28): the `samples` step's JS (`samplesProbe`) runs in `test/unit/selftest/selftest-scripts.test.mjs`
(its WAV is checked sample by sample and its pack through server.js's scanner; the check phase against the real
store). The same scan, manifest and `rig_set_paths` run on Linux through rig-devhost (`samples-devhost.test.mjs`,
the real UI on the native core) and ctest `hostkit-core` (offline core round trip). Unbuilt until mac-check:
RigSamples.swift, the RigSchemeHandler routes, RigPaths.userSamplesManifest, the launch gate in RigHost.

Lane N1 (2026-11-27): the `packs` step's JS (`packsProbe`) runs in `test/unit/selftest/selftest-scripts.test.mjs`
against the real store and server.js's scanner; the Swift around it (RigPaths.userSampleRoots, the RigSchemeHandler
routes calling `rig_hostkit`, the bridging header) is unbuilt until mac-check.

Verified before CI (Linux, 2026-11-25): `rig_apple_null_sink` against the realtime core
(`native/apple/selftest/run-null-sink-test.sh`, gcc 13 / clang 20 `-Werror`, TSan clean); the three JS bodies, the
fixture and its import (`node --test "test/unit/selftest/*.test.mjs"`, 9 tests); the stage's bash paths behind stub
macOS tools and a fake app (shellcheck 0.11 clean); the workflow (actionlint clean). A tree-sitter Swift parse of the
changed files finds no syntax error beyond the grammar's known `#if`-inside-a-type gap (also in the unchanged files).
Not verified: anything that needs the Swift compiler, AppKit or WebKit.

## Known gaps found while building this (owners: core / orchestrator)

- **Realtime sampler without a preload was silent: closed** (CORE1, `reviews/CORE1.md`). The control loop pumps the
  cache every turn and the decode workers wake it; `unit.runtime_cache` gets 128 voices cold. `rig-probe
  --no-preload` gives 121 voices with the probe's default role layout (slot 3 takes the Bass range), 128 with every
  slot full range. Since CORE2A, `cache preload` is also answered asynchronously, so a cold song switch no longer
  stops ticks or live input (`reviews/CORE2A.md`).
- **Three core tests failed in any clean checkout: closed** (INTERFACE_LOG 38): `unit.samples_decode`,
  `unit.samples_process` and `unit.samples_service` now skip when `tools/golden/decode-dump/data/raw*` is absent.

## Mapping of the old Mac/iPad list

| item (REPICKUP section 6, README, SETUP_REVIEW 5) | tier |
|---|---|
| Swift and C compile for both targets, XcodeGen output, `build-core.sh` slices | 0 (`mac-check`) and 1 (`apple-*`) |
| core `ctest` under Apple clang, goldens on macOS | 0 (`build-test` macos-15) and 1 (`core`, goldens excluded) |
| AUHAL at 64/128 frames, granted size, xruns, CPU per voice, D4 'auto' | 1 (`probe`, through miniaudio's Core Audio backend, which uses AUHAL) |
| T07 O6 jitter-free delay = device buffer + one quantum: device latency figures | 1 (`probe.device.core_audio`: device, safety-offset, stream latency frames) |
| CoreMIDI timestamps, real sound, themes, Electron localStorage migration, GarageBand content, iPad install and AVAudioSession | 2 |
| App launch, `rig://` load, bridge `hello`, boot on the native core, library schema, first-launch migration against a fixture, zero console errors / 404s | 0 (`mac-check` `selftest`, E4) and 1 (`selftest`) |
| iPad CPU per voice (D4 iPad profile) | open: needs an iPad build of the probe (no iOS test target yet) |

## IPAD1: Step 5 (iPad install) in the iPad simulator (MacBook, 2026-12-06, `01cdb1d9`)

This is a simulator run, not a real iPad check. It only shows that the iPad app builds, launches and loads its page.
No iPad was available that day. None of the Step 5 boxes above are ticked by this. Findings are on issue #1 (comment
7463850661); lane IPADFIX took the privacy-link size and the star-contrast failures.

**Built and run:**
- Xcode 26.6, iOS 26.5 simulator, iPad Pro 11-inch (M5), Debug.
- `./scripts/build-core.sh` (device slice), then `--sim`, `xcodegen`, `xcodebuild WorshipRig-iPad`: BUILD SUCCEEDED,
  one warning (not examined). Xcode 26 needs the iOS 26.5 platform installed (`xcodebuild -downloadPlatform iOS`,
  8.5 GB) before any iOS build, even for an older simulator.
- The app launches into Perform: Sound OK, ALL 19 READY, MIDI "No device". It opened in the classic layout, so the
  new layout was never run in the iPad app. D64 makes v6 the only layout.

**Not checked in the app:** sound, touch, any tap or key, or any screen other than Perform. Keystrokes sent to the
Simulator didn't reach the app's page.

**Seen in the log:**
- iPadOS 26 says: "`UIRequiresFullScreen` will soon be ignored. Support for all orientations will soon be
  required." Lane PORTRAIT takes this. A local test build with portrait allowed (Info.plist only, not committed)
  started in portrait, and the classic Perform screen looked right by eye in one screenshot.
- One `receive failed: A JavaScript exception occurred` during start-up. The page loaded anyway. IPADFIX traces it.
- The first page took about 20 s, during the simulator's cold start (WebContent took about 4 s to launch). Check the
  time on a real iPad.

**New layout suites.** These ran in desktop browsers (Playwright Chromium, plus WebKit where the suite uses it), one
at a time, not in the iPad app:
- ui-v6-edit 64/64 and ui-v6-bank 24/24.
- ui-v6 98/99. U7c song menu timed out once and passed 3/3 on a rerun. Not a flake but a test bug, timing-dependent:
  the suites' toast clear left the app still counting the cleared warnings, so its "Deleted …" toast was dropped at
  once (fails every run on the Mac mini; fixed in CONTRACT_CHANGES "U7CFIX").
- ui-v6-ipad 30/31. The Settings › About "Privacy policy" link is 84×15 at 820×1180, under 44×44 (IPADFIX).
- ui-v6-themes: 0 of 30 theme runs clean. All 150 failures are one element, the unstarred favourites star
  `.v6e-ch-star`, at contrast 2.69 to 4.22 against 4.5 (IPADFIX).

**Still for the real iPad:**
- every box in Step 5;
- sound, touch, background audio and the AVAudioSession list;
- AirDrop import and Files;
- the free-account limits.

## V6DOCS: what D64 changes in this list (MacBook, 2026-12-07)

D64 (Ryan, 2026-12-06): the new layout is the only layout from 2.0, on the Mac app, the iPad app and Chrome
(CONTRACT_CHANGES "V6ONLY (D64)"). The lines above are left as written; read them with these notes.

- **Step 6** ("switch the new layout on by default") is answered by D64. The new layout is the only layout, and there
  is no Settings switch, so step 6's boxes are not done the way they are written. The store keeps `settings.uiV6` in
  the library but ignores it. 2.0.2 removed the classic code (CONTRACT_CHANGES "D64: classic screens removed
  (2.0.2)"): `?ui6=0` does nothing any more.
- **The switch is gone.** Item 15 ("Settings › Look › Perform view › Try the new layout") and every step that says
  "New layout on" or "with the new layout on": the new layout is always on, so skip the switch and go straight to the
  check. That is items 15, 33 (the sidebar setlist, "if it is on"), 36, 37, 38, 39, 41 and 43. In item 33, use
  Perform layout › Perform for its "Settings › Look › Perform view (new layout: …)" path.
- **The old layout can't be reached** in the Mac or iPad app any more, so skip the steps that check it:
  - item 20: "Where it plays (old)": use Range › Played from only;
  - item 23: "Response (old)": use Touch only; "classic and the new layout": check the new
    layout only;
  - item 36: "in both layouts": the new layout only;
  - item 38: "Old layout (new layout off): the Drone panel names the pad…": skip;
  - item 39: "Old layout (new layout off): the Drone panel says 'Pad speed…'": skip;
  - item 41: "Today's Edit" and "today's Edit menu": star the two sounds in Edit › an
    instrument › **Change instrument** instead, then reopen Change instrument and check the third sound is still
    starred.

## REDPL8: the self-test's flood rows on the mini (2026-12-08, CONTRACT_CHANGES "REDPL8")

Measured with `check.sh --stage selftest` on the mini (the locked desktop Mac; the self-test's window reads hidden),
the app built from each revision into one cache, revisions alternating. "Loaded" = 2 extra busy threads (`yes`).

| Row, value | ab1789ee (before PL8) | 708eddff (PL8) | 2b93a87e (REDPL8) |
|---|---|---|---|
| `plugins-flood` max gap, idle | 46 / 42 / 43 / 43 ms | 45 / 47 / 46 / 44 / 45 ms | 46 / 47 / 45 / 46 ms (gate, the last with `GITHUB_ACTIONS=true`) |
| `plugins-flood` max gap, loaded | 20 / 20 / 20 / 20 ms | 22 / 21 / 21 ms | 20 / 20 / 20 ms |
| `page-hidden-flood` input p95, loaded | (no such row) | -0.1 (FAIL) / 0.1 / -0.0 ms | 0.0 / 0.0 / 1.0 ms |

- `plugins-flood` (required; fails at a 250 ms gap) shows no difference between the revisions here. On GitHub's
  macos-15 VM it read 27 to 114 ms in the 14 runs before PL8, 456 ms on 708eddff (run 47885093956), and 60 ms in
  that run's re-run on the same commit. The 456 ms run's main thread was busy through the flood (305 + 51
  `runJavaScriptInFrameInScriptWorld` calls, in bursts), likely made worse by the VM; the cause was not found. The
  row stays required, and a second failure gets investigated, not put down to the VM: in its run's `webkit.log`
  (uploaded when the self-test fails), count the main thread's (`Worship Rig[<pid>:<main tid>]`)
  `runJavaScriptInFrameInScriptWorld` activities between the flood plugin's "flooding" and "suspended" lines, per
  web process, and compare them with a run before PL8, with the flood's `channelDropped` (fewer is a slower VM).
  No CI run before PL8 has a `webkit.log`: check.sh writes it only when the self-test fails, and they all passed
  (REDPL8 skeptic R2-1). Take the baseline on the mini: `check.sh --stage selftest` at ab1789ee, then the same
  `log show` (check.sh's predicate, `--start` at the run's start) by hand, counted the same way. That compares a
  machine, not a VM; a CI baseline needs check.sh to keep `webkit.log` on a pass (BACKLOG).
- `page-hidden-flood`'s input delay can't go below 0 since REDPL8 (the stamp is whole ms, as the page's `Date.now()`).
- `window-visible` and `window-timers` warn on this mini at all three revisions (not required).

## MAC210: outputs, by hand (2.10, D101)

Needs a Mac with something to plug in. Keep the volume low.

1. Hold a pad, plug in headphones (a USB pair at another rate if there is one), pull them out: the pad goes on each time.
2. Bluetooth headset as the Mac's output: switch it off while a pad plays, then on. The sound moves to the speakers and back by itself.
3. The same with an interface **chosen in Settings › Sound**: off, the sound is on the Mac's default; on, it is back on the interface.
4. Plug in a USB microphone or a webcam while a pad plays: no gap.
5. Sleep for a minute with a pad on, wake: sound within about three seconds.
6. A Mac without any output (a Mac Pro or a virtual machine): a red line, no page over the app; plug something in and it plays.
7. An interface with four or more outputs: Edit › a sound › Advanced › Output › Out 3–4 plays there. A song with Glue up, Settings › Sound ›
   Output names: Glue off for Out 3–4 changes that output only, without a click.

## MIDIOUT: with a real synth (2.11, D103)

1. Edit › a sound › Advanced › MIDI out: the synth's name is there. Play: both sound together, neither first. "Only the synth": Rig is silent.
2. Program and bank: the number on the synth's display is the one in Rig (some count from 0, or by banks of 8). Notes right after a song change sound.
3. Pedal, bend (a song with range 2, one with 12), a wheel that swells the place, Fade out: the synth follows, and is loud again at the next note.
4. Hold a chord, change the song, let go: it ends. The same with PANIC, with the cable pulled and put back, with ⌘Q.
5. A keyboard with its own sounds, Local off, as input and MIDI out: no doubled notes, no loop. The same with Local on and MIDI thru on.
6. An arpeggio against the click: tight. A 5-pin cable with six-note chords: how much they spread.
