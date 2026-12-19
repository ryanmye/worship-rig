# CHECKSH: skeptic review

Scope: `git diff origin/v2-native...c37ee22a`: tools/mac/check.sh, native/core/CMakeLists.txt, test_core3.cpp,
test/unit/mac-check/check-sh.test.mjs, MAC_CHECK.md, CONTRACT_CHANGES `## CHECKSH`, LANE.md. Mac mini M4, macOS
27.0.1, Xcode 27.2. Reviewer worktree at c37ee22a, branch `review-checksh`. I read the code myself and did not rely
on LANE.md's claims. All mutations below were local and uncommitted, and they were reverted (`git status` clean
apart from untracked scratch).

## Verdict: MERGE AFTER FIXES

The check.sh and CMake changes are right, and I verified them by command. The test_core3 change is better than
`buildMs > 200` on this box: it passed 20/20 idle and 12/12 under load, where the old check would have failed 20/20
and 6/12. But it rests on a wrong premise (S1), and that premise gives it a failure mode the old check did not have.
This bites on boxes where the tick gap is jittery but the build is not slow, which is macos-15 CI. The fix is one
line.

## Findings

### S1 (must fix): test_core3.cpp:293-294, 304. The reply does not wait for a tick, so subtracting `max(40, idleGap)` ties the check to tick jitter

The new check is `workMs - max(kIdleLoopMs, idleGap) > bound`. Its comment says "The reply to a prepare waits for
the next tick". That is not what the engine does:

- The build worker wakes the control loop when a job finishes (engine.cpp:99, `setBuildWake` → `wakeControl`).
- The control loop waits at most 4 ms (`try_acquire_for(4ms)`, engine.cpp:327), calls `pumpBuilds()` every
  iteration (engine.cpp:342), which fires the reply, and `flush()`es at the end of the same iteration. Ticks are not
  involved.

**Measured.** I recorded, locally, the `steady_clock` time at which lane 0 marks its last job Done, and printed it
against the reply's event timestamp. The reply came **0.05-1.3 ms** after the last build finished (6 runs; workMs
171-174 ms). A tick gap is 33-40 ms.

**Why it matters.**
- With `replyWaitMs = idleGap` and `bound = 1.5 × idleGap` (once idleGap > 40 ms), the check becomes
  `workMs > 2.5 × idleGap`. Its requirement grows with the idle loop's worst gap, which is a tail event, not with
  anything that makes the build slower.
- The old check (`buildMs > 200`) did not depend on idleGap at all.
- The test's own numbers for macos-15: 16 organs take about 300 ms (test_core3.cpp:300's comment, "~300 ms on
  macos-15"), and kbd2's runner had an idle tick gap of 94 ms.
  - At an idle gap of 94 ms the check needs workMs > 235 ms.
  - At about 120 ms it needs more than 300 ms, so it fails, while `gap < bound` (180 ms) would still pass.
- This is a new flake mode on a CI runner. It is a **guess**: I did not run on macos-15, and I have no distribution
  of macos-15 idle gaps beyond the one 94 ms figure and the 103/125 ms runtime_preload gaps in INTERFACE_LOG F1-6.
