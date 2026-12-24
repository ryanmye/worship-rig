// The app's side of plugins: what the host and the store need of it (src/plugins), and the page's calls to them.
#include "app.h"

#include <shellapi.h>
#include <shobjidl.h>

#include <algorithm>

#include "host.h"
#include "sound_check.h"

namespace rigwin {

using rigplug::J;

static constexpr UINT_PTR kLater = 0x40000000;

void App::later(int ms, std::function<void()> f) {
  const UINT_PTR id = kLater + ++laterSeq_ % 0x20000000;
  later_[id] = std::move(f);
  SetTimer(hwnd_, id, static_cast<UINT>(std::max(ms, 1)), nullptr);
}
bool App::laterTimer(UINT_PTR id) {
  if (id < kLater) return false;
  KillTimer(hwnd_, id);
  const auto it = later_.find(id);
  if (it == later_.end()) return true;
  const auto f = std::move(it->second);
  later_.erase(it);
  f();
  return true;
}

/** To the Recycle Bin, whole; "" = done. */
static std::string recycle(const fs::path &p) {
  std::wstring from = p.wstring();
  if (from.rfind(L"\\\\?\\", 0) == 0) from.erase(0, 4);
  from.push_back(L'\0');  // a list with one name
  SHFILEOPSTRUCTW op{};
  op.wFunc = FO_DELETE;
  op.pFrom = from.c_str();
  op.fFlags = FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT | FOF_WANTNUKEWARNING;
  const int e = SHFileOperationW(&op);
  if (e) return "Windows didn’t move it to the Recycle Bin (" + std::to_string(e) + ")";
  return op.fAnyOperationsAborted ? "it stayed: the Recycle Bin has no room for it" : "";
}

static std::vector<fs::path> soundsDialog(HWND owner) {
  std::vector<fs::path> out;
  Com<IFileOpenDialog> d;
  if (FAILED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(d.out())))) return out;
  const COMDLG_FILTERSPEC f{L"Sounds: WAV, AIFF, FLAC, M4A, MP3, CAF (up to 15 minutes each)", L"*.wav;*.aif;*.aiff;*.flac;*.m4a;*.aac;*.mp3;*.caf"};
  d->SetFileTypes(1, &f);
  d->SetTitle(L"Choose sounds for this plugin. Worship Rig keeps its own copies.");
  d->SetOkButtonLabel(L"Add");
  DWORD o = 0;
  d->GetOptions(&o);
  d->SetOptions(o | FOS_FORCEFILESYSTEM | FOS_ALLOWMULTISELECT | FOS_FILEMUSTEXIST);
  Com<IShellItemArray> all;
  if (FAILED(d->Show(owner)) || FAILED(d->GetResults(all.out()))) return out;
  DWORD n = 0;
  all->GetCount(&n);
  for (DWORD i = 0; i < n; ++i) {
    Com<IShellItem> it;
    CoText p;
    if (SUCCEEDED(all->GetItemAt(i, it.out())) && SUCCEEDED(it->GetDisplayName(SIGDN_FILESYSPATH, p.out()))) out.emplace_back(p.get());
  }
  return out;
}

void App::opPlugins() {
  rigplug::Services s;
  s.root = paths_.local / "Plugins";
  s.persist = !launch_.selfTest;
  s.network = !launch_.selfTest || launch_.phase.rfind("ambient", 0) == 0;
  s.rigVersion = appVersion().substr(0, appVersion().find('-'));
  s.userAgent = "WorshipRig/" + appVersion() + " (Windows)";
  s.post = [this](std::function<void()> f) { post(std::move(f)); };
  s.later = [this](int ms, std::function<void()> f) { later(ms, std::move(f)); };
  s.page = [this](const std::string &fn, const std::string &args) {
    if (web_.ready()) web_.run("(function(){var s=window.__rigShell;if(s&&typeof s." + fn + "==='function')s." + fn + "(..." + args + ");})();");
  };
  s.askPage = [this](const std::string &fn, const std::string &args, std::function<void(std::string)> done) {
    web_.ask("const s=window.__rigShell;if(!s||typeof s." + fn + "!=='function')return null;return await s." + fn + "(..." + args + ");", 10000,
             [this, fn, done](std::string v, std::string e) {
               if (e.empty()) return done(std::move(v));
               const bool silent = e.rfind("no ", 0) == 0;  // no page, no answer
               if (!silent) log("page: " + fn + ": " + e.substr(0, 200));
               done(silent ? "" : R"({"ok":false,"error":"failed"})");
             });
  };
  s.log = [this](const std::string &t) { log(t); };
  s.pickFolder = [this](std::function<void(fs::path)> done) {
    post([this, done] { done(testFolder_.empty() ? folderDialog(L"Choose the plugin’s folder. Only add plugins you trust.") : testFolder_); });
  };
  s.recycle = recycle;
  s.sampleRoots = [this] { return std::vector<fs::path>{paths_.samples}; };
  s.rescanSamples = [this] { menu("rescanUserSamples"); };
  s.checkSound = [](const fs::path &f, std::int64_t max) -> rigplug::Result<rigplug::SoundInfo> {
    const SoundCheck c = win_io_check_sound(U(f), max);
    if (!c.why.empty()) return rigplug::Error{"invalid", c.why};
    return rigplug::SoundInfo{c.frames, c.bytes, c.rate, c.channels};
  };
  s.updatesEnabled = [this] { return launch_.selfTest ? updates_ : update_ && update_->enabled(); };  // Settings › PC › Updates

  PluginHost::App a;
  a.instance = instance_;
  a.window = hwnd_;
  a.files = paths_.app;
  a.browserData = paths_.local / "WebView2-plugins";
  a.devTools = launch_.devTools;
  a.unseen = launch_.selfTest;
  a.engine = [this](const std::string &j) { enginePost(j); };
  a.remotePort = [this] { return remote_ ? remote_->port() : 0; };
  a.menu = [this](const std::string &id) { menu(id); };
  a.pickSounds = [this](std::function<void(std::vector<fs::path>)> done) {
    post([this, done] { done(launch_.selfTest ? testSounds_ : soundsDialog(hwnd_)); });
  };
  plugins_ = std::make_unique<PluginHost>(std::move(s), std::move(a));
  plugins_->publish = [this](const std::string &j) { return remote_ && remote_->port() && remote_->publishPlugins(j); };
  for (const auto &m : PluginHost::shellMethods()) {
    ops_[m] = [this, m](yyjson_val *b, Reply reply) {
      if (!plugins_) return reply(err("closing"));
      plugins_->handle(m, J::parse(jtext(b)).value_or(J()), std::move(reply));
    };
  }
}

/** window.rig.plugins: Settings › Plugins shows because of it. */
std::string App::pluginScript() {
  const auto t = readFile(paths_.app / "js" / "plugin-host" / "rig-plugins.js");
  if (!t) log("plugin-host/rig-plugins.js is missing: Settings › Plugins won’t show");
  return t.value_or("");
}

/** Once the page is on its way: the plugins that are on start by themselves, unless Shift is held (safe start). */
void App::launchPlugins() {
  if (!plugins_ || std::exchange(pluginsLaunched_, true)) return;
  plugins_->launch(launch_.selfTest || launch_.noPlugins);
}

}  // namespace rigwin
