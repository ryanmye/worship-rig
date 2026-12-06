# IPADFIX skeptic review (01cdb1d9..706ad1fd: d2d6fbb6, cbb6f920, 706ad1fd)

Reviewed in the detached worktree at 706ad1fd. Mutations ran in a `git archive` copy under
`tier2/rigbuild/ipadfix-review/mut1`, never in the worktree. Logs, shots, probes and the trial merge are under
`tier2/rigbuild/ipadfix-review/`.

## Verdict: MERGE AFTER FIXES

Both fixes work, the suites are green, and each fix's test fails without it. Fix F1 before merging: it is one rule,
and the lane introduced the misalignment. F2–F4 can be follow-ups.

## Suites (at 706ad1fd, ports 8437/8438 free, memory 66–72 % free)

| suite | result |
|---|---|
| ui-v6-themes (all themes × mac/portrait/landscape + cvd) | 30/30 themes clean, totals 0/0/0/0/0, 940 s |
| ui-v6-ipad | 31/31 passed (1 skipped: WebKit not installed) |
| ui-v6-edit | 64/64 passed |
| shell unit | 555/555 passed |

`edit-chooser-hover` was reached in all 14 Mac runs (8 themes + 6 cvd). Every run reports "not reached 0".

## Mutations (does each test fail without its fix?)

| mutation (in the copy) | run | result |
|---|---|---|
| delete the `.st-privacy-link` rule | ui-v6-ipad `U8A_ONLY='^Settings: the list'` | FAIL: 84×15 at 820×1180 |
| ★ back to `#f5c542` | themes, Daylight Day + Sanctuary, edit-chooser, mac | Day: 6 fails, 1.05–1.45:1 |
| ☆ back to `opacity: .6` | same, Daylight Day + Studio | 10 text fails each |
| add `.v6e-ch-cell:hover > button.v6e-ch-star { color:#ddd }` | same, Daylight Day | PASS (false pass; see F2) |

## Questions asked

**Does the privacy rule change the Mac?** No. Probe (`probe/privacy.cjs`, 1280×800 with a mouse): `coarse:false`,
link `display:inline`, 84×15, the same as without the rule. The Mac run of the themes suite reports `coarse:false`.
On an iPad with a trackpad, my understanding is that iPadOS WebKit keeps `(pointer: coarse)` because touch is the
primary input; only `any-pointer: fine` changes. So the trackpad iPad still gets 44 px. I did not verify this on a
device. If I am wrong, the small link appears only under a trackpad's precise pointer, which is the Mac's case, so
it is acceptable. Every other 44 px rule in this file uses the same query, so the lane is consistent with them.

**Does `--v6-star` read as a favourite?** Measured ★ colours (audit JSON): Classic, Studio, Nave, Sanctuary and
Daylight Stage are amber/gold (rgb 248,185,116 … 250,192,127); Ember is orange (255,169,112). Daylight Day is dark
brown (112,82,44) and Sanctuary Day is maroon (86,41,40). On the day themes the ★ reads as "dark filled star", not
gold (shots `crops/sanctuary-day-edit-chooser.png`, `shots/daylight-day/edit-chooser.png`). ★ and ☆ always differ
by glyph (filled or outline), so they stay distinct in CVD and greyscale. Colour adds little there: Daylight Day's
☆ is (94,85,75), close to the ★'s brown. See F3 on the overlap with the warning colour.

**Is the hover copy sound?** It is sound for today's CSS. `.v6e-ch-star:hover` appears once in the app, in
styles-v6-edit.css:337, and no theme or generic `button:hover` rule reaches the star. Replacing `:hover` with
`[data-audit-hover]` keeps specificity: both count (0,1,0). The copy can still pass while a real hover fails; see
F2. Favourites are restored exactly: `closeChooser` sets the list read on entry, and the store treats `[]` as
absent (`probe/favs.mjs`: no key → set → `[]` → no key again). The runner calls `leave` after a failed `enter`.

**Docs.** CONTRACT_CHANGES `## IPADFIX`: the claims match what I measured (84×15, #f5c542 at 1.05–1.45:1, the
Mac-only hover state). The longest line is 117 characters. All added code lines are ≤ 120 characters, counted as
characters rather than bytes.

