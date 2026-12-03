# DELSOUNDS: skeptic review

Lane `lane-delsounds` (worktree `../wt-delsounds`), commits aa0e1675 (code), 06d3293a (docs) and dba8b4e3 (LANE.md),
on origin/v2-native 16a6de23. Reviewed 2026-12-02 on the mini. I read CLAUDE.md, LANE.md, CONTRACT_CHANGES
`## DELSOUNDS`, MAC_CHECK item 32 and the full diff. I also read the code the diff relies on but does not touch:
`scanUserSamples` / `safeRel` / `rewriteUserInstrument` (`samples.cpp`), `within` / `fsRealpath` (`fs_node.cpp`),
`RigPaths.userSampleRoots`, `RigPads.root`, `RigShellRouter` (frame check), `remote-host.js` `runHelper` /
`prepareAction`, the engine's `normalizeManifest` (read only), `SampleRegistry::reloadUser` and the converter's
`assemble` (`worship-rig-conversion/scripts/lib/batch.mjs`, read only).

## Verdict: MERGE AFTER FIXES

The design holds up. The page sends ids only, every call scans again, and every path that is trashed goes through
`unsafeTarget`. That check refuses a path if it is a link, if its realpath is not the path itself, if it is not
strictly inside a root, if it holds a root, or if it touches a protected folder. Nothing is ever `rm`'d on the
success path. I fed in hostile ids (`..`, slashes, `/`, NUL, a doubled prefix, case variants) and none of them reach
the file system. Links on the pack folder or the sound folder are refused. A linked root, nested roots, a `..` or
absolute layer `dir`, and case or NFC/NFD tricks against the realpath check were all handled. The remote cannot reach
`window.rig` at any tier.

There are three must-fixes, all small:

- **S1:** a manifest in the object-map form can make the delete trash a *different* sound from the one ticked.
- **S2:** the manifest rewrite goes ahead when the old manifest can't be trashed, or when the pack folder is no longer
  safe. That destroys a file without a Trash copy and, in a race, writes outside My Samples.
- **S3:** the panel loses keyboard focus on open and after every tick.

All three come with probes or code references below.

## Evidence (what I ran)

- **Apple clang (Release, scratch build, target `rig_hostkit_tests`):**
  - `ctest -R sample-delete`: 1/1 Passed.
  - `hostkit-(samples|scan|core|json|pads)`: 5/5 Passed. `samples.cpp` gained `safeRelPath`.
- **ASan+UBSan (Debug, `RIG_SANITIZE=address;undefined`):**
  - `hostkit-(sample-delete|samples|scan)`: 3/3 Passed.
  - My probe program built with `-fsanitize=address,undefined` against the ASan libraries ran clean.
- **Not re-run:** llvm@20 `-Werror` (the lane reports it passing).
- **Fixtures:** `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` is empty.
  `git diff --stat origin/v2-native..lane-delsounds -- app/js/engine` is empty, so the engine is untouched.
- **Mutations (scratch copy of `native/core`, one guard removed at a time, the suite rebuilt and re-run):**

  | Guard removed | Test cases failing |
  |---|---|
  | `real != path` | 1 |
  | the inside-root check | 1 |
  | the shared-folder check | 1 (7 assertions) |
  | the `S_ISLNK` check | 2 |
  | the protect check | 2 (9 assertions) |
  | the holds-a-root check | 1 |
  | the `songs/` whole-pack check | 1 |
  | trashing the old manifest | 2 |

  Every guard is pinned. The realpath and inside-root guards are pinned only by the direct `unsafeTarget` case, which
  is expected: end to end, every path comes from the scan.
- **Probe program:** `<scratchpad>/probe/probe.cpp`, C API only, temp trees, a fake trash that moves into a temp
  folder. It covers P1–P10, cited below.
- **JS unit tests:** `node --test` on the lane's five files (remote/delete-sounds, shared/sample-usage,
  native-shell/samples, polyfill, selftest-scripts): 50/50 pass.
  - I put the base `app/js/remote-host.js` back with `git checkout origin/v2-native --`: the every-tier test fails
    (1 of 3). I restored the file with `git checkout lane-delsounds --` and the tree was clean afterwards.
  - The base already refused these names, with `invalid` instead of `mac-only`. The remote change only improves the
    error text; it was never the safety boundary.
