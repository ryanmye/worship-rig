#include "host.h"

#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <cmath>
#include <fstream>
#include <mutex>
#include <random>
#include <sstream>

#include "text.h"
#include "window.h"

namespace rigwin {

using rigplug::Error;
using rigplug::Installed;
using rigplug::Result;
using Kind = rigplug::Manifest::Kind;

/** One thread, one thing after another; what still waits at the end is dropped. */
class PluginHost::Work {
 public:
  Work() : t_([this] {
    (void)CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    std::unique_lock<std::mutex> l(m_);
    for (;;) {
      cv_.wait(l, [this] { return stop_ || !q_.empty(); });
      if (stop_) break;
      auto f = std::move(q_.front());
      q_.pop_front();
      l.unlock();
      f();
      f = nullptr;
      l.lock();
    }
    CoUninitialize();
  }) {}
  ~Work() {
    {
      const std::lock_guard<std::mutex> l(m_);
      stop_ = true;
    }
    cv_.notify_all();
    t_.join();
  }
  void run(std::function<void()> f) {
    {
      const std::lock_guard<std::mutex> l(m_);
      q_.push_back(std::move(f));
    }
    cv_.notify_one();
  }

 private:
  std::mutex m_;
  std::condition_variable cv_;
  std::deque<std::function<void()>> q_;
  bool stop_ = false;
  std::thread t_;
};
void PluginHost::fileWork(std::function<void()> f) { files_->run(std::move(f)); }
void PluginHost::soundWork(std::function<void()> f) { decoding_->run(std::move(f)); }

double PluginHost::now() const {
  return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
}
double PluginHost::wallMs() {
  return static_cast<double>(std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count());
}

PluginHost::PluginHost(rigplug::Services s, App a)
    : s_(std::move(s)), a_(std::move(a)), browser_({a_.browserData, a_.devTools, s_.post, s_.later, s_.log}), files_(new Work), decoding_(new Work) {
  // the app's page remembers the numbers of a run's acts for half a minute: a run's number never comes again
  lastRun_ = static_cast<int64_t>(std::random_device{}()) + 1;
  for (const auto &m : rigplug::play::kMethods) table_[m] = &PluginHost::play;
  for (const auto &m : rigplug::songs::kMethods) table_[m] = &PluginHost::library;
  for (const auto &m : rigplug::sounds::kMethods) table_[m] = &PluginHost::sound;
  for (const char *m : {"setlist.set", "setlist.undo"}) table_[m] = &PluginHost::library;
  for (const char *m : {"panel.set", "panel.update", "settings.set"}) table_[m] = &PluginHost::panel;
  for (const char *m : {"window.open", "window.close", "window.send"}) table_[m] = &PluginHost::windows;
  for (const char *m : {"rig.get", "rig.subscribe"}) table_[m] = &PluginHost::state;
  for (const char *m : {"net.ws.open", "net.ws.send", "net.ws.close", "net.http"}) table_[m] = &PluginHost::network;
  table_["surround.set"] = &PluginHost::around;
  table_["keys.listen"] = &PluginHost::keys;
  table_["soundPack.get"] = &PluginHost::pack;
  for (const auto &[m, f] : table_) methods_.insert(m);
  store_ = std::make_unique<rigplug::Plugins>(s_, *this);
}
PluginHost::~PluginHost() {
  quit();
  files_.reset();
  decoding_.reset();
}

std::shared_ptr<Runner> PluginHost::runner(const std::string &id) const {
  const auto it = runners_.find(id);
  return it == runners_.end() ? nullptr : it->second;
}

std::string PluginHost::script(const char *file, const std::string &before) {
  auto it = scripts_.find(file);
  if (it == scripts_.end()) {
    std::ifstream f(a_.files / "js" / "native-plugin" / file, std::ios::binary);
    std::stringstream s;
    s << f.rdbuf();
    if (s.str().empty()) log(std::string("plugins: ") + file + " is missing: no plugin can start");
    it = scripts_.emplace(file, s.str()).first;
  }
  return it->second.empty() ? "" : before + it->second;
}

// ---- the app's page -------------------------------------------------------------------------------------------------

void PluginHost::page(const std::string &fn, J from, J req, std::function<void(J)> done) {
  s_.askPage(fn, J::arr({std::move(from), std::move(req)}).dump(), [done = std::move(done)](const std::string &json) {
    if (!done) return;
    const auto v = json.empty() ? std::nullopt : J::parse(json);
    done(v ? *v : J());
  });
}

J PluginHost::from(Runner &r, bool withUnder) {
  J f = J::obj({{"plugin", r.id()}, {"session", r.run()}, {"name", r.shownName()}});
  if (withUnder) f.set("under", store_->playUnder(r.id()));
  return f;
}

void PluginHost::event(Runner &r, const std::string &name, const J &data) {
  if (r.running()) r.deliver(J::obj({{"v", 1}, {"t", "event"}, {"name", name}, {"data", data}}));
}

static Result<J> no(const std::string &code, const std::string &message) { return Error{code, message}; }

/** The page's {ok, <value>} | {ok: false, error, message} as the plugin's answer. */
std::function<void(J)> PluginHost::outcome(const std::string &method, const char *value, const Answer &done) {
  return [method, value = std::string(value), done](const J &v) {
    if (v.none()) return done(no("timeout", method + ": Rig did not answer"));
    if (v["ok"].yes()) return done(v[value].none() ? J(nullptr) : v[value]);
    const std::string code = rigplug::Session::errorCode(v["error"].str());
    done(no(code, method + ": " + (v["message"].isStr() ? rigplug::text::display(v["message"].str(), 200) : code)));
  };
}

void PluginHost::act(Runner &r, int64_t n, const std::string &name, const J &args, std::function<void(J)> done) {
  J f = from(r);
  f.set("granted", J::strings(r.manifest().actions));
  J msg = J::obj({{"id", "p" + std::to_string(n)}, {"name", name}});
  if (args.size()) msg.set("args", args);
  page("pluginAct", f, msg, [done](const J &v) { done(v.null() ? J::obj({{"ok", false}, {"error", "busy"}}) : v); });
}

void PluginHost::notify(Runner &r, const std::string &text) { tell("pluginNotify", J::arr({r.shownName(), text})); }

void PluginHost::call(Runner &r, const std::string &method, const J &args, Answer done) {
  const auto it = table_.find(method);
  if (it == table_.end()) return done(no("unknown-method", method));
  if (!r.running()) return done(no("stopped", "the plugin is not running"));
  ++stats[method];
  (this->*it->second)(r, method, args, done);
}

// ---- runs -----------------------------------------------------------------------------------------------------------

std::string PluginHost::start(const Installed &p, bool byUser) {
  if (quitting_) return "Worship Rig is closing";
  if (p.manifest->kind == Kind::content) return "a sound pack runs no code";
  if (p.manifest->kind == Kind::importer) return "Worship Rig for Windows can’t run plugins that import sounds yet";
  auto &r = runners_[p.id()];
  if (r && r->state() == Runner::State::stopping) {
    // once the stop is done, and asking the store again then
    r->whenStopped([this, id = p.id(), byUser] { store_->start(id, byUser); });
    return "";
  }
  if (!r) r = std::make_shared<Runner>(*this, p);
  r->start(byUser);
  return r->state() == Runner::State::suspended ? "suspended for this session" : "";
}

void PluginHost::stop(const std::string &id, const std::string &reason, std::function<void()> done) {
  if (const auto r = runner(id)) return r->stop(reason, std::move(done));
  if (done) done();
}
void PluginHost::forget(const std::string &id) {
  if (const auto r = runner(id)) r->stopNow();
  runners_.erase(id);
}
bool PluginHost::live(const std::string &id) {
  const auto r = runner(id);
  return r && r->live();
}
bool PluginHost::changing(const std::string &id) {
  const auto r = runner(id);
  return r && (r->state() == Runner::State::starting || r->state() == Runner::State::stopping || r->state() == Runner::State::restarting);
}
bool PluginHost::busy(const std::string &id) {
  return !plays_.playing().empty() || std::any_of(playing_.begin(), playing_.end(), [](const auto &p) { return !p.second.ids.empty(); }) || windows_.count(id);
}

rigplug::RunView PluginHost::view(const std::string &id) {
  rigplug::RunView v;
  const auto r = runner(id);
  if (!r) return v;
  v.state = Runner::name(r->state());
  if (!r->reason().empty()) v.reasonJson = rigplug::quoted(r->reason());
  if (r->running() && !r->session()->lastStatus().none()) v.statusJson = r->session()->lastStatus().dump();
  v.crashStopped = r->crashStopped();
  v.hearing = hearing_.count(id) > 0;
  if (const auto it = mine_.find(id); r->running() && it != mine_.end() && it->second.net) v.netJson = it->second.net->status().dump();
  v.logs = static_cast<int>(r->logs().size());
  return v;
}

void PluginHost::settingsChanged(const std::string &id, const J &all) { if (const auto r = runner(id)) r->settingsChanged(all); }
void PluginHost::packChanged(const std::string &id, const std::string &json) {
  const auto r = runner(id);
  const auto d = J::parse(json);
  if (!r || !r->running() || !d) return;
  if (const J ev = r->session()->packEvent(*d); !ev.none()) r->deliver(ev);
}
void PluginHost::instrumentsChanged() {
  for (const auto &[id, r] : runners_) {
    if (!r->running()) continue;
    if (const J ev = r->session()->instrumentsEvent(); !ev.none()) r->deliver(ev);
  }
}

/** A run began, ended, or is on its way to one of both. */
void PluginHost::runEvent(Runner &r, const std::string &what) {
  if (what == "ready") {
    if (const J ev = r.session()->panelShown(isShown(r.id())); !ev.none()) r.deliver(ev);
  } else if (what != "starting") {  // it is going, however: everything it plays stops now
    phones_.plays.heard(r.id(), false, "ended");
    const J f = J::obj({{"plugin", r.id()}, {"session", r.run()}});
    const J over = J::obj({{"op", "end"}});
    if (plays_.ended(r.id())) page("pluginPlay", f, over, {});
    if (hearing_.erase(r.id())) page("pluginKeys", f, over, {});
    endSounds(r);
    if (const auto w = window(r.id())) w->close("");
    if (const auto it = mine_.find(r.id()); it != mine_.end() && it->second.net) it->second.net->closeAll();
    if (what != "stopping" && mine_.erase(r.id())) rewatch({});
  }
  store_->changed();
  listChanged();
  phonesChanged();
}

void PluginHost::pageReloaded() {
  const J why = J::obj({{"reason", "page"}});
  for (const auto &[id, run] : plays_.reloaded()) {
    if (const auto r = runner(id); r && r->run() == run) event(*r, "play.stopped", why);
    sounding(id, "page");
  }
  for (auto &[id, p] : playing_) {
    if (p.ids.empty()) continue;
    p.ids.clear();
    if (const auto r = runner(id); r && r->run() == p.run) event(*r, "sounds.stopped", why);
    sounding(id, "page");
  }
  for (const auto &[id, run] : std::exchange(hearing_, {})) {
    const auto r = runner(id);
    if (!r || r->run() != run || !r->running()) continue;
    if (const J ev = r->session()->keysEvent("keys.forget", why); !ev.none()) r->deliver(ev);
  }
  surround_.clear();
  tabsSent_.clear();
  watched_.clear();
  if (mine_.empty()) return;
  rewatch([this] {
    for (const auto &[id, m] : mine_) {
      const auto r = runner(id);
      for (const auto &t : std::set<std::string>(m.topics)) if (r && latest_.count(t)) offer(r, t);
    }
  });
}

void PluginHost::quit() {
  if (std::exchange(quitting_, true)) return;
  windows_.clear();
  for (const auto &[id, r] : runners_) r->stopNow();
  mine_.clear();
  net_.reset();
  if (store_) store_->quit();
}

// ---- play -----------------------------------------------------------------------------------------------------------

void PluginHost::play(Runner &r, const std::string &m, const J &a, const Answer &done) {
  J req = J::obj({{"op", m.substr(5)}});
  for (const auto &[k, v] : a.fields()) req.set(k, v);  // the session let only the known ones through
  req.set("op", m.substr(5));
  if (m == "play.notes" && !req.has("events")) req.set("events", J::arr());
  const auto answer = outcome(m, "value", done);
  page("pluginPlay", from(r, true), req, [this, id = r.id(), run = r.run(), m, answer, done](const J &v) {
    if (!v["ok"].yes()) return answer(v);
    if (m == "play.start") {
      plays_.started(id, run);
      sounding(id, "");
      return done(rigplug::play::startAnswer(v["value"]));
    }
    if (m == "play.stop") {
      plays_.closed(id);
      sounding(id, "");
    }
    answer(v);
  });
}

void PluginHost::playEvent(const J &b, const Reply &reply) {
  const auto ok = [&](bool on) { reply(on ? R"({"ok":true})" : R"({"ok":false})"); };
  const std::string &name = b["name"].str(), &why = b["data"]["reason"].str();
  if (b["all"].yes()) {  // PANIC, Fade out: every run that has played, also one that waits
    if (name != "play.stopped") return ok(false);
    for (const auto &[id, run] : plays_.everyone(why, b["except"].str())) {
      if (const auto r = runner(id); r && r->run() == run) event(*r, name, J::obj({{"reason", why}}));
      sounding(id, why);
    }
    return ok(true);
  }
  static const std::set<std::string> events = {"play.stopped", "play.released", "play.player"};
  static const std::set<std::string> reasons = {"player", "panic", "fade", "audio", "song", "page"};
  const auto &playing = plays_.playing();
  const auto it = playing.find(b["id"].str());
  const auto r = runner(b["id"].str());
  if (!events.count(name) || it == playing.end() || it->second != b["session"].whole(-1) || !r || r->run() != it->second || !r->running()) return ok(false);
  if (name == "play.stopped") {
    plays_.closed(r->id());
    sounding(r->id(), why);
  }
  J data = J::obj();
  if (reasons.count(why)) data.set("reason", why);
  if (b["data"]["playing"].isBool()) data.set("playing", b["data"]["playing"]);
  event(*r, name, data);
  ok(true);
}

void PluginHost::setPlayUnder(const std::string &id, bool on) {
  store_->setPlayUnder(id, on);
  const J req = J::obj({{"op", "config"}, {"under", on}});
  const auto to = [&](int64_t run) { return J::obj({{"plugin", id}, {"session", run}, {"under", on}}); };
  if (const auto it = plays_.playing().find(id); it != plays_.playing().end()) page("pluginPlay", to(it->second), req, {});
  if (const auto it = playing_.find(id); it != playing_.end()) page("pluginSound", to(it->second.run), req, {});
  store_->changed();
}

// ---- songs, setlists, surround, keys, sounds to My Samples ------------------------------------------------------------

void PluginHost::library(Runner &r, const std::string &m, const J &a, const Answer &done) {
  const bool list = m.rfind("setlist.", 0) == 0;
  page(list ? "pluginSetlist" : "pluginSongs", from(r), J::obj({{"op", m.substr(m.find('.') + 1)}, {"args", a}}), outcome(m, "ret", done));
}

void PluginHost::around(Runner &r, const std::string &m, const J &a, const Answer &done) {
  page("pluginSurround", from(r), J::obj({{"op", "set"}, {"mode", a["mode"]}}), [answer = outcome(m, "value", done), done](const J &v) {
    if (v["ok"].yes() && v["value"]["mode"].isStr()) return done(J::obj({{"mode", v["value"]["mode"]}}));
    answer(v["ok"].yes() ? J::obj({{"ok", false}, {"error", "failed"}}) : v);
  });
}

void PluginHost::keys(Runner &r, const std::string &m, const J &a, const Answer &done) {
  const bool on = a["on"].yes();
  const std::string id = r.id();
  if (on) {  // the sign first: at no moment does it hear without Rig saying so
    hearing_[id] = r.run();
    store_->changed();
  }
  page("pluginKeys", from(r), J::obj({{"op", "listen"}, {"on", on}}), [this, id, run = r.run(), on, answer = outcome(m, "value", done)](const J &v) {
    const auto it = hearing_.find(id);
    if ((!on || !v["ok"].yes()) && it != hearing_.end() && it->second == run) {
      hearing_.erase(it);
      store_->changed();
    }
    answer(v);
  });
}

void PluginHost::pack(Runner &r, const std::string &, const J &, const Answer &done) {
  store_->askForPack(r.id(), [done](const std::string &state) { done(J::obj({{"state", state}})); });
}

// ---- Rig's state, and presses taught to a plugin -----------------------------------------------------------------------

PluginHost::Mine &PluginHost::mine(Runner &r) {
  Mine &m = mine_[r.id()];
  if (m.run != r.run()) {
    m = Mine();
    m.run = r.run();
  }
  return m;
}

void PluginHost::state(Runner &r, const std::string &m, const J &a, const Answer &done) {
  if (m == "rig.get") return page("pluginState", J::obj({{"read", r.manifest().permissions["read"]}}), J::obj({{"op", "get"}, {"what", a["what"]}}), outcome(m, "value", done));
  Mine &x = mine(r);
  std::vector<std::string> fresh;
  for (const J &t : a["topics"].items()) if (x.topics.insert(t.str()).second) fresh.push_back(t.str());
  std::sort(fresh.begin(), fresh.end());
  rewatch([this, w = r.weak_from_this(), run = r.run(), fresh] {  // each new topic's value now comes first
    const auto q = w.lock();
    if (!q || q->run() != run) return;
    for (const auto &t : fresh) if (latest_.count(t)) offer(q, t);
  });
  done(J(nullptr));
}

/** All runs' topics together, told to the page when they changed; its answer has their values now. */
void PluginHost::rewatch(std::function<void()> then) {
  std::set<std::string> want;
  for (const auto &[id, m] : mine_) want.insert(m.topics.begin(), m.topics.end());
  if (want == watched_) {
    if (then) then();
    return;
  }
  watched_ = want;
  std::erase_if(latest_, [&](const auto &x) { return !want.count(x.first); });
  page("pluginState", J::obj({{"read", J::arr()}}), J::obj({{"op", "watch"}, {"topics", J::strings({want.begin(), want.end()})}}), [this, want, then](const J &v) {
    if (!v["ok"].yes()) {  // the page isn't up yet: again until it answers
      if (watched_ == want) watched_.clear();
      if (then) watchWaiting_.push_back(then);
      if (std::exchange(watchRetry_, true)) return;
      s_.later(500, [this] {
        watchRetry_ = false;
        if (quitting_) return;
        rewatch([all = std::exchange(watchWaiting_, {})] { for (const auto &f : all) f(); });
      });
      return;
    }
    for (const auto &[t, x] : v["values"].fields()) if (watched_.count(t)) latest_[t] = x;
    if (then) then();
  });
}

/** Now, or the latest value at the end of its 50 ms. */
void PluginHost::offer(const std::shared_ptr<Runner> &r, const std::string &topic) {
  Mine &m = mine(*r);
  if (m.due.count(topic)) return;
  const double at = now(), gap = 0.05;
  const auto it = m.last.find(topic);
  if (it == m.last.end() || at - it->second >= gap) {
    m.last[topic] = at;
    return emit(*r, topic);
  }
  m.due.insert(topic);
  s_.later(static_cast<int>(std::ceil((it->second + gap - at) * 1000)), [this, w = std::weak_ptr<Runner>(r), run = r->run(), topic] {
    const auto q = w.lock();
    if (!q || q->run() != run || !mine_.count(q->id())) return;
    Mine &x = mine(*q);
    x.due.erase(topic);
    x.last[topic] = now();
    emit(*q, topic);
  });
}
void PluginHost::emit(Runner &r, const std::string &topic) {
  const auto it = latest_.find(topic);
  if (it != latest_.end() && mine(r).topics.count(topic)) event(r, "state." + topic, it->second);
}

// ---- the network ------------------------------------------------------------------------------------------------------------

/** Every connection a plugin has is made by its run's broker (net_broker.h), never by its page. */
void PluginHost::network(Runner &r, const std::string &m, const J &a, const Answer &done) {
  Mine &x = mine(r);
  if (!x.net) {
    if (!net_) net_ = std::make_shared<rigplug::net::Hub>(rigplug::net::Hub::Setup{s_.post, s_.later});
    const auto own = [w = r.weak_from_this(), run = r.run()]() -> std::shared_ptr<Runner> {
      const auto q = w.lock();
      return q && q->run() == run && q->session() ? q : nullptr;
    };
    rigplug::net::Broker::Setup s;
    s.plugin = r.id();
    s.entries = r.manifest().permissions["net"];
    s.settings = [own] {
      const auto q = own();
      return q ? q->session()->settings() : J::obj();
    };
    s.event = [this, own](const std::string &name, const J &data) { if (const auto q = own()) event(*q, name, data); };
    s.changed = [this] { store_->changed(); };
    s.rigPortsNow = [this] {
      const int port = a_.remotePort ? a_.remotePort() : 0;
      return port ? std::set<int>{port} : std::set<int>();
    };
    x.net = std::make_shared<rigplug::net::Broker>(net_, std::move(s));
  }
  if (m == "net.http") return x.net->http(a, now(), done);
  if (m == "net.ws.open") return x.net->open(a, done);
  if (m == "net.ws.send") return x.net->send(a, done);
  x.net->close(a, done);
}

/** A pedal or a button taught to one of the plugin's exports. */
J PluginHost::invoke(const std::string &id, const std::string &name) {
  const auto refuse = [](const char *code, const std::string &why) { return J::obj({{"ok", false}, {"code", code}, {"error", why}}); };
  if (paused_) return refuse("stopped", "Pause all plugins is on");
  const auto r = runner(id);
  if (!r || !r->running()) return refuse("stopped", "the plugin is not running");
  bool known = false;
  for (const J &x : r->manifest().permissions["exports"].items()) known = known || x["name"].str() == name;
  if (!known) return refuse("no-permission", rigplug::text::display(name, 40) + " is not one of the plugin's exports");
  Mine &m = mine(*r);
  if (m.invokes.size() >= 4) return refuse("rate-limited", "the plugin has not answered its last presses");
  if (!m.presses.take(now())) return refuse("rate-limited", "too many presses");
  const J msg = r->session()->call("action.invoke", J::obj({{"name", name}}));
  const std::string callId = msg["id"].str();
  m.invokes.insert(callId);
  r->deliver(msg);
  s_.later(static_cast<int>(limits.actTimeout * 1000), [this, w = std::weak_ptr<Runner>(r), run = r->run(), callId] {
    const auto q = w.lock();
    if (!q || q->run() != run || !q->session() || !mine(*q).invokes.erase(callId)) return;
    q->session()->forgetCall(callId);  // one that never answers doesn't block the next presses
  });
  return J::obj({{"ok", true}});
}
void PluginHost::answered(Runner &r, const std::string &callId, const std::string &method, bool ok) {
  if (method == "action.invoke" && mine(r).invokes.erase(callId)) ++stats[ok ? "invokeOk" : "invokeFailed"];
}

// ---- panels --------------------------------------------------------------------------------------------------------

void PluginHost::panel(Runner &r, const std::string &m, const J &a, const Answer &done) {
  if (m == "settings.set") {
    J set;
    std::vector<std::string> unset;
    if (const auto e = rigplug::checkSettingsSet(a, r.manifest(), set, unset)) return done(*e);
    if (!set.isObj()) set = J::obj();
    return store_->handle("pluginSetSettings", J::obj({{"id", r.id()}, {"values", set}, {"unset", J::strings(unset)}}), [done](const std::string &json) {
      const auto v = J::parse(json);
      if (v && (*v)["ok"].yes()) return done(J(nullptr));
      done(no("invalid", "settings.set: " + (v ? (*v)["error"].str() : "failed")));
    });
  }
  const auto &model = r.session()->panel();
  if (m == "panel.set") {
    tell("pluginPanel", J::arr({r.id(), J::obj({{"op", "set"}, {"items", model.items()}})}));
  } else {
    const J item = model.find(a["id"].str());
    if (item.none()) return done(no("invalid", "panel.update: no such item"));
    tell("pluginPanel", J::arr({r.id(), J::obj({{"op", "update"}, {"item", item}})}));
  }
  if (phones_.isOpen(r.id())) phonesChanged();
  done(J(nullptr));
}

/** A plugin's tab, or its card's head: one without a panel goes by its name. */
J PluginHost::tab(const Installed &p) {
  const auto r = runner(p.id());
  const auto is = store_->standing(p);
  const auto t = rigplug::panelTab(r ? Runner::name(r->state()) : "stopped", p.manifest->kind, is.blocked, paused_, is.missing, is.approved);
  return J::obj({{"id", p.id()},
                 {"title", rigplug::text::display(p.manifest->panelTitle.value_or(p.manifest->name), 24)},
                 {"name", rigplug::text::display(p.manifest->name, rigplug::text::kName)},
                 {"state", t.state}, {"canStart", t.canStart}, {"why", t.why},
                 {"window", p.manifest->window ? rigplug::text::display(p.manifest->window->title, 24) : ""}});
}

/** Every enabled plugin with a panel. */
J PluginHost::tabs() {
  J out = J::arr();
  auto all = store_->list();
  std::sort(all.begin(), all.end(), [](const Installed &a, const Installed &b) { return a.id() < b.id(); });
  for (const auto &p : all) if (p.enabled && p.manifest->panelTitle) out.push(tab(p));
  phonesAble(all);
  return out;
}

void PluginHost::listChanged() {
  if (quitting_ || std::exchange(tabsPending_, true)) return;
  s_.later(100, [this] {
    tabsPending_ = false;
    if (!quitting_) pushTabs();
  });
}
void PluginHost::pushTabs() {
  const J l = tabs();
  if (l.dump() == tabsSent_) return;
  tabsSent_ = l.dump();
  tell("pluginPanels", J::arr({l}));
}

bool PluginHost::input(const std::string &id, const std::string &item, const J &value) {
  const auto r = runner(id);
  if (!r || !r->running()) return false;
  const J ev = r->session()->panelInput(item, value, now());
  if (ev.none()) return false;
  r->session()->userInput(now());
  r->deliver(ev);
  if (phones_.isOpen(id)) phonesChanged();
  return true;
}

// ---- the phones' cards ----------------------------------------------------------------------------------------------

bool PluginHost::isShown(const std::string &id) const {
  const auto it = panelShown_.find(id);
  return (it != panelShown_.end() && it->second) || phones_.isOpen(id);
}
/** panel.shown to the plugin when `change` made its panel, tab or card, appear or go. */
void PluginHost::showing(const std::string &id, const std::function<void()> &change) {
  const bool was = isShown(id);
  change();
  const auto r = runner(id);
  if (isShown(id) == was || !r || !r->running()) return;
  if (const J ev = r->session()->panelShown(!was); !ev.none()) r->deliver(ev);
}

/** Its session or sounds began or ended (`why`: Rig's reason for an end). */
void PluginHost::sounding(const std::string &id, const std::string &why) {
  const auto it = playing_.find(id);
  phones_.plays.heard(id, plays_.playing().count(id) || (it != playing_.end() && !it->second.ids.empty()), why);
  phonesChanged();
}

void PluginHost::phonesAble(const std::vector<Installed> &all) {
  std::vector<std::pair<std::string, std::string>> l;
  for (const auto &p : all) {
    if (p.enabled && (rigplug::allows(*p.manifest, "play") || rigplug::allows(*p.manifest, "sounds"))) l.push_back({p.manifest->name, p.id()});
  }
  std::sort(l.begin(), l.end());
  std::vector<std::string> ids;
  for (const auto &x : l) ids.push_back(x.second);
  if (ids == phones_.able) return;
  phones_.able = ids;
  phonesChanged();
}
void PluginHost::phonesOpen(const std::vector<std::string> &ids) {
  const auto was = phones_.open;
  const auto in = [](const std::vector<std::string> &l, const std::string &id) { return std::find(l.begin(), l.end(), id) != l.end(); };
  for (const auto &id : was) if (!in(ids, id)) showing(id, [&] { std::erase(phones_.open, id); });
  for (const auto &id : ids) if (!in(was, id)) showing(id, [&] { phones_.open.push_back(id); });
}

/** At most every 0.1 s, and nothing while the remote is off. */
void PluginHost::phonesChanged() {
  if (quitting_ || !publish || std::exchange(phonesPending_, true)) return;
  s_.later(100, [this] {
    phonesPending_ = false;
    if (!quitting_) publishPhones();
  });
}
void PluginHost::publishPhones() {
  J list = J::arr(), can = J::arr();
  for (const auto &c : phones_.list()) {
    const auto p = store_->load(c.id);
    if (!p || !p->enabled) continue;
    J t = tab(*p);
    t.remove("window").set("play", rigplug::cards::name(c.play));  // Open window is the PC's
    if (c.open) {
      const auto r = runner(c.id);
      t.set("items", J::arr(r && r->running() ? rigplug::cards::pick(r->session()->panel().items()) : std::vector<J>()));
    }
    list.push(t);
  }
  for (const auto &id : phones_.gone()) list.push(J::obj({{"id", id}, {"state", "gone"}}));
  for (const auto &id : phones_.can()) {
    const auto p = store_->load(id);
    if (!p || !p->enabled) continue;
    const J t = tab(*p);
    can.push(J::obj({{"id", id}, {"title", t["title"]}, {"name", t["name"]}}));
  }
  J m = J::obj({{"ack", phones_.ack}, {"list", list}, {"can", can}});
  if (phones_.asleep) m.set("asleep", true);
  const std::string json = m.dump();
  if (json == phonesSent_ || !publish(json)) return;
  phonesSent_ = json;
  ++stats["published"];
}

void PluginHost::remoteChanged() {
  phonesOpen({});
  phones_.reset();
  phonesSent_.clear();
  phonesChanged();
}

void PluginHost::asleep(bool on) {
  phones_.asleep = on;
  if (publish) publishPhones();
}

void PluginHost::closeWindows() {
  std::vector<PluginWindow *> all;
  for (const auto &[id, w] : windows_) all.push_back(w.get());
  for (const auto w : all) w->close("user");
}

void PluginHost::phone(const std::string &json) {
  const auto m = J::parse(json);
  if (!m) return;
  if ((*m)["do"].str() == "open") {
    std::vector<std::string> ids;
    for (const J &x : (*m)["ids"].items()) ids.push_back(x.str());
    phonesOpen(ids);
    return publishPhones();  // the phone that just opened it waits for this
  }
  phones_.saw((*m)["n"].whole(0));
  ++stats[phoneSaid(*m) ? "phone" : "phoneRefused"];
  phonesChanged();  // refused or not: the phones hear what stands
}
bool PluginHost::phoneSaid(const J &m) {
  const std::string id = m["id"].str(), what = m["do"].str();
  if (!phones_.knows(id)) return false;
  const auto r = runner(id);
  if (what == "start") return store_->start(id, false).empty();  // it forgives no crashes
  if (!r || !r->running()) return false;
  if (what == "stop") {
    r->stop("user");
    return true;
  }
  if (what != "input") return false;
  const J ev = r->session()->phoneInput(m["item"].str(), m["value"], m["seen"], now());
  if (ev.none()) return false;
  r->deliver(ev);
  tell("pluginPanel", J::arr({id, J::obj({{"op", "update"}, {"item", r->session()->panel().find(m["item"].str())}})}));
  return true;
}

// ---- windows --------------------------------------------------------------------------------------------------------

PluginWindow *PluginHost::window(const std::string &id) const {
  const auto it = windows_.find(id);
  return it == windows_.end() ? nullptr : it->second.get();
}

void PluginHost::windows(Runner &r, const std::string &m, const J &a, const Answer &done) {
  const auto w = window(r.id());
  if (m == "window.open") {
    if (const auto why = openWindow(r.id()); !why.empty()) return done(no("failed", m + ": " + why));
  } else if (m == "window.close") {
    if (w) w->close("plugin");
  } else {
    const std::string why = w && w->loaded() ? w->send(a["data"]) : "closed";
    if (!why.empty()) return done(no(why == "busy" ? "busy" : "failed", m + (why == "busy" ? ": the window isn't keeping up" : why == "closed" ? ": no window is open" : ": the data can't be sent")));
  }
  done(J(nullptr));
}

std::string PluginHost::openWindow(const std::string &id) {
  const auto r = runner(id);
  if (!r || !r->running()) return "the plugin isn't running";
  if (!r->manifest().window) return "the plugin has no window";
  if (const auto w = window(id)) {
    w->front();
    return "";
  }
  auto w = std::make_unique<PluginWindow>(*this, r);
  PluginWindow *p = w.get();
  windows_[id] = std::move(w);
  const std::string why = p->open();
  if (!why.empty()) windows_.erase(id);
  return why;
}

void PluginHost::windowGone(PluginWindow *w, const std::string &reason) {
  const std::string id = w->id();
  if (const auto it = windows_.find(id); it != windows_.end() && it->second.get() == w) {
    s_.post([gone = std::shared_ptr<PluginWindow>(std::move(it->second))] {});  // it is still in one of its own calls
    windows_.erase(it);
  }
  const auto r = runner(id);
  if (reason.empty() || !r || !r->running()) return;
  if (const J ev = r->session()->event("window", "window.closed", J::obj({{"reason", reason}})); !ev.none()) r->deliver(ev);
  if (reason != "crash") return;
  // one crash closes the window and no more; as many as the plugin's own crash rule allows stop it
  const int n = windowCrashes_.try_emplace(id, limits.crashWindow).first->second.add(now());
  if (n < limits.crashMax) return;
  windowCrashes_.erase(id);
  r->windowCrashLoop(n);
}

// ---- rigShell ------------------------------------------------------------------------------------------------------

const std::set<std::string> &PluginHost::shellMethods() {
  static const std::set<std::string> all = [] {
    std::set<std::string> s = {"pluginStart", "pluginStop", "pluginPauseAll", "pluginLogs", "pluginInvoke", "pluginStateEvent", "pluginPlayEvent",
                               "pluginSetPlayUnder", "pluginSoundEvent", "pluginSounds", "pluginSoundsAdd", "pluginSoundRemove", "pluginPanels",
                               "pluginPanelInput", "pluginPanelShown", "pluginPanelStart", "pluginWindowOpen", "pluginSurroundEvent", "pluginKeysEvent",
                               "pluginGrantList", "pluginGrantPick", "pluginGrantRevoke", "pluginImportScan", "pluginImportRun", "pluginImportCancel", "pluginImportState"};
    const auto &theirs = rigplug::Plugins::methods();
    s.insert(theirs.begin(), theirs.end());
    return s;
  }();
  return all;
}

void PluginHost::handle(const std::string &m, const J &b, Reply reply) {
  const auto &theirs = rigplug::Plugins::methods();
  if (std::find(theirs.begin(), theirs.end(), m) != theirs.end()) return store_->handle(m, b, std::move(reply));
  const std::string id = b["id"].str();
  const auto r = runner(id);
  const auto ok = [&](bool on) { reply(on ? R"({"ok":true})" : R"({"ok":false})"); };
  const auto said = [&](const std::string &why) { reply(why.empty() ? R"({"ok":true})" : J::obj({{"ok", false}, {"error", why}}).dump()); };
  if (m == "pluginStart" || m == "pluginPanelStart") {
    said(store_->start(id, true));
    return listChanged();
  }
  if (m == "pluginStop") return stop(id, "user", [reply] { reply(R"({"ok":true})"); });
  if (m == "pluginPauseAll") {
    paused_ = b["on"].yes();
    if (paused_) for (const auto &[x, run] : std::map(runners_)) run->stop("user");
    store_->changed();
    listChanged();
    return reply(J::obj({{"ok", true}, {"paused", paused_}}).dump());
  }
  if (m == "pluginLogs") {
    J lines = J::arr();
    if (r) for (const auto &l : r->logs()) lines.push(J::obj({{"at", l.at}, {"level", l.level}, {"text", l.text}}));
    return reply(J::obj({{"lines", lines}}).dump());
  }
  if (m == "pluginInvoke") return reply(invoke(id, b["name"].str()).dump());
  if (m == "pluginStateEvent") {
    const std::string t = b["topic"].str();
    if (!watched_.count(t)) return ok(false);
    latest_[t] = b["value"].none() ? J(nullptr) : b["value"];
    for (const auto &[x, run] : runners_) if (mine_.count(x) && mine_[x].topics.count(t)) offer(run, t);
    return ok(true);
  }
  if (m == "pluginPlayEvent") return playEvent(b, reply);
  if (m == "pluginSoundEvent") return soundEvent(b, reply);
  if (m == "pluginSetPlayUnder") {
    if (!rigplug::validId(id)) return said("not installed");
    setPlayUnder(id, b["on"].yes());
    return ok(true);
  }
  if (m == "pluginPanels") {  // a page that loads: the tabs, and what each running plugin's panel has
    const J l = tabs();
    tabsSent_ = l.dump();
    J items = J::obj();
    for (const J &t : l.items()) {
      const auto x = runner(t["id"].str());
      if (x && x->running() && !x->session()->panel().items().none()) items.set(x->id(), x->session()->panel().items());
    }
    return reply(J::obj({{"panels", l}, {"items", items}}).dump());
  }
  if (m == "pluginPanelInput") return said(input(id, b["item"].str(), b["value"]) ? "" : "refused");
  if (m == "pluginPanelShown") {
    showing(id, [&] { panelShown_[id] = b["shown"].yes(); });
    return ok(true);
  }
  if (m == "pluginWindowOpen") return said(openWindow(id));
  if (m == "pluginSurroundEvent") {
    const std::string mode = b["mode"].str();
    if (!rigplug::surround::isMode(mode)) return ok(false);
    if (std::exchange(surround_, mode) != mode) {
      for (const auto &[x, run] : runners_) {
        if (!run->running()) continue;
        if (const J ev = run->session()->surroundEvent(mode); !ev.none()) run->deliver(ev);
      }
    }
    return ok(true);
  }
  if (m == "pluginKeysEvent") {
    const auto it = hearing_.find(id);
    if (it == hearing_.end() || it->second != b["session"].whole(-1) || !r || r->run() != it->second || !r->running()) return ok(false);
    const J ev = r->session()->keysEvent(b["name"].str(), b["data"]);
    if (!ev.none()) r->deliver(ev);
    return ok(!ev.none());
  }
  if (m == "pluginSounds") {
    const auto p = store_->load(id);
    if (!p) return said("not installed");
    return listSounds(*p, true, [reply](J v) { reply(v.set("ok", true).dump()); });
  }
  if (m == "pluginSoundsAdd") {
    const auto p = store_->load(id);
    if (!p || !rigplug::allows(*p->manifest, "sounds")) return said("not installed");
    return addSounds(id, [reply](const J &v) { reply(v.dump()); });
  }
  if (m == "pluginSoundRemove") return removeSound(id, b["sound"].str(), [reply](bool was) { reply(was ? R"({"ok":true})" : R"({"ok":false,"error":"no such sound"})"); });
  if (m == "pluginGrantList") return reply(R"({"grants":[]})");
  said("Worship Rig for Windows can’t run plugins that import sounds yet");
}

}  // namespace rigwin
