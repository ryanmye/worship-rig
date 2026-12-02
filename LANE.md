# LANE MAINMERGE: merge main into v2-native (RELEASE-CHECKLIST-2.0 step C5)

Base: origin/v2-native 155cec69; main 853f378d (v1.1.2, tag v1.1.2 = 5473b04e).
Goal: v2-native contains main, so release day is a fast-forward push of a gated commit.

## Checklist
- [x] inventory: native/docs/reviews/mainmerge-inventory.md
- [x] merge f22b2036 (real merge commit); 12 conflicts resolved to v2-native behaviour + 1.1.2 velocityDb guards
- [x] migration: v1.1.2 fixtures (git archive v1.1.2, touch112 via real UI) + migration-1x/v112.test.mjs (6 pass)
- [x] release.yml per v2-native; site per v2-native + Dynamics 60 dB line; 1.1.2 note's 2.0 line corrected
- [x] docs: CONTRACT_CHANGES "MAINMERGE", RELEASE-CHECKLIST C5 done
- [x] gates: all PASS except migration-1x's pre-existing D9 (also fails on 155cec69); numbers in the inventory
- [x] origin/v2-native still 155cec69, origin/main still 853f378d: no re-merge needed

## Findings
- main touched app/js/engine only by a JSDoc line (5473b04 `1..3` → `1..6`); kept v2-native's engine byte-identical.
- migration-1x `d8-skeptic` "D9: past the cap…" fails on origin/v2-native 155cec69 too (2 toasts, expects 3 at
  size 2432477): pre-existing, not from this merge.

## Next
Hand back; skeptic review of the lane.

## Skeptic (mainmerge-skeptic, 2026-12-02)
- [x] 1 ancestry + content (diff vs v2-native, reset auto-merges, conflicts, main commits, 1.1.1 writer side vs D11)
- [x] 2 rig.v1.1x case (2.0 already lists/restores it; test with tag v1.1.2's store added)
- [x] 3 v1.1.2 fixtures regenerate (same after id/time/port normalisation) + 7 mutations all caught
- [x] 4 D9 "past the cap" failure: test predictor (fixed, 5/5)
- [x] 5 release paths, package.json 1.1.2 vs native 2.0.0 readers (none in 2.0)
- [x] 6 engine comment / BACKLOG
- [x] 7 gates: all PASS on e03120c8 (migration-1x 123/0); build-lint --no-boot 46/46
- [x] report native/docs/reviews/mainmerge-skeptic.md (verdict MERGE)
Findings:
- F1 (fixed 347d0ff2): d8-skeptic D9 predictor assumed the first toast lands on the cap; app follows D9.
- F2 (fixed c75a99e0): inventory says 2.0 never reads rig.v1.1x; it does (keptLibraries 'separate'). Test with the
  shipped 1.1.2 store added.
- O1: Settings label 'the separate library of Worship Rig 1.1.1' is also 1.1.2's (wording only).
- O2: restoring the separate library keeps 2.0's device-local settings (S3), so a Range set in 1.1.2 there is not
  brought over.
