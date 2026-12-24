// The Windows app: one window, one page, one engine, and the page's `rigShell` calls. UI thread unless said.
#pragma once
#include "com.h"

#include <atomic>
#include <condition_variable>
#include <deque>
#include <functional>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "bring.h"
#include "desk_win.h"
#include "files.h"
#include "midi_goodbye.h"
#include "remote_shell.h"
#include "update.h"
#include "webview.h"
#include "win_io.h"

namespace rigwin {

class SelfTest;
class PluginHost;

struct Launch {
  bool selfTest = false;   // a child of --self-test: nothing asks, nothing opens, no sound card
  std::string phase;       // main | again | lost | crash | sound | mac | plugins | ambient | ambient-card
  fs::path out;            // the self-test's results
  fs::path root;           // everything the app writes goes under here (the self-test); empty = the normal places
  fs::path macLibrary;     // the self-test: a library exported in the Mac app
  bool devTools = false;   // --dev-tools: F12
  bool hidden = false;     // --hidden: started with Windows
  bool noPlugins = false;  // Shift held, or --no-plugins: none starts by itself
};

/** A thread that does file work, one thing after another. */
class Worker {
 public:
  Worker();
  ~Worker();
  void run(std::function<void()> f);

 private:
  std::mutex m_;
  std::condition_variable cv_;
  std::deque<std::function<void()>> q_;
  bool stop_ = false;
  std::thread t_;
};

class App {
 public:
  using Reply = std::function<void(std::string json)>;
  using Op = std::function<void(yyjson_val *body, Reply reply)>;

  explicit App(Launch l);
  ~App();
  int run(HINSTANCE instance, int show);

  /** Runs `f` on the UI thread, in order, outside any browser callback. Any thread. */
  void post(std::function<void()> f);
  void log(const std::string &s) { log_.line(s); }
  /** Not empty once `run` has ended with an update due: the setup's command line, for `startSetup`. */
  const std::string &setup() const { return setup_; }
  const fs::path &local() const { return paths_.local; }

 private:
  friend class SelfTest;
  static LRESULT CALLBACK proc(HWND h, UINT m, WPARAM w, LPARAM l);
  LRESULT message(UINT m, WPARAM w, LPARAM l);
  void drain();
  /** On the UI thread after `ms`. From the UI thread. */
  void later(int ms, std::function<void()> f);
  bool laterTimer(UINT_PTR id);

  // start
  bool claim();                   // false: the app runs already and has been brought forward
  bool makeWindow(int show);
  bool makeEngine();
  void startPage();
  void scanThenStart();
  void lastCrash();
  void header();

  // page
  void enginePost(std::string_view json);
  static void onEvent(void *self, const char *json, size_t len);  // the engine's control thread
  void flush();
  void pageCommitted();
  void pageFailed(bool gone, const std::string &what);
  void serve(const std::string &path, const std::string &range, std::function<void(Response)> done);
  void shellCall(const std::string &id, yyjson_val *body);
  void tellVisible();
  bool visible() const { return !minimized_ && !hidden_; }
  void awake();                   // the PC stays awake; its screen too, while the window is there
  void menu(const std::string &id);

  // rigShell
  void ops();
  void opBackups();
  void opFiles();
  void opSamples();
  void opPads();
  void opApp();
  void opRemote();
  void opDesk();                  // src/desk/app_desk.cpp, with the next six
  void makeDesk();
  void setTray(bool on);          // Settings: closing the window leaves the app running
  void showMain();
  void hideMain();                // closed with the tray on
  void tellTray();
  std::string trayState();
  void opBring();                 // src/files/app_files.cpp, with the next three
  void bringIn(std::vector<fs::path> from, Reply reply);
  bool askFrom(std::function<bool()> onUi);  // the worker waits for an answer of the person's
  std::string trash(const fs::path &p);      // any thread
  void opPlugins();
  std::string pluginScript();
  void launchPlugins();
  void opUpdates();
  void updateCheckGoesOut();      // the plugins' catalogue is read with it
  std::string info();
  std::string scan();             // worker thread: the My Samples scan's answer
  std::string applyScan(const std::string &answer);
  std::string rootsJson() const;
  void offerBackup();
  void setPads(const fs::path &dir);

