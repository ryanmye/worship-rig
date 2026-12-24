# Worship Rig for Windows (alpha)

**This version has had very little testing.** It is not recommended for use in a service.

**Please report any problems by [opening a GitHub issue](https://github.com/ryanmye/worship-rig/issues/new).**

## Requirements

- Windows 10 (22H2) or Windows 11, 64-bit, Intel or AMD. ARM processors are not supported.
- Microsoft Edge WebView2 Runtime, which is included with Windows 11. If it is missing, the application provides a link.
- Approximately 150 MB of disk space.

## Installation

- **Worship-Rig-Windows-x64-alpha-setup.exe** installs the application for the current user. Administrator rights are not required.
- **Worship-Rig-Windows-x64-alpha.zip** runs without installation. Extract the archive before opening *Worship Rig*.

The application is not signed, so Windows may display "Windows protected your PC". To continue, select *More info*, then *Run anyway*. Only do so for files downloaded from this page.

## Updating from alpha 1

Alpha 1 cannot update itself. Please download the setup from this page once; it replaces the installed version, and your songs stay. From this version on, Settings › About says when a new Windows version is available and installs it when you select **Update and restart**. Settings › PC › Updates turns these checks off. The zip version does not update itself.

## New in this version

- **Plugins** (Settings › Plugins): signed plugins from Worship Rig's catalogue, such as Ambient, and plugins from a folder. Each runs in a locked page of its own and asks first what it may use. Holding Shift while Worship Rig starts keeps all plugins off.
- **More sounds** (Settings › Sounds & Samples): free sound packs, for example a concert grand.
- **Phone remote** (Settings › PC › Phone remote): off until it is switched on, and only for devices on the same network. While Windows is locked, control from phones is restricted.
- **Global shortcuts** (Settings › PC › Global shortcuts): change songs or snapshots, stop all notes and adjust the master volume from any program. Off until switched on.
- **Running in the background** (Settings › PC › Keep playing): closing the window leaves the sound running and an icon in the notification area, with the songs, Panic and Quit. Off until switched on.
- **Start with Windows** (Settings › PC): opens Worship Rig at sign-in. Off until switched on.
- **Updates**: see above. With the switch off, the application makes no request for updates or for the plugin catalogue.

## Included

- All built-in sounds, effects, layers, the drone, snapshots, setlists, the metronome and chord charts
- MIDI keyboards and controllers, and the computer keyboard
- WAV recording, user samples, pads and song packs
- Import of a library exported from the Mac version (Settings › Library & Backup)
- Automatic backups

## Known limitations

- Plugins that connect to other devices or to the internet, such as SetFlow, and plugins that import files do not run yet.
- Windows may ask once whether Worship Rig may use the network when the phone remote is switched on. Allow private networks only.
- Windows may place the notification-area icon behind the ^ arrow in the taskbar.
- The PC does not go to sleep by itself while Worship Rig is running, including in the background.
- On keyboards with an AltGr key, include the Windows key in shortcuts, because Ctrl+Alt types characters there.
- Audio Units and GarageBand import are available on the Mac only.
- ASIO is not supported. Audio uses the Windows sound system, and latency may be higher than on a Mac.
- Another program that is using a MIDI keyboard may prevent Worship Rig from opening it.

## Testing to date

Automated tests on Windows Server 2022 and 2025 with a virtual audio device cover installation, updating, playback, recording, song storage, library import, plugins and the phone remote. The phone remote, the shortcuts and the notification-area icon have only been tested by automated checks, not with real phones or on a person's PC. The application has not yet been tested with a physical audio interface, a MIDI keyboard or a typical Windows PC.

## Reporting a problem

1. In Worship Rig, open Settings › About and select **Copy details**. Your user name and folder names are removed.
2. [Open a GitHub issue](https://github.com/ryanmye/worship-rig/issues/new), paste the details, and describe what you did and what happened.
3. For audio or MIDI problems, also run **rig-win-probe.exe** from the application's folder and include its output.

Uninstalling the application does not delete songs, backups, recordings or samples.
