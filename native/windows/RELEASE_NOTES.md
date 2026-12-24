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

## Updating

- **From alpha 2:** select **Update and restart** in Settings › About, or download the setup from this page. Your songs stay.
- **From alpha 1:** please download the setup from this page. Alpha 1 cannot update itself.
- The zip version does not update itself.

## New since alpha 2

- **Plugins that connect to other devices or to the internet**: they start on Windows and ask first which addresses they may reach. SetFlow itself has not been tested on Windows.
- **Sound packs**: *Add a folder…* and *Add a zip…* in Settings › Sounds & Samples place a sound pack in My Samples. An existing pack of the same name is replaced only after confirmation.
- **Files dropped on the window**: sound packs (a folder or a zip file), songs, libraries and chord charts. A folder of pads can become My Pads. While Perform Lock is on, nothing is added.
- **Delete sounds…** (Settings › Sounds & Samples) lists your own samples and moves the selected ones to the Recycle Bin. Sounds that the Recycle Bin cannot hold are not deleted.
- **Right-click** in a plugin's window offers Copy and Paste only.
- **Corrected**: a plugin's window, such as Ambient's, could stay empty until its size was changed.

## New from version 2.11

These features are the same as in the Mac version:

- **Setlists**: select the set's name to reorder, skip or remove songs, or to choose what plays next, with Undo.
- **A key for one set only**: the song in the library keeps its own key.
- **Effects on one sound** (Edit › a sound › Effects): rotary speaker, drive, tremolo, phaser, ensemble and compressor.
- **Step pattern** (Edit › a sound › Chord & Arp): 8, 16 or 32 steps in time with the song.
- **Key note**: a sound can hold or repeat the song's key note.
- **MIDI out** (Edit › a sound › Advanced): a sound can also play a connected synthesizer, or only the synthesizer. On Windows this has only been tested with a simulated MIDI port.

## Included

- All built-in sounds, effects, layers, the drone, snapshots, setlists, the metronome and chord charts
- MIDI keyboards and controllers, and the computer keyboard
- WAV recording, user samples, pads and song packs
- Signed plugins such as Ambient, and free sound packs under *More sounds*
- Phone remote, global shortcuts, running in the background and starting with Windows (Settings › PC); each is off until it is switched on
- Import of a library exported from the Mac version (Settings › Library & Backup)
- Automatic backups

## Known limitations

- Plugins that import files do not run yet.
- For plugins that connect to a device, please enter its address as a number, for example 192.168.1.20. Names ending in `.local` have not been tested. Proxy settings are not used.
- Windows may ask once whether Worship Rig may use the network when the phone remote is switched on. Allow private networks only.
- Windows may place the notification-area icon behind the ^ arrow in the taskbar.
- The PC does not go to sleep by itself while Worship Rig is running, including in the background.
- On keyboards with an AltGr key, include the Windows key in shortcuts, because Ctrl+Alt types characters there.
- Audio Units and GarageBand import are available on the Mac only.
- ASIO is not supported. Audio uses the Windows sound system, and latency may be higher than on a Mac.
- Some MIDI drivers allow only one program at a time. If another program is using a keyboard or synthesizer, Worship Rig says so and tries again.
- Single audio files cannot be added as sounds. A sound pack is a folder with a `manifest.json` file.

## Testing to date

Automated tests on Windows Server 2022 and 2025 with a virtual audio device cover installation, updating, playback, recording, song storage, library import, plugins, sound packs and the phone remote. Plugins that use the network have only been tested against a simulated server. Dropping files has been tested through the browser component's test interface, not from Explorer. The phone remote, the shortcuts and the notification-area icon have only been tested by automated checks, not with real phones or on a person's PC. The application has not yet been tested with a physical audio interface, a MIDI keyboard, a synthesizer or a typical Windows PC.

## Reporting a problem

1. In Worship Rig, open Settings › About and select **Copy details**. Your user name and folder names are removed.
2. [Open a GitHub issue](https://github.com/ryanmye/worship-rig/issues/new), paste the details, and describe what you did and what happened.
3. For audio or MIDI problems, also run **rig-win-probe.exe** from the application's folder and include its output.

Uninstalling the application does not delete songs, backups, recordings or samples.