- The wrong premise also sits in the comment that documents what the check proves, so the next person to tune it
  starts from a false model. (kAnswerMs's comment at :51 says the same thing. That comment predates this lane and is
  probably stale since the build wake was added, but it is not this lane's line.)

**Fix.**
- Subtract a small constant that covers the real non-build time in workMs. That is the control loop's ≤ 4 ms wait
  plus the held lane's ≤ 2 ms `wait_for` poll (build_worker.cpp:174), so for example `constexpr double
  kWakeSlackMs = 10;` and `CHECK(workMs - kWakeSlackMs > bound)`.
- Or, if you want a margin factor, `CHECK(workMs > 1.5 * bound + kWakeSlackMs)`.
- I checked the fix locally (`replyWaitMs = 10`, uncommitted, then reverted): `unit.core3` passed 5/5 idle on the M4.
- Either way the requirement scales with `bound` (1.5 × idleGap) and not with 2.5 × idleGap.
- On the M4 this still fails a 4-organ song once a margin factor is used (work 67-68 ms; 1.5 × 50 + 10 = 85).
- Fix the comment as well.

### N1: CONTRACT_CHANGES.md:14866 and LANE.md:30, 79-80. The 8-organ mutation claim does not reproduce, and an N ≠ 16 mutation does not isolate the heaviness check

- The lane claims "8 organs 45 > 50 fail". With `heavySong(0, 8)` on the same box, the heaviness check **passed**
  3/3: `CHECK( 51.2 > 50 )`, `62.8 > 50`, `55.5 > 50`.
- The other sizes:

  | Organs | Heaviness check | Runs |
  |---|---|---|
  | 4 | 25.5, 27.6, 27.1 > 50: **fails** | 3/3 |
  | 10 | 60-75 > 50: passes | 3 |
  | 12 | 91-104 > 50: passes | 3 |

- Passing at 8 organs is arguably correct. About 95 ms of work held inline would exceed the 50 ms bound.
- But any N ≠ 16 also fails `buildsOffThread - built0 == 16` (:311). So "the mutation fails" proves nothing about
  the heaviness line unless you read its own CHECK values, which the lane's numbers suggest it did not do for 8.
- Correct the claim.

### N2: check-sh.test.mjs:186. Test 4 assumes that a working `git rev-parse` means ROOT is the checkout's top level

- In a tree extracted inside another checkout, `git rev-parse --short HEAD` succeeds (it returns the outer HEAD),
  while CMake now correctly says `nogit`, so the test fails. One example is a check.sh export under `--cache
  <worktree>/…` when someone runs `npm run test:unit` there.
- Guard with `git rev-parse --show-toplevel` === ROOT (realpath) instead of `status !== 0`.

### N3: check-sh.test.mjs:84-105. The import-graph walk has narrow patterns

- `nodeClosure` follows only single-quoted specifiers and `path.join|resolve(root|ROOT|repo|REPO, '…')`.
- It would miss these and false-pass on a future missing file:
  - double-quoted imports;
  - template literals;
  - `new URL('…', import.meta.url)`;
  - `path.join(__dirname, '..', …)`;
  - a file passed to `spawn`.
- Today all five entry tests, corpus.mjs and server.js use single quotes and builtins only (checked with grep), so
  nothing is missed now.
- At least add `"` to the quote class.

### N4: check-sh.test.mjs:155. The copy filter excludes only `native/core/build*`

Other local build or IDE dirs inside native/core (`cmake-build-*`, `.cache`) would be copied, twice per run. That is
harmless but slow on a dev box. CI is unaffected.

### N5: check.sh:439. The `--src` `unset RIG_GIT_DESCRIBE` is not covered by the test

Deleting the line leaves all 4 tests green (mutation E below). The behaviour is right: an uncommitted tree has no
honest sha, `nogit` sends RigBus to its mtime fallback, and that busts the `/v/<build>/` cache per build. Low value;
fine to leave.

### N6: native/apple/Sources/Shared/RigBus.swift:429. Stale comment

The comment says "a core built without git (tools/mac/check.sh's export: "(nogit)")". After this lane only `--src`
builds say `nogit`; `--rev` builds now get `<marketing>-<sha7>`. The file is outside the diff; it is a one-word fix.

### N7: the stamp length differs between check.sh and checkout builds

- check.sh stamps `$sha7` (7 characters). A checkout build stamps `git rev-parse --short`, which is 8 characters in
  this repo (`c37ee22a`) and 7 in a fresh shallow clone (`c37ee22`).
- RigBus takes `prefix(7)`, so `staticBuild` agrees.
- The `engine` string in hello and rig-probe differs in length. Cosmetic.

## What I verified, by command

### test_core3 (Apple clang 21, Release, `build/rel`, ccache, -j4)

**Idle ×20** (`rig_tests -ts=core3 -s`, the command ctest runs): **20/20 pass**.

| Measure | Range |
|---|---|
| idleGap | 36.9-39.6 ms, so bound 50 |
| workMs | 144-179 ms |
| buildMs from prepare | 147-182 ms |
| Switch gap | 34.8-38.6 ms |

- New check: 104-139 > 50.
- The old `buildMs > 200` would have failed **20/20**.

**Under 16 `nice yes`** (killed afterwards, `pgrep -x yes` = 0): **12/12 pass**.

| Measure | Range |
|---|---|
| idleGap | 37.3-40.5 ms, so bound 50-60.7 |
| workMs | 152-292 ms |

- The old check would have failed **6/12** (buildMs 155.7, 156.98, 164.0, 168.5, 196.9, 197.6).
- The niced load barely moved the engine's threads. This is not a 2-CPU CI simulation.

**Inline-build mutations:**
- **M1: `offThreadKind` returns false**, so every organ is built inline in `prepare`. `REQUIRE(SwitchHold::waitHeld())`
  fails after 30 s. The heaviness and gap checks are never reached: an all-inline build is caught by the hold hook,
  independent of timing.
- **M3: the control thread builds every queued job in `pumpBuilds` once the hold is released** (inline after the
  hold; lane 0 races it, 8/8 split). `CHECK(gap < bound)` fails at 114.9-115.3 vs 50, 3/3.
  `buildsOffThread == 16` (8) and `buildsAtCommit == 0` (8) fail too. The heaviness check passed (70.6-71.9 > 50),
  which is correct: that build was heavy enough for the gap check to see it.

**Light songs:** see N1. 4 organs fails the heaviness check; 8, 10 and 12 pass it.

**Reply latency instrumentation:** see S1, 0.05-1.3 ms after the last build.

### CMake stamping (configure-only, `-DRIG_BUILD_TESTS=OFF`, compile_commands.json `-DRIG_GIT_DESCRIBE`)

| Case | Stamp |
|---|---|
| The worktree itself | `c37ee22a` |
| The same path in lowercase (`/users/<account>/documents/…`) | `c37ee22a` |
| Through a symlink to the worktree | `c37ee22a` |
| A `git archive` export inside the worktree (the METER case) | `nogit` |
| The same export with `RIG_GIT_DESCRIBE=1234abc` | `1234abc` |
| A `--depth 1` clone (actions/checkout style; is-shallow = true) | `c37ee22` (HEAD) |

**Injection:** `a"b`, `a;b`, `abc)`, `${FOO}`, `a b`, `abc\n` and `abc\ndef` all stop configure with the
FATAL_ERROR (CMake's `$` anchors at end of input, so a newline cannot slip through). `-`, `..` and a 300-character
value are accepted.
- That is harmless for the C string literal.
- RigBus `coreGitSha` takes 7 characters; `isBuildId` then accepts `2.0.0-..`. Cosmetic, and only reachable by
  setting the variable by hand.

**Consumers** (git grep):
- rig_engine.cpp:55 (`rig_version_string`), and through it:
  - bridge hello `engine`;
  - devhost main and probe;
  - RigSelfTest;
  - RigBus `staticBuild`.
- test_version.cpp only checks the format.
- native-notices.test.mjs checks the macro text.
- No fixture or golden holds the string.

**Release:**
- release-native.yml and package-release.sh build through `build-core.sh` inside the actions/checkout checkout. The
  top level equals RIG_REPO_ROOT there, so they stamp HEAD as before; the shallow-clone case above covers this.
- I found no release path that builds from an export, so I see no way for a release to stamp `nogit` or a wrong sha
  that did not exist before.
  - `git` failing for "dubious ownership" gives `nogit`, as it did before.
  - Stamps are read at configure time, so a reused build tree keeps its old stamp. That is not new, and harmless for
    check.sh's per-sha cache.

### check.sh

- `core/all` = rig_third_party, rig_core, rig_hostkit, rig_fixture, rig_render, rig-golden, rig_bench, rig_tests,
  rig_hostkit_tests, rig-hostkit, rig-remote-dev.
  - Read from native/core/CMakeLists.txt; I did not run `ninja -t query`.
  - There are no `add_custom_command` or `add_custom_target` calls, and nothing needs ffmpeg or python.
  - `tools/hostkit/gen_name_tables.py` is a dev tool and is not in the build.
- Extra cost: the hostkit-related compiles are 44 s of the ~270 s of compile CPU in `.ninja_log`, about 11 s wall at
  -j4. The 28 hostkit suites and 5 node tests are added to ctest; I did not time them separately.
- `server.js` needs only node builtins and `./package.json` (already exported). The 5 node entry tests, corpus.mjs
  and gen-params import nothing outside EXPORT_PATHS (the test's own walk, plus grep for double-quoted forms).
- The `--src` unset is correct (see N5).

### check-sh.test.mjs

- `node --test test/unit/mac-check/check-sh.test.mjs`: 4/4 pass, 2.0 s.
- Mutations (one at a time, reverted):

  | Mutation | Failing test |
  |---|---|
  | A: old target list | test 1 |
  | B: no `server.js` | test 2 |
  | C: origin/v2-native CMakeLists.txt | test 3 |
  | D: no `export RIG_GIT_DESCRIBE` | test 3 |
  | E: no `--src` unset | none (N5) |

- Discovery: package.json `test:unit` and run-all.mjs's `unit` suite use the glob `test/unit/**/*.test.mjs`, so the
  file runs in test.yml (macos-15, `run-all --fast`).
  - cmake is on that image, so tests 3 and 4 run there.
  - Without cmake they skip (`spawnSync('cmake')` status ≠ 0).
  - No Linux CI job runs test/unit: native-core.yml runs only ctest.

### Gates

| Gate | Result |
|---|---|
| Apple clang Release (`build/rel`) | full build; ctest 123: 110 pass, 13 golden.* skipped (no native/golden/out); no LastTestsFailed.log |
| llvm@20 20.1.8 `clang++`, `CMAKE_CXX_FLAGS=-Werror`, `CMAKE_OSX_SYSROOT=…/MacOSX26.5.sdk` (`build/llvm20`) | full build, 0 `warning:` lines; ctest 100% of 123 (13 golden skipped) |
| Apple clang ASan+UBSan (RelWithDebInfo, `-fno-sanitize-recover=all`, `build/asan`) | full build; ctest 100% of 123 (13 golden skipped); 0 `ERROR: AddressSanitizer` or `runtime error:` lines in LastTest.log; unit.core3 22 s. core3 with `-s`: workMs 856-859 ms against bound 250 (wide margin) |
| Fixtures | `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` empty; no change under native/core/src or app/js in the diff |

## Not verified

- macos-15, Linux CI (2 slow CPUs) and TSan runs of the new core3 check. S1's flake risk there is reasoned from the
  test's own recorded numbers, not measured.
- A full `check.sh --quick --rev c37ee22a` run, and its wall time compared with the old target list. I relied on the
  build analysis above, and on the builder's gate-1 log for the end-to-end 110/110.
- The golden renders (no native/golden/out here).
- A fresh Mac with the application firewall on. This box has it disabled. The hostkit tests I saw bind 127.0.0.1,
  but I did not check every suite (for example the 169.254.77.2 reserve test), so whether a firewall prompt can
  appear during `core/all`'s ctest is unknown.

## Round 2: fix round `c37ee22a..eb236a11`

### Verdict: MERGE

S1, N1, N2, N5 and N6 are fixed and verified. N3, N4 and N7 are left as known nits, which is acceptable. Nothing
new must be fixed.

### S1: `CHECK(workMs - kWakeSlackMs > std::max(bound, 1.5 * kMaxGapMs))`, with kWakeSlackMs = 10 (test_core3.cpp:293-310)

**The form is sound.**
- workMs less 10 ms is a lower bound on the build itself: the held lane's 2 ms poll, plus the control loop's ≤ 4 ms
  wait, plus the 0.05-1.3 ms I measured in round 1.
- Requiring that to exceed `bound` is exactly the condition under which an inline build would break `gap < bound`.
- The floor (75 ms in Release, 375 ms sanitized) only adds margin, so it can only cause false failures, never a
  false pass.
- Above the floor the requirement is 1.5 × idleGap + 10. It no longer grows at 2.5 × idleGap. The builder's reason
  for preferring this to my `1.5 × bound + 10` (which grows at 2.25 × idleGap) is right.
- The comment's premise is now correct: no tick is involved, and it cites the wake path.

**CI headroom.** This is reasoned from the test's own recorded numbers; I did not run on macos-15, Linux CI or TSan.

| Box | Required workMs | Build | Fails when |
|---|---|---|---|
| macos-15, idle gap 94 ms | > 151 ms | 16 organs ~300 ms | idle gap > ~193 ms, where `gap < bound` itself becomes marginal |
| macos-15, idle gap 120 ms | > 190 ms | ~300 ms | as above |
| Linux CI Release | max(75, 1.5 × idle) + 10 | ~1 s | no realistic case |
| Linux ASan/TSan | > 385 ms | several seconds, by the old comments | no realistic case |
| M4 ASan (measured) | > 385 ms | 867 ms | |

A box that builds the 16 organs in under ~85 ms idle would fail the check. That is the intended "song too light for
this box" signal, and LANE.md documents it.

**Measured** (Apple clang Release, `build/rel` rebuilt at eb236a11, `rig_tests -ts=core3 -s`):

| Run | Result | Heaviness check | Other values |
|---|---|---|---|
| Idle ×10 | **10/10 pass** | 139.9-160.2 > 75 | idle gap 36.2-39.4 ms; switch gap 33.6-38.6 ms |
| Under 16 `nice yes` ×6 (load average 19.5; killed, `pgrep -x yes` = 0) | **6/6 pass** | 253.7-380.1 > 75 | idle gap 37.8-41.9 ms; at 41.9 ms the bound is 62.8 and the floor of 75 governs |
| ASan+UBSan ×1 (`build/asan` rebuilt) | suite 10/10 pass | 867.3 > 375 | 0 sanitizer lines |

**Too-light song** (isolated: `heavySong(0, 4)`, with the `buildsOffThread` expectation set to 4, reverted
afterwards):
- Idle: the check **fails 5/5** at 41.2-44.4 > 75. `gap < bound` and the count check pass, so only the heaviness
  check fails.
- Under 16 `nice yes`: it fails 2/4 (67.2 and 74.1 > 75) and **passes 2/4** (94.4 and 99.7 > 75).
  - So under load the builder's "4 organs fails 13/13" does not hold. The builder says as much ("on a loaded box a
    4-organ song can pass").
  - I do not count this as a defect. A 4-organ build that takes ~105 ms of work is heavy enough for an inline build
    to break the 50 ms bound, so the check is still answering its real question (heavy relative to this box's
    bound), not a question about song size.

### N1, N2, N5, N6

- **N1:** fixed. CONTRACT_CHANGES `## CHECKSH` and LANE.md now give the measured light-song numbers, and say the
  8-organ claim overstated a single run.
- **N2:** fixed. Test 4 now skips unless `rev-parse --show-toplevel` realpath equals ROOT.
  - Checked: a `git archive` of native, test, tools and package.json extracted under `.review-tmp/` inside the
    worktree → test 4 `# SKIP this tree is not a git checkout's top level`.
  - In that same partial tree, test 2 failed. That is expected, because my archive left out server.js; the test
    reported "the parity tests require server.js".
- **N5:** fixed. The new test 5 runs check.sh `--src --stage core` with a fake `cmake`/`ninja` first on PATH and
  `RIG_GIT_DESCRIBE=deadbee` in the environment.
  - Deleting `unset RIG_GIT_DESCRIBE` (check.sh:439, local, reverted) → **test 5 fails** and tests 1-4 pass.
  - No `.probe-checksh-*` dirs were left behind.
  - Not checked: test 5 on Linux. check.sh's non-Mac path is not exercised here, and no CI job runs test/unit on
    Linux.
- **N6:** fixed. The RigBus.swift:429 comment now says `nogit` comes from `--src` or from a tree outside any
  checkout. The change is a comment only; I did not build the Swift.

### Gates

- **Apple clang Release, full `ctest -j4`: 100% of 123** (13 golden.* skipped, no native/golden/out).
  - My first attempt reported unit.core3 failing at 52.3 > 75. That was my own stale 4-organ mutant binary: I had
    reverted the source but not rebuilt. After a rebuild of the clean eb236a11 source the run was 100% and core3
    showed 164.3 > 75.
  - The tree was configured at c37ee22a, so its stamp is that sha. That does not matter for this gate.
- **`node --test test/unit/mac-check/check-sh.test.mjs`: 5/5 pass.**
- Skipped as instructed: the llvm@20 and ASan full runs. The builder ran them, and nothing in the fix round touches
  build flags or sources outside the test.
