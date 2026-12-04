# Lane TAPGO: "Tapping a song" (Cue it / Play it at once)

Ryan, 2026-12-03: "create a setting option for switching songs to switch between click+go and just click".
Branch `lane-tapgo` from `origin/v2-native` e3cb1760. Not pushed; the orchestrator merges it after a skeptic review.
The interface record is CONTRACT_CHANGES "TAPGO". DECISIONS D6 has a one-line amendment.

## Behaviour

- **The setting:** Settings › Look › Perform view › **Tapping a song**: "Cue it (press GO to play)" / "Play it at
  once". The v6 Settings show it under Perform layout › Perform, after Chord charts. It is stored as
  `settings.songTapAction`: `'switch'` or absent. Absent is `'cue'`.
- **The default is Cue, then Go (D6).** Nothing changes for any library: a new one, a migrated 1.x one or an import.
  `'cue'` is never stored. There is no SCHEMA bump, and `migrate()` stays idempotent and keeps unknown fields.
- **Cue it:** works as it does today. A tap cues the song. A tap on the cued song clears the cue; Enter / Space on a
  focused cued chip GOes it instead (S7).
- **Play it at once:**
  - A tap switches to the song straight away, through Program Change "switch"'s path (`goTo`). If the song's samples
    are not decoded yet, the old song keeps playing until they are (at most 30 s). A second tap on the same song is
    the same request, not a second switch.
  - Any cue is dropped, both when the setting is turned on and when a song is tapped, so GO goes back to "the next
    song" (O-AW-2's rule when nothing is cued).
  - A tap on the song that is playing does nothing, except that it drops a GO still waiting for its samples. Prev
    back onto the playing song does the same.
  - Under Perform lock, setlist taps stay live and switch, as in 1.x. Prev / Next also switch under lock.
- **Unchanged in both modes:**
  - GO, Next / Prev, the arrow keys, the menu and the bus;
  - learned footswitches (`nextSong`, `prevSong`, `go`, `cueNext`, `cuePrev`);
  - Program Change, which keeps its own `programChangeAction` (O-AW-3). The two settings stay separate.
  - A cue set some other way (`cueNext`, PC on "cue", a plugin) still works in "Play it at once", and GO plays it. A
    tap replaces that cue with the tapped song, played at once.

## Surfaces: which taps the setting covers, and why

The rule is "every place a player taps a song in a setlist or song list on Perform", so the setting means one thing
everywhere. I searched for every caller of `cueSong` / `selectSong` / `navIds` in the views and the remote pages.

Covered (the tap now goes through `tapSong`):

- **Perform's setlist strip** (`views/perform.js` `tapChip`; the default Perform while `uiV6` is off). It cued
  before. This is the main setlist tap.
- **v6 Sidebar › Setlist** (`views/v6/sidebar/setlist.js` `tapEntry`). It cued before.
- **The full remote's Setlist module** (iPad / phone, full access). It cued before (act `cueSong`). It mounts the same
  v6 module unchanged, so it follows the Mac's setting through `remote-controller.tapSong`: `cueSong`, then `go` in
  switch mode.

Left alone:

- **The basic phone remote** (`app/remote/index.html`): Prev / Next only, no song list.
- **Edit's setlist rows** (`views/edit/panels/setlist.js`): they select at once and never cued. Edit picks the song to
  edit; it is not a Perform cue.
- **Song bank "Try", the start screen's "New song", the toast's "Edit it"**: explicit "open this song" actions that
  select at once and never cued. They are not setlist taps.
- **Chart view, mini window, menu-bar popover**: no song list to tap (Prev / Next / GO only).
- **Program Change, footswitches, plugins, the remote acts `cueSong` / `go`**: explicit actions with their own rules
  (PC has its own setting).

### Why the remote composes `tapSong` from existing acts

A new remote-ops ACTION would mean changing `HEAVY_OPS` / `SERIAL_ACTIONS`, the native server's `remote_v2.cpp` heavy
list (a unit test compares the two), the Swift plugin manifest lists and the plugin schema. That is a lot of contract
churn for one composition. Instead, the remote reads the mirrored `songTapAction` (library settings are mirrored, and
this one is deliberately not device-local) and sends:

- `cueSong`, then `go` once `cueSong` answers true, in switch mode;
- `cueSong`, `clearCue`, or `go` for a key, in cue mode.

On the Mac, `cueSong` + `go` is `goTo(entry)`, the same switch as the Mac's own `tapSong`. The commit spends the cue.

Differences from the Mac's own tap: two round trips instead of one, and the chip can show "cued" for an instant
before the GO arrives. Another device could also cue or GO between the two acts. That race is acceptable: the window
is one ack long, and the result is the same as two people pressing at once.

### Why a library setting, not device-local

`programChangeAction` is a library setting, and the full remote can only read library settings. Its mirror hides
`DEVICE_LOCAL_SETTINGS`. Device-local would mean the iPad's taps could not follow the Mac's choice without a new ctl
field. The cost: a backup imported on another Mac brings the choice with it. See the open question below.

