# LANE NITS: remote-lane nits (handoff §5.3, §5.4)

Base: origin/v2-native f8ac9111.
Sources: native/docs/reviews/chart-history-skeptic-2.md (R2-N1/N2/N3/N5/N6/N7/N9/N10), native/docs/reviews/reserve-followups-skeptic.md (N-2..N-6, N-8, N-9).

## Checklist
- [x] triage each: still applies? fix now (small, testable) or 2.0.x with reason; table in native/docs/reviews/nits-triage.md
- [x] R2-N3 first (chart patch carries whole history; >512 KB publish limit with CJK + history): split patches (b98da767, 645950d6)
- [x] N-9 (trust change not re-trimmed until next auth): retrimAfterTier (84efecea)
- [x] fixes with failing-first tests; security fixes with PoC numbers (N-9: 8 -> 3 sockets, pairing 0/6 -> 6/6)
- [x] CONTRACT_CHANGES "## NITS: remote-lane nits", REMOTE-FULL notes, BACKLOG 2.0.x
- [x] gates: hostkit Release / clang++-20 -Werror / ASan 33/33 each; unit 1177, remote 30/30, remote-full 49/49; shell-unit 500, chart 47/47, settings 134/134, ui-v6 98/98, ui-v6-edit 51/51, edit-v2 120/120; fixtures clean
- [x] ASan stress: switchon-a 0/20 failed under taskset -c 0,1 + busy loop
- [x] rebased onto cbeea867 (CONTRACT_CHANGES tail: both kept); build dirs deleted

## Also fixed
R2-N2 (843c2e5d), R2-N5 (beb63e25), R2-N9/N10 comments (badafd71), N-4 doc.

## Next
Done: final report to the orchestrator. Needs a skeptic review before merge (security: N-9 in remote_server.cpp).

## Skeptic (nits-skeptic, 2026-12-02)
- [x] review: native/docs/reviews/nits-skeptic.md, MERGE AFTER FIXES (fixes on the lane)
- [x] K-1 retrimAfterTier trims a batch's lowered devices together (B kept 0/2 -> 2/2)
- [x] K-2 a patch raises a kept-up socket's out cap (split pieces 0/2 -> 2/2 on a 4 KB send buffer)
- [x] S-A wording corrected (chart history counts: ~270-400 all-Chinese charts)
- [x] gates: hostkit g++ / clang-20 -Werror / ASan 33/33; stress 0/20 x3; JS 9 suites green; build dirs deleted
