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
  - `menuBarState().droneOn` is false, so the popover and the **basic** phone show the drone off. The **full**
    remote learns it from `ctl.droneStopped` (skeptic S2 fix, below).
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
- 80 ms is below the fastest deliberate double tap (about 100 ms or more). It covers bounce on the **press** and one
  press delivered twice. It does not cover bounce on the **release** (skeptic N1, below). A side effect: the existing tests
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

### Gates after the skeptic fixes

- `panic2-skeptic.test.mjs` (3) and `panic2.test.mjs` (5): 8/8 pass. The 3 fix tests fail on the lane commit
  1c67239a, with that commit's `controller.js`, `remote-host.js` and `remote-controller.js` swapped in (0/3):
  - S1: 1 drone-off call where 0 is expected.
  - S2: the event and the ctl don't name the stop.
  - S2b: 0 drone-on calls where 1 is expected.
- `node test/phase1/shell/run.mjs --only unit`: 508/508.
- `node test/phase1/shell/run.mjs --skip unit`: browser PASS, electron PASS. `main.js` changed for N2.
- `node --test test/unit/remote test/unit/native-shell test/unit/hostkit`: 298 pass, 0 fail. This includes
  `leak.test.mjs`, which checks the new `ctl.droneStopped` field.
- `node test/run-all.mjs --only remote,remote-full`: remote 30/30, remote-full 49/49.
- ui-core: 95/96. The one failure is "hardware-fixes: Quick shows 'Bluetooth output adds ~176 ms…'". It expects
  the device name 'JBL Charge 5 (Bluetooth)' and gets 'device:default'. It also fails with the lane commit's app
  files swapped back in (95/96, same test), and it passed earlier today on the same code. It depends on this Mac's
  audio output and has nothing to do with PANIC.
- ui-v6: 97/98, the same "U7c song menu … Delete (hold)" failure that also happens on base (see above).
- Ports 8437 and 8438 were free before each run, and no server was left running.

## Skeptic review fixes (native/docs/reviews/panic2-skeptic.md, MERGE AFTER FIXES)

- **S1: one phone tap could stop the drone.** remote_server.cpp hands one phone PANIC to the page twice: the PANIC,
  the batch queued before it, then an id-less `cmd panic` copy (round 3 S3-2). With 80 ms or more of page work in
  between, the copy counted as a second press.
  - Fix, page side only (the core is frozen and unchanged). The full remote page always sends PANIC with an id
    (`transport.js` `request`). remote-host now runs an **id-less** `cmd panic` or `act panic` as a repeat:
    `handleRemoteCommand(cmd, tier, {repeat:true})` → `panic({count:false})`. It still panics, but never counts
    toward a double and never arms the window.
  - The N4-2 owed PANIC is id-less too, so it's treated the same way, which errs toward a single PANIC.
  - The basic phone (remote_service.cpp) is right as it is. Each id runs once, same-turn copies fold
    (`panicQueued_`), and every tap reaches `panic()` once through the bus.
- **S2: the full remote showed the drone ON and couldn't bring it back.** Fixed in two parts:
  - On the Mac, `applyDiff` ends the stop on any store write that changes the stopped song's own `drone.mode`: a
    trusted phone's set, Edit, an import, a raw set. The song then plays as written.
  - The `ctl` carries `droneStopped` (from the new `controller.droneStopped()`), and remote-controller shows it.
    `scenes.view` shows that drone off. A change of `droneStopped` emits `scene`, so the phone's views re-render.
    While stopped, `scenes.take('…drone.mode', v)` sends `cmd droneOn`, at either tier, which lifts the stop on the
    Mac through `adjustScene`. It returns true when `v` is the sound that comes back, so nothing is written.
  - Release notes and MAC_CHECK item 13 now cover the full remote.
- **N5 (cheap, done): the ON tile could bring back a stale sound.** The double PANIC's event is now
  `{type:'panic', drone:'stopped', id, mode}`. Perform, the v6 sidebar and the Edit shell record `mode` as their
  "last source", so the tap brings back the sound that was stopped. Phones still get `{type:'panic'}` only
  (`remoteEvent`).
- **N2 (cheap, done): a held ⌘. in Electron.** The main window's `before-input-event` now drops an auto-repeated ⌘.
  (Ctrl+. off the Mac) before the menu accelerator, so holding the key is one press. This matches RigMenus N1 in the
  native app. Not run in Electron here: Electron's documentation says `preventDefault` there also stops menu
  shortcuts, but I haven't tried it on a Mac.

### Known behaviour / open (skeptic N1, N3, N4, N6, N7)

