# LANE NITS: remote-lane nits (handoff §5.3, §5.4)

Base: origin/v2-native f8ac9111.
Sources: native/docs/reviews/chart-history-skeptic-2.md (R2-N1/N2/N3/N5/N6/N7/N9/N10), native/docs/reviews/reserve-followups-skeptic.md (N-2..N-6, N-8, N-9).

## Checklist
- [ ] triage each: still applies? fix now (small, testable) or 2.0.x with reason; table in native/docs/reviews/nits-triage.md
- [ ] R2-N3 first (chart patch carries whole history; >512 KB publish limit with CJK + history)
- [ ] N-9 (trust change not re-trimmed until next auth)
- [ ] fixes with failing-first tests; security fixes with PoC numbers
- [ ] CONTRACT_CHANGES, gates per remote-lane map
