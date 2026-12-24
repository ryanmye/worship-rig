#include "app.h"

#include <commctrl.h>
#include <dwmapi.h>
#include <knownfolders.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shobjidl.h>
#include <wtsapi32.h>

#include <yyjson.h>

#include <algorithm>
#include <cmath>
#include <rig/rig_bus.h>
#include <rig/rig_hostkit.h>

#include "host.h"
#include "net_look.h"
#include "page_scripts.h"
#include "resource.h"
#include "selftest.h"

namespace rigwin {

static constexpr wchar_t kClass[] = L"WorshipRigWindow";
static constexpr UINT kDrain = WM_APP + 1;
static constexpr UINT kForward = WM_APP + 2;  // a second start: come to the front
static constexpr UINT_PTR kAwakeTimer = 1;
static constexpr UINT_PTR kSlowScanTimer = 2;
static constexpr const char *kWebView2Page = "https://developer.microsoft.com/microsoft-edge/webview2/consumer/";
/** What a page leaves in the engine when it goes: held notes, the pedal, a recording. The drone plays on. */
static constexpr std::string_view kReleasePage = R"([{"v":1,"op":"play","e":"panic"},{"v":1,"op":"rec","action":"stop"}])";

std::wstring wide(std::string_view s) {
  if (s.empty()) return {};
  const int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
  std::wstring w(static_cast<size_t>(n), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), w.data(), n);
  return w;
}

std::string narrow(const wchar_t *w, int len) {
  if (!w || len == 0) return {};
  const int n = WideCharToMultiByte(CP_UTF8, 0, w, len, nullptr, 0, nullptr, nullptr);
  std::string s(static_cast<size_t>(std::max(n, 0)), '\0');
  WideCharToMultiByte(CP_UTF8, 0, w, len, s.data(), n, nullptr, nullptr);
  if (len < 0 && !s.empty()) s.pop_back();
  return s;
}

std::string appVersion() { return RIG_WIN_VERSION; }

App::App(Launch l) : launch_(std::move(l)) {}
App::~App() = default;

static std::string regText(HKEY root, const wchar_t *key, const wchar_t *name) {
  wchar_t b[256];
  DWORD n = sizeof b;
  return RegGetValueW(root, key, name, RRF_RT_REG_SZ, nullptr, b, &n) == ERROR_SUCCESS ? narrow(b) : "";
}
static DWORD regNumber(HKEY root, const wchar_t *key, const wchar_t *name, DWORD otherwise) {
  DWORD v = 0;
  DWORD n = sizeof v;
  return RegGetValueW(root, key, name, RRF_RT_REG_DWORD, nullptr, &v, &n) == ERROR_SUCCESS ? v : otherwise;
}

std::string windowsVersion() {
  static const wchar_t key[] = L"SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion";
  const std::string build = regText(HKEY_LOCAL_MACHINE, key, L"CurrentBuildNumber");
  const int b = std::atoi(build.c_str());
  std::string name = regText(HKEY_LOCAL_MACHINE, key, L"ProductName");
  // the registry of every Windows 11 still says 10
  if (b >= 22000 && name.rfind("Windows 10", 0) == 0) name.replace(0, 10, "Windows 11");
  return name + " " + regText(HKEY_LOCAL_MACHINE, key, L"DisplayVersion") + " (" + build + "." +
         std::to_string(regNumber(HKEY_LOCAL_MACHINE, key, L"UBR", 0)) + ")";
}

static fs::path known(REFKNOWNFOLDERID id) {
  CoText p;
  return SUCCEEDED(SHGetKnownFolderPath(id, KF_FLAG_CREATE, nullptr, p.out())) ? fs::path(p.get()) : fs::path();
}

// ---- worker --------------------------------------------------------------------------------------------------------

Worker::Worker() : t_([this] {
  (void)CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  std::unique_lock<std::mutex> l(m_);
  for (;;) {
    cv_.wait(l, [this] { return stop_ || !q_.empty(); });
    if (q_.empty()) break;  // what was asked for before the end is still done: a backup
    auto f = std::move(q_.front());
    q_.pop_front();
    l.unlock();
    f();
    f = nullptr;
    l.lock();
  }
  CoUninitialize();
}) {}
Worker::~Worker() {
  {
    const std::lock_guard<std::mutex> l(m_);
    stop_ = true;
  }
  cv_.notify_all();
  t_.join();
}
void Worker::run(std::function<void()> f) {
  {
    const std::lock_guard<std::mutex> l(m_);
    q_.push_back(std::move(f));
  }
  cv_.notify_one();
}

