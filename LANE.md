# LANE OUT (D42): multiple / configurable audio outputs (native Mac)

Brief: each layer (slot), the drone and the click get an output pair (Main = 1–2, Out 3–4, Out 5–6, … up to 8
pairs = 16 channels). A layer on another pair takes its effects with it: every pair in use gets its own copy of the
master effects (reverb / delay / chorus / lofi / master chain) fed by that pair's layers' sends. Song fields
`slots.<i>.output`, `drone.output` (pair number 2..8, absent = Main); pair names device-local
(`settings.outputNames`). Missing pair on the interface → Main + one warning. Native only: `app/js/engine` frozen,
Chrome hides the pickers (capability `outputs`). Everything on Main = bit-for-bit today. Worktree /home/claude/wt-out,
branch lane-out from origin/v2-native 58251182. Spec: native/docs/lanes/IO-2.0.md "Lane OUT".

## Checklist
- [x] 0. Read spec, D42, code; design (below)
- [x] 1. Core graph: bank unit slots, Op::OutputPair, per-pair sums/sends/fx/master, N-channel output, click pair,
      meter/recorder see the sum
- [x] 2. Core model: requested/effective pairs (patch `slots[i].output`, `drone.output`), device pairs, fan-out of fx
      commands to live banks (+ Owned clones), bank provision (replicas + resync) / deprovision (quiet), warning
- [x] 3. Bridge: `song {outputs}`, click `output` pair numbers, patch parse, hello minor + cap `outputs`; engine
      channels up to 16; RIG_MAX_OUTPUT_CHANNELS 16
- [~] 4. ctest: default path bit-exact, sum = normal mix (1e-5), fallback + warning, click pair, bank lifecycle, CPU
- [x] 5. Mac host: open min(device channels, 16) (rig_apple_audio.c); Swift untouched if possible
- [x] 6. Contract spec + regenerate json + version bump; mock-native; bridge-engine shim
- [x] 7. Store (slot/drone output, settings.outputNames, click pair), controller (live edits, capability), UI
      (slot panel row, drone row, settings names + click pairs), tests
- [~] 8. Docs: CONTRACT_CHANGES "OUT" with numbers, MAC_CHECK step 4 item, fixtures byte-identical check
- [ ] 9. Gates (gates.mjs): fixtures, ctest g++/clang-20 -Werror/ASan, shell-unit, unit, native-shell, settings,
      ui-core, ui-v6, ui-v6-edit, edit-v2, migration-1x
- [ ] 10. Final report here

## Next step
4/9. g++ rebuild (rig_engine.h comment) + rerun outputs/core2b/conformance; fixtures cmp vs base renders
(/home/claude/scratch/out/base-renders, rig_render of 58251182); clang-20 -Werror + ASan builds; JS gates by area
(orchestrator 2026-11-28: shell-unit, unit, settings, edit-v2, native-shell?; no UI suite for untouched views).

## Design (decided)
- Pair index in the core: 0 = Main (ch 1–2), p = channels 2p+1..2p+2, p < kPairs = 8. Stored song value = p + 1.
- Graph: per pair its own sum + 3 send buses. Bank p (1..7) = copies of Reverb/Delay/Chorus/Lofi/MasterChain in
  new unit slots after Recorder (`bankSlot(p, fx)`, Count 105 → 140). Pair 0 renders exactly today's code path (same
  add order) → bit-exact. A bank renders while any of its units exists (no idle skipping: param timelines and LFOs
  stay in step). Strips / drone carry a pair (Op::OutputPair, moved with MoveUnit, reset on attach/detach); a pair
  whose bank is off plays on Main. Meter + recorder get Σ pairs (whole mix) once a bank is on.
- Model: every command for an fx primary is fanned out to each live bank (params, module ops, Owned payloads via
  `Owned::cloneForCopy`, detach). A bank is provisioned at `prepare` / `song {outputs}` / device change when the
  effective routing uses it: replicas (reverb: pool replica with the active kernel; others: factory from the current
  patch), then a resync in "bank-only" send mode (tracked params, wheels, delay applyAll, lofi apply).
  Deprovisioned (DetachUnit) once unused and quiet.
- Fallback in the engine (it knows the device): effective = requested < device pairs ? requested : Main; one `warn`
  (code `output`) per commit / routing change / device change that falls back.
- Click: ClickRoute aux bits 8..15 = pair (bit 0 still = not Main); `click {output: 'main'|'aux'|n}`.

## Findings / notes
- Sum identity first failed (|diff| 0.01): a bank built at commit missed the commit's FX ramps (primaries ramp,
  bank stepped). Fixed by provisioning banks at `prepare`: L/R max |main + out34 − normal| = 4.8e-7.
- CPU (g++ release, loaded box): 8 saw slots + sends, Main only 27 ms per audio s; +27..29 ms per extra pair
  (about one more FX chain each; ≈2.9 % of one core).
- unit.core2b checked minor == 5: same fix as lane KBD (>= 5). unit.core3 tick gap failed under load (rerun quiet).
- params_gen.inc carries contractVersion in a comment: regenerated (1.1.0).
- Fixtures: lane `rig_render` vs 58251182's, `cmp`: g++ release 117/117 identical, clang++-20 117/117 identical
  (vs the g++ base renders). clang++-20 -Werror build: 0 warnings; clang ctest 98/98.
- No ccache on this box (orchestrator asked to use it): builds are plain.

## Open questions
