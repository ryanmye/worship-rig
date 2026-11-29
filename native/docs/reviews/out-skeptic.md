# Lane OUT (D42) skeptic review: multiple / configurable audio outputs

Reviewer: out-skeptic (2026-11-28). Branch `lane-out`, builder tip c13b4980, rebased onto origin/v2-native 0967fcbf
(lane KBD merged), then, after the 6 h outage, onto **6ab8baf9** (94 commits of the full remote, incl. core
`rig_engine.cpp`, `dsp/resampler_updown.cpp`, `num/js_tanh.cpp`); every gate below was rerun on that tree. Then a third rebase onto **620512e6** (29 commits: TOUCH2 and remote
hostkit; no non-hostkit core, engine, params or golden change) with every JS gate rerun. Brief: native/docs/lanes/IO-2.0.md "Lane OUT", DECISIONS D42, CONTRACT_CHANGES "OUT".

**Verdict: MERGE** with the out-skeptic commits on the branch (F1–F5 and N1 below are fixed and tested). Nothing
blocks. What is still open is either measured and small (O1, O2), a cost to know about (O3), or only Ryan's
interface can check it (§ Hardware).

## 1. Rebase onto 0967fcbf (KBD)

| File | Conflict | Resolution |
|---|---|---|
| `native/core/src/bridge/bridge.cpp` opHello | minor 6 (KBD) vs 7 (OUT); caps `noteSource` vs `outputs` | minor **7**; both comments; caps `…, getParam, noteSource, outputs` |
| `bridge.cpp` opSong | KBD's `inputs` line vs OUT's `outputs` block | both: `inputs` first (contract order), then the `outputs` block (it replies `{pairs, channels}` and returns) |
| `native/core/src/bridge/schema.cpp` kSong | `inputs` vs `outputs` | both args |
| `native/contract/engine-api.spec.mjs` `song` op | args / order / maps | merged: args `inputs` + `outputs`; order `[…, key, inputs, outputs]`; maps `[…, setLayerInputs, setOutputs]`; reply `'{} \| {pairs, channels} (outputs)'` |
| `native/contract/engine-api.json` | generated | regenerated with `node native/contract/tools/build-engine-api.mjs` at each rebased commit that touched the spec (never by hand); final: **74 methods**, `--check` up to date; contractVersion 1.1.0 (OUT's bump; KBD did not bump) |
| `app/js/engine-bridge/mock-native.js` | MOCK_MINOR 6/7, MOCK_CAPS; `song` handler | MOCK_MINOR **7**, caps `…, getParam, noteSource, outputs, mock`; `song`: KBD's `inputs` copy, then OUT's `outputs` reply |
| `app/js/store.js` slot field validation | KBD `keyboard`/`channel` branch vs OUT `output` branch | both branches, one after the other |
| `test/unit/engine-bridge/sound-settings.test.mjs` | `MOCK_MINOR` 6 vs 7 | 7 |
| `test/unit/engine-bridge/surface.test.mjs` | 71 vs 72 | **74** (63 + 6 + getParam = 69, + KBD 2, + OUT 3) |
| `native/docs/MAC_CHECK.md` step 4 | N5 19 + KBD 20 vs OUT 19 | both kept; OUT renumbered **21** (and the CONTRACT_CHANGES OUT / LANE.md mentions of "item 19") |
| `CONTRACT_CHANGES.md` | end of file | both, OUT after KBD; OUT's "72 methods" → 74 with KBD's |
| `native/core/tests/test_core2b.cpp` | none: identical change (minor ≥ 5) merged cleanly | — |
| `native/core/src/model/model.h` | auto-merged | checked by build |

Third rebase (onto 620512e6): `app/js/store.js` whole-object settings list (TOUCH2's `touchCurves` + OUT's
`outputNames`: both) and the slot-field branch (TOUCH2's `fixedVelocity` merged cleanly next to OUT's `output`),
`app/styles-settings.css` and `CONTRACT_CHANGES.md` (both). MAC_CHECK: TOUCH2 took 23; OUT stays 21.

Second rebase (onto 6ab8baf9): `app/styles-settings.css` (the remote's Allow-request rules vs OUT's pair-name rules:
both kept), `native/docs/MAC_CHECK.md` (N7 took item 22 and left 21 for OUT: OUT's 21 placed before N7's 22),
`CONTRACT_CHANGES.md` (both, OUT after the remote's sections). Hello minor stays 7 (the remote changed none);
engine-api.json `--check` up to date (74 methods).

## 2. Findings

### Fixed (out-skeptic commits)

- **F1 — a bank's reverb could play the wrong space.** `ReverbPool::buildReplica` copied only the active space. The
  pool brings an idle space back with `Reactivate` (no kernel in the command); the copy had no unit in that slot,
  ignored it, and kept the previous space on its pair. Common in a set: song A, song B (other space), song A again
  with a layer on Out 3–4 → 3–4 played B's reverb. Repro `outputs-skeptic` "F1": max |Main + 3–4 − normal| **0.017
  → 7e-7**. Fix: the replica parks every space the pool holds (`ReverbUnit::installIdle`, disconnected, out gain 0).
- **F2 — a reused layer jumped pairs with its ringing note.** SongGraph reuses a strip when instrument and params
  match; output was not part of it, so a pad on Main in song A, on 3–4 in song B (same pad) moved its held / ringing
  note to 3–4 at the switch (MAC_CHECK said the tail stays). Repro "F2": 3–4 peak right after the switch 0.0084 →
  0. Fix: reuse also needs the same effective pair; otherwise the strip retires on its pair like a different
  instrument. All on Main: always equal.
- **F3 — a bank built mid-session ducked its first notes.** A fresh Chromium compressor starts at detector 0
  (fully compressing) and releases over ~0.25 s. The primary went through that at engine start; a bank built later
  (every prepare after the first song) did it again on its own first notes: up to ~20 % quieter for ~0.15 s (sum
  error 0.0037 at a 0.018 peak). The builder's identity test missed it because its bank is built with the
  primaries. Fix: `UnitSpec.settled` (copy of a primary that has run ≥ 1 s) → `DynamicsCompressor::settle()` on
  the master chain's glue and catcher at the attach (Graph's attach calls `setSampleRate`, which resets them, so
  the settle is reapplied once there). Repro "F3": **0.0037 → 7e-7**.
- **N1 — a bank a prepared song needs could be removed before its commit.** The removal check looked only at the
  committed song. Song A (pad on 3–4) → B (Main) → prepare C (pad on 3–4) while B rings out: the bank went once
  quiet and C's commit rebuilt it mid-ramp. Fix: `preparedWant_` until the next commit. Test "N1".
- Doc: the `rig_apple_audio.c` comment attributed to TN2091 things it does not say (see §5); corrected.

- **F4 — merge with the full remote: `setOutputName` unclassified.** The remote's guard (test/unit/remote/
  full-store.test.mjs: every store method is read / forwarded / refused) failed on OUT's new store helper after the
  second rebase. Fix: `setOutputName` added to `MAC_ONLY_HELPERS` (app/js/shared/remote-ops.js, one additive entry:
  it writes a device-local setting, like `setKeyboard` / `setClick`). **Remote session: please note this edit in
  your file.**
