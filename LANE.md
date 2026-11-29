# LANE TOUCH2 (D48): a fuller custom touch (builder)

Brief: on top of TOUCH (D43), controller-side only (`app/js/engine` unchanged; Chrome + native): shape sliders over
the per-keyboard points curve (Lighter/Heavier, Squeeze/Spread, Silent below, Loudest; pure + monotone in
shared/velocity-cal.js, stored next to the points); key balance per keyboard (black/white offset, 88-key per-key
offsets ±20, Even out assistant), applied to the raw velocity by physical MIDI note before the curve; a per-device
curve library (named curves, pick per keyboard, Pianoteq text export/import); Fixed value 1..127 per keyboard and per
layer (`slots.<i>.fixedVelocity`, absent = 100). No release velocity (check + record). Spec: native/docs/lanes/
IO-2.0.md "Lane TOUCH2". Gates: shell-unit, unit, settings, ui-core, ui-v6, ui-v6-edit, edit-v2, migration-1x.

## Checklist
- [x] rebase onto origin/v2-native (19deea88), again onto 6ab8baf9 after the 6-hour outage (conflicts: appends
      in styles-settings.css, CONTRACT_CHANGES.md, MAC_CHECK.md; N7 took item 22, so TOUCH2 is item 23)
- [x] pure maths: shape sliders, balance, even out, library helpers, fixed (velocity-cal.js) + unit tests
- [x] store: settings.keyboards[name].{adjust, balance, fixed}, settings.touchCurves (device-local),
      slots.<i>.fixedVelocity; migrate idempotent; exports exclude device-local
- [x] controller: effective curve, balance, keyboard fixed, layer fixed → engine 'custom' translation; tests
- [x] UI: editor sliders, Fixed, library, key balance strip + Even out (old layout + v6 settings)
- [x] UI: layer Fixed value (old Edit slot panel + v6 instrument Touch)
- [x] release velocity check recorded
- [x] CONTRACT_CHANGES "TOUCH2 (D48)", MAC_CHECK step 4 item 23
- [x] gates
- [x] report

## Next step
Done: hand back. A skeptic review is next (store.js changed: no migration, but new validated fields).

## Findings / decisions
- Heavier/Lighter = a power bend of the output keeping 0 and 127 (64 → 64·(1 − w/100)), not an input scale: an input
  scale would cut the top on Heavier (the FP-10 complaint was "hard notes don't get louder").
- Shaped curve: exact corners + a 4-step grid only under a bend; up to 64 points (compiled without the 12 limit);
  Pianoteq export simplified to ≤ 12 points (greedy, error reported; < 3 steps over 1200 random cases).
