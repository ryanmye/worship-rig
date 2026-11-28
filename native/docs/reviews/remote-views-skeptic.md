# Skeptic review: full remote steps 6–7 (views and layouts)

Reviewer: remote-views-skeptic, 2026-11-29. Range 907f6a3..6ab8baf on origin/v2-native (lane-remote-views).
Worktree `/home/claude/wt-review-views`; probes, logs and screenshots in `/home/claude/scratch/views-review/`
(probe scripts there are scratch and are not committed).

## Verdict: MERGE-AFTER-FIXES

The code can merge as it is, because the full remote is off by default and nothing on the Mac changed. Before the views
are switched on for Ryan, fix B1 and B2, and preferably S1–S5. Mounting the real v6 views over the mirror holds up
well:
- No view reaches the engine, Web Audio, MIDI, files or `window.rig`.
- The spy pass and the friendly and Mac-only selector lists are tested.
- Destroying and remounting the views 30 times leaves no live subscription on the store, the controller, the engine,
  `window` or `document`, and the DOM counters stay flat.
- PANIC is in the viewport and on top in every module, at every size I tried.

The bugs are in the remote's own glue: what a reconnect does, the keyboard map, the Lock overlay and the layout's
module bookkeeping.

## Mac unchanged, gates

- `git diff --name-only 907f6a3 6ab8baf` lists only `app/remote/full/*`, `test/phase2/remote-full/*`,
  `test/unit/remote/*`, `test/run-all.mjs`, `CONTRACT_CHANGES.md` and `native/docs/lanes/REMOTE-FULL.md`. No view, no
  `app/js/**`, no C++, no Swift. CONFIRMED.
- `affected-gates.sh --repo /home/claude/wt-review-views 907f6a3`: all PASS.
  - dev-remote-tools PASS.
  - remote 30/30 and unit PASS.
  - Fixtures clean.
- `node tools/cloud/gates.mjs remote-full,ui-v6,ui-v6-edit,edit-v2` on tree 6ab8baf+clean: all PASS.
  - remote-full 25/25.
  - ui-v6 98/98. U7c did not flake this run.
  - ui-v6-edit 50/50.
  - edit-v2 118/118.
- `node test/phase2/remote/run.mjs`: 30/30.
- `node --test test/unit/remote/*.test.mjs`: 134/134.
- Logs:
  - `/home/claude/scratch/views-review/{affected.out,gates4.out,phase2-remote.out,unit-remote.out}`
  - `mine/*.log`
- The gate map has a gap. `affected-gates.sh` maps `app/remote/*` to `remote` only, and has no rule for
  `test/phase2/remote-full/*`. So a views-only change never runs `remote-full`, which is the one suite that covers it
  (N7).

## Findings

### Blockers

**B1. A reconnect demotes the page: Edit and Song bank are thrown back to Play, and every dialog that closes under Lock
closes.** CONFIRMED.
- Code:
  - `main.js:178-181`: every `visibilitychange` to visible calls `transport.reconnect()`, which always drops the live
    socket.
  - Between the drop and the welcome, `tier()` is null, and `syncTier` runs `views.onTier()` (`views.js:404-406`) and
    `layout.onTier()` (`layout.js:338-340`). Both treat null as "not trusted": the first runs `setView('perform')` and
    the second runs `select('play')`.
  - `remote-store.js:160`: with a null tier, the views see the Mac's real `performLock`. If the Mac is locked, a
    trusted device's views flip to locked for the length of the reconnect, and every view that closes things under
    Lock closes them. For example, `v6/chart/chart.js` closes the chart editor (chart-view V4).
- Scenario:
  - Ryan is in Edit on his iPhone. He switches to Messages and back, or the phone locks and unlocks, and he lands on
    Play.
  - The same happens to the Song bank.
  - With the Mac locked (D49: trusted works through Lock), a chart he was typing in the import dialog is closed and
    the text is lost.
- Commands:
  - `node /home/claude/scratch/views-review/review.mjs reconnect` →
    `reconnect.edit {"before":["edit","edit"],"after":["play","perform"]}`, the same for `bank`, and the same through a
    real `visibilitychange`.
  - `node /home/claude/scratch/views-review/confirm-lockclose.mjs` → dialog count 1 before the reconnect, 0 after.
