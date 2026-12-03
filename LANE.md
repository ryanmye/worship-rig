# Lane PANIC2: a double PANIC also stops the drone

Ryan, 2026-12-02, answering U9 #7 ("should PANIC also stop the drone?"): "double panic should stop drone".
Branch `lane-panic2` from `origin/v2-native` d3064b82. Not pushed; the orchestrator merges after a skeptic review.

## Behaviour

- **One PANIC works exactly as it does today.** All notes off, held and pedal state cleared, the click stopped, an
  orphaned drone turned off. A drone the song has on keeps going (1.x, release notes 1.1.0). The `action` event is
  still `{type:'panic'}`.
- **Two PANICs within 1.5 s also stop the drone.** "Within" means 80 ms to 1500 ms after the last counted press,
  1500 included. The sources can be mixed, because every source calls `controller.panic()`:
  - the Perform / v6 button
  - Esc and ⌘. in the page
  - the app menu (`onMenu('panic')`)
  - a learned MIDI control (`BUTTON_CONTROLS`)
  - the bus `panic` command: menu-bar popover, tray, global shortcut ⌃⌥⌘P
  - the phone remote (`REMOTE_COMMANDS`)

  The drone fades out through the ON tile's path: `applySongLevel` sends `drone.configure({...drone, mode:'off'})`,
  which is the drone's own fade. No engine change. A PANIC closer than 80 ms to the previous one counts as the same
  press and isn't counted. After a double press the count starts again, so a third press is a single PANIC.
- **The stop is transient and the song isn't edited.** Controller state `panicDroneId` makes `live()` play and show
  that song's drone as off. Everything that reads `live()` follows:
  - The engine diff path.
  - `controller.scenes.view()`, so the Perform, v6 and Edit drone ON tiles show **off**. A `scene` event makes the
    views re-read.
  - `menuBarState().droneOn` is false, so the popover and the phone show the drone off.
  - Audio restarts and scene steps: the drone stays off.

  The double PANIC's event is `{type:'panic', drone:'stopped'}`. Nothing in the library changes, and Revert has
  nothing to undo.
- **The drone comes back when:**
  - **The player turns it on.** The ON tile or sound choice in Perform, v6 or Edit goes through `scenes.take` →
    `adjustScene('drone.mode')`. The phone's or popover's Drone (`droneToggle`) goes through `adjustScene` too.
    The song's (or scene's) drone fades back in. Nothing is written when that's the sound asked for. A different
    sound is written to the song as today.
  - **The next song commits.** The switch already configures the drone with force. Selecting the same song again
    also brings its drone back.

### Why transient rather than writing `drone.mode = 'off'`

Writing the song would persist. The next service would open that song with its drone off because of one emergency
press. A transient stop keeps today's paths intact: the next song, turning the drone on, the library. The views
already render the scene layer from `live()` and already route drone-mode writes through `adjustScene`, so the
overlay reaches every UI with no view change.

The remote `droneToggle` named in the brief as a model does **write the song**, unless a scene holds the drone:
`adjustScene(...) || store.set(songs.<id>.drone.mode)`. So I modelled the stop on the scene live-move layer instead
(`adjustScene`, also transient). `droneToggle`'s `lastDroneOnMode` is set to the stopped sound, so the phone's Drone
brings back the same sound.

### Window: 1.5 s (and 80 ms)

- A double press of one control (button, footswitch, key) takes 0.15–0.5 s.
- A mix needs more: the PANIC button then reaching for ⌃⌥⌘P, or a footswitch then the phone. That takes about 1 s.
  1.5 s leaves room for it.
- A PANIC pressed again *after listening*, because another note got stuck, usually comes later than that. It keeps
  today's single-PANIC behaviour and leaves the drone.
- 80 ms is below the fastest deliberate double tap (about 100 ms or more). It covers footswitch contact bounce, or
  one press delivered twice, so a bounce can't turn one press into a drone stop. A side effect: the existing tests
  that run with a frozen clock (`now: () => 0`) and call `panic()` several times keep passing unchanged.

## Changes

- `app/js/controller.js`:
  - New exports `PANIC2_WINDOW_MS` (1500) and `PANIC2_SAME_MS` (80).
  - New state `panicDroneId` and `panicAt`.
  - `live()` applies the stop overlay.
  - `panic()` calls the new `secondPanic()` (uses the controller clock `o.now`) and `panicDroneOff()`.
  - `adjustScene()` lifts the stop for `drone.mode` (new `liftPanicDrone()`).
  - The commit in `applySong` clears the stop. The secondary-window takeover clears it too.
