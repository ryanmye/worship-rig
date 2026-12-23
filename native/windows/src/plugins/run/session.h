// One run of one plugin (RigPluginPolicy.swift, RigPluginSession): every frame from its page in, what the host must do
// out, in order. All of a plugin's permissions, rates and shapes are decided here, never in its page or in Rig's.
// Plain C++ on an injected clock.
#pragma once
#include <functional>
#include <map>
#include <set>
#include <string>
#include <vector>

#include "run_limits.h"
#include "policy.h"
#include "store.h"

namespace rigplug {

struct Out {
  enum class Do {
    send,           // `value`: this message to the plugin
    end,            // the run is over (`text`: why); `flag`: suspended until Rig restarts. Neither restarts
    ready,          // hello matched and welcome went out
    migrating,      // settings.migrate went out: call migrateTimedOut after Limits::migrateTimeout
    storeSettings,  // `value`: a migration's answer, checked
    act,            // `name` with `value` (args) on the main page; answer with actResult(callId)
    hostCall,       // `name` (a method) with `value`: the feature that has it answers, then `answered(callId)`
    hostResult,     // the plugin's answer to a call of ours: `callId`, `name`, `flag` ok
    status, log, notify,
    storageGet, storageSet,  // `name`: the key; `value` null deletes
    bye,
    refused,        // for the log: `name` what, `text` the code
  };
  Do what;
  J value;
  J callId;
  std::string name, text;
  bool flag = false;
};
using Outs = std::vector<Out>;

class Session {
 public:
  struct Start {
    std::string rigVersion;
    /** Methods a feature answers; the rest of the API's say unknown-method. */
    std::set<std::string> extra;
    J settings;                        // fitted to the manifest; as stored when storedVersion is older
    std::optional<int> storedVersion;  // nullopt: never stored
    J grants = J::obj();
    std::vector<std::string> pastSecrets;
    std::function<J()> soundPack;      // welcome's soundPack, or absent
  };
  Session(std::shared_ptr<const Manifest> m, const Limits &l, Start s);

  /** What the page has of what it must not (openFeatures): asked before anything else is taken. */
  Outs up(const J &features);
  /** channel.js's own refusals since its last report. */
  Outs dropped(int limited, int bad, double now);
  /** One message, as the plugin sent it. */
  Outs message(const std::string &text, double now);

  Outs migrateTimedOut();
  /** The page's answer {ok, ret?, error?}; absent: it never came. */
  Outs actResult(const J &callId, const J &ack);
  void answered(const J &callId);
  Outs handlerRefused(const std::string &code, const std::string &what, double now);
  Outs schemeLimited(double now);

  /** A call of ours: the message to send; its answer comes back as hostResult. */
  J call(const std::string &method, const J &args);
  void forgetCall(const std::string &id) { hostCalls_.erase(id); }

  J ping(double now);
  bool pongOverdue(double now) const { return pingAt_ >= 0 && now - pingAt_ >= l_.pongTimeout; }
  void stopSent() { stopping_ = true; }

  // events: the message to send, or absent when the run isn't up, is stopping, or may not hear it
  J settingsChanged(const J &fitted);
  J event(const char *permission, const std::string &name, const J &data) const;
  J surroundEvent(const std::string &mode) const;
  J packEvent(const J &data) const;
  J instrumentsEvent() const;
  J keysEvent(const std::string &name, const J &data) const;
  J panelInput(const std::string &item, const J &value, double now);
  /** A phone's input: an item of its card, while the button is still what the phone showed. Never the person's own act
   *  here, so window.open and its like stay shut. */
  J phoneInput(const std::string &item, const J &value, const J &seen, double now);
  J panelShown(bool shown) const { return event("panel", "panel.shown", J::obj({{"shown", shown}})); }
  /** The user used its panel (window.open works for a moment), or clicked or typed in its window. */
  void userInput(double now) { if (up_()) lastUser_ = now; }
  void windowInput(double now) { if (up_()) lastWindow_ = now; }

  J ok(const J &id, const J &value) const { return J::obj({{"v", 1}, {"t", "result"}, {"id", id}, {"ok", true}, {"value", value.none() ? J(nullptr) : value}}); }
  static J error(const J &id, const std::string &code, const std::string &message);
  /** A message as it goes on the wire; "" when it can't go (`note` says why). An answer that is too long says so. */
  std::string wire(const J &m, std::string &note) const;

  bool helloed() const { return helloed_; }
  const PanelModel &panel() const { return panel_; }
  const J &settings() const { return settings_; }
  const J &lastStatus() const { return status_; }
  const std::vector<std::string> &secrets() const { return secrets_; }
  const Manifest &manifest() const { return *m_; }

  /** A remote-host ack's or the page's error as the plugin gets it. */
  static std::string errorCode(const std::string &s);

 private:
  using D = Out::Do;
  bool up_() const { return welcomed_ && !stopping_ && !ended_; }
  Outs hello(const J &m, double now);
  Outs welcome();
  Outs result(const J &m, double now);
  Outs callIn(const J &m, double now);
  std::optional<Outs> gate(const J &id, const std::string &method, const J &a, double now);
  Outs act(const J &id, const J &a, double now);
  Outs refuse(const J &id, const std::string &method, const Error &e);
  Outs over(const J &id, const std::string &method, double now);
  Outs denied(const J &id, const std::string &what, double now);
  Outs misbehaved(const std::string &what, const std::string &code, double now, int n = 1);
  Outs limited(double now, int n = 1);
  bool takeInput(double now);
  void holdSecrets();
  std::string shown(const std::string &s, int max) const;
  Outs one(D what, const std::string &name, const std::string &text, bool flag = false) const {
    return {Out{what, {}, {}, name, text, flag}};
  }
  Out send(J m) const { return {D::send, std::move(m), {}, "", "", false}; }

  std::shared_ptr<const Manifest> m_;
  Limits l_;
  Start s_;
  J settings_;
  J status_;
  std::vector<std::string> secrets_;
  PanelModel panel_;
  bool checked_ = false, helloed_ = false, welcomed_ = false, ended_ = false, stopping_ = false, migrating_ = false;
  std::map<std::string, Bucket> buckets_;
  EventWindow bad_, denied_, limited_;
  std::map<std::string, std::string> hostCalls_;  // id -> method, waiting for the plugin
  std::set<std::string> calls_;                   // the plugin's, waiting for us (by type and value)
  int64_t hostSeq_ = 0, pingN_ = 0;
  double pingAt_ = -1, lastUser_ = -1, lastWindow_ = -1, lastNotify_ = -1;
};

}  // namespace rigplug
