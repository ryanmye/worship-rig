# REDPL8 skeptic review, round 1 (verbatim)

Reviewed `6c34caf2..03152a90` (3 commits) on the Mac mini, 2026-12-09. Afterwards the failed jobs of run
47885093956 (708eddff) were re-run on GitHub and passed: all 6 jobs green, plugins-flood and remote-full included.
R1-1 to R1-8 are answered in the commits after this file (see CONTRACT_CHANGES "## REDPL8").

---

**FIX FIRST** (docs only). The code in all three commits can merge as it is. The clock fix is correct and its test catches the bug. The diagnostic changes no behaviour. The fixes needed are in the docs: some guesses are written as facts, and one conclusion ("VM noise" for plugins-flood) is contradicted by the CI log. The diagnostic is also too narrow to settle the next failure (R1-5).

Reviewed: `git diff 6c34caf2 03152a90`, in the worktree wt-redpl8-review. Logs are in tier2/rigbuild/redpl8-review/.

## Findings

**R1-1 (should-fix): CONTRACT_CHANGES.md:16540-16556, "plugins-flood … reads as a one-off on the VM". The CI log contradicts a VM pause.**
- **Gaps in webkit.log.** I measured the gaps in webkit.log over the row's window, 18:03:58.7 to 18:04:01.4.
  - All threads: 3,969 lines, largest gap 91 ms.
  - Main thread only (8146:5c91, which is NSLog's 23697): 886 lines, largest gap 92 ms.
  - So the process was not frozen for 456 ms, and the hypervisor did not stop it. A freeze would stop the logging on every thread.
- **What the main thread was doing.** It kept running and logging, but the row's 5 ms `.common` timer did not fire for 456 ms. Between "flooding" (18:03:59.820) and "suspended" (18:04:01.023) the main thread started:
  - 305 `runJavaScriptInFrameInScriptWorld` activities on the flood page (PID 11103);
  - 51 on the main page (PID 8231);
  - in dense bursts, up to 257 log lines in one 100 ms bucket (18:04:00.3).
- **The likeliest reading** is a long stretch of app work on the main thread while it handled the flood, made worse by a VM short of CPU. A VM pause, or noise, does not fit.
- **Evidence the author could add.** The flood process posted 86,170 messages on this run. That is the second-lowest of the 15 CI runs: the 14 before PL8 range from 61,149 to 199,513. The lowest, 61,149, matches the previous worst gap (114 ms), so less CPU goes with larger gaps.
- **What this means.** This is the failure the row exists to catch, seen on a slow machine. It may matter on slow user Macs.
- **What still holds.** The author's local A/B: the same max gap at ab1789ee and 708eddff. PL8's hold did not switch during the row: edges 9 and 10 at 18:03:37.408 and 18:04:40.670, verified.
- **Not shown.** That PL8's hold being on all through the row (the main page unsuppressed) adds nothing on a slow VM. That is UNVERIFIED. So are the sources of the 51 main-page calls.
- **Fix:** say "main thread busy during the flood, likely made worse by the VM; cause not found", not "VM".

**R1-2 (should-fix): MAC_CHECK.md:1750. "If it fails again on CI with nothing on its path changed, that is the VM."**
- This decides in advance how to read a failure that hasn't happened, so a real regression on a slow machine would be dismissed.
- After R1-1, a second failure should be investigated, for example by counting the runJavaScript calls during the row against the run before PL8.

**R1-3 (should-fix): CONTRACT_CHANGES.md:16526. The missing warn line doesn't rule the governor out.**
- **The silent path.** `lagging()` warns only in the probe-out branch (remote-host.js:829-835). The fresh-reading branch, `now() - lagAt <= LAG_FRESH_MS && lagMs > max` (remote-host.js:837), refuses without logging.
- **PL8 added a new silent case.** Suppose a probe is out more than 1 s, and the next message arrives before any `lagging()` call (lagTick does not call it).
  - `noteRemote()` calls `giveUpLost()`, which sets `lagMs` to at least 1000 and `lagAt` to now (remote-host.js:806-811, 823).
  - That message is then refused through the silent branch, with no warn.
- **The sound argument** is the third bullet (16532): a `rate-limited` set is re-sent every 600 ms with no limit (remote-store.js:434-440). The Mac stayed locked until at least 18:02:30, during N8, about 35 s after the click. A governor refusal would have had to repeat for all of that, not just "4 or 5 times inside 3 s".
- **Also true:** the fake Mac runs remote-host in node, behind the real C++ server. Its probe is a node MessageChannel on the event loop that Playwright shares. So "remote-full under WebKit" never runs the governor inside WebKit. The browser choice only changes the phone pages and their timing.
- **Fix:** restate the evidence. Lead with the retry argument, and drop or qualify the warn-line bullet.

**R1-4 (should-fix): CONTRACT_CHANGES.md:16521-16523 and 16535-16536. Guesses are written as facts, and the "lost on the socket" mechanism is wrong.**
- **What the CI log shows.** Only that the Mac's store was not unlocked within 3 s. "The Unlock never reached the fake Mac" and "N8 read 'Mac locked'" are not in the log; the N8 failure only says "timed out waiting for said on Control". Both are UNVERIFIED.
- **Why "lost on the socket" doesn't work.** On a live loopback TCP socket, every op with an id gets an ack: from the server for its own refusals (remote_server.cpp:2610-2721), or from remote-host. A socket that closes fails pending requests at once (transport.js `drop()` → `failPending('offline')`). The store then resyncs and shows "not saved", and does not send the set again (remote-store.js:442-446).
- **So the 10 s ACK_MS path needs a live socket where an ack never comes.** The only cases I found are pre-existing and by design:
  - the Mac page reloads (`dropAllInflight`, remote_server.cpp:470);
  - a device is removed (`purgePending`).
  - Both end in a "Not saved" toast after 10 s, not a silent loss. I found no real-user bug of the kind asked about.
- **More plausible candidates, all UNVERIFIED:**
  - **(a) The server closed the socket.** The server closes with 1008 when the per-device `any` budget (120/s) or the per-address overflow bucket runs out, and every page here is 127.0.0.1. The page then waits at least LATER_MS (3 s) before reconnecting, which matches the test's 3 s timeout. The set fails `offline` and is never re-sent.
  - **(b) The set was refused** with an error that is not retried.
  - **(c) The toggle read a stale mirror.** The button sends `!store.rawLocked()` (shell.js:127), which reads the mirror, while the overlay follows ctl `locked`. If the mirror had gone back to false, the click sent `true`.
- **Fix:** word these as hypotheses.

**R1-5 (should-fix): fake-mac.mjs:171-173, run.mjs:48-51. The diagnostic is correct but too narrow to answer the open question.**
- **What it records.** Only acks that remote-host answered `rate-limited`.
- **What it misses.** Every remaining hypothesis gives "0":
  - the C++ server's own `rate-limited` acks;
  - socket closes (1008 and others);
  - `offline` or `timeout` acks;
  - refusals with other errors;
  - an op that never reached the host.
- **My forced run.** I scratch-edited run.mjs to print the refusal count for every test. A full passing WebKit suite produced zero host `rate-limited` replies, so the output would also print 0 for this CI failure.
- **Suggested addition:**
  - per page, record the transport's state changes with `lastClose`, and every ack that is not ok, by wrapping `__remote.transport.request`;
  - in the fake Mac, record the ops the host received (id, op, path) for the test.
- **Smaller points:**
  - The label "the Mac answered" leaves out the server's own acks.
  - The 500-entry cap fails silently; there is no "record full" note (nit).
  - The recorded ack has the id, but nothing maps it back to the request's path (nit).
- **No behaviour change**, confirmed: no await, timer or listener is added; `host.lag()` is a pure read; at most 500 small objects are kept.

**R1-6 (should-fix): docs/BACKLOG. Two of PL8's reported-only rows failed on their first CI run, and nothing records it.**
- `page-hidden-governor` shape 3: "7 acts, the first two ['rate-limited', 'ok'], then 3 of 5 rate-limited (want all, >= 5)". So on macOS 15's WebKit, 2 acts got through a page loaded with 60 ms tasks.
- `page-hidden-tasks`, the remote-off control: "a wait >= 50.0 ms not within 25.0 s (50 probes, max 1.0 ms)". So on CI the row can't show that the hold matters.
- On the mini at 03152a90 both passed: 9 of 9 refused; the control nap came after 6.4 s.
- `grep 47885093956` finds only the REDPL8 sections. Neither CONTRACT_CHANGES REDPL8 nor BACKLOG mentions these two results. They are the only CI evidence on the governor's fail-closed behaviour so far, so add them to BACKLOG, or at least to the REDPL8 section.

**R1-7 (nit): selftest-clock.swift. The test checks the helper, not the row that uses it.**
- Mutation results:
  - Fractional stamp: 2 FAIL, "reads -0.987548828125 ms … over 61000 cases".
  - `.rounded()` instead of `.rounded(.down)`: 3 FAIL.
  - Restored: ok 1639.
- But nothing pins RigSelfTestPageTasks.swift:574 to `RigSelfTestClock`. It also assumes the page floors `Date.now()`. JSC's `jsCurrentTime` floors, but that is from memory, not run here: UNVERIFIED.

**R1-8 (nit, FYI): RigSelfTest.swift:2764.**
- A second fractional `nowMs()` is compared with the page's `Date.now()` stamps in the menubar probes (`t >= since`).
- The bug class is the same, but it is harmless in practice: the event always comes more than 1 ms after `since`.
- This predates the lane and is out of scope.

## The clock fix (question 3)
- **Bias.** The new reading is `floor(s+L) − floor(s)`, which is always ⌊L⌋ or ⌈L⌉. On average it equals L, so it is unbiased, and each sample is off by less than 1 ms either way. The old reading, `floor(s+L) − s`, read low by 0.5 ms on average.
- **Can it catch 50 ms?** Yes. A true 50.5 ms reads 50 or 51, so p95 = 51 and the row fails. Only a delay within 1 ms of the 50 ms edge can go either way.
- **Targets.** `Sources/Shared` is included by path in both targets (project.yml:43, :115).
  - The macOS app built and the self-test passed at 03152a90, with input p95 1.0 ms.
  - The iPad target was not built here: UNVERIFIED, but the file uses Foundation only.
  - swift-unit.sh lists the new files.
  - The build's one compiler warning is from RigApp.swift:423 and predates the lane.

## Doc numbers I checked (question 5)
- **Verified:**
  - edges 9 and 10;
  - the row window, 18:03:58.7 to 18:04:01.35;
  - 86,170 dropped, 306 frames, cap 355;
  - the 92 ms main-thread log gap;
  - the 14 runs before PL8: 27-114 ms, median 41.5;
  - "about 0.15 s" before the 3 s wait;
  - PL8 touched only main.js, plugin-actions.js and remote-host.js under app/;
  - the swift-unit numbers.
- **UNVERIFIED:**
  - the NSLog-vs-WebKit-log offsets;
  - the node-suite counts;
  - "CI's 115 s": I make it about 119 s once the failed waits are taken out.
- **Personal details:** none in the diff (no /Users paths, names or instrument names).

## Runs

| Run | Result |
|---|---|
| swift-unit at 03152a90 | ok 1639 |
| swift-unit, stamp mutated to fractional ms | exit 1: 2 FAIL (-0.9875 ms over 61,000 cases; stamp …123.9) |
| swift-unit, stamp mutated to `.rounded()` | exit 1: 3 FAIL |
| swift-unit, restored | ok 1639 |
| `check.sh --rev 03152a90 --stage apple-mac,selftest`, own cache under redpl8-review/cache | PASS. Not the author's cache: check.sh keeps only 3 revisions per cache root and would have deleted their ab1789e. apple-mac PASS in 24 s; selftest PASS in 123 s, 85 checks; plugins-flood max gap 45 ms; page-hidden-flood input p95 1.0 ms; page-hidden-governor 9 of 9; warn: window-visible, window-timers |
| remote-full WebKit, run 1 | 51/51 (1 skipped) |
| remote-full WebKit, run 2 | 51/51 (1 skipped) |
| remote-full WebKit, Lock overlay forced to fail, plus a per-test refusal count | 50/51 as intended. It printed "the Mac answered 0 rate-limited during this test"; the suite total was 0. Restored |
| `git status` afterwards | clean apart from `node_modules` |

Logs are in tier2/rigbuild/redpl8-review/: swift-unit-*.log, check.log, check-out/, rf-wk1.log, rf-wk2.log, rf-wk-forced.log.

---

Round 2, verbatim below: reviewed `2a19734e..31148285` (5 commits) on the Mac mini, 2026-12-10. R2-1, R2-4 and R2-6 are
fixed in the commit after this file; R2-2, R2-3 and R2-5 are a BACKLOG row.

# REDPL8 skeptic review, round 2

**MERGE with nits.** All eight round-1 findings are closed, R1-1 to R1-8. One small new docs gap (R2-1) can be fixed in this merge or noted in BACKLOG. The wider diagnostic changes no behaviour, stays far under its cap, still records after a page reload, and in the forced failure it did tell the Lock overlay's hypotheses apart.

Reviewed: `git diff 2a19734e 31148285`, in the worktree wt-redpl8-review. Logs are in tier2/rigbuild/redpl8-review/, in the files named r2-*.

## Round-1 findings: status

| R1 | Status | Evidence |
|---|---|---|
| R1-1 plugins-flood "VM noise" | closed | CONTRACT_CHANGES now says "main thread busy … likely made worse by a VM short of CPU; cause not found". The numbers match my round-1 measurements: 886 and 3,969 log lines, a 92 ms gap, 305 + 51 calls, the 257-line burst. The flood counts match: 86,170; 61,149 to 199,513; 114 ms. Re-run: 122,607 messages, 60 ms (rerun-maccheck.txt). |
| R1-2 "that is the VM" | closed, with a new gap: R2-1 | MAC_CHECK now says to investigate a second failure, not put it down to the VM. |
| R1-3 governor evidence | closed | The retry argument comes first. The missing warn line is now listed as "Not evidence", with the silent branch and PL8's `giveUpLost` case described correctly. |
| R1-4 guesses as facts | closed | "Never reached" and "N8 read 'Mac locked'" are now marked UNVERIFIED. (a), (b) and (c) are listed as hypotheses, all UNVERIFIED. |
| R1-5 narrow diagnostic | closed | See R2-2 to R2-4 and the runs below. |
| R1-6 reported-only rows | closed | BACKLOG and CONTRACT_CHANGES record both rows. All their numbers match the CI logs: shape 3 refused 3 of 5, then 4 of 6; the control's longest wait was 1.0 ms, then 4.0 ms. The mini numbers match my round-1 check.sh run: 9 of 9 refused, the control's nap after 6.4 s. |
| R1-7 call-site pin | closed | See R2-5. |
| R1-8 `nowMs` | closed | A BACKLOG FYI row. |

## Findings

**R2-1 (should-fix, small): MAC_CHECK.md:1749-1754. The new investigation procedure can't be followed as written.**
- The procedure: count the `runJavaScriptInFrameInScriptWorld` calls in `webkit.log` during the flood, and compare them with a run before PL8.
- The problem: check.sh writes `webkit.log` only when the self-test fails (check.sh:860-869, "on a failure"). Every CI run before PL8 passed, so none of them has a `webkit.log`. The cihist artifacts I checked (art-47747003345, art-47757142810) have none. So there is no baseline to compare with.
- Fix: say where the baseline comes from. For example, run check.sh at ab1789ee on the mini and capture `log show` by hand for the same window, or add a way to always capture it.

**R2-2 (nit): fake-mac.mjs `tapPage`. The first transport state of each page load is never recorded.**
- main.js calls `transport.start()` at line 308, which emits `connecting` (or `unpaired`/`blocked`) synchronously. The hook is only installed when main.js sets `__remote`, at line 317.
- Seen in my diagnostics run: after B5-2's reload the record shows only `live`. Reconnects within a page load (B1) are recorded in full: `connecting`, then `live`.
- This doesn't affect the Lock overlay case: a 1008 close and the reconnect after it happen after line 317.

**R2-3 (nit): run.mjs. Only pages made through `newPage()` are tapped.**
- Pages built from their own contexts are not: lines 1281, 1311, 1347, 1438, 1472 and 1524. That covers step 10, landscape, S6 pairing name, S6-1 module-fail, steps 6–7 and S5 build.
- If one of those tests fails, it prints only the fake Mac's side. In my run they showed "0 transport state change(s)".
- On whether the tap survives reloads: the module-fail reload tests never run it, because they use untapped pages. Reloads on tapped pages are recorded: B5-2, and "Remove at the Mac" with `blocked`, then `connecting`, then `live`.

**R2-4 (nit): CONTRACT_CHANGES REDPL8. "The second-lowest of 15 CI runs" was written before the re-run.**
- Counting the re-run there are 16. 86,170 is still the second-lowest, so only the count is stale.
- "About 27 % slower in all" (local runs under load) is UNVERIFIED. My unloaded local runs took 100-101 s, which fits it.

**R2-5 (nit): selftest-scripts.test.mjs:723-731. The R1-7 source check fails safe, but it is brittle and can be fooled.**
- It catches the real regression:
  - the old fractional stamp at the call site: not ok;
  - the same with `* 1_000`: not ok.
- It is brittle: harmless reformatting fails it. `let sentAt: Double = RigSelfTestClock.pageStampMs()` gives not ok.
- It can be fooled: keep the pageStampMs line, add `let s2 = Date().timeIntervalSince1970 * 1_000`, and use `s2` in `late`. The test still passes, because the `doesNotMatch` guard is a literal `* 1000`.
- Acceptable for a wiring pin. Matching the whole `late` line, or banning `timeIntervalSince1970` in the file, would close the gap.

**R2-6 (nit): RigSelfTestCI.swift:4 disagrees with the new BACKLOG row.**
- The source still says "Flip to required after the first green macos-15 run on v2-native (empty `ciReportedRows`)".
- The re-run was green, but only because the ci-reported rows warn; both rows still fail. Anyone following the source comment would flip the rows now and turn CI red.
- Point the comment at the BACKLOG row ("PL8's reported-only page rows failed on CI").

**Checked, no problem found:**
- **The wrapped `request`.**
  - main.js:49 is `const request = (msg) => transport.request(msg)`, so the store and the controller look the wrap up at every call.
  - The original `api.request` doesn't use `this`.
  - The wrap returns the same promise.
  - The diagnostic's `.then` has a rejection handler, and `request` never rejects anyway, so there is no unhandled rejection.
  - `send()` is in a try block and catches the binding's promise.
  - The timing cost is one extra microtask per request.
  - Nothing in app/ or the tests assigns `__remote`, deletes it or tests `'__remote' in`. Making it a getter/setter breaks nothing: 51/51 twice.
- **Cap.** A full suite records 160 events (137 mac-in, 23 page), far under 6,000.
- **Forced failure.** It printed what each hypothesis needs: `settings.performLock` true, the gain set, then `settings.performLock` false reaching the Mac; 0 state changes; 0 acks not ok; 0 rate-limited. That matches the author's claim.
- **Public safety.**
  - No /Users or /var paths, names or tokens in the diff.
  - The CI output will contain test-store values and state messages only.
  - Auth and trust messages never reach mac-in, because the server handles them itself.
- **Re-run numbers**, checked in rerun-rw.txt and rerun-maccheck.txt:
  - remote 27/27 and remote-full 51/51;
  - Lock overlay in 256 ms;
  - plugins-flood 60 ms, 122,607 dropped;
  - governor shape 3 refused 4 of 6;
  - control longest wait 4.0 ms;
  - selftest PASS.
  - "6 of 6" jobs is the coordinator's figure: I have logs for 2 of the 6 jobs.

## Runs

| Run | Result |
|---|---|
| remote-full WebKit, run 1 at 31148285 | 51/51 (1 skipped), 101 s |
| remote-full WebKit, run 2 | 51/51 (1 skipped), 100 s |
| remote-full WebKit, Lock overlay forced to fail, plus an event-count print (scratch) | 50/51 as intended. Diagnostics: 4 mac-in (performLock true, gain, performLock false, subs), 0 page events, 0 refused. Suite total: 160 events, none dropped for the cap. Restored |
| remote-full WebKit, page events printed for the reload tests (scratch) | 51/51. Tap recorded after B5-2's reload and Remove at the Mac. The untapped-context tests showed 0 page events. Restored |
| `node --test test/unit/selftest/selftest-scripts.test.mjs`, baseline | 25/25 |
| same, call site back to the fractional stamp | 24/25: R1-7 not ok |
| same, fractional stamp written `* 1_000` | 24/25: R1-7 not ok |
| same, harmless `: Double` annotation | 24/25: R1-7 not ok (brittle) |
| same, decoy pageStampMs line, `late` on a fractional `s2` | 25/25: escapes |
| same, restored | 25/25 |
| swift-unit | ok 1639 |
| `git status` afterwards | clean apart from `node_modules` |

The directory form, `node --test test/unit/selftest/`, fails with MODULE_NOT_FOUND on Node 22. Running the file directly, or `npm run test:unit` with its glob, works.