- `test/phase1/shell/panic2.test.mjs` (new, 5 tests).
- `docs/release-notes-2.0.md`: the PANIC bullet.
- `native/docs/MAC_CHECK.md`: item 13 gets one line for the double press.
- `CONTRACT_CHANGES.md`: `## PANIC2`. There's no DECISIONS line; the brief says to add one only if the orchestrator
  asks.

## Tests

All 5 tests use the injected clock; there are no sleeps. Every test fails on base d3064b82, run with the base
`controller.js` and only the two constants appended so the import resolves (`# pass 0 # fail 5`). With the change
all 5 pass.

1. A single PANIC sends `allNotesOff` only. A second one 400 ms later adds `drone.configure {…, mode:'off'}` after
   it. The song object isn't changed, `scenes.view` and `menuBarState` show the drone off, and a third PANIC is
   today's. A later drone edit doesn't restart the drone.
2. Two PANICs 1501 ms apart, and 3 s apart, send `allNotesOff` only. A press 79 ms after the last is the same press.
   Exactly 1500 ms after the counted press is a double. This test's negative parts pass on base by nature; the
   window-edge part fails there.
3. Mixed sources:
   - a learned MIDI CC pressed twice
   - MIDI then `handleRemoteCommand` panic under Lock
   - bus `panic` then `onMenu('panic')`
   - Esc then `ctl.panic()`

   Each mix stops the drone once. Bringing the drone back between runs goes through `scenes.take` and the bus
   `droneToggle`.
4. Coming back after a stop:
   - `scenes.take(drone.mode,'synth')` brings the drone back with no write.
   - Choosing 'files' isn't taken, so the view writes it as today.
   - The next song plays its drone, and so does re-selecting the first song.
5. A drone that a scene holds on is stopped. It stays off across scene steps. `droneToggle` brings the scene's drone
   back, and the song's own drone mode stays untouched.

## Gates run (Mac mini, this worktree)

- `node --test test/phase1/shell/panic2.test.mjs`: 5/5. On base: 0/5.
- `node test/phase1/shell/run.mjs --only unit`: 505/505 pass. This includes the existing PANIC tests in
  `empty-silence`, `remote-bus`, `menubar`, `metronome`, `midi` and `round4-controller`.
- `node --test 'test/unit/**/*.test.mjs'`: 1165 pass, 2 fail. Both failures are in `test/unit/exs/`
  (`convert-vectors`, `core-parity`), caused by `spawn ffmpeg ENOENT`: there's no ffmpeg on this Mac. They don't
  touch the controller.
- `node test/run-all.mjs --only remote,remote-full,native-shell`: 3/3 PASS (native-shell 51/51).
- `node test/run-all.mjs --only shell,ui-core,ui-v6,mini`:
  - ui-core: PASS, 96/96.
  - mini: PASS, 14/14.
  - shell: unit and browser PASS. The first electron run failed one assertion: `electron.boot.mjs:312`
    `windowVisibleMinimize` came back `[false,true,false]`. That's a window minimise / visibility timing check with
    no PANIC involved. A rerun passed: electron 24/24.
  - ui-v6: 97/98. The one failure is "U7c song menu … Delete (hold)", which timed out waiting for the "Deleted"
    toast. It fails the same way on the **base controller** (base `controller.js` swapped in, same run, 97/98), so
    it was already failing before this change and isn't caused by it.
- An ad-hoc Playwright check against the real page (web engine, own server on port 8493, closed after; script in
  the session scratchpad, not committed). It showed the drone tile `aria-pressed`:
  - true after one PANIC (button)
  - true after two PANICs 2 s apart
  - **false** after the button then Esc 0.3 s apart, with `menuBarState().droneOn` false and the song still 'synth'
  - true again after a tap on the tile

  0 console errors.

Ports 8437 and 8438 were free before each UI run, and no server was left running.

## Not verified / open

- **Not tried on the Mac app with the 2.0 core:** no native build in this light lane. The bridge engine gets the
  same `drone.configure {mode:'off'}` the ON tile sends today, so the fade is the core's existing drone fade. Also
  not tried: the real ⌃⌥⌘P, the popover and a phone. MAC_CHECK item 13 now asks for this.
- **Writes that bypass `scenes.take`** (an import, a trusted remote's raw `set`) don't lift the stop. The drone stays
  off until the ON tile or the next song.
- **"Save as scene" while the drone is stopped** saves what is heard, which is drone off.
- **The Mac app's page-reload PANIC** (`RigHost` `play panic` straight to the core) is unchanged and doesn't count
  toward a double press.
- **The 80 ms and 1500 ms values are reasoned, not measured** on Ryan's footswitch.