- **F5 — Chrome purity.** The builder skipped ui-v6-edit ("covers no file this lane changed"), but its flag-off
  purity compares the whole boot against the base: it failed on (a) the new module request
  `/js/views/edit/output-pick.js` (allowed in the ui-v6 / ui-v6-edit filters, as KBD's `layer-input.js`) and (b)
  the Settings DOM: the Output names row and the click pair select were built hidden in Chrome and the Click output
  control got a wrapper div. Now they join the DOM only once the engine reports output pairs (`placeOutputs`), so
  Chrome's Settings DOM is today's.

### Open (not blocking)

- **O1 — late bank, ramps stepped.** A bank made after its primaries' ramps began (in practice: the drone's pair,
  which the controller sends after the commit; or a live re-route during a fade) steps those params to their
  targets. Measured: drone on 5–6 at gain 0.25: ≤ 1.7e-4 (≈ 0.3 % of the drone's level) for the first ~0.8 s after
  the first commit, then 6e-7. Linear in level, not the compressor (the drone alone shows it). Sending the drone's
  pair before the commit removes it (tested: 7e-7); left as is.
- **O2 — chorus LFO phase.** A bank built mid-session starts its chorus LFO then (builder's known limit). The pair
  sounds the same; only "sum = mix" is off by the chorus difference (not measured on its own: the F1 / F3 tests run
  with the chorus send at 0 for that reason). Not worth copying phase.
- **O3 — memory.** With F1 a bank's reverb holds a convolver state per space the pool keeps (≤ 4; 3.7 / 5.8 / 8.7
  MB each at size 0.3 / 0.5 / 1.0): one extra pair ≈ the Main reverb's memory again, 7 pairs worst ≈ 7× (~240 MB
  with four size-1.0 spaces). The pool's memory trim (`Release`) reaches the copies; the pool's own `bytes()`
  (morning-prep numbers) does not count them. Kernels are shared.
