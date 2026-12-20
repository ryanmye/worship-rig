Worship Rig 2.1 brings plugins to everyone, starting with SetFlow.

### Plugins

**Settings › Plugins** is now open to everyone. **Available** lists the official plugins: press **Install**, check
what the plugin is allowed to do, and turn it on. Every official plugin is signed, and Rig checks the signature and
every file before it installs or runs one; a changed or unsigned download is refused. **Installed** shows what you
have, with an **Update** button when a new version is out. Updates that ask for nothing new install themselves at a
quiet moment, never mid-song; one that wants more access asks you first.

Plugins never touch the sound itself: if one stops or misbehaves, Rig keeps playing. **Pause all plugins** in Settings ›
Plugins stops them all at once, and holding ⌥ while Rig opens starts none.

### SetFlow

The first plugin follows [SetFlow](https://github.com/andteklin/setflow), the music director's live arrangement tool,
on your network. When the MD moves on, Rig follows: the song, its key, a snapshot for each verse, chorus and bridge,
vamp, a fade at the end, and the next song in the set. If SetFlow drops off the network, Rig keeps playing what it
was playing.

Your pedal or a MIDI button can also drive SetFlow: **Next** and **Previous** once the MD approves Rig, or every
command (Repeat, Vamp, End, Jump to a section) if you're the one leading. Map them with MIDI Learn.

SetFlow can run on another computer on the same network or on the same Mac as Rig.

### For plugin makers

The plugin kit, the spec and the `rigp` tool are public under MIT at
[worship-rig-plugin-sdk](https://github.com/ryanmye/worship-rig-plugin-sdk). Your own plugins run with the developer
switch on; the README explains it.

### Updating

From 2.0.2: Settings › About › **Update and restart**. From an older version: download 2.1, open the .dmg and drag
Worship Rig over the old app; your songs stay. Still needs an Apple Silicon Mac with macOS 14.5 or later.
