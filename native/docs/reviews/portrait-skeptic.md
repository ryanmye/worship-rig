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

## Round 2 (2025f830..d323252f)

Commits a4b7e230 (round 1, verbatim: matches my local copy byte for byte), ef29e279 (F1, F3, F4), d323252f (F2,
F5, F6). Reviewed read-only at d323252f. Scratch: `tier2/rigbuild/portrait-review/r2/`.

### Verdict: MERGE AFTER FIXES

F1, F2 and F3 hold, and the F4 test catches drift. One new player-facing loss: in short portrait the 180 px band
leaves the Setlist's song list 0 px tall (R2-1). It is a small CSS fix plus one assertion. The rest is low.

### What was run

| Check | Result |
| --- | --- |
| ui-v6-ipad | 36/37, 1 WebKit skip. Only the old Settings test fails (privacy link, IPADFIX); 6 PORTRAIT pass. |
| ui-v6 | 98/99. Only U7c fails (the known flake). The U3 drag test (pills) passes. |
| test/unit/v6/portrait-mq.test.mjs | 3/3 |
| Mutation: states.css copy back to `(max-width: 1100px)` alone | Killed by the unit test (names the file). |
| Mutation: catpanel.js spells its own query (members swapped) | Killed by the unit test. |
| Mutation: the 180 px short-portrait cap removed | Killed: 810×1080 track 70, 768×1024 track 14. |

Probe (Chromium, touch; the smallest `.fader-track`, Drone open / Learn / Arrange):

| Viewport | Drone | Learn | Arrange | With the Start card (first run), Drone |
| --- | --- | --- | --- | --- |
| 768×1024 | 124 | 120 | 170 | **90** |
| 1024×768 (turned) | 170 | 106 | 156 | **91** |
| 810×1080 | 180 | 176 | 226 | 146 |
| 1080×810 | 212 | 148 | 198 | |
| 744×1133 | 233 | 229 | 279 | 199 |
| 1133×744 | 196 | 136 | 186 | |
| 820×1180 | 160 | 156 | 104 | 126 |
| 1024×1366 | 346 | 342 | 290 | |
| 1366×1024 | 420 | 356 | 304 | |
| 1032×1376 | 356 | 352 | 300 | |
| Mac, mouse: 1060×1080 / 1024×1100 / 1100×1300 / 1024×700 | 482 / 200 / 702 / 156 | | | |

F1 holds at every size, both ways, in Learn and Arrange (lowest 104 px, 820×1180 Arrange). F3 holds: 1060×1080 and
1100×1300 with a mouse keep the column. Both sizes the coordinator asked about pass: 1024×1366 Arrange is 290,
1024×768 turned is 106–170.

### Findings

1. **R2-1 MEDIUM: in short portrait the Setlist band shows no songs.** At 744×1133, 768×1024 and 810×1080, with
   Setlist open, the band body is 101 px tall. "My Set" and "+ Add song" take the top of it, Prev and Up next the
   bottom, and `.v6-slist` gets 0 px (19 rows, `clientHeight` 0, so it cannot be scrolled). The body itself scrolls
   only 11 px (112 in 101), and that clips Up next. Shot: `r2/probe/ipad-768x1024-setlist.png`.
   - The player can still go to the next song (Up next), but cannot pick a song out of order from the band, on
     the iPads where round 1's three-across rows were meant to help.
   - The tests miss it. `layoutReport` skips controls outside a scroller's view, and the "≥ 3 across" check reads
     `offsetTop`, which a 0 px list still has.
   - Fix: in the short-portrait block, hide the "My Set" header row (the tab already names it, and + Add song can
     go beside Prev / Up next), or give `.v6-side .v6-slist` a `min-height` of one 44 px row and let Prev / Up next
     share it.
   - Assert, in short portrait with Setlist open: the list's `clientHeight` is at least 44 px and Up next sits
     inside the band. Raising the cap for Setlist alone would not work, since 240 px leaves 64 px of fader at 768.
2. **R2-2 LOW: the Start here card still takes the faders under 96 px.** The card is first run only. At 768×1024
   upright the track is 90 px; at 1024×768 turned it is 91. Outside Arrange, no rule in this lane applies at
   1024×768, so the landscape case is older (not measured on the base). The faders test boots with the card
   dismissed. Fix: run that test once fresh at 768×1024 and 1024×768, and fold the card to one line in short
   portrait, or accept and log it (it closes with ×).
3. **R2-3 LOW: the scroll cue toward + Add is gone when only the tile is past the edge.**
   - In `strips-row.js`, `over` now drives the stripsarea's `overflow` class as well as the pills. So at 744 and
     768 upright (the row scrolls 54 / 30 px), and on a Mac whose sidebar leaves room for the strips but not the
     tile, the soft right edge is gone too. The + Add tile sits half cut at the edge with no hint.
   - Strips past the edge behave as before (ui-v6 U3 drag test).
   - Fix: keep the `overflow` class on `row.scrollWidth > row.clientWidth + 4` and gate only `pillsEl.hidden` on
     the last strip.
