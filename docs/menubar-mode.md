# Menu-bar mode ("keep it on in the background") — contract v1

Ryan's ask: like *Macs Fan Control*: the app can live in the menu bar with low resource use; one set of 2–3
**modes** you switch between from the menu bar (or a tiny popover); modes are edited in the main app; a few settings
live there too; the main app is one click away.

## Definitions
- **Mode** = a song from the library. The **menu-bar set** is a setlist chosen in Settings (`settings.menuBarSetlistId`);
  if unset, the first 3 songs of the current setlist. The popover shows at most 6.
- **Low-resource mode** (`settings.lowResource`, also auto-on while the main window is hidden; an open popover does not
  count as visible, lowres2-critic R2):
  pin only the current song (no neighbour preload); stop all meters/analyser reads and rAF loops in hidden views;
  reverb units capped to the ones in use (no idle-IR warming); drone files keep streaming; audio quality unchanged.
  Target: idle CPU < 1 % of one core, RSS growth 0.
  lowres2: a sounding **synth** drone is **frozen** (rendered offline once into a seamless 20 s loop with its reverb,
  played from one buffer; the live voices stop and the reverb sleeps; re-rendered when its key/sound changes).
  lowres2-critic: the last loop is kept, so off → on with nothing changed (popover opened and closed) renders nothing
  (back on within the thaw's 1.5 s lead keeps the loop playing untouched); one render at a time; a same-voicing
  re-render swaps in step with the playing loop (linear crossfade, no beating).
- **Audio sleep** (lowres2, **low-resource mode only** — lowres2-scope, Ryan 2026-09-30): while low-resource is on,
  after `settings.audioSleepSec` (30 s, counted from the later of the last input and low-resource turning on; 0 =
  never; no Settings UI) with nothing to play and no input (a held sustain pedal counts as input in progress), the
  AudioContext is suspended (150 ms fade first); the first input wakes it (60 ms fade in; a note that woke it is
  queued and played, not lost). Leaving low-resource wakes it at once. In normal play the context never sleeps and
  the drone is never frozen. Status `audio: "asleep"`.
- **The popover is not the main window** (lowres2-critic R2): opening it must not end low-resource. Its `hello` is
  not input (no wake, no thaw); only a real command (mode, drone, master, record, …) wakes the audio. Electron main
  reports the popover as rig menu ids `popoverShown` / `popoverHidden` (status only), never as `windowShown` /
  `rig:window-visible`.

## Processes and the bus
Audio lives in the MAIN WINDOW renderer (hidden, never destroyed while the app runs: on macOS closing the window hides it;
Quit is explicit from the tray/menu/⌘Q). The popover is a SEPARATE renderer (`app/mini.html`) and has no audio; it talks
to the main renderer through a bus:

```
main renderer  ──publish(state)──▶  bus  ──▶ popover(s) + Electron main (for the Tray menu)
popover        ──command(cmd)────▶  bus  ──▶ main renderer (controller executes)
```
`app/js/shared/bus.js` (CLOUD) — one API, two transports:
- Electron: `window.rig.busPublish(json)` / `window.rig.onBusCommand(cb)` in the main renderer; `window.rig.miniSubscribe(cb)` /
  `window.rig.miniCommand(json)` in the popover; Electron main relays (and reads `state` to rebuild the Tray menu).
- Browser fallback: `BroadcastChannel('rig-bus')` between the main tab and a small `mini.html` tab/window — same messages,
  so the popover UI and its Playwright tests run on Linux too.

### Messages (JSON, all fields required unless noted)
`state` (published on every change, throttled ≤ 4/s, and on `hello`):
```json
{ "v":1, "current": {"id":"…","name":"Sunday Pad + Piano","key":"D"}, "modes":[{"id":"…","name":"…","key":"D","index":0}],
  "master": 0.5, "masterDb": -6.0, "droneOn": true, "droneKey": "D", "audio": "running|stalled|suspended|asleep",
  "latencyMs": 12, "midi": {"connected": true, "name": "Keystation 49es"}, "lowResource": false, "recording": false,
  "windowVisible": true, "memoryMB": 417 }
```
Optional in `state` (mini-theme, 2026-09-29; `v` stays 1): `"theme": "daylight-day"`, the applied theme id (non-empty
string). The popover follows it when present and different (an unknown id resolves to the default, as in the app);
absent, it follows the `localStorage['worship-rig.theme']` mirror alone (its `storage` event, plus a re-read on show /
focus). Nothing publishes it yet; the main renderer's publisher may add it.
`audio: "asleep"` (lowres2, still v 1): the main renderer suspended its AudioContext on purpose — nothing to play (no
voices, drone off or a frozen drone at level 0, not recording) and no input for `settings.audioSleepSec` (default 30 s,
0 = never; low-resource mode only). Any input wakes it: a MIDI message or hot-plug, a key, a pointer/wheel anywhere
in the app, and every bus command **except `hello`** (lowres2-critic R2: a popover opening leaves it asleep and the
drone frozen); leaving low-resource wakes it too. Show it as a calm state ("Audio asleep — play a note or press a
key to wake"), not as a fault.

`command` (popover/tray → main renderer): `{ "v":1, "type": "hello" | "selectMode" (id) | "nextMode" | "prevMode" | "panic" |
"fadeOutAll" | "master" (value 0..2) | "droneToggle" | "droneKey" (pc 0..11) | "lowResource" (on: bool) | "openMain" |
"record" (on: bool) | "nextScene" | "prevScene" | "nextSong" | "prevSong" }` — `openMain` is handled by Electron main (show + focus the window);
everything else by the controller. `nextScene` / `prevScene` (v11-scenes, still v 1) step the current song's scenes
(own levels → 1 → 2 → 3 → 1 / back to the own levels); a song without scenes ignores them. The state then carries
the optional `scene: {n, count}` (only while the song has scenes; `n` 0-based, null = the song's own levels).

Remote lane (D45, 2026-11-28; `v` stays 1; native/docs/lanes/REMOTE.md), all optional:
- `state.scene.name`: the playing snapshot's name (D25, ≤ 40 code points); absent while none plays or it has no name.
- `state.locked`: Perform Lock (`settings.performLock`). The controller always sends it.
- `command.via`: only `'remote'`, set by the native relay for the browser remote's commands, never by a page. The
  controller then accepts only `prevSong`, `nextSong`, `prevScene`, `nextScene`, `panic` and `droneToggle`, and under
  Lock only `panic` (refusals emit `bus-refused`); bus.js does not answer a `hello` that carries it.
- `droneToggle.on` (boolean): set the drone on / off instead of flipping it (already there = nothing). The remote
  always sends it, so a doubled or retried press can't flip the drone twice.

MIDIFB (2.0.2; `v` stays 1), optional: `state.midi.fallback` (boolean). The controller sends `true` only while Rig
listens to every port because no keyboard is picked (the all-ports fallback, e.g. only an IAC bus); `name` is then the
port(s) listened to. The popover's status line then says "Listening: <name>", as the main lamp does. Older readers
ignore it; any other value than a boolean fails validation (`midi.fallback`, in bus.js and rig_bus alike).
`nextSong` / `prevSong` (v11-decisions, still v 1; sent by the global hotkeys) step the current setlist (else the
library) exactly like Perform's → / ← and the footswitch: the same gapless switch, and the first / last song is the
end (no wrap). `nextMode` / `prevMode` stay the popover's and the Tray's ‹ › through the menu-bar modes (wrapping).

## Ownership (parallel build)
| Piece | Owner | Files |
|---|---|---|
| Tray icon (template image, mono), tray menu built from `state` (current mode ✓, modes radio, Panic, Open Worship Rig, Low-resource toggle, Quit), popover `BrowserWindow` (frameless, 320×440, anchored under the tray icon, hides on blur), hide-on-close, `app.dock.hide()` while in menu-bar mode (`settings.menuBarMode` mirrored to main via IPC), "Open at login" (`app.setLoginItemSettings`), IPC relay for the bus, `RIG_SELFTEST` hooks for tray state | **LOCAL** | `main.js`, `preload.js` (add `busPublish/onBusCommand/miniSubscribe/miniCommand/setMenuBarMode/getMenuBarState`), `test/phase1/shell/electron.boot.mjs` (tray self-test), `README.md` |
| `shared/bus.js` (transport abstraction + message validation), controller: `controller.modes` (list/select/next/prev from the menu-bar set), `controller.setLowResource(on)`, state publishing, command handling; engine low-resource hooks (`engine.setLowResource(on)`: pin policy 'current-only', skip idle IR warming, pause slotLevel taps); store: `settings.menuBarSetlistId`, `settings.lowResource`, `settings.menuBarMode` | **CLOUD A** | `app/js/shared/bus.js`, `controller.js`, `engine/audio.js`, `store.js`, `shared/params.js`? (no), tests in `test/phase1/shell/` + `test/phase1/engine/` |
| Popover UI `app/mini.html` + `app/js/views/mini.js` + `app/mini.css`: big current-mode name + key, 2–6 mode buttons (colour = slot 0 colour of the song? no — neutral, current highlighted), Prev/Next, master fader (relative drag), drone on/off + key, Panic (hold), Open Worship Rig, low-resource toggle, status line (audio/MIDI/latency); works in Electron popover and in a 320×440 browser window; keyboard accessible; Settings section in the main app: "Menu bar" (enable menu-bar mode, choose the set, open at login, low-resource) — settings.js | **CLOUD B** | `app/mini.html`, `app/mini.css`, `app/js/views/mini.js`, `app/js/views/settings.js` (new section), `app/js/main.js` (renderer: publish hidden-state, react to lowResource: stop meters), tests `test/phase2/mini/**` (Playwright with two pages over BroadcastChannel) |

Low-resource must be observable: `engine._debugStats()` gains `lowResource:true`, `slotLevelTaps:0`; controller status
`memory.mode:'current-only'`. Cloud tests assert taps = 0 and pins = current only; local measures CPU on the Mac.

## A plugin that plays (2.6, D81; the native Mac app)
While a plugin plays by itself the popover opens on that plugin's card, with a switch **Songs** / the plugin at the top. The
cards don't travel on this bus: Swift pushes them (`rig.miniPluginSubscribe`) and takes the user's input (`rig.miniPlugin`).
CONTRACT_CHANGES "## PLUGCARD (2.6)" has the messages.

## Not in v1
Global hotkeys (done in v1.1, below), Touch Bar, a Windows/Linux tray (Electron supports it; test later), multiple
menu-bar sets.

## Electron side: as built (LOCAL, branch `menubar-local`)

**Files.** `main.js` (section "menu-bar mode"), `preload.js` (bus methods on `window.rig`), `build/trayTemplate.png`
(22×22) + `build/trayTemplate@2x.png` (44×44) from `build/trayTemplate.svg` via `node build/make-tray-icon.mjs`
(no deps; main.js also embeds the PNGs, because electron-builder `files` does not ship `build/`), `app/mini.html`
(**placeholder**, see below), `test/phase1/shell/electron.boot.mjs` (menu-bar self-test assertions).

**`window.rig` (preload.js).** All messages are JSON **strings** (`{"v":1,…}`), exactly as in "Messages" above.

| method | who | what |
|---|---|---|
| `busPublish(stateJson)` → `Promise<{ok, seq}\|{error}>` | main renderer only | ≤ 64 KB; `v:1`, `modes` array of `{id, name}`, `current` null or `{id, name}` |
| `onBusCommand(cb)` → unsubscribe | main renderer | `cb(commandJson)`; never `openMain` (main.js handles it) |
| `miniSubscribe(cb)` → unsubscribe | popover | `cb(stateJson)` for every publish, plus the last one right away; in order (a stale "last state" reply never overwrites a newer push) |
| `miniCommand(commandJson)` → `Promise<{ok}\|{error}>` | popover (any page of ours) | ≤ 4 KB; type from the command list; `selectMode.id` string, `master.value` 0..2, `droneKey.pc` int 0..11, `lowResource.on` / `record.on` boolean |
| `setMenuBarMode(on)` → `Promise<MenuBarState>` | both | mirror of `settings.menuBarMode`; persisted in `<userData>/rig-shell.json`, so the tray exists before the renderer boots |
| `getMenuBarState()` → `Promise<MenuBarState>` | both | `{on, popoverOpen, loginItem, windowVisible, tray}` |
| `setLoginItem(on)` → `Promise<MenuBarState\|{error}>` | both | `app.setLoginItemSettings({openAtLogin, openAsHidden:true})`; packaged app only (from source it would register the bare Electron binary) |
| `onMenuBarState(cb)` → unsubscribe | both | pushes `MenuBarState` on every change (popover shown/hidden, window shown/hidden, mode, login item): the renderer's "window hidden and popover closed" low-resource trigger |

IPC channels: `rig:busPublish`, `rig:miniCommand`, `rig:miniLastState`, `rig:setMenuBarMode`, `rig:getMenuBarState`,
`rig:setLoginItem` (invoke; our origin only, like every `rig:*` handler) and `rig:busCommand`, `rig:miniState`,
`rig:menuBarState` (main → renderer). Invalid payloads resolve to `{error}` and never replace the last state.

**Window events (Rig menu channel).** While menu-bar mode is on, main.js sends `onMenu` ids `windowShown` /
`windowHidden` to the main renderer whenever its window is shown or hidden (hide-on-close, `openMain`, dock click,
minimise/restore, ⌘H), because with `backgroundThrottling:false` `visibilitychange` may never fire. Opening the
popover does not count as shown. `setMenuBarMode(true)` answers with the current one right away (the renderer is
listening by then); `setMenuBarMode(false)` sends `windowFollowDocument` (back to the document's own visibility).
IPC `rig:window-visible` (boolean) goes out on **every** visibility change of the main window, **whatever
menuBarMode is**: hide-on-close, `openMain`, dock click, window show/hide (covers ⌘H; on macOS these follow the
occlusion state), focus, minimise/restore. It is deduped, re-armed on page navigation, and sent once with the
current state on every `setMenuBarMode` call. Preload turns it into a DOM
`CustomEvent('rig:window-visible', {detail: {visible}})` on `window` (non-booleans ignored), which the controller maps
to `setWindowVisible`. The `rig:menu` ids stay gated on menu-bar mode. `backgroundThrottling` stays `false`.

**`setMenuBarMode(on)` is the source of truth.** The renderer calls it at start and on every change. It creates or
destroys the tray (the tray exists only while on), hides the dock icon while on with the window hidden and shows it
otherwise, and shows a hidden window when turned off. The `rig-shell.json` copy only lets the tray appear before the
renderer boots. `openMain` commands are handled by main.js (show, focus, dock icon) and never forwarded.

**Tray** (macOS only in v1). Left click toggles the popover; right click or ⌃/⌘-click opens the menu: "Now: <name>
(<key>)" (disabled), "Memory: N MB" (disabled; RSS of the main process + renderers from `app.getAppMetrics()`,
rounded to 5 MB, refreshed on each state publish), the modes as radio items (≤ 12), Previous, Next, Panic (all notes off), Low-resource mode
(checkbox), Open Worship Rig, Quit Worship Rig. The menu is rebuilt only when `current`, `modes`, `lowResource` or
the rounded memory change; the tooltip shows the current mode. Menu clicks send the same commands as the popover.

**Popover.** Frameless, transparent, 320×440, always on top (`pop-up-menu` level), on every Space; created on the
first tray click and then kept (hidden). Centred under the tray icon, 4 px below it, clamped to the display's work area
(`popoverBounds()`, exported). Hidden on blur, Esc, a second tray click and `openMain`. Loads
`http://127.0.0.1:<port>/mini.html` (same origin: localStorage and BroadcastChannel are shared). While hidden it gets
no state pushes; the newest state is sent when it is shown.

**Hide-on-close (macOS, menu-bar mode on).** Closing the window (red button, ⌘W) hides it, audio keeps running, the
dock icon goes away, and a library backup is still written (same `__rigShell.library()` path as a real close). The app
quits only from the tray, the app menu or ⌘Q (`before-quit` → `quitting`); quitting while hidden and recording shows
the window first, so the "recording in progress" sheet is visible. Dock click, second launch and `openMain` show and
focus the window and bring the dock icon back. `--hidden` (or a login-item launch; best effort, macOS 13+ deprecates
those flags) starts with the window hidden. Turning menu-bar mode off shows a hidden window again and removes the tray.

**Placeholder `app/mini.html`.** The server's CSP forbids inline scripts and LOCAL may not add files under `app/js`,
so the placeholder has no script. main.js `drivePlaceholder()` injects a small driver (miniSubscribe → text, three
buttons → miniCommand, `hello` on load) only into a page with `<meta name="rig-mini-placeholder">`, so the cloud's
real mini.html is never touched. The driver creates no bus; it only calls the preload methods. **Cloud: replace
the file with the real popover and delete `drivePlaceholder()`.** The self-test does not depend on the placeholder:
it calls `window.rig.miniSubscribe` / `miniCommand` in whatever `/mini.html` is served.

**Self-test (`RIG_SELFTEST=1`).** After the page's own checks, main.js runs `menubarSelftest()` and adds `menubar` to
the `RIG_SELFTEST` line: `tray`; the menu (labels, radio/checkbox state) after a fake state is published through
`window.rig.busPublish`; six rejected payloads; tray-menu clicks arriving through `onBusCommand`; the popover opened
through the tray-click path (URL, 320×440, state received, a command relayed, Esc, toggle: transitions
`show,hide,show,hide`); the window events (`windowShown` on enable, none while the popover opens, `windowHidden` on
hide, `windowShown` on `openMain`, `windowFollowDocument` on disable, tray gone after disable); and on macOS
hide-on-close (hidden, not destroyed, dock hidden, library backup written) + `openMain`. It runs on the shell fixture page only: a page with `window.__rig` (the real app, e.g. electron-full's
probe) gets `menubar: {skipped}`, so no fake state or command reaches a real controller. The boot test copies
`app/mini.*` into its fixture app dir and asserts all of it; the popover's console counts toward the zero-errors check.

**macOS caveat.** Window `show`/`hide`/`blur` events follow the occlusion state, so they don't fire while the screen is
locked; main.js does its popover bookkeeping in `showPopover`/`hidePopover` instead. Blur-to-hide and the real tray
click can only be checked by hand at an unlocked Mac.

**Tray hidden (L-30).** On a notch MacBook with a full menu bar macOS gives the status item no slot and parks it
(`tray.getBounds()` → `{x:0,y:0,width:38,height:22}` for the real app on macOS 26.4, or a rect below the display). The
tray still exists, so nothing errors; it is just invisible. `tray-visibility.js` `trayIsHidden(bounds, display)`
decides (no bounds, zero size, parked at the origin, below the display or left of it). main.js checks 500 ms and 3 s
after creating the tray, on display changes, on app activate and on every `notifyMenuBarState()`, and sends Rig menu
ids `trayHidden` / `trayShown` only on transitions that hold for 1 s. The renderer shows one toast per session and a
note in Settings › Menu bar. While hidden, the popover opens at the top-right of the work area of the display under
the pointer. The Rig menu always has "Show Worship Rig" and "Open menu-bar panel". `getMenuBarState()` reports
`trayHidden` and the raw `trayBounds`. What doesn't help: `tray.setTitle()`, re-creating the Tray (new items go
leftmost, nearest the notch), private APIs. The fix for the user is fewer Control Center items, or ⌘-dragging the icon
into view once (macOS remembers the position per bundle id). Self-test: `RIG_FAKE_TRAY_BOUNDS` (JSON rect, only with
`RIG_SELFTEST=1`) stands in for `tray.getBounds()`; see CONTRACT_CHANGES "## tray-hidden".

## Global hotkeys (v1.1, v11-electron)

Off by default. Settings › Menu bar › **Global shortcuts** ("Work in any app") turns them on and lists the five
actions with their combinations (seven since v11-scenes); click one, press the new keys (Esc cancels, Delete leaves it
without one).

v11-decisions (Ryan, 2026-11-03, checklist Q3): **Next song / Previous song** step the setlist's songs, the same path
as Perform's → / ← and the footswitch `nextSong` / `prevSong` (gapless switch; the setlist's ends stop, no wrap). They
were `nextMode` / `prevMode` ("Next mode" / "Previous mode") before; `normalizeHotkeys` reads a stored `nextMode` /
`prevMode` entry as `nextSong` / `prevSong` when the new id is absent (`LEGACY_HOTKEY_IDS`), so a saved combination or
a saved "none" carries over. The standard keys are unchanged. The Tray menu's Previous / Next and the popover's ‹ ›
still step the menu-bar modes.

| action (`settings.hotkeys.keys.<id>`) | standard keys | sends (bus command) |
|---|---|---|
| `nextSong` (was `nextMode`) | ⌃⌥⌘] `Control+Alt+Command+]` | `{type:'nextSong'}` |
| `prevSong` (was `prevMode`) | ⌃⌥⌘[ | `{type:'prevSong'}` |
| `panic` | ⌃⌥⌘P | `{type:'panic'}` |
| `masterUp` | ⌃⌥⌘= | `{type:'master', value}`: the last published `state.master` + 2 dB (from silence: −40 dB; ≤ 2) |
| `masterDown` | ⌃⌥⌘- | `{type:'master', value}`: − 2 dB; below −40 dB → 0 |
| `nextScene` (v11-scenes) | ⌃⌥⌘. | `{type:'nextScene'}` |
| `prevScene` (v11-scenes) | ⌃⌥⌘, | `{type:'prevScene'}` |

Not the arrows: Rectangle / Magnet take ⌃⌥⌘←/→. Two quick master presses step from the value sent last (the state
is throttled to ≤ 4/s); after 1.5 s the published state counts again.

- **Store**: `settings.hotkeys = {on, keys}` (optional, absent = off with the standard keys; set whole; normalised by
  `shared/hotkeys.js normalizeHotkeys`: every action, canonical accelerators, a duplicate keeps the first; device-local
  like `menuBarMode`). Settings refuses combinations with fewer than two of ⌃ ⌥ ⌘ (unless a function key) and a few
  macOS system ones (`acceleratorError`), and duplicates. Since v11-decisions (review R-4) the store's normaliser
  blanks such a value too, and main reports one that still arrives as `invalid` without registering it
  (`global-hotkeys.js isStrongAccelerator`).
- **Mirror**: `app/js/shell-mirror.js` → `window.rig.setHotkeys({on, keys})` at start and on every change.
- **Main** (`global-hotkeys.js`, wired in main.js): unregisters ours, then registers each with `globalShortcut`.
  Per-action state in `HotkeyStatus {on, paused, keys:{<id>:{accelerator, state}}}`: `ok`, `taken` (`register()`
  returned false; Settings: "Another app already uses this. Pick another."; on macOS `register()` returns true even
  when another app holds the combination (L11-3), so Settings › Menu bar says that macOS can't tell and offers
  press-to-test instead, below),
  `invalid` (Electron threw), `none`, `off`, `paused`. Pushed as `rig:hotkeyStatus` (`window.rig.onHotkeyStatus`).
  A press goes through `sendBusCommand`, exactly like a tray click; no engine path of its own (`nextSong` /
  `prevSong` are the controller's own song steps).
- **Recording** a combination pauses ours (`rig.pauseHotkeys(true/false)`), or our own combination would never reach
  the page. `<html data-hotkey-capture>` tells Settings' and main.js's Esc handlers to leave Esc to the recorder.
- **Press to test** (v11-hotkey-test, L11-3 follow-up: Ryan wants the user to find a clash themselves, since macOS
  won't report one). Each row whose combination main holds (`ok`) has a **Test** button, and a test also starts right
  after a recording. The row says "Press ⌃⌥⌘] in any app…"; Settings calls `rig.testHotkey(id, accelerator)` once
  main's status shows that combination registered (after a recording the new one arrives a moment later), and main
  puts that one id in test mode: its next press is sent to the page as `rig:hotkeyTest {id, accelerator,
  fired: true}` (`window.rig.onHotkeyTest`) and **swallowed**, so a test of Next song doesn't switch songs. The row
  says "Works". With nothing after 5 s (the view's timer, `shared/hotkeys.js HOTKEY_TEST_MS`) it says "Nothing came
  through. Another app may use this. Pick another." and calls `rig.cancelHotkeyTest()`. One test at a time (a second
  replaces the first); Esc (`<html data-hotkey-capture="test">`), a recording or closing Settings cancels it. Main
  ends test mode by itself after 10 s (`HOTKEY_TEST_SAFETY_MS`, the page may have gone away) and whenever the
  combination stops being registered (pause, off, a new one), then sends `{fired: false, reason}`. The state machine
  is `hotkeyTestStep` (pure, unit-tested); the `taken` state stays for a `register()` that really fails.
- **Released** on off, on main-window close, and on quit (`will-quit`: `globalShortcut.unregisterAll()`).
- **Self-test** (`RIG_SELFTEST=1`, `v11` in the JSON line): real registration with ⌃⌥⇧F9–F12,
  `RIG_FAKE_TAKEN_HOTKEY` makes one "taken", presses via the registrar's `fire()` (the function the accelerator
  callback calls), including a press under test (reported, no bus command) and a cancelled test.

## Native side: as built (2.0 Mac shell, lane N7)

Contract v1 is unchanged: the same messages, caps and ids as the Electron side above. What differs is how the native
Mac app (`native/apple`, WKWebView) carries them. Swift was written on Linux and is compiled only by CI `mac-check`.

**Files.** `native/apple/Sources/Shared/RigMenuBar.swift` (status item, its menu, the popover, the window, the Dock
icon, the pump), `RigLoginItem.swift` (SMAppService, the login launch), `RigBus.swift` (the one hub: local fan-out
and `localCommand`), `RigPower.swift` (`menubar` reason), `RigApp.swift` / `RigAppDelegate.swift` / `RigMenus.swift` /
`RigHost.swift` / `RigShellRouter.swift` (hooks). Page side: `app/js/native-shell/90-menubar.js` (main page) and
`app/js/native-mini/00-mini.js` (the popover's own document-start script). The relay's rules are
`app/js/shared/bus-relay.js`, a pure model of the Swift, tested under node against
`test/phase2/mini/fixtures/bus-messages.json` (`test/unit/native-shell/menubar.test.mjs`).

**`window.rig` on the main page (macOS only; the iPad has none, so Settings shows no menu-bar rows there).**
`setMenuBarMode(on)`, `getMenuBarState()`, `setLoginItem(on)`, `onMenuBarState(cb)` as in 1.x, plus
`getLoginItem()` → `{openAtLogin, status}` (what Settings › Open at login reads when Settings opens; 1.x's Settings
looked for that shape too). Non-booleans answer `{error:'expected a boolean'}` before reaching Swift.
`getMenuBarState()` is 1.x's `{on, popoverOpen, loginItem, windowVisible, tray, menuBarMode, windowDestroyed,
trayBounds, trayHidden}` plus `loginItemStatus` (`enabled` | `notRegistered` | `requiresApproval` | `notFound`).
`trayBounds` (the L-30 diagnostic) is the status item's window frame in AppKit screen coordinates: origin at the main
screen's bottom left, y up. 1.x's `tray.getBounds()` is top left, y down (y = main height - (y + height) here).
`busPublish` answers `{ok, seq}` like 1.x (it answered `{ok}` before N7).

**The popover's page.** `rig://app/mini.html` in a second WKWebView: the main view's website data store (so
localStorage, the theme mirror, is shared) and scheme handler, `inactiveSchedulingPolicy .throttle` (1.x let the
hidden popover throttle; a shown one is never inactive), and its own user content controller holding only
`app/js/native-mini/*.js` and a `rigShell` router for four methods (`miniCommand`, `miniLastState`, `getMenuBarState`,
`miniClose`), answering only the main frame of `rig://app`. It has no `rig` handler (it cannot reach the core) and no
`busPublish`. Its `window.rig` is `{isElectron:false, shell:'native', platform:'macos', mini:true, miniSubscribe,
miniCommand, getMenuBarState, onMenuBarState}`; `miniSubscribe` keeps preload.js's seq rule (a state is taken only
when its seq is newer than the last one that subscriber took; the last state is asked for on subscribe). Esc that the
page left alone (mini.js takes it while its key sheet is open) closes the popover. Only rig://app/mini.html loads in
it; http(s) links open in the browser; a WebContent crash reloads it (not after 3 in 60 s).

