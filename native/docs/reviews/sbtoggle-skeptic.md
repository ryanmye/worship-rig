Reviewed on the Mac mini, 2026-12-14, verbatim below. R1-1 to R1-4 are answered in the commits after this file.

---

# SBTOGGLE skeptic review, round 1

**Verdict: MERGE with nits.**

With the four or five modules that ship, the toggle stayed in the same place in every case I tried. I checked 4,866 states:

- 8 themes;
- 8 viewports: 1180×820, 820×1180, 1280×800, 1024×700, 768×1024, 744×1133, 1133×744 and 1920×1080;
- every sidebar width from 200 px to the maximum, in 16 px steps;
- open and folded, with the spinner off and on.

In none of them did the toggle move more than 1 px, overlap anything, or fail to be the element on top at its own centre. The one real defect needs a sixth or seventh module, and no build ships one today (R1-1). The rest are nits.

## Findings

**R1-1 (Low, latent): with 6 or 7 tabs and a mid-width sidebar, the toggle covers ⋯ or the last tab.**
- **Where:** `app/styles-v6-sidebar.css:70-75`, the `@container v6side (max-width: 359px)` rule for 5, 6 and 7 tabs.
- **Problem:** the 359 px threshold was worked out for five tabs. Above it, the header wraps by each item's max-content width. With 6 or 7 labelled tabs, tabs + ⋯ + `.v6-sb-xsp` no longer fit on row 1, so the placeholder drops to row 2, and sometimes ⋯ goes with it. The toggle is absolutely placed, so it stays at row 1's corner over whatever is there now.
- **Measured** (sanctuary; the same at every landscape viewport):
  - 6 tabs at a 392 px sidebar: the toggle sits exactly over ⋯ (44×44).
  - 7 tabs at 392 px: it covers the last tab (41×44).
  - 7 tabs at 408–440 px: it covers ⋯.
  - Clear from 408 px (6 tabs) and from 456 px (7 tabs).
  - The 6-tab case fails the same way in all seven other themes.
- **Failure scenario:** a sixth module is added. `modules.js` invites this ("To add one (Tone), append it here"), and the CSS already carries `data-tabs` 6/7 rules. A player widens the sidebar to about 400 px. ⋯ disappears under ⟩: Customize can't be reached by pointer, and a tap meant for ⋯ folds the sidebar. The old code moved ⟩ but never covered anything.
- **Fix:** either one works.
  - Separate container-query thresholds for 6 and 7 tabs, measured and not guessed (about < 386 and < 434 px of container width).
  - Or make the wrap independent of label width: tabs `flex: 1 1 0` with a `min-width` from the tab count, so the placeholder can never be the item that wraps.
- **Test:** add a check with fake modules (`sidebar.addModule({...})`) for 6 and 7 tabs across the width sweep.
- **Not caused by this lane:** with 7 tabs at 296–328 px, the seventh tab is cut off at the sidebar's right edge. That also happens on aa9f0fc3.

**R1-2 (Nit, a11y): the toggle changes its name and its state at once.** `app/js/views/v6/sidebar/sidebar.js:445-452`
- **Problem:** `renderToggle()` switches `aria-label` between "Collapse sidebar" and "Open sidebar" and also sets `aria-expanded`. A screen reader then says "Collapse sidebar, expanded" or "Open sidebar, collapsed". The usual disclosure-button pattern keeps the name fixed and lets `aria-expanded` carry the state.
- **Failure scenario:** a VoiceOver user hears the state announced twice, worded in opposite directions (the name says what will happen, the state says what is). UNVERIFIED on a real screen reader.
- **Fix:** keep a fixed `aria-label="Sidebar"` (the `title` can still change), or drop `aria-expanded`. Do not keep both changing. The `data-testid` flip can stay.

**R1-3 (Nit, a11y): in iPad portrait the keyboard order no longer follows the visual order.** `app/styles-v6-sidebar.css:312-315` (`.v6-sb-h { order: 1 }`) and `sidebar.js:444`
- **Problem:** in the open dock the tab bar is now drawn at the bottom, but in the DOM it is still header → toggle → body.
- **Measured with Tab:**
  - Open: ⋯ → toggle → the module's first control, back at the top of the dock.
  - Folded: the toggle, drawn rightmost, comes before the rail icons, which run left to right.
