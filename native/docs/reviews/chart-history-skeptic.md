# Skeptic review: D55 chart and notes history (branch lane-chart-history, 9 commits on origin/v2-native)

Worktree `/home/claude/wt-views`. Read-only. I ran only port-free node files:
`test/phase1/shell/chart-history.test.mjs` (7/7), `test/unit/remote/full-store-d52.test.mjs` (6/6),
`test/unit/remote/remote-ops.test.mjs` (pass), and my own probe script `/home/claude/scratch/remote/probe-d55.mjs`
(untracked, imports the worktree's modules, binds no ports). Results marked "probe Pn" come from it. I did not run
ctest or Playwright.

## Verdict: FIX-FIRST

The gate (JS `tierError` / `chartsOp` and C++ `chartsOp`) is correct and the two agree. A history op can't reach
another song's non-chart fields. Nothing new is allowed under Lock except chart/notes saves and the history steps. The
store's single-song mechanics (undo at the oldest version, redo at the newest, bad `n`, idempotent migrate, unknown
fields kept) behave as claimed.

What blocks the merge is the size model. Histories have per-song caps but no library-wide budget. They push real
libraries into the restore cap, and there is no way to free that space. Several smaller correctness gaps should also
be fixed before Ryan relies on Undo mid-service: phantom versions on the phone, index races, a notes restore that loses
text, and authors that can be forged.

---

## B: blocks

### B1. No library-wide history budget: chart saves get refused, the advised fix does nothing, and notes can make backups unrestorable
- The caps are per song: 128 KB for charts and 32 KB for notes (`app/js/store.js:24-28`). Nothing bounds the sum
  across songs. The DECISIONS note says the 400 KB proposal "was too much against the library's 2 MB cap". But
  128 KB × N songs is unbounded too: it reaches the 2.5 MB restore cap at about 16 songs in the worst case.
- Realistic numbers (my probe): ~2.9 KB charts saved 20 times in the 19 factory songs made 1.20 MB of history against
  a 33 KB library. At that rate about 40 actively edited songs reach `LIBRARY_RESTORE_MAX_CHARS`. From then on,
  `chartLibrarySize` (`store.js:2097-2108`, which now counts history growth) makes every `setChart` / chart `set`
  fail with `too-large`.
- The refusal text (`restoreCapRefusal`, `store.js:2082-2088`) tells Ryan to "Remove songs, charts or long notes".
  Removing a chart frees only the chart, because the removal is recorded as a version and all the old versions stay
  (probe P3: library 213 KB → 153 KB, history still 120 KB). No API or UI clears or trims history. The only real fix
  is deleting songs.
- Notes writes are uncapped by design (D9, `store.js:2192-2193`, `1820-1831`), and their history is not counted
  anywhere. Probe P4: 99 songs with long notes edited over time reached 3.68 MB (2.69 MB of it notes history). That
  is past the 2.5 MB restore cap, so `importJSON` refuses the library's own backup (`store.js:3802-3803`). This is
  exactly the D9 invariant ("its own backup must still restore"), and D55 makes it far easier to break. It also
  crowds the ~5.2 M-char localStorage that the library shares with `BACKUPS_KEEP = 3` backups.
- **Fix:**
  - Add a global history budget, for example ≤ 25 % of `LIBRARY_MAX_CHARS`, evicting the oldest versions across songs
    first.
  - Trim history before refusing any write or import for size. History is the first thing to drop, the user's
    current data the last.
  - Don't let a removed chart keep its old versions against the cap, or at least count them in the refusal text.
  - Add a "Clear history" action, or drop histories when the library is full.

## S: should fix

### S1. The phone's mirror records phantom versions ("this Mac", the phone's clock), and its indices drift from the Mac's
- remote-store runs chart and notes writes on the mirror first: `mirror.set` at `remote-store.js:499` and
  `mirror[name](...args)` (setChart) at `:552`. The mirror is a real `createStore`, so `recordHistory`
  (`store.js:2846-2849`, `1858`) appends a version with `by: null` and the phone's `now()`.
