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
- [ ] 4. Gates: goldens byte-identical vs base (g++, clang), ctest g++ / clang++-20 / ASan, shell-unit, unit
- [ ] 5. Report below, tip SHA; delete build dirs

## Next step
4. Done on the final tree (5779ce6f content): g++ Release ctest 93/95 (golden.touch skipped as on base: no reference
   WAVs; unit.core3 tick-gap bound fails under load ~8, and the main checkout's own rig_tests fails the same bounds
   at the same load); 117 golden files byte-identical to the base renders (`diff -rq`). Running: clang++-20 build +
   ctest (log .probe/final-clang-ctest.log). Then: golden cmp clang vs base, ASan, gates shell-unit,unit
   (+ native-shell for the About row, settings), core3 retry when quiet, report, delete build dirs.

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
