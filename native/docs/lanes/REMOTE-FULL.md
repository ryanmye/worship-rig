# Lane REMOTE-FULL: the full web remote, trust levels, keep-awake (D49; takes D30's iPhone-app slot)

Owner: the remote session (issue #1), which also owns N5 (menus, lifecycle, keep-awake) and N7 (menu-bar popover,
login item) per the orchestrator's split on #1 (comment 7238046736). This is the plan; status blocks go at the end.
Decisions made here are logged in DECISIONS.md as "(remote lane)" lines under D49.
Marks: **[C]** checked in this tree (v2-native at 5141761, origin at 9e58e73a for DECISIONS); **[U]** from memory or
inferred, not checked; **[E]** my estimate. File paths are repo-relative.

## 1. Goal

1. **One remote, a web page served by the Mac**, for phones, tablets and laptops. It runs the app's real views
   (`app/js/views/v6/**`) against a mirror of the Mac's library and controller. No engine and no sound on the remote.
2. **Everything convenient to edit remotely**: Perform, snapshots, drone, click, setlists, songs, every instrument
   slider and the instrument picker, effects, master, Easy Transpose, notes, charts (view, write, import), the Song
   bank. A module switcher jumps between them. What only makes sense at the Mac (audio device, MIDI, keyboards and
   touch calibration, folders, backups, the remote's own settings) stays Mac-only (§3).
3. **Two trust levels.** Code pairing = control (D34's set; Lock blocks all but PANIC). Allow at the Mac = trusted
   (edit and control, also while the Mac is locked). Trust lives for one service and is never saved.
4. **Live edits with one shared Revert**; the Mac says "Edited from <device>". Meters and the EQ's spectrum show
   live (level 1); no audio is ever streamed to the remote.
5. **The Mac stays awake while the remote is on**, sharing N5's power code; N7's popover joins the same bus hub.
6. The D34 basic page stays, at `/basic`, for old phones.

## 2. Ryan's decisions (2026-11-28; recorded as D49)

- Native iPhone app dropped "at least until we decide to register on app store". The remote is a web page served by
  the Mac, for phones and laptops ("we could use this even on a laptop"). One app if it is ever native.
- Connections: Wi-Fi first; Mac hotspot and USB later.
- Scope: "probably everything, maybe even including instrument sliders and ability to edit instruments", "basically
  everything the app has that is convenient to edit remotely"; a "selection menu to jump around to control different
  things"; "write notes and import charts". No sound processing on the remote.
- Edits are live, with Revert: one shared per-song Revert (Perform's Revert snapshot), no per-device revert; the Mac
  shows "Edited from <device>".
- Trust: code pairing = control (D34 set; Lock blocks all but PANIC). Someone at the Mac clicks Allow in Settings ›
  Remote = trusted: edit and control even when the Mac is locked (Perform Lock and the screen lock). Trust is per
  service and never saved: it ends on quit, remote off, Forget or Remove, and can be dropped back to control.
- The Mac is kept awake (power assertion) while the remote is on.
- Level 1 meters: a **meter + spectrum feed** (per-slot and master levels for the Mixer, the EQ's live spectrum behind
  the eq-keyboard curve) at a light rate, only while a module that shows it is open (§4.5).
- **No audio streaming** to the remote ("we don't need 2").
- Accepted defaults (Ryan, 2026-11-28, accepted defaults: "looks good"):
  - O1: control is exactly D34's set: no pick-a-song, Cue / Go, snapshot chip tap, Fade out or master for code-paired
    devices. (It could widen later.)
  - O2: control devices read the whole library read-only (charts, notes, setlists).
  - O3: the full page needs iOS / iPadOS 17.5+ (Safari 17.5); older browsers get `/basic/`.
  - O4: a device whose Wi-Fi address changes pairs again (and needs Allow again).

### 2.1 Not in scope

- Legacy CSS for iOS 15.4–17.4 (a generated flat stylesheet so older phones get the full page): **parked**. Ryan
  (2026-11-28): "i have newest ios. first priority is my own use". Older phones keep the basic page; revisit if team
  devices on iOS 15–17 need the full remote (≈ 1–2 agent-days [E], plus a CI staleness check).

- Audio streaming of any kind to the remote (Ryan: "we don't need 2"); the remote never plays sound.
- On-screen notes, the virtual wheel, bend and expression from the remote (§3.1, §3.2).
- Library import / restore, backups, MIDI Learn, keyboards and touch calibration from the remote (§3.9).
- A native iPhone app (D49); H-v2 views on the remote (R1); TLS on the LAN (§4.10).

## 3. Inventory: every user-facing control, and what the remote gets

Column "remote": **control** = any paired device (D34's set; under Lock only PANIC); **trusted** = after Allow (also
under Lock); **no** = Mac only; **local** = the remote keeps its own copy and never writes the Mac's; **read** = shown
to every paired device, read-only (D49, O2). Views: the remote mounts v6 only (R1); the H-v2 files
are cited where they hold the same control. **DL** = in `DEVICE_LOCAL_SETTINGS` (`app/js/store.js:93` [C]): a remote
never writes any DL key, at any tier.

DL keys [C]: `outputDeviceId padFolder midiInputId midiInputName menuBarMode lowResource audioSleepSec hotkeys
updateCheck click midiClockOut keyboards dynamicRange polyphony bufferFrames voiceLimit droneFreeze chartView uiV6
escPanics cvd`. Also never forwarded: nav settings (`currentSongId setlistIndex currentSetlistId setlistGap`, only
through controller actions) and `settings.view` (local: the remote's own Perform/Edit switch, `store.js` VIEWS [C]).

### 3.1 Perform stage
Files: `views/v6/perform.js`, `songbar.js`, `snapshots.js`, `strips-row.js`, `strip.js`, `keyboard.js`, `bottom.js`,
`range-guard.js`, `arrange.js`, `start.js`; H-v2 `views/perform.js`, `components/*`.

| feature | remote | why | notes |
|---|---|---|---|
| Song name, key, tempo, loading state | read | needed to perform | `controller.songState` mirrored (§4.4) |
| Previous / Next song | control | D34 | ←/→ on a laptop |
| Pick a song (setlist row), Cue, Go, clear cue | trusted | changes what plays; not D34 | O1 (may widen later) |
| Song menu: rename, duplicate, add to set | trusted | library edit | `v6/song-menu.js` |
| Song menu: export song | trusted | read-only | downloads JSON on the device |
| Play-in / transpose / Sing it in / Sing back | trusted | song edit | |
| Space chip (reverb preset, `applySpace`) | trusted | song edit | |
| Snapshot Previous / Next | control | D34 | `scenes.prev/next` |
| Snapshot chip tap (go n / own levels) | trusted | not D34 | O1 |
| Snapshot Save new / Update / rename / remove | trusted | song edit | Mac D24.1 keeps them live under Lock |
| Strip on/off (mute), fader, scene live move | trusted | song edit / live mix | 20 Hz per path (§4.3) |
| Strip level meter, Mixer, output meter | read | feedback; control and trusted | meter feed ≤ 15 Hz (§4.5) |
| Strip ⋯: duplicate, earlier/later, remove, drag | trusted | slot order (D23.2) | store `insertSlot/moveSlot` |
| Arrange mode | trusted | slot order | `v6/arrange.js` |
| Range bars (lowNote/highNote drag) | trusted | song edit, heard live (D24.2) | range-guard's 50 ms rule |
| On-screen keyboard notes | no | no sound processing on the remote | Wi-Fi jitter; a dropped link = stuck notes |
| Revert (· n changed) | trusted | shared per-song Revert | runs on the Mac (§4.8) |
| Fade out | trusted | not D34 | O1 |
| PANIC | control | D34; always, under Lock too | own bucket, never rate-limited away |
| Lock on / off | trusted | trusted already bypasses Lock | control cannot touch it |
| Learn mode on Perform | no | needs the Mac's MIDI hardware | `v6/learn-mode.js`; controller refuses under Lock |
| Empty library: new song / Song bank | trusted | | `v6/start.js`; Restore = no |
| Banners (audio stalled, not saving, 2nd window) | read | say when the Mac is in trouble | one header strip |

### 3.2 Left panel (Quick sheet + wheel)
Files: `views/v6/left.js`, `components/quickSheet.js`.

| feature | remote | why | notes |
|---|---|---|---|
| This song: tempo, Tap, swell time, snapshot save | trusted | song edit | Tap timed on the device, BPM sent |
| This Mac: Touch (velocitySens), pedal reversed | no | the player's keyboard at the Mac | |
| Restart audio ("If something's wrong") | trusted | recovery from a stall, from FOH | `controller.restartAudio` |
| Theme | local | the device's own look | never writes `settings.theme` |
| Wheel readout | read | | `engine.wheelValues` via ctl feed |
| Virtual wheel, bend, expression | no | a continuous input stream over Wi-Fi | `controller.perform.*` refused |
| Swell | trusted | a timed action, not a stream | `controller.swell` |

### 3.3 Right sidebar modules
Files: `views/v6/sidebar/{sidebar,modules,drone,setlist,notes,metronome}.js`, `views/v6/chart/*.js`.

| feature | remote | why | notes |
|---|---|---|---|
| Drone on / off | control | D34 | `droneToggle` with `on` (S4) |
| Drone key / follow, level, bright, move, source | trusted | song edit | |
| Setlist: list | read | | |
| Setlist: pick / cue / add / reorder / remove | trusted | | |
| Notes: read | read | | |
| Notes: write | trusted | "write notes" | coalesced 300 ms, whole-string LWW |
| Click on/off, BPM ±, Tap, count-in | trusted | | `controller.toggleClick`, song tempo |
| Chart: view (follows key) | read | | |
| Chart: edit text | trusted | | `v6/chart/edit.js` |
| Module order, open/collapsed, chart placement | local | per device (localStorage) | `SIDEBAR_KEY`, chart prefs [C] |

### 3.4 Song bank and Try it
Files: `views/v6/bank/{bank,banner,model}.js`; controller `addFromBank`, `tryBankSong`, `backFromTrial`,
`keepTrial`, `trial`, `patchPacks`, `bankSong`.

| feature | remote | why | notes |
|---|---|---|---|
| Browse, search, filter, details | trusted | | pack list fetched on demand (`get packs`) |
| Try it / Back / Keep | trusted | replaces the sound on the Mac (D17) | trial songs (`trial:`) mirrored |
| Add to library / setlist | trusted | | |
| Rescan packs | no | Mac folders | `controller.rescanPatchPacks` |

### 3.5 Edit: one instrument
Files: `views/v6/edit/{edit,instrument,chooser,catpanel,bottom}.js`; H-v2 `views/edit/panels/slot.js`,
`edit/shell.js`, `components/eq-keyboard.js`.

| feature | remote | why | notes |
|---|---|---|---|
| Change instrument (picker by category) | trusted | "edit instruments" | list = Mac's `listInstruments` |
| Sound: instrument params (smart sliders) | trusted | | `slots.<i>.params.<key>` |
| Level, pan, width, mono, transpose, octave | trusted | | PARAMS rows |
| Range: low / high note fields | trusted | | |
| Range: Set lowest / highest from a played key | no | needs a key at the Mac [U how it reads] | |
| Tone EQ: 8 bands, shelves Brightness / Warmth | trusted | | curve computed locally (`eq-math.js`) |
| EQ live spectrum (behind the curve) | read | trusted (N8) | spectrum feed, master RTA (§4.5); control: curve only |
| EQ A/B, key audition | no | need sound on the remote / a key | A/B falls back to store compare [C] |
| EQ copy as text | no | `navigator.clipboard` needs a secure context [U] | hidden on the remote |
| Touch (Response, `slots.<i>.touch.*`) | trusted | song data, not DL | |
| Sustain, release, pedal hold | trusted | | |
| Space & Echo sends, chorus | trusted | | |
| Pitch bend on/off, voices (Advanced) | trusted | | |
| Add / remove instrument (Slots n, + Add) | trusted | | `store.addSlot/removeSlot` |
| Undo (after an instrument change) | trusted | view-local undo through `set` | |
| Show wiring (H-v2) | read | | not in v6 [U] |

### 3.6 Edit: Drone, Effects, Master, Song
Files: `views/v6/edit/{drone,effects,master}.js`; H-v2 `views/edit/panels/{drone,effects,master,song,
song-header}.js`.

| feature | remote | why | notes |
|---|---|---|---|
| Drone: Synth / My Pads, level, brightness, movement, width, key fade, minor pad | trusted | | |
| Drone: choose the My Pads folder | no | Mac folder (`padFolder` DL) | |
| Effects: Space (size, darkness, pre-delay, level) | trusted | | |
| Effects: Echo (time, sync, repeats, ping-pong, tone, level) | trusted | | |
| Effects: Chorus; Tape & finish (lofi rows) | trusted | | |
| Master volume | trusted | not D34 | O1 (also the top-bar fader) |
| Master Tone EQ, Glue, Tape | trusted | | `fx.eq.*`, `fx.comp.amount` |
| Wheels & pedal: targets, pedal curve, bend range, swell time, sustain swells drone | trusted | song data | |
| Song: name, Easy Transpose (key, minor, octave), tempo, Tap, time signature | trusted | | |
| Song: click count-in / after, scenes list | trusted | | |

### 3.7 Library, setlists, charts
Files: `views/edit/panels/setlist.js`, `views/v6/sidebar/setlist.js`, `views/chart/{import,logic,index}.js`,
`views/v6/chart/*.js`.

| feature | remote | why | notes |
|---|---|---|---|
| New / duplicate / delete / reset-to-factory song | trusted | | delete asks on the device |
| New / delete / rename / reorder setlist; set current | trusted | | |
| Add / remove / reorder songs in a setlist | trusted | | |
| Import chart, file or paste (ChordPro, plain) | trusted | "import charts" | parsed on the device; only `setChart` |
| WorshipTools CSV song list → placeholder songs | trusted | | ≤ 1 MB file read on the device |
| PDF charts | no | the app has no PDF import anywhere [C] | BACKLOG if wanted |
| Export library / song | trusted | read-only | from the mirror, downloaded on the device |
| Import library file (merge or replace), restore, previous libraries, backups | no | destructive; Mac files | R9 |

### 3.8 App shell (main.js top bar)

| feature | remote | why | notes |
|---|---|---|---|
| Perform / Edit switch (`settings.view`) | local | per device | never forwarded |
| Master fader | trusted | | O1 |
| Record / stop, time | trusted | the file lands on the Mac | `controller.record`, state in ctl |
| Settings, toasts, shortcuts | local | | §4.13 |

### 3.9 Settings (views/settings.js SETTINGS_CATEGORIES, views/v6/settings.js V6_CATEGORIES)

| category › row | key | remote | why |
|---|---|---|---|
| Sound › Output | outputDeviceId (DL) | no | the Mac's audio device |
| Sound › Latency | latency | no | the Mac's audio device (library field) |
| Sound › Audio engine restart | action | trusted | recovery |
| Sound › Voices per sound / Buffer / Total voice limit | polyphony, bufferFrames, voiceLimit (DL) | no | Mac CPU |
| Sound › Freeze drone to save CPU | droneFreeze (DL) | no | Mac CPU |
| Sound › Mono output | monoOutput | trusted | FOH may ask for mono |
| Sound › Click output / Record the click | click (DL) | no | Mac outputs |
| Keyboards & MIDI › Input | midiInputId/Name (DL) | no | Mac MIDI |
| Keyboards & MIDI › Touch, Sustain pedal, Test my pedal | velocitySens, pedalInvert | no | the keys at the Mac |
| Keyboards & MIDI › keyboards, calibration (TOUCH/TOUCH2) | keyboards, dynamicRange (DL) | no | per MIDI device |
| Keyboards & MIDI › Song / Program buttons, channel | programChange* | no | Mac MIDI hardware |
| Keyboards & MIDI › Clock out | midiClockOut (DL) | no | Mac MIDI |
| Keyboards & MIDI › Play notes (computer keyboard) | computerKeyboard | no | the Mac's keyboard |
| Keyboards & MIDI › Esc always panics | escPanics (DL) | local | the laptop remote's own Esc rule |
| MIDI Learn (list, Learn, Forget) | midiLearn | read list; no | Learn needs the knob at the Mac |
| Sounds & Samples › Open Song bank | — | trusted | §3.4 |
| Sounds & Samples › My Samples, GarageBand import, My Pads folder | padFolder (DL), files | no | Mac files |
| Sounds & Samples › Chord charts on/off | chartView (DL) | local | remote's own toggle |
| Perform layout (v6): modules, snapshot fold, chips per sound | localStorage [U chips] | local | per device |
| Look › Theme, Light, Colour-blind | theme, cvd (DL) | local | the device's own look |
| Look › Try the new layout | uiV6 (DL) | no | the remote is v6 only (R1) |
| Library & Backup › Export | — | trusted | download on the device |
| Library & Backup › Import / restore / backups / previous | — | no | R9 |
| Mac › Menu-bar mode and songs, Low-resource, Open at login, Mini panel | menuBarMode… (DL) | no | this Mac |
| Mac › Global shortcuts, Updates | hotkeys, updateCheck (DL) | no | |
| Mac › Remote (switch, code, devices, Allow) | shell (UserDefaults) | no, ever | the remote never configures itself |
| About, Diagnostics | — | read | Mac version from ctl, plus the remote's build |

## 4. Architecture

### 4.1 Shape

```
remote page (/full/)                                    Mac main page (app/js/main.js)
 v6 views ── store.set / helpers ─▶ RemoteStore ─┐        remote-host.js ── validate (remote-ops.js table, tier)
          ── controller.*        ─▶ RemoteCtl   ─┤ ws      │                ├─▶ store.set / store helpers (ids given)
          ◀─ subscribe(paths) ── mirror store ◀─┤ bus v2  │                ├─▶ controller actions / perform revert
 RemoteEngine stub (reads ctl/inst/meters)       │        ◀─ store.subscribe(paths) → patches, ctl, meters
                                                 ▼                         ▲ rig.onRemote / rig.remotePublish
                              rig_remote (C++, hostkit): auth, tier stamp, tier gates, Lock gate, limits, static
                              files, snapshot cache + patch ring ◀──▶ RigBus.swift (hub; also N7 popover, status item)
```

- The Mac page is the authority. The remote never validates for the Mac; it validates only to fail fast locally.
- C++ treats v2 payloads as opaque JSON (size, type, tier and Lock gates only). The page does the semantic checks.
- Bus v1 (`shared/bus.js`, the basic page, the menu-bar popover) is unchanged. v2 is a second channel next to it.

### 4.2 Which views (R1)

The remote mounts **only the v6 views** (`mountPerformV6`, `mountEditV6`, the v6 sidebar modules, `views/v6/chart`,
the v6 bank, Settings with the v6 restyle). 2.0 ships the v6 UI (D22) and the remote ships after it (2.0.x, D40), and
v6's modules are already the "selection menu". If U9 keeps H-v2 as the Mac default for longer, the remote still runs
v6 (it reads the same store and controller). Cost of also supporting H-v2: about +3 agent-days [E]; not planned.

### 4.3 RemoteStore (`app/remote/full/remote-store.js`)

- **It is the real `createStore`** (`store.js`) over `memoryStorage()`, `seed:false`, no persistence and no backups,
  so every read the views use (`get`, `getSong`, `currentSong`, `currentSetlist`, `navIds`, `neighbors`,
  `songsInOrder`, `packSongs`, `exportJSON`, …) is exactly the Mac's code. Snapshot in: write the JSON to the memory
  storage and `reload()` (exists, `store.js:2412` [C]: migrate, diff, notify).
- **Patches in:** a new store method `applyMirror(list)` (only on a store created with `{mirror:true}`): raw `put`s of
  canonical paths, one `changed()`; no validation side effects (slot lineage, scene realign, D23 `onSlotMap`), because
  the Mac's patches already carry their results. `store.update()` is not used: it clones the whole state
  (`store.js:2494` [C]), too slow at 2 MB for 20 patches/s on a phone.
- **Writes out:** `set(path, v)` is wrapped:
  1. Canonicalise first with a new `store.canonicalPath(path)` (today's private `resolvePath`, `store.js:1733` [C]).
     Views write aliases (`slots.1.gain`, `master.volume`, `drone.*`, `song.*`) that resolve against the current song
     at the time of the write; resolved on the Mac they could land on another song if the Mac switched meanwhile. So
     the remote sends only `songs.<id>.…` / `setlists.…` / `settings.<k>` paths, and the Mac refuses aliases from a
     remote.
  2. Refuse locally what the table refuses (tier, DL, nav, view), with a toast ("Ask at the Mac for full access").
  3. Apply optimistically on the mirror (the real validated `set`), queue `{op:'set', path, value}`.
  4. Coalesce per path: sliders ≤ 20 sends/s plus the final value; text fields (notes, names) 300 ms trailing.
- **Store helpers** used by the views (`addSong addSetlist addSlot insertSlot removeSlot moveSlot duplicateSong
  deleteSong resetToFactory addToSetlist removeFromSetlist moveSong moveSetlist setCurrentSetlist deleteSetlist
  setChart setClick` [C, grep of views]) are forwarded by name with JSON args, from an allowlist. Several return a new
  id synchronously and the views use it (`edit/panels/setlist.js:224`, `v6/perform.js:147,160`,
  `chart/import.js:183` [C]). So the remote mints the id (the store's `idGen` is injectable, `store.js:1084` [C]), runs
  the helper on the mirror with it, and sends `ids:[…]`; the Mac runs the same helper with those ids through a scoped
  `store.withIds(ids, fn)` (new; refuses an id that exists or does not match `<prefix>_[a-z0-9]{6,24}`).
- **Rebase:** pending ops stay applied on top of incoming patches until their ack (`cause`). On a refusal the
  remote drops the op and re-reads the touched paths from the next patch or a `get`. A seq gap → full resync.
- `setMidiLearn`, `setKeyboard`, `importJSON`, `applyDeviceSettings`, `topUpPacks`, `seedFactory` are refused on the
  remote (Mac-only rows, §3).
- **Lock overlay (trusted):** the views gate edits on `settings.performLock` (33 reads in views [C]). For a trusted
  device the mirror shows `performLock:false` to the views, and the remote's header shows the Mac's real Lock (amber
  "Mac locked") with its own Lock / Unlock button that writes the real setting. For a control device the mirror is
  `setReadOnly(true, 'remote-control')` and every control but D34's is disabled.

### 4.4 RemoteController (`app/remote/full/remote-controller.js`)

An `EventTarget` with the controller's public surface (`controller.js:4478-4656` [C]); views touch about 70 members
[C, grep]. One table, `shared/remote-ops.js` (pure), shared by the remote and the Mac host, says per member:

- **Forwarded actions** (sent as `act`, the tier per row): `selectSong nextSong prevSong cueSong clearCue go cueNext
  cuePrev panic fadeOutAll transposeUp transposeDown transposeBy swell toggleClick startClick stopClick record
  restartAudio addFromBank tryBankSong backFromTrial keepTrial`, `scenes.go/next/prev/save/remove/adjust/take`, and
  `revert` (§4.8).
- **Mirrored getters** (from the `ctl` feed or a `get`): `status songState songReady goTarget trial patchPacks
  bankSong engineSlots scenes.state kbOctave packsReady lastBackupAt`.
- **Computed locally:** `scenes.view(song)` (`shared/scenes.js` `applyScene/mergeScene` on the mirrored scene state).
- **Events** (`on`, `onStatus`, `onActivity`, `addEventListener`): `songSelected song status action warn wheel`,
  re-emitted from `ev`.
- **Refused / inert** (`null`, `[]` or `{error:'mac-only'}`): `learn learnCapture cancelLearn clearLearn captureTouch
  midiOutputs clickOutputs reloadPads attachPads rescanUserSamples rescanPatchPacks backupNow importLatestBackup
  applyDeviceSettings listPreviousLibraries restorePreviousLibrary perform.*`.

A spy test (the `boot-mock.js` `__bridgeSeen` pattern, `engine-bridge/boot-mock.js` [C]) drives every view on the
remote and fails on any member the table lacks, so a controller addition from another lane shows up at once.

### 4.5 RemoteEngine stub and how views degrade

Views read the engine directly in a few places [C]: `listInstruments` (11), `analyserL/R` (meter, eq-keyboard),
`getRuntimeState` (3), `getEqResponse`, `getSlotPlayRange`, `wheelValues`, `getParam`, `ctx`, `drone.cfg.mode`,
`eqAudition`, `reloadManifests`, `slotLevel` (via `controller.slotLevel`). The stub:
- `listInstruments()`: the Mac's list from the snapshot (`inst`), re-sent when the Mac's engine says it changed
  (`ready` / `instruments`, the cache rule in `views/edit/CONTRACT.md` [C]).
- `getRuntimeState()`, `wheelValues()`, `drone.cfg`: from `ctl`.
- `getEqResponse`, `getSlotPlayRange`, `eqAudition`, `auditionNote`, `slotAnalysers`: absent. eq-keyboard
  feature-detects them and computes the curve and greyed zones from the store [C, eq-keyboard.js header].
- **Meter + spectrum feed (D49, level 1).** It copies the native bridge's meter path, so the views need no change:
  - **On the remote**, `RemoteEngine` exposes `analyserL/R`, `slotLevel(i)` and a `ctx` facade shaped like
    `BridgeEngine`'s `AnalyserFacade` / `ContextFacade` (`engine-bridge/bridge-engine.js:49-100,1292-1415` [C]):
    `getFloatTimeDomainData` writes the latest peak at index 0 (meter.js takes the max, `components/meter.js:31,53`
    [C]); `getFloatFrequencyData` fills 1024 bins in dB; `fftSize` 2048, `frequencyBinCount` 1024, `context.sampleRate`
    the Mac's. eq-keyboard then draws its live spectrum from `engine.analyserL/R` as on the native Mac, where
    `slotAnalysers` does not exist either, so the spectrum is the master's on both (`eq-keyboard.js:828-842` [C]).
    Facade class shared by moving `AnalyserFacade` to `engine-bridge/analyser-facade.js` (export only).
  - **Subscriptions by reading**, as the bridge does (SHELL.md "meter subscription (30 Hz on read, 4 Hz after 2 s
    idle)" [C]): the first read of a slot / the output / the spectrum sends `{"t":"sub","meters":{"slots":[0,1],
    "out":true,"rta":true}}`; nothing read for 2 s drops it. A closed Mixer or EQ panel therefore costs nothing.
  - **On the Mac**, remote-host reads what any remote subscribed to (the union, from a C++ `subs` event) on a 66 ms
    timer (≤ 15 Hz; timers, not rAF): `controller.slotLevel(i)`, `engine.analyserL/R.getFloatTimeDomainData` and,
    only with `rta`, `getFloatFrequencyData`. On the native engine those reads keep the bridge's own `tick` meters
    and RTA (contract `config.meters`, `tick.rta` base64 1024 × 2, ENGINE_CONTRACT.md §6 [C]) subscribed, the same
    cost as the Mac's own EQ panel being open. Low-resource or asleep: no feed (the bridge answers 0 there).
    METER (2026-12-02): on the native Mac the core's `tick` events (`BridgeEngine._addTickListener`) also pace the
    feed, because WebKit throttles a hidden window's timers (66 ms timer: 1 frame/s hidden). See CONTRACT_CHANGES
    "METER: hidden-window meters".
  - **Wire format** (pure, `shared/meter-feed.js`, unit-tested): `{"t":"m","o":[L,R],"s":[[pk,rms],…],"f":"<b64>"}`.
    Levels are Uint8 in 0.5 dB steps down from 0 dBFS (the tick's RTA scale). The spectrum is cut to 96 log bands
    (20 Hz–20 kHz), max of L and R, 1 byte each; the facade expands it back to 1024 bins (each bin takes its band).
    Size: ≈ 60 bytes without spectrum, ≈ 200 with [E]; at 15 Hz ≈ 1 KB/s or ≈ 3 KB/s per device [E].
  - **Delivery:** C++ forwards `m` only to the devices subscribed to it, and drops an `m` for a client with more than
    32 KB queued (the newest replaces it), so meters never delay patches or acks.
  - **Who:** levels for control and trusted alike (meters are read-only, like O2's library). **The spectrum is for
    trusted devices only** (N8, Ryan 2026-11-29): C++ ignores a control device's `rta` (its `sub` is not refused, the
    levels still count; it counts once Allow makes it trusted). The `subs` union names the trusted devices it is for
    (`"rtaBy":["d2"]`); remote-host reads `getFloatFrequencyData` only while one of them is trusted now
    (`tierOf`), so the analyser never runs for control. A control device's `m` has no `"f"`.

### 4.6 Mac side: `app/js/remote-host.js`

Loaded by main.js only when `rig.remote` exists (native Mac). It:
- receives `{from:{device, tier, name}, msg}` from `rig.onRemote(cb)` (new in `native-shell/40-bus.js`); the tier is
  stamped by C++, never read from the message;
- checks each op against `shared/remote-ops.js` (tier, DL, nav, aliases, helper allowlist, arg shapes, ids), then runs
  `store.set` (which still validates against PARAMS) / `store.withIds(…)` / the controller action, and replies
  `{t:'ack', id, ok, error?, ret?}`;
- runs every action under Lock for trusted devices (the controller's `via:'remote'` gate, `controller.js:4351` [C],
  learns a tier: `via:'remote'` + `tier:'trusted'` passes; bus.js `REMOTE_VIA` stays `['remote']`);
- turns `store.subscribe(state, paths)` into patches (`[path, value]` from the state, deletions listed), coalesced per
  microtask and at most every 50 ms, tagged with `seq`, `by` (device id or `mac`) and `cause` (op id);
- publishes `ctl` on change (≤ 10/s): controller status, `songState` of the setlist window, scene state (id, n,
  tweak), cue/go, trial, click on and tempo, recording and elapsed, `engineSlots`, wheel values, Lock, screen lock,
  audio state, the Revert baseline (§4.8), Mac app version, `droneStopped` (PANIC2: the song whose drone a double
  PANIC stopped, or null; the phone's `scenes.view` shows that drone off);
- builds the snapshot on request (`JSON.stringify` of the state, `inst`, `ctl`), cached per seq;
- tracks "Edited from" (§4.8);
- reads the meters and spectrum that remotes subscribed to and sends `m` (§4.5).
Timers only, no rAF (rAF stops in a hidden window).

### 4.7 Bus v2 messages (WebSocket text frames, JSON objects only)

```
remote → Mac
{"t":"hello","v":2,"have":812,"name":"Ryan's iPhone"}                         after {"auth":token}
{"t":"op","id":"c41","op":"set","path":"songs.song_x.patch.slots.1.gain","value":0.71}
{"t":"op","id":"c42","op":"addSong","args":[null,{"name":"New Song"}],"ids":["song_mf3k2a01x9z"]}
{"t":"act","id":"c43","fn":"scenes.next","args":[]}
{"t":"cmd","id":"c44","cmd":"panic"}                                           D34 set, as the basic page
{"t":"get","id":"c45","what":"snapshot"|"packs"|"bankSong","arg":"…"}
{"t":"trust","want":true|false}                                                ask for / drop full access
{"t":"sub","meters":{"slots":[0,1],"out":true,"rta":true}}    sent by reading (§4.5)
Mac → remote
{"t":"welcome","device":"d3","tier":"control"|"trusted","seq":812,"check":null|47,"build":"<id>"}
{"t":"snap","seq":812,"lib":{…},"inst":[…],"ctl":{…}}
{"t":"patch","seq":813,"by":"d3","cause":"c41","set":[["songs.song_x.patch.slots.1.gain",0.71]],"del":[]}
{"t":"ctl","seq":813,…} {"t":"ev","type":"action"|"warn"|"songSelected",…}
{"t":"m","o":[L,R],"s":[[pk,rms],…],"f":"<96 bands, b64>"}                        ≤ 15 Hz, subscribers only
{"t":"ack","id":"c41","ok":false,"error":"not-trusted"|"locked"|"invalid"|"mac-only"|"rate-limited"|"too-large"}
{"t":"tier","tier":"control"} {"t":"bye","reason":"removed"|"remote-off"|"forgotten"}
```

- C++ gates by tier before the page sees anything: a control token may send `hello cmd get trust sub` only; `op`
  and `act` get `not-trusted` at once. Under Lock or screen lock a control token's `cmd` is refused but `panic`.
- C++ keeps the last snapshot (built by the page when a client needs it) and a ring of the last 256 patches (≤ 1 MB);
  `hello.have` within the ring gets only the missing patches.
- The page never sees a token; RigBus builds `from` itself (as remote commands today, `RigBus.swift` header [C]).
- `welcome.build` (fix 8, views review S5; additive): the static build id the full page's files are served under
  (`rig_remote_set_static`, the `/v/<build>/` prefix). It is absent when no static root is set (the basic page
  only). A full page whose own build differs reloads, so a phone left open across a Mac update gets the new files.

### 4.8 Conflicts, Revert, "Edited from"

- **Last write wins**, in the order the Mac's store applies them. No locking, no merge. Two hands on the same fader
  fight; the patch stream settles both screens within one patch window. Notes and names are whole strings (a
  simultaneous edit keeps the later one).
- **Revert is the Mac's Perform Revert snapshot.** Today it is view-local: `perform.js:1112-1131`, v6
  `perform.js:84-91,183` [C] (main.js reads it as `ctx.getBaseline()`). `controller.revertSong()` (`controller.js:702`
  [C]) is a second, controller-side snapshot; the remote uses Perform's (Ryan: "the Perform Revert snapshot").
  Change (R5): v6 Perform takes an optional `ctx.baseline = {get(), onChange(cb), revert()}`. On the Mac main.js wires
  it to the mounted Perform's snapshot and `revertSong`; remote-host publishes `{id, song}` of it in `ctl` when it
  changes and runs `act revert` with it. On the remote the v6 Perform uses the mirrored baseline instead of taking its
  own, so the changed dots and "n changed" agree on every screen.
- **"Edited from <device>" (R6):** remote-host remembers the last remote writer per song. The Mac shows a toast at most
  once per device per song per 30 s ("Edited from Ryan's iPhone") and a small line under Revert ("last change from
  Ryan's iPhone") until Revert or a song change. Remote screens show the same line for edits from other devices.

### 4.9 Sizes and limits

| what | today [C] | full remote |
|---|---|---|
| request head / POST body | 8 KB / 1 KB (`remote_net.h`) | unchanged; the page uses WS |
| WS message upstream | 4 KB (`kMaxWsMessage`) | control 4 KB; trusted 256 KB (a 64 K-char chart ≤ ~200 KB [E]) |
| WS downstream | state view only | snapshot ≤ ~3 MB (`LIBRARY_RESTORE_MAX_CHARS` 2.5 M + inst + ctl); one frame per message (`wsEncodeFrame`, no fragmentation; K2CI review N8) |
| per-client out queue | 256 KB (`kMaxOut`) | a `std::string` copy per socket (nothing shared or refcounted); a base sets the cap to its size + 256 KB while it drains, up to 6 029 312 B (snapshot ≤ 4 MiB + ring ≤ 1 MiB + ctl ≤ 512 KB + `kMaxOut`), and patches may fill it; a patch past `kMaxOut` raises the cap by its size while queue + patch ≤ 256 KB + 2 × publishMax (nits-skeptic K-2, K2CI), so patches alone reach at most 1 572 864 B; a base's frames are flushed once (K2CI). Worst case over the 28 live v2 sockets: 42 MiB (patch path), 161 MiB (base path). A raised cap has no time limit while the client reads slowly (K2CI review N3). K-2's cap is pending Ryan's decision: his default was "keep 1 MB", K2CI's patch path is 1.5 MB (K2CI review S1, S2) |
| connections | 16 total, 4 per IP | 24 total, 6 unpaired per IP (a page load opens several; fix 8: not the WS) |
| sockets per token | — | a non-trusted token: 3 authed (switch-on A S1; the oldest closes 1013); trusted: as above |
| library | `LIBRARY_MAX_CHARS` 2 000 000 | the same; patches are per path, each ≤ 512 KB (`publishMax`): a bigger one goes as several in a row (NITS R2-N3) |
| chart | `CHART_MAX_CHARS` 65 536; file `IMPORT_FILE_MAX_BYTES` 1 MB | read and parsed on the device; only `setChart` |

Rate limits (R8): control as today (10 cmd/s, burst 20); trusted ops 40/s, burst 80 (the 20 Hz coalescing keeps one
slider at 20); messages over 16 KB: 2 per 10 s; a base the page must build (`need`, nothing cached): 1 per 5 s per
token; one from the cached snapshot (hello or `get snapshot`) or a catch-up over 64 KB: 1 per 2 s, burst 3 (fix 8,
S8); PANIC its own bucket (5/s); static GETs their own per-IP budget (120/s, burst 400: the page is ~150–200 files
[E]).

### 4.10 Security and trust

- Everything in REMOTE.md §2.4 stays: off by default, LAN peers only, Host / Origin checks, header token not
  cookie, JSON-only bodies, no CORS, pairing window, brute-force backoff. Two Removes in a row (device or pairing; no
  successful pairing or New code between them; `Service::kRemovesToClose`) close the pairing window until New code
  (Ryan 2026-11-29): pair attempts get `pairing-closed`. One Remove leaves it open.
- **The control-plane reserve against squatters** (round 7, switch-on A B1):
  - A reserve socket is pushed out for a newcomer when it has sent no whole head, or when it is a WebSocket not yet
    authenticated. The one exception is an address's single "shielded" upgrade per 1.5 s, which is kept for 250 ms
    after its 101.
  - Each address enters the reserve at most 2 times a second (burst 4), and a refused newcomer evicts nobody.
  - A code-paired (non-trusted) token holds at most 3 authed sockets (switch-on A S1).
  - A device whose level drops (Make control, Make charts, the 12 h / 24 h limits, its approver's end) has its open
    sockets trimmed to those caps in the same server turn, its newest first (NITS N-9; devices lowered in one batch,
    such as an approver and the phones it allowed, are trimmed together, the busiest first: nits-skeptic K-1).
    Before, they stayed until some later auth, and a Full access device's 8 sockets could fill the reserve's 24.
  - Phones behind one NAT address share every per-address budget (one reserve slot, 2 entries a second, one shield,
    one strike, one proof, 8 authed sockets). So does every IPv6 link-local peer: all of fe80::/10 is one key, as
    a real fe80 peer's /64 already was (reserve follow-ups N-4).
- **The feed's epoch** (switch-on A S2): remote-host draws a random id per page and sends it in every snap and ctl. A
  phone that sees another one (the Mac page reloaded, and its seq started again) takes the next base whole, nav
  included. A patch seq below the mirror's asks for a whole base too.
- **Device registry (C++):** at pairing the page sends a name (≤ 40 code points, control characters removed; default
  from the user agent: iPhone, iPad, Android, Mac, Windows; "#2" if taken). Each token gets a device id, a name, a tier
  (`control` at pairing) and the address it paired from.
- **Allow (R2):** the device sends `trust:true` → C++ marks it pending (one at a time per device, expires after 2
  min) with a 2-digit check number shown on the device and in Settings › Mac › Remote ("Ryan's iPhone asks for full
  access. Check number 47.  Allow · Not now"). Only Swift's `rig_remote_allow(device, check)` raises a tier (the
  card's number, busv2-review S2), and Swift calls it only from the Settings click (`rig.remote.allow`); nothing on
  bus v1 or v2 maps to it, so a trusted device cannot approve another. The name is only a label (self-chosen); the
  check number ties the request to the device in someone's hand.
- **Never saved:** tiers live with the token in memory (D45). Quit, remote off, Forget all, Remove (one device) end
  it; "Make control" (Mac) or "Drop full access" (device) drop it to control without unpairing.
- **Token bound to its address (R3):** a v2 hello from another address than the pairing's (the full address, IPv6
  too: busv2-review S7) is refused; a phone that changes address pairs again (and needs Allow again). Limits replay
  on a shared Wi-Fi; ARP spoofing still beats it. v2 only: the v1 paths (D34 control, refused under Lock) are not
  bound.
- **Cleartext:** plain HTTP on the LAN; a sniffer on the same Wi-Fi can read a token (risk 2, §8). TLS needs a
  certificate a phone trusts; a PAKE needs `crypto.subtle`, which an `http://` page lacks [U]. Not planned.
- **Static files:** an allowlist of folders and extensions from the bundle's `app/` (§4.12); never `samples/`,
  `js/engine/`, `js/worklets/`, `js/engine-bridge/`, `js/native-shell/`; realpath containment; GET/HEAD only.
- **CSP for /full/:** `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self';
  img-src 'self' data: blob:; connect-src 'self' ws://<Host>; base-uri 'none'; form-action 'none';
  frame-ancestors 'none'` (the views set inline styles [U count]).

### 4.11 Lock and screen lock

- Control: under Perform Lock (`state.locked`, D45) or the Mac's screen lock only PANIC passes, in C++ and again in
  the page. Screen lock comes from Swift (`com.apple.screenIsLocked` / `screenIsUnlocked` distributed notifications
  [U names and reliability]) as `screenLocked` in the v1 state (optional field, still v1) and in `ctl`.
- Trusted: both are bypassed; the Mac's own screen stays locked (the remote does not unlock the Mac unless a trusted
  device toggles Perform Lock).
- Allow under Lock: Settings is disabled while Lock is on (`main.js:825` [C]); a pending request shows a Mac banner
  "Ryan's iPhone asks for full access: unlock, then Settings › Mac › Remote". Allow stays in Settings (Ryan).

### 4.12 Pages, files and the browser floor

- `/` keeps the QR URL working: a tiny ES5 detector checks `CSS.supports('color', 'light-dark(#000, #fff)')` and
  module support, then `location.replace('/full/' + hash)` or `'/basic/' + hash`. A link on each page switches.
- `/basic/` = today's `app/remote/index.html` (D34), unchanged apart from its URL.
- `/full/` = `app/remote/full/index.html` + modules; the views come from `/js/…`, CSS and themes from the app root,
  fonts from `/fonts/` (344 KB), themes 384 KB; the non-engine JS is 133 files, 3.4 MB on disk for all of `app/js`
  [C], `controller.js` alone 221 KB [C] (loaded for `KEY_MAP` by `v6/bottom.js:8` [C]; harmless, it imports no engine).
  Cache: `index.html` no-cache; everything else under `/v/<build>/…` with `max-age=31536000, immutable`.
- **The real floor: Safari / iOS / iPadOS 17.5.** `light-dark()` (352 uses in themes, incl. the default Sanctuary;
  below 17.5 the colour tokens fall to initial and the UI is unreadable: WEBKIT_AUDIT §3 [C]) and CSS nesting (17.2,
  every theme [C]). JS needs only Safari 15.4 (`.at()`, top-level await; no `structuredClone`, `Object.hasOwn`,
  `findLast` in the non-engine code [C]). Sanctuary's lamp gradient uses `oklch(from …)` (`sanctuary-v2/theme.css:294`
  [C]), Safari 18 [U]: below 18 the lamps lose their gradient only. Chrome / Edge 123+, Firefox 120+ [U versions].
- Against Ryan's phones: his iPhone 14 runs iOS 17.5 and later [U it is updated], so the full page works; laptops with
  a current Safari, Chrome or Firefox work. iOS 17 needs an iPhone XS / XR or newer [U]; older phones get `/basic/`.
- Fallback (not planned): a build step that flattens `light-dark()` per mode and un-nests the themes would bring the
  floor to about iOS 16.2 (color-mix) [E 1.5 d]. Proposed instead: the detector plus `/basic/` (R10).
- Non-secure context (`http://192.168…`): no Screen Wake Lock (the phone may dim), no `navigator.clipboard`, no
  `crypto.subtle` [U]. The remote hides EQ copy and tells the player to raise Auto-Lock if the phone sleeps.

### 4.13 Layouts

- **Phone (< 700 px): module switcher.** Bottom tabs: Play (song bar, snapshots, strips) · Setlist · Chart · Edit ·
  More (Drone, Click, Notes, Song bank, Record, Settings, Device). Built as CSS over the mounted v6 Perform / Edit
  (`[data-module]` shows one region at a time), so no view is forked (R11); if a region cannot stand alone in CSS,
  v6/perform.js exports its view context (`v`) so the remote can mount that piece by itself (+1 d [E]).
- **Phone Edit (remote lane, tier 2): a friendly subset per panel, then "More…".** Each Edit panel first shows its
  everyday controls; "More…" opens the full real panel (the whole v6 category list, the EQ curve and spectrum, every
  row). Instrument: the sentence, Change instrument, level, the smart Sound sliders, Brightness / Warmth, Space / Echo
  sends, low / high note. Drone: on / off, key, level, source. Effects: the Space and Echo presets and levels. Master:
  volume, tone. Song: key, tempo, notes. Built as a `data-depth="friendly"` attribute and a per-panel list of row
  selectors in `remote.css` (no forked panels); a test fails if a listed selector stops matching. Tablet and laptop
  show the full Edit.
- **Every layout:** a fixed header with PANIC (large, never scrolled away, never in the tab bar), the trust badge
  (Control grey / Full access brass), "Mac locked" in amber, the connection state, and "Edited from …" lines.
- **Tablet (700–1100 px):** v6's iPad-portrait CSS (`styles-v6-ipad.css`).
- **Laptop (≥ 1100 px):** the v6 layout as on the Mac (stage + right sidebar module + Perform/Edit) plus a slim left
  rail of modules; the sidebar is the second pane (Chart by default).
- **Laptop shortcuts (local):** ⌘. / Ctrl+. PANIC; Esc closes what is open, then panics (D24.7; `escPanics` local);
  ← / → songs; [ / ] snapshots; ⌘E Perform / Edit; 1–9 modules; ⌘L Lock (trusted). Never note keys (`KEY_MAP`).

### 4.14 Keep-awake and throttling (shared with N5)

- N5 builds `RigPower.swift` (NATIVE-GAPS N5 [C]) with refcounted reasons: `display` (N5's keep-awake for playing,
  `keepsAwake` true in `__rigShellConfig`, today false in `RigHost.swift:169` [C]) and `remote` (this lane): while
  the remote is on, `ProcessInfo.beginActivity([.idleSystemSleepDisabled, .userInitiated])` or an
  `IOPMAssertionCreateWithName(kIOPMAssertionTypePreventUserIdleSystemSleep, "Worship Rig remote")` [U which one N5
  picks]. Display sleep and screen lock still happen; that is why trusted works through them. A closed lid on
  battery sleeps anyway [U].
- N5's `WKPreferences.inactiveSchedulingPolicy = .none` (macOS 14+) keeps the hidden page's timers running [U that
  it covers screen lock]. remote-host uses timers only.

### 4.15 Mac UI changes

- **Settings › Mac › Remote** (`views/settings-remote.js`): On; one address + QR (`/`, detects); code + New code;
  **Devices**: name · address · Control / Full access · [Make control] [Remove]; a pending request card with the check
  number, [Allow] [Not now]; Forget all devices; the hint text says what each level can do.
- `40-bus.js` `rig.remote` gains `allow(device)`, `deny(device)`, `setTier(device, 'control')`, `remove(device)`,
  `onRemote(cb)`, `remotePublish(json)`, `remoteReply(device, json)`; `info()` gains `devices[]`, `pending`.
- Main window: "Edited from" toast and Revert line (§4.8); the pending-request banner under Lock (§4.11).

### 4.16 N7 and the bus hub

`RigBus.swift` becomes the one hub: the main page publishes v1 state and v2 patches once; RigBus fans v1 out to the
remote (basic page), the status-item menu and N7's popover (a second WKWebView on `mini.html`, a plain v1
subscriber, `docs/menubar-mode.md` contract unchanged), and v2 to the remote's full pages. The popover's commands
come in as local (not `via:'remote'`). N7 plugs into the hub after step 8 below; the popover needs no v2.

## 5. Files

New: `app/remote/full/{index.html, main.js, remote-store.js, remote-controller.js, remote-engine.js, transport.js,
shell.js, remote.css}`; `app/remote/index.html` (detector; today's page moves to `app/remote/basic/index.html`);
`app/js/remote-host.js`; `app/js/shared/remote-ops.js`; `app/js/shared/meter-feed.js`;
`app/js/engine-bridge/analyser-facade.js` (moved out of bridge-engine.js); `native/core/src/hostkit/remote_v2.{h,cpp}`
(framing, device registry, trust machine, tier gates, snapshot cache, patch ring), `remote_static.{h,cpp}`;
`native/core/tests/hostkit/test_remote_v2.cpp`, `test_remote_static.cpp`; `test/phase2/remote-full/*`;
`test/unit/remote/*.test.mjs`; `native/apple/Sources/Shared/RigPower.swift` (with N5).

Edited: `app/js/store.js` (`canonicalPath`, `{mirror}` + `applyMirror`, `withIds`), `app/js/controller.js` (tiered `via`
gate), `app/js/main.js` (load remote-host, `ctx.baseline`), `app/js/views/v6/perform.js` (`ctx.baseline`;
`views/perform.js` only if R1 changes), `app/js/engine-bridge/bridge-engine.js` (imports the moved facade),
`views/settings-remote.js`, `views/settings.js` (a `remote` profile hiding Mac-only rows), `native-shell/40-bus.js`,
`shared/bus.js` (optional `screenLocked`), `native/core/include/rig/rig_remote.h`, `remote_server.cpp`,
`remote_service.{h,cpp}`, `remote_net.h` (limits per tier), `remote_c.cpp`, `tools/hostkit/remote_dev.cpp`,
`CMakeLists.txt`, `RigBus.swift`, `RigHost.swift`, `RigSelfTest.swift`, `test/run-all.mjs`, `docs/menubar-mode.md`,
`CONTRACT_CHANGES.md`, `DECISIONS.md`, REMOTE.md (pointer to this file).

Not touched: `app/js/engine/**`, native audio host/mixer (orchestrator's OUT/KBD), the controller's MIDI note path.

## 6. Tests

- **ctest** (g++, clang++-20 `-Werror`, ASan+UBSan): v2 framing and sizes per tier; the trust machine (pair → control →
  pending → allow / deny / expire → trusted → drop / remove / forget / stop), check numbers, address binding, tier
  gates, Lock + screen-lock gates, rate buckets, snapshot cache and patch ring replay, static route (allowlist,
  `..`, symlinks, dotfiles, HEAD, range none, streaming past 256 KB), fuzz-style truncated frames; `sub` topics: `m`
  reaches only subscribers, an `m` over 32 KB of queue replaces the queued one and never delays a patch.
- **node:test:** `remote-ops.js` table (every DL key refused at every tier, nav keys, aliases refused, helper args);
  `remote-host.js` against a real store and a fake controller (ops, ids, acks, patches, coalescing, Edited from,
  baseline); RemoteStore (snapshot via reload, applyMirror, optimistic + rebase, refusal rollback, seq gap resync);
  `store.canonicalPath` equals `resolvePath` on a corpus; `meter-feed.js` (dB ↔ Uint8 round trip within 0.5 dB, 1024
  bins → 96 bands → 1024 keeps every band's max, silence = −120); the facade (subscribe on first read, drop after
  2 s, peak at index 0, `frequencyBinCount` 1024).
- **Playwright, fake Mac:** the real app in Chromium (web engine or `?engine=bridge-mock`) with a node shim that plays
  RigBus over `rig-remote-dev` v2, and one to three remote pages (phone 390×844, laptop 1440×900; Chromium, plus WebKit
  if `npx playwright install webkit` works in CI [U]). Cases: QR → detector → full; pair → control (only D34 works,
  others disabled); Allow with the check number → trusted; slider on the remote → Mac store and Mac strip; Mac edit →
  remote; changed dots agree; Revert from the remote restores both; Lock: control → PANIC only, trusted works; drop
  trust; Remove; reconnect with `have` (patch replay) and after the ring (snapshot); two remotes on one fader (LWW
  settles); chart import from a file on the remote; notes typing; Song bank Try it / Keep; record start / stop; meters:
  a note held on the fake Mac (web engine, real analysers) moves the remote's strip meter and output meter above −60 dB,
  and the remote's EQ draws spectrum columns; no `m` while no meter or EQ is shown; ≤ 5 KB/s per device with strips +
  spectrum over 10 s; low-resource sends none; phone Edit: friendly rows, "More…" opens the full panel; the spy test (no
  undefined controller / engine member); zero console errors and no 404s.
- `/basic/`: the existing `test/phase2/remote` suite and its ES5 checks, at the new URL.
- Gates: fixtures byte-identical; `unit`, `ui-v6`, `ui-v6-edit`, `settings`, `mini`, `shell-unit` through
  `node tools/cloud/gates.mjs`; v6 flag-off purity unchanged.
- CI `mac-check`: Swift compiles; self-test `remote` step extended (start, static `/full/index.html` and one module,
  pair, trust via `rig_remote_allow`, one op reaches the page and a patch comes back, Lock refuses control, the power
  reason is held while on: `pmset -g assertions` lists it).

## 7. Only a Mac can verify

- The firewall / Local Network prompts with the larger server; the page load time on a real iPhone over Wi-Fi.
- Ryan's iPhone (iOS ≥ 17.5) and a laptop browser: pair, Allow, edit every module once, Lock, screen lock with the
  remote trusted, drop trust, Remove, quit (all pairings gone).
- The Mac's window hidden, in menu-bar mode, and the screen locked for 15 min: edits still apply within ~100 ms [E].
- The Mac stays awake with the remote on and the display asleep; it sleeps normally once the remote is off.
- Later: Mac hotspot (Internet Sharing, `bridge100`, 192.168.2.x [U]) and USB (iPhone tethering 172.20.10.x [U]);
  the LAN filter already accepts RFC 1918 and link-local.

## 8. Risks

1. **(Biggest) The executor is JS inside the Mac's WKWebView.** Hidden, occluded, menu-bar or screen-locked, WebKit
   may throttle timers, which would make remote edits lag or bunch and break "trusted works while the Mac is locked".
   `inactiveSchedulingPolicy = .none` is the expected fix [U for screen lock]. Measure it in the first mac-check cycle
   (step 1), before the views work.
2. **Trusted over cleartext Wi-Fi.** A sniffed token on a shared network is full control, Lock included. Mitigated by
   LAN-only, address binding, per-service trust, the check number and Remove; not solved without TLS.
3. **Contract drift.** RemoteController / RemoteEngine shadow ~70 controller members and a dozen engine reads;
   TOUCH2, KBD and OUT add more. The spy test and the shared table catch gaps, but each lane must keep the table.
4. **Mirror divergence.** Helpers with side effects (D23 scene realign, slot lineage) run optimistically on the
   mirror; the Mac's patches are the truth and a seq gap forces a resync, but a subtle mismatch could flicker.
5. **Page weight.** ~150–200 module requests over HTTP/1.1 on a phone; the first load may take 1–3 s [E].
6. **U9 timing.** If the Mac keeps H-v2 long after the remote ships, the two look different (R1).
7. **The phone dims** (no Wake Lock over `http://`) [U].
8. **LWW on text**: two people typing in the same notes lose one side.
9. **Meter cost on the Mac.** An open remote EQ keeps the native RTA on (2 KB per tick at 30 Hz inside the Mac);
   same as the Mac's own EQ open, but now possibly all service long. Mitigated by the 2 s idle drop [E: small].

## 9. Order (rough agent-days [E]; steps 3, 4, 5 and 8 can run as parallel agents after step 2)

1. Plan, D49, intro on #1; N5's `RigPower` + `inactiveSchedulingPolicy` first, with a mac-check probe of a hidden /
   screen-locked page's timer cadence (risk 1). [0.25 + 0.5 inside N5's 1.5 d]
2. Seams: `store.canonicalPath`, `{mirror}` + `applyMirror`, `withIds`; controller tiered gate and `levels`;
   `ctx.baseline` in v6 Perform and main.js; node tests. [1.5]
3. `shared/remote-ops.js` + `remote-host.js` + node tests. [2]
4. C++: v2 framing, device registry, trust machine, `rig_remote_allow/deny/set_tier/remove`, tier and Lock gates,
   limits, snapshot cache + patch ring, streaming out, static route; `rig-remote-dev` v2; ctest + sanitizers. [3.5]
5. Remote page core: transport (WS, reconnect, `have`), RemoteStore, RemoteController, RemoteEngine, detector,
   `/basic/` move. [2.5]
6. Views on the remote: v6 Perform / Edit / sidebar / chart (view, edit, import) / bank / notes; Lock overlay;
   Settings `remote` profile; spy pass. [3]
7. Layouts: phone module switcher, phone Edit friendly subset + More…, tablet, laptop rail; header (PANIC, trust,
   Lock, Edited from); shortcuts. [2]
8. Mac: RigBus as the hub (v1 + v2 fan-out), Allow / Make control / Remove, screen-lock notifications, the `remote`
   power reason, self-test steps; `settings-remote.js` devices + request card; Edited-from toast / Revert line;
   Lock banner. [2]
9. Meter + spectrum feed: `meter-feed.js`, the moved analyser facade, remote-host's reader, `sub` topics and
   the drop rule in C++, tests. [1.5]
10. Playwright fake-Mac suite, WebKit project, gates. [2]
11. Two skeptic reviews + fixes. [1.5]
12. N7 on the hub: popover WKWebView on `mini.html` as a v1 subscriber, status item, login item (N7's own 3 d,
    NATIVE-GAPS); after step 8.
13. Later: Mac hotspot / USB checks, Bonjour name. [1]

Total for the full remote: about 22 agent-days [E] (steps 1–11 and 13), plus N5 (1.5) and N7 (3). With three
parallel agents after step 2, about 9–11 calendar agent-days [E].

## 10. Questions for Ryan

None open. O1–O4 were answered by Ryan's "looks good" (accepted defaults, §2). O1 (control = D34's set) could widen
later if a band member needs more than D34 without full access.

## Status

### Bus v2 builder notes (lane-busv2, 2026-11-28; unreviewed, part of feature full-remote)

Done: §9 step 2's store seams and the controller's tiered gate; step 3 (`shared/remote-ops.js`, `remote-host.js`);
step 4 without the static route (`remote_v2.{h,cpp}`, the server behind `rig_remote_set_v2`, the C API,
`rig-remote-dev --v2`); step 9's wire format (`shared/meter-feed.js`), the Mac-side reader and the C++ `sub` / `m`
rules. Off by default: nothing calls `rig_remote_set_v2` or loads remote-host.js yet. Interface: CONTRACT_CHANGES
"Full remote: bus v2". Choices where the plan left one, and deviations:
- Screen lock reaches the server through `rig_remote_set_screen_locked` (and remote-host's `screenLocked()`), not an
  optional `screenLocked` field in the v1 state: no bus.js / C++ parity change.
- `set` on `settings.*` is an allowlist (`monoOutput`, `performLock`), so no DL key, nav key or `view` can pass.
  `setClick` is refused (it writes `settings.click`, a DL key), unlike §4.3's helper list.
- Snapshots and patches leave out every DL key and `settings.view` (R13): a phone never learns the Mac's folders,
  MIDI devices or keyboards; the remote supplies its own values.
- A v2 `cmd` goes to remote-host (`controller.handleCommand(cmd, {tier})`), not to the v1 command hook.
- `get snapshot` is answered by the server from its cache; the page is asked with `{"t":"need"}` only when there is
  no valid base. Other gets reach the page.
- The device name comes with `hello` (cleaned: ≤ 40 code points, no control / bidi characters, " #2" if taken; empty
  → from the upgrade's User-Agent). The address binding (R3) is checked at hello only, so the basic page is unchanged.
- Too-large messages close the socket (1009) rather than ack `too-large`; ack error `failed` added (an action threw,
  or Revert without a baseline).
- Not yet: 64 KB downstream fragmentation and shared refcounted chunks (a snapshot is one frame, copied per device;
  the device's out cap rises while it drains); 24 / 6 connection caps (with the static route); `ctx.baseline` in v6
  Perform and main.js (remote-host already takes `baseline`); the analyser facade move; `40-bus.js` / RigBus / main.js
  wiring (step 8). Step 2's "levels": `controller.slotLevel` already exists, nothing added.
- Known (fixed by busv2-review, below): a Remove landing between the server's dispatch and its token sweep in the same
  turn closed the socket with 4001 without the `bye`; `keepTrial` / `tryBankSong` refused a trusted device under Lock.

### busv2-review fixes (lane-busv2-fix, 2026-11-28)

Review: B1–B2, S1–S9, N1–N9 (`/home/claude/scratch/busv2-review/REVIEW.md` on the cloud box); Ryan's answers to its
questions applied. Interface and numbers: CONTRACT_CHANGES "busv2-review fixes (full remote)". What changed in the
design above, and what the pages still to come must do:
- **What a control device learns** (B1, Q2): the library (trial songs included, DL keys stripped), and in `ctl` / `ev`
  only allowlisted fields (`remoteStatus`, `remoteEvent`: no MIDI names, clock output, paths, folders, warn text).
  §3.4's Song bank list and previews (`get packs` / `bankSong`) are trusted-only, gated in C++ and in remote-ops;
  the packs answer carries no scan errors or folders. A new field in `ctl` / `ev` has to be added to the allowlist on
  purpose, and `test/unit/remote/leak.test.mjs` fails if a device-local value shows up in any frame.
- **Trusted under Lock** (Q1): also Try it / Keep (`controller.tryBankSong(id, {tier})`, `keepTrial(o, {tier})`,
  passed by remote-host, never from args). `handleCommand(cmd)` is the bus's again; the tiered entry point is
  `handleRemoteCommand(cmd, tier)` (N6). MIDI Learn and toggleView stay locked for everyone.
- **§4.9 budgets** (B2), added to R8: every full base costs the device's 1-per-5-s snap token (a hello waits for
  it); one `need` outstanding, retried after 5 s; `get packs` / `bankSong` 2/s; `trust` 1 per 5 s; ≤ 32 messages /
  1 MB per device waiting for the page's ack (PANIC exempt); a control device inside v1's per-IP 30/s, a trusted one
  inside 120/s per address; Settings refreshes from registry changes ≤ 4/s. The page must give every op / act / cmd
  / get an id (no id: not forwarded) and answer each one (remote-host does).
- **§4.10 trust** (S1, S2, S3, S7): a trusted device's token, or one with an open socket, is never evicted by a new
  pairing (all eight kept: 'too-many-phones'). Allow takes the check number (`rig_remote_allow(r, device, check)`)
  and is refused within 1 s of another decision. One check number per device per session; Not now / expiry start a
  30 s cooldown, doubling. Names drop every invisible / format character and mark stacks; "#2" is decided on a
  skeleton (case, look-alikes, ’). Token binding (R3) is **v2 only, to the full address** (not the IPv6 /64); v1
  paths stay unbound, as D34 (control only, refused under Lock).
- **Settings › Remote** (not written yet; S2, N7): list every request from `info.requests` (name, address, check
  number), not only `pending`; disable Allow / Not now for about 1 s after the list changes; pass the card's check to
  `rig.remote.allow(device, check)`; show each device's address next to its name; render names with textContent.
- **One close path** (S5, Q3): Remove, eviction and Forget all record a reason; the sweep sends `bye` with it and
  closes 4001 with it. **The full page must never auto-pair (from a stored `#p=` code or otherwise) after a close or
  bye whose reason is `removed` or `forgotten`**: that would undo the Mac's Remove while the pairing window is open.
  After `evicted` it may offer to pair again; after `address-changed` it must pair again (O4).
- **Tier at execution** (S6): main.js wires `createRemoteHost({tierOf: (d) => rig.remote.tier(d)})` over
  `rig_remote_v2_tier`, so a Make control / Remove clicked while a message waits on the Swift main queue counts.
- **Feed** (B2.7, S4, N1): remote-host must keep writing snap / patch with `t` and `seq` first (the server reads only
  that head). Remote writes are bounded at 32 levels from the state's root (`setValueOf` / `cleanValue`), reserved
  keys dropped. A snapshot the feed can't use as a base goes to nobody.
- Not done: N8 (the RTA runs for a control device's `sub` too, by D49's design; "rta only while trusted, or while a
  Mac EQ panel is open" is Ryan's call). S7 has no IPv6 test (this box has one loopback v6 address).

### busv2-review round 2 (lane-busv2-fix2, 2026-11-28)

REVIEW-2's S2-1–S2-3 and N2-1–N2-8 (CONTRACT_CHANGES "busv2-review round 2 (full remote)"). What the pages and the
wiring still to come must do:
- **Settings › Remote** (S2-1, N2-4): besides `devices` and `requests`, list `info.basic` (phones on the basic page:
  "basic page · 192.168.1.20", with Remove → `rig_remote_remove_pairing(id)`). Pairing eviction keeps only trusted
  devices and v2 devices with an open socket. Allow passes whatever check number Settings has: today the card's;
  if Ryan wants the person to type or pick the number the phone shows (N2-4), only Settings changes.
- **Wiring tierOf** (N2-5): `createRemoteHost` throws without it. A WKWebView page can't call Swift synchronously, so
  `rig.remote.tier(device)` reads a device → tier map RigBus keeps in the page, pushed with every registry change, and
  RigBus re-stamps `from` with `rig_remote_v2_tier` when it delivers each message (the last native hop). What is left
  is the WebContent's own queue between that delivery and the message running.
- **The full page** (S2-2, S2-3): RemoteController may send `controller.panic()` as `act panic` (no args) or `cmd
  panic`: both are PANIC everywhere. It reads the baseline song with `get baseline` (trusted) when `ctl.baseline.rev`
  changes; a control device sees `{id, rev}` only. It must give every message but PANIC an id.
- **Budgets** (N2-1, N2-7, N2-8): over the per-address budget a message is refused, not closed (PANIC passes);
  heavy helpers 2/s per device; remote-host refuses work past 100 ms/s per device and 200 ms/s in all; a stalled
  page gets at most 32 unanswered messages per device. The page should back off on 'rate-limited'.
- remote-host writes snap / patch heads itself (`feedFrame`); keep it that way (N2-6).

### busv2-review round 3 (lane-busv2-fix3, 2026-11-29)

REVIEW-3's S3-1–S3-3 and N3-1–N3-8 (CONTRACT_CHANGES "busv2-review round 3 (full remote)"). The reviewer's verdict:
the core is fit to build the page and Settings on (§9 steps 5–8), with S3-1 settled first. It is:
- **PANIC** (S3-1): `cmd panic` and `act panic` (no args) are PANIC at every tier and under every Lock, in the C++
  gate and in `tierError`, so RemoteController may map `controller.panic()` to either. The page gets a canonical
  PANIC (N3-3). A PANIC still goes to the page ahead of what was queued with it, and is handed out once more (no id)
  after the last of those messages (S3-2), so a drone / click / GO sent just before it can't start again after it.
  The controller's PANIC keeps a drone the song itself asks for, as on the Mac.
- **Cost** (S3-3): song-changing actions are in the heavy bucket (2/s) and one is in flight per device at a time;
  remote-host's time budget has a pool per tier (trusted 200 ms/s, control 50 ms/s) and a lag governor (non-PANIC
  remote work waits while the Mac page's timers run > 50 ms late). The page must expect 'rate-limited' on any
  non-PANIC message and retry later, not at once.
- **Connections** (N3-4): when the 16 total / 4 per address caps are full, a trusted device's address gets an
  overflow socket, and an authenticated trusted device takes the slot of the oldest non-trusted authed socket
  (closed 1013 "full"; that phone reconnects later). The plan's 24 / 6 caps (§4.9) come with the static route,
  which a page load needs; until then the caps stay 16 / 4.
- **Still open, by design** (N3-6): eight paired v2 devices that keep a socket open (or are trusted) still fill
  every pairing slot ('too-many-phones'). They are listed and Removable, but while the pairing window is open the
  code holder can pair again after each Remove. Options for Ryan: a Remove closes the pairing window until New
  code; or two Removes in a row do. Not built.
- **Trial on control** (N3-7): `ctl.trial` carries no pack folder names (`pack`, `packId`). A trusted page that
  wants to mark the trial's item in the Song bank matches by title, or asks for it (`get packs` has `packId`s).
  Pack slugs still live in the library's own records (`meta.packSongs`), which Control mirrors (Q2).
- **Name tables** (N3-5): `gen_name_tables.py` pins Unicode 15.1.0 / Python 3.13 and refuses anything else;
  `test/unit/remote/name-tables.test.mjs` checks the committed table is its output.

### busv2-review round 4 (lane-busv2-fix4, 2026-11-29)

REVIEW-4's S4-1, S4-2, N4-1–N4-4 (CONTRACT_CHANGES "busv2-review round 4 (full remote)").
- **Song changes in cmd form** (S4-1): the D34 `cmd nextSong` / `prevSong` of a v2 device take the heavy bucket
  (4, then 2/s, shared with the act forms), are held per device until the switch settles, and cost 40 ms of the
  budget. A person tapping Next on the full page gets every press while the songs are warm; a second Next while a
  switch is still loading is refused 'rate-limited' (the page should show it and let them press again). The v1
  basic page is not v2 and keeps D45's 10/s per phone (the Service's bucket), so its Next is unchanged.
- **Governor** (S4-2): it measures how long a task waits on the Mac page's main thread (a MessageChannel round
  trip), not how late a timer runs, so a hidden or screen-locked page whose timers are throttled doesn't refuse a
  trusted device (D49). Control is refused past 25 ms, trusted past 50. The real cost of a song switch on the Mac
  (v6 Perform re-render, applySong) is unmeasured: MAC_CHECK step 4 item 19 has "trusted under screen lock".
- **N4-3** (no change): an async action queued before a PANIC (an `act go` / `selectSong` waiting on prepare) ends
  after both PANICs. Harmless today (PANIC keeps a drone the song asks for, and only startClick / toggleClick start
  the click). Whoever adds a sound-starting step to applySong must make it check for a PANIC since the switch began.
- **N4-4** (no change): a PANIC whose device is gone by the time it runs (`tierOf` null) is dropped, with any
  trailing copy: right for Remove (its queue is purged anyway). Make control keeps it (PANIC passes every tier).

### Static route and page core builder notes (lane-fullpage, 2026-11-29; unreviewed, part of feature full-remote)

Done: §9 step 2's `ctx.baseline` (v6 Perform and main.js), step 4's static route (with the 24 / 6 caps), step 5's
page core and the detector. Interface: CONTRACT_CHANGES "Full remote: static route and page core (steps 2, 4, 5)".
Still off by default: the route needs `rig_remote_set_static(r, appDir, build)` next to `rig_remote_set_v2`, both
before `rig_remote_start`; nothing calls either yet. Choices where the plan left one, and deviations:
- **Files** (§4.12, §5): today's basic page stays at `app/remote/index.html` (RigBus.swift reads it and hands it to
  `rig_remote_set_page`, and with v2 off it must stay the page at `/`); the detector is `app/remote/detect.html`. The
  URLs are the plan's: with the full page on, `/` detects, `/basic/` is the basic page, `/full/` the full page. No
  "full page" link was added to the basic page (it stays byte-identical, and a v2-off server has no `/full/`); the
  full page links to `/basic/`.
- **Keep-alive** (not in the plan): static GETs keep their socket, so a page load (20 modules today, ~150–200 with
  the views) fits v1's accept budget (8 new sockets/s, burst 30, per address) and the 6-per-address cap without
  raising either. An idle kept-alive socket can make room for a newcomer; one mid-file never does.
- **Allowlist** (§4.10): js css woff2 svg png only (no html, json, md, txt); js/native-mini/ is refused too. Step 9
  note: §4.5 puts the shared analyser facade in `engine-bridge/analyser-facade.js`, a folder the route never serves;
  put it under `js/shared/` (it is pure) or allow that one file.
- **Build id**: `/v/<build>/` must change whenever any served file does (files are immutable for a year). Step 8:
  pass the bundle's CFBundleVersion (or version + build number), not just the marketing version. Another build's
  path is a 404.
- **RemoteStore** (§4.3): as planned, plus: `theme` is the remote's own (R13) though the Mac syncs it, so the remote
  shows the Mac's theme until it picks one; the store's whole method surface is classified (READ_METHODS, HELPERS,
  REFUSED_METHODS, `set`) and full-store.test.mjs fails on an unclassified new method (risk 3). A whole `settings`
  patch keeps this device's own keys. A patch at or below the held seq (the Mac page reloaded and restarted its
  feed) resyncs like a gap.
