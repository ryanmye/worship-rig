# Lane KBD2 (builder): D50 pedal rule + on-screen keys play every layer; unit.core3 macOS flake

Brief: (1) D50 (Ryan 2026-11-29): in a song with layer filters, a note is held by its own keyboard's pedal if that
keyboard has sent a CC64 this session, else by any pedal; layers on Any follow the source keyboard; no filters =
bit-identical to today; the on-screen keys and computer keys play every layer (own touch). (2) unit.core3 failed on
macos-15 (run 46180844691, a09c7b28) at test_core3.cpp:332 `CHECK(!rt.replied(pb))`: test race or ordering bug, fix
deterministically. Worktree /home/claude/wt-kbd2, branch lane-kbd2, rebased onto origin/v2-native 1cc65654.
Scratch/logs: /home/claude/scratch/kbd2/.

## Checklist
- [x] 1. LANE.md, read docs/code
- [x] 2. core3: diagnose (CI log), deterministic test hook, CONTRACT_CHANGES
- [x] 3. D50 core: pedal groups (by device name), "has sent a pedal" memory, preview ports accept every layer
- [x] 4. D50 tests (unit.kbd, unit.kbd-fuzz), mutation-checked
- [x] 5. controller: forward the first CC64 per input; shell-unit tests
- [x] 6. docs: CONTRACT_CHANGES "KBD2 (D50)" + "kbd2: unit.core3", engine-api.spec note (+ json), MAC_CHECK item 20
- [x] 7. gates (below), rebase onto 1cc65654 + post-rebase gates
- [x] 8. report, build dirs deleted

## Report

### What I built
- **D50 pedal rule** (native core `model/perform.{h,cpp}`, "per-source notes"). Only while the song has a filter
  (`routed_`): a released note goes under its keyboard's own pedal if that keyboard has sent any pedal call since
  launch (`groupKnown_`), else under the sustain as a whole (`pedalBy 0`, released when the last pedal down goes
  up). A keyboard = a pedal group by device name (`nameKeyboard`; unnamed input = its own group, and a pedal sent
  unnamed counts for the name once it comes). `Entry/Mono::pedalPort` became `pedalBy` (group id);
  `releasePedaled` / `repedal` / `sustainPort` work on groups; `pedalKnown(name)` for tests. Unrouted path untouched.
