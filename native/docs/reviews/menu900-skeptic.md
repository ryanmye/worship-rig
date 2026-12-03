# MENU900 skeptic review (2026-12-02)

Branch `lane-menu900` @ dadc5cde (cf507919, eb93aa0f, dadc5cde on 4d629c5e), in wt-menu900. node_modules is the main
checkout's (the symlink was already there). Nothing committed, pushed or stashed. One proof file is left uncommitted:
`test/phase2/edit-v2/integration-menu900-skeptic.test.mjs` (S1, S2, S3; run it with
`node test/phase2/edit-v2/run.mjs --only integration-menu900-skeptic`. All three fail at the lane head).

## Verdict: MERGE AFTER FIXES

The core of the lane is right. The remote no longer goes empty past about 85 packs. The catalog keeps every existing
instrument visible, and the fold, chunk and search model scales. Selection writes the same `type:id` value as before.
The engine and `shared/` are untouched, and the changed tests are justified. Three keyboard bugs in the new H-v2 Edit
menu search box need small fixes first. Two of them make an unrequested or failed sound change, and the third breaks
an explicit Edit contract rule (⌘. panics). Each fix is about one line, and the proof test covers all three.

## Evidence

- **Engine and shared are untouched.** The diffstat (`4d629c5e..lane-menu900`) has no `app/js/engine` or
  `app/js/shared` files. The new module is `app/js/views/components/instrument-catalog.js`. It has no DOM and only
  guarded `localStorage` for Recent. It is imported by `slot.js`, `chooser.js` and `settings.js`, which are views.
- **Fixtures are clean.** `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` is empty.
- **Unit tests:** `node --test test/unit/shell/instrument-catalog.test.mjs test/unit/remote/remote-host.test.mjs`
  passes 65/65.
- **edit-v2 integration-menu900:** 3/3 pass in 6.1 s (Edit menu 1.9 s, v6 chooser 2.0 s, Settings 0.9 s). Ports
  8437 and 8438 were free before each run.
- **ui-v6-edit:** 51/51, including the changed u5b chooser test and the flag-off purity test with the new allow-list
  entry.
