# Lane KBD2 (D50) skeptic review: the pedal once layers have keyboards; on-screen keys play every layer; core3

Reviewer: kbd2-skeptic (cloud, 2026-11-29). Branch `lane-kbd2`, worktree /home/claude/wt-kbd2. Builder tip 1fe69bf1,
base origin/v2-native **1cc65654** (unchanged during the review: no rebase needed). Scope: the whole lane diff
(`git diff origin/v2-native...HEAD`): native core `model/perform.{h,cpp}`, `model/build_worker.{h,cpp}`, tests
`test_kbd.cpp`, `test_kbd_fuzz.cpp`, `test_core3.cpp`; `controller.js` cc 64; `views/edit/layer-input.js`; contract
note; docs.

**Verdict: MERGE.** No stuck note or wrong release found in the new rule's code. Two musical edges and one
"remembered until relaunch" trap are for Ryan (below); none blocks, since nothing changes until a song gives a layer a
keyboard or a channel. My commits (`kbd2-skeptic:` / `WIP kbd2-skeptic:`) add tests, make one more core3 wait a
condition, and add one MAC_CHECK line.

__GATES__

## The pedal rule (brief item 1)

Rule as built: only while some layer has a Keyboard / Channel (`routed_`), a released note goes under its keyboard's
own pedal (`pedalBy` = the pedal group, by device name) if that group has sent any pedal call since the core was
created (`groupKnown_`), else under the sustain as a whole (`pedalBy 0`, released when the last pedal down goes up).

Read in the code and pinned by new `unit.kbd` cases (`kbd2-skeptic:` …, all pass in g++, clang and ASan):

