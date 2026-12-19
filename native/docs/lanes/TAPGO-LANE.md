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
  - The tap is a forward step (`goTo(entry, 1)`, skeptic T1). GO, Next, Enter or a `go` / `nextSong` footswitch
    pressed while a tapped song is still loading is that same request: it plays the tapped song, never the one after
    it, and the GO control names the tapped song meanwhile. Prev during that wait steps back from the tapped song.
  - Every tap drops any cue (one set by `cueNext`, PC on "cue" or a plugin), and so does turning the setting on, so
    GO goes back to "the next song" (O-AW-2's rule when nothing is cued).
  - A tap on the song that is playing switches nothing. It drops any cue (above) and a GO still waiting for its
    samples, as Prev back onto the playing song does (skeptic T5: kept on purpose).
  - Under Perform lock, setlist taps stay live and switch, as in 1.x. Prev / Next also switch under lock.
- **Unchanged in both modes:**
  - GO, Next / Prev, the arrow keys, the menu and the bus;
  - learned footswitches (`nextSong`, `prevSong`, `go`, `cueNext`, `cuePrev`);
  - Program Change, which keeps its own `programChangeAction` (O-AW-3). The two settings stay separate.
  - A cue set some other way (`cueNext`, PC on "cue", a plugin) still works in "Play it at once", and GO plays it. A
    tap drops that cue and plays the tapped song at once.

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

On the Mac, `cueSong` + `go` is `go()` → `goTo(entry)` with the cue still set until the entry plays (the commit
spends it). After T1 the GO / Next / Prev rules during a cold wait agree with the Mac's own tap: GO and Next find the
cue and are the same request, and Prev steps back from the tapped song.

Skeptic T2 (fixed): one switch tap is two heavy acts, so remote-host's per-device budget can pass the `cueSong` and
refuse the `go`. That would leave a cue on the Mac in "Play it at once". Skeptic round 2 (T8, T9) found that round
1's clean-up could cancel a song change someone asked for: it sent `clearCue` after any `go` that did not commit, and
`clearCue` on the Mac also drops a GO waiting for its samples. A `go` that timed out on the page may still be waiting
on the Mac (T8), and a `go` answered false may have lost to the Mac player's own tap (T9). So the iPad now cleans up
only the tap's own cue, and only when its `go` provably never ran:

- **Only after a refusal.** `actAck` hands the `go`'s ack back to `tapSong`. The clean-up runs only for
  `TAP_CLEAN_ERRORS`: `rate-limited`, `locked`, `not-trusted` (remote-host's and the native server's refusals, sent
  before the act runs, plus the page's own `not-trusted`). Never after `timeout`, `offline`, a failed `go`, a `false`
  answer or success.
- **Only the tap's own cue, with nothing waiting.** Before each `clearCue` the iPad reads the mirrored ctl feed:
  `status.cue` must be the tap's entry (same song id, and the same index when the tap had one) and `status.go` must
  be null. A null cue, any other cue, or any GO waiting (anyone's: `clearCue` would cancel it) means nothing is sent.
- **Only from a trusted device (T11).** If the page's tier is no longer `trusted`, nothing is sent: the Mac would
  refuse it anyway, and an untrusted page must not keep retrying. The check is kept, not removed, and a test fails
  without it (the device turned "Make control" before its `go`: no `clearCue` on the wire).
- **Re-checked before every try.** remote-host's budget may refuse the `clearCue` too, so it is retried after 250,
  500, 1000 and 2000 ms (`TAP_CLEAR_RETRY_MS`; the budget refills 100 ms/s). Each retry first re-reads the tier and
  the feed. Any refusal other than `rate-limited` stops it.
- **A state that isn't the tap's own gets one re-check (skeptic T12).** A feed frame can lag the Mac by up to
  `CTL_MIN_MS` (100 ms), so a failed check waits once (250 ms, two frames) and looks again, then stops. Round 2
  waited out the whole schedule (about 3.75 s), and every switch tap from the iPad was dropped as busy meanwhile.
- **The `'tap'` guard stays held through the clean-up (skeptic T14).** A re-tap during it is dropped as busy. If it
  were let through, a late `clearCue` read off a stale frame could cancel the re-tap's own GO.
- `controller.clearCue` on the Mac is unchanged, and so are the protocol and the native server.

Trade-offs that remain:

- After a timeout, `offline`, a failure or a `false` answer, a cue the tap set can stay on the Mac in switch mode
  (GO / Next plays it; the next tap drops it). That is the safe side: a stray cue is visible and harmless, a cancelled
  switch is not.
- The feed is up to one frame (≤ 100 ms, plus transit) behind the Mac. If another device, the Mac player, or this
  iPad itself (its GO button, or Next, which GOes the cue; neither is behind the `'tap'` guard, skeptic T13) presses
  GO on the tap's cue inside that window, after the tap's `go` was refused, the iPad can still see "own cue, no GO"
  and its `clearCue` cancels that GO. Closing it fully needs a Mac-side "clear only this cue" op, which this lane may
  not add.

One switch tap at a time per device, as `cmd()` does for Next / Prev: a second tap while one is on the wire is
dropped with a `busy` `{why: 'in-flight'}` hint, never interleaved.

`test/unit/remote/tapgo-remote.test.mjs` runs all of this against the real controller (a real store and a cached
engine whose samples can be held back), the real `createRemoteHost` (budget, serial slot, ctl feed every 100 ms) and
the real `createRemoteController`, on one fake clock, with the feed delivered frame by frame.

How the iPad's tap still differs from the Mac's own (skeptic T3):

1. **The serial slot during a cold load.** While a tap's `go` waits for a cold song (up to 30 s), remote-host holds
   that device's serial slot. The remote's own guard drops every other switch tap from it ("busy"), and its song acts
   are refused 'rate-limited' until the switch settles, including a tap meant to cancel. On the Mac a tap during the
   wait retargets or cancels at once.
2. **Tapping the playing song mid-switch.** Once the switch has started loading (`going.started`), a Mac tap on the
   playing song A switches back to A. On the iPad, `cueSong(A)` sees A as playing, clears the cue and answers false,
   so no `go` is sent and the switch to B goes on. (Before the switch starts, both drop the waiting GO.)
3. **What the chip shows meanwhile.** On the iPad path the tapped song is cued during the wait, so its chip reads
   "cued" and the GO control "Go to cued song" until it plays. On the Mac it reads loading / going.
4. **Two round trips and twice the budget.** A burst of switch taps is refused sooner than Next / Prev presses.

Another device can cue or GO between the two acts. That race is accepted: the window is one ack long.

**The mirrored setting can be briefly stale (skeptic T4, documented, not fixed).** The remote reads `songTapAction`
from its mirror when the tap is made, one patch round trip behind the Mac. In that window a tap uses the old mode:

- just after the Mac turns "Play it at once" on, a remote tap sends a plain `cueSong`, and a cue sits on the Mac in
  switch mode (GO / Next plays it; the next tap drops it);
- just after it turns it off, a remote tap still switches.

Only a one-message wire op, where the Mac reads its own setting, removes this window.

### Why a library setting, not device-local

`programChangeAction` is a library setting, and the full remote can only read library settings. Its mirror hides
`DEVICE_LOCAL_SETTINGS`. Device-local would mean the iPad's taps could not follow the Mac's choice without a new ctl
field. The cost: a backup imported on another Mac brings the choice with it. See the open question below.

## Code

- `app/js/store.js`: `SONG_TAP_ACTIONS`, `SONG_TAP_DEFAULT`, `songTapOf()`; normalizeSettings and `set` validate
  against `SONG_TAP_ACTIONS` (T7): normalizeSettings drops anything but `'switch'`; `set` folds `'cue'` / `null` to
  absent, refuses other values and deeper paths.
- `app/js/controller.js`: `tapSong(id, {index, key})` (a switch is `goTo(entry, 1)`, T1);
  `onSetting('songTapAction')` clears a cue when it turns 'switch'. Exported on the controller API.
- `app/js/views/perform.js`, `app/js/views/v6/sidebar/setlist.js`: taps go through `controller.tapSong` (they fall
  back to the old logic for a controller without it). The v6 "New song" toast says "Tap it to play it." in switch
  mode. The LOCK table notes that switch-mode taps are live.
- `app/js/views/settings.js`: the segmented row (`setting-row-song-tap` / `setting-song-tap`), bound like the PC
  action row; `nodes.songTapRow` for the v6 Settings. `app/js/views/v6/settings.js`: the journalled move into Perform
  layout › Perform.
- `app/remote/full/remote-controller.js`: `tapSong`, its in-flight guard and the `clearCue` clean-up (above):
  `actAck` (the act's ack; `act` wraps it), `clearTapCue`, `TAP_CLEAN_ERRORS`, `TAP_CLEAR_RETRY_MS` and an optional
  `o.timers` for tests.
- `app/js/engine`: untouched. No native change: the Mac app loads the same page.

## Tests

- `test/phase1/shell/tap-go.test.mjs`: 9 node tests (3 added by skeptic round 1: T1 GO / Enter and Next / Prev
  during a cold tap's wait; T5 a tap on the playing song drops a cue).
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
- `test/unit/remote/tapgo-remote.test.mjs` (16; skeptic T2, T8–T12, T14), real controller, remote-host and
  remote-controller:
  - T2: rapid taps 100 ms apart never leave the tap's cue; a refused `go` with the tap's cue and no GO is cleaned up;
    a second tap in flight is dropped.
  - T8: the `go` times out while the Mac waits for the samples: no `clearCue`, the song plays. The `go` is still on
    the wire when the page times out (the feed shows the tap's cue and no GO): no `clearCue`; when it lands, it plays.
  - T9: the Mac player taps a cold song during the iPad's wait: the iPad's `go` answers false, no `clearCue`, the
    Mac's song plays. A refused `go` leaves alone: a PC cue on another song; another song's cue when the tap had no
    index; the same song cued at its other place in the setlist; a GO waiting on the Mac; a feed with no cue.
  - T10: the feed is fresh and still shows the tap's cue when the `go` answers false: no `clearCue`.
  - T11: the device stops being trusted before the clean-up: nothing is sent, the cue stays.
  - T12: after a refused tap whose clean-up can't apply (a PC cue on another song), a tap 900 ms later is sent.
  - T14: a `go` answered `offline` is not cleaned up (the cue stays); a re-tap during the clean-up is dropped as
    busy, so no second GO exists for a late `clearCue` to cancel.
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

After skeptic round 1 (T1, T2 fixed; T3, T4, T5 documented; T7):

- `tap-go.test.mjs` 9/9; `full-controller` + `tapgo-remote` 11/11; `test/unit/remote/*` 209 pass, 0 fail
  (5 skipped); shell unit 519/519.
- remote-full 51/51; ui-core 80/80 (+ 7/7, 10/10); ui-v6 98/99 and settings 160/161, each with the same base failure
  as above.
- Failing first, on a2a690e4's `app/` with the new tests: tap-go 7/9 (the two T1 tests fail), tapgo-remote 1/3 (the
  rapid-tap and in-flight tests fail; the "someone else's cue" test passes there because a2a690e4 sends no clearCue).
- Mutations, each fix reverted on its own: `goTo(e)` again → both T1 tests fail; no clearCue after a refused GO, one
  clearCue with no retry → the rapid-tap test fails; the clean-up ignoring another cue → its test fails; no in-flight
  guard → the in-flight test fails; the cue drop moved below the playing-song return → T5's test and test 5 fail.
- T7 is behaviour-neutral (the validators now read `SONG_TAP_ACTIONS`, and the long line is wrapped), so no test
  can fail first for it. The existing store tests cover the validators.

After skeptic round 2 (T8–T11):

- Failing first, on 11811595's `remote-controller.js` with the new tests: 7 of 13 fail (rapid taps; both T8 tests;
  T9 cold tap; T10; the waiting-GO and no-cue tests). The other six pass there too (the refused-`go` clean-up, the
  three "other cue" tests, T11 and the in-flight guard: round 1 already did those).
- Mutations, one per condition, each caught: clean on any failure, or with `timeout` added to the list → the held-`go`
  T8 test; clean on `false` → T10; a null cue counted as own → the no-cue test; the song id not compared → the
  no-index test; the index not compared → the setlist-twice test; a waiting GO not checked → the waiting-GO test;
  no tier check → T11; no retries → the rapid-tap test; the feed read only once → four tests; no in-flight guard →
  its test; no clean-up → the rapid-tap and refused-`go` tests.
- `tapgo-remote` 13/13; `tap-go.test.mjs` 9/9; `test/unit/remote/*` 219 pass, 0 fail (5 skipped); remote-full
  51/51; ui-core 80/80. No view changed, so ui-v6 and settings were not re-run.

After skeptic round 3 (MERGE, with T12–T14):

- Failing first, on 95da91e8's `remote-controller.js`: the T12 test fails (the second tap is dropped as busy); the
  other 15 pass. The two T14 tests pin choices 95da91e8 already made, so they pass there too.
- Mutations: `offline` added to `TAP_CLEAN_ERRORS` → the T14 offline test; the guard released before the clean-up →
  the T14 re-tap test and the in-flight test; T12 reverted → the T12 test; no re-check at all (stop on the first
  failed check) → the rapid-tap, re-tap and in-flight tests. M1–M9 from round 2 are all still caught.
- `tapgo-remote` 16/16; `tap-go.test.mjs` 9/9; `test/unit/remote/*` 222 pass, 0 fail (5 skipped); remote-full
  51/51. Only `remote-controller.js`, tests and docs changed, so ui-core, ui-v6 and settings were not re-run.

`tools/mac/check.sh` was not run: there is no native change, and the Mac app loads the same page.

## Open questions for Ryan

1. **Lock.** In "Play it at once", a setlist tap under Perform lock switches songs, as it did in 1.x (Prev / Next
   switch under lock too). Should a locked Perform fall back to cueing instead?
2. **Library vs this Mac.** The choice travels with backups and the full remote follows it, so an iPad remote's taps
   do what the Mac's do. Should it be per device instead (each Mac, and each iPad, choosing its own)?
3. **Where it lives.** Today it sits in Look › Perform view (v6: Perform layout › Perform), next to Chord charts.
   Would it be better in Keyboards & MIDI, next to "Program buttons"?
4. **The remote in switch mode** sends two acts (cue, then GO). The iPad's tap differs from the Mac's in the four
   ways listed under "How the iPad's tap still differs", the mirrored setting can be a round trip stale (T4), and
   a refused tap's clean-up trusts a feed up to one frame old (T8–T11 trade-offs).
   Are those acceptable, or should the remote get a proper one-step op (a remote-ops and native-server change)?
