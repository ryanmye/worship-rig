# small2-skeptic: review of lane-small2 (LIC-F1 notices, native/VERSION, LIC-F2 js_tanh)

Lane `lane-small2`, worktree `/home/claude/wt-small2`, builder tip 98c1daa9 (base 9e58e73a). Rebased onto
origin/v2-native 853ebd11 for the review, then twice more as the branch moved: onto daaacb56 (busv2-review) and onto
0967fcbf (lane-kbd merge). Every conflict was CONTRACT_CHANGES.md (both sections kept, appended at the end). Reviewer commits are prefixed
`small2-skeptic:`. Not legal advice: licence points below are observations and questions for Ryan.

**Verdict: MERGE** (with the reviewer fixes below, already on the lane). What only CI mac-check / a Mac can verify is
listed at the end.

## Findings

| id | severity | finding | resolution |
|---|---|---|---|
| F1 | medium (licence completeness) | The shipped notices had Chromium's own `LICENSE` ("Copyright 2015 The Chromium Authors", BSD-3 naming Google LLC) only. The WebKit-era files the Web Audio ports come from carry different copyright lines and licence texts (fetched from Chromium 157.0.8103.78): Google 2010 biquad / delay / reverb / audio_param / audio_utilities / audio_buffer_source_node, Google 2011 dynamics_compressor, Google 2012 periodic_wave / oscillator_node, Google 2013 up/down_sampler, Intel 2012 direct_convolver; three texts (BSD-2 "Apple Inc.", BSD-2/BSD-3 "Apple Computer", BSD-3 "Google Inc."). Their clause 2 asks binary copies to reproduce *those* notices. | Fixed (3a1d4edd): `native/core/third_party/chromium/NOTICE.webaudio`, the texts grouped by licence with each file's copyright line, comment markers removed, otherwise verbatim; added to the Chromium row, so it ships (13 files now). The modern files ("Copyright 20xx The Chromium Authors … BSD-style license") stay covered by `LICENSE`. |
| F2 | low | `resampler_updown.cpp`'s header said "Copyright (C) 2013 Google Inc. / The Chromium Authors" for up_sampler + down_sampler + direct_convolver; direct_convolver.cc is "Copyright (C) 2012 Intel Inc.". | Fixed (3a1d4edd), comment only. |
| F3 | low (robustness) | `stage-licenses.sh` took only the **first** backticked path of the last cell, so a row naming two notices would silently ship one (F1's fix needed two). A row without the closing pipe (valid Markdown) failed with "names no licence file". | Fixed (319fcc7d): every backticked path in the last cell ships; closing pipe optional; CRLF and aligned separators (`\|:---\|`) accepted. A shipped row with no file, or a file missing from the checkout, still fails. New test on a scratch checkout (native-notices.test.mjs). |
| F4 | low (tests) | `num_tanh_test`'s digest canonicalises NaNs and reaches the branch thresholds only through its stride-16 high words (low words 0 / ~0 / random): `nextbelow(22)`, `nextbelow(1)`, `nextbelow(2^-55)` and expm1's internal cuts were never hit exactly. | Fixed (b365aa49): a second case pins ±0 (sign), ±inf → ±1, five NaN patterns → NaN, and the bits on both sides of 2^-55, 2^-54, 0.25 ln2, 0.75 ln2 (expm1's 0.5 ln2 / 1.5 ln2 reductions), 1, 2.5 ln2/2 and 20.5 ln2/2 (k cuts, incl. k = 20), 22, plus min / max subnormal, min normal, ±DBL_MAX. Values measured on the **previous** port (g++ and clang identical). NaN payloads stay unpinned on purpose (arm64 vs x86 may differ; JS doesn't observe them). |
| O1 | doc | LICENSES.md didn't name compressor.cpp's glibc `log10f` (Sun notice) and `logf` (Arm) under any row. Both notices already shipped. | Fixed (b7b6edc9): rows and `LICENSE.fdlibm`'s preamble name them. |
| O2 | doc | MAC_CHECK's release-native trigger list lacked the two new path filters. | Fixed (bd6ab3a0). |
| O3 | low | `test_version.cpp` read native/VERSION with `getline` and no strip; CMake strips. A CRLF checkout (future Windows CI) would false-fail. | Fixed (bd6ab3a0). |
| O4 | info | `dr_mp3.h` also ends with minimp3's CC0 dedication (lieff). `dr_libs/LICENSE` is verbatim the dual licence only (checked: identical to both headers' text). CC0 asks for no notice; not changed. | none |

## Checks

### 1. LIC-F1 notices

