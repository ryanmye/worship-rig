# LANE MAINMERGE: merge main into v2-native (RELEASE-CHECKLIST-2.0 step C5)

Base: origin/v2-native 155cec69; main 853f378d (v1.1.2, tag v1.1.2 = 5473b04e).
Goal: v2-native contains main, so release day is a fast-forward push of a gated commit.

## Checklist
- [x] inventory: native/docs/reviews/mainmerge-inventory.md
- [x] merge f22b2036 (real merge commit); 12 conflicts resolved to v2-native behaviour + 1.1.2 velocityDb guards
- [x] migration: v1.1.2 fixtures (git archive v1.1.2, touch112 via real UI) + migration-1x/v112.test.mjs (6 pass)
- [x] release.yml per v2-native; site per v2-native + Dynamics 60 dB line; 1.1.2 note's 2.0 line corrected
- [x] docs: CONTRACT_CHANGES "MAINMERGE", RELEASE-CHECKLIST C5 done
- [ ] gates: shell-unit, unit, settings, migration-1x, ui-v6, ui-v6-edit, edit-v2, chart, native-midi, test/unit/release,
      build-lint --no-boot, fixtures git status
- [ ] re-merge origin/v2-native if it moved

## Findings
- main touched app/js/engine only by a JSDoc line (5473b04 `1..3` → `1..6`); kept v2-native's engine byte-identical.
- migration-1x `d8-skeptic` "D9: past the cap…" fails on origin/v2-native 155cec69 too (2 toasts, expects 3 at
  size 2432477): pre-existing, not from this merge.

## Next
Run gates (tools/cloud/gates.mjs), one at a time, background with logs.
