# U7CFIX skeptic review, round 1 (verbatim)

Reviewed `708eddff..d48b84b0` (2 commits) on the Mac mini, 2026-12-08; the lane was rebased onto c11fd1b5 afterwards
(docs only in between). R1-1 to R1-4 are answered in the commit after this file (see CONTRACT_CHANGES "## U7CFIX").

---

**MERGE with nits**

Reviewed `git diff 708eddff d48b84b0` (923f7ade, d48b84b0) in the detached worktree `/Users/pengye/Documents/projects/wt-u7cfix-review`. I read `app/js/main.js` toast code (lines 30-92), `app/js/views/components/util.js` (`h`, `setText`), `app/styles.css:355`, every changed test file, and the author's logs in `/Users/pengye/Documents/projects/tier2/rigbuild/u7cfix/`. My logs are in `/Users/pengye/Documents/projects/tier2/rigbuild/u7cfix-review/`. The worktree was left clean at d48b84b0: `git status --short` shows only the pre-existing `?? node_modules` symlink. I removed the screenshots directory my own ui-v6-edit run created.

## Summary

- **Cause: proven.**
  - In `main.js:76-85` the trim runs after the new entry is added. All three earlier entries were warn (rank 1), so the new ok entry (rank 0) is the only one at the lowest rank and becomes the victim. It is dismissed in the same task as its `append`.
  - The author's MutationObserver trace (`instr-5.log:114-175`) shows the "Deleted" toast with ADD and LEAVING at the same millisecond (51461).
  - I reproduced the failure at base: the full ui-v6 run with the 708eddff test files gave 98/99, failing at the old `dialogs.tests.mjs:572` wait.
- **The new case is deterministic.** With the helper's app-dismiss turned off it failed 3 of 3 runs, at the new wait (`dialogs.tests.mjs:579`). With the fix it passed 3 of 3.
- **Full suites with the fix:** ui-v6 99/99 twice, ui-v6-edit 64/64, ui-v6-bank 24/24.

## Findings

### R1-1, should-fix: "All 22 uses of the DOM-only clear" is not all of them, and the same latent bug remains in 4 other suites
- **Where:** `CONTRACT_CHANGES.md:16488-16489`.
- **What's wrong:** The lane switched every `getElementById('toasts')?.replaceChildren()`; I confirmed 22 uses in 11 files with `git grep -c "replaceChildren()" 708eddff -- test`. Other DOM-only forms remain, and they leave `liveToasts` holding ghost entries in exactly the same way: 12 sites in 10 files.
  - `test/phase2/settings/run.mjs:141, 963`
  - `test/phase2/settings/shots.mjs:50`
  - `test/phase2/settings/v6.mjs:115`
  - `test/phase2/ui-core/slots.mjs:36`
  - `test/phase2/ui-core/scenes.mjs:31`
  - `test/phase2/ui-core/run.mjs:243, 3490`
  - `test/phase2/edit-v2/harness.mjs:172`
  - `test/phase2/edit-v2/integration.test.mjs:45`
  - `test/phase2/edit-v2/integration-widths.test.mjs:49`
  - `test/phase2/themes/run.mjs:975`
- **Evidence:** `grep -rnE "(toasts|\.toast)[^;]{0,60}(replaceChildren|innerHTML *=|\.remove\(\))" test`.
- **At least one of them has the U7c shape.** `ui-core/scenes.mjs:296-305` calls the DOM-only `clearToasts()`, triggers Update, then waits for an ok toast ("“Scene 1” updated."). That wait does not exclude `.leaving`, so today it can still catch a toast that is dropped at once during its 220 ms fade. It is latent, not failing.
- **Ask:** either narrow the wording to "the 22 `replaceChildren` clears in ui-v6 / ui-v6-edit / ui-v6-bank / chart" and note the remaining 12 as a follow-up, or convert them as well.

