# TOUCH3 (D51) skeptic review: starter touch curves + "Shape is on"

Lane `lane-touch3` (worktree /home/claude/wt-touch3), reviewed 2026-11-28. Whole diff since the lane started
(`origin/v2-native...HEAD`). Rebased onto origin/v2-native **4b48bdda** (from 1cc65654); the only conflict was the
append-at-end in CONTRACT_CHANGES.md, both sides kept (N8, N8 review fixes, Full remote D52 page, then TOUCH3).

**Verdict: MERGE** (after the fixes below, which are on the branch). No blockers. Ryan's questions below are tier 2/3
follow-ups, not merge conditions.

## 1. Data integrity (every post re-fetched)

`curl` to forum.modartt.com is refused by the egress proxy (403), so each post was read with WebFetch (one summary
fetch per topic, plus a follow-up per entry where the setting or the model was in doubt). All 13 entries:

| entry | numbers | poster, date | model | keyboard's own setting | result |
|---|---|---|---|---|---|
| roland-fp10 | match (posted as (x,y) pairs, converted correctly) | YvesTh 15-07-2021, id=6745 | FP-10 (he owns one, 2020 post) | medium curve setting, named in the post | verified |
| roland-fp10-b | match | Canon_D 15-09-2022, id=9765 (topic "Roland FP-10") | FP-10 | not stated | verified |
| roland-fp30 | match | Awfa 14-11-2021, id=6745 | FP-30, Pianoteq dynamics 50 | Medium (his post of 19-11-2021) | verified |
| yamaha-p45 | match | Jolivier 21-02-2025, id=4527 (reposted 12-03-2025) | P-45 | Medium | verified |
| yamaha-p515 | match | sigasa 05-10-2021, id=6749 (one of ~26 P-515 curves he posted) | P-515 | Medium (default) | verified |
| kawai-es110 | match (the 22-11-2018 correction) | minor7add9 22-11-2018, id=5226 | ES110 (his 08-10-2018 post names it) | not stated | verified |
| kawai-es100 | match | jtsn 21-02-2015, id=3298 | ES100 (owns one) | not tied to Normal or Light (both discussed) | verified |
| kawai-es7 | match | sandalholme 08-10-2014, id=3150 | ES7 ("my ES7") | not stated | verified |
| kawai-mp11se | match (first of his two curves) | Stephen_Doonan 04-04-2020, id=7306 | MP11SE | not tied to a setting (he sometimes uses Heavy) | verified |
| casio-pxs3000 | match | kybdsammer 01-11-2021, id=6631 | PX-S3000 | not stated | verified |
| casio-pxs5000 | match | sigasa 31-10-2023, pid=993458 | PX-S5000 | default (medium) | verified |
| casio-pxs7000 | match | sigasa 02-08-2025, id=12524 | PX-S7000 | Heavy 2 | verified |
| arturia-keylab88mk2 | match (the first, "preferred" one of two) | decredis 29-10-2019, id=6899 | topic title "Arturia Keylab 88 Mk2", which he started; the body says "this Arturia", not the model | not stated | verified (model from the title he wrote) |

No transcription errors, and no curve is for another model. App code holds numbers and our own short wording only
(`assumes`, `note`). CONTRACT_CHANGES quoted three short bits of forum wording; they're now paraphrased (fix N1).
LANE.md still quotes a few words, but it is removed at merge.

## 2. Matching

Probed with about 60 names (scratch probe and the extended unit test). What was wrong, all fixed:

- **S1 (should-fix): DAW / control ports matched.** "KeyLab 88 MkII DAW", "KeyLab mkII 88 DAW" and Windows'
  "MIDIIN2 (KeyLab 88 MkII)" were confident matches (the unit test even asserted MIDIIN2). A KeyLab shows two ports.
  main.js would raise two offers with the same text, and `toast()` merges same-text toasts (×2) while keeping the
  first one's action, so "Use its curve" could write the curve to the DAW port, which sends no notes. Now `DAW`,
  `MCU` or `HUI` as a word, or a name starting `MIDIIN2`..`MIDIIN9`, matches nothing.