- **Coverage.** Every vendored or ported component the core links has a shipped row: Chromium ports (+F1), V8
  ieee754 / sinh / cosh, LLVM libc, Arm optimized-routines (pow, compressor's logf), fdlibm (js_tanh, compressor's
  log10f), pffft, dr_libs, Unicode/ICU collation data (`LICENSE.unicode`), yyjson, Nayuki qrcodegen (MIT, remote
  lane; in `rig_third_party`, so in the xcframework). `src/time/LICENSE.chromium` is the same 2015 Chromium Authors
  BSD-3 text as `third_party/chromium/LICENSE` (comment-prefixed), so not shipped twice. doctest / acorn / miniaudio
  are correctly "not shipped". native/apple and app/ contain no third-party code (grep).
- **New licence files.** `LICENSE.fdlibm`'s notice block is byte-identical to js_tanh.cpp's (the standard Sun 1993
  text). `dr_libs/LICENSE` is byte-identical to the licence block at the end of dr_mp3.h and of dr_wav.h (`diff`).
- **Parser**: see F3. Output on the current table unchanged before my change (md5 of `--list` equal), 13 paths
  after F1.
- **XcodeGen/YAML**: `build/Licenses` is `type: folder`, `buildPhase: resources`, not optional, in both targets (same
  shape as `../../app`); js-yaml parses project.yml (native-notices test, not skipped). Every xcodegen call site
  (package-release.sh, release-native.yml iPad job, tools/mac/check.sh apple-mac / apple-sim) runs `build-core.sh`
  first, which stages the folder before the core build; check.sh builds from a `git archive` export, and
  stage-licenses.sh needs no git (root from its own path). A developer running xcodegen before build-core.sh gets
  XcodeGen's missing-source error (intended: README order is build-core then xcodegen).
- **Workflow**: the iPad step runs in `native/apple` (`scripts/stage-licenses.sh` resolves); the Mac job's
  `package-release.sh --clean` rebuilds through build-core.sh, so the folder exists for `--check`. The path filter
  adds stage-licenses.sh and native/VERSION, so this lane's push triggers a release-native dry run (wanted).
- **Swift (read only)**: `licenseFiles()` is `static` and called from the `static info()`, so the unqualified call
  compiles; the `filter` closure's type comes from context; `[String]` fits the `[String: Any]` literal.
  `Bundle.main.resourceURL` is `Contents/Resources` on macOS and the bundle root on iOS, matching where a folder
  reference lands.

### 2. Engine version

- native/VERSION 2.0.0 = project.yml `MARKETING_VERSION` "2.0.0" (both targets use `$(MARKETING_VERSION)`).
- No false failures found: the sha comes from `git rev-parse --short HEAD` (works in a shallow checkout; a
  `git archive` export gives `nogit`), and nothing but the prefix `worship-rig-core <v> (` and the closing `)` is
  tested (ctest `unit.version`, devhost e2e). Tag-less pushes / dispatches skip the tag comparison (`expect=""`);
  the builder's test runs the Version step as a script against branch, rc-tag and mismatch cases.
- 1.x unaffected: `git diff origin/v2-native...HEAD` touches neither package.json nor release.yml; the Electron build
  only packs LICENSES.md, whose 1.x-facing headings are unchanged.

### 3. LIC-F2 js_tanh

- **My own old-vs-new probe** (`/home/claude/scratch/small2-skeptic/probe/`; old = `git show
  origin/v2-native:native/core/src/num/js_tanh.cpp`, namespaces renamed, both compiled as the build does:
  `-O3 -ffp-contract=off -fno-finite-math-only -fno-math-errno`, -Werror):

  | set | inputs | old ≠ new (exact bits, NaN payload incl.) | new ≠ glibc ::tanh |
  |---|---|---|---|
  | uniform random 64-bit patterns | 20,000,000 | 0 | 0 |
  | random in 2^-56 ≤ \|x\| < 23 (high word uniform, random low word, sign) | 30,000,000 | 0 | 0 |
  | ±1e5 ulps around 2^-55, 2^-54, 1, 22, 0.25 ln2, 0.75 ln2, 0.5, 2, 11, 28 ln2, 2^-28 | 4,400,022 | 0 | 0 |
  | ±2e5 ulps around every expm1 k cut, \|x\| = (n − ½) ln2 / 2, n = 1..64 | 51,200,128 | 0 | 0 |
  | specials, 1e6 subnormals, 2e5 NaNs (quiet / signalling, both signs) | 1,200,010 | 0 | 0 |
  | **total** (g++ 13.3 and clang 20, each) | **106,800,160** | **0** | **0** |

  Also with `-ffp-contract=fast -march=haswell` (not what the build uses): 0 / 0. The k-cut set targets the one
  multiply-add both ports leave unfused (`invln2 * x ± 0.5`); no difference there either.
