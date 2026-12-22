Worship Rig 2.5 adds Surround for the music plugins play, and lets plugins make songs in your library.

### Surround

With **Surround** on, a plugin's notes and sounds can come from all around you: rain on every side, a flute off to the
left. Find it in Settings › Sound, under Output.

- **Headphones** places sounds all around your head.
- **Speakers** makes an ordinary pair sound wider and deeper.
- **Off** is the default, and nothing sounds different from 2.4 until you turn it on.

Rig remembers the choice for each audio output, and Mono output turns Surround off. It only affects what a plugin plays,
never your own keys, drone or click, and the plugin has to be made for it. Surround is on the Mac only.

### Songs from plugins

- A plugin can **make songs in your library**, with the instruments you have. You see and allow this first.
- Every new, changed or removed song comes with an **Undo** button. The song's ⋯ menu says which plugin made it.
- Once you change a song, it stays yours: the plugin can't replace it unless you agree. A plugin never sees or changes
  your other songs.
- The plugin's page in Settings › Plugins lists its songs. Removing the plugin keeps them.

### For plugin makers

Plugin API 1.4 adds `songs`, `instruments.find`, `play.spots`, positions for sounds and `surround.set`; plugins written
for earlier versions run unchanged. See the [plugin SDK](https://github.com/ryanmye/worship-rig-plugin-sdk).

### Updating

From 2.0.2 or later: Settings › About › **Update and restart**. From an older version: download 2.5, open the .dmg and
drag Worship Rig over the old app; your songs stay. Still needs an Apple Silicon Mac with macOS 14.5 or later.
