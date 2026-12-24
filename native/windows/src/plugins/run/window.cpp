#include "window.h"

#include <dwmapi.h>

#include <algorithm>

#include "host.h"

namespace rigwin {

static constexpr wchar_t kClass[] = L"WorshipRigPlugin";
static constexpr UINT_PTR kSave = 1;

PluginWindow::PluginWindow(PluginHost &h, std::shared_ptr<Runner> r)
    : host_(h), runner_(std::move(r)), id_(runner_->id()), spec_(*runner_->manifest().window), inbox_(h.limits) {}
PluginWindow::~PluginWindow() {
  *alive_ = false;
  close("");
}

std::string PluginWindow::open() {
  static bool once = false;
  if (!std::exchange(once, true)) {
    WNDCLASSEXW c{};
    c.cbSize = sizeof c;
    c.lpfnWndProc = proc;
    c.hInstance = host_.app().instance;
    c.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    c.hIcon = reinterpret_cast<HICON>(GetClassLongPtrW(host_.app().window, GCLP_HICON));
    c.hIconSm = reinterpret_cast<HICON>(GetClassLongPtrW(host_.app().window, GCLP_HICONSM));
    c.lpszClassName = kClass;
    RegisterClassExW(&c);
  }
  const bool unseen = host_.unseen();
  const std::wstring title = wide(rigplug::windowTitle(runner_->manifest().name));
  hwnd_ = CreateWindowExW(unseen ? WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE : 0, kClass, title.c_str(), WS_OVERLAPPEDWINDOW, 0, 0, 400, 300, nullptr,
                          nullptr, host_.app().instance, this);
  if (!hwnd_) return "Windows made no window";
  const BOOL dark = TRUE;
  DwmSetWindowAttribute(hwnd_, 20 /* DWMWA_USE_IMMERSIVE_DARK_MODE */, &dark, sizeof dark);
  place();

  const auto files = std::make_shared<PluginFiles>(host_, runner_->plugin(), host_.limits, true);
  files->limited = [r = std::weak_ptr<Runner>(runner_)] { if (const auto x = r.lock()) x->schemeLimited(); };
  const std::string config = "var __rigWindowChannelConfig = " +
                             J::obj({{"rate", host_.limits.windowSend.rate}, {"burst", host_.limits.windowSend.burst},
                                     {"maxBytes", static_cast<size_t>(host_.limits.maxMessageBytes) - rigplug::WindowInbox::wrap()}}).dump() + ";\n";
  PluginPage::Setup s;
  s.id = id_;
  s.parent = hwnd_;
  s.window = true;
  s.path = "/" + spec_.entry;  // a valid path has nothing that needs escaping but spaces
  for (size_t at = 0; (at = s.path.find(' ', at)) != std::string::npos;) s.path.replace(at, 1, "%20");
  s.channel = host_.script("window-channel.js", config);
  s.page = host_.script("window-page.js", config);
  s.serve = [files](const std::string &path, std::function<void(PluginPage::File)> done) { files->serve(path, std::move(done)); };
  page_ = std::make_shared<PluginPage>(host_.browser(), std::move(s));
  const auto stop = [this](const std::string &why) {
    host_.log("plugin " + id_ + ": window closed: " + why);
    close("failed");
  };
  page_->on_.up = [this, stop](const J &f) {
    const auto open = rigplug::openFeatures(f, true);
    if (open.empty()) {
      checked_ = true;
      return;
    }
    std::string names;
    for (const auto &n : open) names += (names.empty() ? "" : ", ") + n;
    stop("sandbox: " + names + " available in its page");
  };
  page_->on_.frame = [this](const J &f) { frame(f); };
  page_->on_.failed = stop;
  page_->on_.ended = [this] { close("crash"); };
  page_->on_.refused = [this](const std::string &what) { host_.log("plugin " + id_ + ": window: refused " + what.substr(0, 200)); };
  page_->on_.key = [this](UINT vk, bool down, bool repeat) { return key(vk, down, repeat); };
  page_->on_.loaded = [this, stop] {
    if (!checked_) return stop("sandbox: no check before its page loaded");
    loaded_ = true;
    if (GetForegroundWindow() == hwnd_) page_->focus();
    runner_->deliver(runner_->running() ? runner_->session()->event("window", "window.opened", J::obj()) : J());
  };
  page_->open();
  RECT r{};
  GetClientRect(hwnd_, &r);
  page_->resize(r);
  host_.services().later(static_cast<int>(host_.limits.windowLoadTimeout * 1000), [this, a = alive_, stop] {
    if (*a && !closed_ && !loaded_) stop("its page did not load in time");
  });
  front();
  return "";
}

/** In front and with the keyboard, because the person asked; a click on Worship Rig puts that back in front. */
void PluginWindow::front() {
  if (!hwnd_) return;
  if (host_.unseen()) {
    ShowWindow(hwnd_, SW_SHOWNOACTIVATE);
    return;
  }
  ShowWindow(hwnd_, IsIconic(hwnd_) ? SW_RESTORE : SW_SHOW);
  SetForegroundWindow(hwnd_);
  if (page_) page_->focus();
}

static BOOL CALLBACK addScreen(HMONITOR m, HDC, LPRECT, LPARAM p) {
  MONITORINFO i{};
  i.cbSize = sizeof i;
  if (GetMonitorInfoW(m, &i)) {
    reinterpret_cast<std::vector<rigplug::Box> *>(p)->push_back({static_cast<double>(i.rcWork.left), static_cast<double>(i.rcWork.top),
                                                                static_cast<double>(i.rcWork.right - i.rcWork.left), static_cast<double>(i.rcWork.bottom - i.rcWork.top)});
  }
  return TRUE;
}

void PluginWindow::place() {
  if (host_.unseen()) {
    SetWindowPos(hwnd_, nullptr, -4000, 1000, 640, 480, SWP_NOZORDER | SWP_NOACTIVATE);
    return;
  }
  // the first screen is the one Worship Rig is on
  std::vector<rigplug::Box> screens;
  addScreen(MonitorFromWindow(host_.app().window, MONITOR_DEFAULTTOPRIMARY), nullptr, nullptr, reinterpret_cast<LPARAM>(&screens));
  EnumDisplayMonitors(nullptr, nullptr, addScreen, reinterpret_cast<LPARAM>(&screens));
  const UINT dpi = std::max(96u, GetDpiForWindow(host_.app().window));
  const auto outer = [&](double w, double h) {
    RECT r{0, 0, MulDiv(static_cast<int>(w), static_cast<int>(dpi), 96), MulDiv(static_cast<int>(h), static_cast<int>(dpi), 96)};
    AdjustWindowRectExForDpi(&r, WS_OVERLAPPEDWINDOW, FALSE, 0, dpi);
    return rigplug::Box{0, 0, static_cast<double>(r.right - r.left), static_cast<double>(r.bottom - r.top)};
  };
  std::optional<rigplug::Box> saved;
  if (const auto f = host_.plugins().windowFrame(id_); f && f->size() == 4) saved = rigplug::Box{(*f)[0], (*f)[1], (*f)[2], (*f)[3]};
  const auto b = rigplug::windowPlace(saved, outer(spec_.width, spec_.height), outer(spec_.minWidth, spec_.minHeight), screens);
  SetWindowPos(hwnd_, nullptr, static_cast<int>(b.x), static_cast<int>(b.y), static_cast<int>(b.w), static_cast<int>(b.h), SWP_NOZORDER | SWP_NOACTIVATE);
}

void PluginWindow::save() {
  KillTimer(hwnd_, kSave);
  saving_ = false;
  RECT r{};
  if (host_.unseen() || !IsWindowVisible(hwnd_) || IsIconic(hwnd_) || IsZoomed(hwnd_) || !GetWindowRect(hwnd_, &r)) return;
  host_.plugins().setWindowFrame(id_, {static_cast<double>(r.left), static_cast<double>(r.top), static_cast<double>(r.right - r.left), static_cast<double>(r.bottom - r.top)});
}

LRESULT CALLBACK PluginWindow::proc(HWND h, UINT m, WPARAM w, LPARAM l) {
  if (m == WM_NCCREATE) SetWindowLongPtrW(h, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(reinterpret_cast<CREATESTRUCTW *>(l)->lpCreateParams));
  auto *self = reinterpret_cast<PluginWindow *>(GetWindowLongPtrW(h, GWLP_USERDATA));
  return self && self->hwnd_ == h ? self->message(m, w, l) : DefWindowProcW(h, m, w, l);
}

LRESULT PluginWindow::message(UINT m, WPARAM w, LPARAM l) {
  switch (m) {
    case WM_SIZE: {
      RECT r{};
      GetClientRect(hwnd_, &r);
      if (page_ && w != SIZE_MINIMIZED) page_->resize(r);
      if (page_) page_->visible(w != SIZE_MINIMIZED);
      break;
    }
    case WM_MOVE:
      if (page_) page_->moved();
      break;
    case WM_EXITSIZEMOVE:
      save();
      break;
    case WM_SETFOCUS:
      if (page_) page_->focus();
      return 0;
    case WM_KEYDOWN:
      if (key(static_cast<UINT>(w), true, (l & (1 << 30)) != 0)) return 0;  // before the page has the keyboard
      break;
    case WM_GETMINMAXINFO: {
      const UINT dpi = std::max(96u, GetDpiForWindow(hwnd_));
      RECT r{0, 0, MulDiv(static_cast<int>(spec_.minWidth), static_cast<int>(dpi), 96), MulDiv(static_cast<int>(spec_.minHeight), static_cast<int>(dpi), 96)};
      AdjustWindowRectExForDpi(&r, WS_OVERLAPPEDWINDOW, FALSE, 0, dpi);
      reinterpret_cast<MINMAXINFO *>(l)->ptMinTrackSize = {r.right - r.left, r.bottom - r.top};
      return 0;
    }
    case WM_DPICHANGED: {
      const RECT *r = reinterpret_cast<const RECT *>(l);
      SetWindowPos(hwnd_, nullptr, r->left, r->top, r->right - r->left, r->bottom - r->top, SWP_NOZORDER | SWP_NOACTIVATE);
      return 0;
    }
    case WM_ERASEBKGND: {
      RECT r{};
      GetClientRect(hwnd_, &r);
      const HBRUSH b = CreateSolidBrush(RGB(17, 17, 17));
      FillRect(reinterpret_cast<HDC>(w), &r, b);
      DeleteObject(b);
      return 1;
    }
    case WM_CLOSE:
      host_.services().post([this, a = alive_] { if (*a) close("user"); });
      return 0;
    default:
      break;
  }
  return DefWindowProcW(hwnd_, m, w, l);
}

/** Before the page has it: Esc is PANIC, whatever the page is doing with its keys. */
bool PluginWindow::key(UINT vk, bool down, bool repeat) {
  const auto held = [](int k) { return (GetKeyState(k) & 0x8000) != 0; };
  const bool ctrl = held(VK_CONTROL), alt = held(VK_MENU), shift = held(VK_SHIFT);
  const auto menu = [this, down, repeat](const char *id) {
    if (down && !repeat) {
      ++host_.stats[id];
      host_.services().post([h = &host_, id] { h->app().menu(id); });
    }
    return true;
  };
  if (vk == VK_ESCAPE && !ctrl && !alt) return menu("panic");
  if (vk == VK_OEM_PERIOD && ctrl && !alt && !shift) return menu("panic");  // Rig's own Ctrl+.
  if (down && !repeat && (vk == VK_RIGHT || vk == VK_LEFT)) {  // the page says whether it was with Ctrl, and not for a text field
    arrow_ = vk == VK_RIGHT ? 1 : -1;
    arrowAt_ = GetTickCount64();
  }
  return false;
}

/** This window has the keyboard and Windows had a key or a click just now. */
bool PluginWindow::hadInput() {
  if (host_.unseen()) return false;
  LASTINPUTINFO i{sizeof i, 0};
  const HWND front = GetForegroundWindow();
  const bool known = GetLastInputInfo(&i) != FALSE;
  const long long ago = static_cast<long long>(GetTickCount()) - i.dwTime;
  why_ = std::string(front == hwnd_ ? "in front" : "NOT IN FRONT") + ", Windows' last input " + (known ? std::to_string(ago) + " ms ago" : "unknown");
  return front == hwnd_ && known && ago < 2000;
}

void PluginWindow::frame(const J &f) {
  const std::string &k = f["k"].str();
  if (k == "msg") {
    if (!checked_ || !f["s"].isStr()) return;
    const std::string text = f["s"].str();
    if (!inbox_.take(text, host_.now())) return;
    const auto taken = [this, a = alive_, n = text.size()] { if (*a) inbox_.taken(n); };
    const std::string ev = rigplug::WindowInbox::event(text);
    if (ev.empty()) return taken();
    runner_->deliverText(ev, taken);
  } else if (k == "input") {
    ++host_.stats["window.input"];
    if (hadInput() && runner_->running()) runner_->session()->windowInput(host_.now());
  } else if (k == "song") {
    const int by = static_cast<int>(f["by"].whole());
    ++host_.stats["window.song"];
    if (by == 0 || by != arrow_ || GetTickCount64() - arrowAt_ > 1000) return;
    arrow_ = 0;
    ++host_.stats[by > 0 ? "next" : "prev"];
    host_.app().menu(by > 0 ? "nextSong" : "prevSong");
  }
}

std::string PluginWindow::send(const J &data) {
  if (closed_ || !loaded_) return "failed";
  const std::string s = data.dump();
  if (!outbox_.add(s.size())) return "busy";
  page_->say("__rigWindowIn", {s}, [this, a = alive_, n = s.size()] { if (*a) outbox_.taken(n); });
  return "";
}

void PluginWindow::close(const std::string &reason) {
  if (std::exchange(closed_, true)) return;
  if (hwnd_) save();
  if (page_) page_->close();
  if (const HWND h = std::exchange(hwnd_, nullptr)) DestroyWindow(h);
  if (*alive_) host_.windowGone(this, reason);
}

}  // namespace rigwin