- Fix:
  - Make `onTier` act only on a real `control` tier. Null, meaning offline or reconnecting, keeps the module and the
    view.
  - In `view()`, keep the last known tier's overlay while the tier is null. Optionally, don't drop a healthy socket on
    every `visibilitychange`: ping first and reconnect only if it is silent. That is page-core code, but it is what
    makes B1 frequent.

**B2. On a laptop, plain ← / → change the Mac's song from a focused slider or button, in Edit too.** CONFIRMED.
- Code: `layout.js:286-288` binds unmodified ← / → to `nextSong` / `prevSong` whenever `typing(e)` is false. `typing()`
  treats range inputs and buttons as not typing, and there is no view check.
  - Native ranges (Edit › Sound: Brightness, Warmth, Ring-out, …) don't `preventDefault`. The shortcut takes the key,
    and its own `preventDefault` stops the slider from moving.
  - The Mac does this differently: it uses ⌘← / ⌘→ only, never on a text field or a button (`controller.js:1929`).
- Scenario: at FOH, Ryan clicks Brightness on the laptop and presses → to nudge it. The live song changes on the Mac
  mid-set.
- Command: `review.mjs keys` → `keys.rangeArrow {"testid":"Brightness", "songChanged":true}` and
  `keys.buttonArrow {"songChanged":true,"view":"edit"}`.
- Fix: use the Mac's rule:
  - ⌘ / Ctrl + ← / → for songs.
  - Never when the target is a range, a `role=slider`, a button or a select.
  - Only while `settings.view === 'perform'`.

  Keep plain `[` / `]` for snapshots under the same target rule.

### Should fix (before Ryan's first service with it)

**S1. Esc never panics on the remote.** CONFIRMED.
- Code: `layout.js:252` treats any `[role="alertdialog"]` as an open modal, hidden or not. The mounted Edit always
  contains hidden `ev2-list-confirm` and `v6e-confirm` alert dialogs, so `escMayPanic` is always false. The Mac's
  `escModalOpen` (`main.js:789-793`) checks `!el.closest('[hidden]') && el.getClientRects().length`.
- Command: `node /home/claude/scratch/views-review/esc.mjs` → 0 panics on Play, Setlist, Settings and Device.
- §4.13 and D24.7 promise Esc. ⌘. and the header button do work. The e2e suite never presses Esc.
- Fix: reuse the Mac's visibility test, and add an e2e case for "Esc on Perform panics; Esc in a dialog closes it".

**S2. A refused write leaves the control showing a value the Mac doesn't have, and Control's Lock look still opens
editors.** CONFIRMED.
- Rollback: `remote-store.js:303` returns `refuse('not-trusted')` without notifying, so a view that moved itself keeps
  the moved value.
  - Command: `ctlfader.mjs`. On a Control phone, a strip fader nudged with the keyboard reads 697 after the refusal
    toast, while the store holds 0.8, which displays as 737.
  - The same path runs for any refused or offline set.
- Reachable on Control (`review.mjs control`):
  - **+ Save** opens the Save snapshot dialog (`shots/control-p390-snapsave.png`).
  - **Space** opens its picker.
  - Key, transpose ±, the instrument pills and the strip faders look enabled. They do nothing, or refuse only at the
    end.
  - The song menu is correctly all disabled.
  - The setlist row tap is refused with a toast.
- Fix:
  - On any local refusal, call `notifyAll([canonical])` so the views re-render from the mirror.
  - On a Control device, add `MAC_ONLY_HIDDEN`-style CSS, or `inert`, over the snapshot Save / Update / Arrange,
    Space, key, transpose and the strip faders and pills.
  - PLAUSIBLE: the same rollback gap applies to a trusted device going offline mid-drag.

**S3. The Song bank stays open over Play after you leave it.** CONFIRMED.
- Code: `layout.js:182` switches the view but never closes the bank. On a phone, Play then shows the Song bank where
  the strips should be until ✕ is tapped (`shots/bank-then-play-390.png`). On a laptop, it covers the stage.
- Each later visit calls `perform.openBank` on an open bank and keeps +5 JS listeners and +10 nodes. This is linear,
  measured over 20 visits (`leak3.mjs`). Every other module, 100 song switches, render storms and 30 remounts are flat
  or return to baseline (`leak2.mjs`).
