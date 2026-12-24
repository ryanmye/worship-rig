# native/windows: Worship Rig for Windows (alpha)

One program, `Worship Rig.exe`: the same engine (`native/core`, linked in) and the same page (`app/`) as the Mac app,
in a Win32 window with Microsoft's WebView2. It was made without a Windows PC: GitHub's `windows-2025` runners build it
and it tests itself there. **Nobody has heard it through a real sound card or played it with a real keyboard**; through
a virtual one it has played (below).

```
page (app/, unchanged) -- webkit.messageHandlers.rig / .rigShell --> page/bridge.js -- chrome.webview --> webview.cpp
   'E' engine messages  -> App::enginePost -> rig_post            rig_render <- src/io (WASAPI), MIDI -> rig_midi_in
   'S' rigShell calls   -> ops.cpp                                on_event (control thread) -> App::flush -> {e:[…]}
rig://app/… -> webview.cpp request() -> App::serve -> files.cpp serveFile (app/, docs/*.md) or rig_hostkit (/api/…)
```

| file | what |
|---|---|
| `src/shell/files.*` | everything without a window: addresses, ranges, backups, log, JSON, redaction. Plain C++, tested on any system (`tests/files_test.cpp`) |
| `src/shell/webview.*`, `com.h` | WebView2: made, locked down, the pipe. `rig://app` is a registered scheme with a host, secure, for our pages only |
| `src/shell/app.*` | the window, the engine's life, page crashes, closing |
| `src/shell/ops.cpp` | the page's `rigShell` calls (below) |
| `src/shell/selftest.*` | `--self-test` |
| `src/shell/crash.cpp` | the note a crash leaves |
| `src/shell/page/` | the scripts put in at document start: `bridge.js`, then the config line, `app/js/native-shell/*.js`, `windows.js`, `drop.js` (files dropped on the window); `stopped.html` |
| `src/desk/` | global shortcuts, the icon by the clock, starting with Windows; `desk.h` has no window code (`win.desk`) |
| `src/files/` | what a person brings: sound packs (`bring.h`, no window code, `win.files`), the Recycle Bin |
| `src/io/` | sound, MIDI, m4a decoding (`win_io.h`) |
| `src/plugins/` | plugins: `base/` JSON and text, `store/` what is installed (`store.h`), `run/` what runs (below) |
| `src/remote/` | the phone remote |
| `ci/app.ps1` | build, test, self-test, package. `ci/setup.iss` the installer (Inno Setup) |

## Build

`pwsh native/windows/ci/app.ps1` on a PC with Visual Studio's C++ tools and LLVM (clang-cl); it fetches the WebView2 SDK
by checksum. On another system `cmake -S native/windows` builds and runs the shell's window-free tests only.
`Worship Rig.exe --dev-tools` gives F12; `--data-root <folder>` puts everything it writes there.

## Where things are