| case | result |
|---|---|
| pedal-less Keystation note held by pedal A (FP-10), then pedal B (Nord) pressed; A up then B up, and B up then A up | held until the **last** pedal is up, either order (`releasePedaled(g, sustainUp = !any)` only frees `pedalBy 0` when no port is down) [new case] |
| a keyboard's first CC64 ("up") while its released notes are held by another pedal | they stay under the sustain as a whole until the last pedal is up; its later notes follow its own pedal; its own pedal's press / lift never frees the older ones (they were never its) [new case] |
| first CC64 "down" while one of its keys is still held | the key's release goes under its own pedal; the other pedal's lift doesn't free it [new case] |
| unplug the FP-10 (the one pedal) while it holds the Keystation's notes | the controller's releaseSource sends the FP-10's note-offs, then its pedal-up: everything pedaled goes (its own and `pedalBy 0`); after a re-plug the Keystation's notes are free again [new case] |
| unplug a pedal-less keyboard | releaseSource sends no pedal call for it (`pedalBySrc` never had it), so it does **not** become "with a pedal"; its released notes go under any pedal (checked in controller.js) |
| filters off (an Any-only song) and on again with notes under two keyboards' pedals | while off: today's rule (any pedal down holds); back on: `repedal` frees the notes of a group whose pedal is up; nothing left [new case] |
| two identical names (two "FP-10" inputs) | one group: a note stays while either is down, goes when both are up (`groupDown`) [new case] |
| PANIC with notes pedaled | core clears `pedaled_`, every port's pedal and `pedal_`; the memory (`groupKnown_`) stays; afterwards the one-pedal rule holds again on the next CC64 [new case] |
| fadeOutAll | its timer clears `pedaled_` / `sounding_` only; groups untouched |
| song switch | `setLayerInputs` only flips `routed_` (+ `repedal` on the way in); entries keep `pedalBy`; covered by the fuzz (filters switched while held) |
| sleep queue | `sustainSrc` marks the group known and names it before `sustainPort`'s sleep hold; replay goes to `sustainPort(p)`; an "up" while up returns before the hold (no wake). kbd-skeptic O1 (filtered note-off not queued) still stands, unreachable while the wake is synchronous |
| pedalInvert | controller only (O7 of kbd-skeptic); the first CC64 goes out once, inverted (builder's shell test); a keyboard with no CC64 is never reported |
| '@kb' Space / '@ui' on-screen pedal | one group (`@computer`); known only after a real **press** (the controller only sends a change, so a stray "up" from a blur / pointer-cancel never reaches the core) |

The randomized `unit.kbd-fuzz` "D50 one pedal" (routed engine's probe log = the unrouted global pedal's, frame for
frame) and "D50 two pedals" (each layer = an engine fed only its keyboard) cover the same ground at random, with
unplugs mid-note and panics.

### Observations (not changed)

- **O1, a voice two keyboards hold** (a layer on Any, the same note on both keyboards, two pedals): the pedal of the
  keyboard that lets go **last** decides. FP-10 pedal down, C on both, let go of the FP-10's C first, then the
  Keystation's (its pedal up): the Any pad's C stops although the FP-10's pedal is down. KBD's rule did the same; rare
  (one player, two hands on one note); fixing it means a voice remembering every releaser's pedal. Not worth it now.
- **O2, a rename with the pedal down** (`nameKeyboard`): an input id that changes name while its pedal is down frees
  what the old group held although the pedal is still down. Only reachable if an id comes back with another name
  (CoreMIDI unique ids are per device) or a CC64 arrives before the first `devices` event (midi.js emits `devices`
  synchronously at attach, so no). Not stuck: a release, not a hang.
- **O3, filtered presses and fades** (builder's note, kept): with a filter, a second keyboard's press on a note the
  first holds un-fades the master and, after a completed fadeOutAll, starts voices; the netted path joins silently.
  Pre-existing KBD behaviour.
- **O4, `pedalHeardFrom` key includes the name**: a CC64 that came before the name (none in practice, see O2) would
  send one extra "up" later. A no-op in the core (`sustainPort` returns before anything).

### "Remembered since launch": the trap, for Ryan

The memory can only grow. Two ways it bites:

1. **Moving the one pedal mid-service**: unplug the pedal from the FP-10 and plug it into the Keystation. The FP-10
   stays "has a pedal" (nothing tells Rig the jack is empty), and the Keystation becomes "has a pedal" at its first
   pedal message. From then on **the FP-10's piano doesn't sustain at all** and the pedal holds only the Keystation's
   notes, until Rig is quit and reopened. "Since the keyboard was connected" wouldn't help: the FP-10 stays connected.
2. **A Keystation that sends a pedal message by itself** (some controllers send CC64 at power-up, on a replug, or
   from a button combination): one such message, and for the rest of the launch the FP-10's pedal no longer holds the
   Keystation's pad. MAC_CHECK item 20 now asks for exactly this check (octave / transpose buttons, replug).

## The controller's first CC64 (brief item 2)

- `pedalHeardFrom` runs only with `srcMode` (the latched noteSources mode), after `updatePedal`; it sends
  `sustain(false, {from})` only when `updatePedal` sent nothing for that input (`!pedalSent.has(id)`), so a first
  "down" is one call, a first "up" is one call, later messages only changes. Web engine (Chrome / Electron, the 1.x
  oracle): `srcMode` false, no call (builder's shell test; I read the path: nothing else changes there).
- Core side: the "up" while up returns in `sustainPort` before `noteInput`, the sleep hold, the readout and any
  release (both routed and unrouted). The shim's optimistic pedal stays false (`_pedalBy` delete of an absent port).
- A duplicate "up" is possible only through O4: harmless.
- pedalInvert: raw down inverted = up: `pedalBySrc` false, nothing sent by updatePedal, the first-CC64 "up" goes
  once; the L9 recompute still only releases.

## On-screen / computer keys on every layer (brief item 3)

- `Src::every` for ports '@kb' / '@ui' only; `accepts` returns true before the keyboard / channel test. Key range,
  transpose, mono and the layer's own Touch / Fixed apply as for any source.
- Touch: the controller plays them through the `@computer` entry (`kbTouch.get(COMPUTER_KEYBOARD)`), whose key
  balance is stripped in `rebuildTouch` (TOUCH2: no physical keys); the core has no per-keyboard touch, so a preview
  can't pick up the FP-10's curve or balance. Their velocity is whatever their own curve / Touch setting gives.
- KBD's netting with them: an on-screen C and an FP-10 C on the FP-10's layer are one voice with two holders (it no
  longer re-strikes or cuts itself off); the last holder's pedal rule applies (O1).
- Edit note: "Only FP-10 plays this sound (the on-screen keys play it too)." The edit-v2 test matches only the start
  of that line; fine.

## Bit identity (brief item 4)

__BITS__

## The core3 fix (brief item 5)

- `BuildWorker::testHoldSwitchLane` / `testSwitchHeldJobs`: compiled into the product but inert: one relaxed-cost
  acquire load per lane-0 job while false; nothing outside `tests/test_core3.cpp` sets it (grep of `native/`). No
  effect on product timing.
- Deterministic: the held job is claimed (state Running) by lane 0, so no other lane can build it and the prepare's
  plan can't be Done until the test lets go: "still building" holds by construction. A leftover lane-0 job would
  also do (the lane is serial).
- No deadlock: the hold loop polls `stop_` every 2 ms (the destructor sets it), and `SwitchHold` is declared after
  `Rt`, so a failed REQUIRE unwinds the hold first. **Mutation check**: with the counter never raised, the supersede
  case fails its `REQUIRE(SwitchHold::waitHeld())` after 30 s and the process exits (no hang).
- The remaining 100 ms sleep (prebuild-in-flight case, "the prebuild lane has claimed its first job"): **changed**
  (`kbd2-skeptic:`), same pattern: `BuildWorker::testPrebuildDelayedJobs` counts lane-1 jobs inside the existing
  `testPrebuildDelayMs` wait; the test waits for >= 1 (bounded 30 s, REQUIRE). A starved utility-priority lane 1 on
  a loaded macOS runner can take more than 100 ms to wake, which would break `prebuildBusy == 1` /
  `prebuildHits == 9`.
- The tick-gap bounds (`gap < bound`, `maxGapMs < kLongGapMs`) are unchanged and still fail under this box's load
  (they measure the control loop; see Gates).

__CORE3__

## Rebase (brief item 6)

origin/v2-native was 1cc65654 at the start and at the end of the review: no rebase.

## Questions for Ryan

__Q__

## What only Ryan's two keyboards can verify (MAC_CHECK step 4 item 20)

__HW__