- **Settings suite:** `SETTINGS_MODES=mac node test/phase2/settings/run.mjs`: 25/25. That covers the 5 Delete sounds
  tests and zero console.error. Ports 8437/8438 were free before and after.
- **Not re-run:** `check.sh` / the self-test step `samples-delete`.
- **Machine rules:** at most one heavy job of mine at a time, next to the Sunday Keys conversion. Disk had 49 GB free.
  Scratch builds were deleted afterwards. Ryan's library and the Trash were never touched.

## S: must fix

### S1. Object-map manifests: the delete resolves an id by the map key, while the scan uses the entry's own `id`

- The engine (`normalizeManifest`: `({ id, ...v })`) and the scan (`samples.cpp:334-341`, `jsObjSet(o, k, *x)`) both
  let an inner `"id"` override the key.
- `readPack` takes `e.id = m.first`, the key (`sample_delete.cpp:137-142`). `readSegs`' default `dir` uses the key
  too (`:56-58`).
- **Probe P1:** `{"instruments":{"a":{"id":"b","name":"Bee",dir X},"b":{"id":"zzz","name":"Zed",dir Y},"c":{dir Z}}}`.
  - The list shows "Bee" (`user:b`) as alone and deletable.
  - `trash(["user:b"])` trashed **Y, Zed's folder**, removed key `b` (Zed's entry) from the manifest, and answered
    `ok:true`.
  - Bee stays. Zed is gone.
- **Impact:** wrong-sound deletion. It is recoverable from the Trash, but the user is never told. The form is rare:
  the GarageBand importer and the converter write the array form. Still, the shapes the engine accepts are the lane's
  stated contract ("array, `{instruments:[…]}` and `{instruments:{id:{…}}}` forms").
- **Fix:**
  - In the map branch, set `e.id` the way the scan does: if `v` is an object with an own `id`, use it when it is a
    non-empty string, else `""` (unusable, so never alone and the pack never whole). Otherwise use the key. Pass that
    id to `readSegs`.
  - In `without()`, drop map members by that same effective id, not by key.
  - Add P1 as a test case.

### S2. The manifest rewrite runs even when the old manifest can't be trashed, or the pack folder turned unsafe

`rewrite()` (`sample_delete.cpp:301-338`) computes `canTrash = unsafeTarget(mf, …) == nullptr` and then writes the
temp file and renames it over `manifest.json` whatever `canTrash` was. It also goes ahead when the trash call fails.

- **Probe P5 (the Trash refuses the old manifest only):**
  - The answer was `"cat/manifest.json: the old list could not be moved to the Trash (simulated failure); replaced"`.
  - The old list is overwritten for good: only the sound folder is in the Trash.
  - The header promises "Nothing here removes a file itself… everything stays recoverable".
- **A `manifest.json` that is a symlink:** the scan follows it. `canTrash` is false ("is a link"), and the rename
  replaces the link, with no Trash copy. The target is untouched.
- **Probe P4 (a race):**
  - Setup: right after the sound folder is trashed, the pack folder `cat` is swapped for a link to `OUTSIDE/`.
  - `canTrash` came out false ("a link above it leads elsewhere"), but `writeFileAtomic(tmp)` and `rename` followed
    the link.
  - Result: `OUTSIDE/manifest.json` ("PRECIOUS OUTSIDE FILE") was overwritten outside My Samples, with no Trash copy.
  - This needs a same-user process racing within milliseconds, so it is not a practical attack. It does show that
    the invariant "never write outside a root" depends on `canTrash` being ignored.
- **Fix:**
  - Re-check `unsafeTarget(p.scan->dir, true, …)` and `unsafeTarget(mf, false, …)` right before writing.
  - When either fails, or `trash(mf)` fails: don't rename over `manifest.json`. Unlink the temp file and report
    "`<pack>`: the list still names `<sound>`". The sound folder is already in the Trash, so a later run can drop the
    entry (see N3).
  - Today a Trash failure on the folder already leaves the list alone. The manifest case should match.
