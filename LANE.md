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
- [x] 4. ctest: default path bit-exact, sum = normal mix (1e-5), fallback + warning, click pair, bank lifecycle, CPU
- [x] 5. Mac host: open min(device channels, 16) (rig_apple_audio.c); Swift untouched if possible
- [x] 6. Contract spec + regenerate json + version bump; mock-native; bridge-engine shim
- [x] 7. Store (slot/drone output, settings.outputNames, click pair), controller (live edits, capability), UI
      (slot panel row, drone row, settings names + click pairs), tests
- [x] 8. Docs: CONTRACT_CHANGES "OUT" with numbers, MAC_CHECK step 4 item, fixtures byte-identical check
- [x] 9. Gates, scoped per RESUMABLE.md "Gate scope" (orchestrator 2026-11-28): fixtures, ctest g++ / clang-20
      -Werror / ASan, shell-unit, unit, settings, native-shell, edit-v2, migration-1x (ui-core / ui-v6 / ui-v6-edit
      cover no file this lane changed)
- [x] 10. Final report (below)

## Next step
Done: hand back. Tip SHA in the hand-back message. (Orchestrator: remove LANE.md at merge.)

## Design (decided)
- Pair index in the core: 0 = Main (ch 1–2), p = channels 2p+1..2p+2, p < kPairs = 8. Stored song value = p + 1.
- Graph: per pair its own sum + 3 send buses. Bank p (1..7) = copies of Reverb/Delay/Chorus/Lofi/MasterChain in
  new unit slots after Recorder (`bankSlot(p, fx)`, Count 105 → 140). Pair 0 renders exactly today's code path (same
  add order) → bit-exact. A bank renders while any of its units exists (no idle skipping: param timelines and LFOs
  stay in step). Strips / drone carry a pair (Op::OutputPair, moved with MoveUnit, reset on attach into a retiring slot); a pair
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

## Final report

**What was built** (tip: see the last commit of `lane-out`)
- Core: output pairs (8 pairs = 16 channels). Every pair other than Main gets an FX bank (copies of reverb, delay,
  chorus, lofi, master chain) fed by its layers' / the drone's sends; the Model fans every FX-primary command out to
  each live bank (Owned payloads cloned), provisions a bank at `prepare` (also on live routing edits and device
  changes, with a resync) and detaches it once unused and quiet. Meter + recorder hear the whole mix. Click on any
  pair. Fallback to Main + one `warn {code:'output'}`. Engine asks the host for up to 16 channels.
- Bridge / contract: hello minor 7 + capability `outputs`, `song {outputs}`, patch `slots[i].output`, click
  `output: 2..8`, `get state.outputs` (only when in use), CONTRACT_VERSION 1.1.0, engine-api.json 72 methods.
- Mac host: `rig_apple_audio.c` opens min(device channels, 16) (TN2091 cited); iPad / null sink stay 2. No Swift change.
- JS: shim `setOutputs` / `outputsAvailable` / `outputPairs` / click pairs; mock; store `slots.<i>.output`,
  `drone.output`, `settings.outputNames` (device-local) + `setOutputName`, click pairs 3..8; controller
  `applyOutputs` (live edits) + `outputRouting()` + `output-routing` event; UI: `views/edit/output-pick.js` (Edit
  slot panel On stage row, drone panel row; native only), Settings › Audio "Output names", Settings › Click pair list.
- Docs: CONTRACT_CHANGES "OUT" (numbers), MAC_CHECK step 4 item 19 (21 after the rebase onto KBD).

**Evidence**
- Fixtures: lane `rig_render` vs 58251182 `rig_render`, `cmp`: g++ 117/117 identical, clang++-20 117/117 identical.
  `git diff origin/v2-native...HEAD -- app/js/engine` empty; `git status --porcelain native/golden
  native/core/tests/fixtures test/fixtures` empty.
- `unit.outputs`: everything on Main on 8 channels = 2-channel render (memcmp), ch 3–8 = 0; sum identity max |Main +
  Out 3–4 − normal| = 4.79e-7 / 4.80e-7 (tolerance 1e-5); fallback bit-exact + one warning; live re-route + bank
  detach; click on 5–6; out meter sees the pairs.
- CPU per extra pair (8 saw slots with sends, g++ release, this loaded 2-CPU box): Main only 27 ms per audio s, each
  extra pair +≈29 ms (≈2.9 % of a core; a more loaded run ≈40 ms). Memory per pair: reverb state 3.7 / 5.8 / 8.7 MB
  (size 0.3 / 0.5 / 1.0; kernel shared).
