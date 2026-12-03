# LANE METER-NITS (builder)

Brief: fix four nits from native/docs/reviews/meter-skeptic-2.md, each with a test that fails without its fix.
N1 pin `METER_SLACK_MS` with an uneven-tick test (and centre the slack if the earlier review's off-centre point is
real); N2 track the pulse subscription separately so a source with no unsubscribe isn't re-subscribed on each `subs`;
N3 `remote-v2-meters` must record and require evidence the ordered-out page was hidden, and the `window == nil`
branch must not pass on the shown rate alone; N5 the meter gate on a monotonic clock (`performance.now()`), the
negative-age-is-due behaviour still tested. Engine frozen; full remote off by default; CONTRACT_CHANGES
`## METER-NITS`. Worktree wt-meter-nits, branch lane-meter-nits from origin/v2-native 18409ef9. Never push.

## Steps

- [x] N2 pulse subscription tracked separately + test
- [x] N5 monotonic meter clock + test
- [x] N1 slack test (uneven ticks) + centre the slack
- [x] N3 self-test evidence of hidden + window == nil fails
- [x] CONTRACT_CHANGES (numbers to add) `## METER-NITS`
- [x] Gate 1: node unit tests (220: 215 pass, 0 fail, 5 skipped)
- [ ] Gate 2: run-all remote,remote-full (ports free first)
- [x] Gate 3: check.sh apple-mac,selftest (7b76f9b, 3 runs PASS) + negative controls A (pulse off) and B (page says visible): both FAIL remote-v2-meters only
- [ ] Final report here

## Next

Gate 2 (run-all remote,remote-full), then the final report.

## Findings

- This Mac's session is locked (self-test remote-session-lock: "locked at launch"), so the "shown" span is hidden
  too: page hidden/hidden, timer throttled. Pulse disabled gives shown 1.0/s here (the review saw 14.3/s shown, so
  its session was presumably unlocked). The detail now reports each span's page state.

## Open questions
