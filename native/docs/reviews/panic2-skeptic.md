# PANIC2 skeptic review (lane-panic2 @ 1c67239a)

**Verdict: MERGE AFTER FIXES.** The Mac-side core is right. A single PANIC is unchanged, the fade is the ON tile's
own path, there's no engine change, and the lane's tests really fail on the base. Two live-service holes need fixing
first. Both are on the phone side: one phone tap can count as a double (S1), and the full remote never hears about
the stop, so the phone's Drone tile can't bring the drone back (S2).

Proofs: `test/phase1/shell/panic2-skeptic.test.mjs`. It's uncommitted, and all 3 tests fail on 1c67239a. The test
runner picks it up, so `node test/phase1/shell/run.mjs --only unit` shows 505/508 while the file is there. Delete it,
or turn it into the fix's tests, before merging.

## What I checked and found sound

- **Fade / engine.** `panicDroneOff` → `applySongLevel(live(applied), from, false)` → `applyDrone` →
  `drone.configure({...d, mode:'off'})`. This is the same call the ON tile's `store.set` → `applyDiff` →
  `applySongLevel(b, a, false)` makes, so the drone gets the same fade. `git show --stat` touches only
  `app/js/controller.js` under `app/`, so `app/js/engine` is unchanged.
- **One PANIC is unchanged.** `secondPanic()` only arms `panicAt`. The engine calls and the event are today's
  (test 1).
- **Every Mac-side source reaches the same `panic()`:**
  - Perform button (perform.js:833) and v6 button (v6/bottom.js:69).
  - v6 learn mode (learn-mode.js:257). The capture listeners swallow the click, so a tap panics once.
  - Esc / ⌘. (controller.js:2062, 2109).
  - "Esc always panics" (main.js:810). It `preventDefault`s, so the controller's own Esc stands down: one PANIC.
  - Menu (`onMenu` → 4097).
  - Learned MIDI (`triggerButton` 1777).
  - Bus / popover / tray / ⌃⌥⌘P (`runCommand` 4834; native-shell/60-hotkeys.js:117, global-hotkeys.js:93).
  - Remote (`handleRemoteCommand`).

  ⌘. on the native Mac app doesn't fire twice: `menuOwnsShortcuts` is set (RigMenus.swift:9-14), the page's handler
  returns (controller.js:2057), and repeats are dropped (RigMenus N1). Only the RigHost page-reload `play panic`
  bypasses `panic()`, and that's correct: it isn't a press.
- **v1 basic phone.** It runs an id once (remote_service.cpp:409-418) and folds same-turn copies (`panicQueued_`,
  :455-460). Its retries can't double-count.
- **Event shape.** Every `action` listener checks `detail.type === 'panic'` and nothing else:
  - perform.js:1900
  - v6/perform.js:621
  - v6/left.js:113
  - v6/edit/bottom.js:177

  `remoteEvent` rebuilds panic's detail as `{}` (remote-host.js:195, 206), so phones never see `drone`. The new
  shape is safe.
