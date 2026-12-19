# Lane PREVIEW: hear a sound before you pick it

Issue #1, WALKTHROUGH comment 7421779837, item 2 (Ryan, testing 2.0 on his MacBook Pro): in "Change instrument", a
click on a tile should switch the instrument at once so he can play it on his keyboard. Cancel goes back exactly, Use
keeps it, a sound that has to load says so, and Esc or a click outside is Cancel.

Branch `lane-preview`, from `origin/v2-native` d6ffb33e. Interface log: CONTRACT_CHANGES.md "## PREVIEW".

## Where "Change instrument" opens (entry points)

All of these open one dialog, `views/v6/edit/chooser.js` `openChooser`, through `views/v6/edit/instrument.js`
`openMenu`:

- the v6 Edit's **Change instrument ▾** button (`v6e-change`) and, for an empty place, **Choose a sound**;
- the instrument word in the v6 Edit's sentence ("Grand Piano, …");
- `focus: 'instrument'`, which opens it on arrival in Edit: the v6 Perform strip's **Change** (`v6/strip.js`), the v6
  Perform's empty-place **+** (`v6/perform.js`), and **Slots n** › add in the v6 Edit (`v6/edit/edit.js`);
- the full iPad remote, which mounts the same v6 Edit views with its own controller
  (`app/remote/full/remote-controller.js`).

The layout from before v6 (flag off, `views/edit/panels/slot.js`) has a different picker: a **menu** whose row applies
the instrument at once, with an 8 s Undo. It has no tiles, no Use and no Cancel, so it already "switches at once" and
is left as it is. This is a judgment call: if Ryan wants preview-then-confirm there too, it is a separate change to
that menu.

## Design

### Live only, never written to the store

The preview is a controller overlay on what the engine is sent: `controller.previewInstrument(i, 'type:id')`,
`controller.endPreview({keep})` and `controller.previewing()`. The store is never written during a preview, so none
of these can see it, and there is nothing to roll back.

- **Backups** (30 s debounce, library writes): none, nothing is written.
- **Full iPad remote** (mirrors the store): it keeps showing the stored sound while the Mac previews (see
  "Unverified").
- **Scenes:** scene steps glide levels and sends as usual; a scene holds no instrument.
- **Revert, changed dots** (`ctx.getBaseline`): no dot appears during a preview; Use dots as today.
- **Undo** (8 s toast): only Use makes one, the same as today.
- **MIDI Learn:** a learned knob on the old instrument's own param writes the store, but that param is not sent to
  the previewed sound; level, sends and the rest still work.
- **Song switch while open:** `applySong` drops the preview before it prepares (`'song'`); the view also closes the
  chooser (leave-song).
- **Perform lock:** refused (`'perform-locked'`); turning the lock on ends a preview and the place's own sound comes
  back.
- **Drone:** untouched; a slot preview never changes `song.drone`.
- **Slot move or remove** (remote, Edit): the preview follows its place (`onSlotMap`); if the place is removed, the
  preview ends.

The other design, writing the store and rolling back on Cancel, was rejected. Each click would schedule a backup and
reach the remote, dot the song, and run `followSlot` lineage and scene `absorbEdits`. A song switch would need a
rollback on the song you left, and Cancel would have to undo all of that bit for bit.

### What the engine plays

`withPreview(live(song))` replaces place `i` with exactly what the store's own instrument write would hold:

- `normalizeSlot({...slot, instrument: ref, params: {}}, i)`, as in `store.js` `validatePatch`;
- for an empty place, `normalizeSlot(defaultSlot(i, ref), i)`.

It goes through today's `reprepare` (prepare, then a gapless commit), so held keys and the sustain pedal behave as in
today's instrument change. Held and pedalled notes ring on the retired channel, and new notes play the new sound.
`applyDiff` and `reprepare` use it. `live()`, `scenes.view()` and scene capture do not, so views keep showing the
stored song.

### Cancel, Use and several clicks

- **Cancel** (and Esc, the backdrop, a click outside, Remove…, a switch of place, leaving Edit): `endPreview()`
  re-prepares the store's song. The engine's samples for the old sound are still decoded, so this is quick. The
  store slot was never touched, and the engine gets the same patch as before (the tests compare the engine's own
  `getState().patch` slot, deep-equal).
- **Use:** the chooser calls `onUse` (today's `pickInstrument`: one write to `slots.<i>.instrument`, then the 8 s
  Undo toast), then `endPreview({keep: true})`. If the store now holds what the preview played, `endPreview` sends
  nothing itself. The write is still an instrument change, so its own re-prepare runs as it does today: one more
  prepare and commit of the same patch, harmless (skeptic P6). If the write was refused, the place's own sound comes
  back.
- **A take-back that fails** (skeptic P1). If a Cancel's re-prepare fails, the controller tries it once more. If that
  fails too, the next store diff re-prepares the stored song (a "restore owed"). If a song switch fails after a
  preview was committed (the load throws, or the engine refuses the commit twice), the controller re-prepares the
  song it falls back to. In every path, the unsaved sound never stays in the place while the views show the stored
  one.
