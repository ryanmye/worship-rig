# MAINMERGE skeptic review (2026-12-02)

Lane MAINMERGE: `main` 853f378d (v1.1.2) merged into `v2-native` 155cec69 by merge commit f22b2036 (parents
66a1b412, 853f378d). Reviewed at builder tip d90ed147; skeptic commits on top. origin/v2-native (155cec69) and
origin/main (853f378d) had not moved at the end of the review, so no re-merge was needed.

**Verdict: MERGE**, with the skeptic commits below (already on `lane-mainmerge`). Land the lane by fast-forward or
a real merge, never squash, rebase or cherry-pick: f22b2036 must stay in v2-native's history, or `main` stops being an
ancestor and checklist step D1 is no longer a fast-forward.

## 1. Ancestry and content

- `git merge-base --is-ancestor origin/main HEAD`: true. f22b2036 is a real two-parent merge.
- `git diff origin/v2-native HEAD -- app native/core`: empty. `app/js/engine` is byte-identical.
- Everything else in `git diff origin/v2-native HEAD` (26 files at d90ed147): CONTRACT_CHANGES (main's three sections
  plus MAINMERGE), LANE.md (lane-local), the 1.1.1 and 1.1.2 notes, the site sentence, the RELEASE-CHECKLIST C5 "Done"
  line, the inventory, package.json and the lock (1.1.0 → 1.1.2, version only), the v1.1.2 fixtures and README,
  `dynamic-range.test.mjs` (main's two guards), `migrate.test.mjs` (the v1.1.2 ref), `v112.test.mjs`, and
  `tools/gen-library-1x-fixtures.mjs` (the `touch112` scenario). The generator is the one item the report's summary
  line did not name; the inventory does. Nothing unexpected.
- The merge commit against its first parent only touches CONTRACT_CHANGES, the two notes, the site, package*.json and
  `dynamic-range.test.mjs`.
- **main's app changes, hunk by hunk, against v2-native:**
  - `store.js` (1.1.1): `.1x` redirect, `newerSchemaOf`, `deviceSettings()`, `installId()`, `exportJSON({device})`,
    importJSON dropping the block. These are all the 1.x *writer* side. 2.0 is the reader: `readDeviceSettings`
    (v 1), the same `rig.install` key as a machine marker, and `keptLibraries()` for `rig.v1.1x`. The 1.1.2 store
    differs from 1.1.1's only in one comment.
  - `controller.js` (`device: true` on backups), `settings.js` (the export toggle and the newer-library note) and
    `main.js` (the newer-library banner) are 1.x-only, because 2.0 writes no block.
  - `touch-curve.js`: the Range rule (DYN_RANGE 6, DYN_UP_MAX, downward-only widening) is identical in v2-native, and
    `v112.test.mjs` checks it bit for bit against tag v1.1.2 for ranges 1..6. The fitTouch percentile has no caller
    in 2.0 (`grep fitTouch app native/core/src`: only its definition, per D47).
  - `settings-keyboards.js`: the fit-result wording belongs to the dropped Fit UI (D47).
  - `audio.js`: a JSDoc line only (see 6).
- **Auto-merged files reset to v2-native:** main.js, audio.js, touch-curve.test.mjs, browser.pw.mjs. Each held
  1.x-writer or Fit-to-my-touch content and nothing else. None carries a fix that 2.0 lacks.
- **Shipped 1.1.1 = the prep patch.** The `v1.1.1/` fixtures and `downgrade.test.mjs` use v1.1.0 plus
  `native/docs/patches/v1.1.1-prep.diff`. Tag v1.1.1's `app/` and `main.js` are byte-identical to that patch applied
  to v1.1.0, so those tests cover the shipped code.
- **What 1.1.1 and 1.1.2 write, and whether 2.0 reads it:**

  | Written by 1.1.1 / 1.1.2 | 2.0 |
  |---|---|
  | the `deviceSettings` block in backups and exports | reads it (D11) |
  | `rig.install` | reads it as a machine marker |
  | `rig.v1.1x` | lists and restores it (see 2) |
  | `rig.v1.1x.backup-*` | ignores them: they are older states of the separate library, and 2.0 never prunes them because its prefixes are `rig.v1.backup-` and `rig.v1.kept-` |

## 2. The `rig.v1.1x` case: F2, the inventory was wrong

The inventory said 2.0 never reads `rig.v1.1x`. That is wrong: since D8 / lane E5, 2.0 handles it.

- `store.keptLibraries()` lists it as kind `separate`.
- `restoreKept()` accepts that key.
- Settings › Restore previous library… shows it as "the separate library of Worship Rig 1.1.1".

So there is no data-loss path. The existing round-trip test ran the prep patch only. I added a test that runs tag
v1.1.2's own store (c75a99e0), and the mutation that hides the `separate` row makes it fail. The test covers this
sequence:

1. 2.0 upgrades a 1.1.2 library.
2. 1.1.2 opens the same storage. It writes only `rig.v1.1x`, and the 2.0 key stays byte-identical.
3. 2.0 lists both 1.x libraries (the migration copy and the separate one) and restores the separate one with the
   song made in 1.1.2.

I also corrected the inventory (a39f1e27) and added one sentence to the 2.0 notes (c709d9e0).

For Ryan: the Mac app (`rig://app`) and Chrome (:8437) never share storage, so this only applies if he alternates
2.0 Chrome and 1.1.x Chrome on :8437. In that case 1.1.x edits go to a separate 1.x library, and 2.0 offers it under
Restore previous library…. That restore replaces the whole library, and 2.0 keeps the current one first.

- **O2.** A restore of the separate library (or of the migration copy) keeps 2.0's device-local settings, per S3. So
  a Range or keyboard curve set in 1.1.x is not brought over, even into a 2.0 that has none. I checked this with a
  probe. It is older 2.0 behaviour, not something this merge introduced.
- **O1.** The label "Worship Rig 1.1.1" is also what 1.1.2 makes. Wording only, for 2.0.x.
- **Unverified.** `npm start` from a v2-native checkout may share the installed 1.1.2 Electron app's storage on
  :8438, if both resolve to the same userData folder. I did not check this. If they do, the same mechanics apply.

## 3. Migration tests

- **Regeneration.** `node tools/gen-library-1x-fixtures.mjs --ref v1.1.2 --out <scratch>` produced all 12 files.
  After normalising the generated ids (by order of first appearance), ISO times, epoch ms, ports and the 32-hex
  install id, all 11 library files are identical to the committed ones. In `manifest.json` the only other difference
  is `consoleErrors`: the committed run logged headless "AudioContext encountered an error" lines, this run logged
  none. The v1.0.0, v1.1.0 and v1.1.1 manifests have the same noise. No test reads `consoleErrors`.
- **Mutations.** Each one was applied to the 2.0 code, `v112.test.mjs` was run, and the code was reverted. All are
  caught:

  | Mutation | v112 fail | dynamic-range fail |
  |---|---|---|
  | migrate clamps Range to 3 | 4/6 | — |
  | `DYN_RANGE.max` 3 | 5/6 | 1 |
  | `DYN_UP_MAX` 4 | 1/6 | 1 |
  | the touch curve's `top` forced to 127 | 4/6 | — |
  | unknown keyboard field dropped | 1/6 | — |
  | `velocityDb` operations reordered (float bits) | 1/6 | 1 |
  | D11 block refuses Range > 3 | 3/6 | — |

## 4. The D9 "past the cap" failure: F1, the test's predictor was wrong

The app is right. The toasts came at 2 016 560 and 2 222 489 characters. D9's rule is +10 % over the *last warning*,
so the third toast is due at 2 444 738, which is past the run's last save (2 432 477). The test predicted cap × 1.21 =
2 420 000, which assumes the first warning lands exactly on the cap.

- **Why it started failing.** Library sizes grew a little with later lanes (D55 version ids), which pushed the last
  save over 2.42 M.
- **Fix (347d0ff2).** The test now records each save's size, replays D9's rule with a literal 1.1, compares the
  toasts' MB figures one by one, and requires the run to reach the +10 % step.
- **Second bug in the same file.** `bigLib` threw `RangeError: Invalid count value` when the test ran alone, because
  ids are shorter, so the add passes the target and the repeat count goes negative. It now clamps the count to ≥ 0.
- **Proof.** `d8-skeptic.test.mjs` passed 5 times in a row (12/12 each), and the test passes alone (1/1).
- **Mutations caught by the new test:** warn once only, a 5 % step, and a fixed 2.2 M threshold.

## 5. Release paths

- **A 1.1.x from a branch.** Release workflows run from the tagged commit's own workflow file, for both a tag push and
  `release: published`. So branching from v1.1.2, bumping package.json and tagging uses v1.1.2's release.yml (`v*`)
  and builds as 1.1.2 did. On v2-native, the release.yml (`v1.*` tags, and the job's `if` skips `refs/tags/v2.*`) and
  release-native.yml (versioned by `native/VERSION`) leave a v2.0.0 tag alone. The inventory is correct. Checklist
  A1's warning still holds: a 1.1.x published after 2.0 becomes "latest" unless that box is unticked.
- **C5 and D wording.** Correct. D1 is `git push origin <release commit>:main`, and if GitHub refuses it as not a
  fast-forward, the step is to redo C5. The C5 "Done" line says to redo it if `main` moves. One addition: "land the
  lane without squashing" (see the top).
- **package.json 1.1.2 against native 2.0.0.** Nothing in 2.0 reads package.json's version:
  - The native About and update check use `CFBundleShortVersionString` from `MARKETING_VERSION` 2.0.0 (RigShellRouter,
    RigUpdate).
  - The native scheme handler's `/api/health` says `"native"`.
  - release-native and package-release check `native/VERSION`.
  - build-lint reads only the Electron build config.

  Only the Electron and Chrome paths see 1.1.2: `server.js /api/health` (not displayed in Chrome), Electron's
  `app.getVersion()`, and `electron.boot.mjs`, which asserts equality with package.json. Those are the 1.x line, and
  no 2.x tag builds Electron (N10). No wrong version is shown in 2.0.

## 6. The engine comment

`git diff origin/v2-native HEAD -- app/js/engine` is empty, and `audio.js:1423` still says `range 1..3`. I added a
BACKLOG line under "2.0.x: engineering leftovers" for after the D13 freeze (bd610570). It is a comment only.

## 7. Gates

Gates ran on tree `e03120c8` (clean). They were run one at a time through `tools/cloud/gates.mjs` with
`PLAYWRIGHT_BROWSERS_PATH=/root/.cache/rig-pw` and `UI6_PURITY_BASE=origin/v2-native`.

| Suite | Result |
|---|---|
| shell-unit | PASS, 498 pass |
| unit | PASS, 1148 pass, 0 fail, 41 skip |
| settings | PASS, 134/134 |
| migration-1x | PASS, **123 pass, 0 fail** (was 121 + 1 fail; D9 fixed, one new test) |
| ui-v6 | PASS, 98/98 |
| ui-v6-edit | PASS, 51/51 |
| edit-v2 | PASS, 120 pass |
| chart | PASS, 47/47 |
| native-midi | PASS, 9 pass |
| build-lint `--no-boot` | PASS, 46/46, 2 skipped (no .app on Linux; --no-boot) |
| fixtures | `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` empty |

After that tree, the only changes are docs: the 2.0 notes sentence, the inventory correction, this report and
LANE.md. I also ran `test/unit/release/*.test.mjs` after the notes edit: 20/20.

## Skeptic commits

- `cfe5146b`: LANE.md checklist.
- `347d0ff2`: F1, the D9 test replays D9's rule, plus the `bigLib` negative repeat count.
- `c75a99e0`: F2, the 2.0 → 1.1.2 → 2.0 separate-library test with tag v1.1.2's store.
- `bd610570`: the BACKLOG line for the engine JSDoc.
- `e03120c8`: LANE.md findings.
- `c709d9e0`: the 2.0 notes on the separate 1.x library.
- `a39f1e27`: the inventory correction.
- This report and LANE.md.

## Questions for Ryan

1. Do you ever switch between 2.0 in Chrome and 1.1.x in Chrome on the same port? If you do, what you change in
   1.1.x goes into a separate 1.x library. 2.0 still has it: Settings › Restore previous library… lists it, and
   restoring it swaps your whole library, with your current one saved first. Your Range and keyboard curves from that
   1.x library don't come along. Default: leave it as it is.
2. Optional, for 2.0.x: change that list's label from "Worship Rig 1.1.1" to "Worship Rig 1.1.1 or later"?
