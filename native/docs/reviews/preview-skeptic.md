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

## Round 2 (417fe3d6, reviewed with `git diff 45066597 417fe3d6`)

### Verdict: FIX FIRST (docs only; the code can merge as it is)

The P1, P3, P4 and P5 fixes are right, and their tests catch the mutations (table below). P2 is right on the web
engine. On the Mac it does nothing, and PREVIEW-LANE.md and MAC_CHECK item 37 promise more than the code can do
(P8). Ryan's Mac check would then report a false failure. Fix those lines; no code change is needed to merge. P9 to
P12 are nits.

### What I checked

- **P1, `applySong` fallbacks.** Both now run `if (overlayLive) reprepare(appliedId, true)`.
  - The prepare-throws branch sits inside `my === seq`, so only the latest request restores.
  - Unit tests 15 and 16 fail when either line is removed.
  - Gap: the commit-refused branch restores only when `appliedId !== id` (P11).
- **P1, retry and owed flag.**
  - **No loop.** `restoreFailed` retries once, from inside the failed `reprepare`'s `my === seq` branch. A second
    failure only sets `restoreOwed`.
  - **Bounded re-prepares.** The owed re-prepare runs only from `applyDiff`, clears the flag before it starts, and is
    set again only if it fails. So there is at most one forced re-prepare per failure, not one per edit. Test 18
    asserts "no loop".
  - **Not during a song switch.** Every `applyDiff` caller except `removeScene` (an existing case) requires
    `targetId === appliedId`. A successful `applySong` clears both flags.
  - **Not during another preview.** The owed branch requires `!preview`, so it stays quiet while a preview is on or
    loading. A preview that fails after that still restores, through `previewFailed` → `overlayLive`.
  - **Stuck flag.** The flags clear on any commit without an overlay. A flag left `true` while `overlayLive` is
    false does nothing.
  - The one wait (P9): an owed restore waits for a store edit.
- **P2, reads of engine internals.** `sampleGaps` reads `engine.cache.failed` and `engine.registry.samplers`, as
  `songReady` already does (`controller.js:2502-2523`): same guards, same try/catch, `secondary` excluded. The
  controller is the module allowed to talk to the engine, and both engines expose these facades. Acceptable.
- **P2, the native shim's marks.** They are not "whole-sampler failed" as claimed; see P8.
- **P3, `syncPreview`.**
  - `ctx.listen(pc, 'preview', …)` is registered once per `mountInstrument`, not per `openMenu`. `ctx.listen` is
    released when the panel unmounts, so there is no leak.
  - After a close, `chooser` is `null`, so the call is a no-op.
  - The full remote's controller has no `previewInstrument`, so no listener is added there.
  - `pvCalling` stops the controller's own synchronous `emit('preview')` inside `o.preview()` from resetting the
    marks.