  // small things
  std::string details();
  int ask(const std::wstring &title, const std::wstring &text, const std::vector<std::wstring> &buttons,
          bool warning = false);
  bool openPath(const fs::path &p);
  bool reveal(const fs::path &p);
  void openWeb(const std::string &url);
  bool copyText(const std::string &s);
  fs::path saveDialog(const std::string &name);
  fs::path folderDialog(const std::wstring &title);
  void saveSettings();
  void place(int show);
  void rememberPlace();
  void titleBar();
  void closing();
  void quitNow();
  void finish();

  Launch launch_;
  Paths paths_;
  Log log_;
  HINSTANCE instance_ = nullptr;
  HWND hwnd_ = nullptr;
  HANDLE mutex_ = nullptr, running_ = nullptr;
  std::string setup_;
  WebView web_;
  WinIo *io_ = nullptr;
  rig_engine *engine_ = nullptr;
  rig_host host_{};
  std::vector<std::string> keep_;  // strings the engine's config points at
  std::map<std::string, Op> ops_;

  std::mutex qm_;
  std::deque<std::function<void()>> todo_;
  std::mutex em_;
  std::string events_;             // JSON messages joined by ","
  bool flushing_ = false;

  // settings.json
  fs::path pads_;
  RECT rect_{};
  bool maximized_ = false;
  RemoteSettings remoteSettings_;
  bool tray_ = false;

  bool dark_ = true;
  bool minimized_ = false;
  bool hidden_ = false;            // closed, or started without a window: only the icon by the clock is there
  bool placed_ = false;            // the window was on the screen, so its place is worth keeping
  bool closing_ = false;
  bool finished_ = false;
  bool pageLoaded_ = false;
  bool started_ = false;           // the page is on its way (or was)
  DWORD closeWait_ = 6000;
  std::vector<ULONGLONG> failures_;
  std::string staged_;             // the backup latestBackup hands out next
  std::string crashNote_;
  bool offered_ = false;
  bool restored_ = false;          // the remote was looked at once
  int exit_ = 0;

  // what the self-test reads
  SelfTest *test_ = nullptr;
  std::vector<std::string> badHttp_;
  std::vector<std::string> opened_;    // addresses and folders that would have opened
  std::vector<std::string> asked_;     // messages that would have been shown
  std::vector<std::string> pageErrors_;
  fs::path testFolder_;                // the folder and the sounds it picks
  std::vector<fs::path> testSounds_;
  int answer_ = 0;                     // the button the self-test presses
  int activations_ = 0;
  int loads_ = 0;
  int failedPages_ = 0;

  std::map<UINT_PTR, std::function<void()>> later_;
  uint32_t laterSeq_ = 0;
  bool updates_ = true;            // the self-test's Settings › PC › Updates
  bool pluginsLaunched_ = false;
  std::unique_ptr<PluginHost> plugins_;  // from ops() to finish()
  std::unique_ptr<RemoteShell> remote_;  // the phone remote and the page's bus; from ops() to finish()
  std::unique_ptr<Desk> desk_;           // the shortcuts and the icon by the clock; from the window to finish()
  StartEntry startEntry_;
  std::unique_ptr<rigup::Updates> update_;
  std::map<std::string, std::vector<fs::path>> withCall_;  // files that came with a page's call, until it is served
  std::atomic<bool> ending_{false};
  winio::MidiGoodbye goodbye_;
  Worker bring_;   // copies sound packs; `ending_` stops it
  Worker worker_;  // the last member: it ends first, while what its work touches is still there
};

/** Writes crash notes into `dir` from now on, and lets nothing but the note come up when it ends badly. */
void catchCrashes(const fs::path &dir, bool quiet);
std::string windowsVersion();
std::string appVersion();
void startSetup(const std::string &command, const fs::path &local);

}  // namespace rigwin
