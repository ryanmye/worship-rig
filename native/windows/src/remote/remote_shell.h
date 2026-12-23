// The phone remote's place in the Windows app, and the bus the page shows its state on: RigBus.swift's rules. The server,
// the pairing, the levels and Lock are rig_hostkit's (rig_remote.h, rig_bus.h); this passes messages along and keeps the
// settings. No window code, so it is tested on any system.
//
//   page rig.busPublish(json) --> rig_bus_check_state --> last state --> the server (and the tray)
//   phone --Wi-Fi--> the server's thread --post--> UI thread --> page __rigShell.bus(json)
//   Full remote: the server --> UI thread, the level read again --> page __rigShell.remoteV2(from, msg);
//                page remotePublish / remoteReply --> the server
//
// UI thread only, but for what the server calls, which goes through `post`.
#pragma once
#include <chrono>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "json.h"

typedef struct rig_remote rig_remote;

namespace rigwin {

/** settings.json "remote". All of it is this PC's, not the songs'. */
struct RemoteSettings {
  bool on = false;
  bool full = false;
  bool phonesCanApprove = true;

  static RemoteSettings from(const rigplug::J &j);  // absent or odd fields: as above
  rigplug::J json() const;
};

struct RemoteHooks {
  std::function<void(std::function<void()>)> post;          // runs on the UI thread, later, in order; any thread calls it
  std::function<void(const std::string &js)> run;           // in the page
  std::function<void(const std::string &)> log;
  std::function<void(const RemoteSettings &)> save;         // a setting changed; not called by the self-test
  std::function<void(const std::string &json)> plugin;      // a phone's message about a plugin's card (rig_remote_plugin_fn)
  std::function<void()> pluginsChanged;                     // the server started or stopped: publishPlugins again
  std::function<void(const std::string &json)> state;       // the page's state changed (the tray); "" = the page went
  std::function<void()> openMain;                           // a command from the tray: show the window
  std::function<void(int port, std::function<void(std::string, std::string)>)> look;  // Windows: may phones come in?
  std::string appDir;                                       // the folder with remote/index.html, UTF-8
  std::string build;                                        // names the full page's files, changes with every build
};

class RemoteShell {
 public:
  RemoteShell(RemoteHooks hooks, RemoteSettings settings);
  ~RemoteShell();  // stops the server
  RemoteShell(const RemoteShell &) = delete;
  RemoteShell &operator=(const RemoteShell &) = delete;

  /** The calls of 40-bus.js this answers. */
  static const std::vector<std::string> &methods();
  /** The answer as JSON text. */
  std::string call(const std::string &method, const rigplug::J &body);

  /** Once at the start: on again if Settings left it on. */
  void restore();
  void stop();

  /** Another document is in the page, or its process ended: its state is not the truth any more. */
  void pageGone();
  /** Windows was locked or unlocked. Until the first call it counts as unlocked. */
  void screenLocked(bool on);

  /** What phones may see of the plugins that play (rig_remote_publish_plugins). false = refused, or the remote is off. */
  bool publishPlugins(const std::string &json);
  /** The port while it listens, else 0: a plugin's own network never reaches it. */
  int port() const { return port_; }
  const RemoteSettings &settings() const { return set_; }

  /** The page's last state, "" = none. */
  const std::string &lastState() const { return state_; }
  /** A command from the tray or a shortcut: checked, then to the page. "" = sent, else why not. */
  std::string localCommand(const std::string &json);

  /** The server's own answer plus what Settings needs besides (fullRemote, screenLocked, phonesCanApprove, network). */
  rigplug::J info() const;

 private:
  std::string setOn(bool on);  // "" or why not
  std::string setFull(bool on);
  std::string decide(const std::string &method, const rigplug::J &body);
  void later(std::function<void()> f);
  void deliver(const std::string &json);
  void deliverV2(const std::string &from, const std::string &msg);
  void tellInfo();
  void pushTiers(const rigplug::J &info);
  void lookAround();
  void say(const std::string &s) const {
    if (h_.log) h_.log("remote: " + s);
  }
  void changed() {
    if (h_.save) h_.save(set_);
  }

  struct Life {  // what the server's thread holds: it may call while this object goes
    RemoteShell *self;
    std::function<void(std::function<void()>)> post;
  };
  static void onCommand(void *ctx, const char *json);
  static void onInfo(void *ctx);
  static void onV2(void *ctx, const char *from, const char *msg);
  static void onPlugin(void *ctx, const char *json);

  RemoteHooks h_;
  RemoteSettings set_;
  std::shared_ptr<Life> life_;
  rig_remote *remote_ = nullptr;
  bool running_ = false, fullStarted_ = false, locked_ = false;
  int port_ = 0;
  std::string state_;
  using Clock = std::chrono::steady_clock;
  Clock::time_point lookedAt_{};
  std::string firewall_, network_;  // of the last look
};

/** `%s` of `rig_version_string` between its brackets, 7 characters at most; "" when it has none. */
std::string coreSha(const std::string &version);
/** A name the full page's files can be kept under for a year: version-sha, or the version, or "dev". */
std::string remoteBuildId(const std::string &appVersion, const std::string &coreVersion);

}  // namespace rigwin
