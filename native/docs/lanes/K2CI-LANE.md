# Lane K2CI (builder): switchon-a K-2 red on Linux CI

Brief: CI native-core run 46956910754 on 62529b3f fails `unit.hostkit-remote-switchon-a`, case "nits-skeptic K-2",
lines 4598/4599 (the reader `w` that keeps up is dropped before seq 7), in build-test (ubuntu) and sanitizers. Decide
(a) test-timing assumption vs (b) K-2 rule bug, with evidence; fix; gate (hostkit scope); CONTRACT_CHANGES
`## K2CI`. Never push.

## Steps
- [x] Read the K-2 rule (`v2Dispatch` Patch, `flush` cap fall) and the test; hand-compute the queue per publish
- [x] Reproduce: Release locally passes 5/5 (also taskset -c 0 + busy loop); reproduced CI's exact signature
      (only 4598/4599) in a netns with `tbf` on lo at 4 and 2 mbit; 8 mbit passes
- [x] Failing-first tests (582646a): fail on 62529b3f and on 722b758^ (pre-K-2), pass with the fix and under tbf
- [x] Server fix (e7d8a25): base frames flushed once; patch rise while queue + patch <= kMaxOut + 2 x publishMax
- [x] ctest -R hostkit 33/33 in Release, clang++-20 -Werror, ASan+UBSan; fixtures clean
- [ ] Loop x20 (switchon-a, reserve2, round7; ASan, taskset -c 0,1 + busy loop): /home/claude/scratch/k2ci/loop.sh,
      results in /home/claude/scratch/k2ci/loop/summary.txt (rerun the script if the box restarted)
- [x] CONTRACT_CHANGES `## K2CI` (9b15cc4), REMOTE-FULL out-queue row

## Findings
- F1 (a, the CI red): phase 2 publishes 4 x 500 KB, one per `w.pump(400)`. The rise needs `out <= kMaxOut` at
  publish, so w must drain >= ~244 KB in each 400 ms (~600 KB/s) or the next patch finds it "behind", gets no rise,
  and `out` passes the old cap. Phase 1 needs only 600 KB in ~5.3 s (~115 KB/s). Locally (kernel 6.18) the server's
  queue empties within 1 ms of each publish. With `tbf rate 4mbit` on a netns lo: patch 5 finds out=355709 > 262144,
  queue 839554 > cap 774227: DEAD, exactly 4598/4599. So the test assumes a loopback drain rate.
- F2 (b): the base path (`v2SendBase` catch-up, and Snap with `more`) sets `outCap` then `wsSend`s frame by frame;
  the first (small snapshot) frame's `flush` sees out <= kMaxOut and resets outCap to 0, so the next frame (a
  400 KB patch) is dropped at once. In the test, `s` dies at its hello (DEAD out=329378 cap=0), so the "non-reader
  is dropped" half is vacuous. In the field: a phone that missed R2-N3's pieces is dropped on every catch-up.
- F3 (b): 2 x 393 KB in one turn (the control-character save the review says is covered): patch 1 raises to
  393+256 KB, patch 2 finds ~390 KB queued (> kMaxOut), no rise, 786 KB > 649 KB: dropped. The test's 400 + 200
  KB fits under the first rise by luck.

## Next
Wait for the loop, record the numbers here and in CONTRACT_CHANGES, delete build/asan, report.

## Handoff (2026-12-02 21:35Z, cloud orchestrator → Mac mini)
- Pushed **unreviewed** so the work survives the cloud box: full remote is off by default; hostkit 33/33 on g++ Release,
  clang++-20 -Werror and ASan+UBSan were reported by the builder before the stop (Release 33/33 re-confirmed in its last
  message); the x20 stress loop reached 8/20 per suite, all PASS, then was stopped for the move.
- **Still owed before switch-on:** the skeptic review (stub with its checklist in
  `native/docs/reviews/k2ci-skeptic.md`, verdict pending) incl. the memory-bound PoC for `kMaxOut + 2 x publishMax`;
  the remaining 12/20 loop iterations; CI green on Linux.
