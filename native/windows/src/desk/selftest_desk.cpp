// The self-test's rows for what goes on outside the window: a shortcut pressed on the keyboard, closing the window with
// the icon by the clock, starting with Windows (under a key of the self-test's own). The main phase.
#include <windows.h>

#include <yyjson.h>

#include "app.h"
#include "selftest.h"

namespace rigwin {
namespace {

/** Ctrl+Alt+Windows and a key, as a keyboard sends them; false = this session takes no keys. */
bool pressCtrlAltWin(UINT scan) {
  const WORD keys[] = {VK_CONTROL, VK_MENU, VK_LWIN, static_cast<WORD>(MapVirtualKeyW(scan, MAPVK_VSC_TO_VK))};
  INPUT in[8] = {};
  for (int i = 0; i < 4; ++i) {
    in[i].type = in[7 - i].type = INPUT_KEYBOARD;
    in[i].ki.wVk = in[7 - i].ki.wVk = keys[i];
    in[7 - i].ki.dwFlags = KEYEVENTF_KEYUP;
  }
  return SendInput(8, in, sizeof(INPUT)) == 8;
}

}  // namespace

void SelfTest::desk() {
  std::string e;
  const std::string all = js(R"JS(
    const { store } = window.__rig;
    const keys = { nextSong: 'Control+Alt+Command+]', prevSong: 'Control+Alt+Command+[', panic: 'Control+Alt+Command+P',
      masterUp: 'Control+Alt+Command+F9', masterDown: 'Control+Alt+Command+F8', nextScene: '', prevScene: '' };
    store.set('settings.hotkeys', { on: true, keys });
    let s = null;
    for (let i = 0; i < 40; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
      s = await window.rig.getHotkeyStatus();
      if (s.on && s.keys.nextSong.state !== 'off') break;
    }
    return Object.fromEntries(Object.entries(s.keys).map(([k, v]) => [k, v.state]));
  )JS", 10000, &e);
  std::size_t held = 0;
  ui([&] { held = app_.desk_->held(); });
  const Json s(all);
  const bool next = jstr(s.root(), "nextSong") == "ok";
  // another program on this machine may hold one of them; five are too many for that
  row("shortcuts", held >= 3 && next, e.empty() ? std::to_string(held) + " of 5 held: " + all : e);

  if (next) {
    const auto pressed = [&](const std::function<bool()> &press) {
      js("window.__hk = null; window.rig.onHotkeyTest((x) => { window.__hk = x; }); return await window.rig.testHotkey('nextSong');", 5000);
      if (!press()) return std::string("no");
      std::string r = "null";
      for (int i = 0; i < 20 && r == "null"; ++i) {
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
        r = js("return window.__hk;", 3000);
      }
      return r;
    };
    std::string r = pressed([] { return pressCtrlAltWin(0x1B); });
    const bool real = r.find("\"fired\":true") != std::string::npos;
    row("shortcut-press", real, real ? "Ctrl+Alt+Win+] pressed on the keyboard (SendInput) reached the page" :
        r == "no" ? "this session takes no keys (" + std::to_string(GetLastError()) + ")" : "pressed, but nothing came: " + r);
  }
  js("window.__rig.store.set('settings.hotkeys', { on: false, keys: window.__rig.store.get().settings.hotkeys.keys });"
     "await new Promise((r) => setTimeout(r, 500));", 5000);
  ui([&] { held = app_.desk_->held(); });
  row("shortcuts-off", held == 0, std::to_string(held) + " held after switching them off");

  // closing the window with the icon by the clock: the sound goes on, the songs are backed up, the menu works
  js("window.__rig.store.set('settings.menuBarMode', true); await new Promise((r) => setTimeout(r, 1500));", 5000);
  const auto backupCount = [this] {
    std::error_code ec;
    int n = 0;
    for (fs::directory_iterator it(app_.paths_.backups, ec), end; !ec && it != end; it.increment(ec)) ++n;
    return n;
  };
  bool icon = false;
  bool on = false;
  std::vector<TrayItem> items;
  std::string tip;
  const int was = backupCount();
  uint64_t f0 = 0;
  uint64_t f1 = 0;
  const auto frames = [this] {
    rig_meters m{};
    m.struct_size = sizeof m;
    return app_.engine_ && rig_get_meters(app_.engine_, &m) == RIG_OK ? m.frames : 0;
  };
  ui([&] {
    on = app_.tray_;
    icon = app_.desk_->iconShown();
    items = trayMenu(app_.remote_->lastState());
    tip = trayTip(app_.remote_->lastState());
    SendMessageW(app_.hwnd_, WM_CLOSE, 0, 0);
    f0 = frames();
  });
  const bool taskbar = FindWindowW(L"Shell_TrayWnd", nullptr) != nullptr;
  std::this_thread::sleep_for(std::chrono::seconds(2));
  bool hidden = false;
  bool minimized = false;
  bool finished = true;
  ui([&] {
    hidden = app_.hidden_ && !IsWindowVisible(app_.hwnd_);
    minimized = IsIconic(app_.hwnd_) != 0;
    finished = app_.finished_ || app_.closing_;
    f1 = frames();
  });
  const std::string seen = js("return { low: window.__rig.controller.status.lowResource, hidden: "
                              "document.documentElement.hasAttribute('data-window-hidden') };", 5000);
  row("tray-close", on && !finished && f1 > f0 + 40000 && (icon ? hidden : minimized) && icon == taskbar,
      std::string(icon ? "the icon is there and the window gone" : taskbar ? "Windows has a taskbar but took no icon" :
      "no taskbar on this machine, so the window went down instead of away") + "; " + std::to_string(f1 - f0) + " frames since; page: " + seen);
  if (icon) {
    row("tray-page", seen.find("\"low\":true") != std::string::npos && seen.find("\"hidden\":true") != std::string::npos, seen);
    row("tray-backup", backupCount() > was || was >= 10, std::to_string(was) + " backups before, " + std::to_string(backupCount()) + " after");
  }

  std::string text;
  std::string other;
  for (const TrayItem &i : items) {
    text += i.text + " | ";
    if (other.empty() && i.kind == TrayItem::command && !i.checked && i.json.find("selectMode") != std::string::npos) other = i.json;
  }
  const std::string before = js("return window.__rig.store.get().settings.currentSongId;", 5000);
  std::string refused;
  ui([&] { if (!other.empty()) refused = app_.remote_->localCommand(other); });
  std::string after = before;
  for (int k = 0; k < 40 && after == before; ++k) {
    std::this_thread::sleep_for(std::chrono::milliseconds(250));
    after = js("return window.__rig.store.get().settings.currentSongId;", 5000);
  }
  row("tray-menu", items.size() >= 9 && items[0].text.rfind("Now: ", 0) == 0 && tip.size() > 13 && !other.empty() && after != before,
      text + tip + "; chosen: " + before + " -> " + after + (refused.empty() ? "" : ", refused: " + refused));

  ui([&] { app_.showMain(); });
  std::this_thread::sleep_for(std::chrono::milliseconds(500));
  bool back = false;
  ui([&] { back = IsWindowVisible(app_.hwnd_) && !IsIconic(app_.hwnd_) && app_.visible(); });
  js("window.__rig.store.set('settings.menuBarMode', false); await new Promise((r) => setTimeout(r, 500));", 5000);
  bool gone = false;
  ui([&] { gone = !app_.tray_ && !app_.desk_->iconShown(); });
  row("tray-back", back && gone, std::string(back ? "the window came back" : "no window") + (gone ? ", and the icon went with the setting" : ", the icon stayed"));

  const std::string in = js("await window.rig.setLoginItem(true); return await window.rig.getLoginItem();", 5000, &e);
  const std::string out = js("await window.rig.setLoginItem(false); return await window.rig.getLoginItem();", 5000, &e);
  row("start-with-windows", in == R"({"openAtLogin":true,"status":"enabled"})" && out == R"({"openAtLogin":false,"status":"notRegistered"})",
      "under a key of the self-test: " + in + ", then " + out);
  RegDeleteTreeW(HKEY_CURRENT_USER, L"Software\\Worship Rig self-test");
}

}  // namespace rigwin
