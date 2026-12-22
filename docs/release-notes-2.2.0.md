Worship Rig 2.2 gives plugins their own tab in Perform, lets them play notes and build setlists, and tidies Settings.

### Plugins in Perform

A plugin can now have **its own tab in Perform's sidebar**, next to Drone, Setlist, Notes, Click and Chart. Rig draws
it, so it matches your theme and follows Perform lock. Show, hide or reorder plugin tabs in the sidebar's ⋯ menu, like
the built-in ones. Plugin tabs are on the Mac only for now.

**SetFlow 1.1** has a tab: whether it's connected, the song, section, key and next song, switches for Follow the song
and Follow the key, and the control buttons if you've turned control on. On Rig 2.1, SetFlow stays at 1.0.1.

### What plugins can now ask for

Each of these is a permission you see and allow first:

- **Play notes on your instruments.** The plugin picks the notes and Rig plays them, within limits on how many and how
  loud. It stops when you play a note, and always on Panic. If you'd rather it kept going, turn on **Keep playing
  quietly while I play** on the plugin's page.
- **Build setlists from your library** and set those songs' keys. A plugin never deletes a song, changes its sounds or
  touches a setlist you made, and a build can be undone.
- **Add a tab to Perform's sidebar.**

### Settings

- **Settings › Plugins** is a short list with a switch for each plugin. Open one for its settings, permissions, pedal
  and MIDI controls, log, updates and Remove.
- Turning a plugin on now starts it straight away.
- **Phone remote** has its own page under Settings › Mac.
- Esc or the back button goes up one level.

### Stream Deck and Companion

Two free add-ons control Rig from a [Stream Deck](https://github.com/ryanmye/streamdeck-worship-rig) or
[Bitfocus Companion](https://github.com/ryanmye/companion-module-worship-rig): songs, snapshots, drone, click and
Panic, with the current song and key on the buttons. They pair like a phone remote. Both are new, so try them before
you rely on one in a service.

### For plugin makers

Plugin API 1.1 adds `play`, `panel` and `setlist`, and plugins written for 1.0 run unchanged. The spec, SDK and
examples are in the [plugin SDK](https://github.com/ryanmye/worship-rig-plugin-sdk).

### Updating

From 2.0.2 or later: Settings › About › **Update and restart**. From an older version: download 2.2, open the .dmg and
drag Worship Rig over the old app; your songs stay. Still needs an Apple Silicon Mac with macOS 14.5 or later.