// ---- the window ----------------------------------------------------------------------------------------------------

void App::post(std::function<void()> f) {
  bool first;
  {
    const std::lock_guard<std::mutex> l(qm_);
    first = todo_.empty();
    todo_.push_back(std::move(f));
  }
  if (first && hwnd_) PostMessageW(hwnd_, kDrain, 0, 0);
}

void App::drain() {
  for (;;) {
    std::function<void()> f;
    {
      const std::lock_guard<std::mutex> l(qm_);
      if (todo_.empty()) return;
      f = std::move(todo_.front());
      todo_.pop_front();
      // a dialog inside f pumps messages: what waits behind it must not wait for the dialog
      if (!todo_.empty()) PostMessageW(hwnd_, kDrain, 0, 0);
    }
    f();
  }
}

LRESULT CALLBACK App::proc(HWND h, UINT m, WPARAM w, LPARAM l) {
  if (m == WM_NCCREATE) {
    auto *self = static_cast<App *>(reinterpret_cast<CREATESTRUCTW *>(l)->lpCreateParams);
    SetWindowLongPtrW(h, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(self));
    self->hwnd_ = h;
  }
  auto *self = reinterpret_cast<App *>(GetWindowLongPtrW(h, GWLP_USERDATA));
  return self ? self->message(m, w, l) : DefWindowProcW(h, m, w, l);
}

LRESULT App::message(UINT m, WPARAM w, LPARAM l) {
  switch (m) {
    case kDrain:
      drain();
      return 0;
    case kForward:
      ++activations_;
      showMain();
      return 1;
    case WM_TIMER:
      if (laterTimer(w)) return 0;
      if (w >= WebView::kAskTimer) web_.askTimer(w);
      else if (w == kAwakeTimer) awake();
      else if (w == kSlowScanTimer && !started_) {
        log("My Samples takes long; the page starts without it");
        startPage();
      }
      return 0;
    case WM_SIZE: {
      RECT r{};
      GetClientRect(hwnd_, &r);
      if (w != SIZE_MINIMIZED) web_.resize(r);
      const bool min = w == SIZE_MINIMIZED;
      if (min != minimized_) {
        minimized_ = min;
        tellVisible();
      }
      return 0;
    }
    case WM_MOVE:
      web_.moved();
      return 0;
    case WM_EXITSIZEMOVE:
      rememberPlace();
      return 0;
    case WM_SETFOCUS:
      web_.focus();
      return 0;
    case WM_GETMINMAXINFO: {
      const UINT dpi = GetDpiForWindow(hwnd_);
      auto *i = reinterpret_cast<MINMAXINFO *>(l);
      i->ptMinTrackSize = {MulDiv(820, static_cast<int>(dpi ? dpi : 96), 96), MulDiv(560, static_cast<int>(dpi ? dpi : 96), 96)};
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
    case WM_WTSSESSION_CHANGE:
      if (remote_ && (w == WTS_SESSION_LOCK || w == WTS_SESSION_UNLOCK)) remote_->screenLocked(w == WTS_SESSION_LOCK);
      return 0;
    case WM_CLOSE:
      if (tray_) hideMain();
      else post([this] { closing(); });
      return 0;
    case WM_POWERBROADCAST:
      if (plugins_ && (w == PBT_APMSUSPEND || w == PBT_APMRESUMEAUTOMATIC)) plugins_->asleep(w == PBT_APMSUSPEND);
      return TRUE;
    case WM_QUERYENDSESSION:
      return TRUE;
    case WM_ENDSESSION:  // Windows signs out or shuts down: what plays or records is closed properly, now
      if (w) {
        closeWait_ = 2000;  // Windows gives a program five seconds
        quitNow();
      }
      return 0;
    case WM_DESTROY:
      PostQuitMessage(exit_);
      return 0;
    default:
      return DefWindowProcW(hwnd_, m, w, l);
  }
}

static std::wstring mutexName(const fs::path &data) {  // one app per library
  uint64_t h = 1469598103934665603ull;
  for (const char c : U(data)) h = (h ^ static_cast<unsigned char>(c)) * 1099511628211ull;
  return L"Local\\WorshipRig-" + std::to_wstring(h);
}

bool App::claim() {
  const std::wstring name = mutexName(paths_.data);
  mutex_ = CreateMutexW(nullptr, TRUE, name.c_str());
  if (mutex_ && GetLastError() != ERROR_ALREADY_EXISTS) {
    running_ = CreateMutexW(nullptr, FALSE, L"WorshipRigRunning");  // setup.iss waits for it; held until the end
    return true;
  }
  // the window may still be on its way up
  for (int i = 0; i < 50; ++i) {
    struct Look { std::wstring name; HWND hwnd; } look{name, nullptr};
    EnumWindows([](HWND h, LPARAM p) -> BOOL {
      auto *k = reinterpret_cast<Look *>(p);
      wchar_t cls[64];
      if (GetClassNameW(h, cls, 64) && !wcscmp(cls, kClass) && GetPropW(h, k->name.c_str())) k->hwnd = h;
      return k->hwnd == nullptr;
    }, reinterpret_cast<LPARAM>(&look));
    if (look.hwnd) {
      DWORD pid = 0;
      GetWindowThreadProcessId(look.hwnd, &pid);
      AllowSetForegroundWindow(pid);
      DWORD_PTR ok = 0;
      SendMessageTimeoutW(look.hwnd, kForward, 0, 0, SMTO_ABORTIFHUNG, 3000, &ok);
      break;
    }
    Sleep(100);
  }
  return false;
}

bool App::makeWindow(int show) {
  WNDCLASSEXW c{};
  c.cbSize = sizeof c;
  c.lpfnWndProc = proc;
  c.hInstance = instance_;
  c.hCursor = LoadCursorW(nullptr, IDC_ARROW);
  c.hIcon = static_cast<HICON>(LoadImageW(instance_, MAKEINTRESOURCEW(IDI_APP), IMAGE_ICON, GetSystemMetrics(SM_CXICON),
                                          GetSystemMetrics(SM_CYICON), 0));
  c.hIconSm = static_cast<HICON>(LoadImageW(instance_, MAKEINTRESOURCEW(IDI_APP), IMAGE_ICON,
                                            GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), 0));
  c.lpszClassName = kClass;
  RegisterClassExW(&c);
  HWND h = CreateWindowExW(launch_.selfTest ? WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE : 0, kClass, L"Worship Rig",
                           WS_OVERLAPPEDWINDOW, CW_USEDEFAULT, CW_USEDEFAULT, 1280, 800, nullptr, nullptr, instance_, this);
  if (!h) return false;
  SetPropW(h, mutexName(paths_.data).c_str(), reinterpret_cast<HANDLE>(1));
  titleBar();
  place(show);
  return true;
}

