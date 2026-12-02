# Lane K2CI-FIX (builder): K2CI's own test red on Linux CI

Brief: CI run 46975025616 on 7800d52 (K2CI) is red on `build-test (ubuntu-latest)` in K2CI's new case "K2CI: R2-N3's
pieces of one save (2 x 393 KB, then 2 x 500 KB ...)" (test_remote_v2_server.cpp :4627 seq 3 not in 5 s, :4633 seq 5
not in 5 s, :4635 3 == 4). Decide (a) server bug (slow reader dropped / patch lost) vs (b) test depends on drain rate,
with evidence; fix (server + failing-first test, or progress-driven test that still proves all 4 patches arrive and
the phone is not dropped). Don't widen the per-socket cap. Gates (macOS): Apple clang Release, llvm@20 clang++
-Werror, Apple clang ASan+UBSan; `ctest -R hostkit`; failing case x20; fixtures clean. Never push, never stash.

## Steps
- [x] Read the CI log (ubuntu job 143800220511): only this case fails; `CHECK_FALSE(w.eof)` at 4628 and 4634 PASS
- [x] Sanitizers job 143800220202 of the same run (ASan+UBSan preset): same case, only phase 2 (:4633 seq 5, :4635
      3 == 4), eof false, no ASan/UBSan report anywhere in the log. Run 46977835695 (4c5acfc1): still running
- [x] Release build in build-rel (Apple clang, ccache); case passes idle, 0.33 s per phase (incl. 300 ms sleep)
- [x] Reproduced locally under load (old test): `taskpolicy -b` test + 20 `yes` loops, 1 of 10 failed (phase 1
      6003 ms). With the load the coordinator asked for (16 `nice yes`, test at `taskpolicy -b`, .probe/load.sh):
      old test 13 of 15 FAIL (8x :4627 seq 3, 11x :4633 seq 5, 11x :4635 count, 3x :4634 w.eof = the phase-2
      cascade drop, 1x fixture setup :329); 12 `taskpolicy -b` bg-only `yes` loops: old test 20/20 pass
- [x] Fix (test only): `Ws::waitForProgress` (stall 5 s, cap 50 s), each pair parked into one turn (holdServer),
      ping before each pair (wsIdleMs), phase 2 only after phase 1 drained, all 4 patches checked whole + in order
- [x] New test under the same 16 `nice yes` load: 12 of 12 PASS (phases 47 ms .. 17.1 s, 9 phases > 5 s) before
      the session restart killed the loop (.probe/load-new-fg16.txt). An earlier run under 40 `yes` (two of my loops
      by mistake, plus the other session) failed in fixture setup (pairing / welcome 3 s), not in this case
- [ ] Failing-first still holds: new test against the pre-K2CI server (7888b072^ remote_server.cpp) must fail
- [ ] Gates x3 configs, x20 Release loop, fixtures

## Findings
- F1 (b, CI log): w is never dropped (eof false at both checks) and the count at the end is 3. Seq 3 missing after
  phase 1 and seq 5 missing after phase 2 with count 3 means w got exactly 2, 3, 4, in order: the frames came, just
  slower than 5 s per phase (~786 KB in > 5.3 s, i.e. < ~150 KB/s). The ASan job: phase 1 made it, phase 2 (1 MB)
  did not, same shape. No loss, no drop.
- F2 (b, code): after a pair's turn the queue only shrinks; `flush` drops outCap to 0 only once out <= kMaxOut, and
  out never grows again in that phase, so no drain rate can drop w. A slow drain only changes how long the frames
  take: the 5000 ms waits encoded a minimum drain rate (~150-190 KB/s).
- F3 (local repro, old test): under `taskpolicy -b` + 20 busy loops, phase times 0.4-6 s; one run hit 6003 ms in
  phase 1 (the CI signature) and then w WAS dropped in phase 2 (eof after 522 ms): phase 2 published 2 x 500 KB on
  top of phase 1's undrained remainder, past kMaxOut + 2 x publishMax, so the per-socket bound dropped it. That is
  the bound working as designed (a cascade of the timed-out phase 1), not the rule under test; the new test REQUIREs
  phase 1 drained before phase 2.
- F4: authedV1 (500 ms for the 101) is too tight under that load (3 of 20 runs); the trigger is now a `Ws`.
  Under that load one phase took 25.5 s for 1 MB (~40 KB/s) while still progressing, hence the 50 s cap + a ping
  before each pair (the server's wsIdleMs is 60 s from the socket's last message).
- Likely why CI is slow (guess, unverified): no TCP_NODELAY on the server + 4 KB SO_SNDBUF + 16 KB SO_RCVBUF on
  loopback; Nagle + delayed ACK on a busy 2-CPU runner. Not changed here.

## Per-socket cap (K-2 memory bound)
This lane changes only the test; the server's cap rule is untouched. For the record, K2CI (7888b072) already has a
patch rise while queue + patch <= kMaxOut + 2 x publishMax (1.25 MB), cap = queue + patch + kMaxOut, so the worst
case per socket is ~1.5 MB queued (pre-K2CI ~1 MB). That is above Ryan's default "keep the 1 MB bound"; flagged for
the K2CI skeptic / orchestrator, not changed here.

## Next
Failing-first against the pre-K2CI server, then gates (C++: .probe/gate.sh, results in .probe/gates-*.txt).
