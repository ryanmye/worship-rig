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
- [x] 8. Gate 3: fixtures check; final report here

Next step: none; review round 1 done, report below. Orchestrator: remove LANE.md at merge; delete build-checksh/
(~1.1 GB) and .probe/ (core3 run logs only now).

## Review round 1 (native/docs/reviews/checksh-skeptic.md on review-checksh f629c96b: MERGE AFTER FIXES)

- [x] S1 test_core3: subtract a small wake slack (kWakeSlackMs = 10), not max(40, idleGap); fix the comment;
      isolated light-song mutation; core3 x20 idle, x12 under 16 `nice yes`
- [x] N1 correct the 8-organ claim (CONTRACT_CHANGES, LANE.md) with measured numbers
- [x] N2 check-sh.test.mjs test 4: guard on `git rev-parse --show-toplevel` == ROOT
- [x] N5 test for check.sh `--src` unsetting RIG_GIT_DESCRIBE (fails without the line)
- [x] N6 RigBus.swift:429 stale "(nogit)" comment
- [x] N3, N4, N7: listed as known nits (not fixed)
- [x] Gates again: 3 configs full build + ctest, fixtures, check-sh.test.mjs

## Findings

- Failing-first: test/unit/mac-check/check-sh.test.mjs failed 3 of 4 at be3e3272 (before the fix), 4/4 after 9b1f3d95.
- core3 on the M4 (Apple clang Release, idle): 16 organs 169-174 ms from release to reply (172-179 ms from the
  prepare: the old `> 200` fails every time here, not under load); bound 50 ms; idle gap 37-39 ms.
  Mutation (first version, superseded by review round 1): heavySong(0, 4) -> 17 > 50 FAILS; heavySong(0, 8) ->
  45 > 50 failed in my one run, but the review measured 51-63 > 50 (pass) in three: 8 organs sat on the line, and
  `buildsOffThread == 16` failed for any N != 16 anyway (review N1). Current numbers: see review round 1 below.
- Gate 2 Release (Apple clang 21, Xcode 27.2): full build, ctest 110/110 pass + 13 golden.* skipped (of 123).
- Gate 2 llvm@20 20.1.8 clang++ -Werror, CMAKE_OSX_SYSROOT=MacOSX26.5.sdk: full build 0 warnings, ctest 110/110 +
  13 golden skipped. Apple clang ASan+UBSan (RelWithDebInfo): full build, ctest 110/110 + 13 golden skipped, 0
  sanitizer reports in the log (core3 22.7 s). All three on d634e16d (CMakeLists + test_core3 as committed).
- Gate 1 on df874b3: `check.sh --quick --rev HEAD --jobs 4 --cache <wt>/.probe/check-cache --out <wt>/.probe/check-out`
  exit 0: export PASS, core PASS 110 passed / 0 failed / 0 skipped of 110 (13 golden.* not run, as designed), no
  flaky rerun; apple-mac PASS (3 compiler warnings). Core tree compiled with RIG_GIT_DESCRIBE="df874b3"; the
  xcframework lib says "worship-rig-core 2.0.0 (df874b3)". `--stage selftest` PASS, 55 checks, remote-v2-static
  "build 2.0.0-df874b3" (WebKit 22625.1.29.11.28, macOS 27.0.1).
- Gate 1 also at 9b1f3d95 (fixes 1, 2, 4 in; core3 still the old check), `--stage core`, same in-worktree cache,
  worktree HEAD at 8ff2b28: stamp RIG_GIT_DESCRIBE="9b1f3d9" (the --rev, not HEAD), core 109/110, the one failure
  unit.core3 `CHECK( buildMs > 200 )` at 172.2 ms (ctest -j4) and 155.7 ms (serial rerun).
- Gate 3: `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` empty. No file under
  native/core/src or app/js changed; no fixture holds the version string.

## Final report

### 1. 28 hostkit suites "Not Run" (+ the node tests that spawn rig-hostkit / rig-remote-dev)
- Root cause: the core stage built `rig_tests rig_render rig-golden rig_bench` only; native/core/CMakeLists.txt
  registers ctests for `rig_hostkit_tests` (28 suites) and node tests needing `rig-hostkit` (RIG_HOSTKIT_CLI) and
  `rig-remote-dev` (RIG_REMOTE_DEV). unit.hostkit-bus-parity and unit.hostkit-remote-v2-e2e failed on the missing
  binaries (remote-v2-e2e: `spawn .../rig-remote-dev ENOENT`), not on server.js.
- Fix (9b1f3d95): build `core/all`, Ninja's per-directory target = every target native/core defines (verified with
  `ninja -t query core/all`: the 11 core targets incl. the three missing ones). New core targets are covered too.
- Fails without it: test/unit/mac-check/check-sh.test.mjs test 1 (parses every add_test COMMAND / $<TARGET_FILE:x> /
  ENVIRONMENT target and checks check.sh's build line) failed at be3e3272 with [rig_hostkit_tests, rig-hostkit,
  rig-remote-dev]; passes after.

