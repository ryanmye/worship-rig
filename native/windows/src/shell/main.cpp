// Worship Rig.exe
//   --self-test --out <folder>   the self-test (selftest.h); ends with 0 or 1. --only <phase>: that part of it;
//                                --mac-library <file>: a library exported on a Mac, to import
//   --dev-tools                  F12 and the context menu
//   --hidden                     how Windows starts it when signing in: without a window, if it stays by the clock
//   --no-plugins, or Shift held  no plugin starts by itself (safe start)
//   --data-root <folder>         everything the app writes goes there
#include <windows.h>

#include <commctrl.h>
#include <shellapi.h>
#include <shobjidl.h>

#include "app.h"
#include "selftest.h"

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR, int show) {
  using namespace rigwin;
  SetCurrentProcessExplicitAppUserModelID(L"RyanYe.WorshipRig");
  Launch l;
  bool conduct = false;
  std::string only;
  int n = 0;
  LPWSTR *a = CommandLineToArgvW(GetCommandLineW(), &n);
  for (int i = 1; a && i < n; ++i) {
    const std::wstring s = a[i];
    const auto value = [&] { return i + 1 < n ? std::wstring(a[++i]) : std::wstring(); };
    if (s == L"--self-test") conduct = true;
    else if (s == L"--self-test-phase") {
      l.selfTest = true;
      l.phase = narrow(value());
    } else if (s == L"--out") l.out = value();
    else if (s == L"--data-root") l.root = value();
    else if (s == L"--mac-library") l.macLibrary = value();
    else if (s == L"--only") only = narrow(value());
    else if (s == L"--dev-tools") l.devTools = true;
    else if (s == L"--hidden") l.hidden = true;
    else if (s == L"--no-plugins") l.noPlugins = true;
  }
  LocalFree(a);
  if (GetAsyncKeyState(VK_SHIFT) & 0x8000) l.noPlugins = true;
  if (conduct) return runSelfTest(l.out.empty() ? fs::path("self-test") : l.out, only, l.macLibrary);

  if (FAILED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED))) return 1;
  const INITCOMMONCONTROLSEX ic{sizeof ic, ICC_STANDARD_CLASSES};
  InitCommonControlsEx(&ic);
  int code;
  std::string setup;
  fs::path local;
  {
    App app(l);
    code = app.run(instance, show);
    setup = app.setup();
    local = app.local();
  }
  if (!setup.empty()) startSetup(setup, local);
  CoUninitialize();
  return code;
}
