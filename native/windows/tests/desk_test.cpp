// The window-free half of the shortcuts, the tray menu and the start entry (src/desk/desk.h).
#define DOCTEST_CONFIG_IMPLEMENT_WITH_MAIN
#include <doctest.h>

#include <rig/rig_bus.h>
#include <rig/rig_hostkit.h>

#include "desk.h"

using namespace rigwin;
using rigplug::J;

TEST_CASE("shortcuts: the page's spellings, by place or by name") {
  const unsigned caw = Shortcut::control | Shortcut::alt | Shortcut::win;
  CHECK(readShortcut("Control+Alt+Command+]") == Shortcut{caw, 0x1B, 0});
  CHECK(readShortcut("ctrl+option+super+[") == Shortcut{caw, 0x1A, 0});
  CHECK(readShortcut("Control+Alt+Command+P") == Shortcut{caw, 0x19, 0});
  CHECK(readShortcut("Control+Alt+Command+=") == Shortcut{caw, 0x0D, 0});
  CHECK(readShortcut("Control+Alt+Command+-") == Shortcut{caw, 0x0C, 0});
  CHECK(readShortcut("Control+Alt+Command+.") == Shortcut{caw, 0x34, 0});
  CHECK(readShortcut("Control+Alt+Command+,") == Shortcut{caw, 0x33, 0});
  CHECK(readShortcut("Alt+Meta+0") == Shortcut{Shortcut::alt | Shortcut::win, 0x0B, 0});
  CHECK(readShortcut("Alt+Meta+\\")->scan == 0x2B);
  CHECK(readShortcut("Alt+Meta+Z")->scan == 0x2C);
  CHECK(readShortcut("Alt+Meta+'")->scan == 0x28);
  CHECK(readShortcut("Alt+Meta+`")->scan == 0x29);
  CHECK(readShortcut("CommandOrControl+Alt+Right") == Shortcut{Shortcut::control | Shortcut::alt, 0, 0x27});
  CHECK(readShortcut("F13") == Shortcut{0, 0, 0x7C});
  CHECK(readShortcut("Shift+F24") == Shortcut{Shortcut::shift, 0, 0x87});
}

TEST_CASE("shortcuts: what would take a plain key away from every program is refused") {
  for (const char *a : {"", "A", "Control+C", "Shift+Command+S", "Control+CommandOrControl+K", "Alt+Alt+Control+K", "F25", "F0", "F",
                        "Control+Alt+", "Control+Alt+Plus", "Control+Alt+A+B", "Control+Alt+Hyper+K", "nope", "Control++Alt+K"}) {
    CAPTURE(a);
    CHECK_FALSE(readShortcut(a));
  }
  CHECK_FALSE(readShortcut("Control+Alt+" + std::string(90, 'a')));
}

TEST_CASE("the page's list") {
  CHECK(shortcutList(*J::parse(R"({"accs":["F13","x"]})")) == std::vector<std::string>{"F13", "x"});
  CHECK(shortcutList(*J::parse(R"({"accs":[]})"))->empty());
  for (const char *t : {R"({})", R"({"accs":"F13"})", R"({"accs":[1]})", R"({"accs":[1,2,3,4,5,6,7,8,9,1,2,3,4,5,6,7,8]})"}) {
    CHECK_FALSE(shortcutList(*J::parse(t)));
  }
}

TEST_CASE("the menu: the songs, the current one ticked, and commands the bus knows") {
  const auto m = trayMenu(R"({"current":{"id":"b","name":"Way\tMaker","key":"E"},"modes":[{"id":"a","name":"","key":""},)"
                          R"({"id":"b","name":"Way\tMaker","key":"E"},{"name":"no id"}],"lowResource":true})");
  std::vector<std::string> t;
  for (const TrayItem &i : m) t.push_back(i.kind == TrayItem::line ? "-" : i.text);
  CHECK(t == std::vector<std::string>{"Now: Way Maker  (E)", "-", "Untitled", "Way Maker  (E)", "-", "Previous", "Next",
                                      "Panic (all notes off)", "-", "Low-resource mode", "-", "Open Worship Rig", "Quit Worship Rig"});
  CHECK(m[2].json == R"({"type":"selectMode","id":"a","v":1})");
  CHECK_FALSE(m[2].checked);
  CHECK(m[3].checked);
  CHECK(m[9].checked);
  CHECK(m[9].json == R"({"type":"lowResource","on":false,"v":1})");
  for (const TrayItem &i : m) {
    if (i.kind != TrayItem::command) continue;
    CAPTURE(i.json);
    char *why = nullptr;
    CHECK(rig_bus_check_command(i.json.data(), i.json.size(), &why) == 0);
    rig_hostkit_free(why);
  }
  CHECK(trayTip(R"({"current":{"id":"b","name":"Way Maker","key":"E"}})") == "Worship Rig: Way Maker  (E)");
}

TEST_CASE("the menu before the page speaks, with no song, and with a very long list") {
  const auto m = trayMenu("");
  CHECK(m[0].text == "Worship Rig is starting…");
  for (const TrayItem &i : m) CHECK(i.enabled == (i.kind == TrayItem::open || i.kind == TrayItem::quit || i.kind == TrayItem::line));
  CHECK(trayMenu(R"({"current":null,"modes":[]})")[0].text == "No song selected");
  CHECK(trayTip("not json") == "Worship Rig");
  J modes = J::arr();
  for (int i = 0; i < 30; ++i) modes.push(J::obj({{"id", std::to_string(i)}, {"name", std::string(200, 'x')}}));
  const auto many = trayMenu(J::obj({{"current", J()}, {"modes", modes}}).dump());
  CHECK(many.size() == 2 + 12 + 1 + 3 + 1 + 1 + 1 + 2);
  CHECK(many[2].text == std::string(80, 'x') + "…");
}

TEST_CASE("starting with Windows: the entry, and Task Manager's switch") {
  const std::wstring c = startCommand(L"C:\\Users\\Jos\u00e9\\Worship Rig.exe");
  CHECK(c == L"\"C:\\Users\\Jos\u00e9\\Worship Rig.exe\" --hidden");
  CHECK(startProgram(c) == L"C:\\Users\\Jos\u00e9\\Worship Rig.exe");
  CHECK(startProgram(L"").empty());
  CHECK(startProgram(L"C:\\x.exe").empty());
  const unsigned char on[] = {2, 0, 0};
  const unsigned char off[] = {3, 0, 0};
  CHECK_FALSE(startSwitchedOff(on, 3));
  CHECK(startSwitchedOff(off, 3));
  CHECK_FALSE(startSwitchedOff(off, 0));
}
