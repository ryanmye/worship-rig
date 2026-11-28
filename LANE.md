# LANE TOUCH2 (D48): a fuller custom touch (builder)

Brief: on top of TOUCH (D43), controller-side only (`app/js/engine` unchanged; Chrome + native): shape sliders over
the per-keyboard points curve (Lighter/Heavier, Squeeze/Spread, Silent below, Loudest; pure + monotone in
shared/velocity-cal.js, stored next to the points); key balance per keyboard (black/white offset, 88-key per-key
offsets ±20, Even out assistant), applied to the raw velocity by physical MIDI note before the curve; a per-device
curve library (named curves, pick per keyboard, Pianoteq text export/import); Fixed value 1..127 per keyboard and per
layer (`slots.<i>.fixedVelocity`, absent = 100). No release velocity (check + record). Spec: native/docs/lanes/
IO-2.0.md "Lane TOUCH2". Gates: shell-unit, unit, settings, ui-core, ui-v6, ui-v6-edit, edit-v2, migration-1x.

## Checklist
- [x] rebase onto origin/v2-native (19deea88)
- [ ] pure maths: shape sliders, balance, even out, library helpers, fixed (velocity-cal.js) + unit tests
- [ ] store: settings.keyboards[name].{adjust, balance, fixed}, settings.touchCurves (device-local),
      slots.<i>.fixedVelocity; migrate idempotent; exports exclude device-local
- [ ] controller: effective curve, balance, keyboard fixed, layer fixed → engine 'custom' translation; tests
- [ ] UI: editor sliders, Fixed, library, key balance strip + Even out (old layout + v6 settings)
- [ ] UI: layer Fixed value (old Edit slot panel + v6 instrument Touch)
- [ ] release velocity check recorded
- [ ] CONTRACT_CHANGES "TOUCH2 (D48)", MAC_CHECK step 4 item 22
- [ ] gates
- [ ] report

## Next step
pure maths in velocity-cal.js

## Findings / decisions
(see below as they come)

## Open questions