- Squeeze lifts the softest note off 0 at once: a point 0.01 after each place the curve leaves 0.
- Balance offsets in velocity steps (not %), clamped 1..127 after the offset; the cut-off / the curve's own 0 still
  apply to the balanced velocity (the player's own rule for soft notes). No balance on the computer keys.
- Keyboard Fixed = its own field (`fixed`), overrides balance + curve, which stay saved (turning Fixed off restores).
- Layer Fixed: `slots.<i>.fixedVelocity` (1..127, 100 = absent); the controller sends a Fixed layer with a value as
  velocityCurve 'custom' + touch {1, v/127, v/127, 127} (enginePatch + applyParamDiff via engineSlot); no PARAMS row
  (would reach the frozen web engine's setParam and native gates).
- Library: `settings.touchCurves` [{name, velocity, adjust?}] (device-local, ≤ 24, names ≤ 40, unique case-blind);
  not in DEVICE_BLOCK_SETTINGS (2.0-only, like polyphony).
- A keyboard cut-off still silences a Fixed layer (no note is sent at all): a press the keyboard calls silent is no
  note (TOUCH behaviour kept).

- Release velocity: no Rig instrument takes note-off velocity (engine noteOff(note,{when}), instruments
  noteOff(voice, when), native Perform/midi_route noteOff(note, when)); midi.js carries it, the controller drops it.
- settings suite (app, fixture, v6) passed once before the CSS fix (125 ✓, zero console.error).

## Open questions

## Report (builder, TOUCH2 / D48)

**Built** (controller-side only; `git diff origin/v2-native...HEAD -- app/js/engine native/core app/js/shared/params.js`
is empty; golden / fixture folders untouched; no contract change):
1. Shape sliders (`settings.keyboards[n].adjust`: heavier ±25 %, spread ±50 %, silentBelow 0..64, loudest 1..127),
   pure in `shared/velocity-cal.js` (`adjustCurve` → one shaped curve, monotone by construction; `simplifyCurve` for
   Pianoteq export ≤ 12 points). The graph draws the shaped curve over the dashed saved points; Reset shape.
2. Key balance (`balance: {black?, keys?}`, ±20 velocity steps), by the physical MIDI note on the raw velocity before
   the curve, clamped 1..127; `evenOut` assistant (Keep / Discard / Undo); `components/key-balance.js` (88-key strip,
   roving focus, play-to-pick). Not on the computer keys.
3. Curve library `settings.touchCurves` (device-local, ≤ 24, per keyboard only): Use, Save this curve, Save the
   pasted text, Copy as text, Delete; summaries name the curve a keyboard plays.
4. Fixed: per keyboard (`fixed` 1..127; curve/balance kept underneath; replaces the Fixed preset button) and per
   layer (`slots.<i>.fixedVelocity`, absent = 100; sent to the engine as velocityCurve 'custom' with touch
   min = max = v/127 via `engineSlot` in `enginePatch` / `applyParamDiff`; "Plays at" in old Edit Response and v6
   Touch, built only while Fixed).
5. Release velocity left out: no instrument (web or native) takes note-off velocity; recorded in CONTRACT_CHANGES.

**Evidence** (tree 80a5f575, rebased on 6ab8baf9): gates PASS shell-unit, settings (app + fixture + v6, incl. the new
TOUCH2 tests: cvd rg/by and Daylight Day, zero console.error), native-shell, ui-v6, ui-v6-edit, edit-v2; ui-core
and migration-1x PASS on the pre-rebase tree 64e0f47f (untouched by the rebase). `unit`: every file passes except
upstream's test/unit/remote/full-page + full-views, which can't import `acorn` (declared in package.json, missing
from the shared node_modules after the outage; not this lane's files); all other unit files pass (node --test on the
rest: exit 0). ui-v6 / ui-v6-edit run with UI6_PURITY_BASE=origin/v2-native: the default base, `merge-base HEAD
v2-native`, uses the stale local v2-native (0967fcbf) and fails on upstream's `remoteMac` key, not on this lane.
New tests: unit velocity-cal-touch2 (9), shell-unit touch2 (8), settings/touch2.mjs (2 × 3 modes),
ui-v6-edit/touch2.tests.mjs (1), edit-v2 slot "TOUCH2 Fixed › Plays at" (real web engine: 70/127 at every velocity).

**Decisions**: see Findings above (power bend for Heavier, velocity steps for balance, Fixed as its own field, layer
Fixed through 'custom', library not in the 1.1.1 device block, the cut-off still silences a Fixed layer).

**Only Ryan's FP-10 can verify**: MAC_CHECK step 4 item **23** (N7 took 22 meanwhile; OUT 21): how the sliders feel,
whether the FP-10 needs key balance (Even out with real hands), Pianoteq reading a copied curve, a Fixed layer
under a touch-following piano.

**Tip**: see `git log -1` on lane-touch2 (this commit).

## Skeptic (touch2-skeptic, 2026-11-28)
- [x] rebase onto origin/v2-native 9b00ba9e (D50 docs only; clean)
- [x] maths review + fuzz (/home/claude/scratch/touch2-skeptic/fuzz.mjs, 393 600 curve × setting pairs)
- [x] controller / store / UI review; gates PASS on e6011a5a (ui-core after one flake rerun); report
      native/docs/reviews/touch2-skeptic.md. Verdict MERGE. Next: hand back to the orchestrator.
Findings so far:
- F1 (fixed): simplifyCurve could drop the last silent point → keys under a cut-off played 1 in the exported text.
- F2 (fixed): a saved curve's "Copy as text" (shaped) then "Use pasted" bent it a second time with the sliders.
- F3 (fixed): Calibrate fitted raw velocities while play puts the key balance before the curve.
- O1 (text fixed, question for Ryan): the keyboard's cut-off still silences a Fixed layer.
- export error claim "< 3 steps" is not a bound: worst 5.2 on random 12-point curves (presets / FP-10 < 1).
- [x] second rebase onto 9273fb81 (append conflicts in styles-settings.css, CONTRACT_CHANGES.md: both kept);
      shell-unit, unit, settings PASS on 0dbb2d1c.
