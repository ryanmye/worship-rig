# Releasing 2.0: the steps, in order (RELPREP, 2026-12-02)

Ryan's list for the day 2.0 ships, from "every lane is merged" to "the site serves it". Each step points to the doc
that has the detail; this file only fixes the order and the decisions. **Tier 1** = Ryan only (or his explicit "go"
for that one push): the cloud never merges to `main`, tags, dispatches a publish or releases. Everything else the
cloud prepares on `v2-native`.

Before you start: `native/docs/MAC_CHECK.md` "2.0 release checklist" is the full checklist (steps 0–8);
`native/docs/RELEASE-LEGAL.md` is the privacy and licence list; `docs/release-notes-2.0.md` is the text that becomes
the GitHub release.

## A. Decisions to make first (tier 1)

1. **"latest" or not** (U9-review-list item 3; MAC_CHECK step 3, `release-native.yml` header).
   - **Ticked:** 2.0 becomes GitHub's latest release. Every 1.1 install, Intel ones included, is told 2.0 is out
     (an Intel Mac finds no file for it and gets the release page). Every later 2.x release must be ticked too, or
     "latest" stays on the older one.
   - **Not ticked:** a full release that is not "latest". 2.x installs are told about later 2.x releases; 1.1
     installs keep hearing only about 1.1.x. The site still serves 2.0 (its links name `v2.0.0`, step D2).
   - Suggested (tier 1, so nothing happens until you say): **not ticked** for 2.0.0, so nobody on Intel is pointed
     at a build they can't run; tick it on a later 2.0.x once the app has had real use.
   - Once a 2.x release is "latest": a **1.1.x** published after it becomes "latest" itself (`release.yml`'s tag push
     and GitHub's web form both mark a new release latest by default), so 1.1 installs and anything reading
     `releases/latest` see 1.x again. Untick "Set as the latest release" in the web form,
     or afterwards mark the 2.x release latest again (`gh release edit v2.0.x --latest`). Not automated (question R4
     in CONTRACT_CHANGES "RELPREP").
2. **The new layout as default, or not yet** (MAC_CHECK step 6). Default: not yet (it stays a preview in 2.0).
3. **The licence judgement calls** in CONTRACT_CHANGES "RELPREP" (js_tanh, NOTICE.webaudio, the version bump).
   Defaults are written there; nothing blocks the release if you take them.

## B. Checks on the Mac (tier 1: Ryan's hands)

1. **Release commit gates** (MAC_CHECK step 1): CI `native-core` green on the commit; `node tools/cloud/gates.mjs`
   on the cloud box; `tools/mac/check.sh` all stages on Ryan's Mac ("Mac check #5" under Results).
2. **A release-native dry run is green** (MAC_CHECK step 3, "What to check on the run"). Note: the last two runs on
   `v2-native` were red for reasons since fixed (c1fc4deb: the remote-v2-d52 self-test; 288697d8: the N6b
   stat/statfs build error, fixed forward in e863ce29), and none has run since. The RELPREP push touches
   `release-native.yml`, so it starts one by itself.
3. **The Release app on another account** (MAC_CHECK step 2): first open with Open Anyway.
4. **Hands-on, about 40 minutes plus the hardware items** (MAC_CHECK step 4, items 1–30): at least 1 (MIDI), 2–3
   (your library and 1.1.x device settings), 4 (cue / Go), 5 (export / import), 6 (recording), 19 (menus,
   keep-awake) and 26 (privacy) before tagging. The hardware ones (17 / 23 touch on the FP-10, 20 two keyboards, 21
   outputs, 19a / 19b full remote, 22 menu bar, 24 shortcuts, 27 My Pads, 28 importer, 30 drawbars) can follow in
   2.0.x if you're short of time: the release notes mark each as not yet tried.
5. **iPad** (MAC_CHECK step 5), if 2.0 claims the iPad on day one. Otherwise leave the "(Not yet installed on a real
   iPad)" mark in the notes.

## C. Prepare the release commit (cloud, on `v2-native`; Ryan says "go")

1. **Versions** (MAC_CHECK step 7): `native/VERSION` and `native/apple/project.yml` `MARKETING_VERSION` are both
   2.0.0 already (a later bump edits both; CMake, release-native.yml and package-release.sh refuse a mismatch);
   `CURRENT_PROJECT_VERSION` = the build number (1).
2. **Release notes final** (MAC_CHECK step 7): `docs/release-notes-2.0.md` without the banner and "Editor's notes",
   every "(not yet tried …)" mark that step B4 / B5 cleared removed, the sizes from the dry run's summary in "Which
   file?". The publish job refuses the file while it is still a draft (`tools/release/release-notes.mjs
   --require-final`); the dry run's summary says whether it would accept it.
3. **Site** (MAC_CHECK step 7): the sizes in `docs/site/index.html` (the HTML comment in `#download`), the What's new
   cards against the final scope. The two Download links already name `v2.0.0`.
4. **Legal** (RELEASE-LEGAL.md §1): every box.

## D. Publish (tier 1: Ryan only)

1. **Merge `v2-native` into `main`** and push `main` (MAC_CHECK step 8 item 1: main's 1.1.1 / 1.1.2 commits, keep
   v2-native's `release.yml`). `pages.yml` then deploys the site: its Download links 404 until the v2.0.0 release
   exists, so do D2–D4 right after (or merge without `docs/site/` and bring it in after D4).
2. **Tag** `v2.0.0` on the merge commit and push the tag (MAC_CHECK step 8 item 2). The push runs release-native's
   build and self-test only; it never publishes. Don't make the release in GitHub's web UI.
3. **Dispatch the publish** once that run is green (MAC_CHECK step 8 item 3): Actions › release-native › Run
   workflow › Use workflow from **tag `v2.0.0`**, tick **publish**, and tick **latest** only if A1 says so. Or
   `gh workflow run release-native.yml --ref v2.0.0 -f publish=true` (add `-f latest=true` for latest).
   `latest` on an `-rc` / `-beta` tag is refused (RELPREP).
4. **Check the release page** (MAC_CHECK step 8 item 4): the dmg, the zip, SHA256SUMS, the starter library, the notes,
   and "Latest" on it or not as decided; never "Pre-release" for `v2.0.0`.
5. **Download from the site** on a clean account and do the first open (step 8 item 5).
6. **Only if latest:** a Mac with 1.1.2 says 2.0.0 is available and Download opens the arm64 dmg (step 8 item 6).
7. **Afterwards** (step 8 item 7): tell the dashboard; revoke the away-week token if it is still live.

## E. Each later 2.x release

1. Bump `native/VERSION` and `MARKETING_VERSION` together; `docs/release-notes-<version>.md`.
2. Change `v2.0.0` in the site's two Download links to the new tag (or switch them back to
   `releases/latest/download/…` once 2.x is reliably "latest").
3. Tag, dispatch with publish (and latest as in A1). An unticked plain `vX.Y.Z` reaches 2.x installs through their
   update check; an `-rc` tag is a pre-release that no install is told about.
