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
- [x] 8. CONTRACT_CHANGES section with numbers; MAC_CHECK step 4 item 18
- [x] 9. Gates: fixtures byte-identical (base vs lane render, g++ + clang), ctest g++ / clang++-20 -Werror / ASan,
      shell-unit, unit, native-midi, native-shell, settings, ui-core, ui-v6, ui-v6-edit, edit-v2, migration-1x
- [x] 10. Final report here

## Next step
Done: hand back (skeptic next). Code + tests tip 5b2550fe; this report commit on top.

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

## Report (builder, 2026-11-28)

**Built**
- Native core (perform.{h,cpp}, sleep.{h,cpp}, model.h, bridge.cpp, schema.cpp): `play {on|off|pedal, from:{port,
  keyboard?, channel?}}`, `song {inputs:[{keyboard?,channel?}|null ×16]}`, hello minor 6 + cap `noteSource`.
  Unfiltered = note-level netting that calls the unchanged noteOnTouch / noteOff / sustain (today's sound by
  construction); filtered = per-layer voices with their own holders, pedal per input, safe flips with notes held,
  duplicate = re-strike, sleep queue carries the source, panic clears all.
- Contract: engine-api.spec.mjs + json (71 methods: setLayerInputs, noteSources native-only), README line.
- Shim / mock: bridge-engine.js `from` on noteOn/noteOff/sustain, `setLayerInputs`, `noteSources`, pedal readout OR;
  mock-native minor 6 / noteSource, nets sources, keeps inputs.
- Store: `slots.<i>.keyboard` (name ≤ 120) / `slots.<i>.channel` (1–16), optional, Any = absent; not PARAMS rows
  (free-string name, connection-dependent fallback, web setParam must not see them).
- Controller (note path + song level only): per-source calls when `engine.noteSources` (latched while anything is
  held), per-input pedal; layer filters resolved (not connected / not listened → Any + one warning per keyboard,
  re-armed when it comes back); `keyboardRouting()` + `keyboard-routing` event.
- UI: views/edit/layer-input.js "Played from" (Keyboard + Channel), under Where it plays › range (old) and Range ›
  Octave (v6), built only when routing is available (Chrome DOM unchanged), --warn token + words.

**Evidence** (tree 5b2550fe)
- Fixtures 117/117 `cmp`-identical to a c64aa857 base build, g++ and clang++-20 (/home/claude/scratch/kbd/cmp-*.txt;
  base renders kept in /home/claude/scratch/kbd/base-renders for the skeptic).
- unit.kbd 10 cases incl. "every layer on Any": `from` path render memcmp-identical to the old netted calls.
- ctest: g++ 95/95 (core3 load flake, quiet rerun pass); clang-20 -Werror 0 warnings, 95/95; ASan+UBSan 82/82
  non-golden, 0 reports. golden.* skip here (no golden WAVs in a worktree).
- Gates PASS on 5b2550fe: shell-unit, unit, native-midi, native-shell, settings, ui-core, ui-v6, ui-v6-edit, edit-v2,
  migration-1x. `git diff origin/v2-native...HEAD -- app/js/engine` empty.

**Decisions**: not PARAMS rows (above); filters resolved in the controller and sent as `song {inputs}`; a keyboard
connected but not listened to (First / one device) also falls back to Any; pedal holds only its own input's notes
when any layer has a filter (spec rule) — open question for Ryan below; CONTRACT_VERSION stays 1.0.0 (minor 6 is
the bump, as minors 2–5); native MIDI direct path (`midi route`, unused by the app) stays source-less.

**Only Ryan's hardware can verify**: MAC_CHECK step 4 item 18 (FP-10 + Keystation: routing, same note on both, pedal
per keyboard, unplug, channel, First mode fallback).

**Open questions**
- Ryan: with filters set, should the FP-10's pedal also hold Any-layer notes played from the Keystation? (now: no)
- Merge: v2-native moved (D48 per-layer touch edits slot.js; CI golden.touch fix in flight): expect a slot.js
  rebase conflict near Where it plays.

## Skeptic (kbd-skeptic, 2026-11-28)
- [x] S0. Read RESUMABLE / SESSIONS / LANE / D42 / spec / CONTRACT_CHANGES / contract README
- [x] S1. Rebase onto origin/v2-native fc52fdd2 (CONTRACT_CHANGES conflict: both kept; MAC_CHECK KBD item → 19)
- [x] S2. Code read: perform.cpp per-source path, sleep, bridge, shim, mock, controller, store, UI
- [x] S3. Own randomized tests: native/core/tests/test_kbd_fuzz.cpp (unit.kbd-fuzz): Any = legacy memcmp over 6
      random multi-keyboard streams; filtered streams (12 seeds) leave no probe voice without note-off (mutation-checked)
- [x] S4. F1 fix: afterRestart keeps held notes for a noteSources engine (+2 shell-unit tests)
- [x] S5. Gates: g++ / clang-20 / ASan ctest, fixtures cmp vs base-renders, UI suites (gates.mjs)
- [x] S6. Report native/docs/reviews/kbd-skeptic.md (verdict MERGE)

Findings so far
- F1 (fixed): controller afterRestart cleared heldBySrc while the native core keeps its notes + noteSrc_ holders
  across `audio restart`: stale holder → a later press of that note from another keyboard joined it silently, the
  key-up never reached the core (stuck until re-pressed / panic). Pre-existing for the held voice; KBD made the
  other-keyboard press silent (a divergence from today's output).
- O1: Sleep replay of a filtered NoteOff isn't queued (releaseSrc early-returns if the queued note-on hasn't
  replayed); unreachable today because Sleep::hold wakes and replays synchronously. Note only.
- O2: setLayerInputs applies at the control thread now; `when` only times repedal. A cued commit with a future
  `when` routes presses by the new song's filters a little early. Note only.
- Gates so far: g++ fixtures 117/117 cmp; g++ ctest 98/99 (rt.realtime xruns under load; 3 quiet reruns pass);
  clang-20 0 warnings, fixtures 117/117, ctest 99/99. ASan running. UI suites next (gates.mjs).
- O3 (Ryan): on-screen / computer keys only play Any layers in a filtered song (Edit audition). Pedal rule A/B/C.
- Second rebase onto daaacb56 (N5 took MAC_CHECK 19; KBD = 20); shell-unit, unit, native-shell PASS on 1bb2af4a.
- Final: g++ 98/99 (+rt.realtime quiet reruns pass), clang-20 99/99 0 warnings, ASan 98/99 0 reports (core3 load
  flake, quiet rerun pass), fixtures 117/117 cmp g++ + clang, UI gates 10/10 on c309e960. Verdict MERGE.
