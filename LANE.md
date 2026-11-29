# LANE TOUCH3 (D51): starter touch curves for common keyboard models + "Shape is on"

Brief: built-in, read-only starter velocity curves (public Pianoteq-forum numbers only, each with source, date and the
poster's own touch setting, marked "starting point, not checked on real hardware") in a pure
`app/js/shared/keyboard-models.js`, with MIDI-name matchers that never fire on generic names. Settings › Your
keyboards › Touch…: a "Start from a keyboard model" menu (writes the points only; Shape and Balance untouched; Undo).
On the first connection of a keyboard with a confident match: one dismissible offer, remembered per device. A
"Shape is on" line next to Calibrate while any Shape slider is off zero. Worktree /home/claude/wt-touch3, branch
lane-touch3 from origin/v2-native 1d4d4783. Spec: native/docs/lanes/IO-2.0.md "Lane TOUCH3", DECISIONS D51.

## Checklist
- [x] Read RESUMABLE / SESSIONS / CLAUDE.md / D43 D48 D51 / IO-2.0 TOUCH* / CONTRACT_CHANGES TOUCH*, code
- [x] Research: public curves (WebSearch / WebFetch, each curve fetched twice: summary + verbatim)
- [x] keyboard-models.js (table, matchers, offer / apply / undo helpers) + unit tests
- [x] store: `modelOffered` validated (normalizeKeyboards, setKeyboard)
- [x] velocity-editor: "Start from a keyboard model" + Undo; "Shape is on" line; CSS
- [x] settings-keyboards summary names a starter curve
- [x] main.js: connect-time offer toast (once per device) + Undo toast
- [x] tests: settings (app + fixture + v6), shell-unit store, purity lists
- [x] CONTRACT_CHANGES "TOUCH3 (D51)", MAC_CHECK item 23 extension
- [x] gates: shell-unit, unit, settings, ui-v6, ui-v6-edit (UI6_PURITY_BASE=origin/v2-native), migration-1x
- [x] final report here

## Next step
Done: hand back to the orchestrator for the skeptic review (see Report).

## Research (numbers only; all from forum.modartt.com, Pianoteq's forum; verified by a second verbatim fetch)
| model | curve | poster, date | keyboard's own setting |
|---|---|---|---|
| Roland FP-10 | [0, 15, 30, 50, 70, 90, 127; 0, 27, 47, 62, 75, 90, 127] (posted as (x,y) pairs) | YvesTh 15-07-2021, viewtopic.php?id=6745 | "medium velocity curve setting of the fp10" |
| Roland FP-10 (alt.) | [0, 1, 18, 32, 50, 108, 127; 0, 0, 30, 57, 84, 127, 127] | Canon_D 15-09-2022, id=9765 | not stated |
| Roland FP-30 | [0, 5, 7, 10, 14, 18, 24, 32, 127; 0, 5, 10, 21, 33, 41, 47, 56, 127] | Awfa 14-11-2021, id=6745 | Key Touch Medium (post of 19-11-2021); Pianoteq Dynamics 50 dB |
| Yamaha P-45 | [0, 18, 108, 127; 0, 0, 127, 127] | Jolivier 21-02-2025, id=4527 | Touch "Medium" |
| Yamaha P-515 | [0, 8, 18, 31, 50, 74, 104; 0, 5, 15, 30, 54, 86, 127] | sigasa 05-10-2021, id=6749 | Medium (Default) Touch |
| Kawai ES110 | [7, 29, 53, 87, 99, 105, 127; 0, 20, 48, 97, 119, 127, 127] | minor7add9 22-11-2018, id=5226 | not stated |
| Kawai ES100 | [0, 16, 32, 48, 64, 80, 96, 111, 127; 0, 10, 28, 50, 72, 93, 112, 124, 127] | jtsn 21-02-2015, id=3298 | not stated for the curve |
| Kawai ES7 | [0, 5, 26, 51, 83, 112, 127; 0, 0, 32, 64, 96, 124, 127] | sandalholme 08-10-2014, id=3150 | not stated |
| Kawai MP11SE | [10, 20, 40, 63, 73, 98, 114, 127; 0, 19, 34, 54, 64, 95, 110, 117] | Stephen_Doonan 04-04-2020, id=7306 | not stated |
| Casio PX-S3000 | [0, 38, 72, 103, 127; 0, 23, 53, 85, 127] | kybdsammer 01-11-2021, id=6631 | not stated |
| Casio PX-S5000 | [1, 25, 127; 1, 35, 127] | sigasa 31-10-2023, pid=993458 | default touch (medium) |
| Casio PX-S7000 | [0, 10, 127; 0, 30, 127] | sigasa 02-08-2025, id=12524 | touch "Heavy 2" |
| Arturia KeyLab 88 MkII | [0, 14, 27, 37, 52, 72, 98, 113, 127; 1, 8, 24, 41, 65, 85, 106, 118, 127] | decredis 29-10-2019, id=6899 | not stated |

No public numeric curve found (left out, not invented): Roland FP-30X (id=12268: preset names only), FP-90/FP-90X
(id=6889: none), RD-88, RD-2000 (id=11566 has an RD-700NX curve with 13 points: over the 12-point limit, and for
another model), A-88 (id=3396: none); Yamaha P-125 (id=6980: image only), P-225; Kawai ES120 (id=11079: none),
ES920; Casio PX-S1000 / PX-S3100 / CDP-S; Korg B2 (id=7796: none; id=13164: anchor points only), SV; M-Audio
Keystation 49/61/88 (id=3318: Pianoteq preset names only); Nord (id=2155: none); NI Kontrol S88 (id=11184 reuses the
KeyLab curve, "not sure if the keybed is exactly the same"). pianoteq.com/velocity_curves: the fetch was not
permitted (blocked), so not used.

MIDI names: the only name found in a public post is "Roland digital piano" for an FP-10 (forum id=10253, 16-04-2023);
Roland's own FP-10 Bluetooth page says "The FP-10 will appear in the list". Everything else is unverified: the
matchers need a model token (FP-10, P-45, ES110, PX-S3000, KeyLab 88 MkII, …) anywhere in the name or manufacturer;
a brand + generic name ("Roland Digital Piano", "CASIO USB-MIDI") is a family (no offer, the menu preselects
nothing); a generic name alone ("USB MIDI", "Digital Piano", "MIDI Device") matches nothing.

## Decisions (tier 3, mine)
- **Offer = a toast at connection** (main.js, on midi 'devices'), not a box inside Settings: the spec says it comes
  when the keyboard connects. It shows once per device: `settings.keyboards[name].modelOffered = true` is saved when
  the toast shows, so ignoring it counts as an answer (the menu is still there). There's no toast under Perform lock
  or in a second window; it waits for the next connection.
- **No offer for a family name** ("Roland Digital Piano", "CASIO USB-MIDI", or "Digital Piano" from Yamaha): several
  models send these names, so following the brief's guard, the editor shows "Several Roland models send the name …:
  pick yours" and preselects nothing. A generic name with no brand ("USB MIDI", "Digital Piano", "MIDI Device")
  matches nothing. A name that also contains another brand, or two different models, never matches confidently.
- **A model token must be in the port name.** The manufacturer string is only used for the brand.
- **Choosing a model writes `{velocity, touch: null}` only.** Shape, Key balance and Fixed stay as they were; with
  Fixed on, the status line says to turn it off to hear the curve. Undo writes the old `velocity` / `touch` back.
  It hides once the curve is edited again, so it can never throw a later edit away.
- **Two FP-10 entries.** The primary one is YvesTh's, posted with Key Touch Medium (the only FP-10 post that names a
  setting). The second is Canon_D's, the one IO-2.0's example quotes (setting not stated). The menu lists both; only
  the primary is offered.
