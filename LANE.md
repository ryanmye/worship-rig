# Lane DELSOUNDS: delete My Samples sounds from Settings (Mac app)

Branch `lane-delsounds` (from `origin/v2-native` 01f962f0, rebased onto 16a6de23 after MENU900 merged). Not pushed:
the orchestrator merges after a skeptic review. Interface notes: CONTRACT_CHANGES `## DELSOUNDS`. Ryan's check:
MAC_CHECK.md step 4 item 32.

## Goal

Ryan (2026-12-02): "option to selectively delete sounds". Approved design: Settings › Sounds & Samples, a list of the
sounds the user added with checkboxes, Delete and a confirm step; never factory; one instrument at a time, including one
inside a Sunday Keys category pack; to the macOS Trash, never `rm`; the songs using each sound shown before confirming;
Mac only (the remote can never delete); rescan afterwards; only paths inside the My Samples roots.

## Design as built

- **Page** (`app/js/views/settings-delete-samples.js`, mounted by settings.js beside the GarageBand import when
  `rig.deletableSamples` and `rig.trashUserSamples` exist): "Delete sounds…" opens a panel over Settings: search,
  checkboxes (a blocked sound can't be ticked and says why; a sound without its own folder ticks with its pack mates),
  Delete… → confirm (per sound "Used in “A” and “B”." from `shared/sample-usage.js`, a warning that those slots show
  "(not available)", the pack folders that go whole, how to undo) → Move to Trash → settings.js `rescanSamples` (the
  existing Rescan) → the list again with a result line and a toast. Songs, scenes and favorites are never written.
- **Shell** (`50-samples.js` macOS members → `RigSamples.swift` `deletableSamples` / `trashUserSamples`, on the
  scan queue): passes the roots, the ids and the protected paths (the app bundle, `RigPaths.appDir`, the pad folder) to
  rig_hostkit with `trashC` = `FileManager.trashItem(at:)`; in the self-test (`RigPaths.overrideRoot`) a move into
  `<temp>/Trash`.
- **Core** (`native/core/src/hostkit/sample_delete.{h,cpp}`, C API in `rig_hostkit.h`): ids only, a fresh scan per call;
  the whole pack folder when the ids cover its manifest, else the sound's own folder (the one first path segment of
  all its sample paths, unused by other entries), then the pack manifest rewritten: **old manifest.json to the Trash,
  the new one written to a temp file and renamed over it**. Every path passes `unsafeTarget` (plain folder, no link,
  realpath equal, strictly inside a root, holds no root, nothing protected around or inside).
- **Remote:** never reaches `window.rig`; `remote-ops.js` `MAC_ONLY_SHELL` → remote-host answers `mac-only` for the
  names as op / act at every tier.
- **Chrome / Electron:** no button (no members). Electron has `shell.trashItem` but retires at 2.0 (D59); the Chrome
  server has no safe Trash path.

## Tests (failing first)

- ctest `unit.hostkit-sample-delete` (14 cases): 14/14 fail against a stub with empty answers; pass now.
- `test/unit/native-shell/samples.test.mjs` + `polyfill.test.mjs`: 3 fail on the base's 50-samples.js / RigSamples.swift.
- `test/unit/remote/delete-sounds.test.mjs`: the every-tier refusal test fails without remote-host's change
  (`invalid` instead of `mac-only`); the no-spy-called half held before too (nothing could reach `window.rig`).
- New files (fail without the code by construction): `test/unit/shared/sample-usage.test.mjs`,
  `test/phase2/settings/delete-sounds.mjs` (settings suite, mac mode, 5 tests + Chrome has no button),
  `selftest-scripts` `samplesDeleteProbe`, self-test step `samples-delete`.

## Gates

All on 06d3293a (rebased onto 16a6de23), one heavy job at a time:

- Fixtures byte-identical (`git status --porcelain native/golden native/core/tests/fixtures test/fixtures` empty).
- ctest 125/125 with Apple clang (Release), llvm@20 `-Werror` (MacOSX26.5 SDK) and ASan+UBSan; each run includes
  `unit.hostkit-sample-delete`.
- `tools/mac/check.sh --rev lane-delsounds --stage apple-mac,selftest`: apple-mac PASS (1 warning, RigApp.swift:423,
  which this lane doesn't touch), selftest PASS, 56 checks, every required check passed, `samples-delete` ok. Not
  required and not passed: window-visible, window-timers (they also fail on the base). WebKit UA
  `AppleWebKit/605.1.15`.
- Unit tests (native-shell, remote, selftest, shared, shell): 743 pass, 0 fail.
- `test/phase2/settings/run.mjs`: 135 pass, 4 fail. The 4 failures also fail on the base 16a6de23 (130 pass, the same
  4 fail): Bluetooth hint ×2 (`device:default` instead of the fake device name) and TOUCH3 [v6] ×2 (click timeouts).
  The mac mode's 5 Delete sounds tests and zero console.error pass.

## Unverified / for Ryan

- The real Finder Trash: only the self-test's temp Trash and the tests' fake one were exercised. `trashItem` on
  Ryan's library (Put Back, a `manifest.json 2` name clash in the Trash) is MAC_CHECK item 32.
- The real Sunday Keys library was only read (2 packs: `sunday-keys-piano`, `sunday-keys-pad`), never written.
- The converter decides "done" by `.done.json`, which goes to the Trash with the sound: a later conversion run
  converts a deleted sound again (CONTRACT_CHANGES "Known").
- A pack whose sound shares its folder can only go whole; a pack folder holding `songs/` (patch pack) never goes
  whole (its sounds go one by one, the last one takes only the manifest).
- The list shows hostkit's names and pack slugs, not MENU900's library / source labels.
