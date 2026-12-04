# Skeptic review: lane PREVIEW (lane-preview 45066597 on v2-native d6ffb33e)

Reviewed with `git diff d6ffb33e 45066597` against CLAUDE.md, `views/edit/CONTRACT.md`, the controller, the JS
engine (`app/js/engine/audio.js`, `sampler.js`), the native bridge shim (`engine-bridge/bridge-engine.js`) and the
core's `opPrepare` (`native/core/src/bridge/bridge.cpp`). I did not trust the lane report; every claim below was
checked in code or by a test I ran.

## Verdict: FIX FIRST

The design is sound. The store is never written, and I found no path where a backup, the remote mirror, the Revert
baseline, changed dots, scenes or Learn records the preview. The seq guards in `reprepare` make the clicks-while-loading
and Cancel-while-loading paths right, and the module rules hold (views → `controller.*`; the engine is untouched).

One requirement fails, though: "Cancel restores exactly, in every path" (P1). After a preview has committed, a failed
song switch or a failed Cancel re-prepare leaves the previewed sound playing for good. Nothing on screen shows it, and
nothing heals it. The fix is small. P2 to P4 are minor, and P4 is a guard that matters a lot but has no test.

## Findings

### P1: major. A committed preview can outlive the preview (failed song switch, failed Cancel re-prepare)

- **Where.**
  - `app/js/controller.js:949`: `applySong` drops the preview (`preview = null`) before it prepares.
  - `app/js/controller.js:957-964` and `975-982`: the prepare-throws and commit-refused-twice fallbacks only re-select
    `appliedId` in the store. They never re-prepare it.
  - `app/js/controller.js:872-889`: `reprepare` failures call `previewFailed(pv, id)`. For a Cancel plan `pv` is
    `null`, so it returns at once (`:731`). `overlayLive` stays `true` with `preview === null`, and nothing ever reads
    that combination.
- **Repro.** Unit, fake engine `{manual:true}`: my probe file, since deleted, at
  `/private/tmp/claude-501/s/382803371892/scratchpad/zz-probe-preview.test.mjs`. To run it, copy it into
  `test/phase1/shell/`.
  - **A.** Run `previewInstrument(0,'synth:warm-pad')`, resolve it (ok), then `selectSong(ids[1])`, and make that
    prepare reject. The store falls back to song 1 with `salamander-piano` in slot 0, but the last committed
    engine slot 0 is still `warm-pad`. `previewing()` is `null`, and `endPreview()` returns `false`.
  - **D.** Commit a preview, then `endPreview()`, and make the Cancel prepare reject. The engine keeps `warm-pad`, with
    no further prepare.
  - **In the app.** The chooser is open on a committed preview, and you click another song in the library. The outside
    click cancels, but `selectSong` then supersedes that Cancel prepare (seq). If the new song fails to load (on the
    Mac: a bridge error or a 120 s prepare timeout), the old song comes back with the unsaved sound in that place. The
    Edit panel shows the stored instrument. A later level edit is diffed as if the stored instrument played
    (`applyDiff` without overlay), so its own-param writes go to the wrong instrument's channel.
- **Fix.** Restore whenever the overlay is live and no preview is wanted:
  - In `applySong`'s two fallbacks, after `store.selectSongId(appliedId, …)`, add
    `if (overlayLive) reprepare(appliedId, true)`.
  - In `reprepare`'s two failure branches, when `!pv && overlayLive`, retry once (a flag, to avoid a loop), or
    remember a "restore owed" that the next `applyDiff` treats as structural (`reprepare(next.id, true)`).
  - Add probes A and D as unit tests.

### P2: minor. "could not load" almost never fires; a broken sampled sound reads "Playing X: try it"

- **Where.**
  - Neither engine rejects `prepare` when samples fail:
    - JS: `sampler.js` `_load` returns `null` on a failed fetch or decode, a failed `registry.create` leaves the slot
      `null`, and `audio.js:639` only warns.
    - Native: `bridge.cpp` `opPrepare` (`:153-196`) sends the reply once `whenSettled(keys)` fires, decoded *or failed*,
      and `bridge-engine.js:803` resolves with the token.
  - So `previewInstrument` settles `{ok:true}`, and the chooser (`chooser.js:319`) only says "could not be loaded" for
    a bridge error, a timeout or a refused commit.
  - The unit test "a load that fails" simulates a rejected prepare, which neither real engine does for missing
    samples.
- **Repro.** Code reading only. Preview a My Samples instrument whose files are missing or unreadable. On the web
  engine the console warns "Sample missing or undecodable", the tile says **playing now**, and the place is silent or
  partial.
- **Fix.** Either check the samplers' loaded flags after the commit and report `failed` or `partial`:
  - the shim's `_loaded` and `load {phase:'samples'}` on native;
  - `cache.failed` or `songReady`-style status on the web.

  Or correct PREVIEW-LANE.md and MAC_CHECK item 37 so they do not promise the message. The **loading** signal itself
  is real on both engines (see "Native contract").

