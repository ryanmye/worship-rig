# LANE small2 (builder): LIC-F1 notices in the native app, engine version string, LIC-F2 js_tanh provenance

Brief: three small 2.0 items. (1) LIC-F1: the native .app (Mac + iPad, native/apple/project.yml) ships LICENSE,
LICENSES.md and every shipped third-party licence text from LICENSES.md "Third-party code" (not doctest, acorn,
miniaudio), and package-release.sh fails if any is missing from the built app; optional tiny About listing.
(2) rig_version_string reports the real version from one source of truth instead of "0.1.0-skeleton"; release
workflow / package-release.sh agree; MAC_CHECK note + tests updated. (3) LIC-F2: re-derive the Shimizu 1997 lines
(split R1/R2/R3 evaluation in glibc s_expm1.c) in js_tanh.cpp from fdlibm + IEEE arithmetic so the file carries only
the Sun notice, bit-for-bit identical (old-vs-new bit test over many doubles before the old copy goes; goldens and
num parity tests), else stop and write up the difference. Update LICENSES.md's js_tanh note.
Don't touch bus/remote files or the N5/N7 Swift menu/app-delegate files (remote lane). Never push / stash.

Worktree /home/claude/wt-small2, branch lane-small2 from origin/v2-native 9e58e73a. Build dirs:
native/core/build-s2-{gcc,clang} (+ asan), deleted at the end. Probe logs: .probe/.

## Checklist
- [x] 0. Read brief docs; base g++ build + golden renders saved as the byte-identical baseline (.probe/base-golden-gcc,
      117 files from 12 golden.* tests at base 9e58e73a; golden.touch skipped there too)
- [x] 1. Version: native/VERSION, CMake reads it, rig_version_string, project.yml/release-native.yml/package-release
      agree, MAC_CHECK note, tests (ctest unit.version, unit native-notices, devhost e2e) — built/run in step 4
- [x] 2. LIC-F1: project.yml Licenses folder for both targets, package-release.sh check, Linux lint test, About row
- [x] 3. LIC-F2: re-derived js_tanh.cpp + old-vs-new bit test (old copy in tests), run it, then drop the old copy and
      keep a pinned digest test; LICENSES.md + src/num/README.md notes (0782b99f: stride-1 0 of 384,239,887 differ;
      e06a73d7 drops the copy)
- [x] 4. Gates: goldens byte-identical vs base (g++, clang, ASan), ctest g++ / clang++-20 / ASan, unit, shell-unit,
      native-shell, settings
- [x] 5. Report below, tip SHA; build dirs deleted

## Next step
None: built and reported (below). Next is the skeptic.

## Findings / notes
- LIC-F2 probe (/home/claude/scratch/small2/probe.cpp, logs in .probe/probe-{gcc,clang}-1.log): 400,239,884 inputs
  (every high word 0x3c700000..0x4036ffff both signs x {low 0, low ~0, 1 random} + 2e7 random patterns + edges):
  re-derived vs previous port 0 differ (g++ 13.3 and clang 20); glibc 2.39 ::tanh on this FMA box vs both: 0 differ.
  fdlibm's original Horner r1: 14535 differ (fused) / 14534 (unfused); Estrin without the fusions: 46. So the
  Estrin evaluation order is forced by the bits; the rewrite necessarily performs glibc's arithmetic.