- When the Mac holds the write (playing song) or refuses it, `putBack` (`remote-store.js:365-369`) restores only
  `songs.<id>.chart`. The phantom entry stays.
- Probe P7: the mirror list is `[one, two, phone edit]` with pos 2, while the Mac's is `[one, two]` with pos 1. The
  phone's History then shows a version the Mac doesn't have, credited to "this Mac", marked as showing. A Restore
  picked from that list sends an index into the wrong list. At the 20-version cap the phantom makes the mirror shift,
  so every index is off by one and the wrong version is restored.
- Even in the normal case, the phone briefly shows its own edit as "this Mac".
- **Fix:** don't record history in a mirror store (`mirror: true` → skip `recordHistory`; the Mac's patch carries
  the truth), or have `putBack` restore `chartHistory` / `notesHistory` too.

### S2. Restore by index and relative Undo/Redo are racy, across devices and inside one dialog
- `chartHistory(id, 'restore', n)` takes a bare index (`store.js:297-306`). Once a song has 20 versions, any new
  save evicts the oldest (`capHistory`, `store.js:249-261`) and every index shifts.
- The Mac dialog keeps `picked` as an index (`views/chart/history.js:113`, `:87`). If a phone saves between the pick
  and the Restore tap, a different version gets restored. The preview does re-render, but the who/when Ryan picked
  moves to another row.
- The remote's `n` comes from the mirror's list (and see S1).
- Undo/redo are relative. Probe P8: two devices each tap Undo once, and the song goes back two versions (C → A). On
  the playing song, both are held, the second replaces the first (`remote-host.js:564-574`), and the net is one
  step. The same gesture gives different results depending on which song is playing.
- **Fix:** send the expected `pos` (undo/redo) or a version identity (restore, for example `t` + `by` or a
  per-history sequence number), and refuse a stale step with `stale` instead of guessing.

### S3. A notes Restore within 60 s of the same author's typing overwrites the newest version: the typed text is lost
- `historyOp` restores through `api.set` (`store.js:1898-1902`), and `recordHistory` merges into the last version
  when the author is the same and `t - last.t < NOTES_MERGE_MS` (`store.js:1872-1874`).
- Probe P1: the history was `[…, v1, "v2 typed more"]`. After `notesHistory(id, 'restore', 1)` it was
  `[…, v1, v1]`, and "v2 typed more" was gone from both the song and the history. Undo can't bring it back. This
  breaks "Restore appends, so it can be undone".
- There is no notes UI yet, but the remote protocol (`notesHistory` on the charts tier) and the store API reach it
  today.
- **Fix:** never merge on a restore (pass a flag into `recordHistory`), and only merge into a version that was itself
  a typed edit.

### S4. The author shown to Ryan is the device's self-chosen name, so a device can appear as "this Mac" or as another device
- `name` is whatever the device sent in `hello`, cleaned (`remote_server.cpp:2169`; `remote_v2.cpp:289-320`,
  `387-399`). It is unique only among devices currently registered, and a device can rename itself on every hello.
- `withAuthor` stores that string as `by` (`remote-host.js:1089`, `461-464`). `whoOf` renders `null` and the string
  "this Mac" identically (`views/chart/history.js:15`). Probe P9: a device named "this Mac" is recorded and shown
  exactly as Ryan's own edits.
- A forgotten device's name can be taken by a new device, and old versions then look like the new device's. The notes
  merge keys on `by`, so two devices with the same name at different times merge.
- **Fix:**
  - Record the device id too (for example `dev: 'd7'`) and merge on it.
  - Render remote authors distinctly from the Mac (for example "<name> (remote)"), or reserve the Mac's label.
  - Have the server refuse "this Mac" / "Mac" as names.

### S5. Count-based eviction lets one remote erase the safety net D55 exists for
- Ryan's ask was to undo "a helper's edits from a phone mid-service". A charts-tier device can push out every older
  version with 20 `setChart` saves, or 20 `chartHistory restore` steps, which append (`store.js:249-261`, `1898`).
  The rate limit doesn't stop this: 20 ops in a few seconds is within budget.
