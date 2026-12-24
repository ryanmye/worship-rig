// The page's rigShell calls (native/windows/README.md has the table). Each answers once, with JSON.
#include <windows.h>

#include <shellapi.h>
#include <shlobj.h>
#include <shobjidl.h>

#include <yyjson.h>

#include <rig/rig_bus.h>
#include <rig/rig_hostkit.h>

#include "app.h"
#include "host.h"
#include "net_look.h"
#include "selftest.h"

namespace rigwin {

static constexpr const char *kReleases = "https://github.com/ryanmye/worship-rig/releases";
static constexpr size_t kMaxFile = 64u << 20;
static const char *const kReadme =
    "Worship Rig: My Samples\r\n\r\n"
    "Each folder in here is one sample pack: <pack>\\manifest.json and its audio files. Packs appear in the instrument\r\n"
    "picker under \"My Samples\". A pack made on a Mac plays here as it is: copy its folder.\r\n\r\n"
    "These files are for your own use: never share them.\r\n"
    "After adding or removing packs: Settings > Sounds & Samples > Rescan (or restart Worship Rig).\r\n";

/** The engine and the scanner answer with '/'; Windows' own dialogs and people want '\'. */
static fs::path native(const std::string &s) {
  fs::path p = P(s);
  p.make_preferred();
  return p;
}

static std::optional<std::string> unbase64(const std::string &s) {
  std::string o;
  uint32_t v = 0;
  int bits = 0;
  for (const char c : s) {
    int d;
    if (c >= 'A' && c <= 'Z') d = c - 'A';
    else if (c >= 'a' && c <= 'z') d = c - 'a' + 26;
    else if (c >= '0' && c <= '9') d = c - '0' + 52;
    else if (c == '+') d = 62;
    else if (c == '/') d = 63;
    else if (c == '=') break;
    else return std::nullopt;
    v = (v << 6) | static_cast<uint32_t>(d);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      o += static_cast<char>((v >> bits) & 0xFF);
    }
  }
  return o;
}

static std::string take(char *hostkit) {
  std::string s = hostkit ? hostkit : "";
  rig_hostkit_free(hostkit);
  return s;
}

std::string App::rootsJson() const { return arr({q(U(paths_.samples))}); }

std::string App::scan() { return take(rig_hostkit_scan_samples(rootsJson().c_str(), U(paths_.manifest).c_str())); }

/** Hands the engine the list a scan wrote. "" = done, else why not. */
std::string App::applyScan(const std::string &answer) {
  const Json j(answer);
  if (!j.root()) return "the scan failed";
  size_t i;
  size_t n;
  yyjson_val *e;
  yyjson_arr_foreach(jget(j.root(), "errors"), i, n, e) {
    if (yyjson_is_str(e)) log(std::string("My Samples: ") + yyjson_get_str(e));
  }
  if (!jbool(j.root(), "written")) return "could not save the sample list (" + jstr(j.root(), "writeError", "not written") + ")";
  if (!engine_) return "no engine";
  const rig_status s = rig_set_paths(engine_, U(paths_.manifest).c_str(), nullptr);
  return s == RIG_OK ? "" : rig_status_string(s);
}

void App::setPads(const fs::path &dir) {
  pads_ = dir;
  const rig_status s = rig_set_paths(engine_, nullptr, U(dir).c_str());
  if (s != RIG_OK) log(std::string("pads: ") + rig_status_string(s));
}

// ---- Windows' own dialogs and programs -----------------------------------------------------------------------------

bool App::openPath(const fs::path &p) {
  if (launch_.selfTest) {
    opened_.push_back(U(p));
    return true;
  }
  return reinterpret_cast<INT_PTR>(ShellExecuteW(hwnd_, L"open", p.c_str(), nullptr, nullptr, SW_SHOWNORMAL)) > 32;
}

void App::openWeb(const std::string &url) {
  if (url.rfind("https://", 0) != 0 && url.rfind("http://", 0) != 0 && url.rfind("mailto:", 0) != 0) return;
  log("opening " + url.substr(0, 200));
  if (launch_.selfTest) {
    opened_.push_back(url);
    return;
  }
  ShellExecuteW(hwnd_, L"open", wide(url).c_str(), nullptr, nullptr, SW_SHOWNORMAL);
}

