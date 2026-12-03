# Lane DELSOUNDS: delete My Samples sounds from Settings (Mac app)

Branch `lane-delsounds` (from `origin/v2-native` 01f962f0, rebased onto 16a6de23 after MENU900 merged, then onto
ee7a5720 after TOUCH3B). Not pushed: the orchestrator merges after a skeptic review
(`native/docs/reviews/delsounds-skeptic.md`: MERGE AFTER FIXES; fixed in a6b57d52, see "Skeptic fixes"). Interface notes: CONTRACT_CHANGES `## DELSOUNDS`. Ryan's check:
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

## Skeptic fixes (delsounds-skeptic)

- **S1** the object-map form takes the scan's id rule (an own `id` overrides the key) in `entryId`, used by the list,
  the match and the rewrite.
- **S2** `rewrite()` re-checks the pack folder and manifest.json with `unsafeTarget`, opens the folder
  (`O_DIRECTORY|O_NOFOLLOW`) and checks it is still the same inode, writes the temp list with `openat`
  (`O_EXCL|O_NOFOLLOW`, fsync), checks again, trashes the old list, then `renameatx_np(RENAME_EXCL)` (else `linkat`)
  in that folder. Any failure before the Trash: temp removed, list untouched, error "the list still names <ids>".
  The last sound of a songs/ pack no longer writes an empty list when its manifest can't go. What remains: `trash()`
  takes a path, so a link swapped in between the last check and that call sends the swapped-in file to the Trash
  (recoverable; BACKLOG).
- **S3** focus: into the panel on open (Close while loading, then the search box), restored by `data-testid` after
  every redraw, Back on the confirm step, Delete… after Back / Esc; Tab wraps (and stays put while "Moving…").
- **N1** songs/ and shared folders compared by `st_dev`/`st_ino`; a different spelling (case, NFC/NFD) gets its own
  reason. **N2** the list computes `blocked` / `alone` from the same `ownFolder` decision as the delete. **N3** a
  folder already gone: `missing`, deletable alone, only the entry leaves the list (`what: "list"`). **N5** Song bank
  songs not in the library count in "Used in" (`controller.bankSongs`, `bankSongsUsing`); trial songs left out.
  **N7** header comment. **N8** MAC_CHECK item 32 (no delete during a conversion; Put Back; keyboard).
- **Round 2** (R2-S1, R2-N1..N4): the commit way (RENAME_EXCL / hard link / plain rename after "no manifest.json")
  is found on the temp file before the old list goes, through the `RewriteOps` seam; once a manifest.json is in
  the Trash the new list is never deleted (kept as `manifest.json.new`, said in the error); the list's
  rewritability is checked before any of a pack's folders goes (and the list shows such sounds blocked); the
  wording after a failed placement says only what is known; a 0-byte write reports EIO. exFAT, FAT32, HFS+ and APFS
  disk images checked by hand.
- Deferred to BACKLOG "DELSOUNDS follow-ups": N4 (a pack-named old manifest would break Put Back + Replace; a
  `.delsounds-entry.json` is the better fix), N6, the S2 remainder.

## Tests (failing first)

- ctest `unit.hostkit-sample-delete` (14 cases): 14/14 fail against a stub with empty answers; pass now.
- `test/unit/native-shell/samples.test.mjs` + `polyfill.test.mjs`: 3 fail on the base's 50-samples.js / RigSamples.swift.
- `test/unit/remote/delete-sounds.test.mjs`: the every-tier refusal test fails without remote-host's change
  (`invalid` instead of `mac-only`); the no-spy-called half held before too (nothing could reach `window.rig`).
- New files (fail without the code by construction): `test/unit/shared/sample-usage.test.mjs`,
  `test/phase2/settings/delete-sounds.mjs` (settings suite, mac mode, 5 tests + Chrome has no button),
  `selftest-scripts` `samplesDeleteProbe`, self-test step `samples-delete`.

- Skeptic round: 7 new core cases fail on the pre-fix code (32 assertions; N3 crashes); sample-usage +3 (fail on the
  old module), bank-trial +1 (`controller.bankSongs`), settings mac mode +2 / 2 updated (with the old panel, usage,
  settings.js and controller, 4 of the Delete sounds tests fail; 27/27 with the fixes).

## Gates

Round 3 (skeptic round 2 fixes), on e9a40202, under the 16 GB limits (builds -j3, ctest -j2, ASan alone, memory
free 67–70% at each step):

- Fixtures byte-identical. ctest 125/125 with Apple clang, llvm@20 `-Werror` (26.5 SDK; full build, 0 warnings) and
  ASan+UBSan; `unit.hostkit-sample-delete` 25 cases, 420 assertions.
- `check.sh --rev lane-delsounds --stage apple-mac,selftest --jobs 3`: apple-mac PASS (the RigApp.swift:423 warning),
  selftest PASS, 56 checks, every required one passed, `samples-delete` ok; not required, not passed: window-timers.
- Unit (native-shell, remote, selftest, shared, shell, bank-trial): 763 tests, 758 pass, 0 fail.
- Settings, `SETTINGS_MODES=mac,app`: 70/71; the one failure is the app mode's Bluetooth hint, which fails on the
  base ee7a5720 too. All 7 Delete sounds tests and zero console.error pass.
- By hand: exFAT, FAT32, HFS+ and APFS disk images (probe, see CONTRACT_CHANGES), detached and deleted.

Round 2, on a6b57d52 (rebased onto ee7a5720), one heavy job at a time:

- Fixtures byte-identical (`git status --porcelain native/golden native/core/tests/fixtures test/fixtures` empty).
- ctest 125/125 with Apple clang (Release), llvm@20 `-Werror` (MacOSX26.5 SDK; 0 warnings) and ASan+UBSan; each
  includes `unit.hostkit-sample-delete` (21 cases, 364 assertions).
- `tools/mac/check.sh --rev lane-delsounds --stage apple-mac,selftest`: apple-mac PASS (1 warning, RigApp.swift:423,
  not this lane's), selftest PASS, 56 checks, every required check passed, `samples-delete` ok. Not required and not
  passed: window-visible, window-timers (as on the base). WebKit UA `AppleWebKit/605.1.15`.
- Unit (native-shell, remote, selftest, shared, shell): 751 tests, 746 pass, 0 fail; `bank-trial.test.mjs` 12/12.
- `test/phase2/settings/run.mjs`, all modes: 144 pass, 3 fail. The base ee7a5720 has 137 pass and the same 3 failures
  (Bluetooth hint in app and fixture: `device:default`; TOUCH3 [v6] first-connection offer: click timeout).

Round 1 (06d3293a on 16a6de23): the same gates passed; settings 135 pass / 4 fail, all 4 also failing on that base.

## Unverified / for Ryan

- The real Finder Trash: only the self-test's temp Trash and the tests' fake one were exercised. `trashItem` on
  Ryan's library (Put Back, a `manifest.json 2` name clash in the Trash) is MAC_CHECK item 32.
- The real Sunday Keys library was only read (2 packs: `sunday-keys-piano`, `sunday-keys-pad`), never written.
- The converter decides "done" by `.done.json`, which goes to the Trash with the sound: a later conversion run
  converts a deleted sound again (CONTRACT_CHANGES "Known").
- A pack whose sound shares its folder can only go whole; a pack folder holding `songs/` (patch pack) never goes
  whole (its sounds go one by one, the last one takes only the manifest).
- The list shows hostkit's names and pack slugs, not MENU900's library / source labels.