- **Proof file:** `integration-menu900-skeptic.test.mjs`, 0/3 pass at the lane head (output quoted under S1–S3).
- **Snapshot cost** (scratchpad script, the real `createRemoteHost` and store, 20 `need snapshot` each, same entry
  shape as the lane's test): 0 user instruments 0.13 ms, 34 KB. 900: 3.9 ms, 395 KB. 2000: 8.1 ms, 838 KB. That is
  per snapshot on the Mac's main thread, which is fine.

## Must fix

### S1. With an unavailable current instrument, search ↓ and Enter in the Edit menu go to the "(not available)" row, not to the results

`app/js/views/edit/panels/slot.js:287` draws the "This song" group (the missing current instrument) above everything,
including the search results. Then:
- `slot.js:411` handles Enter with `menuList.querySelector('.ev2-slot-mi[data-value]')?.click()`. That picks the
  missing row: the menu closes, `pickInstrument(cur)` is a no-op, and `noteRecentInstrument` (`:482`) stores an id that
  is not on this computer.
- `slot.js:408` handles ↓ with `menuItems()[0]`, which is the same missing row.

This is the case where search matters most: a song made on a Mac with Sunday Keys, opened on one without them, or a
pack that was removed. The lane says "Enter picks the best match", and in that state it never does.

Proof (`integration-menu900-skeptic.test.mjs` "S1"): slot 1 is set to `synth:no-such-synth`, the user types "bell",
the best result is `synth:bell`, and then:

```
+   down: 'synth:no-such-synth',
+   enter: 'synth:no-such-synth',
-   down: 'synth:bell',
-   enter: 'synth:bell',
    menuHidden: true
```

Fix: when `ms.q` is set, aim Enter and ↓ at the results group, for example
`menuList.querySelector('.ev2-slot-mg[aria-label="Search results"] .ev2-slot-mi[data-value]')` (or mark the group with
a class). Also leave the missing row out of Recent.

### S2. ⌘. (PANIC) does nothing while the Edit menu's search box has focus (Chrome, and any shell whose menu doesn't own ⌘.)

`slot.js:418` calls `e.stopPropagation()` on every keydown in the search box. In the Chrome version
(`menuOwnsShortcuts` false), ⌘. / Ctrl+. reaches the controller only through its bubbling `document` keydown
(`controller.js:2030–2035`, registered at `:4216`), so a stopped event never panics. Edit's CONTRACT.md:333 says:
"Esc inside Edit never panics … **⌘. / Ctrl+. still panics.**" The same stop also swallows ⌘E (toggle view) and ⌘R
(record). The stop is not needed for its stated reason ("typed letters and arrows never reach the computer
keyboard"): the controller already returns for every unmodified key when the target is a text field
(`controller.js:2049` `if (inText) return;`).

Proof ("S2"): with the engine's `allNotesOff` counted, Meta+Period on a menu row panics once, and in the search box it
doesn't panic at all:

```
+   inSearch: 0,
-   inSearch: 1,
    onRow: 1
```

Electron and the native Mac app aren't affected, because their app menus own ⌘.. The v6 chooser's search box already
had the same pattern before this lane (`chooser.js:350`, unchanged here). That one is not this lane's regression, but
it's worth fixing with the same line. Fix: don't stop propagation when `e.metaKey || e.ctrlKey`, or stop only the
keys the box handles (↓ ↑ Enter Esc).

### S3. Esc, then Enter in the emptied search box, changes the slot's sound to the first row

This is the lane's own Esc design: the first Esc empties the box and leaves the focus in it (`clearMenuSearch`,
`slot.js:386–395`). Enter in the empty box then runs the same `querySelector('.ev2-slot-mi[data-value]').click()`
(`:411`). With no query, the first `data-value` row is Recent's first entry (more than 60 instruments) or else the first
built-in (Grand Piano). The pick resets the slot's params: there is an 8 s Undo, but it is a write nobody asked for.

Proof ("S3"): slot 1 is `synth:bell`. Open, type "x", Esc, Enter, and the slot is now `sampler:salamander-piano`.

The v6 chooser only *selects* the first tile on an empty Enter. Use is still a separate step, so it is harmless there.
Fix: on Enter with an empty `ms.q`, do nothing, or focus the checked row.

## Nits

- **N1. `INST_MAX_CHARS` doesn't keep the snapshot under `snapshotMax`.** `remote-host.js:36–41` calls 2 M characters
  "half of the native server's snapshotMax (4 MB)". `snapshotMax` counts UTF-8 bytes of the *whole* snapshot
  (`remote_v2.cpp:786`), and the library alone may be up to `LIBRARY_RESTORE_MAX_CHARS` 2.5 M characters with its
  histories. Before this lane, `inst` was at most 64 K, so an ASCII library at its cap always fitted. Now an ASCII
  library at its cap plus more than about 1.6 M characters of `inst` makes the server refuse the snapshot, and the
  phones never load. That is worse than `inst: []`. The 2000-pack cap with one instrument per pack (~0.9 MB) doesn't
  reach it, so this needs multi-instrument packs or a big non-ASCII library (BACKLOG "Snapshot size, S-A", which
  LANE.md "Open points" cites). The fix is cheap: budget `inst` from what is left after the library's own serialized
  size (for example `snapshotMax − utf8(lib) − margin`, capped at `INST_MAX_CHARS`). It is still a prefix in engine
  order, still deterministic, and never refused. At least correct the comment. The truncation itself is deterministic
  and safe: engine order, built-ins first, same ids as the Mac's list, and the test checks the prefix and the cap.
- **N2. The import-library heuristic makes odd and accidental libraries.** Checked with the catalog in node:
  - **GarageBand categories.** GarageBand imports with the importer's groups (`tools/exs/mapping.mjs:72–84`) give
    `GarageBand › Strings`, `GarageBand › GarageBand` (synth / lead / other, whose importer group is "GarageBand") and
    `GarageBand › Other` (every piano, EP, organ and bass, the bulk of a GarageBand library).
  - **Logic library.** Logic imports (`origin: 'Logic'`, `mapping.mjs:369`) make a "Logic" library that the
    Settings how-to and the release note don't mention (`settings.js:1715`).
  - **Shared name suffixes.** Any two user packs with a shared "(…)" suffix become a library: "Grand (Soft)" plus
    "Pad (Soft)" gives a "Soft" library.

  Nothing disappears, and a library of 12 or fewer opens unfolded in the Edit menu, so this isn't a regression for
  existing users. Suggestions:
  - Treat a category equal to its library as none.
  - Restrict the suffix rule to suffixes a `group` names, plus the known importer origins.
  - Mention Logic in the how-to.
- **N3. The small-library rule exists only in the Edit menu.** The v6 chooser has no `SMALL_LIBRARY` unfolding
  (`chooser.js:256` opens only the current sound's library). A user with three GarageBand imports in two or more
  categories now needs to unfold, then pick a category, where before it was one "My Samples" kind. It's one more click,
  and nothing is hidden.
- **N4. The timing budgets in integration-menu900 can't fail on the old pickers.** `OPEN_BUDGET_MS` and
  `KEY_BUDGET_MS` are 200 ms, while the old menu opened in 14.8–18.7 ms at 900 and the old v6 "sunday" search took
  18.7 ms. The real guards are structural and do fail on the old code: `ROWS_MAX` < 250 (old: 943 rows), `first.hits
  ≤ 101`, `first.tiles ≤ 100`, 100 + "Show 100 more (200 not shown)", and heap growth < 1 MB (a leaked menu per open
  would be several MB over 20 opens). That's acceptable for the 2-CPU CI box. Just don't read the ms budgets as
  performance regression tests. The v6 lazy-draw check only waits for ≥ 200 tiles. Every item is reachable by
  reasoning (the observer re-arms on each new sentinel, "Show more" is a button, and search runs over the full index,
  so "Glass Pad 23" is found before it is drawn), but no test scrolls a whole category to its end.
- **N5. An orphaned JSDoc.** `remote-host.js:249–254`: `scrubPaths`'s doc block now sits on top of `instList`'s
  (`instList` has two blocks, and `scrubPaths` at `:283` has none). In `chooser.js:446` the "The instrument list
  changed" doc block now sits above `clearSearch`, so `refresh` has none.
- **N6. Edit's CONTRACT.md isn't updated.** `views/edit/CONTRACT.md:322–326` and `:373–377` still describe the
  "Change instrument" menu as "open → focus the first item, grouped by engine group, then My Samples last". The menu
  now has a search row, library and category folds, chunks and Recent, and focuses the current row. CLAUDE.md calls
  this file "the reference".
- **N7. The role=menu contains a text box.** The search `<input>` sits inside `role="menu"` (`slot.js:209–216`, added
  at `:359`). Screen readers expect only menu items in a menu. Consider a combobox / listbox pattern, or putting the
  row outside the `role=menu` element. Also, ↑ from the first row wraps to "Remove this sound…" rather than going back
  to the box.
- **N8. Letters on an open picker no longer play the computer keyboard.** Type-to-search takes them
  (`slot.js:422`, `chooser.js:364`). Before, a focused menu row or tile let QWERTY notes through. That's intended by
  the ask. It's noted only because it changes a live-use habit (auditioning the current sound with the menu open).

## The questions asked

- **Grouping for every existing source.**
  - Factory instruments: unchanged. `libraryPlaces` only takes `user:` ids, and built-ins keep
    `groupOf` / `groupOrder` / `chooserKinds` and their order.
  - Plain My Samples packs without `group`: still under "My Samples", in its "Other" category (or unfolded, ≤ 12).
  - Packs with a plain `group` ("Pads", "Strings"): these move from a top-level group (merged into the built-in
    "Pads" kind in v6) to My Samples › Pads. This is intended, and the lane logs it.
  - GarageBand imports: see N2. With two or more they form a library, and with 12 or fewer they open unfolded in the
    Edit menu.
  - Patch packs are songs, not instruments. Nothing in the pickers reads them, and they are unaffected.
  - Nothing disappears: every `user:` entry gets a place, and `userLibraries` covers every place.
- **Selection semantics.** Search rows, Recent rows and lazily drawn rows / tiles all carry `refKey(it.ref)` from the
  same `pickerList()` / `list()`. The Edit click path (`pickInstrument(b.dataset.value)`) and v6 `doUse` → `o.onUse(v)`
  are unchanged, so they write the same store value as before (and integration-menu900 checks the store after a
  keyboard pick). Focus holds after a fold, a "Show more" and a rebuild (keyboard and pointer), and Tab closes the
  Edit menu as before. Esc in the box is `data-own-escape` and handled there, and Esc on a row goes through the
  shell's `onEscape`, so Esc never panics in Edit. ⌘.: see S2. Perform lock: the chooser's Use still goes through the
  existing remote op and lock gate, untouched.
- **The remote.**
  - The truncation is deterministic (engine order, built-ins first) and safe for phones. Phones and the Mac see the
    same ids.
  - Tier and leak rules are unchanged: `inst` still goes to every tier, as it did under 64 K, still path-scrubbed.
    No remote test asserts on `inst` per tier.
  - Snapshot size: see N1.
- **Purity.** The ui-v6 and ui-v6-edit purity lists add only `instrument-catalog.js`. That's justified: `slot.js` and
  `settings.js` import it statically, it is pure apart from guarded `localStorage`, and the Edit menu DOM still goes
  in only on the first open.
- **The three changed existing tests.**
  - The two purity-list additions are above.
  - u5b's "pad" search now also accepts tiles whose *kind* is "Pads" ("Strings"), but only after every name match.
    That's the new search design (library and category words), not a hidden regression: the test still requires
    name matches first and every other hit to be a Pads-kind member.
- **devhost `<unistd.h>`:** a correct one-line include, no behaviour change.

## Unverified

- WKWebView (the native Mac and iPad apps): the sticky search row, IntersectionObserver, `:has()` and the full
  remote's fixed sheet were not seen. I didn't build the Swift app either.
- The phone and iPad layouts (`remote.css`, `styles-v6-edit.css` at ≤ 560 px) were not run or looked at. remote-full
  was not run here (the lane reports 49/49).
- The ui-v6, settings and remote-full suites, the native ctest and the devhost build were not rerun.
- I didn't measure N1 against a real at-cap library. The arithmetic is from the constants.

## Round 2 (2026-12-02)

`lane-menu900` @ 46484608 (26ec6a92, 3e2021e3, c4281648, b2f9a004, 46484608 on ab376e60), in wt-menu900. node_modules
is the main checkout's symlink. Ports 8437 and 8438 were free before each browser run. Nothing committed, pushed or
stashed. New uncommitted proof file: `test/phase2/edit-v2/integration-menu900-skeptic2.test.mjs` (run with
`node test/phase2/edit-v2/run.mjs --only integration-menu900-skeptic2`). Its two proof tests fail at the lane head;
its third test is a phone-width check (see below).

### Verdict: MERGE AFTER FIXES

Round 1's S1–S3 and N1 are fixed and tested. The new store field is sound: validated, idempotent through migrate,
carried by backups and refused from phones at every tier. Source tags never change a stored value. `app/js/engine` and
`shared/` are untouched, and the fixtures are clean.

One new must-fix (R2-S1): "the v6 chooser keeps focus and scroll when it redraws" is not true for the long lists the
lane exists for. One more (R2-S2) is the same problem in the Edit menu. Both show up as soon as someone stars a sound
past the first 100 in a category, which is how favorites will be used with 900 sounds.

### Evidence (round 2)

- **Unit tests:**
  - `favorite-instruments`, `instrument-catalog` and all of `test/unit/remote/*.test.mjs`: 215 tests, 210 pass,
    0 fail, the rest skipped (environment).
  - The store tests: `test/phase1/shell/*store*.test.mjs` plus `test/unit/shell/*`: 117/117. All of
    `test/phase1/shell/*.test.mjs`: 509/509.
- **edit-v2:** `slot`, `integration-menu900` (4/4, including the new source-tags and favorites test) and the lane's
  `integration-menu900-skeptic` (round 1's S1–S3, 3/3): all 3 files pass.
- **remote-full:** 50/50, with the new "phone's chooser shows the Mac's favorites, read-only" test. WebKit isn't
  installed, so it was skipped, as always here.
- **ui-v6-edit:** 51/51.
- **Proof file** `integration-menu900-skeptic2`:
  - R2-S1 and R2-S2 fail at the lane head (quoted below).
  - "R2 check" passes. At 390 × 844 with touch, the My Samples tiles' names, type lines and source pills stay inside
    the tile and clear of the 44 px star, and there's no sideways scroll. A screenshot is written to
    `test/phase2/edit-v2/screenshots/menu900-skeptic2-phone.png`. The same check found R2-N5.
- **Fixtures** are empty, and `app/js/engine` and `app/js/shared` are unchanged since ab376e60.

### Round 1 findings, rechecked

- **S1, S2, S3: fixed.**
  - The round-1 proof file is now the lane's `integration-menu900-skeptic.test.mjs`, and it passes 3/3 here.
  - S1: ↓ and Enter aim at `.ev2-slot-mresults`, and the missing row is `data-missing` and never added to Recent
    (`slot.js`).
  - S3: Enter with an empty query only focuses the current row.
  - S2: both search boxes (`slot.js`, `chooser.js`) now stop propagation only without ⌘ or Ctrl. I checked who can
    hear ⌘ / Ctrl keys from the box now. Only the controller's mod handler does (`controller.js:2062`): ⌘. ⌘E ⌘R
    ⌘⇧F, and its ⌘←/→ is guarded by `!inText`. No Edit handler binds ⌘Z / ⌘A / ⌘C / ⌘V, so text editing in the box
    is unaffected.
- **N1: fixed, with one pre-existing exception.**
  - `snapshot()` (`remote-host.js`) builds the frame with `inst: []`, measures `utf8Bytes(feedFrame(out))`, and gives
    `inst` `min(INST_MAX_CHARS, SNAPSHOT_MAX_BYTES − 4096 − that)` bytes. Then `instList` adds entries (already
    path-scrubbed) while their UTF-8 bytes, commas included, fit.
  - The published frame is `feedFrame(snapshot())` of the same object, and `JSON.stringify` is deterministic, so the
    frame is at most `snapshotMax − 4096 − 2` bytes.
  - The native side counts the same bytes: RigBus `remotePublish` passes `json.utf8.count` to
    `rig_remote_v2_publish`, and `Feed::classify` refuses only when `json.size() > snapshotMax`.
  - JS strings with lone surrogates are counted as 3 bytes, which is what Swift's U+FFFD replacement takes.
    `JSON.stringify` escapes them anyway.
  - **So `inst` can no longer make a snapshot too big.** The exception is pre-existing: a library that is too big on
    its own (BACKLOG "Snapshot size, S-A") still gets refused, now with `inst: []`. The lane's test asserts exactly
    that case, so "phones always load" holds whenever the library itself fits.
  - Cost (scratchpad script, real store and host): 0.26 ms / 34 KB at 0 user instruments, 5.0 ms / 395 KB at 900,
    10.5 ms / 838 KB at 2000, per snapshot. That's fine.
- **N2: answered by Ryan.** Only a manifest `group` "Library / Category" makes a library. Suffixes are now source tags
  only.
- **N5, N6: done.** The JSDoc is back in place, and Edit's CONTRACT.md describes the search, folds, Recent,
  Favorites and stars.
- **N3, N7, N8:** still open, and LANE.md lists them.

### Must fix (round 2)

#### R2-S1. v6 chooser: toggling a star past the first CHUNK tiles loses the scroll place, and unstarring can drop the focus to `<body>`

`chooser.js:136–151` `rebuild()` saves `tiles.scrollTop` and calls `render()`. render draws only
`max(CHUNK, index of the selected tile + 1)` tiles (`chooser.js:353`), so whatever the IntersectionObserver had drawn
past that is gone. `tiles.scrollTop = at` then clamps to the shorter list.

The focus restore only looks among drawn elements (`dlg.querySelector('[data-star=…]')`). An unstarred sound goes back
to its A–Z place, which may not be drawn, so the focus falls to `<body>` inside a modal dialog. With the focus on
`<body>`, letters play the computer keyboard, and ← / → are held only by `holdSong`.

Proof (`integration-menu900-skeptic2` "R2-S1"):
- Setup: 900 packs, Sunday Keys › Pads (300 sounds), scrolled to the end so all 300 are drawn, then the star of the
  last sound in sight is clicked.
- Result: `{"before":{"scrollTop":7776,"value":"sampler:user:sk-0292","index":299},"after":{"scrollTop":2332,
  "tiles":200,…},"unstar":"BODY"}`. The list jumps back about 200 tiles. Unstarring the same sound from the top of
  the kind leaves `document.activeElement` as `<body>`.
- The lane's own focus test passes only because its redraw happens at open, inside the first chunk.

Fix:
- In `rebuild()`, redraw at least the `drawn` count it had before: pass a minimum to `render`, or loop `drawMore()`
  until `drawn >= prev`, then restore `scrollTop`.
- When the old focus target has no drawn element, focus its tile, or else the search box (or the kind), never
  nothing.

#### R2-S2. Edit menu: a star toggled deep in a list scrolls the menu to the top

`slot.js:380` restores the focus to the first `.ev2-slot-mstar` with the same `data-star`. After a star, that is the
copy in the Favorites group at the top of the menu (and the starred row also moves to the front of its own group).
`star.focus()` without `preventScroll` then scrolls the menu to it.

Proof ("R2-S2"): Sunday Keys › Pads unfolded with 200 rows, the 150th row's star
centred and clicked. `menuEl.scrollTop` went from 6424 to 0.

Every star in a long category throws away the place, which is the 900-sound case favorites are for.

Fix: restore the focus to the star in the same group it was clicked in (key it by the group's `aria-label` plus the
value, or by `had.at`), use `focus({ preventScroll: true })`, and keep `menuEl.scrollTop`. Unstarring in the
Favorites group may take its place there.

### Nits (round 2)

- **R2-N1. The favorites cap fails silently.** `normalizeFavoriteInstruments` keeps the *first* 2000. `toggleFavorite`
  appends, so with 2000 stars a new one is dropped by the store while `store.set` still returns true. The star just
  stays empty, with no word. 2000 is far past real use. If it stays, say "Favorites are full" or refuse in the view.
- **R2-N2. The validator lets path-like strings through.** `/^[a-z][a-z0-9-]*:./` accepts
  `'sampler:/Users/ryan/secret'` (checked: stored). The field is library content and mirrored to every tier, like
  song text, so this is no new leak class. leak.test.mjs doesn't cover the field, and its device-local model doesn't
  apply (the favorites test asserts it isn't in `DEVICE_LOCAL_SETTINGS`). A tighter id charset (for example
  `^[a-z]+:[A-Za-z0-9:_.-]{1,290}$`) would keep a crafted backup from mirroring arbitrary text through this field.
- **R2-N3. Stars can't be reached from the keyboard.** The stars are `tabindex=-1` and outside the arrow order in
  both pickers, by design ("mouse / touch"). Keyboard users can't star. Fine for now; it goes with N7.
- **R2-N5. At ≤ 560 px with "Remove this sound…" shown, Cancel overlaps the Use button.** This comes from round 1's
  footer CSS (`styles-v6-edit.css:441–443`): `auto minmax(0, 1fr) auto` puts Cancel in the `1fr` column, and its
  nowrap text overflows into Use. Measured in the app's own v6 Edit at 390 px (touch): Remove 55–191, Cancel
  201–245, "Pick a sound" 211–335, all on the same line. The full remote's sheet is wider (inset 6 px), so it may fit
  there; remote-full passes, but I didn't check its geometry. Fix: give the flexible column to the Use button (and
  `min-width: 0` plus ellipsis there), or let the buttons wrap.
- **R2-N4. A starred row moves under the pointer.** Starring moves the row to the front of its group, so the next
  click at the same spot lands on a different sound. It's a consequence of Ryan's "favorites first", and worth a
  look on the Mac.

### The round-2 questions

- **The store field.**
  - `settings.favoriteInstruments` can only be set whole (a nested path is refused).
  - Entries are normalized: unique, `type:id`, ≤ 300 characters, at most 2000. An empty list or null means absent.
  - Normalization is the same in `normalizeSettings`, and `migrate(migrate(x))` equals `migrate(x)` (checked).
  - It is not device-local, so `exportJSON` / `importJSON({replace})` carry it (test), and the Mac backups use the
    same export.
  - Every write goes through `ctx.store.set` with `toggleFavorite(…)`: `slot.js:501`, and `instrument.js`
    `onFavorite`. No other writer.
- **Phones.**
  - `setPathError` (`shared/remote-ops.js:96–98`) answers `mac-only` for every `settings.*` path except
    `monoOutput` and `performLock`, before any tier logic, so every tier is refused (the unit test checks trusted;
    control and charts can't `op` at all).
  - The phone's chooser has no star buttons (`instrumentStars: false`), and the full remote mounts only the v6 Edit
    (`remote/full/views.js:193`), never `slot.js`'s unguarded star.
  - The remote-full test checks the read-only display.
- **Source tags and suffix stripping.**
  - The value written is still `refKey(it.ref)` everywhere.
  - The name keeps its full text in the slot title, Perform and the tile `title` / `aria-label`. Search ranks on the
    full lowercase name, and the tag only adds words to the haystack.
  - Folder tags come from `controller.userSamplePacks`, Mac only, gated by `/api/health` like the patch packs, and
    the manifest's `pack` is set by both server.js and rig_hostkit. Folder names never go to the phones (the snapshot
    has the engine list only).
  - Phone widths: see the phone check under Evidence.
- **Keyboard and shortcuts.** No new key handlers. Stars are `tabindex=-1`. Esc, ⌘. and PANIC paths are unchanged
  from the round-1 fixes, and S2's test covers ⌘. in both boxes.
- **Boundaries.**
  - `git diff ab376e60..HEAD -- app/js/engine app/js/shared` is empty.
  - Views call `ctx.store.set` and `ctx.controller.userSamplePacks()` only. The catalog is still pure apart from
    guarded localStorage.
- **Fixtures:** `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` is empty.

### Unverified (round 2)

- WKWebView, the Swift app, and a real iPhone or iPad, as in round 1. The folder tags in the native app (rig_hostkit
  sets `pack`) were not seen in the app.
- The settings suite, ui-v6, the native ctest and build-lint were not rerun.

## Round 3 (2026-12-02)

`lane-menu900` @ 06bdacfa (fix commit 882600a5) on 01f962f0, in wt-menu900. node_modules is the main checkout's
symlink. Ports 8437 and 8438 were free, and I waited for another lane's settings suite to finish before the browser
runs. Nothing committed, pushed or stashed.

### Verdict: MERGE

R2-S1 and R2-S2 are fixed. The round-2 proof file is now the lane's test file and passes. R2-N1, N2, N4 and N5 are
done. The deferred re-sort never leaves a star showing the wrong state, and every path that changes the list or closes
the picker rebuilds it. The nits below can wait.

### Evidence (round 3)

- **edit-v2:** `integration-menu900-skeptic2` 3/3, `integration-menu900` 4/4 and `integration-menu900-skeptic` 3/3.
  The skeptic2 file now also covers the re-sort when the mouse leaves (focus and scroll kept, every tile still
  drawn), "Favorites are full", and Cancel clear of Use at 390 px.
- **Unit tests:** `test/unit/shell/*` (favorites, catalog), `test/phase1/shell/*store*` and `test/unit/remote/*`
  (including `full-page`): 325 tests, 320 pass, 0 fail, 5 skipped.
- **Fixtures** are empty, and `git diff 01f962f0..HEAD -- app/js/engine app/js/shared` is empty.
- **Store probes** (node, real store):
  - With 2000 stars, `store.set` with a 2001st returns false and nothing changes. The message is "Favorites are full
    (2000 sounds). Unstar one to add another." Unstarring at the cap works.
  - `sampler:/Users/x` is refused, and duplicates fold.
  - A backup with `[valid, path, 7, 'sampler:user:My Piano', …2100 more]` imports fine, keeping the valid ones and
    the first 2000. `migrate` drops the same entries and is idempotent. So the load and backup paths drop silently
    and safely, and the store never holds an entry that would make a later strict `set` fail.

### The deferred re-sort, checked

- **What can be stale.** After a star, only the order is stale: the starred row stays in place, and in the Edit menu
  an unstarred row stays in the Favorites group showing ☆. Every copy's ★/☆, `aria-pressed` and label is updated in
  place: `slot.js` updates all `[data-star=v]` copies, and the chooser updates `model.favs` and every star button.
  The next click writes `toggleFavorite(<the store's current list>, v)`, so even a stale row toggles correctly.
- **Song change.** Both pickers close on leave-song: `slot.js` `onLeaveSong` calls `closeMenu`, and `instrument.js`
  calls `chooser.close`. Reopening builds the list fresh (`buildMenu`, `buildModel`), so no stale order survives a
  song change.
- **Library rescan while open.**
  - Edit: the `instruments` event runs `buildMenu`, which re-sorts and now keeps the scroll position.
  - v6: `chooser.refresh()` → `rebuild()`, which re-sorts with `need: drawn` and keeps focus.
- **Phones.** A phone can't write favorites (round 2). A change on the Mac while a phone's chooser is open isn't shown
  until the phone's chooser is redrawn (see R3-N2).
- **Touch.** There's no mouse-leave, so the re-sort waits for a kind change, a search, a fold or reopening, as the
  lane documents. In the meantime the stars are correct. Only the Favorites kind and group and the starred-first
  order wait. Nothing is wrong, it's just late.
- **Keyboard.** Stars are `tabindex=-1`, so keyboard users can't star (R2-N3, still open), and they never create a
  stale order. After a mouse star the focus sits on the star with `preventScroll`. Arrow keys still move between
  rows and tiles, and Space or Enter on the focused star toggles it again, consistently. No shortcut changes: ⌘.,
  Esc and PANIC behave as in rounds 1 and 2, and the S2 test still passes.
- **v6 tile click with a pending re-sort** (`render({ keepOrder: true, need: drawn })`): the order stays put, so the
  double-click / Use lands on the sound clicked.

### Nits (round 3)

- **R3-N1. Hand-made packs with free-form ids can't be starred.** Neither scanner (server.js, rig_hostkit) nor the
  engine restricts a manifest `id`, so a hand-written pack with `"id": "My Piano"` or a non-ASCII id is a working
  instrument that `FAVORITE_INSTRUMENT_RE` refuses. The user gets "This sound can't be added to Favorites." The
  converter, the importer (EXSID slugs) and Sunday Keys (`sk-…`) all make conforming ids, so Ryan's library is
  unaffected. Either accept any printable id without `/` or `\`, or have the pack validator / README say ids are
  slugs.
- **R3-N2. An open phone chooser doesn't follow the Mac's favorites.** `render()` reuses `model` unless it is stale
  or nulled, and the chooser doesn't listen to settings. It has been read-only since round 2, so this is only a
  display lag until the next reopen or refresh.
- **R3-N3. `rebuild()` can move the focus off a footer button.** It falls back to the search box when the focused
  element has no star, value, kind or lib (`chooser.js` `rebuild`). If the pack-folder promise or a rescan arrives
  while the focus is on Use, Cancel or Remove, the focus goes to the search box. This is rare and harmless.
  Fall back to `search` only when the old element is no longer connected.

### Unverified (round 3)

- WKWebView, the Swift app, and a real iPhone or iPad (touch re-sort timing, the 44 px stars).
- The remote-full, ui-v6-edit, settings and ui-v6 suites were not rerun this round. The catalog now imports
  `FAVORITE_INSTRUMENTS_MAX` from `store.js`, which is pure and already loaded by the full remote
  (`remote-store.js`), and `full-page.test.mjs` passes.