### R1-2, nit: the evidence paragraph mixes numbers from two instrumented runs
- **Where:** `CONTRACT_CHANGES.md:16480-16485`.
- **Warning times:** "added at 45.4, 45.5 and 47.5 s" comes from `instr-5.log`.
- **Delete time:** "the Delete at 51.0 s" comes from `instr-4.log:112` (51031). In instr-5 the Delete is at 51461 (`instr-5.log:173`), 6.05 s after the 45.4 s warning, not "about 5.6 s".
- **"17 of 17" ok/info toasts after the DOM clear:** instr-5 shows 16 ok/info ADDs between the DOM clear (45892) and the Delete, inclusive. It is 17 only if counted from 45516.
- **The window is also slightly misstated.** When the arrange warning is added (47495) the stack trims the oldest learn warning. The two still counted at the Delete are therefore "Perform lock is on. Unlock to learn MIDI." (45516) and the arrange warning (47495). The Delete has to land within 7 s of the 45.5 s warning, not "of the first two".
- None of this changes the conclusion. Quote one run consistently.

### R1-3, nit: failing-first and mutation rest on one run each, and the counts are not stated
- **Where:** `CONTRACT_CHANGES.md:16499-16501`.
- **Author's logs:** `ff-1-only.log` and `mut-1-only.log` are single runs. Each prints "ui-v6: 4/5 passed": with `UI6_ONLY` the runner still runs the boot pair and the console check (`run.mjs:63-64`), so 5 tests ran and the target case failed. The brief's "failed 1 of 5 runs" misreads that line. It was 1 of 1 runs, and the failure was real.
- **My runs:** with the app-dismiss turned off (`if (false && typeof toast === 'function')`), 3 of 3 runs failed at `dialogs.tests.mjs:579`. The fix passed 3 of 3. The case is deterministic: two warnings are counted, so `toast()`'s trim always picks the new ok toast.
- **Extra check:** mutation plus the old `innerText` wait also failed (1 of 1). The new case fails without the fix because of the injected warnings, not because of the stricter wait.
- **Ask:** state n for these lines (for example "failed 1/1; reviewer 3/3").

### R1-4, nit: the helper sees only toasts that are in the DOM, and depends on the app merging by words
- **Where:** `test/integration/lib.mjs:201-210`.
- **What it reaches:** `clearToastsInPage` can reach a `liveToasts` entry only through a non-`.leaving` element in the DOM. A ghost entry with no element, left by any DOM-only clear that ran earlier in the same page (see R1-1), is invisible to it and stays counted.
- **The merge dependency is guarded.** The helper relies on `toast(text)` merging by words (`main.js:53-59`). If merge semantics change, the U7c case's injected warnings will catch it, which is good.
- **Suggestion:** a sentence in the JSDoc saying "only safe if no DOM-only clear has run in this page", or, longer term, an app-side test hook such as `__rig.ui.clearToasts()`. Not required for this lane.

## Questions from the brief, answered

1. **Cause and side effects of `toast(words)`.**
   - The cause is proven, as above.
   - `toast(text)` on a live entry (`main.js:53-59`) ignores `kind` and `opts` and returns the existing handle. So warnings, errors, toasts with actions and `ms: 0` toasts all behave the same.
   - The side effects are `count += 1`, a `×2` on the count element, and a re-armed 4.5 s timer. `dismiss()` (`main.js:87-92`) clears that timer straight away and the element is then removed by `replaceChildren()`. The pending 220 ms `el.remove()` on a detached element does nothing. No action runs.
   - Can it put up a new toast? Only if a non-`.leaving` element's words were missing from `liveToasts`. Entries leave `liveToasts` only through `dismiss()`, which always marks their element `.leaving`. No app code outside main.js touches `#toasts` (grep of `app/js`). So that cannot happen in the app.
2. **Text matching.** `.toast-msg` is created with `h('span.toast-msg', { text })`, which sets `textContent = text` (`util.js:20`). The text is the already-trimmed key, so the helper's lookup is exact. The action buttons and the count are siblings of `.toast-msg`, not inside it. There are no icons in it.
   - `.leaving` toasts are correctly skipped: they are already out of `liveToasts`.
   - Toasts that arrive after the evaluate are not covered, which is the same as before.
   - Ghosts: see R1-4.