- **RemoteController** (§4.4): D34's song and snapshot steps go as `cmd` at both tiers (heavy and serial on the Mac
  either way); one song change in flight per device here too. `scenes.adjust` / `take` predict with `sceneHolds` /
  `sceneFieldOf` whether the playing snapshot holds the field (the Mac decides). The ctl carries no scene tweak,
  wheel values or runtime state yet, so `scenes.view()` shows the saved snapshot and the engine stub answers neutral
  values: step 6 decides whether the ctl grows them (each new field through remote-host's allowlist, B1).
- **Shell** (§4.13 "Every layout" only): header with connection, Control / Full access, "Mac locked", PANIC; pairing;
  the song with Previous / Next; ask for / drop full access with the check number; Lock / Unlock for a trusted
  device; "Last change from …". The layouts, the module switcher, shortcuts and the v6 views are steps 6–7.
- **Pairing after an end** (busv2-review S5 / Q3): after `removed` / `forgotten` the page never pairs by itself; the
  block survives a reload (localStorage) and a QR link opened again only fills the code in (a person taps Pair).
  After `evicted` / `address-changed` the code is offered the same way; after `not-paired` (the Mac restarted) a
  link's code pairs at once, as on the basic page.
- **Pending UX default** (Ryan): Next while a switch is loading comes back 'rate-limited' → "loading…" for 1.5 s,
  the press is dropped (`RATE_LIMITED` in remote-controller.js).
- **main.js**: builds `ctx.macBaseline` but does not create remote-host (that is step 8's wiring with 40-bus.js, so
  this lane stays out of the shell); under the H-v2 Perform (flag off) `macBaseline.revert()` answers false (R1: the
  remote targets v6).
- Gates (2026-11-29, lane-fullpage at ce2764e): affected-gates hostkit release / clang++-20 -Werror / ASan+UBSan
  PASS, dev-remote tools PASS, remote 30/30, unit, shell-unit PASS, fixtures clean; ui-v6 97/97 (one rerun: the
  flag-off purity check once saw the Settings MIDI-clock select with one more `<option>` on one side, a timing flake
  in code this lane does not touch; it passed alone twice and in the full rerun); remote-full 8/8.

### Step 8: Mac wiring (lane-remote-mac, 2026-11-29; unreviewed; Swift unbuilt until CI mac-check)

Interface and numbers: CONTRACT_CHANGES "Full remote: Mac wiring (step 8)". Off by default twice over: Settings ›
Mac › Remote › **Full remote (beta)** (`rig.remote.v2.v1`, UserDefaults) and the remote's own switch. Done:
- **RigBus as the hub** (§4.16): v1 unchanged (basic page, N7 popover, status menu); with Full remote on,
  `rig_remote_set_v2` before each start (refused while running, so switching it restarts a running server: pairings
  end, the `remote` power reason stays held), the v2 hook → main queue → `from` re-stamped with
  `rig_remote_v2_tier` (dropped at 0, never above the server's stamp, plus `now` = the reading) →
  `__rigShell.remoteV2`. `remotePublish` / `remoteReply` → `rig_remote_v2_publish` / `_reply`. Every on_info and
  every Settings action pushes the tier map (`__rigShell.remoteTiers`) before the info, and info gains `fullRemote`
  and `screenLocked`. Screen lock: `com.apple.screenIsLocked` / `screenIsUnlocked` on DistributedNotificationCenter
  → `rig_remote_set_screen_locked` + `__rigShell.remoteScreenLocked` (`screenLockChanged`, which the self-test calls).
- **Page** (§4.6): `app/js/remote-mac.js`, imported by main.js only when `rig.remote.onRemote` exists (native Mac);
  it imports remote-host.js only while `info.on && info.v2`, disposes it when either goes, queues ≤ 64 messages
  while it loads. `tierOf` = `rig.remote.tier` (40-bus.js's map: pushes, every info's `devices`, each delivery's
  `now`). `baseline` = `ctx.baseline` when remote-host starts (the wt-fullpage lane wires it; until then `act revert`
  answers `failed`). remote-host gains `clearEditor(songId)` and ends the line on the controller's `revertSong` too.
- **Settings › Mac › Remote** (§4.15): request cards from `info.requests` (all of them), devices from `info.devices`
  (name · Control / Full access · address; Make trusted / Make control / Remove), basic-page pairings from
  `info.basic` (Remove → `rig_remote_remove_pairing`); names by textContent; 1 s lock after any decision and after
  the request list changes. `ALLOW_VARIANT` = `'confirm'` (number shown, "Does the phone show this number?") or
  `'pick'` (three numbers, "Which number does the phone show?"; a wrong pick is Not now), both built and tested.
- **Main window** (§4.8, §4.11): "Edited from <device>" toast (remote-host's 30 s rule), "Last change from <device>"
  over Perform's Revert button (an attribute drawn by styles.css; no Perform file edited) until Revert or a song
  change (the Mac's own Perform Revert: when Perform shows nothing changed); the pending-request banner.
- **Self-test** (§6): `remote-v2`, `remote-v2-lock`, `remote-v2-power` (MAC_CHECK "Self-test").
Choices where the plan left one, and deviations:
- **Make trusted** never raises a tier (R2 needs the check number): it is enabled only while that device has a
  request, and takes the person to its card. Ryan may prefer no such button.
- **A wrong pick** in the 'pick' variant is Not now (the C++ would leave the request open, and the person could then
  try the other two numbers); Allow is called only with the number picked, which is the card's.
- **The request banner** also shows when Lock is off (with Open → Settings › Mac › Remote), not only under Lock: a
  request otherwise waits unseen while Settings is closed.
- `rig.remote` names: `setFullRemote`, `setControl` (+ `setTier(d, 'control')`), `removePairing`, `remotePublish`,
  `remoteReply`, `onRemote`, `tier`, `screenLocked`, `onScreenLocked`; shell method `remoteSetFull` (method names
  are letters only: polyfill.test.mjs matches them against Swift's `methods`).
- Screen lock at launch is taken as unlocked (no notification until the next change) [U whether a launch with the
  screen already locked happens: Open at login]. Messages for a page that is reloading are dropped (the phone gets no
  ack; it retries on its own timeout).
Not done (other lanes / later): `ctx.baseline` (wt-fullpage); the full page itself and the 24 / 6 caps (static
route); N7's popover needs no v2. Swift risk areas: CONTRACT_CHANGES "Full remote: Mac wiring (step 8)".

### Step 8 review fixes (remote-mac-skeptic, 2026-11-29)

Review: `native/docs/reviews/remote-mac-skeptic.md` (MERGE-AFTER-FIXES: B1, S1, S2, N1–N10). Interface and numbers:
CONTRACT_CHANGES "Full remote: Mac wiring review fixes (remote-mac-skeptic)".
- **R12 on the v1 paths** (B1): while v2 is on, the screen lock refuses v1 `/api/cmd` and v1 WebSocket commands but
  PANIC ('locked'), and the basic page's view says `locked`. With v2 off, D34 unchanged (the lock isn't applied to
  v1 then). Ryan may still prefer the basic page unblocked under the screen lock: then this goes back and R12 says so.
- **The lock signal** (S1, S2): selector observers with `.deliverImmediately`; at the first watch the session's
  `CGSSessionScreenIsLocked` [U key] is read; unreadable counts as locked until the app becomes active or an unlock
  arrives (fail closed).
- **§4.10 note** (N9): `rig.remote.allow` is callable by any script in the Mac's main page, so an HTML-injection
  sink there would be a trust escalation. Keep the Mac page free of them (names, addresses and numbers go in with
  textContent / setAttribute / CSS `attr()` only, as today).

### Round-5 review fixes (lane-fullpage-fix, 2026-11-29)

REVIEW-5's B5-1–B5-2, S5-1–S5-3 and N5-1–N5-5 (CONTRACT_CHANGES "Full remote: round-5 review fixes (static route and
page core)"). What later steps must keep:
- **Room for pairing** (B5-1): with the full page on, sockets with no pairing share at most 12 of the 24 slots and are
  evicted fairly (busiest address first); stalled replies (2 s) and partial heads (3 s) never hold a slot. The
  per-address 4 is soft (a browser page load opens 6; Chromium doesn't retry a closed fresh socket).
- **Dedupe** (B5-2): the native `from.session` must reach remote-host. Step 8: when RigBus re-stamps `from` with
  `rig_remote_v2_tier`, it keeps the C++ `from`'s `session` field (else dedupe falls back to per device, and only the
  page's per-load id prefix keeps reloads apart). PANIC is never answered from dedupe.
- **Ends** (S5-1): the server remembers why a token ended for the whole service; the page's QR code is disarmed by
  its first welcome (`armQrCode`).
- **Lost edits** (S5-2): `store.needsBase` → the next hello asks for a whole base; steps 6–7 can show "not saved" on
  the field itself (today a toast).
- **Static files** (S5-3, N5-1): served only under their exact on-disk name (no symlinks, no case variants);
  MAC_CHECK step 4 "Full remote, static route on APFS" confirms it on the Mac. Files carry a sandboxing CSP.
- **Trusted idle** (N5-4): a trusted device silent for 12 h (`V2Limits.trustedIdleMs`) is control again; Settings
  (step 8) may show "last seen".
- Not done: N5-2 has no IPv6 test (this box has one v6 loopback address); the reviewer's PoC 2 / 3 in
  `round5/client.test.mjs` replay the old main.js logic / drive the store without a base, so they still print the
  old outcome by design. Their fixed counterparts are `test/unit/remote/round5.test.mjs`.

### Round-6 review fixes (lane-fullpage-fix6, 2026-11-29)

REVIEW-6's S6-1 and N6-1–N6-3 are fixed; see CONTRACT_CHANGES "Full remote: round-6 review fixes". Notes for later
steps:
- **Healthy transfers** (S6-1):
  - With the full page on, a response moving at ≥ 16 KB/s, or in its first second, is never forced out. The
    newcomer is refused instead.
  - The full page boots through `boot.js`, which reloads once if a module fails to load.
  - Steps 6–7 load their views through main.js's graph, or through their own dynamic imports. A failed
    *dynamic* import after boot is theirs to retry.
  - The trade-off is Ryan's call (see the report): an unpaired reader paying ≥ 16 KB/s per socket can still keep
    newcomers out. Trusted reconnects keep their overflow sockets.
- **Trust ends** (N5-4, N6-3): after 12 h without a message, and in any case 24 h after Allow. Settings (step 8)
  could show "Full access since …".
- **Dedupe** (N6-2): only with the native `from.session`. Without it nothing is deduped.

### Steps 6–7: views and layouts (lane-remote-views, 2026-11-29; unreviewed, part of feature full-remote)

Interface and numbers: CONTRACT_CHANGES "Full remote: views and layouts (steps 6, 7)". Nothing on the Mac changed:
no view, no `app/js/**` module, no C++ / Swift; the files are `app/remote/full/{views,layout,panels,theme,preload,
view-css}.js`, the core's `shell.js` / `main.js` / `boot.js` (round 6's, plus the warm-up) / `remote-store.js` /
`remote.css` / `index.html`, and the tests.
Done against §3:
- §3.1's banners: one strip under the header (the Mac's sound stalled or restarting, its library not saving).
- §3.1 Perform, §3.2 Quick sheet + wheel, §3.3 sidebar modules, §3.4 Song bank, §3.5–3.6 Edit (down to EQ bands),
  §3.7 charts (view, write, import a file through the chart editor's own path) and notes: the real v6 views over the
  mirror (R1), no seam added (step 2's `ctx.baseline` was enough). §3.8: Record and the header (PANIC, Lock, trust).
  §3.9: the remote's own Settings card (below). Meters and the EQ spectrum: step 9 (they stay blank; no feed).
- §4.13 layouts: phone tab bar (Play · Setlist · Chart · Edit · More) as CSS over the mounted views (no forked view,
  R11; no view needed `v` exported), phone Edit friendly subset + More…, tablet (v6 iPad CSS + rail), laptop (v6 +
  rail), header, shortcuts.
Choices where the plan left one, and deviations:
- **Settings `remote` profile (§3.9, §5 "views/settings.js")**: not a profile of the Mac's Settings view but the
  remote's own card (panels.js) with §3.9's remote rows: Theme, Colour-blind, Chord charts, Esc always panics (local);
  Mono output, Restart audio, Export library (trusted); About (read); plus the device's name. The Mac view fetches
  `/api/health`, reaches MIDI / folders / backups / the native shell on most rows; a profile would mean seams all over
  a 2 300-line Mac file for ten rows. MIDI Learn's read-only list (§3.9) is not shown.
- **Notes (§3.3)**: the v6 sidebar's Notes module only reads; a phone's "write notes" is the remote's own Notes panel
  (song-bound, same path and rule as Edit › Song's notes). Edit › Song's notes field works too (trusted).
- **Control devices (O2, §4.3)**: view-only is the views' own Lock look (the overlay shows them `performLock: true`):
  Perform, Setlist, Chart, Drone, Click, Notes read; Edit and Song bank say "Ask at the Mac for full access". Edit is
  not shown read-only to Control (v6 Edit has no read-only state; under Lock the Mac never shows it). D34 stays live:
  Previous / Next (play bar, Device, ← →), snapshots (cmd), PANIC, and the Drone tile (its `drone.mode` write goes
  as droneOn / droneOff, remote-store `controlWrite`).
- **Chart on a phone**: placement `side` (a module) when the device never chose; the Stage / Sidebar switch is
  hidden there. Tablet / laptop keep the v6 default (the stage).
- **Hidden on every remote** (§3 "no" rows the views draw): Quick › This Mac, Set lowest / highest by playing, EQ
  A / B (§3.5 says it would fall back to a store compare: that flips the Mac's EQ, so hidden instead), Copy as text,
  My Pads folder, computer-key letters; the v6 bottom row's Lock and PANIC (the header's are the real ones).
- **Page load (risk 5, a server limit; not changed)**: the server's 6 sockets per address count the page's WebSocket,
  and a browser loads a module graph 6 wide; the views' first load failed with connection resets. The page now warms
  every file 3 at a time first (preload.js, in boot.js and main.js); a views load that still fails reloads once
  (round 6's rule, its own flag). Ryan / the server lane may still want the per-address cap to leave the
  authenticated WebSocket out, or raise it to 8: two tabs on one laptop, or a phone and a laptop behind one NAT
  address, share it (the e2e suite closes its laptop and Control pages before the reload cases: all its pages come
  from 127.0.0.1).
- **WebKit**: not installed under /home/claude/pw; the suite runs a WebKit smoke case when it is. The Safari 17.5
  parse / API lint now covers the whole graph from boot.js (109 modules + the dynamic chart editor).
Not done / later: step 9's meter feed (blank meters, no spectrum); CSV song lists through the chart editor make one
`addSong` per row and hit the heavy-helper budget (2/s) past a few rows (untested; a batch helper would be the fix);
a Control device can't open Edit read-only; the remote's Settings has no MIDI Learn list.
Gates: see LANE.md (git-excluded) and the final report.

### Views review fixes (lane-remote-views-fix, 2026-11-29)

Review: `native/docs/reviews/remote-views-skeptic.md` (B1–B2, S1–S8, N1–N11). Interface and numbers: CONTRACT_CHANGES
"Full remote: views review fixes (remote-views-skeptic)". What later work must keep:
- **Tier while reconnecting is unknown** (B1): nothing navigates or changes the Lock overlay on a null tier; only a
  real `control` does. The foreground check pings a live socket instead of dropping it.
- **Keys** (B2): ⌘← / ⌘→ (Ctrl elsewhere) on Perform only; nothing but PANIC while a control has the focus.
- **Control** (S2): `CONTROL_HIDDEN` / `CONTROL_INERT` in layout.js must follow the views (the e2e checks them).
- **Ops in order** (S7): helpers are serial and a set waits behind one; `rate-limited` is retried, not refused.
  CSV song lists are hidden on the remote (Ryan, 2026-11-29: `ctx.songListImport = false`) until a batch import
  exists; a batch helper needs a remote-ops allowance (coordinator).
- **Ryan's decisions (2026-11-29)**: offline edit lost → the Mac's version back + "Not saved"; Control gets "ask for
  full access", not a read-only Edit; EQ A / B hidden; notes in both places; no warning text on phones for now.
- **Mac updated** (S5): uses `welcome.build` when the native lane adds it; until then a HEAD 404 of the page's own
  entry. MAC_CHECK: update the app with a phone on the page; it should reload once into the new build.
- **Mac view fixes** carried here: `v6/bank/bank.js` (per-render disposers: the Song bank leaked its replaced buttons'
  listeners on the Mac too) and `v6/chart/chart.js` (a failed editor import is forgotten).
- Not done: N7 (gate map, coordinator), N8 (browser-reserved ⌘ keys: check on a Mac browser), N9 (iOS keyboard
  shifting the fixed frame: check on the iPhone), N11 (gzip, server side), S8 (server side).

## Charts & notes level and phone approval (D52, 2026-11-29)

The use case: someone joins mid-service to fix a chord chart, and Ryan never leaves Perform. Ryan decided three things
(DECISIONS D52). There is a third access level. Ryan's own full-access phone may approve requests and show the pairing
code, which deliberately changes D49's "only the Mac raises trust". A chart edit for the song that is playing waited,
and a chooser could show it at once; D56 (2026-11-30) replaced that: the editor's page asks "Update it live?" and the
Mac writes it at once. The protocol and core are on lane-charts-tier. The UI lane builds the screens from this
section.

### Tiers

- `control` (Control): D34's page commands (`cmd`), `get snapshot`, `trust`, `sub`. Under Perform Lock or the
  screen lock, PANIC only.
- `charts` (Charts & notes): Control, plus `op set songs.<id>.chart`, `op set songs.<id>.notes` (both written
  whole), `op setChart` and the D55 history steps (`op chartHistory` / `op notesHistory`). Under Perform Lock or the
  screen lock it still saves chart and notes edits (Ryan 2026-11-29, switch-on S5: a helper fixes a chart
  mid-service). Every other op of it is refused there, and its commands are PANIC-only, as Control's. A chart edit
  of the song on the Mac's screen is asked about on the page and written at once (D56, below).
- Rig 2.7 (D92): a playing plugin's card (`t:'plugin'`) is Control's too: press, choose, slide, Start and Stop, as the
  drone; under either Lock Full access only. CONTRACT_CHANGES "PHONECARD (2.7)".
- `trusted` (Full access): everything (§4.3, §4.4), plus answering requests and New code, also under Lock.
- The rank order is control < charts < trusted. The gates are the C++ `remote_v2` `gate` / `chartsOp` and
  remote-ops.js `tierError` / `chartsOp`, which share one case table (a node test reads the ctest's paths).
- The charts level has no `act` (so no sound, mixer, EQ or song changes beyond D34's commands), no other set path, no
  helper but setChart, and no settings or library structure. Chart import on the remote reads and parses on the
  device and sends `setChart` only. The importer's other offers (tempo, key, CSV placeholder songs) are refused at this
  level, so the UI hides them.
- The charts level's messages may be as large as full access's (256 KB, for a whole chart). Its main-thread budget is
  full access's pool (remote-host). It never gets the spectrum (N8).
- The idle and absolute limits (`trustedIdleMs` 12 h, `trustedMaxMs` 24 h) apply to the charts level too.
- `rig_remote_v2_tier` returns 3 for charts (2 trusted, 1 control, 0 gone). The info JSON, `from`, `welcome`, `tier`
  and `deviceTier` carry `"charts"`.

### Requests, scopes, raising and lowering

- `{"t":"trust","want":true,"scope":"charts"|"full"}`, where an absent scope means `full` (as before). Any other scope
  is `invalid`.
  - Asking for a level the device already has, or less, answers `{"t":"tier",…}`. Asking for less lowers it at once.
  - Otherwise the request goes pending with the device's session check number, and the answer is
    `{"t":"trust","pending":true,"check":47,"sec":120,"scope":"charts"}`.
  - Asking again while pending changes the scope and keeps the same number.
- Raising always needs a pending request and the check number, at the Mac or from a phone.
  - `rig_remote_allow(device, check)` grants what was asked.
  - `rig_remote_allow_scope(device, check, "charts")` grants less (Settings' "Charts & notes only" on a full-access
    request). It never grants more.
  - An Allow at the Mac always starts a fresh 24 h and makes the Mac the approver (`approvedBy` null), also when it
    raises a charts device to full access (Ryan, review 7).
  - A Mac grant of charts (`allow_scope` charts, or Make charts) sets `macLimited`. A phone can't raise that device
    to full access; only the Mac's Allow to full lifts it (review 7 N7-2).
- Lowering never needs a request: Make control (`rig_remote_set_control`), Make charts (`rig_remote_set_charts`, from
  full access only), or the device's own `trust` with less.
- Info `requests[]` gain `"scope"` and `"picks":[a,b,c]`. `devices[]` gain:
  - `"scope"` (a pending request's, else null);
  - `"approvedBy"` (the approving phone's id, or null for the Mac);
  - `"admitted":[ids]` (the devices it allowed that are still above control; Settings lists them under it);
  - `"macLimited"` (review 7 N7-2).
- A tier change the device didn't ask for carries a reason: `{"t":"tier","tier":"control","reason":…}`, where the
  reason is `approver-ended` (its approving phone was removed, lowered, idle or past its 24 h), `approvals-off`
  ("Phones can approve" off) or `expired` (its own idle or 24 h).
- The page (remote-host) is told every tier change and device gone, as a server notice:
  `{"t":"tier","device":"d3","tier":"charts"|"control"|"trusted"|null}`. A null device with a null tier means every
  device (Forget all).

### Approval from a full-access phone

- **The list.** While "Phones can approve" is on, every socket of a full-access device that no phone approved gets:

  ```json
  {"t":"requests","list":[{"device":"d3","name":"Guest","address":"192.168.1.30","scope":"charts",
                            "picks":[12,47,80],"sec":110}]}
  ```

  It is sent again whenever the list changes, and an empty list is sent when it empties or the switch goes off.
  - The three picks are drawn by the server with the device's session check number: the check and two other
    two-digit numbers, shuffled, the same three on every request of that session (review 7 N7-1: decoys redrawn per
    request gave the check away). The message never says which one is the check.
  - Control and charts devices never get the list.
- **The answer.** `{"t":"allow","id":"a1","device":"d3","check":47}`, optionally with `"scope":"charts"` to grant
  less, or `{"t":"deny","id":"a2","device":"d3"}`. The ack is `{"t":"ack","id":"a1","ok":true}`, or `ok:false` with
  one of these errors:
  - `not-trusted`: the sender is not full access.
  - `not-allowed`: one of these:
    - the Mac's switch is off;
    - the sender was itself approved by a phone;
    - the request is the sender's own;
    - the grant is more than was asked, or more than the sender's own level, or full access for a `macLimited`
      device;
    - New code while two Removes keep pairing closed.
  - `invalid`: no such pending request.
  - `rate-limited`: within 1 s of another decision (S2's rule), or over 4 decisions or New codes an hour per approver.
  - `wrong-pick`: the number is not the check. The request ends: the requester gets `{"t":"trust","pending":false}`.
    A phone's wrong pick or Not now starts no cooldown (switch-on A N3: only the Mac's Not now does, so a stolen
    phone can't hold Ryan's own devices off).
- **The record.** On success the requester gets its `tier`, and info `lastApproval`
  `{"n":1,"device","name","tier","by","byName"}` changes (n counts up). Settings toasts "Allowed by <byName>" when n
  moves, and shows "allowed by <name>" on the device row (`approvedBy`).
- **New code.** `{"t":"newCode","id":"n1"}` → `{"t":"ack","id":"n1","ok":true,"ret":{"code":"123456",
  "url":"http://<the Host this phone used>/#p=123456","sec":300}}`, to that socket only.
  - It opens the pairing window and rolls the code (the Mac's Settings shows the new code).
  - It never reopens a window that two Removes closed, never ends a brute-force pause, and leaves the Remove count
    alone. Only the Mac's New code does those.
- **The switch.** `rig_remote_set_phones_can_approve(r, on)`, on by default (Ryan). The setting lives in the Mac's
  settings; the UI lane persists it and calls this at start and on change. Info carries `"phonesCanApprove"`.
  - Turning it off also drops every phone-approved device to control (`reason: approvals-off`).
  - Info `lastRevocation` `{"n","reason","devices":[{"id","name"}]}` records that, and every cascade (n counts up).

### Security analysis (phone approval)

- **Transport (D53).** The remote stays plain HTTP for 2.0: anyone on the same Wi-Fi with sniffing tools can read
  traffic and tokens, which this analysis assumes away. DECISIONS D53 lists the mitigations and the revisit trigger
  (an App Store submission, or Ryan's say-so).

- **What changes.** Before D52 only a person at the Mac could raise a tier, so a stolen token was at most one device's
  Full access for at most 24 h. Now a full-access token can admit others. The check number and picks don't defend
  against this, because a thief who holds both phones reads the number off the requester.
- **What bounds it** (all built):
  - **No chains.** A device a phone allowed can't approve or ask for New code, and gets no list. The tree is one level
    deep.
  - **The clock is inherited.** An admission's 24 h clock is its approver's (`trustedSince` copied), so admitting a
    second phone never buys more time. Everything a stolen token admitted ends when the original Allow at the Mac
    would.
  - **The approver's end is its admissions' end.** Remove, Remove pairing, Make control or Make charts of an approver,
    the approver lowering itself, or its idle or 24 h drop (review 7 S7-2) drops every device it allowed to control.
    "My phone was stolen, Remove it" undoes everything it did.
  - **The switch revokes.** "Phones can approve" off ends every phone admission at once (review 7 S7-2).
  - **Nothing is held for an author** (D56). Every chart write runs when it arrives, at the tier the device has then
    (tierOf), so a Remove ends a device's writes at once. Review 7 S7-1's "held charts follow their author" needs no
    rule any more.
  - **4 decisions an hour** per approver (`approvalsPerHour`). Wrong picks and Not now count too.
  - **Never above itself, never itself.** The charts level can't approve at all.
  - **The Mac sees every approval** (toast and row), and its switch turns phone approval off at once.
  - **New code from a phone** can't undo two Removes. Removing the stolen phone twice in a row (or it plus one more)
    closes pairing against it.
- **Dropped (review 7 N7-4).** The 60 s rule ("heard from within 60 s before the message") is gone. A live page pings
  every 10 s, and a socket silent for 60 s is closed first, so it never fired. Counting only "user actions" instead
  would be passed by one cmd from a thief. It was never a boundary, and the UI must not present it as one.
- **What is not covered.** A stolen phone within its 24 h can admit up to 4 devices an hour at full access, and change
  the library itself anyway. The answers are the Mac's toast, Remove, and the switch, and each of them now revokes
  what the phone admitted (review 7). If that is too much, the
  options are a lower cap, phones approving charts only, or the switch off by default. That is Ryan's call; the
  current state is "default on", per Ryan.

### Chart edits on the song on the Mac's screen (D56, 2026-11-30; D52's hold, retired)

Ryan: "when updating a song while the song is showing, show a are you sure prompt then edit in place", "remote
control user sees confirm prompt", and "this is just to prevent misclicks". The prompt is a misclick guard, not a
security or permission step: no approval on the Mac, no new restriction.

- The page sends a chart edit on Done, not per keystroke. That is UI; the protocol carries whole charts.
- **The page asks.** For a chart write (setChart, `set songs.<id>.chart`, or a chart history step, D55) to the song
  the Mac shows now (ctl `status.songId`, or a ctl song state `playing`), the full page (charts or trusted) shows
  "This song is on the Mac’s screen now. Update it live?" with **Update** and **Cancel**. Update sends the write
  with `"live": true`. Cancel sends nothing, and the editor keeps its text (r.wait `{ok:false, cancelled:true}`).
  - Notes and notes history steps never ask (Ryan's earlier answer: notes are never held).
  - Another song never asks.
  - Edits made on the Mac itself never ask.
- **The Mac writes at once.** remote-host writes a chart write that carries `live: true` at once, at any tier, also
  under Perform Lock and the screen lock (the charts tier passes the gate there since D52/S5). The Mac's screen
  updates in place. Its toast says "Chart updated by <device>" (remote-mac's onEdited, `chart: true`), every time.
  There is no chip and no chooser.
- **The race.** The song on the Mac's screen is decided when the op runs: the song playing, or the Mac's current
  song (`settings.currentSongId`, what its chart view shows; NITS R2-N2: during a load it is already the new song
  while the old one still plays). If it is that song and the op lacks `live: true` (the song changed after the
  page checked), the Mac refuses it and writes nothing:
  `{"t":"ack","ok":false,"error":"need-confirm","ret":{"needConfirm":true,"songId":"<id>"}}`. The page then asks
  and, on Update, sends the write again with the flag. On Cancel it puts the Mac's chart back in its mirror. `live`
  must be the JSON `true`.
- **The gate.** The native server's gate (remote_v2 `gate` / `chartsOp`) doesn't read `live`. It passes the field
  through in the message it gives the page (`Message::json`), and remote-ops `tierError` does the same. Neither can
  know the Mac's screen, so the check is remote-host's alone.
- **Retired with the hold:** remote-host's held charts (`holdChart`, `applyPending`, `checkPending`,
  `pendingCharts()` / `pendingChart()` / `applyPendingChart()`, `onChartPending`, `APPLY_NOW_FROM_REMOTE`,
  `PENDING_CHART_MAX_CHARS`), ctl `chartPending`, ev `chartPending`, `act applyPendingChart`, and `get
  pendingChart`. The last two are unknown now: `invalid`, in remote-ops and remote_v2 alike. Also retired: the
  error `held-by-other`, the Mac's "Chart updated" chip, the page's held line (`rf-held*`), and remote-store's
  `onChartHeld`. Nothing of the hold is kept: no write waits for a reason that is not live.
- **setChart errors** (review 7 N7-3). `setChart`'s ret kind is `result`. A refusal is an error ack: `invalid` (no
  such song, an inherited name, an empty or bad chart), `too-large` (the restore cap) or `failed`. A success is
  `ret {ok:true}`. store.setChart checks own songs only and returns `code`.
- **Time pools** (review 7 N7-6). The charts level has its own main-thread pool in remote-host (50 ms/s, burst 100)
  and control's lag threshold, so chart helpers can't squeeze a full-access editor.

### For the UI lane (not done here)

- **RigBus.swift.** `deliverV2` must map `rig_remote_v2_tier` 3 to `"charts"`, rank the stamp the same way (never
  above it), and pass `now: "charts"`. Until then a charts device is stamped control on the Mac app (the safe side).
  Settings calls are also needed: `remoteAllowScope`, `remoteSetCharts`, `remoteSetPhonesCanApprove` (the C API
  above).
- **settings-remote.js.**
  - `deviceRows` must accept tier `charts`, labelled "Charts & notes", with Make charts / Make control.
  - The request card shows its scope, plus "Charts & notes only" on a full-access request.
  - The pick variant may use the server's `picks`.
  - Add the "Phones can approve" switch.
  - Toast "Allowed by …" on `lastApproval.n`.
- **The full page.**
  - Ask for "Charts & notes" or "Full access".
  - The charts level's views: chart view and edit, import with setChart only, notes; everything else read-only.
  - A full-access phone's request cards (three picks, Not now) and New code with its QR.
  - Chart edits on Done; D56's "Update it live?" for the song on the Mac's screen (built: shell `confirmLive`).
- **The Mac's chip** (D52) is gone with the hold (D56); the toast says "Chart updated by <device>".

### Tests

- ctests:
  - `hostkit-remote-v2-d52`: parse, the gate table, registry scopes and picks, lowering, limits, the phone rules and
    the inherited clock.
  - `hostkit-remote-d52`: the charts level end to end with both locks, raising and lowering; phone approval (the
    list, success, wrong pick, self, over-scope, the 1 s rule, no chains, Remove cascades); the switch, the hourly cap
    and the silent approver; New code from a phone and the two-Removes rule.
  - `hostkit-remote-review7`: the round-7 PoCs (same picks across requests, a stolen phone's first hour then Remove
    leaves 0, the idle approver and the switch revoking, no 60 s rule, `macLimited`, the Mac's fresh 24 h, the
    page's tier notices).
- Node:
  - `remote-ops.test.mjs` "D52: tiers in rank order…".
  - `remote-host.test.mjs`: the charts level; D56's three cases (need-confirm without `live`, at once with it, notes
    never; full access too, both Locks, the hold retired; the "Chart updated by" toast every time); the PoC's fence
    table with N7-3's errors and the charts pool. The held-chart cases (Show, a Mac edit winning, S7-1, N7-5) went
    with the hold.