**The hub.** `RigBus` stays the one hub (REMOTE-FULL §4.16). Every valid publish still goes to the browser remote;
a publish that differs from the last one also bumps `seq` and goes to the status menu and, while the popover is on
screen, to the popover (`__rigShell.miniState(json, seq)`); a hidden popover gets the newest state when it is shown.
A state equal to the last one costs no seq and no push. Commands from the popover and the status menu go through
`RigBus.localCommand`: `rig_bus_check_command` (bus.js's rules, 4 KB), then a command carrying `via` is refused
(`via is set by the relay only`: the relay marks the browser remote's commands, a page never does), `openMain` is the
shell's (show + focus the window, Dock icon back), everything else goes to the page as `__rigShell.bus(json)`, the
same path the remote's commands take, and so to `rig.onBusCommand` and the controller.

**A hidden page (finding 9).** CI mac-check measured a hidden page's 100 ms timer at 6 of 20 ticks in 2 s. In
menu-bar mode the main page is usually hidden, so nothing here waits on one of its timers:
- commands go in by `evaluateJavaScript`, which a throttled page still runs at once;
- the page's leading-edge publish is a message (no timer); the trailing one that bus.js holds back for its 250 ms
  throttle is pulled by the shell: `__rigShell.busPump()` → `controller.publishState({immediate: true})` (not
  `force`), which now flushes a held send even when the state is unchanged and sends nothing when nothing is new. The
  shell pumps 50 ms and 300 ms after every local command, and every 250 ms while the popover is open, on its own run
  loop (`.common` mode);
- RigPower's `menubar` reason adds `.latencyCritical` to the app's activity only while the popover or the status menu
  is open or a command's pumps are due: those are the moments the shell's own timers carry the state. Not for the
  mode's whole life (as n5-skeptic N5 asked for the app's life): when nothing is open nothing of ours runs on a timer,
  and a hidden page's throttling is WebKit's, in the WebContent process, which no activity of the app reaches; that
  is why the two points above exist.
The self-test step `menubar-hidden` measures this with the main window closed and then ordered out, without the
runner's own activity (MAC_CHECK "Self-test").

**Status item and menu.** A square `NSStatusItem` with 1.x's `build/trayTemplate{,@2x}.png` (bundled by project.yml; a
template image, so it follows the menu bar's appearance; SF Symbol `pianokeys` if missing). Left click toggles the
popover; right click, ⌃-click or ⌘-click shows the menu. The menu is 1.x's `trayMenuTemplate`: "Now: <name>  (<key>)"
(or "Worship Rig is starting…" / "No song selected"), the modes (≤ 12, the current one checked),
Previous, Next, Panic (all notes off), Low-resource mode (checked when on), Open Worship Rig, Quit Worship Rig. It is
rebuilt only when what it shows changes, only while the mode is on, and never while it is open (a change waits until it
closes). Names are cut by grapheme cluster, and only C0 controls and DEL become spaces. No "Memory: N MB" line (Ryan,
2026-11-29: dropped from the native menu; the Electron tray above keeps 1.x's). Quit is `NSApp.terminate`: N5's quit path (the recording question, the last backup).

**Popover.** `NSPopover`, 320×440, `.transient` (an outside click closes it, as 1.x's hide on blur; a click on the
icon that just closed it does not reopen it, 0.3 s), under the icon; with the icon hidden (below) or the mode off
(Rig › Open menu-bar panel) it hangs from an invisible 1 pt window at the top right of the screen under the pointer;
one opened with the mode off drops its page when it closes.
NSPopover draws its own frame and arrow around mini.html's card (1.x's window was transparent). Shown / closed send
the menu ids `popoverShown` / `popoverHidden` (status only, never `windowShown`), in every mode, as 1.x.

**The window.** SwiftUI owns the main window and its delegate, so close-to-hide is SwiftUI's close: in menu-bar mode
the window closes (`rig:window-visible` false, `windowHidden`), `applicationShouldTerminateAfterLastWindowClosed`
says no (N5's `keepsRunningWithoutWindow`), the page and its web view stay in RigHost (audio is native and keeps
playing), a library backup is written as on a real close (M5; from the window's willClose, whatever its visibility
was), and the Dock icon goes (activation policy
`.accessory`). Open Worship Rig, `openMain`, a Dock click, a second launch and Rig › Show Worship Rig bring the Dock
icon back and open a window that takes the same web view (N5's `openWindow(id: "main")` path), or restore a
minimised one. The Dock icon goes only while the window is closed: a minimised window keeps its tile (1.x hid the
Dock icon on hide-to-menu-bar only). Turning the mode off removes the status item and the popover's page and opens a
closed window again. Window ids: `windowShown` / `windowHidden` while the mode is on (deduped; the current one, forced,
on every `setMenuBarMode(true)`), `windowFollowDocument` on `setMenuBarMode(false)`, and `rig:window-visible` sent
again (forced) on every `setMenuBarMode`. Quit from the status menu with the window closed, then Cancel at the
recording question: the window stays closed (1.x left a hidden window hidden).

**Persistence and launch.** The mode is kept in UserDefaults `rig.menuBarMode.v1` (1.x `rig-shell.json`), so the status
item comes up before the page boots; the page's `setMenuBarMode` at start is the truth. Open at login is
`SMAppService.mainApp.register()` / `unregister()`; when macOS answers `requiresApproval` (the user switched Worship Rig
off in System Settings › General › Login Items), System Settings opens there and the call answers the state with
`loginItemStatus: 'requiresApproval'`; Settings turns its switch off and says to allow Worship Rig there. A login launch
(`keyAELaunchedAsLogInItem` on the open-application event) or `--hidden`, with the mode on, closes the first window
once, so the app starts in the menu bar. Whether SMAppService launches still carry that event on an ad-hoc signed app is
[U] (MAC_CHECK step 4 item 22).

**Tray hidden (L-30).** `RigMenuBar.trayIsHidden(frame, screens)` is 1.x `tray-visibility.js`'s rule in AppKit
coordinates: hidden when the status item's window has no frame or an empty one, is parked at the origin (the main
screen's top left: the Apple menu is there, so a real item never is), or lies below or left of the screen it belongs
to; also when the item is not visible. An auto-hidden menu bar or a full-screen Space slides the item above the
screen's top: that is not hidden (n7-skeptic S2; test/unit/native-shell/menubar.test.mjs checks the rule against
1.x's on a grid of frames). Checked 0.5 s
and 3 s after the item is made, on screen changes, on app activation and on every menu-bar state change; `trayHidden`
/ `trayShown` go out only for a change that still holds 1 s later. Main.js's toast and Settings' note are unchanged.

**Low-resource** is the controller's, unchanged: menu-bar mode plus a hidden window turns it on; the popover opening
does not end it.

**Self-test** (`RIG_SELFTEST=1`, no status item, Dock or login-item changes, the setting never read or written):
`menubar`, `menubar-tray`, `menubar-hidden`, `menubar-latency` (not required), `login-item` (not required, read
only), `menubar-off`. See MAC_CHECK "Self-test".

## Native side: global shortcuts (2.0 Mac shell, lane N8)

The same feature as "Global hotkeys" above: the same seven actions, standard keys, settings, statuses
(`HotkeyStatus {on, paused, keys:{<id>:{accelerator, state}}}`), press-to-test and bus commands. What differs is
who does the registering. Swift was written on Linux and is compiled only by CI `mac-check`.

**Permissions: none.** Carbon `RegisterEventHotKey` needs no Accessibility, Input Monitoring or other prompt. It is
what Electron's `globalShortcut` uses on the Mac, so 1.x's behaviour carries over. `NSEvent` global monitors would
need Accessibility and can only watch a key, not take it.

**Files.** `app/js/native-shell/60-hotkeys.js` holds the page side: 1.x's state machine from `global-hotkeys.js`,
ported into the shell's document-start script, with its core on `__rigShell.hotkeysCore`.
`native/apple/Sources/Shared/RigHotkeys.swift` holds the OS side, a `RigShellFeature` with one method. RigHost
registers it, and its `pageDidCommit` and `webContentDidTerminate` call into it. `project.yml` links Carbon.

**The split.** The page decides everything 1.x's main did: off, none, paused, the R-4 rule, a repeated combination,
test mode with its 10 s safety, and the master step from the value sent last. One change makes one Swift call:

- `hotkeysApply {accs, doc}`: Swift unregisters every hot key it holds, then registers each accelerator in order.
  The reply is `{states: ['ok' | 'taken' | 'invalid', …], codes: [OSStatus…], held}`.
  - `eventHotKeyExistsErr` (−9878) gives `taken`. Any other failure, and anything Swift's own parser refuses, gives
    `invalid`. Swift checks the shape and R-4 again, because it never trusts the page.
  - The swap happens in one main-thread turn, so no press can see half of it.
  - The page runs one swap at a time, each with the newest config.
- `doc` is the document's token (`__rigShell.hotkeysDoc`). After a main-frame commit, Swift asks the new page for its
  token. If it is not the one that made the registrations, Swift lets them all go. This covers a reload and the crash
  page: a page that never mirrors its settings again cannot leave combinations taken system-wide. A WebContent crash
  lets them go at once, and quitting frees them with the process.

**A press.** The Carbon handler (`kEventHotKeyPressed`) runs on the main thread. RigHotkeys evaluates
`__rigShell.hotkey(acc)` in the page. evaluateJavaScript reaches a hidden, throttled page at once, as N7's commands do,
so presses work with the window closed in menu-bar mode.
- The page turns the press into the bus command and puts it into its own bus (`__rigShell.bus`, the path a remote or
  popover command takes), so `shared/bus.js` checks it again.
- It answers the command type, or `null` (unknown, swallowed by a test, no master yet). On a command, Swift runs N7's
  pumps (`RigBus.afterLocalCommand`), so the popover and the remote see the new state at once.
- The master keys step from the controller's current `menuBarState().master`, not from a published state.
- The Carbon handler is installed once per process and never removed. It reaches RigHotkeys only through a static
  weak reference, so no object pointer goes into Carbon.

**Keys are physical positions**, not the current layout's characters.
- Settings records a combination from `KeyboardEvent.code` (`shared/hotkeys.js acceleratorFromEvent`). WebKit derives
  that from the same virtual key code that RigHotkeys registers (`kVK_ANSI_*`). So the key you press when recording is
  the key that is registered, on every layout (German, French, Dvorak…). This is read from WebKit's code, not seen
  on a Mac yet: MAC_CHECK step 4 item 24 has a non-US layout check.
- Mapping through `UCKeyTranslate` would register whatever key types `]` now. On a German layout no key does (it is
  ⌥6), and the registered key would no longer match the one recorded.
- The cost: Settings shows the US name (⌃⌥⌘]) where the key cap says ü or +. 1.x did the same.
- F21–F24 and `Plus` have no Mac key and give `invalid`.

**1.x and 2.0 at once** (n8-skeptic N7). Both apps register the same standard combinations, and an imported library
brings `settings.hotkeys` with it, shortcuts on included. macOS reports neither app to the other, so with both running
every press acts in both: ⌃⌥⌘] steps the songs in 1.x and in 2.0. Quit 1.x (the migration steps already say to), or
turn its Global shortcuts off. `eventHotKeyExistsErr` does not cover this (it is about this process), so 2.0 cannot
detect it.

