# LANE K2CI-DOCS (builder)

Brief: on top of the K2CI skeptic's branch `review-k2ci` (33c7b526, verdict MERGE AFTER FIXES,
`native/docs/reviews/k2ci-skeptic.md`), fix S1 (the stated out-queue bound is wrong in CONTRACT_CHANGES `## K2CI`,
`native/docs/lanes/REMOTE-FULL.md` §4.9 and the comment at `remote_server.cpp` ~:2410; also REMOTE-FULL N8 "64 KB
frames" and "shared refcounted chunks"), mark the K-2 cap as pending Ryan's decision, and fix test nits N5 (pair case's
second pong wait) and N4 (`maxGapMs` never checked). No server behaviour change; comments only in the .cpp.
Gates: hostkit scope in Apple clang Release, llvm@20 `-Werror` (26.5 SDK), Apple clang ASan+UBSan; pair case x20.

## Steps

- [x] S1 docs: CONTRACT_CHANGES, REMOTE-FULL, remote_server.cpp comment (`git diff -w` comment-only)
- [x] N5: pair case waits for a fresh pong; show it failing without the fix
- [x] N4: pair case checks `maxGapMs`; show it failing with an injected stall
- [ ] Gates x3 (Release 34/34 done), pair case x20 (Release), fixtures check
- [ ] Report

## Next step

Gates: llvm@20 -Werror, then ASan+UBSan, then pair case x20 (Release).

## Findings / notes

- S1 (`d8c9a4c5`): CONTRACT_CHANGES `## K2CI` (F3 bullet corrected; new bullets "The memory bound, corrected by the
  K2CI review" and "K-2's cap is pending Ryan's decision"), REMOTE-FULL §4.9 (WS downstream: one frame per message,
  N8; out-queue row: per-socket `std::string`, 1 572 864 B patch, 6 029 312 B base, 28 sockets = 42 / 161 MiB, N3, K-2
  pending Ryan), `remote_server.cpp` comments at the Snap cap and the Patch rise. `git diff -w 33c7b526 --
  remote_server.cpp`: every added/removed line starts with `//` (checked with grep: no non-comment line). REMOTE-FULL
  :708 ("Not yet: 64 KB downstream fragmentation and shared refcounted chunks") was already right; unchanged.
- N5 fix: count pongs before the ping, wait from `texts.size()` (`waitFor(..., &at)`), then
  `CHECK(w.count("\"pong\"") == pongs + 1)`. **Shown failing without the fix:** the same CHECK with the old wait
  (`waitFor("\"pong\"", 20000)`, no `from`; uncommitted, restored with `git checkout --`) fails 3/3 Release runs at
  the second pair, `CHECK( 1 == 2 )`: the old wait returned on the first pair's pong without pumping, so the second
  pong had not arrived. With the fix: passes (`.probe/n5-old-wait.txt`).
- N4 fix: `CHECK(w.maxGapMs < kMaxGapMs)` after each pair, `kMaxGapMs` = 5000 ms, justified in the comment (idle
  Mac: gap 0-1 ms, pair drains in 22-30 ms; K2CI-FIX's probe: <= 1 ms beside 16 busy loops at normal priority, only a
  deliberately starved process at background QoS reached 1.1-2.9 s; CI drained steadily at ~115-190 KB/s; the
  server's poll tick is 200 ms; stallMs stays 15 s). **Shown failing without the fix:** a local, uncommitted server
  stall (`flush`: once, after a partial send with > 600 KB still queued, `usleep(RIG_K2CI_STALL_MS)`), Release:
  - with the check: stall 0 passes; 6000 ms fails `CHECK( 5680 < 5000 )` (seq 2..3: 805 050 B in 5 729 ms);
    12 000 ms fails `CHECK( 11657 < 5000 )`;
  - without the check (old test, same stall): 6000 ms and 12 000 ms both **pass** (longest gap 5 671 / 11 674 ms,
    printed only in INFO). Logs: `.probe/n4-stall-new.txt`, `.probe/n4-stall-old.txt`. Both files restored with
    `git checkout --`.

## Open questions