- **The summary names a starter curve**: "Own curve · from Roland FP-10". Old test changed: TOUCH's settings test
  pastes Canon_D's curve, which is now a table row, so it reads "from Roland FP-10 (second curve)", not "7 points".
- **The source URL is plain text**, not a link: a link would navigate the app window.
- **The `modelOffered` field** is kept like `remember` (only `true`), so no SCHEMA bump. It is device-local and never
  exported. An entry holding only it keeps the keyboard listed while unplugged; Forget clears it.
- **"Shape is on"** sits in the presets row next to Calibrate…, live while a slider moves. It is set apart by its
  dashed border and its words, not by colour.

## Report (2026-11-29)
**Tip:** this commit on lane-touch3, rebased onto origin/v2-native 1cc65654. Gates ran on 5e72c830; the only commit
after it is this LANE.md report.

**Models and sources** (13 entries, all from forum.modartt.com, numbers only; the full table with dates and settings
is in "Research" above and in CONTRACT_CHANGES "TOUCH3 (D51)"):
- Roland FP-10 ×2, FP-30
- Yamaha P-45, P-515
- Kawai ES110, ES100, ES7, MP11SE
- Casio PX-S3000, PX-S5000, PX-S7000
- Arturia KeyLab 88 MkII

Searched with no public numeric curve found, so left out: FP-30X, FP-90(X), RD-88, RD-2000, A-88, P-125, P-225, ES120,
ES920, PX-S1000, PX-S3100, CDP-S, Korg B2 and SV, Keystation, Nord, NI Kontrol. pianoteq.com/velocity_curves could not
be fetched (permission not granted).