- The pinned digest test plus F4's table run in ctest `unit.num` under g++, clang++-20 -Werror and ASan+UBSan (below).
- **Code reading.** The rewrite is the previous port with fdlibm's names: same branches, same 12 fmas, the same
  R1/R2/R3 split (now p01/p23/p45), `addToExponent` (64-bit add of `k << 52`) = `setHighWord(hi + (k << 20))`.
- **The LICENSES.md note** is accurate and appropriately hedged: it says the evaluation order is forced by the bits,
  that the new code performs the same arithmetic as glibc's build, that it is not clean-room, and that whether that
  order was ever LGPL-covered expression is Ryan's call. One nuance worth knowing: glibc's split *is* Estrin's scheme
  for this polynomial, so "re-derived" means the text was rewritten, not that a different method was found. The note
  says as much ("necessarily performs the same arithmetic"). Not legal advice: a four-term evaluation order that the
  required output dictates looks to me like a functional choice, and glibc's own `s_expm1.c` carries only the Sun
  notice; but that is Q1 below, not a conclusion.

## Gates (rebased tree)

All on tree ccc6b349 (rebased; later commits are this report and LANE.md only). The lane changes `native/core/src`
(version, tanh, a comment), so the full set ran, one at a time.

| gate | result | notes |
|---|---|---|
| ctest g++ 13 Release | 97/98, 0 failed | `golden.touch` skipped (as on base); `unit.num` (digest + F4 table), `unit.version` pass |
| ctest clang++-20 Release (-Werror) | 97/98, 0 failed | `golden.touch` skipped; no warnings |
| ctest ASan+UBSan (g++, RelWithDebInfo) | 96/98 first run, then `unit.core3` passed alone | core3 failed its wall-clock tick-gap bound (`765.63 < 250` ms) at load ~6 with another agent's build running; rerun at load ~1: pass (known timing flake, SESSIONS.md). No sanitizer reports. |
| fixtures | byte-identical | base renders: origin/v2-native 853ebd11, g++ `rig_render`, all 117 golden-out files the 13 golden lists produce; `diff -rq` against the lane's g++, clang and ASan golden-out: identical. `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` empty |
| `gates.mjs unit,shell-unit,native-shell,settings` | PASS / PASS / PASS / PASS | unit 790 pass (31 skip, as usual) incl. native-notices 7/7; native-shell 27/27 (About row); settings 119/119; `PLAYWRIGHT_BROWSERS_PATH=/root/.cache/rig-pw` |

After the rebase onto daaacb56 (both sides touched `native/core/CMakeLists.txt`): g++ Release full ctest 101/102
(`golden.touch` skipped), clang++-20 configure ok. After the rebase onto 0967fcbf (both sides touched
`native-shell.pw.mjs`, MAC_CHECK.md, CONTRACT_CHANGES.md): `gates.mjs native-shell,unit` on tree 3cc6714c: PASS /
PASS; fixture folders clean. Build dirs and the base worktree were deleted afterwards. ccache is not installed on this box, so the builds ran
without it (RESUMABLE asks for it; nothing to point it at).

## Questions for Ryan (not legal advice)

1. **js_tanh (LIC-F2).** The file's text no longer copies glibc's, but its arithmetic must equal glibc's 1997
   Shimizu split (Estrin's scheme), and it was written by a session that had read the previous port. Are you content
   to treat it as Sun-notice-only code? The alternative the earlier review named, keeping the file under LGPL on its
   own, would conflict with CLAUDE.md's "never GPL / LGPL" rule for 2.0 and would bring LGPL's relinking terms into a
   statically linked app, so it is not a cheap fallback.
2. **Chromium notices (F1).** NOTICE.webaudio lists the WebKit-era upstream files the ports name. Some of the listed
   files (audio_param, audio_utilities, oscillator_node, audio_buffer_source_node) may only have been read, not
   copied; listing them over-attributes, which is harmless. Happy with "list every upstream file a port names"?
3. **Version bumps** (builder's Q2): two files (native/VERSION, project.yml MARKETING_VERSION), any mismatch stops
   CMake and CI. Fine?

## Only CI mac-check / a Mac can verify

- XcodeGen accepting `build/Licenses` in both targets and Xcode copying it to `Contents/Resources/Licenses` (Mac) and
  `Licenses/` (iPad); `package-release.sh --check` and the iPad `--check` passing on the next release-native dry run
  (this lane's push triggers one).
- `RigInfo.licenseFiles()` compiling, the About row showing 13 files.
- The self-test `core` line reading `worship-rig-core 2.0.0 (…)`.
- `unit.num` (digest + threshold table) on macOS arm64 (native-core.yml macOS ctest): the cross-platform bit check of
  the explicit-fma port.
