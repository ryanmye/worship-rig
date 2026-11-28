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
- [x] 12. gates (fixtures, ctest gcc / clang-20 -Werror / ASan, shell-unit, unit, native-shell, settings, ui-core,
      migration-1x, devhost tests)
- [x] 13. report below, tip SHA

## Next step
None: built and reported (below). Next is the skeptic.

## Report (builder, 2026-11-28)

### What was built
- **hostkit My Samples scanner** (`native/core/src/hostkit/samples.{h,cpp}`, N1's Node fs / path helpers moved to
  `fs_node.{h,cpp}` unchanged): server.js `scanUserSamples` + `rewriteUserInstrument` with every cap, message and
  order, writing absolute file paths instead of `/user-samples/<token>/…` URLs. C API: `rig_hostkit_scan_samples`
  (writes the core's manifest atomically, returns 1.x's rescan answer + write outcome),
  `_user_samples_manifest_json`, `_user_samples_info_json` (`/api/user-samples`), `_user_patches_checked_json`
  (`user:` refs checked against the sample scan, as server.js). CLI commands for the parity test.
- **Core** (the one engine-side change; app/js/engine untouched, goldens identical): `get instruments` now lists
  loaded `user:` samplers after the factory samplers (catalogue entry shape, manifest order). Without My Samples the
  reply is byte-identical. Without this, user samplers played but never reached the picker (NATIVE-GAPS Q5).
- **window.rig** `app/js/native-shell/40-samples.js` + Swift `RigSamples.swift`: userSamplesDir, rescanUserSamples,
  openUserSamplesFolder (+ README.txt), openFolder, revealFile (Mac, S6), openDoc. RigHost waits for the launch scan
  before the first page load (cap 3 s, late scan → page rescan). RigPaths.userSamplesHome / userSamplesManifest.
  RigSchemeHandler routes from hostkit. getInfo.userSamplesDir on the Mac.
- **rig-devhost --user-samples**: the same launch scan / manifest / rig_set_paths, the routes, relay test.
- **Self-test step `samples`** (+ `samples-note`, not required), probe unit-tested.
- Docs: CONTRACT_CHANGES "N2", MAC_CHECK step 4 item 17 + step 5 + self-test table, release notes (new section,
  Known gaps), garageband-import.md "In the Mac app", patch-packs.md, NATIVE-GAPS N2 status, SHELL.md, devhost README.

### Test evidence (this box)
- ctest g++ Release 91/91, clang++-20 Release -Werror 91/91 (golden compares live against the reference WAVs,
  linked from the main checkout); 112 golden renders byte-identical across g++ / clang / ASan.
- ctest g++ ASan+UBSan 90/91: `unit.core3` wall-clock tick-gap bounds only (load 3.6–7.9 from another agent); the
  base's own ASan build (main checkout build-int-asan) fails the same bounds at the same load; Release passes.
- hostkit: parity identical on main (88 inst / 146 packs / 409 errors), caps (500 packs, 4 MiB) and edge trees, the
  three routes and the rescan answer; ctest hostkit-samples / hostkit-core (offline core round trip under a path with
  spaces + non-ASCII, generated WAV, live rescan).
- devhost_tests 22/22; Playwright on rig-devhost: samples-devhost (launch list, pickers, Settings count, live
  Rescan, notes peak 0.22–0.24 over floor, bank song with user: slot), songbank-devhost, devhost, native-midi-devhost:
  5/5 pass.
- gates.mjs tree 43455d5a783f (clean): shell-unit, unit (773 pass / 0 fail / 15 skip), native-shell (25), settings,
  migration-1x PASS first run; ui-core FAIL first run at load ~7 (TAP tempo timing → the next test saw "97 BPM"),
  PASS on rerun (340 s) at lower load.
- `git diff origin/v2-native...HEAD -- app/js/engine native/golden` empty. No sample audio committed (all generated).
- Swift: tree-sitter 0 ERROR nodes in all 14 Shared/*.swift.

### Decisions
- Core list change made here (not deferred): without it the acceptance ("picker shows My Samples") cannot hold.
- Lone surrogates → U+FFFD in the core's file and in the summary (yyjson and JSONSerialization refuse them); kept
  as escapes in route bodies. A rel with one is skipped (server.js throws URIError for the whole scan).
- Launch scan gates the first page load (≤ 3 s) instead of racing it.
- getInfo.userSamplesDir: Mac = the home folder (1.x); iPad null (Files name via /api/user-samples, n1-skeptic O3).
- openDoc('readme') and the iPad open GitHub (README.md is not bundled; iPad has no .md app).
- Not built: iPad extra folder by bookmark (tier 2 [E]: needs a picker UI + security-scoped bookmark lifecycle;
  a later lane); Rig menu items (N5's).

### Only a Mac / iPad can verify
- Everything Swift compiles (CI mac-check): RigSamples, RigSchemeHandler routes, RigHost launch gate, RigPaths,
  RigInfo, self-test `samples` / `samples-note`.
- m4a packs (afconvert) decode through `rig_apple_decode_file` (Linux decodes WAV / MP3 only); level and attack vs 1.x.
- Real 1.x / CLI packs play with no re-import; Finder opens (Open folder, Open backups folder, Show on the
  recording toast); openDoc opens the guide in the .md app; launch time with many packs.
- iPad: packs in Files › Samples play; `shareddocuments://` opens Files at the folder [U]; relaunch keeps them.

### Tip
See `git log -1` on lane-n2 (this commit).

## Skeptic (n2-skeptic, 2026-11-28)
- [x] S1. rebased onto origin/v2-native 5141761 (conflicts: CMakeLists test list, rig-hostkit main.cpp includes/usage,
      RigHost.swift bus+samples members, polyfill method list, native-shell.pw.mjs fake shell, CONTRACT_CHANGES: both
      kept); pre-rebase tip kept as branch lane-n2-prerebase-95262ac
- [x] S2. 40-samples.js → 50-samples.js (the remote lane's 40-bus.js holds 40)
- [x] S3. parity review + added cases (F4, URL-special names)
- [x] S4. core list change review (samples-shape.test.mjs vs the web registry: identical)
- [x] S5. safety review (paths, revealFile, openDoc, README)
- [x] S6. Swift review
- [ ] S7. gates (done on tree 1e4c959: ctest gcc/clang/ASan 96/96, devhost, gates.mjs 6/6; second rebase onto
      9e58e73: gcc ctest 97/97 done; NEXT: devhost rebuild + devhost Playwright + gates.mjs on the final tree)
- [ ] S8. report native/docs/reviews/n2-skeptic.md (drafted; GATES_TABLE / TIP_LINE to fill), delete build-n2-asan

### Findings
- F1 (merge) 40-samples.js renamed 50-samples.js (remote lane's 40-bus.js). Fixed.
- F2 late launch scan: __rigShell.menu('rescanUserSamples') dropped if the controller's onMenu isn't registered yet.
  Fixed (lateRescanJS waits for menuReady, 30 s).
- F3 openDoc name rule via NSRegularExpression: ICU `$` matches before a final \n. Fixed (byte check).
- F4 fsRealpath kept raw bytes (Node decodes): a link to a non-UTF-8 folder → invalid UTF-8 in the scan answer and
  the core's manifest (JSONSerialization / yyjson refuse it all). Fixed + edge corpus cases.
- O1 core reads a sample file through a symlink inside the pack that points outside it (1.x's /user-samples/ route
  realpath-checks inside the pack). Local only; noted, not fixed.
- F5 (rebase 2) TOUCH took MAC_CHECK step 4 "17."; N2 item renumbered 18.
