# LANE CHECKSH (builder)

Brief: make `bash tools/mac/check.sh --quick --rev HEAD` end with core fully green on the Mac mini (M4, macOS 27.0.1,
Xcode 27.2), apart from golden.* skipped as designed. Four problems found at 7800d52 (core 76 pass / 34 fail):
(1) 28 hostkit tests "Not Run" (the core stage never builds rig_hostkit_tests / rig-hostkit / rig-remote-dev);
(2) 5 node tests fail on a missing `server.js` in the export; (3) `unit.core3` fails `buildMs > 200` on the M4
(173 ms): fix without weakening; (4) the self-test stamps `2.0.0-<HEAD>` from the repo HEAD, not `--rev`.
Rules: read-only git in check.sh, no sudo, no installs; --jobs 4, one heavy build at a time (K2CI lane builds too);
build dirs inside the worktree, ccache; never push; no git stash.

## Steps

- [x] 1. LANE.md + read-through
- [x] 2. Problem 1 fix (core stage builds `core/all`) + static test
- [x] 3. Problem 2 fix (EXPORT_PATHS + server.js, full set from the ctest suite's import graph) + test
- [x] 4. Problem 4 fix (version stamp follows --rev) + test
- [x] 5. Problem 3 fix (test_core3 heaviness check scaled to the box's own bound)
- [x] 6. Gate 2: Apple clang Release, llvm@20 -Werror (26.5 SDK), Apple clang ASan+UBSan: full build + ctest
- [x] 7. Gate 1: `check.sh --quick --rev HEAD`
- [ ] 8. Gate 3: fixtures check; final report here

Next step: the first unchecked one.

## Findings

- Failing-first: test/unit/mac-check/check-sh.test.mjs failed 3 of 4 at be3e3272 (before the fix), 4/4 after 9b1f3d95.
- core3 on the M4 (Apple clang Release, idle): 16 organs 169-174 ms from release to reply (172-179 ms from the
  prepare: the old `> 200` fails every time here, not under load); bound 50 ms; idle gap 37-39 ms.
  Mutation: heavySong(0, 4) -> new check 17 > 50 FAILS; heavySong(0, 8) -> 45 > 50 FAILS; 16 -> ~130 > 50 passes.
- Gate 2 Release (Apple clang 21, Xcode 27.2): full build, ctest 110/110 pass + 13 golden.* skipped (of 123).
- Gate 2 llvm@20 20.1.8 clang++ -Werror, CMAKE_OSX_SYSROOT=MacOSX26.5.sdk: full build 0 warnings, ctest 110/110 +
  13 golden skipped. Apple clang ASan+UBSan (RelWithDebInfo): full build, ctest 110/110 + 13 golden skipped, 0
  sanitizer reports in the log (core3 22.7 s). All three on d634e16d (CMakeLists + test_core3 as committed).
- Gate 1 on df874b3: `check.sh --quick --rev HEAD --jobs 4 --cache <wt>/.probe/check-cache --out <wt>/.probe/check-out`
  exit 0: export PASS, core PASS 110 passed / 0 failed / 0 skipped of 110 (13 golden.* not run, as designed), no
  flaky rerun; apple-mac PASS (3 compiler warnings). Core tree compiled with RIG_GIT_DESCRIBE="df874b3"; the
  xcframework lib says "worship-rig-core 2.0.0 (df874b3)". `--stage selftest` PASS, 55 checks, remote-v2-static
  "build 2.0.0-df874b3" (WebKit 22625.1.29.11.28, macOS 27.0.1).