- **O4 — `setOutputs` after a future-`when` commit.** applySongLevel sends `setOutputs` with no `when` after a
  commit; if a commit is ever scheduled ahead (`selectSong(id, {when})`, no caller does today), the old strips would
  be re-routed early. Latent only.
- **O5 — the click on a pair the device lacks** is sent as `'main'` by the shim, so a later hot-plug of a bigger
  interface keeps it on Main until the click setting is touched or audio restarts (same pattern as pre-OUT 'aux').

## 3. Evidence

| Check | Result |
|---|---|
| Fixtures: lane g++ Release `rig_render` vs a **base build of origin/v2-native** (`git archive`, own build dir), `cmp` | **117/117 identical**, against 0967fcbf and again against 6ab8baf9 |
| Fixtures: lane clang++-20 `rig_render` vs the same base | **117/117 identical** (both bases) |
| `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` | empty |
| `git diff origin/v2-native...HEAD -- app/js/engine` | empty |
| N channels all on Main = 2 channels | builder: 8 ch memcmp; out-skeptic: **16 ch with drone + click + a second song, memcmp ch 1–2, ch 3–16 = 0** |
| Sum = mix, layers Main / 3–4 + drone 5–6 + click 7–8 | 6e-7 after 1 s (O1 before) |
| Device 8 → 2 channels mid-note | sum = mix before / after (4.8e-7: the bank's tail folds into Main, the strip moves), 3–4 = 0, one `output` warning, bank removed once quiet, last 0.1 s silent |
| ctest g++ Release (-Werror) | on 0967fcbf: 105/105; on 6ab8baf9: **113/114**, `unit.core3` tick gap 65.7 ms > 65.4 ms bound at load ~4 (another agent), then **3/3 PASS run alone** at load 0.4 (13 golden skipped: no Chromium refs here; CI runs them) |
| ctest clang++-20 Release (-Werror) | 0 warnings; on 6ab8baf9 **113/114**, `unit.core3` long-gap 206 ms > 100 ms under load, **2/2 PASS alone** |
| ctest ASan+UBSan (RelWithDebInfo, golden excluded) | **101/101**, 0 sanitizer reports (6ab8baf9 tree) |
| `outputs` + `outputs-skeptic` (g++, final) | 15/15 cases, 41437 assertions |
| JS gates | all PASS on 9edd5725 (§6) |
| CPU per extra pair (builder's bench, this box, loaded) | +27–32 ms per audio second per pair over 26–36 ms Main-only (≈ 2.7–3.2 % of one core per pair) |

Expected difference once the master dynamics act: each pair has its own glue compressor, catcher and clipper, so
"pairs summed = mix" holds only while the master chain is linear (below the glue threshold, −24 dB at Comp 1, soft
knee). Loud passages compress each pair on its own level, not the sum: the sum is then louder than the one-chain mix
(less gain reduction), and a 3–4 feed into FOH is limited separately from 1–2. That is the intended behaviour (each
pair a full master chain), not a bug.

## 4. FX copies (item 2)

- Fan-out (`Model::send`): every Param*, module op and detach for Reverb / Delay / Chorus / Lofi / MasterChain is
  copied to each live bank in the same frame, copies queued after the primary; Owned payloads cloned first
  (`ConvUnit`, `LofiState`; no other FX Owned exists, so `bankMissed` stays 0). No path bypasses `Model::send` for FX
  (`perform.cpp:320` and the click service send non-FX commands).
- Preset switches / reverb IR swaps: AttachKernel (cloned) and Reactivate / Release / Feed / SetPredelay (fanned);
  with F1 the copy has every slot the ops refer to. Tempo-synced delay: setTempo → Delay.applyAll → params, fanned;
  a new bank gets `delayResync`. Lofi: Apply payload cloned; resync `lofiApply`.
- Copies made mid-song: params step to their last target (`fxParamLast_`; O1), chorus phase (O2), compressors (F3).
- Removal: only when no committed slot / drone (N1: or prepared song) uses the pair and the bank's output peak has
  been < 1e-6 for 0.5 s (−120 dBFS), rechecked every 0.5 s; a retiring strip still sounding keeps it. A routing to
  the pair provisions it again (attach queued before the OutputPair, FIFO), and a pending check is void by
  generation, so it cannot race a new note: a strip only plays on a pair whose bank is live (`livePair`), else Main.
- Realtime: the graph's new buses are fixed arrays (43 × 1 KB), no allocation or lock on the audio thread; banks
  detach through the existing garbage path; `settle()` is two stores. With no bank the per-quantum cost is a 35-
  pointer scan.

## 5. Mac host (rig_apple_audio.c)

- Opens `min(req, device channels)` (req = 16 in realtime), at least 2, client format N non-interleaved Float32 on
  the AUHAL input scope of element 0, no channel map; the render callback hands `mNumberBuffers` (≤ 16) planes to
  `rig_render`, which zeroes channels past the core's count. Null sink and iPad stay 2. Swift passes the core's
  channel request through unchanged.
- TN2091 (developer.apple.com technote) states that AUHAL flattens a device's streams into one de-interleaved
  stream and that the default channel map is i → i (its Table 5); its examples are input-only. It does not say that
  device channels beyond the client's stay silent: that is how the 2-channel client already behaved on 4+ channel
  interfaces. Multi-stream devices should work by the flattening; nothing here was run on a Mac.
- Behaviour change for every multichannel user, routed or not: Rig now opens up to 16 channels instead of 2.

## 6. Gates (final tree)

Native (tree 154c7383 / edf33f7a; later commits change only app/js, tests and docs):

| Gate | Result |
|---|---|
| fixtures g++ / clang++-20 vs base 6ab8baf9 | 117/117 / 117/117 identical; fixture folders clean |
| ctest g++ Release | 113/114 in the loaded full run (`unit.core3` 65.7 > 65.4 ms), 3/3 alone at load 0.4 |
| ctest clang++-20 Release, -Werror | 0 warnings; 113/114 loaded (`unit.core3` 206 > 100 ms), 2/2 alone |
| ctest ASan+UBSan | 101/101, no reports |

JS (`tools/cloud/gates.mjs`, PLAYWRIGHT_BROWSERS_PATH=/root/.cache/rig-pw): shell-unit, unit, settings, edit-v2,
native-shell, migration-1x, ui-v6-edit, ui-v6, remote: **all PASS** on 02ce4e0c (on 6ab8baf9) and again on
**9edd5725** (on 620512e6). Native was not rerun after the third rebase: upstream changed only hostkit files this lane
does not touch (RESUMABLE "Gate scope"); the fixture folders are clean.
`git diff origin/v2-native...HEAD -- app/js/engine`: empty.

## 7. For Ryan, in plain terms

- With an interface that has more than 2 outputs, Rig now always opens all of them (up to 16), even if you never
  route anything. Please check first that, with nothing routed, the music still comes only out of 1–2 at the same
  level (MAC_CHECK step 4 item 21, first bullet).
- Each output pair gets its own effects *and* its own master compressor / limiter. When it's loud, a pad on 3–4 is
  compressed on its own, not together with the band mix on 1–2. Is that what you want for "Pads to FOH"? (The
  alternative, one shared compressor, is not possible with separate outputs.)
- Memory: each extra output pair in use costs about as much memory as the Main reverb (a few MB to ~35 MB,
  depending on the spaces your songs use) and about 3 % of one CPU core on this box.
- The first time you set the drone to another output, its reverb level may be off by a fraction of a percent for
  under a second. Inaudible as far as we can tell.

## 8. Only Ryan's interface can verify

AUHAL with N > 4 channels and the default map; multi-stream interfaces; an interface whose main pair isn't 1–2;
sound on 3–4 / 5–6 with the effects; hot-plug between interfaces with different channel counts; CPU on the Mac;
the F2 / F3 behaviour by ear (MAC_CHECK step 4 item 21).