### 2. "Cannot find module .../src/server.js"
- Root cause: EXPORT_PATHS left out server.js; unit.hostkit-parity, -samples-parity and -pads-parity require it.
  It is the only missing file: the test walks the import graph (relative imports, require, `path.join(root, '…')`
  literals) of every node script ctest runs (the 5 hostkit/remote node tests, gen-params.mjs, run_golden.cmake's
  compare.mjs) and found nothing else outside EXPORT_PATHS and no npm package imports. server.js needs only node
  builtins and package.json (already exported).
- Fix (9b1f3d95): `EXPORT_PATHS="$EXPORT_PATHS server.js"`.
- Fails without it: check-sh.test.mjs test 2 failed at be3e3272 with ['server.js'].

### 3. unit.core3 `CHECK(buildMs > 200)` at test_core3.cpp:292
- Root cause: not load. The M4 is fast: 16 organs build in ~145-180 ms when idle, so a constant fitted to ~1 s
  (Linux) and ~300 ms (macos-15) fails on every run here (172.2 and 155.7 ms in the 9b1f3d95 check.sh run).
- What the check proves: that the switch's build was heavy enough for `gap < bound` to tell an inline build (which
  would hold the loop for the whole build) from an off-thread one. So the needed condition is "the build outlasted
  this box's bound", and the bound is already measured on the box (gapBound of the idle loop).
- Fix (d634e16d, reworked in review round 1: 1089170e, 68fecc87, 25f9096f): workMs = from the switch lane's release
  (SwitchHold holds the job before it builds) to the prepare's reply;
  `CHECK(workMs - kWakeSlackMs > std::max(bound, 1.5 * kMaxGapMs))`, kWakeSlackMs = 10 (the held lane's 2 ms poll +
  the control loop's 4 ms wait; the reply is not tick-aligned, review S1). Floor 75 ms in Release (375 sanitized) on
  an idle box, the bound itself above it. Off-thread is also shown apart from timing: waitHeld and
  buildsOffThread == 16, both unchanged.
- Numbers: see "Review round 1 numbers" below (idle x20 20/20, loaded x12 12/12, 4-organ isolated mutation fails
  13/13, 8 organs passes).
- The first version (`workMs - max(40, idleGap) > bound`) was wrong in its premise (the reply waits for a tick) and
  its "8 organs fails" claim overstated one run (review N1).

### 4. Self-test stamped "2.0.0-<HEAD>" instead of --rev
- Real. Root cause: native/core/CMakeLists.txt ran `git -C <source>/../.. rev-parse --short HEAD`; an export is not a
  git checkout, so git walked up to whatever checkout held it: `--cache` inside a worktree (METER review) stamped that
  worktree's HEAD; the default ~/Library/Caches gave "nogit" (then RigBus used its mtime fallback). Never the --rev.
- Fix (9b1f3d95): CMake takes $ENV{RIG_GIT_DESCRIBE} when set (validated `[0-9A-Za-z._-]+`), else HEAD only when the
  source tree's parent is that checkout's top level (`rev-parse --show-toplevel`, REAL_PATH compare), else nogit.
  check.sh exports RIG_GIT_DESCRIBE=<sha7> of the exported revision (core stage and build-core.sh both see it);
  `--src` unsets it (nogit).
- Fails without it: check-sh.test.mjs test 3 (copies native/core + contract + VERSION into a folder inside the
  checkout, configures, reads the -D from compile_commands.json) got '4214f6f3' (the worktree HEAD) instead of
  'nogit' at be3e3272. End to end: 9b1f3d95 core stage stamped 9b1f3d9 with the worktree at 8ff2b28; HEAD run's
  selftest says "build 2.0.0-df874b3". Test 4: a build in the checkout itself still stamps HEAD.

### Commits (lane-checksh, not pushed)
- Round 0: 4214f6f3 LANE.md; be3e3272 failing-first test; 9b1f3d95 check.sh + CMakeLists (1, 2, 4); d634e16d
  test_core3 (3); 34b7d93c MAC_CHECK.md; f520b8ee CONTRACT_CHANGES "CHECKSH"; LANE.md WIPs to c37ee22a.
- Review round 1: 34dc95d5 checklist; 1089170e, 68fecc87, 25f9096f test_core3 (S1); 30645ace CONTRACT_CHANGES +
  LANE numbers (S1, N1); 5abcd3af check-sh.test.mjs (N2, N5); 41917d10 RigBus.swift comment (N6); final LANE.md.

### Gates
1. (round 0) check.sh --quick --rev HEAD (df874b3), --jobs 4: exit 0; core 110 passed / 0 failed / 0 skipped of 110,
   13 golden.* not run as designed, no flaky rerun; apple-mac PASS. (Before: 76 pass / 34 fail.) Not rerun in round
   1: round 1 changed test_core3 (covered by gate 2), the test file, a Swift comment and docs; check.sh and
   CMakeLists.txt are unchanged since df874b3 (the N5 mutation was reverted).
2. Round 1, on 41917d10's sources (test_core3 final), full build + ctest of 123 (110 + 13 golden.* skipped, golden
   out absent):
   - Apple clang 21 Release: 100% of 123 (core3 7.6 s). The tree was configured at 1089170e, so it stamps that sha:
     stamps are configure-time (not new).
   - llvm@20 20.1.8 clang++ -Werror, CMAKE_OSX_SYSROOT=MacOSX26.5.sdk (fresh configure): 0 warnings, 100% of 123.
   - Apple clang ASan+UBSan (RelWithDebInfo): 0 warnings, 100% of 123, 0 `runtime error:` / AddressSanitizer lines;
     core3 22.5 s; heaviness 859 > 375.
