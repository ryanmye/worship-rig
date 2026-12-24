#include "session.h"

#include <cmath>

#include "cards.h"
#include "text.h"

namespace rigplug {

namespace {

using Kind = Manifest::Kind;

/** The plugin → host methods of the API: for which kind (nullopt = any), behind which permission. */
struct Method {
  std::optional<Kind> kind;
  const char *permission;  // nullptr: none
  const char *bucket;      // its rate, by name
  bool builtIn = false;    // answered here or by the runner
};
const std::map<std::string, Method> &methods() {
  static const std::map<std::string, Method> m = {
      {"rig.info", {{}, nullptr, nullptr, true}},
      {"settings.get", {{}, nullptr, nullptr, true}},
      {"storage.get", {{}, nullptr, "storage", true}},
      {"storage.set", {{}, nullptr, "storage", true}},
      {"status.set", {{}, nullptr, nullptr, true}},
      {"ui.notify", {{}, "notify", nullptr, true}},
      {"rig.act", {Kind::integration, "actions", nullptr, true}},
      {"panel.set", {{}, "panel", "panelSet"}},
      {"panel.update", {{}, "panel", "panelUpdate"}},
      {"settings.set", {{}, "panel", "settingsSet"}},
      {"fs.list", {Kind::importer, "read", nullptr}},
      {"fs.stat", {Kind::importer, "read", nullptr}},
      {"fs.open", {Kind::importer, "read", nullptr}},
      {"out.begin", {Kind::importer, "write", nullptr}},
      {"out.write", {Kind::importer, "write", nullptr}},
      {"out.mkdir", {Kind::importer, "write", nullptr}},
      {"out.commit", {Kind::importer, "write", nullptr}},
      {"out.abort", {Kind::importer, "write", nullptr}},
      {"convert", {Kind::importer, "convert", nullptr}},
      {"convert.cancel", {Kind::importer, "convert", nullptr}},
      {"rig.get", {Kind::integration, "read", "get"}},
      {"rig.subscribe", {Kind::integration, "read", "subscribe"}},
      {"net.ws.open", {Kind::integration, "net", "ws"}},
      {"net.ws.send", {Kind::integration, "net", "ws"}},
      {"net.ws.close", {Kind::integration, "net", "ws"}},
      {"net.http", {Kind::integration, "net", "http"}},
      {"play.start", {Kind::integration, "play", "playStart"}},
      {"play.notes", {Kind::integration, "play", "playNotes"}},
      {"play.stop", {Kind::integration, "play", "playStart"}},
      {"play.level", {Kind::integration, "play", "playLevel"}},
      {"play.spots", {Kind::integration, "play", "playSpots"}},
      {"surround.set", {Kind::integration, nullptr, "surround"}},
      {"keys.listen", {Kind::integration, "keys", "subscribe"}},
      {"setlist.set", {Kind::integration, "setlist", "setlist"}},
      {"setlist.undo", {Kind::integration, "setlist", "setlist"}},
      {"window.open", {Kind::integration, "window", "windowOpen"}},
      {"window.close", {Kind::integration, "window", "windowOpen"}},
      {"window.send", {Kind::integration, "window", "windowSend"}},
      {"sounds.list", {Kind::integration, "sounds", "soundList"}},
      {"sounds.play", {Kind::integration, "sounds", "soundPlay"}},
      {"sounds.set", {Kind::integration, "sounds", "soundSet"}},
      {"sounds.stop", {Kind::integration, "sounds", "soundPlay"}},
      {"sounds.import", {Kind::integration, "sounds", "soundList"}},
      {"sounds.remove", {Kind::integration, "sounds", "soundList"}},
      {"songs.make", {Kind::integration, "songs", "songsWrite"}},
      {"songs.list", {Kind::integration, "songs", "songsRead"}},
      {"songs.read", {Kind::integration, "songs", "songsRead"}},
      {"songs.remove", {Kind::integration, "songs", "songsWrite"}},
      {"instruments.find", {Kind::integration, "songs", "songsRead"}},
      {"soundPack.get", {Kind::integration, nullptr, "soundList"}},
  };
  return m;
}
const std::set<std::string> kTopics = {"song", "setlist", "snapshot", "transport", "lock", "library.index", "library.charts"};
const std::set<std::string> kStates = {"ok", "connecting", "retrying", "bad-config", "warning", "error"};
const std::set<std::string> kLevels = {"debug", "info", "warn", "error"};
const std::set<std::string> kCodes = {"invalid", "locked", "mac-only", "rate-limited", "too-large", "failed", "no-permission", "unknown-method",
                                      "scope", "busy", "cancelled", "timeout", "api-version", "stopped", "refused", "edited"};
constexpr const char *kMigrate = "rig.migrate";

bool printable(const std::string &s, size_t max) {
  if (s.empty() || s.size() > max) return false;
  for (const char c : s) {
    if (c < 0x21 || c > 0x7E) return false;
  }
  return true;
}
/** A call id: 1-64 printable ASCII characters, or a whole number 0..2^53-1. */
bool validId(const J &v) { return v.isStr() ? printable(v.str(), 64) : v.isInt() && v.num() >= 0 && v.num() <= 9007199254740991.0; }
/** Ids compare by type and value: 1 and "1" are two calls. */
std::string idKey(const J &v) { return v.isStr() ? "s:" + v.str() : "n:" + std::to_string(v.whole(-1)); }
bool plainOrAbsent(const J &v, int max) { return v.none() || (v.isStr() && text::isPlain(v.str(), 0, max)); }

J event(const std::string &name, const J &data) { return J::obj({{"v", 1}, {"t", "event"}, {"name", name}, {"data", data}}); }

}  // namespace

std::string Session::errorCode(const std::string &s) {
  if (s == "not-trusted" || s == "not-allowed") return "no-permission";
  return kCodes.count(s) ? s : "failed";
}

J Session::error(const J &id, const std::string &code, const std::string &message) {
  return J::obj({{"v", 1}, {"t", "result"}, {"id", id}, {"ok", false}, {"error", J::obj({{"code", kCodes.count(code) ? code : "failed"}, {"message", message}})}});
}

Session::Session(std::shared_ptr<const Manifest> m, const Limits &l, Start s)
    : m_(std::move(m)), l_(l), s_(std::move(s)), settings_(s_.settings), secrets_(s_.pastSecrets), bad_(l.misbehaviourWindow),
      denied_(l.misbehaviourWindow), limited_(l.misbehaviourWindow) {
  const auto add = [this](const char *name, Rate r) { buckets_.emplace(name, Bucket(r)); };
  add("message", l.message), add("act", l.act), add("panic", l.panic), add("heavy", l.heavy), add("progress", l.progress), add("log", l.log);
  add("storage", l.storage), add("panelSet", l.panelSet), add("panelUpdate", l.panelUpdate), add("settingsSet", l.settingsSet);
  add("panelInput", l.panelInput), add("get", l.get), add("subscribe", l.subscribe), add("ws", l.ws), add("http", l.http);
  add("playNotes", l.playNotes), add("playStart", l.playStart), add("playLevel", l.playLevel), add("playSpots", l.playSpots);
  add("surround", l.surround), add("setlist", l.setlist), add("windowSend", l.windowSend), add("windowOpen", l.windowOpen);
  add("soundPlay", l.soundPlay), add("soundSet", l.soundSet), add("soundList", l.soundList);
  add("songsWrite", l.songsWrite), add("songsRead", l.songsRead);
  if (!settings_.isObj()) settings_ = J::obj();
  holdSecrets();
}

// ---- frames --------------------------------------------------------------------------------------------------------

Outs Session::up(const J &features) {
  if (ended_) return {};
  checked_ = true;
  const auto open = openFeatures(features, false);
  if (open.empty()) return {};
  ended_ = true;
  std::string names;
  for (const auto &n : open) names += (names.empty() ? "" : ", ") + n;
  return one(D::end, "", "sandbox: " + names + " available in the plugin page");
}

Outs Session::dropped(int n, int bad, double now) {
  Outs out;
  if (ended_) return out;
  if (n > 0) out = limited(now, n);
  if (bad > 0 && !ended_) {
    Outs more = misbehaved("channel", "invalid", now, bad);
    out.insert(out.end(), more.begin(), more.end());
  }
  return out;
}

Outs Session::message(const std::string &text, double now) {
  if (ended_) return {};
  if (!checked_) {
    ended_ = true;
    return one(D::end, "", "sandbox: no channel check before the first message");
  }
  if (text.size() > static_cast<size_t>(l_.maxMessageBytes)) return misbehaved("message", "too-large", now);
  const bool room = buckets_.at("message").take(now);
  const auto parsed = J::parse(text);
  if (!room) {  // a call learns why; anything else is dropped
    Outs out = limited(now);
    if (parsed && (*parsed)["t"].str() == "call" && validId((*parsed)["id"])) out.push_back(send(error((*parsed)["id"], "rate-limited", "over the message rate")));
    return out;
  }
  if (!parsed || !parsed->isObj()) return misbehaved("message", "invalid", now);
  const J &m = *parsed;
  const std::string t = m["t"].str();
  static const std::set<std::string> known = {"hello", "call", "result", "status", "progress", "log", "pong", "bye"};
  if (m["v"].whole(0) != 1 || !known.count(t)) return misbehaved("message", "invalid", now);
  if (!helloed_ && t != "hello") return misbehaved(t, "invalid", now);
  if (t == "hello") return hello(m, now);
  if (t == "call") return callIn(m, now);
  if (t == "result") return result(m, now);
  if (t == "bye") return one(D::bye, "", "");
  if (t == "pong") {
    if (!m["n"].isInt() || m["n"].num() < 0) return misbehaved(t, "invalid", now);
    if (m["n"].whole(-1) == pingN_) pingAt_ = -1;
    return {};
  }
  if (t == "status") {
    if (!kStates.count(m["state"].str()) || !plainOrAbsent(m["text"], l_.statusMaxChars)) return misbehaved(t, "invalid", now);
    status_ = J::obj({{"state", m["state"]}, {"text", shown(m["text"].str(), l_.statusMaxChars)}});
    return one(D::status, m["state"].str(), status_["text"].str());
  }
  if (t == "log") {
    if (!buckets_.at("log").take(now)) return {};
    if (!kLevels.count(m["level"].str()) || !m["text"].isStr() || text::length(m["text"].str()) > static_cast<size_t>(l_.logMaxChars)) {
      return misbehaved(t, "invalid", now);
    }
    return one(D::log, m["level"].str(), shown(m["text"].str(), l_.logMaxChars));
  }
  // progress: an importer's, and none runs here
  return buckets_.at("progress").take(now) ? misbehaved(t, "invalid", now) : Outs{};
}

Outs Session::hello(const J &m, double now) {
  if (helloed_) return misbehaved("hello", "invalid", now);
  const auto mismatch = [this](const std::string &why) {
    ended_ = true;
    return Outs{send(J::obj({{"v", 1}, {"t", "stop"}, {"reason", "mismatch"}})), Out{D::end, {}, {}, "", why, false}};
  };
  if (m["id"].str() != m_->id || m["version"].str() != m_->version) return mismatch("hello does not match the installed manifest (id, version)");
  if (m["api"].str() != m_->api) return mismatch("hello says API " + text::display(m["api"].str(), 16) + "; the manifest says " + m_->api);
  helloed_ = true;
  if (s_.storedVersion && *s_.storedVersion < m_->settingsVersion) {
    migrating_ = true;
    hostCalls_[kMigrate] = "settings.migrate";
    const J args = J::obj({{"from", *s_.storedVersion}, {"to", m_->settingsVersion}, {"values", settings_}});
    return {send(J::obj({{"v", 1}, {"t", "call"}, {"id", kMigrate}, {"method", "settings.migrate"}, {"args", args}})), Out{D::migrating, {}, {}, "", "", false}};
  }
  return welcome();
}

Outs Session::welcome() {
  welcomed_ = true;
  J w = J::obj({{"v", 1}, {"t", "welcome"}, {"api", std::to_string(kApiMajor) + "." + std::to_string(kApiMinor)}, {"rig", s_.rigVersion},
                {"grants", s_.grants}, {"settings", settings_}, {"limits", l_.welcome()}});
  if (s_.soundPack) w.set("soundPack", s_.soundPack());
  return {send(w), Out{D::ready, {}, {}, "", "", false}};
}

Outs Session::migrateTimedOut() {
  if (!migrating_ || ended_) return {};
  migrating_ = false;
  hostCalls_.erase(kMigrate);
  settings_ = fitSettings(settings_, *m_);
  Outs out = one(D::refused, "settings.migrate", "timeout");
  for (auto &o : welcome()) out.push_back(std::move(o));
  return out;
}

Outs Session::result(const J &m, double now) {
  if (!m["id"].isStr() || !m["ok"].isBool()) return misbehaved("result", "invalid", now);
  const J &e = m["error"];
  const bool ok = m["ok"].yes();
  if (ok ? !e.none() : !(e["code"].isStr() && !e["code"].str().empty() && e["message"].isStr())) return misbehaved("result", "invalid", now);
  const std::string id = m["id"].str();
  const auto it = hostCalls_.find(id);
  if (it == hostCalls_.end()) {
    // an answer that came after we stopped waiting is no misbehaviour; one we never asked for is
    if (id.rfind("rig.", 0) == 0 && id.size() > 4 && id.size() < 20 && id[4] != '0' && id.find_first_not_of("0123456789", 4) == std::string::npos &&
        std::stoll(id.substr(4)) <= hostSeq_) {
      return {};
    }
    return misbehaved("result", "invalid", now);
  }
  const std::string method = it->second;
  hostCalls_.erase(it);
  if (id == kMigrate && migrating_) {
    migrating_ = false;
    Outs out;
    const J &values = m["value"]["values"];
    if (ok && values.isObj() && values.size() <= 32) {
      J next = fitSettings(values, *m_);
      for (const auto &key : pinnedSettings(*m_)) {  // a host the user typed stays where it was
        if (next[key] == settings_[key]) continue;
        next.set(key, settings_[key]);
        out.push_back({D::refused, {}, {}, "settings.migrate " + key, "no-permission", false});
      }
      settings_ = next;
      holdSecrets();
      out.push_back({D::storeSettings, settings_, {}, "", "", false});
    } else {
      settings_ = fitSettings(settings_, *m_);
      out = one(D::refused, "settings.migrate", "failed");
    }
    for (auto &o : welcome()) out.push_back(std::move(o));
    return out;
  }
  return {Out{D::hostResult, m["value"], J(id), method, ok ? "" : e["code"].str(), ok}};
}

// ---- calls ---------------------------------------------------------------------------------------------------------

Outs Session::refuse(const J &id, const std::string &method, const Error &e) {
  return {send(error(id, e.code, e.message)), Out{D::refused, {}, {}, method, e.code, false}};
}
Outs Session::over(const J &id, const std::string &method, double now) {
  Outs out = limited(now);
  out.push_back(send(error(id, "rate-limited", method + ": over its rate")));
  return out;
}

Outs Session::callIn(const J &m, double now) {
  const J &id = m["id"];
  const std::string method = m["method"].str();
  if (!validId(id) || !m["method"].isStr()) return misbehaved("call", "invalid", now);
  if (calls_.count(idKey(id))) return misbehaved("call (repeated id)", "invalid", now);
  if (!welcomed_) return {send(error(id, "invalid", "wait for welcome before calling"))};
  const bool feature = s_.extra.count(method) > 0;
  if (stopping_ && (method == "ui.notify" || method == "rig.act" || feature)) return {send(error(id, "stopped", method + ": the plugin is being stopped"))};
  const auto it = methods().find(method);
  if (it == methods().end() || (it->second.kind && *it->second.kind != m_->kind)) {
    return refuse(id, text::display(method, 40),
                  {"unknown-method", text::display(method, 40) + " is not a " + kindName(m_->kind) + " method of plugin API " + std::to_string(kApiMajor) + "." + std::to_string(kApiMinor)});
  }
  const Method &spec = it->second;
  if (!m["args"].none() && !m["args"].isObj()) return {send(error(id, "invalid", "args must be an object"))};
  static const J empty = J::obj();
  const J &a = m["args"].none() ? empty : m["args"];
  if (spec.permission && !allows(*m_, spec.permission)) return denied(id, method, now);
  if (method == "rig.act") return act(id, a, now);
  if (method == "rig.info") {
    std::vector<std::string> have;
    for (const auto &[name, x] : methods()) {
      if (x.builtIn || s_.extra.count(name)) have.push_back(name);
    }
    return {send(ok(id, J::obj({{"rig", s_.rigVersion}, {"api", std::to_string(kApiMajor) + "." + std::to_string(kApiMinor)}, {"methods", J::strings(have)}})))};
  }
  if (method == "settings.get") return {send(ok(id, settings_))};
  if (method == "status.set") {
    if (!kStates.count(a["state"].str())) {
      return {send(error(id, "invalid", "status.set {state, text}: state is ok, connecting, retrying, bad-config, warning or error"))};
    }
    if (!plainOrAbsent(a["text"], l_.statusMaxChars)) return {send(error(id, "invalid", "status.set text: at most 80 characters, no control or bidi characters"))};
    status_ = J::obj({{"state", a["state"]}, {"text", shown(a["text"].str(), l_.statusMaxChars)}});
    return {Out{D::status, {}, {}, a["state"].str(), status_["text"].str(), false}, send(ok(id, nullptr))};
  }
  if (method == "ui.notify") {
    if (!a["text"].isStr() || !text::isPlain(a["text"].str(), 1, l_.statusMaxChars)) {
      return {send(error(id, "invalid", "ui.notify {text}: 1 to 80 characters, no control or bidi characters"))};
    }
    if (lastNotify_ >= 0 && now - lastNotify_ < l_.notifyEvery) {
      Outs out = limited(now);
      out.push_back(send(error(id, "rate-limited", "one notice every 10 s")));
      return out;
    }
    lastNotify_ = now;
    const std::string say = shown(a["text"].str(), l_.statusMaxChars);
    if (say.empty()) return {send(error(id, "invalid", "ui.notify {text}: nothing to show"))};
    return {Out{D::notify, {}, {}, "", say, false}, send(ok(id, nullptr))};
  }
  if (spec.bucket && !buckets_.at(spec.bucket).take(now)) return over(id, method, now);
  if (method == "storage.get" || method == "storage.set") {
    const std::string &key = a["key"].str();
    const bool good = a["key"].isStr() && !key.empty() && text::length(key) <= 128;
    if (method == "storage.get") {
      if (!good) return {send(error(id, "invalid", "storage.get {key}: a key of 1 to 128 characters"))};
      return {Out{D::storageGet, {}, id, key, "", false}};
    }
    if (!good || a["value"].none()) return {send(error(id, "invalid", "storage.set {key, value}: a key of 1 to 128 characters"))};
    return {Out{D::storageSet, a["value"], id, key, "", false}};
  }
  if (auto out = gate(id, method, a, now)) return *out;
  if (!feature) return refuse(id, method, {"unknown-method", method + " is not available in Worship Rig for Windows yet"});
  if (calls_.size() >= static_cast<size_t>(l_.maxPendingCalls)) return {send(error(id, "busy", "too many calls waiting for an answer"))};
  calls_.insert(idKey(id));
  return {Out{D::hostCall, a, id, method, "", false}};
}

/** The shape of a feature's call, and for some the user's own input just before. nullopt: it may go on. */
std::optional<Outs> Session::gate(const J &id, const std::string &method, const J &a, double now) {
  const int minor = m_->minor;
  Refusal why;
  const auto afterInput = [&](const std::string &words) -> Refusal {
    return takeInput(now) ? Refusal() : Refusal(Error{"refused", words});
  };
  if (method == "rig.get" || method == "rig.subscribe") {
    std::vector<std::string> topics;
    if (method == "rig.get") {
      if (!kTopics.count(a["what"].str())) return Outs{send(error(id, "invalid", "rig.get {what}: what is a topic"))};
      topics = {a["what"].str()};
    } else {
      std::set<std::string> seen;
      for (const J &t : a["topics"].items()) {
        if (kTopics.count(t.str()) && seen.insert(t.str()).second) topics.push_back(t.str());
      }
      if (topics.empty() || topics.size() != a["topics"].size()) return Outs{send(error(id, "invalid", "rig.subscribe {topics}: a list of different topics"))};
    }
    for (const auto &t : topics) {
      bool granted = false;
      for (const J &g : m_->permissions["read"].items()) granted = granted || g.str() == t;
      if (!granted) return denied(id, method + " " + t, now);
    }
  } else if (method.rfind("play.", 0) == 0) {
    why = play::check(method, a, minor);
  } else if (method == "keys.listen") {
    why = keys::check(a);
  } else if (method.rfind("setlist.", 0) == 0) {
    why = checkSetlist(method, a);
  } else if (method == "panel.set") {
    bool around = false;
    for (const J &x : a["items"].items()) around = around || x["type"].str() == "surround";
    if (minor < 4 && around) why = Error{"invalid", "a surround item needs plugin API 1.4 (set api to \"1.4\")"};
    else if (minor < 5 && hasMini(a["items"])) why = Error{"invalid", "mini needs plugin API 1.5 (set api to \"1.5\")"};
    else if (minor < 6 && hasLongChoice(a["items"])) why = Error{"invalid", "more than 24 options need plugin API 1.6 (set api to \"1.6\")"};
    else why = panel_.set(a);
  } else if (method == "panel.update") {
    if (minor < 5 && a["props"].has("mini")) why = Error{"invalid", "mini needs plugin API 1.5 (set api to \"1.5\")"};
    else if (minor < 6 && isLongChoice(a["props"])) why = Error{"invalid", "more than 24 options need plugin API 1.6 (set api to \"1.6\")"};
    else why = panel_.update(a);
  } else if (method == "settings.set") {
    J set;
    std::vector<std::string> unset;
    why = checkSettingsSet(a, *m_, set, unset);
  } else if (method == "window.send") {
    if (a["data"].none()) why = Error{"invalid", "window.send {data}: data is missing"};
  } else if (method == "window.open") {
    const double at = std::exchange(lastUser_, -1);
    if (at < 0 || now < at || now - at > l_.afterInput) {
      why = Error{"refused", "window.open works only within 2 s of the user's input on your panel; Rig's own Open window button always does"};
    }
  } else if (method.rfind("sounds.", 0) == 0) {
    why = sounds::check(method, a, minor);
    if (!why && method == "sounds.import") why = afterInput("sounds.import works only within 2 s of the user's input on your panel or window; Settings › Plugins has Add sounds…");
  } else if (songs::kMethods.count(method)) {
    why = songs::check(method, a, minor);
    if (!why && a["force"].yes()) why = afterInput("songs.make force works only within 2 s of the user's input on your panel or window");
  } else if (method == "surround.set") {
    if (minor < 4) return Outs{send(error(id, "invalid", "surround.set needs plugin API 1.4 (set api to \"1.4\")"))};
    if (!surround::hears(*m_)) return denied(id, method, now);
    why = surround::check(a);
    if (!why) why = afterInput("surround.set works only within 2 s of the user's input on your panel or window; a panel item {type: \"surround\"} always does");
  } else if (method == "soundPack.get") {
    if (!m_->pack) return Outs{send(error(id, "invalid", "soundPack.get needs a soundPack in the manifest"))};
    why = afterInput("soundPack.get works only within 2 s of the user's input on your panel or window");
  }
  if (why) return refuse(id, method, *why);
  return std::nullopt;
}

Outs Session::act(const J &id, const J &a, double now) {
  const std::string &name = a["name"].str();
  bool good = !name.empty() && name.size() <= 64 && !(name[0] >= '0' && name[0] <= '9') && name[0] != '.' && name.back() != '.';
  for (const char c : name) good = good && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.');
  if (!good) return {send(error(id, "invalid", "rig.act {name, args}"))};
  if (!a["args"].none() && !a["args"].isArr()) return {send(error(id, "invalid", "rig.act args is an array"))};
  bool granted = false;
  for (const auto &x : m_->actions) granted = granted || x == name;
  if (!granted || !actions::grantable().count(name)) return denied(id, "rig.act " + name, now);
  const bool room = name == "panic"                    ? buckets_.at("panic").take(now)
                    : actions::heavy().count(name) > 0 ? buckets_.at("heavy").take(now) && buckets_.at("act").take(now)
                                                       : buckets_.at("act").take(now);
  if (!room) {
    Outs out = limited(now);
    out.push_back(send(error(id, "rate-limited", name + ": over the rig.act limit")));
    return out;
  }
  if (calls_.size() >= static_cast<size_t>(l_.maxPendingCalls)) return {send(error(id, "busy", "too many calls waiting for an answer"))};
  calls_.insert(idKey(id));
  return {Out{D::act, a["args"].none() ? J::arr() : a["args"], id, name, "", false}};
}

Outs Session::actResult(const J &id, const J &ack) {
  calls_.erase(idKey(id));
  if (ended_) return {};
  if (ack.none()) return {send(error(id, "timeout", "Worship Rig did not answer"))};
  if (ack["ok"].yes()) return {send(ok(id, ack["ret"]))};
  const std::string raw = ack["error"].isStr() ? ack["error"].str() : "failed";
  return {send(error(id, errorCode(raw), "refused: " + raw))};
}
void Session::answered(const J &id) { calls_.erase(idKey(id)); }

J Session::call(const std::string &method, const J &args) {
  const std::string id = "rig." + std::to_string(++hostSeq_);
  hostCalls_[id] = method;
  return J::obj({{"v", 1}, {"t", "call"}, {"id", id}, {"method", method}, {"args", args}});
}

J Session::ping(double now) {
  ++pingN_;
  if (pingAt_ < 0) pingAt_ = now;
  return J::obj({{"v", 1}, {"t", "ping"}, {"n", pingN_}});
}

// ---- events --------------------------------------------------------------------------------------------------------

J Session::event(const char *permission, const std::string &name, const J &data) const {
  return up_() && allows(*m_, permission) ? rigplug::event(name, data) : J();
}
J Session::settingsChanged(const J &fitted) {
  settings_ = fitted;
  holdSecrets();
  return up_() && !migrating_ ? rigplug::event("settings.changed", settings_) : J();
}
J Session::surroundEvent(const std::string &mode) const {
  return up_() && surround::hears(*m_) ? rigplug::event("surround.changed", J::obj({{"mode", mode}})) : J();
}
J Session::packEvent(const J &data) const { return up_() && m_->pack ? rigplug::event("soundPack.changed", data) : J(); }
J Session::instrumentsEvent() const { return m_->minor >= 6 ? event("songs", "instruments.changed", J::obj()) : J(); }
J Session::keysEvent(const std::string &name, const J &data) const {
  const J d = keys::data(name, data);
  return d.none() ? J() : event("keys", name, d);
}
J Session::panelInput(const std::string &item, const J &value, double now) {
  if (!up_() || panel_.items().none() || !buckets_.at("panelInput").take(now)) return {};
  const J data = panel_.input(item, value);
  return data.none() ? J() : rigplug::event("panel.input", data);
}

J Session::phoneInput(const std::string &id, const J &value, const J &seen, double now) {
  for (const J &x : cards::pick(panel_.items())) {
    if (x["id"].str() == id) return cards::same(x, seen) ? panelInput(id, value, now) : J();
  }
  return {};
}

// ---- refusals ------------------------------------------------------------------------------------------------------

Outs Session::denied(const J &id, const std::string &what, double now) {
  Outs out = refuse(id, what, {"no-permission", what + ": not in this plugin's permissions"});
  if (denied_.add(now) >= l_.permissionMax) {
    ended_ = true;
    out.push_back({D::end, {}, {}, "", std::to_string(l_.permissionMax) + " calls without permission in a minute (probing)", false});
  }
  return out;
}
Outs Session::handlerRefused(const std::string &code, const std::string &what, double now) {
  if (ended_) return {};
  if (code == "rate-limited") return limited(now);
  if (code != "no-permission") return {};
  Outs out = one(D::refused, what, code);
  if (denied_.add(now) >= l_.permissionMax) {
    ended_ = true;
    out.push_back({D::end, {}, {}, "", std::to_string(l_.permissionMax) + " calls without permission in a minute (probing)", false});
  }
  return out;
}
Outs Session::misbehaved(const std::string &what, const std::string &code, double now, int n) {
  Outs out = one(D::refused, what, code);
  if (bad_.add(now, n) >= l_.badMax) {
    ended_ = true;
    out.push_back({D::end, {}, {}, "", std::to_string(l_.badMax) + " bad messages in a minute", false});
  }
  return out;
}
Outs Session::limited(double now, int n) {
  Outs out = one(D::refused, "rate", "rate-limited");
  if (!ended_ && limited_.add(now, n) >= l_.rateLimitedMax) {
    ended_ = true;
    out.push_back({D::end, {}, {}, "", std::to_string(l_.rateLimitedMax) + " rate-limited messages in a minute", true});
  }
  return out;
}
Outs Session::schemeLimited(double now) { return limited(now); }

bool Session::takeInput(double now) {
  const double at = std::max(std::exchange(lastUser_, -1), std::exchange(lastWindow_, -1));
  return at >= 0 && now >= at && now - at <= l_.afterInput;
}

// ---- secrets and the wire ------------------------------------------------------------------------------------------

void Session::holdSecrets() {
  for (const auto &k : secretSettings(*m_)) {
    const std::string &v = settings_[k].str();
    if (!v.empty() && std::find(secrets_.begin(), secrets_.end(), v) == secrets_.end()) secrets_.push_back(v);
  }
  std::sort(secrets_.begin(), secrets_.end(), [](const std::string &a, const std::string &b) { return a.size() > b.size(); });
}
std::string Session::shown(const std::string &s, int max) const { return text::redact(text::display(text::redact(s, secrets_), max), secrets_); }

std::string Session::wire(const J &m, std::string &note) const {
  const bool answer = m["t"].str() == "result";
  // from API 1.6 a plugin with recordings may get a longer list
  const size_t max = static_cast<size_t>(answer && !m_->sounds.empty() && m_->minor >= 6 ? sounds::kListBytes : l_.maxMessageBytes);
  std::string s = m.dump();
  if (s.size() <= max) return s;
  if (!answer) {
    note = "a host " + m["t"].str() + " " + m["name"].str() + " was not sent: over " + std::to_string(max >> 10) + " KiB";
    return "";
  }
  note = "a result was answered too-large";
  return error(m["id"], "too-large", "over " + std::to_string(max >> 10) + " KiB").dump();
}

}  // namespace rigplug
