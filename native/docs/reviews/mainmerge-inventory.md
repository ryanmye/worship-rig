# MAINMERGE: main (v1.1.2) into v2-native, inventory (RELEASE-CHECKLIST-2.0 C5)

Merge base `d01f2865` (2026-11-19, the 1.1.0 site). main `853f378d` (tag v1.1.2 = `5473b04e`; `853f378d` is
site-only on top). v2-native `155cec69`. Merge commit on `lane-mainmerge`: `git merge origin/main`, a real merge,
so `git merge-base --is-ancestor origin/main HEAD` is true and D1 is a fast-forward.

## main's commits since the merge base

| main commit | What it changed | In 2.0 (v2-native) | Merge result |
|---|---|---|---|
| `1e390c23` 1.1.1 | **D8 writer side:** 1.x store refuses to touch a library with a newer schema in `rig.v1`, uses `rig.v1.1x` instead (`SEPARATE_LIBRARY_SUFFIX`, `loadInfo.newerLibrary`), main.js banner "This library was saved by Worship Rig 2.0", Settings storage note. **D11 writer side:** `exportJSON({device})`, `store.deviceSettings()`, `store.installId()` (`rig.install`), backups always carry the `deviceSettings` block, Settings › Export library toggle "With this computer's device settings"; importJSON drops the block. Tests: store / fixes / browser.pw / new `device-settings.test.mjs`. Notes 1.1.1, site line. | **Superseded.** 2.0 is the *reader*: D11 (`a3b52637`) reads the block (`readDeviceSettings`, `applyDeviceSettings`, machine markers incl. `rig.install`), D8's 2.0 fix is the never-pruned kept copy + "Restore previous library…". 2.0 writes no block ("2.0 writes no block", migration-1x device-settings test). | v2-native's store.js, controller.js, main.js, settings.js, store / fixes / browser.pw tests kept. `test/phase1/shell/device-settings.test.mjs` not taken (it tests `store.deviceSettings()` / `installId()`, which the 2.0 store doesn't have; 2.0's reader is `test/phase2/migration-1x/device-settings.test.mjs`). `docs/release-notes-1.1.1.md` taken (the 2.0 site already links it). CONTRACT_CHANGES both sides. |
| `cc48b191` site | Download-size link → `releases/latest`. | Superseded: the 2.0 page has no size fact; its Download links use `releases/latest/download/…` (A1). | v2-native's page. |
| `261ea8d2` ci(release) | release.yml: `release: published` (publish from the web UI), reuse an existing release. | **Already in v2-native**, gated to `v1.*` (lane N10: a 2.x tag never starts the Electron build). | v2-native's release.yml (RELPREP's tests expect it). |
| `915f496c` 1.1.2 | `touch-curve.js`: **Range** `DYN_RANGE.max` 3 → 6, `DYN_UP_MAX`, downward-only widening past 3× for the multi-layer span; **fitTouch** top = max(hard median, 90th percentile). Notes 1.1.2, site, package.json 1.1.2, tests. | Range: **already in v2-native**, the same rule and constants copied operation for operation (TOUCH `59de1937`, D43/D44; native `sampler.cpp` mirrors it). fitTouch: **superseded by D47** (Fit to my touch dropped; `fitTouch` stays exported with no caller, the 1.1.0 median rule). | v2-native's touch-curve.js and touch-curve tests. package.json / lock → 1.1.2. Notes taken. |
| `a264575f` v112-skeptic | Settings › Your keyboards fit-result wording ("your hardest (N) reach full volume"); settings suite. | Superseded by D47 (no fit UI in 2.0; TOUCH's 5-step Calibrate… assistant instead). | v2-native's settings-keyboards.js and settings suite. |
| `5473b04e` v112-skeptic (= tag v1.1.2) | dynamic-range tests: bit-exact vs a frozen 1.1.1 formula for ranges ≤ 3, nothing louder past 3×; fitTouch percentile edge tests; JSDoc `1..3` → `1..6` in `app/js/engine/audio.js` and store.js; notes. | Guards: not in v2-native, and they hold for 2.0's (identical) `velocityDb`. Percentile tests: superseded (D47). Engine comment: **not taken** (app/js/engine stays byte-identical; see "For Ryan"). store comment: v2-native has its own. | **Brought in:** the two guards in `test/phase1/shell/dynamic-range.test.mjs`. |
| `853f378d` site | 1.1.2 in the touch section and the Your keyboards card. | The 2.0 page describes the 5-step calibration, not Fit to my touch. "Range up to 6×: pianos 60 dB" is still true in 2.0 (Dynamics slider in dB). | v2-native's page + one sentence: "One **Dynamics** slider … up to 60 dB on pianos … (the same rule as 1.1.2's Range at 6×)." |