- **N1, open:** a learned PANIC footswitch that bounces on **release** (127 → 0 → 127 → 0, a press-length after the
  press) counts as a second press. The 80 ms guard is measured from the counted press, so it only covers bounce on
  the press. Most controllers debounce in firmware; Ryan's footswitch is unverified. MAC_CHECK item 13 now asks for
  one long stomp while checking the drone keeps going. If it fails, debounce the learned PANIC control from its
  last release.
- **N3, known behaviour:** the stop survives scene changes. A snapshot that brings the pads in for a bridge stays
  silent until someone taps the drone ON tile. The release notes say so ("stays off through snapshot changes").
  This could be a question for Ryan.
- **N4, known behaviour:** "Save as scene" or **Update** while the drone is stopped saves the drone off into that
  scene, because it saves what is heard. That matches what the screen shows, but Update writes it into the scene for
  later services too. Not changed; an option is to capture `drone.mode` without the stop overlay.
- **N6, known behaviour:**
  - A double PANIC while the next song loads stops the outgoing song's drone. The commit clears the stop and the new
    song's drone starts, per the stated rule.
  - Revert leaves the stop in place. The drone comes back with the ON tile or the next song.
- **N7, known, safe:** while remote-host loads, remote-mac.js delivers the queued messages in one synchronous loop.
  A real double PANIC from a phone in that window arrives about 0 ms apart, counts as one press (under 80 ms), and
  leaves the drone.

## Skeptic round 2 (verdict MERGE) fixes

- **R2-N2 fixed: a library edit through the phone or popover Drone.** While the drone is stopped, `droneToggle`
  (bus, phone, popover, and the full remote's take, which sends `droneOn`) now calls `liftPanicDrone()` and stops
  there, with no store write.
  - Before, `lastDroneOnMode` (the sound the double PANIC stopped) could belong to a snapshot. After a step to a
    snapshot that doesn't hold the drone, the fallback wrote that sound into the song's `drone.mode`: snapshot
    'files', song 'synth', and the song became 'files'.
  - Test `panic2-skeptic` R2-N2: fails on e81f489a ('files'), passes now.
- **R2-N1 fixed:** in the S2 test, the N5 event-shape assertion now comes after the S2 checks. On 1c67239a it
  fails first at `snap.ctl.droneStopped`.
- **R2-N4 fixed:** `leak.test.mjs` now runs a stopped state. `ctl.droneStopped` is the song id in snap and ctl
  frames at both tiers, it goes back to null after a phone's `droneOn`, the ctl's keys stay the same, and no frame
  leaks anything.
- **R2-N3, open:** the sound that comes back can be stale on the phone and in v6.
  - The phone's v6 drone tile never learns the stopped sound. `remoteEvent` sends phones `{type:'panic'}` only, so
    a trusted phone with a stale last source sends `droneOn` and then writes that stale sound.
  - The v6 sidebar's listener exists only while the drone module is mounted.

  Both are rare. A possible fix is to add `mode` to `ACTION_DETAIL.panic` when `drone === 'stopped'`, and to keep
  the v6 "last source" outside the module mount.

### Gates, round 2

- `panic2-skeptic.test.mjs` 4/4 and `panic2.test.mjs` 5/5.
- `node test/phase1/shell/run.mjs --only unit`: 509/509.
- `node --test 'test/unit/remote/*.test.mjs'`: 199 pass, 5 skipped, 0 fail. This run used the main checkout's
  `node_modules`, linked in for the run and not committed.
- remote-full (browser): 49/49.
- remote (browser): 29/30. The failure is "zero console errors": one `net::ERR_EMPTY_RESPONSE` on `/api/cmd` in
  the N1 burst test ("PANIC right after a burst of taps … a 429 is retried").
  - It failed in 2 runs, and also with e81f489a's `controller.js` swapped back in.
  - The same suite passed 30/30 on e81f489a earlier today.
  - So it doesn't come from this change. The suite's server side probably changed under this Mac meanwhile; not
    investigated further.
- Ports 8437 and 8438 were free before each run, and no server was left running.

## Not verified / open

- **Not tried on the Mac app with the 2.0 core:** no native build in this light lane. The bridge engine gets the
  same `drone.configure {mode:'off'}` the ON tile sends today, so the fade is the core's existing drone fade. Also
  not tried: the real ⌃⌥⌘P, the popover and a phone. MAC_CHECK item 13 now asks for this.
- **"Save as scene" while the drone is stopped** saves what is heard, which is drone off.
- **The Mac app's page-reload PANIC** (`RigHost` `play panic` straight to the core) is unchanged and doesn't count
  toward a double press.
- **The 80 ms and 1500 ms values are reasoned, not measured** on Ryan's footswitch.
- **The real gap between the S1 copies** on a loaded WKWebView isn't measured. With the fix it no longer matters.
- **Whether a held ⌃⌥⌘P (Carbon global hotkey) auto-repeats** is unverified. If it does, holding it would count as a
  double.
