# Skeptic re-review: D55 review fixes, D56 live chart confirm (branch lane-chart-history, 13 commits on origin/v2-native)

Worktree `/home/claude/wt-views`, HEAD 48b173b. I concentrated on 5bb96e8 (D55 review fixes), 3ee537c (D56) and
48b173b (test pacing). The review was read-only, and no tracked file was edited.

**What I ran.** Only port-free node files:
- `node --test` on `test/phase1/shell/chart-history-review.test.mjs`, `chart-history.test.mjs`,
  `test/unit/remote/full-store-d52.test.mjs`, `remote-host.test.mjs` and `remote-ops.test.mjs`: 89/89 pass.
- `test/unit/selftest/selftest-scripts.test.mjs` and `test/unit/remote/remote-mac.test.mjs`: 37/37 pass. I checked
  both first: their `listen` matches are DOM event listeners, not sockets.
- My probes, which import the worktree's modules and bind no ports:
  - `scratch/remote/probe-d55-2.mjs`, cases Q1–Q9: `node probe-d55-2.mjs Q1,Q2`;
  - `probe-d55-2-migrate.mjs`;
  - `probe-d55-2-patchsize.mjs`;
  - `probe-d55-2-evict.mjs`;
  - a re-run of the first reviewer's `probe-d55.mjs`.

I did not run ctest, Playwright, remote-full or the Swift self-test. Anything about browser behaviour below was found
by reading the code, and I mark it so.

## Verdict: OK-AFTER-FIXES

The blocker is fixed at its core. The histories now have a library-wide budget. The saved library, exports and backups
fit the restore cap while any history is left. A replace import trims the file's history instead of refusing it. Every
backup I built restored, compact and pretty (Q3). Every S finding of the first review is closed except S5, which is
partial. D56 is a correct and small replacement for the hold, and its retirement leaves nothing dangling.

Four new S findings remain. Three are in the B1 budget's edges: a merge import is still refused while history
remains; a refusal can delete all history and still refuse; and a few remote saves can wipe Ryan's own versions across
songs. The fourth is in D56's Cancel: Esc does not cancel the question. None is a blocker. All four are a few lines
each.

---

## Previous findings

