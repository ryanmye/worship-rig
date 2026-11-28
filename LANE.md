# LANE n2: My Samples sound in the native Mac / iPad app (builder)

Brief: NATIVE-GAPS §2 "N2" (D35 wave 2). hostkit gets a port of server.js `scanUserSamples` /
`rewriteUserInstrument` that writes a merged My Samples manifest with absolute file paths for the core
(`rig_set_paths`), byte-for-byte parity with server.js (URL vs path normalised). The shell scans at launch, serves
`/api/user-samples`, and window.rig gains `userSamplesDir`, `rescanUserSamples`, `openUserSamplesFolder` (+ README.txt),
`openFolder`, `revealFile`, `openDoc` (app/js/native-shell/40-samples.js + Swift RigSamples). devhost `--user-samples`
does the same so Chrome + devhost runs it on Linux. Rules: no real samples in git (tests generate WAVs), app/js/engine
unchanged, golden fixtures byte-identical, Swift small (compiled only in CI mac-check), never push / stash.

Worktree /home/claude/wt-n2, branch lane-n2 from origin/v2-native 9f844af. Build dirs: native/core/build-n2-{gcc,clang,asan,dh}.

## Checklist
- [x] 1. hostkit refactor: Node-fs helpers out of patches.cpp into fs_node.{h,cpp} (N1 tests unchanged)
- [x] 2. hostkit samples.cpp: scanUserSamples + rewriteUserInstrument port; C API; CLI; ctest cases
- [x] 3. node parity test vs server.js (generated trees; URL → path normalised; route bodies)
- [x] 4. core round trip ctest: manifest under a path with spaces / non-ASCII → `user:` sampler sounds (offline)
- [x] 5. devhost: launch scan + cfg.user_manifest; routes rescan, write, rig_set_paths; user-patches ids checked
- [x] 6. JS 40-samples.js + unit tests (fake shell)
- [x] 7. Swift: RigSamples.swift, RigPaths, RigSchemeHandler, RigHost (launch scan before loadUI), RigInfo; tree-sitter
- [x] 8. self-test step `samples` (RigSelfTest.swift + its JS probe tested in test/unit/selftest)
- [x] 9. Playwright on Chrome + devhost: count, Rescan live, picker "My Samples", a note sounds, bank song with user:
- [x] 10. native-shell Playwright: Open folder / Rescan through the shell
- [x] 11. docs: CONTRACT_CHANGES "N2", MAC_CHECK step 4/5 + self-test, garageband-import.md, release notes, NATIVE-GAPS
- [ ] 12. gates (fixtures, ctest gcc / clang-20 -Werror / ASan, shell-unit, unit, native-shell, settings, ui-core,
      migration-1x, devhost tests)
- [ ] 13. report below, tip SHA

## Next step
12. gates: native via `.probe/native-gates.sh` (GATES="clang gcc asan"; log .probe/gates-native.log; marks
    .probe/gate-<name>.done = the SHA it passed on), then `node tools/cloud/gates.mjs shell-unit,unit,native-shell,
    settings,ui-core,migration-1x` and the devhost Playwright files with RIG_DEVHOST=native/core/build-n2-dh/rig-devhost.

## Findings / decisions so far
- F-core (NATIVE-GAPS Q5, answered): the core's `get instruments` was the static catalogue only, so `user:` samplers
  played but never reached the picker. Fixed in the core (CacheService::userCatalogueJson, InstrumentServiceImpl::
  listJson): user entries after the last factory sampler, manifest order, catalogue shape. Unchanged without My Samples.
- hostkit parity is byte for byte (URL -> path) on main / caps / edge trees and the three routes; divergences in
  samples.h (lone surrogate in a rel: skipped vs server.js URIError; depth > 256 -> null; FIFO manifest).
- Lone surrogates: yyjson (core) and JSONSerialization refuse them, so the manifest file and the scan summary carry
  U+FFFD; route bodies keep the escape (WebKit's JSON.parse accepts it).
- Launch: RigSamples scans before the first page load (cap 3 s; a late scan asks the page to rescan via menu id).
- getInfo.userSamplesDir: Mac = home path (1.x); iPad null (Settings reads /api/user-samples: Files name, n1-skeptic O3).
- iPad extra folder by bookmark (tier 2 [E]): not built; noted for later.

## Open questions
