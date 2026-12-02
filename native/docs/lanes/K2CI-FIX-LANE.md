# Lane K2CI-FIX (builder): K2CI's own test red on Linux CI

Brief: CI run 46975025616 on 7800d52 (K2CI) is red on `build-test (ubuntu-latest)` in K2CI's new case "K2CI: R2-N3's
pieces of one save (2 x 393 KB, then 2 x 500 KB ...)" (test_remote_v2_server.cpp :4627 seq 3 not in 5 s, :4633 seq 5
not in 5 s, :4635 3 == 4). Decide (a) server bug (slow reader dropped / patch lost) vs (b) test depends on drain rate,
with evidence; fix (server + failing-first test, or progress-driven test that still proves all 4 patches arrive and
the phone is not dropped). Don't widen the per-socket cap. Gates (macOS): Apple clang Release, llvm@20 clang++
-Werror, Apple clang ASan+UBSan; `ctest -R hostkit`; failing case x20; fixtures clean. Never push, never stash.

**Verdict: (b), a test that depended on the drain rate. Test-only fix; server and per-socket cap unchanged.**

## Steps
- [x] CI logs. ubuntu 143800220511 (7800d52): only this case; `CHECK_FALSE(w.eof)` at 4628 / 4634 PASS.
      sanitizers 143800220202 (7800d52, ASan+UBSan preset): same case, phase 2 only (:4633 seq 5, :4635 3 == 4),
      eof false, no ASan / UBSan report in the log. ubuntu 143810548898 (run 46977835695 on 4c5acfc1): identical to
      the first (4627, 4633, 4635); its sanitizers 143810548841: identical to the 7800d52 sanitizers job (phase 2 only,
      no sanitizer report). All four red jobs: one case, w never dropped, nothing else failed
- [x] Release build (Apple clang, ccache, build-rel); the case passes idle: 26-30 ms per phase after the 300 ms sleep
- [x] Reproduced locally (old test). Load: 16 `nice yes` (default nice 10) + the test under `taskpolicy -b`
      (.probe/load.sh): 13 of 15 FAIL (8x :4627, 11x :4633, 11x :4635, 3x :4634 w.eof = the phase-2 cascade
      drop, 1x fixture setup :329). Only 12 `taskpolicy -b yes` (E-cores only): 20/20 pass. A first probe with 20
      `yes` + `taskpolicy -b`: 1 of 10 failed (phase 1 6003 ms, then w dropped in phase 2)
- [x] Fix (test only, 5330dbed + 4698e88c): `Ws::waitForProgress` (gives up at EOF, after 15 s with no byte, or
      50 s in all); each pair is published while the server thread is parked (holdServer), so both pieces are in one turn; a
      ping before each pair (the server's wsIdleMs is 60 s from the socket's last message); phase 2 starts only
      once phase 1 drained (REQUIRE); all four patches checked whole, once each, in order. The nits-skeptic K-2
      case and the K2CI catch-up case had the same 5 s waits on small sockets (CI was at their edge): same change
- [x] New test under the 16 `nice yes` load: 12 of 12 PASS (phases 47 ms .. 17.1 s; 9 phases over 5 s) before a
      session restart killed the loop (.probe/load-new-fg16.txt)
- [x] Failing-first kept: with the pre-K2CI server (7888b072^ remote_server.cpp) all three cases fail (K2CI pair
      case: w dropped in phase 1 after 45 KB, 3/3 runs; K-2: s dropped at its catch-up; catch-up case: p dropped)
- [x] Gates on 1c5f42a4 (the pair case only): ctest -R hostkit 33/33 in all three configs
- [x] Gates on 5330dbed / 87fbf42c (same native tree): 33/33 x3 configs; x20 Release 20/20; fixtures clean
- [x] Load run on 5330dbed (3 cases x10, 16 `nice yes`, test at `taskpolicy -b`): 7 pass, 3 fail: twice
      waitForProgress gave up after 5 s with no byte (pair case: 766 KB of 1 MB at 15.4 s; 794 KB of 805 KB at
      35.6 s), and in those same runs the fixture's own short waits failed too (Ws handshake 1 s :137, welcome 3 s
      :355). Gap probe (4ef44a20): the same case at normal priority beside 16 `nice yes` drains in 26-141 ms, gap
      <= 1 ms (10/10); at background QoS 2-19 s per phase, longest gap up to 2.9 s (10/10). So the stalls are the
      test process starved by priority (background QoS under nice-10 busy loops), not the server or TCP
- [x] stallMs 5 s -> 15 s (4698e88c). Gates on 4698e88c: 33/33 in Apple clang Release, llvm@20 -Werror, ASan+UBSan;
      x20 Release 20/20; fixtures clean