- This can't close the window between a path-based check and `trashItem(at:)` (see "Checked", TOCTOU). It does stop
  the code from writing when its own check said no.

### S3. Keyboard focus: the panel never takes focus, and every re-render drops it to `<body>`

- **On open:** `open()` (`settings-delete-samples.js:119-131`) doesn't move focus into the dialog. Focus stays on
  "Delete sounds…" behind an `aria-modal` panel.
  - The card's Tab trap (`:76-89`) only acts on keydowns inside the card. From the button, Tab walks the Settings
    controls behind the panel.
  - The GarageBand panel does this right: `settings-import.js:173` focuses the filter or Close on open, and `:209`
    focuses it after a render.
- **On re-render:** `toggle()` → `render()` → `body.replaceChildren(...)` (`:201`) removes the focused checkbox on
  every tick. Delete… → confirm, Back and the post-delete reload do the same. Focus falls to `<body>`. Only the search
  box restores itself.
  - With the keyboard you can tick one sound, then Tab lands behind the modal.
- **Evidence:** from the code and DOM semantics. I did not drive it with Playwright. The suite's tests click, so they
  can't see it.
- **Fix:**
  - On open, focus the filter, or Close while loading.
  - After each render, re-focus the element with the same `data-testid` / `data-id` when it still exists, else the
    first control.
  - On the confirm step, focus Back, not "Move to Trash".

## N: nits / follow-ups