- **Failure scenario:** someone using a hardware keyboard with an iPad in portrait sees focus jump from the bottom bar back to the top of the dock (WCAG 2.4.3). Touch use is not affected.
- **Fix:** either accept it and note it under "Cost" in CONTRACT_CHANGES, or in portrait move the header after the body in the DOM (`applyLayout` already knows `portrait`).

**R1-4 (Nit, test): the new test doesn't confirm the spinner showed.** `test/phase2/ui-v6-ipad/run.mjs`, the "SBTOGGLE" block (about lines 1234–1310)
- **Problem:** half of the 88 boxes are measured "spinner on", but nothing asserts that `v6-sb-load` (open) or `v6-rail-load` (folded) was visible.
- **Today the measurements are real:** `renderLoad` runs synchronously on the `status` event. My probe confirmed the spinner was visible in every "spin on" state.
- **Failure scenario:** a later change to the status wiring, or a debounce on the spinner, would leave 44 of the 88 checks passing without testing anything.
- **Also:** the test stops at 328 px, so it never reaches the 392–440 px range in R1-1. The `waitForTimeout(60)` calls aren't needed but do no harm.
- **Fix:** assert the right spinner element is visible when `on`. Add one wide step (End on the grip) and, with R1-1, the 6/7-module case.

## Checked, no problem found

- **Mutation re-run:** with `sidebar.js` and `styles-v6-sidebar.css` back at aa9f0fc3 and the new test kept, 61 of 88 boxes moved. The first was "1180×820 5 modules 220 px wide folded spinner off: y 201 vs 305", as claimed. With the fix: 88/88. Both files restored; `git status` clean.
- **Stays put, 4–5 modules:**
  - all 8 themes (Classic, Sanctuary, Sanctuary Day, Daylight Stage, Daylight Day, Studio, Ember, Nave), whose different fonts change the tab widths;
  - every grip width from 200 px to the maximum in 16 px steps, including Chart's own 540 px width;
  - short-portrait iPads (768×1024 and 744×1133, where the dock is capped at 180 px) and 1133×744;
  - spinner on and off.
- **Overlaps:** in those states nothing overlaps the toggle: tabs, tablist, ⋯, load line, rail icons, rail spinner and module body. It is always the element on top at its own centre (`elementFromPoint`), and `aria-expanded` is always right.
- **Pointer drag on the grip**, wide and narrow while dragging: the toggle doesn't move.
- **Resize while folded:** 1180×820 → 1280×800 → 1000×700 → 820×1180 (rotated) → 1180×820 → 1440×900. At each size the folded and open boxes match: (1211,206), (933,182), (751,943), (1111,206), (1371,206).
- **Arrange mode:**
  - Started from folded, the sidebar opens and the toggle is hidden (`.v6-right.arranging .v6-sb-x { visibility: hidden }` in styles-v6-dialogs.css still matches the new button), so it also leaves the Tab order.
  - Afterwards the toggle comes back in the same place.
  - The placeholder keeps ⋯ where it was.
- **Bank-open, stacking and the popover:**
  - Bank-open hides the sidebar with `visibility: hidden`, which the toggle inherits.
  - The sidebar's size container creates a stacking context, so the toggle's `z-index: 3` stays local.
  - The ⋯ popover is attached to the host, not inside the sidebar.
- **Safe area:** the app sets no `viewport-fit=cover`. The portrait dock sits above the keyboard and the PANIC / Lock row, so its bottom tab bar is nowhere near the home indicator.
- **Space stays the sustain pedal after a pointer press** (blurAfterPointer):
  - mouse click at 1280×800, tap at 1180×820 and 820×1180, in both directions;
  - focus ends on `<body>` every time, and a following Space doesn't toggle the sidebar.
  - The blur runs in a microtask after the sidebar's own click handler, so the order is safe. This is now essential: the button no longer hides itself, so blurAfterPointer is the only thing stopping Space from re-toggling it. The F1 test's `notEqual(act(), 'v6-sb-open')` now really tests this, rather than passing because the button disappeared.