4. **R2-4 LOW: the short-portrait band hides parts of Drone and Arrange.**
   - Drone at 180 px shows ON, Major / Minor, keys C–G and Synth / My Pads. Keys Ab–B, Level / Bright / Move and
     the toggles are below the fold of a 101 px scroller (264 px of content). They can be reached, but scrolling a
     small box mid-song is fiddly. Suggest six key columns there (two 44 px rows), so all 12 keys show.
   - Arrange at 120 px leaves the band's module list a 41 px body showing only the hint line. Reordering the
     modules works by dragging the tabs. The ↑ ↓ and show / hide list cannot be seen upright on these iPads.
   - Hiding the strips' Space / Echo / Octave / Sustain grid while arranging is fine for a player: arranging moves
     instruments, the grid is back on Done, and short landscape windows already do the same (U9 item 39).
5. **R2-5 LOW: docs.**
   - U9 item 51 reads "**Answered (Ryan, 2026-12-06): portrait yes, full screen kept**". The owner chose portrait.
     "Full screen kept" was this review's F2 recommendation, so mark it as that, pending the owner's OK.
   - CONTRACT_CHANGES gives 820×1180 as "170"; I measure 160 with Drone open (156 Learn and 104 Arrange match).
   - `SHORT_PORTRAIT_MAX_H` (1160) is exported but nothing imports it, and the unit test does not tie it to the
     CSS's 1160. Drop it, or have the unit test check the nested `@media (max-height: …)` against it.
   - BACKLOG, MAC_CHECK item 42 (with its renumber note), step 5, the release-notes line and project.yml now agree
     with F2. The edited lines are all 120 characters or fewer.
