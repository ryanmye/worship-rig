Reviewed on the Mac mini, 2026-12-13, verbatim below. R1-1 to R1-6 are answered in the commits after this file.

---

# PL8B skeptic review, round 1

Reviewed: `git diff 196c5c1f 01e56523` (5 commits, lane-pl8b on origin/v2-native). Ran on the Mac mini, macOS 27, 2026-12-13. Memory was 74 % free throughout, and ports 8437/8438 were free before the UI suite. Logs are in tier2 `rigbuild/pl8b-review/`.

**Verdict: MERGE with nits.** All six R2 findings are answered, and each fix does what it says. R2-1 is a real fix. The row it changes is stricter, not looser, and it isn't flakier on the mini. Nothing below blocks. R1-1 and R1-2 are worth a short follow-up, because each is a place where a test or comment claims more than it shows.

## Findings

**R1-1 (minor): the shape 3 comment says every later act is refused, but the author's own data shows a 10 ms margin.**
- Where: native/apple/Sources/Shared/RigSelfTestPageTasks.swift:477, and the same claim in PL8-LANE "PL8B" (R2-1 bullet).
- The problem: the comment says "every later act meets that probe still out or its reading of a 60 ms task: refused". That holds for act 2, which always meets act 1's probe. It does not hold for acts 3 and later. In the author's instrumented runs (tier2 `pl8b/mutC1-2`, act 7 → act 8; `pl8b/mutC2-1`, act 3 → act 4), an act met a 60 ms reading only 60 ms old. That came from remote-host's own tick, not from an act. Because the reading was under 100 ms old, the act posted no probe. The next act then met that reading 240 ms old with no probe out, which is 10 ms inside `LAG_FRESH_MS` (250 ms). This happened in 2 of about 50 acts. Page-side act gaps are always 180 ms on the mini (ages are multiples of 60 ms). This is the same mechanism the author guesses for CI, where acts go through.
- Failure scenario: a scheduling hiccup on the mini delays one act by a single 60 ms task, right after a tick reading. That act meets a reading 300 ms old, which the governor treats as no reading, so the act runs. `page-hidden-governor` is required on a Mac, so the self-test goes red. The likely rate is low: it needs about a 4 % event and a 240 ms page gap together, and I saw no 240 ms gap in about 45. It isn't zero, and PL8B didn't change this path. It predates PL8B for acts 3 and later.
- Fix:
  - Reword the comment and the lane doc to say acts 3+ can meet a reading up to about 240 ms old.
  - Ship the scratch instrumentation in the row: `G.lag()` as each act arrives, recorded in `pageHidden.governor` in selftest.json. It is the `G.log` wrapper in tier2 `pl8b/mutate.py`. The next CI failure would then show which reading let each act through, which closes the "CI's selftest.json has no per-act reading" UNVERIFIED in CONTRACT_CHANGES "PL8B".

**R1-2 (minor): the page-hold tests don't check that a cancel clears `releasePending`, and R2-4's new `fired()` step hides that.**
- Where: native/apple/tests/plugins/page-hold.swift:28, and "stop then run" at :45-47.
- The problem: my mutation changed RigPluginPageHold.swift `changed(anyLive: true)` so it still returns `.cancelRelease` but leaves `releasePending = true`. swift-unit stays at **ok 1635** (log `mut-r24-pending-swift-unit.log`). The storm loop calls `h.fired(anyLive: true)` after every pair, which clears `releasePending`. "Stop then run" does the same before its check. In the app this can't happen: RigPlugins cancels the DispatchWorkItem, so `fired` never runs after a cancel. The test models an event that can't occur, and doing so wipes out the very state the mutation corrupts.
- Failure scenario: someone makes that one-line change. The hold is taken, a plugin is stopped then started within 3 s (cancel), then all plugins stop. `changed(false)` returns `[]` because a release looks pending, so the `plugins` hold and the page's suppression-off stay on until the app quits. That costs battery in menu-bar mode. No unit test catches it. Only the `page-hold-plugins` self-test row would, and only if its run happens to go through a cancel.
- Fix:
  - In the storm, assert `!h.releasePending` right after each `.starting` (before `fired`). Or drop the `fired` line and keep a separate "cancelled work item fires anyway" case.
  - In "stop then run", assert `h.holds && !h.releasePending` before calling `fired`.
  - Then add: `changed(false)` after a cancel returns `[.scheduleRelease]` again.

