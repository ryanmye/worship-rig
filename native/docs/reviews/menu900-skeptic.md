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
