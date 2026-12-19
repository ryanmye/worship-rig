# MONO skeptic review (2026-12-02)

Lane MONO: a mono line whose held voice was stolen retriggers on the next legato note, as the web engine (1.x) does.
Reviewed at builder tip 8cc3a0c2 on origin/v2-native f8ac9111 (unmoved at the end of the review, so no rebase).
Skeptic commits on top: see "Fixes made".

**Verdict: MERGE** (with the skeptic commits, already on `lane-mono`). The fix is right against the oracle in every
case I could build, realtime-safe, and bit-identical for the 117 older fixtures. The one real defect was in the
golden tooling (stale tier summary in the manifest and the README), fixed here.

## 1. Correctness against the oracle (audio.js, read only)

`_monoSwitch(sc, target, t)`: glide only if `cur && cur.voice && cur.voice.state === 'held' && inst.legatoTo`;
otherwise `_fadeVoice(cur.voice, t, 0.03)` (if any), `_armSlot`, `inst.noteOn(target.sn, target.v, t)`. JS voice
states: `held` → `released` (releaseAt) / `killed` (kill, fadeOut: steals, re-strikes, panic) → `dead` (last source
ended). Native `VoiceState {Free, Held, Released, Killed}` maps 1:1 (Free = dead).

- **Which instruments take the new path.** `hasLegato(kind)` = `inst.*` minus sampler and test: synth.js
  (`SynthInstrument`), synth-extra and organ (both `XHost`). All three override `holdsVoice` with
  `VoicePool::holdsNote`, so there is no instrument where the legato path still assumes the voice exists. The sampler
  has no `legatoTo` in JS either (sampler.js `SamplerInstrument` is not an `InstrumentBase`); native keeps its
  fade-and-strike branch, whose `FadeNote` on a stolen voice is a no-op, the same as the new path. The drone is not a
  slot instrument and has no mono. `TestInstrument` keeps the default `true`, unreachable through `hasLegato`.
- **Held vs sustained.** Native has no pedal state in the instruments: Perform keeps a pedal-held mono note by not
  sending NoteOff (`M.pedalHold`), so the voice stays Held, as JS keeps it `'held'` (`pedaled` / `pedalHold` are
  Perform-side in both engines). `Held` is the right test; a "sustained" state would not exist to count.
- **Voices that end on their own.** Native frees a voice only when all its sources have stopped (`tick()` after
  `sourcesFinished()`), and stops are set only by release / kill, the same rule as JS `dead`. Both strike there.
- **Velocity and level.** The strike uses the target's `vel` (aux bits 16..23) and touch-curved level (`f.a`, with
  sendNote's `1e-30` floor), as JS `noteOn(target.sn, target.v)`. `mono-stolen-voice` strikes at vel 110 after a
  vel-100 line and matches the web render at 3.9e-7.
- **The retrigger's 30 ms fade is skipped** on the strike path. The documented reasoning holds: the voice is already
  Killed and fading with the 20 ms steal fade; JS only re-ramps it (τ 4.3 ms instead of 2.9 ms from its current
  value). The difference is below −60 dB 20 ms after the steal and inaudible before that (both are gone in ~30 ms).
- **Order within one instant.** JS decides at call time with the state its earlier calls left. Native decides at the
  command's frame; commands of one frame apply in `seq` (post) order, and a steal happens when its NoteOn is applied,
  so a steal posted earlier at the same or an earlier frame is seen. Equivalent for in-order input.
- **"Held voice of `from`" is by note, JS's by identity** (the builder's documented edge). I looked for a reachable
  case: another Held voice of the same sounding note on that instrument that is *younger* than the stolen mono voice
  (an older one is stolen first by both the cap and D4). The same physical key can't make one (a duplicate note-on
  releases first), so it needs mono turned off and back on **and** a transpose / octave change while keys are held,
  then a steal. Not reachable in normal playing; acceptable as documented.

**Golden renders of extra sequences, native vs web** (fixtures written for this review, rendered with
`render.mjs --golden-dir` into scratch, not committed). Each uses slot 0 synth-extra `808-sub`, slot 1 synth.js
`sub-bass`, slot 2 organ `gospel`, all mono, `webPolyphony`, tap `fx.sum`:

| sequence | what it checks | native g++ vs web max\|diff\| | exact tier |
|---|---|---|---|
| pedal: 45, pedal down, 45 up (pedalHold), mono off, 16 keys steal 45, mono on, 45 again, 43, back | pedalHold switch to the **same** key on a stolen voice strikes; then legato | 1.66e-6 | pass |
| run, sub-bass glide 0: after the steal 43 / 41 / 40 at 50 ms, back up to 45 | fast run: 43 strikes, the rest glide; glide time 0 | 1.66e-6 | pass |
| steal-released: as the fixture, but 3 poly keys released before the 16th | the cap steals a **released** voice first: the mono voice survives and 43 must glide, not strike | 1.66e-6 | pass |
| highest: mono highest, 48 above the stolen 45 | highest mode, organ included | 1.66e-6 | pass |

Goertzel on the web renders confirms each sequence does what its row says (45 at 110 Hz drops ~80× after the steal
and comes back at the strike; in steal-released it survives at 8.6e-3 and 43 follows). `promote.mjs` would promote all
four to exact. The organ makes the residual 1.7e-6 (the shipped fixture, without organ, is 3.9e-7).

New unit tests (commit 0ac7dc58): `unit.perform` "MONO (mono-skeptic): a pedal-held mono note the cap stole strikes
when its key is pressed again" (fails with the pre-MONO `perform.cpp`: 2.5e-4 against 3.3e-3; checked by building
with `c.sub = 0`), and `unit.bridge` "test-only ops ... are unknown without RIG_FLAG_TEST_API".

## 2. Realtime safety

- `VoicePool::holdsNote`: one pass over `Capacity` metas, const, no allocation, no lock. It runs once per mono switch.
- `graph.cpp`: `asInstrument()` (virtual, no RTTI), a stack copy of the `Command`, the same `u->apply` and
  `limitVoices(u, frame)` as a targeted NoteOn. `unit.voice-limit` "MONO: LegatoTo kLegatoOrStrike ..." checks
  `rtAllocs == 0` and that the limit runs after the strike (the struck note takes the oldest pad, steals 1 → 2).
- **aux packing.** All fields are `uint32_t`; `from` / `to` are `sn & 0xff` (sn is 0..127 after Perform's range
  check), vel is `std::clamp(vel, 0, 127)` in bits 16..23; the decode masks each byte. No sign or overflow path.
  `instrument_apply.cpp`'s plain `LegatoTo` decode reads bytes 0 and 1 only, so the velocity byte can't leak into it.
  `f.a` is unused by `legatoTo` (it reads `f.c`).
- The plain legato path stays without a limit call, as before (no voice is added).

## 3. The test-only hook `__webPolyphony`

- Reachable only with `RIG_FLAG_TEST_API`, twice checked (`handle`'s `testThrow` gate before `findOp` / validate, and
  `dispatch`). Without the flag it is `unknown-op`, like `__throw` (new `unit.bridge` case).
- Nothing sets the flag outside tests and `fixture_runner.cpp`: `rig_config_init` zeroes the config, the Swift host
  (`RigHost.swift createEngine`) sets mode / profile / dirs / callbacks only, the hostkit and devhost set no flags.
- It is compiled into release builds and inert there. Like `__throw` it is accepted in realtime mode if a host did
  set the flag (the `rig_test_*` C hooks also require offline mode); no host does, so I left it.
