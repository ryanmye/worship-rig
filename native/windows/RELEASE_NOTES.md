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

## Included

- All built-in sounds, effects, layers, the drone, snapshots, setlists, the metronome and chord charts
- MIDI keyboards and controllers, and the computer keyboard
- WAV recording, user samples, pads and song packs
- Import of a library exported from the Mac version (Settings › Library & Backup)
- Automatic backups

## Known limitations

- Plugins, the phone remote, global shortcuts and automatic updates are not available.
- Audio Units and GarageBand import are available on the Mac only.
- ASIO is not supported. Audio uses the Windows sound system, and latency may be higher than on a Mac.
- Another program that is using a MIDI keyboard may prevent Worship Rig from opening it.

## Testing to date

Automated tests on Windows Server 2022 and 2025 with a virtual audio device cover installation, playback, recording, song storage and library import. The application has not yet been tested with a physical audio interface, a MIDI keyboard or a typical Windows PC.

## Reporting a problem

1. In Worship Rig, open Settings › About and select **Copy details**. Your user name and folder names are removed.
2. [Open a GitHub issue](https://github.com/ryanmye/worship-rig/issues/new), paste the details, and describe what you did and what happened.
3. For audio or MIDI problems, also run **rig-win-probe.exe** from the application's folder and include its output.

Uninstalling the application does not delete songs, backups, recordings or samples.
