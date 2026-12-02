# Lane K2CI-FIX (builder): K2CI's own test red on Linux CI

Brief: CI run 46975025616 on 7800d52 (K2CI) is red on `build-test (ubuntu-latest)` in K2CI's new case "K2CI: R2-N3's
pieces of one save (2 x 393 KB, then 2 x 500 KB ...)" (test_remote_v2_server.cpp :4627 seq 3 not in 5 s, :4633 seq 5
not in 5 s, :4635 3 == 4). Decide (a) server bug (slow reader dropped / patch lost) vs (b) test depends on drain rate,
with evidence; fix (server + failing-first test, or progress-driven test that still proves all 4 patches arrive and
the phone is not dropped). Don't widen the per-socket cap. Gates (macOS): Apple clang Release, llvm@20 clang++
-Werror, Apple clang ASan+UBSan; `ctest -R hostkit`; failing case x20; fixtures clean. Never push, never stash.

## Steps
- [x] Read the CI log (ubuntu job 143800220511): only this case fails; `CHECK_FALSE(w.eof)` at 4628 and 4634 PASS
- [ ] Sanitizers job of 46975025616 and run 46977835695 (4c5acfc1): were still in progress at 21:50Z; check again
- [x] Release build in build-rel (Apple clang, ccache); case passes locally, 0.33 s per phase (incl. 300 ms sleep)
- [ ] Reproduce under load (taskpolicy -b, stress loop, smaller rcvbuf) with the timing probe (WIP commit, env K2T)
- [ ] Fix: progress-driven wait (stall timeout, not wall time) -- if (b) holds
- [ ] Gates x3 configs, x20 loop, fixtures; remove the K2T probe before the final commit

## Findings so far
- F1 (b, evidence from the log): w is never dropped (eof false at both checks) and the count at the end is 3. Seq 3
  missing after phase 1 and seq 5 missing after phase 2 with count 3 means the phone got exactly 2, 3, 4, in order:
  the frames came, just slower than 5 s per phase (~786 KB in > 5.3 s, i.e. < ~150 KB/s). No loss, no drop.
- F2 (b, from the code): after a phase's two publishes the queue only shrinks; `flush` resets outCap to 0 only once
  out <= kMaxOut, and out never grows again in that phase, so no drain rate can drop w. The only thing a slow drain
  changes is how long the frames take: the 5000 ms waits encode a minimum drain rate.
- Likely why CI is slow (guess, unverified): no TCP_NODELAY on the server + 4 KB SO_SNDBUF + 16 KB SO_RCVBUF on
  loopback (MSS ~64 KB): Nagle + delayed ACK can pace the stream to a few KB per ACK round on a busy 2-CPU runner.

## Next
Reproduce slowness under load locally, then write the progress-driven wait.