- Not in `native/contract/engine-api.json` (no op, no error code), so `contractVersion` 1.1.0 is right and the
  conformance test (it walks the contract's ops and error codes) has nothing to list. The fixture runner sends it with
  `postSkippable`: an engine without the op renders with the D1 caps, steals nothing, and the fixture then fails its
  exact tolerance loudly (1.8e-1), so a skip can't pass silently.
- Nit (not changed): `setPolyphony` after `setWebPolyphony` overwrites the caps of attached instruments with the D1
  value (it sends `VoiceCap` to all slots). No fixture or test does both. `voiceCapFor` compares with a literal
  `"inst.sampler"` instead of `kKindSampler`.

## 4. Bit-identity and the new fixture

- **Provenance of the base renders.** I built my own base from `f8ac9111` (`git archive` of `native/core`,
  `native/contract`, VERSION; `edbead5c..f8ac9111` changes only a NOTICE file under `native/core`), rendered the 117,
  and they are `cmp`-identical to `/home/claude/scratch/mono/base-renders`. So those renders are the base.
- Lane g++ renders: 117/117 `cmp`-identical to the base; 118/118 identical to the builder's `gxx-renders`; clang-20
  renders 118/118 identical to g++.
- `mono-stolen-voice` is `exact` (`tolerance.maxAbsDiff` 2e-4, statistical fallback kept), `tier.promotedFrom:
  statistical`, listed in `golden.t14`. `ctest -R golden.t14 -V`: `mono-stolen-voice exact 3.91e-7 ... PASS`. The
  manifest's fixture definition equals `fixtures.mjs` (all 118 deep-equal); the 117 older entries are deep-equal to
  base and in the same order.
- **Defect found (fixed, 17929437):** `promote.mjs --apply` updated only `tiers.exact` / `tiers.statistical`. The
  promoted fixture kept counting in `tiers.exactIfPrngPorted` (4, is 3) and in `statisticalRmsDb.max` (1.53, its
  fallback; is 1.49), and `tiers.mjs` printed both into the README: "4 become exact once their PRNG streams are
  ported; 4 cannot", while the table under it lists 3 and 5. `tierSummary` now lives in `analysis.mjs` and
  `promote.mjs` recomputes the whole summary; the manifest's `tiers` and the README table are regenerated (the base
  manifest's summary equals `tierSummary` of its fixtures, so the move changes nothing else).
- COVERAGE.md: the only changes are the new fixture's rows (118 / +1 in noteOn, setParam, mono, multi-slot, synth, tap,
  `slots.<i>.gain` / `.mono` and the three `returnGain` rows, because it sets `fx: NO_RETURNS`). Nothing unrelated.

## 5. Docs

- Release notes: the mono line is gone from "Things you might notice"; the other two items stay. Right.
- MAC_CHECK 20a: no collision with the Mac session's METER item 31 (ORCH-STATE 14:50Z). 20a sits after item 20 like
  19a / 19b, which breaks SESSIONS.md's "take the next free number" but avoids the clash; fine for a one-off. Fixed
  (f8ad4dcd): it said "Mono: lowest" / "Mono: highest", which the app never shows; Edit says "Single note (lowest)" /
  "(highest)". The lead variant now says to press a higher key. Settings › Sound › Total voice limit 128 exists.
- BACKLOG 2.0.x and E2-triage: the T14 item is struck through with the lane and Ryan's date; the "audio path" line
  keeps the tape lead. Correct.
- CONTRACT_CHANGES "MONO" and INTERFACE_LOG MONO-1..5 match the code.

## 6. Gates (native core changed: full set)

Fresh build dirs under `/home/claude/scratch/mono-skeptic`, ccache, `-j2`, one heavy job at a time.

- g++ 13 Release, builder tip 8cc3a0c2: ctest **123/123** (13 `golden.*` compared). With the skeptic tests:
  `unit.bridge`, `unit.bridge-conformance`, `unit.perform`, `unit.voice-limit` pass.
- clang++-20 Release `-Werror` (skeptic tip): 0 warnings, ctest **123/123**.
- g++ ASan+UBSan (skeptic tip): ctest 122/123 in the full run, no sanitizer report; the one failure was
  `unit.hostkit-remote-server` (`took >= 150`: 146 ms, a long-poll timing bound, hostkit untouched by MONO) while the
  NITS builder held the load at ~4; it passed twice alone.
- Fixtures: 117/117 `cmp` vs base; new fixture exact (3.91e-7); `git status --porcelain native/golden
  native/core/tests/fixtures test/fixtures` empty.
- Web golden reproducible: `render.mjs --out <dir> --only mono-stolen-voice` again, compare: exact 3.91e-7, PASS.
- JS: shell-unit 498/498; unit 1189 tests, 1145 pass, 0 fail, 44 skipped.
- `app/js/engine`: unchanged (`git diff f8ac9111 -- app/js/engine` empty).

## 7. For Ryan

- Nothing blocking. One observation about D4 itself, not this lane: a bass line's voice stays the oldest held voice
  while it glides, so under a full voice limit it is the first to go again. With MONO the next bass key brings it back
  at once (before, the line stayed silent); MAC_CHECK 20a is the hands-on check.

## Fixes made

- 17929437 `promote.mjs` recomputes the whole tier summary; manifest `tiers` and README tier table corrected.
- f8ad4dcd MAC_CHECK 20a uses the app's labels.
- 0ac7dc58 two unit tests (pedal-held stolen mono note; test-only ops need the flag).