- **Several clicks:** each click is a new `reprepare(force)`, so a plan still loading is superseded and its promise
  settles `'superseded'`. Cancel always goes back to the store's sound, which is the sound from before the chooser
  opened.
- **A refused reload of the same song** (skeptic round 2, P11). `applySong` of the song already playing ends the
  preview first. If the engine then refuses that commit twice, the controller re-prepares the stored song too, as it
  does for a failed switch to another song.
- **Clicking the place's own tile again** ends the preview, the same as Cancel without closing.

### Loading, failure and silence

- `previewInstrument` settles `{ok:true}` only after the commit, once the samples are decoded. Until then the
  clicked tile says **loading…** (with `aria-busy` and `data-preview="loading"`), and the old sound's tile still says
  **playing now**. The footer line (`role=status`) says "Loading X… you hear Y until it is ready." The old sound
  keeps playing until then (the gapless rule), so nothing goes silent without a word.
- A load that fails says "X could not be loaded. You still hear Y." The controller also takes back an earlier preview
  that was still playing. That only fires when `prepare` rejects: a bridge error, a timeout or a refused commit.
- **Samples that do not load** (skeptic P2). Neither engine rejects `prepare` for these: they warn and leave the notes
  out. After the commit, the controller looks the previewed sampler up where `songReady` does (`engine.cache`,
  `engine.registry.samplers`).
  - If every sample failed, the tile says **could not load** and the footer "X could not be loaded, so it makes no
    sound here."
  - If some failed, the tile says **partly loaded** and the footer "Some of X's notes could not be loaded."
  - Only a known failure counts; a state not known yet claims nothing.
  - **Web engine:** marks per file (`SampleCache.failed`), known at the commit. Tested, with files that are not audio.
  - **Native (the Mac): a sampler whose files failed reads playing now** (skeptic round 2, P8). Only the web
    engine says **could not load** or **partly loaded**. The reasons, read from the code and not run on a Mac:
    - The core's `samples` event (`load {phase:'samples'}`, sent before the prepare reply) carries ids and a
      loaded flag only. It has no failure flag.
    - That flag counts a failed sample as settled (`cache_service.cpp:542-553`, `statusOf`), so a sampler whose
      files all failed is reported loaded.
    - The shim's `_markSamples` (`bridge-engine.js:565-575`) then clears any earlier failed mark for it. At the
      commit `engine.cache.failed` does not hold the sampler, and `sampleGaps` claims nothing.
    - The fix needs the core and the shim (see "Follow-ups"). The JS engine is frozen, so nothing is changed here.
- A muted place (or one at level 0) says that you won't hear it. A place the engine does not play (slots 5 to 16 on
  the web engine) says so too, and so do Perform lock and a song still loading.

### Picker API (DRONEPAD merges)

`openChooser` gains two optional options, `preview(value)` (a promise) and `endPreview(keep)`. Without them, or when
`preview` does not return a promise, the chooser behaves as before: a click only selects. The full remote's
controller has no `previewInstrument`, and `remote/full/views.js` lists it in `CONTROLLER_DETECTED`, so the remote
gets today's chooser. Nothing existing was renamed or removed.

A pointerdown outside the dialog is now Cancel too, as Ryan asked, but only when the chooser has a preview (skeptic
P5). A chooser without one, such as the full remote's, is exactly as it was. Three areas are exceptions: Edit's bottom
row, because PANIC, Lock, Revert and the range bars stay live under the chooser (skeptic UI6-U5b F1); the on-screen
keys; and the toasts.

The chooser also takes `previewing()` and listens to the controller's `'preview'` event (skeptic P3; `instrument.js`
passes it on through `chooser.syncPreview()`). When the controller ends a preview on its own while the chooser stays
open, the marks and the footer go back to the place's own sound. That happens with Perform lock turned on from the
iPad (Edit stays open under it) or a reload of the current song. A click whose promise has not settled yet is left
to that promise.

## Known (skeptic round 1, not changed)

- **P6: side effects of each preview prepare.**
  - Every click sets `status.loading`. While it loads, the remote's song line says "loading…" and
    `songReady(current)` is false.
  - A Cancel of a preview that never committed still runs a full forced prepare. That is cheap on the web engine,
    where every slot is reused; on native it has not been measured.
  - Use of a committed preview runs one more prepare (see Use above).
- **P7: one diff after a slot re-order.** `onSlotMap` moves the preview's index before `applyDiff` runs, so for that
  one diff the overlay sits at the new index of the old layout. This only matters when the re-order is not structural
  (two places with the same instrument swapped). The view then closes the chooser, and that Cancel's re-prepare heals
  it.

## Known (skeptic round 2, not changed)

- **P8: the Mac cannot say "could not load".** See "Samples that do not load" above: on the Mac a broken sampler
  reads **playing now**.
