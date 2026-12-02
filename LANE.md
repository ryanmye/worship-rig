# LANE CHECKSH (builder)

Brief: make `bash tools/mac/check.sh --quick --rev HEAD` end with core fully green on the Mac mini (M4, macOS 27.0.1,
Xcode 27.2), apart from golden.* skipped as designed. Four problems found at 7800d52 (core 76 pass / 34 fail):
(1) 28 hostkit tests "Not Run" (the core stage never builds rig_hostkit_tests / rig-hostkit / rig-remote-dev);
(2) 5 node tests fail on a missing `server.js` in the export; (3) `unit.core3` fails `buildMs > 200` on the M4
(173 ms): fix without weakening; (4) the self-test stamps `2.0.0-<HEAD>` from the repo HEAD, not `--rev`.
Rules: read-only git in check.sh, no sudo, no installs; --jobs 4, one heavy build at a time (K2CI lane builds too);
build dirs inside the worktree, ccache; never push; no git stash.

## Steps

- [ ] 1. LANE.md + read-through
- [ ] 2. Problem 1 fix (core stage builds `core/all`) + static test
- [ ] 3. Problem 2 fix (EXPORT_PATHS + server.js, full set from the ctest suite's import graph) + test
- [ ] 4. Problem 4 fix (version stamp follows --rev) + test
- [ ] 5. Problem 3 fix (test_core3 heaviness check scaled to the box's own bound)
- [ ] 6. Gate 2: Apple clang Release, llvm@20 -Werror (26.5 SDK), Apple clang ASan+UBSan: full build + ctest
- [ ] 7. Gate 1: `check.sh --quick --rev HEAD`
- [ ] 8. Gate 3: fixtures check; final report here

Next step: the first unchecked one.

## Findings

(filled in as the lane goes)
