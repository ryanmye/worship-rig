#include "net_broker.h"

#include <algorithm>
#include <atomic>

namespace rigplug::net {

using Clock = std::chrono::steady_clock;

static Error no(const char *code, std::string why) { return Error{code, std::move(why)}; }
/** The wire's words: a connection that went astray is `scope`, everything else failed. */
static Error wire(const std::string &why) { return why.rfind("scope: ", 0) == 0 ? no("scope", why.substr(7)) : no("failed", why); }

Hub::~Hub() {
  const std::lock_guard<std::mutex> l(gate_->m);
  gate_->post = nullptr;
}

struct Broker::Socket {
  explicit Socket(const NetLimits &l) : decoder(l.wsMaxPayload, l.wsMaxFragments), in(l.wsIn), control(l.wsControl) {}
  std::string id;
  enum class State { connecting, open, closing, gone } state = State::connecting;  // UI thread

  // bytes handed over and not written yet, the plugin's and Rig's own alike (any thread)
  std::atomic<size_t> queued{0};
  bool reserve(size_t n, size_t max) {
    if (queued.fetch_add(n) + n <= max) return true;
    queued -= n;
    return false;
  }
  std::atomic<bool> closeSent{false};  // a close frame is on its way: it gets its time

  // the loop's thread
  std::shared_ptr<Conn> conn;
  std::string head;
  bool agreed = false, finished = false, pong = false;
  ws::Decoder decoder;
  Bucket in, control;
};

struct Broker::Call {
  std::string method;
  J headers;
  std::optional<std::string> body;
  Host origin;
  Done done;
  bool answered = false;
  std::shared_ptr<Conn> conn;  // the loop's thread
};

// ---- the checks --------------------------------------------------------------------------------------------------------

void Broker::said(const std::string &error) {
  lastError = error;
  if (s_.changed) s_.changed();
}
void Broker::refuse(const Error &e, const Done &done) {
  ++stats["refused." + e.code];
  said(e.message);
  done(e);
}
void Broker::connected(const Addr &a) {
  ++connections;
  connectedTo.push_back(a.text());
  if (connectedTo.size() > 16) connectedTo.erase(connectedTo.begin());
  if (s_.changed) s_.changed();
}

Result<std::pair<Url, Entry>> Broker::admit(const J &url, const std::set<std::string> &protos) const {
  if (!url.isStr()) return no("invalid", "url");
  const auto u = Url::parse(url.str(), protos, s_.limits.urlMaxChars);
  if (!u) return u.error();
  const Entries now = entries(s_.entries, s_.settings ? s_.settings() : J::obj());
  if (const Entry *e = match(*u, now)) return std::pair(*u, *e);
  std::string why;
  for (const auto &p : now.problems) why += (why.empty() ? " (" : "; ") + p;
  return no("no-permission", u->proto + "://" + u->authority() + ": not in this plugin's net permission" + (why.empty() ? "" : why + ")"));
}

/** Its addresses, looked up off the UI thread and each one checked; the first is the one to connect to. */
void Broker::resolve(const Url &u, const Entry &e, std::function<void(const Result<Checked> &)> done) {
  const auto finish = [this, u, e, done](const std::vector<Addr> &found) {
    if (found.empty()) return done(no("failed", u.host.text() + " did not resolve"));
    Guard g;
    g.scope = e.scope;
    g.own = ownAddresses();
    g.loopbackAsLan = hub_->loopbackAsLan;
    if (g.loopbackAsLan) g.own.erase(*v4("127.0.0.1"));
    g.port = e.port;
    const bool here = std::any_of(found.begin(), found.end(), [&](const Addr &a) { return isThisPc(a, g.own); });
    if (here && s_.rigPortsNow) g.rigPortsNow = s_.rigPortsNow();
    if (const auto bad = g.check(found)) return done(*bad);
    done(Checked{found[0], g.loopbackAsLan || isThisPc(found[0], g.own)});
  };
  if (u.host.ip) return finish({*u.host.ip});
  ++stats["resolves"];
  if (hub_->fakeNames) return finish(hub_->fakeNames(u.host.name).value_or(std::vector<Addr>()));
  // a lookup can't be stopped, and a dead name server holds each one for tens of seconds: a few at a time, counted
  // until they really return. `busy`: the network's doing, which counts nothing against the plugin
  const auto mine = hub_->resolvingBy.find(s_.plugin);
  if (mine != hub_->resolvingBy.end() && mine->second >= s_.limits.resolvesPerPlugin) return done(no("busy", "net: too many names resolving at once"));
  if (hub_->resolving >= s_.limits.resolvesInAll) return done(no("busy", "net: too many names resolving in Rig at once"));
  ++hub_->resolvingBy[s_.plugin];
  ++hub_->resolving;
  const auto answered = std::make_shared<bool>(false);
  const auto once = [answered, finish, w = weak_from_this()](const std::vector<Addr> &a) {
    if (std::exchange(*answered, true)) return;
    if (const auto b = w.lock()) finish(a);
  };
  const auto back = [gate = hub_->gate_, h = std::weak_ptr<Hub>(hub_), plugin = s_.plugin, once](std::vector<Addr> a) {
    gate->say([h, plugin, once, a = std::move(a)] {
      if (const auto hub = h.lock()) {
        --hub->resolving;
        if (--hub->resolvingBy[plugin] <= 0) hub->resolvingBy.erase(plugin);
      }
      once(a);
    });
  };
  hub_->later(static_cast<int>(s_.limits.resolveTimeout * 1000), [once] { once({}); });
  if (hub_->slowNames) return hub_->slowNames(u.host.name, back);
  std::thread([name = u.host.name, back] { back(lookUp(name)); }).detach();
}

// ---- WebSocket ----------------------------------------------------------------------------------------------------------

size_t Broker::queued(const std::string &sock) const {
  const auto it = sockets_.find(sock);
  return it == sockets_.end() ? 0 : it->second->queued.load();
}
int Broker::openSockets() const {
  return static_cast<int>(std::count_if(sockets_.begin(), sockets_.end(), [](const auto &s) { return s.second->state == Socket::State::open; }));
}
J Broker::status() const {
  return J::obj({{"open", openSockets()}, {"connecting", static_cast<int>(sockets_.size()) - openSockets()},
                 {"lastAddress", connectedTo.empty() ? J(nullptr) : J(connectedTo.back())}, {"lastError", lastError.empty() ? J(nullptr) : J(lastError)}});
}

void Broker::open(const J &args, Done done) {
  if (closed_) return refuse(no("stopped", "the plugin is stopping"), done);
  const auto ok = admit(args["url"], {"ws", "wss"});
  if (!ok) return refuse(ok.error(), done);
  if (sockets_.size() >= s_.limits.sockets) return refuse(no("rate-limited", "at most " + std::to_string(s_.limits.sockets) + " sockets at once"), done);
  const auto s = std::make_shared<Socket>(s_.limits);
  s->id = "s" + std::to_string(++seq_);
  sockets_[s->id] = s;
  ++stats["wsOpens"];
  if (s_.changed) s_.changed();
  const auto answered = std::make_shared<bool>(false);
  const auto answer = [w = weak_from_this(), s, answered, done](const Result<J> &r) {
    if (std::exchange(*answered, true)) return;
    if (const auto b = w.lock(); b && !r) {
      b->drop(s, false);
      ++b->stats["refused." + r.error().code];
      b->said(r.error().message);
    }
    done(r);
  };
  hub_->later(static_cast<int>(s_.limits.openTimeout * 1000), [answer] { answer(no("timeout", "net.ws.open: no answer in time")); });
  resolve(ok->first, ok->second, [this, s, answer, u = ok->first](const Result<Checked> &r) {
    if (s->state != Socket::State::connecting) return answer(no("stopped", "the plugin is stopping"));
    if (!r) return answer(r.error());
    begin(s, u, *r, answer);
  });
}

/** Connects, agrees on WebSocket, and from then on takes the server's frames: whole messages go to the plugin, pings are
 *  answered, and what breaks a rule closes the socket here, before it reaches the UI thread. */
void Broker::begin(const SocketPtr &s, const Url &u, const Checked &to, std::function<void(const Result<J> &)> answer) {
  const auto ui = [hub = std::weak_ptr<Hub>(hub_), w = weak_from_this()](std::function<void(Broker &)> f) {
    if (const auto h = hub.lock()) h->post([w, f = std::move(f)] { if (const auto b = w.lock()) f(*b); });
  };
  const auto key = ws::newKey();
  const NetLimits l = s_.limits;
  const auto now = [t0 = Clock::now()] { return std::chrono::duration<double>(Clock::now() - t0).count(); };

  const auto ownClose = [l](Socket &x, int code) {  // Rig's own last words, once
    x.finished = true;
    const std::string f = ws::frame(ws::Op::close, ws::closePayload(code));
    if (!x.reserve(f.size(), l.sendQueueMax)) return x.conn->cancel();  // the server isn't reading: no last words either
    x.closeSent = true;
    x.conn->send(f);
    x.conn->finish();
  };
  const auto fail = [ui, ownClose](const SocketPtr &x, int code, const std::string &why) {
    if (x->finished) return;
    ownClose(*x, code);
    ui([x, code, why](Broker &b) {
      ++b.stats["wsFailed"];
      b.said("a socket closed: " + why);
      b.drop(x, true, code, why);
    });
  };
  const auto inbound = [ui, l, now, ownClose, fail](const SocketPtr &x, std::string_view d) {
    if (x->finished) return;
    for (auto &e : x->decoder.feed(d)) {
      using Kind = ws::Event::Kind;
      if (e.kind == Kind::text) {
        if (!x->in.take(now())) return fail(x, 1008, "rate-limited");
        const J data = J::obj({{"sock", x->id}, {"text", std::move(e.text)}});
        // it must fit as the plugin gets it, its JSON included
        if (J::obj({{"v", 1}, {"t", "event"}, {"name", "net.ws.message"}, {"data", data}}).dump().size() > l.maxMessageBytes) return fail(x, 1009, "too-large");
        ui([x, data](Broker &b) {
          if (x->state != Socket::State::open) return;
          ++b.stats["wsIn"];
          b.s_.event("net.ws.message", data);
        });
      } else if (e.kind == Kind::ping || e.kind == Kind::pong) {
        if (!x->control.take(now())) return fail(x, 1008, "rate-limited");
        if (e.kind == Kind::pong || x->pong) continue;  // one pong at a time: RFC 6455 lets it answer the latest ping only
        const std::string f = ws::frame(ws::Op::pong, e.text);
        if (!x->reserve(f.size(), l.sendQueueMax)) return fail(x, 1008, "busy");
        x->pong = true;
        x->conn->send(f, [x, n = f.size()] {
          x->pong = false;
          x->queued -= n;
        });
      } else if (e.kind == Kind::close) {
        ownClose(*x, 1000);
        ui([x, code = e.code](Broker &b) { b.drop(x, true, code); });
        return;
      } else {
        return fail(x, e.code, e.text);
      }
    }
  };

  Conn::Handlers h;
  h.ready = [ui, s, u, key, a = to.to] {
    ui([a](Broker &b) { b.connected(a); });
    s->conn->send(ws::handshake(u, key));
  };
  h.data = [ui, s, key, l, answer, inbound](std::string_view d) {
    if (s->agreed) return inbound(s, d);
    s->head.append(d);
    const size_t end = s->head.find("\r\n\r\n");
    const auto over = [&](std::string why) {
      s->conn->cancel();
      ui([answer, why = std::move(why)](Broker &) { answer(no("failed", why)); });
    };
    if (end == std::string::npos) return s->head.size() > l.headMaxBytes ? over("no WebSocket upgrade from the server") : void();
    const auto head = http::head(std::string_view(s->head).substr(0, end), l.headMaxLines);
    if (!head || !ws::accepted(*head, key)) return over("the server refused the WebSocket upgrade (HTTP " + std::to_string(head ? head->status : 0) + ")");
    s->agreed = true;
    const std::string rest = s->head.substr(end + 4);
    s->head.clear();
    ui([s, answer](Broker &b) {
      if (s->state != Socket::State::connecting) return;
      s->state = Socket::State::open;
      if (b.s_.changed) b.s_.changed();
      answer(J::obj({{"sock", s->id}}));
    });
    if (!rest.empty()) inbound(s, rest);
  };
  h.closed = [ui, s, answer](bool ended, const std::string &why) {
    ui([s, answer, ended, why](Broker &b) {
      answer(ended ? no("failed", "no WebSocket upgrade from the server") : wire(why));
      b.drop(s, true, 1006);
    });
  };
  hub_->loop.run([hub = std::weak_ptr<Hub>(hub_), s, to, u, h = std::move(h)] {
    const auto x = hub.lock();
    if (!x || s->finished) return;
    s->conn = x->loop.connect(to.to, u.port, to.thisPc, u.secure() ? u.host.text() : "", h);
  });
}

/** Out of the table; the plugin hears of it unless it asked for it. */
void Broker::drop(const SocketPtr &s, bool notify, int code, const std::string &reason) {
  const auto it = sockets_.find(s->id);
  if (it == sockets_.end() || it->second != s) return;
  const bool wasOpen = s->state == Socket::State::open, grace = s->state == Socket::State::closing || s->closeSent;
  s->state = Socket::State::gone;
  sockets_.erase(it);
  if (s_.changed) s_.changed();
  ++stats[grace ? "closeGrace" : "closeNow"];
  hub_->loop.run([s, grace] {
    s->finished = true;
    if (!s->conn) return;
    if (grace) s->conn->finish();  // the close frame still goes out
    else s->conn->cancel();
  });
  if (!notify || !wasOpen) return;
  J d = J::obj({{"sock", s->id}});
  if (code) d.set("code", code);
  if (!reason.empty()) d.set("reason", reason);
  s_.event("net.ws.closed", d);
}

void Broker::send(const J &args, Done done) {
  if (!args["sock"].isStr() || !args["text"].isStr()) return refuse(no("invalid", "net.ws.send {sock, text}"), done);
  const auto it = sockets_.find(args["sock"].str());
  if (it == sockets_.end() || it->second->state != Socket::State::open) {
    return refuse(no("scope", "net.ws.send: " + args["sock"].str().substr(0, 16) + " is not an open socket of this run"), done);
  }
  const auto s = it->second;
  std::string f = ws::frame(ws::Op::text, args["text"].str());
  if (!s->reserve(f.size(), s_.limits.sendQueueMax)) return refuse(no("busy", "net.ws.send: " + std::to_string(s_.limits.sendQueueMax) + " bytes already waiting"), done);
  ++stats["wsOut"];
  hub_->loop.run([s, f = std::move(f)]() mutable {
    const size_t n = f.size();
    if (s->conn) s->conn->send(std::move(f), [s, n] { s->queued -= n; });
  });
  done(J(nullptr));
}

void Broker::close(const J &args, Done done) {
  if (!args["sock"].isStr()) return refuse(no("invalid", "net.ws.close {sock}"), done);
  const auto it = sockets_.find(args["sock"].str());
  if (it == sockets_.end()) return refuse(no("scope", "net.ws.close: " + args["sock"].str().substr(0, 16) + " is not a socket of this run"), done);
  const auto s = it->second;
  if (s->state == Socket::State::open) {
    const std::string f = ws::frame(ws::Op::close, ws::closePayload(1000));
    if (s->reserve(f.size(), s_.limits.sendQueueMax)) {
      s->state = Socket::State::closing;
      hub_->loop.run([s, f] { if (s->conn && !s->finished) s->conn->send(f); });
    }
  }
  drop(s, false);
  done(J(nullptr));
}

// ---- HTTP ------------------------------------------------------------------------------------------------------------------

void Broker::http(const J &args, double now, Done done) {
  if (closed_) return refuse(no("stopped", "the plugin is stopping"), done);
  const auto c = std::make_shared<Call>();
  if (args.has("method") && !args["method"].isStr()) return refuse(no("invalid", "net.http method"), done);
  if (args.has("headers") && !args["headers"].isObj()) return refuse(no("invalid", "net.http headers is an object"), done);
  if (args.has("body") && !args["body"].isStr()) return refuse(no("invalid", "net.http body is text"), done);
  c->method = args.has("method") ? args["method"].str() : "GET";
  c->headers = args.has("headers") ? args["headers"] : J::obj();
  if (args.has("body")) c->body = args["body"].str();
  const auto ok = admit(args["url"], {"http", "https"});
  if (!ok) return refuse(ok.error(), done);
  if (const auto r = http::request(c->method, ok->first, c->headers, c->body, s_.limits); !r) return refuse(r.error(), done);
  if (calls_.size() >= static_cast<size_t>(s_.limits.httpConcurrent)) return refuse(no("rate-limited", "net.http: " + std::to_string(s_.limits.httpConcurrent) + " already running"), done);
  if (minute_.count(now) >= s_.limits.httpPerMinute) return refuse(no("rate-limited", "net.http: at most " + std::to_string(s_.limits.httpPerMinute) + " a minute"), done);
  minute_.add(now);
  ++stats["http"];
  c->origin = ok->first.host;
  calls_.insert(c);
  c->done = [this, w = weak_from_this(), hub = hub_, raw = c.get(), done](const Result<J> &r) {
    const auto b = w.lock();
    if (b) {
      CallPtr self;
      for (const auto &x : calls_) if (x.get() == raw) self = x;
      if (!self || self->answered) return;
      self->answered = true;
      calls_.erase(self);
      hub->loop.run([self] { if (self->conn) self->conn->cancel(); });
      if (!r) {
        ++stats["refused." + r.error().code];
        said(r.error().message);
      }
    }
    done(r);
  };
  const int secs = static_cast<int>(s_.limits.httpTimeout);
  hub_->later(static_cast<int>(s_.limits.httpTimeout * 1000), [w = std::weak_ptr<Call>(c), secs] {
    if (const auto x = w.lock(); x && !x->answered) x->done(no("timeout", "net.http: no answer in " + std::to_string(secs) + " s"));
  });
  hop(c, ok->first, ok->second, s_.limits.redirectMax);
}

void Broker::hop(const CallPtr &c, const Url &u, const Entry &e, int left) {
  resolve(u, e, [this, c, u, left](const Result<Checked> &r) {
    if (c->answered) return;
    if (closed_) return c->done(no("stopped", "the plugin is stopping"));
    if (!r) return c->done(r.error());
    const auto req = http::request(c->method, u, c->headers, c->body, s_.limits);
    if (!req) return c->done(req.error());
    const auto ui = [hub = std::weak_ptr<Hub>(hub_), w = weak_from_this()](std::function<void(Broker &)> f) {
      if (const auto h = hub.lock()) h->post([w, f = std::move(f)] { if (const auto b = w.lock()) f(*b); });
    };
    const auto parser = std::make_shared<http::Parser>(s_.limits);
    // the answer, or where it sends the plugin instead: to the same host, through every check again
    const auto came = [ui, c, u, left, parser] {
      ui([c, u, left, parser](Broker &b) {
        if (c->answered) return;
        if (parser->state == http::Parser::State::fail) return c->done(no(parser->error.code.c_str(), "net.http: " + parser->error.message));
        const auto &h = parser->response;
        const auto to = http::location(h, u);
        if (!to) return c->done(J::obj({{"status", h.status}, {"headers", h.dictionary()}, {"body", parser->body}}));
        if (left <= 0) return c->done(no("failed", "net.http: too many redirects"));
        const auto next = b.admit(J(*to), {"http", "https"});
        if (!next) return c->done(no(next.error().code == "no-permission" ? "scope" : next.error().code.c_str(), "redirect refused: " + next.error().message));
        if (!(next->first.host == c->origin)) return c->done(no("scope", "redirect refused: " + next->first.host.text() + " is another host"));
        ++b.stats["redirects"];
        if (h.status != 307 && h.status != 308) {
          c->method = "GET";
          c->body.reset();
        }
        b.hop(c, next->first, next->second, left - 1);
      });
    };
    Conn::Handlers h;
    h.ready = [ui, c, a = r->to, req = *req] {
      ui([a](Broker &b) { b.connected(a); });
      c->conn->send(req);
    };
    h.data = [c, parser, came](std::string_view d) {
      if (parser->state != http::Parser::State::more || parser->feed(d) == http::Parser::State::more) return;
      c->conn->cancel();
      came();
    };
    h.closed = [ui, c, parser, came](bool ended, const std::string &why) {
      if (parser->state != http::Parser::State::more) return;
      if (ended) {
        parser->end();
        return came();
      }
      ui([c, why](Broker &) { if (!c->answered) c->done(wire(why)); });
    };
    hub_->loop.run([hub = std::weak_ptr<Hub>(hub_), c, to = *r, u, h = std::move(h)] {
      if (const auto x = hub.lock()) c->conn = x->loop.connect(to.to, u.port, to.thisPc, u.secure() ? u.host.text() : "", h);
    });
  });
}

void Broker::closeAll() {
  closed_ = true;
  for (const auto &[id, s] : std::exchange(sockets_, {})) {
    s->state = Socket::State::gone;
    hub_->loop.run([s] {
      s->finished = true;
      if (s->conn) s->conn->cancel();
    });
  }
  for (const auto &c : std::set<CallPtr>(calls_)) {
    c->done(no("stopped", "the plugin is stopping"));
    hub_->loop.run([c] { if (c->conn) c->conn->cancel(); });
  }
}

}  // namespace rigplug::net
