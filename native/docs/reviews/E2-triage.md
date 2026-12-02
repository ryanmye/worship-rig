# E2: 2.0 leftovers, triage of BUILD_PLAN "Open items by owner" (builder, 2026-12-01)

Scope: both "Open items by owner" lists in `BUILD_PLAN.md` ("UI wave + CORE1 / CORE2 results" and "CORE3 + MACFIX
results") and "Orchestrator-only items", engineering items only. Skipped: the "Ryan / Mac" hands-on items and the
chart lanes (closed, or Ryan's design pass). Each item was checked against the tree at `c3466aec` (code read, grep, or
a test) before it was fixed, moved or closed. "Moved" = added to `BACKLOG.md` "2.0.x: engineering leftovers (E2
triage)" with the reason given here. Commits are on `lane-e2`.

Totals: **10 open items fixed** (plus the 3 flaky tests), **6 already closed or tracked elsewhere**, **20 moved** to
2.0.x (some rows group several nits), the orchestrator-only items listed, not triaged.

## Fixed in E2

| item (source) | still applied? | action | commit |
|---|---|---|---|
| CORE3 builder item 2: decode workers at utility priority, sampler `prepare` stretches on a busy box | yes: every decode worker lowered itself (CORE2A); a switch's decodes waited behind a running preload / re-warm decode | `ThreadPool` gets a switch lane: one more worker at the default priority that takes only priority-0 (song switch) jobs, as BuildWorker's lane 0 (CORE3). `post` notifies all. Test `samples_cache` "worker pool (E2, ...)": with the only utility worker blocked by a re-warm job, a switch job runs at once and a preload does not jump onto the switch lane | `3b598db9` |
| CORE2B N2: a path the core refuses (`unknown-param`) is re-sent on every read | yes (`_askParam` kept nothing on an error) | the shim mirrors the refusal as a confirmed `undefined` until a write / commit for that path; test in `get-param.test.mjs` (fails without the fix: 2 `get param` instead of 1) | `179add35` |
| CORE2B N3: `readParam` re-parses the whole catalogue JSON per `slots.<i>.params.*` read | yes (`catalogueDefault` parsed and freed it each call) | parsed once (function-local static, read-only after init) | `3b598db9` |
| CORE1 open 1: ENGINE_CONTRACT's sleep line lacks the restart-while-asleep wake | yes | the line records it: native emits `state {sleep:'awake', wakeMs, queued:0}` before `running`, the controller's `onEngineSleep` runs, the wake counts in `audioWakes`; the web engine resets silently. Accepted divergence | `55f061cc` |
| `shared/hotkeys.js` "schema stays 1" comment | yes (store is SCHEMA 2 since UIA) | comment says it is an optional field that needed no bump | `55f061cc` |
| MACFIX N2: `synth_dispatch.cpp:6` comment; `test_synth` restores the hook only on its normal path | yes, both | comment names the test override; the test restores through an RAII guard | `3b598db9` |
| MACFIX N1: `check.sh`'s `${ngold:-?}` never fires | yes (`grep -c` printed 0 when `ctest -N` failed) | `?` when `ctest -N` fails; checked with a missing tree (`?`) and `bash -n` | `e5964229` |
| D4 R8: `kVoiceLimitChoices` unused; tracked build logs | constant yes; the logs were already untracked | constant removed (the choices are the contract's `config {voiceLimit}` enum); INTERFACE_LOG E2-3 | `d9cb2fed` |
| Settings review item 5: the themes suite rewrites the 7 `coverage-*.json` timestamps | yes | a run that finds the same coverage leaves the file alone | `890eab63` |
| Orchestrator: prune leftover review build dirs | `build-ui-*`, `build-uicsk*`, `devhost/build-ui` were already gone; CORE3's `native/core/build-int{,-clang20,-asan,-tsan}` and `native/devhost/build-int` (1.6 GB, ignored, untouched since 2026-11-24) were in the main worktree | deleted (untracked build output only; `git status` clean before and after) | (no commit) |
| Flaky: ui-v6 / ui-v6-edit flag-off purity | see CONTRACT_CHANGES "E2: leftovers" | Settings fills the MIDI-clock list at build time; purity waits on `midiReady()` and leaves out MIDI port lists | `196e486b`, `e0dc03b6` |
| Flaky: chart contrast tests; native-shell `files-download` | see CONTRACT_CHANGES "E2: leftovers" | test-side settle; handOff anchor attached + marked, probe reordered, Swift polls | `e0dc03b6`, `0f3c806b` |

## Already closed (nothing to do)

| item (source) | evidence |
|---|---|
| T10 Apple shell "never launched"; SHELL.md follow-ups unbuilt | CI `mac-check` launches the app and runs the 49-check self-test on every push (green at `c3466ae`); `RigLifecycle` (memory pressure), `RigNavigation` (WebContent recovery, external links), E5 (library migration) are built. Device behaviour stays on the Mac / iPad list |
| UIC O5: `swell()` decides from its own `swelling`; `clickStop()`'s optimistic `running:false` has no expiry | the first half closed by CORE2B (tick `runtime.swelling`, reconciled in `bridge-engine.js`); the second by reading: `Metronome::stop` emits the `click` state whenever it stops something, and a stop with nothing running leaves the shim's `false` right |
| T11 / T15 O5 `pendingEnded_` (32 entries) | `kMaxPendingEnded = kVoiceSpare` in `synth.h` and `synth_extra_host.h` ("one per spare slot, none dropped") |
| CORE1 open 3 / CORE3 `runtime_preload` flake | closed by Lane F1 (BUILD_PLAN says so) |
| CORE2A O2, ui-core read races | closed by CORE3 and E3 (BUILD_PLAN says so) |
| eq `L-21` | pre-existing and documented (CONTRACT_CHANGES "l20-l21"); not an E2 item |

## Moved to BACKLOG 2.0.x

| item (source) | still applies? | reason to move |
|---|---|---|
| CORE3 O6: the first `cache estimate` held the loop 148 ms | not reproduced | the estimate path is in-memory only (patch parse, registry lookups, map reads; no I/O, no decode); one 148 ms sample against 25 ms at most in the CORE3 integrator's 742 estimates. Needs a profile on a loaded box before any change |
| CORE3 builder item 3 (T15): a drawbar change rebuilds 8 PeriodicWaves (~60 ms) on the control thread | yes (not measured) | moving the build off the control thread is a T15 design change (BuildWorker lane, a hand-over at commit); measure on the Mac first |
| CORE2A O3: `prepare` also waits for reused sampler slots still loading | yes (`samplerLoadKeys`) | changes `prepare`'s settle set against 1.x; reachable only when switching to a song that reuses a still-loading sampler; the cost is a delay |
| CORE2A O4: a load finishing after a commit whose `when` is ahead reaches the old unit | yes | unreachable from the shim (it commits without `when`, after the settled reply); a raw bridge client only |
| CORE2A O5: `ThreadPool::pending()` overcounts re-posted copies | yes | nothing in production reads it; the count's meaning is now written in `decode_pool.h` (E2-1) |
| CORE1 open 2: `setEpochSource` never set on the realtime cache | yes (no caller) | safe by reading (release sites run on the control thread after the audio thread handed the old table back); a test needs an eviction-under-playback harness |
| CORE2B N1: absent `release` reads `null` (web) vs `undefined` (bridge) | yes | no caller reads it; the contract text says `undefined` |
| CORE2B N4: `rig_test_query("getParam:...")` reads the Model off the control thread | yes | test-only hook, the same as `getState` |
| UIA O4: wiring strip columns vs the scrolling tab row (slot counts other than 4) | not re-measured | cosmetic, today's Edit (v6 Edit is the 2.0 direction) |
| UIA O6: Edit at 820×1180 overflows sideways | not re-measured | pre-existing, cosmetic, today's Edit |
| T14 follow-ups: ~~monoSwitch legato on a stolen voice~~ **fixed for 2.0 in lane MONO** (Ryan 2026-12-02; CONTRACT_CHANGES "MONO: mono line after a stolen voice", fixture `mono-stolen-voice`); tape realtime lead 20 ms vs JS | yes (tape lead) | audio-path change; needs its own fixture / parity check |
| W3B: wash `SetFeedback` sent at `frameOf(t)` | yes (`model/wheels.cpp` 214) | audio timing change; fixture check of its own |
| T16 O4: `DroneUnit::later` drops a payload past 64 per quantum | yes (worst constructible ~34) | unreachable today; a stat or `static_assert` with the next drone touch |
| T05 `LofiUnit` drops a state past 32 applies per quantum silently; T05 R4 / R5 | yes (`garbage_[32]`, no counter) | unreachable; next lofi touch |
| W3A R5: `user:` samplers, a key missing from the new song is not reset | yes | My Samples param edge; needs a parity case |
| T06: `BufferCache::protect` of an empty list = "no protection" (JS: empty Set) | yes (`keys.data()` of an empty vector may be null) | only an empty switch (no sampler on either side), where protection has nothing to protect |
| T11a: bit-exact custom PeriodicWave (then promote `chorus-fast-deep-noise`) | yes | a fixture-tier change; its own lane |
| CORE3 O2 follow-up (16-strip switch gap 47 of 50 ms), CORE3 O4 (two same-rate banks), CORE3 O5 (build key leaves out the seed) | yes | O2 only "if CI trips it" (lane-core3f handled the CI flake); O4 / O5 the review said leave |
| mackit O4: two `check.sh` runs share one build tree (no lock) | yes | Mac-only script that cannot run here; runs are serialised by the push agent; a lock needs stale-lock handling tested on the Mac |
| CORE1 open 4: `probe.null.cold` devhost ctest; T15 note 7 (idle organ rotary skip: changes output after the tail); T17-style fixtures (pedalHold fade with a live pedal-up, T02 #3, T05 R3) | yes | orchestrator decisions / fixture lanes |

## Orchestrator-only items (listed, not triaged)

R22 / V11 (addressed by the CI `goldens` job), R24 (`third_party/chromium/LICENSE` is present; `third_party/README.md`
still says "master" for dr_libs and pffft, no commit hashes), R33 (ARCHITECTURE §8.2 tolerances), R34 (3 lines > 120
outside core), the ARCHITECTURE §3/§5 rate-change rebuild list, removing the builtin units, T04 finding 2
(`rt::RenderScope` note), follow-up fixtures T02 #3 / T05 R3. These are the orchestrator's by BUILD_PLAN's own
heading.
