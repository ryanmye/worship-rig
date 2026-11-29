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
- [x] 4. D50 tests (written; to run): unit.kbd cases, unit.kbd-fuzz (old vs new memcmp all-Any incl. first-CC64-up; one-pedal and
       two-pedal rigs under filters; unplug mid-note; no stuck notes)
- [x] 5. controller: forward the first CC64 per input (an "up" that changes nothing); shell-unit tests
- [x] 6. docs (numbers to fill): CONTRACT_CHANGES "KBD2 (D50)", engine-api.spec note (+ json), MAC_CHECK item 20 D50 checks
- [ ] 7. gates: base build fixtures; g++ / clang++-20 -Werror / ASan full ctest + fixtures cmp; JS gates.mjs
- [ ] 8. report in LANE.md, delete build dirs

## Next
Step 7: g++ build (native/core/build-gxx, log /home/claude/scratch/kbd2/gxx-build.log) → ctest -R kbd|core3, then
full ctest + fixtures cmp vs /home/claude/scratch/kbd2/base-renders (117 wavs, ff4a8ed5 g++ Release).

## Findings / decisions
- core3: test assumption (50 ms sleep_for overslept ~175 ms on a loaded runner; B is a real ~190 ms build; reply
  only from whenBuilt). Fix: BuildWorker::testHoldSwitchLane + SwitchHold in the test (4 checks of that kind).
- D50: pedal groups by device name; known = any sustainSrc call since launch (core lifetime); routed only;
  known → own group's pedal, else pedalBy 0 (sustain as a whole). '@kb'/'@ui' accept every layer.
- Controller sends a keyboard's first CC64 once even if "up" (pedalHeardFrom), source mode only.
- ccache was missing on the box: apt-get installed it.

## Open questions