| Id | Status | Evidence |
|---|---|---|
| **B1** library-wide budget | **PARTIAL** (core CLOSED; edges in R2-S1, R2-S2, R2-N1) | `HISTORY_BUDGET_CHARS` = 500 000 (`store.js:261`). `fitHistoryBudget` runs after every song / history write (`store.js:3191-3195`). `planHistoryTrim` (`store.js:474-525`). `roomFor` trims before a refusal (`store.js:2160-2170`). `fitSaved` runs in `persistNow` and `exportJSON` (`store.js:2000`, `2053-2059`, `4080`). A replace import trims (`store.js:4170-4177`). Probes: Q3 (a 2.1 MB real library with history: saved 2 489 719, compact export 2 489 669 and pretty export 2 759 230 all restore); Q7 (400 songs × 3 saves: history 464 855, under the budget, about 5 ms per save); the first probe's P4 is now 490 K of notes history (it was 2.69 MB). |
| S1 phantom mirror versions | CLOSED | `recordHistory` returns early `if (mirror)` (`store.js:2105`), and so does `trimHistories` (`:2142`). P7: the mirror's list and pos equal the Mac's. remote-full checks that the ids match (`run.mjs` "review S1: the same ids"). |
| S2 index races | CLOSED | Version ids (`versionId`, `store.js:289-294`). The stale check is at `store.js:2181-2184`. Restore by id only (`historyTarget`, `:434-437`). Remote args are `['id','str','str']`, so a ref is required (`remote-ops.js:244-245`). P8 with refs: the second Undo is `stale`. |
| S3 notes restore merge | CLOSED | `recordKind = 'restore'` (`store.js:2207`). The merge needs `!recordKind && !last.kind` (`:2128`). |
| S4 forged authors | CLOSED | `authorName` reserves Mac names (`store.js:275-287`). `dev` is kept, and the merge keys on `dev` (`:2128-2129`). `whoOf` shows `(remote)` (`history.js:24-28`). P9 gives "this Mac (remote)". |
| S5 eviction erases the safety net | **PARTIAL**, see R2-S3 | `pinnedOf` (`store.js:299-308`) holds per song, but the budget's phase 2 drops whole histories, pins included (`store.js:502-509`). |
| S6 Undo after save | CLOSED | `from`, and `historyTarget` undo/redo (`store.js:423-433`); test S6. |
| S7 exports carry history | CLOSED | `exportSong` (`:4098`), `addSong(from)` (`:3336`), duplicate (`:3362`), merge import (`:4167`, `:4202`), `packSongOf` (`:2849`). |
| S8 unrecorded chart lost on Undo | CLOSED | Whole-song writes are recorded (`store.js:3176-3190`). A `found` version comes first (`:2186-2190`, `2222-2230`). P2 gives "C" after undo + redo. |
| S9 Lock test SKIP | CLOSED | `run.mjs:1123-1170` asserts, and adds another song's chart, notes and a history step under Lock. The gate log `gates-48b173b-remote-full.log` passes. |
| N1 unknown fields | CLOSED | `HISTORY_EXTRA_MAX_CHARS` (`store.js:348`, `394-396`); an oversized entry keeps only its known fields (`:383-386`). Q8: a 600 K pad was stripped, history 65 K. |
| N2 Undo refused at cap | CLOSED | `historyOp` sizes Undo and Redo without a new version (`store.js:2199-2201`). |
| N3 patch size | OPEN (N), see R2-N3 | |
| N4 Control sees histories | OPEN (N), see R2-N4 | |
| N5 overstated docs | CLOSED | The header now says "within the caps only" (`store.js:230-231`). |
| N6 O(n²) cap | CLOSED | One pass (`store.js:313-346`), and the newest 4 × max are read (`:363`). |
| N7 held toast | MOOT | D56 retired the hold. |
| N8 "before" credited to Mac | CLOSED | `kind: 'before'`; `labelOf` (`history.js:37-41`). |

Migrate and schema: `migrate(migrate(x))` deep-equals `migrate(x)` for a library with chart and notes histories, a
branch and reserved names. A schema-1 library carrying a history with duplicate and missing ids migrates idempotently
and keeps its 4 slots (probe-d55-2-migrate). `SCHEMA` is unchanged, and the fields stay absent until the first edit.

---

## S: should fix

### R2-S1. A merge import (a song file, a "share a sound" file) is refused while history remains, and the refusal names the wrong size
- `importJSON`'s merge path measures `JSON.stringify(lib).length + JSON.stringify(state).length` against
  `LIBRARY_MAX_CHARS` (`store.js:4168-4169`). `state` includes up to 500 K of histories. Nothing trims them: the
  `planHistoryTrim` branch runs only `&& asReplace` (`:4170`).
- So the budget, meant to be the room between 2 MB and 2.5 MB, is counted against the 2 MB merge cap.
- **Q1:** a library with 1 558 291 characters of real content and 482 269 of history refuses a one-song import with
  "the library can hold about 2 MB of songs". All the history is still there.
- This contradicts the commit message ("let go of before any save, add or import is refused for size"). CONTRACT_CHANGES'
  list of `roomFor` callers leaves the merge import out.
- **Fix:** measure the merge against `JSON.stringify(state).length - historiesChars(state.songs)`. Or trim the
  state's history first (and not in `dryRun`), as `roomFor` does.

### R2-S2. A refused write can delete the library's history and still refuse
- `roomFor` (`store.js:2160-2170`) calls `trimHistories(need)` and commits it (`changed(cut.paths)`) before it knows
  whether the trim frees enough. `planHistoryTrim` drops everything it can, whole histories too, even when
  `freed < need`.
- `topUpPacks`' `fits` does the same (`store.js:3893-3897`).
- **Q6:** a `duplicateSong` near the cap took the history from 482 345 to 0 and still returned `null`.
- This breaks CAP's contract, "Past the restore cap … it is refused and writes nothing" (`restoreCapRefusal`'s
  JSDoc, `store.js:2400-2401`).
