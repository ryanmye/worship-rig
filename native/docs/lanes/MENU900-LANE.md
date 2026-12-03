# Lane MENU900: the instrument pickers at ~900 My Samples packs

Branch `lane-menu900` (from `origin/v2-native` d3064b82, rebased onto 4d629c5e after CONVFIX merged, then ab376e60,
then 01f962f0 after HALFMEM). Not pushed: the orchestrator merges after a skeptic review. (This file was `LANE.md` at
the repo root until round 2.)

## Goal

Ryan (2026-12-02): "make sure our instruments menu is able to support that many sounds", then "make sure the
instrument picker properly scales with more instruments". About 900 Sunday Keys instruments are being converted into
My Samples (`~/Music/Worship Rig/Samples/sk-…/manifest.json`, one instrument per pack, names "<Name> (Sunday Keys)"),
plus 11 drone timbres in My Pads. Find what breaks at ~900 (and 1500 for headroom) and fix it: grouping by library
then category (folded), type-to-search with the keyboard, Recent, lazy long lists, open time and first keystroke
measured, no memory growth, on the Mac, iPad and phone widths and the phone remote.

## How it was measured

- Synthetic packs only (a 0.25 s generated sine per note, hardlinked; manifests shaped like the converter's, 1–3
  velocity layers of 17–22 notes): N = 3, 300, 900, 1500, with and without a `"Sunday Keys / <Category>"` group.
  The real library was only read (2 packs when I looked: `sk-church-grand`, `sk-juno-saw-pad`).