3. Fixtures: `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` empty; no change under
   native/core/src or app/js.
4. `node --test test/unit/mac-check/check-sh.test.mjs`: 5/5 pass, 2.7 s.

### Review round 1: N2, N5, N6
- N2 (5abcd3af): test 4 skips (t.skip) unless `git rev-parse --show-toplevel` (realpath) is ROOT. Shown: the old test
  run from a `git archive` export inside the worktree FAILED (the -D said "nogit", the test wanted the outer HEAD);
  the new one reports SKIP there and passes in the worktree.
- N5 (5abcd3af): test 5 runs `check.sh --src <minimal tree> --stage core` with fake cmake/ninja first on PATH and
  RIG_GIT_DESCRIBE=deadbee in the caller's environment; the fake cmake records what the configure saw and exits 1.
  Passes ('<unset>'); with the `unset RIG_GIT_DESCRIBE` line deleted it FAILS ('deadbee'). Line restored.
- N6 (41917d10): RigBus.swift comment: "(nogit)" now means `--src` or a tree outside any checkout; --rev builds get
  the exported sha. Comment only (no Swift build run).

### Known nits, not fixed (review)
- N3: check-sh.test.mjs's import walk follows only single-quoted specifiers and `path.join|resolve(root|ROOT|repo|
  REPO, '…')`; double quotes, template literals, `new URL(…, import.meta.url)`, `__dirname` joins and spawned files
  would be missed (nothing is missed today).
- N4: the stamp test's copy filter skips only `native/core/build*` (other local build/IDE dirs would be copied).
- N7: check.sh stamps 7 characters ($sha7), a checkout build `git rev-parse --short` (8 here); RigBus takes 7, so
  staticBuild agrees; the hello/probe `engine` string differs in length.

### Unverified / guesses
- golden.* were skipped everywhere (no native/golden/out here), so no golden render was cmp'd locally. No core source
  or engine file changed, and no fixture holds the version string, so I expect them unchanged (guess, not measured);
  CI's goldens job is the check.
- core3's new check on Linux CI (2 slow CPUs), macos-15 and TSan: not run. Reasoned from the test's own recorded
  numbers: 16 organs ~1 s (Linux) / ~300 ms (macos-15) against max(bound, 75) + 10, where bound is 50 or
  1.5 x idleGap (macos-15's 94 ms idle gap -> needs > 151 ms; ~120 ms -> > 190 ms). TSan floor 375 + 10 against
  "several seconds". A box that builds 16 organs in < ~85 ms would fail it: then the song is too light to prove
  anything, and the test should grow it.
- The 4-organ mutation's margin is thin under load: 70-73 vs 75 while another lane built. The floor is absolute, so
  on a loaded box a 4-organ song can pass; it is then also slow enough that an inline build would break the bound.
- Not run: check.sh's probe and apple-sim stages; check.sh gate 1 again after round 1; the full `npm test` unit suite.

### Review round 1 numbers (M4, Apple clang Release, build-checksh/rel)
- S1: new check `workMs - kWakeSlackMs(10) > max(bound, 1.5 x kMaxGapMs)` (floor 75 ms Release, 375 sanitized).
  The coordinator's `workMs > 1.5 x bound + 10` was considered: it fails 4 organs too, but its requirement is
  2.25 x idleGap above idleGap 40, nearly the 2.5 x the review flagged; the floor keeps the margin on an idle box
  and the plain bound above it.
- Isolated light-song mutation (heavySong(0, N) and `buildsOffThread == N`, so only the heaviness check can fail):
  4 organs FAILS 13/13: idle 10 runs 43.0-57.5 > 75, next to another lane's build 3 runs 70.2-72.6 > 75 (work 53-82
  ms); 8 organs passes 3/3 (100.2-101.9 > 75). With the plain `workMs - 10 > bound` (no floor) 4 organs passed 3/3
  (54-57 > 50), which is why the floor is there.
- core3 suite x20 idle: 20/20 pass; heaviness 133-215 > 75; switch gap 35-38 ms; idle gap 37.7-40.1 ms.
- core3 suite x12 under 16 `nice yes` (load average ~48 at the end; killed, `pgrep -x yes` 0): 12/12 pass;
  heaviness 156-257 > 75; idle gap 37.4-41.9 ms.
