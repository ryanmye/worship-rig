# LANE TOUCH3B (builder)

Brief (D60, Ryan 2026-12-02, answering touch3-skeptic Q1): the TOUCH3 starter-curve offer toast ("This looks like a
Roland FP-10: start from its touch curve?", 20 s, Use its curve) must not appear while the Perform view shows, in
the classic or the v6 layout. It comes on the next connection outside Perform or when Settings opens; a suppressed
offer must not spend `modelOffered`. Nothing else changes (the five starter curves stay as posted, D60 Q2). Engine
frozen; light lane, no native builds. Worktree wt-touch3b, branch lane-touch3b from origin/v2-native 2a495233,
rebased onto 16a6de23. Never push.

## Steps

- [x] Read CLAUDE.md, D51, D60, CONTRACT_CHANGES "TOUCH3 (D51)", touch3-skeptic Q1, MAC_CHECK item 23
- [x] Baseline settings suite (132/134; the 2 failures are the Bluetooth-hint tests, app + fixture)
- [x] Failing-first tests (3 TOUCH3B tests × app, v6) in test/phase2/settings/touch3.mjs
- [x] Fix in app/js/main.js
- [x] CONTRACT_CHANGES `## TOUCH3B`, MAC_CHECK item 23 toast line, release note
- [x] Gates: settings suite (before and after the rebase), TOUCH3 node tests
- [x] Report here

## Next

Nothing: hand back for the skeptic review. The orchestrator moves or removes this file at merge.

## Report

### Behaviour
- `performShowing()` (main.js) = Settings closed and `settings.view !== 'edit'`. The v6 Perform, the v6 Song bank
  browser and today's Perform are all `'perform'`; Settings is a modal over Perform, so with it open Perform isn't
  showing.
- `offerKeyboardModels` returns at once while Perform shows (next to the Perform-lock and second-window guards), so a
  keyboard plugged in on Perform gets no toast, no `modelOffered` and no `modelOffersShown` entry.
- The offer comes instead (both triggers): on the next MIDI 'devices' event outside Perform (as before, e.g. on
  Edit), and when Settings opens (`openSettings` calls it on a fresh open). Why both: a keyboard plugged in on
  Perform usually stays plugged in, and a relaunch boots into Perform, so next-connection alone would almost never
  come; Settings is where the touch lives, and Perform lock already keeps Settings shut. Perform → Edit alone does
  not offer (not a connection, per D60's wording).
- An offer still on screen when Perform shows again (Settings closed onto Perform, Edit → Perform) is dismissed
  (`hideModelOffers`). It was shown, so `modelOffered` stays set ("ignoring it is an answer", TOUCH3); the menu in
  Touch… stays. **Choice for the skeptic:** the alternative is to clear `modelOffered` again when a toast is cut
  short, which re-asks on every quick Settings open/close; I kept the simpler rule.

### Files
app/js/main.js, test/phase2/settings/touch3.mjs, CONTRACT_CHANGES.md, native/docs/MAC_CHECK.md (item 23),
docs/release-notes-2.0.md, LANE.md. `app/js/engine` and `native/` code untouched.

### Tests (failing first)
- `TOUCH3B [app|v6]: no offer while Perform shows, and modelOffered is not spent`
- `TOUCH3B [app|v6]: the waiting offer comes when Settings opens, once; Perform takes it down`
- `TOUCH3B [app|v6]: outside Perform (Edit) a connection offers as before, the waiting one included`
- Each uses a model name not offered before in that page (main.js's in-page `modelOffersShown` would otherwise keep a
  name quiet for the wrong reason: the first draft reused P-45 and so passed on the base code).
- On base main.js: all 6 fail with assertion errors ("no toast over Perform", deep-equal on `modelOffered`). With the
  fix: all 6 pass.

### Gates
- Settings suite after the rebase onto 16a6de23: 137/140. Failing: the 2 Bluetooth-hint tests (app, fixture; they fail
  on the base too) and the pre-existing `TOUCH3 [v6]: one offer on a keyboard's first connection …` flake (below).
  Base for comparison: 132/134 without the new tests.
- `node --test test/unit/shared/keyboard-models.test.mjs test/phase1/shell/touch3.test.mjs`: 9/9.

### The two TOUCH3 [v6] tests failing on the base
- `TOUCH3 [v6]: one offer …` is flaky on the base and with this lane alike: Playwright's click on "Use its curve"
  times out waiting for the toast button to be "visible, enabled and stable" (passed in my first base run, failed in
  the next base run and in the runs with the fix). That test runs with Settings open, so it's outside Perform and this
  lane doesn't change its path. Not fixed here.
- `TOUCH3 [v6]: Start from a keyboard model …` failed on the base only as a cascade: v6.mjs's failure handler closes
  Settings, and the test then can't click the Keyboards tab. With this lane, the TOUCH3B tests in between reopen
  Settings, so it passes.