- **Focus by keyboard:**
  - Folding with Enter keeps focus on the same button, now ⟨.
  - Opening with Enter moves focus to the open tab.
  - → on the grip at the minimum folds and focuses the toggle; `renderToggle` flips the testid before the focus call.
  - Landscape Tab order: ⋯ → toggle → module; folded: toggle → rail icons. Shift+Tab from the toggle leaves the sidebar.
- **Old testids:** every test that used `v6-sb-open` or `v6-sb-collapse` (ui-v6 sidebar/move, chart v6, ui-v6-ipad) still clicks or measures the one real button, so none passes vacuously. No test or CSS still uses `.v6-rb-open`. The ui-v6 "⋯ and ⟩ share a row" check (`g1.x === g1.c`) still compares real positions.
- **Pre-existing reds confirmed** on aa9f0fc3 (sidebar files reverted, then restored):
  - chart "U7b polish1 O2": fails 46/47 on both;
  - settings "TOUCH3 [v6]": fails 161/162 on both.
- **Long module names:** labels are fixed and tabs truncate with an ellipsis.
- **RTL:** the app sets no `dir=rtl`, so RTL is out of scope. UNVERIFIED how it would behave.
- **Screenshots:** before/after for iPad 1180×820 and 820×1180 match the description. Narrow landscape now has a mostly empty first row (load slot, ⋯, ⟩), which the author lists under Cost. In the portrait dock the module's scroll edge now sits right against the bottom tab bar; it was cut off the same way before.
- **Style rules:**
  - No changed line is over 120 characters. Three over-long lines in the touched files predate this lane (`styles-v6-sidebar.css:282`, `ui-v6-ipad/run.mjs:696`, older CONTRACT_CHANGES sections).
  - No `/Users` paths in the diff.
  - `app/js/engine` untouched.
  - `renderToggle` is internal, so it needs no JSDoc.
  - Zero console.error in every suite and probe.
- **UNVERIFIED:** a real iPad, the Electron app, WebKit (not installed), and VoiceOver announcements.

## Runs

All runs were at f087111f unless the row says otherwise. Ports 8437/8438 were free before each one and free memory was 66–70 %. Logs are in `tier2/rigbuild/sbtoggle-review/`.

| Run | Result | Log |
|---|---|---|
| ui-v6-ipad, only "SBTOGGLE" | 2/2 (88/88 boxes) | `sbtoggle-only-fix.log` |
| Same, with `sidebar.js` + `styles-v6-sidebar.css` at aa9f0fc3 | fails: 61 of 88 moved | `sbtoggle-only-mutation.log` |
| ui-v6 | 99/99 | `ui-v6.log` |
| ui-v6-ipad | 39/39 (1 skipped: WebKit) | `ui-v6-ipad.log` |
| ui-v6-themes | 30/30 themes clean (936 s); no coverage file changed | `ui-v6-themes.log` |
| chart | 46/47 (U7b polish1 O2) | `chart-fix.log` |
| chart, at aa9f0fc3 | 46/47 (same test) | `chart-base.log` |
| settings | 161/162 (TOUCH3 [v6]) | `settings-fix.log` |
| settings, at aa9f0fc3 | 161/162 (same test) | `settings-base.log` |
| Layout probe, sanctuary, 8 viewports, 4–7 modules, every width | 4–5 modules: 0 issues. 6–7 modules: R1-1, plus 7-tab clipping that also happens on the base | `probe-fix-sanctuary.log` / `.json` |
| Layout probe, 7 other themes, 4 viewports, 4–6 modules | 4–5 modules: 0 issues. 6 modules: R1-1 | `probe-fix-themes.log` / `.json` |
| Layout probe at aa9f0fc3 (check that the probe catches the old code) | 246 moved, toggle missing when folded | `probe-base.log` |
| Focus, tap/click + Space, resize while folded, drag, Arrange | all as expected | `probe2-fix.log` |

