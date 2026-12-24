#include "desk_win.h"

#include <shellapi.h>
#include <windowsx.h>

#include <algorithm>

#include "com.h"
#include "files.h"

namespace rigwin {

using rigplug::J;

namespace {

constexpr wchar_t kClass[] = L"WorshipRigDesk";
constexpr wchar_t kValue[] = L"Worship Rig";
constexpr UINT kIcon = WM_APP + 1;
constexpr UINT_PTR kAgain = 1;
constexpr int kTries = 15;

NOTIFYICONDATAW iconData(HWND h) {
  NOTIFYICONDATAW d{};
  d.cbSize = sizeof d;
  d.hWnd = h;
  d.uID = 1;
  return d;
}

std::string because(DWORD code) {
  wchar_t *t = nullptr;
  FormatMessageW(FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS, nullptr, code, 0,
                 reinterpret_cast<LPWSTR>(&t), 0, nullptr);
  std::wstring s = t ? t : L"";
  LocalFree(t);
  while (!s.empty() && (s.back() == L'\n' || s.back() == L'\r' || s.back() == L' ')) s.pop_back();
  return narrow(s) + " (" + std::to_string(code) + ")";
}

}  // namespace

Desk::Desk(HINSTANCE instance, HICON icon, DeskHooks hooks) : h_(std::move(hooks)), icon_(icon) {
  taskbarCreated_ = RegisterWindowMessageW(L"TaskbarCreated");
  WNDCLASSEXW c{};
  c.cbSize = sizeof c;
  c.lpfnWndProc = proc;
  c.hInstance = instance;
  c.lpszClassName = kClass;
  RegisterClassExW(&c);
  // a real top-level window that is never shown: a message-only one isn't told when the taskbar starts again
  hwnd_ = CreateWindowExW(WS_EX_TOOLWINDOW, kClass, L"Worship Rig", WS_POPUP, 0, 0, 0, 0, nullptr, nullptr, instance, this);
  if (!hwnd_) say("desk: no window: " + because(GetLastError()));
}

Desk::~Desk() {
  h_ = {};
  releaseShortcuts();
  removeIcon();
  if (hwnd_) {
    SetWindowLongPtrW(hwnd_, GWLP_USERDATA, 0);
    DestroyWindow(hwnd_);
  }
}

LRESULT CALLBACK Desk::proc(HWND h, UINT m, WPARAM w, LPARAM l) {
  if (m == WM_NCCREATE) {
    SetWindowLongPtrW(h, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(reinterpret_cast<CREATESTRUCTW *>(l)->lpCreateParams));
  }
  auto *self = reinterpret_cast<Desk *>(GetWindowLongPtrW(h, GWLP_USERDATA));
  if (!self || m == WM_NCCREATE) return DefWindowProcW(h, m, w, l);
  self->hwnd_ = h;
  return self->message(m, w, l);
}

LRESULT Desk::message(UINT m, WPARAM w, LPARAM l) {
  if (m == WM_HOTKEY) {
    const auto it = std::find_if(held_.begin(), held_.end(), [w](const Held &h) { return static_cast<WPARAM>(h.id) == w; });
    if (it != held_.end() && h_.pressed) h_.pressed(std::string(it->accelerator));
    return 0;
  }
  if (m == kIcon) {
    switch (LOWORD(l)) {
      case NIN_SELECT:
      case NIN_KEYSELECT:
        if (h_.open) h_.open();
        break;
      case WM_CONTEXTMENU:
        popup(GET_X_LPARAM(w), GET_Y_LPARAM(w));
        break;
      default:
        break;
    }
    return 0;
  }
  if (m == WM_TIMER && w == kAgain) {
    addIcon();
    return 0;
  }
  if (taskbarCreated_ && m == taskbarCreated_) {  // Explorer started (again): its icons are gone
    if (on_) {
      shown_ = false;
      tries_ = 0;
      addIcon();
    }
    return 0;
  }
  return DefWindowProcW(hwnd_, m, w, l);
}

// ---- shortcuts -----------------------------------------------------------------------------------------------------

void Desk::releaseShortcuts() {
  for (const Held &h : held_) UnregisterHotKey(hwnd_, h.id);
  held_.clear();
}

J Desk::applyShortcuts(const J &body) {
  releaseShortcuts();  // a list that can't be read lets go of the old one too: the page counts all of it as gone
  const auto list = shortcutList(body);
  if (!list) return J::obj({{"error", "expected a list of accelerators"}, {"held", 0}});
  J states = J::arr();
  J codes = J::arr();
  std::vector<Shortcut> seen;
  const HKL layout = GetKeyboardLayout(0);
  for (const std::string &a : *list) {
    const char *state = "invalid";
    DWORD code = 0;
    const auto s = readShortcut(a);
    if (s && std::none_of(seen.begin(), seen.end(), [&](const Shortcut &x) { return x == *s; })) {
      seen.push_back(*s);
      const UINT vk = s->vk ? s->vk : MapVirtualKeyExW(s->scan, MAPVK_VSC_TO_VK_EX, layout);
      if (nextId_ > 0xBFF0) nextId_ = 1;
      const int id = nextId_++;
      if (vk && hwnd_ && RegisterHotKey(hwnd_, id, s->mods | MOD_NOREPEAT, vk)) {
        held_.push_back({id, a});
        state = "ok";
      } else {
        code = GetLastError();
        if (code == ERROR_HOTKEY_ALREADY_REGISTERED) state = "taken";
        else say("shortcut " + a + ": " + because(code));
      }
    }
    states.push(state);
    codes.push(static_cast<double>(code));
  }
  return J::obj({{"states", states}, {"codes", codes}, {"held", static_cast<double>(held_.size())}});
}

// ---- the icon ------------------------------------------------------------------------------------------------------

void Desk::setTray(bool on) {
  if (on == on_) return;
  on_ = on;
  tries_ = 0;
  if (on) addIcon();
  else removeIcon();
}

void Desk::addIcon() {
  KillTimer(hwnd_, kAgain);
  if (!on_ || shown_ || !hwnd_) return;
  NOTIFYICONDATAW d = iconData(hwnd_);
  d.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_SHOWTIP;
  d.uCallbackMessage = kIcon;
  d.hIcon = icon_;
  tip_ = trayTip(state_);
  wcsncpy_s(d.szTip, wide(tip_).c_str(), _TRUNCATE);
  // a busy Explorer may say no although it took the icon: changing it tells
  shown_ = Shell_NotifyIconW(NIM_ADD, &d) || Shell_NotifyIconW(NIM_MODIFY, &d);
  if (shown_) {
    d.uVersion = NOTIFYICON_VERSION_4;
    Shell_NotifyIconW(NIM_SETVERSION, &d);
  } else if (++tries_ < kTries) {
    SetTimer(hwnd_, kAgain, 2000, nullptr);
  } else {
    say("Windows took no icon by the clock");
  }
  if (tries_ && (shown_ || tries_ >= kTries) && h_.changed) h_.changed();
}

void Desk::removeIcon() {
  KillTimer(hwnd_, kAgain);
  if (!shown_) return;
  shown_ = false;
  NOTIFYICONDATAW d = iconData(hwnd_);
  Shell_NotifyIconW(NIM_DELETE, &d);
}

void Desk::state(const std::string &json) {
  state_ = json;
  if (shown_) tip();
}

void Desk::tip() {
  std::string t = trayTip(state_);
  if (t == tip_) return;
  tip_ = std::move(t);
  NOTIFYICONDATAW d = iconData(hwnd_);
  d.uFlags = NIF_TIP | NIF_SHOWTIP;
  wcsncpy_s(d.szTip, wide(tip_).c_str(), _TRUNCATE);
  Shell_NotifyIconW(NIM_MODIFY, &d);
}

void Desk::popup(int x, int y) {
  const std::vector<TrayItem> items = trayMenu(state_);
  const HMENU menu = CreatePopupMenu();
  if (!menu) return;
  UINT id = 0;
  for (const TrayItem &i : items) {
    ++id;
    if (i.kind == TrayItem::line) {
      AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
      continue;
    }
    std::wstring t;
    for (const wchar_t c : wide(i.text)) t += c == L'&' ? std::wstring(L"&&") : std::wstring(1, c);
    AppendMenuW(menu, MF_STRING | (i.enabled ? 0u : MF_GRAYED) | (i.checked ? MF_CHECKED : 0u), id, t.c_str());
    if (i.kind == TrayItem::open) SetMenuDefaultItem(menu, id, FALSE);
  }
  SetForegroundWindow(hwnd_);  // without it the menu stays open when the person clicks elsewhere
  const UINT flags = TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON |
                     (GetSystemMetrics(SM_MENUDROPALIGNMENT) ? TPM_RIGHTALIGN : TPM_LEFTALIGN);
  const std::weak_ptr<int> here = alive_;  // Windows may sign out while the menu is open
  const auto hit = static_cast<UINT>(TrackPopupMenuEx(menu, flags, x, y, hwnd_, nullptr));
  DestroyMenu(menu);
  if (here.expired()) return;
  PostMessageW(hwnd_, WM_NULL, 0, 0);
  if (!hit || hit > items.size()) return;
  const TrayItem &i = items[hit - 1];
  if (i.kind == TrayItem::command && h_.command) h_.command(i.json);
  else if (i.kind == TrayItem::open && h_.open) h_.open();
  else if (i.kind == TrayItem::quit && h_.quit) h_.quit();
}

// ---- starting with Windows -----------------------------------------------------------------------------------------

namespace {

std::wstring textValue(const std::wstring &key, const wchar_t *name) {
  wchar_t b[2048];
  DWORD n = sizeof b;
  return RegGetValueW(HKEY_CURRENT_USER, key.c_str(), name, RRF_RT_REG_SZ, nullptr, b, &n) == ERROR_SUCCESS ? b : L"";
}

std::wstring thisProgram() {
  wchar_t b[2048];
  const DWORD n = GetModuleFileNameW(nullptr, b, static_cast<DWORD>(std::size(b)));
  return n < std::size(b) ? std::wstring(b, n) : std::wstring();
}

}  // namespace

StartEntry::StartEntry(std::wstring base) : run_(base + L"\\Run"), approved_(base + L"\\Explorer\\StartupApproved\\Run") {}

std::string StartEntry::status() const {
  if (startProgram(textValue(run_, kValue)).empty()) return "notRegistered";
  BYTE mark[64];
  DWORD n = sizeof mark;
  const bool marked = RegGetValueW(HKEY_CURRENT_USER, approved_.c_str(), kValue, RRF_RT_REG_BINARY, nullptr, mark, &n) == ERROR_SUCCESS;
  return marked && startSwitchedOff(mark, n) ? "requiresApproval" : "enabled";
}

std::string StartEntry::set(bool on) const {
  LSTATUS s = ERROR_SUCCESS;
  if (on) {
    const std::wstring exe = thisProgram();
    if (exe.empty()) return "the program's folder has too long a name";
    const std::wstring c = startCommand(exe);
    s = RegSetKeyValueW(HKEY_CURRENT_USER, run_.c_str(), kValue, REG_SZ, c.c_str(), static_cast<DWORD>((c.size() + 1) * sizeof(wchar_t)));
  } else {
    s = RegDeleteKeyValueW(HKEY_CURRENT_USER, run_.c_str(), kValue);
    if (s == ERROR_FILE_NOT_FOUND) s = ERROR_SUCCESS;
  }
  return s == ERROR_SUCCESS ? "" : because(static_cast<DWORD>(s));
}

void StartEntry::follow() const {
  const std::wstring was = startProgram(textValue(run_, kValue));
  std::error_code ec;
  if (!was.empty() && !fs::exists(fs::path(was), ec) && !ec) (void)set(true);
}

}  // namespace rigwin