**R1-3 (nit): on CI, `page-hold-plugins` now fails red when the page step is skipped for time.**
- Where: native/apple/Sources/Shared/RigSelfTest.swift:3418-3423.
- The problem: if less than `pageBudget - 5` (70 s) is left before the 240 s hard limit, all five page rows are reported "not run" with ok false. `page-hold-plugins` is now required on CI, so that one goes red there. The cause would be a slow VM, which is exactly what the CI relaxation exists for. In run 47885093956 the page step began at about 108–121 s, a rough upper bound from row times, against the 170 s cut-off. So the margin is roughly 50 s. UNVERIFIED on a slower runner.
- Fix: run `holdReleased` (it needs ≤ 5 s) before the time guard, or let the not-run path apply `RigSelfTestCI` to the hold row too.
- Related wording: "page-hold-plugins times nothing" (native-core.yml:208, RigSelfTestPageTasks.swift:44, RigSelfTestCI.swift header, selftest-scripts.test.mjs:702) is too strong. It has a 5 s deadline on a 3 s debounce. It is Dispatch timing, not WebKit timing, so the conclusion stands. "Times no WebKit work" would be accurate.

**R1-4 (nit): stale CI wording that PL8B touched or sat next to.**
- RigSelfTestPageTasks.swift:43-44 still says "reported … until the first green macos-15 run". The other files now say "only once they pass, not after any green run".
- native-core.yml:206 and RigSelfTestCI.swift:1-2 still say the rows "have only run on a Mac … never on GitHub's macos-15 VM". They have since run there twice, in run 47885093956. That text comes from REDPL8, but PL8B edited the next lines.
- 0b2d1527's message says the BACKLOG row is "for the flip after the first green macos-15 run" (author-acknowledged). If squash-merging, fix it in the merge message.
- PL8-LANE "S1, CI" (≈ line 843) keeps "Flip to required after the first green macos-15 run". It is the historical S1 text, but nothing marks it as superseded.

**R1-5 (nit): the new warning's text claims more than it knows.**
- Where: app/js/remote-host.js:816.
- `giveUpLost()` also fires for a probe that wasn't lost but waited over 1 s behind a long main-thread stall. In that case "lost: the page never ran it" is false, and a field log reader would draw the wrong conclusion.
- Fix: "no answer after N ms (lost, or the page was blocked that long)".

**R1-6 (nit): the docs cite a WIP sha.**
- Where: CONTRACT_CHANGES "PL8B" and PL8-LANE "PL8B".
- "check.sh on 8360194" is the 7-character prefix of 83601946, a WIP commit that is not in lane-pl8b. Its code tree is identical to 01e56523 (I checked: they differ only in PL8-LANE.md). It won't resolve for a reader after merge.
- Fix: say "the code of 01e56523 (built as 8360194, a WIP commit with the same code)", or just cite 01e5652, where my gate run below passed.

## Checked, no problem found

- **R2-1 mechanism.**
  - `pluginLag` resolves through promise microtasks only (main.js:1711 → plugin-actions.js:212 → remote-host `lag()`). So in `loadScript`, the last `G.stale()` check and `G.load()` run with no task between them, and no tick can probe there.
  - `load()`'s first 60 ms task runs synchronously in the script, so act 1 always meets a reading at least 180 ms old and probes, or a tick's probe is already out.
  - Act 2 always meets act 1's probe, out or answered at ≥ 60 ms, because each load step queues the next before it works. So act 2 is the most deterministic act, not the riskiest.
  - "Every act after the first" plus `stale &&` makes the row strictly stricter.
  - Budget exhaustion can't be what refuses the acts: only one act runs in shape 3, against a 200 ms device burst.
  - The stale wait costs about 0.1 s here: governor row 5.25 s in the C1 runs against 5.36–5.47 s with the fix. If hidden timers ever stop being throttled, the wait becomes about 2.2 s (the tick stops 2 s after the last act), still inside the 3 s.
- **R2-1 evidence.**
  - C1 not catching the bug 2 of 2 is expected: with roughly a 40 % flip, both runs land on the passing side about 1 time in 3.
  - C2 reproduces the bad condition and proves the new judge catches it. Phase 2c's rule would have passed both C2 runs (act 2 `ok`, the rest refused, per tier2 `pl8b/mutC2-*`).
  - The fix itself rests on the mechanism plus 11 runs with act 2 refused: 10 of the author's and mine.
  - The C-mutation descriptions match `mutate.py`.