**Overlap with PORTRAIT (`lane-portrait`, ef29e279).** In `app/styles-v6-ipad.css`, both lanes change the
`@media (pointer: coarse)` block:
- IPADFIX inserts the privacy rule after `.v6.v6-edit button:not(.ev2-tok), .v6-st button { min-width: 44px; }`
  (base l.132).
- PORTRAIT inserts the libmod `:is(:hover, :focus-within)` rows after the `.v6e-libmod` rule (base l.135), and
  adds a new `@media (pointer: coarse) and (max-height: 760px)` block just below.

Three unchanged lines separate the two insertions. A trial `git merge-file` of all six IPADFIX files against
lane-portrait merges cleanly, and the privacy rule stays inside the coarse block. styles-v6-edit.css also merges
cleanly. The only conflict is CONTRACT_CHANGES.md, where both lanes append a section at EOF: keep both sections.

## Findings

1. **F1 (fix before merge): on the iPad, the About "Privacy" label sits 13 px above its value.** The link's 44 px
   inline-flex box makes the `dd` 44 px tall and centres the words in it, while the `dt` stays at the top. Probe at
   820×1180 touch: the `dt` text starts at y=367 and the link text at y=380. Before the lane both were at 367.
   The mis-set row shows in `ipad-shots/u8a-settings-about-820.png`. Fix options:
   - keep the link `inline` and add `padding-block: 14.5px`, so the line box doesn't grow, the rect is about 44 px
     and the suite's size check still sees it; or
   - give that `dt` the same 44 px line, for example `.v6-st .st-about dt:has(+ dd .st-privacy-link)
     { line-height: 44px }`.
   Re-run the `Settings: the list` test after either.
2. **F2 (follow-up): the hover audit copies only rules whose selector text contains `.v6e-ch-star:hover`.**
   - It misses any real hover that reaches the star another way: a `.v6e-ch-cell:hover` ancestor, a generic
     `.v6 button:hover`, or a theme's nested `& .v6e-ch-star:hover`. The walk does not descend into rules that
     have a `selectorText`.
   - Mutation 4 shows the false pass: a `#ddd` star on cell hover passes the suite.
   - The copy also drops `@media` / `@layer` conditions and moves the rules to the end of the cascade. A later rule
     of equal specificity that beats the real `:hover` loses to the copy.
   - A sturdier way: Playwright's CDP session `CSS.forcePseudoState({nodeId, forcedPseudoClasses:['hover']})` on
     each star (and on its cell), which uses the real cascade. Or at least fail the state when a `:hover` rule
     mentions `v6e-ch-` and isn't copied.
3. **F3 (design note, follow-up): ★ now reuses `--warn`.** Sanctuary's and Sanctuary v2's theme headers say "Amber
   (--warn) stays lock/hold only". The token mixes amber 70 % toward the text, so on the dark themes the ★ is
   close to the hold/lock amber, and on Ember it is close to the accent orange of the selected tile's border.
   Nothing on the chooser screen is a warning, so nothing there is confused, but the CONTRACT_CHANGES section
   should record that the theme rule was broken on purpose. Or give the themes a `--v6-star` of their own, which
   the comment already allows.
4. **F4 (low): `favsBefore` is module-global and is only reset after the chooser opens.** If `openChooser` throws
   before that (Edit or the chooser not reached), `closeChooser` restores the previous context's list. Today every
   context starts from the same library, so the effect is nil. Set it to `null` at the start of `openChooser` and
   skip the restore when it is null.
5. **F5 (info): the margins are thin.** The lowest ★ on hover is 4.63:1 (Studio + cvd-by), 4.66:1 on Daylight Day
   and 4.87:1 on Ember, against a 4.5 threshold. A theme that changes `--warn` or `--panel-3` could tip it; the
   suite would catch it.

## Not verified

- A real iPad, with or without a trackpad (the media-query behaviour above is my understanding, not tested).
- WebKit, which is not installed here (the LAMPS test in WebKit was skipped).
- The Electron Mac app itself: I checked the Mac case in Chromium with a mouse only.
- The phone / remote chooser (`span.v6e-ch-star`, remote-full suite not run).
- `--ipad-all` runs of the new hover state.
- ui-v6 (with the known U7c flake) and the rest of `npm test`.
- PORTRAIT's own ipad tests run on top of the merged CSS.