void App::place(int show) {
  if (launch_.selfTest) {  // off every screen, the size of a small laptop's
    SetWindowPos(hwnd_, nullptr, -4000, 0, 1366, 860, SWP_NOZORDER | SWP_NOACTIVATE);
    ShowWindow(hwnd_, SW_SHOWNOACTIVATE);
    return;
  }
  const bool saved = rect_.right > rect_.left && MonitorFromRect(&rect_, MONITOR_DEFAULTTONULL) != nullptr;
  if (!saved) {
    MONITORINFO mi{};
    mi.cbSize = sizeof mi;
    GetMonitorInfoW(MonitorFromWindow(hwnd_, MONITOR_DEFAULTTOPRIMARY), &mi);
    const int dpi = static_cast<int>(GetDpiForWindow(hwnd_));
    const RECT a = mi.rcWork;
    const int wd = std::min<int>(MulDiv(1320, dpi, 96), a.right - a.left);
    const int ht = std::min<int>(MulDiv(860, dpi, 96), a.bottom - a.top);
    rect_ = {a.left + (a.right - a.left - wd) / 2, a.top + (a.bottom - a.top - ht) / 2, 0, 0};
    rect_.right = rect_.left + wd;
    rect_.bottom = rect_.top + ht;
  }
  WINDOWPLACEMENT p{};
  p.length = sizeof p;
  p.rcNormalPosition = rect_;
  placed_ = show != SW_HIDE;
  p.showCmd = static_cast<UINT>(maximized_ && (show == SW_SHOWNORMAL || show == SW_SHOWDEFAULT) ? SW_SHOWMAXIMIZED : show);
  SetWindowPlacement(hwnd_, &p);
}