bool App::reveal(const fs::path &p) {
  if (launch_.selfTest) {
    opened_.push_back(U(p));
    return true;
  }
  PIDLIST_ABSOLUTE id = nullptr;
  if (FAILED(SHParseDisplayName(p.c_str(), nullptr, &id, 0, nullptr)) || !id) return false;
  const HRESULT h = SHOpenFolderAndSelectItems(id, 0, nullptr, 0);
  ILFree(id);
  return SUCCEEDED(h);
}

bool App::copyText(const std::string &s) {
  if (launch_.selfTest) return true;
  const std::wstring w = wide(s);
  if (!OpenClipboard(hwnd_)) return false;
  EmptyClipboard();
  bool ok = false;
  if (HGLOBAL g = GlobalAlloc(GMEM_MOVEABLE, (w.size() + 1) * sizeof(wchar_t))) {
    if (void *p = GlobalLock(g)) {
      memcpy(p, w.c_str(), (w.size() + 1) * sizeof(wchar_t));
      GlobalUnlock(g);
      ok = SetClipboardData(CF_UNICODETEXT, g) != nullptr;
    }
    if (!ok) GlobalFree(g);
  }
  CloseClipboard();
  return ok;
}

static fs::path picked(IFileDialog *d, HWND owner) {
  if (FAILED(d->Show(owner))) return {};
  Com<IShellItem> it;
  if (FAILED(d->GetResult(it.out()))) return {};
  CoText p;
  return SUCCEEDED(it->GetDisplayName(SIGDN_FILESYSPATH, p.out())) ? fs::path(p.get()) : fs::path();
}

fs::path App::saveDialog(const std::string &name) {
  if (launch_.selfTest) return paths_.data / "Saves" / P(name);
  Com<IFileSaveDialog> d;
  if (FAILED(CoCreateInstance(CLSID_FileSaveDialog, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(d.out())))) return {};
  const std::wstring w = wide(name);
  const size_t dot = w.rfind(L'.');
  const std::wstring ext = dot == std::wstring::npos ? L"" : w.substr(dot + 1);
  const std::wstring pattern = ext.empty() ? L"*.*" : L"*." + ext;
  const std::wstring label = ext.empty() ? L"All files" : ext + L" file";
  const COMDLG_FILTERSPEC f{label.c_str(), pattern.c_str()};
  d->SetFileTypes(1, &f);
  if (!ext.empty()) d->SetDefaultExtension(ext.c_str());
  d->SetFileName(w.c_str());
  DWORD o = 0;
  d->GetOptions(&o);
  d->SetOptions(o | FOS_FORCEFILESYSTEM | FOS_OVERWRITEPROMPT | FOS_PATHMUSTEXIST);
  return picked(d.get(), hwnd_);
}

fs::path App::folderDialog(const std::wstring &title) {
  if (launch_.selfTest) return paths_.data / P("Pads \xC3\x9C");
  Com<IFileOpenDialog> d;
  if (FAILED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(d.out())))) return {};
  DWORD o = 0;
  d->GetOptions(&o);
  d->SetOptions(o | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST);
  d->SetTitle(title.c_str());
  if (!pads_.empty()) {
    Com<IShellItem> at;
    if (SUCCEEDED(SHCreateItemFromParsingName(pads_.c_str(), nullptr, IID_PPV_ARGS(at.out())))) d->SetFolder(at.get());
  }
  return picked(d.get(), hwnd_);
}

// ---- the calls -----------------------------------------------------------------------------------------------------

void App::ops() {
  opBackups();
  opFiles();
  opSamples();
  opPads();
  opApp();
  opRemote();
  opDesk();
  opUpdates();
  opPlugins();
  opBring();
}

void App::opBackups() {
  ops_["backupNow"] = [this](yyjson_val *b, Reply reply) {
    if (!yyjson_is_str(jget(b, "json"))) return reply(err("no json"));
    const std::string json = jstr(b, "json");
    const bool bad = jstr(b, "kind") == "unreadable";
    worker_.run([this, json, bad, reply] {
      const std::string r = backups::write(paths_.backups, json, bad);
      post([reply, r] { reply(r); });
    });
  };
  ops_["latestBackup"] = [this](yyjson_val *, Reply reply) {
    if (!staged_.empty()) return reply(std::exchange(staged_, ""));
    worker_.run([this, reply] {
      const auto f = backups::latest(paths_.backups);
      const std::string r = f ? backups::payload(*f, "backups") : err("no backup found");
      post([reply, r] { reply(r); });
    });
  };
  // windows.js: the page came up with no songs of the person's own
  ops_["libraryEmpty"] = [this](yyjson_val *, Reply reply) {
    reply("{}");
    offerBackup();
  };
}

