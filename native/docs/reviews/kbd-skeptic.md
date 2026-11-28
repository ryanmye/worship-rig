# Lane KBD (D42) skeptic review: per-layer keyboard / MIDI channel

Reviewer: kbd-skeptic (cloud, 2026-11-28). Branch `lane-kbd`, worktree /home/claude/wt-kbd. Builder tip c5a0fc3b (code
5b2550fe), rebased onto origin/v2-native **fc52fdd2**. Scope: the whole lane diff (`git diff origin/v2-native...HEAD`):
native core perform / sleep / model / bridge / schema, contract, bridge shim + mock, store, controller note path,
`views/edit/layer-input.js` and its two mounts, tests.

**Verdict: MERGE** after the fix below (F1, committed here). One musical rule (the pedal) and one audition question
(the on-screen keys) are for Ryan; neither blocks the merge, since nothing changes until a layer is given a keyboard
or a channel.

## Rebase

- `git rebase origin/v2-native` (fc52fdd2: TOUCH merge, D48, N2, SESSIONS.md, remote-ui, CI fix-forward).
- One conflict: `CONTRACT_CHANGES.md` (both sides appended): both kept, N2 / CI fix-forward first, then KBD.
- Auto-merged, checked by hand: `native/docs/MAC_CHECK.md` and `test/phase2/native-shell/native-shell.pw.mjs`.
  `controller.js` and `slot.js` merged without conflicts (upstream didn't touch them since c64aa857).
- MAC_CHECK: N2 took step 4 item **18** and N5 (second rebase) **19**, so the KBD item is now **20** (references
  in CONTRACT_CHANGES updated). Step 4's numbering was already irregular before KBD (two 16s, 18 before 17); not touched.

## Findings

### F1 (fixed): an audio restart left the core holding notes the controller had forgotten

`controller.js afterRestart()` cleared `heldBySrc` / `heldCount` / `kbHeld` ("notes died with the old graph"). That is
true of the web engine (a new AudioContext), not of the native core: `audio restart` / `output` (engine.cpp
`requestAudio`, `hostAudioStarted`) restart the device only; `Perform` keeps `sounding_`, its pedal and, with KBD,
`noteSrc_` (who holds each note).

- Before KBD (native): a key held through a restart kept sounding after its key-up (the note-off was dropped by the
  controller), until that key was pressed again or PANIC. Pre-existing.
- With KBD, all layers on Any, it got worse and stopped being "today's output": the core still listed the first
  keyboard as holding the note, so the **same note from the other keyboard only joined that stale holder: silent**,
  and its key-up released nothing.
- Fix (`kbd-skeptic` commit): with a noteSources engine (`srcMode`, latched), afterRestart keeps the held notes, so
  the key-ups go out with their source and the core releases them. The web engine path is unchanged. Tests:
  shell-unit `kbd.test.mjs` "kbd-skeptic F1" ×2 (the first fails without the fix).
- When it happens: Settings › Audio output / buffer size changes, a device change that restarts audio, the
  watchdog. MAC_CHECK step 4 item 14 ("an audio device change while the app plays") exercises it.

### Observations (not changed)

- **O1, sleep queue, filtered note-off**: `pressFiltered` queues a filtered note-on while asleep, but `releaseSrc`
  isn't queued and returns early when the source doesn't hold the note yet. Today unreachable: `Sleep::hold` wakes
  and replays the queue synchronously in the same call, so the note-on has replayed before any note-off arrives. If
  the wake is ever made asynchronous, a filtered note-off would be lost (stuck note). Worth a comment or a
  `SleepCall::NoteOff` with `src` then.
- **O2, `song {inputs}` timing**: the filters apply at the control thread when the message arrives; `when` only times
  the repedal. A song switch committed at a future `when` (cue then Go at a bar) routes presses by the new song's
  filters from the moment the controller sends them (after the commit call), a little before the switch frame. With
  filters on both songs this can play a note on the old song's layer under the new filter for up to that gap. Minor.
- **O3, the on-screen keys and the computer keys** (`@ui`, `@kb`) carry no keyboard name and no channel, so in a
  song where a layer is set to a keyboard or a channel, those keys only play the Any layers. In Edit the bottom
  keyboard therefore can't audition a layer set to the FP-10. Deliberate in the builder's tests ("the computer keys
  on Any only"); a question for Ryan below.
- **O4, two identical keyboards** (same device name) both match a layer set to that name; the store keeps names, not
  ids (on purpose: ids change on a re-plug). Note for the docs.
- **O5, a `from` to a minor-5 core**: the shim's `_fromArg` doesn't check `noteSources`. The controller only sends
  `from` in source mode, and the core's schema ignores unknown keys (only listed args are type-checked), so an older
  core would just play it source-less. No change needed.
- **O6, one new module request in Chrome** (`/js/views/edit/layer-input.js`, a static import from the two Edit
  mounts; 200, no 404, nothing built). The ui-v6 / ui-v6-edit purity checks allow it explicitly, like TOUCH's
  modules. A dynamic import would avoid it; not worth it.
- **O7, pedalInvert** is one global setting (`settings.pedalInvert`), not per keyboard; `reapplyPedalInvert` goes
  through `updatePedal`, which sends each input's pedal on the source path. Correct; "per keyboard" isn't a thing yet.
- **O8, the native MIDI direct path** (`midi route`, midi_route.cpp, `Perform::noteOnFrom(uint8)`) stays
  source-less (as the builder logged); no JS sends `route`.

## Stuck-note audit (item 1 of the brief)

Each path read in the code and, where marked, exercised by the randomized test below.

| path | result |
|---|---|
| filter changed while a note is held (routed → routed, Any → routed, routed → Any) | safe: voices keep their holders; unfiltered voices take the note's sources at the next filtered press; a switch to filtered releases notes under a pedal that is already up (`repedal`) [fuzz] |
| song switch mid-note | safe: entries keep their (retiring) channel; release goes to the old unit (`sendOff`); new song's layers start new voices with their own holders |
| PANIC | safe: core clears `noteSrc_` + every input's pedal; controller clears `heldBySrc`, `pedalBySrc`, `pedalSent` [fuzz] |
| fadeOutAll | safe: its timer clears `sounding_`, not `noteSrc_`; a later press/release still nets correctly [fuzz] |
| sleep queue | safe today (O1) |
| unplug / re-plug with a new port id | safe: `disconnected` → `releaseSource` sends every channel's note-off then the input's pedal-up; the re-plugged device is a new port in the core; the layer filter falls back to Any while it is gone and comes back by name [fuzz: unplug] |
| duplicate note-on | controller drops same-source duplicates; the core re-strikes one that gets through ("lost step") [fuzz] |
| mono layers | safe: one entry per layer per note, joined by a second source; `monoOff` takes the releasing input's pedal; `releasePedaled` releases the mono hold of that input [fuzz: mono "lowest" layer] |
| MIDI-learned button notes | swallowed before the note path on both on and off (unchanged); learning a note while it is held is pre-existing |
| pedal up on one keyboard while the other holds | only that input's pedaled notes go; the readout is the OR [unit.kbd, fuzz] |
| pedalInvert | O7 |
| computer keys / on-screen keys | own ports `@kb` / `@ui`, released by `releaseSource('ui')` / key-up; O3 |
| TOUCH per-keyboard curve | applied per source in `keyboardNoteOn` before `noteOnFrom`; in source mode every source's note-on carries its own velocity / `{touch}`; a calibrated 0 sends nothing (and the key-up finds nothing held) |
| source mode latch | `sourceMode()` changes only with nothing held or pedaled; note-offs use the latched `srcMode` |
| audio restart | **F1** (fixed) |

## Bit identity (item 2)

- **Fixtures**: the lane's g++ Release `rig_render` (rebased tree) on `native/golden/manifest.json` vs the builder's
  base renders (c64aa857 build, /home/claude/scratch/kbd/base-renders): **117/117 `cmp`-identical**; clang++-20: see
  Gates. Upstream since c64aa857 changed no render path (hostkit, user: sampler listing, manifest tolerances only).
- **Randomized, engine level** (new `unit.kbd-fuzz`, native/core/tests/test_kbd_fuzz.cpp):
  - "every layer on Any": a model of controller.js (heldBySrc / heldCount / pedalBySrc / pedalSent, releaseSource,
    panic) turns one random stream (5 sources: FP-10 ch 1, Keystation ch 1 and 2, `@kb`, `@ui`; notes in a 19-key
    range so sources collide; per-input pedals; unplugs; fades; panics on odd seeds; the FP-10's own `{touch}`
    curve) into the pre-KBD netted calls for engine A and the `from` calls for engine B. 4 slots: pad, mono organ,
    a split keys layer with pedalHold 0.25, a pluck with sustain off. Rendered interleaved with the calls (timers
    fire in between), ~270 events per seed, 6 seeds: **L and R `memcmp`-identical for every seed**; afterwards B
    holds nothing (held, sounding, pedaled, sources, pedal).
  - "filtered": the same model, probe instruments on 5 layers (one with pedalHold, one with sustain off, one mono),
    5 filter sets switched at random while notes are held (incl. all Any, and a name no one plays), unplugs, fades,
    panics, a stray lost-step note-on; 12 seeds. After every key and pedal is up, replaying the probe log per layer
    (N on, F / D off, L moves the mono line, A / K clear) leaves **no voice without its note-off**, no double
    note-on, and the core holds nothing.
  - Mutation check: with `sustainPort`'s `releasePedaled` disabled the filtered case reports the stuck notes
    (e.g. "still sounding: 57@0 58@0 57@3"), so the check bites.

## Bridge minor bump (item 3)

- New page + core without minor 6: `noteSources` false (no `noteSource` cap) → the controller keeps the netted
  source-less path, `setLayerInputs` isn't called (guarded in the shim too), the pickers aren't built.
- Old page + new core: no `from`, no `inputs` → `Perform::noteOn` / `noteOff` / `sustain` exactly as before (the
  fixtures take this path).
- The flag can turn true after boot (hello answers late): `syncNoteSources()` in `tick()` re-sends the filters and
  emits `keyboard-routing`; the latch keeps a note's on and off on the same path.
- `CONTRACT_VERSION` stays 1.0.0: additive, as minors 2..5 were (contract README rule: additive = minor + capability).
  `engine-api.json` is up to date (`build-engine-api.mjs --check`).
- `unit.core2b` `minor == 5` → `>= 5`: correct (an exact match would fail every later additive bump; test_t00c already
  used `>=`).

## Store and the PARAMS rule

The CLAUDE.md rule ("parameters come from the PARAMS table … implement it in `engine.setParam`") is about values the
engine applies through `setParam`. `keyboard` / `channel` are not that: a free-string device name (PARAMS rows are
numbers, bools, enums), resolved against the connected keyboards before the engine sees it, and a PARAMS row would
send `slots.<i>.keyboard` to the frozen web engine's `setParam` (D13) and into the native params table / contract
smoothing rules. Precedent: `instrument` and the slot's other non-param fields. The reasoning holds.

Checked: `normalizeSlot` keeps them (drops bad values, never adds), `migrate()` idempotent, `store.set` refuses junk
and stores Any as absent, export / import / backups carry the slot object, `structuralChange` ignores them (an edit
never re-prepares), `applyDiff → applySongLevel → applyLayerInputs` re-sends only a changed list.

## Chrome / Electron (item 4)

- `git diff origin/v2-native...HEAD -- app/js/engine`: empty.
- The pickers are built only when `keyboardRouting().available` (engine `noteSources`), so Chrome / Electron 1.x
  never build them; the edit-v2 `slot` test checks no row exists in Chrome. Requests: O6. Console errors / 404s:
  covered by the UI suites' zero-console-error checks (Gates).

## The pedal rule (item 5), for Ryan

Today (and in KBD with every layer on Any): any pedal holds every note from every keyboard.

With KBD, as soon as one layer in the song has a keyboard set, **a pedal holds only the notes played on its own
keyboard**, on every layer, Any layers included. Concretely, with your FP-10 (pedal plugged in) and the Keystation (no
pedal), a song with Piano = FP-10 and Pad = Keystation:

- You hold the FP-10's pedal and play a pad chord on the Keystation with your left hand. When you lift your left hand,
  the pad stops (its own release), even though the pedal is down. Before KBD the pedal held it.
- The FP-10's piano notes ring under the pedal as before.
- If the song also has a layer on Any keyboard (say strings), strings notes played from the Keystation aren't held by
  the FP-10's pedal either; strings notes played from the FP-10 are.
- A song with every layer on Any: nothing changes, the pedal holds everything.

Options (each a small change in `releaseSrc` / `releaseEntry`, no store or UI change):
- **A (now)**: a pedal holds its own keyboard's notes only.
- **B**: as A, but notes on Any layers are held by any pedal.
- **C**: every pedal holds every layer (the pedal stays global; Keyboard / Channel only decide which layer a key
  plays). This is what a rig with one pedal usually wants, but two players on two keyboards would hold each other's
  notes.
Default if Ryan doesn't answer: A (the spec). MAC_CHECK step 4 item 20 has him try exactly this.

## What only Ryan's two keyboards can verify

MAC_CHECK step 4 item 20 (FP-10 + Keystation on All inputs): routing per layer by name; the same note on both
keyboards on an Any layer; the pedal rule above; unplug the Keystation while holding a chord on it (the chord stops,
one warning, the pad falls back to Any, back after re-plug, no restart); a real second MIDI channel; First mode
fallback. Also: the device names CoreMIDI reports for both keyboards (the filter matches them exactly), and item 14
(audio device change while holding keys) for F1.

## Gates (rebased tree; native on a51e28b6, UI on c309e960, same code)

Full set (the lane touches `native/core/src` outside hostkit and the controller note path; RESUMABLE "Gate scope").
The box was shared with another agent's builds (load 2.5-5 on 2 CPUs). Logs: /home/claude/scratch/kbd/sk/.

| gate | result |
|---|---|
| g++ 13 Release ctest | 98/99; `rt.realtime` xruns under load, 3 quiet reruns pass (with unit.kbd, unit.kbd-fuzz) |
| clang++-20 Release (`RigWarnings.cmake` `-Werror`) | 0 warnings; ctest **99/99** |
| g++ ASan + UBSan RelWithDebInfo, full ctest | 98/99, **0 sanitizer reports**; `unit.core3` tick-gap bounds (1303 ms / 949 ms vs 250, build worker timing, untouched by KBD) failed under load twice, passed on a quiet rerun (load 0.5) |
| fixtures, g++ `rig_render` vs c64aa857 base renders | **117/117 `cmp`-identical** |
| fixtures, clang++-20 `rig_render` vs the same | **117/117 `cmp`-identical** |
| `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` | empty |
| `build-engine-api.mjs --check` | up to date |
| `git diff origin/v2-native...HEAD -- app/js/engine` | empty |
| gates.mjs (tree c309e960) | shell-unit, unit, native-midi, native-shell (incl. the KBD end-to-end test), settings, ui-core, ui-v6, ui-v6-edit, edit-v2, migration-1x: **10/10 PASS** |

golden.* ctests skip in a worktree (no rendered goldens); the `cmp` against the base build stands in for them, and
CI's golden job is the backstop.

## Commits by this review

- `kbd-skeptic: rebase onto fc52fdd2; F1 afterRestart keeps a noteSources engine's held notes; unit.kbd-fuzz
  randomized tests; MAC_CHECK KBD item 19; LANE.md`
- `kbd-skeptic: review report draft; LANE.md progress`, then this report.

## Second rebase (after the gates above)

v2-native moved 22 commits during the review (N5 menus / quit / keep-awake, full-remote bus v2 + its review). Rebased
onto **daaacb56**. Conflicts: `native/docs/MAC_CHECK.md` (N5 took step 4 item 19; KBD is now **20**) and
`CONTRACT_CHANGES.md` (both appended; both kept). Both sides touched `app/js/controller.js` (upstream: remote tiers,
N5 hooks; no hunk near the note path or afterRestart), `app/js/store.js` (canonicalPath / mirror seams; no migration
change) and `test/phase2/native-shell/native-shell.pw.mjs`; no `native/core` file outside hostkit changed upstream.
Per Gate scope those get shell-unit, unit and native-shell again (results below).

Post-rebase gates (tree 1bb2af4a): shell-unit PASS, native-shell PASS, unit PASS (first run: 1 fail in upstream's new
`test/unit/remote/busv2-e2e.test.mjs`, EPIPE, because it picked up this worktree's pre-rebase `rig-remote-dev`
without `--v2`; after rebuilding build-kbd it passes). g++ rebuild of the rebased tree clean; `ctest -R
"kbd|hostkit|bridge"` 21/21. Fixture folders clean.
