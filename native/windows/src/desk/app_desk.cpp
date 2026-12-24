// The App's side of desk.h: Settings › PC's calls, and what closing the window means.
#include "app.h"
#include "host.h"

#include <shellapi.h>

#include <yyjson.h>

namespace rigwin {

using rigplug::J;

constexpr wchar_t kSelfTestKey[] = L"Software\\Worship Rig self-test";  // never the person's own start entries

void App::makeDesk() {
  if (launch_.selfTest) startEntry_ = StartEntry(kSelfTestKey);
  else if (launch_.root.empty()) startEntry_.follow();
  DeskHooks h;
  h.log = [this](const std::string &s) { log(s); };
  h.pressed = [this](const std::string &a) { web_.run("window.__rigShell&&__rigShell.hotkey&&__rigShell.hotkey(" + q(a) + ");"); };
  h.command = [this](const std::string &json) {
    const std::string why = remote_ ? remote_->localCommand(json) : "closing";
    if (!why.empty()) log("tray: " + why);
  };
  h.open = [this] { showMain(); };
  h.quit = [this] { post([this] { closing(); }); };
  h.changed = [this] {
    // never a program that nobody can get at
    if (tray_ && hidden_ && !desk_->iconShown()) {
      showMain();
      ShowWindow(hwnd_, SW_MINIMIZE);
    }
    tellTray();
  };
  const auto icon = static_cast<HICON>(LoadImageW(instance_, MAKEINTRESOURCEW(1), IMAGE_ICON, GetSystemMetrics(SM_CXSMICON),
                                                  GetSystemMetrics(SM_CYSMICON), LR_SHARED));
  desk_ = std::make_unique<Desk>(instance_, icon, std::move(h));
  desk_->setTray(tray_);
}

/** The Mac's menu-bar state; there is no popover, and Windows doesn't say where the icon is. */
std::string App::trayState() {
  const std::string login = startEntry_.status();
  return obj({{"on", tray_ ? "true" : "false"}, {"menuBarMode", tray_ ? "true" : "false"}, {"popoverOpen", "false"},
              {"loginItem", login == "enabled" ? "true" : "false"}, {"loginItemStatus", q(login)},
              {"windowVisible", visible() ? "true" : "false"}, {"windowDestroyed", hidden_ ? "true" : "false"},
              {"tray", desk_ && desk_->iconShown() ? "true" : "false"}, {"trayBounds", "null"}, {"trayHidden", "false"}});
}

void App::tellTray() {
  web_.run("window.__rigShell&&__rigShell.menuBarState&&__rigShell.menuBarState(" + q(trayState()) + ");");
}

void App::setTray(bool on) {
  const bool changed = tray_ != on;
  tray_ = on;
  if (changed) saveSettings();
  if (desk_) desk_->setTray(on);
  if (!on && hidden_) showMain();
  menu(!on ? "windowFollowDocument" : visible() ? "windowShown" : "windowHidden");
  tellTray();
}

void App::awake() {
  SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED | (hidden_ ? 0u : ES_DISPLAY_REQUIRED));
}

void App::showMain() {
  if (finished_) return;
  const bool was = std::exchange(hidden_, false);
  if (!placed_) place(SW_SHOWNORMAL);
  else if (IsIconic(hwnd_)) ShowWindow(hwnd_, SW_RESTORE);
  else ShowWindow(hwnd_, launch_.selfTest ? SW_SHOWNOACTIVATE : SW_SHOW);
  SetForegroundWindow(hwnd_);
  if (!was) return;
  awake();
  tellVisible();
  if (tray_) menu("windowShown");
  tellTray();
}

/** The sound goes on. The songs get the backup that closing the app would have written. */
void App::hideMain() {
  if (hidden_ || finished_ || closing_) return;
  if (!desk_ || !desk_->iconShown()) {  // no icon to come back by: down to the taskbar instead
    ShowWindow(hwnd_, SW_MINIMIZE);
    return;
  }
  rememberPlace();
  hidden_ = true;
  ShowWindow(hwnd_, SW_HIDE);
  if (plugins_) plugins_->closeWindows();
  awake();
  tellVisible();
  menu("windowHidden");
  tellTray();
  web_.ask("return window.__rigShell.quitQuery();", 1500, [this](std::string v, std::string e) {
    if (!e.empty()) log("hiding: " + e);
    const Json outer(v);
    const Json a(yyjson_is_str(outer.root()) ? yyjson_get_str(outer.root()) : "null");
    const std::string library = jstr(a.root(), "library");
    if (library.empty()) return;
    worker_.run([this, library] {
      const std::string r = backups::write(paths_.backups, library, false);
      if (r.find("\"error\"") != std::string::npos) log("the backup on closing: " + r);
    });
  });
}

void App::opDesk() {
  ops_["hotkeysApply"] = [this](yyjson_val *b, Reply reply) {
    if (!desk_) return reply(err("closing"));
    reply(desk_->applyShortcuts(J::parse(jtext(b)).value_or(J())).dump());
  };
  ops_["setMenuBarMode"] = [this](yyjson_val *b, Reply reply) {
    if (!yyjson_is_bool(jget(b, "on"))) return reply(err("expected a boolean"));
    setTray(jbool(b, "on"));
    reply(trayState());
  };
  ops_["getMenuBarState"] = [this](yyjson_val *, Reply reply) { reply(trayState()); };
  ops_["setLoginItem"] = [this](yyjson_val *b, Reply reply) {
    if (!yyjson_is_bool(jget(b, "on"))) return reply(err("expected a boolean"));
    const std::string why = startEntry_.set(jbool(b, "on"));
    if (!why.empty()) {
      log("start with Windows: " + why);
      return reply(err(why));
    }
    // switched off in Windows itself: only the person can switch it on again, there
    if (startEntry_.status() == "requiresApproval" && !launch_.selfTest) {
      ShellExecuteW(hwnd_, L"open", L"ms-settings:startupapps", nullptr, nullptr, SW_SHOWNORMAL);
    }
    reply(trayState());
    tellTray();
  };
  ops_["getLoginItem"] = [this](yyjson_val *, Reply reply) {
    reply(obj({{"openAtLogin", startEntry_.on() ? "true" : "false"}, {"status", q(startEntry_.status())}}));
  };
}

}  // namespace rigwin