At the end, `git status` shows only `?? node_modules`.


# SBTOGGLE skeptic review, round 2

**Verdict: MERGE with nits.**

All four round-1 findings are fixed, and I checked each fix myself:

- **R1-1:** with 6 or 7 tabs the toggle no longer covers ⋯ or a tab.
- **R1-2:** the toggle's name stays "Sidebar"; `aria-expanded` carries the state.
- **R1-3:** in portrait the DOM order now matches what is drawn.
- **R1-4:** the main test now checks the spinner and the DOM order.

Re-measured with my probe: 5,944 states in total, covering 4 to 7 modules and all 8 themes. Leaving aside one pre-existing clipping case, there is no overlap, no move larger than 1 px, no tab out of order, and ⋯ is always on the toggle's row.

Both claimed mutations reproduce exactly. Two nits are new in this round.

## Findings

**R2-1 (Low): `placeParts()` moves the module body, which resets its scroll on rotation.** `app/js/views/v6/sidebar/sidebar.js:452-458`
- **Problem:** `el.append(...want)` re-appends all five parts, so the body (the module) and the rail briefly leave the document. Chromium resets scroll positions when that happens.
- **Measured:** iPad, Setlist open, list scrolled to 120.
  - A resize that keeps the orientation: still 120. This is correct; `placeParts` does nothing then.
  - Rotate to portrait: 0.
  - With the round-1 code, the same rotation gives 24 (the browser adjusts the position to the new layout without discarding it).
- **Failure scenario:** a player scrolls the Setlist, Notes or a sidebar chart, then turns the iPad. The module jumps back to the top.
  - Detaching the body also fires blur/focusout on whatever control inside it had focus, before focus is put back.
  - A drag in progress in the Arrange list would lose its pointer capture.
  - All of this only happens on a rotation.
- **Fix:** move only the header and the toggle; the body and rail never leave the document.
  - Portrait: `body.after(head); rail.after(xBtn);`
  - Landscape: `body.before(head, xBtn);`
  - Add a check that a module's scroll position survives a rotation.

**R2-2 (Nit, style): two statements on one line.** `app/js/views/v6/sidebar/sidebar.js:459`
- **Problem:** the line reads `}  function renderToggle() {`. The newline between the end of `placeParts()` and the next function is missing. It runs, but it breaks the file's one-statement-per-line style and is easy to miss in later diffs.
- **Fix:** put the newline back.

**R2-3 (Nit, test): the new "SBTOGGLE R1-1" test doesn't confirm the spinner is showing.** `test/phase2/ui-v6-ipad/run.mjs`, "SBTOGGLE R1-1" block
- **Problem:** half of its 464 states are "spinner on", but, unlike the fixed main test, it doesn't assert that `v6-sb-load` is visible.
- **Failure scenario:** the same race R1-4 found (a real status event clearing the fake spinner) could return, and those states would then test nothing. The `status.ready` wait makes this unlikely today.
- **Also:** nothing in the suite tests focus being put back after a rotation (the author marks it UNTESTED). I tested it by hand; see below.
- **Fix:** copy the main test's `line`/`rail` visibility check into this test.

## Checked, no problem found

- **Does row-reverse reverse the tabs?** No.
  - It applies to the header only; the tablist inside it is still an ordinary left-to-right row.
  - The probe checked every state (4–7 tabs, every width, 8 themes, wrapped and unwrapped): tabs always run left to right, then top to bottom, in DOM order.
  - ⋯ is always to the right of the last tab on its row, and always in the toggle's row.
  - Visually it reads tabs · ⋯ · ⟩, matching the Tab order (tabs → ⋯ → toggle).
  - Narrow sidebars: the load line sits to the left of ⋯ and the tabs go to row 2, as before.
- **R1-1 re-measured.** My round-1 probe with the same settings: sanctuary at 8 viewports with 4–7 modules and every width in 16 px steps (1,632 states), plus 7 other themes at 4 viewports with 4–7 modules (4,312 states).
  - 0 overlaps, 0 moves, 0 tab-order problems, ⋯ always on the toggle's row, the toggle always on top, `aria-expanded` always right, 0 console errors.
  - The only reports: seven tabs at 296–328 px cut off at the sidebar's edge (also on aa9f0fc3, left open as round 1 said), and 7 modules folded at 1024×700 with the spinner on, where the rail scrolls and its last icon is clipped (as in round 1).