- **The tests fail for the right reason.** I copied the base `controller.js` (d3064b82), with only the two constants
  appended, into a scratch tree and ran the lane's file: 0/5. Each failure is a behaviour assertion (`expected: 1,
  actual: 0` drone-off calls; `expected 'off', actual 'synth'`), not an import error. All 5 tests use the injected
  `now`, with no sleeps.
- **On the branch:** `panic2.test.mjs` passes 5/5. `run.mjs --only unit` passes 505 of 508; the 3 failures are my
  proof file.

## Findings

### S1: one phone PANIC can stop the drone (the server's S3-2 trailing copy)

The full-remote server hands one PANIC to the page twice by design:

- remote_server.cpp:738-758: the PANIC goes out first, then the batch that was queued before it, then
  `kPanicAgain` = `{"t":"cmd","cmd":"panic"}` (no id, :37-38).
- The copy is sent whenever any device's forwarded message (op / act / cmd / get) sat in the same server turn ahead
  of the PANIC. A band member's fader drag, or the phone's own Drone-on just before PANIC, is enough. This is
  exactly S3-2's case.
- RigBus.swift:504-506 delivers each message as its own `evaluateJavaScript` task.
- remote-host.js:1052-1072 runs every PANIC ("PANIC always runs", never deduped).

So the gap between the two copies is the page time spent on the messages in between, plus any frame or timer the
WebView runs between those tasks. Each op does a synchronous `store.flush` and re-render (remote-host.js:1117). If
that adds up to 80 ms or more, which is likely on a page busy enough to need a PANIC, `secondPanic()` counts the copy
as a second press. One tap on a phone then fades out the drone. That breaks "a single PANIC must stay exactly as
today".

Proof: `panic2-skeptic.test.mjs` "S1". A phone `cmd panic` (with id), then 120 ms, then the id-less copy → one
`drone.configure {mode:'off'}` (expected 0).

Fix: the phone page always sends an id (full/transport.js:4, "PANIC too"), so the id-less copy can be marked.
remote-host can pass a "repeat" flag for an id-less device `cmd panic`, for example `handleRemoteCommand(cmd, tier,
{repeat:true})` → `panic({count:false})`. The PANIC still runs, but it neither counts nor arms `panicAt`. The N4-2
owed PANIC is id-less too. Not counting it errs toward a single PANIC, which is the safe side.

### S2: the full remote (v6 views on the phone) shows the drone ON, and its Drone tile can't bring it back

LANE / CONTRACT_CHANGES say "`menuBarState().droneOn` is false, so the popover and the phone show the drone off".
That holds for the popover and the **basic** phone only, which both read the bus state. The full remote renders the
v6 Drone tile from `remote-controller.scenes.view(song)`, which is the mirrored library song with the playing scene
applied (app/remote/full/remote-controller.js:182-186). The `ctl` feed carries no drone or stop state
(remote-host.js:597-624). After a double PANIC, the phone's tile shows **ON** while the Mac's shows off. What a tap
does then depends on the tier:

- **Control tier.** `controlWrite` sends `droneOff` when the tile goes "off" (app/remote/full/main.js:65-69). On the
  Mac, `droneToggle {on:false}` sees the live drone already off and does nothing (controller.js:4849). The mirror
  doesn't change, so the tile still shows ON, and every tap sends `droneOff` again. The phone can't turn the drone
  back on.
- **Trusted tier.**
  - The first tap writes `songs.<id>.drone.mode = 'off'` through `store.set`. This is a real library edit, which
    the lane's design exists to avoid.
  - The second tap writes `'synth'`.
  - That write bypasses `adjustScene`, so `panicDroneId` stays set and `live()` keeps the drone off.
  - Result: the song says on, the phone shows ON, the Mac's tile shows off, and nothing plays until the Mac's tile is
    tapped or the song changes.

Proofs (`panic2-skeptic.test.mjs`):

- "S2": the snapshot's `lib` drone.mode is `'synth'` after a double PANIC.
- "S2b": `store.set` off then synth → 0 drone-on calls (expected 1).

The release notes ("tap it (or the phone's Drone) to bring it back", release-notes-2.0.md:318-321) are wrong for the
full remote.

Fix:

1. Lift the stop on any store write of the applied song's `drone.mode` (in `onStore` / `applyDiff`, when
   `prev.drone.mode !== next.drone.mode`). This also closes the lane's own "not covered" item (an import, a trusted
   raw `set`).
2. Put the stop in the `ctl` (for example `droneStopped: <songId>`) and overlay it in `remote-controller.scenes.view`.
   The phone's tile then shows off, and a tap sends `droneOn` or writes the sound, which (1) or `adjustScene` lifts.

Add a remote-full check to MAC_CHECK item 13.

### N1: the 80 ms "same press" rule doesn't cover a footswitch's release bounce

The 80 ms guard is measured from the counted press. A momentary CC switch (127 / 0) that bounces on **release**
sends 0→127→0 one press-length later (100–300 ms). `triggerButton` treats that as a new press (controller.js:1766,
`!pressed || prev`), so one stomp can stop the drone. Most controllers debounce in firmware, so this is
unverified on Ryan's hardware. The LANE / CONTRACT text claims bounce coverage it only has for press bounce.

Options: debounce a learned PANIC control from its last release (for example, ignore a press under 80 ms after a
release), or say so in MAC_CHECK ("stomp once, check the drone keeps going").

### N2: Electron's ⌘. menu accelerator on a held key (not the 2.0 Mac app)

main.js:561 `sendMenu('panic')` has no repeat guard. AppKit repeats menu key equivalents while the key is held, so
the first auto-repeat (about 250–500 ms) would count as a second press. The native app guards this (RigMenus N1);
Electron doesn't. Only matters if Electron still ships. Unverified.

### N3: a scene that turns the drone on stays silent after a stop

By design, the stop survives scene steps (test 5). A snapshot whose whole point is "pads in for the bridge" (a
different `drone.mode`) stays silent until someone taps the ON tile. That's defensible, but it's a behaviour Ryan
didn't ask for. Worth one line in the release notes, or a question to Ryan.

### N4: "Save as scene" while stopped saves the drone off

`saveScene` captures `live(cur)` (controller.js:1048). That matches what's shown (the tile is off), so I accept it
as WYSIWYG. The catch is an **Update** of an existing scene during the stop: it silently writes `drone.mode: 'off'`
into that scene for every later service. Consider capturing from the overlay-free song for `drone.mode`, or a toast.
Either way, record the decision.

### N5: the ON tile after a stop can pick a stale sound

The v6 / Perform tile's `setOn(true)` asks for `lastSourceOf(s) || droneOnMode(snapshot)` (v6/sidebar/drone.js:204;
perform.js:1075). PANIC doesn't update the tile's `last`. If this song's tile was last turned off while on a
different sound, the lift plays the song's sound, and then the view writes the old sound into the song
(`adjustScene` returns false for a different value). It's rare, but it's a song edit plus a sound change. The view
could record `last` from the `{type:'panic', drone:'stopped'}` event.

### N6: a double PANIC during a song load, and Revert

- If the double PANIC lands while the next song is loading (`targetId !== appliedId`), it stops the outgoing song's
  drone. The commit then clears the stop and the new song's drone starts a moment later. That matches the stated
  rule ("any song commit"), but it's surprising after an emergency press.
- Revert leaves the stop in place. Both should be in LANE "not covered".

### N7: the remote-mac.js load queue folds a real double

While remote-host is loading, queued messages are delivered in one synchronous loop (remote-mac.js:277). A phone's
real double PANIC in that window arrives about 0 ms apart and counts as one press. This errs toward a single PANIC,
so it's safe. Note it only.

## Docs

- Release notes, PANIC bullet: "tap it (or the phone's Drone)" is wrong for the full remote (S2). After the fixes the
  wording is fine. "Within 1.5 seconds" matches `PANIC2_WINDOW_MS` (inclusive).
- MAC_CHECK item 13: accurate for the Mac. It should add the full-remote phone (tile shows off, a tap brings the
  drone back, the song isn't edited) and one single-stomp footswitch check (N1).
- LANE / CONTRACT_CHANGES: the "phone shows the drone off" claim needs the basic/full split (S2). The "bounce"
  rationale covers press bounce only (N1).

## Not verified

- The real gap between the S1 copies on a Mac mini WKWebView under load. The proof injects 120 ms. How often the
  gap reaches 80 ms or more in a service is unmeasured.
- Whether Carbon global hotkeys (⌃⌥⌘P) auto-repeat when held. I believe they fire once per press. If they repeat, a
  held ⌃⌥⌘P would count as a double, the same way as N2.
- Ryan's footswitch release bounce (N1).
- No browser, Electron or native-app run in this review (only the node tests listed above). I didn't check whether
  the Chromium fallback's "button then Esc" mix really panics twice: in Chromium the clicked button may keep focus,
  so the first Esc only blurs it (main.js:1079-1083). The lane's Playwright check says it does, so I didn't re-check.
- Library import and undo paths beyond reading `applySong` / `applyDiff`.

## Round 2 (lane-panic2 @ e81f489a)

**Verdict: MERGE.** S1 and S2 are fixed, and I found no new S. The nits below can go to BACKLOG or into a follow-up.

### S1: fixed, and a real second press isn't swallowed

The rule is that a PANIC without an id is a repeat (`panic({count:false})`, remote-host.js:1113-1118). I checked
that only server copies reach that rule:

- **Full-remote page.** Every PANIC goes through `transport.request`, which always adds an id (full/transport.js:
  335-340). That covers the PANIC button, ⌘. and Esc (layout.js → `controller.panic` → `cmd('panic')`).
  `transport.send` (no id) is used only for `trust` and `sub`.
- **Native server.** `panicJson` keeps the client's id (remote_server.cpp:140-148). Only `kPanicAgain` (the S3-2
  trailing copy) and the N4-2 owed PANIC are id-less.
- **Owed PANIC.** It exists only after the PANIC bucket refuses (5/s, burst 10; remote_v2.h:45). A real double tap
  never reaches it.
- **remote-mac.js.** Its queue keeps messages as they were sent.
- **Basic (v1) remote.** It never reaches remote-host: v1 sockets go through `svc_.command` → the bus
  (remote_server.cpp:1909-1930) → `runCommand` with no repeat flag. They still count, which is right: v1 dedupes by
  id and folds same-turn copies.
- **`act panic` vs `cmd panic`.** Both forms are handled the same way (`prepareAction` / `runCmd` with
  `panic && !id`).
- **Mac-side sources.** None of them pass `count:false`.

The fix test covers all of this:

- the copy at 120 ms;
- an id-less copy followed by a real press 400 ms later (one press);
- `act panic` without an id;
- a real two-id double tap with the copy between the two presses (the drone stops).

### S2: fixed, and the phone gains no new power

- **Tiers.** At every tier the phone's take now sends `cmd droneOn`. That is D34's own command, which a control
  device already sent for its ON tile (full/main.js `controlWrite`). D49 / D52 lock rules are unchanged: under Lock a
  control or charts device's `droneOn` is refused 'locked', as before.
- **Mac-only list.** Nothing on the R9 Mac-only list (import / restore / backups) is touched.
- **ctl.** `ctl.droneStopped` is a song id, the same kind of data the library mirror and `ctl.songs` already send to
  every tier (`str(…, 200)`). It adds about 20 bytes to each ctl / snap (`"droneStopped":null`). The size change is
  negligible.
- **Store writes.** The `applyDiff` lift happens only on a change of the stopped song's own `drone.mode`. I found no
  automatic writer of `drone.mode` in controller.js or store.js. The only one is `droneToggle`'s fallback, which is a
  turn-on anyway.

### N5 / N2

- **N5.** All `action` listeners are fine with `{type, drone, id, mode}`:
  - perform.js:1897
  - v6/perform.js:619
  - v6/left.js:110
  - v6/edit/bottom.js:175
  - v6/sidebar/drone.js:292
  - edit/shell.js:316

  `remoteEvent` still sends panic as `{}` (remote-host.js:195), so phones never get `id` / `mode`.
- **N2.** `before-input-event` with `preventDefault` stops the menu accelerator, per Electron's documentation, and the
  `IS_MAC` / `meta` / `control` split is right. No test covers it (see Unverified).

### Fix tests on 1c67239a

I ran them in a scratch tree from `git archive 1c67239a` with the new test files: S1, S2 and S2b fail, and
panic2.test 1 fails on the new event shape.

- S1 fails on the drone-off count (`expected 0, actual 1`).
- S2b fails on the drone playing again (`expected 1, actual 0`).
- S2's **first** failing assertion is the N5 event shape (`id` / `mode` missing). With that one line removed, S2
  still fails on 1c67239a, at `snap.ctl.droneStopped` (`undefined` vs the song id). So it fails for the right reason
  too (R2-N1).

On e81f489a:

- `panic2.test` and `panic2-skeptic.test`: 8/8.
- `run.mjs --only unit`: 508/508.
- `test/unit/remote/*.test.mjs`: 180 pass, 5 skipped (no rig-remote-dev), 2 fail. Both failures are
  `full-page.test` and `full-views.test`, which can't load `acorn` because this worktree has no `node_modules`. In a
  scratch tree with the main checkout's `node_modules` they pass 18/18.

### New nits

- **R2-N1.** The S2 test checks the N5 event shape before the S2 behaviour, so on the base it stops at N5 first.
  Move the event assertion into its own test, or after the `droneStopped` checks.
- **R2-N2. Turning the drone on can write a scene's sound into the song.** This happens on the bus or remote
  `droneOn` / `droneToggle` path, and on the full remote's take, which sends `droneOn` (controller.js:4864-4879).
  `lastDroneOnMode` is the sound the double PANIC stopped. If a snapshot that holds a different sound was playing,
  and the player then steps to a snapshot that doesn't hold the drone, `adjustScene` lifts the stop. The live sound
  is now the song's own, which isn't the one asked for, so it falls through and `droneToggle` runs
  `store.set(songs.<id>.drone.mode, <the scene's sound>)`.
  - Probe in the scratchpad, not in the worktree: snapshot 0 holds 'files', the song is 'synth', double PANIC in
    snapshot 0, `scenes.go(null)`, then a control phone's `droneToggle {on:true}` → the song's `drone.mode` becomes
    'files'.
  - It's a library edit in a rare setup, but it's the edit the lane set out to avoid.
  - Fix: in `droneToggle`, when the drone is stopped (`panicDroneId === song.id`), call `liftPanicDrone()` and stop
    there.
- **R2-N3. N5 doesn't fully reach two places.**
  - The phone's v6 tile `last` is never updated, because `remoteEvent` strips `id` / `mode`. A stale last source on
    a trusted phone gives `droneOn` plus a write of that stale sound (round 1's N5, on the phone).
  - The v6 sidebar's listener only exists while the drone module is mounted.

  Both are rare. Possible fix: add `mode` to `ACTION_DETAIL.panic` when `drone === 'stopped'`.
- **R2-N4.** `test/unit/remote/leak.test.mjs` never runs with a non-null `droneStopped`. That's no new leak class
  (it's a song id), but one stopped-state frame there would pin the field's shape.

### Unverified (round 2)

- Electron N2: no Electron run.
- The full remote on a real phone, and the Mac app: no native or browser suites were run this round.