/** A date and a time as this PC writes them. */
static std::string localDate(int64_t epochMs) {
  const int64_t t = (epochMs + 11644473600000) * 10000;
  const FILETIME ft{static_cast<DWORD>(t & 0xFFFFFFFF), static_cast<DWORD>(t >> 32)};
  SYSTEMTIME utc;
  SYSTEMTIME st;
  if (!FileTimeToSystemTime(&ft, &utc) || !SystemTimeToTzSpecificLocalTime(nullptr, &utc, &st)) return "";
  wchar_t d[80] = L"";
  wchar_t c[80] = L"";
  GetDateFormatEx(LOCALE_NAME_USER_DEFAULT, DATE_LONGDATE, &st, nullptr, d, 80, nullptr);
  GetTimeFormatEx(LOCALE_NAME_USER_DEFAULT, TIME_NOSECONDS, &st, nullptr, c, 80);
  return narrow(d) + ", " + narrow(c);
}

/** The page's storage is gone (a cleaned disk, a new user folder) but the backups aren't: ask, never guess. */
void App::offerBackup() {
  if (offered_) return;
  offered_ = true;
  worker_.run([this] {
    const auto f = backups::latest(paths_.backups);
    if (!f) return;
    const std::string payload = backups::payload(*f, "backups");
    const std::string when = localDate(static_cast<int64_t>(f->savedAtMs));
    post([this, payload, when] {
      const int a = ask(L"Bring back your songs?", L"The song library is empty, but there is a backup from " + wide(when) +
                        L". You can also do this later in Settings › Library & Backup.", {L"Bring them back", L"Not now"});
      if (a != 0) return;
      staged_ = payload;
      menu("importLatestBackup");
    });
  });
}

void App::opFiles() {
  ops_["saveFile"] = [this](yyjson_val *b, Reply reply) {
    std::string bytes;
    if (yyjson_is_str(jget(b, "base64"))) {
      auto d = unbase64(jstr(b, "base64"));
      if (!d) return reply(err("bad data"));
      bytes = std::move(*d);
    } else if (yyjson_is_str(jget(b, "text"))) {
      bytes = jstr(b, "text");
    } else {
      return reply(err("nothing to save"));
    }
    if (bytes.size() > kMaxFile) return reply(err("file too large"));
    const fs::path to = saveDialog(fileName(jstr(b, "name")));
    if (to.empty()) return reply("{\"canceled\":true}");
    const std::string why = writeFile(to, bytes);
    if (!why.empty()) {
      log("saveFile: " + why);
      return reply(err(why));
    }
    reply(obj({{"saved", "true"}, {"name", q(U(to.filename()))}, {"path", q(U(to))}}));
  };
}

