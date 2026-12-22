Worship Rig 2.3 lets plugins open their own window and bring their own sounds.

### Plugin windows

A plugin can now have **its own window** for a bigger, more visual interface. Open it with **Open window** in the
plugin's tab in Perform or on its page in Settings › Plugins; a plugin can't open one by itself. Esc in the window is
Panic, as it is in Perform, and the window closes when the plugin stops. A window's page has no access to the
internet, your files or your clipboard.

### Plugin sounds

A plugin can **play its own recordings**, such as rain or room tone, and you can **add your own sound files** to it
with **Add sounds…** on its Settings page. Rig plays them through its own mixer, so the master level, the recorder and
Fade out all apply. Panic always stops them. They also fade out when you play, unless you've turned on **Keep playing
quietly while I play** for that plugin.

Both are permissions you see and allow before a plugin can use them. Plugin windows and sounds are on the Mac only.

### Also in this version

- **Fade out** now also stops a plugin that is playing notes. In 2.2 the plugin's next note brought the volume back.
- Drop-down lists in Settings and Edit are full height in the Mac and iPad apps, so they're easier to tap.

### For plugin makers

Plugin API 1.2 adds `window` and `sounds`; plugins written for 1.0 and 1.1 run unchanged. The spec, SDK and examples
are in the [plugin SDK](https://github.com/ryanmye/worship-rig-plugin-sdk).

### Updating

From 2.0.2 or later: Settings › About › **Update and restart**. From an older version: download 2.3, open the .dmg and
drag Worship Rig over the old app; your songs stay. Still needs an Apple Silicon Mac with macOS 14.5 or later.
