#include "runner.h"

#include <algorithm>
#include <cmath>

#include "host.h"
#include "text.h"

namespace rigwin {

using rigplug::Installed;
using rigplug::Out;
using rigplug::Outs;
using rigplug::Session;

const char *Runner::name(State s) {
  static const char *const names[] = {"stopped", "starting", "running", "stopping", "restarting", "failed", "suspended"};
  return names[static_cast<int>(s)];
}

Runner::Runner(PluginHost &h, Installed p) : host_(h), plugin_(std::move(p)), limits_(h.limits), crash_(h.limits) {}

double Runner::now() const { return host_.now(); }
std::string Runner::shownName() const { return rigplug::text::display(manifest().name, rigplug::text::kName); }

void Runner::setState(State s, const std::string &event) {
  state_ = s;
  host_.runEvent(*this, event);
}

void Runner::after(double sec, std::function<void()> f) {
  host_.services().later(static_cast<int>(std::ceil(sec * 1000)), [w = weak_from_this(), g = gen_, f = std::move(f)] {
    if (const auto r = w.lock(); r && r->gen_ == g) f();
  });
}

// ---- start ---------------------------------------------------------------------------------------------------------

void Runner::start(bool user) {
  if (state_ == State::suspended || page_ || state_ == State::starting) return;
  if (user) crash_.reset();
  crashStopped_ = false;
  reason_.clear();
  ++gen_;
  ++seen.starts;
  setState(State::starting, "starting");
  open();
}

void Runner::open() {
  const auto files = std::make_shared<PluginFiles>(host_, plugin_, limits_, false);
  const auto w = weak_from_this();
  const int g = gen_;
  const auto mine = [w, g](auto f) {
    return [w, g, f](auto... a) {
      if (const auto r = w.lock(); r && r->gen_ == g) f(*r, a...);
    };
  };
  files->limited = mine([](Runner &r) { r.schemeLimited(); });
  files->served = mine([](Runner &r, std::string what) { if (r.seen.served.size() < 500) r.seen.served.push_back(std::move(what)); });

  PluginPage::Setup s;
  s.id = id();
  s.parent = HWND_MESSAGE;
  s.channel = host_.script("channel.js", "var __rigPluginChannelConfig = " + limits_.channelConfig().dump() + ";\n");
  s.page = host_.script("page.js", "");
  s.serve = [files](const std::string &path, std::function<void(PluginPage::File)> done) { files->serve(path, std::move(done)); };
  page_ = std::make_shared<PluginPage>(host_.browser(), std::move(s));
  page_->on_.up = mine([](Runner &r, J f) {
    r.seen.up = f;
    if (r.session_) r.apply(r.session_->up(f));
  });
  page_->on_.frame = mine([](Runner &r, J f) {
    if (!r.session_) return;
    // stopped before its hello: it is never welcomed
    if (r.state_ == State::stopping && !r.session_->helloed()) return;
    if (f["k"].str() == "msg") r.apply(r.session_->message(f["s"].str(), r.now()));
    else if (f["k"].str() == "drop") r.apply(r.session_->dropped(static_cast<int>(std::min<int64_t>(f["n"].whole(), 10000)), static_cast<int>(std::min<int64_t>(f["bad"].whole(), 10000)), r.now()));
  });
  page_->on_.failed = mine([](Runner &r, std::string why) {
    if (r.state_ == State::stopping) return r.close();
    if (why.rfind("the page did not load", 0) == 0) r.dropped(why);
    else r.end(why, false);  // its sandbox, or no page at all: starting again won't help
  });
  page_->on_.ended = mine([](Runner &r) {
    ++r.seen.crashes;
    r.failed("its process ended");
  });
  page_->on_.refused = mine([](Runner &r, std::string what) {
    if (r.seen.refused.size() < 100) r.seen.refused.push_back(what);
    if (r.seen.refused.size() <= 20) r.host_.log("plugin " + r.id() + ": refused " + rigplug::text::display(what, 200));
  });

  auto &store = host_.plugins();
  Session::Start st;
  st.rigVersion = host_.services().rigVersion;
  st.extra = host_.methods();
  st.settings = store.settings(plugin_);
  st.storedVersion = store.settingsStoredVersion(id());
  st.grants = manifest().permissions;
  if (!st.grants.isObj()) st.grants = J::obj();
  if (!st.grants["read"].isArr()) st.grants.set("read", J::arr());
  st.pastSecrets = secrets_;
  if (manifest().pack) {
    st.soundPack = [this] {
      const auto j = J::parse(host_.plugins().packGreeting(plugin_));
      return j ? *j : J();
    };
  }
  session_ = std::make_unique<Session>(plugin_.manifest, limits_, std::move(st));
  secrets_ = session_->secrets();
  run_ = host_.nextRun();
  after(limits_.helloTimeout, [this] {
    if (state_ == State::starting && session_ && !session_->helloed()) dropped("no hello within " + std::to_string(static_cast<int>(limits_.helloTimeout)) + " s");
  });
  page_->open();
}

// ---- what the session says ------------------------------------------------------------------------------------------

void Runner::apply(Outs outs) {
  const int g = gen_;
  for (auto &o : outs) {
    if (g != gen_ || !session_) return;
    switch (o.what) {
      case Out::Do::send: deliver(o.value); break;
      case Out::Do::end: return end(o.text, o.flag);
      case Out::Do::ready:
        if (state_ != State::starting) break;  // welcomed while it is being stopped: it stays stopping
        ++seen.readies;
        setState(State::running, "ready");
        ping();
        break;
      case Out::Do::migrating:
        after(limits_.migrateTimeout, [this] { if (session_) apply(session_->migrateTimedOut()); });
        break;
      case Out::Do::storeSettings: host_.plugins().storeSettings(plugin_, o.value); break;
      case Out::Do::act: act(o); break;
      case Out::Do::hostCall: hostCall(o); break;
      case Out::Do::hostResult: host_.answered(*this, o.callId.str(), o.name, o.flag); break;
      case Out::Do::status: host_.plugins().changed(); break;
      case Out::Do::log: log(o.name, o.text); break;
      case Out::Do::notify: host_.notify(*this, o.text); break;
      case Out::Do::storageGet: {
        const J &v = host_.plugins().storage(id())[o.name];
        deliver(session_->ok(o.callId, v.none() ? J(nullptr) : v));
        break;
      }
      case Out::Do::storageSet: {
        const std::string e = host_.plugins().storageSet(id(), o.name, o.value, static_cast<size_t>(limits_.storageMaxBytes));
        deliver(e.empty() ? session_->ok(o.callId, nullptr) : Session::error(o.callId, e, "storage.set: " + e));
        break;
      }
      case Out::Do::bye:
        if (state_ == State::stopping) close();
        return;
      case Out::Do::refused:
        // never the arguments: a secret could be in them
        if (++seen.codes[o.text] <= 20) host_.log("plugin " + id() + ": refused " + rigplug::text::display(o.name, 80) + " (" + o.text + ")");
        break;
    }
  }
}

void Runner::act(const Out &o) {
  if (state_ != State::running) return apply(session_->actResult(o.callId, J::obj({{"ok", false}, {"error", "stopped"}})));
  host_.act(*this, ++acts_, o.name, o.value, [w = weak_from_this(), g = gen_, id = o.callId](const J &ack) {
    if (const auto r = w.lock(); r && r->gen_ == g && r->session_) r->apply(r->session_->actResult(id, ack));
  });
}

void Runner::hostCall(const Out &o) {
  const J callId = o.callId;
  const std::string method = o.name;
  if (state_ != State::running) {
    session_->answered(callId);
    return deliver(Session::error(callId, "stopped", method + ": the plugin is being stopped"));
  }
  host_.call(*this, method, o.value, [w = weak_from_this(), g = gen_, callId, method](const rigplug::Result<J> &v) {
    const auto r = w.lock();
    if (!r || r->gen_ != g || !r->session_) return;
    r->session_->answered(callId);
    if (v) return r->deliver(r->session_->ok(callId, *v));
    const auto &e = v.error();
    r->deliver(Session::error(callId, Session::errorCode(e.code), e.message));
    r->refusedBy(e.code, method);
  });
}

void Runner::refusedBy(const std::string &code, const std::string &what) {
  if (session_) apply(session_->handlerRefused(Session::errorCode(code), what, now()));
}
void Runner::schemeLimited() { if (session_) apply(session_->schemeLimited(now())); }

void Runner::log(const std::string &level, const std::string &text) {
  logs_.push_back({host_.wallMs(), level, text});
  if (logs_.size() > 200) logs_.pop_front();
  host_.log("plugin " + id() + " [" + level + "] " + text);
  host_.plugins().changed();
}

void Runner::settingsChanged(const J &all) {
  if (!session_) return;
  const J ev = session_->settingsChanged(all);
  secrets_ = session_->secrets();
  for (auto &l : logs_) l.text = rigplug::text::redact(l.text, secrets_);
  if (!ev.none()) deliver(ev);
}

// ---- to the page ----------------------------------------------------------------------------------------------------

/** Everything of one turn of the UI thread goes in one script call. */
void Runner::deliver(const J &m) {
  if (!page_ || !session_) return;
  std::string note;
  std::string s = session_->wire(m, note);
  if (!note.empty()) host_.log("plugin " + id() + ": " + note);
  if (s.empty()) return;
  if (outbox_.empty()) host_.services().post([w = weak_from_this(), g = gen_] {
    if (const auto r = w.lock(); r && r->gen_ == g) r->flush();
  });
  outbox_.push_back(std::move(s));
}
void Runner::flush() {
  if (page_ && !outbox_.empty()) page_->say("__rigPluginIn", outbox_);
  outbox_.clear();
}
void Runner::deliverText(const std::string &text, std::function<void()> taken) {
  if (!running()) return taken();
  flush();  // what was said before it arrives before it
  page_->say("__rigPluginIn", {text}, std::move(taken));
}

void Runner::ping() {
  after(limits_.pingEvery, [this] {
    if (!session_ || (state_ != State::running && state_ != State::stopping)) return;
    if (session_->pongOverdue(now())) return dropped("no pong within " + std::to_string(static_cast<int>(limits_.pongTimeout)) + " s");
    deliver(session_->ping(now()));
    ping();
  });
}

// ---- stop and failure -----------------------------------------------------------------------------------------------

void Runner::whenStopped(std::function<void()> f) {
  if (state_ == State::stopping) waiters_.push_back(std::move(f));
  else f();
}

void Runner::stop(const std::string &why, std::function<void()> done) {
  if (done) waiters_.push_back(std::move(done));
  if (page_ && state_ == State::stopping) return;  // a second stop only waits
  if (!page_) {
    ++gen_;  // a restart that waits is void
    if (state_ != State::suspended && state_ != State::failed && state_ != State::stopped) setState(State::stopped, "stopped");
    return settle();
  }
  reason_ = why;
  if (session_) session_->stopSent();
  deliver(J::obj({{"v", 1}, {"t", "stop"}, {"reason", why}}));
  setState(State::stopping, "stopping");
  after(limits_.stopGrace, [this] { if (state_ == State::stopping) close(); });
}

void Runner::stopNow() {
  if (page_) close(true);
  ++gen_;
  if (state_ != State::suspended) state_ = State::stopped;
}

void Runner::settle() {
  for (auto &f : std::exchange(waiters_, {})) f();
}

/** No hello, no pong, a page that didn't load: then the crash rule. */
void Runner::dropped(const std::string &why) {
  ++seen.drops;
  host_.log("plugin " + id() + ": dropped: " + why);
  failed(why);
}

void Runner::failed(const std::string &why) {
  if (state_ == State::stopping) return close();  // it was going anyway: it never restarts
  const auto self = shared_from_this();
  close();
  reason_ = why;
  const double wait = crash_.failed(now());
  if (wait >= 0) {
    host_.log("plugin " + id() + ": " + why + "; again in " + std::to_string(static_cast<int>(wait)) + " s");
    setState(State::restarting, "restarting");
    after(wait, [this] {
      if (state_ != State::restarting) return;
      state_ = State::stopped;
      start(false);
    });
    return;
  }
  crashStopped_ = true;
  reason_ = "stopped after " + std::to_string(limits_.crashMax) + " failures in " + std::to_string(static_cast<int>(limits_.crashWindow / 60)) + " minutes: " + why;
  host_.log("plugin " + id() + ": " + reason_);
  setState(State::stopped, "stopped");
  settle();
}

/** Never restarts by itself: the sandbox, a wrong hello, misbehaviour; `suspend`: until Worship Rig restarts. */
void Runner::end(const std::string &why, bool suspend) {
  const auto self = shared_from_this();
  close();
  reason_ = why;
  host_.log("plugin " + id() + (suspend ? ": suspended for this session: " : ": stopped: ") + why);
  setState(suspend ? State::suspended : State::failed, suspend ? "suspended" : "failed");
  settle();
}

void Runner::windowCrashLoop(int n) {
  if (!page_ || state_ == State::stopping) return;
  const auto self = shared_from_this();
  close();
  crashStopped_ = true;
  reason_ = "stopped: its window crashed " + std::to_string(n) + " times in " + std::to_string(static_cast<int>(limits_.crashWindow / 60)) + " minutes";
  host_.log("plugin " + id() + ": " + reason_);
  setState(State::stopped, "stopped");
  settle();
}

/** The page and its process go. A stop that waited for it is done. */
void Runner::close(bool now) {
  const auto self = shared_from_this();
  flush();
  ++gen_;
  if (session_) secrets_ = session_->secrets();
  if (const auto p = std::exchange(page_, nullptr)) p->close(now);
  session_.reset();
  if (state_ != State::stopping) return;
  setState(State::stopped, "stopped");
  settle();
}

// ---- its files ------------------------------------------------------------------------------------------------------

static const char *mime(const std::string &rel) {
  static const std::map<std::string, const char *> types = {
      {"js", "text/javascript; charset=utf-8"}, {"mjs", "text/javascript; charset=utf-8"}, {"json", "application/json"},
      {"html", "text/html; charset=utf-8"}, {"css", "text/css; charset=utf-8"}, {"wasm", "application/wasm"},
      {"svg", "image/svg+xml"}, {"png", "image/png"}, {"txt", "text/plain; charset=utf-8"}};
  const size_t dot = rel.find_last_of("./");
  const auto it = dot == std::string::npos || rel[dot] == '/' ? types.end() : types.find(rigplug::lower(rel.substr(dot + 1)));
  return it == types.end() ? "application/octet-stream" : it->second;
}

static std::string escaped(const std::string &path) {
  std::string out;
  for (const char c : path) {
    if (isalnum(static_cast<unsigned char>(c)) || strchr("-._~/!$'()*+,;=:@", c)) {
      out += c;
    } else {
      char b[4];
      snprintf(b, sizeof b, "%%%02X", static_cast<unsigned>(static_cast<unsigned char>(c)));
      out += b;
    }
  }
  return out;
}

void PluginFiles::serve(const std::string &path, std::function<void(PluginPage::File)> done0) {
  const auto done = [this, path, done0 = std::move(done0)](PluginPage::File f) {
    if (served) served(path + " " + std::to_string(f.status));
    done0(std::move(f));
  };
  const std::string rel = path.empty() ? "" : path.substr(1);
  const bool home = rel.empty() && !window_;
  const bool listed = !rel.empty() && plugin_.files.count(rel) > 0 && rigplug::validRelativePath(rel);
  if (!gate_.allow(home ? "/" : listed ? rel : "", host_.now())) {
    done({503, "text/plain", "busy"});
    if (limited) limited();
    return;
  }
  if (home && host_.browser().bare) {
    return done({200, "text/html; charset=utf-8", "<!doctype html><title>plugin</title><body><script type=\"module\" src=\"/" + escaped(plugin_.manifest->entry) + "\"></script>"});
  }
  if (home) {
    return done({200, "text/html; charset=utf-8",
                 std::string("<!doctype html><html><head><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"") + kPluginCsp +
                     "\"><title>plugin</title></head><body><script type=\"module\" src=\"/" + escaped(plugin_.manifest->entry) + "\"></script></body></html>"});
  }
  if (!listed) return done({404, "text/plain", "not found"});
  host_.fileWork([self = shared_from_this(), rel, done] {
    auto body = rigplug::readFile(self->plugin_, rel);
    self->host_.services().post([self, rel, done, body = std::move(body)]() mutable {
      if (body) return done({200, mime(rel), std::move(*body)});
      self->host_.log("plugin " + self->plugin_.id() + ": " + rel + " is missing or changed since it was installed: not served");
      done({404, "text/plain", "not found"});
    });
  });
}

}  // namespace rigwin