void App::rememberPlace() {
  WINDOWPLACEMENT p{};
  p.length = sizeof p;
  if (launch_.selfTest || !placed_ || !GetWindowPlacement(hwnd_, &p)) return;
  rect_ = p.rcNormalPosition;
  maximized_ = p.showCmd == SW_SHOWMAXIMIZED || (p.showCmd == SW_SHOWMINIMIZED && (p.flags & WPF_RESTORETOMAXIMIZED));
  saveSettings();
}

void App::saveSettings() {
  const auto n = [](LONG v) { return std::to_string(v); };
  const std::string s = obj({{"window", arr({n(rect_.left), n(rect_.top), n(rect_.right), n(rect_.bottom)})},
                             {"maximized", maximized_ ? "true" : "false"},
                             {"padFolder", pads_.empty() ? "null" : q(U(pads_))},
                             {"tray", tray_ ? "true" : "false"},
                             {"remote", remoteSettings_.json().dump()}});
  const std::string why = writeFile(paths_.data / "settings.json", s);
  if (!why.empty()) log("settings.json: " + why);
}

void App::titleBar() {
  const BOOL on = dark_;
  DwmSetWindowAttribute(hwnd_, 20 /* DWMWA_USE_IMMERSIVE_DARK_MODE */, &on, sizeof on);
}

int App::ask(const std::wstring &title, const std::wstring &text, const std::vector<std::wstring> &buttons, bool warning) {
  log("asked: " + narrow(title));
  if (launch_.selfTest) {
    asked_.push_back(narrow(title) + " | " + narrow(text));
    return answer_;
  }
  std::vector<TASKDIALOG_BUTTON> b;
  for (size_t i = 0; i < buttons.size(); ++i) b.push_back({static_cast<int>(100 + i), buttons[i].c_str()});
  TASKDIALOGCONFIG c{};
  c.cbSize = sizeof c;
  c.hwndParent = hidden_ ? nullptr : hwnd_;
  c.hInstance = instance_;
  c.dwFlags = TDF_ALLOW_DIALOG_CANCELLATION | TDF_POSITION_RELATIVE_TO_WINDOW | TDF_SIZE_TO_CONTENT;
  c.pszWindowTitle = L"Worship Rig";
  c.pszMainInstruction = title.c_str();
  c.pszContent = text.c_str();
  c.pszMainIcon = warning ? TD_WARNING_ICON : TD_INFORMATION_ICON;
  c.cButtons = static_cast<UINT>(b.size());
  c.pButtons = b.data();
  int hit = 0;
  if (FAILED(TaskDialogIndirect(&c, &hit, nullptr, nullptr))) {
    MessageBoxW(hwnd_, (title + L"\n\n" + text).c_str(), L"Worship Rig", MB_OK);
    return -1;
  }
  return hit >= 100 ? hit - 100 : -1;
}

// ---- start ---------------------------------------------------------------------------------------------------------

