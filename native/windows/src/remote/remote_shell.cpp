#include "remote_shell.h"

#include <rig/rig_bus.h>
#include <rig/rig_remote.h>

#include <algorithm>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <iterator>

namespace rigwin {

using rigplug::J;

namespace {

std::string take(char *s) {
  std::string r = s ? s : "";
  rig_hostkit_free(s);
  return r;
}

/** "" = the page's state is one. */
std::string stateWrong(const std::string &json) {
  char *why = nullptr;
  if (rig_bus_check_state(json.data(), json.size(), &why) == 0) return {};
  const std::string s = take(why);
  return s.empty() ? "invalid" : s;
}

std::string error(const std::string &why) { return J::obj({{"error", why}}).dump(); }

std::string shellCall(const char *fn, const std::string &args) {
  const std::string f = std::string("window.__rigShell.") + fn;
  return "window.__rigShell&&" + f + "&&" + f + "(" + args + ");";
}

// D52: control < charts < trusted
int rankOf(const std::string &tier) { return tier == "trusted" ? 3 : tier == "charts" ? 2 : 1; }
const char *tierOf(int rank) { return rank >= 3 ? "trusted" : rank == 2 ? "charts" : "control"; }
/** rig_remote_v2_tier's number (0 is gone, and asked for before). */
int rankOfNumber(int n) { return n == 2 ? 3 : n == 3 ? 2 : 1; }

bool buildId(const std::string &s) {
  return !s.empty() && s.size() <= 32 && s[0] != '.' && std::all_of(s.begin(), s.end(), [](char c) {
    return (c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c == '.' || c == '_' || c == '-';
  });
}

std::string fileText(const std::string &utf8) {
  std::ifstream f(std::filesystem::path(std::u8string(utf8.begin(), utf8.end())), std::ios::binary);
  return {std::istreambuf_iterator<char>(f), {}};
}

}  // namespace

std::string coreSha(const std::string &v) {
  const std::size_t a = v.rfind('('), b = v.rfind(')');
  if (a == std::string::npos || b == std::string::npos || b < a) return {};
  const std::string s = v.substr(a + 1, b - a - 1);
  return s == "nogit" ? "" : s.substr(0, 7);
}

std::string remoteBuildId(const std::string &app, const std::string &core) {
  const std::string sha = coreSha(core);
  if (!sha.empty() && buildId(app + "-" + sha)) return app + "-" + sha;
  return buildId(app) ? app : "dev";
}

RemoteSettings RemoteSettings::from(const J &j) {
  RemoteSettings s;
  s.on = j["on"].yes();
  s.full = j["full"].yes();
  s.phonesCanApprove = !j["phonesCanApprove"].isBool() || j["phonesCanApprove"].yes();
  return s;
}

J RemoteSettings::json() const { return J::obj({{"on", on}, {"full", full}, {"phonesCanApprove", phonesCanApprove}}); }

RemoteShell::RemoteShell(RemoteHooks hooks, RemoteSettings settings)
    : h_(std::move(hooks)), set_(settings), life_(std::make_shared<Life>(Life{this, h_.post})) {}

RemoteShell::~RemoteShell() {
  if (remote_) rig_remote_destroy(remote_);  // joins its thread: nothing calls in after this
  life_->self = nullptr;                     // what was posted before finds nobody
}

const std::vector<std::string> &RemoteShell::methods() {
  static const std::vector<std::string> m = {
      "busPublish",       "remoteInfo",       "remoteSetEnabled", "remoteNewCode",       "remoteForgetAll",
      "remoteSetFull",    "remoteAllow",      "remoteDeny",       "remoteSetControl",    "remoteRemove",
      "remoteRemovePairing", "remotePublish", "remoteReply",      "remoteAllowScope",    "remoteSetCharts",
      "remoteSetPhonesCanApprove"};
  return m;
}

void RemoteShell::later(std::function<void()> f) {
  h_.post([life = life_, f = std::move(f)] {
    if (life->self) f();
  });
}

// ---- from the server's thread

void RemoteShell::onCommand(void *ctx, const char *json) {
  auto *l = static_cast<Life *>(ctx);
  l->self->later([self = l->self, s = std::string(json ? json : "")] { self->deliver(s); });
}
void RemoteShell::onInfo(void *ctx) {
  auto *l = static_cast<Life *>(ctx);
  l->self->later([self = l->self] { self->tellInfo(); });
}
void RemoteShell::onV2(void *ctx, const char *from, const char *msg) {
  auto *l = static_cast<Life *>(ctx);
  l->self->later([self = l->self, f = std::string(from ? from : ""), m = std::string(msg ? msg : "")] {
    self->deliverV2(f, m);
  });
}
void RemoteShell::onPlugin(void *ctx, const char *json) {
  auto *l = static_cast<Life *>(ctx);
  l->self->later([self = l->self, s = std::string(json ? json : "")] {
    if (self->running_ && self->h_.plugin) self->h_.plugin(s);
  });
}

// ---- to the page

void RemoteShell::deliver(const std::string &json) { h_.run(shellCall("bus", rigplug::quoted(json))); }

/** The device's level is read again here, the last place before the page: one that was removed meanwhile is dropped, one
 *  that was lowered goes at its level now, never above what the server stamped. */
void RemoteShell::deliverV2(const std::string &fromText, const std::string &msg) {
  if (!remote_ || !fullStarted_) return;
  auto from = J::parse(fromText);
  if (!from || !from->isObj()) return;
  const J device = (*from)["device"];
  if (device.isStr()) {
    const int now = rig_remote_v2_tier(remote_, device.str().c_str());
    if (!now) return;
    const std::string stamped = (*from)["tier"].isStr() ? (*from)["tier"].str() : "control";
    from->set("tier", tierOf(std::min(rankOf(stamped), rankOfNumber(now))));
    from->set("now", tierOf(rankOfNumber(now)));
  }
  h_.run(shellCall("remoteV2", rigplug::quoted(from->dump()) + ", " + rigplug::quoted(msg)));
}

/** The levels first, then what Settings shows, so that no message is judged by an older list than Settings has. */
void RemoteShell::tellInfo() {
  if (!remote_) return;
  const J i = info();
  pushTiers(i);
  h_.run(shellCall("remoteInfo", rigplug::quoted(i.dump())));
}

void RemoteShell::pushTiers(const J &i) {
  J map = J::obj();
  for (const J &d : i["devices"].items())
    if (d["id"].isStr() && d["tier"].isStr()) map.set(d["id"].str(), d["tier"]);
  h_.run(shellCall("remoteTiers", rigplug::quoted(map.dump())));
}

J RemoteShell::info() const {
  J o = J::obj({{"on", false}});
  if (remote_) {
    if (auto p = J::parse(take(rig_remote_info_json(remote_))); p && p->isObj()) o = std::move(*p);
  }
  o.set("fullRemote", set_.full);
  o.set("screenLocked", locked_);
  if (!o.has("phonesCanApprove")) o.set("phonesCanApprove", set_.phonesCanApprove);
  if (running_ && !firewall_.empty()) o.set("firewall", firewall_);
  if (running_ && !network_.empty()) o.set("network", network_);
  return o;
}

// ---- the page's calls

std::string RemoteShell::call(const std::string &m, const J &b) {
  if (m == "busPublish") {
    if (!b["json"].isStr()) return error("expected a JSON string");
    const std::string &json = b["json"].str();
    if (const std::string why = stateWrong(json); !why.empty()) return error(why);
    const bool news = json != state_;
    state_ = json;
    if (remote_) rig_remote_publish_state(remote_, json.data(), json.size());
    if (news && h_.state) h_.state(json);
    return "{\"ok\":true}";
  }
  if (m == "remoteInfo") {  // Settings is looking: has the person answered Windows' question meanwhile?
    if (running_ && firewall_ != "allowed" && Clock::now() - lookedAt_ > std::chrono::seconds(4)) lookAround();
    return info().dump();
  }
  if (m == "remoteSetEnabled") {
    const std::string why = setOn(b["on"].yes());
    return why.empty() ? info().dump() : error(why);
  }
  if (m == "remoteNewCode" || m == "remoteForgetAll") {
    if (remote_) (m == "remoteNewCode" ? rig_remote_new_code : rig_remote_forget_all)(remote_);
    return info().dump();
  }
  if (m == "remoteSetFull") {
    const std::string why = setFull(b["on"].yes());
    return why.empty() ? info().dump() : error(why);
  }
  if (m == "remoteSetPhonesCanApprove") {
    set_.phonesCanApprove = b["on"].yes();
    changed();
    if (remote_) rig_remote_set_phones_can_approve(remote_, set_.phonesCanApprove ? 1 : 0);
    later([this] { tellInfo(); });
    return info().dump();
  }
  if (m == "remotePublish" || m == "remoteReply") {
    const bool one = m == "remoteReply";
    if (!b["json"].isStr() || (one && !b["device"].isStr()))
      return error(one ? "expected device and json" : "expected a JSON string");
    const std::string &json = b["json"].str();
    bool ok = false;
    if (remote_ && fullStarted_)
      ok = one ? rig_remote_v2_reply(remote_, b["device"].str().c_str(), json.data(), json.size()) == 1
               : rig_remote_v2_publish(remote_, json.data(), json.size()) == 1;
    return J::obj({{"ok", ok}}).dump();
  }
  const auto &all = methods();
  return std::find(all.begin(), all.end(), m) == all.end() ? error("not available here") : decide(m, b);
}

/** Settings' buttons on a request, a device or a pairing. `ok` false: the server refused (a stale card, a check number
 *  that isn't the request's, a second decision within a second). */
std::string RemoteShell::decide(const std::string &m, const J &b) {
  const std::string id = b["device"].isStr() ? b["device"].str() : b["id"].str();
  if (!remote_ || id.empty()) return error("the remote is off");
  int done = 0;
  if (m == "remoteAllow" || m == "remoteAllowScope") {
    if (!b["check"].isNum()) return error("expected a check number");
    const int check = static_cast<int>(std::clamp(b["check"].num(), -1.0, 1e9));
    const std::string &scope = b["scope"].str();
    if (m == "remoteAllow") {
      done = rig_remote_allow(remote_, id.c_str(), check);
    } else if (scope != "charts" && scope != "full") {
      return error("expected a scope");
    } else {
      done = rig_remote_allow_scope(remote_, id.c_str(), check, scope.c_str());
    }
  } else if (m == "remoteDeny") {
    done = rig_remote_deny(remote_, id.c_str());
  } else if (m == "remoteSetControl") {
    done = rig_remote_set_control(remote_, id.c_str());
  } else if (m == "remoteRemove") {
    done = rig_remote_remove(remote_, id.c_str());
  } else if (m == "remoteSetCharts") {
    done = rig_remote_set_charts(remote_, id.c_str());
  } else {
    done = rig_remote_remove_pairing(remote_, id.c_str());
  }
  J o = info();
  pushTiers(o);
  o.set("ok", done == 1);
  return o.dump();
}

// ---- on and off

void RemoteShell::restore() {
  if (!set_.on) return;
  const std::string why = setOn(true);
  if (!why.empty()) say("not on again: " + why);
}

void RemoteShell::stop() {
  if (remote_) rig_remote_stop(remote_);
  running_ = fullStarted_ = false;
  port_ = 0;
  firewall_.clear();
  network_.clear();
}

std::string RemoteShell::setOn(bool on) {
  if (set_.on != on) {
    set_.on = on;
    changed();
  }
  if (!on) {
    const bool was = running_;
    stop();
    if (was) say("off");
    if (h_.pluginsChanged) h_.pluginsChanged();
    later([this] { tellInfo(); });
    return {};
  }
  if (!remote_) remote_ = rig_remote_create(onCommand, onInfo, life_.get());
  if (!remote_) return "out of memory";
  bool again = false;
  if (running_ && fullStarted_ != set_.full) {  // a running server keeps its kind: every pairing ends, phones pair again
    stop();
    again = true;
  }
  const bool fresh = !running_;
  if (fresh) {
    rig_remote_set_plugins(remote_, onPlugin, life_.get());
    if (rig_remote_set_v2(remote_, set_.full ? 1 : 0, onV2, life_.get()) != 1) say("the full remote was refused");
    if (rig_remote_set_static(remote_, h_.appDir.c_str(), h_.build.c_str()) != 1)
      say("the full page's files were refused (" + h_.build + ")");
  }
  const std::string page = fileText(h_.appDir + "/remote/index.html");
  if (page.empty()) return "the remote page is missing from the app";
  rig_remote_set_page(remote_, page.data(), page.size());
  char *e = nullptr;
  const int port = rig_remote_start(remote_, 0, &e);
  const std::string why = take(e);
  if (port < 0) {
    running_ = fullStarted_ = false;
    port_ = 0;
    later([this] { tellInfo(); });
    say("can't start: " + why);
    if (again) return "the remote stopped to switch Full remote and could not start again (" + why + ")";
    set_.on = false;  // the switch shows what is; a failed change of kind keeps it on, for the next start of the app
    changed();
    return why.empty() ? "could not start" : why;
  }
  running_ = true;
  fullStarted_ = set_.full;
  port_ = port;
  rig_remote_set_screen_locked(remote_, locked_ ? 1 : 0);
  rig_remote_set_phones_can_approve(remote_, set_.phonesCanApprove ? 1 : 0);
  if (!state_.empty()) rig_remote_publish_state(remote_, state_.data(), state_.size());
  if (fresh) {
    say("on, port " + std::to_string(port) + (fullStarted_ ? ", full" : ""));
    if (h_.pluginsChanged) h_.pluginsChanged();
    lookAround();
  }
  later([this] { tellInfo(); });
  return {};
}

std::string RemoteShell::setFull(bool on) {
  if (set_.full != on) {
    set_.full = on;
    changed();
  }
  if (running_) return setOn(true);
  later([this] { tellInfo(); });
  return {};
}

/** Does Windows let phones in? Asked off the UI thread; Settings shows it when it doesn't. */
void RemoteShell::lookAround() {
  lookedAt_ = Clock::now();
  if (!h_.look) return;
  h_.look(port_, [life = life_](std::string firewall, std::string network) {
    life->post([life, firewall, network] {
      if (!life->self) return;
      RemoteShell &r = *life->self;
      if (r.firewall_ == firewall && r.network_ == network) return;
      r.firewall_ = firewall;
      r.network_ = network;
      r.say("firewall " + firewall + ", network " + network);
      r.tellInfo();
    });
  });
}

// ---- the page's and the PC's life

void RemoteShell::pageGone() {
  if (state_.empty()) return;
  state_.clear();
  if (remote_) rig_remote_clear_state(remote_);
  if (h_.state) h_.state("");
}

void RemoteShell::screenLocked(bool on) {
  if (on == locked_) return;
  locked_ = on;
  if (remote_) rig_remote_set_screen_locked(remote_, on ? 1 : 0);
  h_.run(shellCall("remoteScreenLocked", on ? "true" : "false"));
}

bool RemoteShell::publishPlugins(const std::string &json) {
  if (!remote_ || !running_) return false;
  if (rig_remote_publish_plugins(remote_, json.data(), json.size()) == 1) return true;
  say("a plugin card was refused (" + std::to_string(json.size()) + " bytes)");
  return false;
}

std::string RemoteShell::localCommand(const std::string &json) {
  char *why = nullptr;
  if (rig_bus_check_command(json.data(), json.size(), &why) != 0) {
    const std::string s = take(why);
    return s.empty() ? "invalid" : s;
  }
  const auto o = J::parse(json);
  if (!o) return "not JSON";
  if (o->has("via")) return "via is set by the relay only";  // that mark is for the phones' commands
  if ((*o)["type"].str() == "openMain") {
    if (h_.openMain) h_.openMain();
    return {};
  }
  deliver(json);
  return {};
}

}  // namespace rigwin
