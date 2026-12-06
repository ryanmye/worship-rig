# Lane PORTRAIT: skeptic review (01cdb1d9..2025f830)

Commits 88f67704, a6d3a038, 2025f830 on `v2-native`, reviewed read-only in a detached worktree at 2025f830.
Scratch, logs, probe screenshots: `tier2/rigbuild/portrait-review/` (`ipad.log`, `ui-v6*.log`, `probe/`).

## Verdict: NO, as it stands (MERGE AFTER FIXES once F1 and F2 are done)

The CSS work is good and the 4 new tests are honest at the five sizes they cover. The trouble is that the
lane turns portrait on for every iPad, and the portrait layout gives the faders no room on several iPads that
the 17.5 floor supports. Those sizes are not in the new tests. Dropping `UIRequiresFullScreen` also opens
windows where the faders are 0 px. For a live rig, faders that vanish when the iPad is turned upright block
the merge. The fixes are small and concrete (below).

## What was run

| Suite (at 2025f830, Chromium) | Result |
| --- | --- |
| ui-v6 | 98/99. Only U7c song menu failed (timeout), the known flake that also fails on the base. |
| ui-v6-edit | 64/64 |
| ui-v6-bank | 24/24 |
| ui-v6-ipad | 34/35, 1 skip (no WebKit). Only the old Settings test failed: privacy link 84×15 (IPADFIX). |
| | The 4 PORTRAIT tests pass. |
| New PORTRAIT Perform + Edit tests on 01cdb1d9 | Both fail: "My Pads" / "Choose folder…" cut at 744×1133; |
| (git archive, the new run.mjs) | strip name row 139×40 at 1133×744. |
| Mutation: rig-row wrap reverted (styles-v6-edit.css) | Killed: rig tabs scroll 87 px at 820, tabs at 44 px. |
| Mutation: band @media back to 1024 (sidebar.css) | Killed: at 1032×1376 the sidebar is not full width / below. |

Probe (my own script, Chromium emulation, `hasTouch`; Mac rows without touch): the smallest strip
`.fader-track` height. The suite's own floor is 96 px ("faders keep ≥ 96 px of track").