- Fix: leaving `bank` closes it (`perform.closeBank?.()`, or the bank's ✕). Only call `openBank` when it isn't open.

**S4. The banner strip covers the top of every remote panel.** CONFIRMED (screenshots).
- Code: `.rf-panels` is `position:absolute; inset:0` inside `.rf-body` (`remote.css:130`), so the banner (z 25) lies
  over the panel (z 20).
- When the Mac's sound stalls:
  - Notes loses its "Notes · <song>" heading, which is the only sign of which song the text goes to.
  - Device loses the song name.

  See `shots/p390-notes.png` and `shots/p390-device.png`. The fake Mac's watchdog reports a stall, which is why many
  shots carry the banner.
- Fix: put the panels below the banner, either as a flex child or with `top:` set to the banner's height.

**S5. An old page keeps running against an updated Mac.** CONFIRMED.
- Code:
  - The welcome carries no build id (`remote_server.cpp:1879`).
  - The page never compares its `BUILD` with the Mac's.
  - `v6/chart/chart.js:216` caches the first `import()` promise, even when it rejected.
- Scenario: Ryan updates the Mac app while his phone stays on the page. The page shows the pairing card, and he pairs
  again. It is now the old build talking to the new Mac:
  - Lazy pieces 404 under `/v/<old>/`.
  - Add a chart does nothing.
  - Two "Failed to fetch dynamically imported module" errors appear.
  - Any bus-v2 change between the builds is unguarded.
- Command: `node /home/claude/scratch/views-review/build.mjs`:
  - `pageBuild "e2e1"` after the server came back as `e2e2`.
  - `reloadedItself false`.
  - `importDialog 0`, then 0 again.
  - A 404 on `/v/e2e1/js/views/v6/chart/edit.js`.
- Fix: put `build` in the welcome (C++ has it). The page reloads once, under the boot flag, when it differs.
- A missing module at load is handled correctly: one reload, then the "did not load completely" toast, with Device and
  PANIC working. A missing stylesheet mounts the views silently, unstyled (N6).

**S6. A phone in landscape gets the tablet layout, which is unusable.** CONFIRMED (screenshots).
- Code: `layoutFor` uses the width only (`layout.js:72`). An iPhone at 844×390 or 932×430 gets the rail and the v6 iPad
  layout, 390 px tall:
  - the strips shrink to their name rows;
  - the keyboard covers the stage;
  - the rail is cut off.

  See `shots/land844-play.png` and `shots/land932-edit.png`.
- Fix: use phone when `min(innerWidth, innerHeight) < 500`, or `(pointer:coarse) and (max-height: 500px)`.
- A phone on a music stand in landscape is a likely way for Ryan to use it.

**S7. A CSV song list on the remote reports more songs than the Mac keeps.** CONFIRMED.
- Code: `views/chart/import.js:182` runs one `addSong` per row. Past the heavy-helper budget the Mac refuses them, the
  mirror resyncs, and the import's toast still says it added them all.
- Command: `review.mjs csv` → 20 rows: the page said 20, the mirror showed 39 at once, the Mac added 4, and the mirror
  after the resync showed 23.
- Fix: a batch helper (`addSongs([{name, notes}])`, one heavy op, ids minted here, `ids:[…]`). Until then, hide CSV on
  the remote, or serialise it with a wait on `rate-limited` and an honest count.

**S8. A reload or a second tab within 5 s takes about 4.5 s, and the server's token is the cause.** CONFIRMED.
- Measured with `review.mjs load` on loopback, 3 runs each:

  | case | views mounted after | snapshot |
  |---|---|---|
  | cold, token available | 550–607 ms | — |
  | reload | 4 662–4 842 ms | arrives 4.3–4.5 s after the socket |
  | reload after 6 s idle | 455–469 ms | — |

- `tabs`: tab 2 took 4 972 ms, the reload 4 984 ms.
- Cause: `remote_server.cpp:1816-1818` charges the device's snap token (`snapPerSec 0.2, snapBurst 1`, `remote_v2.h:36`)
  for every full base, including a cache hit from `feed_.snapshot()`, which costs the Mac page nothing.
- Fix, preferred: charge the token only when the page has to build a snapshot (`need`), or use `snapBurst 2`.
- Fix, client side, extra: keep `{seq, lib, inst, ctl}` in sessionStorage on `pagehide` and hello with `have`. It must
  stay within the ring, and the rule `needsBase` sets still wins.

### Nits

- **N1. Notes typed across a song change are split between the songs.** CONFIRMED.
  - Command: `review.mjs notes`. Song A got "A:hel" and song B got "B:lo world", because `panels.js:178` swaps the box
    to the new song mid-word.
  - The behaviour is song-bound as designed, but surprising. While the box is focused, keep it on its song and show
    "Now playing: <song> — tap to switch".
- **N2. "Not saved … Showing the Mac's version" is wrong for about 4 s.** CONFIRMED.
  - Command: `review.mjs offline`. The mirror keeps the unsaved value 4.1 s, until the rate-limited base arrives.
  - Fix: put the Mac's value back at once with a `get` of the path, or reword the toast. S8's fix also shortens this.
- **N3. Some touch targets are under 44 px on the phone.** CONFIRMED (`shots-audit.json`).
  - Tier badge: 93×32.
  - Lock: 40.
  - Edit's More… / Fewer: 40. It also floats over the Ring-out row's value (`shots/p390-edit.png`).
  - Settings selects: 40.
  - Edit's sentence words: 24 px tall, from the v6 view.
  - Everything else, including PANIC (92×46), tabs (78×60) and Previous / Next (76×52), is fine.
- **N4. Phone Play is hard to use.** CONFIRMED (`shots/p390-play*.png`).
  - Each strip's fader is about 700 px tall. Two strips fit across the screen, so a strip's Space / Echo / Change
    controls sit a full screen below.
  - The song name is cut to "Sunday …".
  - Cap the fader height on a phone.
- **N5. The chart editor's lazy `import()` failure is cached for the life of the page** (`v6/chart/chart.js:216`). It
  is a Mac file, so it goes to whoever fixes S5. Reset `editPending` on rejection.
- **N6. A view stylesheet that fails to load is ignored.** `linkViewCss()`'s false result is dropped
  (`views.js:295`), so the views mount unstyled with no message. CONFIRMED (`build.mjs` `missing.css`).
- **N7. The gate map misses this lane.** `affected-gates.sh` and RESUMABLE's map don't run `remote-full` for
  `app/remote/full/*` or `test/phase2/remote-full/*`.
- **N8. PLAUSIBLE: browsers may reserve ⌘L, ⌘E and ⌘. before the page sees them.**
  - ⌘L focuses the address bar in Safari and Chrome. ⌘E is "use selection for find" in Safari. ⌘. is Stop in Safari.
  - I couldn't check this without a Mac browser. The Mac-side check should try each one.
  - PANIC must never depend on ⌘.
- **N9. PLAUSIBLE: on iOS the on-screen keyboard may shift the fixed frame.** `.rf` is `position:fixed; inset:0`,
  and when the Notes keyboard opens it may scroll the header, and PANIC with it, out of the visual viewport. There is no
  WebKit here. Check it on the iPhone.
- **N10. Rapid Next presses are dropped, as designed (S4-1).** CONFIRMED (`next.mjs`). Four taps 120 ms apart moved
  one song; the other three said "loading…", but only in the bottom toast. The play bar's `1 / 19` never shows it. Put
  the hint in `rf-play-at` too.
- **N11. Page weight is fine, but there is no compression.**
  - A cold load is 140 network responses (112 JS, 24 CSS), 2.65 MB, with no duplicate fetch. The warm-up does what it
    says (`dup.mjs`).
  - Under emulated Wi-Fi the views mounted after:

    | latency | throughput | views mounted |
    |---|---|---|
    | 10 ms | 50 Mbit/s | 1.3 s |
    | 25 ms | 20 Mbit/s | 2.4 s |
    | 60 ms | 10 Mbit/s | 4.7 s |

  - Gzip in the static route would roughly halve the bytes.
  - Not checked: real iPhone Wi-Fi.

## Security (client)

- **HTML injection: no sink found.**
  - The remote's own code builds its DOM with `h()` / `textContent` only.
  - The v6 views' `innerHTML` uses are static SVG strings (`v6/lib.js:58`, `v6/left.js:25`,
    `v6/sidebar/sidebar.js:325`).
  - Library values reach CSS only through `style.setProperty` on custom properties (colours from the palette), which
    CSSOM keeps as values.
