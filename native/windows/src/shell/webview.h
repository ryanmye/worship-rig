// The app's one WebView2: made, locked down, and the pipe between the page and the app. UI thread only.
#pragma once
#include "com.h"

#include <WebView2.h>

#include <functional>
#include <map>
#include <string>

#include "files.h"

namespace rigwin {

class WebView {
 public:
  struct Events {
    std::function<void(std::string_view json)> engine;                      // 'E'
    std::function<void(std::string id, yyjson_val *body)> shell;            // 'S'
    std::function<void(const std::string &path, const std::string &range, std::function<void(Response)>)> serve;
    std::function<void(const std::string &url)> external;                   // a link for the browser
    /** Where the files lie that came with the page's call `key` (__rigWin.withFiles); just before `shell`. */
    std::function<void(std::string key, std::vector<fs::path>)> files;
    std::function<void()> committed;                                        // another document is in the page now
    std::function<void(bool ok, const std::string &url, int status)> loaded;
    /** `gone`: the browser itself ended, this object is empty; else only the page did. */
    std::function<void(bool gone, const std::string &what)> failed;
    std::function<void(const std::string &)> log;
  };
  Events on_;

  /** The installed runtime's version, "" = there is none. */
  static std::string runtime();
  /** Makes the browser and loads rig://app/index.html. `done("")` when the page is on its way, else why not. */
  void start(HWND parent, const fs::path &userData, std::string startScript, bool devTools,
             std::function<void(std::string)> done);
  void close();
  /** Pumps messages until the browser process has ended (its storage is on the disk then), at most `ms`. */
  bool waitClosed(DWORD ms);

  bool ready() const { return static_cast<bool>(web_); }
  void load(const std::string &url);
  void resize(const RECT &r);
  void moved();
  void focus();

  void post(const std::string &json);  // {e:…} or {r:…}
  void run(const std::string &js);
  /** `body` is the inside of an async function; answers its value as JSON, or an error. */
  void ask(const std::string &body, unsigned timeoutMs, std::function<void(std::string json, std::string error)> done);
  void askTimer(UINT_PTR id);
  void devtools(const std::string &method, const std::string &params, std::function<void(std::string)> done = {});
  void onDevtools(const wchar_t *event, std::function<void(std::string)> f);
  void screenshot(const fs::path &png, std::function<void(bool)> done);
  DWORD browserPid() const { return pid_; }
  static constexpr UINT_PTR kAskTimer = 0x5000;

 private:
  void made(ICoreWebView2Controller *c, const std::string &script, std::function<void(std::string)> done);
  void lock(bool devTools);
  void listen();
  void message(ICoreWebView2WebMessageReceivedEventArgs *a);
  void request(ICoreWebView2WebResourceRequestedEventArgs *a);
  void say(const std::string &s) { if (on_.log) on_.log(s); }

  struct Ask {
    std::function<void(std::string, std::string)> done;
  };
  HWND parent_ = nullptr;
  Com<ICoreWebView2Environment> env_;
  Com<ICoreWebView2Controller> ctl_;
  Com<ICoreWebView2> web_;
  std::map<UINT_PTR, Ask> asks_;
  UINT_PTR nextAsk_ = 1;
  DWORD pid_ = 0;
  bool devTools_ = false;
};

}  // namespace rigwin