- Scan: `rig-hostkit samples` (the native app's scanner) and `server.js scanUserSamples` (Electron / Chrome).
- App: `rig-devhost --user-samples <dir>` (the native core, null audio backend) + the real UI in headless Chromium
  141, Playwright; core RSS by `ps`, `get stats` for decodedMB, JS heap by CDP after 2 GCs.
- Phone / iPad remote: the remote-full suite's fake Mac (`rig-remote-dev --v2`) with the real instrument list plus
  900 user entries, the page at 390 × 844 and 820 × 1180.
- Not measured in WKWebView (the Swift app was not built in this lane): see "Unverified".

## Findings (before the fixes)

| N packs | hostkit scan | server.js scan | listed (both) | core RSS after scan | decodedMB at start | `get instruments` |
|---|---|---|---|---|---|---|
| 3 | 0.00 s | 15 ms | 3 | 11 MB | 448.6 | 30 KB |
| 300 | 0.01 s | 38 ms | 300 | 20 MB | 448.6 | 152 KB |
| 900 | 0.03 s | 62 ms | **500** | 38 MB | 448.6 | 400 KB* |
| 1500 | 0.05 s | 69 ms | **500** | 57 MB | 448.6 | 648 KB* |

(* after the cap fix; 500 packs' worth before it.)

1. **Silent 500-pack cap (most important).** `USER_PACKS_MAX = 500` (server.js) / `kUserPacksMax = 500` (hostkit)
   stopped the scan at the 500th pack A–Z with no error: at 900 packs ~400 Sunday Keys instruments (those after
   ~"sk-m…") would simply be missing, in the native app and in Electron / Chrome. (CONVFIX found and fixed the same
   in parallel; see Changes.)
2. **Nothing preloads all packs.** `decodedMB` after launch is 448.6 at every N (the current song's built-ins); My
   Samples are decoded only when a song's slot uses one (the core's `cache preload` names songs, not packs). The core's
   RSS grows ~31 KB per pack (manifest + registry). Start-up (navigation → the engine lists every instrument) was
   365–470 ms at every N on the devhost; the scan itself is < 0.1 s at 1500.
3. **The phone / iPad remote lost every instrument past ~85 My Samples.** The snapshot's `inst` went through
   `jsonRet` with the 64 K-character ack cap (`RET_MAX_CHARS`); over it, `inst: []`. The remote's chooser then said
   "Instruments appear once sound has started" and each slot read "<id> (not available)". Reproduced at 900.
4. **H-v2 Edit menu (the default Edit):** one flat dropdown, all 943 rows in one "My Samples" group, no search. Open
   (click → layout) 3.4 ms at 3, 9.4 ms at 300, 18.7 ms at 900, 30.5 ms at 1500 (first open); 4653 DOM nodes at 1500.
   Fast enough on this Mac, not usable: ~900 rows to scroll on a 330 × 440 px menu.
5. **UI v6 chooser (the new layout, and the phone / iPad remote's Edit):** had search and kinds, but My Samples was
   one kind of 900 tiles (all drawn when chosen; a search for "sunday" drew 1500 tiles, 25.9 ms, 4544 nodes at 1500).
   On a phone (390 px) its tiles area was a few pixels high and the footer wrapped one word per line (already true
   with no My Samples).
6. **Manifest `group` on user packs:** a pack's `group` became a top-level picker group ("Pads" from
   `sk-juno-saw-pad` merged with the built-in Synth Pads in the v6 chooser's "Pads" kind). With 900 the built-in
   groups would drown.
7. Other caps checked: the merged manifest has no size cap (670 KB at 900, 1.1 MB at 1500; per-pack manifest cap
   4 MiB is fine); snapshotMax 4 MB on the native server (inst ~400 KB at 900 leaves room); localStorage is not used
   for the list; MIDI Program Change selects songs, not instruments (no 128 limit applies); Settings › My Samples only
   shows a count; the Song bank lists songs, not instruments. JS heap does not grow from opening / closing either
   picker (6.0 → 6.1 MB over 28 opens at 900).

## Changes

- **Pack cap: CONVFIX's design kept (2000, `packsCapError`).** This lane first raised the cap to 5000 with its own
  error text and tests; CONVFIX merged the same fix first (2000, one error line, also in the patch-pack listing). On
  the rebase the lane dropped its cap code, its ctest "1500 packs…" and `samples-many.test.mjs` (CONVFIX's ctest
  "900 converted packs…", `test/unit/server/packs-cap.test.mjs` and the parity corpora cover the same), and kept
  2000: at ~31 KB core RSS and ~0.44 KB of remote `inst` per pack, 2000 packs are ~70 MB and ~0.9 MB (under
  `INST_MAX_CHARS` 2 M and the 4 MB `snapshotMax`), 5000 would be ~165 MB and ~2.2 MB (past `INST_MAX_CHARS`).
- **Remote snapshot:** `inst` has its own cap `INST_MAX_CHARS` (2 M), and (skeptic N1) only what the rest of the
  frame leaves of the native `snapshotMax` (`SNAPSHOT_MAX_BYTES` 4 MB, UTF-8 bytes, less 4 KB); past either, the
  entries that fit, in the engine's order, so the snapshot is never refused and the phones always load.
- **`app/js/views/components/instrument-catalog.js` (new, pure):** where a user instrument sits (library from the
  group's "Library / Category", else My Samples; category from the group), its source tag, ordering (favorites
  first), search index and ranking, Recent (localStorage), `toggleFavorite`.
- **H-v2 Edit menu (`views/edit/panels/slot.js`, `slot.css`):** search row (sticky), built-ins as before, then each
  library as a fold (folded unless ≤ 12 sounds or holding the current one), categories as folds, 100 rows then
  "Show more", Recent when > 60 instruments; type-to-search, ↓ / Enter, → / ← on folds, Esc clears then closes.
- **UI v6 chooser (`views/v6/edit/chooser.js`, `instrument.js` Esc, `styles-v6-edit.css`):** library fold rows in the
  kinds column with their categories under them, Recent kind, tiles drawn 100 at a time (button + drawn when
  scrolled near), search over library / category too, type-to-search, Enter chooses the best match, Esc clears the
  search first; phone width: kinds in one sideways row, footer words above the buttons, tiles ellipsize.
- **Full remote phone layout (`app/remote/full/remote.css`):** the chooser is a sheet between header and tab bar.
- **Settings › My Samples** names the libraries ("900 sample instruments in the instrument picker under “Sunday
  Keys” and “My Samples”"). The GarageBand import's finish line, the Terminal how-to and the release note say “My
  Samples” again (Ryan, below).
- **rig-devhost builds again on this SDK** (`<unistd.h>` for `::getpid`, devhost.cpp): the lane's separate commit was
  dropped on the rebase onto 01f962f0, which carries the same line (HALFMEM).
- **Skeptic round (native/docs/reviews/menu900-skeptic.md, MERGE AFTER FIXES), fixed in its own commit:**
  - S1: with a missing current instrument, the search's ↓ / Enter go to the results (`.ev2-slot-mresults`), not the
    "(not available)" row above them; that row is never Recent.
  - S2: the search boxes (Edit menu and the v6 chooser) stop key propagation only without ⌘ / Ctrl, so ⌘. panics
    (and ⌘E, ⌘R work) in the Chrome version.
  - S3: Enter in an empty search box picks nothing; it focuses the current row.
  - N1 above; N2: settled by Ryan (next bullet); a category equal to its library is none. N5 (JSDoc), N6 (Edit
    CONTRACT.md) done.
  - Tests: the reviewer's `integration-menu900-skeptic.test.mjs` (S1–S3, 0/3 before), integration-menu900's v6 ⌘.
    check (S2 in the chooser), remote-host "snapshot inst (menu900-skeptic N1)…"; each fails on the code before the
    fix.
- **Ryan: imports stay under My Samples** (his final N2 answer; it replaces the round-1 "a known importer's suffix
  shared by two or more makes a library"). GarageBand / Logic imports sit under My Samples however many; only a
  manifest `group` "Library / Category" makes a library; a group-less pack (Sunday Keys too) stays under My Samples.
- **Source tags** (Ryan: "you should mark on each instrument their source"): each My Samples row in both pickers
  (so the phone / iPad remote too) has a quiet tag: "GarageBand" / "Logic" / "Sunday Keys" from the name's "(…)"
  (then left off the visible name), else the group's library, else the pack's folder (new
  `controller.userSamplePacks()`, from the merged manifest's `pack`), else none; built-ins none. Searchable; the
  stored value is unchanged; the name ellipsizes before the tag. The folder fallback is the Mac's only: the phone has
  no `userSamplePacks`, so a group-less pack with a plain name shows no tag there.
- **Favorites** (Ryan: "also put a favorites bar for instruments (favorites tab, then the favorites in front in each
  category)"): a star on every row / tile (built-ins too; mouse / touch), a "Favorites" group / kind on top (above
  Recent), starred first in every group, library category and kind, and a starred search match ranks above an equal
  non-starred one. Stored as **`settings.favoriteInstruments`** (`store.set`, validated in store.js: unique `'type:id'`
  strings (`FAVORITE_INSTRUMENT_RE`), ≤ 2000, set whole (a bad id or the 2001st refused); kept by migrate, reloads and
  backups; not device-local, not localStorage).
  - **Phones: read-only** (the safer of the two): the full remote shows the Mac's favorites (the Favorites kind, ★
    marks, the same order, mirrored in the snapshot) with no star buttons (`ctx.instrumentStars: false`), and
    remote-host refuses a phone's write anyway (`settings.favoriteInstruments` is not in `SETTINGS_WRITABLE`:
    'mac-only', trusted or not). A phone mid-service should not reorder the Mac's library; starring is set-up work
    at the Mac. Making it trusted-writable later is one allowlist entry plus `instrumentStars`.
  - Tests (each fails on the code before): `test/unit/shell/favorite-instruments.test.mjs`, instrument-catalog
    (rewritten for Ryan's rules, tags, favorites order, toggle, search ties), integration-menu900 "source tags and
    favorites…" (Edit menu and v6 chooser: tags, toggle, Favorites first, starred first, search tie, kept by a reload),
    remote-full "MENU900 (Ryan): the phone's chooser shows the Mac's favorites first, read-only". remote-host "MENU900
    favorites…" is a guard (the snapshot carries them, a trusted phone's write is 'mac-only'); it passes before too, as
    remote-host needed no change.
- **Skeptic round 2 (MERGE AFTER FIXES), fixed in its own commit:**
  - R2-N4: a star changes only itself; the list re-sorts (starred first, Favorites) when the mouse leaves the menu /
    tiles or the view changes (fold, kind, search, reopen); on touch, when the view changes. So the next click at
    the same spot still hits the same sound. This is also what keeps R2-S1 / R2-S2 from showing on every star.
  - R2-S1: the v6 chooser's redraw draws at least as many tiles as before (and the focused one) before putting the
    scroll back, and the focus falls back to that sound's tile, then the search box, never `<body>`.
  - R2-S2: the Edit menu's rebuild keeps its scroll, and a focused star goes back to its copy in the same group,
    `preventScroll`. (A pointer click leaves nothing focused in Edit, shell.js, so this is for a held focus.)
  - R2-N1 / R2-N2: `store.set` refuses a bad id (`FAVORITE_INSTRUMENT_RE`: letters, digits, `:_.-`) or a 2001st star;
    the pickers toast "Favorites are full (2000 sounds). Unstar one to add another."
  - R2-N5: at ≤ 560 px the chooser footer's flexible column is Use's, so Cancel no longer runs under it.
  - R2-N3 open (below).
  - Tests: `integration-menu900-skeptic2.test.mjs` (the reviewer's proofs, extended; 3/3 fail at 46484608),
    favorite-instruments "menu900-skeptic R2-N1 / R2-N2…".
- The Edit menu's search row goes in on the first open (an unopened Edit keeps its DOM: ui-v6-edit purity).
  Test edits: the ui-v6 / ui-v6-edit purity request lists allow `instrument-catalog.js`; u5b's "pad" search accepts
  "Strings" (Pads kind) after the sounds named "pad".
- Measured after (devhost, median of 8 opens, sync click → layout):

  | packs | Edit menu open | Edit nodes | Edit first key | v6 open | v6 "sunday" | heap over 28 opens |
  |---|---|---|---|---|---|---|
  | 3 | 1.8 → 2.7 ms | 162 → 168 | 1.5 ms | 2.2 ms | 0.8 ms | +0.2 MB |
  | 300 | 7.2 → 5.5 ms | 1053 → 159 | 4.3 ms | 3.5 ms | 2.9 ms | +0.2 MB |
  | 900 | 14.8 → 8.7 ms | 2853 → 159 | 3.9 ms | 5.6 ms | 18.7 → 3.3 ms (2744 → 346 nodes) | +0.2 MB |
  | 1500 | 20.2 → 10.7 ms | 4653 → 159 | 4.9 ms | 7.8 ms | 25.9 → 3.2 ms (4544 → 346 nodes) | +0.2 MB |

  First opens (to the next frame): 900 18.7 → 17.2 ms, 1500 30.5 → 20.2 ms. Phone remote chooser open ~10 ms at 900.
  CONTRACT_CHANGES "## MENU900" has the rest.

## For the converter (Sunday Keys)

Set the manifest's **`group` to `"Sunday Keys / <Category>"`** on every instrument, with the category as a plural
word: `Piano`, `Keys`, `Organ`, `Pads`, `Strings`, `Leads`, `Arps`, `Guitar`, `Bass` (any other word works and sorts
A–Z after these; `Choir`, `Synth`, `Plucks`, `Bells`, `Mallets`, `Drones`, `FX` also have a place in the order).
Keep `category` as today (the engine's own use: piano undamped range, maxSec defaults) and keep the
"<Name> (Sunday Keys)" names: in the pickers the suffix is shown as the "Sunday Keys" source tag instead, elsewhere
(slot titles, the "Use …" button) the full name stays. **The `group` is required for the Sunday Keys heading**
(Ryan: a name suffix never makes a library): without it an instrument sits under My Samples, tagged "Sunday Keys".
Note `verify-output.mjs` already allows `group`.

## Gates

**Skeptic round 2** (on 01f962f0 after the rebase; ports free and fixtures clean first; rel rig-hostkit / rig-devhost
rebuilt on the new base; nothing left running):

- Unit 1219 pass, 16 skipped, 2 fail as on the base (ffmpeg missing; the exs importer's 1.x parity). Remote unit
  202/202. edit-v2 17/17 files (integration-menu900-skeptic2 3/3, integration-menu900, -skeptic). ui-v6-edit 51/51.
  remote-full 50/50. ui-v6 97/98 (U7c, as on the base). settings 130/134 (Bluetooth hint ×2 and TOUCH3 [v6] ×2, as
  on the base).
- Failing first: integration-menu900-skeptic2 3/3 fail at 46484608 (R2-S1 scroll 7776 → 2332 and focus `<body>`,
  R2-S2 scroll 6424 → 0, R2-N5 Cancel 201–245 under "Pick a sound" 211–335); its re-sort check also fails with
  rebuild()'s drawn-count fix taken out; favorite-instruments "R2-N1 / R2-N2" fails on the old store.
- Core: no native file of this lane's changed or conflicted on the rebase (the devhost line is upstream's now), so
  the core gates were not rerun.

**Round 2** (Ryan's answers: imports under My Samples, source tags, favorites; on ab376e60 after the skeptic fixes),
ports free and fixtures clean first, nothing left running:

- Unit (`RIG_HOSTKIT_CLI` / `RIG_DEVHOST` from the rel build): 1214 pass, 16 skipped, 2 fail as on the base (ffmpeg
  missing; the exs importer's 1.x parity). Remote unit 202/202.
- edit-v2 16/16 files (integration-menu900 with the new "source tags and favorites…", -skeptic 3/3).
- ui-v6-edit 51/51. It caught a regression in this round first: the pack folders arriving after the v6 chooser
  opened redrew it and dropped the focus ("Perform's Change opens the chooser" focus check); the chooser's redraw now
  keeps the focused tile / star / kind (integration-menu900 checks it with 900 packs; fails without the restore).
- remote-full 50/50. Its new favorites test caught the phone's star buttons: the v6 panel ctx carries the app ctx as
  `app`, so instrument.js reads `(ctx.app || ctx).instrumentStars`.
- ui-v6 97/98 (U7c, as on the base). settings 132/134 (TOUCH3 [v6] ×2, as on the base; the importer's finish-line
  test "under “My Samples”" passes).
- Failing first: integration-menu900 4/4 tests fail on b2f9a004's pickers / catalog / store; remote-full's favorites
  test fails on b2f9a004's pickers (49/50); favorite-instruments and instrument-catalog fail on the old store /
  catalog. Core untouched this round (no native files changed), so the core gates were not rerun.

**Round 1:**

After the rebase onto 4d629c5e (CONVFIX), on all three commits; all on this Mac mini (52 GB free), one at a time,
fixtures checked and ports 8437 / 8438 free first, nothing left running.

- **Fixtures**: `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` empty.
- **Core**: Apple clang Release build + ctest 124/124 (golden.* skipped: no native/golden/out); llvm@20 clang++
  Release, `-Werror`, MacOSX26.5 SDK sysroot: 0 warnings, hostkit ctest 34/34; rig-devhost with the same llvm@20 /
  SDK: builds, 0 warnings (it did not build before eb93aa0f: "no member named 'getpid'"); Apple clang ASan + UBSan
  (RelWithDebInfo, `RIG_SANITIZE=address;undefined`) ctest 124/124.
- **Unit** (`test/unit/**/*.test.mjs`, with `RIG_HOSTKIT_CLI` and `RIG_DEVHOST`): 1207 pass, 16 skipped, 2 fail
  that fail the same on the base (ffmpeg missing; the exs importer parity's 1.x run). CONVFIX's packs-cap and the
  parity corpora (caps: 2000 instruments, identical), samples-devhost (Settings count texts), remote-host "snapshot
  inst: 900…", instrument-catalog: pass.
- **edit-v2**: 15/15 files (integration-menu900 with the Settings test).
- **ui-v6-edit**: 51/51. **remote-full**: 49/49 (WebKit not installed: skipped, as always here).
- **settings** (settings.js / settings-import.js changed): 130/134; the 4 failures (Bluetooth latency hint ×2,
  TOUCH3 [v6] ×2) fail the same on 4d629c5e (scratch worktree, removed).
- **ui-v6**: 97/98; U7c song-menu Delete-hold toast fails the same on the base (checked on d3064b82 before the rebase).
- Before the rebase, also: ui-v6-ipad 27/29 (latency-hint ✕ and About's Privacy link "small", the same on the base).
- Failing first: remote-host "snapshot inst: 900…" (0 entries), integration-menu900 (HEAD's slot.js / chooser.js /
  instrument.js; the Settings test with HEAD's settings.js: "under “My Samples”"), instrument-catalog (new module),
  devhost build (above). The cap's failing-first tests are CONVFIX's.
- Not run: build-lint (Electron packaging), the Swift app / selftest, the soak.

## Open points

- **The ms budgets in integration-menu900 are not the regression guards** (skeptic N4): open and first keystroke
  < 200 ms pass on the old pickers too (14.8–18.7 ms at 900). The guards that fail on the old code are structural:
  < 250 menu rows at open (old: 943), ≤ 101 rows / ≤ 100 tiles after the first keystroke, 100 + "Show 100 more (200
  not shown)", heap growth < 1 MB over 20 opens. The ms budgets only catch a gross slowdown (a CI box with 2 slow
  CPUs needs the headroom). No test scrolls a whole category to its end in the chooser (each chunk re-arms the
  observer; search covers the full index).
- `snapshotMax`: `inst` now yields to the library (N1). A library near its 2.5 M-character cap with many non-ASCII
  characters can still pass 4 MB on its own (BACKLOG "Snapshot size, S-A"); not this lane's.
- Skeptic N3 (open): the v6 chooser has no small-library unfolding (the Edit menu opens libraries of ≤ 12); a few
  GarageBand imports in two categories are one more click there than the old single "My Samples" kind.
- Skeptic N7 (open): the Edit menu's search `<input>` sits inside `role="menu"` (screen readers expect only items);
  a combobox / listbox pattern would be right. ↑ from the first row wraps to "Remove this sound…", not the box.
- Skeptic N8 (open, intended): with a picker open, letters go to its search, so QWERTY notes no longer play the
  current sound from a focused row or tile.
- The legacy Perform has no picker (its Change goes to Edit); not touched.
- Favorites are a flat list in starring order in the Favorites group / kind (no reordering by drag). A starred
  sound that is not installed (another Mac's My Samples) stays in the list but is not shown.
- Skeptic R2-N3 (open, with N7): the stars are not reachable by keyboard in either picker (tabindex -1, outside
  the ↑ / ↓ order; Ryan asked for mouse / touch). Not trivial: the Edit menu's rows are `role=menuitemradio` and a
  second focus stop per row needs the combobox / listbox rework N7 asks for; a key (e.g. F on a focused row) to
  star it would be the cheap follow-up.
- R2-N4's re-sort on touch waits for a view change (no hover to leave); on a phone that's moot (read-only stars),
  on an iPad Mac-app touch screen a starred sound shows ★ in place until the kind / search changes.

## Unverified

- The Swift app in WKWebView was not built or run here (no `check.sh --stage apple-mac,selftest`): the same JS and
  the same rig_hostkit scanner ran in Chromium against the native core (rig-devhost). WebKit layout of the new rows,
  the sticky search row and IntersectionObserver in WKWebView are expected to work (both are in Safari 26) but
  were not seen.
- iPad numbers are from Chromium at 820 × 1180 (touch emulation), not an iPad.
