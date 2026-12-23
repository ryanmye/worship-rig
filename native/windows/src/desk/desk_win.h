// The Windows half of desk.h: RegisterHotKey, the icon by the clock and its menu, the start entry. UI thread only.
#pragma once
#include <windows.h>

#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "desk.h"

namespace rigwin {

struct DeskHooks {
  std::function<void(const std::string &accelerator)> pressed;
  std::function<void(const std::string &json)> command;  // from the menu, a bus command
  std::function<void()> open, quit;
  std::function<void()> changed;                         // the icon came or went by itself
  std::function<void(const std::string &)> log;
};

class Desk {
 public:
  Desk(HINSTANCE instance, HICON icon, DeskHooks hooks);
  ~Desk();
  Desk(const Desk &) = delete;
  Desk &operator=(const Desk &) = delete;

  /** Replaces every shortcut this app holds: {states:[ok|taken|invalid], codes, held} or {error, held}. */
  rigplug::J applyShortcuts(const rigplug::J &body);
  /** Another document is in the page, or none: a key nobody listens to is given back to Windows. */
  void releaseShortcuts();
  std::size_t held() const { return held_.size(); }

  void setTray(bool on);
  bool trayOn() const { return on_; }
  /** Windows took the icon. It may not yet, right after signing in: asked again for half a minute. */
  bool iconShown() const { return shown_; }
  void state(const std::string &json);

 private:
  static LRESULT CALLBACK proc(HWND h, UINT m, WPARAM w, LPARAM l);
  LRESULT message(UINT m, WPARAM w, LPARAM l);
  void addIcon();
  void removeIcon();
  void tip();
  void popup(int x, int y);
  void say(const std::string &s) const {
    if (h_.log) h_.log(s);
  }

  struct Held {
    int id;
    std::string accelerator;
  };
  DeskHooks h_;
  HICON icon_;
  HWND hwnd_ = nullptr;  // its own: the menu's owner must be able to come forward without the app's window
  UINT taskbarCreated_ = 0;
  std::vector<Held> held_;
  int nextId_ = 1;
  bool on_ = false, shown_ = false;
  int tries_ = 0;
  std::string state_, tip_;
  std::shared_ptr<int> alive_ = std::make_shared<int>(0);
};

/** "Start with Windows": a value under HKEY_CURRENT_USER, which Task Manager and Windows Settings list. */
class StartEntry {
 public:
  /** `base`: the key with `Run` and `Explorer\StartupApproved\Run` in it; the self-test has its own. */
  explicit StartEntry(std::wstring base = L"Software\\Microsoft\\Windows\\CurrentVersion");
  /** enabled | notRegistered | requiresApproval (switched off in Task Manager or Windows Settings) */
  std::string status() const;
  bool on() const { return status() == "enabled"; }
  /** "" or why not. */
  std::string set(bool on) const;
  /** A copy that was moved takes its entry along. */
  void follow() const;

 private:
  std::wstring run_, approved_;
};

}  // namespace rigwin