6. **INFO: the F4 test.** It catches a CSS copy that drifts (any `@media` naming `orientation: portrait` must list
   exactly PORTRAIT_MQ's two members) and a v6 module that spells its own query. It would not catch portrait
   written another way, such as an aspect-ratio query or `innerHeight > innerWidth` in JS; none exists today.
7. **INFO: the Mac and landscape are otherwise unchanged.** The 800 px REC rule cannot reach the Mac, whose
   minimum width is 1024. The 810 px Arrange rule reaches Mac windows 791–810 tall, and hides the chip grid there
   only while arranging. ui-v6 is 98/99, with only the known U7c flake.

### Not verified (round 2)

- Still nothing on a real iPad, in the simulator or in the WKWebView Mac app.
- 6 of the author's 8 new mutations (M10–M17) were not re-run.
- Whether the Start card at 1024×768 is older than this lane.
- ui-v6-edit, ui-v6-bank and ui-v6-themes were not re-run in round 2.

## Round 3 (70e9ee19..13212b66, rebased onto IPADFIX 6557048f)

Fix commits 9d7116d9 (R2-1 to R2-4) and 13212b66 (R2-5). Reviewed read-only at 13212b66.
Scratch: `tier2/rigbuild/portrait-review/r3/`.

### Verdict: MERGE

R2-1 to R2-5 are fixed, and each fix has a test that fails without it. The "one across" setlist and the four
"known, not fixed" items are fine for 2.0. The IPADFIX interplay holds. Three small cleanups (R3-1 to R3-3) can go
in with the merge; none blocks it.

### What was run

| Check | Result |
| --- | --- |
| ui-v6-ipad | 38/38, 1 WebKit skip (the privacy link passes now: IPADFIX) |
| ui-v6-themes | 30/30 themes clean (text 0, rings 0, edges 0, errors 0) |
| test/unit/v6/portrait-mq.test.mjs | 4/4 |
| Mutation: R2-1's setlist row rules removed | Killed: tiny-scroller check, "v6-slist … shows 694×0". |
| Mutation: R2-3, soft edge on the last strip only | Killed: "744×1133: row scrolls 54 px, soft edge false". |
| PORTRAIT sweeps with the privacy-link exemption removed | The Settings sweep passes at all 14 sizes (see R3-1). |

Probe (Chromium, touch; the smallest fader track, Drone open / Learn / Arrange; the Start card column is first run):

| Viewport | Drone | Learn | Arrange | Start card up |
| --- | --- | --- | --- | --- |
| 768×1024 / 1024×768 | 116 / 170 | 108 / 106 | 158 / 156 | 108 / 106 |
| 810×1080 / 1080×810 | 180 / 212 | 172 / 148 | 222 / 198 | 172 / 148 |
| 744×1133 / 1133×744 | 225 / 196 | 217 / 136 | 267 / 186 | 217 / 136 |
| 820×1180 | 160 | 156 | 104 | 126 |
| 1024×1366 | 346 | 342 | 290 | |

Every case is now 96 px or more; the lowest is 104 (820×1180 Arrange). Restoring the soft edge (R2-3) costs the
short sizes 8 px (768: 124 → 116; 744: 233 → 225), as CONTRACT_CHANGES says.

### Round-2 findings, checked

- **R2-1 fixed.** At 768×1024 (`r3/probe/ipad-768x1024-setlist.png`) the band shows two songs, one across, and
  the list scrolls. Prev, Up next and + Add song are whole beside it, and under Learn, Arrange or the Start card the
  list shows one song in 45 px. The new `layoutReport` rule fails any scroller that shows less than one 44 px row.
  It runs in every layout check, old tests included, so it is stricter, and it catches the 0 px list.
- **R2-2 fixed.** With the card up, the track is 108 at 768×1024 and 106 at 1024×768, and the faders test now runs
  once with the card up at every size, both ways. The fold applies only within the short-portrait block and with
  `(max-height: 810px) and (pointer: coarse)`, so the Mac's short windows keep three lines.
- **R2-3 fixed.** The soft edge follows the row's scroll width again; only the pills look at the last strip.
- **R2-4 fixed.** Six key columns: at 768×1024 all 12 keys show in the 180 px band. Under Learn, Arrange or the
  Start card (a 45 px body) only the first row (C–F) shows, and the rest scrolls. That is acceptable: Learn and
  Arrange are not playing, and the card is first run only.
- **R2-5 fixed.** Item 51 credits the owner with portrait only. Full screen is marked as the coordinator's call,
  pending the owner's OK. The unit test now holds every nested max-height query to `SHORT_PORTRAIT_MAX_H`. The
  820×1180 numbers are explained (160 with Setlist, 170 with Drone).

### "One across" and the known items: acceptable for merge

- **One across:** in a band 101 px tall, two full rows beside 44 px buttons beat three across with no room for the
  buttons. Up next and Prev, what a player uses mid-set, are always in view.
- **Drone sliders and toggles under the fold:** acceptable. The keys, ON and Major / Minor are in view, and Level
  is one short scroll down.
- **Arrange's module list shows only its hint:** acceptable. Dragging the tabs still reorders the modules, and
  show / hide works turned.
- **The one-line Start card cut mid-tip:** acceptable for a first-run card. "Plug a USB keybo…" is cut hard with
  no fade, though. A right-edge fade mask on `.sc-list` would show that it scrolls (optional).
- **6–9 of 12 Drone keys in the turned landscape column:** older than this lane, as stated.

### Findings

1. **R3-1 LOW: the privacy-link exemption is stale.** `SWEEP_EXEMPT` (ui-v6-ipad run.mjs:450–452) still exempts
   `about-privacy` in the PORTRAIT sweeps, and CONTRACT_CHANGES still says "lane IPADFIX fixes its target". With
   IPADFIX in, the Settings sweep passes at all 14 sizes without it. Fix: `SWEEP_EXEMPT = EXEMPT` (or use EXEMPT
   directly) and drop the sentence.
2. **R3-2 LOW: CONTRACT_CHANGES cites a pre-rebase commit.** The round-2 test-history line says "on 1518a1d9".
   That commit is not an ancestor of 13212b66; its rebased form is f67ac76c.
3. **R3-3 LOW: the Start card's fold rule is written twice.** The same two declarations are in the short-portrait
   block and in `(max-height: 810px) and (pointer: coarse)`. One rule with both queries
   (`@media (max-height: 810px) and (pointer: coarse), <the PORTRAIT_MQ list> and (max-height: 1160px)`) would
   trip the unit test's member rule. Leaving both copies, side by side with a comment, is fine.
4. **INFO: the IPADFIX interplay holds.** IPADFIX's `.st-privacy-link` padding sits in the touch block of
   styles-v6-ipad.css, apart from the PORTRAIT rules, and its F1 test sits beside the PORTRAIT tests. ui-v6-ipad is
   38/38 and ui-v6-themes 30/30. `git diff e9847dce 13212b66` adds exactly IPADFIX's 8 files.
5. **INFO:** every added line is 120 characters or fewer. The ui-v6-themes run wrote screenshots into the
   worktree's ignored `test/phase2/ui-v6-themes/screenshots/`; I moved them to `r3/themes-shots/`.

### Not verified (round 3)

- Still nothing on a real iPad, in the simulator, or in the WKWebView Mac app.
- 5 of the author's 7 mutations M20–M26 were not re-run.
- ui-v6, ui-v6-edit and ui-v6-bank were not re-run after the rebase. Only Perform CSS and test files changed in
  round 3, and the coordinator ran ui-v6-ipad.