- **Theme CSS** comes from the bundle's own files, selected by `resolveThemeId`, which is an allowlist through
  `isValidId` → `themeAttrs`. A crafted `settings.theme` falls back to the default. `hiddenCss()` is built from
  constants. No CSS or script injection path under the CSP.
- **Chart import** goes through the chart's own path:
  - files over 1 MB are refused before they are read (`chart/import.js:298`);
  - `store.setChart` enforces `CHART_MAX_CHARS`;
  - a 64 K-char chart is ≤ about 196 KB as UTF-8 JSON, under the trusted 256 KB frame.

  The CSV path is S7.
- **Control: no trusted-only action succeeds.** Every path tried was refused, by the page or by the Mac. What the UI
  shows is S2. The keys on a Control device: ⌘E, 4 and 8 toast "Ask at the Mac…"; ⌘L does nothing.
- **Notes binding:** writes always go to `songs.<id>.notes` for the song the box shows, and the last keys are flushed
  on a switch. No write landed on the wrong song. The split word is N1.

## UX against Ryan's intent

Screenshots: `/home/claude/scratch/views-review/shots/`.
- Sizes: `p390-*` (390×844), `p430-*` (430×932), `laptop-*` (1440×900), `land844-*` and `land932-*` (landscape).
- Each size has every module: play, play-bottom, setlist, chart, edit, drone, click, notes, notes-focus, bank, record,
  settings, device.