## Code

- `app/js/store.js`: `SONG_TAP_ACTIONS`, `SONG_TAP_DEFAULT`, `songTapOf()`; normalizeSettings drops anything but
  `'switch'`; `set` folds `'cue'` / `null` to absent, refuses other values and deeper paths.
- `app/js/controller.js`: `tapSong(id, {index, key})`; `onSetting('songTapAction')` clears a cue when it turns
  'switch'. Exported on the controller API.
- `app/js/views/perform.js`, `app/js/views/v6/sidebar/setlist.js`: taps go through `controller.tapSong` (they fall
  back to the old logic for a controller without it). The v6 "New song" toast says "Tap it to play it." in switch
  mode. The LOCK table notes that switch-mode taps are live.
- `app/js/views/settings.js`: the segmented row (`setting-row-song-tap` / `setting-song-tap`), bound like the PC
  action row; `nodes.songTapRow` for the v6 Settings. `app/js/views/v6/settings.js`: the journalled move into Perform
  layout › Perform.
- `app/remote/full/remote-controller.js`: `tapSong` (above).
- `app/js/engine`: untouched. No native change: the Mac app loads the same page.

## Tests

- `test/phase1/shell/tap-go.test.mjs`: 6 node tests.
  - Store: the default, validation (bad values and deeper paths refused, `'cue'` / null fold to absent), migrate
    idempotence and unknown fields kept, export / replace-import, no SCHEMA bump, and PC and tap writes not touching
    each other.
  - Controller, cue mode: tap, un-tap, key = GO, the playing song, an unknown song.
  - Controller, switch mode: an immediate switch; a cold song waited for; a double tap is one switch; a tap on the
    playing song does nothing; a tap back onto the playing song drops a waiting GO.
  - Turning the setting on clears the cue; GO plays the next song; a cue from `cueNext` is replaced by a tap; going
    back to cue mode works.
  - Next / Prev / → / a learned footswitch / PC "cue" and PC "switch" are unchanged in switch mode.
- `test/unit/remote/full-controller.test.mjs`: +1. `tapSong` sends the existing acts per the mirrored setting; it is
  not an ACTION; a control-tier device is refused.
- Playwright:
  - settings `run.mjs` (+1 in app and fixture mode): the row, its default, the writes, export, a live update from the
    store, PC untouched.
  - settings `v6.mjs` (+1): moved to Perform layout › Perform after Chord charts; search finds it ("tapping", "tap",
    "cue", "play it at once"); the flag off puts it back.
  - ui-core (+1): old Perform in switch mode (tap switches, the cue clears, the playing chip does nothing, GO = next,
    Lock taps switch, Enter on a chip switches, PC still cues, a tap replaces the PC cue, back to cue).
  - ui-v6 `sidebar.tests.mjs` (+1): the v6 Setlist in switch mode plus the toast wording.
  - remote-full (+1): a phone's Setlist tap cues on the (fake) Mac by default; with the Mac's "Play it at once"
    it switches the Mac at once and leaves no cue.
  - ui-v6's flag-off purity check leaves out the new Settings row, as it does for the other rows added on purpose.

Results (2026-12-03, Mac mini):

- shell unit (`test/phase1/shell/run.mjs --only unit`): 516/516.
- `test/unit/remote/*` + `tap-go.test.mjs`: 212 pass, 0 fail (5 skipped).
- whole `test/unit`: 1225 pass, 4 fail. Two failures were the `acorn` import (node_modules was not linked yet; both
  pass now). Two are environmental exs tests: no `ffmpeg` on PATH, and the CLI parity test sees "ffmpeg ×8" for "×2".
- settings: 160/161. The one failure, `[v6] TOUCH3 … Use its curve → Undo`, fails the same way on the base e3cb1760
  (157/158).
- ui-core: 80/80 (+ 7/7, 10/10).
- ui-v6: 98/99. The one failure, `U7c song menu …`, fails the same way on the base (97/98). Flag-off purity passes.
- remote-full: 51/51 (rig-remote-dev built locally; the build is git-ignored).
- migration-1x: all passed.

`tools/mac/check.sh` was not run: there is no native change, and the Mac app loads the same page.

## Open questions for Ryan

1. **Lock.** In "Play it at once", a setlist tap under Perform lock switches songs, as it did in 1.x (Prev / Next
   switch under lock too). Should a locked Perform fall back to cueing instead?
2. **Library vs this Mac.** The choice travels with backups and the full remote follows it, so an iPad remote's taps
   do what the Mac's do. Should it be per device instead (each Mac, and each iPad, choosing its own)?
3. **Where it lives.** Today it sits in Look › Perform view (v6: Perform layout › Perform), next to Chord charts.
   Would it be better in Keyboards & MIDI, next to "Program buttons"?
4. **The remote in switch mode** sends two acts (cue, then GO). Is the instant "cued" flash on the iPad chip before
   it switches acceptable, or should the remote get a proper one-step op (a remote-ops and native-server change)?