- [x] Final load run on 4698e88c (3 cases x6, 16 `nice yes`, test at `taskpolicy -b`): 6/6 pass, longest gap
      1.1 s (.probe/load-4698.txt)

## Commits on lane-k2ci-fix (on 4c5acfc1)
57b8f159 WIP probe (removed again in 039667f0), 039667f0 / a6df891b WIP test, 5330dbed the fix (three cases),
4ef44a20 gap tracking, 4698e88c stall 15 s; the rest are LANE.md. Only `test_remote_v2_server.cpp` and LANE.md change.

## Findings
- F1 (b, CI log): w is never dropped (eof false at both checks) and the count at the end is 3. Seq 3 missing after
  phase 1 and seq 5 missing after phase 2 with count 3 means w got exactly 2, 3, 4, in order: the frames came, just
  slower than 5 s per phase. No loss, no drop. Rates implied by CI: the K-2 case's 600 KB in 5.3 s passes (> ~115
  KB/s), this case's 786 KB in 5.3 s fails on ubuntu (< ~150 KB/s), the ASan job's 1 MB in 5.3 s fails (< ~190
  KB/s). Same on both commits: a steady drain rate on that runner, not a flake.
- F2 (b, code): after a pair's turn the queue only shrinks; `flush` drops outCap to 0 only once out <= kMaxOut and
  nothing more is queued in that phase, so no drain rate can drop w. The 5000 ms waits encoded a minimum drain rate.
- F3 (local repro): when phase 1 timed out, phase 2 published 2 x 500 KB on top of phase 1's undrained remainder;
  past kMaxOut + 2 x publishMax the per-socket bound dropped w (eof after ~0.5 s). That is the bound working as
  designed (a cascade of the timed-out phase 1), not the rule under test; the new test REQUIREs phase 1 drained.
- F4: authedV1 (500 ms for the 101) is too tight under load; the trigger socket is a `Ws` (waits 20 s for ready).
  Fixture helpers (pairing 3 s, welcome 3 s) still fail under extreme load (40 `yes` + background QoS), in every
  test; not touched.
- F5 (toolchain, not this lane): `$(brew --prefix llvm@20)/bin/clang++` (20.1.8) with the macOS 27 SDK fails in
  rig_core: `param.h:36 FLT_MAX undeclared`. The 27 SDK's math.h includes <float.h> with `__need_infinity_nan`
  (under `__has_feature(modules)`), which takes libc++'s float.h guard, so a later <cfloat> gets no FLT_MAX. The 26.5
  SDK lacks that block: the gate uses `-DCMAKE_OSX_SYSROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk`.
  Worth a line in MACMINI.md §2 (not changed here).
- Why GitHub's runner drains that slowly (guess, unverified): no TCP_NODELAY on the server + the test's 4 KB
  SO_SNDBUF + 16 KB SO_RCVBUF on loopback; Nagle + delayed ACK on a busy 2-CPU runner. The field server uses the
  system send buffer (sendBufferBytes = 0). Not changed.

## Per-socket cap (K-2 memory bound)
This lane changes only tests; `remote_server.cpp` is untouched, so the cap is exactly K2CI's: a patch raises the cap
while queue + patch <= kMaxOut + 2 x publishMax = 256 KB + 1 MB = 1.25 MB, to queue + patch + kMaxOut, so the worst
case per socket is ~1.5 MB queued (1 572 864 B); pre-K2CI it was ~1 MB (rise only at <= 256 KB queued: <= 768 KB +
256 KB). A base still allows snapshot size + 256 KB (up to ~4.25 MB). Ryan's default is "keep the 1 MB bound"; his
answer is pending; not changed here.

## Unverified / open
- That GitHub's Linux runners go green: only CI can show it (needs a push by the orchestrator).
- Why the runner drains a 4 KB-send / 16 KB-receive loopback socket at ~115-190 KB/s (see the TCP guess above).
- My local repro slows the test by starving the process (background QoS under nice-10 busy loops), not by CI's
  mechanism (a slow socket drain with the CPU mostly free: ctest runs serially there). It reproduces the same
  signature (seq 3 / seq 5 late, w not dropped) and the same cascade, but is not the same cause.
- The fixture helpers' own short waits (pairing 3 s, Ws handshake 1 s, welcome 3 s) fail under that starvation in
  every test of the file; untouched (out of scope, and CI has not shown them failing).
- Build dirs to delete when the lane merges: build-rel (26 MB), build-clang20 (25 MB), build-asan (234 MB), .probe.

## Load used (machine shared with the other session)
16 `nice yes` per run (coordinator: 10-20), killed at the end of each run (trap in .probe/load.sh). One mistake
early on: two of my 20-`yes` loops overlapped (40 processes, load ~80) for a few minutes; killed.
