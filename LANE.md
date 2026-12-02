# LANE MAINMERGE: merge main into v2-native (RELEASE-CHECKLIST-2.0 step C5)

Base: origin/v2-native 155cec69; main 853f378d (v1.1.2).
Goal: v2-native contains main, so release day is a fast-forward push of a gated commit to main.

## Checklist
- [ ] inventory: every main commit since the merge base, what it changed, whether v2-native supersedes it
- [ ] merge (a real merge commit, not a rebase); resolve 12 conflicts keeping v2-native behaviour + any 1.1.x fix not superseded
- [ ] migration: a 1.1.2 library/backup (fields 1.1.2 added) migrates into 2.0 correctly (D47 dropped Fit to my touch)
- [ ] release.yml (1.x workflow) kept per v2-native; site per v2-native + any 1.1.2 text still true
- [ ] gates: shell-unit, unit, settings, migration-1x, ui-v6, ui-v6-edit, edit-v2, touch suites; fixtures untouched