void App::opSamples() {
  ops_["userSamplesDir"] = [this](yyjson_val *, Reply reply) {
    std::error_code ec;
    reply(obj({{"path", q(U(paths_.samples))}, {"exists", fs::is_directory(paths_.samples, ec) ? "true" : "false"},
               {"roots", rootsJson()}}));
  };
  ops_["rescanUserSamples"] = [this](yyjson_val *, Reply reply) {
    worker_.run([this, reply] {
      const std::string r = scan();
      post([this, reply, r] {
        const std::string why = applyScan(r);
        if (!why.empty()) return reply(err("My Samples: " + why));
        const Json j(r);
        std::vector<std::pair<std::string, std::string>> out;
        for (const char *k : {"count", "instruments", "packs", "roots", "errors"}) out.push_back({k, jtext(jget(j.root(), k))});
        reply(obj(out));
      });
    });
  };
  const auto openSamples = [this](Reply reply) {
    std::error_code ec;
    const bool had = fs::is_directory(paths_.samples, ec);
    fs::create_directories(paths_.samples, ec);
    if (ec) return reply(obj({{"error", q(ec.message())}, {"path", q(U(paths_.samples))}}));
    if (!had) writeFile(paths_.samples / "README.txt", kReadme);
    if (!openPath(paths_.samples)) return reply(obj({{"error", q("could not open the folder")}, {"path", q(U(paths_.samples))}}));
    reply(obj({{"ok", "true"}, {"path", q(U(paths_.samples))}}));
  };
  ops_["openUserSamplesFolder"] = [openSamples](yyjson_val *, Reply reply) { openSamples(reply); };
  ops_["openFolder"] = [this, openSamples](yyjson_val *b, Reply reply) {
    const std::string kind = jstr(b, "kind");
    if (kind == "userSamples") return openSamples(reply);
    if (kind == "pads" && pads_.empty()) return reply(err("no folder"));
    const fs::path dir = kind == "pads" ? pads_ : kind == "backups" ? paths_.backups : kind == "logs" ? paths_.logs : paths_.recordings;
    std::error_code ec;
    if (kind != "pads") fs::create_directories(dir, ec);
    reply(openPath(dir) ? "{\"ok\":true}" : err("could not open " + U(dir)));
  };
  ops_["revealFile"] = [this](yyjson_val *b, Reply reply) {
    const fs::path p = native(jstr(b, "path"));
    std::error_code ec;
    if (p.empty() || !p.is_absolute() || !(inside(p, paths_.recordings) || inside(p, paths_.backups))) return reply(err("not allowed"));
    if (!fs::exists(p, ec)) return reply(err("not found"));
    reply(reveal(p) ? "{\"ok\":true}" : err("Explorer didn’t open"));
  };
  ops_["openDoc"] = [this](yyjson_val *b, Reply reply) {
    const std::string n = jstr(b, "name");
    const bool ok = !n.empty() && n.size() <= 64 &&
                    n.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789-") == std::string::npos;
    if (!ok) return reply(err("unknown doc"));
    openWeb(n == "readme" ? "https://github.com/ryanmye/worship-rig#readme"
                          : "https://github.com/ryanmye/worship-rig/blob/main/docs/" + n + ".md");
    reply("{\"ok\":true}");
  };
}

void App::opPads() {
  ops_["choosePadFolder"] = [this](yyjson_val *, Reply reply) {
    const fs::path dir = folderDialog(L"Choose the folder with your pads");
    if (dir.empty()) return reply("{\"canceled\":true}");
    setPads(dir);
    saveSettings();
    const std::string name = U(dir.filename());
    reply(obj({{"path", q(U(dir))}, {"name", q(name.empty() ? U(dir) : name)}}));  // a drive has no name of its own
  };
  ops_["listPads"] = [this](yyjson_val *, Reply reply) {
    const std::string dir = U(pads_);
    worker_.run([this, dir, reply] {
      const std::string r = take(rig_hostkit_list_pads(dir.empty() ? nullptr : dir.c_str()));
      post([reply, r] { reply(r.empty() ? err("out of memory") : obj({{"json", q(r)}})); });
    });
  };
}

std::string App::info() {
  std::vector<std::string> lic;
  std::error_code ec;
  for (fs::recursive_directory_iterator it(paths_.licenses, ec), end; !ec && it != end; it.increment(ec)) {
    std::error_code e2;
    if (it->is_regular_file(e2)) lic.push_back(q(U(it->path().lexically_relative(paths_.licenses))));
  }
  std::sort(lic.begin(), lic.end());
  return obj({{"version", q(appVersion())}, {"build", q(rig_version_string())}, {"shell", q("native")},
              {"platform", q("windows")}, {"os", q(windowsVersion())}, {"userData", q(U(paths_.data))}, {"port", "0"},
              {"portChanged", "false"}, {"otherLibrary", "null"}, {"padsRoot", pads_.empty() ? "null" : q(U(pads_))},
              {"userSamplesDir", q(U(paths_.samples))}, {"userSampleRoots", rootsJson()},
              {"recordingsDir", q(U(paths_.recordings))}, {"backupsDir", q(U(paths_.backups))},
              {"logsDir", q(U(paths_.logs))}, {"licenses", arr(lic)}});
}

