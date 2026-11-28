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
- [ ] gates
- [ ] report

## Next step
gates after the rebase: shell-unit, unit, settings, native-shell, ui-v6 (files both sides touched), ui-v6-edit
(its purity check failed once on 64e0f47f; probe .probe/purity.mjs found the DOM identical: suspected load flake),
edit-v2 (never run). ui-core and migration-1x passed on 64e0f47f (pre-rebase tree, files not touched by the rebase).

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