3. **Is the failing-first real?** Yes, and it is deterministic: 3 of 3 failed with the mutation, 3 of 3 passed with the fix. See R1-3.
4. **Did the 22 switches change what other tests assert?** Not in a weakening direction.
   - With ghosts, a repeat of a cleared toast's words only bumped a detached element, so absence assertions could pass for the wrong reason. Two examples: `ui-v6-bank/polish2.tests.mjs:94-100` (`toasts: []`) and `chart/polish1.tests.mjs:131` (`doesNotMatch(/Keep it to save it/)`). They are now stricter and still pass.
   - No test in the affected suites asserts `×N`, `.toast-count`, or a toast that outlives a clear: grep for `toast-count|×[0-9]|leaving` in the 4 suites.
5. **Is the "not `.leaving`" wait sound?** Yes.
   - `.leaving` is added in the same task as the append when a toast is dropped at once, so a 50 ms poll cannot see a dropped toast without it.
   - `.toast.leaving` is only `opacity: 0` (`styles.css:355`), which `innerText` still includes. So the old wait could indeed pass on a toast that was fading out. The author's claim holds.
   - The other race: the "Deleted" toast lives 5 s, and it would need two more toasts after it to be trimmed. I saw none in the trace or in my 5 passing runs. The residual risk is low.
6. **Docs.** No personal details: I grepped the CONTRACT_CHANGES and MAC_CHECK diffs for `/Users`, user names, `@` and `home/`, with no hits. MAC_CHECK `native/docs/MAC_CHECK.md:1700-1702` is accurate. CONTRACT_CHANGES needs R1-1 and R1-2.
   - UNVERIFIED: the author's chart "base" runs (`chart-base*.log`, 1 of 5 failed O2) don't record which commit was checked out. The ordering and timestamps make it plausible. O2 (`chart/polish1.tests.mjs:63`) does run before the file's only toast clear (`:126`), as stated.
7. **Product opinion for Ryan.** Worth flagging, at low priority.
   - The realistic sequence is the one the tests stumble into. The player taps a locked control twice and gets "Perform lock is on. Unlock to …". They unlock and act within 7 s. The confirmation is then dropped the instant it appears.
   - For a Delete in the Mac app, that toast carries the recovery hint ("A backup from just before is in Settings › Library › Import latest backup…").
   - Two cheap options: take the "Perform lock is on" warnings down when Lock turns off (they are stale by then), or never make the toast just added the trim victim.

## Runs

All runs were on the Mac mini, one suite at a time. Ports 8437/8438 were checked free before each run, and memory was 74-75 % free.

| # | Run | Code | Result | Log |
|---|---|---|---|---|
| 1 | ui-v6 full | d48b84b0 | 99/99, 103 s | ui-v6-full1.log |
| 2 | ui-v6 full | d48b84b0 | 99/99, 101 s | ui-v6-full2.log |
| 3-5 | `UI6_ONLY='U7c song menu'` ×3 | d48b84b0 | 5/5, 5/5, 5/5 | only-fix-{1,2,3}.log |
| 6-8 | `UI6_ONLY='U7c song menu'` ×3 | app-dismiss in helper disabled | 4/5 ×3; all fail at dialogs.tests.mjs:579 | only-mut-{1,2,3}.log |
| 9 | `UI6_ONLY='U7c song menu'` | mutation + old `innerText` wait | 4/5; fails at :579 | only-mut-oldwait-1.log |
| 10 | ui-v6-edit full | d48b84b0 | 64/64, 94 s | ui-v6-edit.log |
| 11 | ui-v6-bank full | d48b84b0 | 24/24, 14 s | ui-v6-bank.log |
| 12 | ui-v6 full | test files at 708eddff (base) | 98/99; U7c song menu fails at old :572 | ui-v6-basetests.log |

Not run by me: chart. I relied on the author's logs, which show 46/47 then 47/47 twice, with the O2 miss also seen 1 of 5 at base (UNVERIFIED). I restored every temporary edit with `git checkout -- <file>` or `git checkout HEAD -- <paths>`.
