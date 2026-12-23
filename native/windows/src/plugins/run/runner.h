// One code plugin in its hidden page (RigPluginRunner.swift): start, supervise, restart after a crash, stop. The page is
// page.h's, every rule about its messages session.h's. UI thread.
#pragma once
#include <deque>
#include <memory>
#include <string>
#include <vector>

#include "page.h"
#include "session.h"

namespace rigwin {

class PluginHost;

class Runner : public std::enable_shared_from_this<Runner> {
 public:
  enum class State { stopped, starting, running, stopping, restarting, failed, suspended };
  static const char *name(State s);
  struct Line {
    double at;  // ms since 1970
    std::string level, text;
  };

  Runner(PluginHost &h, rigplug::Installed p);

  /** `user`: the person's own start, which forgets the crashes. A suspension lasts until Worship Rig restarts. */
  void start(bool user);
  void stop(const std::string &reason, std::function<void()> done = {});
  /** At once, without the plugin's two seconds: Worship Rig closes. */
  void stopNow();
  void whenStopped(std::function<void()> f);

  void deliver(const J &message);
  /** One already checked and written; `taken` when the page has it or never will. */
  void deliverText(const std::string &text, std::function<void()> taken);
  void settingsChanged(const J &all);
  /** Its window crashed too often: as its own third crash. */
  void windowCrashLoop(int n);
  void schemeLimited();
  /** Rate-limited or refused by a feature: counts as the session's own. */
  void refusedBy(const std::string &code, const std::string &what);

  const std::string &id() const { return plugin_.id(); }
  const rigplug::Installed &plugin() const { return plugin_; }
  const rigplug::Manifest &manifest() const { return *plugin_.manifest; }
  std::string shownName() const;
  State state() const { return state_; }
  bool running() const { return state_ == State::running && session_; }
  bool live() const { return state_ == State::starting || state_ == State::running || state_ == State::restarting; }
  const std::string &reason() const { return reason_; }
  bool crashStopped() const { return crashStopped_; }
  const std::deque<Line> &logs() const { return logs_; }
  rigplug::Session *session() { return session_.get(); }
  /** This page's number; never the same twice, over all plugins. */
  int64_t run() const { return run_; }
  double now() const;
  PluginPage *page() { return page_.get(); }

  struct Seen {  // for the self-test
    int starts = 0, readies = 0, crashes = 0, drops = 0;
    std::vector<std::string> refused, served;
    std::map<std::string, int> codes;
    J up;
  } seen;

 private:
  void setState(State s, const std::string &event);
  void open();
  void apply(rigplug::Outs outs);
  void hostCall(const rigplug::Out &o);
  void act(const rigplug::Out &o);
  void log(const std::string &level, const std::string &text);
  void ping();
  void after(double sec, std::function<void()> f);
  void dropped(const std::string &why);
  void failed(const std::string &why);
  void end(const std::string &why, bool suspend);
  void close(bool now = false);
  void settle();
  void flush();

  PluginHost &host_;
  rigplug::Installed plugin_;
  rigplug::Limits limits_;
  rigplug::CrashPolicy crash_;
  std::unique_ptr<rigplug::Session> session_;
  std::shared_ptr<PluginPage> page_;
  State state_ = State::stopped;
  std::string reason_;
  bool crashStopped_ = false;
  int gen_ = 0;  // one higher for each page: what waits for an older one does nothing
  int64_t run_ = 0, acts_ = 0;
  std::vector<std::function<void()>> waiters_;
  std::vector<std::string> outbox_, secrets_;
  std::deque<Line> logs_;
};

/** The plugin's own files for a page of it, with the Mac's limits. */
class PluginFiles : public std::enable_shared_from_this<PluginFiles> {
 public:
  PluginFiles(PluginHost &h, const rigplug::Installed &p, const rigplug::Limits &l, bool window)
      : host_(h), plugin_(p), gate_(l), window_(window) {}
  void serve(const std::string &path, std::function<void(PluginPage::File)> done);
  std::function<void()> limited;
  std::function<void(const std::string &)> served;

 private:
  PluginHost &host_;
  rigplug::Installed plugin_;
  rigplug::SchemeGate gate_;
  bool window_;
};

}  // namespace rigwin