- **R2-2.** My mutations:
  - The warning without the once-per-host guard: remote-host.test.mjs not ok 1 (S2).
  - The give-up silent: not ok 1 (S2).
  - The author's 708eddff mutation log shows M3 and S2 failing.
  - Nothing else in the repo matched the old warning text, except one historical CONTRACT_CHANGES line.
- **R2-3.**
  - My mutation dropped `page-hidden-reload` from the list: swift-unit 2 failed, selftest-scripts not ok 1.
  - The swift-unit accounting is right: 1639 − 6 (the per-row loops: 5 Mac envs + 1 CI) + 1 (page-hold-plugins in the "others" loop) + 1 (the new `!steps.contains(.release)`) = **1635**.
  - The CI evidence is as stated, from tier2 `pl8b/ci-artifacts/a1,a2`: hold off after 123.3 and 3015.6 ms, 10 changes, ok both times.
  - Two CI passes is thin, but the row's logic doesn't depend on WebKit; the remaining risk is R1-3. I count it safe enough as a required row. Behaviour on a slower runner is UNVERIFIED.
- **R2-4.** The cycle matches RigPluginRunner.failed (`restarting → stopped → start()`). The author's mutation logs (storm and stop-then-run fail; the old test caught only stop-then-run) check out. Apart from that, see R1-2.
- **R2-5 and R2-6.** R2-5 is comment only and accurate. For R2-6, the claim that each running plugin, the menu-bar popover and the importer have their own web process matches the code: RigPluginRunner, RigMenuBar and RigImporter each create a WKWebView, and WKProcessPool sharing is gone (RigMenuBar.swift:665).
- **Rebase onto REDPL8.**
  - The RigSelfTestCI.swift header keeps REDPL8's text, including the R2-6 "only once these rows pass" wording, with the PL8B paragraph added. `ciReportedRows` is five rows.
  - The native-core.yml comment is coherent.
  - The BACKLOG row's "four page-hidden-* rows" wording and its cross-reference to "PL8's reported-only page rows failed on CI" (BACKLOG.md:151) resolve.
  - RigSelfTestPageTasks.swift beside `RigSelfTestClock.pageStampMs()` (:602) is untouched by the diff.
  - remote-host.js changes only the warning. REDPL8's diagnostic lives in test/phase2/remote-full/fake-mac.mjs, which PL8B doesn't touch.
- **Numbers spot-checked against tier2 `pl8b/`.**
  - Gate: 85 checks, 123.7 / 124.2 s; shape 3 10 of 10 refused after the first, `loadStale` true. D39 gate p95 6.7 / 6.4 ms. `page-hold-plugins` off after 2993.2 ms, 3015.6 ms on CI.
  - Mini act gaps: 173–218 ms (I get 173–218, the doc says 173 to 216, close enough). Act-1 reading 240 ms old. Later readings 120–180 ms old in C0.
  - CI shape 3: 3rd and 5th of 7, then 3rd and 7th of 8. "3 of 5" and "4 of 6" refused. Gaps 190–363 ms. The 353 ms gap refused, the 230 ms gap ran.
  - Mutation counts and test:unit (1424 / 1374 / 48 skipped / 2 fail) match the logs.
  - Guesses are labelled UNVERIFIED.
- **Public repo.** No home-directory or volume paths, no personal names or emails in added lines. Every added line is ≤ 120 characters, except a MAC_CHECK table row that was already long.
- **app/js/engine** is untouched (empty diff).

## Runs

| Command | Result |
|---|---|
| `tools/plugins/swift-unit.sh` (01e56523) | ok 1635 (`swift-unit.log`) |
| swift-unit, mutation: a cancel leaves `releasePending` set | ok 1635: **not caught** (R1-2) (`mut-r24-pending-swift-unit.log`) |
| swift-unit, mutation: `page-hidden-reload` dropped from `ciReportedRows` | 2 failed (`mut-r23-noreload-swift-unit.log`) |
| `node --test test/unit/selftest/selftest-scripts.test.mjs` | 25/25; with the reload mutation not ok 1 |
| `node --test test/unit/remote/remote-host.test.mjs` | 66/66 (`remote-host.log`) |
| remote-host, mutation: give-up warning without the once guard | not ok 1, S2 (`mut-r22-noonce.log`) |
| remote-host, mutation: give-up silent | not ok 1, S2 (`mut-r22-silent.log`) |
| `tools/mac/check.sh --rev 01e56523 --stage apple-mac,selftest --jobs 3` | apple-mac PASS 33 s; selftest PASS, 85 checks, every required row passed, 124.16 s. Shape 3: `loadStale` true, act 1 ok then 10 of 10 refused, after ok ok, gaps 177–212 ms. `page-hold-plugins` off after 3074.4 ms, 10 changes. `window-visible` / `window-timers` warn, not required (`selftest.log`, `selftest/`) |
| remote-full under WebKit (`RIG_PW_BROWSER=webkit`, rig-remote-dev built from this tree into tier2) | 51/51, 1 skipped (`remote-full-webkit.log`) |
| exs `convert-vectors` + `core-parity` on a 196c5c1f export | both fail as the author says (`spawn ffmpeg ENOENT`; ffmpeg ×8 vs ×2) (`base-exs.log`) |
| Not run: check.sh with `GITHUB_ACTIONS=true`, apple-sim, remote (basic page) under WebKit, full `npm run test:unit`, any real GitHub Actions run | author-reported only; shape 3 and `page-hold-plugins` on macos-15 after PL8B are UNVERIFIED |