- **4–5-module invariant:** still holds in all 8 themes.
- **R1-2:** `aria-label` is "Sidebar", `aria-expanded` is right in both states, and the title still flips.
- **placeParts and rotation:**
  - **Focus:** with focus on the toggle, it stays there through landscape → portrait → landscape; the same with focus on a tab.
  - **Arrange:** starting Arrange while folded and rotating keeps it running, the list shows, and the DOM switches to portrait order. Ending it after rotating back folds the sidebar again in landscape order.
  - **Grip:** works after two rotations (Home then Shift+← gives 264 px).
  - **Portrait Tab order:**
    - open: module → tabs → ⋯ → toggle → whatever follows the sidebar on the page; Shift+Tab walks back the same way;
    - folded: rail icons left to right, then the toggle.
  - **Keyboard fold/open in portrait:** Enter folds and keeps focus on ⟨; Enter again opens and moves focus to the open tab.
  - **⋯ popover open while rotating:** it stays where it was, away from ⋯. The round-1 code does the same, so this lane didn't cause it.
- **Mutations re-run:**
  - `styles-v6-sidebar.css` as at f087111f: "SBTOGGLE R1-1" fails 36 of 464.
  - `placeParts()` commented out: "SBTOGGLE" fails 8 of 120 ("820×1180 5 modules 792 px wide open spinner off: DOM order v6-sb-h v6-sb-x v6-sb-body v6-sb-rail").
  - Both files restored.
  - UNVERIFIED: the claim that the R1-1 test also fails without `placeParts`. I only ran the main test for that mutation.
- **Style and scope:**
  - No added line is over 120 characters.
  - No `/Users` paths.
  - `app/js/engine` untouched.
  - `placeParts` has a JSDoc.
  - The CONTRACT_CHANGES round-1 section matches what I measured, and the review file it points to exists.
- **Chart "U7b polish1 O2"** passed this time (47/47). It failed on both aa9f0fc3 and f087111f in round 1, so it is flaky rather than always red. It has nothing to do with this lane.
- **UNVERIFIED:** a real iPad (real rotation, VoiceOver), the Electron app, WebKit.

## Runs

All runs were at 2d47c25a unless the row says otherwise. Ports 8437/8438 were free and free memory was 66–69 %. Logs are in `tier2/rigbuild/sbtoggle-review/`.

| Run | Result | Log |
|---|---|---|
| ui-v6 | 99/99 | `r2-ui-v6.log` |
| ui-v6-ipad | 40/40 (1 skipped: WebKit) | `r2-ui-v6-ipad.log` |
| ui-v6-themes | 30/30 themes clean (935 s) | `r2-ui-v6-themes.log` |
| chart | 47/47 (U7b O2 passed this time: flaky) | `r2-chart.log` |
| "SBTOGGLE R1-1", CSS at f087111f | fails 36 of 464 | `r2-mut-css.log` |
| "SBTOGGLE", `placeParts()` not called | fails 8 of 120 (DOM order) | `r2-mut-placeparts.log` |
| Probe, sanctuary, 8 viewports, 4–7 modules, every width; checks tab order and ⋯ row | 1,632 states: only the 7-module cases above, which round 1 already had | `r2-probe-sanctuary.log` / `.json` |
| Probe, 7 other themes, 4 viewports, 4–7 modules | 4,312 states: only 7-tab clipping at 296–328 px (also on aa9f0fc3) | `r2-probe-themes.log` / `.json` |
| Rotation probe: focus, scroll, Arrange, popover, grip, Tab order | as above; setlist scroll 120 → 0 (R2-1) | `r2-probe3.log` |
| Same rotation probe on the f087111f code | setlist scroll 120 → 24; same popover behaviour | `r2-probe3-round1code.log` |

At the end, `git status` shows only `?? node_modules`.