### P3: minor. The chooser never hears the controller end a preview; the labels go stale

- **Where.**
  - `controller.js:724/783`: `emit('preview', …)` has no listener anywhere in `app/` (grep).
  - The chooser learns about the preview only from the click's promise (`chooser.js:357-385`).
- **Repro.**
  1. Preview a sound until it says **playing now**.
  2. From the paired iPad, turn Perform lock on. On the Mac, `main.js:863-870` disables Edit but does not leave it,
     so the chooser stays open.
  3. `controller.js` `onSetting('performLock')` ends the preview, and the stored sound plays again.
  4. The chooser still says "Playing X: try it", and its own tile says "was playing".

  The same happens with any `applySong` of the current song while the chooser stays open. Cancel and Use still end
  correctly (`endPreview` returns false, and Use writes as today), so only the labels are wrong.
- **Fix.** In `instrument.js`, listen to the controller's `preview` event (`ctx.listen`). When `previewing()` no
  longer matches the chooser's `pvValue` for this place, clear `pvValue`, `pvState` and `pvOn` and repaint. Or close
  the chooser when the lock turns on.

### P4: minor (test gap on a critical guard). The chooser's stale-promise guard has no test

- **Where.** `chooser.js:364` and `:380`, `if (my !== pvSeq || !open) return;`.
- **What breaks without it.**
  1. Click A, then B before A loads. A's promise settles `'superseded'` in a microtask after B's click.
  2. Unguarded, that clears `pvOn` and `pvValue`.
  3. Cancel then skips `o.endPreview(false)`, so **B keeps playing after the chooser closes**, with the store
     untouched.
- **Check.** I replaced both lines with `if (!open) return;`. `UI6E_ONLY=PREVIEW` still passed 10/10, and the unit
  suite never loads the chooser. Restored with `git checkout`.
- **Fix.** Add a Playwright case: hold the samples with `page.route`, click A, click B, press Cancel, then assert
  `controller.previewing() === null` and that the engine's `getState().patch.slots[i]` deep-equals the value from
  before.

### P5: nit. Outside-click Cancel also changes the no-preview chooser (the full remote)

- **Where.** `chooser.js:612` registers `outside` whether or not `o.preview` is set.
- **Effect.** On the iPad full remote, a tap on its top bar now closes the chooser. The lane says that without
  `o.preview` "it is today's chooser". Probably wanted, but say so in CONTRACT_CHANGES, or gate it on `o.preview`.

### P6: nit. Side effects of each preview prepare

- `reprepare` sets `status.loading` for every click. The remote's song meta shows "loading…"
  (`remote/full/shell.js:463/472`), and `songReady(current)` flips to false while a preview loads.
- A Cancel of a preview that never committed still runs a full forced prepare. On the JS engine every slot is reused,
  so it is cheap; on native it is not measured.
- A Use of a committed preview runs one more prepare (the store write is structural). That is harmless, but it is not
  "nothing more is sent".

### P7: nit. The overlay index is wrong for one diff after a slot re-order

- **Where.** `controller.js:1074-1079` moves `preview.i` to the new index before `applyDiff` runs.
  `a = withPreview(before || live(prev))` (`:817`) then puts the overlay at the *new* index of the *old*-layout
  song. A reprepare in flight across a move does the same in `playing` (`:896`).
- **Effect.** It matters only when the re-order is not structural, for example two places with the same instrument
  swapped. The view then closes the chooser (`instrument.js` `update()` with a new index), and that re-prepare heals
  it. Low impact.
- **Fix.** Keep the pre-move index for `a` (snapshot `preview.i` in `liveBefore` / `slotOrder`), or force a reprepare
  in `onSlotMap` when `overlayLive`.

## Paths checked and found correct

- **Several clicks, a click while loading, Cancel while loading, a late load after Cancel.** `reprepare`'s
  `my !== seq` drops the stale plan. The JS engine discards a non-latest plan (`token !== _latestToken`), and native
  sends superseded replies at once, with a commit refused by the shim's `superseded` flag. Covered by unit tests, and
  probe F (a level edit during the Cancel prepare) ends with the right gain via `catchUp`.
- **Use while loading (probe E).** The store write's non-forced `reprepare` is skipped (`repreparing === id`). The
  preview plan commits, then `catchUp` sees the instrument change and re-prepares. The final engine slot deep-equals
  the store. That is three prepares, all correct.
- **A load failure (prepare rejects) after an earlier committed preview.** `previewFailed` with `overlayLive`
  re-prepares the store's song.