`app/js/engine` changed on main only by `5473b04e`'s one-line JSDoc (`@param {number} range 1..3` → `1..6`). v2-native
never changed `app/js/engine` since the merge base, so the merged tree keeps v2-native's file: `git diff origin/v2-native
-- app/js/engine` is empty.

## Conflicts (12 files) and resolution

| File | Resolution |
|---|---|
| `.github/workflows/release.yml` | v2-native (v1.* gate, release: published already in it). |
| `CONTRACT_CHANGES.md` | Both: v2-native's log, then main's three sections (1.1.1 D8, 1.1.1 D11, 1.1.2 touch), then "MAINMERGE". |
| `app/js/controller.js` | v2-native (`libraryJSON` without `device: true`: 2.0 writes no block). |
| `app/js/shared/touch-curve.js` | v2-native (Range rule identical; fitTouch per D47; keeps `dynamicsDb` / `rangeOfDynamicsDb`). |
| `app/js/store.js` | v2-native. The textual merge would also have added main's `DEVICE_SETTINGS_KEY` / `INSTALL_ID_KEY` a second time (duplicate `export const`, a syntax error), the `.1x` redirect and the writer API: all dropped. |
| `app/js/views/settings-keyboards.js` | v2-native (no Fit to my touch, D47). |
| `app/js/views/settings.js` | v2-native (no export toggle, no newer-library note; D11 offer on import is 2.0's). |
| `docs/site/index.html` | v2-native + the Dynamics sentence above. |
| `package-lock.json` | Regenerated (`npm install --package-lock-only`); only the version changes (1.1.0 → 1.1.2). |
| `test/phase1/shell/dynamic-range.test.mjs` | v2-native + main's two 1.1.2 guards. |
| `test/phase1/shell/{fixes,store}.test.mjs` | v2-native (2.0's D8 kept copy, not 1.x's `.1x` library). |
| `test/phase2/settings/run.mjs` | v2-native. |

Auto-merged, then reset to v2-native: `app/js/main.js` (the 1.x newer-library banner), `app/js/engine/audio.js`,
`test/unit/shared/touch-curve.test.mjs` (fitTouch percentile tests), `test/phase1/shell/browser.pw.mjs` (1.1.1's
banner / export-toggle browser tests). Auto-merged and kept: `package.json` 1.1.2, `docs/release-notes-1.1.{1,2}.md`.

## Not sure it is superseded? (kept v2-native, listed)

- **`fitTouch` 90th percentile.** No 2.0 code calls `fitTouch` (D47: "stays exported, the UI no longer uses it"), so
  either rule is unobservable. Kept v2-native's (median) to keep the diff to intended changes; a 1.1.2 *curve* is kept
  as saved (its `top`), so nothing a user made changes. Taking 1.1.2's rule would be a 2-line change if wanted.
- **`rig.v1.1x`.** A user who ran 2.0 Chrome and then 1.1.1+ Chrome on the same origin (:8437) has 1.x edits in
  `rig.v1.1x`; 2.0 doesn't look there (it never did; this predates the merge). The 2.0 Mac app is a different origin.
  Worth one line in the release notes, or a "Restore previous library…" row for it in 2.0.x.
  - **Correction (mainmerge-skeptic):** 2.0 does read it. `store.keptLibraries()` lists `rig.v1.1x` (kind
    `separate`, label "the separate library of Worship Rig 1.1.1") and `restoreKept()` takes it, under Settings ›
    Restore previous library… (D8, lane E5; `kept.test.mjs`, `downgrade.test.mjs`). Now also tested with tag
    v1.1.2's own store (`v112.test.mjs`), and the 2.0 notes say so. See `mainmerge-skeptic.md` F2.

## The 1.x release workflow for a possible 1.1.x

GitHub runs a tag push's and a `release: published` event's workflow from the tagged commit. A 1.1.3 belongs on a
branch from tag `v1.1.2` (1.x code), where release.yml is main's 1.1.2 file (`v*`), which builds and publishes as
1.1.2 did. After D1, main's own release.yml is v2-native's (`v1.*` gate): a `v1.1.3` tag on a v2-native commit would
build the 2.0-era Electron app, and its "tag matches package.json" check would refuse it unless package.json said
1.1.3. So: 1.1.x = branch from v1.1.2, bump package.json there, tag. Nothing in this merge changes that.

## Gates (tree `6ae46c64`, RESUMABLE "Gate scope"; `tools/cloud/gates.mjs`, one at a time)

| Suite | Result |
|---|---|
| shell-unit | PASS, 498 pass |
| unit (incl. `test/unit/release`) | PASS, 1148 pass, 0 fail, 41 skip |
| settings | PASS, 134/134 (app, fixture, mac, bridge, v6) |
| migration-1x | 121 pass, **1 fail**: `d8-skeptic` "D9: past the cap…" (2 size toasts, expects 3 at 2 432 477 chars). It fails the same way on origin/v2-native `155cec69` in a clean worktree, so it predates this merge. Browser part PASS. `v112.test.mjs` 6/6. |
| ui-v6 | PASS, 98/98 |
| ui-v6-edit (`UI6_PURITY_BASE=origin/v2-native`) | PASS, 51/51 |
| edit-v2 | PASS, 120 pass |
| chart | PASS, 47/47 |
| native-midi | PASS, 9 pass |
| build-lint `--no-boot` | PASS, 46/46, 2 skipped (no .app on Linux; --no-boot) |
| fixtures | `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` empty (the new `test/fixtures/library-1x/v1.1.2/` is committed; no existing fixture changed) |

No `native/core`, `params.js` or `app/js/engine` change, so no native build / ctest was needed.