int App::run(HINSTANCE instance, int show) {
  instance_ = instance;
  wchar_t exe[2048];
  GetModuleFileNameW(nullptr, exe, 2048);
  paths_ = makePaths(fs::path(exe).parent_path(), known(FOLDERID_RoamingAppData), known(FOLDERID_LocalAppData),
                     known(FOLDERID_Music), launch_.root);
  log_.open(paths_.logs);
  if (!claim()) return 0;
  // the last run's note is read before this run may write one
  const fs::path note = paths_.logs / "crash.txt";
  if (const auto t = readFile(note, 64 * 1024)) {
    crashNote_ = *t;
    std::error_code ec;
    fs::rename(note, paths_.logs / "crash-seen.txt", ec);
    if (ec) fs::remove(note, ec);
  }
  catchCrashes(paths_.logs, launch_.selfTest);
  header();

  if (const auto s = readFile(paths_.data / "settings.json", 1u << 20)) {
    const Json j(*s);
    yyjson_val *r = jget(j.root(), "window");
    if (yyjson_is_arr(r) && yyjson_arr_size(r) == 4) {
      const auto n = [&](size_t i) { return static_cast<LONG>(yyjson_get_num(yyjson_arr_get(r, i))); };
      rect_ = {n(0), n(1), n(2), n(3)};
    }
    maximized_ = jbool(j.root(), "maximized");
    pads_ = P(jstr(j.root(), "padFolder"));
    tray_ = jbool(j.root(), "tray");
    if (const auto all = rigplug::J::parse(*s)) remoteSettings_ = RemoteSettings::from((*all)["remote"]);
  }

  // Windows slows the clocks of a program it can't see; an instrument keeps its time
  PROCESS_POWER_THROTTLING_STATE pt{};
  pt.Version = PROCESS_POWER_THROTTLING_CURRENT_VERSION;
  pt.ControlMask = PROCESS_POWER_THROTTLING_EXECUTION_SPEED | 0x4 /* IGNORE_TIMER_RESOLUTION */;
  if (!SetProcessInformation(GetCurrentProcess(), ProcessPowerThrottling, &pt, sizeof pt)) {
    pt.ControlMask = PROCESS_POWER_THROTTLING_EXECUTION_SPEED;  // Windows 10
    SetProcessInformation(GetCurrentProcess(), ProcessPowerThrottling, &pt, sizeof pt);
  }

  hidden_ = launch_.hidden && tray_;
  if (!makeWindow(hidden_ ? SW_HIDE : show)) return 1;
  std::error_code ec;
  if (!fs::is_regular_file(paths_.app / "index.html", ec) || !fs::is_regular_file(paths_.app / "samples" / "manifest.json", ec)) {
    ask(L"Worship Rig’s files aren’t here",
        L"If you opened it inside the zip: right-click the zip, choose Extract All, and start Worship Rig from the new "
        L"folder. The “app” folder must stay next to Worship Rig.exe.", {L"Close"}, true);
    return 1;
  }
  if (WebView::runtime().empty()) {
    log("no WebView2 runtime");
    if (ask(L"Worship Rig needs Microsoft’s WebView2",
            L"It’s a free part of Windows that shows the app’s screen, and it isn’t on this PC. Get it from Microsoft "
            L"(the “Evergreen Bootstrapper”), then start Worship Rig again.",
            {L"Open Microsoft’s page", L"Close"}, true) == 0) {
      openWeb(kWebView2Page);
    }
    return 1;
  }
  ops();
  makeDesk();
  if (!makeEngine()) {
    ask(L"The sound part didn’t start", L"Close Worship Rig and start it again. If it happens every time, please report "
        L"it with the log file in\n" + paths_.logs.wstring(), {L"Close"}, true);
    return 1;
  }
  awake();
  SetTimer(hwnd_, kAwakeTimer, 30000, nullptr);
  WTSRegisterSessionNotification(hwnd_, NOTIFY_FOR_THIS_SESSION);
  remote_->screenLocked(sessionLocked());
  scanThenStart();
  if (launch_.selfTest) test_ = new SelfTest(*this);

  MSG m;
  while (GetMessageW(&m, nullptr, 0, 0) > 0) {
    TranslateMessage(&m);
    DispatchMessageW(&m);
  }
  const int code = static_cast<int>(m.wParam);
  delete test_;
  if (update_) setup_ = update_->setupCommand(GetCurrentProcessId());
  if (!setup_.empty()) {  // the setup asks these whether the app is still there
    CloseHandle(std::exchange(mutex_, nullptr));
    CloseHandle(std::exchange(running_, nullptr));
  }
  log(setup_.empty() ? "ended" : "ended; the update's setup takes over");
  return code;
}

void App::header() {
  log("---- Worship Rig " + appVersion() + ", " + rig_version_string());
  log(windowsVersion() + ", WebView2 " + (WebView::runtime().empty() ? "missing" : WebView::runtime()));
  if (!crashNote_.empty()) log("the last run ended badly: " + crashNote_.substr(0, 300));
}