- The phones also have edit-more, edit-more-bottom and more-sheet.
- Extras: `bank-then-play-*` and `control-p390-snapsave.png`.

What works:
- "Everything", "edit instruments", "down to EQ curves":
  - Edit on the laptop is the full v6 Edit.
  - On a phone the friendly subset reads well, and More… opens the whole panel, EQ included.
- "Selection menu to jump around": the five tabs plus More… on a phone and the rail on a laptop make sense.
- PANIC is pinned, 92–104×46, never covered, in every module and size.
- "Notes and import charts, even on a laptop": both work. Mind N1 and S4.

Against "first priority is my own use", the gaps Ryan would hit first, in order:
1. B1: thrown out of Edit every time he comes back to the page.
2. S6: landscape.
3. S3: the Song bank stuck over Play.
4. N4: the tall strips on phone Play.
5. B2 / S1: the laptop keys.

## The builder's open questions

1. **Authenticated WS out of the 6 per address, or raise to 8?** Take the authenticated v2 WebSocket out of the
   per-address static cap and count it against the device registry instead.
   - Raising to 8 only moves the edge.
   - Measured today with the warm-up, 3 tabs from one address all mount, with no failed request.
   - Keep the warm-up either way.
2. **Settings as its own card?** Yes. The Mac's Settings view reaches devices, MIDI and folders on nearly every row.
   Its own card is cheaper and safer.
3. **Control read-only Edit?** No, not for switch-on. Control's Lock look already leaves too much live-looking UI
   (S2). A read-only Edit needs a real read-only state in v6 Edit, which is a Mac change. Revisit after S2.
4. **EQ A/B hidden?** Yes. A store-compare fallback would flip the Mac's sound in the room.
5. **Notes panel plus Edit › Song?** Keep both. The panel is the phone's way in. Fix S4 (the heading under the
   banner) and N1.
6. **5 s reload?** The cause is confirmed above (S8): the snap token is charged on a cache hit. Fix it server-side
   (charge only `need`, or burst 2), and optionally add a sessionStorage mirror with `have`.
7. **CSV batch helper?** Yes (S7: 20 rows became 4 on the Mac while the page said 20), or hide CSV on the remote until
   it exists.

## Memory and listeners (detail)

`leak2.mjs` and `leak3.mjs` read CDP `Memory.getDOMCounters` after forced GC.
- 30 view destroy + remount cycles:
  - net 0 live subscriptions on store, controller (`on` and `addEventListener`), engine, `window` and `document`;
  - nodes and listeners flat at 2 895 / 875 over 3 rounds.
- 100 Mac song switches, on Play and in Edit, gain about 50 listeners per 100. The count returns to baseline on
  remount, so the views keep them alive.
- Module switching: no net growth except the Song bank (S3).
- 200 shell renders and 100 tempo patches: 0.
