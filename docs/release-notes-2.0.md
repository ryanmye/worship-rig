> **Draft, not released** (Lane R, 2026-11-27; brought up to date by RELPREP, 2026-12-02, and by ELECDOCS,
> 2026-12-06, with everything merged on `v2-native` up to DRONESPEED). Since edbead5c, the notes cover MONO, PANIC2,
> TOUCH3B, MAINMERGE, MENU900, DELSOUNDS, TAPGO, PREVIEW, DRONEPAD, ELECDOCS and DRONESPEED. The other lanes since then
> (CONVFIX, HALFMEM, METER, LAMPS, the plugin lanes behind the developer switch, fixes and tooling) need no line
> here, apart from the plugins' line under Privacy. Ryan publishes
> it after his Mac checks (`native/docs/RELEASE-CHECKLIST-2.0.md`).
> Everything marked **New layout** is only there with **Settings › Look › Perform view › Try the new layout
> (preview)** turned on, until Ryan makes the new layout the default. Things marked *(not yet tried on a real Mac /
> iPad)* were built and tested in software only (and, for the Mac app, by its self-test on GitHub's Mac machines).
> The "Editor's notes" at the end go before publishing.

Worship Rig 2.0 is a new Mac app with its own sound engine, and the first version for the iPad. A song can now have
up to 16 sounds, song changes are cued and then played with one Go, a scene can bring its own reverb, echo and drone,
any slider can be put on a MIDI knob, and every song can carry a chord chart with its own history. On the Mac, each
sound can be played from its own keyboard and sent to its own output, your keyboard's touch can be calibrated the
way Pianoteq does it, and a phone on the same Wi-Fi can be a remote. Your 1.x songs, setlists and settings come over
(see "Bringing your 1.x library over").

### A new sound engine in the Mac and iPad app

The Mac app and the iPad app play through a new engine written in C++, instead of the browser's Web Audio. The
screens are the same web pages as before. The new engine was checked against the old one with 112 recorded test
renders: all 112 match within their tolerance, and 110 of them also pass the strictest check. *(Nobody has compared
the two by ear on a Mac yet.)*

- **MIDI keyboards** connect through macOS's own MIDI (CoreMIDI): the MIDI light, MIDI Learn, Program Change,
  keyboards plugged in or out while the app runs, and **MIDI clock out** for the click all work in the app.
  *(On a real Mac, a keyboard's MIDI light, notes, pedal and MIDI Learn have been tried. Program Change, plugging in
  and out, MIDI clock out and the iPad are not yet tried.)*
- **Song changes stay smooth.** Synth and organ sounds are built away from the engine's timing thread, and the songs
  around the current one in the setlist (Next and Prev at least, as many as fit a memory limit) are built ahead of
  time, so Next and Prev come in at once. A jump to a song further away can take a moment before its sound comes in,
  but the notes you are playing stay on time. Notes you hold keep ringing on the old sound, as in 1.x.
- **Settings › Sound** has three new choices:
  - **Voices per sound: 32 · 64 · 128** (64 by default; 1.x had 16 for synths and 32 for sampled sounds). When a sound
    runs out, the oldest released note goes first, as before.
  - **Buffer size: 64 · 128 · 256 · 512 frames** (128 by default). The line next to it shows the size the Mac gave.
    On an M2 Pro through a USB-C dock, the engine ran at 64 frames with no dropouts in a timing test (2.9 ms of
    latency; 128 gives 5.8 ms).
  - **Total voice limit: Auto · 128 · 256 · 512 · Off** (under **Advanced**), across all the sounds of a song.
    **Auto** is 128 on the Mac and 64 on the iPad for now *(the iPad number is not measured yet)*.
- **Settings › Sound › Advanced › Freeze drone to save CPU** (on by default, which is 1.x's behaviour): in
  low-resource mode the drone plays from a recorded loop. Off keeps the live drone.
- **Recording** writes the WAV file from the engine itself, into **Music › Worship Rig** on the Mac and **Files › On
  My iPad › Worship Rig › Recordings** on the iPad. *(Not yet tried on a real Mac / iPad.)*
- The **Chrome version** keeps the browser's engine. It plays the first four sounds of a song (Edit says "Sounds 5–16
  are silent here"), and the three Sound choices above, keyboards per sound and extra outputs apply only in the Mac
  and iPad app.

### Up to 16 sounds per song

In **Edit**, the **Slots** button above the sound tabs adds or removes a sound, from 1 to 16. A new song starts with
four, and a 1.x song keeps its four exactly. On Perform, more sounds than fit scroll sideways. Scenes, the wheels and
the pedal, MIDI Learn and the range bars all work for every sound.

### Song changes: cue, then Go

By default, tapping a song in the setlist **cues** it, and nothing changes until you press **Go** (the Next button).
Each song in the setlist shows whether it is playing, cued, ready, loading or not loaded yet, and Go waits until the
cued song is ready. Tap the cued song again, or **✕**, to clear the cue. With nothing cued, Next plays the next song,
as in 1.x.

- A footswitch learned to **Next Song**, the **→** key and the menu's Next also play the cued song. **Previous Song**
  clears the cue and steps back.
- **Settings › Look › Perform view › Tapping a song: Cue it (press GO to play) · Play it at once** (in the new
  layout: **Settings › Perform layout › Perform**). **Play it at once** works as 1.x did: a tap switches to that song
  straight away, and a tap on the song that is playing does nothing. If the song isn't loaded yet, the old one keeps
  playing until it is; pressing Go or Next meanwhile still plays the song you tapped, not the one after it. Taps
  still switch under Perform lock. Cue it stays the default, and the choice goes with your library into backups and
  exports. On the full remote, a tap switches the Mac too (the phone may show the song as cued for a moment).
  *(Not yet tried on a real Mac.)*
- **Settings › Keyboards & MIDI › Program buttons: Cue (Go plays it) · Switch now.** If your 1.x library already had
  Program Change on, it keeps switching at once, as before. Turning Program Change on in 2.0 starts on Cue. It is a
  separate choice from Tapping a song.
- The look of the setlist is provisional: a design pass with Ryan comes later.

### Scenes remember Space, Echo and the drone

A scene used to keep the faders, the ON switches, the drone level and the mod wheel. It now also keeps:

- each sound's Space and Echo amounts, and the song's Space room and Echo choice;
- whether the drone is on, and its sound (Synth or My Pads). A pad instrument chosen for the drone is the song's,
  not the scene's: a scene on Synth plays it.

The drone plays in the key the song is played in, so Easy Transpose or a new song key moves every scene's drone with
it. **New layout:** the **Save snapshot** dialog can also give a scene a key of its own, counted from the song's key
(so it still moves with Easy Transpose), and a name ("Hall", "Chorus") of up to 40 characters. Today's screens still
call them Scene 1, 2 and 3.

A scene change still glides over half a second and never restarts a note: Space and Echo glide, and a drone key change
crossfades as it always has. A scene saved by 1.x keeps meaning what it did: what it didn't save stays as the song
has it. While a scene plays, Edit says so in a line under its header ("Changing scene … for now: Update keeps it, Own
levels edits the song"). **Perform lock** leaves saving and updating scenes working, as Quick › Save as scene did in
1.x.

### MIDI Learn on any setting

In **Edit**, right-click (or Ctrl-click, or long-press) any slider, fader or level chip and choose **Learn MIDI knob**,
then move a knob. **Forget** takes it off again. **Settings › Keyboards & MIDI › MIDI Learn** lists these mappings
under the fixed ones (Next Song, Panic, …), each with Learn and Remove.

- A mapping belongs to a place, not to one song: "sound 2's Space" moves sound 2's Space in whichever song is
  playing. A song without that sound ignores it. Moving or duplicating a sound doesn't move its knob.
- One knob can drive several faders at once (the reverb send and the delay feedback, for example).
- A knob move is an edit, like a slider drag: the song shows its changed dot and **Revert** undoes it.
- Knobs use pickup: they do nothing until they pass the value on screen, so the sound never jumps.
- Under **Perform lock** you can't learn, but learned knobs keep working.
- **New layout:** **Settings › MIDI Learn › Learn on Perform** (or a right-click on a Perform control) shows what can be
  learned on the stage: move a knob, then tap the control, or the other way round.
- On the iPad, Safari has no right-click or long-press menu, so today's Edit has no way in there yet. Use the new
  layout's **Learn on Perform**.

### Chord charts

Perform has a **Chart** button. Paste a chart or import a ChordPro file (`.cho`, `.chordpro`) or plain chords over
lyrics, and the chords follow Easy Transpose and the song's key. A chart in the relative minor lines up too: an Em
chart on a song in G plays with the G drone, and its header can say "Key Em". The chart scrolls by itself at a speed
you set, and the text size goes up and down.

- A song's chart travels with it in exports and backups.
- **History:** once a song's chart has been changed, its chart view has a **History** button. It lists the versions
  ("this Mac · 10 minutes ago", or the name of the phone that made the change), shows each one, and has **Undo**,
  **Redo** and **Restore this version**. Nothing is lost by an Undo: a save after it is added as a new version, and a
  restore can be undone too. A song keeps its last 20 chart versions. Perform's **Revert** never touches the chart.
  History travels in backups and library exports, not in single-song exports.
- **Settings › Look › Perform view › Chord charts** turns the Chart button off on this computer (in the new layout:
  **Settings › Perform layout**).
- **New layout:** the chart is a tab in the right sidebar, or fills the stage with small faders for each sound
  (**⇥ Sidebar** / **⤢ Stage**, remembered on this device). Text size goes in steps from 50 % to 200 %: tap the
  percentage or ⌘0 for 100 %, **Fit** picks the biggest size whose longest line fits, and pinch or ⌘+ / ⌘− work
  too. Edit has a Chart button as well, and the chart editor has **History…**.
- Not in 2.0: PDF charts and real notation.

### Two keyboards, one rig (Mac and iPad app)

Each sound can now be played from a keyboard of its own: a piano on your weighted keyboard, a pad on a small one.

- **Settings › Keyboards & MIDI › All inputs**, then in **Edit**, a sound's **Range** (new layout) or **Where it
  plays** (today's Edit) › **Played from**: pick the **Keyboard** (by name) and, if you like, a MIDI **Channel**.
  A sound left on **Any keyboard** plays from all of them. Songs remember the choice; a song with everything on Any
  plays exactly as before.
- **The sustain pedal.** With one pedal, it holds every note, whichever keyboard played it. With a pedal on each
  keyboard, each pedal holds its own keyboard's notes. Worship Rig tells them apart by itself: a keyboard counts as
  having a pedal once it has sent a pedal message since the app started, and is remembered by name until you quit.
  (So if you move your only pedal from one keyboard to the other mid-service, quit and reopen the app.)
- **The same note on two keyboards**, on a sound set to Any: it keeps sounding while either keyboard still holds it,
  by its key or its pedal, and stops when neither does.
- The on-screen keyboard and the computer keys play **every** sound, so Edit can try out a sound that is set to
  another keyboard.
- Unplug a keyboard and the sounds set to it play from any keyboard, with one message saying so; plug it back in and
  they go back to it. With **Settings › Keyboards & MIDI** on **First keyboard (automatic)**, Rig listens to one
  keyboard and says so.
- The Chrome version shows no Played from row and plays every sound from every keyboard.

*(Not yet tried with two real keyboards.)*

### More outputs (Mac app)

With an audio interface that has more than two outputs, each sound, the drone and the click can go to their own
output pair (Out 3–4, Out 5–6, … up to Out 15–16), for example the pads to their own channel on the desk.

- **Edit** › a sound › **Output**, and **Edit › Drone › Output**; **Settings › Sound › Click output** for the click.
- **Settings › Sound › Output names** names the pairs of this interface ("Out 3–4: Pads to FOH"). The names stay
  with the interface on this computer.
- Each pair has its own reverb and echo, so a pad's tail stays on its outputs. A song change moves the new song's
  sounds at the change while the old song's tails ring out where they were.
- With nothing routed, everything plays on 1–2 exactly as loud as before. An interface or output that doesn't have the
  pair a song asks for plays it on the main outputs, with one message saying so.

*(Not yet tried on a real multi-output interface.)*

### Touch: calibrate your keyboard

**Settings › Keyboards & MIDI › Your keyboards** › a keyboard › **Touch…** opens a new touch editor, modelled on
Pianoteq's. It replaces 1.x's "Fit to my touch" and its Feel / Softest / Loudest sliders; a curve made in 1.x keeps
playing exactly as before until you change it.

- **The curve** has up to 12 points you can drag, with Linear, Light, Heavy and Fixed to start from. As you play,
  "Last note: n → plays m" and bars of your last 200 notes show what the keyboard really sends.
- **Calibrate…** walks you through five steps (silence, p, mp, f, fff), six notes each, and builds the curve. Notes
  harder than your fff still get louder.
- **Pianoteq text:** paste a curve in Pianoteq's `Velocity = [...]` format, or copy yours out for Pianoteq.
- **Start from a keyboard model:** built-in starting curves for common keyboards (Roland FP-10 and FP-30, Yamaha
  P-45 and P-515, Kawai ES100, ES110, ES7 and MP11SE, Casio PX-S3000, PX-S5000 and PX-S7000, Arturia KeyLab 88
  MkII). When a keyboard with a known
  name connects for the first time, Rig offers its curve once. Never over Perform: there the offer waits until you
  open Settings or the keyboard connects while Edit is showing. These are numbers players have shared online, made
  for Pianoteq: a starting point, *not checked on the real keyboards*.
- **Dynamics** is now shown in dB and goes up to 60 dB for pianos (past 30 dB it widens downwards only, so the
  hardest notes stay as loud). A 1.1.2 backup with Range 6× sounds the same.
- **Shape:** Lighter ↔ Heavier, Squeeze ↔ Spread, **Silent below** (light grazes make no sound) and **Loudest** (caps
  the top), with Reset shape. While any of them is in use, "Shape is on" shows next to Calibrate….
- **Key balance:** make single keys louder or softer, the black keys as a group, or let **Even out…** suggest it
  from one pass over the keyboard.
- **Saved curves:** keep several curves per keyboard and switch with Use.
- **Fixed:** one level for every note, for the keyboard (with its value), or for one sound (Edit › a sound ›
  **Touch** / **Response** › Fixed › **Plays at**), so an organ or a pad stays level while the piano follows your
  touch.
- Touch settings stay on this computer in 2.0: they are not in exports or backups.

*(Not yet tried on Ryan's FP-10 or any other real keyboard.)*

### Your own patch packs and the Song bank

Song files you put in a pack folder in **My Samples** (`<pack>/songs/*.json`) come into your library by themselves,
once each, at the end of the library. A newer version of a pack song replaces your copy only if you haven't changed
it, and a pack song you delete stays deleted. A pack marked as a bank (`pack.json`: `"mode": "bank"`) isn't added by
itself: pick songs from **Settings › Sounds & Samples › My Samples › Song bank** and press **Add to library**. The
folder layout is in [docs/patch-packs.md](patch-packs.md). Pack songs are your own files: nothing is uploaded or shared.

**New layout:** the Song bank opens over the stage (from **Setlist › + Add song › From the Song bank**, or from
Settings) with search and Key, Tempo (under 80, 80–114, 115 and up), Feel and Pack filters. **Try it** plays a bank
song in place of the current one without saving anything; the banner then offers **Keep it**, **Add to setlist** or
**Back** (the song you had, exactly as it was).

Patch packs and the Song bank work in the Mac and iPad app too: on the Mac the packs go in
`~/Music/Worship Rig/Samples`, on the iPad in **Files › On My iPad › Worship Rig › Samples**. A pack song that uses
your own My Samples instruments plays them too. *(Not yet tried with real packs on a Mac / iPad.)*

### My Samples and the GarageBand importer

Sample packs you made with Worship Rig 1.x (**Import from GarageBand / Logic…**) or the command line play in the 2.0
app as they are, with no import: they are read from the same folder, `~/Music/Worship Rig/Samples` on the Mac and
**Files › On My iPad › Worship Rig › Samples** on the iPad, and show up under **My Samples** in the instrument picker
(a pack whose manifest `group` reads "Library / Category", e.g. "My Library / Pads", goes under that library
instead, folded until you open it or search). Each of your instruments shows where it came from in a small tag
(**GarageBand**, **Logic**, another sound library's name or the pack's folder name), and you can search by it.
Add or remove a pack, then press **Settings › Sounds & Samples › Rescan**: the picker changes at once, with no
restart. **Open folder** shows the folder in Finder (on the iPad, in Files), and the folder gets a short README the
first time. The sample files never leave your computer and are never copied into the app. *(Not yet tried with
real packs on a Mac / iPad.)*

**Big libraries and favorite sounds.** The instrument picker (today's Edit menu and the new layout's **Change
instrument**) stays quick with a thousand sounds or more. A long list shows 100 at a time (**Show 100 more**). The
search box finds a sound by its name, library, category or tag. With more than 60 instruments, the last ones you
picked come first under **Recent**. Click the **☆** next to any sound, built-in or yours, to star it: starred sounds
come first in their group, and a **Favorites** group sits at the top. Favorites belong to your library, so they go
into backups and exports. The full remote shows them but can't change them. *(Favorites not yet tried on a real
Mac.)*

**Deleting sounds (Mac app).** **Settings › Sounds & Samples › My Samples › Delete sounds…** lists the sounds you
added (never the built-in ones), with a search box. Tick the ones to go and press **Delete…**. The next step names
the songs that use each one, then **Move to Trash** moves their folders to the Mac's Trash and rescans. Some sounds
can only go with the rest of their pack, and the list ticks those together. A song that used a deleted sound keeps
everything else and shows that sound as "(not available)" until you pick another. Nothing is erased: to undo, move
what went to the Trash back into the folder (the sound's folder, and its pack's old `manifest.json` if one went
too, replacing the new one), then press **Rescan**. There is no Delete sounds on the iPad, in the Chrome version or
on the phone remote. *(Not yet tried on a real Mac.)*

On the Mac, **Settings › Sounds & Samples › My Samples › Import from GarageBand / Logic…** converts GarageBand and
Logic instruments into that folder, as in 1.x: tick the instruments, Import, and they are in the picker when it
finishes. The 2.0 app converts with macOS's own audio tools (AAC `.m4a`), so ffmpeg is not needed. You can keep
playing while it converts, and **Stop** leaves nothing half-done behind. *(Not yet tried with real GarageBand
instruments on a Mac.)*

Instruments whose names are in Japanese, Chinese, Korean, Cyrillic or another non-Latin script now each get a folder
of their own (in the 2.0 app, the Chrome version and the command line). Before, two such instruments could end up in
one folder, and importing the second replaced the first. Packs you already have keep working; nothing is renamed.

### My Pads

Your own pad files (one per key) play in the Mac and iPad app too: **Settings › Sounds & Samples › My Pads › Choose
pad folder…**. On the Mac, the first-launch import of your 1.x library brings your 1.x pad folder with it. On the
iPad you can pick a folder in Files, iCloud Drive or on a USB drive, and it is still there after a relaunch. If the
drive is unplugged, Rig says so and plays the synth drone until you plug it back in and press **Rescan**.
*(Not yet tried on a real Mac / iPad; iCloud Drive files that aren't downloaded yet are untested.)*

### A pad instrument as the drone (Mac and iPad app)

**New layout:** the drone can now hold a pad sound from your instruments instead of the synth drone. In **Edit ›
Drone › My Pads**, set **This song plays** to **Pad instrument**. A chooser opens with pad sounds only: the built-in
pads (Warm Pad, Glass Pad, Strings, Supersaw Pad, Juno Pad, Shimmer Pad) and My Samples sounds filed or named as
pads (a sound with "pad" in neither its name nor its category isn't offered). Pick one and press **Use**: the drone
glides from the synth to the pad. **Change pad…** picks another, and **Synth** goes back.

- It follows the song key and Easy Transpose like the synth drone, and a key or scene change glides over the
  drone's **Key fade** with no restart and no click.
- Each note is turned into a seamless loop, so the pad holds for as long as the drone runs, with no re-trigger. A
  built-in pad takes a moment longer to start, because it is played into a loop first.
- Level, Width and Brightness work as for the synth drone (past about 60 % Brightness a 9th joins). Chord follow is
  off while a pad plays.
- Low-resource mode never freezes a pad drone.
- If the pad can't be played (its My Samples folder is gone, say), a message says so and the synth drone plays.
- Today's Edit can't choose a pad yet: its Drone panel names the pad a song uses and has **Use the synth drone**.
  The Chrome version plays the synth drone instead, and the new layout's Edit says so.

*(Not yet tried on a real Mac / iPad: checked in test renders only.)*

### The pad drone's Speed (Mac and iPad app)

**New layout:** a pad instrument playing as the drone has a **Speed**. In **Edit › Drone › My Pads**, under the
pad's name, a slider from **0.5×** to **2×** plays the pad's own movement (its swell, pulse or shimmer) slower or
faster while its pitch stays the same. **1×**, in the middle, plays it as recorded; the **1×** button or a
double-click puts it back there.

- A change glides in over the drone's **Key fade**, as a key change does. Each arrow-key press moves it 0.05×.
- It is the song's setting and only for a pad instrument: the synth drone and your own pad files (the **My Pads**
  sound) ignore it, and the row shows while a pad instrument is the drone's sound.
- At 2× a pad whose notes are short gets shorter loops, which repeat more often. If a pad's notes are too short to
  loop at the speed you chose, the synth drone plays instead, and a slower speed brings the pad back.
- Today's Edit can't change it: its Drone panel shows it as a line, for example "Pad speed: 1.5× (set in the new
  Edit).". The Chrome version plays the synth drone and ignores the speed.

*(Not yet tried on a real Mac / iPad, and not yet listened to: checked in test renders only.)*

### The Mac app

- **Menus:** the **Rig** menu has Panic, Fade Out All, Next / Previous Song, Perform / Edit, Record, Restart Audio,
  Open My Samples Folder, Rescan My Samples and Import Latest Backup…; **View** and **Help** have the rest of 1.x's
  items. Each shortcut acts once.
- **Quitting while recording** asks first, and **Stop Recording and Quit** finishes the file properly. Closing the
  window quits the app (unless menu-bar mode is on).
- **The display stays awake** while the app is open, as in 1.x.
- **Menu-bar mode and Open at login** (**Settings › Mac › Menu bar**): keep Worship Rig in the menu bar, with a
  panel for the songs, master level, drone, fade, panic and recording; close the window and the sound keeps playing.
  Open at login starts it in the menu bar.
- **Global shortcuts** (**Settings › Mac › Menu bar › Global shortcuts**, off until you turn them on): ⌃⌥⌘] and ⌃⌥⌘[
  for the next and previous song, ⌃⌥⌘P for panic, ⌃⌥⌘= / ⌃⌥⌘- for the master level and ⌃⌥⌘. / ⌃⌥⌘, for the scenes,
  from any app. macOS asks for no permission. **Test** on each row checks that a shortcut gets through.
- **Update check** (**Settings › Mac › Updates**, on by default): once a day the app asks GitHub whether a newer 2.x
  version is out, and **Settings › About** says so, with **Download** and **What's new**. It never downloads or
  installs anything by itself, and you can switch it off.

*(Not yet tried on a real Mac: built and checked by the app's self-test only.)*

### Phone remote (Mac app, off by default)

**Settings › Mac › Remote** turns on a small web page the Mac serves on your local network. Scan the QR code with a
phone on the same Wi-Fi, type the 6-digit code, and the phone has **Song ◀ ▶**, **Snapshot ◀ ▶**, **Drone** and
**PANIC**. Nothing to install, and it works on old phones too. Under Perform Lock a phone can only PANIC (with the
full remote on, the Mac's screen lock too).

**Full remote (beta)**, a second switch in the same place, gives a phone or a laptop the whole rig: Play, Setlist,
Chart, Edit and More, with faders, EQ curves and the meters. A paired phone starts at **Control** and asks for more;
you allow it at the Mac by picking the number the phone shows.

- **Charts & notes** lets a helper edit chord charts and song notes and nothing else. **Full access** is everything.
  Full access ends after 12 hours unused or 24 hours after you allowed it, and every pairing ends when you quit the
  app or switch the remote off.
- A phone with full access can let a helper in too (**Phones can approve requests**, on by default); the Mac shows
  who allowed whom, and removing a phone removes what it allowed.
- A chart change from a phone to the song on the Mac's screen asks "Update it live?" first, so a mis-tap can't change
  the chart you are reading. Undo is in the chart's History.
- The full page needs iOS 17.5 or later in Safari (older iPhones get the basic page).
- The remote is plain HTTP on your local network: anyone on the same Wi-Fi with the right tools could read what it
  sends. Use it on a network you trust.

*(Not yet tried with real phones; the full remote is a beta.)*

### The new layout (preview)

**Settings › Look › Perform view › Try the new layout (preview)** switches to the redesigned screens, and switching it
off brings today's screens back at once. Until Ryan has gone through it on his Mac, today's screens are the default
and everything in this section is a preview.

- **Perform:** the instrument strips fill the stage, each with its ON tile, fader and meter, Space / Echo / Octave /
  Sustain, **Change** and a **⋯** menu (Earlier, Later, Duplicate, Open in Edit, Remove). Drag a strip by its **⠿**
  grip to reorder; a duplicate goes next to the original. More than five scroll sideways, with a row of name pills
  to jump. Colours go by position, never by kind of sound, and the new layout never says Keys, Pad, Extra or Bass.
- **Left:** a **Quick** button (today's Quick sheet) above the wheel column (wheel, what it drives, Swell, pedal).
- **Right sidebar:** one module at a time as tabs: Drone, Setlist, Notes, Click and Chart. Drag its edge to resize
  it, fold it to an icon rail, and choose and order the modules with **⋯**. The sidebar header shows "Loading…" or
  "Preparing n of m" while songs load.
- **Song bar:** key and "you play", Transpose, the Space room, Notes, Setlist and a **⋯** song menu (Rename,
  Duplicate, Add to setlist, Export, Reset to as saved, Delete). A row under it holds the snapshots (named scenes),
  with Update and Save as new, and folds into one chip.
- **Range bars:** each sound's coloured bar above the bottom keyboard has a handle at each end. Tap the sound first,
  then drag a handle: you hear the split while you drag. Edit's bottom keyboard works the same way.
- **Edit:** a library column you can fold, tabs by instrument name plus Drone · Effects · Master, and for each one a
  short list of categories (Sound, Tone EQ, Range, Touch, Sustain, Space & Echo, Advanced) that shows its current
  setting and a dot when it changed since the song began. **Range** uses an 88-key keyboard. **Change instrument**
  opens a chooser with search.
- **Hear a sound before you pick it:** in **Change instrument**, a click on a tile plays that sound at once, so you
  can try it on your keyboard; the tile says **playing now**. A sound that has to load says **loading…**, and you
  hear the old one until it is ready. Notes you hold or pedal ring on with the old sound. **Use** keeps the new sound
  (with the usual Undo). **Cancel**, **Esc** (a second one if the search box has text) or a click outside the
  chooser brings the old sound back exactly, with its own settings, and nothing in the song changes. On the full
  remote the chooser still only selects until Use. (Today's Edit menu already switches the sound as soon as you pick
  a row, with Undo.) *(Not yet tried on a real Mac.)*
- **Settings:** each category shows its current state, a search box finds any setting, and there are **MIDI Learn**
  and **Perform layout** categories and theme previews.
- **Arrange** (from the snapshots row) moves strips and sidebar modules.
- **iPad:** landscape looks like the Mac, and the iPad app turns upright too: in portrait the sidebar is a band under
  the instruments and the keyboard gets its own row. The app stays full screen (no Split View or Stage Manager
  windows yet). (Portrait checked in a browser at seven iPad sizes, not yet on a real iPad.)
- **First run and empty states:** a "Start here" band under the song bar; with no songs, a card with New song, Song
  bank and Restore a backup.

### Colour-blind colours

**Settings › Look › Appearance › Colour-blind colours: Off · Red–green · Blue–yellow** recolours the instrument
colours (strips, ON tiles, range bars, Edit tabs) in every theme with colours chosen to stay apart for that kind of
colour blindness, and puts each instrument's number on its range bar and tab, so colour is never the only way to tell
two apart. It is set per computer and works on today's screens and the new layout. Off is exactly the old colours.
*(Checked with a colour-blindness simulation, not yet by colour-blind players.)*

### PANIC, Esc and Lock

- **PANIC** is one tap. It silences every note and stops the click. A drone the song has on keeps going, as in 1.x;
  a drone left on with no song behind it stops. **Press PANIC twice** (within 1.5 seconds, from any mix of the
  button, Esc, ⌘., ⌃⌥⌘P, a MIDI footswitch, the menu bar or the phone) and the drone fades out too. The song is not
  changed. The drone shows off on the Mac, in the menu bar and on the phone (basic or full remote); tap its ON tile
  (or the phone's Drone) to bring it back. It stays off through snapshot changes, and the next song plays its drone
  as usual.
- **Esc** first closes what is open (a menu, the Quick sheet, a range pick), and the next Esc panics. **⌘.** (or
  Ctrl+.) always panics at once. **Settings › Keyboards & MIDI › Esc always panics** makes every Esc on Perform panic
  at once, even with a menu open (not while you type in a box, and not in a dialog). It is set per computer.
- **Lock** locks with one tap and unlocks with a hold, as in 1.x. Under Lock the faders, ON tiles, PANIC, Go and the
  scene numbers stay live, the key and Transpose need a hold, and Edit, Settings, MIDI learning and range drags are
  frozen.
- When the last song is gone (deleted, or Back from a trial in an empty library), the drone turns off and any notes
  you are still holding fade out, so an empty library is silent.

### How big a library can get

A library is meant to stay under about 2 MB (2,000,000 characters; a song is about 2 KB, so that is hundreds of
songs, and long notes and charts take the most room).

- A save past 2 MB goes through and warns you, once per session and again at each further 10 %.
- Restoring a backup or a kept library, or importing a whole library into an untouched one, works up to 2.5 MB, so a
  library that grew a little past 2 MB can always be brought back.
- Adding songs from a file (a merge) still has to fit in 2 MB.
- A new or duplicated song past 2 MB is added with the warning; one that would take the library past 2.5 MB is not.
- Saving a chart, adding a Song bank song and new pack songs still stop at 2 MB.
- Chart and notes history shares that room: when space runs short, the oldest versions go first, before anything
  else is refused.
- If the browser's storage itself is full, the save is refused, the last good save is kept, and you are told.

### The iPad app

The iPad app is the same app: the same screens, the same engine and the same library format. It runs on iPadOS 17.5
or later and is installed from Xcode with a free Apple ID (there is no App Store version), which means it has to be
re-installed every 7 days. Your songs stay. The steps are in
[native/apple/README.md](../native/apple/README.md) (steps 7–10). Recordings and backups show up in **Files › On My
iPad › Worship Rig**. A USB MIDI keyboard works through USB-C or the camera adapter. The iPad has no GarageBand
importer, no menu-bar mode, global shortcuts or update check, and it can't serve the phone remote (the Mac does).
*(Not yet installed on a real iPad.)*

### Privacy

No accounts and no tracking. Your songs, recordings and sounds stay on your Mac or iPad. The Mac app's only internet
call is the once-a-day update check with GitHub, which you can switch off, and the phone remote is off by default and
works only on your local network. **Settings › About › Privacy policy** opens the full policy
(<https://ryanmye.github.io/worship-rig/privacy.html>).

That holds as long as the hidden plugin developer switch is off, as it is unless you turn it on in Terminal. With it
on, a plugin you install and approve can connect to the addresses its permission list names, or that you type into
its settings, on your local network or on the internet. The install sheet shows that list before you approve it, and
Worship Rig refuses its connections to anything else.

### Bringing your 1.x library over

Every song comes over, with its four sounds and all their settings, scenes, tempo, key, time signature and notes, the
drone and effects, factory songs you edited or deleted, and songs that use My Samples instruments. So does every
setlist, in order, with the current setlist and song, and your MIDI Learn mappings, Program Change, touch sensitivity,
pedal polarity, latency and theme. Program Change keeps working as in 1.x (see "cue, then Go").

**On the Mac**

1. Open the old Worship Rig (1.x) once and quit it, so its latest backup is on disk. (1.x writes a backup when its
   window closes, and while you edit, at most every 10 minutes. A 1.x library you never edited has no backup, but it
   is only the factory songs anyway.)
2. Open Worship Rig 2.0. On the first launch it asks **"Import your Worship Rig library?"**. Choose **Import**. It
   asks only once, and only while the 2.0 library is untouched. The 1.x backups are only read, never changed.
3. Said "Not now"? Choose **File › Import Library Backup…** later and pick the newest `rig-….json` (1.x's **Rig ›
   Open Backups Folder** shows where they are).
4. Or: in 1.x use **Settings › Export library**, then in 2.0 **Settings › Import…** with that file. Into an untouched
   2.0 library this replaces it completely, settings included (a theme you picked in 2.0 first is replaced by the 1.x
   one). Into a library you have already changed, it adds the songs and setlists and leaves your settings alone.

The 2.0 app is called **Worship Rig.app** too. If you drag it into Applications over 1.x, Finder replaces the old
app; your 1.x backups stay where they were, so the import still works. To keep 1.x as well, rename the old app first.

**On the iPad**

1. On the Mac, take the newest `rig-….json` from 1.x's backups folder, or a **Settings › Export library** file.
2. AirDrop it to the iPad or put it in Files, then open it with Worship Rig ("Import this library?" › **Import**). With
   a keyboard attached, **⇧⌘I** (Import Library Backup…) picks it from Files too.
3. The current iPad library is saved as a backup first (Files › On My iPad › Worship Rig › Backups), and can be
   imported back the same way.

**Your computer's own settings.** Some settings belong to one computer and one keyboard: each keyboard's touch curve
and Remember, the dynamic range, the click (level, count-in, output), MIDI clock out, global shortcuts, the update
check, the MIDI input, audio output and pad folder, menu-bar mode and low-resource. 1.1.0 and older never saved these
in a backup or an export; **1.1.1 and 1.1.2 do**.

- From this Mac's 1.1.1 or 1.1.2 backups (the first-launch import, or Settings › Import latest backup…), 2.0 takes
  them over by itself, including your 1.x pad folder if it is on this Mac.
- From a file (**Settings › Import…**), 2.0 asks first: **"Also use its device settings here"**, ticked when the file
  was saved on this computer. A file opened from File › Import Library Backup… or AirDrop brings the library only. On
  the iPad nothing is taken over by itself.
- 1.1.1's **Settings › Export library** includes them only with **With this computer's device settings** turned on.
  Its backups always do.
- 2.0 only fills in what you haven't set in 2.0 yet. A keyboard, clock port, audio output or pad folder that isn't
  plugged in or found is skipped, and a line says which. A pad folder chosen in Chrome has to be chosen again.
- From 1.1.0 or older, set these once more in 2.0. My Samples packs never move with a library: songs keep pointing at
  them, so put the packs back in `~/Music/Worship Rig/Samples/`. 2.0's own per-computer settings (voices, buffer
  size, voice limit, drone freeze, chord charts, colour-blind colours, Esc always panics, output names, the new touch
  settings) are never taken from a file.

**Safety**

- Before an import replaces a library you have edited, that library is backed up. If the backup can't be written,
  nothing is replaced. Importing that backup brings the library back exactly.
- A damaged or cut-off backup, a file from a newer version, or a `.json` that isn't a Worship Rig library is refused,
  and nothing changes.
- A damaged library found at start-up is kept as `rig-unreadable-….json` before 2.0 starts fresh.
- Big libraries (tested with 200 songs) and names in any script (CJK, Hebrew, emoji, accents) come over whole.

**Going back to 1.x**

- 1.1 refuses a 2.0 library ("This file was made by a newer version of Worship Rig.") instead of breaking it.
- The Chrome versions of 1.x and 2.0 keep their library in the same place in the browser. Going back and forth in one
  Chrome profile is safe in 2.0: it keeps a copy of the 1.x library when it upgrades it, finds a library 1.1.0 set
  aside, and never deletes these copies to make room. **Settings › Library & Backup › Restore previous library…** lists
  every library the browser kept, by date and version, and puts the one you choose back (your current one is kept
  first, so a restore can be undone the same way).
- **1.1.1** and later never set a 2.0 library aside: they say "This library was saved by Worship Rig 2.0 …" and offer
  a separate 1.x library. Changes made there stay out of your 2.0 library; 2.0's Restore previous library… lists it.
- Before going back to 1.x, **Settings › Export library** is still the simplest way to be sure. Keep your last 1.x
  export if you might go back.

The full migration notes, with what was tested how, are in
[native/docs/RELEASE_NOTES_2.0-migration.md](../native/docs/RELEASE_NOTES_2.0-migration.md).

### Install / update

**Which Mac?** The 2.0 Mac app needs an **Apple Silicon Mac (M1 or later)** and **macOS 14.5** or later. On an Intel
Mac, or on macOS 12 to 14.4, keep using [Worship Rig 1.1.2](https://github.com/ryanmye/worship-rig/releases/tag/v1.1.2).

**On the Mac, 2.0 is the new app only.** The old 1.x Mac app (Electron) stops at 1.x: there is no 2.0 version of
it. The latest 1.x, 1.1.2, stays on the Releases page, under the GNU GPL v3 like every 1.x release.

**On an Intel Mac, or on macOS older than 14.5, with 1.1:** once 2.0 is the latest release, Settings › About
says "Version 2.0.0 is available". 2.0 won't run on that Mac. On Intel, **Download** opens this page; on Apple
Silicon it downloads the 2.0 app, which won't open there. Keep your 1.1 (or get 1.1.2); it keeps working as it is.
The message only shows in Settings › About; nothing pops up while you play.

**Which file?** `Worship-Rig-arm64.dmg`. The `.zip` holds the same app; use it if the .dmg won't open.
<!-- Editor: add the measured sizes from the release run's summary (MAC_CHECK step 7). -->

**Updating from 1.x:** follow "Bringing your 1.x library over" above, then open the .dmg and drag Worship Rig to
Applications. **Updating 2.0 later:** the app tells you when a newer 2.x version is out (Settings › About); quit it,
open the new .dmg and drag it over the old app. Your songs stay.

**First open:** like 1.x, this build is **ad-hoc signed**, not notarized by Apple. On macOS 15 and later, click
**Done**, then **System Settings › Privacy & Security › Open Anyway**; on macOS 14, right-click the app › **Open**.
See the README ("Running on your Mac → First open on another Mac") for the full steps.

### Licence

Worship Rig 2.0 has a new licence: the **PolyForm Noncommercial License 1.0.0**
(https://polyformproject.org/licenses/noncommercial/1.0.0, the `LICENSE` file). For players nothing changes: it is
still free, and you may use it, change it and share it for any noncommercial purpose, at home, in a church, a
charity or a school. What it doesn't allow is commercial use, such as selling the app or building it into a paid
product. The code stays source-available on GitHub. The 1.x releases (up to 1.1.2) stay under the GNU GPL v3, as
before (`LICENSE-1.x.md`). The sounds and fonts keep their own licences (`LICENSES.md`), and the app carries every
licence text in **Settings › About › Licenses**.

Required Notice: Copyright Ryan Ye (https://github.com/ryanmye)

### Known gaps

**Later, not in 2.0:**

- **Windows** comes in a later 2.x release. **Intel Macs and macOS before 14.5** stay on 1.1.2.
- **A native iPhone app** is on hold; the phone remote above works in Safari on an iPhone.
- **Optional sound packs** (2.0.x): free CC0 libraries (VSCO 2 Community Edition, Karoryfer, VCSL) as separate
  downloads you pick, so the app download stays small. Not ready yet.
- **The iPad's memory budget** and its own Auto voice limit, measured on a real iPad.
- **PDF charts** and real notation; an Undo button for song notes (their history is kept, but there is no button yet).
- **Effects steps** that change the engine: tempo values for the echo and a high-pass in its feedback, a velocity
  range per sound, and one wheel driving several things. Later 2.x: an arpeggiator and Easy Chord, plugin
  instruments, and following SetFlow (2.1).
- **Encrypting the phone remote** (it is plain HTTP on your local network in 2.0).

**Things you might notice (fixes planned for 2.0.x):**

- **Moving an organ drawbar while playing** may delay notes a little (about 60 ms per step on the slow test machine;
  not yet measured on a Mac).
- **A My Samples instrument's tone or release** set in one song carries into the next song with the same instrument
  if that song never set it (1.x does the same).
- Two copies of Worship Rig at once aren't supported: the second window is muted and read-only.
- On the iPad, My Samples are read only from the app's own Samples folder (not an iCloud Drive or USB folder), and
  there is no GarageBand importer there (convert on the Mac, then copy the packs over).
- If the newest 1.x backup is damaged, the first-launch import stops safely but doesn't try the next older one. Use
  File › Import Library Backup… and pick an older `rig-….json`.
- **New layout:** in Change instrument, a My Samples sound whose files are missing still says **playing now** in the
  Mac and iPad app (only the Chrome version says **could not load**). The notes that did load play, and Cancel works.

**Only partly tried on a real Mac, not yet on an iPad.** The engine was measured on Ryan's MacBook Pro (M2 Pro; buffer
sizes, the cost per voice), and the Mac app starts, loads and plays a note in its self-test on GitHub's Mac machines. On
2026-12-04 Ryan played a Release build on his MacBook Pro for the first time: a MIDI keyboard with its pedal and MIDI
Learn, the first-launch import of his 1.x library with its 1.1.1 device settings (it came over; not checked item by
item), song changes while holding notes (cue, Go and "loading"), and library and song export and import all worked. The
rest is still to be checked by hand:

- a footswitch on Next Song, the rest of export and import (during a recording, very long names), and how 2.0 sounds
  next to 1.x on the same songs;
- two keyboards with their own pedals, a multi-output audio interface, and the touch editor with real keyboards
  (Calibrate, the starter curves);
- iPad import by AirDrop and Files;
- recording, audio device changes and sleep / wake in the app;
- the menus, menu-bar mode, Open at login, global shortcuts (also on non-US keyboard layouts) and the update check;
- the phone remote with real phones, and that macOS asks for no Local Network permission;
- the GarageBand importer with real GarageBand and Logic instruments, and My Pads from a USB drive;
- the iPad install itself, its audio (interruptions, the screen locked, headphones in and out) and its memory limits;
- WebKit's storage limit with a library near 2 MB;
- the new layout on a real Mac and iPad: trackpad pinch and ⌘-scroll on the chart, touch on the iPad, the iPad's
  on-screen keyboard;
- Tapping a song on Play it at once, favorites and Delete sounds with a big My Samples library, hearing a sound
  before you pick it, and a pad instrument as the drone held for minutes;
- colour-blind colours with colour-blind players, and VoiceOver.

### Editor's notes (delete before publishing)

RELPREP (2026-12-02), from `v2-native` at edbead5c; ELECDOCS brought it to ac89caea (2026-12-06). What still decides
the wording above (`native/docs/RELEASE-CHECKLIST-2.0.md` has the order):

1. **Every "(not yet tried …)" mark** comes off only with the matching MAC_CHECK step 4 / step 5 item ticked:
   MIDI (1), import (2, 3), recording (6), two keyboards (20), outputs (21), touch (17, 23), My Samples (18), menus
   (19), full remote (19a, 19b), menu bar (22), shortcuts (24), updates (25), privacy (26), My Pads (27), importer
   (28), patch packs (29), drawbars (30), Delete sounds (32), Tapping a song (33), a big My Samples library (34),
   hear a sound before you pick it (37), pad drone (38), favorites (41), and step 5 for the iPad. Items 1–4 and the
   first half of 5 passed in Ryan's walkthrough on 2026-12-04 (build 3a5afda4); the MIDI line's mark was narrowed
   to what that covered.
2. **The organ drawbar line** in Known gaps: if MAC_CHECK item 30 shows no lag you can feel, drop it; if it does,
   either fix it for 2.0 or keep the line.
3. **"latest"**: decided, 2.0.0 is ticked "latest" (Ryan, D57), so every 1.1 install (Intel included) is offered
   2.0 and the site's buttons (`releases/latest/download/…`) serve it. The "Install / update" section and the
   Intel / older macOS → 1.1.2 lines are written for that.
4. **The new layout**: if MAC_CHECK step 6 makes it the default before the release, the "New layout" marks and the
   preview section change (the banner says how they read today).
5. **Sizes**: the release run's summary gives the dmg / zip / installed sizes (the first dry run, 030562e: app 89 MB,
   zip 77.2 MB, dmg 86.1 MB).
6. **Full remote "beta"**: it stays labelled beta in the app (`Full remote (beta)`); keep the word here until that
   label changes.
