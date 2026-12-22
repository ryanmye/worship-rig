Worship Rig 2.4 lets sounds fade in, keeps the Room cleaner, and gives plugins real swells.

### Fade in

Any sampled instrument can now **fade in** over up to 8 seconds, so a pad swells instead of starting all at once. Find
it in Edit › the instrument › Advanced. Let go early and the note fades from where it had got to. Your songs sound the
same until you turn it on.

### A cleaner Room

The Room reverb has a **Low cut** and a **High cut**, in Edit › Effects › Room. Use Low cut to keep big pads from
getting muddy and High cut to take the edge off. Snapshots remember them.

### Plugins

- A plugin that plays notes can now make them swell, fade in and open up in brightness. It only ever affects the
  plugin's own notes, never yours.
- **Panic** and **Fade out** now reach a plugin that is waiting for you to stop playing, so it can't start again by
  itself.

### Fixed

- The "changed" dot on Edit › Song › Wheels & pedal could stay on when nothing had changed.

### For plugin makers

Plugin API 1.3 adds `fade` on notes and `play.level`; plugins written for earlier versions run unchanged. See the
[plugin SDK](https://github.com/ryanmye/worship-rig-plugin-sdk).

### Updating

From 2.0.2 or later: Settings › About › **Update and restart**. From an older version: download 2.4, open the .dmg and
drag Worship Rig over the old app; your songs stay. Still needs an Apple Silicon Mac with macOS 14.5 or later.