`git status` in the review worktree is clean apart from the node_modules symlink. HEAD is still 01e56523, and every mutation was put back with `git checkout -- <file>`.

---

Round 2, verbatim below: reviewed `6a5175e2..29ee05ff` on the Mac mini, 2026-12-13. R2-1's optional BACKLOG sentence is added
in the commit with this file.

# PL8B skeptic review, round 2

Reviewed: `git diff 6a5175e2 29ee05ff`, five commits (5600da26, 75d4f53b, c1954d44, 719ad354, 29ee05ff), which answer round 1 (6a5175e2). Ran on the Mac mini, macOS 27, 2026-12-13. Memory was 70–74 % free. Logs are in tier2 `rigbuild/pl8b-review/r2/`.

**Verdict: MERGE.** All six round-1 findings are closed, and each fix has a test that fails without it. I found no new problem in the delta. The one item below is a nit about how often the R1-1 margin is reached. It doesn't block.

## Findings

**R2-1 (nit): the 240 ms reading from R1-1 comes up more often than I estimated in round 1. It is now recorded, but there is nothing to track it.**
- Where: native/apple/Sources/Shared/RigSelfTestPageTasks.swift, `loadScript` comment (≈ :489-493); CONTRACT_CHANGES "PL8B" → "Skeptic round 1" → R1-1.
- The problem: in round 1 I guessed about 2 in 50 acts. With `loadReadings` now in selftest.json, the case shows up in both of the latest Mac runs:
  - mine at 29ee05f: act 6 met a 59 ms-old reading, then act 7 met `{ms 60, ageMs 239, outMs null}`;
  - the author's r1g1: act 9 met `{64, 240, null}`.
  Counting the round-1 instrumented runs, that is 4 of the 7 runs that have per-act readings. Every one was refused, because the margin is 10 ms inside `LAG_FRESH_MS`. The failure path is the one from round 1: a single extra 60 ms task of delay makes the reading 300 ms old, the act runs, and the required row fails on a Mac. No observed page-side gap has been 240 ms yet. So this is still rare, but it is not the 4 % event I described.
- The author now records the reading and documents the margin, which is what I asked for. Judging was rightly left unchanged.
- Fix: none needed in this lane. Optionally add one sentence to the BACKLOG row "PL8's reported-only page rows failed on CI": if `page-hidden-governor` ever fails on a Mac, read the failing act in `loadReadings` and look for an age over 250 ms after an age under 100 ms. That way the first Mac failure is read as this known margin, not as a host-fix regression.

## Checked, no problem found

- **R1-1 closed.**
  - `G.actLogged` takes `G.lag()` (main.js `pluginLag`, a promise chain, so microtasks only) and then acts. No task runs between the reading and the act it judges.
  - `G.log` is reset in `loadScript` before `G.load`. All three shape 3 act sites use `actLogged`.
  - The detail line's indexing is right: `rest` is an `ArraySlice`, so `rest.indices` are base indices that line up with `readings[i]`, and "act \(i + 1)" is 1-based.
  - `reading()` handles a null hook (`{none: true}`) and a null `outMs` (NSNull).
  - Timing is unaffected: governor row 5435 ms in my run against 5250–5470 ms before, the first act ok, then 10 of 10 refused.
  - Size: `loadReadings` is about 530 bytes of a 57 KB selftest.json, harmless for the workflow's `cat`.
  - My mutation (actLogged starts the act before reading the lag): selftest-scripts not ok 1.
  - The author's claim that acts 2–11 in r1g1 met 60–64 ms readings 60–240 ms old, and act 9 one 240 ms old, matches tier2 `pl8b/r1g1`.