bool App::makeEngine() {
  WinIoOptions o;
  o.null_audio = o.null_midi = launch_.selfTest && launch_.phase != "sound" && launch_.phase != "ambient-card";
  o.log = [](void *c, const char *s) { static_cast<App *>(c)->log(std::string("io: ") + s); };
  o.log_ctx = this;
  io_ = win_io_create(o);
  host_.struct_size = sizeof host_;
  win_io_fill_host(io_, &host_);

  rig_config c;
  rig_config_init(&c);
  c.struct_size = sizeof c;
  c.mode = RIG_MODE_REALTIME;
  c.profile = RIG_PROFILE_DESKTOP;
  MEMORYSTATUSEX ms{};
  ms.dwLength = sizeof ms;
  GlobalMemoryStatusEx(&ms);
  // RigHost.songMemoryMB: a tenth of the memory, 1050 MB at least, 3 GB at most
  c.cache_hard_mb = static_cast<uint32_t>(std::clamp<uint64_t>(ms.ullTotalPhys / 1048576 / 10, 1050, 3072));
  std::error_code ec;
  fs::create_directories(paths_.recordings, ec);
  if (ec) log("can't make " + U(paths_.recordings) + ": " + ec.message());
  keep_ = {U(paths_.app), U(paths_.recordings)};
  c.app_dir = keep_[0].c_str();
  c.recordings_dir = keep_[1].c_str();
  c.on_event = onEvent;
  c.event_user = this;
  c.on_log = [](void *u, int level, const char *msg) {
    if (msg && level > 0) static_cast<App *>(u)->log("engine[" + std::to_string(level) + "] " + msg);
  };
  c.log_user = this;
  c.host = &host_;
  rig_status st = RIG_OK;
  engine_ = rig_create(&c, &st);
  if (!engine_) {
    log(std::string("rig_create: ") + rig_status_string(st));
    return false;
  }
  win_io_attach(io_, engine_);
  if (!pads_.empty()) setPads(pads_);
  return true;
}

/** The engine knows My Samples before the page asks for the instruments; a slow drive holds the page 3 s at most. */
void App::scanThenStart() {
  worker_.run([this] {
    const std::string r = scan();
    post([this, r] {
      if (!engine_) return;
      applyScan(r);
      if (!started_) return startPage();
      web_.run("(function f(n){var s=window.__rigShell;if(s&&s.menuReady&&s.menuReady()){s.menu('rescanUserSamples');"
               "return;}if(n>0)setTimeout(function(){f(n-1);},250);})(120);");
    });
  });
  SetTimer(hwnd_, kSlowScanTimer, 3000, nullptr);
}

void App::startPage() {
  started_ = true;
  KillTimer(hwnd_, kSlowScanTimer);
  web_.on_.log = [this](const std::string &s) { log(s); };
  web_.on_.engine = [this](std::string_view j) { enginePost(j); };
  web_.on_.files = [this](std::string key, std::vector<fs::path> f) { withCall_[key] = std::move(f); };
  web_.on_.shell = [this](std::string id, yyjson_val *b) { shellCall(id, b); };
  web_.on_.serve = [this](const std::string &p, const std::string &r, std::function<void(Response)> d) { serve(p, r, d); };
  web_.on_.external = [this](const std::string &u) { post([this, u] { openWeb(u); }); };
  web_.on_.committed = [this] { pageCommitted(); };
  web_.on_.loaded = [this](bool ok, const std::string &url, int status) {
    ++loads_;
    pageLoaded_ = ok;
    log(std::string("page ") + (ok ? "loaded" : "failed to load, status " + std::to_string(status)) + ": " + url);
    if (ok) post([this] {
      if (remote_ && !launch_.selfTest && !std::exchange(restored_, true)) remote_->restore();
      launchPlugins();
      lastCrash();
    });
  };
  web_.on_.failed = [this](bool gone, const std::string &what) { post([this, gone, what] { pageFailed(gone, what); }); };

  std::vector<std::string> problems;
  const std::string config = obj({{"platform", q("windows")}, {"menuOwnsShortcuts", "false"}, {"keepsAwake", "true"}});
  std::string script = documentStart(paths_.app, kBridgeJs, config, pluginScript() + "\n;\n" + kWindowsJs + "\n;\n" + kDropJs, &problems);
  if (launch_.selfTest) script = std::string(kSelfTestHookJs) + "\n;\n" + script;
  for (const auto &p : problems) log(p);
  web_.start(hwnd_, paths_.web, script, launch_.devTools, [this](std::string why) {
    if (why.empty()) return;
    log(why);
    post([this, why] {
      if (finished_) return;
      const int a = ask(L"Worship Rig’s screen didn’t start",
                        L"Restart the PC and try again. If it still doesn’t start, repair or reinstall “Microsoft Edge "
                        L"WebView2 Runtime” (Windows Settings › Apps).\n\n" + wide(why), {L"Copy details", L"Close"}, true);
      if (a == 0) copyText(details());
      exit_ = 1;
      quitNow();
    });
  });
}

