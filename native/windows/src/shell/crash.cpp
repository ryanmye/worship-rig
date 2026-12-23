// When the app ends badly it leaves a note: what, where (as module + offset, for the .pdb of that build), nothing else.
// Only Win32 calls and fixed buffers: the heap may be what broke.
#include "app.h"

#include <csignal>
#include <exception>

namespace rigwin {

namespace {

wchar_t gFile[1024];
char gVersion[64];
bool gQuiet = false;

struct Out {
  char b[8192];
  size_t n = 0;
  void s(const char *t) {
    while (*t && n + 1 < sizeof b) b[n++] = *t++;
  }
  void hex(unsigned long long v) {
    char t[17];
    int i = 16;
    t[i] = 0;
    do {
      t[--i] = "0123456789abcdef"[v & 15];
      v >>= 4;
    } while (v && i);
    s(t + i);
  }
  void place(DWORD64 a) {
    HMODULE m = nullptr;
    char name[MAX_PATH] = "?";
    if (GetModuleHandleExA(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
                           reinterpret_cast<LPCSTR>(a), &m) && m) {
      GetModuleFileNameA(m, name, MAX_PATH);
      const char *base = name;
      for (const char *p = name; *p; ++p) {
        if (*p == '\\') base = p + 1;
      }
      s(base);
      s("+0x");
      hex(a - reinterpret_cast<DWORD64>(m));
    } else {
      s("0x");
      hex(a);
    }
    s("\r\n");
  }
};

LONG WINAPI crashed(EXCEPTION_POINTERS *e) {
  static volatile LONG once = 0;
  if (InterlockedExchange(&once, 1)) return EXCEPTION_EXECUTE_HANDLER;
  static Out o;
  o.s("Worship Rig ");
  o.s(gVersion);
  o.s(" ended with 0x");
  o.hex(e->ExceptionRecord->ExceptionCode);
  o.s(" on thread ");
  o.hex(GetCurrentThreadId());
  o.s("\r\n");
  o.place(reinterpret_cast<DWORD64>(e->ExceptionRecord->ExceptionAddress));
#if defined(_M_X64) || defined(__x86_64__)
  CONTEXT c = *e->ContextRecord;
  for (int i = 0; i < 40 && c.Rip; ++i) {
    o.place(c.Rip);
    DWORD64 base = 0;
    RUNTIME_FUNCTION *f = RtlLookupFunctionEntry(c.Rip, &base, nullptr);
    if (!f) {  // a leaf: its caller is on top of the stack
      if (!c.Rsp || (c.Rsp & 7)) break;
      c.Rip = *reinterpret_cast<DWORD64 *>(c.Rsp);
      c.Rsp += 8;
      continue;
    }
    void *handler = nullptr;
    DWORD64 frame = 0;
    RtlVirtualUnwind(UNW_FLAG_NHANDLER, base, c.Rip, f, &c, &handler, &frame, nullptr);
  }
#endif
  const HANDLE h = CreateFileW(gFile, GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (h != INVALID_HANDLE_VALUE) {
    DWORD w = 0;
    WriteFile(h, o.b, static_cast<DWORD>(o.n), &w, nullptr);
    CloseHandle(h);
  }
  return gQuiet ? EXCEPTION_EXECUTE_HANDLER : EXCEPTION_CONTINUE_SEARCH;  // Windows' own message
}

[[noreturn]] void ended() {
  RaiseException(0xE0000001, EXCEPTION_NONCONTINUABLE, 0, nullptr);
  TerminateProcess(GetCurrentProcess(), 3);
  for (;;) {}
}

}  // namespace

void catchCrashes(const fs::path &dir, bool quiet) {
  std::error_code ec;
  fs::create_directories(dir, ec);
  const std::wstring f = (dir / "crash.txt").wstring();
  if (f.size() < 1024) wmemcpy(gFile, f.c_str(), f.size() + 1);
  const std::string v = appVersion();
  strncpy_s(gVersion, sizeof gVersion, v.c_str(), _TRUNCATE);
  gQuiet = quiet;
  if (quiet) SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX);
  SetUnhandledExceptionFilter(crashed);
  std::set_terminate(ended);
  std::signal(SIGABRT, [](int) { ended(); });
}

}  // namespace rigwin