| | |
|---|---|
| `%APPDATA%\Worship Rig` | `backups\` (newest 10), `settings.json` (window, pad folder), `user-samples.json` |
| `%LOCALAPPDATA%\Worship Rig` | `WebView2\` (the page's storage: **the library**), `Logs\` (1 MB each, 4 at most, `crash.txt`) |
| `Music\Worship Rig` | recordings; `Samples\` = My Samples |

The library lives in the page's localStorage, as on the Mac. It is written when the browser process ends, so closing
waits for that (6 s at most) after writing a last backup. If the storage is empty at a start and there is a backup, the
app asks whether to bring the songs back.

## The page's calls (`rigShell`)

| call | on Windows | |
|---|---|---|
| `backupNow`, `latestBackup` | yes | the Mac's rotation and checks |
| `libraryEmpty` | Windows only | the page came up without songs: offer the newest backup |
| `getInfo` | yes | |
| `saveFile` | yes | Windows' save dialog |
| `userSamplesDir`, `rescanUserSamples`, `openUserSamplesFolder` | yes | `rig_hostkit`; patch packs through `/api/user-patches` |
| `openFolder`, `revealFile` | yes | Explorer; also the log folder |
| `openDoc` | yes | on GitHub: Windows has no program for `.md` |
| `choosePadFolder`, `listPads` | yes | |
| `usePadFolder` | yes | the pad folder an imported library names, when it is on a drive of this PC; a Mac's path is skipped |
| `windowState` | yes | hidden = minimised |
| `busPublish` | yes | checked (`rig_bus.h`), then to the phones; `src/remote/remote_shell.*`, tested as `win.remote` |
| `copyDetails`, `openReleases`, `titleBar` | Windows only | Settings › About; the title bar's light or dark |
| `deletableSamples`, `trashUserSamples` | yes | "Delete sounds…": the core's checks (`sample_delete.h`), then the Recycle Bin (`src/files/recycle.h`): what Windows would delete for good stays |
| `addSamples`, `addDropped` | Windows only | a sound pack from a folder or a zip, chosen or dropped: copied beside My Samples, read, then put in its place; never over another without asking (`src/files/bring.h`). A folder of plain sound files can become My Pads |
| `hotkeysApply` | yes | `RegisterHotKey`; keys are places on the keyboard, as recorded. Another program's combination answers `taken` |
| `setMenuBarMode`, `getMenuBarState` | yes | an icon by the clock with the Mac's status menu, no popover; closing the window hides it and writes a backup. Without a taskbar the window is minimised instead |
| `setLoginItem`, `getLoginItem` | yes | `HKCU\…\Run`, `--hidden`: no window if the icon is on. Switched off in Task Manager = `requiresApproval` |
| `updateInfo`, `updateSetEnabled`, `updateFetch`, `updateSaveCache`, `updateOpen`, `updateInstall`, `updateInstallStatus` | yes | `src/update/update.h`: only releases tagged `windows-…`; Settings › PC › Updates off = no request. The setup installs it, the zip version only gets the download |
| `remoteInfo`, `remoteSetEnabled`, `remoteNewCode`, `remoteForgetAll`, `remoteSetFull`, `remoteAllow`, `remoteAllowScope`, `remoteDeny`, `remoteSetControl`, `remoteSetCharts`, `remoteSetPhonesCanApprove`, `remoteRemove`, `remoteRemovePairing`, `remotePublish`, `remoteReply` | yes | Settings › PC › Phone remote, off by default; `settings.json` "remote". What Windows' firewall and the kind of network say is shown (`net_look_win.cpp` only reads) |
| `garageBand…` (80) | no | Sounds & Samples says how to bring packs from a Mac |
| `au…` (95) | no | a song's Audio Unit says "it plays in Worship Rig on the Mac" |
| `pluginInvoke`, `pluginKeysEvent`, `pluginLogs`, `pluginPanelInput`, `pluginPanelShown`, `pluginPanelStart`, `pluginPanels`, `pluginPauseAll`, `pluginPlayEvent`, `pluginSetPlayUnder`, `pluginSoundEvent`, `pluginSoundRemove`, `pluginSounds`, `pluginSoundsAdd`, `pluginStart`, `pluginStateEvent`, `pluginStop`, `pluginSurroundEvent`, `pluginWindowOpen` | yes | the plugins that run: `src/plugins/run/host.cpp` |
| `pluginGrantList`, `pluginGrantPick`, `pluginGrantRevoke`, `pluginImportCancel`, `pluginImportRun`, `pluginImportScan`, `pluginImportState` | no | plugins that import sounds don’t start here; the answer says so |
| the other `plugin…` | yes | what is installed, allowed, in the catalogue: `src/plugins/store/`, `Plugins::methods()` |

The files 80 and 95 return at once when the platform isn't `macos`, so their members don't
exist and the page leaves the controls out, as on the iPad. Settings › About names what is missing. An unknown call
answers `{error}`.

Words: `app/js/shared/platform.js` (`os()`), one flag (`rig.platform === 'windows'`); elsewhere every text is unchanged.

## Plugins that run (`src/plugins/run`)

| file | what |
|---|---|
| `session.*`, `policy.*`, `run_limits.h` | every rule about a plugin's messages: permissions, rates, shapes, the 2 s after a press. Plain C++, with the Mac's tests and vectors (`tests/plugins_run_test.cpp`) |
| `page.*`, `page/*.js` | a plugin's page, locked down; the header lists the layers. All plugins share a browser of their own, apart from the app's (`%LOCALAPPDATA%\Worship Rig\WebView2-plugins`, nothing is kept in it) |
| `runner.*` | start, hello, pings, restart after 1, 5, 30 s, the third failure in ten minutes stops it |
| `host.*`, `sounds.cpp`, `window.*` | what plugins may do, through the same `window.__rigShell.plugin…` functions of the page as on the Mac |
| `user_sounds.*` | the person's own sounds of a plugin |
| `net_rules.*`, `net_broker.*`, `net_wire.*`, `net_tls_win.cpp` | a plugin's network (`net`): the rules, one broker for each run, one thread for all connections, TLS by Schannel. Its page still has none |

A plugin's network is the Mac's, rule for rule, with its test cases (`tests/plugins_net_test.cpp`, a fake server on this
machine, on any system; `plugins_tls_test.cpp`, Windows, a certificate made by the test). Different: the Mac forbids a
connection the loopback interface; Windows can't, so both ends are compared once it is connected. Not asked, on either: whether
a certificate was withdrawn. Never tried: a real device, `.local` names, a proxy in between.

Not here: plugins that import sounds (kind `importer`): Start says so.
Shift held at the start, or `--no-plugins`: none starts by itself. Hidden pages keep their clocks (the browser's flags),
so the Mac's page hold and page clock have no counterpart.

## When something breaks

- The page's process ends: panic, the recording is closed, the page is loaded again; twice within a minute: a page that
  says so, with a link. The browser process ends: the same with a new one, then words.
- No WebView2: a message with Microsoft's page. The exe alone, or run inside the zip: a message that says to extract it.
- The app ends: `crash.txt` (address as `Worship Rig.exe+0x…`; the `.pdb` of a build is in the run's `windows-app-logs`),
  and the next start says so and offers "Copy details" (no user folder, account or computer name in it).

## Self-test

`"Worship Rig.exe" --self-test --out <folder>`: no sound card, no keyboard, nobody there; data under
`%TEMP%\Rig José Ñandú 音 <n>`. It starts the app seven times: `main` (page, bridge, songs, what it costs, a key, a switch,
snapshots, the drone, a recording, files, links, pads, My Samples, details, backup, pictures, every Settings page's words,
a page crash), `again` (the library is still there; a second start; two crashes), `lost` (storage deleted, songs back
from the backup), `crash` (the note), `sound` (Windows' own sound: with an output it plays, without one the page says so;
`--only sound` runs this one alone), `mac` (with `--mac-library <file>`: a library exported on a Mac, imported
into an empty app; `test/fixtures/library-2x`), `plugins` (one made on the spot: its way in, everything its page tries to
get out, playing, sounds, panel, window, a hang, crashes). `--only ambient` goes online: the real Ambient out of the
catalogue plays a mood, Afterglow goes on from what was played, an older one updates itself or waits for a yes, a sound
pack comes; a bad network shows as NOT TESTED. `--only ambient-card` (`ci/sound.ps1`): Ambient through Windows' own sound,
read from Windows' meter. Results: `self-test.json`, `self-test.txt`, pictures and logs.

`ci/app.ps1` runs it three times: `--only sound` first, everything from a folder named `Rig Jörg é`, and everything again
where the installer put the app; then it uninstalls and checks that the program is gone and the songs' folders are not. A
job of its own runs `--only sound` on the packaged app with a virtual sound card: the machine that makes the files never
gets that driver.

## Sound and MIDI (`src/io`)

| file | what |
|---|---|
| `audio_out.*` | opens, follows the default, goes back to the chosen output, reopens a stream that ended. Any system |
| `audio_driver_ma.cpp` | WASAPI through miniaudio (shared, IAudioClient3 where it gives small buffers), and the silent device |
<<<<<<< HEAD
| `midi_io.*`, `midi_api_win.cpp` | ports, ids, hot-plug, clock and notes out; WinMM |
| `midi_goodbye.h` | quitting: the engine ends what other synths still hold, and the app waits for that before the ports close |
=======
| `midi_io.*`, `midi_api_win.cpp` | ports, ids, hot-plug, MIDI out (clock, synths); WinMM |
>>>>>>> win-io
| `decode_mf.cpp`, `mp4_trim.*` | m4a through Media Foundation; where the music starts and ends |
| `probe_main.cpp` | `rig-win-probe.exe` |

`cmake -S native/windows/src/io` builds the logic and its tests on a Mac or Linux too. ctest: `win.io-audio`, `win.io-midi`,
`win.io-decode` need no hardware (fakes, miniaudio's silent device, Windows' own encoder); `win.io-card` says NOT TESTED
unless `RIG_CARD` is set.

**Real WASAPI**: job `sound` of `windows.yml`, `ci/sound.ps1`, on windows-2025 and windows-2022, also alone on an earlier
run's files (`-f parts=sound -f from_run=<id>`). The card is Scream 4.0 (MS-PL). What it took to learn:
- its author's certificate has run out, so Windows asks whether to install it and devcon waits for ever; meanwhile the
  device shows as "OK" without a driver. The job signs the driver's file list with a key made on that machine (GitHub's
  machines run in test mode). Look at the driver, not at the status.
- one card only: two share a static work item. A run with two ended with the machine gone (no logs, so that is a guess).
- `UseIVSHMEM` without such a device makes it drop the sound instead of sending it over the network.
- Windows won't remove its driver while it plays: the output is switched off in Windows' settings instead.

Measured in run 51455402618, both systems: 64, 128 and 256 asked, 480 frames granted; 512 asked, 528 granted; 22 ms by
Windows' figures; 440 Hz heard back from the mixer; 60 s without a hole; 48 to 44.1 kHz and back. The switched-off output
and the callbacks of the device's own size (`noFixedSizedCallback`) came after it.

MIDI out: WinMM has no time stamps, so each output has a thread that waits for a message's moment (a high-resolution timer) and
hands it over then: never early; how late, `win.io-midi` prints ("a note reaches the driver after its time by"). What the
driver and the cable add is not in it: 1 ms a note on a MIDI cable. A port another program holds is `busy`, tried again
every 3 s; when it is free, and when a port was pulled and put back unnoticed, the engine is told "gone, back" and sends
the program and the pedal again. Ending the app sends what is due within 250 ms and ends every note of ours.

A hole in the sound: "Copy details" has `late` (our callback came when the card had played all it held), `wentSilent` (the
engine gave zeros after sound: a note's end, or a fault under a held one) and `longestMs`. Neither moved = Windows' mixer,
the driver or, in the tests, the recorder. One such hole of 480 frames came on windows-2022 before `late` was compared
(run 51462749696) and not since.

**Never tried**: a real card and its delay, fewer than 480 frames granted, more than two outputs on hardware, moving
between two real outputs, unplugging, Bluetooth, sleep, exclusive use by another program, any real MIDI port. Server 2025
has no MIDI service, so nothing can send into WinMM there; `midiInProc` is one line around the tested function.