- A buggy save loop on a phone does the same.
- **Fix:** pin the newest Mac-authored version and the pre-history baseline, or cap remote-authored versions
  separately (for example at most 10 per device per song).

### S6. Undo after a "save after Undo" brings back the version that was undone
- Probe: history A, B, C; Undo (shows B); save D; Undo → the song shows **C**, not B.
- In the mid-service case: a helper's bad edit C, Ryan undoes to B, fixes a typo (D), then undoes the typo fix and
  gets the helper's bad chart on screen.
- This is the documented "nothing is lost" linear model, but it is surprising where D55 matters most.
- **Fix:** record the version each entry was based on (`from: pos`) and make Undo go to `from`. The other versions
  stay in the list, reachable by Restore.

### S7. Song exports ("share a sound") carry the whole history: deleted notes, old charts and device names leave the machine
- `exportSong` serialises the raw song (`store.js:3732-3735`). DECISIONS says that is intended ("song exports"). But
  a song file is what Ryan shares with other people. It now contains up to 10 earlier notes versions, including text
  he deleted, and the names of his and his helpers' devices.
- A merge import of someone else's song brings their history and authors into Ryan's History list.
- `addSong(from)` duplicates and pack top-ups copy history too (`normalizeSong` keeps it).
- **Fix:** strip `chartHistory` / `notesHistory` from `exportSong` and from duplicates. Keep them in library
  exports and backups.

