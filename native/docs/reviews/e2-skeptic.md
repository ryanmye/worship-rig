# E2 skeptic review (lane-e2, 2026-12-02)

Reviewed `lane-e2` at `2216e8cf` on `origin/v2-native` `c3466aec`. At the end of the review the branch was rebased
onto `e863ce29` (the reserve follow-ups and N6b importer work). The only conflict was the appended `CONTRACT_CHANGES`
log, and both sides were kept. The whole lane diff was read (30 files). Every check below was rerun independently:
own build dirs, own base renders, own logs (`/home/claude/scratch/e2sk/`). The box restarted once, during the JS
gates; `gates.mjs` resumed from where it stopped.

**Verdict: MERGE** (after the `e2-skeptic:` commits on this branch). The three flaky-test fixes target real causes
and mask nothing material. The core changes are sound and byte-neutral. The triage is accurate row by row, but the
BACKLOG summary line "none of these is user-audible" was wrong for three items. That line is corrected, and the three
items are listed for Ryan below.

## Fixes made in this review (`e2-skeptic:` commits)

| id | what | why |
|---|---|---|
| S1 | `RigSelfTest.swift` `filesProbe`: one quiet second (no navigation) after the two anchor clicks, before `samePageAfter` / `stillRecording` are read | E2's reorder moved the 1 s wait (the page load's) in front of the anchors, so both after-reads ran in the same tick as the clicks. A click that turned into a main-frame load could not show up there: it commits, and stops the recording, later. Before E2 the anchors had that second. Unit test `selftest-scripts` still 22/22 |
| S2 | ui-v6 / ui-v6-edit / chart purity: leave out only the **port** options of `select.st-midi-input` (`:not([value="first"]):not([value="all"])`) | The E2 cut dropped every option of the input list, but only the port rows vary. "First keyboard" and "All inputs" are compared again (2499 elements compared, against E2's 2497) |
| S3 | `BACKLOG` "2.0.x: engineering leftovers": the "none is user-audible" line is replaced by the three audible items | see "Items for Ryan" |
| S4 | `samples_cache` switch-lane test: with the lane idle and only the preload queued, wait 100 ms and check that the preload has not run, before the switch job is posted | Mutation "the switch lane takes any priority" failed the E2 test in only 4 of 5 runs (it depended on wake order). It now fails 5 of 5. The unmutated test cannot false-fail here: it only checks that something did *not* happen |
| S5 | chart `U7b migration`: after `setUiV6(false)`, wait until today's chart has mounted (`views.chart` non-null, not v6) before reading `state()` | Seen in chart run 2 of 3 under the hog: `views.chart` was still null (main.js shows a stub toggle until `loadChart` mounts), so `TypeError ... 'state'`, and 19 later tests cascaded. This flake predates E2: the E2 builder saw its sibling once, "`setPlacement is not a function`". It is a test race; the app is fine |

## 1. The flaky fixes

**1a. Purity, `select[setting-midi-clock]`.**
- *App change:* `populateClock()` now runs at Settings build time, beside `populateMidi()` as before.
  - Behaviour-neutral, confirmed by reading: `settingBinds` are applied only on `open()` and on store changes, and
    `open()` calls `populateMidi()` and `populateClock()` itself.
  - `controller.midiOutputs()` is `midiClock.outputs()`, which is safe before MIDI answers (an empty list, so the
    select shows "Off").
  - Before the change, a Settings view that mounted after MIDI answered kept an empty clock select until it was
    opened. The fix makes every path equal to `open()`.
- *What the exclusion can hide:* only a flag-off change in the *number* of `<option>`s in those two selects. The
  shape compares tag, id and testid, and options have neither id nor testid. The selects, their rows and every other
  element are still compared.
  - After S2, only port rows and the clock list are left out.
  - The clock list must stay excluded while the purity base predates E2: there the list can be empty.
  - Once E2 is on `v2-native`, it can narrow to `option:not([value=""])`. That is a follow-up, not a blocker.
- *Runs:* 2 busy loops, `UI6_PURITY_BASE=origin/v2-native`, flag-off purity only, the S2 selector.
  - ui-v6: **5/5 pass**.
  - ui-v6-edit: **5/5 pass**.
  - Each compared 106 requests and 2499 elements.

**1b. Chart contrast (`showTheme` / `settleTransitions`).**
- Waiting cannot hide a real failure at rest: waiting longer only moves the reading towards the resting colour, and
  the resting colour is what the 4.5:1 rule is about. The failing values (1.34, 1.56) were mid-transition.
- `showTheme` throws when the theme does not land (`current !== id`, e.g. a light sibling) or when transitions are
  still running after 5 s. So it fails loudly; it never silently measures something else.
- Two minor weaknesses, neither one hides a failure:
  - `settleTransitions`' return value is ignored in the C-SHIP toggle test. A timeout there reads mid-way, which
    gives a false *fail*, never a false pass.
  - Switching through `settings.theme` writes the store. The stored theme is restored afterwards.
- *Final colours, verified:* a temporary probe (not committed) made `settleTransitions` snapshot
  `color` / `background-color` / `border-top-color` of every element, wait 1 s and compare.
  - The first version keyed elements by index and tripped on DOM churn (an element inserted mid-wait).
  - The fixed version compares the same element objects. Two full chart runs under 2 busy loops: **47/47 each, 0
    colours moved** in any of the three contrast tests. So the values the tests read are the resting colours.
- *Runs:* full chart suite under 2 busy loops.
  - Before S5: 47/47, 28/47 (the S5 flake, not contrast), 47/47.
  - With S5 (the two settle-check runs above): 47/47, 47/47.
  - The contrast tests passed in every run where they ran.

**1c. `files-download`.**
- *Loop and double download:* none.
  - `handOff`'s anchor is marked, so `onClick` returns before `preventDefault`: one WebKit download, no re-entry.
  - The original click was `preventDefault`ed, so it does not download.
  - `files.test.mjs` drives the real listener with an attached copy: one copy, read once, removed afterwards.
- *Chrome and Electron:* unaffected. `native-shell/*.js` is injected only by the Apple shell (`RigShellScripts`);
  `main.js` checks `rig.shell === 'native'`.
- *Native:* the marker attribute only lets an anchor reach WebKit's own download, which is the intended fallback.
  It can bypass nothing sensitive.
- *Swift probe change:* sound in principle. The failure mechanism (a second main-frame navigation while the
  download's policy is pending) is plausible, and polling for 5 s is strictly more lenient than a fixed 1.5 s.
  Fixed S1 (the after-reads had lost their window).
- **mac-check watch item:**
  - In the next CI `mac-check` runs, `files-download` should report "N of N bytes" in most runs, not "0 of N".
  - `files` and `files-recording` must stay green.
  - If `files-download` still warns in more than 1 of 4 runs, then WebKit drops a blob: `<a download>` that a page
    script clicked: an attached-anchor click is not the cause. Then look at `RigNavigation`'s `.download` decision
    for blob: URLs.
  - Unverifiable on Linux.

## 2. Core

**`samples/decode_pool` (switch lane).**
- *Thread safety:*
  - The new lane uses the same mutex and condition variable as the other workers. Its wait predicate reads `q_` only
    under the lock.
  - `stop_` is honoured: the destructor's `notify_all` wakes it, and `join` covers it because it is in `threads_`.
  - Job bodies are unchanged (claim by `exchange`, mailbox under `mailM_`). The only new property is one more job
    running at a time, which the claim protocol already allows (n was 1–2).
- *Deadlock:* none. No lock is held while a job runs, and the jobs take no pool lock.
- *Lost wakeup:* `notify_all` is needed and correct. With `notify_one`, a priority > 0 post could wake only the
  switch lane, and the job would sit queued.
  - The mutation (`notify_one`) is **not** caught by the test (5/5 pass): the wake order is not controllable.
  - The fix is right by reading. Noted, not blocking.
- *Starvation:* the switch lane takes only priority ≤ 0 jobs, and only when such a job is at `begin()`.
  - Priorities in use: 0 = sampler unit loads (`sampler_service`: prepare / commit, user-waited); 1 = preload;
    2 = re-warm. Nothing negative.
  - Utility workers still take everything, so nothing else can starve.
- *Priority inversion:* the audio thread shares no lock with the pool and runs at real-time priority, so there is
  none.
  - The lane runs at the creating thread's priority, the same as BuildWorker lane 0 (CORE3).
  - On the Mac a new pthread may inherit the creator's QoS. If the pool is created on a user-interactive thread, a
    switch's decodes would then compete with the control thread. *Speculation.* The `runtime_preload` /
    `unit.core3` tick-gap checks in CI `macos-15` are the guard.
- *Docs not updated (follow-up, docs only):*
  - `rig_engine.h` `decode_threads` ("min(2, cores-1) desktop, 1 iPad").
  - ARCHITECTURE §3.1 ("decode workers 1–2, iPad 1, utility QoS") and §7 ("decode threads 2 / 1, thermal").
  - All of them now mean "+1 switch lane at default priority". The iPad gets 2 decode threads during a switch.
  - Left for the orchestrator's doc pass: a header comment edit would retrigger the full core gates.
- *Mutations* (`rig_tests -ts=samples_cache -tc='*E2*'`, 5 runs each):

  | mutation | E2's test | after S4 |
  |---|---|---|
  | remove the switch lane | fails 5/5 | — |
  | the lane takes any priority | fails 4/5 | **fails 5/5** |
  | `notify_one` | passes 5/5 | not catchable deterministically |

  Unmutated, with S4: g++ and clang-20 `-ts=samples_cache` 15/15 in each of 5 runs, 0 warnings.

- *TSan:* `rig_tests -ts=samples_cache` 15/15 and `-ts=runtime_preload` 9/9 under `-fsanitize=thread`, with
  **0 ThreadSanitizer reports**.
- *`runtime_preload` bound 1000 → 600 ms:* justified, and the test is not weakened.
  - The physical minimum is 90 × 25 ms over 3 workers = 750 ms, so 600 leaves margin.
  - The test also asserts `!replied(20)` at 300 ms and after the note, and `sampleStatus` `loaded:[true]` right
    after the reply. A prepare that answered early would fail all three.
  - Passed in g++ (46.9 s), clang-20 and ASan.

**`model/param_read`, `inst/voice_alloc.h`, `synth_dispatch.cpp`, `test_synth`.**
- *`catalogueDefault`:* the function-local static is initialised thread-safely (C++11 magic statics), read-only
  afterwards and never freed, which is fine for an embedded constant.
  - If `yyjson_read` failed, `doc` stays null for the life of the process, the same result as before on every call.
- *`kVoiceLimitChoices`:* removing it has no readers (grep).
- *`test_synth`:* the RAII restore is correct.
- *Audible change:* none.
  - All 117 fixtures were rendered from HEAD by g++ Release, clang-20 Release and g++ ASan+UBSan (RelWithDebInfo):
    **117/117 byte-identical** (`cmp`) in each.
  - The base: my own `git archive c3466aec` g++ build. It is also **117/117 byte-identical** to the builder's base
    renders, so the builder's base did come from c3466aec.

**`engine-api.json`, `app/js/engine`, fixtures:** unchanged.
- `git diff origin/v2-native` is empty for `native/contract`, `app/js/engine`, `native/golden`,
  `native/core/tests/fixtures` and `test/fixtures`.
- `git status --porcelain` on those folders is clean.

## 3. Triage honesty

Sampled against the code (not the docs):
- **Moved rows, reasons hold:**
  - CORE2A O5: `ThreadPool::pending()` has no production reader.
  - CORE1 open 2: `setEpochSource` has no caller.
  - T16 O4 / T05: caps as stated.
  - W3B: wash `SetFeedback` order; live calls are at "now", so it is inaudible live.
  - CORE2B N1 / N4.
- **Already-closed rows, verified:**
  - T11 / T15 O5: `kMaxPendingEnded = kVoiceSpare` in `synth.h` and `synth_extra_host.h`.
  - UIC O5: `Metronome::stop` returns without an event only when nothing runs, so the shim's optimistic `false` is
    right.
  - CORE2B N2 fixed, mutation-checked: removing the shim lines fails the new test.
- **The summary line was wrong** (fixed S3). Three moved items can be heard (next section). Each was moved for a
  stated reason (fixture work, Mac measurement), which is fair, but the line said otherwise.
- **Coverage:** T00c O4 (`rt.realtime` ASan load flake) has no row of its own; it is the same mechanism Lane F1
  closed.

## 4. Pruning

- The main worktree (`/home/claude/worship-rig`, `c3466aec`) is clean (`git status` empty).
- `native/core` has no tracked `build*` paths.
- `native/golden/out` (102 files, git-ignored, used by `golden.*` ctest) is still there.
- The deleted `build-int*` dirs are named only by past lanes' orchestration scripts (`core2.js`, `core3.js`,
  `integ4.js`), which create them.
- Nothing tracked or needed is gone.

## 5. Gates (tree `868edbe7` before the rebase unless noted; ccache; one heavy job at a time)

| gate | result |
|---|---|
| g++ 13 Release, full ctest | **122/122** (109 run, the 13 `golden.*` skipped without `native/golden/out`, as everywhere), 0 warnings |
| clang++-20 Release (`-Werror` via RigWarnings) | **122/122**, 0 warnings |
| g++ ASan+UBSan | **122/122**, 0 warnings, no sanitizer report |
| fixtures `cmp` vs c3466aec | g++ 117/117, clang-20 117/117, ASan 117/117 identical |
| TSan (pool + preload suites) | 0 reports |
| shell-unit | 498/498 |
| unit | 1118 pass / 0 fail / 41 skip |
| settings | 134/134 |
| native-shell | 46/46 |
| ui-v6 (`UI6_PURITY_BASE=origin/v2-native`) | 98/98 |
| ui-v6-edit | 51/51 |
| chart | 47/47 |
| themes | 58/58 PASS |

After the rebase onto `e863ce29` (tree `80b87088`), the scoped gates were rerun. Both sides touched
`RigSelfTest.swift`, `tools/mac/check.sh` and the logs, and S5 is new: unit **1148 pass / 0 fail / 41 skip**
(`selftest-scripts` included), native-shell **51/51**, chart **47/47**, and `bash -n tools/mac/check.sh` passes. The
Swift side is checked by CI `mac-check` only.

Note on themes: the suite rewrote `coverage-studio.json` (`& .qs-pedal.on i` unmatched, 1 %). The builder saw it in
ember and studio, I saw it in studio only, so the drift depends on state. E2's item 5 ("leave the file alone when
nothing changed") therefore still produces diffs on some runs. The file was restored. It predates E2 and is not
blocking.

## Items for Ryan (moved to 2.0.x, but you can hear them)

1. **Mono line drops out (T14).**
   - When a mono-mode instrument's held note has been taken by the voice limit (a very busy moment, e.g. lots of
     sustained piano over a mono bass), the next legato note plays **nothing** until you lift and press again.
   - 1.x plays the note.
   - Rare, but a dropped bass note on stage is noticeable.
   - Fix size: small (about half a day plus a parity test).
   - Recommend: **2.0** if you use mono patches live, else 2.0.x.
2. **Organ drawbar moves can delay notes (T15).**
   - Each drawbar step rebuilds the organ's waveforms on the thread that also handles your key presses, about 60 ms
     on the slow cloud box.
   - Unmeasured on your Mac; likely much less there.
   - Recommend: add "drag a drawbar while playing fast notes; do notes lag?" to your Mac hands-on, and fix for 2.0
     only if you feel it.
3. **My Samples sound setting carries over (W3A R5).**
   - A tone or release you set on one of your own sampled instruments in song A stays when you switch to song B
     with the same instrument, if B never set it.
   - 1.x does exactly the same, so this is not new.
   - Recommend: 2.0.x.