| Viewport | Drone open | Learn | Arrange |
| --- | --- | --- | --- |
| 1032×1376, 1024×1366 | 356, 346 | 352, 342 | 300, 290 |
| 834×1194, 820×1180 | 174, 160 | 170, 156 | 118, 104 |
| 744×1133 (mini 6/7) | **69** | **65** | **13** |
| 810×1080 (10.2" iPad, 7th to 9th gen) | **60** | **56** | **4** |
| 768×1024 (9.7" iPad, mini 5) | **0** | **0** | **0** |
| 585×820, 678×1024, 507×694 (split / windowed) | **0** | | |
| 981×1024 (windowed) | **4** | | |
| 375×820 (narrow split) | **0**, and the page scrolls 166 px sideways, 363 px down | | |
| Mac 1060×1080, mouse: base / review | 482 / **60** | | |
| Mac 1024×1100, mouse: base / review | 126 / **80** | | |
| Mac 1024×700 (minimum), 1101×1300 | 156, 702: landscape, unchanged | | |

The 744 / 810 / 768 rows are the same on 01cdb1d9: the CSS was already like this. But before this lane, the
iPad app could not turn upright, so no player could reach these sizes. This lane makes them reachable.

## Findings

1. **HIGH: upright, the faders shrink or vanish on supported iPads.** Evidence: the table above, and
   `probe/ipad-768x1024-drone.png`, where the fader thumbs sit on top of the Space / Echo chips. The fixed
   chrome in portrait is about 1020 px tall: top bar, two-row song bar, snapshots, a 300 px band, the
   keyboard row and the button row. So the track is roughly the screen height minus 1020. The lane's IPADS
   list leaves out 810×1080 and 768×1024. The four new tests check strip width, not track height. The 96 px
   check runs only at 820×1180. At 744 px, the + Add tile overflows by 54 px, which turns on the
   "4 instruments · scroll ⟷" chip row and costs about 36 px more.
   Fix:
   - Add a short-portrait rule, e.g. `(orientation: portrait) and (max-width: 1100px) and (max-height: 1160px)`.
     There, the band opens folded to its rail by default, as `.v6-side.rail` already does, or is capped near
     180 px with its body scrolling. With Learn or Arrange on, the band folds.
   - At 744, keep the + Add tile from triggering the chip row.
   - Add `[810, 1080]` and `[768, 1024]` to IPADS, and assert `fit().track >= 96` at every size and both ways,
     with Drone open and in Learn and Arrange.
2. **HIGH (decision): dropping `UIRequiresFullScreen` opens windows with no faders.** Evidence: the
   split and windowed rows above. Every portrait-shaped window under about 1110 pt tall loses its faders, not
   only windows "under about 700 px wide" as MAC_CHECK item 42 says. At 375 wide the page scrolls both ways.
   On iPadOS 17/18 (the 17.5 floor), the system fixes the Split View and Slide Over sizes, and the app cannot
   set a minimum. The IPAD1 simulator log says the key "will soon be ignored". That means it is deprecated, not
   ignored yet. With all four orientations listed, the "support all orientations" half of that warning is met.
   The owner's words ("fix the portrait mode issues. use new ui") choose portrait. They do not choose Split View.
   The U9 item 51 answer records "(b)", which bundles both.
   **What I'd do for 2.0:**
   - Keep `UIRequiresFullScreen: true` with the four orientations.
   - Record item 51 as "portrait yes, full screen kept" and leave item 41 open.
   - Plan a narrow-window lane for when iPadOS starts ignoring the key. That lane needs a minimum window size
     on the iPad (e.g. `.frame(minWidth:minHeight:)` plus `.windowResizability(.contentMinSize)`, which is
     macOS-only in `WorshipRigApp.swift` today; not verified that iPadOS 26 honours it) and a layout for what
     is left.
   Shipping narrow windows unlaid is the worse option: one stray multitasking gesture during a service leaves
   the player with no faders.
3. **MEDIUM: the 1100 px widening changes some Mac windows.** The claim "the Mac is unchanged" holds only for
   windows wider than tall. A Mac window 1025–1100 wide and from its width up to about 1115 tall now gets the
   band. Its faders drop from 482 to 60 px at 1060×1080. At 1024×1100, the now two-row song bar costs another
   46 px (126 → 80). Such windows are possible on a 16" MacBook Pro (1117 pt high) or a tall external display;
   the window minimum is 1024×700 (`WorshipRigApp.swift`) and there is no maximum aspect.
   Fix: the short-portrait rule in F1 covers it. Otherwise, apply the 1025–1100 band only with
   `(pointer: coarse)`. Either way, add a mouse-only 1060×1080 case to the test.
4. **LOW: the portrait query has 14 copies that can drift.** PORTRAIT_MQ is in sidebar.js, plus copies in
   edit.js, instrument.js and catpanel.js (perform.js and chart.js import it). There are also 10 CSS `@media`
   copies. Today all 14 say 1100 px, but no test ties them together. Mutation 2 shows what a split between
   the CSS and the JS does: a half-portrait board (a 280 px sidebar starting above the strips).
   Fix: import the one constant in views/v6/edit/*.js, or move it to a small shared v6 module. Add a unit test
   that reads `app/styles-v6*.css` and asserts that every `(orientation: portrait)` media query equals
   PORTRAIT_MQ.
5. **LOW: docs.**
   - MAC_CHECK line 1434, the edited "`*-820x1180.png`" line, is 137 characters, over the 120 limit.
   - Item 42 understates the narrow-window case (see F2). It also does not ask for a 10.2" or 9.7" iPad.
   - On numbering: origin's d4d5c3b6 (IPAD1) adds no numbered item, so 42 is free on origin today, but another
     lane may also take 42. Renumber at merge.
   - The release-notes line ("the iPad app turns upright too") needs F1 first. If F2 lands as proposed, the
     line should say that Split View stays off.
   - CONTRACT_CHANGES "PORTRAIT" says "at 585 × 820 the band leaves the strips almost no height". The measured
     track there is 0 px.
6. **LOW: Mac side effects of two unconditional rules (intended, but say so in CONTRACT_CHANGES).**
   - On the Mac, `@container v6sb (min-width: 600px) and (max-width: 899px)` also applies to a sidebar dragged
     to 600–899 px. There, the drone keys go from 6 to 4 columns and from 52 to 44 px.
   - `.fader-value { width: auto }` narrows the landscape column's track from 57 to 54 px (this one is logged).
   - The Mac suites pass.
7. **INFO: the test harness was not weakened.**
   - The `layoutReport` change only adds a failure path: a control cut at the sides of a box that scrolls only
     vertically. Before, the loop skipped it as "in a scroller". The old checks run as before.
   - The privacy-link exemption (`SWEEP_EXEMPT`) is passed only by the 4 new sweeps. `EXEMPT` and the existing
     Settings test are unchanged, and that test still fails on the link, as IPADFIX expects.
8. **INFO: CSS scope and line length.**
   - Every new rule is under `.v6` / `.v6.v6-perform` / `.v6.v6-edit`, except the top-bar rules. Those use
     `body:has(.v6-perform)`, as the file's existing top-bar rules do, and the file is linked only with v6 on.
   - The `(max-width: 760px)` top-bar rule cannot reach the Mac, whose minimum width is 1024.
   - All added code lines are 120 characters or fewer (counted in characters, not bytes).

## Is the band below right for a player? (screenshots, Chromium)

At 820 px and wider, yes. The song bar, the strips with their faders, ON and Space / Echo, the band, the
keyboard, Fade out and PANIC are all in view without scrolling. The Setlist band shows six songs, "Up next"
and Prev (`shots-ipad/u8a-side-setlist-820.png`). Drone and Setlist share the band, so moving from the drone to
the next song takes one tab tap, the same as in landscape.

What a player loses upright:

- The faders at 744 px and below (F1).
- The Setlist button's "My Set · 1 of 19" line. It is hidden at ≤ 1100 px (styles-v6.css:348, which predates
  this lane), and the two-row song bar now has room for it.
- At 744 px, the first strip's name is cut with an ellipsis.

The 340 px cap itself is not the problem (the band is 300 / 240 px). The problem is the fixed 300 px on
screens under about 1160 px tall.

## Not verified

- Nothing on a real iPad or in the simulator. Rotation, sound across a turn, the iPadOS 26 launch log, and how
  `UIRequiresFullScreen` behaves on iPadOS 26 come from the lane's and IPAD1's reports, not from me.
- The Mac rows are Chromium with a mouse, not the WKWebView Mac app.
- The split / windowed sizes are emulated viewports, not real multitasking windows. iPadOS 26 window minimums
  were not checked.
- 7 of the 9 mutations were not re-run. ui-v6-themes and the WebKit cases were not run.
