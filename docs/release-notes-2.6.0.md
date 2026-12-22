Worship Rig 2.6 fixes two faults that made big songs and plugins sound thinner than they should, and adds chords from one
finger, an arpeggiator, shimmer, and a recording with each part in its own file.

### Fixed

- **Big songs now load completely.** Once Rig had used about 1 GB for sounds, it left out the rest and didn't try again, so
  notes could sound thin or go missing. The song you're playing now comes first, Rig loads what's missing as soon as there
  is room, and Macs with more memory may use more of it.
- **Plugins play in time with the window hidden.** With only the menu bar showing, a plugin's notes could come up to a
  second late.
- A phone or iPad that lost its connection could stay on "Try again" until someone tapped it. It now keeps trying by itself.
- Long keys and song names fit in the menu bar.

### Chord & Arp

In Edit, each instrument has a new page, **Chord & Arp**.

- **Easy Chord** plays a whole chord in the song's key from one finger: Simple, Sus2, Add9 or Wide, with a bass note if you
  like. A chord is about as loud as the one key was.
- **Arpeggiator** plays the notes you hold one after another, in time with the song. **Feel** goes from exact to loose.

### Shimmer

The Room has a **Shimmer** slider in Edit › Effects: the reverb's tail climbs an octave as it fades, with a fifth if you
like. There are three new rooms: Plate, Chapel and Shimmer.

### Recording

**Each part in its own file**, in Settings › Sound › Recording, gives you a folder with the mix, one file for each part, the
drone, the effects and plugin sounds. They line up exactly, ready for a mixing app.

### Plugins

- While a plugin plays, **the menu bar shows its controls**, with your songs one tap away.
- A signed plugin you added from a folder now **updates by itself** if it's in Rig's list. For any other plugin added from a
  folder you can turn on **Update automatically**, and Rig follows that folder.

### Also new

- **MIDI monitor**, in Settings › Keyboards & MIDI, shows in plain words what your keyboard sends.

Easy Chord, the arpeggiator, shimmer and separate files are off until you turn them on. Your songs sound the same as in
2.5, except where samples were missing before.

### For plugin makers

Plugin API 1.5 adds `mini`, to choose what the menu bar shows; plugins written for earlier versions run unchanged. See the
[plugin SDK](https://github.com/ryanmye/worship-rig-plugin-sdk).

### Updating

From 2.0.2 or later: Settings › About › **Update and restart**. From an older version: download 2.6, open the .dmg and
drag Worship Rig over the old app; your songs stay. Needs macOS 14.5 or later.

### Intel Macs

For the first time since 1.1.2 there is a version for Macs with an Intel processor: `Worship-Rig-x64.dmg`. It is the same app
and needs macOS 14.5 or later. It has only been tested on GitHub's Intel machines, not on a Mac at home, so try it before you
play it in a service, and please say how it goes. It is added to this page a little after the other files.

**On 1.1.2?** Import your songs when 2.6 offers it. If your Mac can't run macOS 14.5, stay on 1.1.2 and ignore its message
about a newer version.
