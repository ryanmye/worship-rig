// One page of a plugin (its hidden one, or its window's), locked down, and the browser all plugins' pages share. The
// Mac's sandbox (RigPluginRunner.swift), built from what WebView2 has; each layer has a row in the self-test:
//
//   - a browser of its own, apart from the app's page: its own processes and folder, and flags that leave it no network
//     (every name resolves to nothing, every connection goes to a proxy that isn't there, WebRTC only through it: UDP
//     has no way out). This holds without any script (row plugins-flags);
//   - each page has a profile of its own, in memory only, so a renderer process of its own (checked; no page runs in a
//     process another page is in); its process is ended if it outlives the page;
//   - the page is rig-plugin://<id>/; every request of any kind is answered here: the plugin's own files, or 403;
//   - the Mac's CSP on every answer;
//   - its one page loads once; no other navigation, window, download, dialog, file panel, permission, outside link;
//   - muted; no web messages, no host objects, no dev tools;
//   - guard.js takes away what reaches past all that, in every frame, before the plugin's code;
//   - the channel to the app is in an isolated world (app/js/native-plugin/channel.js, as on the Mac), over a function
//     that exists in that world only.
#pragma once
#include "com.h"

#include <WebView2.h>

#include <filesystem>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "json.h"

namespace rigwin {

namespace fs = std::filesystem;
using rigplug::J;

extern const char kPluginCsp[];

class PluginPage;

class PluginBrowser {
 public:
  struct Setup {
    fs::path data;  // the browser's folder
    bool devTools = false;
    std::function<void(std::function<void()>)> post;           // the UI thread, outside any browser callback
    std::function<void(int ms, std::function<void()>)> later;
    std::function<void(const std::string &)> log;
  };
  explicit PluginBrowser(Setup s);
  ~PluginBrowser();
  /** The self-test only: pages without guard.js, the CSP and the refused requests, to see what the browser's flags hold
   *  back on their own. */
  bool bare = false;
  bool quietMenus = false;  // the self-test: no right-click menu opens

 private:
  friend class PluginPage;
  using Env = Com<ICoreWebView2Environment>;
  using Made = std::function<void(Com<ICoreWebView2Controller> page, Env by, std::string why)>;
  void make(HWND parent, const std::wstring &profile, int tries, Made done);
  void controller(HWND parent, const std::wstring &profile, int tries, const Made &done);
  void lost() { env_.reset(); }
  /** Its process, to wait for its end: a new browser over the old one's folder begins only then. */
  void runsAs(DWORD pid);
  bool ending() const { return process_ && WaitForSingleObject(process_, 0) == WAIT_TIMEOUT; }

  Setup s_;
  Env env_;  // for the next page; each page keeps the one that made it
  std::vector<std::function<void(std::string why)>> waiting_;
  std::vector<PluginPage *> pages_;
  bool tooOld_ = false;  // decided once: later a missing answer means that the browser is going away
  DWORD pid_ = 0;
  HANDLE process_ = nullptr;
  ULONGLONG waitUntil_ = 0;
};

class PluginPage : public std::enable_shared_from_this<PluginPage> {
 public:
  struct File {
    int status = 200;
    std::string type, body;
  };
  struct Setup {
    std::string id;      // the plugin: its origin's host
    HWND parent = nullptr;
    bool window = false;
    std::string path = "/";
    std::string channel;  // the isolated world's scripts
    std::string page;     // the page world's
    /** An address of the plugin's own, "/x/y.js", percent-decoded. The answer on the UI thread, now or later. */
    std::function<void(const std::string &path, std::function<void(File)>)> serve;
  };
  struct Events {  // each on the UI thread, outside any browser callback; none after close()
    std::function<void(J features)> up;       // what the page has: before anything of the plugin's
    std::function<void(J frame)> frame;       // one of the channel's: {k: 'msg', s} …
    std::function<void()> loaded;             // the page is there, in a process of its own
    std::function<void(std::string)> failed;  // it didn't load, or may not run
    std::function<void()> ended;              // its process is gone
    std::function<void(std::string)> refused; // it tried to go somewhere
    /** In a window: a key before the page has it; true: the page never gets it. In the browser's callback. */
    std::function<bool(UINT key, bool down, bool repeat)> key;
  };

  PluginPage(PluginBrowser &b, Setup s) : b_(b), s_(std::move(s)) {}
  ~PluginPage() { close(); }
  Events on_;

  void open();
  /** Texts for the channel's `in` function, in one go; `taken` once the page has them, or never will. */
  void say(const char *in, const std::vector<std::string> &texts, std::function<void()> taken = {});
  void resize(const RECT &r) { if (ctl_) ctl_->put_Bounds(r); }
  void moved() { if (ctl_) ctl_->NotifyParentWindowPositionChanged(); }
  void focus() { if (ctl_) ctl_->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC); }
  void visible(bool on) { if (ctl_) ctl_->put_IsVisible(on); }
  /** `now`: its process is ended at once if it hangs on, not after two seconds. */
  void close(bool now = false);

  DWORD pid() const { return pid_; }
  /** The process of the browser all plugins share. */
  DWORD browserPid() const {
    UINT32 p = 0;
    if (web_) web_->get_BrowserProcessId(&p);
    return p;
  }
  /** The self-test: JS in the page's own world, its value as JSON. */
  void probe(const std::string &js, std::function<void(std::string)> done);
  void screenshot(const fs::path &png, std::function<void(bool)> done);
  /** The self-test: a DevTools call (Page.crash). */
  void devtools(const std::string &method, const std::string &params) { cdp(method, params); }
  std::string menu;  // the names of what the last right-click menu had, for the self-test

 private:
  void made(Com<ICoreWebView2Controller> c);
  /** "" = locked down, else why the page may not run. */
  std::string lock();
  void listen();
  void scripts();
  void request(ICoreWebView2WebResourceRequestedEventArgs *a);
  void binding(const std::string &json);
  void trimMenu(ICoreWebView2ContextMenuRequestedEventArgs *a);
  void process(int tries);
  void fail(const std::string &why);
  /** Runs f(*this) on the UI thread after the callback, unless the page has been closed. */
  void soon(std::function<void(PluginPage &)> f);
  void cdp(const std::string &method, const std::string &params, std::function<void(bool ok, std::string json)> done = {});
  void onCdp(const wchar_t *event, std::function<void(std::string)> f);
  std::string origin() const { return "rig-plugin://" + s_.id; }

  PluginBrowser &b_;
  Setup s_;
  PluginBrowser::Env env_;
  Com<ICoreWebView2Controller> ctl_;
  Com<ICoreWebView2> web_;
  bool closed_ = false, navigated_ = false, seen_ = false;
  int64_t channel_ = 0;  // the execution context the channel's frames come from
  DWORD pid_ = 0;
  HANDLE process_ = nullptr;
};

}  // namespace rigwin