- With `topUpPacks` it repeats: a pack song too big to fit is "tried again next time", so every rescan or launch
  wipes whatever history has built up since.
- The raw chart `set` (inside `validate`, `store.js:2488`) also trims, then returns `null`.
- **Fix:** in `roomFor` and `fits`, run `planHistoryTrim` first and apply its writes only when
  `size - plan.freed <= LIBRARY_RESTORE_MAX_CHARS`. Otherwise refuse and leave the history alone.

### R2-S3. A few large remote saves on several songs wipe Ryan's own versions (S5 holds per song only)
- `pinnedOf` protects the newest Mac-made version within its own song's caps. The budget's phase 2 then removes whole
  histories, pins included, least recently changed first (`store.js:502-509`).
- A charts device that saves a big chart (about 64 K, which it may do under Lock) on several songs fills the budget
  with versions that are all pinned: each song's remote newest and Mac newest.
- **probe-d55-2-evict:** 10 songs with Ryan's charts, then one 65 K save from device `d9` on each. That is 10 ops,
  within the rate limit. Afterwards 4 of the 10 songs no longer have Ryan's original anywhere, and their chart is the
  helper's. This is the mid-service case D55 exists for ("especially for a helper's edits from a phone").
- A buggy save loop does the same.
- **Fix:**
  - In phase 2, drop the copies that are redundant before any whole history. The shown or newest version equals
    `song.chart` / `song.notes`, so the history needn't keep its copy to stay correct, and remote-authored pins can
    go too.
  - Keep the newest no-`dev` version of each song last.
  - Optionally, count a device's versions against a per-device share of the budget.

### R2-S4. D56's Esc does not cancel "Update it live?" when a chart dialog is open, which is always (found by reading; not run)
- The card's own Esc handler is a bubbling `keydown` on `liveCard` (`shell.js:266-270`).
- `overlay.js` listens on `window` in the capture phase (`overlay.js:71`). It closes the top overlay with
  `stopPropagation()` (`:36-40`).
- The question only comes from the v6 chart editor, the import dialog or History, and all three are `openOverlay`
  entries (`edit.js:295`, `import.js:380`, `history.js:158`). So Esc closes the editor, and its unsaved text goes
  with it. The question stays up, and Update still writes the chart: the helper's closure holds the args
  (`remote-store.js:591-602`).
- The docs promise "Esc = Cancel" (CONTRACT_CHANGES D56). The remote-full cases click Cancel and never press Esc
  (`run.mjs:84-87`).
- This needs a keyboard (a laptop or an iPad with one), which the full remote supports ("laptop shortcuts").
- **Fix:** open the card through `openOverlay({el: liveCard, closeOnOutside: false, onClose: () => answerLive(false)})`
  so it is the top of the stack, or listen in the capture phase on `window` before overlay.js does. Add an Esc case
  with the editor open.

---

## D56: correctness and intent

- **How the page knows the song is showing.**
  - `main.js:87-95` uses ctl `status.songId` (the target while it loads), or a ctl song state `playing`.
  - The Mac's authoritative check is `controller.songState(id).state === 'playing'` (`remote-host.js:404`), that is,
    `appliedId`.
  - A stale or racing ctl cannot skip the guard on the Mac's side. A write without `live: true` to the applied song
    is always refused `need-confirm` (`remote-host.js:424-428`, run before `runSet`/`runHelper` at `:913`). The page
    then asks (`remote-store.js:421-427`, `555-563`, `632-643`).
  - It can ask needlessly in these cases, all harmless:
    - during a song load, the old song: the page doesn't ask, the Mac refuses, the page asks;
    - with no applied song: the page asks, the Mac doesn't care.
  - The remaining gap is R2-N2.