/** Once, after the page is up: the app says that it knows, and offers what a report needs. */
void App::lastCrash() {
  if (crashNote_.empty() || launch_.selfTest) return;
  const std::string note = std::exchange(crashNote_, "");
  const int a = ask(L"Worship Rig closed by itself last time",
                    L"Your songs are saved. If you can, tell us what you were doing: copy the details and paste them into "
                    L"a report on the app’s GitHub page.", {L"Copy details", L"OK"}, true);
  if (a == 0) copyText("The run before this one:\r\n" + note + "\r\n" + details());
}

// ---- page and engine -----------------------------------------------------------------------------------------------

void App::enginePost(std::string_view j) {
  if (!engine_) return;
  const rig_status s = rig_post(engine_, j.data(), j.size());
  if (s != RIG_OK) log(std::string("rig_post: ") + rig_status_string(s));
}

void App::onEvent(void *u, const char *json, size_t len) {
  auto *self = static_cast<App *>(u);
  if (self->ending_.load(std::memory_order_relaxed)) self->goodbye_.saw({json, len});
  bool first;
  {
    const std::lock_guard<std::mutex> l(self->em_);
    if (!self->events_.empty()) self->events_ += ',';
    self->events_.append(json, len);
    first = !self->flushing_;
    self->flushing_ = true;
  }
  if (first) self->post([self] { self->flush(); });
}

void App::flush() {
  std::string e;
  {
    const std::lock_guard<std::mutex> l(em_);
    e.swap(events_);
    flushing_ = false;
  }
  if (!e.empty() && web_.ready()) web_.post("{\"e\":[" + e + "]}");
}

void App::pageCommitted() {
  if (remote_) remote_->pageGone();  // the old page's state isn't the new one's
  post([this] {  // behind what the old page still asked for
    if (desk_) desk_->releaseShortcuts();
  });
  enginePost(kReleasePage);
  post([this] { if (plugins_) plugins_->pageReloaded(); });
}

void App::pageFailed(bool gone, const std::string &what) {
  if (finished_) return;
  ++failedPages_;
  log("page: " + what);
  {
    const std::lock_guard<std::mutex> l(em_);
    events_.clear();  // they were for the page that is gone
  }
  if (remote_) remote_->pageGone();
  if (desk_) desk_->releaseShortcuts();
  enginePost(kReleasePage);
  const ULONGLONG now = GetTickCount64();
  std::erase_if(failures_, [now](ULONGLONG t) { return now - t > 60000; });
  failures_.push_back(now);
  const bool again = failures_.size() >= 2;
  if (gone) {
    web_.close();
    if (!again) return startPage();
    const int a = ask(L"Worship Rig’s screen keeps stopping",
                      L"Your songs are saved. Close Worship Rig, restart the PC, and update “Microsoft Edge WebView2 "
                      L"Runtime” (Windows Settings › Apps).", {L"Copy details", L"Close"}, true);
    if (a == 0) copyText(details());
    exit_ = 1;
    return quitNow();
  }
  web_.load(again ? "rig://app/__shell/stopped.html" : "rig://app/index.html");
}

void App::serve(const std::string &path, const std::string &range, std::function<void(Response)> done0) {
  auto done = [this, path, done0](const Response &r) {
    if (r.status >= 400) {
      badHttp_.push_back(std::to_string(r.status) + " " + path);
      log("page: " + std::to_string(r.status) + " " + path);
    }
    done0(r);
  };
  if (path == "/__shell/stopped.html") return done(text(200, kStoppedHtml, "text/html; charset=utf-8"));
  if (path == "/api/heartbeat" || path == "/favicon.ico") return done(text(204, ""));
  if (path.rfind("/api/", 0) != 0) return done(serveFile(paths_, path, range));

  const std::string roots = rootsJson();
  const auto kit = [this, done](std::function<char *()> f) {
    worker_.run([this, done, f] {
      char *s = f();
      const Response r = s ? text(200, s, "application/json; charset=utf-8") : text(500, "out of memory");
      rig_hostkit_free(s);
      post([done, r] { done(r); });
    });
  };
  if (path == "/api/health") {
    worker_.run([this, done, roots] {
      const bool packs = rig_hostkit_has_patches(roots.c_str()) == 1;
      std::vector<std::string> features = {q("native"), q("user-samples")};
      if (packs) features.push_back(q("user-patches"));
      const Response r = text(200, obj({{"ok", "true"}, {"app", q("worship-rig")}, {"version", q("native")},
                                        {"userSamples", "true"}, {"userPatches", packs ? "true" : "false"},
                                        {"features", arr(features)}}), "application/json");
      post([done, r] { done(r); });
    });
  } else if (path == "/api/user-samples") {
    const std::string shown = U(paths_.samples);
    kit([roots, shown] { return rig_hostkit_user_samples_info_json(roots.c_str(), shown.c_str()); });
  } else if (path == "/api/user-samples/manifest.json") {
    kit([roots] { return rig_hostkit_user_samples_manifest_json(roots.c_str()); });
  } else if (path == "/api/user-patches") {
    kit([roots] { return rig_hostkit_user_patches_checked_json(roots.c_str()); });
  } else {
    done(text(404, "not found"));
  }
}