**What macOS reports.** As in 1.x (L11-3, L11-9), another app's registration of the same combination is not reported:
both apps get the press, and Settings' press-to-test is the way to find a clash. `eventHotKeyExistsErr` comes back
for a combination this process already holds; the self-test's `hotkeys-exists` records what each macOS does.
macOS 15.0–15.1 refused ⌥-only and ⌥⇧-only combinations (−9868, `invalid`). R-4 already needs two of ⌃ ⌥ ⌘ or a
function key, so only ⌥(⇧) plus a function key was affected. None of the app's own menu shortcuts (⌘. ⌘⇧F ⌘E ⌘R ⌘,
⌘⇧I) passes R-4, so a global shortcut can never take one; a unit test reads RigMenus' table to check this.

**Review fixes (n8-skeptic).**
- S1: the main page's router (`RigShellRouter.allowed`) answers only messages from rig://app's main frame, for every
  method. A subframe or another main-frame document (the crash page) gets `not allowed`. Every caller is the main
  page, because the shell scripts are injected into the main frame only.
- N1: a malformed swap (more than 16 entries, one over 80 characters, or not a string) lets go of the old keys before
  it answers `{error}`, so Swift never holds keys the page thinks are gone.
- N2: if the Carbon handler cannot be installed, the swap registers nothing and answers `{error}`. The page then
  shows every row as `invalid` ("This combination can't be used") and logs a warning.
