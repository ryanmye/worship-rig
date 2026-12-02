# LANE NITS: remote-lane nits (handoff §5.3, §5.4)

Base: origin/v2-native f8ac9111.
Sources: native/docs/reviews/chart-history-skeptic-2.md (R2-N1/N2/N3/N5/N6/N7/N9/N10), native/docs/reviews/reserve-followups-skeptic.md (N-2..N-6, N-8, N-9).

## Checklist
- [x] triage each: still applies? fix now (small, testable) or 2.0.x with reason; table in native/docs/reviews/nits-triage.md
- [x] R2-N3 first (chart patch carries whole history; >512 KB publish limit with CJK + history): split patches (f320acba, 9f98355c)
- [x] N-9 (trust change not re-trimmed until next auth): retrimAfterTier (8be0a756)
- [x] fixes with failing-first tests; security fixes with PoC numbers (N-9: 8 -> 3 sockets, pairing 0/6 -> 6/6)
- [x] CONTRACT_CHANGES "## NITS: remote-lane nits", REMOTE-FULL notes, BACKLOG 2.0.x
- [ ] gates: hostkit Release / clang++-20 -Werror / ASan + dev-remote-tools + full ctest + fixtures; remote-full, remote, unit; shell-unit, chart, edit-v2, ui-v6, ui-v6-edit, settings
- [ ] ASan stress: switchon-a x20 under taskset -c 0,1 + busy loop
- [ ] rebase onto origin/v2-native if moved; delete build dirs

## Also fixed
R2-N2 (561b8196), R2-N5 (d2907595), R2-N9/N10 comments (ea9f4c1a), N-4 doc.

## Next
Run gates one at a time (logs in /home/claude/scratch/nits/).