- **N1. Case-insensitive APFS gets around the `songs` guard and the shared-folder check.**
  - `ownFolder` compares `f == "songs"` and `others.count(f)` byte for byte (`:188-189`). `exists(".../songs")` and
    the patch scanner's `readdir("songs")` are case-insensitive on APFS.
  - **P2:** a patch pack whose folder is `Songs/` plus an entry with `"dir":"Songs"`. Deleting that sound **trashed
    `Songs/` with the patch songs in it.**
  - **P3:** entries with `dir` `Piano` and `piano` (one folder on disk). Deleting the first trashed `Piano/`, and the
    second sound stays listed with no files.
  - Both need odd hand-written manifests, and both are recoverable.
  - The opposite case (manifest `piano`, disk `Piano`) is refused by the realpath check, which is safe. The reason
    shown is misleading, though: "a link above it leads elsewhere".
  - **Fix:** compare `songs` and the `others` set by ASCII case fold (or by `st_dev`/`st_ino` of each entry's folder),
    and give that refusal its own reason.
- **N2. The list and the action disagree for the last sound of a pack that can't go whole.**
  - `deletableSamplesJson` marks an only-entry sound `blocked` with the pack's reason (`:420-424`). `trashUserSamples`
    deletes it by its folder plus the manifest when it has its own folder.
  - **P10:** `solo` is listed as blocked, but the API trashed `solo/s`.
  - The test case "a pack that also holds songs/ … its last sound takes only its folder and list" only works through
    the API. In the UI, the second-to-last sound of a patch pack can be deleted, and then the last one can't.
  - No safety issue. Either list such a sound as alone or make the action refuse it, and fix the doc to match.
- **N3. A sound whose folder is already gone can only go with its whole pack.**
  - Its folder can be gone because Finder deleted it, a crash came between the folder trash and the rewrite, or the S2
    failure path left it.
  - **P6:** it is listed `alone:false, blocked:null`, so the UI ticks every pack mate. In `sunday-keys-pad` that is
    every pad, and the confirm step offers to remove the pack folder. The API refuses it alone with "not found: delete
    the whole pack (cat) instead".
  - **Fix:** when `ownFolder` finds the entry but its folder is missing, offer "remove from the list" (manifest rewrite
    only, old list to the Trash).
- **N4. Undo after more than one delete is a puzzle.**
  - Every rewrite sends a file named `manifest.json` to the Trash. Finder renames clashes, and nothing records which
    pack each copy came from.
  - After deleting A and then B from one pack, putting back either list brings back an entry whose folder is still in
    the Trash.
  - **Guess:** I am not sure `FileManager.trashItem(at:)` records the information Finder's Put Back needs on every
    macOS version. I remember reports that it doesn't, but I have not checked. MAC_CHECK item 32 tests this; keep it
    required.
  - **Cheaper and sturdier:** write the removed entry (and the pack slug) into the sound folder before trashing it,
    e.g. `<F>/.delsounds-entry.json`, so a later "Restore" or a hand fix knows where it belongs. For Sunday Keys the
    instrument's own `manifest.json` plus the converter's `assemble` already rebuilds the list.
- **N5. "Used in" counts only library songs.** Patch-pack songs (`songs/` in My Samples packs, bank packs included)
  and the current trial song are not counted, and they break silently. Pack-mate groups (each id is listed) and scenes
  (no instruments) are counted correctly. The page already has the patch packs (`shared/patch-packs.js`), so adding
  "and N pack songs" is cheap.
- **N6. Untick inside a group.** Ticking a sound that is not alone ticks its pack mates. Unticking one mate that is
  alone leaves the non-alone sound ticked on its own, and the confirm step then ends in a guaranteed refusal ("delete
  the whole pack instead"). This is rare: it needs a pack that mixes alone and shared-folder sounds.
- **N7. The header comment is wrong about home.** The `sample_delete.h` header says "the shell passes the app bundle,
  the pad folder, the home folder". `RigSamples.protectedJSON` passes the bundle, `RigPaths.appDir` and the pad folder.
  Protecting home would block everything, since the default root is inside home, so fix the comment, not the code.
- **N8. A delete during a converter run.** `assemble` rebuilds every `sunday-keys-*/manifest.json` from the `.done.json`
  folders it read earlier. A delete in between can be undone by its rewrite, which lists the trashed sound again with
  no folder; N3 then applies. Running the converter again reintroduces the deleted sound anyway (already known).
  Worth one line in MAC_CHECK: don't delete while a conversion runs.

## Checked and OK

- **Hostile ids (P7):** `user:../gb`, `user:gb/..`, `user:/`, `user:`, `user:user:gb`, `gb/s`, `..`, `user:GB` (case)
  and `user:gb\u0000x` are all refused with "not found in My Samples", and nothing is trashed. Ids are only map keys
  into a fresh scan; no id is ever joined into a path.
- **Links:**
  - A sound folder that links out, and a pack folder linked from outside or from inside, are covered by the lane's
    tests.
  - A linked root (P9) is resolved to its realpath and works normally.
  - A hard link inside a trashed folder only moves the link; directories can't be hard-linked on APFS.
- **Nested roots (P10):** an inner root inside a sound's folder makes that sound and its pack refuse ("it holds a My
  Samples folder"), and the root folder itself is never trashed.
- **Layer paths:** `..`, absolute, URL and `.` layer `dir`s give no folder (`safeRel`, then the single-segment rule).
  `.`-prefixed folders, `songs` and `manifest.json` are refused as folders.
- **NFC/NFD and case:** macOS `realpath(3)` returns the on-disk case and normalisation (checked with a scratch C
  program), so a manifest whose spelling differs from the disk fails `real != path`. That is safe, but see N1.
- **Factory sounds, the app, the pads and the songs library:**
  - Factory sounds have no `user:` id from the scan and live in the bundle, which is protected.
  - The pad folder is protected even inside a root (test, and mutation M5).
  - Library songs live in the store, not on disk.
  - Patch-pack `songs/` blocks a whole-pack delete (except N1).
- **Remote:** `RigShellRouter` checks the frame (`allowed(frameInfo)`), and the mini popover has its own router
  without these methods. `remote-host.js` never references `window.rig` (a test greps for it). op / act / cmd / get /
  set are refused at every tier.
- **Rewrite fidelity (P8):** unknown keys are kept and the key order is preserved. `1.50` → `1.5`, `1e21` → `1e+21`,
  `-0` → `0`, a duplicate key keeps the last value, and U+2028 is written raw. All of that matches `JSON.stringify`.
  The temp file is dot-prefixed, so a scan skips it.
- **Size:** a pretty-printed Sunday Keys category list grows by about 1.7x (measured on
  `worship-rig-conversion/scratch/audition/.../sunday-keys-pad/manifest.json`, about 900 B per entry). That is far
  under the 4 MB `kUserManifestMaxBytes`.
- **The scan never sees half a list:** a temp file plus `rename`, and the delete runs on the shell's scan `queue`, so
  it never overlaps a Rescan.
- **TOCTOU between `unsafeTarget` and `trashItem(at:)`:** this is inherent to path-based APIs. Only a same-user process
  racing within milliseconds could exploit it, and that process could delete the files itself. Accepted. S2 covers the
  part the code can control.
- **A playing or loaded instrument:** samples are decoded into memory (BufferCache). The Trash is a rename on the same
  volume, so open file descriptors keep working. The core looks definitions up by id at use time
  (`registry_.find`), and the delete ends in the existing Rescan path (`reloadManifests`, `invalidate(dropped)` keeps
  referenced buffers). I expect no crash. At worst, samples not yet decoded fail to load for that instrument. This is
  from reading the code, not from a run (see Unverified).

## Unverified

- The real Finder Trash: `trashItem(at:)`, Put Back (see the guess in N4), a `manifest.json` name clash, and a root on
  a volume without a Trash. I ran no Mac app and no `check.sh` self-test.
- Deleting the instrument that is playing in Perform: audio was not run. The no-crash expectation above comes from
  reading the code.
- S3 from code only. I did not test with VoiceOver or Playwright keyboard. The v6 Settings skin (`settings.uiV6`) over
  the new panel was not looked at.
- llvm@20 `-Werror` and the full ctest (125) were not re-run. Only the hostkit targets above were.
- The full settings suite in all modes was not run, only `mac`. The lane reports 4 failures that also fail on the
  base.
- The known items (`.done.json`, MENU900 labels, the real Trash) were taken as stated.

## Round 2 (2026-12-03)

Head ac686070. The fixes are in a6b57d52, rebased onto origin/v2-native ee7a5720. `git range-diff` shows round 1's
four commits unchanged under their new ids (d676283f, dc25b8d1, b30aeceb, cb297846), plus the fix commit and the
LANE.md commit. I read the whole of a6b57d52: `sample_delete.{h,cpp}`, the new test cases, `settings-delete-samples.js`,
`sample-usage.js`, `controller.bankSongs`, and the BACKLOG and CONTRACT_CHANGES lines.

### Verdict: MERGE AFTER FIXES (one new must-fix, small)

S1, S3, N1, N2, N3, N5, N7 and N8 are fixed, and I confirmed each by probe or test. S2 is fixed on APFS and HFS+.

There is one new problem. On a volume with neither `RENAME_EXCL` nor hard links, such as **exFAT**, the new
"never replace" step fails *after* the old list has gone to the Trash, and the temp file is then deleted. The pack is
left with **no `manifest.json` at all**, so every other sound in the pack disappears from My Samples (R2-S1 below).

### Evidence (round 2)

- **Apple clang (Release, scratch build at ac686070):** `hostkit-(sample-delete|samples|scan)` 3/3 passed. The
  sample-delete suite now has 21 cases and 364 assertions, all passing.
- **ASan+UBSan (Debug):** the same 3/3 passed. My round-2 probe program, built with the sanitizers, ran clean.
- **Probe program:** `<scratchpad>/probe/probe2.cpp`, C API only, temp trees, a fake trash with before/after hooks.
  It ran on the scratchpad (APFS) and on 40 MB disk images formatted exFAT, MS-DOS (FAT32), HFS+ and APFS. The
  images were attached with `-nobrowse` to scratchpad mount points, then detached and deleted. On every run, the
  lowest free fd was 3 before and after, so no descriptor leaks, failure paths included.
- **Mutations (scratch copy, one change at a time, the suite rebuilt and re-run):**

  | Change | Caught? |
  |---|---|
  | S1: let the map key win again | yes, 6 assertions |
  | S2: drop the first `check()` | yes |
  | S2: carry on after `trash(mf)` fails | yes |
  | N1: drop the `songs` inode comparison | yes |
  | N1: drop the other-folders inode comparison | yes |
  | N3: refuse a missing folder | yes |
  | N2: the old `blocked` rule | yes |
  | `renameatx_np(RENAME_EXCL)` → plain `renameat` (overwrite) | **no** |
  | `same()` → always true | **no** (see R2-N2) |

- **JS unit tests (remote, sample-usage, native-shell samples and polyfill, selftest-scripts,
  `phase1/shell/bank-trial`):** 65/65 pass.
- **`SETTINGS_MODES=mac node test/phase2/settings/run.mjs`:** 27/27, including the 7 Delete sounds tests and zero
  console.error.
  - I then checked out round 1's `settings-delete-samples.js` (b30aeceb). 4 of the Delete sounds tests fail: the
    focus test, the missing-files/bank test and two others. I restored the file with `git checkout ac686070 --` and
    the tree was clean.
  - Ports 8437/8438 were free before and after.
- **Not re-run:** llvm@20 `-Werror`, the full ctest, `check.sh`, the other settings modes.
- **Unchanged facts:** `app/js/engine` is untouched, and the fixture folders show no changes.
- **Machine rules:** at most one heavy job of mine at a time beside the conversion, about 48 GB free, scratch builds
  and images deleted. Ryan's library and the real Trash were never touched.

### Round-1 findings, re-probed

| Finding | Probe | Result |
|---|---|---|
| S1 | R1: the map form from P1 | Deleting "Bee" trashes X (Bee's folder) and removes key `a`. Y (Zed) is untouched. **Fixed.** |
| S2 | R2: the Trash refuses the old list | The list is byte-identical, no temp file is left, and the error names the sound the list still holds. **Fixed.** |
| S2 | R3: `manifest.json` is a symlink | It stays a link and its target is byte-identical. **Fixed**, but see R2-N1. |
| S2 | R4: the pack folder is swapped for a link after the sound folder went | `OUTSIDE/manifest.json` is intact and nothing is written outside. **Fixed.** |
| S2 | R5: the swap comes right before `trash(manifest)` (the documented remainder) | The swapped-in `OUTSIDE/manifest.json` goes to the Trash (recoverable). The real list stays as it was in the original folder (`RENAME_EXCL` found it still there). Nothing is overwritten. As stated. |
| S2 | R6: the swap comes after `trash(manifest)` | The new list is placed through the descriptor, in the original folder. Nothing is written outside. |
| S2 | R7: another writer puts a `manifest.json` in place between the trash and the place step | That file survives, and the error is clear. Good. |
| S2 | R11: the pack folder turns read-only after the sound folder went | The temp file can't be written. The list is byte-identical. |
| N1 | R8: dir `Songs` against a `songs/` patch folder | Refused, and `Songs/` stays. |
| N1 | R8b: dirs `Piano` / `piano` | Both refused as "shared"; the pack can still go whole. **Fixed.** |
| N2 | (code) | The list now takes the delete's own decision through `ownFolder`. P10's case lines up. **Fixed.** |
| N3 | R9: a folder that is already gone | Listed as `alone`, `missing:true`; the delete removes only the entry (`"what":"list"`) and the old list goes to the Trash. **Fixed.** |
| S3 | (code + suite) | Focus goes to Close / the search box on open and is restored by `data-testid` after each redraw. Back is focused on the confirm step, and Tab wraps, including the "working" step. The new suite test fails on the round-1 view. **Fixed.** |
| N5 | (code + suite) | `controller.bankSongs()` counts bank songs not in the library; trial songs are left out. **Fixed.** |

### R2-S1 (must fix). exFAT and other volumes: the pack loses its whole list

- **Probe V (one ordinary delete of `a` from the two-sound pack `cat`), per volume:**

  | Volume | Result |
  |---|---|
  | APFS | ok |
  | HFS+ | ok |
  | MS-DOS (FAT32) | ok |
  | **exFAT** | `"the new list could not be saved (Operation not supported); the old one is in the Trash"`. Folder `cat` holds only `b` (and `._b`). **There is no `manifest.json`**, so `b` and every other sound of the pack vanish from My Samples until the old list is put back from the Trash by hand. |

- **Cause:** `placeAt` tries `renameatx_np(RENAME_EXCL)`, which gets `ENOTSUP` on exFAT, then `linkat`, which also
  fails because exFAT has no hard links. Both run after `trash(mf)` succeeded. The caller then unlinks the temp file
  (`sample_delete.cpp`, the `!placeAt` branch), so the new list is lost as well.
- **The claim this breaks:** CONTRACT_CHANGES says "the list stays exactly as it was" only for a failed check or a
  failed trash. The `placeAt` branch was the one failure left open, and on exFAT it fires every time.
- **Who hits it:** this is a guess about Ryan's setup. A Mac's My Samples is on APFS unless the root is linked to an
  external drive or set with `RIG_USER_SAMPLES`. exFAT is the usual format for a shared external SSD of samples, and
  the scan resolves a linked root, so the case is plausible. SMB was not tested.
- **Fix (small), any of these:**
  1. Check that the volume can do it *before* the old list goes. For example, `renameatx_np(tmp, tmpB, RENAME_EXCL)`
     between two temp names. On `ENOTSUP`, use the plain path: `trash(mf)`, then `renameat(tmp, "manifest.json")`
     after `fstatat(dfd, "manifest.json", AT_SYMLINK_NOFOLLOW)` reports `ENOENT`. That leaves a microsecond race
     with another writer, which is acceptable.
  2. And at minimum, never unlink the temp file once the old list is in the Trash. Leave it, and name it in the
     error, so the new list survives.
- **Test:** the fake trash cannot make `RENAME_EXCL` fail. Add a seam, such as a test hook for `placeAt`'s first
  try, or run the probe's exFAT image case in a skip-if-no-hdiutil test.

### R2-N: nits

- **R2-N1. When the rewrite can't happen, the sound folder has already gone.**
  - `rewrite()` runs after the sound folders are trashed. So when its checks fail for a lasting reason (R3: a
    symlinked `manifest.json`; R11: a read-only pack folder), the folder is in the Trash and the entry stays.
  - N3 can't clean that entry up later either, because the list-only path takes the same `rewrite()` and fails the
    same way.
  - The result is recoverable and the error is clear. But run `check()` plus a trial temp-file create before
    trashing any folder of that pack, and refuse up front.
- **R2-N2. Two of the new S2 guards are not pinned by any test.** Swapping `RENAME_EXCL` for an overwriting `renameat`,
  or making `same()` always true, keeps all 21 cases green. `same()` is mostly backed up by `check()`'s realpath test,
  but nothing exercises the "a writer put a `manifest.json` in place meanwhile" case. My R7 (the trash hook writes
  one, then the call must keep it and report EEXIST) is a ready test.
- **R2-N3. R5's message is wrong.** After the swap, the error says "the old one is in the Trash", but the file in the
  Trash is the swapped-in one, and the real list is unchanged. This is the documented remainder (BACKLOG). The fix
  is wording only, e.g. "a manifest.json went to the Trash; check the pack folder".
- **R2-N4. Stale errno.** In `writeAt`, a short write that returns 0 reports the stale `errno` (`errno ? errno : EIO`).
  Set `errno = EIO` when `n == 0`. Cosmetic.
- **Deferred to BACKLOG:** round-1 N4 (undo puzzle and Put Back), N6 (untick inside a group) and the S2 remainder are
  "DELSOUNDS follow-ups". Agreed.

### Unverified (round 2)

- SMB and other network volumes. The real `trashItem(at:)` on exFAT. The probe's fake trash is a rename on the same
  volume.
- An `fsync` failure path. It is read from the code only: `writeAt` fails, the temp file is unlinked, and the old list
  is never trashed, so the list stays.
- The llvm@20 `-Werror` build, the full ctest, `check.sh`, and the settings suite's other modes. The lane reports
  them passing.
- Focus behaviour with VoiceOver, and the v6 Settings skin over the panel.

## Round 3 (2026-12-03)

Head 1cf7bb01. The fixes are in e9a40202, on a838cd04. In scope: `git diff a838cd04..1cf7bb01`
(`sample_delete.{h,cpp}`, `test_sample_delete.cpp`, BACKLOG, CONTRACT_CHANGES, LANE.md).

### Verdict: MERGE

R2-S1 is fixed. The probe's exFAT image now keeps the pack's list, and FAT32, HFS+ and APFS still work. R2-N1
through R2-N4 are fixed. The test hook can't be reached from production callers. All six of my mutations against the
new guards are caught.

### Evidence (round 3)

- **Memory and jobs:** `memory_pressure` showed 68-69% free before each heavy step. Builds ran with `-j3` and ctest
  with `-j2`, one heavy job at a time. While two conversion processes were running, I waited until only one was left.
- **Apple clang (Release, scratch build at 1cf7bb01):** `hostkit-(sample-delete|samples|scan)` 3/3 passed. The
  sample-delete suite has 25 cases and 420 assertions, all passing.
- **ASan+UBSan (Debug, run alone):** the same 3/3 passed. probe2, built with the sanitizers, ran clean (no reports,
  exit 0).
- **probe2 disk-image cases, against 1cf7bb01:** each image was 40 MB, attached `-nobrowse` to a scratchpad mount
  point, then detached and deleted. `hdiutil info` lists none afterwards.

  | Volume | Delete of one sound from a two-sound pack |
  |---|---|
  | **exFAT** | ok. `manifest.json` names `b` and not `a`. In round 2 the list was lost here. |
  | MS-DOS (FAT32) | ok |
  | HFS+ | ok |
  | APFS | ok |

  The lowest free fd was 3 before and after on every run, so no descriptor leaks.
- **probe2 APFS cases (R1-R11) at 1cf7bb01:**
  - R1, R2, R6, R8, R8b and R9 behave as in round 2.
  - **R3** (a symlinked `manifest.json`): the delete is now refused up front ("its pack's list can't be changed (is a
    link)"), and the sound folder stays.
  - **R10** (a read-only pack folder): refused up front, "the pack folder is read-only".
  - **R5 and R7** (a swap, or another writer, between the trash and the put-in-place step): the new list is kept as
    `manifest.json.new`. The error reads "a manifest.json went to the Trash … check the pack folder", which replaces
    round 2's wrong "the old one is in the Trash". Nothing is overwritten.
  - **R4 and R11** (the folder changes after the sound folder went): the list stays byte-identical and the error names
    the sound. That is the expected outcome for a change mid-run; the entry can then be cleaned up through N3.
- **Mutations (scratch copy, one change at a time, the suite rebuilt and re-run):**

  | Change | Failing test cases |
  |---|---|
  | Skip the commit-method probe | 10 |
  | Delete the new list when the put-in-place step fails | 1 |
  | Plain rename without the `fstatat` check | 1 |
  | No pre-flight in the delete | 2 |
  | `same()` always true | 1 |
  | `RENAME_EXCL` → overwriting rename | 1 |

  The last two were uncaught in round 2.
- **The test hook (`RewriteOps`, `setRewriteOpsForTest`):**
  - It is declared only in `src/hostkit/sample_delete.h`, which isn't a public header.
  - It is not in `include/rig/rig_hostkit.h` and not in `hostkit_c.cpp`.
  - Outside the core, it is referenced only by `tests/hostkit/test_sample_delete.cpp`. The Swift and JS files that
    name `sample_delete.h` do so only in comments.
  - In `librig_hostkit.a` the symbol is `private external` (`nm -m`; the target is built with
    `CXX_VISIBILITY_PRESET hidden`), so it is not exported from any dylib.
  - Swift only sees the C API. With no caller in production code, it can't be reached from Swift, JS or a remote.

### Notes (no action needed)

- On exFAT, the plain-rename path leaves a window between the `fstatat` check and the `renameat`, where another writer
  could drop in a `manifest.json` and have it replaced. It is listed in BACKLOG. It is the best exFAT allows (no
  `RENAME_EXCL`, no hard links), and the window is microseconds.
- Changes that happen during the run (R4, R11) still leave a trashed folder whose entry stays listed. They are
  reported, recoverable, and N3 cleans them up.

### Unverified (round 3)

- SMB and other network volumes, and the real `trashItem(at:)` on any volume.
- An `fsync` failure, read from the code only.
- The llvm@20 `-Werror` build, the full ctest, `check.sh`, the settings and unit suites. This round changed no JS,
  and the lane reports them passing.
- I did not use the lane's own mutation table; the six mutations above are my own.