- N3: one combination under two spellings (`Alt+Control+…` and `Control+Alt+…`, `Cmd` and `Command`, `Enter` and
  `Return`) is one combination, in the page (`comboKey`) and in Swift (the parsed `Combo`). The second is `invalid`
  and Carbon is never asked about it.
- N4: after a commit, a failed check of the page's token is asked once more, then the keys are kept. Only an answer
  that is not the owner's token lets them go.
- N8: keypad Enter is no longer recorded. `Return` is the main Return key's position, so a combination recorded on
  keypad Enter never fired from it. The recorder now ignores keypad Enter, as it ignores a modifier alone.

**Settings.** The Global shortcuts block in Settings › Mac › Menu bar mounts because `rig.setHotkeys` exists
(settings.js). n0-skeptic O2: `settings-mac.js isMacPlatform` takes the native shell's `'macos'` as well as Electron's
`'darwin'`, so the rows show ⌃⌥⌘ symbols and the "macOS can't tell" hint. The iPad has none of these members.

**Self-test** (`RIG_SELFTEST=1`), steps:
- `hotkeys`: parse cases; a Carbon register, released and registered again; then through the page: one swap
  (ok / ok / invalid from Swift / invalid from the page / none) holding two hot keys, a press reaching the page's
  bus, a press under test reaching only onHotkeyTest, the commit check keeping this document's keys, pause and off
  holding none.
- `hotkeys-exists` (not required).
- `hotkeys-synth` (not required): a real key press posted with CGEvent, only with `RIG_SELFTEST_SYNTH=1` (CI never
  sets it) and when `CGPreflightPostEventAccess` says the app may post events. It never asks.
- `hotkeys-frame` (not required): a hidden subframe's `hotkeysApply` is refused and registers nothing (S1).

See MAC_CHECK "Self-test".