void App::shellCall(const std::string &id, yyjson_val *body) {
  const std::string m = jstr(body, "m");
  const Reply reply = [this, id](std::string v) { web_.post("{\"r\":" + q(id) + ",\"v\":" + v + "}"); };
  const auto it = ops_.find(m);
  if (it == ops_.end()) {
    log("rigShell: no " + m.substr(0, 40));
    return reply(err("Worship Rig for Windows can’t do that yet"));
  }
  // out of the browser's callback first: an answer may show a dialog
  auto text = std::make_shared<std::string>(jtext(body));
  const Op *op = &it->second;
  post([op, text, reply] {
    const Json j(*text);
    (*op)(j.root(), reply);
  });
}

void App::tellVisible() {
  web_.run(std::string("window.__rigShell&&__rigShell.windowVisible&&__rigShell.windowVisible(") +
           (visible() ? "true" : "false") + ");");
}

void App::menu(const std::string &id) { web_.run("window.__rigShell&&__rigShell.menu&&__rigShell.menu(" + q(id) + ");"); }

// ---- the end -------------------------------------------------------------------------------------------------------

/** The last library goes to the backups folder, a recording is only stopped when the person says so (RigApp.swift). */
void App::closing() {
  if (closing_ || finished_) return;
  closing_ = true;
  web_.ask("return window.__rigShell.quitQuery();", 1500, [this](std::string v, std::string e) {
    if (!e.empty()) log("closing: " + e);
    const Json outer(v);
    const Json a(yyjson_is_str(outer.root()) ? yyjson_get_str(outer.root()) : "null");
    const std::string library = jstr(a.root(), "library");
    const bool recording = jbool(a.root(), "recording");
    const auto end = [this, library] {
      if (!library.empty()) {
        const std::string r = backups::write(paths_.backups, library, false);
        if (r.find("\"error\"") != std::string::npos) log("the last backup: " + r);
      }
      quitNow();
    };
    if (!recording) return post(end);
    post([this, end] {
      if (hidden_) showMain();
      if (ask(L"A recording is running", L"Stop it and close Worship Rig? The recording so far is kept.",
              {L"Stop recording and close", L"Cancel"}) != 0) {
        closing_ = false;
        if (update_) update_->closeRefused();
        return;
      }
      web_.ask("return window.__rigShell.quitStop(3000);", 4000, [this, end](std::string v2, std::string e2) {
        log("recording stopped: " + (e2.empty() ? v2 : e2));
        post(end);
      });
    });
  });
}

void App::quitNow() {
  if (finished_) return;
  finished_ = true;
  rememberPlace();
  desk_.reset();
  ShowWindow(hwnd_, SW_HIDE);
  finish();
  DestroyWindow(hwnd_);
}

void App::finish() {
  ending_ = true;
  if (plugins_) plugins_->quit();  // before the engine and the page they play through
  enginePost(kReleasePage);
  goodbye_.ask(engine_);
  const DWORD pid = web_.browserPid();
  if (hwnd_) WTSUnRegisterSessionNotification(hwnd_);
  remote_.reset();  // the phones hear that it is off
  web_.close();
  plugins_.reset();
  if (engine_ && !goodbye_.wait(1000)) log("the engine didn't say goodbye to the synths in time");
  if (io_) win_io_detach(io_);
  rig_destroy(engine_);  // an open recording becomes a whole file here
  engine_ = nullptr;
  if (io_) win_io_destroy(io_);
  io_ = nullptr;
  // the page's storage (the songs) is written when the browser process ends
  if (pid && !web_.waitClosed(closeWait_)) log("the browser part is still closing");
  SetThreadExecutionState(ES_CONTINUOUS);
}

}  // namespace rigwin
