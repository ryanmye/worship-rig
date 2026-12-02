# Lane K2CI (builder): switchon-a K-2 red on Linux CI

Brief: CI native-core run 46956910754 on 62529b3f fails `unit.hostkit-remote-switchon-a`, case "nits-skeptic K-2",
lines 4598/4599 (the reader `w` that keeps up is dropped before seq 7), in build-test (ubuntu) and sanitizers. Decide
(a) test-timing assumption vs (b) K-2 rule bug, with evidence; fix; gate (hostkit scope); CONTRACT_CHANGES
`## K2CI`. Never push.

## Steps
- [x] Read the K-2 rule (`v2Dispatch` Patch, `flush` cap fall) and the test; hand-compute the queue per publish
- [x] Reproduce: Release locally passes 5/5 (also taskset -c 0 + busy loop); reproduced CI's exact signature
      (only 4598/4599) in a netns with `tbf` on lo at 4 and 2 mbit; 8 mbit passes
- [ ] Failing-first tests (deterministic K-2 rewrite; 2 x 393 KB in one turn; catch-up with the pieces)
- [ ] Server fix (base frames flushed once; patch cap rule bounded by a ceiling instead of "<= kMaxOut queued")
- [ ] Gates (g++ Release, clang++-20 -Werror, ASan+UBSan; loops of 20), fixtures check
- [ ] CONTRACT_CHANGES `## K2CI`, final report here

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
Write the failing-first tests.
