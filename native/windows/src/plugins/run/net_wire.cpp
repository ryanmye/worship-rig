#include "net_wire.h"

#include "net_sys.h"

#if defined(_WIN32)
#include <iphlpapi.h>
#else
#include <ifaddrs.h>
#include <netdb.h>
#endif

#include <algorithm>
#include <cerrno>
#include <cstring>

namespace rigplug::net {

namespace sys = rig::hostkit::remote::sys;
using Clock = std::chrono::steady_clock;

// ---- the system's errors in words --------------------------------------------------------------------------------------

static int lastError() {
#if defined(_WIN32)
  return WSAGetLastError();
#else
  return errno;
#endif
}
#if defined(_WIN32)
#define RIG_E(x) WSA##x
#else
#define RIG_E(x) x
#endif
static bool underWay(int e) {
#if defined(_WIN32)
  return e == WSAEWOULDBLOCK || e == WSAEINPROGRESS;
#else
  return e == EINPROGRESS;
#endif
}
static std::string words(int e) {
  switch (e) {
    case RIG_E(ECONNREFUSED): return "connection refused: nothing answers on that port";
    case RIG_E(ETIMEDOUT): return "timed out: no answer";
    case RIG_E(EHOSTUNREACH): case RIG_E(EHOSTDOWN): case RIG_E(ENETUNREACH): return "that computer can't be reached from this PC";
    case RIG_E(ENETDOWN): return "this PC has no network connection";
    case RIG_E(ECONNRESET): case RIG_E(ECONNABORTED): case RIG_E(ENOTCONN):
#if !defined(_WIN32)
    case EPIPE:
#endif
      return "the connection was closed";
    default: return "the connection failed (" + std::to_string(e) + ")";
  }
}

// ---- addresses ---------------------------------------------------------------------------------------------------------

static std::optional<Addr> from(const sockaddr *s) {
  Addr a;
  if (s && s->sa_family == AF_INET) {
    std::memcpy(a.b.data(), &reinterpret_cast<const sockaddr_in *>(s)->sin_addr, 4);
    a.n = 4;
  } else if (s && s->sa_family == AF_INET6) {
    const auto *x = reinterpret_cast<const sockaddr_in6 *>(s);
    std::memcpy(a.b.data(), &x->sin6_addr, 16);
    a.n = 16;
    a.zone = static_cast<std::uint32_t>(x->sin6_scope_id);
  } else {
    return std::nullopt;
  }
  return a;
}

std::set<Addr> ownAddresses() {
  std::set<Addr> out;
#if defined(_WIN32)
  ULONG n = 16 * 1024;
  std::vector<unsigned char> buf;
  ULONG e = ERROR_BUFFER_OVERFLOW;
  for (int i = 0; i < 4 && e == ERROR_BUFFER_OVERFLOW; ++i) {
    buf.resize(n);
    e = GetAdaptersAddresses(AF_UNSPEC, GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER | GAA_FLAG_SKIP_FRIENDLY_NAME, nullptr,
                             reinterpret_cast<IP_ADAPTER_ADDRESSES *>(buf.data()), &n);
  }
  if (e != NO_ERROR) return out;
  for (auto *p = reinterpret_cast<IP_ADAPTER_ADDRESSES *>(buf.data()); p; p = p->Next) {
    for (auto *u = p->FirstUnicastAddress; u; u = u->Next) if (const auto a = from(u->Address.lpSockaddr)) out.insert(*a);
  }
#else
  ifaddrs *all = nullptr;
  if (getifaddrs(&all) != 0) return out;
  for (const auto *p = all; p; p = p->ifa_next) if (const auto a = from(p->ifa_addr)) out.insert(*a);
  freeifaddrs(all);
#endif
  return out;
}

std::vector<Addr> lookUp(const std::string &name) {
  sys::init();
  addrinfo hints{};
  hints.ai_family = AF_UNSPEC;
  hints.ai_socktype = SOCK_STREAM;
  addrinfo *all = nullptr;
  std::vector<Addr> out;
  if (getaddrinfo(name.c_str(), nullptr, &hints, &all) != 0) return out;
  for (const auto *p = all; p; p = p->ai_next) {
    if (const auto a = from(p->ai_addr); a && std::find(out.begin(), out.end(), *a) == out.end()) out.push_back(*a);
  }
  freeaddrinfo(all);
  return out;
}

// ---- a connection --------------------------------------------------------------------------------------------------------

void Conn::raw(std::string bytes, std::function<void()> written) {
  if (state_ == State::closed || fd_ < 0) {
    if (written) written();
    return;
  }
  if (!bytes.empty() || written) out_.push_back({std::move(bytes), std::move(written)});
}

void Conn::send(std::string bytes, std::function<void()> written) {
  if (state_ != State::open) {
    if (written) written();
    return;
  }
  if (tls_) bytes = tls_->seal(bytes);
  raw(std::move(bytes), std::move(written));
}

void Conn::finish() {
  if (state_ == State::closed || state_ == State::finishing) return;
  if (state_ != State::open) return cancel();
  state_ = State::finishing;
  until_ = Clock::now() + std::chrono::seconds(2);
}

void Conn::cancel() {
  if (state_ == State::closed) return;
  state_ = State::closed;
  if (fd_ >= 0) sys::closeSocket(fd_);
  fd_ = -1;
  for (auto &o : std::exchange(out_, {})) if (o.written) o.written();
  on_ = {};  // the loop lets go of it at its next turn
}

void Conn::drop(bool ended, const std::string &why) {
  if (state_ == State::closed) return;
  const auto self = shared_from_this();
  const auto closed = state_ == State::finishing ? decltype(on_.closed)() : on_.closed;
  cancel();
  if (closed) closed(ended, why);
}

/** Connected: to the address that was checked, and to this PC only when that was allowed. */
void Conn::opened() {
  int e = 0;
  socklen_t n = sizeof e;
  if (getsockopt(sys::raw(fd_), SOL_SOCKET, SO_ERROR, reinterpret_cast<char *>(&e), &n) != 0) e = lastError();
  if (e) return drop(false, words(e));
  sockaddr_storage theirs{}, ours{};
  socklen_t fn = sizeof theirs, nn = sizeof ours;
  const bool known = getpeername(sys::raw(fd_), reinterpret_cast<sockaddr *>(&theirs), &fn) == 0 && getsockname(sys::raw(fd_), reinterpret_cast<sockaddr *>(&ours), &nn) == 0;
  const auto there = from(reinterpret_cast<sockaddr *>(&theirs)), here = from(reinterpret_cast<sockaddr *>(&ours));
  if (!known || !there || !here || !(*there == to_)) return drop(false, "scope: the connection did not go to the checked address");
  if (!thisPc_ && (*there == *here || there->kind() == Class::loopback)) return drop(false, "scope: the host is this PC (never a target)");
  if (!tls_) {
    state_ = State::open;
    if (const auto f = on_.ready) f();  // a copy: it may cancel, which lets go of the handlers
    return;
  }
  state_ = State::agreeing;
  opened(std::string_view());
}

void Conn::read() {
  char buf[64 * 1024];
  const auto n = sys::recv(fd_, buf, sizeof buf);
  if (n < 0 && sys::later()) return;
  if (n < 0) return drop(false, words(lastError()));
  if (state_ == State::finishing) {  // what still comes is thrown away
    if (n == 0) cancel();
    return;
  }
  if (n == 0) return drop(true, "the connection was closed");
  const std::string_view got(buf, static_cast<size_t>(n));
  if (!tls_) {
    if (const auto f = on_.data) f(got);
    return;
  }
  opened(got);
}

/** What came over TLS: agreeing first, then what is inside. */
void Conn::opened(std::string_view got) {
  std::string out, plain;
  const auto step = tls_->feed(got, &out, &plain);
  raw(std::move(out));
  if (step == Tls::Step::failed) return drop(false, tls_->why);
  if (step == Tls::Step::check) return check();
  if (!plain.empty() && state_ == State::open) if (const auto f = on_.data) f(plain);
  if (step == Tls::Step::closed && state_ == State::open) drop(true, "the connection was closed");
}

void Conn::check() {
  state_ = State::checking;
  std::thread([self = shared_from_this(), verify = tls_->verifier(), aside = aside_] {
    aside([self, why = verify()] {
      if (self->state_ != State::checking) return;
      if (!why.empty()) return self->drop(false, why);
      self->state_ = State::open;
      if (const auto f = self->on_.ready) f();
      if (self->state_ == State::open) self->opened(std::string_view());  // what came meanwhile
    });
  }).detach();
}

void Conn::write() {
  while (!out_.empty()) {
    const auto &b = out_[0].bytes;
    if (sent_ < b.size()) {
      const auto n = sys::send(fd_, b.data() + sent_, b.size() - sent_);
      if (n < 0 && sys::later()) return;
      if (n < 0) return drop(false, words(lastError()));
      sent_ += static_cast<size_t>(n);
      if (sent_ < b.size()) continue;
    }
    const auto written = std::move(out_[0].written);
    out_.erase(out_.begin());
    sent_ = 0;
    if (written) written();
    if (state_ == State::closed) return;
  }
}

void Conn::event(short got) {
  const auto self = shared_from_this();
  if (state_ == State::connecting) {
    if (got & (POLLOUT | POLLERR | POLLHUP | POLLNVAL)) opened();
  } else if (state_ != State::closed && state_ != State::checking && (got & (POLLIN | POLLERR | POLLHUP | POLLNVAL))) {
    read();
  }
  if (state_ != State::closed && state_ != State::connecting) write();
}

// ---- the loop --------------------------------------------------------------------------------------------------------------

Loop::Loop() {
  gate_->loop = this;
  sys::init();
  sys::wakePair(wake_);
  t_ = std::thread([this] { loop(); });
}
Loop::~Loop() {
  {
    const std::lock_guard<std::mutex> l(gate_->m);
    gate_->loop = nullptr;
  }
  run([this] { stop_ = true; });
  t_.join();
  for (const auto &c : conns_) {
    c->on_ = {};
    c->cancel();
  }
  sys::closeWake(wake_);
}

void Loop::run(std::function<void()> f) {
  {
    const std::lock_guard<std::mutex> l(m_);
    todo_.push_back(std::move(f));
  }
  sys::wake(wake_[1]);
}

std::shared_ptr<Conn> Loop::connect(const Addr &a, int port, bool thisPc, const std::string &tls, Conn::Handlers h) {
  const auto c = std::make_shared<Conn>();
  c->aside_ = [gate = gate_](std::function<void()> f) {
    const std::lock_guard<std::mutex> l(gate->m);
    if (gate->loop) gate->loop->run(std::move(f));
  };
  c->to_ = a;
  c->thisPc_ = thisPc;
  c->on_ = std::move(h);
  conns_.push_back(c);
  const auto later = [this, c](const std::string &why) { run([c, why] { c->drop(false, why); }); };  // never inside this call
  if (!tls.empty() && !(c->tls_ = Tls::client(tls, testRoot))) {
    later("secure connections aren't in this build");
    return c;
  }
  sockaddr_storage to{};
  socklen_t n = 0;
  if (a.v4()) {
    auto *x = reinterpret_cast<sockaddr_in *>(&to);
    x->sin_family = AF_INET;
    x->sin_port = htons(static_cast<std::uint16_t>(port));
    std::memcpy(&x->sin_addr, a.b.data(), 4);
    n = sizeof *x;
  } else {
    auto *x = reinterpret_cast<sockaddr_in6 *>(&to);
    x->sin6_family = AF_INET6;
    x->sin6_port = htons(static_cast<std::uint16_t>(port));
    x->sin6_scope_id = a.zone;
    std::memcpy(&x->sin6_addr, a.b.data(), 16);
    n = sizeof *x;
  }
  c->fd_ = sys::socket(to.ss_family, SOCK_STREAM);
  if (c->fd_ < 0) {
    later(words(lastError()));
    return c;
  }
  sys::setUp(c->fd_);
  if (::connect(sys::raw(c->fd_), reinterpret_cast<const sockaddr *>(&to), n) != 0) {
    if (const int e = lastError(); !underWay(e)) later(words(e));
  }
  return c;
}

void Loop::loop() {
  while (true) {
    std::vector<std::function<void()>> now;
    {
      const std::lock_guard<std::mutex> l(m_);
      now.swap(todo_);
    }
    for (const auto &f : now) f();
    if (stop_) return;
    std::erase_if(conns_, [](const auto &c) { return c->state_ == Conn::State::closed; });
    const auto all = conns_;
    std::vector<sys::Poll> fds = {sys::pollFor(wake_[0], POLLIN)};
    const auto t = Clock::now();
    int ms = 60000;
    for (const auto &c : all) {
      if (c->state_ != Conn::State::connecting && !c->out_.empty()) c->write();
      if (c->state_ == Conn::State::finishing) {
        if (c->out_.empty() && !std::exchange(c->halfClosed_, true)) {
#if defined(_WIN32)
          ::shutdown(sys::raw(c->fd_), SD_SEND);
#else
          ::shutdown(c->fd_, SHUT_WR);
#endif
        }
        const auto left = std::chrono::duration_cast<std::chrono::milliseconds>(c->until_ - t).count();
        if (left <= 0) c->cancel();
        else ms = std::min(ms, static_cast<int>(left) + 1);
      }
      const bool open = c->fd_ >= 0;
      const short want = c->state_ == Conn::State::connecting ? POLLOUT : static_cast<short>((c->state_ == Conn::State::checking ? 0 : POLLIN) | (c->out_.empty() ? 0 : POLLOUT));
      fds.push_back(open ? sys::pollFor(c->fd_, want) : sys::pollFor(wake_[0], 0));
    }
    {
      const std::lock_guard<std::mutex> l(m_);
      if (!todo_.empty()) ms = 0;
    }
    if (sys::poll(fds, ms) <= 0) continue;
    if (fds[0].revents) sys::drainWake(wake_[0]);
    for (size_t i = 0; i < all.size(); ++i) {
      if (all[i]->fd_ >= 0 && fds[i + 1].revents) all[i]->event(static_cast<short>(fds[i + 1].revents));
    }
  }
}

#if !defined(_WIN32)
std::unique_ptr<Tls> Tls::client(const std::string &, const std::string &) { return nullptr; }
#endif

}  // namespace rigplug::net
