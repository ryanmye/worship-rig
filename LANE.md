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
- [ ] gates: shell-unit, unit, settings, ui-v6, ui-v6-edit (UI6_PURITY_BASE=origin/v2-native), migration-1x
- [ ] final report here

## Next step
gates (node tools/cloud/gates.mjs shell-unit,unit,settings,ui-v6,ui-v6-edit,migration-1x; logs in the git dir)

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
- (filled in as built)

## Findings / open questions
- Ryan's FP-10 may report "Roland Digital Piano" (as the tests assume): then it is a family name and gets no offer;
  the menu still has the FP-10. Only his Mac can tell (MAC_CHECK).