- **S2 (should-fix): false negative from word order.** Arturia's own pages and retailers use both "KeyLab 88 MkII"
  and "KeyLab mkII 88". The port is probably named in the second order (Arturia's tips page says "Keylab MkII DAW").
  Both orders match now.
- **S3 (should-fix): wrong family claim.** Any name holding a known brand with no table token became a family, so
  "Arturia KeyStep 37", "Roland FP-30X", "Roland A-88MKII", "Yamaha MODX" and "KAWAI MP7SE" got "Several <brand>
  models send the name …: pick yours", which isn't true for those names. Now a name is a family only when it holds the
  brand plus generic words (digital, piano, keyboard, usb, midi, ble, bt, bluetooth, port, device, in, input, a port
  number). "Roland Digital Piano", "Digital Piano" + Yamaha Corporation, "CASIO USB-MIDI" and "USB MIDI" + KAWAI are
  still families. A family never preselects a model or triggers an offer, before and after this fix.
- **N2: Unicode.** Names are now compared after NFKC, with U+2010–2015 / U+2212 read as "-" (fullwidth "ＦＰ-10" and
  "FP‑10" with a non-breaking hyphen now match). Case and surrounding whitespace were already fine.
- **N3: article.** "This looks like a Arturia …" is now "an Arturia" (`aModel`).
- Already right: look-alikes (FP-100, FP-30X, XFP-10, P-125, ES120, ES70, PX-S1000, KeyLab 88 MK3, KeyLab
  Essential), a second brand, two models, `@computer`, virtual ports (skipped in main.js), "FP-10 Bluetooth".
- **Real port names are still unverified.** The only public report is "Roland digital piano" for an FP-10 (a family,
  so no offer). Yamaha's P-series over USB most likely shows "Digital Piano" (a family). The ES100 and ES7 have only
  5-pin MIDI (ES7 has USB-to-host on some units), so their port name is usually the interface's, and those entries
  will mostly be picked from the menu, not offered. That's fine, but expect few offers in practice. I found no
  public source for any Bluetooth name.

## 3. The offer toast

- Once per device: `modelOffered: true` is saved when the toast shows, with an in-session Set as a backstop.
  Checked: no toast while Perform lock is on. A second window never starts MIDI (`startPrimary` only), so it gets
  no 'devices' events; on top of that the guard checks `status.instance` and the store is read-only there.
- Undo restores exactly: `starterOffer` only fires with no `velocity` / `touch` / `fixed`, so Undo writes
  `{velocity: null, touch: null}`. It only acts while that curve still plays, and `modelOffered` stays. In the
  editor, Undo writes back the previous `velocity` / `touch`. Shape (`adjust`), Key balance and Fixed are never
  written (unit, shell-unit and settings tests). With Fixed on, the editor's status line says "Fixed is on: turn it
  off to hear it." The toast path can't hit Fixed (no offer when Fixed is set).
- **S6 (fixed):** an unplugged keyboard whose entry holds only `modelOffered` was listed in Your keyboards for good
  (a guest's keyboard plugged in once). It's now hidden while unplugged and listed as usual when connected. The
  entry still counts toward KEYBOARDS_MAX (32). Settings test added.
- During a service: see question 1.

## 4. "Shape is on"

The line shows exactly when `normalizeAdjust` is non-null, updates live while a slider moves, and hides on Reset
shape. It's static text in the presets row with no live region. That's fine: it's a state label, and the status line
already announces changes. It uses the `--text` colour with a dashed `--muted` border. The builder's v6 test checks
both colour-blind modes and Daylight Day, and the text follows the theme. It's told apart by its words, not by
colour. One nit, left as is: with Fixed on, the line still says the sliders bend the curve, though nothing plays it.

## 5. Store, engine, native

`modelOffered` keeps only `true` (`setKeyboard` and `normalizeKeyboards`, like `remember`). It's device-local: all of
`settings.keyboards` is in DEVICE_LOCAL_SETTINGS, so it's never exported, and the test asserts `exportJSON` doesn't
contain it. `migrate` is idempotent (shell-unit). No SCHEMA bump. `git diff origin/v2-native...HEAD -- app/js/engine
native/core app/js/shared/params.js` is empty. The golden and fixture folders are clean.

## 6. Gates (RESUMABLE "Gate scope", JS only)

- On a82114e8's tree before the rebase (8d3e307a, same code): shell-unit, unit, settings (131/131: app, fixture,
  mac, bridge, v6), ui-v6, ui-v6-edit (UI6_PURITY_BASE=origin/v2-native) and migration-1x all **PASS** on the first
  run (no purity flake this time).
- After the rebase onto 4b48bdda (only docs conflicted): shell-unit and migration-1x **PASS**. unit **FAILS 1/1029**
  in `test/unit/native-shell/hotkeys.test.mjs:374`, which is **upstream, not this lane**: 97c40957 ("N8 RigHotkeys:
  … size as Int") changed RigHotkeys.swift from `ByteCount(MemoryLayout<EventHotKeyID>.size)` to `Int`, but the test
  still greps for `ByteCount(...)`. It's red on origin/v2-native 4b48bdda itself. Owner: whoever owns N8 (the remote
  session since the 2026-11-29 rebalance). The fix is a one-line test regex.

## Fixes made (commits `touch3-skeptic:`)

- S1 DAW/control ports, S2 "KeyLab mkII 88", S3 family only for brand + generic words, N2 NFKC/dashes, N3 article
  (keyboard-models.js, main.js, velocity-editor.js; unit tests extended).
- S6 offer-only entries not listed while unplugged (settings-keyboards.js; settings test).
- N1 CONTRACT_CHANGES: forum wording paraphrased; the skeptic fixes are logged at the end of "TOUCH3 (D51)".

## Questions for Ryan

1. **Toast at connect during a service.** The offer comes on the first connection of a matching keyboard when
   Perform lock is off: an info toast for 20 s with a "Use its curve" button, which changes the touch mid-song if
   tapped (Undo is offered). The likely case is a new or guest keyboard plugged in, or Bluetooth pairing for the
   first time, during a service. Is that OK, or should the offer also wait while the Perform view is showing or a song
   is playing? My suggestion: wait while in Perform, and offer it on the next connection or when Settings opens.
2. **Silent floor.** Five starter curves send their softest presses to 0, which Rig plays as no note: P-45 at raw
   ≤ 18, MP11SE ≤ 10, ES110 ≤ 7, ES7 ≤ 5, FP-10 (second curve) ≤ 1. They were made for Pianoteq, which handles 0
   differently and has its own dynamics setting (the FP-30 one assumes Pianoteq at 50 dB, the P-45 one at 74 dB).
   Keep them as posted, or lift the 0 points to 1 so a graze still sounds?
3. **Port names.** When you check on the Mac (MAC_CHECK item 23), note the FP-10's USB and Bluetooth names. If it's
   "Roland Digital Piano", no offer ever comes for the FP-10, and the feature is menu-only for you.

## Tip

See the final commit of `lane-touch3` (the commit adding this file). It's rebased onto origin/v2-native 4b48bdda.
Nothing pushed.
