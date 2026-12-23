Worship Rig 2.9 lets a snapshot take its time, and has room for a piano that follows your hands.

### Snapshots that take their time

- **From verse to chorus over two bars.** When you save a snapshot, choose how it comes in: at once, or over 1, 2, 4 or 8 bars. In
  a song without a tempo you choose seconds.
- Levels, echo and room move there smoothly, and the faders move with them. Touch a fader on the way and it stays under your hand.
- With the click on, the change arrives on a bar line.
- **Five snapshots per song** instead of three.
- The snapshots you have come in as they did before.

### Also new

- **Fixed:** opening the window of an Audio Unit that had frozen did nothing, for good. Now Rig says after ten seconds that it
  could not be opened, and you can try again.
- Rig stays quicker while a plugin asks it many things at once.

### For plugin makers

Plugin API 1.7: with a permission of its own (`keys`), a plugin can follow the notes you play, about a second later. Rig shows when one
is listening, and such a plugin has no access to the network. Plugins written for earlier versions run unchanged. See the
[plugin SDK](https://github.com/ryanmye/worship-rig-plugin-sdk).

### Updating

From 2.0.2 or later: Settings › About › **Update and restart**. From an older version: download 2.9, open the .dmg and
drag Worship Rig over the old app; your songs stay. Needs macOS 14.5 or later.

If you go back to 2.8 later, songs keep only their first three snapshots.