- **The race path and Cancel.**
  - setChart: the optimistic mirror write is put back with `chartBack(chartPath, true)` → `putBack`, and `wait`
    resolves `CANCELLED`. The chartsOut count stays balanced: no `chartBack` on the `need-confirm` leg, one on the
    final ack.
  - Raw `set`: `chartBack(path, !yes)`.
  - History step: `CANCELLED`, and nothing was written on the mirror.
  - The pre-question Cancel writes nothing (`remote-store.js:530-534`, `591-602`).
  - import.js keeps the dialog and its text on `{cancelled}`, and v6 Remove re-arms.
  - One question at a time: a newer question cancels the older one (`shell.js:370-371`).
  - All correct, apart from Esc (R2-S4).
- **Retirement.**
  - A grep across js/mjs/cpp/h/swift/css/html/json/yml finds no live reference to `holdChart`, `pendingCharts`,
    `applyPendingChart`, `pendingChart`, `chartPending` (`main.js`' `chartPending` is an unrelated module-load
    promise), `held-by-other`, `onChartHeld`, `rf-held`, `remote-chart-chip` or `remote-v2-held`.
  - JS and C++ agree. `get pendingChart` is `invalid` at every tier (`remote-ops.js:378`, `remote_v2.cpp:279`, with
    tests on both sides). `act applyPendingChart` is `not-trusted` below trusted and `invalid` at trusted (the ACTIONS
    row is gone).
  - The C++ gate forwards `live` untouched, and the server test checks it.
  - The Swift check is renamed `remote-v2-live`, and MAC_CHECK 1232 matches. No CI list names the old check. The
    internal names `remoteV2Held`, `heldOK` and `heldParts` are left (R2-N6). It is unbuilt here.
  - Stored state from older builds: D52's held copy was memory-only, so nothing persisted needs migrating.
  - An old cached page (hello version unchanged) gets `need-confirm`, which it doesn't know. It shows its generic
    "could not take that chart" and can't save the shown song's chart until it reloads (R2-N7).
- **Intent.** `live: true` is a flag any client sets (`remote-store.js:542`, `622`; the Mac checks only
  `=== true`). It grants nothing: whoever could write the chart still can, at their tier, under the same gate. That
  is exactly Ryan's "this is just to prevent misclicks", as DECISIONS D56 records ("no security or permission
  step"). It is the right shape, and the docs don't oversell it.
- **48b173b.** It is correct for `pairPage`. But `mac.lastAllowAt` is set only there. The direct
  `mac.send('allow …')` calls at `run.mjs:166` and `:870` don't set it, so a `pairPage` within 1 s of them could
  still flake (R2-N8).

## Regressions checked: none found

- **The Mac's chart views.** H-v2 `views/chart/index.js` and v6's panel are unchanged by D56; history.js changed in
  comments only. On the Mac, `setChart` returns synchronously (no `wait`), so import.js's and edit.js's new branches
  don't run there.
- **Perform's Revert.** `SAVED_FIELDS` (`perform.js:142`) and `controller.revertSong` write per field and never touch
  chart, notes or histories (test 7).
- **migrate idempotence, schema-1 and schema-2.** Checked above (probe-d55-2-migrate).
- **The Mac toast.** It now fires on every remote chart write: "Chart updated by …", no 30 s throttle
  (`remote-host.js` `noteEdits`). That is intended, and the writes are explicit saves, not keystrokes.

---

## N: nits

- **R2-N1. A song's own pinned versions are never let go, even to save that song's chart.**
  - `keep = {id, key:'chartHistory', ids: []}` makes the song "mine", so it is never dropped whole, and its pins are
    never dropped at all.
  - Q2: [Mac 60 K, remote 60 K] pinned, the library near the cap. A 60 K save is refused while 120 K of that song's
    history remains. The message lacks "(earlier versions … let go)" because nothing was trimmed.
  - Those pins stop being pins once the write lands: the new version is newest and shown, and it is the Mac's own when
    the Mac writes. So they could go.
  - It only happens with a library of about 2.4 MB of real content.
  - `chartLibrarySize` also assumes the history ends at ≤ 128 K (`store.js:2431`). Pins can exceed that, so it
    under-estimates, and `fitSaved` catches it at persist.
