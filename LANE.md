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
- [ ] 1. hostkit refactor: Node-fs helpers out of patches.cpp into fs_node.{h,cpp} (N1 tests unchanged)
- [ ] 2. hostkit samples.cpp: scanUserSamples + rewriteUserInstrument port; C API; CLI; ctest cases
- [ ] 3. node parity test vs server.js (generated trees; URL → path normalised; route bodies)
- [ ] 4. core round trip ctest: manifest under a path with spaces / non-ASCII → `user:` sampler sounds (offline)
- [ ] 5. devhost: launch scan + cfg.user_manifest; routes rescan, write, rig_set_paths; user-patches ids checked
- [ ] 6. JS 40-samples.js + unit tests (fake shell)
- [ ] 7. Swift: RigSamples.swift, RigPaths, RigSchemeHandler, RigHost (launch scan before loadUI), RigInfo; tree-sitter
- [ ] 8. self-test step `samples` (RigSelfTest.swift + its JS probe tested in test/unit/selftest)
- [ ] 9. Playwright on Chrome + devhost: count, Rescan live, picker "My Samples", a note sounds, bank song with user:
- [ ] 10. native-shell Playwright: Open folder / Rescan through the shell
- [ ] 11. docs: CONTRACT_CHANGES "N2", MAC_CHECK step 4/5 + self-test, garageband-import.md, release notes, NATIVE-GAPS
- [ ] 12. gates (fixtures, ctest gcc / clang-20 -Werror / ASan, shell-unit, unit, native-shell, settings, ui-core,
      migration-1x, devhost tests)
- [ ] 13. report below, tip SHA

## Next step
1.

## Findings / decisions so far

## Open questions
