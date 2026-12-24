// The plugins that run now, and what they may do (the Mac's RigPlugins with RigPluginPlay, Sounds, Panels, Windows,
// Songs, Setlist, Surround, Hearing, Integrations). What is installed and allowed is the store's (../store/store.h).
//
//   a plugin's page ─▶ Runner ─▶ Session (every rule) ─▶ PluginHost::call ─▶ the app's page (window.__rigShell.plugin*,
//                                                             the same functions as on the Mac) or the engine
//   the app's page ─▶ rigShell plugin* ─▶ PluginHost::handle ─▶ an event to the plugin whose run it is about
//
// `from` in every call to the app's page is made here, never taken from a plugin's message. UI thread.
#pragma once
#include <deque>
#include <map>
#include <memory>
#include <set>
#include <string>
#include <thread>

#include "cards.h"
#include "net_broker.h"
#include "page.h"
#include "runner.h"
#include "store.h"
#include "user_sounds.h"

namespace rigwin {

class PluginWindow;

class PluginHost final : public rigplug::Runs {
 public:
  struct App {
    HINSTANCE instance = nullptr;
    HWND window = nullptr;
    fs::path files, browserData;  // the app's page files; the folder of the plugins' browser
    bool devTools = false;
    bool unseen = false;  // the self-test: windows nobody sees
    std::function<void(const std::string &json)> engine;
    std::function<void(const std::string &id)> menu;  // panic, nextSong, prevSong
    std::function<void(std::function<void(std::vector<fs::path>)>)> pickSounds;
    std::function<int()> remotePort;  // the phone remote's, 0 while it is off: no plugin reaches it
  };
  using Answer = std::function<void(const rigplug::Result<J> &)>;
  using Reply = std::function<void(std::string json)>;

  PluginHost(rigplug::Services s, App a);
  ~PluginHost() override;

  /** The rigShell methods of both halves. */
  static const std::set<std::string> &shellMethods();
  void handle(const std::string &method, const J &body, Reply reply);
  void launch(bool safeStart) { store_->launch(safeStart); }
  /** Another document is in the app's page: what it held for plugins went with it. */
  void pageReloaded();
  /** The phones' cards of the plugins that play (src/remote): `publish` sends what they may see, false = no remote. */
  std::function<bool(const std::string &json)> publish;
  void phone(const std::string &json);
  /** The remote's server started or stopped: it knows nothing yet, and no phone has a card open. */
  void remoteChanged();
  /** The PC goes to sleep, or woke: phones that show a plugin say so instead of a lost connection. */
  void asleep(bool on);
  /** Worship Rig's own window closed (it may live on by the clock): the plugins' windows go with it. */
  void closeWindows();
  /** Everything stops now; the app closes. */
  void quit();

  // ---- Runs, for the store
  rigplug::RunView view(const std::string &id) override;
  std::string start(const rigplug::Installed &p, bool byUser) override;
  void stop(const std::string &id, const std::string &reason, std::function<void()> done) override;
  void forget(const std::string &id) override;
  bool live(const std::string &id) override;
  bool changing(const std::string &id) override;
  bool busy(const std::string &id) override;
  bool paused() override { return paused_; }
  void settingsChanged(const std::string &id, const J &all) override;
  void packChanged(const std::string &id, const std::string &json) override;
  void instrumentsChanged() override;
  void listChanged() override;

  // ---- for the runners and windows
  rigplug::Plugins &plugins() { return *store_; }
  const rigplug::Services &services() const { return s_; }
  const App &app() const { return a_; }
  bool unseen() const { return a_.unseen && !shown; }
  bool shown = false;  // the self-test: this window is really there, for real keys and clicks
  PluginBrowser &browser() { return browser_; }
  const std::set<std::string> &methods() const { return methods_; }
  void call(Runner &r, const std::string &method, const J &args, Answer done);
  void act(Runner &r, int64_t n, const std::string &name, const J &args, std::function<void(J ack)> done);
  void answered(Runner &r, const std::string &callId, const std::string &method, bool ok);
  void notify(Runner &r, const std::string &text);
  void runEvent(Runner &r, const std::string &what);
  void windowGone(PluginWindow *w, const std::string &reason);
  void log(const std::string &s) { if (s_.log) s_.log(s); }
  std::string script(const char *file, const std::string &before);
  /** Files are read and hashed on one thread, sounds decoded on another. */
  void fileWork(std::function<void()> f);
  void soundWork(std::function<void()> f);
  int64_t nextRun() { return ++lastRun_; }
  double now() const;
  static double wallMs();
  std::shared_ptr<Runner> runner(const std::string &id) const;
  PluginWindow *window(const std::string &id) const;

  rigplug::Limits limits;
  std::map<std::string, int> stats;  // for the self-test

