// What Worship Rig does outside its window: global shortcuts, the icon by the clock, starting with Windows. The rules of
// RigHotkeys.swift and RigMenuBar.swift, without a popover: Windows gets the status menu. This header has no window code,
// so it is tested on any system (win.desk); desk_win.h has the rest.
//
//   page 60-hotkeys.js --hotkeysApply--> readShortcut --> RegisterHotKey --press--> page __rigShell.hotkey(accelerator)
//   page state (RemoteShell) --> trayMenu --click--> a bus command --> RemoteShell::localCommand --> page
#pragma once
#include <optional>
#include <string>
#include <vector>

#include "json.h"

namespace rigwin {

/** A combination as RegisterHotKey wants it. Letters, digits and signs are places on the keyboard (`scan`), as Settings
 *  records them, so the key pressed there is the key that works on every layout; the rest are named keys (`vk`). */
struct Shortcut {
  enum : unsigned { alt = 1, control = 2, shift = 4, win = 8 };  // MOD_*
  unsigned mods = 0;
  unsigned scan = 0;
  unsigned vk = 0;
  bool operator==(const Shortcut &) const = default;
};

/** "Control+Alt+Command+]" (Command is the Windows key). Nothing: unreadable, a key Windows hasn't got, or too weak for
 *  the whole system: it takes a function key or two of Ctrl, Alt and Windows (Shift doesn't count). */
std::optional<Shortcut> readShortcut(const std::string &accelerator);

/** The page's list; nothing when it isn't one (16 texts of 80 characters at most). */
std::optional<std::vector<std::string>> shortcutList(const rigplug::J &body);

struct TrayItem {
  enum Kind { info, command, open, quit, line };
  Kind kind = line;
  std::string text;
  std::string json;  // of a command
  bool enabled = true;
  bool checked = false;
  bool operator==(const TrayItem &) const = default;
};

/** The menu for the page's last state ("" or anything unreadable: it is still starting). */
std::vector<TrayItem> trayMenu(const std::string &state);
/** What the icon says under the mouse. */
std::string trayTip(const std::string &state);

/** The start entry: the program in quotes, and `--hidden`. */
std::wstring startCommand(const std::wstring &exe);
/** The program a start entry names, "" when it isn't one of ours. */
std::wstring startProgram(const std::wstring &command);
/** Task Manager's mark for a start entry it switched off: an odd first byte. */
bool startSwitchedOff(const unsigned char *mark, std::size_t bytes);

}  // namespace rigwin