- Version source: native/VERSION, not package.json (1.1.0 = the Electron 1.x line, release.yml's v1 tag check) and
  not project.yml alone (the core builds without Xcode: Linux CI, devhost, Windows later). project.yml keeps a
  checked copy because XcodeGen can't read a file.

## Open questions

## Report (builder, 2026-11-28)

### What was done
1. **LIC-F1, licence notices in the native app.** `native/apple/scripts/stage-licenses.sh` (`--list` | `<dir>` |
   `--check <dir>`, bash 3.2) takes its list from LICENSES.md's "Third-party code" table: `LICENSE`, `LICENSES.md`,
   plus the backticked licence file of every row not marked "not shipped". Today that is 12 files: chromium,
   v8_ieee754, llvm_libc, arm-optimized-routines, fdlibm, pffft, dr_libs, unicode, yyjson, qrcodegen. doctest, acorn
   and miniaudio are left out. A shipped row with no file makes the script fail, and so does a named file missing
   from the checkout. Two new files give every shipped row a licence file:
   - `native/core/src/num/LICENSE.fdlibm`: js_tanh's Sun notice.
   - `native/core/third_party/dr_libs/LICENSE`: the dual licence from the end of both headers, verbatim (the two
     headers' texts are identical).
   - `build-core.sh` stages `native/apple/build/Licenses` before the core build.
   - `project.yml` copies `build/Licenses` into both targets. It is a folder reference with the same shape as
     `../../app` and `../../docs` (`type: folder`, `buildPhase: resources`, not optional).
   - `package-release.sh` checks `Resources/Licenses` byte for byte (`--check`). release-native.yml's iPad job runs
     the same check on `$app/Licenses`.
   - Settings › About in the native app has a new row, "Licenses: PolyForm Noncommercial 1.0.0; N license files
     (LICENSE, LICENSES.md, third-party notices) in the app's Licenses folder". It reads a new
     `getInfo.licenses`, which `RigInfo.licenseFiles()` in RigShellRouter.swift fills.
   - LICENSES.md says which notices ship and where.
2. **Engine version.** `native/VERSION` (2.0.0) is the single source of truth.
   - Why not package.json: its 1.1.0 is the Electron 1.x line, which release.yml checks against v1 tags.
   - Why not project.yml alone: the core builds without Xcode (Linux CI, devhost, Windows later).
   - project.yml keeps `MARKETING_VERSION` as a checked copy, because XcodeGen can't read a file.
   - CMake reads native/VERSION into `project(VERSION)` and a `RIG_VERSION` define. Configure stops with an error if
     native/VERSION isn't X.Y.Z or if project.yml's MARKETING_VERSION differs (tested on a scratch tree: match, a
     mismatch, a 2-part version, a missing project.yml).
   - `rig_version_string()` now returns `worship-rig-core 2.0.0 (<sha>)`; an `#error` stops a build that lacks
     RIG_VERSION.
   - release-native.yml's Version step fails unless native/VERSION = MARKETING_VERSION (and = the tag on a tag).
     `package-release.sh` always checks the bundle version against native/VERSION. The workflow's `paths` filter
     now includes stage-licenses.sh and native/VERSION.
   - MAC_CHECK step 7 is ticked and its release-native notes are updated.
   - Tests: ctest `unit.version` (the string, and that the hello reply's `engine` field equals it); devhost e2e pins
     the version (opt-in suite); `test/unit/release/native-notices.test.mjs` (version agreement, and the Version
     step run as a script in bash against mismatch cases).
   - Nothing pinned the old string: tests matched only the `worship-rig-core` prefix.
3. **LIC-F2, js_tanh.cpp.** I rewrote the file from fdlibm 5.3 `s_tanh.c` / `s_expm1.c` using fdlibm's names
   (Q1..Q5, one, huge, tiny). expm1's polynomial is written out from the polynomial itself, using Estrin's scheme
   with one fma per step. The file now carries the Sun notice only.
   - **The bits force the evaluation order.** fdlibm's own Horner order changes 14535 of 4.0e8 tanh values (14534
     unfused), and Estrin without the fusions changes 46. So the new code necessarily performs the same arithmetic
     as glibc's build. What changed is the text: none of glibc's lines are carried over.
   - **Not a clean room.** I had read the previous port before writing the new one.
   - **Not legal advice.** Whether an evaluation order that the bits dictate was ever LGPL-covered expression is
     for Ryan to decide. LICENSES.md's note now says all of this.

### Evidence (this box, x86-64 with FMA, glibc 2.39)
- Old vs new tanh bit patterns:
  - Probe (`/home/claude/scratch/small2/probe.cpp`, logs `.probe/probe-{gcc,clang}-1.log`): 400,239,884 inputs,
    0 differ, on both g++ 13.3 and clang 20. The inputs are every high word 0x3c700000..0x4036ffff, both signs, with
    the low words 0, all ones and one random value, plus 2e7 random bit patterns and the edge values.
  - The same probe found this box's glibc `::tanh` equal to both implementations on every input.
  - In-tree transient test (commit 0782b99f, `RIG_TANH_STRIDE=1`): 0 of 384,239,887 differ.
  - e06a73d7 then deleted the old copy. `tests/num_tanh_test.cpp` keeps a digest test (912465f63785a669, measured
    on the old port, over 24,765,007 inputs).
- Fixtures: base renders were taken at 9e58e73a with g++ (117 files from 12 `golden.*` tests). The lane's
  golden-out is byte-identical to them (`diff -rq`) under g++ Release, clang++-20 Release and ASan+UBSan.
  `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` is empty.
- ctest on the final tree:

  | build | result | notes |
  |---|---|---|
  | g++ Release | 93/95 at load ~8 | `golden.touch` skipped, as on base. `unit.core3` failed its wall-clock tick-gap bound (54–138 ms against bounds of 50–112 ms). The main checkout's own rig_tests fails the same bounds at the same load, and core3 passed on a retry at load 2. |
  | clang++-20 Release -Werror | 94/95 | `golden.touch` skipped; no warnings |
  | ASan+UBSan (g++) | 94/95 | `golden.touch` skipped; no sanitizer reports |

  On every build, `unit.num` (the Chromium vectors and the digest) and `unit.version` passed.
- `node tools/cloud/gates.mjs unit,shell-unit,native-shell,settings` on tree 59651eec: all PASS. Two notes:
  - The box's Playwright browser is now chromium_headless_shell-1243, while playwright-core 1.56 looks for 1194, so
    the browser suites failed at launch (0.6 s). I ran them with `PLAYWRIGHT_BROWSERS_PATH=/home/claude/scratch/
    small2/pw`, a symlink shim to the 1243 binary. That is box tooling, not the repo.
  - The orchestrator's later policy said shell-unit + unit only for JS. RESUMABLE's "Gate scope" maps settings.js to
    settings + native-shell, so I ran both. native-shell covers the new About row.
- Swift: tree-sitter-swift found 0 ERROR nodes in all 14 Shared/*.swift files. stage-licenses.sh was exercised on
  Linux by the unit test: stage, check, stale / changed / missing files, refusing a foreign folder, usage errors.

### Only CI mac-check / a Mac can verify
- XcodeGen accepting `build/Licenses` as a folder reference in both targets, and Xcode copying it to
  `Contents/Resources/Licenses` (Mac) and `Licenses/` (iPad).
- `package-release.sh`'s `--check` passing on the real Release app (the next release-native dry run: this lane
  touches its path filter).
- `RigInfo.licenseFiles()` compiling, and the About row showing 12 files.
- The self-test `core` line saying `worship-rig-core 2.0.0`.
- The digest test on macOS arm64 (native-core.yml's macOS ctest job). That is also a cross-platform bit check of the
  fma port.

### Merge note
`git merge-tree` against origin/v2-native (fc52fdd2, 50 commits ahead) gives one conflict, in CONTRACT_CHANGES.md.
Both sides appended a section at the end; keep both.

### Open questions for Ryan
1. LIC-F2: is the rewrite enough? The arithmetic has to equal glibc's (the bits force it), the text no longer
   copies it, and the rewrite is not clean-room. The alternative is to keep js_tanh.cpp under LGPL on its own.
2. A version bump now edits two files, native/VERSION and project.yml MARKETING_VERSION, and CMake / CI refuse a
   mismatch. Is that acceptable, or should project.yml be generated?

## Skeptic (small2-skeptic, 2026-11-28)

Rebased onto origin/v2-native 853ebd11 (CONTRACT_CHANGES conflict: kept both). Report: native/docs/reviews/small2-skeptic.md.

- [x] rebase
- [x] own tanh old-vs-new probe (/home/claude/scratch/small2-skeptic/probe: 1.07e8 inputs, g++/clang, + contract=fast)
- [x] num_tanh_test: pinned special values + both sides of each threshold
- [x] Chromium per-file notices (WebKit-era Google/Apple/Intel texts) in the shipped Licenses folder
- [x] stage-licenses.sh parser robustness
- [x] gates: ctest g++ / clang++-20 / ASan, fixtures, unit, shell-unit, native-shell, settings (all pass; ASan core3 flake passed on rerun)
- [x] report: native/docs/reviews/small2-skeptic.md, verdict MERGE

Findings so far:
- F1 (licence completeness): the shipped notices carry Chromium's LICENSE (Chromium Authors) only; the WebKit-era files
  ported (biquad.cc Google 2010, dynamics_compressor.cc Google 2011, delay.cc Google 2010 / Apple-Inc text,
  up/down_sampler.cc Google 2013, direct_convolver.cc Intel 2012 / Apple text, ...) carry their own copyright lines and
  licence texts, which BSD's binary clause wants reproduced. resampler_updown.cpp's header omits Intel 2012.
- O1: digest canonicalises NaN and reaches the thresholds only via its stride; added an explicit table.
