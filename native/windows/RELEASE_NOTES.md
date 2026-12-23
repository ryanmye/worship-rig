# Worship Rig for Windows: a first alpha

**Nobody has played this version on a real Windows PC yet.** Please try it at home and tell us what happens. **Don't use it in a service.**

It has the same sounds, songs and screens as the Mac app.

## You need

- Windows 11, or Windows 10 (22H2), on a normal 64-bit Intel or AMD PC. Not a PC with a Snapdragon (ARM) chip.
- Microsoft's WebView2. Windows 11 has it, and most Windows 10 PCs too. If it's missing, the app says so and shows you where to get it.
- About 150 MB of space.

## Install

- **Worship-Rig-Windows-x64-alpha-setup.exe** installs it for you, with an entry in the Start menu. No administrator needed.
- **Worship-Rig-Windows-x64-alpha.zip** runs without installing. Right-click it, choose *Extract All*, then open *Worship Rig* in the new folder. It doesn't run from inside the zip.

Windows will probably say **"Windows protected your PC"**, because the app isn't signed yet. Press *More info*, then *Run anyway*. Do that only if you got the file from this page.

## What should work

- Playing: all built-in sounds, layers, effects, the drone, snapshots, setlists, the metronome, chord charts, Easy Transpose
- USB keyboards and controllers, and the computer's own keyboard
- Recording to WAV
- Your own samples, pads and song packs, also .m4a files
- Your songs from a Mac: *Export library* there, *Import…* here (both in Settings › Library & Backup). Setlists, snapshots and chord charts come along
- Automatic backups of your songs

## What isn't there yet

- Plugins, and the phone remote
- Global shortcuts, and staying open in the background
- Deleting your own sounds inside the app. Delete their folder in Explorer instead
- Updating by itself. Look at this page for newer versions; the app never goes online to check
- Importing from GarageBand, and Audio Units: these only exist on a Mac
- ASIO drivers. The app uses Windows' own sound system, so the delay between key and sound may be longer than on a Mac. We don't know yet how it feels on real audio interfaces

If another program is using your keyboard, Windows 10 may not let Worship Rig have it. Settings says so. Close the other program, and Worship Rig takes the keyboard a few seconds later.

## What has been checked, and what hasn't

- **Checked by a machine** (Windows Server 2025): it installs and uninstalls, starts, plays notes, records, switches songs, keeps your songs after closing or a crash, brings them back from a backup, and takes over a library from the Mac app. The sound it makes matches the Mac's.
- **Sound, only through a pretend sound card**: on Windows Server 2025 and 2022 the app played through Windows' sound system for a minute without a gap, in tune, and went on when the sample rate was changed. That card isn't real hardware: no real sound card has been tried. If you hear nothing or it crackles, that is the first thing we want to know.
- **Tried by nobody**: a real keyboard, a USB interface, Bluetooth, pulling an interface out while playing, sleep and wake, the delay between key and sound, a normal Windows 10 or 11 PC, a full service.

## Tell us

What we most want to know: does it start, does your keyboard play, how is the delay, does the sound crackle?

1. In Worship Rig: Settings › About › **Copy details**. Your name and folders are taken out.
2. Open an issue at https://github.com/ryanmye/worship-rig/issues, paste, and say what you did and what you heard.

No sound at all? Run **rig-win-probe.exe** from the app's folder too and paste what it says. It plays only silence.

If the app closes by itself, it offers the same details the next time you open it.

Uninstalling (Windows Settings › Apps) leaves your songs, backups, recordings and samples on the PC.