- **R2-N2. "Showing" is approximated by the applied song.** The Mac's chart view shows `settings.currentSongId`
  (`views/chart/index.js:7`, `110`). During a load, `currentSongId` is already the new song while `appliedId` is the
  old one (`controller.js:787-831`). A page whose ctl hasn't yet said "loading X" can write X's chart (now on screen)
  without the question. The window is about the ctl latency, and Ryan's guard is a misclick guard. **Fix:** in
  `needConfirm`, treat a song as showing when it is playing or `=== store.get().settings.currentSongId`.
- **R2-N3 (was N3). The patch size.**
  - A chart save publishes the chart plus its whole `chartHistory`.
  - probe-d55-2-patchsize: a 65 K ASCII chart with its pinned versions is 196 K bytes, under the 512 KB `publishMax`.
    The same in CJK is 588 276 bytes, over it. The patch is dropped (`remote_v2.cpp:795`), every client sees the gap
    and fetches a full snapshot.
  - A notes write (300 ms while typing) republishes `notesHistory` (≤ 32 K) to every client.
  - The budget adds up to 500 K characters (≤ 1.5 MB UTF-8) to every snapshot, against `snapshotMax` 4 MB, and
    large patches churn the 1 MB catch-up ring.
  - It needs huge non-Latin charts, so it is not blocking. Publish a history delta (or only the history on History
    open), or cap a chart history's UTF-8 bytes.
- **R2-N4 (was N4). Control devices get the histories.** Graded N, not blocking.
  - `mirrorState` (`remote-host.js:269-273`) broadcasts the whole state to every v2 client, so Control devices
    receive the histories. Per item:
    - **Earlier chart versions.** Negligible: Control already sees every current chart.
    - **Deleted notes text** (≤ 10 versions, ≤ 32 K per song). Low-to-moderate: this is the only real new exposure.
      Text Ryan deleted from a song's notes reaches every paired phone, and the Wi-Fi under D53.
    - **Author names** (other devices' self-chosen names). Low: Control otherwise doesn't see the device list.
    - **`dev` ids.** Negligible: the server's registry ids grant nothing without a token.
    - **Edit times.** Low.
  - No blocker: every receiver was paired by Ryan with the code, and D53 already accepts a sniffer reading the
    library.
  - Cheap mitigation: drop `notesHistory` from `mirrorState`. No remote UI uses it ("Not built" in D55). That also
    removes the 300 ms republish in R2-N3. The cost is that a remote `notesHistory` op could no longer name a ref, and
    nothing sends one today.
  - Mention notes history in `docs/site/privacy.html` if it stays.
- **R2-N5. History's Undo / Redo enable by position** (`history.js:130-131`), while `historyTarget` follows `from`
  (S6). Redo can be enabled with nothing to redo, and a press then toasts "Nothing later to go forward to." Enable
  from `historyTarget(song, 'chart', op)` instead.
- **R2-N6.** Swift's `remoteV2Held`, `heldOK` and `heldParts` (`RigSelfTest.swift:1083`, `1943`, `1951`) still say
  "held". This is cosmetic, and unbuilt here until mac-check.
- **R2-N7.** A page cached from before D56 can't save the shown song's chart: `need-confirm` is unknown to it, and
  it says "could not take that chart". Consider a hello / static version bump so old pages reload, or add a
  `need-confirm` line to the generic refusal.
- **R2-N8.** 48b173b's gap applies only after `pairPage`'s own Allow (see above). Set `mac.lastAllowAt` in a
  wrapper around every `allow`.
- **R2-N9.** `exportJSON` mutates the state (`fitSaved` trims and notifies) on what reads as a getter. It is
  harmless, but a read-only window's export trims its in-memory history too. Worth a comment.
- **R2-N10.** On a crafted file with a duplicate id, `normalizeHistory` re-ids the later entry. A `from` that
  pointed at the old id then points at whichever entry kept it (probe-d55-2-migrate: `[k], [5], [5-2 from k]`). It is
  idempotent and file-only. A note is enough.