- **Store edits during the preview.**
  - Level and sends: they go to the engine through the overlay (gain is inherited).
  - The stored instrument's own params: not sent to the previewed sound. Kept for Cancel, replaced by fresh params on
    Use, as today.
  - A remote instrument change on the same place: the chooser closes (`instrument.js:1217`), and `endPreview`
    re-prepares the store's song.
- **Persistence.** Nothing writes the store. `selected` (the Revert baseline) only changes in `applySong`. Scenes use
  `live()`. The remote sees only the store, plus the `status.loading` flicker (P6). Nothing reads `engine.getState`
  outside the tests.
- **Close paths.**
  - Leaving Edit, a song switch, a slot index change, `destroy()`, Esc, the backdrop, Remove and Use all go through
    `chooser.close`.
  - A reload recreates the controller, and `start()` → `selectSong` prepares the store's song (no adoption path).
  - The Lock tap: `edit/bottom.js` `toggleLock` does `setView('perform')` (leave → close → Cancel) and then the lock
    write (`endPreview`, a no-op by then).
  - PANIC (in `.ev2-bottom`) runs `allNotesOff` and leaves the preview and the chooser alone, as intended.
- **Held notes and pedal.**
  - The preview uses today's gapless commit. The JS engine retires the old channel with its sounding and pedalled
    voices and `_unpedal`s them on disposal. The browser test checks for no sounding, pedalled or instrument voices
    after a preview and a Cancel with keys and the pedal held.
  - Not a new class of risk compared with today's instrument change, but it happens much more often now.
- **Module rules.** No `app/js/engine` change. `chooser.js` gets callbacks, and `instrument.js` calls
  `ctx.controller.previewInstrument` / `endPreview` (views → `controller.*`). The controller alone touches store and
  engine. The classic `slot.js` menu is unchanged.

## Native contract (the loading signal)

- **Verified in code, not run.**
  - `bridge-engine.js:803-815`: `prepare` awaits the core's `prepare` reply.
  - `bridge.cpp` `opPrepare` (`:153-196`) defers that reply until `CacheServiceImpl::whenSettled(keys)` and
    `SongGraph::whenBuilt(token)`, that is, until samples are decoded and synth or organ units are built. A newer
    prepare flushes the older waiting replies at once.

  So `previewInstrument` settling `ok` after the commit means "can play" on native too, and "loading…" spans the
  decode.
- **Assumed.**
  - (a) A native commit that swaps one slot retires the old channel with its held and pedalled voices, as the JS
    engine does (today's instrument change relies on this too).
  - (b) Superseded plans are freed on native, so their decodes may still land in the cache.
  - (c) The cache's re-warm brings evicted pinned setlist samples back after you click through several big pianos.
    The prepare's hard cap lets other songs' pins give way. On the JS engine `_rewarmPins` runs when retiring
    channels clear; native calls `rewarmPins()` on commit.

  None of these was run on the Mac. MAC_CHECK item 37 should add: after previewing two or three big pianos and Cancel,
  the setlist's next song still switches without a load.

## Checks I ran

- **Unit tests.**
  - `node --test test/phase1/shell/preview.test.mjs`: 14/14.
  - `node test/phase1/shell/run.mjs --only unit`: all passed.
- **Browser tests.** Ports 8437/8438 were free, no build was running, and memory was 76% free.
  - `UI6E_ONLY=PREVIEW node test/phase2/ui-v6-edit/run.mjs`: 10/10.
  - The full `node test/phase2/ui-v6-edit/run.mjs`: 58/58.
- **Mutations.** Each was restored with `git checkout -- <file>`.

  | Mutation | Result |
  |---|---|
  | `applyDiff` `b = live(next)` (no overlay) | unit "edits meanwhile" fails |
  | Slot move not followed (`preview.i = j` removed) | unit "slot move" fails |
  | `endPreview`'s `sameDeep` shortcut removed | unit "Use" fails |
  | Lock does not end the preview | unit "Perform lock" fails |
  | Chooser `OUTSIDE_KEEPS` exemption removed | Playwright "…PANIC under it does not" fails |
  | Chooser stale-promise guard removed | all pass: **P4** |
  | `settlePreview` guard `pv === preview` loosened | all pass (harmless: the waiters are already empty) |

- **Probes.** A, D, E and F (described above) were run in a temporary unit file. A and D fail, which is P1; E and F
  pass. The file was then moved out of the tree.
- The worktree is as I found it. Only this file is new; `node_modules` was already untracked.

## What I did not verify

- Anything on the Mac or the native core at run time: loading time, clicks or pops at the commit, held and pedalled
  notes on native, memory and re-warm after several large My Samples previews.
- The iPad full remote in a browser, beyond reading `remote/full/views.js`. I did not run the remote-full suite or
  the ui-v6 suite.
- Electron suites, and WebKit.
- Whether `goTo` / program change of the *current* song reaches `applySong`, one of P3's triggers. Not traced.