- **P4.** Removing the stale-promise guard now fails the new Playwright P4 test, and P2 and P3 fall over after it.
- **P5.** Registering `outside` unconditionally fails the remote-fallback test ("a click outside leaves the remote's
  chooser open").
- **New breakage.** I found none in the code paths:
  - `overlayLive` is now set before `catchUp`, which is right, since `catchUp`'s `applyDiff` reads it.
  - `markOf` and `statusText` handle the new `broken` and `partial` states.
  - `pvOn` stays on for `broken`, so Cancel still ends that preview.

### Findings

#### P8: minor (docs wrong on the target machine). The native "could not load" never fires

- **Where.**
  - `bridge-engine.js:543-553` handles the core's `load {phase:'samples'}` event with `_markSamples(id, !!ok, false)`.
    The event carries ids and a loaded flag only, never "failed" (`cache_service.cpp:598-612`; the shape is pinned in
    `tests/samples_service.cpp:650`).
  - That flag is `loadedOf(id)` = `statusOf().first`, and `statusOf` counts a *failed* sample as settled
    (`cache_service.cpp:542-553`). So a sampler whose files all failed is reported `loaded: true`, and `_markSamples`
    then deletes any earlier failed mark (`else if (ok) this._failed.delete(url)`).
  - The core sends this event *before* the prepare reply (`bridge.cpp` `opPrepare`). After it, `prepare`'s
    `_refreshSampleStatus(…filter(not loaded))` asks nothing.
  - Result: at the commit, `cache.failed` never holds the previewed sampler, and `sampleGaps` returns `{}`.
  - The `get sampleStatus` path is not "whole-sampler" either. Its `failed[i]` is `statusOf().second`, which is true
    when *any* sample failed. So a mark left over from a preload or rescan round would read as `missing: 'all'`
    ("makes no sound here") for a partly broken piano. That case is moot, though, because the prepare's event clears
    it first.
- **Effect.**
  - PREVIEW-LANE.md "Samples that do not load" says the Mac can say **could not load** for a sampler that failed as a
    whole, with the mark coming "from `load {phase:'samples'}`". The code never does that.
  - MAC_CHECK 37's new line asks Ryan to note which message he sees. He will see **playing now** for a fully broken
    instrument, and that reads as a bug.
- **Repro.** Code reading only, not run on the Mac. Preview a My Samples sampler whose files are all unreadable. The
  core sends `{"loaded":{"<id>":true}}`, the reply follows, the commit runs, and `sampleGaps` finds no failed mark.
- **Fix.**
  - **Now:** correct the lane doc and MAC_CHECK 37. On the Mac, a broken sampler reads **playing now**, and only the
    web engine says **could not load** or **partly loaded**.
  - **Later (not the frozen JS engine):** either add `failed` to the core's `samples` event and keep it in the shim,
    or have the shim ask one unfiltered `get sampleStatus` for the prepare's samplers. Then map a native `failed` to
    `missing: 'some'`, not `'all'`, because it means "any sample failed".

#### P9: nit. An owed restore waits for a store edit

- If the retry fails too, the unsaved sound stays until the next store diff, a song switch or a new preview. A
  player who only plays, with no edits, keeps hearing it.
- Two failed prepares in a row are rare. Acceptable as documented; a one-shot timer would close the gap.

#### P10: nit. Three new code paths have no test

| Mutation | Result |
|---|---|
| Commit-refused branch's `else if (!preview && overlayLive) return restoreFailed(id)` removed | 19/19 pass |
| `if (!overlayLive) restoreRetried = restoreOwed = false` removed | 19/19 pass |
| `overlayLive` moved back after `catchUp` | 19/19 pass |
| Chooser `pvPending` guard removed | 13/13 pass (redundant in practice: `previewing()` matches while loading) |

Effects:
- Without the reset, `restoreRetried` stays set after a retry that succeeds, so the *next* failed take-back of that
  song skips its retry.
- Suggest one unit test with the fake `commit` returning `false` for a take-back.

#### P11: nit. A reload of the same song that the engine refuses twice keeps the overlay

- **Where.** `controller.js:1026`: the commit-refused fallback restores only `if (appliedId && appliedId !== id …)`.
- **Repro.** `applySong` of the current song (with `appliedId === id`) while a preview's overlay is committed, then
  the commit is refused twice. The preview was already dropped, so `overlayLive` stays true and nothing is owed.
- **Fix.** `if (overlayLive) reprepare(appliedId, true)` whenever `appliedId` exists, or set `restoreOwed`.

#### P12: nit. "Use while loading" whose preview plan fails, with no earlier overlay

- **Sequence.**
  1. The store write's non-forced `reprepare` is skipped (`repreparing === id`).
  2. The preview plan (`pv`, now `'kept'`) fails.
  3. `overlayLive` is false, so nothing re-prepares.
- **Result.** The engine keeps the old instrument while the store holds the new one.
- **Same as today.** This matches today's two quick picks where the first fails (`reprepare`'s skip, not new), and
  the second prepare of the same broken instrument would most likely fail too.
- **Fix, if wanted.** After a failed `reprepare`, `catchUp` when the store moved on.

### Checks run (round 2)

Ports 8437 and 8438 were free, no build or test process was running, and memory was 76% free. Suites ran one at a
time.

- **Unit tests.**
  - `node --test test/phase1/shell/preview.test.mjs`: 19/19.
  - `node test/phase1/shell/run.mjs --only unit`: all passed.
- **Browser tests.**
  - `UI6E_ONLY=PREVIEW node test/phase2/ui-v6-edit/run.mjs`: 13/13.
  - The full `node test/phase2/ui-v6-edit/run.mjs`: 61/61.
- **Mutations that the tests catch.** Each was restored with `git checkout -- <file>`.

  | Mutation | Fails |
  |---|---|
  | `applySong` throw fallback without a re-prepare | unit 15 |
  | `applySong` refused fallback without a re-prepare | unit 16 |
  | No retry | unit 17 and 18 |
  | Owed never honoured | unit 18 |
  | `restoreFailed` not called from the catch | unit 17 and 18 |
  | `sampleGaps` returns `{}` | unit 19 |
  | `all` mapped to `some` | unit 19 |
  | Chooser stale-promise guard removed (P4) | Playwright P4, then P2 and P3 |
  | `outside` registered unconditionally (P5) | Playwright remote fallback |
  | P3 listener removed | Playwright P3 |

- The worktree is as I found it, except for this appended section. `node_modules` was already untracked.

### Not verified (round 2)

- The native P8 behaviour was read from the code (`bridge.cpp`, `cache_service.cpp`, `bridge-engine.js`), not run on
  a Mac or the devhost.
- Everything listed in round 1's "What I did not verify" still stands.