- **P9: an owed restore waits for a store edit.** If a take-back fails and its retry fails too, the unsaved sound
  stays until the next store diff, a song switch or a new preview. A player who only plays, with no edits, keeps
  hearing it. Two failed prepares in a row are rare. A one-shot timer would close the gap.
- **P12: "Use" while a preview is loading, whose plan then fails, with no earlier preview committed.** The store
  write's own re-prepare is skipped (`repreparing === id`, a plan is on its way). The preview plan, now `'kept'`,
  fails, and `overlayLive` is false, so nothing re-prepares. The engine keeps the old instrument while the store holds
  the new one. Today's two quick picks where the first fails end the same way (the same `reprepare` skip), and a
  second prepare of the same broken instrument would most likely fail too. Fix, if wanted: after a failed
  `reprepare`, `catchUp` when the store moved on.

## Follow-ups

- **A failure flag in the core's `samples` event, kept by the shim** (P8). Add `failed` to the core's
  `load {phase:'samples'}` event next to `loaded` (or have the shim ask one unfiltered `get sampleStatus` for the
  prepare's samplers), and keep it in `bridge-engine.js` `_markSamples` instead of clearing the mark. Then
  `sampleGaps` maps a native failed mark to `missing: 'some'`, not `'all'`, because the core's flag means "any sample
  failed", not "the whole sampler". The chooser then says **partly loaded** on the Mac. This is core and shim work,
  outside this lane.
- **P9's timer**, if Ryan wants an owed restore to come back without an edit.

## Tests

- `test/phase1/shell/preview.test.mjs` (node:test, a fake engine, 23 tests) covers:
  - the store untouched (the same state object);
  - the slot sent as the store would write it;
  - Cancel deep-equal for the slot and the whole patch, after three previews;
  - Use equal to the old way, on a separate controller;
  - a refused Use;
  - loading (`status.loading`, the promise waiting for the commit);
  - quick clicks superseding each other;
  - Cancel while loading;
  - a failed load after an earlier preview;
  - a song switch, Perform lock, edits meanwhile, an empty place, a muted place, slots the engine does not play, and
    a slot move or removal;
  - skeptic round 1:
    - P1: a failed or refused song switch after a committed preview (probe A), a failed Cancel tried once more
      (probe D), and a Cancel that fails twice, owed to the next edit;
    - P2: `missing: all | some`, and nothing claimed when not known;
  - skeptic round 2:
    - P11: a reload of the current song refused twice after a committed preview;
    - P10: a Cancel whose commit is refused twice (its own retry too) is tried once more; a take-back that came back
      on its retry resets the retry, so the next failed Cancel retries too; and an edit caught up at the take-back's
      commit goes as a parameter, not as an owed re-prepare (`overlayLive` set before `catchUp`).
- `test/phase2/ui-v6-edit/preview.tests.mjs` (Playwright, the real app and web engine, 10 tests) covers:
  - a click plays at once while the store is untouched;
  - the marks follow what you hear;
  - several clicks, then Cancel deep-equal in the store and in the engine's `getState()`;
  - Use, the same as the old way (store slot and engine slot);
  - Esc, the backdrop and a click on the top bar all cancel, and PANIC does not;
  - "loading…" while the honky-tonk samples are held back with `page.route`;
  - a song switch while the chooser is open;
  - held keys and the pedal through a preview and its Cancel (no sounding, pedalled or instrument voices left);
  - the remote fallback, where a click outside leaves the chooser open (P5);
  - P4: click A, then B before A loads, then Cancel: the engine is back on the place's own sound (the chooser's
    stale-result guard);
  - P2: files that are not audio give **could not load**;
  - P3: Perform lock turned on from outside resets the marks.

## Unverified (Mac or Ryan)

- **The native engine.** Everything above was run on the web engine (`app/js/engine`) in Chromium. The native
  engine's contract (ENGINE_CONTRACT `prepare`: "a realtime prepare answered once its samples are decoded") says the
  promise settles when the sound can play, but this has not been run on the Mac. MAC_CHECK Step 4 item 37 asks for
  it.
- **A very large My Samples piano** (a converted Sunday Keys piano). How long "loading…" shows, and whether memory
  holds while you click through several big pianos, has not been measured. Each previewed sampler stays decoded in
  the engine's LRU cache (700 MB cap, unpinned) until it is evicted, as it does after today's picks. The skeptic
  assumed the cache's re-warm brings evicted setlist pins back; MAC_CHECK item 37 checks that the next setlist song
  still switches without a load.
- **How it sounds at the switch.** The commit uses today's instrument-change path. Whether a preview commit while a
  chord is held clicks or pops on the Mac's audio device has not been checked by ear.
- **The iPad.** During a Mac preview the remote shows the stored sound, and a remote's chooser has no preview. This is
  by design (it would need a new remote op), but Ryan should say whether he wants preview there.
- **Classic Edit.** The flag-off menu is unchanged (see above).