- ctest: clang++-20 -Werror 0 warnings, 98/98. ASan+UBSan: every test passes except `unit.core3`'s realtime
  tick-gap bound (1815 ms > 250 ms, load average > 5 with other agents; a timing bound, not a sanitizer report; the
  g++ run hit the same bound under load earlier). g++ release, final tree: 84/85; `unit.core3` again a
  control-loop tick-gap bound (59 ms > 50 ms) at load average 3–5 (other agents); run alone 5 times: 2 PASS, 3 FAIL
  at 50.6 / 57.7 / 76.1 ms against 50 ms. A timing bound (KBD saw the same), not routing: with no output request
  the core's extra work is a 35-pointer scan per quantum. Golden ctests are skipped here (no Chromium references);
  CI's matrix runs them (v2-native's known golden.touch dyn-peak-r3 failure is the orchestrator's).
- JS gates on tree 125984e9fdac (clean): shell-unit, unit, settings (120/120 incl. the OUT bridge test), edit-v2
  (incl. the slot OUT test), native-shell, migration-1x: all PASS.

**Decisions**
- Pair numbers in the song: 1 = Main (stored absent), 2 = Out 3–4 … 8; core index = number − 1.
- Fallback in the engine (it knows the device), not the controller; warning once per change of what is missing.
- Banks are created at `prepare` (exact identity with the commit's FX ramps), resynced when created later; a bank
  renders whenever it exists (no idle skip: timelines and LFOs stay in step) and goes when unused + quiet 0.5 s.
- Meter / recorder = whole mix; aux click goes to its pair only (pre-OUT it went to every channel ≥ 3 when > 4).
- The engine always asks the host for 16 channels in realtime (fixes the aux click never getting 3–4 on the Mac
  from a 2-channel start). devhost still caps at 4 (dev tool, untouched).
- Not done: the v6 Edit view (hidden preview) has no Output picker; the iPad stays 2 channels (2.0.x).
- Known limits: a bank built mid-song starts its chorus LFO at its build and does not copy fading reverb units; a
  bank with lofi crackle engaged never goes quiet, so it stays until the lofi stops.

**Merge notes**: conflicts expected with lane KBD in bridge.cpp opHello minor line (KBD 6, OUT 7 → keep 7 and both
caps), engine-api.spec.mjs `song` op line, mock-native MOCK_MINOR/CAPS, sound-settings / surface test counts (KBD 71,
OUT 72 → 74 together), MAC_CHECK (KBD item 18, OUT item 19), test_core2b (identical change).

**Only Ryan's interface can verify**: AUHAL with > 4 channels and the default channel map on his interface (and
multi-stream ones), sound on 3–4 / 5–6 with the effects, hot-plug between interfaces with different counts, CPU on
the Mac (MAC_CHECK step 4 item 21 after the rebase).

## Skeptic (out-skeptic, 2026-11-28)
- [x] S0. Rebase onto origin/v2-native (0967fcbf, KBD merged); regenerate engine-api.json with the tool
- [x] S1. Fixtures 117 cmp vs base build; N-channel ch 1–2 = 2-channel render
- [x] S2. FX fan-out / bank lifecycle / RT safety review
- [x] S3. Own sum render (drone + click on another pair); compressor/ceiling difference
- [x] S4. Fallback (device 16 → 2 mid-song), meters / recorder, aux click change
- [x] S5. rig_apple_audio.c vs Apple docs / TN2091
- [x] S6. Store / UI / Chrome purity / engine untouched
- [x] S7. Gates (full ctest 3 configs + fixtures; JS suites)
- [x] S8. Report native/docs/reviews/out-skeptic.md
- [x] S9. After the 6 h outage: rebased onto 6ab8baf9, all gates rerun (F4, F5 found and fixed): rebase onto origin 6ab8baf9 (94 commits, core touched: rig_engine.cpp,
      resampler_updown.cpp, num/), rerun native gates + fixtures vs new base, ASan, JS gates
Findings (F = must fix, O = open):
- F1 (fixed): a bank's reverb copy held only the active space; the pool brings back an idle space with Reactivate
  (no kernel), which the copy ignored: song A, B, then A again with a layer on Out 3-4 played B's space on 3-4
  (sum error 0.017). buildReplica now parks every space the pool holds (ReverbUnit::installIdle).
- F2 (fixed): a layer reused across a song switch that changes its pair jumped with its ringing note to the new pair
  (MAC_CHECK item said the tail stays). Reuse now also needs the same effective pair.
- F3 (fixed): a bank built mid-session got fresh master compressors (Chromium kernel starts at detector 0 = fully
  compressing, releases over ~0.25 s): the bank's first notes were ducked up to ~20 % (sum error 0.0037 / 0.018
  peak). A copy of a primary that has run >= 1 s starts released (DynamicsCompressor::settle, UnitSpec.settled).
- O1: a bank made after its primaries' ramps started (the drone's pair, sent after the commit) steps to the ramp
  targets: <= 0.3 % of that pair's level for <= 0.8 s, exact after.
- F4 (fixed): setOutputName unclassified for the full remote (MAC_ONLY_HELPERS).
- F5 (fixed): Chrome purity: output-pick.js request + Settings OUT rows built hidden (now inserted when available).
- O2: a bank built mid-session runs its own chorus LFO phase (sound equivalent; sum identity off by the chorus).
