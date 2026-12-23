Worship Rig 2.8 installs a plugin and its sounds in one step, and needs less of your Mac to play.

### Plugins bring their sounds

- **One download.** A plugin that has its own sounds, like [Ambient](https://ryanmye.github.io/ambient/) from version 1.3, now gets
  them while it installs, with one progress bar. No unzipping, no dragging folders, no Rescan.
- **They stay up to date.** When the plugin updates, its sounds come along, but only if they changed.
- Did you add a plugin's sounds by hand before? Rig takes that folder over. If you changed something in it, Rig leaves it alone
  and says so.
- Short of space or on a slow line? Choose **Without the sounds**, and get them later on the plugin's page.
- When you remove a plugin, Rig asks whether its sounds should go too, and names the songs that use them.

- A plugin's update no longer waits for you only because it brings new controls for pedals and MIDI Learn. Anything else it asks
  for still needs your OK.
- When a plugin renews many songs at once, you get one message with one Undo.

### Lighter

- **Less processor for every song.** Rig's filters now take about half the work, and everything sounds exactly the same.
- **Less memory for songs that ask for it.** A song from a plugin can load only the notes it plays. Your own songs don't change.

### For plugin makers

Plugin API 1.6: a plugin can bring a sound pack, up to 320 recordings and lists of up to 48 choices, and its songs can ask for less
memory (`halfMemory`, `reach`). Long lists open as a list in the menu bar and on phones. Plugins written for earlier versions run
unchanged. See the [plugin SDK](https://github.com/ryanmye/worship-rig-plugin-sdk).

### Updating

From 2.0.2 or later: Settings › About › **Update and restart**. From an older version: download 2.8, open the .dmg and
drag Worship Rig over the old app; your songs stay. Needs macOS 14.5 or later.

### Intel Macs

For the first time since 1.1.2 there is a version for Macs with an Intel processor: `Worship-Rig-x64.dmg`, from macOS 14.5. It
has only been tested on GitHub's Intel Macs, so try it at home before you play it in a service, and please say how it goes. It was
built a few hours after the other files and already has two small fixes for plugins.

**On 1.1.2?** Import your songs when 2.8 offers it. If your Mac can't run macOS 14.5, stay on 1.1.2 and ignore its message
about a newer version.