/** What a bug report needs and nothing about the person: their folder and names are taken out. */
std::string App::details() {
  std::string s = "Worship Rig " + appVersion() + " (" + rig_version_string() + ")\r\n";
  s += windowsVersion() + "\r\nWebView2 " + WebView::runtime() + "\r\n";
  wchar_t cpu[256] = L"";
  DWORD n = sizeof cpu;
  RegGetValueW(HKEY_LOCAL_MACHINE, L"HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0", L"ProcessorNameString", RRF_RT_REG_SZ,
               nullptr, cpu, &n);
  MEMORYSTATUSEX ms{};
  ms.dwLength = sizeof ms;
  GlobalMemoryStatusEx(&ms);
  s += narrow(cpu) + ", " + std::to_string(std::thread::hardware_concurrency()) + " threads, " +
       std::to_string((ms.ullTotalPhys + (1ull << 29)) >> 30) + " GB\r\n";
  s += "Screen " + std::to_string(GetDpiForWindow(hwnd_) * 100 / 96) + "%\r\n";
  if (engine_) {
    rig_meters m{};
    m.struct_size = sizeof m;
    if (rig_get_meters(engine_, &m) == RIG_OK) {
      s += "Sound load " + std::to_string(static_cast<int>(m.cpu_load * 100)) + "%, dropouts " + std::to_string(m.xruns) +
           ", voices " + std::to_string(m.voices) + "\r\n";
    }
  }
  s += "Sound and MIDI: " + (io_ ? win_io_diag(io_) : std::string("not started")) + "\r\n\r\nLast log lines:\r\n";
  for (const auto &l : log_.last(80)) s += l + "\r\n";
  const auto env = [](const wchar_t *k) {
    wchar_t b[512];
    const DWORD c = GetEnvironmentVariableW(k, b, 512);
    return c && c < 512 ? narrow(b) : std::string();
  };
  return redact(s, env(L"USERPROFILE"), env(L"USERNAME"), env(L"COMPUTERNAME"));
}

void App::opApp() {
  ops_["getInfo"] = [this](yyjson_val *, Reply reply) { reply(info()); };
  ops_["windowState"] = [this](yyjson_val *, Reply reply) { reply(obj({{"visible", visible() ? "true" : "false"}})); };
  // The page's state for a menu, a tray or a phone: checked as on the Mac; the alpha has nobody listening
  ops_["copyDetails"] = [this](yyjson_val *, Reply reply) {
    const std::string d = details();
    reply(copyText(d) ? obj({{"ok", "true"}, {"text", q(d)}}) : obj({{"error", q("the clipboard is busy")}, {"text", q(d)}}));
  };
  ops_["openReleases"] = [this](yyjson_val *, Reply reply) {
    openWeb(kReleases);
    reply("{\"ok\":true}");
  };
  ops_["titleBar"] = [this](yyjson_val *b, Reply reply) {
    dark_ = jbool(b, "dark", true);
    titleBar();
    reply("{\"ok\":true}");
  };
  if (launch_.selfTest) {
    ops_["selfTestError"] = [this](yyjson_val *b, Reply reply) {
      if (pageErrors_.size() < 50) pageErrors_.push_back(jstr(b, "kind") + ": " + jstr(b, "text"));
      reply("{}");
    };
  }
}

/** The phone remote and the bus (src/remote). Before the engine: only the page's calls and Settings start anything. */
void App::opRemote() {
  RemoteHooks h;
  h.post = [this](std::function<void()> f) { post(std::move(f)); };
  h.run = [this](const std::string &js) {
    if (web_.ready()) web_.run(js);
  };
  h.log = [this](const std::string &s) { log(s); };
  h.state = [this](const std::string &json) {
    if (desk_) desk_->state(json);
  };
  h.openMain = [this] { showMain(); };
  h.plugin = [this](const std::string &j) { if (plugins_) plugins_->phone(j); };
  h.pluginsChanged = [this] { if (plugins_) plugins_->remoteChanged(); };
  h.appDir = U(paths_.app);
  h.build = remoteBuildId(appVersion(), rig_version_string());
  if (!launch_.selfTest) {
    h.save = [this](const RemoteSettings &s) {
      remoteSettings_ = s;
      saveSettings();
    };
    h.look = [this](int, std::function<void(std::string, std::string)> done) {
      worker_.run([done] {
        wchar_t exe[MAX_PATH * 4];
        const DWORD n = GetModuleFileNameW(nullptr, exe, static_cast<DWORD>(std::size(exe)));
        const NetLook l = lookAtNetwork(std::wstring(exe, n));
        done(l.firewall, l.network);
      });
    };
  }
  remote_ = std::make_unique<RemoteShell>(std::move(h), remoteSettings_);
  for (const std::string &m : RemoteShell::methods()) {
    ops_[m] = [this, m](yyjson_val *b, Reply reply) {
      reply(remote_ ? remote_->call(m, rigplug::J::parse(jtext(b)).value_or(rigplug::J())) : err("closing"));
    };
  }
}

}  // namespace rigwin
