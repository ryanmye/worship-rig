# Releasing 2.0: the steps, in order (RELPREP, 2026-12-02)

Ryan's list for the day 2.0 ships, from "every lane is merged" to "the site serves it". Each step points to the doc
that has the detail; this file only fixes the order and the decisions. **Tier 1** = Ryan only (or his explicit "go"
for that one push): the cloud never merges to `main`, tags, dispatches a publish or releases. Everything else the
cloud prepares on `v2-native`.

Before you start: `native/docs/MAC_CHECK.md` "2.0 release checklist" is the full checklist (steps 0–8);
`native/docs/RELEASE-LEGAL.md` is the privacy and licence list; `docs/release-notes-2.0.md` is the text that becomes
the GitHub release.

## A. Decisions (made: Ryan, 2026-12-02, DECISIONS D57)

1. **"latest": ticked for 2.0.0** (U9-review-list item 3; MAC_CHECK step 3, `release-native.yml` header; D57 R5).
   2.0.0 becomes GitHub's latest release. Every 1.1 install, Intel ones included, is told 2.0 is out (an Intel Mac
   finds no file for it and gets the release page, which says to stay on 1.1.2), and the site's Download buttons
   (`releases/latest/download/Worship-Rig-arm64.dmg`) serve it.
   - Every later 2.x release is ticked too, or "latest" (and so the site's buttons) stays on the older one.
   - A **1.1.x** published after 2.0 becomes "latest" itself (`release.yml`'s tag push and GitHub's web form both mark
     a new release latest by default), so 1.1 installs, the site's buttons and anything reading `releases/latest`
     would go back to 1.x. Untick "Set as the latest release" in the web form, or afterwards mark the 2.x release
     latest again (`gh release edit v2.0.x --latest`). Not automated (D57 R4: as is).
2. **The new layout as default, or not yet** (MAC_CHECK step 6). Default: not yet (it stays a preview in 2.0).
   **Superseded by D64** (Ryan, 2026-12-06): the new layout is the only layout from 2.0, with no Settings switch.
3. **The licence calls** (D57): `js_tanh.cpp` stays under the Sun (fdlibm) notice only (R1); `NOTICE.webaudio`
   credits only files whose code was copied or ported line for line (R2, done by relprep-skeptic); the two-file
   version bump stays (R3).
4. **The Electron app is retired** (D59, U9 #4; Ryan: "electron app is retired when 2.0 releases"). 2.0 ships only the
   native app; there is no 2.0 Electron build. `release.yml` never builds on `v2.*` tags and only publishes from
   `v1.*` tags, so nothing has to change there. The latest 1.x is 1.1.2 (GPL, `v1.*` tags); a later 1.1.x is still
   possible (A.1). The README, the release notes, the migration notes and the site say so (lane ELECDOCS,
   2026-12-06).
   - What a 1.1 install sees once 2.0 is latest (read from the `v1.1.2` code, not run): Settings › About says
     "Version 2.0.0 is available" and offers **Download**. On Apple Silicon that opens `Worship-Rig-arm64.dmg`, the
     2.0 app, whatever the macOS version: on macOS older than 14.5 that app won't open (the release notes say to keep
     1.1). On Intel it opens the 2.0 release page (no x64 file). Nothing pops up outside Settings › About.
   - 1.1's hint after Download says to drag Worship Rig over the old one, "Your songs stay". In 2.0 the songs come
     over through the first-launch import from 1.x's backups, which 1.x writes on every window close.
   - Turning **Updates** off in 1.1 stops the checks but keeps the last "is available" line in Settings › About.

## B. Checks on the Mac (tier 1: Ryan's hands)

1. **Release commit gates** (MAC_CHECK step 1): CI `native-core` green on the commit; `node tools/cloud/gates.mjs`
   on the cloud box; `tools/mac/check.sh` all stages on Ryan's Mac ("Mac check #5" under Results).
2. **A release-native dry run is green** (MAC_CHECK step 3, "What to check on the run"). Note: the last two runs on
   `v2-native` were red for reasons since fixed (c1fc4deb: the remote-v2-d52 self-test; 288697d8: the N6b
   stat/statfs build error, fixed forward in e863ce29), and none has run since. The RELPREP push touches
   `release-native.yml`, so it starts one by itself.
3. **The Release app on another account** (MAC_CHECK step 2): first open with Open Anyway.
4. **Hands-on, about 40 minutes for items 1–30, about 45 more for 31–39 and about 30 for 40–41, plus the hardware
   items** (MAC_CHECK step 4, items 1–41; 39 is DRONESPEED's): at least 1 (MIDI), 2–3 (your library and 1.1.x device
   settings), 4 (cue / Go), 5 (export / import), 6 (recording), 19 (menus, keep-awake) and 26 (privacy) before
   tagging. The hardware ones (17 / 23 touch on the FP-10, 20 two keyboards, 21 outputs, 19a / 19b full remote, 22
   menu bar, 24 shortcuts, 27 My Pads, 28 importer, 30 drawbars) can follow in 2.0.x if you're short of time: the
   release notes mark each as not yet tried.
   - **Done so far** (WALKTHROUGH, 2026-12-04, build 3a5afda4; issue #1 comment 7421779837): items 1–4 and the first
     half of 5 passed (the footswitch in item 4 was not tried: no footswitch). Next: the rest of 5, then 6 onwards.
   - **Items added since this list was written** (lanes merged after RELPREP): 20a mono bass under a busy pad
     (MONO), 31 phone meters with the Mac window hidden (METER), 32 Delete sounds (DELSOUNDS), 33 Tapping a song
     (TAPGO), 34 a large My Samples library and a patch pack, 35 plugins with the developer switch (optional), 36 the
     status lamps drawn whole (LAMPS), 37 hearing a sound before you pick it (PREVIEW), 38 a pad instrument as the
     drone (DRONEPAD, D62), 39 the pad drone's Speed (DRONESPEED, D63), 40 plugin #1, the three-crash stop and safe
     start (optional), 41 favorite sounds (MENU900). The release notes mark 32, 33, 37, 38, 39 (the Speed) and the
     favorites (41) as not yet tried.
   - **The plugin rows D58 promised** ("Its RELEASE-CHECKLIST-2.0 rows are added with the design"; the design,
     PLUGINS-PROPOSAL §5 "RELEASE-CHECKLIST-2.0 rows (cut C)", was approved in D60):
     - Mac (MAC_CHECK items 35 and 40): with the switch off there is no plugin UI and nothing loads. With it on,
       plugin #1 (the private conversion plugin) installs from a folder, imports one real library, and its
       instruments play. Remove keeps the imported content. A plugin that keeps crashing stops after three crashes
       (3 in 10 minutes) and the audio carries on. Holding ⌥ at launch starts no plugins.
     - Release commit: the reviews have passed: the PL1–PL4 and PL7 skeptic reviews (PL7's:
       `native/docs/reviews/pl7-skeptic.md`, round 2 "OK to merge"), the PL2 mid-way review (the plugin proposal's
       wording; no separate file in `native/docs/reviews/`, see `pl2-skeptic.md`), and the PL3 and PL7 mid-way security
       reviews (`native/docs/reviews/pl3-security-midway.md`, "CONTINUE AFTER FIXES", fixed in a267b19b;
       `native/docs/reviews/pl7-security-midway.md`, "stop here until S1–S3 are fixed", fixed in a834cc93; neither file
       records a second look at its fixes; the skeptic reviews after them re-checked them: `pl3-skeptic.md`,
       `pl7-skeptic.md`). The plugins repo is tagged `api-1.0` (making it public is tier 1). LICENSES.md has no new
       rows.
     - Privacy: the proposal's "plugins make no network requests in 2.0" is no longer true. PL7 is in 2.0 behind the
       developer switch: with the switch on, an approved plugin may connect to the hosts and ports its manifest
       lists, with `scope` `lan` or `internet` (RigPluginManifest.swift, RigPluginNetPolicy.swift), and the
       install sheet shows each one ("Connect to …, on the internet") before the user approves. Both texts now say
       so (ELECDOCS, 2026-12-06): the privacy policy (`docs/site/privacy.html` "Plugins (hidden developer switch)",
       effective 2026-12-06; RELEASE-LEGAL.md §1 and §3 "Plugins") and the release notes' Privacy paragraph. Still
       to do: the live page changes only when `main` moves (RELEASE-LEGAL.md §1, first box).
     - MAC_CHECK item 35 covers the switch on and off, Pause all, the connection line and MIDI Learn on a plugin's
       export. Item 40 adds what the proposal asked for and 35 lacked: plugin #1's install and import, the
       three-crash stop and the ⌥ safe start.
   - **Which of the added items and which plugin rows must pass before the tag is Ryan's call**, not this checklist's.
     The Mac mini's audit asked him (issue #1 comment 7458509283); until he answers, none of them is marked as
     blocking here.
5. **iPad** (MAC_CHECK step 5), if 2.0 claims the iPad on day one. Otherwise leave the "(Not yet installed on a real
   iPad)" mark in the notes.

- **Skipped for 2.0.0** (Ryan, 2026-12-17): the hands-on checks (B3–B5, the rest of MAC_CHECK steps 4 and 5) are not
  done before the tag: "i will just check for bugs once released and we can slowly put out bugfixes". The release
  notes keep a "(not yet tried …)" mark on everything nobody tried. The iPad app was installed and opened on a real
  iPad (iPadOS 18.7.3), screens in both orientations and sound, so the notes claim the iPad with that mark narrowed.

## C. Prepare the release commit (cloud, on `v2-native`; Ryan says "go")

1. **Versions** (MAC_CHECK step 7): `native/VERSION` and `native/apple/project.yml` `MARKETING_VERSION` are both
   2.0.0 already (a later bump edits both; CMake, release-native.yml and package-release.sh refuse a mismatch);
   `CURRENT_PROJECT_VERSION` = the build number (1).
2. **Release notes final** (MAC_CHECK step 7): `docs/release-notes-2.0.md` without the banner and "Editor's notes",
   every "(not yet tried …)" mark that step B4 / B5 cleared removed, the sizes from the dry run's summary in "Which
   file?". The publish job refuses the file while it is still a draft (`tools/release/release-notes.mjs
   --require-final`); the dry run's summary says whether it would accept it.
3. **Site** (MAC_CHECK step 7): the sizes in `docs/site/index.html` (the HTML comment in `#download`), the What's new
   cards against the final scope. The two Download links stay on `releases/latest/download/…` (A1).
4. **Legal** (RELEASE-LEGAL.md §1): every box.
5. **Merge `main` into `v2-native`** (a cloud lane with its own skeptic review, like any other): main's 1.1.1 / 1.1.2
   commits (release.yml's `release: published` path, the 1.1.2 touch code, the site's 1.1.x lines, the 1.1.x notes)
   conflict with v2-native in about a dozen files, app code included (`controller.js`, `store.js`,
   `touch-curve.js`, `settings*.js`; relprep-skeptic, `git merge-tree`). Resolved and gated here, `main` is then an
   ancestor of `v2-native`, so D1 is a fast-forward to a commit that passed the gates, instead of a hand merge on
   `main` that nothing has tested. Keep v2-native's `release.yml` (main's `release: published` path is already in it,
   gated to `v1.*`) and its TOUCH (D43) code (it already has 1.1.2's rule).
   - **Done** (lane MAINMERGE, 2026-12-02): main `853f378d` (v1.1.2) merged with a real merge commit; inventory,
     conflicts and gates in `native/docs/reviews/mainmerge-inventory.md`. Redo it if `main` moves before D1.

**Done by lane RELFINAL (2026-12-17):** C1 (2.0.0 / build 1, unchanged), C2 (the notes are final:
`release-notes.mjs --tag v2.0.0 --require-final` exits 0), C4 (RELEASE-LEGAL.md §1: every box but the live policy
URL, which waits on `main`). C3 is left to the site lane that is redesigning `docs/site/` in parallel: its sizes
are the same dry-run numbers (dmg about 86 MB, zip about 77 MB, app about 89 MB). C5 was done by MAINMERGE.

## D. Publish (tier 1: Ryan only)

1. **Fast-forward `main` to the release commit** on `v2-native` (C5 made it possible):
   `git push origin <release commit>:main`. If GitHub refuses it as not a fast-forward, `main` has moved since C5:
   stop and have C5 redone rather than merging by hand (MAC_CHECK step 8 item 1). `release-native.yml` has to be on
   `main` before D3: GitHub's Run workflow button only offers workflows on the default branch. `pages.yml` deploys
   the 2.0 site on this push; until D3 has published, its Download buttons (`releases/latest/…`) still give 1.1.2's
   arm64 file, which runs on every Mac 2.0 does, under a page that describes 2.0. So do D2–D4 right after (two Mac
   builds, up to 75 minutes each).
2. **Tag** `v2.0.0` on that commit and push the tag (MAC_CHECK step 8 item 2). The push runs release-native's
   build and self-test only; it never publishes. Don't make the release in GitHub's web UI.
3. **Dispatch the publish** once that run is green (MAC_CHECK step 8 item 3): Actions › release-native › Run
   workflow › Use workflow from **tag `v2.0.0`**, tick **publish** and tick **latest** (A1, D57). Or
   `gh workflow run release-native.yml --ref v2.0.0 -f publish=true -f latest=true`. `latest` on an `-rc` / `-beta`
   tag is refused (RELPREP).
4. **Check the release page** (MAC_CHECK step 8 item 4): the dmg, the zip, SHA256SUMS, the starter library, the notes,
   and the "Latest" badge on it; never "Pre-release" for `v2.0.0`.
5. **Download from the site** on a clean account and do the first open (step 8 item 5): it must be 2.0.0
   (Settings › About), not 1.1.2.
6. A Mac with 1.1.2 says 2.0.0 is available and Download opens the arm64 dmg (step 8 item 6).
7. **Afterwards** (step 8 item 7): tell the dashboard; revoke the away-week token if it is still live.

## E. Each later 2.x release

1. Bump `native/VERSION` and `MARKETING_VERSION` together; `docs/release-notes-<version>.md`.
2. Tag, dispatch with publish and latest (A1). The site's buttons follow "latest" by themselves. (Left unticked, a
   plain `vX.Y.Z` still reaches 2.x installs through their update check, but not 1.1 installs or the site; an `-rc`
   tag is a pre-release that no install is told about.)
