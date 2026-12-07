# V6ONLY (D64): skeptic review, round 1 (verbatim)

Reviewed `origin/v2-native...lane-v6only` at a66f7969 (3 commits on 2c1d0c95), MacBook, 2026-12-07. The nits #1–#3
and #5 were applied in ab1789ee; #4 was left (Mac and iPad portrait cover the decision).

---

**Verdict: MERGE.** I found no correctness bugs. The nits below can go in a follow-up.

**What I checked (no correctness bugs):**
- **Layout choice:** `uiV6On()` (`app/js/ui-layout.js`) is the only thing that picks the layout, and it reads only
  `location.search` once. Nothing in the app reads `settings.uiV6` any more. Its store normalisation, device-local
  handling and the `ui-v6-store` unit test are unchanged (store.js:1471, 2726, 2772).
- **`?ui6=0` can't persist:**
  - Nothing in app/ calls history/replaceState with it. The remote's replaceState calls are in remote pages, not the
    app.
  - The native crash reload calls `loadUI()` with a fixed URL (RigHost.swift:283). Electron's `loadURL` has no ui6.
    `mini.html` and `views/mini.js` don't touch the layout.
  - Exports can't carry it because it never enters the store.
- **`__rig.setUiV6`** goes only to `setUiV6Override`, which is in memory, and no UI calls it.
- **No leaks:** the Settings listener is released through `cleanups`, and main.js registers no listener. `syncV6()`
  still runs at mount (settings.js:2445), so the subscriber removal broke nothing.
- **Runs:** `v6-only` passed 14/14. `settings` first gave 161/162; "[v6] TOUCH3 … Use its curve" timed out waiting
  for the toast button to be visible. It passed 162/162 on a rerun, so I count it as a flake, but it is worth
  watching.

**Findings:**
1. **Low, `test/phase2/v6-only/run.mjs` ~196–203 (static scan):** it misses some places that could produce `ui6=0`:
   - root `main.js`, `preload.js` and `server.js`
   - native Swift files whose names don't contain "remote", such as `RigHost.swift` `loadUI`, which is where a shell
     URL would get a query
   - the object form `URLSearchParams({ ui6: 0 })`

   Fix: scan those files and add a `ui6\s*:\s*['"]?0` pattern.
2. **Low, stale comments that still say the layout follows "while settings.uiV6 is true/on":**
   `app/js/views/v6/perform.js:2`, `app/js/views/v6/settings.js:2`, `app/js/views/v6/edit/edit.js:3`. store.js:1470
   also doesn't say the setting is ignored under D64. Fix: point them at `uiV6On()` and D64.
3. **Low, style:** two added lines in `CONTRACT_CHANGES.md` (the "Tests" bullet) are 122 characters. Every code line
   is 120 or less, and JSDoc and D64 citations are present.
4. **Low, test depth:** the stored absent/false/true cases run at Mac and iPad portrait only, not iPad landscape. The
   "stores nothing" check compares against a snapshot taken after the `?ui6=0` boot. It also asserts the seeded
   `uiV6: true` survives, so it would catch the old write.
5. **Medium, BACKLOG gap list incomplete:** it leaves out the biggest classic-only area, which is the Settings suite
   (item 1 of the list below). `settings/v6.mjs` only checks that the controls exist (by signature) in the v6
   Settings; it doesn't test how they behave. Add it to the gaps.

**Behaviour now tested only on classic screens:**
1. **The Settings suite:** about 120 behaviour tests in `settings/run.mjs` (app and fixture modes), plus `mac.mjs`
   (importer, delete sounds), `plugins.mjs` and `sound2.mjs` (stored Sound settings sent to the bridge engine).
   **Not in BACKLOG's gaps.**
2. **ui-core** `run.mjs` (80 tests): the setlist strip, cue/GO and TAPGO, faders, key grid, transpose, PANIC, LOCK,
   REC, plus `scenes.mjs` and `slots.mjs`. Listed. Not listed: the FR-1 Start card at 1280×800, the Chart toggle size
   on Perform and the first-run autoplay overlay.
3. **edit-v2 integration** (changed dots, Enter, widths). Listed.
4. **migration-1x** Import / latest backup through the UI. Listed.
5. **native-shell** Settings Library / Import / About wording. Listed.
6. **The themes suite.** Listed.
7. **chart** lazy load and `?chart=` at boot. Listed.
8. **patch packs** Rescan and adding a bank song. Listed.

Not a test, but `test/phase2/settings/shots.mjs` (review screenshots) now captures the v6 Settings because it loads
`/` without the helper.

---

**Note on #3 (MacBook, after the review):** measured in characters, the CONTRACT_CHANGES lines are 120 or less. The
122 came from counting bytes: `×` and `→` take two or three bytes each.