 private:
  class Work;
  struct Mine {  // what one run has here
    int64_t run = 0;
    std::set<std::string> topics;
    std::map<std::string, double> last;  // when each topic last went out
    std::set<std::string> due;
    rigplug::Bucket presses{rigplug::Rate{5, 5}};
    std::set<std::string> invokes;
    std::shared_ptr<rigplug::net::Broker> net;  // made by its first net.* call
  };
  struct Playing {
    int64_t run = 0;
    std::set<std::string> ids;
  };
  using Method = void (PluginHost::*)(Runner &, const std::string &, const J &, const Answer &);

  /** window.__rigShell[fn](from, req): its answer, null when the page has no such function, absent when none came. */
  void page(const std::string &fn, J from, J req, std::function<void(J)> done);
  void tell(const std::string &fn, J args) { s_.page(fn, args.dump()); }
  J from(Runner &r, bool withUnder = false);
  void event(Runner &r, const std::string &name, const J &data);
  std::function<void(J)> outcome(const std::string &method, const char *value, const Answer &done);

  void play(Runner &r, const std::string &m, const J &a, const Answer &done);
  void playEvent(const J &b, const Reply &reply);
  void library(Runner &r, const std::string &m, const J &a, const Answer &done);  // songs, setlists
  void around(Runner &r, const std::string &m, const J &a, const Answer &done);
  void keys(Runner &r, const std::string &m, const J &a, const Answer &done);
  void state(Runner &r, const std::string &m, const J &a, const Answer &done);
  void panel(Runner &r, const std::string &m, const J &a, const Answer &done);
  void windows(Runner &r, const std::string &m, const J &a, const Answer &done);
  void pack(Runner &r, const std::string &m, const J &a, const Answer &done);
  void sound(Runner &r, const std::string &m, const J &a, const Answer &done);
  void network(Runner &r, const std::string &m, const J &a, const Answer &done);

  Mine &mine(Runner &r);
  void rewatch(std::function<void()> then);
  void offer(const std::shared_ptr<Runner> &r, const std::string &topic);
  void emit(Runner &r, const std::string &topic);
  J invoke(const std::string &id, const std::string &name);
  J tabs();
  void pushTabs();
  J tab(const rigplug::Installed &p);
  bool input(const std::string &id, const std::string &item, const J &value);
  bool isShown(const std::string &id) const;
  void showing(const std::string &id, const std::function<void()> &change);
  void sounding(const std::string &id, const std::string &why);
  void phonesAble(const std::vector<rigplug::Installed> &all);
  void phonesOpen(const std::vector<std::string> &ids);
  void phonesChanged();
  void publishPhones();
  bool phoneSaid(const J &m);
  std::string openWindow(const std::string &id);
  void setPlayUnder(const std::string &id, bool on);

  std::shared_ptr<rigplug::UserSounds> sounds(const std::string &id);
  void playSound(Runner &r, const std::string &id, const J &a, const Answer &done);
  void changeSound(Runner &r, const std::string &m, const std::string &id, const J &a, const Answer &done);
  void soundEvent(const J &b, const Reply &reply);
  void endSounds(Runner &r);
  void addSounds(const std::string &id, std::function<void(J)> done);
  void removeSound(const std::string &id, const std::string &sound, std::function<void(bool)> done);
  void listSounds(const rigplug::Installed &p, bool credits, std::function<void(J)> done);
  void soundsChanged(const std::string &id);

  rigplug::Services s_;
  App a_;
  PluginBrowser browser_;
  std::map<std::string, Method> table_;
  std::set<std::string> methods_;
  std::map<std::string, std::string> scripts_;
  std::map<std::string, std::shared_ptr<Runner>> runners_;
  std::map<std::string, std::unique_ptr<PluginWindow>> windows_;
  std::map<std::string, rigplug::EventWindow> windowCrashes_;
  bool paused_ = false, quitting_ = false;
  int64_t lastRun_;

  rigplug::PlayRuns plays_;
  std::map<std::string, Playing> playing_;
  std::map<std::string, int64_t> hearing_;
  std::shared_ptr<rigplug::net::Hub> net_;
  std::map<std::string, Mine> mine_;
  std::set<std::string> watched_;
  std::map<std::string, J> latest_;
  std::vector<std::function<void()>> watchWaiting_;
  bool watchRetry_ = false;
  std::string surround_;
  std::map<std::string, bool> panelShown_;
  std::string tabsSent_;
  bool tabsPending_ = false;
  rigplug::cards::Phones phones_;
  std::string phonesSent_;
  bool phonesPending_ = false;
  bool picking_ = false;

  std::unique_ptr<Work> files_, decoding_;
  std::unique_ptr<rigplug::Plugins> store_;  // the last: it goes first
};

}  // namespace rigwin
