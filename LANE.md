# LANE E2: leftovers (2.0)

Base: origin/v2-native c3466aec. Builder. Three flaky tests fixed for real (proved by repeated runs under a CPU hog),
then the BUILD_PLAN "Open items by owner" triage (fix small ones, move the rest to BACKLOG 2.0.x).

## Checklist
- [x] flaky: ui-v6 / ui-v6-edit flag-off purity race at select[setting-midi-clock] (196e486b, e0dc03b6)
- [x] flaky: chart contrast (U7b contrast + C-SHIP F1 toggle) (e0dc03b6)
- [x] flaky: native-shell files-download optional check (0f3c806b; Swift side only in CI mac-check)
- [x] triage BUILD_PLAN "Open items by owner" (both lists): native/docs/reviews/E2-triage.md, BACKLOG 2.0.x
- [x] prune leftover review build dirs (main worktree's build-int*, untracked)
- [ ] before/after runs under the hog: ui-v6 / ui-v6-edit after x6 each, chart before / after x3 each
- [ ] core gates: base c3466aec renders; g++ / clang++-20 / ASan full ctest + fixtures cmp (scratch/e2/chain.sh)
- [ ] JS gates: shell-unit, unit, settings, ui-v6, ui-v6-edit (UI6_PURITY_BASE=origin/v2-native), chart, native-shell,
      themes
- [ ] CONTRACT_CHANGES "## E2: leftovers" with numbers; rebase if origin moved; report

## Next step
Poll /home/claude/scratch/e2/seq.status (hog loops), then run scratch/e2/chain.sh (core), then gates.mjs.

## Findings so far
- 1a: two causes. (1) Settings' populateClock ran only on a midi 'devices' event after Settings subscribed, so a
  Settings built after MIDI answered kept an EMPTY clock select (the other side had "Off"); (2) the port list itself
  depends on MIDI timing / ports. midiReady() wait alone: after-runs still failed 3 of 4 under the hog.
- 1b: the contrast reads came 250 ms after `theme.apply`; colours fade over 80 ms (`.btn` transition) and a store
  write re-applies the stored theme. Failing values 1.34 / 1.56 = a colour mid-way. Now through settings.theme +
  pending + CSS transitions finished.
- 1c: CI mac-check logs: "N3 download.json" absent (not empty) in 3 of 4 runs (`files` list); the probe navigated the
  main frame (blob: page load) right after the download click.

## Open questions
- none
