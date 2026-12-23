# Worship Rig

Project page: https://ryanmye.github.io/worship-rig/

Worship Rig turns your Mac and a MIDI keyboard into a live keys rig for church, ambient and lofi sets.
Plug in your keyboard, pick a song, and play. You get grand and upright pianos, electric pianos, organ, pads,
strings, synths, mallets and guitars (see [Sounds](#sounds)), a key "drone" pad that holds the song's key underneath
you, and one-button song changes that never cut off a note you're holding. It can also record your playing to a WAV
file, and play sampled instruments you convert from GarageBand ([My Samples](#my-samples-garageband-and-your-own-sounds)).

New in 2.0 ([release notes](docs/release-notes-2.0.md)): a new Mac app with its own sound engine, and an iPad app;
up to [16 sounds per song](#songs-and-setlists); song changes that you [cue, then Go](#songs-and-setlists);
[scenes](#scenes-verse-chorus-bridge) that also bring their own Space, Echo and drone;
[MIDI Learn on any setting](#midi-learn-map-a-footswitch-to-next-song); [chord charts](#chord-charts);
[colour-blind colours](#settings); and a [redesigned layout](#the-new-layout).
New in 1.1: a [click with a count-in](#click-and-count-in), [scenes](#scenes-verse-chorus-bridge), a
[touch that fits your keyboard](#your-keyboards-touch), and, in the 1.x Mac app, global shortcuts, an update check and
a GarageBand importer.

It runs three ways, with the same screens:

- **As a Mac app** ("Worship Rig.app", 2.0): macOS 14.5 or later, on Apple Silicon (M1 or later) or, from 2.8, Intel. It
  plays through Worship Rig's own engine. This is the recommended way. On an older macOS, use
  [Worship Rig 1.1.2](https://github.com/ryanmye/worship-rig/releases/tag/v1.1.2).
- **On an iPad** (2.0, iPadOS 17.5 or later), installed from Xcode: see [The iPad app](#the-ipad-app).
- **In Google Chrome**: double-click `Start Worship Rig.command`. Chrome plays through the browser's own audio
  engine, which plays the first four sounds of a song.

**The old 1.x Mac app (Electron) stops at 1.x.** On the Mac, 2.0 is only the new app above: there is no 2.0
version of the old one. The latest 1.x, 1.1.2, stays on the Releases page (link above), under the GNU GPL v3 like
every 1.x release (source: the `v1.*` tags).

Nothing is downloaded while you play. Everything, the sounds included, lives on your Mac (or iPad). The Mac app's
only trip online is a once-a-day check for a newer version, which you can switch off (Settings › Mac › Updates in
2.0, Settings › About in 1.x). The phone remote (2.0, off by default) works only on your local network.

**Not on the iPad:** the GarageBand importer, menu-bar mode, global shortcuts, the update check and the phone remote
(the Mac serves it). The full 2.0 list, with what has not been tried on real hardware yet, is in the
[2.0 release notes](docs/release-notes-2.0.md). Some sections below still describe the 1.x Mac app; where they differ
from 2.0, the release notes are right.

---

## Get the Mac app

**Download** `Worship-Rig-arm64.dmg` from the [latest release](https://github.com/ryanmye/worship-rig/releases/latest),
open it and drag Worship Rig to Applications. The first open needs the steps in
[Running on your Mac](#running-on-your-mac) (the app is ad-hoc signed, not notarized). Coming from 1.x? Open the old app
once and quit it first, so 2.0 can bring your library over: see
[Bringing your 1.x library over](docs/release-notes-2.0.md#bringing-your-1x-library-over).

**Build the 2.0 app yourself.** You need an Apple Silicon Mac with macOS 14.5+, Xcode 15.4 or later (opened once), and
`brew install cmake ninja xcodegen`. Then, from the `worship-rig` folder:

```
bash native/apple/scripts/package-release.sh --clean
```

It builds the core, generates the Xcode project, builds the Release app (arm64, ad-hoc signed like 1.x), checks it
and packs it. The app is `native/apple/build/dd-release/Build/Products/Release/Worship Rig.app`, and
`native/apple/build/release-dist/` holds `Worship-Rig-arm64.dmg` / `.zip`, their sha256 and the sizes. The release
workflow runs the same script. The full steps, with the errors to expect, are in
[native/apple/README.md](native/apple/README.md). (`tools/mac/check.sh` builds the Debug configuration as a check; the
Release build has not been run yet.)

### The 1.x app (Electron), from this folder

`npm start` and `npm run build:mac` still run and build the Electron app from this folder: the 1.x shell with the
browser's engine (it plays the first four sounds of a song). The steps below are for it.

This build is for testing from source only. It is never released: 2.0 has no Electron release, and the build still
calls itself 1.1.2 (`package.json`). For the real 1.x app, download
[1.1.2](https://github.com/ryanmye/worship-rig/releases/tag/v1.1.2), or build it from the `v1.1.2` tag, whose code is
under the GNU GPL v3 (`LICENSE-1.x.md`). Code built from this branch is under this branch's licence (`LICENSE`).

You need an Apple Silicon Mac (M1 or newer) and **Node.js** from <https://nodejs.org> (the "LTS" installer).

1. Open **Terminal** (press ⌘-Space, type *Terminal*, press Return).
2. Type `cd ` (with a space after it), drag the `worship-rig` folder onto the Terminal window, and press Return.
3. Run these two commands one after the other. The first takes a few minutes; it downloads the build tools.
   ```
   npm install
   npm run build:mac
   ```
4. The app is now in `dist/mac-arm64/Worship Rig.app`. Open it from there. **Don't drag it into Applications if you
   have the 2.0 app:** both are called "Worship Rig.app", so it would replace 2.0.
   (A `.zip` and a `.dmg`, `dist/Worship-Rig-arm64.zip`/`.dmg`, are made too, for moving it to another Mac; the same
   caution applies there.)

**First launch:** double-click the app. It isn't from the App Store, but the build signs it for this Mac,
so it just opens. A copy moved to *another* Mac through a browser, AirDrop or Messages needs one extra step the
first time: see [Running on your Mac](#running-on-your-mac).

Want to try it without building? From the same Terminal folder run `npm start`.

## Run it in Chrome instead

Double-click **`Start Worship Rig.command`** in the `worship-rig` folder. A Terminal window opens (leave it open
while you play; closing it stops Worship Rig), and Chrome opens Worship Rig in its own window.

- If Node.js isn't installed, the window tells you where to get it.
- The first time, macOS may ask whether you want to open a file downloaded from the internet. Click **Open**.
- Chrome asks whether Worship Rig may use your **MIDI devices**. Click **Allow**.
- Chrome needs one click on the page before it will make sound ("Click to start audio"). The Mac app doesn't.
- Songs you make in Chrome and songs you make in the Mac app are stored **separately**. To move them across,
  use **Export library** in one and **Import…** in the other (**Settings › Library & Backup**).
- **Only one Worship Rig window plays.** If you double-click the launcher again while Worship Rig is already open,
  no second window opens (the Terminal says so; switch to the one you have). If a second window does get opened
  (for example by typing the address into another tab), it shows *"Another Worship Rig window is open — this one is
  read-only and muted"*: it makes no sound, ignores the keyboard and saves nothing, so two windows can never play
  every note twice or undo each other's edits. Close the other window and this one takes over by itself.
- If Chrome's pad folder is still allowed, it reconnects by itself when Worship Rig starts; otherwise Settings shows
  **Reconnect** (Chrome asks once).
- Chrome plays the first four sounds of a song; sounds 5 to 16 play in the 2.0 Mac and iPad app (Edit and Perform
  say so). The 2.0 Sound choices (voices per sound, buffer size, total voice limit) apply only there too.

## Connect your keyboard

1. Plug the keyboard in with USB (or a USB-MIDI interface) **before or after** opening Worship Rig; either works.
2. The MIDI light on the Perform screen turns on when notes arrive, and your keyboard's name appears next to it.
3. If there's no light: check **Settings → MIDI input**. "First keyboard" works for most setups. "All inputs" listens
   to everything (it can double notes if your keyboard shows up twice). You can also pick one device by name.

If you unplug the keyboard mid-song, any notes it was holding are released, so nothing gets stuck. Plug it back in
and keep playing.

### Your keyboards (touch)

Every keyboard feels different: on one, soft playing comes out too loud; on another, you have to hammer it.
**Settings → MIDI keyboard → Your keyboards** lists every keyboard you've plugged in, plus the computer keys.

- **Touch…** gives one keyboard its own feel. Press **Fit to my touch**, play six soft notes and then six hard ones,
  look at the curve, and press **Use this**. **Back to standard** undoes it.
- **Remember** tells the app to pick that keyboard when the input is set to **First keyboard (automatic)**.
  **Forget** clears what was saved for it.
- Each keyboard's touch is saved on this Mac under the keyboard's name. It isn't included when you export your
  library, and an import doesn't replace it.
- Sounds set to **Normal** touch follow the keyboard's own touch. To give one sound its own curve, use **Own** in
  Edit's **Touch** setting.

No keyboard handy? Your computer keyboard plays notes too: **A W S E D F T G Y H U J K O L P ;** play C4 up to E5,
**Z / X** shift the octave down or up, and **Space** is the sustain pedal.

## Sustain pedal and polarity

Plug the sustain pedal into your keyboard's **Sustain** jack. If the sound holds when your foot is **up** and stops
when you press down, your pedal is "the other polarity" (common with cheap square footswitches). Turn on
**Settings → Invert sustain pedal**. The first-run "press your pedal" step checks this for you.

## Songs and setlists

A **Song** is a complete sound. It sets which instruments are playing, how loud each one is, the effects, which
key you play in and which key the band hears, the drone, and what the wheels do. A song has 1 to 16 **sounds**
(slots): **+ Add instrument** on Perform adds one, a strip's **⋯ › Remove** takes it away, and Perform scrolls
sideways when they don't all fit. A new song starts with four, which 1.x named by role:

| Slot | Colour | Usually |
|---|---|---|
| Keys | orange | piano / electric piano / organ |
| Pad | green | the soft sustained sound |
| Extra | blue | bells, strings, a second texture |
| Bass | purple | left-hand bass (low notes only) |

The [new layout](#the-new-layout) drops these role names: every sound is an instrument like the others, named by
what it plays, and coloured by its position.

A **Setlist** is the order of songs for a service. Step through it with the **◀ ▶** buttons, the **← →** arrow keys,
**⌘← / ⌘→**, or a footswitch (see MIDI Learn). When you switch songs, notes you're already holding (or holding with
the pedal) keep ringing on the old sound until you let go. Only new notes use the new song, so switches are
seamless. The **Ready** light means every song in the setlist is loaded and switching will be instant.

**Cue, then Go (2.0).** Tapping a song in the setlist *cues* it: nothing changes until you press **Go** (the Next
button), and Go waits until the cued song has loaded. Each song shows whether it is playing, cued, ready, loading or
not loaded. Tap the cued song again (or ✕) to clear the cue. With nothing cued, Next plays the next song as before. A
footswitch learned to Next Song, the → key and the menu's Next also play the cued song; Previous Song clears the cue.

A **Scene** is a saved set of levels inside one song (for example verse, chorus and bridge): see
[Scenes](#scenes-verse-chorus-bridge).

Worship Rig comes with 19 factory songs. Each one has a note explaining what it's for and what the wheels do.

| Category | Songs |
|---|---|
| Worship | Sunday Pad + Piano, Building Swell, Prayer Wash, Organ Swell, Anthem, Gospel Stab + B3, Upright + Pad |
| Keys | Grand Piano, Rhodes, Felt Piano, Clav Funk |
| Lofi | Lofi Rhodes, Dusty Piano |
| Ambient | Glass Ocean, Sub + Shimmer, Music Box Lullaby, Dream Juno |
| Synth | 80s Ballad, Synthwave |

Change them as much as you like: **Reset to factory** puts one back the way it was. If you used an earlier version,
the eight newer songs (Anthem through Synthwave) are added to your library the next time you start Worship Rig.
Your own songs and setlists aren't touched.

## Click and count-in

Tap **Click**, next to the tempo on the Perform screen, to start a click at the song's tempo. Tap it again to stop.
The button is hidden for a song with no tempo, and Worship Rig always starts with the click off.

- The **Time** box in Edit's song header sets the song's time signature (4/4, 3/4, 2/4, 5/4, 6/8 or 12/8), saved
  with the song. In 6/8 and 12/8 the tempo counts the dotted quarter, the beat you'd tap.
- **Edit › Song** (also the sidebar's Click › **Count-in & level…**) has the **Count-in** (Off, 1 bar or 2 bars),
  what happens **After the count-in** (**Keep clicking** or **Go quiet**) and the click's level. These apply to every
  song.
- The click never holds up a song change. Press Next whenever you like, then tap Click when the leader is ready.
  If the click is running when you change songs, it picks up the new song's tempo within a beat, as a new bar.
- **In-ears only:** with an audio interface that has 4 outputs, **Settings → Audio → Click output → Outputs 3–4**
  puts the click on outputs 3 and 4, and the music stays on 1 and 2.
- Recordings leave the click out unless you turn on **Settings → Audio → Record the click**.
- **Settings → MIDI keyboard → Clock out** sends MIDI clock (with start and stop) to a drum machine or delay pedal
  while the click runs.

## Scenes: verse, chorus, bridge

A song can keep up to five **scenes** (three before 2.9): saved sets of levels that you step through while you play. A scene holds the
faders, the ON switches, the drone level and the mod wheel, and in 2.0 also each sound's Space and Echo amounts, the
song's Space room and Echo choice, and whether the drone is on and its sound. It doesn't change the instruments or the
key: a scene's drone plays in the key the song is played in. (Perform calls scenes *snapshots*, lets you name them,
and can give one a drone key of its own, counted from the song's key.)

1. Set the levels the way you want them for the verse.
2. Tap **+ Save** in the snapshots row under the song bar, or open **Quick** → **This song** and tap **Save as
   scene** 1.
3. Do the same for the chorus (scene 2) and the bridge (scene 3).

Perform then shows the scenes by name in the snapshots row. Tap one to play that scene, and tap **Own levels** to go
back to the song's own levels. A change glides over half a second, or over
1 to 8 bars if you choose that when you save it (Mac app, 2.9), and the notes you're holding keep sounding. To
use a footswitch, learn **Next scene** in MIDI Learn (below). One switch cycles through all the scenes. Every song
starts on its own levels, and a song with no scenes looks exactly as before.

## Sounds

Every instrument is on your Mac. None is streamed. In **Edit**, pick an instrument for a slot from these groups:

| Group | Instruments |
|---|---|
| Piano | Grand Piano (Salamander), Upright Piano, Bright Piano, Honky-Tonk Piano, Harpsichord |
| Electric Piano | Rhodes, Wurlitzer, Electric Grand, Clavinet |
| Organ | Gospel Organ, Soft Organ, Full Organ, Church Organ (drawbars, rotary speaker) |
| Synth Pads | Warm Pad, Glass Pad, Strings, Supersaw Pad, Juno Pad, Shimmer Pad |
| Synth Keys | Soft Keys (FM electric piano), DX E-Piano, Bell, Pluck, Poly Stab |
| Brass & Leads | Analog Brass, Square Lead |
| Bass | Sub Bass, 808 Sub, Synth Bass (play them mono, on the lowest note) |
| Mallets & Bells | Vibraphone, Celesta, Music Box, Marimba, Xylophone, Glockenspiel, Tubular Bells, Steel Drums |
| Guitar & plucked | Nylon Guitar, Steel-String Guitar, Clean Electric Guitar, Harp, Dulcimer, Kalimba |
| My Samples | whatever you add yourself (next section) |

By style:
- **Worship:** Grand or Upright Piano with Warm/Glass/Supersaw Pad and the key drone; Gospel Organ; Strings for builds.
- **Gospel / soul / funk:** Gospel Organ, Rhodes, Wurlitzer, Clavinet, Poly Stab, Synth Bass.
- **Ambient:** Glass, Shimmer and Juno Pads, Bell, Music Box, Celesta, with the Ambient space.
- **Lofi:** Soft Keys, Rhodes or piano through the Lofi Tape vibe.
- **80s / synthwave:** DX E-Piano, Juno Pad, Analog Brass, Square Lead, 808 Sub.

Every instrument is level-matched, so switching instruments in a slot doesn't jump in volume.

## Space, Echo and Vibe (FX presets)

The FX column in Edit has three preset menus (the Perform screen has quick Space and Vibe menus). Each one only
changes the settings it's about:

- **Space** sets the reverb: *Dry*, *Room*, *Stage* (the Sunday default), *Hall*, *Cathedral*, *Ambient Wash*.
- **Echo** sets the delay: *No Echo*, *Slapback*, *Quarter Note*, *Dotted Eighth* (the modern-worship ping-pong), *Ambient
  Trails*. The tempo-synced ones follow the song's **tempo**, so set that (or tap it) first.
- **Vibe** sets space, echo and the lofi/chorus amounts together: *Sunday*, *Full Set*, *Prayer*, *Jam*, *Lofi Tape*,
  *Ambient*.

The menus show the preset's name while the song matches it, and **Custom** once you change a knob. Picking a Space
never touches your echo, and the other way round. The newer factory songs use these presets, so you can see at a
glance which space each one is in.

## My Samples: GarageBand and your own sounds

*In the Mac app (1.x and 2.0), the iPad app (from its own Samples folder, no importer) and Chrome.*

Worship Rig can also play sampled instruments that live outside the app, in a **My Samples** folder:

- `Music/Worship Rig/Samples` in your home folder (the Mac app's **Rig → Open My Samples Folder** opens it, creating
  it if needed), and
- `user-samples/` inside the `worship-rig` folder, if you run Worship Rig from there.

Each sub-folder is one sample pack: a `manifest.json` plus its audio files (MP3, WAV, M4A/AAC, AIFF or CAF). The
instruments appear in the instrument picker under **My Samples**.

**GarageBand and Logic instruments.** If GarageBand or Logic is installed on your Mac, Worship Rig can convert their
sampled instruments (Steinway Grand Piano, strings, choirs and more) into this folder. It also works for sound packs
you downloaded in GarageBand.

- **Mac app:** **Settings → My Samples → Import from GarageBand / Logic…** lists the instruments with their size.
  Tick the ones you want and press **Import**. You can keep playing while it converts, and the new instruments show
  up in the picker without a restart. **Stop** doesn't leave a half-converted instrument behind. For the best result,
  install ffmpeg first (in Terminal: `brew install ffmpeg`); without it the Mac's own converter is used, which is
  slower.
- **Chrome, or from Terminal:** `tools/import-garageband.mjs` does the same. Step-by-step instructions are in
  [docs/garageband-import.md](docs/garageband-import.md) (also in the app: **Help → Importing GarageBand Sounds**).

Those sounds are Apple's and licensed to you for personal use only, so they stay on your Mac: Worship Rig never
copies them into the app, the build or git.

**Sounds from other apps.** You can convert sampled instruments you own from other apps too, if their licence allows it:
a pack is only a `manifest.json` and audio files. An example is the unofficial
[Sunday Keys converter](https://github.com/ryanmye/sunday-keys-converter-unofficial), which turns your own copy of Sunday
Keys for MainStage into a pack. It isn't part of Worship Rig, and neither is made or endorsed by Sunday Sounds. Buy the
sounds first, and keep the converted files to yourself.

After adding or removing packs, choose **Rig → Rescan My Samples** (or **Settings → My Samples → Rescan**). If a
message says to restart, quit and reopen Worship Rig.

### Patch packs and the Song bank (2.0)

A pack folder in My Samples can also hold whole songs, as song export files in `<pack>/songs/*.json`. They come into
your library by themselves, once each, at the end of the library. A newer version replaces a pack song only if you
haven't changed it, and a pack song you delete stays deleted. A pack whose `pack.json` says `"mode": "bank"` is a **Song
bank** instead: open it from **Setlist › + Add song › From the Song bank**, or **Settings › Sounds & Samples › Open Song
bank…**, and press **Add to library** for the songs you want. The folder layout is in
[docs/patch-packs.md](docs/patch-packs.md). Pack songs are your own files, like My Samples: Worship Rig never uploads or
shares them.

## Easy Transpose

Say the band plays in **B** but you'd rather play in **G** shapes. Set **Play In: G** and **Hear In: B** on the song.
You play G shapes and everyone hears B. The **− / +** buttons on the Perform screen move the key a half-step
("take it up one") without touching the song's settings. The drone always follows the **Hear In** key.

## Chord charts

Perform's sidebar has a **Chart** tab. Paste a chart, or import a ChordPro file (`.cho`, `.chordpro`, `.pro`) or plain
chords over lyrics (`.txt`), and the chords follow Easy Transpose and the song's key. A chart written in the relative
minor lines up too (an Em chart on a song in G). The chart scrolls by itself at the speed you set. It is a sidebar tab
or fills the stage (with small faders for each sound), and its text size goes in percent steps. A song's chart travels
with it in exports and backups. **Settings › Perform layout › Perform › Chord charts** turns the Chart tab and Edit's
Chart button off on this computer.

## Wheels and Swell

- **Mod wheel**: usually brings the **pad** in and out, so you can start on piano alone and swell the pad for the
  chorus. Until you touch the wheel it counts as "all the way up", so pads never start silent.
- **Expression pedal** (if you have one): does the same as the mod wheel by default. If it jumps too fast at the
  quiet end, set **Edit → Master → Wheels & pedal → Pedal curve** to **Log (fine when quiet)**.
- **Sustain pedal also swells the drone** (same place, per song): holding the sustain pedal brings the drone up
  slowly, and it sinks back when you lift your foot.
- **Pitch-bend wheel**: depends on the song. It might bend the synth pitch, lift the drone (push up) and
  tuck it away (pull down), switch the organ's rotary speaker between slow and fast, or do a lofi tape-stop.
- **No wheels?** Press **Swell** (or **Shift+↑**). The pad rises over a few seconds. Press it again to go back.
  **↑ / ↓** nudge an on-screen wheel.
- **Keyboard volume knob** (MIDI CC7) controls the master volume.

## Drone pads

The drone is a soft, endless pad in the song's key: root, fifth and octave, with no third, so it works under
major and minor chords alike. Turn it on per song (**Drone → Synth**). It crossfades smoothly when the key changes
and can keep going across song changes.

**Using your own pad recordings.** Many worship pad packs are free, for example:
- **Churchfront** "Warm" ambient pads: <https://churchfront.com/ambient-pads/> (free; they email you the
  download link).
- **Spread Worship** pads in all 12 keys (12 MP3s, about 19 minutes each): the free download link is in
  <https://spreadworship.com/blog/how-to-use-pads-in-worship/> (their "Simple Pads" pack on Gumroad is a paid,
  larger set).
Download one, unzip it anywhere (e.g. `Music/Pads`), then choose **Settings → Pad folder** (in 2.0: **Settings ›
Sounds & Samples › My Pads › Choose pad folder…**, on the iPad from Files). Worship Rig works out
each file's key from its name ("Pad - C#.mp3", "Warm Pad in Eb", "Ambient_Pad_-_F#m.mp3" …). Files it can't read
are listed so you can set their key by hand. Then set a song's drone to **Files**. For a minor song it plays the
relative major's file (A minor → C) unless you turn that off. Your pad files are never copied into the app.

## Recording

Press **REC** (or **⌘R**) to record exactly what comes out of Worship Rig. Press it again to stop.

- **Mac app:** recordings go straight to **Music → Worship Rig** as `Rig 2026-10-04 1030.wav`. No dialog. (In 2.0
  the engine writes the file itself; on the iPad it goes to **Files › On My iPad › Worship Rig › Recordings**.)
  The file is written as you play, so even if something crashes, everything up to the last few seconds is saved.
  **Help → Open Recordings Folder** takes you there.
- **Chrome:** Chrome asks where to save each recording. Be aware that Chrome only creates the real file when you
  press stop: if the Chrome window crashes or is force-quit mid-recording, that take is lost. If Chrome can't show
  the save dialog, it records internally and downloads the file to your **Downloads** folder when you stop.
- Recordings are 16-bit stereo WAV at your Mac's audio rate (usually 48 kHz). That's about 11 MB per minute.
- The click isn't recorded unless you turn on **Settings → Audio → Record the click**.

## MIDI Learn: map a footswitch to "Next Song"

The most useful thing you can do with MIDI Learn: put a footswitch on your keyboard's second pedal jack (or use a
button/pad on your controller), then go to **Settings → Keyboards & MIDI → MIDI Learn**, click **Learn** next to
**Next Song**, and press the footswitch. Now you can change songs without taking your hands off the keys. Do the same for
**Previous Song** if you have two. If a song has [scenes](#scenes-verse-chorus-bridge), learn **Next scene** (and
**Previous scene**) the same way.

You can also learn **Panic**, **Fade Out All**, **Swell**, and faders/knobs for each slot's level, the drone level,
the reverb level and the master volume. Learned faders use "pickup": a hardware knob does nothing until you move it
past the value on screen, so the sound never jumps.

**Any setting (2.0).** In Edit, right-click (Ctrl-click, or long-press) any slider, fader or level chip and choose
**Learn MIDI knob**, then move the knob; **Forget** removes it. Settings › MIDI Learn lists these
under the fixed rows.
A mapping belongs to a place ("sound 2's Space"), so it moves that place in whichever song is playing. One knob can
drive several faders. A knob move is an edit like a slider drag: the song shows its changed dot and Revert undoes it.
You can't learn under Perform lock, but learned knobs keep working there. On the iPad, Safari has no right-click
menu: use **Settings › MIDI Learn › Learn on Perform**.

## Other handy controls

- **Panic** (**⌘.** or **Esc**): silences stuck notes instantly and stops the click. A drone the song has on keeps
  going; a drone left on with no song behind it stops. Esc first closes whatever is open (a menu, the Quick sheet),
  and the next Esc panics; **⌘.** always panics at once. To make every Esc on Perform panic at once, turn on
  **Settings › Keyboards & MIDI › Esc always panics**.
- **Fade Out All** (**⌘⇧F**): everything, drone included, fades out over about 6 seconds. Good for the end of a
  prayer time. The next note you play brings the volume back.
- **Perform / Edit** (**⌘E**): the Perform screen is big and simple for the service. Edit is where you build songs.
- **Perform lock** stops accidental edits during the service. One press locks; unlocking needs a press-and-hold.
  Playing, the faders, PANIC, Go and the scene numbers stay live.
- The Mac app saves a backup of all your songs now and then and every time you close it (the last 10 are kept).
  **Settings › Library & Backup › Import latest backup…** puts the newest one back (your current songs are backed up
  first); also **Rig → Import Latest Backup…** and **Help → Open Backups Folder**. The Mac app also keeps your Mac's
  screen from going to sleep while it's open.
- Closing or quitting the Mac app while recording asks first. The part recorded so far is always kept.
- In the 1.x app, if audio has to restart during a recording (Restart audio, or the output device disappears), the
  take is split: the first part is saved and recording continues in a new file (a message says where).

## Settings

- **Latency** (the delay between pressing a key and hearing it): *Lowest* is best for playing. If you hear
  crackles, try *Balanced*, then *Safe*. The Perform screen shows the delay in milliseconds and warns above 40 ms.
- **Output device**: send the sound to your audio interface or the sound desk instead of the headphone jack.
- **Mono output**: turn on if the church sound desk takes a single (mono) cable from you.
- **Program Change**: off by default, because many keyboards send these by accident and would jump songs.
- **Touch** (MIDI keyboard): *Light* makes gentle playing louder; *Heavy* needs more force; *Fixed* ignores how
  hard you play. To give one keyboard its own touch, see [Your keyboards](#your-keyboards-touch).
- **Click output**, **Record the click** (Audio) and **Clock out** (MIDI keyboard): see
  [Click and count-in](#click-and-count-in).
- **Sound (2.0 Mac and iPad app):** **Voices per sound** (32 / 64 / 128, default 64), **Buffer size** (64 / 128 /
  256 / 512 frames, default 128; the line beside it shows what the Mac gave) and, under Advanced, **Total voice
  limit** (Auto / 128 / 256 / 512 / Off) and **Freeze drone to save CPU**.
- **Look › Appearance › Colour-blind colours** (Off / Red–green / Blue–yellow): instrument colours that stay apart
  for that kind of colour blindness, plus each instrument's number on its range bar and tab. Per computer.
- **Perform layout › Perform › Chord charts** turns the Chart tab and Edit's Chart button off on this computer.
- **Keyboards & MIDI › Program buttons**: *Cue (Go plays it)* or *Switch now*. A 1.x library that had Program Change
  on keeps *Switch now*.

## The new layout

2.0 has a redesigned layout, and it is the only one: on the Mac, the iPad and Chrome. There is no switch back to the
old screens.

- **Perform:** the instrument strips fill the stage (ON tile, fader and meter, Space / Echo / Octave / Sustain,
  Change and a ⋯ menu). Drag a strip by its ⠿ grip to reorder it. More than five scroll sideways, with name pills to
  jump. On the left, **Quick** and the wheel column; on the right, a sidebar with one module at a time (Drone, Setlist,
  Notes, Click, Chart) that you can resize, fold to an icon rail and reorder.
- **Snapshots:** a row under the song bar shows the song's scenes by name, with Update and Save as new.
- **Range bars:** above the bottom keyboard, each sound's coloured bar has a handle at each end. Tap the sound, then
  drag a handle, and you hear the split as you drag.
- **Song bank:** **Setlist › + Add song › From the Song bank** opens a browser over the stage with filters. **Try it**
  plays a song in place of the current one without saving anything; then **Keep it**, **Add to setlist** or **Back**.
- **Edit:** tabs by instrument name, and for each instrument a short list of categories (Sound, Tone EQ, Range,
  Touch, Sustain, Space & Echo, Advanced) showing its setting and a dot when it changed.
- **Settings:** each category shows its state, and a search box finds any setting. **MIDI Learn › Learn on Perform**
  lets you move a knob and tap what it should change.

Screens to compare are listed in [native/docs/MAC_CHECK.md](native/docs/MAC_CHECK.md) ("Screenshots for the 2.0 site").

## The iPad app

The 2.0 iPad app is the same app as on the Mac (iPadOS 17.5 or later). There is no App Store version: it is installed
from Xcode on a Mac with a free Apple ID, and then has to be re-installed every 7 days (your songs stay). The steps
are in [native/apple/README.md](native/apple/README.md), steps 7 to 10. To bring a library over, AirDrop a backup or an
export to the iPad and open it with Worship Rig (with a keyboard attached, **⇧⌘I** Import Library Backup… also picks
one from Files). Recordings and backups show up in **Files › On My iPad › Worship Rig**. The iPad app stays in
landscape for now.

## Troubleshooting

- **No sound at all.** Check the volume and output device. If the Perform screen says *Audio stopped*, press
  **Restart audio** (also in the **Rig** menu). This fixes most problems after unplugging headphones, an interface,
  or waking the Mac from sleep.
- **Keyboard lights up but no sound (Chrome).** Click once on the page to start audio.
- **No MIDI light (Chrome).** Chrome must be allowed to use MIDI devices. If you clicked *Block*, click the icon at
  the left of the address bar (or Chrome settings → Privacy → Site settings → MIDI devices) and allow it.
- **Notes feel late.** Bluetooth headphones and speakers add a lot of delay (100 ms or more). Use wired headphones
  or an audio interface for playing. Also try *Latency: Lowest*.
- **Crackles or dropouts.** Close other heavy apps, and try *Latency: Balanced*.
- **The pedal works backwards.** Settings → Invert sustain pedal.
- **Stuck note.** Press **Panic** (⌘.).
- **"Worship Rig is already running".** Starting it twice just reuses the first one. That's fine.
- **Mac app: "Port 8438 is in use … opened on port 8439".** Something else (often the Chrome launcher's server, or
  a copy of Worship Rig that didn't quit) is using the app's usual address. Songs are saved per address, so the
  library looks like the factory songs. Click **Import Latest Backup** in that message to continue with your songs,
  or quit the other program and restart Worship Rig. Whatever you change on the other port is backed up when you
  close the app, and the next normal start offers that newer backup (Rig → Import Latest Backup…).
- **"Your changes could not be saved".** The browser's storage is full or blocked. Worship Rig keeps retrying;
  export the library (Settings) to be safe. If your saved library can't be read at all, it is kept untouched (and,
  in the Mac app, copied to the backups folder) and nothing overwrites it.

## Running on your Mac

**Downloads.** From 2.0, the Mac app needs macOS 14.5 or later. `Worship-Rig-arm64.dmg` is for Apple Silicon (M1
or later) and `Worship-Rig-x64.dmg`, from 2.8, for Intel (tested only on GitHub's Intel Macs). It opens a window where
you drag the app to Applications, and the `.zip` holds the same app if you'd rather unzip it. It isn't notarized, so the first open needs the Gatekeeper steps below. For an older
macOS, the [1.1.2 release](https://github.com/ryanmye/worship-rig/releases/tag/v1.1.2) has four files
(**arm64** and **x64**, each as .dmg and .zip, about 200 MB each, about 370 MB installed).

**Building the 1.x (Electron) app** (from source, for testing; 2.0 has no Electron release, see
[The 1.x app (Electron)](#the-1x-app-electron-from-this-folder)). After `npm install`, `npm run build:mac` takes
about half a minute on an M-series Mac. It makes
`dist/mac-arm64/Worship Rig.app` (about 365 MB) plus `dist/Worship-Rig-arm64.zip` and `.dmg` (about
190 MB each). For Intel: `npx electron-builder --mac dir zip dmg --x64 --publish never` (app in `dist/mac/`).
The app has to stay under 500 MB on disk (around 400 MB is fine). The build check (`build-lint`) fails above
480 MB and prints what takes the space.

**Releases** (maintainer): for 1.x, push a `v1.*` tag matching `package.json`'s version; the `release` workflow
builds and attaches dmg+zip for arm64 and x64. Run it by hand from Actions with *dry_run* ticked to only build. It
builds the Electron app and ignores `v2.*` and later tags. 2.x tags go to `release-native` (the native app, arm64): a
tag push or a run from Actions only builds, checks and self-tests the app and uploads it to the run; the GitHub
release is made only by a run on a `v2.*` tag with *publish* ticked. The 2.0 release steps are in
[native/docs/MAC_CHECK.md](native/docs/MAC_CHECK.md) ("2.0 release checklist", steps 2, 3 and 8).

**First open on another Mac.** The app isn't notarized by Apple. A copy that came through a browser, AirDrop or
Messages makes macOS say *"Apple could not verify 'Worship Rig' is free of malware"*. On macOS 15 and later,
right-click → Open no longer gets past this. Instead:
1. Click **Done**.
2. Open **System Settings → Privacy & Security**, scroll down to *"Worship Rig" was blocked*, and click
   **Open Anyway**.

Or run this once in Terminal: `xattr -dr com.apple.quarantine "/Applications/Worship Rig.app"`. If macOS says
*"damaged"*, the copy itself is broken. Copy the zip again and double-click it to unpack.

**Where things are kept (2.0 Mac app).**
- **Songs and setlists** live in the app's own web storage (`rig://app`), apart from Chrome's and the 1.x app's.
- **Backups**: `~/Library/Application Support/Worship Rig Native/backups/` (the newest 10 are kept). On the iPad:
  Files › On My iPad › Worship Rig › Backups.
- **Recordings**: `~/Music/Worship Rig/`, the same folder as 1.x.

**Where things are kept (1.x Mac app and Chrome).**
- **Songs and setlists** live in the app's own browser storage, which is kept separately for each address. The
  Mac app (`127.0.0.1:8438`) and Chrome (`127.0.0.1:8437`) therefore have separate libraries. `npm start` and the
  built app share one.
- **App folder**: `~/Library/Application Support/Worship Rig/`. It holds that storage, plus `rig-shell.json` (your
  pad folder, once chosen).
- **Backups**: `backups/rig-YYYYMMDD-HHMMSS.json` in that folder. One is written every time you close the window
  or quit, as long as you've changed anything since the factory songs. More are written now and then while you
  play. The newest 10 are kept. Open them with **Help → Open Backups Folder**.
- **Recordings**: `~/Music/Worship Rig/Rig 2026-10-04 1030.wav` (`… 2.wav` if that name is taken). The folder is
  created at your first recording.
- **This Mac's own settings** stay on this Mac: the output device, the MIDI input, each keyboard's touch and
  Remember, the click settings (count-in, level, output), Clock out, the pad folder, the menu-bar settings, the
  global shortcuts and the update check. They aren't in an export, and importing a library doesn't replace them.
- **My Samples**: the built app only looks in `~/Music/Worship Rig/Samples/`. The `user-samples/` folder in the
  repo is only scanned when you run from source (`npm start` or the Chrome launcher). To use a pack in the app,
  put it in `~/Music/Worship Rig/Samples/`.

**MIDI and privacy prompts.** macOS doesn't ask anything for a USB MIDI keyboard. The Mac app allows MIDI for its
own page, so you won't see a prompt; Chrome asks once. Worship Rig never opens the microphone, so there's no
microphone prompt either.

**Sleep.** While the app is open the screen stays on, so the Mac won't doze off mid-service. Closing the lid still
puts it to sleep. After waking, play a note; if the top bar says *Audio stopped*, press **Restart audio**.

**One window at a time.**
- Opening the app again just brings its window to the front.
- Closing the window quits Worship Rig, like **⌘Q**. Both ask first if you're recording. **⌘W** does nothing on
  purpose, so a stray keystroke can't end your set.
- Don't run the Chrome version and the app at the same time: both would play every note. The app warns you if a
  Chrome window of Worship Rig is open, and the Chrome launcher's Terminal warns you if the app is open.
- A second Chrome window on the same address is read-only and muted (see [Run it in Chrome
  instead](#run-it-in-chrome-instead)).

**Updating.** Double-click **`tools/update.command`** in the `worship-rig` folder to pull the latest code, rebuild
the app and open it, all in one step. A Terminal window shows progress and closes itself when it's done; if
something goes wrong (no internet, local changes in the way, a build error) it prints a plain-English explanation
and waits for a key press so you can read it. It refuses to run over local changes, so it's safe to double-click
any time. If you installed from a downloaded `.dmg` instead (version 1.1 or later), Settings › About says when a
newer release is out ("Version 1.1.1 is available") and **Download** opens the right `.dmg` in your browser; quit the
app, open the `.dmg` and drag Worship Rig to Applications. Your songs stay. It checks GitHub at most once a day,
never installs anything by itself, and **Check for updates** there switches it off.

**Global shortcuts** (Settings › Menu bar › Global shortcuts, off until you turn on **Work in any app**): use these
from any app, even with the window hidden.

| Shortcut | Does |
|---|---|
| ⌃⌥⌘] / ⌃⌥⌘[ | Next song / Previous song in the setlist |
| ⌃⌥⌘P | Panic (all notes off, and the click stops) |
| ⌃⌥⌘= / ⌃⌥⌘- | Master louder / softer (2 dB) |
| ⌃⌥⌘. / ⌃⌥⌘, | Next scene / Previous scene |

Click a shortcut to set your own keys. macOS can't tell apps when another app (Rectangle, Magnet, Raycast…) uses a
shortcut, so test each one once: click **Test** next to it (a test also starts right after you record new keys) and
press the keys in any app. The row says **Works** when the press came through; the test press doesn't do the action,
so testing Next song doesn't change the song. If nothing comes through within 5 seconds, another app probably has the
combination: pick another. Esc stops a test.

## Manual check on your Mac (5 minutes, after each build)

For the 2.0 app, the hands-on list is in [native/docs/MAC_CHECK.md](native/docs/MAC_CHECK.md) ("Tier 2" and the
"2.0 release checklist"). The list below is for the 1.x (Electron) app.

1. `npm run build:mac` finishes; the app opens from Applications.
2. The MIDI light and your keyboard's name appear when you play.
3. The sustain pedal holds notes the right way round (use Invert if not).
4. Every factory song makes sound. Try the mod wheel and pitch bend on each.
5. Hold a chord (with or without the pedal) and press Next Song: the chord keeps ringing until you let go, and the
   next notes use the new sound.
6. Record 30 seconds, stop, and play the file from Music → Worship Rig.
7. Unplug the keyboard while holding a chord: nothing gets stuck. Plug it back in: it plays again.
8. Change the output device in Settings (e.g. to headphones/interface): the sound moves there.
9. Close the lid or let the Mac sleep, wake it: sound comes back (press Restart audio if it says Audio stopped).
10. Set a 1-bar count-in on a song (Edit › Song), tap Click: four count-in clicks, then the click. Hold a
    chord and press Next Song: the chord keeps ringing and the click carries on at the new tempo. Panic stops it.
11. Save two scenes in Quick → This song and step through them in the snapshots row: the levels glide and a held
    chord keeps sounding.

## Licenses

From 2.0 on, Worship Rig is free and source-available for noncommercial use. Its own code is licensed under the
**PolyForm Noncommercial License 1.0.0** (`LICENSE`; SPDX `PolyForm-Noncommercial-1.0.0`): anyone may use, change and
share it for any noncommercial purpose, including personal use and use by churches, charities and schools. Commercial
use is not allowed. The 1.x releases (up to and including v1.1.2) stay under the **GNU GPL v3** (`GPL-3.0-only`);
see `LICENSE-1.x.md`. Contributions: `CONTRIBUTING.md`. The bundled sounds and fonts keep their own licences, listed
below and in `LICENSES.md`.

The grand piano is the Salamander Grand Piano by Alexander Holm (CC BY 3.0). The upright piano comes from VS Chamber
Orchestra 2: Community Edition by Versilian Studios (CC0). The other 21 sampled instruments come from the Musyng Kite
General MIDI soundfont, as rendered by gleitz/midi-js-soundfonts, under **CC BY-SA 3.0** (attribution, share-alike).
Earlier versions of this README said MIT, which was wrong. The synths, organ and drone are generated in code. See
`LICENSES.md` for the full notices and what was changed. Pad files and My Samples stay on your Mac and are never
redistributed.

---

## For developers

Plain ES modules, no build step for the app itself. Node ≥ 22.12 for the tools and tests (Electron 44 requires it).

```
main.js, preload.js, server.js   Electron shell and the local HTTP server (also used by serve.mjs)
global-hotkeys.js, update-check.js, importer-host.js
                                 Mac app only: global shortcuts, the update check, the GarageBand importer's worker
serve.mjs                        Chrome launcher / server CLI (Start Worship Rig.command runs it)
app/index.html, app/styles*.css  the page
app/js/main.js                   bootstrap: store → engine → controller → views
app/js/store.js                  library + settings (localStorage), validation, factory seeding
app/js/controller.js             the only place store and engine meet (song switching, MIDI/keyboard, restarts)
app/js/midi.js, recorder.js      Web MIDI input + learn; WAV recorder (AudioWorklet)
app/js/midi-clock.js             MIDI clock out for the click
app/js/presets.js                factory songs
app/js/shared/                   pure helpers: params (address grammar), fx-presets, music, automation, wav …
app/js/engine/                   Web Audio engine: audio.js (graph, prepare/commit), fx.js, sampler.js, synth.js,
                                 synth-extra.js, organ.js, drone.js, instruments.js (registry), gain-trims.json
app/js/views/                    Perform, Edit, Settings (+ components/)
app/samples/                     bundled samples + manifest.json (see LICENSES.md)
tools/                           calibrate, audition, sample downloaders, import-garageband (+ tools/exs/,
                                 the importer the Mac app runs too)
test/                            node:test + Playwright + Electron suites (test/README.md)
docs/                            developer and user docs (below)
```

- `npm start` runs the 1.x Electron shell from source (for testing; it is not released in 2.0); `npm run serve` runs
  the Chrome version.
- `npm test` runs every suite except the 20-minute soak; `node test/run-all.mjs --fast` also skips the Electron
  suites. `node test/phase1/shell/run.mjs` runs the shell suite alone. See `test/README.md`.
- Electron serves `app/` from a small built-in web server on `http://127.0.0.1:8438/` (Chrome version: `:8437`).
  The address normally never changes, because songs are saved per address. Electron always runs its own server
  (never another process's); if 8438 is taken it uses the next free port, shows a dialog, and offers the newest
  disk backup (backups carry an `origin` field; one is written on every window close). Nothing about the port is
  persisted, so the next start tries 8438 again.
- Single instance: Electron uses the app single-instance lock; the page also takes the Web Lock `rig-instance`
  (secondary windows are read-only and muted, `controller.status.instance`). `serve.mjs --open` doesn't open a
  second Chrome window when the page pinged `/api/heartbeat` within 45 s.
- The renderer is plain ES modules under `app/js/` (no build step). `server.js`, `main.js` and `preload.js` are the
  shell. `SPEC.md` is the original design contract; `CONTRACT_CHANGES.md` records every change to it.
- 2.0: `native/` holds the C++ engine (`native/core`, CMake), the Swift shell for macOS and iPad (`native/apple`,
  XcodeGen), the dev host that runs the real engine under Chrome (`native/devhost`) and the golden renders that check
  it against the browser engine (`native/golden`, `tools/golden`). Start with `native/docs/REPICKUP.md`; the engine
  contract is `native/docs/ENGINE_CONTRACT.md` and the product decisions are `native/docs/DECISIONS.md`.
- Docs: [docs/architecture.md](docs/architecture.md) (how the pieces fit, as built),
  [docs/garageband-import.md](docs/garageband-import.md) (My Samples importer), `test/README.md` (test suites),
  `LICENSES.md`, `CONTRIBUTING.md`, and `CLAUDE.md` (conventions for coding sessions).
