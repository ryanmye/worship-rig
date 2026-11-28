# LANE KBD (D42): assign a layer to a keyboard / MIDI channel

Brief: each layer (slot) gets a Keyboard (Any or a device name) and a Channel (Any or 1–16), stored as optional
`slots.<i>.keyboard` / `slots.<i>.channel` (absent = Any). Native only in 2.0: the native core's noteOn / noteOff /
sustain carry a source (port + keyboard name + channel); layers with a filter play only matching sources; held /
sounding / pedaled notes are tracked per source (same note on two keyboards, pedal per keyboard, unplug releases).
With every layer on Any the output is bit-for-bit today's (fixtures byte-identical). Web engine (`app/js/engine`)
unchanged; Chrome hides the pickers (engine capability `noteSource`). Spec: native/docs/lanes/IO-2.0.md "Lane KBD".
Worktree /home/claude/wt-kbd, branch lane-kbd from origin/v2-native c64aa857.

## Checklist
- [x] 0. Read spec, D42, code; design (below)
- [x] 1. Native core: Perform per-source note path + layer filters; Model + bridge (`play {from}`, `song {inputs}`),
      hello minor 6 + cap `noteSource`; Sleep queue carries the source
- [x] 2. Native ctest: routing tests (two inputs, same note twice, pedal per keyboard, unplug, Any = legacy bit-exact)
- [x] 3. Contract: engine-api.spec.mjs (play.from, song.inputs, setLayerInputs), regenerate json, CONTRACT_VERSION bump
- [x] 4. Bridge shim (bridge-engine.js noteOn/noteOff/sustain `from`, setLayerInputs, `noteSources` getter), mock-native
- [x] 5. Store: slots.<i>.keyboard / channel validation (normalizeSlot + validatePatch), tests
- [x] 6. Controller: per-source note path when the engine has noteSources; effective layer inputs (fallback + warning)
- [x] 7. UI: Edit slot panel (old layout + v6) Keyboard + Channel pickers, hidden without the capability; tests
- [~] 8. CONTRACT_CHANGES section (draft in; numbers to add); MAC_CHECK step 4 item 18 (done)
- [ ] 9. Gates: fixtures byte-identical (base vs lane render, g++ + clang), ctest g++ / clang++-20 -Werror / ASan,
      shell-unit, unit, native-midi, native-shell, settings, ui-core, ui-v6, ui-v6-edit, edit-v2, migration-1x
- [ ] 10. Final report here

## Next step
9. final tree: ASan unit.kbd/perform/sleep (+ full ASan ctest), then all JS gates on one tree; fill measurements.

## Design (decided)
- Engine source = `from {port, keyboard, channel}`: port = the controller's input id ('kb' / 'ui' for the computer
  keys), keyboard = device name (matching), channel 1..16 (0 = none). Pedal is per port.
- Layer filters come from the controller as effective values (`song {inputs:[{keyboard?,channel?}|null ×16]}`):
  a named keyboard that is not connected is sent as Any (and the controller warns once). Not a PARAMS row: a name is
  a free string, and the web engine's setParam must not see it.
- Engine netting: unrouted (no filter on any slot) = note-level netting across sources, calling the legacy
  noteOnTouch / noteOff / sustain — exactly what controller heldCount / updatePedal do today. Routed = per-slot
  holders (a slot voice lives while any accepting source holds it); pedal holds only its own port's notes.

## Findings / notes
- g++ fixtures: 117/117 `cmp`-identical to the c64aa857 base build (/home/claude/scratch/kbd/cmp-gxx.txt).
- unit.kbd 10/10 on g++ (incl. Any = legacy memcmp-identical render).
- clang-20 -Werror: 0 warnings; ctest 94/95 (core2b checked minor == 5: fixed to >= 5); fixtures 117/117 identical.
- g++ full ctest 94/95: unit.core3 tick gap 104 ms > 100 under load (other agents); quiet rerun passed.
- On 594b8eb5: shell-unit, unit, native-shell, native-midi, edit-v2, ui-v6, settings PASS; ui-v6-edit 49/50 (my
  KBD test didn't select an instrument first: fixed). Restart lost ui-core / migration-1x.
- v2-native has moved (main repo at 9e58e73a, D48 per-layer touch): slot.js may conflict at merge.
- The native MIDI direct path (`midi route`, midi_route.cpp) is not used by the app (no JS sends `route`).

## Open questions