**Evidence:**
- Gates on 5e72c830: shell-unit, unit, settings (131/131: app, fixture, mac, bridge and v6), ui-v6, ui-v6-edit
  (UI6_PURITY_BASE=origin/v2-native) and migration-1x all PASS.
- The fixture and golden folders are unchanged. No diff in `app/js/engine` or `native/core`.
- ui-v6 / ui-v6-edit flag-off purity failed once on each tree, then passed on a quiet rerun. The DOM diff was one
  `<option>` in `select[setting-midi-clock]` (a MIDI output port listed or not within the 1.5 s settle). It went
  base-has-it on one run and branch-has-it on another, so it is timing under load, not this lane. The isolated
  ui-v6-edit purity probe (diff printing) passed 4/4.
- Tests added:
  - unit `keyboard-models.test.mjs` (7: every curve valid, monotone, round-trips as Pianoteq text, frozen, full source
    record; 20 names that match, 37 that must not, 6 families; offer, write, undo);
  - shell-unit `touch3.test.mjs` (2);
  - settings `touch3.mjs` (app, fixture and v6, with both colour-blind modes and Daylight Day).
- Purity lists add only `shared/keyboard-models.js`.

**Only Ryan's FP-10 can verify** (MAC_CHECK step 4, item 23's TOUCH3 lines):
- The port name the FP-10 really sends over USB and Bluetooth. The one public report says "Roland digital piano",
  which is a family name, so no toast would appear. The menu still has the FP-10.
- How the two FP-10 starter curves feel at Key Touch Medium, compared with Calibrate… alone. They are Pianoteq-forum
  numbers, not checked on real hardware.

**Unverified (no public source):** the MIDI names of every other model. The matchers accept the model token anywhere
in the name.

## Skeptic (touch3-skeptic, 2026-11-28)
- [x] Read rules, LANE, D51, IO-2.0 TOUCH3, CONTRACT_CHANGES; already on origin/v2-native 1cc65654 (no rebase needed)
- [x] Data: all 13 posts refetched (WebFetch; curl to forum.modartt.com is proxy-blocked): numbers, poster, date,
      setting all match; nothing for another model
- [x] S1 DAW/control ports matched (KeyLab "… DAW", "MIDIIN2 (…)") → fixed; S2 "KeyLab mkII 88" order → fixed;
      S3 family wording for unknown models of a known brand → fixed; S4 NFKC / dashes → fixed; S5 "a Arturia" → fixed
- [x] S6 offer-only entries no longer listed while unplugged → fixed
- [x] CONTRACT_CHANGES: forum quotes paraphrased, skeptic fixes logged
- [x] gates: all 6 PASS on 8d3e307a; after rebase onto 4b48bdda shell-unit + migration-1x PASS, unit 1 fail upstream
      (hotkeys.test.mjs:374 ByteCount regex vs 97c40957)
- [x] report native/docs/reviews/touch3-skeptic.md (verdict MERGE)
Open for Ryan: toast at connect during a service (not locked); real port names.
