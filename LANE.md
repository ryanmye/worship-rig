# Lane KBD2 (builder): D50 pedal rule + on-screen keys play every layer; unit.core3 macOS flake

Brief: (1) D50 (Ryan 2026-11-29): in a song with layer filters, a note is held by its own keyboard's pedal if that
keyboard has sent a CC64 this session, else by any pedal; layers on Any follow the source keyboard; no filters =
bit-identical to today; the on-screen keys and computer keys play every layer (own touch). Logic in the native core
(perform.cpp per-source notes), controller forwards the first CC64 per input. app/js/engine frozen. (2) unit.core3
failed on macos-15 (run 46180844691, a09c7b28) at test_core3.cpp:332 `CHECK(!rt.replied(pb))`: find test race vs
ordering bug, fix deterministically, log in CONTRACT_CHANGES. Worktree /home/claude/wt-kbd2, branch lane-kbd2 from
origin/v2-native ff4a8ed5. Scratch/logs: /home/claude/scratch/kbd2/.

## Checklist
- [x] 1. LANE.md, read docs/code
- [x] 2. core3: diagnose (CI log), deterministic test hook, CONTRACT_CHANGES
- [x] 3. D50 core: pedal groups (by device name), "has sent a pedal" memory, preview ports accept every layer
- [x] 4. D50 tests: unit.kbd cases, unit.kbd-fuzz (all-Any memcmp incl. first-CC64-up; one-pedal and two-pedal
       equivalences under filters; unplug mid-note; no stuck notes); mutation-checked
- [x] 5. controller: forward the first CC64 per input (an "up" that changes nothing); shell-unit tests
- [x] 6. docs: CONTRACT_CHANGES "KBD2 (D50)" + "kbd2: unit.core3", engine-api.spec note (+ json), MAC_CHECK item 20
- [x] 7a. base fixtures (ff4a8ed5 g++ Release rig_render, 117 wavs); g++ gate; clang++-20 gate
- [ ] 7b. ASan+UBSan full ctest; JS gates.mjs; core3 quiet reruns (g++)
- [ ] 8. report final, delete build dirs

## Next
ASan gate running (native/core/build-asan, /home/claude/scratch/kbd2/asan-*.log, asan.status). Then gates.mjs
shell-unit,unit,native-midi,native-shell,settings,edit-v2,ui-v6-edit,migration-1x. Then core3 x3 on g++ at low load.

## Findings / decisions
- core3: test assumption (50 ms sleep_for overslept ~175 ms on a loaded runner; B is a real ~190 ms build; reply
  only from whenBuilt). Fix: BuildWorker::testHoldSwitchLane + SwitchHold in the test (4 checks of that kind).
- D50: pedal groups by device name; known = any sustainSrc call since launch (core lifetime); routed only;
  known → own group's pedal, else pedalBy 0 (sustain as a whole). '@kb'/'@ui' accept every layer.
- Controller sends a keyboard's first CC64 once even if "up" (pedalHeardFrom), source mode only.
- Equivalence fuzz excludes fades: KBD's filtered path un-fades on every press and starts voices for a press after a
  completed fadeOutAll while keys were held (netted path: silent join). Pre-existing filter-path rule, left alone
  (an attempt to align it was reverted to keep scope).
- ccache was missing on the box: apt-get installed it.
- Box load 4-6 (another lane's Playwright): unit.core3 tick-gap bounds (kLongGapMs 100 ms) failed in g++ runs
  (216 / 124 / 162 ms); every check the hold makes deterministic passed in every run.

## Open questions