- **R1-2 closed.** My round-1 mutation (a cancel leaves `releasePending` set) now gives 3 failed (storm pending check; stop-then-run pending; stop after a cancel gives `[]`). Before it gave ok 1635.
- **R1-3 closed.**
  - On a Mac, `notRunRows` can never make a run pass. `policy` relaxes only when `onCI(env)` is true (flag exactly "1"), and swift-unit checks all five non-CI envs with `notRun: true` for all six rows.
  - `notRun: true` is passed at one place only, the time guard in `stepPageTasks`. The "no window / remote did not start" path doesn't pass it and doesn't include the hold row.
  - Rows outside the page set are unaffected (`plugins-setflow` with `notRun` stays required).
  - My mutation (policy ignores `notRun`, so the hold row is relaxed on CI always): swift-unit 1 failed.
  - I accept the author's reason for not running `holdReleased` first: up to 5 s more work exactly when the budget is short, with the report at stake.
  - The app actually skipping the page step for time is not exercised by any test, as the author says. The wiring is checked by source regex (selftest-scripts) and the policy by swift-unit.
- **R1-4 closed.** "Times no WebKit work (a 5 s deadline on a 3 s Dispatch delay)" is accurate. The RigSelfTestPageTasks header, RigSelfTestCI.swift and native-core.yml now agree: the rows have run on macos-15 twice, and they flip only once they pass there. PL8-LANE "S1, CI" is marked superseded.
- **R1-5 closed.** The warning now says "no answer after N ms (lost, or the page was blocked that long)", and the S2 test matches the new text.
- **R1-6 closed.** The gate is cited as "the code of 01e5652, built as 8360194, a WIP commit with the same code". The round-1 gate cites 719ad35, which is in the lane.
- **Swift-unit count.** 1635 → 1675 is +40, not +37. The +37 is selftest-ci alone: 6 rows × (1 CI + 5 Mac envs) = 36, plus 1 for `plugins-setflow`. The other +3 are page-hold: 1 storm pending check and 2 in stop-then-run. My run: ok 1675.
- **Public safety.** No home-directory or volume paths, names or emails in the delta's added lines, and no added line over 120 characters.
  - Outside this lane: `git grep` at 29ee05ff finds an absolute home-directory path in six files that were already on v2-native. They are PL8-LANE.md:19 (added by 34c177c0, an earlier PL8 commit) and five older review files (dronepad-midway, dronespeed-midway, dronespeed-skeptic, tapgo-skeptic, u7cfix-skeptic). Worth a separate cleanup; not a PL8B finding.
- **app/js/engine** is untouched (empty diff).

## Runs

| Command | Result |
|---|---|
| `tools/plugins/swift-unit.sh` (29ee05ff) | ok 1675 (`r2/swift-unit.log`) |
| swift-unit, R1-2 mutation (the cancel leaves `releasePending` set) | 3 failed, 1672 passed (`r2/mut-r12-pending.log`) |
| swift-unit, my R1-3 mutation (`policy` ignores `notRun`) | 1 failed: "page-hold-plugins relaxed on CI but not in the list" (`r2/mut-r13-ignore-notrun.log`) |
| `node --test test/unit/selftest/selftest-scripts.test.mjs` | 26/26 (`r2/selftest-scripts.log`) |
| selftest-scripts, my R1-1 mutation (actLogged starts the act before reading the lag) | not ok 1, "PL8B R1-1" (`r2/mut-r11-order.log`) |
| `node --test test/unit/remote/remote-host.test.mjs` | 66/66 (`r2/remote-host.log`) |
| `tools/mac/check.sh --rev 29ee05ff --stage apple-mac,selftest --jobs 3` | apple-mac PASS 32 s; selftest PASS, 85 checks, every required row passed, 124.2 s. Shape 3: `loadStale` true, act 1 ok then 10 of 10 refused, after ok ok. `loadReadings` 13 entries; act 7 met 239 ms old (R2-1). `page-hold-plugins` off after 3081.2 ms, 10 changes. `window-timers` warns, not required (`r2/selftest.log`, `r2/selftest/`) |
| Not run this round | check.sh with `GITHUB_ACTIONS=true`, remote-full on WebKit, apple-sim, `npm run test:unit` (author-reported); any real GitHub Actions run, so shape 3 and the not-run path on macos-15 are UNVERIFIED |

`git status` in the review worktree is clean apart from the node_modules symlink. HEAD is still 29ee05ff, and each mutation was put back with `git checkout -- <file>`.
