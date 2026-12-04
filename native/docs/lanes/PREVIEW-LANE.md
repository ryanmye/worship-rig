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
  Undo toast), then `endPreview({keep: true})`. If the store now holds what the preview played, nothing more is sent,
  and the write's own re-prepare runs as it does today. If the write was refused, the place's own sound comes back.
- **Several clicks:** each click is a new `reprepare(force)`, so a plan still loading is superseded and its promise
  settles `'superseded'`. Cancel always goes back to the store's sound, which is the sound from before the chooser
  opened.
- **Clicking the place's own tile again** ends the preview, the same as Cancel without closing.

### Loading, failure and silence

- `previewInstrument` settles `{ok:true}` only after the commit, once the samples are decoded. Until then the
  clicked tile says **loading…** (with `aria-busy` and `data-preview="loading"`), and the old sound's tile still says
  **playing now**. The footer line (`role=status`) says "Loading X… you hear Y until it is ready." The old sound
  keeps playing until then (the gapless rule), so nothing goes silent without a word.
- A load that fails says "X could not be loaded. You still hear Y." The controller also takes back an earlier preview
  that was still playing.
- A muted place (or one at level 0) says that you won't hear it. A place the engine does not play (slots 5 to 16 on
  the web engine) says so too, and so do Perform lock and a song still loading.

### Picker API (DRONEPAD merges)

`openChooser` gains two optional options, `preview(value)` (a promise) and `endPreview(keep)`. Without them, or when
`preview` does not return a promise, the chooser behaves as before: a click only selects. The full remote's
controller has no `previewInstrument`, and `remote/full/views.js` lists it in `CONTROLLER_DETECTED`, so the remote
gets today's chooser. Nothing existing was renamed or removed.

A pointerdown outside the dialog is now Cancel too, as Ryan asked. Three areas are exceptions: Edit's bottom row,
because PANIC, Lock, Revert and the range bars stay live under the chooser (skeptic UI6-U5b F1); the on-screen keys;
and the toasts.

## Tests

- `test/phase1/shell/preview.test.mjs` (node:test, a fake engine, 14 tests) covers:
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
    a slot move or removal.
- `test/phase2/ui-v6-edit/preview.tests.mjs` (Playwright, the real app and web engine, 7 tests) covers:
  - a click plays at once while the store is untouched;
  - the marks follow what you hear;
  - several clicks, then Cancel deep-equal in the store and in the engine's `getState()`;
  - Use, the same as the old way (store slot and engine slot);
  - Esc, the backdrop and a click on the top bar all cancel, and PANIC does not;
  - "loading…" while the honky-tonk samples are held back with `page.route`;
  - a song switch while the chooser is open;
  - held keys and the pedal through a preview and its Cancel (no sounding, pedalled or instrument voices left);
  - the remote fallback.

## Unverified (Mac or Ryan)

- **The native engine.** Everything above was run on the web engine (`app/js/engine`) in Chromium. The native
  engine's contract (ENGINE_CONTRACT `prepare`: "a realtime prepare answered once its samples are decoded") says the
  promise settles when the sound can play, but this has not been run on the Mac. MAC_CHECK Step 4 item 37 asks for
  it.
- **A very large My Samples piano** (a converted Sunday Keys piano). How long "loading…" shows, and whether memory
  holds while you click through several big pianos, has not been measured. Each previewed sampler stays decoded in
  the engine's LRU cache (700 MB cap, unpinned) until it is evicted, as it does after today's picks.
- **How it sounds at the switch.** The commit uses today's instrument-change path. Whether a preview commit while a
  chord is held clicks or pops on the Mac's audio device has not been checked by ear.
- **The iPad.** During a Mac preview the remote shows the stored sound, and a remote's chooser has no preview. This is
  by design (it would need a new remote op), but Ryan should say whether he wants preview there.
- **Classic Edit.** The flag-off menu is unchanged (see above).