- **On-screen and computer keys play every layer**: `Src::every` for ports '@kb' / '@ui' (`accepts` returns true).
  Their own touch (the @computer keyboard's curve) is what they send; the Edit layer note now says "Only FP-10 plays
  this sound (the on-screen keys play it too)."
- **Controller** (`controller.js` cc 64, `pedalHeardFrom`): in source mode, a MIDI keyboard's first CC64 goes to the
  engine once even when it changes nothing (an "up"), keyed by input id + name; the web engine path sends nothing new.
- **core3 flake**: `BuildWorker::testHoldSwitchLane` / `testSwitchHeldJobs` (tests only) + `SwitchHold` in
  test_core3.cpp: the switch lane holds the job it claimed until the test lets go, so "still building" is true by
  construction. Applied to the failing check and to three more checks of the same kind (the first case's
  `!replyBeforePlay`, the C/D part's `cOpen`, "newer prepare without an id"'s `cOpen`).

### Decisions (mine, tier 2; logged in CONTRACT_CHANGES "KBD2 (D50)")
- "This session" = since app launch (the core's lifetime: RigHost creates it once; audio restarts, page reloads,
  panic, song switches, unplugs keep it), remembered by device name, so unplug / re-plug never changes the rule.
  Cost: a pedal moved between keyboards mid-session leaves the first one "with a pedal" until relaunch (MAC_CHECK).
- Two identical keyboards (one name) share one pedal group, as they share their layers (kbd-skeptic O4).
- A pedal-less keyboard's notes under two pedals go when the last pedal goes up ("held by any pedal").
- '@kb' (Space) and '@ui' (on-screen pedal) share the @computer group; until one is used, any pedal holds the
  on-screen keys' notes.
- Left alone: KBD's filtered path un-fades on every press and starts voices for a press after a completed
  fadeOutAll while keys were held (the netted path joins silently). Not the pedal's rule; the fuzz equivalences run
  without fades for that reason (fades stay in KBD's no-stuck fuzz case).

### core3 finding
A test assumption, not an ordering bug. B's reply was stamped 14.9 ms before the test thread's next clock read after
a 50 ms sleep, while the same run built D (same size) in 193 ms. No organ cache exists, so B was a real ~190 ms build
and the sleep came back >= ~175 ms late (that runner's idle tick gap was 94 ms). The prepare reply goes out only from
`whenBuilt` when every job is Done. Everything after the check held.

### Evidence
- Fixtures vs the base ff4a8ed5 (g++ Release rig_render, 117 wavs in /home/claude/scratch/kbd2/base-renders):
  **117/117 cmp-identical** with g++ 13 and with clang++-20, and again with g++ after the rebase (OUT merged).
  `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` is empty; `git diff
  origin/v2-native...HEAD -- app/js/engine` is empty; `build-engine-api.mjs --check` is up to date.
- Pre-rebase ctest: clang++-20 -Werror 113/113 (0 warnings); ASan+UBSan 113/113 with 0 sanitizer reports; g++
  112/113. Post-rebase g++: 116/117. Every failure is a unit.core3 tick-gap bound (load 3-6 from another lane's
  Playwright). An interleaved A/B of core3 with and without the hold under the same load showed the bound failures
  in both variants (hold 1/3, no hold 2/3). The hold binary passed the whole suite 2/3 and clang passed it.
  **Needs CI's quiet macos-15 / Linux run as the backstop.**
- unit.kbd 14 cases, unit.kbd-fuzz 6 cases (125k assertions): all pass in g++, clang and ASan. Mutation checks: the
  old KBD rule fails 4 cases and a global pedal fails 6, so both directions bite.
- JS gates.mjs: on 3b1fdcea shell-unit, unit, native-midi, native-shell, settings, edit-v2 and migration-1x PASS.
  On 7070d6f7 (rebased) shell-unit, unit, native-shell and ui-v6-edit PASS, with purity vs origin/v2-native. The
  first ui-v6-edit run had compared against a stale local `v2-native`.
- Not rerun after the rebase (Gate scope: no native/core file was touched by both sides): clang and ASan. Also
  settings, edit-v2, native-midi and migration-1x (no shared file). ccache was missing on the box, so I installed it
  with apt.

### What only Ryan's two keyboards can verify (MAC_CHECK step 4 item 20, extended)
- One pedal: the FP-10's pedal holds the Keystation's pad, and both stop together.
- Two pedals: each pedal holds and releases only its own keyboard's notes.
- The Keystation with nothing in its pedal jack really sends no CC64. If it reports its jack at connect, Rig counts
  it as "has a pedal" and the FP-10's pedal would no longer hold it.
- Re-plug keeps the memory by name. Pedal "Reversed" gives the same results.
- The on-screen keys preview every layer, with their own touch.

### Observations not changed
- test_core3 prebuild-in-flight case still has `sleep_for(100)` "lane 1 has claimed its first job" (lane-1
  timing). It hasn't failed in CI so far.
- kbd-skeptic O1 (a filtered note-off is not queued while asleep) still stands.

Tip: see `git log -1` of lane-kbd2 (the commit carrying this report).

## Skeptic (kbd2-skeptic, 2026-11-29)

Scratch / logs: /home/claude/scratch/kbd2-skeptic/. Report: native/docs/reviews/kbd2-skeptic.md.

- [x] read docs, diff, controller pedal path, sleep replay, build worker hook
- [x] origin/v2-native moved to 29cd4709 mid-review (D52 review 7, TOUCH3, N8, N9, privacy): rebased; only
      CONTRACT_CHANGES.md / MAC_CHECK.md conflicted (appends: both kept, lane last; lane sections unchanged)
- [x] new unit.kbd cases (kbd2-skeptic: A then B orders, first CC64 while held, unplug of the pedal's keyboard,
      filters off/on under two pedals, one name twice, panic)
- [x] core3: lane-1 "has claimed a job" as a condition (`testPrebuildDelayedJobs`) instead of the 100 ms sleep
- [x] own base build 1cc65654 + renders; lane g++ build, fixtures cmp 117/117, ctest 117/117
- [x] clang++-20 -Werror cmp 117/117 + ctest 117/117; ASan+UBSan 116/117 (core3 tick-gap bound under load)
- [x] unit.core3 alone 10x: 10/10
- [x] JS gates pre-rebase (78f89768): all PASS but ui-v6-edit (purity vs a moved origin/v2-native: keyboard-models.js)
- [x] post-rebase: g++ incremental + cmp 117/117 + kbd/core3; shell-unit, unit, native-shell, settings, ui-v6-edit PASS
- [x] report (native/docs/reviews/kbd2-skeptic.md), build dirs deleted

Findings so far:
- O: a voice held by two keyboards' sources (an Any layer, the same note on both): the pedal of whoever lets go last
  decides (KBD's rule too); the first one's pedal is ignored.
- O: "with a pedal" is never forgotten until relaunch (moving the one pedal to the other keyboard mid-service leaves
  the first keyboard's notes dry). Question for Ryan.
- O: nameKeyboard's rename with the pedal down releases what the old group held while the pedal is still down
  (only reachable by an input id that changes its name; not stuck).