### S8. A chart that differs from `list[pos]` is not reconciled, so Undo silently drops the current chart
- `recordHistory` runs only for `songs.<id>.chart|notes` writes with exactly three path segments
  (`store.js:2846-2849`). Two paths bypass it:
  - a whole-song `set('songs.<id>', …)` (a trusted remote's raw set);
  - a library edited by a build without D55 that kept the unknown field.
- After either, the song's chart is not `list[pos]`. Probe P2: chart "C" from a whole-song write; Undo then Redo
  gives "B", and "C" is gone for good.
- This contradicts DECISIONS' "every write … by any path".
- **Fix:** in `historyOp`, and ideally in `normalizeSong`, if `song[field]` ≠ `list[pos][field]`, append the current
  value as a version first.

### S9. The remote-full Lock test skips on the very regression it should catch, and the docs call the gate pending when it has landed
- `test/phase2/remote-full/run.mjs:1147-1152` turns a `locked` refusal of a Charts & notes save under Lock into a
  SKIP ("the Mac's gate still refuses it").
- The gate change is already on origin/v2-native (`591d79c`; `remote_v2.cpp:262-265`, `remote-ops.js:434-437`). A
  `locked` here is now a real failure and must assert.
- CONTRACT_CHANGES ("50/50 with one SKIP … waits for the server's gate change") and D55 ("The server's gate is the
  server lane's change") are stale.
- The test covers only the held (playing-song) case under Lock, not the claim that other songs are written at once.
  Add a non-playing-song save, a notes save and a history step under Lock.

## N: nits

- **N1.** `normalizeHistory` keeps unknown fields with no limit.
  - The top-level `{...raw}` (`store.js:285`) isn't counted by `capHistory`, which measures only `list`.
  - A single entry is always kept whatever its size. Probe P5: a 6 MB one-entry history normalises, and a raw
    `set('songs.<id>.chartHistory', …)` of 3 MB is accepted.
  - The raw-set branch (`store.js:2164-2170`) has no library-cap check, unlike `chart` (`:2161`).
  - Only the Mac and the trusted tier can reach it, and the same weakness exists for unknown nested song fields
    (`:2171`, `:2195`). Still worth capping, or dropping unknown top-level keys.
- **N2.** The cap check for Undo/Redo over-estimates. They add no version, but `historyOp` runs `chartLibrarySize`
  (`store.js:1893-1896`), which adds a version's growth. At the cap, an Undo of a large paste can be refused
  `too-large`.
- **N3.** Patch size and traffic.
  - Each chart save publishes the chart plus the whole `chartHistory` (≤ 128 K chars; up to ~3× that in UTF-8 bytes
    for CJK charts). Chart and history together can pass `publishMax` 512 KB (`remote_v2.h:74`). The patch is then
    dropped, and the phone sees a gap and does a full resync on every such save.
  - Every 300 ms notes write republishes the whole `notesHistory` (≤ 32 KB) to every client.
- **N4.** Control-tier devices get the histories in snapshots and patches (`mirrorState`, `remote-host.js:268-272`).
  That includes other devices' names and notes text that was deleted.
- **N5.** Overstated docs.
  - "nothing is ever lost" (D55; `store.js` header): the count and size caps evict versions, and S3 merges one away.
  - "every write … by any path": see S8.
- **N6.** `capHistory` calls `shift()` and re-stringifies in a loop (`store.js:249-261`). That is O(n²) for an
  imported list of thousands of entries. It's bounded by the import text cap, but a `slice(-max)` before the size loop
  is cheaper.
- **N7.** A held step is applied as a fixed value: the target worked out at hold time, as a new version through
  setChart (`remote-host.js:539-546`). That's fine and documented, but the phone's History still shows the old pos
  until the song ends. Say "Undo waits for this song" in the toast.
- **N8.** The "before the history began" entry is credited to "this Mac" even when a phone wrote that chart before
  D55 (`recordHistory`, `store.js:1866-1869`).
- **N9.** A held `chartHistory` with no target returns null, so it falls through to `runHelper`
  (`remote-host.js:544`), which then refuses it correctly. OK, just noting that the double `historyTarget`
  evaluation is intended.

## Checked and OK

- **Schema and migrate.**
  - Both fields are optional and absent until the first edit.
  - `normalizeSong` drops an unusable history (`store.js` normalizeSong D55 loop).
  - `migrate` is idempotent and keeps unknown fields (probe P10, P5 idempotent).
  - Bad entries are dropped: non-objects, a non-chart `chart`, a non-string `notes`.
  - `pos` is clamped (probe P5: pos 1e20 → 0, −5 → 0).
  - `by` is trimmed to 80 characters and `t` must be finite. `SCHEMA` is unchanged.
- **Bad `n`.** `checkArgs 'int?'` refuses 1e20 and 1.5. −1 passes the check and is refused by `historyTarget`
  ("not in the history"). Restore of the current version, Undo at the oldest and Redo at the newest are refused
  cleanly with an error ack (probe P6).
- **Security / gate.**
  - JS `chartsOp` (`remote-ops.js:408-414`) and C++ `chartsOp` (`remote_v2.cpp:233-250`) accept the same three
    helper names on `op` only, and Control is refused (`TIER_TYPES.control` has no `op`; C++ returns `not-trusted`).
  - `historyOp` writes only `songs.<own id>.{chart|notes|chartHistory|notesHistory}` (`hasOwn`, `HISTORIES`
    lookup), so no other field can be reached.
  - The charts tier can't raw-set `chartHistory` (`CHARTS_PATH_RE` is `chart|notes` only).
  - The remote page can't call `withAuthor` (`REFUSED_METHODS`).
- **Lock.**
  - The gate lets the charts tier's ops through under Lock, and its cmds stay PANIC-only.
  - remote-store no longer refuses `locked` for charts, and `view()` hides the Lock only for charts and trusted.
  - Other paths are still `not-trusted` (unit test).
  - `holdChart` holds a chart history step on the playing song. Notes steps aren't held, which matches notes sets,
    which aren't held either.
  - The Mac's own undo of a song with a held chart drops the held copy (`noteMacChartEdits` sees `songs.<id>.chart`).
- **Perform's Revert** doesn't touch the chart, notes or histories (test 7).
- **Conventions.**
  - Views call only `store.chartHistory` / `getSong` / `subscribe`, and `shared/remote-ops.js` stays pure.
  - Exported functions have JSDoc, and no added line is over 120 characters.
  - No `console.*` in the added code.
  - The History button joins the DOM only when there are two or more versions (flag-off purity), and
    `CONTROL_ONLY_HIDDEN` hides `v6-chart-history`.
