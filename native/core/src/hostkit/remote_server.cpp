// The browser remote's server (remote lane, D45). See remote_server.h and native/docs/lanes/REMOTE.md §2.4.
#include "remote_server.h"

#include <arpa/inet.h>
#include <fcntl.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include <algorithm>
#include <cctype>
#include <cerrno>
#include <chrono>
#include <cstdlib>
#include <cstring>
#include <map>


#include "js_json.h"
#include "js_text.h"
#include "qrcodegen.hpp"
#include "remote_net.h"
#include "sha1.h"

namespace rig::hostkit::remote {

namespace {

constexpr std::size_t kMaxIn = kMaxHead + kMaxBody;  // an HTTP request; a WebSocket reads in frames instead
constexpr std::size_t kMaxOut = 256 * 1024;          // a client that stops reading is dropped
constexpr std::size_t kMeterQueue = 32 * 1024;       // bus v2: meters wait (newest kept) behind this much (R7)
constexpr std::int64_t kNeedRetryMs = 5000;          // bus v2: ask the page for a snapshot again after this
constexpr std::size_t kCatchUpFree = 64 * 1024;      // bus v2: a catch-up this small costs no base token (B2.1)
// round 3 S3-2: the PANIC handed out again after what was queued before one (no id: never answered from dedupe)
const std::string kPanicAgain = "{\"t\":\"cmd\",\"cmd\":\"panic\"}";

void systemRandom(std::uint8_t *p, std::size_t n) {
#if defined(__APPLE__)
  arc4random_buf(p, n);  // a CSPRNG on every Apple OS; <sys/random.h> (getentropy) is missing from the iOS SDK
#else
  while (n > 0) {
    const std::size_t k = n < 256 ? n : 256;
    if (getentropy(p, k) != 0) std::abort();  // no randomness = no safe tokens: never fall back to something weak
    p += k;
    n -= k;
  }
#endif
}

std::int64_t steadyMs() {
  return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch())
      .count();
}

void setNonBlocking(int fd) {
  const int fl = fcntl(fd, F_GETFL, 0);
  fcntl(fd, F_SETFL, fl | O_NONBLOCK);
  fcntl(fd, F_SETFD, FD_CLOEXEC);
#if defined(SO_NOSIGPIPE)
  int one = 1;
  setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof one);
#endif
}

#if defined(MSG_NOSIGNAL)
constexpr int kSendFlags = MSG_NOSIGNAL;
#else
constexpr int kSendFlags = 0;
#endif

/**
 * Peer address as text (`ip`: the service's per-address budgets and failures), its socket-count key (`key`: an IPv6
 * peer's /64, since one host can pick any address in it; skeptic-2 G2: but failures stay per address, or one IPv6
 * guesser would block pairing for every phone on the LAN's /64), and whether it is on the local network.
 * Switch-on A re-check 2, with v2 on (`v2`): all of fe80::/10 is one key (ipv6Key), and `*linkLocalV4` says the peer is
 * in 169.254/16, which acceptAll then takes only when it dialed one of the Mac's own 169.254 addresses
 * (localIsLinkLocal). With v2 off both are as before.
 */
/** Reserve skeptic S-1: is the accepted socket's own (local) address in 169.254/16 (IPv4 or IPv4-mapped)? */
bool localIsLinkLocal(int fd) {
  sockaddr_storage ss{};
  socklen_t sl = sizeof ss;
  if (getsockname(fd, reinterpret_cast<sockaddr *>(&ss), &sl) != 0) return false;
  if (ss.ss_family == AF_INET) {
    return isLinkLocalIPv4(ntohl(reinterpret_cast<const sockaddr_in *>(&ss)->sin_addr.s_addr));
  }
  if (ss.ss_family == AF_INET6) {
    const auto *a = reinterpret_cast<const sockaddr_in6 *>(&ss);
    std::array<std::uint8_t, 16> b{};
    std::memcpy(b.data(), &a->sin6_addr, 16);
    static const std::uint8_t mapped[12] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xFF, 0xFF};
    if (std::memcmp(b.data(), mapped, 12) != 0) return false;
    return isLinkLocalIPv4((std::uint32_t{b[12]} << 24) | (std::uint32_t{b[13]} << 16) | (std::uint32_t{b[14]} << 8)
                           | b[15]);
  }
  return false;
}

bool peerOf(const sockaddr_storage &ss, bool v2, std::string *ip, std::string *key, bool *linkLocalV4) {
  char buf[INET6_ADDRSTRLEN] = {0};
  *linkLocalV4 = false;
  if (ss.ss_family == AF_INET) {
    const auto *a = reinterpret_cast<const sockaddr_in *>(&ss);
    inet_ntop(AF_INET, &a->sin_addr, buf, sizeof buf);
    *ip = *key = buf;
    *linkLocalV4 = isLinkLocalIPv4(ntohl(a->sin_addr.s_addr));
    return isLocalIPv4(ntohl(a->sin_addr.s_addr));
  }
  if (ss.ss_family == AF_INET6) {
    const auto *a = reinterpret_cast<const sockaddr_in6 *>(&ss);
    std::array<std::uint8_t, 16> b{};
    std::memcpy(b.data(), &a->sin6_addr, 16);
    static const std::uint8_t mapped[12] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xFF, 0xFF};
    if (std::memcmp(b.data(), mapped, 12) == 0) {
      in_addr v4;
      std::memcpy(&v4, b.data() + 12, 4);
      inet_ntop(AF_INET, &v4, buf, sizeof buf);
      *ip = *key = buf;
      *linkLocalV4 = isLinkLocalIPv4(ntohl(v4.s_addr));
      return isLocalIPv6(b);
    }
    inet_ntop(AF_INET6, &a->sin6_addr, buf, sizeof buf);
    *ip = buf;
    *key = ipv6Key(b, v2);
    return isLocalIPv6(b);
  }
  return false;
}

std::string quote(std::string_view s) {
  std::string out;
  jsonQuote(s, out);
  return out;
}

/** Round 3 N3-3: what the page gets for a PANIC: the canonical message of the form it was sent in, with its id. */
std::string panicJson(const v2::Message &m) {
  std::string id;
  if (!m.id.empty()) {
    id = ",\"id\":";
    jsonQuote(m.id, id);
  }
  return m.kind == v2::Kind::Act ? "{\"t\":\"act\"" + id + ",\"fn\":\"panic\",\"args\":[]}"
                                 : "{\"t\":\"cmd\"" + id + ",\"cmd\":\"panic\"}";
}

/** Round 3 N3-1: a v1 page command that is PANIC: an object with "cmd":"panic" and no "t" (no v2 message). */
bool v1Panic(std::string_view body) {
  ParseResult p = jsonParse(decodeUtf8(body), 2);
  if (!p.ok || p.tooDeep || p.value.type != JVal::Obj || p.value.get("t")) return false;
  const JVal *c = p.value.get("cmd");
  return c && c->type == JVal::Str && c->str == "panic";
}

/** A small JSON object body's string field, or "" (bodies are ≤ kMaxBody; depth 2 is plenty). */
std::string stringField(std::string_view body, std::string_view key) {
  ParseResult p = jsonParse(decodeUtf8(body), 2);
  if (!p.ok || p.tooDeep || p.value.type != JVal::Obj) return {};
  const JVal *v = p.value.get(key);
  return v && v->type == JVal::Str ? v->str : std::string();
}

/**
 * {"t":"tier","tier":"<name>"} (the sockets of a device whose tier changed); REVIEW-7 S7-2: with "reason" when it was
 * not the device's own doing ("approver-ended": its approving phone was removed, lowered or ran out; "approvals-off":
 * Settings switched "Phones can approve" off; "expired": idle or past its 24 h).
 */
std::string tierMsg(v2::Tier t, const char *reason = nullptr) {
  std::string j = std::string("{\"t\":\"tier\",\"tier\":\"") + v2::tierName(t) + "\"";
  if (reason) j += std::string(",\"reason\":\"") + reason + "\"";
  return j + "}";
}

}  // namespace

struct Server::Client {
  int fd = -1;
  std::string ip;   // the peer's address (service budgets, failures)
  std::string key;  // its socket-count key (an IPv6 /64)
  bool ws = false;
  bool closing = false;  // close once `out` is flushed
  std::int64_t closeBy = 0;  // …or at this time, flushed or not (a peer that stops reading; skeptic-2 C2)
  bool dead = false;
  std::string in, out;
  std::int64_t since = 0;         // accept time (HTTP) / last message (WS)
  std::int64_t openedAt = 0;
  // long poll
  bool polling = false;
  std::uint64_t pollSince = 0;
  std::int64_t pollDeadline = 0;
  std::string host;
  // WebSocket
  WsParser parser;
  bool authed = false;
  std::string token;
  std::uint64_t sentSeq = 0;
  std::uint64_t forgetEpoch = 0;
  // bus v2 (D49): after a hello the connection speaks v2 only
  std::string ua;          // User-Agent of the upgrade (the default device name)
  bool v2 = false;
  std::string device;      // its registry id
  bool live = false;       // has a base (snapshot or catch-up): gets patches / ctl / ev
  bool waiting = false;    // waits for a snapshot from the page
  v2::Sub sub;
  bool trusted = false;    // N8: the device's tier as this socket last heard it (welcome, tier): the spectrum gate
  std::uint64_t cardSeq = 0;  // PHONECARD: the cards this v2 socket was last sent (PluginCards::seq)
  bool cardsHere = false;     // …and there were some (so the end is told once, and nobody else hears of any)
  std::string reqKey;      // D52: the pending-request list this socket was last sent ("" = none / not an approver)
  std::string pendingM;    // the newest meter message, held while more than kMeterQueue bytes are queued
  std::size_t outCap = 0;  // 0 = kMaxOut; raised while a snapshot is queued
  // busv2-review B2.1: a base the device's snap bucket can't pay for yet: retried each turn until it can
  bool deferBase = false;
  std::optional<std::uint64_t> deferHave;
  // round 2 N2-1: v2: messages over the per-address budget are refused, up to this much more, then the socket closes;
  // v1: a PANIC over the per-IP budget still goes, from this socket's own PANIC allowance
  v2::Bucket overIp, panicIp;
  bool overflow = false;  // round 3 N3-4: accepted past the caps for a trusted device's address (v2Admit decides)
  // the static route (REMOTE-FULL §4.12): a file streamed in chunks; HTTP/1.1 keep-alive between static GETs
  int fileFd = -1;
  std::uint64_t fileLeft = 0;
  bool keepAlive = false;  // the last response kept the socket: it may carry another request
  bool responding = false;  // a kept-alive response is still being written
  int served = 0;           // responses on this socket
  // round 5 B5-1 / N5-5: when bytes last left this socket (a response's start counts), and when the request now in
  // `in` began to arrive (a kept-alive socket's next request head must be whole within kFirstByteMs of that)
  std::int64_t progressAt = 0;
  std::int64_t reqAt = 0;
  std::uint64_t session = 0;  // round 5 B5-2: this socket's v2 session (its first hello), in `from` for dedupe
  bool reserve = false;   // round 7: admitted into the control-plane reserve (see Server::kReserve)
  bool headSeen = false;  // round 7: a whole request head arrived on this socket
  bool wsShielded = false;  // switch-on A B1: this reserve upgrade is its address's shielded one (kReserveWsFloorMs)
  bool wsProven = false;    // cifix S1: this reserve upgrade has a proven address's floor (kReserveProvenFloorMs)
  std::string provenBy;     // re-check 2 S-3: the token that proved its address
  /** A kept-alive socket with nothing in flight: it may be evicted like an unproven one, and times out at 5 s. */
  bool idle() const { return keepAlive && !responding && fileFd < 0 && out.empty() && in.empty(); }
  bool busy() const { return fileFd >= 0 || (keepAlive && responding); }
  /** Round 5 B5-1: between responses (idle, or only part of the next request in): evictable like an unproven one. */
  bool between() const { return keepAlive && !responding && fileFd < 0 && out.empty(); }
  /** Round 5 B5-1 / N5-5: a response (or a closing reply) that has not moved for `ms`: its reader stopped. */
  bool stalled(std::int64_t now, std::int64_t ms) const {
    return (fileFd >= 0 || !out.empty()) && now - progressAt >= ms;
  }
  // round 6 S6-1: how fast the response now going out moves (bytes sent, sampled about once a second)
  std::uint64_t sentTotal = 0, markBytes = 0, prevBytes = 0;
  std::int64_t respAt = 0, markAt = 0, prevAt = 0;
  void startResponse(std::int64_t now) {
    respAt = prevAt = markAt = now;
    prevBytes = markBytes = sentTotal;
  }
  void noteSent(std::size_t n, std::int64_t now) {
    sentTotal += n;
    if (now - markAt >= 1000) {
      prevAt = markAt;
      prevBytes = markBytes;
      markAt = now;
      markBytes = sentTotal;
    }
  }
  bool inFlight() const { return fileFd >= 0 || !out.empty(); }
  /** Round 6 S6-1: in flight at ≥ kHealthyBps over its last 1–2 s (or still in its first kHealthyGraceMs). */
  bool healthy(std::int64_t now) const {
    if (!inFlight()) return false;
    if (now - respAt < Server::kHealthyGraceMs) return true;
    const std::int64_t span = std::max<std::int64_t>(1, now - prevAt);
    return static_cast<std::int64_t>(sentTotal - prevBytes) * 1000 >= Server::kHealthyBps * span;
  }
  /** Round 6 S6-1: in flight, past its grace, slower than kHealthyBps: a drip, evictable like a stall. */
  bool slow(std::int64_t now) const { return inFlight() && now - respAt >= Server::kHealthyGraceMs && !healthy(now); }
  Client() = default;
  Client(const Client &) = delete;
  Client &operator=(const Client &) = delete;
  ~Client() {
    if (fileFd >= 0) ::close(fileFd);
  }
};

Server::Server(ServerHooks hooks, Limits limits, ServerTimeouts timeouts, Service::NowMs now, Service::Random random)
    : hooks_(std::move(hooks)),
      to_(timeouts),
      now_(now ? std::move(now) : Service::NowMs(steadyMs)),
      random_(random ? std::move(random) : Service::Random(systemRandom)),
      svc_(limits, now_, random_),
      registry_(v2lim_, now_, random_),
      feed_(v2lim_) {
  infoSeen_ = svc_.infoVersion();
  regSeen_ = registry_.version();
}

Server::~Server() {
  destroying_ = true;
  stop();
}

std::int64_t Server::nowMs() const { return now_(); }

void Server::setPage(std::string html) {
  std::lock_guard<std::mutex> g(mu_);
  page_ = std::move(html);
}

bool Server::setStaticRoot(const std::string &dir, const std::string &build) {
  if (running_.load()) return false;
  if (dir.empty()) {
    static_.setRoot({});
    staticOn_ = false;
    return true;
  }
  if (!validBuild(build) || !static_.setRoot(dir)) {
    staticOn_ = false;
    return false;
  }
  build_ = build;
  staticOn_ = true;
  return true;
}

bool Server::start(const StartOptions &opt, std::string *err) {
  if (running_.load()) return true;
  auto fail = [&](const std::string &why) {
    if (err) *err = why + (errno ? std::string(": ") + std::strerror(errno) : std::string());
    if (listenFd_ >= 0) close(listenFd_);
    listenFd_ = -1;
    return false;
  };
  errno = 0;
  std::vector<int> ports;
  if (opt.anyPort) ports = {0};
  else if (opt.port > 0) ports = {opt.port};
  else for (int p = 8450; p <= 8459; ++p) ports.push_back(p);
  for (int p : ports) {
    int fd = -1;
    bool ok = false;
    if (opt.bind.empty()) {  // every interface: IPv6 dual stack, else IPv4
      fd = socket(AF_INET6, SOCK_STREAM, 0);
      if (fd >= 0) {
        int one = 1, zero = 0;
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
        setsockopt(fd, IPPROTO_IPV6, IPV6_V6ONLY, &zero, sizeof zero);
        sockaddr_in6 a{};
        a.sin6_family = AF_INET6;
        a.sin6_addr = in6addr_any;
        a.sin6_port = htons(static_cast<std::uint16_t>(p));
        ok = bind(fd, reinterpret_cast<sockaddr *>(&a), sizeof a) == 0;
        if (!ok) {
          close(fd);
          fd = -1;
        }
      }
    }
    if (!ok) {
      fd = socket(AF_INET, SOCK_STREAM, 0);
      if (fd < 0) return fail("socket");
      int one = 1;
      setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
      sockaddr_in a{};
      a.sin_family = AF_INET;
      a.sin_port = htons(static_cast<std::uint16_t>(p));
      if (opt.bind.empty()) a.sin_addr.s_addr = htonl(INADDR_ANY);
      else if (inet_pton(AF_INET, opt.bind.c_str(), &a.sin_addr) != 1) {
        close(fd);
        errno = 0;
        return fail("bad bind address " + opt.bind);
      }
      ok = bind(fd, reinterpret_cast<sockaddr *>(&a), sizeof a) == 0;
      if (!ok) {
        close(fd);
        fd = -1;
        continue;
      }
    }
    listenFd_ = fd;
    break;
  }
  if (listenFd_ < 0) return fail("no free port");
  if (listen(listenFd_, 16) != 0) return fail("listen");
  setNonBlocking(listenFd_);
  sockaddr_storage bound{};
  socklen_t bl = sizeof bound;
  getsockname(listenFd_, reinterpret_cast<sockaddr *>(&bound), &bl);
  port_ = ntohs(bound.ss_family == AF_INET6 ? reinterpret_cast<sockaddr_in6 *>(&bound)->sin6_port
                                            : reinterpret_cast<sockaddr_in *>(&bound)->sin_port);
  {
    std::lock_guard<std::mutex> g(wakeMu_);
    if (pipe(wakeFds_) != 0) return fail("pipe");
    setNonBlocking(wakeFds_[0]);
    setNonBlocking(wakeFds_[1]);
  }
  {
    std::lock_guard<std::mutex> g(mu_);
    svc_.openPairing();  // switched on: phones can pair for a few minutes (REMOTE.md §2.3)
  }
  stop_ = false;
  running_ = true;
  thread_ = std::thread([this] { loop(); });
  notifyInfo();
  return true;
}

void Server::stop() {
  if (!running_.exchange(false)) return;
  stop_ = true;
  wake();
  if (thread_.joinable()) thread_.join();
  for (auto &c : clients_) {
    if (c->v2 && !c->dead && c->fd >= 0) {  // bus v2: best effort, one try, never blocks (the socket is non-blocking)
      std::string bye;
      wsEncodeFrame(bye, WsOp::Text, "{\"t\":\"bye\",\"reason\":\"remote-off\"}");
      wsEncodeFrame(bye, WsOp::Close, wsClosePayload(kCloseNotPaired, "remote-off"));
      [[maybe_unused]] auto n = send(c->fd, bye.data(), bye.size(), kSendFlags);
    }
    close(c->fd);
  }
  clients_.clear();
  needAskedAt_ = -1000000;
  needOutstanding_ = false;
  // the page's meter reader stops with the remote: tell it nothing is read any more (the thread is gone, so here)
  if (subsSent_.any() && v2Hook_ && !destroying_) v2Hook_("{\"device\":null}", v2::subsJson(v2::Sub{}));
  subsSent_ = v2::Sub{};
  close(listenFd_);
  listenFd_ = -1;
  {
    std::lock_guard<std::mutex> g(wakeMu_);
    close(wakeFds_[0]);
    close(wakeFds_[1]);
    wakeFds_[0] = wakeFds_[1] = -1;
  }
  port_ = 0;
  std::optional<std::string> plugOpen;
  {
    std::lock_guard<std::mutex> g(mu_);
    svc_.forgetAll();  // switching the remote off ends every pairing (REMOTE.md §2.3)
    registry_.clear();  // and every trust (D49: never saved)
    feed_.clear();
    outbox_.clear();
    v2Pending_.clear();
    ended_.clear();  // the sockets are closed above, with bye "remote-off"
    endedLog_.clear();  // round 5 S5-1: per service: a new one knows none of the old tokens
    endedFinalLog_.clear();
    v2IpBuckets_.clear();
    svc_.newCode(true);
    svc_.plugins().clearPhones();  // PHONECARD: no card is open any more (the app is told below)
    plugOpen = svc_.pluginsOpened();
    pluginPending_.clear();
    pending_.clear();  // nothing from before the switch-off runs after a restart; no PANIC left "queued" (Q3)
    svc_.panicHandedOut();
  }
  if (plugOpen && hooks_.plugin && !destroying_) hooks_.plugin(*plugOpen);
  if (!destroying_) notifyInfo();
}

void Server::wake() {
  std::lock_guard<std::mutex> g(wakeMu_);
  if (wakeFds_[1] >= 0) {
    const char b = 1;
    [[maybe_unused]] auto n = write(wakeFds_[1], &b, 1);  // non-blocking: a full pipe already means "wake up"
  }
}

bool Server::publishState(std::string_view json) {
  bool ok;
  {
    std::lock_guard<std::mutex> g(mu_);
    ok = svc_.setState(json);
  }
  if (ok) wake();
  return ok;
}

bool Server::publishPlugins(std::string_view json) {
  bool ok;
  {
    std::lock_guard<std::mutex> g(mu_);
    const std::uint64_t was = svc_.plugins().seq();
    ok = svc_.setPlugins(json);
    if (svc_.plugins().seq() == was) return ok;  // nothing a phone sees moved: nothing is sent
  }
  wake();
  return ok;
}

void Server::clearState() {
  {
    std::lock_guard<std::mutex> g(mu_);
    svc_.clearState();
    feed_.clear();  // bus v2: the next page starts its own seq; nothing of this one's is a base any more
    registry_.dropAllInflight();  // round 2 N2-8: the new page will answer nothing the old one was given
    headWarned_ = false;
  }
  subsResend_ = true;  // …and the next page's remote-host must learn which meters remotes read
  needReset_ = true;   // B2.2: the old page will never answer its `need`: the new one is asked at once
  wake();  // pushViews() sends the "not ready" view to every WebSocket and long poll
}

void Server::newCode() {
  {
    std::lock_guard<std::mutex> g(mu_);
    svc_.newCode(true);  // Settings "New code": a person at the Mac also ends a pause
  }
  notifyInfo();
}

void Server::forgetAll() {
  {
    std::lock_guard<std::mutex> g(mu_);
    for (const std::string &t : svc_.tokens()) noteEnded(t, "forgotten");  // busv2-review S5: the sweep says why
    svc_.forgetAll();
    registry_.clear();  // D49: Forget ends every trust
    purgePending("");   // S6: nothing a forgotten device sent runs after this
  }
  ++forgetEpoch_;
  wake();  // open WebSockets are closed on the server thread
  notifyInfo();
}

void Server::notifyInfo() {
  {
    std::lock_guard<std::mutex> g(mu_);
    infoSeen_ = svc_.infoVersion();
    regSeen_ = registry_.version();  // this refresh covers the registry too (B2.4)
  }
  if (hooks_.info) hooks_.info();
}

std::string Server::infoJson() {
  std::string code;
  std::size_t paired;
  std::int64_t paused, pairing;
  {
    std::lock_guard<std::mutex> g(mu_);
    code = svc_.code();
    paired = svc_.pairedCount();
    paused = svc_.pausedMs();
    pairing = svc_.pairingMs();
  }
  const bool on = running_.load();
  std::string j = "{\"on\":";
  j += on ? "true" : "false";
  const std::uint16_t port = port_.load();
  j += ",\"port\":" + std::to_string(on ? port : 0);
  j += ",\"code\":" + quote(code) + ",\"paired\":" + std::to_string(paired);
  j += ",\"pausedSec\":" + std::to_string((paused + 999) / 1000);
  j += ",\"pairingSec\":" + std::to_string(on ? (pairing + 999) / 1000 : 0);
  j += ",\"addresses\":[";
  std::string url;
  if (on) {
    const auto addrs = localAddresses();
    for (std::size_t i = 0; i < addrs.size(); ++i) {
      if (i) j += ",";
      j += "{\"name\":" + quote(addrs[i].first) + ",\"ip\":" + quote(addrs[i].second) + "}";
    }
    if (!addrs.empty()) url = "http://" + addrs[0].second + ":" + std::to_string(port) + "/";
  }
  j += "],\"url\":" + (url.empty() ? std::string("null") : quote(url));
  if (v2On_.load()) {  // bus v2 (D49): the devices and a pending Allow request; absent while v2 is off
    std::lock_guard<std::mutex> g(mu_);
    j += ",\"v2\":true,\"devices\":" + registry_.devicesJson();
    auto card = [](const v2::Pending &p) {
      // D52: the scope asked for and the server's three picks (Settings' 'pick' variant may show these)
      return "{\"device\":" + quote(p.device) + ",\"name\":" + quote(p.name) + ",\"address\":" + quote(p.address)
             + ",\"check\":" + std::to_string(p.check) + ",\"sec\":" + std::to_string((p.msLeft + 999) / 1000)
             + ",\"scope\":\"" + v2::scopeName(p.want) + "\",\"picks\":[" + std::to_string(p.picks[0]) + ","
             + std::to_string(p.picks[1]) + "," + std::to_string(p.picks[2]) + "],\"macLimited\":"
             + (p.macLimited ? "true" : "false") + "}";
    };
    // D52: the "Phones can approve" switch and the last phone approval (Settings toasts "Allowed by …" when n moves)
    j += std::string(",\"phonesCanApprove\":") + (phonesApprove_.load() ? "true" : "false")
         + ",\"lastApproval\":" + lastApproval_ + ",\"lastRevocation\":" + lastRevocation_ + ",\"pending\":";
    const auto all = registry_.pendingAll();
    j += all.empty() ? std::string("null") : card(all.front());
    j += ",\"requests\":[";  // busv2-review S2: Settings lists every request (with its address), not one card
    for (std::size_t i = 0; i < all.size(); ++i) j += (i ? "," : "") + card(all[i]);
    j += "],\"basic\":[";  // round 2 S2-1: pairings that never said hello (the basic page): listed, Removable
    bool first = true;
    const std::int64_t now = nowMs();
    for (const Service::TokenInfo &t : svc_.tokenInfos()) {
      if (registry_.byToken(t.token)) continue;
      j += std::string(first ? "" : ",") + "{\"id\":" + quote(t.id) + ",\"address\":" + quote(t.address)
           + ",\"usedSec\":" + std::to_string(std::max<std::int64_t>(0, now - t.lastUsed) / 1000) + "}";
      first = false;
    }
    j += "]";
  }
  if (!url.empty()) {
    const std::string pairUrl = url + "#p=" + code;
    j += ",\"pairUrl\":" + quote(pairUrl) + ",\"qr\":" + qrJson(pairUrl);
  } else {
    j += ",\"pairUrl\":null,\"qr\":null";
  }
  return j + "}";
}

// ---- the server thread

void Server::loop() {
  while (!stop_.load()) {
    try {
      loopOnce();
    } catch (...) {  // out of memory with a client's buffers: drop every connection rather than the process
      for (auto &c : clients_) close(c->fd);
      clients_.clear();
    }
  }
}

void Server::loopOnce() {
  std::vector<pollfd> fds;
  {
    fds.clear();
    fds.push_back({listenFd_, POLLIN, 0});
    fds.push_back({wakeFds_[0], POLLIN, 0});
    for (auto &c : clients_) {
      short ev = POLLIN;
      if (!c->out.empty()) ev |= POLLOUT;
      fds.push_back({c->fd, ev, 0});
    }
    poll(fds.data(), static_cast<nfds_t>(fds.size()), 200);
    if (stop_.load()) return;
    if (fds[1].revents & POLLIN) {
      char buf[64];
      while (read(wakeFds_[0], buf, sizeof buf) > 0) {
      }
    }
    // lane D52-ui3 (the round-7 flake): what already arrived is read before newcomers are accepted. Accepting first
    // let a reserve newcomer evict a socket whose whole head was waiting unread (reserveAdmit only spares a head it
    // has seen), so under load a pairing POST or a reconnect could be pushed out by a squatter
    const bool newcomers = (fds[0].revents & POLLIN) != 0;
    for (std::size_t i = 2; i < fds.size(); ++i) {
      Client &c = *clients_[i - 2];
      if (c.dead) continue;
      if (fds[i].revents & (POLLIN | POLLHUP | POLLERR)) onReadable(c);
      if (!c.dead && !c.out.empty() && (fds[i].revents & POLLOUT)) flush(c);
      // §4.12: a kept-alive socket whose next request came while the last response was still going out
      if (!c.dead && !c.closing && !c.ws && !c.polling && c.keepAlive && !c.busy() && c.out.empty()
          && !c.in.empty()) {
        onHttp(c);
      }
    }
    if (newcomers) acceptAll();  // (clients_ grows here, after the polled ones were served)
    // forgotten pairings: close their WebSockets and drop their long polls
    const std::uint64_t epoch = forgetEpoch_.load();
    if (epoch != seenForgetEpoch_) {
      seenForgetEpoch_ = epoch;
      provenAt_.clear();  // cifix S1: no pairing is left to have proven an address
      for (auto &c : clients_) {
        if (c->v2) continue;  // busv2-review S5: the token sweep below closes v2 sockets, with bye "forgotten"
        if (c->ws && c->authed) wsClose(*c, kCloseNotPaired, "not-paired");
        if (c->polling) {
          c->polling = false;
          respond(*c, 401, "application/json", "{\"error\":\"not-paired\"}");
        }
      }
    }
    // bus v2 (D49): what the page and Settings queued, in order, then Allow requests that ran out
    if (v2On_.load()) {
      std::vector<OutItem> batch;
      std::vector<std::string> expired;
      {
        std::lock_guard<std::mutex> g(mu_);
        batch.swap(outbox_);
        expired = registry_.expire();
        // round 5 N5-4: a trusted device idle past trustedIdleMs is control again; its sockets hear it at once.
        // REVIEW-7 S7-2: with it, the devices it allowed from its phone
        std::map<std::string, std::string> approverOf;  // D52 page 2: lastRevocation names the approver
        registry_.forEach([&](v2::Device &d) {
          if (!d.approvedBy.empty()) approverOf[d.id] = d.approvedBy;
        });
        std::vector<std::string> cascaded;
        for (const std::string &id : registry_.dropIdleTrust(&cascaded)) {
          const bool adm = std::find(cascaded.begin(), cascaded.end(), id) != cascaded.end();
          batch.push_back({OutItem::Tier, id, tierMsg(v2::Tier::Control, adm ? "approver-ended" : "expired"), 0,
                           v2::Tier::Control, {}});
        }
        std::map<std::string, std::vector<std::string>> byApprover;
        for (const std::string &id : cascaded) byApprover[approverOf[id]].push_back(id);
        for (const auto &[by, ids] : byApprover) {
          const v2::Device *a = registry_.byId(by);
          noteRevocation("approver-ended", ids, by, a ? a->name : std::string());
        }
        v2TierNotices();  // REVIEW-7 S7-1: remote-host drops a lowered or gone author's held charts
      }
      for (const std::string &id : expired) {
        batch.push_back({OutItem::TrustEnded, id, "{\"t\":\"trust\",\"pending\":false}", 0, {}, {}});
      }
      v2Dispatch(batch);
    }
    dropStaleTokens();
    pushViews();
    pushPlugins();
    if (v2On_.load()) v2PushRequests();  // D52: the request list for phones that may approve
    // timeouts
    const std::int64_t t = nowMs();
    if (v2On_.load()) {
      // B2.1: bases a device's snap bucket could not pay for: again once it can
      for (auto &c : clients_) {
        if (c->deferBase && c->v2 && !c->dead && !c->closing) v2Base(*c, c->deferHave, true);
      }
      // a device still waits for a base: ask the page, once; again only after kNeedRetryMs without an answer
      // (B2.2: a hello no longer resets this, and a snapshot from the page ends the question)
      if (needReset_.exchange(false)) needOutstanding_ = false;
      const bool waiting = std::any_of(clients_.begin(), clients_.end(),
                                       [](const auto &c) { return c->waiting && !c->dead && !c->closing; });
      if (waiting && (!needOutstanding_ || t - needAskedAt_ >= kNeedRetryMs)) {
        needAskedAt_ = t;
        needOutstanding_ = true;
        std::lock_guard<std::mutex> g(mu_);
        v2Pending_.push_back({"", "{\"device\":null}", "{\"t\":\"need\",\"what\":\"snapshot\"}", false});
      }
    }
    for (auto &c : clients_) {
      if (c->dead) continue;
      if (c->closing) {
        if (t >= c->closeBy) c->dead = true;  // a peer that never reads its reply
        continue;
      }
      if (c->ws) {
        // round 3 N3-4; round 7: an unauthed WebSocket in the reserve has the same grace
        if (c->reserve && !c->authed && c->wsShielded && t - c->openedAt >= kReserveWsFloorMs) strikeShield(*c, t);
        if (c->reserve && !c->authed && c->wsProven && t - c->openedAt >= kReserveProvenFloorMs) strikeProven(*c, t);
        if ((c->overflow || c->reserve) && !c->authed && t - c->openedAt > kGraceMs) wsClose(*c, 1013, "full");
        else if (!c->authed && t - c->openedAt > to_.wsAuthMs) wsClose(*c, kCloseAuthTimeout, "auth timeout");
        else if (t - c->since > to_.wsIdleMs) wsClose(*c, 1001, "idle");
      } else if (c->polling) {
        if (t >= c->pollDeadline) {
          c->polling = false;
          std::string view;
          {
            std::lock_guard<std::mutex> g(mu_);
            view = svc_.viewJson();
          }
          respond(*c, 200, "application/json", view);
        }
      } else if (c->keepAlive) {  // §4.12: between static GETs
        // round 5 B5-1: a response gets httpMs without progress; idle, kKeepAliveMs; a partial next request must be
        // whole within kFirstByteMs of its first byte (it used to hold the socket for httpMs, unevictable)
        if (c->busy() || !c->out.empty()) {
          if (t - c->progressAt > to_.httpMs) c->dead = true;
        } else if (c->in.empty() ? t - c->since > kKeepAliveMs : t - c->reqAt > kFirstByteMs) {
          c->dead = true;
        }
      } else if (t - c->since > to_.httpMs || (c->in.empty() && t - c->openedAt > kFirstByteMs)
                 || (c->overflow && t - c->openedAt > kGraceMs)  // round 4 N4-1: an overflow not upgraded yet
                 || (c->reserve && !c->headSeen && t - c->openedAt > kFirstByteMs)) {  // round 7: a whole head in 3 s
        c->dead = true;  // slow, or connected and silent (skeptic-2 F8)
      }
    }
    // hand out commands and info changes without the lock
    std::vector<std::string> cmds, plug;
    std::vector<std::pair<std::string, std::string>> v2msgs;
    bool infoChanged;
    {
      std::lock_guard<std::mutex> g(mu_);
      cmds.swap(pending_);
      plug.swap(pluginPending_);
      if (auto open = svc_.pluginsOpened()) plug.push_back(std::move(*open));
      // busv2-review S6: `from` is stamped now, from the registry, under the same lock as Make control / Remove: a
      // device message queued before one of those goes out with the tier it has now (or not at all: removed)
      // round 2 N2-7: PANIC goes to the page ahead of everything queued with it. Round 3 S3-2: and again (without an
      // id: idempotent, never answered from dedupe) after the last message that was queued before it, so a drone,
      // click or GO sent just before a PANIC can't start again after it. The rest stays in order.
      std::size_t lastPanic = 0, lastBefore = SIZE_MAX;
      for (std::size_t i = 0; i < v2Pending_.size(); ++i) {
        if (v2Pending_[i].panic) lastPanic = i;
      }
      for (std::size_t i = 0; i < lastPanic; ++i) {
        if (!v2Pending_[i].panic && !v2Pending_[i].device.empty()) lastBefore = i;
      }
      if (!v2Pending_.empty() && !v2Pending_[lastPanic].panic) lastBefore = SIZE_MAX;  // no PANIC in this batch
      auto emit = [&](const PageMsg &m, const std::string &msg) {
        if (m.device.empty()) {
          v2msgs.emplace_back(m.from, msg);
        } else if (const v2::Device *d = registry_.byId(m.device)) {
          v2msgs.emplace_back(v2From(*d, m.session), msg);
        }
      };
      for (const PageMsg &m : v2Pending_) {
        if (m.panic) emit(m, m.msg);
      }
      for (std::size_t i = 0; i < v2Pending_.size(); ++i) {
        if (v2Pending_[i].panic) continue;
        emit(v2Pending_[i], v2Pending_[i].msg);
        if (i == lastBefore) emit(v2Pending_[lastPanic], kPanicAgain);
      }
      // round 4 N4-2: a device whose PANIC its bucket refused gets one canonical PANIC after everything handed out
      // now (at most one per device per turn), so a drone sent between mashed PANICs can't be the last word
      registry_.forEach([&](v2::Device &d) {
        if (!d.panicOwed) return;
        d.panicOwed = false;
        v2msgs.emplace_back(v2From(d), kPanicAgain);
      });
      v2Pending_.clear();
      svc_.panicHandedOut();  // whatever was queued goes to the host now
      const bool pairing = svc_.pairingMs() > 0, paused = svc_.pausedMs() > 0;
      // B2.4: a registry change (a trust toggle, a name) refreshes Settings at most every infoMinMs; Swift re-reads
      // infoJson (QR, getifaddrs) each time
      const bool reg = registry_.version() != regSeen_ && t - regInfoAt_ >= v2lim_.infoMinMs;
      infoChanged = svc_.infoVersion() != infoSeen_ || pairing != pairingSeen_ || paused != pausedSeen_ || reg;
      if (reg) regInfoAt_ = t;
      pairingSeen_ = pairing;
      pausedSeen_ = paused;
    }
    for (const std::string &m : cmds) {
      if (hooks_.command) hooks_.command(m);
    }
    for (const std::string &m : plug) {
      if (hooks_.plugin) hooks_.plugin(m);
    }
    for (const auto &m : v2msgs) {
      if (v2Hook_) v2Hook_(m.first, m.second);
    }
    if (infoChanged) notifyInfo();
    // reap
    for (auto &c : clients_) {
      if (c->closing && c->out.empty() && c->fileFd < 0) c->dead = true;
      // cifix S1: a paired socket's address stays proven for kProvenMs after it goes (a phone's reconnect). Reserve
      // skeptic N-1: only while its token is still valid (Forget all, Remove or an eviction closed it: no proof)
      if (c->dead && c->fd >= 0 && c->authed && fullOn()) {
        bool valid;
        {
          std::lock_guard<std::mutex> g(mu_);
          valid = svc_.hasToken(c->token);  // re-check 2 N-7: const (tokenValid stamps the token's lastUsed)
        }
        if (valid) prove(c->key, t, c->token);
      }
      // reserve follow-ups E1: a floored reserve upgrade that ends without authenticating (a bogus auth's 4001, or
      // the peer closing it) strikes as its floor running out would. Squatters that sent {"auth":"x"} just inside
      // the floor were never struck (64 such addresses: an unproven reconnect 1/10, the strike's B1 bound void)
      if (c->dead && c->fd >= 0 && c->reserve && c->ws && !c->authed) {
        if (c->wsShielded) strikeShield(*c, t);
        if (c->wsProven) strikeProven(*c, t);
      }
      // PHONECARD: a phone whose last socket went has no card open (it opens it again when it is back; a polling page,
      // which has no socket, keeps its lease)
      if (c->dead && c->ws && c->authed && std::none_of(clients_.begin(), clients_.end(), [&](const auto &o) {
            return !o->dead && o->ws && o->authed && o->token == c->token;
          })) {
        std::lock_guard<std::mutex> g(mu_);
        svc_.plugins().close(c->token);
      }
      if (c->dead && c->fd >= 0) close(c->fd);
    }
    clients_.erase(std::remove_if(clients_.begin(), clients_.end(), [](const auto &c) { return c->dead; }),
                   clients_.end());
    if (v2On_.load()) v2UpdateSubs();  // a closed device's meters stop
  }
}

/** New connections per IP (per /64): ServerTimeouts acceptPerSec / acceptBurst; at most 256 keys (skeptic-2 H1). */
bool Server::acceptAllowed(const std::string &key) {
  if (!to_.limitLoopback && (key.rfind("127.", 0) == 0 || key == "::1")) return true;
  const double perSec = to_.acceptPerSec, burst = to_.acceptBurst;
  const std::int64_t t = nowMs();
  auto it = acceptBuckets_.find(key);
  if (it == acceptBuckets_.end()) {
    if (acceptBuckets_.size() >= 256) {
      acceptBuckets_.erase(std::min_element(acceptBuckets_.begin(), acceptBuckets_.end(),
                                            [](const auto &a, const auto &b) { return a.second.second < b.second.second; }));
    }
    it = acceptBuckets_.emplace(key, std::make_pair(burst, t)).first;
  }
  double &tokens = it->second.first;
  std::int64_t &at = it->second.second;
  tokens = std::min(burst, tokens + static_cast<double>(t - at) / 1000.0 * perSec);
  at = t;
  if (tokens < 1) return false;
  tokens -= 1;
  return true;
}

void Server::acceptAll() {
  for (;;) {
    sockaddr_storage ss{};
    socklen_t sl = sizeof ss;
    const int fd = accept(listenFd_, reinterpret_cast<sockaddr *>(&ss), &sl);
    if (fd < 0) return;
    // cifix N3: the newcomer's fd is this pass's until clients_ holds it. An exception on the way (a bad_alloc in
    // reserveAdmit's pre-read, which reads other sockets) unwound to loop()'s catch, which closes clients_ only
    struct Owned {
      int fd;
      ~Owned() {
        if (fd >= 0) ::close(fd);
      }
    } owned{fd};
    std::string ip, key;
    bool linkLocal = false;
    bool local = peerOf(ss, v2On_.load(), &ip, &key, &linkLocal);
    // switch-on A re-check 2: with v2 on, a 169.254/16 peer is local only when it dialed one of the Mac's own
    // 169.254 addresses (reserve skeptic S-1: not "some interface holds one", e.g. a link-local Dante network
    // beside DHCP Wi-Fi). If a link route alone made it on-link, one LAN host would have 65 k address keys
    if (local && linkLocal && v2On_.load() && !localIsLinkLocal(fd)) local = false;
    if (!local || !acceptAllowed(key)) continue;  // not on the local network, or reconnecting too fast (skeptic-2
                                                  // H1): no reply at all (`owned` closes it)
    // full: make room by dropping the oldest connection that hasn't proved anything yet (no request served, no
    // paired WebSocket), from this IP when it is the IP that is full; else refuse the newcomer (skeptic-2 F8: idle
    // sockets that reconnect at once could hold every slot)
    auto live = [](const auto &c) { return !c->dead && !c->closing; };
    // skeptic-2 G1 / H1: an upgraded WebSocket gets kGraceMs to send its auth message before it can be evicted (a
    // phone needs a moment); a silent socket gets no grace, so young reconnecting sockets can't keep every slot
    const std::int64_t now = nowMs();
    auto unproven = [&](const auto &c) {
      if (!live(c) || c->polling) return false;
      if (c->ws) return !c->authed && now - c->openedAt >= kGraceMs;
      // REMOTE-FULL §4.12: a kept-alive static socket makes room only while idle (never mid-file: a module would
      // fail to load); without keep-alive (v1, every reply closes) as before
      if (c->keepAlive) return c->idle();
      return true;
    };
    const auto perIp = std::count_if(clients_.begin(), clients_.end(),
                                     [&](const auto &c) { return !c->dead && c->key == key; });
    const auto total = std::count_if(clients_.begin(), clients_.end(), [](const auto &c) { return !c->dead; });
    const bool ipFull = perIp >= maxClientsPerIp(), allFull = total >= maxClients();
    // round 5 B5-1: with the full page on, the room for sockets with no pairing is capped and shared fairly
    // (fullVictim); with it off, v1's rule below exactly as before
    Client *fullPick = nullptr;
    const bool fullNeed = fullOn() && fullVictim(key, now, &fullPick);
    if (fullNeed || (!fullOn() && (ipFull || allFull))) {
      Client *victim = fullPick;
      for (auto &c : clients_) {
        if (fullOn()) break;
        if (!unproven(c) || (ipFull && c->key != key)) continue;
        if (!victim || c->openedAt < victim->openedAt) victim = c.get();
      }
      // round 3 N3-4: a trusted device's address gets in anyway, as one of kOverflow extra sockets: if it
      // authenticates as that trusted device, the oldest socket of a non-trusted one makes room (v2Admit), else it
      // closes 1013. Every slot can be held by paired sockets (8 tokens × 2), but never against Ryan's own phone.
      bool overflow = false;
      bool reserve = false;
      Client *reserveVictim = nullptr;
      if (!victim && fullOn()) reserve = reserveAdmit(key, &reserveVictim);  // round 7: the control-plane reserve
      if (reserveVictim) {
        reserveVictim->dead = true;
        close(reserveVictim->fd);
        reserveVictim->fd = -1;
      }
      if (reserve) {
        setNonBlocking(fd);
        auto c = std::make_unique<Client>();
        c->fd = fd;
        c->ip = ip;
        c->key = key;
        c->reserve = true;
        c->since = c->openedAt = nowMs();
        clients_.push_back(std::move(c));
        owned.fd = -1;
        continue;
      }
      if (!victim) {
        const auto extra = std::count_if(clients_.begin(), clients_.end(),
                                         [](const auto &c) { return !c->dead && c->overflow; });
        if (v2On_.load() && extra < kOverflow) {
          std::lock_guard<std::mutex> g(mu_);
          overflow = registry_.trustedAt(ip);
        }
        if (!overflow) continue;  // (`owned` closes it)
      } else {
        victim->dead = true;
        close(victim->fd);
        victim->fd = -1;
      }
      if (overflow) {
        setNonBlocking(fd);
        auto c = std::make_unique<Client>();
        c->fd = fd;
        c->ip = ip;
        c->key = key;
        c->overflow = true;
        c->since = c->openedAt = nowMs();
        clients_.push_back(std::move(c));
        owned.fd = -1;
        continue;
      }
    }
    setNonBlocking(fd);
    if (to_.sendBufferBytes > 0) {  // tests (round 6 S6-1): drain like Wi-Fi, not like loopback
      setsockopt(fd, SOL_SOCKET, SO_SNDBUF, &to_.sendBufferBytes, sizeof to_.sendBufferBytes);
    }
    auto c = std::make_unique<Client>();
    c->fd = fd;
    c->ip = ip;
    c->key = key;
    c->since = c->openedAt = nowMs();
    clients_.push_back(std::move(c));
    owned.fd = -1;
  }
}

/**
 * Round 5 B5-1 (full page on): does a newcomer from `key` need room, and whom to drop for it (`*victim`, null: none
 * may go, so it is refused, or takes a trusted overflow slot). "Unpaired" = every socket but an authenticated
 * WebSocket or a long poll (static GETs, pairing, a WebSocket before its auth). Room is needed when the address holds
 * its 6, all 24 are taken, or the unpaired ones hold kMaxUnpairedFull (about half: authed WebSockets and pairing
 * always keep room; fix 8: the address's 6 count its unpaired sockets only). Who goes, from the unpaired ones (only
 * the newcomer's own address when that is what is full):
 *   1. an evictable one: never proved anything (v1's rule), a WebSocket past its auth grace, a kept-alive socket
 *      between responses (idle, or holding only part of its next request), or any reply stalled kStallMs (N5-5);
 *      from the address with the most unpaired sockets first (N5-3), then the oldest;
 *      (round 6 S6-1: also a reply dripping under kHealthyBps past its first second);
 *   2. else, forced: the oldest of the busiest address when it holds more than kMaxUnpairedPerIpFull, or more than
 *      one above the newcomer's address, unless its transfer is healthy (round 6 S6-1: a live page load is never
 *      cut; with only healthy ones left the newcomer is refused, so holding newcomers out costs an attacker ≥ 16 KB/s
 *      of real reading per socket).
 */
bool Server::fullVictim(const std::string &key, std::int64_t now, Client **victim) {
  *victim = nullptr;
  auto paired = [](const Client &c) { return (c.ws && c.authed) || c.polling; };
  // re-check 2 S-2: trusted authed sockets live outside the 24 (at most kTrustedExtra), so Ryan's own tabs take no
  // normal room from page loads and band phones either
  std::vector<std::string> trustedTokens;
  {
    std::lock_guard<std::mutex> g(mu_);
    registry_.forEach([&](v2::Device &o) {
      if (o.tier == v2::Tier::Trusted) trustedTokens.push_back(o.token);
    });
  }
  std::map<std::string, int> unpairedAt;
  int perIp = 0, total = 0, unpaired = 0;
  for (const auto &c : clients_) {
    if (c->dead || c->reserve) continue;  // round 7: the reserve has its own rules (reserveAdmit)
    if (paired(*c) && !c->closing
        && std::find(trustedTokens.begin(), trustedTokens.end(), c->token) != trustedTokens.end()) {
      continue;
    }
    ++total;
    // fix 8 (views lane): the per-address 6 counts unpaired sockets only, so a phone's authed WebSocket (or long
    // poll) leaves its static page load the full 6; paired sockets still count in the 24 and as paired below
    if (c->key == key && !paired(*c)) ++perIp;
    if (!paired(*c)) {
      ++unpaired;
      ++unpairedAt[c->key];
    }
  }
  const bool ipFull = perIp >= maxClientsPerIp();
  // round 7: the normal sockets have the 24 less the reserve
  if (!ipFull && total < maxClients() - kReserve && unpaired < kMaxUnpairedFull) return false;
  auto evictable = [&](const Client &c) {
    // a reply nobody reads (HTTP/1.0 after a file, …), or one dripping under kHealthyBps (round 6 S6-1)
    if (c.closing) return c.stalled(now, kStallMs) || c.slow(now);
    if (c.ws) return now - c.openedAt >= kGraceMs;   // not authed yet (paired ones never get here)
    if (c.keepAlive) return c.between() || c.stalled(now, kStallMs) || c.slow(now);
    return true;  // v1's unproven: nothing served yet
  };
  auto better = [&](const Client *a, const Client *b) {  // a before b: busiest address, then oldest
    const int na = unpairedAt[a->key], nb = unpairedAt[b->key];
    return na != nb ? na > nb : a->openedAt < b->openedAt;
  };
  const int own = unpairedAt[key];
  Client *forced = nullptr;
  for (auto &c : clients_) {
    if (c->dead || c->fd < 0 || c->reserve || paired(*c) || (ipFull && c->key != key)) continue;
    if (evictable(*c)) {
      if (!*victim || better(c.get(), *victim)) *victim = c.get();
      continue;
    }
    const int n = unpairedAt[c->key];
    if (ipFull || (n <= kMaxUnpairedPerIpFull && n <= own + 1)) continue;
    // round 6 S6-1: a transfer moving at a healthy rate is never cut (a page load's module would fail to load):
    // with nothing else to give, the newcomer is refused instead
    if (c->healthy(now)) continue;
    if (!forced || better(c.get(), forced)) forced = c.get();
  }
  if (!*victim) *victim = forced;
  return true;
}

/**
 * Switch-on A re-check (B1 at 24+ addresses): a shielded reserve upgrade still unauthenticated kReserveWsFloorMs
 * after its 101 strikes its address: no shield for kShieldStrikeMs. A real page authenticates in its first round
 * trip, so it is never struck. With kReserveShieldMax this leaves an attacker kReserveShieldMax slots for
 * kReserveWsFloorMs per fresh address per minute; the other slots are always open to a newcomer.
 */
void Server::strikeShield(Client &c, std::int64_t now) {
  c.wsShielded = false;  // (struck once)
  reserveStrikes_.strike(c.key, now);
}

/** Is `key` struck at `now`? Re-check 2: only a live strike counts (a full map no longer fails closed). */
bool Server::shieldStruck(const std::string &key, std::int64_t now) const { return reserveStrikes_.struck(key, now); }

void StrikeMap::strike(const std::string &key, std::int64_t now) {
  // re-check 2: prune as we go. Live strikes are few (the shield cap allows about 8 a second, 480 a minute), so a
  // pass over the map per strike is cheap, and the map holds live strikes only
  for (auto it = at_.begin(); it != at_.end();) it = now - it->second >= ttl_ ? at_.erase(it) : std::next(it);
  if (at_.size() >= cap_ && !at_.count(key)) {  // cap live strikes (never reached in practice): the oldest goes
    const auto older = [](const auto &a, const auto &b) { return a.second < b.second; };
    at_.erase(std::min_element(at_.begin(), at_.end(), older));
  }
  at_[key] = now;
}

bool StrikeMap::struck(const std::string &key, std::int64_t now) const {
  const auto it = at_.find(key);
  return it != at_.end() && now - it->second < ttl_;
}

/** cifix S1: `key` paired, or authenticated a socket, with `token` at `now` (full page on only). */
void Server::prove(const std::string &key, std::int64_t now, const std::string &token) {
  if (!fullOn()) return;
  provenAt_[key] = {now, token};
  if (provenAt_.size() > kProvenMax) {
    provenAt_.erase(std::min_element(provenAt_.begin(), provenAt_.end(),
                                     [](const auto &a, const auto &b) { return a.second.first < b.second.first; }));
  }
}

/**
 * cifix S1: did `key` prove itself within kProvenMs, or does it hold an authed socket now? (Strikes aside.) The token
 * that proved it (re-check 2 S-3: one live proven floor per token), or nullopt.
 */
std::optional<std::string> Server::proven(const std::string &key, std::int64_t now) const {
  const auto it = provenAt_.find(key);
  if (it != provenAt_.end() && now - it->second.first < kProvenMs) return it->second.second;
  for (const auto &o : clients_) {
    if (!o->dead && !o->closing && o->key == key && ((o->ws && o->authed) || o->polling)) return o->token;
  }
  return std::nullopt;
}

/**
 * cifix S1: a proven floor ran out without auth. Its address loses the proof and gets no proven floor for
 * kShieldStrikeMs (its own strike, apart from the shields'): each proven address buys a squatter one floor a minute.
 */
void Server::strikeProven(Client &c, std::int64_t now) {
  c.wsProven = false;
  provenStrikes_.strike(c.key, now);
  provenAt_.erase(c.key);
}

/**
 * Round 7: may a newcomer from `key` enter the control-plane reserve (normal room is full and nothing there may go)?
 * Within kReserve sockets in all and kReservePerIp per address, and only while the server holds fewer than its 24.
 * When the address already has its reserve socket, or the reserve is full, the oldest reserve socket that has not
 * sent a whole head yet (the address's own first, then any) makes room (`*victim`); one already being served never
 * does. A pairing POST or a reconnect is a few hundred bytes sent at once, so idle reserve sockets churn out.
 */
bool Server::reserveAdmit(const std::string &key, Client **victim) {
  *victim = nullptr;
  // re-check 2 S-2: trusted authed sockets live outside the 24 (at most kTrustedExtra): Ryan's own tabs don't squeeze
  // the reserve (12 readers + 8 authed + 4 trusted would have made 24 again)
  std::vector<std::string> trustedTokens;
  {
    std::lock_guard<std::mutex> g(mu_);
    registry_.forEach([&](v2::Device &o) {
      if (o.tier == v2::Tier::Trusted) trustedTokens.push_back(o.token);
    });
  }
  const auto trustedAuthed = [&](const Client &c) {
    return !c.closing && ((c.ws && c.authed) || c.polling)
           && std::find(trustedTokens.begin(), trustedTokens.end(), c.token) != trustedTokens.end();
  };
  int inReserve = 0, ownReserve = 0, total = 0;
  auto count = [&] {
    inReserve = ownReserve = total = 0;
    for (const auto &c : clients_) {
      if (c->dead || trustedAuthed(*c)) continue;
      ++total;
      if (!c->reserve) continue;
      ++inReserve;
      if (c->key == key) ++ownReserve;
    }
  };
  count();
  const auto mustGo = [&] { return ownReserve >= kReservePerIp || inReserve >= kReserve || total >= maxClients(); };
  // CI 46354327471 (round-7 flake): what already arrived on a reserve socket is read before it may be judged a
  // squatter. One acceptAll pass takes many newcomers (squatters re-dial as fast as they are closed), and a pairing
  // POST or a reconnect admitted earlier in the same pass, its head or auth frame waiting unread, was evicted 0-22 ms
  // old as "no whole head yet" / "an unauthed WebSocket" (9/10 under ASan on 2 CPUs). Reading it here makes its head
  // seen, or its auth done (it leaves the reserve); a real squatter's half head stays half.
  // cifix N2: only when someone may have to go (a free slot, or a refusal by budget, needs no reading)
  if (mustGo()) {
    for (std::size_t i = 0; i < clients_.size(); ++i) {
      Client &o = *clients_[i];
      if (o.dead || o.fd < 0 || !o.reserve || o.closing || (o.ws ? o.authed : o.headSeen)) continue;
      ++preReads_;
      onReadable(o);
    }
    // cifix N1: a reserve socket answered (here or earlier this turn) and flushed holds no slot for the rest of the
    // pass: the end-of-turn reap would close it anyway (pick() skips closing sockets, so 4 of them refused everyone)
    for (auto &o : clients_) {
      if (o->reserve && !o->dead && o->closing && o->out.empty() && o->fileFd < 0) o->dead = true;
    }
    count();
  }
  const std::int64_t now = nowMs();
  auto pick = [&](bool own) {
    Client *v = nullptr;
    for (auto &c : clients_) {
      if (c->dead || c->fd < 0 || !c->reserve || c->closing) continue;
      // a squatter: no whole head yet, or (switch-on A B1) an upgraded WebSocket not authenticated (authed ones
      // have left the reserve), unless it is its address's shielded one and younger than kReserveWsFloorMs, or
      // (cifix S1) a proven address's younger than kReserveProvenFloorMs; one being served otherwise never makes room
      if (c->ws && !c->authed && c->wsShielded && now - c->openedAt >= kReserveWsFloorMs) strikeShield(*c, now);
      if (c->ws && !c->authed && c->wsProven && now - c->openedAt >= kReserveProvenFloorMs) strikeProven(*c, now);
      const bool shielded = (c->wsShielded && now - c->openedAt < kReserveWsFloorMs)
                            || (c->wsProven && now - c->openedAt < kReserveProvenFloorMs);
      const bool squatter = c->ws ? !c->authed && !shielded : !c->headSeen;
      if (!squatter) continue;
      if (own && c->key != key) continue;
      if (!v || c->openedAt < v->openedAt) v = c.get();
    }
    return v;
  };
  // switch-on A B1: an address's reserve admissions are budgeted (kReservePerIpPerSec): a squatter re-dialing at each
  // eviction can't cycle the reserve faster than a phone's auth round trip
  auto budget = [&] {
    auto it = reserveBuckets_.find(key);
    if (it == reserveBuckets_.end()) {
      if (reserveBuckets_.size() >= 256) {
        reserveBuckets_.erase(std::min_element(reserveBuckets_.begin(), reserveBuckets_.end(), [](const auto &a,
                                                                                                    const auto &b) {
          return a.second.second < b.second.second;
        }));
      }
      it = reserveBuckets_.emplace(key, std::make_pair(kReservePerIpBurst, now)).first;
    }
    double &tokens = it->second.first;
    tokens = std::min(kReservePerIpBurst, tokens + static_cast<double>(now - it->second.second) / 1000.0
                                                       * kReservePerIpPerSec);
    it->second.second = now;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
  if (ownReserve >= kReservePerIp) {
    *victim = pick(true);
    if (*victim && budget()) return true;
    *victim = nullptr;  // nothing may go, or over budget: refused, and nobody evicted
    return false;
  }
  if (inReserve >= kReserve || total >= maxClients()) {
    *victim = pick(false);
    if (*victim && budget()) return true;
    *victim = nullptr;  // nothing may go, or over budget: refused, and nobody evicted
    return false;
  }
  return budget();
}

/**
 * Switch-on A S1: one code-paired token could hold every slot (fix 8 counts only unpaired sockets per address, and an
 * authed socket leaves every per-address count). A non-trusted token keeps at most kMaxSocketsPerToken authed sockets
 * (WebSockets, long polls): past it, its oldest closes with 1013 (a long poll is answered 503), never one whose PANIC
 * is still queued for the page; when every older one carries a PANIC, the newcomer goes. A trusted device's token
 * keeps the existing limits (Ryan's own phone and laptop: the address caps and the 24).
 */
void Server::capTokenSockets(Client &c) {
  // switch-on A re-check (v1 regression): only with the full page on. With v2 off the server is D34's as before:
  // four basic-page tabs on one token stay open
  if (!fullOn()) return;
  std::vector<std::uint64_t> panicking;  // sessions with a PANIC still queued for the page
  std::vector<std::string> trustedTokens;
  bool cTrusted = false;
  {
    std::lock_guard<std::mutex> g(mu_);
    const v2::Device *d = registry_.byToken(c.token);
    cTrusted = d && d->tier == v2::Tier::Trusted;
    for (const PageMsg &m : v2Pending_) {
      if (m.panic) panicking.push_back(m.session);
    }
    registry_.forEach([&](v2::Device &o) {
      if (o.tier == v2::Tier::Trusted) trustedTokens.push_back(o.token);
    });
  }
  const auto isTrusted = [&](const Client *o) {
    return std::find(trustedTokens.begin(), trustedTokens.end(), o->token) != trustedTokens.end();
  };
  const auto authedSock = [](const Client *o) {
    return !o->dead && !o->closing && o->fd >= 0 && ((o->ws && o->authed) || o->polling);
  };
  const auto closeOne = [this](Client &o) {
    if (o.ws) {
      wsClose(o, 1013, "full");
    } else {
      o.polling = false;
      respond(o, 503, "application/json", "{\"error\":\"full\"}", "Retry-After: 2\r\n");
    }
  };
  const auto queued = [&](const Client *o) {
    return o->v2 && o->session && std::find(panicking.begin(), panicking.end(), o->session) != panicking.end();
  };
  // the oldest of `group` past `cap` closes, never one with a PANIC queued; when only those are left, the newcomer
  const auto trim = [&](std::vector<Client *> group, int cap) {
    if (static_cast<int>(group.size()) <= cap) return;
    std::sort(group.begin(), group.end(), [](const Client *a, const Client *b) { return a->openedAt < b->openedAt; });
    int over = static_cast<int>(group.size()) - cap;
    for (Client *o : group) {
      if (over <= 0) break;
      if (o == &c || o->closing || queued(o)) continue;
      closeOne(*o);
      --over;
    }
    if (over > 0 && !c.closing) closeOne(c);
  };
  // re-check 2 S-2: trusted sockets live outside the 24 (like the overflow), so they neither squeeze the reserve nor
  // make a band phone go; at most kTrustedExtra of them (the fd bound the 24 used to give). Re-check 3 S-4: past it
  // the newcomer goes (1013; a page retries with backoff), never an open one: closing the oldest let one trusted
  // device close another's sockets, and 9 redialing tabs rotated each other off for good (19 closes in 10 s)
  if (cTrusted) {
    int open = 0;
    for (auto &o : clients_) {
      if (authedSock(o.get()) && !o->overflow && isTrusted(o.get())) ++open;
    }
    if (open > kTrustedExtra && !c.closing) closeOne(c);
    return;
  }
  // S1: the token's own sockets
  std::vector<Client *> mine;
  for (auto &o : clients_) {
    if (authedSock(o.get()) && o->token == c.token) mine.push_back(o.get());
  }
  trim(mine, kMaxSocketsPerToken);
  if (c.closing) return;
  // S1 re-check: and the address's, across tokens (one code holder can mint up to 8 tokens in the window: 8 × 3)
  std::vector<Client *> here;
  for (auto &o : clients_) {
    if (authedSock(o.get()) && o->key == c.key && !isTrusted(o.get())) here.push_back(o.get());
  }
  trim(here, kMaxPairedPerIp);
  if (c.closing) return;
  // switch-on A re-check 2 (S1 across addresses): v1 auth binds no token to its pairing address, so 8 tokens used
  // from 6 addresses stayed within both caps above and held all 24 slots (the reserve refuses at 24). Everything
  // outside the reserve stays within maxPairedNonTrusted() (20): past it, the oldest socket of the token holding the
  // most closes, never one with a PANIC queued; when only those are left, the newcomer. Reserve skeptic B-1: what
  // counts is every socket the reserve can't take back, not only the non-trusted authed ones: 12 healthy readers
  // (unpaired, never cut) plus 12 sockets authenticated inside the reserve (they leave it) held all 24. Unpaired and
  // trusted sockets count, and are never closed here
  std::vector<Client *> all;
  std::map<std::string, int> perToken;
  int held = 0;
  for (auto &o : clients_) {
    if (o->dead || o->fd < 0 || o->reserve || o->overflow) continue;
    if (authedSock(o.get())) {
      if (isTrusted(o.get())) continue;  // re-check 2 S-2: outside the 24, never counted here
      ++held;
      all.push_back(o.get());
      ++perToken[o->token];
    } else if (!(o->ws && o->authed) && !o->polling) {
      ++held;  // unpaired (static GETs, a pairing, an unauthed WebSocket), closing or not: it holds its slot
    }
  }
  int over = held - maxPairedNonTrusted();
  while (over > 0) {
    Client *v = nullptr;
    for (Client *o : all) {
      if (o == &c || o->closing || queued(o)) continue;
      const int n = perToken[o->token], nv = v ? perToken[v->token] : 0;
      if (!v || n > nv || (n == nv && o->openedAt < v->openedAt)) v = o;
    }
    if (!v) {
      closeOne(c);
      return;
    }
    closeOne(*v);
    --perToken[v->token];
    --over;
  }
}

/**
 * NITS N-9 (reserve follow-ups re-check 3): the caps above run when a socket authenticates, so a device whose tier
 * changed kept its open sockets under the old rules until some later non-trusted auth. A Full access device dropped
 * to Control or Charts (Make control, idle or 24 h expiry, its approver's end, "Phones can approve" off) kept up to
 * kTrustedExtra sockets that now count as non-trusted: past kMaxSocketsPerToken, and outside the reserve past
 * maxPairedNonTrusted(), so the reserve refused every pairing. Now, in the turn the change is dispatched, the
 * lowered devices' own sockets are trimmed to the per-token, per-address and global caps: from the one holding the
 * most, newest first (1013, a long poll 503), never one with a PANIC queued, and no other device's (nits-skeptic
 * K-1: all of a batch's lowered devices together). Nothing else can have caused the overshoot (the counts were within
 * the caps before the change). A device raised to Full access leaves the non-trusted counts, so
 * nothing there needs closing; it may take the trusted sockets past kTrustedExtra by its own (≤ kMaxSocketsPerToken),
 * and those are left open (re-check 3 S-4: the ceiling refuses newcomers, it never closes open sockets).
 */
void Server::retrimAfterTier(const std::vector<std::string> &devices) {
  if (!fullOn() || devices.empty()) return;
  std::vector<std::string> lowered;  // the tokens of the changed devices that are not trusted now
  std::vector<std::string> trustedTokens;
  std::vector<std::uint64_t> panicking;
  {
    std::lock_guard<std::mutex> g(mu_);
    for (const std::string &id : devices) {
      const v2::Device *d = registry_.byId(id);
      if (d && d->tier != v2::Tier::Trusted) lowered.push_back(d->token);
    }
    if (lowered.empty()) return;
    registry_.forEach([&](v2::Device &o) {
      if (o.tier == v2::Tier::Trusted) trustedTokens.push_back(o.token);
    });
    for (const PageMsg &m : v2Pending_) {
      if (m.panic) panicking.push_back(m.session);
    }
  }
  const auto isTrusted = [&](const Client *o) {
    return std::find(trustedTokens.begin(), trustedTokens.end(), o->token) != trustedTokens.end();
  };
  const auto authedSock = [](const Client *o) {
    return !o->dead && !o->closing && o->fd >= 0 && ((o->ws && o->authed) || o->polling);
  };
  const auto queued = [&](const Client *o) {
    return o->v2 && o->session && std::find(panicking.begin(), panicking.end(), o->session) != panicking.end();
  };
  const auto closeOne = [this](Client &o) {
    if (o.ws) {
      wsClose(o, 1013, "full");
    } else {
      o.polling = false;
      respond(o, 503, "application/json", "{\"error\":\"full\"}", "Retry-After: 2\r\n");
    }
  };
  // nits-skeptic K-1: every lowered token together, one cap at a time (each token's own, then each address, then the
  // room outside the reserve). Token by token, the first one lowered in a batch paid for the next one's overshoot: an
  // approver's cascade (Make control on B lowers A too) closed 2 of B's 3 sockets for an address A alone took past 8
  const auto isLowered = [&](const std::string &tok) {
    return std::find(lowered.begin(), lowered.end(), tok) != lowered.end();
  };
  std::vector<Client *> mine;  // the lowered tokens' open sockets, newest first: the ones that may go
  for (auto &o : clients_) {
    if (authedSock(o.get()) && isLowered(o->token)) mine.push_back(o.get());
  }
  if (mine.empty()) return;
  std::stable_sort(mine.begin(), mine.end(),
                   [](const Client *a, const Client *b) { return a->openedAt > b->openedAt; });
  // `over` of `mine` that `which` takes go: the newest of the lowered token holding the most of them each time (one
  // token: its newest first), never one with a PANIC queued
  const auto closeMine = [&](int over, const auto &which) {
    while (over > 0) {
      std::map<std::string, int> n;
      for (Client *o : mine) n[o->token] += !o->closing && which(o) ? 1 : 0;
      Client *v = nullptr;
      for (Client *o : mine) {
        if (o->closing || queued(o) || !which(o)) continue;
        if (!v || n[o->token] > n[v->token]) v = o;
      }
      if (!v) return;
      closeOne(*v);
      --over;
    }
  };
  for (const std::string &tok : lowered) {
    int n = 0;
    for (Client *o : mine) n += !o->closing && o->token == tok ? 1 : 0;
    closeMine(n - kMaxSocketsPerToken, [&](const Client *o) { return o->token == tok; });
  }
  // the addresses its sockets are on, across non-trusted tokens
  std::vector<std::string> keys;
  for (Client *o : mine) {
    if (!o->closing && std::find(keys.begin(), keys.end(), o->key) == keys.end()) keys.push_back(o->key);
  }
  for (const std::string &key : keys) {
    int here = 0;
    for (auto &o : clients_) here += authedSock(o.get()) && o->key == key && !isTrusted(o.get()) ? 1 : 0;
    closeMine(here - kMaxPairedPerIp, [&](const Client *o) { return o->key == key; });
  }
  // everything outside the reserve and the overflow, as capTokenSockets counts it
  int held = 0;
  for (auto &o : clients_) {
    if (o->dead || o->fd < 0 || o->reserve || o->overflow) continue;
    if (authedSock(o.get())) held += isTrusted(o.get()) ? 0 : 1;
    else if (!(o->ws && o->authed) && !o->polling) ++held;
  }
  closeMine(held - maxPairedNonTrusted(), [](const Client *o) { return !o->reserve && !o->overflow; });
}

/**
 * Round 3 N3-4: an overflow socket (accepted past the caps for a trusted device's address) authenticated. If its
 * token is a trusted device's, the oldest authed socket of a non-trusted token (from the same address when that is
 * what is full) closes 1013 to make room, and it stays; else false (it closes).
 */
bool Server::v2Admit(Client &c, Client **out) {
  std::lock_guard<std::mutex> g(mu_);
  const v2::Device *me = registry_.byToken(c.token);
  if (!me || me->tier != v2::Tier::Trusted) return false;
  auto trusted = [&](const Client &o) {
    const v2::Device *d = registry_.byToken(o.token);
    return d && d->tier == v2::Tier::Trusted;
  };
  const auto perIp = std::count_if(clients_.begin(), clients_.end(),
                                   [&](const auto &o) { return !o->dead && !o->closing && o->key == c.key; });
  const bool ipFull = perIp > maxClientsPerIp();
  Client *victim = nullptr;
  for (auto &o : clients_) {
    if (o.get() == &c || o->dead || o->closing || o->overflow || !o->authed || trusted(*o)) continue;
    if (ipFull && o->key != c.key) continue;
    if (!victim || o->openedAt < victim->openedAt) victim = o.get();
  }
  if (!victim && ipFull) {  // the address is full of trusted sockets: its oldest one of this same token goes
    for (auto &o : clients_) {
      if (o.get() == &c || o->dead || o->closing || o->token != c.token || o->key != c.key) continue;
      if (!victim || o->openedAt < victim->openedAt) victim = o.get();
    }
  }
  c.overflow = false;
  *out = victim;  // null: under the caps again (something closed meanwhile)
  return true;
}

void Server::onReadable(Client &c) {
  char buf[4096];
  for (;;) {
    const ssize_t n = recv(c.fd, buf, sizeof buf, 0);
    if (n > 0) {
      if (c.closing || (c.ws && c.parser.failed())) continue;  // closing: drain and drop (skeptic-2 C1)
      if (c.ws) {
        c.parser.feed(buf, static_cast<std::size_t>(n));
        // a frame bigger than allowed is refused by the parser; this bounds what it can make us hold before that
        // (bus v2: a trusted device's parser takes bigger messages, R8, and the bound follows it)
        if (c.parser.buffered() > 2 * c.parser.maxMessage() + 64) {
          wsClose(c, 1009, "too big");
          return;
        }
      } else {
        if (c.polling) continue;  // one request per connection: ignore anything after it
        if (c.in.empty()) c.reqAt = nowMs();  // round 5 B5-1: the head's clock starts with its first byte
        c.in.append(buf, static_cast<std::size_t>(n));
        if (c.in.size() > kMaxIn) {
          if (c.busy()) {  // §4.12: mid-response a reply would corrupt the stream: just drop the socket
            c.dead = true;
            return;
          }
          respond(c, 413, "text/plain", "too large");
          return;
        }
      }
      continue;
    }
    if (n == 0 || (errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR)) {
      c.dead = true;
      return;
    }
    break;
  }
  if (c.ws) onWs(c);
  else if (!c.closing && !c.polling && !c.busy()) onHttp(c);
}

void Server::closeLater(Client &c) {
  if (c.closing) return;
  c.closing = true;
  c.closeBy = nowMs() + 5000;
}

void Server::respond(Client &c, int code, std::string_view type, std::string_view body, std::string_view extra) {
  c.out += httpResponse(code, type, body, extra);
  c.progressAt = nowMs();  // round 5 N5-5: a reply nobody reads becomes evictable once stalled (fullOn only)
  c.startResponse(c.progressAt);
  closeLater(c);
  flush(c);
}

void Server::flush(Client &c) {
  for (;;) {
    // §4.12, §6 "streaming past 256 KB": a static file goes out a chunk at a time, never whole in `out`
    if (c.fileFd >= 0 && c.out.size() < kStreamChunk) {
      const std::size_t want = static_cast<std::size_t>(std::min<std::uint64_t>(c.fileLeft, kStreamChunk));
      const std::size_t at = c.out.size();
      c.out.resize(at + want);
      const ssize_t r = want ? ::read(c.fileFd, c.out.data() + at, want) : 0;
      if (want && r <= 0) {  // the file shrank or failed under us: the response can't be finished honestly
        c.out.resize(at);
        c.dead = true;
        return;
      }
      c.out.resize(at + static_cast<std::size_t>(r));
      c.fileLeft -= static_cast<std::uint64_t>(r);
      if (c.fileLeft == 0) {
        ::close(c.fileFd);
        c.fileFd = -1;
      }
    }
    if (c.out.empty()) break;
    const ssize_t n = send(c.fd, c.out.data(), c.out.size(), kSendFlags);
    if (n > 0) {
      c.out.erase(0, static_cast<std::size_t>(n));
      c.progressAt = nowMs();
      c.noteSent(static_cast<std::size_t>(n), c.progressAt);
      continue;
    }
    if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR)) break;
    c.dead = true;
    return;
  }
  if (c.responding && c.out.empty() && c.fileFd < 0) {  // §4.12: a kept-alive response is done: idle from now
    c.responding = false;
    c.since = nowMs();
  }
  // bus v2: a held meter message goes once the queue is short again; a snapshot's raised cap ends once it drained
  if (!c.pendingM.empty() && c.out.size() <= kMeterQueue && !c.closing) {
    wsEncodeFrame(c.out, WsOp::Text, c.pendingM);
    c.pendingM.clear();
  }
  if (c.outCap && c.out.size() <= kMaxOut) c.outCap = 0;
  if (c.out.size() > (c.outCap ? c.outCap : kMaxOut)) c.dead = true;
}

void Server::onHttp(Client &c) {
  HttpRequest req;
  std::size_t headLen = 0;
  switch (parseHead(c.in, &req, &headLen)) {
    case HeadStatus::Incomplete: return;
    case HeadStatus::Bad: return respond(c, 400, "text/plain", "bad request");
    case HeadStatus::TooLarge: return respond(c, 431, "text/plain", "too large");
    case HeadStatus::Unsupported: return respond(c, 501, "text/plain", "not supported");
    case HeadStatus::Ok: break;
  }
  if (c.in.size() < headLen + req.contentLength) return;  // the body is still coming
  c.headSeen = true;  // round 7
  const std::string body = c.in.substr(headLen, req.contentLength);
  c.in.erase(0, headLen + req.contentLength);  // §4.12: a kept-alive socket may already hold the next request
  // REMOTE-FULL §4.12 (step 4): with the full page on, `/`, `/basic/`, `/full/` and `/v/<build>/…` are the static
  // route, on their own per-address budget (§4.9: 120/s, burst 400); everything else, and everything with it off,
  // exactly as before
  StaticTarget st;
  const bool full = fullOn();
  const bool getLike = req.method == "GET" || req.method == "HEAD";
  if (full && getLike) st = staticRoute(req.path, build_);
  const bool staticReq = full && getLike && (st.kind != StaticKind::None || req.path.rfind("/v/", 0) == 0);
  bool allowed;
  if (staticReq) {
    allowed = staticBudget(c.key);  // round 5 N5-2: per IPv4 address / IPv6 /64, as the socket caps
  } else {
    std::lock_guard<std::mutex> g(mu_);
    allowed = svc_.allowRequest(c.ip);
  }
  if (!allowed) {
    // switch-on A (WebKit CI): a document is never answered with raw JSON: a tiny page that says so and reloads
    // after Retry-After (a meta refresh: no script, inside every CSP). Files and the API keep the plain 429
    const bool doc = getLike && (st.kind == StaticKind::Detector || st.kind == StaticKind::Basic
                                 || st.kind == StaticKind::FullIndex || st.kind == StaticKind::Redirect
                                 || (!full && (req.path == "/" || req.path == "/index.html")));
    if (doc) {
      return respond(c, 429, "text/html; charset=utf-8",
                     req.method == "HEAD" ? std::string() : std::string(kBusyPage), "Retry-After: 2\r\n");
    }
    return respond(c, 429, "application/json", "{\"error\":\"rate-limited\"}", "Retry-After: 1\r\n");
  }
  const std::string host = req.header("host");
  if (!hostAllowed(host)) return respond(c, 403, "text/plain", "host not allowed");
  c.host = host;
  const bool originOk = originAllowed(req.header("origin"), host);
  const std::string token = req.header("x-rig-token");
  const std::string &p = req.path;
  // round 4 N4-1: an overflow connection (past the caps, for a trusted device's reconnect) is only for its WebSocket
  if (c.overflow && p != "/ws") return respond(c, 503, "text/plain", "full", "Retry-After: 2\r\n");
  // round 7: the reserve is for the control plane only: pairing, a WebSocket, v1's /api/* (a long poll included)
  if (c.reserve && p != "/ws" && p.rfind("/api/", 0) != 0) {
    return respond(c, 503, "text/plain", "busy", "Retry-After: 2\r\n");
  }
  if (staticReq) {
    if (!originOk) return respond(c, 403, "text/plain", "origin not allowed");  // v1's rule, for GETs too
    return serveStatic(c, req, st, host);
  }

  if ((req.method == "GET" || req.method == "HEAD") && (p == "/" || p == "/index.html")) {
    std::string page;
    {
      std::lock_guard<std::mutex> g(mu_);
      page = page_;
    }
    // inline script and style only (one file), nothing from anywhere else; connect to this host's WebSocket
    const std::string csp = "Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; "
                            "style-src 'unsafe-inline'; img-src data:; connect-src 'self' ws://" + host +
                            "; base-uri 'none'; form-action 'none'; frame-ancestors 'none'\r\n";
    if (page.empty()) return respond(c, 503, "text/plain", "page not set");
    return respond(c, 200, "text/html; charset=utf-8", req.method == "HEAD" ? std::string() : page, csp);
  }
  if (req.method == "GET" && p == "/favicon.ico") return respond(c, 204, "", "");
  if (p == "/ws") {
    if (!isWsUpgrade(req)) return respond(c, 400, "text/plain", "bad upgrade");
    if (!originOk) return respond(c, 403, "text/plain", "origin not allowed");
    c.out += httpResponse(101, "", "",
                          "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "
                              + wsAcceptKey(req.header("sec-websocket-key")) + "\r\n");
    c.ws = true;
    c.ua = req.header("user-agent").substr(0, 512);
    c.since = c.openedAt = nowMs();
    // floors live now (shields and proven floors share kReserveShieldMax, reserve skeptic B-2), and the oldest live
    // shield of an unproven address
    const std::optional<std::string> by = c.reserve ? proven(c.key, c.openedAt) : std::nullopt;
    int floors = 0;
    bool byHolds = false;  // re-check 2 S-3: the proving token already holds a live proven floor
    Client *oldestShield = nullptr;
    for (const auto &o : clients_) {
      if (!c.reserve) break;
      if (o.get() == &c || !o->reserve || !o->ws || o->authed || o->dead || o->closing) continue;
      const bool sh = o->wsShielded && c.openedAt - o->openedAt < kReserveWsFloorMs;
      const bool pr = o->wsProven && c.openedAt - o->openedAt < kReserveProvenFloorMs;
      if (sh || pr) ++floors;
      if (pr && by && o->provenBy == *by) byHolds = true;
      if (sh && !pr && (!oldestShield || o->openedAt < oldestShield->openedAt)) oldestShield = o.get();
    }
    // cifix S1: an upgrade from a proven address (it paired or authenticated before; squatters without a token never
    // did) is kept kReserveProvenFloorMs, a congested Wi-Fi round trip, whatever its retry spacing. Reserve skeptic
    // B-2: within the one cap of kReserveShieldMax floors, so kReserve - kReserveShieldMax slots stay open whatever
    // a token holder does (valid auths sent just inside the floors are never struck). With the cap full, it takes the
    // place of the oldest unproven shield, which becomes an ordinary squatter, unstruck: squatters without a token
    // still can't keep a proven phone unfloored. Re-check 2 S-3: at most one live proven floor per proving token,
    // so one token can't hold both (its late valid auths are never struck): a second gets the shield rules
    if (c.reserve && by && !byHolds && !provenStrikes_.struck(c.key, c.openedAt)) {
      if (floors < kReserveShieldMax) {
        c.wsProven = true;
      } else if (oldestShield) {
        oldestShield->wsShielded = false;  // displaced (not struck: it never ran out)
        c.wsProven = true;
      }
      if (c.wsProven) c.provenBy = *by;
    }
    if (c.reserve && !c.wsProven) {  // switch-on A B1: one shielded reserve upgrade per address per kGraceMs
      if (reserveWsAt_.size() > 256) {
        for (auto it = reserveWsAt_.begin(); it != reserveWsAt_.end();) {
          it = c.openedAt - it->second >= kGraceMs ? reserveWsAt_.erase(it) : std::next(it);
        }
      }
      const auto it = reserveWsAt_.find(c.key);
      // switch-on A re-check: and at most kReserveShieldMax floors at once (proven ones included, reserve skeptic
      // B-2), whatever the address count, so the reserve always has kReserve - kReserveShieldMax slots a newcomer can
      // take (the strikes alone leave each fresh address its first shield: 32 addresses held all 4 for ~1.5 s)
      c.wsShielded = (it == reserveWsAt_.end() || c.openedAt - it->second >= kGraceMs) &&
                     !shieldStruck(c.key, c.openedAt) && floors < kReserveShieldMax;
      reserveWsAt_[c.key] = c.openedAt;
    }
    c.forgetEpoch = forgetEpoch_.load();
    flush(c);
    return;
  }
  if (p == "/api/pair" || p == "/api/cmd" || p == "/api/state") {
    if (p == "/api/state" ? req.method != "GET" : req.method != "POST") {
      return respond(c, 405, "application/json", "{\"error\":\"method\"}");
    }
    if (!originOk) return respond(c, 403, "application/json", "{\"error\":\"origin\"}");
    // JSON only: a cross-site form can't send it without a CORS preflight, which never succeeds here (skeptic-2 N3)
    std::string ct = req.header("content-type");
    for (char &ch : ct) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
    if (req.method == "POST" && ct.rfind("application/json", 0) != 0) {
      return respond(c, 415, "application/json", "{\"error\":\"content-type\"}");
    }
  }
  if (p == "/api/pair") {
    PairResult r;
    // busv2-review S1 (v2 on only; off, D45's plain LRU): a new pairing never evicts a trusted device or a v2 device
    // with an open socket. Round 2 S2-1: only those: a basic-page token (no hello, so no device Settings could list
    // or Remove) stays LRU-evictable, socket or not, so code holders can't fill every slot and lock pairing out.
    // clients_ is this thread's.
    std::vector<std::string> live;
    if (v2On_.load()) {
      for (const auto &o : clients_) {
        if (!o->dead && !o->closing && o->v2) live.push_back(o->token);
      }
    }
    {
      std::lock_guard<std::mutex> g(mu_);
      std::function<bool(const std::string &)> keep;
      if (v2On_.load()) {
        keep = [&](const std::string &tok) {
          const v2::Device *d = registry_.byToken(tok);
          return (d && d->tier == v2::Tier::Trusted) || std::find(live.begin(), live.end(), tok) != live.end();
        };
      }
      // the token is bound to the full address (R3; busv2-review S7: not the IPv6 /64, a whole LAN)
      r = svc_.pair(c.ip, stringField(body, "code"), c.ip, keep);
      if (!r.evicted.empty()) noteEnded(r.evicted, "evicted");  // S5: the sweep tells its sockets why
    }
    if (r.status == 200) {
      prove(c.key, nowMs(), r.token);  // cifix S1: this address's reconnects get the proven floor
      return respond(c, 200, "application/json", "{\"token\":" + quote(r.token) + "}");
    }
    return respond(c, r.status, "application/json", "{\"error\":" + quote(r.error) + "}",
                   r.retryAfterSec ? "Retry-After: " + std::to_string(r.retryAfterSec) + "\r\n" : std::string());
  }
  if (p == "/api/cmd") {
    CommandResult r;
    {
      std::lock_guard<std::mutex> g(mu_);
      r = svc_.command(token, body);
      if (r.bus) pending_.push_back(*r.bus);
      if (r.plugin) pluginPending_.push_back(*r.plugin);
    }
    return respond(c, r.status, "application/json", r.replyJson);
  }
  if (p == "/api/state") {
    std::string view;
    std::uint64_t seq;
    bool valid;
    {
      std::lock_guard<std::mutex> g(mu_);
      valid = svc_.tokenValid(token);
      view = svc_.viewJson();
      seq = svc_.seq();
    }
    if (!valid) return respond(c, 401, "application/json", "{\"error\":\"not-paired\"}");
    const auto since = queryNumber(req.query, "since");
    if (since && *since == seq) {  // nothing new yet: hold the request until something changes (long poll)
      c.polling = true;
      c.reserve = false;  // round 7: a long poll counts as paired, out of the reserve
      c.pollSince = seq;
      c.pollDeadline = nowMs() + to_.longPollMs;
      c.token = token;
      prove(c.key, nowMs(), token);  // cifix S1
      capTokenSockets(c);  // switch-on A S1
      return;
    }
    return respond(c, 200, "application/json", view);
  }
  if (req.method == "OPTIONS") return respond(c, 405, "text/plain", "no");  // no CORS: other sites get nothing
  return respond(c, 404, "text/plain", "not found");
}

/** §4.9: static GETs per address, 120/s burst 400 (at most 256 addresses kept, the stalest dropped). */
bool Server::staticBudget(const std::string &ip) {
  const std::int64_t t = nowMs();
  auto it = staticBuckets_.find(ip);
  if (it == staticBuckets_.end()) {
    if (staticBuckets_.size() >= 256) {
      const auto stalest = [](const auto &a, const auto &b) { return a.second.second < b.second.second; };
      staticBuckets_.erase(std::min_element(staticBuckets_.begin(), staticBuckets_.end(), stalest));
    }
    it = staticBuckets_.emplace(ip, std::make_pair(kStaticBurst, t)).first;
  }
  double &tokens = it->second.first;
  tokens = std::min(kStaticBurst, tokens + static_cast<double>(t - it->second.second) / 1000.0 * kStaticPerSec);
  it->second.second = t;
  if (tokens < 1) return false;
  tokens -= 1;
  return true;
}

/**
 * REMOTE-FULL §4.12 (step 4): one static GET / HEAD. Pages are no-store (the detector, the basic page) or no-cache
 * (the full index, whose build names every file); files under /v/<build>/ are immutable for a year. HTTP/1.1
 * keep-alive unless the client asks to close (a page load is ~150–200 files over a few sockets); a file streams
 * from disk in kStreamChunk pieces. No Range: always the whole file (200).
 */
void Server::serveStatic(Client &c, const HttpRequest &req, const StaticTarget &t, const std::string &host) {
  std::string conn = req.header("connection");
  for (char &ch : conn) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
  const bool keep = !req.http10 && conn.find("close") == std::string::npos && c.served + 1 < kKeepAliveMax;
  const bool head = req.method == "HEAD";
  // the basic page's CSP (v1), for the detector too: one file, inline script and style only
  const std::string inlineCsp = "Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; "
                                "style-src 'unsafe-inline'; img-src data:; connect-src 'self' ws://" + host +
                                "; base-uri 'none'; form-action 'none'; frame-ancestors 'none'\r\n";
  // a file sent without keep-alive (HTTP/1.0, Connection: close) may take as long as any request, not closeLater's 5 s
  auto closeAfter = [&] {
    closeLater(c);
    c.closeBy = nowMs() + to_.httpMs;
  };
  auto reply = [&](int code, std::string_view type, std::string_view cache, std::string_view extra,
                   const std::string &body) {
    c.out += staticHead(code, type, body.size(), cache, extra, keep);
    if (!head) c.out += body;
    ++c.served;
    c.keepAlive = keep;
    c.responding = keep;
    c.since = c.progressAt = nowMs();
    c.startResponse(c.progressAt);
    if (!keep) closeLater(c);
    flush(c);
  };
  auto notFound = [&] { reply(404, "text/plain; charset=utf-8", "no-store", {}, "not found"); };
  switch (t.kind) {
    case StaticKind::Redirect:
      return reply(301, "text/plain; charset=utf-8", "no-store", "Location: " + t.rel + "\r\n", std::string());
    case StaticKind::Detector:
    case StaticKind::Basic: {
      std::optional<std::string> page;
      if (t.kind == StaticKind::Detector) page = static_.readPage(kDetectorRel);
      if (!page) {  // `/basic/`, or a bundle without the detector: the basic page, so `/` keeps working
        std::lock_guard<std::mutex> g(mu_);
        page = page_;
      }
      if (page->empty()) return reply(503, "text/plain; charset=utf-8", "no-store", {}, "page not set");
      return reply(200, "text/html; charset=utf-8", "no-store", inlineCsp, *page);
    }
    case StaticKind::FullIndex: {
      std::optional<std::string> page = static_.readPage(kFullIndexRel);
      if (!page) return notFound();
      for (std::size_t at = page->find(kBuildMark); at != std::string::npos; at = page->find(kBuildMark, at)) {
        page->replace(at, kBuildMark.size(), build_);
        at += build_.size();
      }
      return reply(200, "text/html; charset=utf-8", "no-cache", fullPageCsp(host), *page);
    }
    case StaticKind::File: {
      const auto o = static_.open(t.rel);
      if (!o) return notFound();
      c.out += staticHead(200, staticMime(t.rel), o->size, "public, max-age=31536000, immutable", kFileCsp, keep);
      if (head || o->size == 0) {
        ::close(o->fd);
      } else {
        c.fileFd = o->fd;
        c.fileLeft = o->size;
      }
      ++c.served;
      c.keepAlive = keep;
      c.responding = keep;
      c.since = c.progressAt = nowMs();
      c.startResponse(c.progressAt);
      if (!keep) closeAfter();
      flush(c);
      return;
    }
    case StaticKind::None:
      return notFound();  // a /v/ path of another build, or one the allowlist refuses
  }
}

void Server::wsSend(Client &c, std::string_view text) {
  wsEncodeFrame(c.out, WsOp::Text, text);
  flush(c);
}

void Server::wsClose(Client &c, std::uint16_t code, std::string_view why) {
  if (c.closing) return;
  wsEncodeFrame(c.out, WsOp::Close, wsClosePayload(code, why));
  closeLater(c);
  flush(c);
}

void Server::onWs(Client &c) {
  for (;;) {
    WsParser::Event ev = c.parser.next();
    if (c.parser.failed()) return wsClose(c, c.parser.failCode(), "protocol");
    if (ev.kind == WsParser::Event::None) return;
    c.since = nowMs();
    if (c.closing) continue;
    switch (ev.kind) {
      case WsParser::Event::Ping: {
        bool allowed;
        {
          std::lock_guard<std::mutex> g(mu_);
          allowed = svc_.allowRequest(c.ip);  // pings cost a pong: the same budget as messages (skeptic-2 F1)
        }
        if (!allowed) return wsClose(c, 1008, "rate-limited");
        wsEncodeFrame(c.out, WsOp::Pong, ev.payload);
        flush(c);
        break;
      }
      case WsParser::Event::Close:
        wsEncodeFrame(c.out, WsOp::Close, wsClosePayload(1000, ""));
        closeLater(c);
        flush(c);
        return;
      case WsParser::Event::Message: {
        if (ev.binary) return wsClose(c, 1003, "text only");
        if (c.v2) {  // bus v2: the device's own buckets (R8) and a per-address ceiling (B2.6), in v2Message
          v2Message(c, ev.payload);
          break;
        }
        bool allowed;
        {
          std::lock_guard<std::mutex> g(mu_);
          allowed = svc_.allowRequest(c.ip);
          // round 2 N2-1: an authed phone's PANIC is not lost to its own per-IP budget: over it, PANIC still goes
          // from the socket's own allowance (5/s, burst 10; the Service coalesces queued PANICs anyway)
          // round 3 N3-1: only for a v1 command (no "t": a v2 hello carrying "cmd" doesn't ride it)
          if (!allowed && c.authed && ev.payload.size() <= 1024 && v1Panic(ev.payload)) {
            allowed = registry_.take(c.panicIp, 5, 10);
          }
        }
        if (!allowed) return wsClose(c, 1008, "rate-limited");
        if (c.authed && v2On_.load() && ev.payload.find("\"t\"") != std::string::npos) {
          const v2::Message m = v2::parseMessage(ev.payload);
          if (m.kind == v2::Kind::Hello) {
            v2Hello(c, m);
            break;
          }
        }
        if (!c.authed) {
          const std::string tok = stringField(ev.payload, "auth");
          std::string view;
          bool valid;
          std::string why;
          {
            std::lock_guard<std::mutex> g(mu_);
            valid = !tok.empty() && svc_.tokenValid(tok);
            view = svc_.viewJson();
            c.sentSeq = svc_.seq();
            if (!valid) why = endedReason(tok, "not-paired");  // round 5 S5-1: "removed" stays "removed"
          }
          if (!valid) return wsClose(c, kCloseNotPaired, why);
          c.authed = true;
          c.token = tok;
          prove(c.key, nowMs(), tok);  // cifix S1: a reconnect from here gets the proven floor
          c.reserve = false;  // round 7: an authed WebSocket counts as paired, out of the reserve
          if (c.overflow) {  // round 3 N3-4
            Client *victim = nullptr;
            if (!v2Admit(c, &victim)) return wsClose(c, 1013, "full");
            if (victim) wsClose(*victim, 1013, "full");
          }
          capTokenSockets(c);  // switch-on A S1
          if (c.dead || c.closing) return;
          wsSend(c, view);
          break;
        }
        if (ev.payload == "{\"ping\":1}") {
          {
            std::lock_guard<std::mutex> g(mu_);
            svc_.plugins().heard(c.token, nowMs());  // PHONECARD: the card it has open stays open
          }
          wsSend(c, "{\"pong\":1}");
          break;
        }
        CommandResult r;
        {
          std::lock_guard<std::mutex> g(mu_);
          r = svc_.command(c.token, ev.payload);
          if (r.bus) pending_.push_back(*r.bus);
          if (r.plugin) pluginPending_.push_back(*r.plugin);
        }
        if (r.status == 401) return wsClose(c, kCloseNotPaired, "not-paired");
        wsSend(c, r.replyJson);
        break;
      }
      default:
        break;
    }
  }
}

/** A token dropped meanwhile (the 9th phone evicted the least recent, forgetAll): its WebSocket and long poll end
 *  too (skeptic-2 C10). At most 16 clients × 8 tokens: cheap every turn. */
void Server::dropStaleTokens() {
  std::vector<std::pair<Client *, std::string>> gone;  // (client, why: v2 only)
  {
    std::lock_guard<std::mutex> g(mu_);
    registry_.prune([this](const std::string &tok) { return svc_.hasToken(tok); });  // trust ends with the token
    for (auto &c : clients_) {
      if (c->dead || c->closing) continue;
      const bool stale = (((c->ws && c->authed) || c->polling) && !svc_.hasToken(c->token))
                         || (c->v2 && !registry_.byToken(c->token));
      if (stale) gone.emplace_back(c.get(), c->v2 ? endedReason(c->token, "not-paired") : std::string());
    }
    // busv2-review S5: every token in ended_ is already gone from svc_, so each of its sockets is in `gone` now
    ended_.clear();
  }
  for (auto &[c, why] : gone) {
    if (c->v2) v2Bye(*c, why);  // the one close path for v2: Remove, eviction, Forget all, a pruned device
    else if (c->ws) wsClose(*c, kCloseNotPaired, "not-paired");
    else {
      c->polling = false;
      respond(*c, 401, "application/json", "{\"error\":\"not-paired\"}");
    }
  }
}

void Server::pushViews() {
  std::string view;
  std::uint64_t seq;
  {
    std::lock_guard<std::mutex> g(mu_);
    seq = svc_.seq();
    if (seq == lastSeq_) return;
    view = svc_.viewJson();
  }
  lastSeq_ = seq;
  for (auto &c : clients_) {
    if (c->dead || c->closing) continue;
    if (c->ws && c->authed && !c->v2 && c->sentSeq != seq) {
      c->sentSeq = seq;
      wsSend(*c, view);
    } else if (c->polling && c->pollSince != seq) {
      c->polling = false;
      respond(*c, 200, "application/json", view);
    }
  }
}

/** PHONECARD: a v2 page gets the cards as a message of their own (the basic page's are in its view), when they change. */
void Server::pushPlugins() {
  if (!v2On_.load()) return;
  std::uint64_t seq;
  std::string shown;
  {
    std::lock_guard<std::mutex> g(mu_);
    seq = svc_.plugins().seq();
    shown = svc_.plugins().shown();
  }
  for (auto &c : clients_) {
    if (!c->v2 || !c->live || c->dead || c->closing || c->cardSeq == seq) continue;
    c->cardSeq = seq;
    if (shown.empty() && !c->cardsHere) continue;
    c->cardsHere = !shown.empty();
    wsSend(*c, "{\"t\":\"plugins\"," + (shown.empty() ? std::string("\"ack\":0,\"list\":[]") : shown) + "}");
  }
}

// ---- bus v2 (D49; REMOTE-FULL §4.7). Off unless setV2Enabled(true): until then no message reaches any of this.

bool Server::setV2Enabled(bool on) {
  if (running_.load()) return false;
  v2On_ = on;
  std::lock_guard<std::mutex> g(mu_);
  svc_.setScreenLocked(on && screenLocked_);  // remote-mac-skeptic B1: v1 sees the screen lock only with v2 on
  return true;
}

bool Server::setV2Hook(V2Hook hook) {
  if (running_.load()) return false;
  v2Hook_ = std::move(hook);
  return true;
}

void Server::setV2Limits(const v2::V2Limits &lim) {
  if (running_.load()) return;
  std::lock_guard<std::mutex> g(mu_);
  v2lim_ = lim;
  registry_ = v2::Registry(lim, now_, random_);
  feed_ = v2::Feed(lim);
}

void Server::setScreenLocked(bool on) {
  {
    std::lock_guard<std::mutex> g(mu_);
    screenLocked_ = on;
    svc_.setScreenLocked(on && v2On_.load());  // remote-mac-skeptic B1: the v1 paths too, only while v2 is on (D34)
  }
  wake();  // pushViews(): the basic page's view says locked at once
}

std::size_t Server::v2MaxFor(v2::Tier t) const {
  // D52: the charts level sends whole charts (≤ ~200 KB), as full access does
  return t != v2::Tier::Control ? v2lim_.trustedMessageMax : v2lim_.controlMessageMax;
}


/** `from` for the page: built here from the registry, never from anything the device sent (R2). */
std::string Server::v2From(const v2::Device &d, std::uint64_t session) const {
  // round 5 B5-2: `session` (the socket's hello generation, 0 = none) keys remote-host's dedupe with the id, so a
  // reloaded page's ids can never be answered from the last page's acks
  return "{\"device\":" + quote(d.id) + ",\"tier\":\"" + v2::tierName(d.tier) + "\",\"name\":" + quote(d.name)
         + ",\"session\":" + std::to_string(session) + "}";
}

bool Server::publishV2(std::string_view json) {
  if (!v2On_.load() || !running_.load()) return false;
  const v2::Feed::Published p = feed_.classify(json);  // reads only the limits, which never change while running
  if (p.type == v2::Feed::Type::Bad) {
    // round 2 N2-6: a snap / patch whose head is not `{"t":…,"seq":n,` is refused; tell the page once (its console)
    const std::string_view head = json.substr(0, 64);
    const bool feedType = head.find("\"snap\"") != std::string_view::npos
                          || head.find("\"patch\"") != std::string_view::npos;
    if (feedType && !headWarned_.exchange(true)) {
      std::lock_guard<std::mutex> g(mu_);
      v2Pending_.push_back({"", "{\"device\":null}", "{\"t\":\"refused\",\"what\":\"publish\"}", false});
    }
    return false;
  }
  OutItem it;
  it.json = std::string(json);
  it.seq = p.seq;
  {
    std::lock_guard<std::mutex> g(mu_);
    switch (p.type) {
      case v2::Feed::Type::Snap: {
        // busv2-review N1: a snapshot the feed declines is no base, so it goes to no device either; one it takes goes
        // to waiting devices with the ring's later patches and the ctl, as v2Base builds it
        if (!feed_.setSnapshot(p.seq, it.json)) return false;
        it.kind = OutItem::Snap;
        if (const auto a = feed_.after(p.seq)) {
          for (const std::string *q : *a) it.more.push_back(*q);
        }
        if (!feed_.ctl().empty()) it.more.push_back(feed_.ctl());
        break;
      }
      case v2::Feed::Type::Patch:
        feed_.addPatch(p.seq, it.json);
        it.kind = OutItem::Patch;
        break;
      case v2::Feed::Type::Ctl:
        feed_.setCtl(it.json);
        it.kind = OutItem::Broadcast;
        break;
      case v2::Feed::Type::Meter:
        it.kind = OutItem::Meter;
        // one meter message queued at most (the newest): a slow turn never piles them up
        outbox_.erase(std::remove_if(outbox_.begin(), outbox_.end(),
                                     [](const OutItem &o) { return o.kind == OutItem::Meter; }),
                      outbox_.end());
        break;
      default:
        it.kind = OutItem::Broadcast;
        break;
    }
    outbox_.push_back(std::move(it));
  }
  wake();
  return true;
}

bool Server::replyV2(const std::string &device, std::string_view json) {
  if (!v2On_.load() || !running_.load() || json.size() > v2lim_.publishMax) return false;
  // depth 512, as the feed's ctl / ev (S4): a bankSong preview or a helper's ret carries library data
  ParseResult p = jsonParse(decodeUtf8(json), 512);
  if (!p.ok || p.tooDeep || p.value.type != JVal::Obj) return false;
  {
    std::lock_guard<std::mutex> g(mu_);
    v2::Device *d = registry_.byId(device);
    if (!d) return false;
    // busv2-review B2.5: an ack ends that message's turn in flight
    const JVal *t = p.value.get("t");
    const JVal *id = p.value.get("id");
    if (t && t->type == JVal::Str && t->str == "ack" && id && id->type == JVal::Str) registry_.answered(*d, id->str);
    outbox_.push_back({OutItem::Reply, device, std::string(json), 0, v2::Tier::Control, {}});
  }
  wake();
  return true;
}

bool Server::allowDevice(const std::string &device, int check) { return allowDeviceAs(device, check, std::nullopt); }

bool Server::allowDeviceAs(const std::string &device, int check, std::optional<v2::Tier> grant) {
  bool ok;
  {
    std::lock_guard<std::mutex> g(mu_);
    ok = registry_.decide(device, check, grant, nullptr) == v2::Decision::Allowed;
    if (ok) {
      const v2::Tier t = registry_.byId(device)->tier;
      outbox_.push_back({OutItem::Tier, device, tierMsg(t), 0, t, {}});
    }
  }
  if (ok) {
    wake();
    notifyInfo();
  }
  return ok;
}

bool Server::setDeviceCharts(const std::string &device) {
  bool ok;
  {
    std::lock_guard<std::mutex> g(mu_);
    ok = registry_.setCharts(device);
    if (ok) {
      outbox_.push_back({OutItem::Tier, device, tierMsg(v2::Tier::Charts), 0, v2::Tier::Charts, {}});
      dropApprovedBy(device);  // D52: a lowered approver's admissions end with its full access
    }
  }
  if (ok) {
    wake();
    notifyInfo();
  }
  return ok;
}

void Server::setPhonesCanApprove(bool on) {
  if (phonesApprove_.exchange(on) == on) return;
  if (!on) {
    // REVIEW-7 S7-2: off ends what phones allowed (the switch is one of the answers to a stolen phone): they are told
    // why, and Settings gets the list (lastRevocation)
    std::lock_guard<std::mutex> g(mu_);
    const std::vector<std::string> ids = registry_.dropPhoneApproved();
    for (const std::string &id : ids) {
      outbox_.push_back({OutItem::Tier, id, tierMsg(v2::Tier::Control, "approvals-off"), 0, v2::Tier::Control, {}});
    }
    noteRevocation("approvals-off", ids);
  }
  wake();  // v2PushRequests: approving sockets get the list, or an empty one
  notifyInfo();
}

void Server::noteRevocation(const std::string &reason, const std::vector<std::string> &ids, const std::string &by,
                            const std::string &byName) {
  if (ids.empty()) return;
  // D52 page 2: by / byName name the approver whose drop cascaded, so the Mac's toast names the phone exactly
  std::string j = "{\"n\":" + std::to_string(++revocationSeq_) + ",\"reason\":" + quote(reason)
                  + ",\"by\":" + (by.empty() ? std::string("null") : quote(by))
                  + ",\"byName\":" + (by.empty() ? std::string("null") : quote(byName)) + ",\"devices\":[";
  for (std::size_t i = 0; i < ids.size(); ++i) {
    const v2::Device *d = registry_.byId(ids[i]);
    j += std::string(i ? "," : "") + "{\"id\":" + quote(ids[i]) + ",\"name\":" + (d ? quote(d->name) : "null") + "}";
  }
  lastRevocation_ = j + "]}";
}

void Server::dropApprovedBy(const std::string &approver, const std::string &approverName) {
  std::string name = approverName;
  if (name.empty()) {
    if (const v2::Device *a = registry_.byId(approver)) name = a->name;
  }
  const std::vector<std::string> ids = registry_.dropApprovedBy(approver);
  for (const std::string &id : ids) {
    outbox_.push_back({OutItem::Tier, id, tierMsg(v2::Tier::Control, "approver-ended"), 0, v2::Tier::Control, {}});
  }
  noteRevocation("approver-ended", ids, approver, name);
}

void Server::v2TierNotices() {
  for (const auto &[id, tier] : registry_.takeTierChanges()) {
    v2Pending_.push_back({"", "{\"device\":null}",
                          "{\"t\":\"tier\",\"device\":" + quote(id) + ",\"tier\":"
                              + (tier.empty() ? std::string("null") : quote(tier)) + "}",
                          false});
  }
}

std::optional<v2::Tier> Server::deviceTier(const std::string &device) {
  std::lock_guard<std::mutex> g(mu_);
  const v2::Device *d = registry_.byId(device);
  if (!d) return std::nullopt;
  return d->tier;
}

bool Server::denyDevice(const std::string &device) {
  bool ok;
  {
    std::lock_guard<std::mutex> g(mu_);
    ok = registry_.deny(device);
    if (ok) outbox_.push_back({OutItem::TrustEnded, device, "{\"t\":\"trust\",\"pending\":false}", 0, {}, {}});
  }
  if (ok) {
    wake();
    notifyInfo();
  }
  return ok;
}

bool Server::setDeviceControl(const std::string &device) {
  bool ok;
  {
    std::lock_guard<std::mutex> g(mu_);
    ok = registry_.setControl(device);
    // S6: queued messages are not dropped here: they go out stamped control at hand-out, so the page answers them
    // 'not-trusted'; remote-host's tierOf covers those already handed out
    if (ok) {
      outbox_.push_back({OutItem::Tier, device, tierMsg(v2::Tier::Control), 0, v2::Tier::Control, {}});
      dropApprovedBy(device);  // D52: what it allowed from its phone ends too
    }
  }
  if (ok) {
    wake();
    notifyInfo();
  }
  return ok;
}

bool Server::removeDevice(const std::string &device) {
  bool ok;
  {
    std::lock_guard<std::mutex> g(mu_);
    const v2::Device *gone = registry_.byId(device);
    const std::string goneName = gone ? gone->name : std::string();  // (for lastRevocation's byName)
    const std::string tok = registry_.remove(device);
    ok = !tok.empty();
    if (ok) {
      svc_.removeToken(tok);
      noteEnded(tok, "removed");  // busv2-review S5: the token sweep sends bye "removed", then closes 4001
      purgePending(device);     // S6: nothing it sent runs after this
      svc_.noteRemove();        // Ryan 2026-11-29: two Removes in a row close the window until New code
      dropApprovedBy(device, goneName);  // D52: a removed (stolen?) phone's admissions drop to control
    }
  }
  if (ok) {
    wake();
    notifyInfo();
  }
  return ok;
}

bool Server::removePairing(const std::string &pairingId) {
  bool ok;
  {
    std::lock_guard<std::mutex> g(mu_);
    const std::string tok = svc_.removeTokenById(pairingId);
    ok = !tok.empty();
    if (ok) {
      if (const v2::Device *d = registry_.byToken(tok)) {  // it said hello meanwhile: the device goes too
        const std::string id = d->id;
        const std::string name = d->name;
        registry_.remove(id);
        purgePending(id);
        dropApprovedBy(id, name);  // D52
      }
      noteEnded(tok, "removed");  // S5: the sweep tells a v2 socket why; a v1 socket gets 4001 as before
      svc_.noteRemove();          // Ryan 2026-11-29: counts with removeDevice (kRemovesToClose in a row)
    }
  }
  if (ok) {
    wake();
    notifyInfo();
  }
  return ok;
}

/** Drop queued page messages of `device` ("" = of every device). Under mu_. */
void Server::purgePending(const std::string &device) {
  v2Pending_.erase(std::remove_if(v2Pending_.begin(), v2Pending_.end(),
                                  [&](const PageMsg &m) {
                                    return !m.device.empty() && (device.empty() || m.device == device);
                                  }),
                   v2Pending_.end());
}

/** Why `token`'s pairing ended (busv2-review S5), else `fallback`. Under mu_. */
std::string Server::endedReason(const std::string &token, const char *fallback) const {
  const auto it = ended_.find(token);
  if (it != ended_.end()) return it->second;
  if (!token.empty()) {  // round 5 S5-1: a token that ended while its phone slept
    const std::string h = sha1Hex(token);
    for (const auto *log : {&endedFinalLog_, &endedLog_}) {  // round 6 N6-1
      for (const auto &e : *log) {
        if (e.first == h) return e.second;
      }
    }
  }
  return std::string(fallback);
}

/** busv2-review S5 + round 5 S5-1: record why `token` ended, for the sweep (ended_) and for later (endedLog_). mu_. */
void Server::noteEnded(const std::string &token, const std::string &reason) {
  ended_[token] = reason;
  const std::string h = sha1Hex(token);
  // round 6 N6-1: removed / forgotten apart from evicted, so evictions can't flush them
  const bool final = reason != "evicted";
  auto &log = final ? endedFinalLog_ : endedLog_;
  log.erase(std::remove_if(log.begin(), log.end(), [&](const auto &e) { return e.first == h; }), log.end());
  log.emplace_back(h, reason);
  if (log.size() > (final ? kEndedFinalMax : kEndedMax)) log.erase(log.begin());
}

/** busv2-review S5: the end of a v2 device's pairing: bye with the reason, then close 4001 with it. */
void Server::v2Bye(Client &c, const std::string &reason) {
  if (c.closing) return;
  wsSend(c, "{\"t\":\"bye\",\"reason\":" + quote(reason) + "}");
  wsClose(c, kCloseNotPaired, reason);
}

void Server::v2Ack(Client &c, const std::string &id, const std::string &error) {
  if (id.empty()) return;  // nothing to answer (parseMessage keeps only valid ids)
  wsSend(c, "{\"t\":\"ack\",\"id\":" + quote(id) + ",\"ok\":false,\"error\":" + quote(error) + "}");
}

void Server::v2SendMeter(Client &c, const std::string &json) {
  if (c.out.size() > kMeterQueue) c.pendingM = json;  // dropped behind other traffic, the newest kept (R7)
  else wsSend(c, json);
}

void Server::v2Dispatch(std::vector<OutItem> &batch) {
  std::vector<std::string> retiered;  // NITS N-9: devices whose tier changed in this batch
  for (OutItem &it : batch) {
    if (it.kind == OutItem::Tier && std::find(retiered.begin(), retiered.end(), it.device) == retiered.end()) {
      retiered.push_back(it.device);
    }
    std::optional<std::string> stripped;  // N8: a meter message without its spectrum, made once for control sockets
    if (it.kind == OutItem::Snap) needOutstanding_ = false;  // B2.2: the page answered
    for (auto &cp : clients_) {
      Client &c = *cp;
      if (!c.v2 || c.dead || c.closing) continue;
      switch (it.kind) {
        case OutItem::Snap: {
          if (!c.waiting) break;
          std::size_t total = it.json.size();
          for (const std::string &m : it.more) total += m.size();
          // K2CI review S1: with `more` (the ring after it, ctl) a base's cap reaches 6 029 312 B; see Patch below
          c.outCap = total + kMaxOut;  // a snapshot may be up to ~4 MB: the cap rises until it drained
          c.waiting = false;
          c.live = true;
          // K2CI F2: every frame of the base is queued before one flush. Frame by frame, the snapshot's own flush
          // saw the queue <= kMaxOut and ended the raise, and a big patch after it dropped the socket at once
          wsEncodeFrame(c.out, WsOp::Text, it.json);
          for (const std::string &m : it.more) wsEncodeFrame(c.out, WsOp::Text, m);  // N1: the patches after it, ctl
          flush(c);
          break;
        }
        case OutItem::Patch:
        case OutItem::Broadcast:
          if (!c.live) break;
          // nits-skeptic K-2: a patch may be up to publishMax (512 KB; R2-N3's pieces come in a row, up to 511 KB
          // each). Under kMaxOut alone, a socket whose kernel buffer couldn't take the rest at once was dropped: a
          // CJK chart save's two pieces dropped every phone on a 4 KB send buffer (0 of 2 arrived). As for a base,
          // the cap rises by the message and falls once the queue drains (flush).
          // K2CI F3: the rise was only for a socket with <= kMaxOut queued, so the second of two pieces in one turn
          // (the first still queued) got none and dropped the socket (2 x 393 KB: 786 > 649 KB), as did a reader
          // draining under ~600 KB/s. Now it rises while the queue with this patch stays within kMaxOut + two
          // pieces (1.25 MB); past that a socket that stops reading goes. So patches alone raise the cap to at most
          // kMaxOut + kMaxOut + 2 x publishMax = 1 572 864 B (was 1 048 576 B before K2CI). K2CI review S1: that is
          // not the per-socket bound. A base sets the cap to its size + kMaxOut (snapshot <= 4 MiB + ring <= 1 MiB +
          // ctl <= 512 KB + kMaxOut = 6 029 312 B, pre-existing) and it holds while patches fill it. Each socket
          // queues its own copy (c.out), so 28 live v2 sockets is 42 MiB (patch) / 161 MiB (base) worst case, and a
          // raised cap has no time limit while the client reads slowly (N3). K-2's cap is pending Ryan's decision
          // (his default "keep 1 MB"; this patch path is 1.5 MB)
          if (it.kind == OutItem::Patch && c.out.size() + it.json.size() > kMaxOut
              && c.out.size() + it.json.size() <= kMaxOut + 2 * v2lim_.publishMax) {
            c.outCap = std::max(c.outCap, c.out.size() + it.json.size() + kMaxOut);
          }
          wsSend(c, it.json);
          break;
        case OutItem::Meter:
          if (!c.live || !c.sub.any()) break;
          if (c.trusted) {
            v2SendMeter(c, it.json);
          } else {  // N8: a control device gets the levels, never the spectrum a trusted one asked for
            if (!stripped) stripped = v2::withoutSpectrum(it.json);
            if (!stripped->empty()) v2SendMeter(c, *stripped);
          }
          break;
        case OutItem::Reply:
        case OutItem::TrustEnded:
          if (c.device == it.device) wsSend(c, it.json);
          break;
        case OutItem::Tier:
          if (c.device != it.device) break;
          c.parser.setMaxMessage(v2MaxFor(it.tier));
          c.trusted = it.tier == v2::Tier::Trusted;  // N8: the union (v2UpdateSubs, every turn) follows
          wsSend(c, it.json);
          break;
      }
    }
  }
  retrimAfterTier(retiered);
}

bool Server::v2Base(Client &c, std::optional<std::uint64_t> have, bool deferIfLimited) {
  if (c.waiting) return true;  // already asked the page for this one: a snapshot is on its way
  std::vector<OutItem> batch;
  std::vector<std::string> out;
  bool caught = false, limited = false;
  {
    // the outbox is taken under the same lock as the base: what it holds is already in the feed, so it goes to the
    // devices that are live now and not to this one, which gets it in its base; later items reach it as live
    std::lock_guard<std::mutex> g(mu_);
    v2::Device *d = registry_.byToken(c.token);
    if (!d) return true;  // removed meanwhile: the token sweep closes the socket
    const v2::V2Limits &L = v2lim_;
    std::optional<std::vector<const std::string *>> a;
    if (have) a = feed_.after(*have);
    std::size_t total = feed_.ctl().size();  // round 2 S2-3: the ctl goes with a catch-up too, so it counts
    if (a) {
      for (const std::string *p : *a) total += p->size();
    }
    // busv2-review B2.1, fix 8 / views review S8: a base the page must build (no cached snapshot it can be made
    // from) costs the device's snap token (1 per 5 s), so hellos repeated on one socket or over new ones can't make
    // the page build more; one served from the cache, or a catch-up past kCatchUpFree, costs the cheaper cached
    // bucket (1 per 2 s, burst 3): bounded memory copies, and a reload within 5 s mounts at once
    const bool cacheUsable = !a && feed_.snapshot() && feed_.after(feed_.snapshotSeq());
    bool paid = true;
    if (!a && !cacheUsable) paid = registry_.take(d->snap, L.snapPerSec, L.snapBurst);
    else if (!a || total > kCatchUpFree) paid = registry_.take(d->cached, L.cachedPerSec, L.cachedBurst);
    if (!paid) {
      limited = true;
    } else {
      batch.swap(outbox_);
      if (a) {
        for (const std::string *p : *a) out.push_back(*p);
        caught = true;
      } else if (const std::string *s = feed_.snapshot()) {
        out.push_back(*s);
        const auto later = feed_.after(feed_.snapshotSeq());
        if (later) {
          for (const std::string *p : *later) out.push_back(*p);
          caught = true;
        }
      }
      if (caught && !feed_.ctl().empty()) out.push_back(feed_.ctl());
    }
  }
  if (limited) {
    if (deferIfLimited) {  // a hello: no patches until its base (it asked for a fresh one), which comes when it can
      c.deferBase = true;
      c.deferHave = have;
      c.live = false;
    }
    return false;  // get snapshot: refused, and the device keeps what it had
  }
  c.deferBase = false;
  c.live = false;
  v2Dispatch(batch);
  if (c.dead || c.closing) return true;
  if (!caught) {
    c.waiting = true;  // the page is asked in loopOnce (once; again after kNeedRetryMs: B2.2)
    return true;
  }
  std::size_t total = 0;
  for (const std::string &s : out) total += s.size();
  if (total > kMaxOut / 2) c.outCap = total + kMaxOut;
  for (const std::string &s : out) wsEncodeFrame(c.out, WsOp::Text, s);  // K2CI F2: one flush for the whole base
  flush(c);
  c.waiting = false;
  c.live = true;
  return true;
}

void Server::v2Hello(Client &c, const v2::Message &m) {
  std::string err, welcome;
  {
    std::lock_guard<std::mutex> g(mu_);
    // busv2-review S8: the token must still be paired (a Remove / Forget since this socket authed); S1: and a hello
    // counts as a use of it
    if (!svc_.tokenValid(c.token)) {
      err = endedReason(c.token, "not-paired");
    } else {
      const std::string name = v2::cleanName(m.name, c.ua, v2lim_.nameMax, v2lim_.nameMarksMax);
      // R3, busv2-review S7: bound to the full address it paired from
      v2::Device *d = registry_.hello(c.token, c.ip, svc_.tokenKey(c.token), name, &err);
      if (d) {
        c.v2 = true;
        c.device = d->id;
        c.trusted = d->tier == v2::Tier::Trusted;
        if (!c.session) c.session = ++sessionSeq_;  // round 5 B5-2: one per socket (a repeated hello keeps it)
        c.parser.setMaxMessage(v2MaxFor(d->tier));
        const bool waiting = d->pending(nowMs());
        welcome = "{\"t\":\"welcome\",\"v\":2,\"device\":" + quote(d->id) + ",\"tier\":\"" + v2::tierName(d->tier)
                  + "\",\"name\":" + quote(d->name)
                  + ",\"seq\":" + (feed_.hasLatest() ? std::to_string(feed_.latest()) : std::string("null"))
                  + ",\"check\":" + (waiting ? std::to_string(d->check) : std::string("null"))
                  // views review S5 (additive): the static build id the page's files come from; a page whose own
                  // build differs reloads. Absent when no static root is set (validBuild: no quoting needed)
                  + (staticOn_ ? ",\"build\":" + quote(build_) : std::string()) + "}";
      }
    }
  }
  if (welcome.empty()) {  // R3 / O4: another address than the pairing's (pair again), or no longer paired
    wsSend(c, "{\"t\":\"bye\",\"reason\":" + quote(err) + "}");
    return wsClose(c, kCloseNotPaired, err);
  }
  wsSend(c, welcome);
  v2Base(c, m.have, true);
}

namespace {
std::string trustJson(const v2::Device &d, std::int64_t now, const char *error, std::int64_t waitMs) {
  std::string j = "{\"t\":\"trust\",\"pending\":";
  if (d.pending(now)) {
    j += "true,\"check\":" + std::to_string(d.check)
         + ",\"sec\":" + std::to_string((d.pendingUntil - now + 999) / 1000) + ",\"scope\":\"" + v2::scopeName(d.want)
         + "\"";
  } else {
    j += "false";
  }
  if (error) j += std::string(",\"error\":\"") + error + "\"";
  if (waitMs > 0) j += ",\"waitSec\":" + std::to_string((waitMs + 999) / 1000);
  return j + "}";
}
}  // namespace

void Server::v2Message(Client &c, const std::string &payload) {
  const v2::Message m = v2::parseMessage(payload);
  enum { Go, Unpaired, Flood } verdict = Go;
  std::string ackErr, byeWhy;
  std::vector<std::string> sends;
  bool base = false, getSnap = false, subs = false;
  {
    std::lock_guard<std::mutex> g(mu_);
    // S1: tokenValid, not hasToken: v2 traffic keeps the token recently used (pair eviction is LRU)
    v2::Device *d = svc_.tokenValid(c.token) ? registry_.byToken(c.token) : nullptr;
    if (d) registry_.seen(*d);  // round 5 N5-4: any message (the page pings every 10 s) keeps trust alive
    const v2::V2Limits &L = v2lim_;
    const std::int64_t now = nowMs();
    // busv2-review B2.6: per address, as v1 (one IP ≤ 30 requests/s): a control device's messages count against v1's
    // own per-IP bucket; a trusted device's against a per-address ceiling ≥ its own budget, shared by its sockets
    auto ipAllowed = [&] {
      if (d->tier != v2::Tier::Trusted) return svc_.allowRequest(c.ip);
      auto it = v2IpBuckets_.find(c.ip);
      if (it == v2IpBuckets_.end()) {
        if (v2IpBuckets_.size() >= 256) {
          v2IpBuckets_.erase(std::min_element(v2IpBuckets_.begin(), v2IpBuckets_.end(),
                                              [](const auto &a, const auto &b) { return a.second.at < b.second.at; }));
        }
        it = v2IpBuckets_.emplace(c.ip, v2::Bucket{}).first;
      }
      return registry_.take(it->second, L.trustedIpPerSec, L.trustedIpBurst);
    };
    // N2: no state yet (a reloaded page) counts as locked for control: the Lock is unknown
    const bool locked = svc_.locked() || screenLocked_ || !svc_.hasState();
    // cmd panic, or (round 2 S2-2) act panic: the same PANIC. Round 3 N3-2: the PANIC lane (no per-address budget)
    // only for what the gate passes; with S3-1 that is every PANIC, at every tier
    const bool panic = m.isPanic() && d && !v2::gate(d->tier, m, locked);
    if (!d) {
      verdict = Unpaired;
      byeWhy = endedReason(c.token, "not-paired");
    } else if (!registry_.take(d->any, L.anyPerSec, L.anyBurst)) {
      verdict = Flood;
    } else if (!panic && !ipAllowed()) {
      // round 2 N2-1: over the per-address budget a message is refused, not the socket closed, so the device's own
      // traffic (a page sends `sub` as it reads) can never take its PANIC with it; PANIC skips this ceiling. Past
      // twice the budget it closes (the overflow bucket), as v1 does at once.
      if (registry_.take(c.overIp, svc_.limits().reqRatePerSec, svc_.limits().reqBurst)) ackErr = "rate-limited";
      else verdict = Flood;
    } else if (payload.size() > L.bigMessage && !registry_.take(d->big, L.bigPerSec, L.bigBurst)) {
      ackErr = "rate-limited";
    } else if (auto gerr = v2::gate(d->tier, m, locked)) {
      ackErr = *gerr;
    } else {
      bool forward = false;
      switch (m.kind) {
        case v2::Kind::Ping:
          sends.push_back("{\"t\":\"pong\"}");
          break;
        case v2::Kind::Hello:  // again on the same socket: a fresh base (the name stays; B2.1: the snap bucket pays)
          base = true;
          break;
        case v2::Kind::Trust: {
          if (!registry_.take(d->trust, L.trustPerSec, L.trustBurst)) {  // S3 / B2.4
            sends.push_back(trustJson(*d, now, "rate-limited", 0));
            break;
          }
          // D52: the scope asked for ("charts" | "full"; absent = full, as before)
          const v2::Tier want = *v2::scopeTier(m.scope);
          if (m.want && want < d->tier) {
            // asking for less than it has lowers it at once (lowering never needs Allow); its admissions end
            registry_.lower(*d, want);
            outbox_.push_back({OutItem::Tier, d->id, tierMsg(want), 0, want, {}});
            dropApprovedBy(d->id);
          } else if (m.want) {
            std::int64_t wait = 0;
            const int check = registry_.requestTrust(*d, &wait, want);
            if (check == 0) sends.push_back(tierMsg(d->tier));
            else if (check < 0) sends.push_back(trustJson(*d, now, "wait", wait));  // S3: after Not now / expiry
            else sends.push_back(trustJson(*d, now, nullptr, 0));
          } else {
            registry_.dropTrust(*d);  // "Drop full access" on the device: every socket of it goes back to control
            outbox_.push_back({OutItem::Tier, d->id, tierMsg(v2::Tier::Control), 0, v2::Tier::Control, {}});
            dropApprovedBy(d->id);
          }
          break;
        }
        case v2::Kind::Plugin: {  // PHONECARD: the server's own; the app gets it, never remote-host
          if (!svc_.plugins().take(c.token, m.plugin, now)) {
            ackErr = "rate-limited";
            break;
          }
          std::string ret;
          if (m.plugin.act == PluginMessage::Do::List) {
            ret = "{\"plugins\":" + svc_.plugins().can() + "}";
          } else if (m.plugin.act == PluginMessage::Do::Open) {
            svc_.plugins().open(c.token, m.plugin.plugin, now);
          } else {
            pluginPending_.push_back(svc_.plugins().accept(m.plugin, d->id));
            ret = "{\"n\":" + std::to_string(svc_.plugins().lastN()) + "}";
          }
          if (!m.id.empty()) {
            sends.push_back("{\"t\":\"ack\",\"id\":" + quote(m.id) + ",\"ok\":true"
                            + (ret.empty() ? std::string() : ",\"ret\":" + ret) + "}");
          }
          break;
        }
        case v2::Kind::Allow:  // D52: a full-access phone answers a request / asks for New code
        case v2::Kind::Deny:
        case v2::Kind::NewCode: {
          std::string ret;
          ackErr = phoneDecision(c, *d, m, &ret);
          if (ackErr.empty() && !m.id.empty()) {
            sends.push_back("{\"t\":\"ack\",\"id\":" + quote(m.id) + ",\"ok\":true"
                            + (ret.empty() ? std::string() : ",\"ret\":" + ret) + "}");
          }
          break;
        }
        case v2::Kind::Sub:
          c.sub = v2::Sub{m.slots, m.out, m.rta, {}};
          subs = true;
          break;
        case v2::Kind::Get:
          if (m.what == "snapshot") {
            base = getSnap = true;
          } else if (registry_.take(d->get, L.getPerSec, L.getBurst)) {  // packs / bankSong (trusted: gate)
            forward = true;
          } else {
            ackErr = "rate-limited";
          }
          break;
        case v2::Kind::Cmd: {
          // its own bucket: never rate-limited away by other traffic
          if (panic ? registry_.take(d->panic, L.panicPerSec, L.panicBurst)
                    : registry_.take(d->cmd, L.cmdPerSec, L.cmdBurst)) {
            forward = true;
          } else {
            ackErr = "rate-limited";
            if (panic) d->panicOwed = true;  // N4-2: it still comes last
          }
          // round 4 S4-1: a song change in cmd form takes the heavy bucket, as its act form
          if (forward && !panic && v2::heavyOp(m) && !registry_.take(d->heavy, L.heavyPerSec, L.heavyBurst)) {
            forward = false;
            ackErr = "rate-limited";
          }
          break;
        }
        case v2::Kind::Op:
        case v2::Kind::Act:
          if (panic) {  // S2-2: act panic is PANIC: its own bucket, never the op bucket or the in-flight cap
            if (registry_.take(d->panic, L.panicPerSec, L.panicBurst)) {
              forward = true;
            } else {
              ackErr = "rate-limited";
              d->panicOwed = true;  // round 4 N4-2: a refused PANIC still comes last
            }
          } else if (!registry_.take(d->op, L.opPerSec, L.opBurst)) {
            ackErr = "rate-limited";
          } else if (v2::heavyOp(m) && !registry_.take(d->heavy, L.heavyPerSec, L.heavyBurst)) {
            ackErr = "rate-limited";  // N2-7: library-sized work, 2/s
          } else {
            forward = true;
          }
          break;
        default:
          ackErr = "invalid";
          break;
      }
      if (forward && m.id.empty() && !panic) {
        forward = false;  // nothing could answer it (the page runs only what it can ack); PANIC goes anyway
      } else if (forward && !panic && !registry_.admit(*d, m.id, payload.size())) {
        forward = false;  // B2.5: the page has not answered enough of this device's messages yet
        ackErr = "rate-limited";
      }
      if (forward) {  // S6: `from` at hand-out; N3: as parsed; round 3 N3-3: a PANIC as its canonical message only
        v2Pending_.push_back({d->id, "", panic ? panicJson(m) : m.json, panic, c.session});
      }
    }
  }
  if (verdict == Unpaired) return v2Bye(c, byeWhy);
  if (verdict == Flood) return wsClose(c, 1008, "rate-limited");
  if (!ackErr.empty()) return v2Ack(c, m.id, ackErr);
  for (const std::string &s : sends) wsSend(c, s);
  if (subs) v2UpdateSubs();
  if (base && !v2Base(c, m.kind == v2::Kind::Hello ? m.have : std::nullopt, !getSnap)) {
    v2Ack(c, m.id, "rate-limited");  // get snapshot is refused at once; a hello waits for the bucket instead
  }
}

std::string Server::phoneDecision(Client &c, v2::Device &d, const v2::Message &m, std::string *ret) {
  const v2::V2Limits &L = v2lim_;
  const std::int64_t now = nowMs();
  // D52 (REMOTE-FULL "Charts & notes level and phone approval", the security analysis): the Mac's switch; never a
  // device a phone allowed (no chains: one stolen token admits at most approvalsPerHour devices, none of which can
  // admit more). REVIEW-7 N7-4: no "heard from within 60 s" rule any more (it never fired on a live page)
  if (!phonesApprove_.load()) return "not-allowed";
  if (!d.approvedBy.empty()) return "not-allowed";
  if (m.kind != v2::Kind::NewCode) {
    if (m.device == d.id) return "not-allowed";  // never itself
    const v2::Device *t = registry_.byId(m.device);
    if (!t || !t->pending(now)) return "invalid";
  }
  if (!registry_.take(d.approvals, L.approvalsPerHour / 3600.0, L.approvalsPerHour)) return "rate-limited";
  if (m.kind == v2::Kind::NewCode) {
    if (!svc_.newCodeFromPhone()) return "not-allowed";  // closed by two Removes (the Mac's New code), or paused
    const std::string code = svc_.code();
    // to this phone only: the address it reached the Mac at (Host, checked against DNS rebinding) is one it can share
    *ret = "{\"code\":" + quote(code) + ",\"url\":" + quote("http://" + c.host + "/#p=" + code)
           + ",\"sec\":" + std::to_string((svc_.pairingMs() + 999) / 1000) + "}";
    return "";
  }
  if (m.kind == v2::Kind::Deny) {
    if (!registry_.endRequest(m.device)) return "invalid";  // switch-on A N3: no cooldown from a phone
    outbox_.push_back({OutItem::TrustEnded, m.device, "{\"t\":\"trust\",\"pending\":false}", 0, {}, {}});
    return "";
  }
  const std::optional<v2::Tier> grant = m.scope.empty() ? std::nullopt : v2::scopeTier(m.scope);
  switch (registry_.decide(m.device, m.check, grant, &d)) {
    case v2::Decision::Allowed: {
      v2::Device *t = registry_.byId(m.device);
      outbox_.push_back({OutItem::Tier, t->id, tierMsg(t->tier), 0, t->tier, {}});
      // Settings' toast "Allowed by <device>" (its n moves) and the device row's approvedBy
      lastApproval_ = "{\"n\":" + std::to_string(++approvalSeq_) + ",\"device\":" + quote(t->id)
                      + ",\"name\":" + quote(t->name) + ",\"tier\":\"" + v2::tierName(t->tier) + "\",\"by\":"
                      + quote(d.id) + ",\"byName\":" + quote(d.name) + "}";
      return "";
    }
    case v2::Decision::WrongPick:  // a wrong pick ends the request (no cooldown from a phone: N3)
      registry_.endRequest(m.device);  // switch-on A N3: ended, without the Mac's cooldown
      outbox_.push_back({OutItem::TrustEnded, m.device, "{\"t\":\"trust\",\"pending\":false}", 0, {}, {}});
      return "wrong-pick";
    case v2::Decision::TooSoon:
      return "rate-limited";
    case v2::Decision::OverTier:
      return "not-allowed";
    default:
      return "invalid";
  }
}

void Server::v2PushRequests() {
  std::string key, list;
  bool on;
  {
    std::lock_guard<std::mutex> g(mu_);
    on = phonesApprove_.load();
    if (on) {
      const auto all = registry_.pendingAll();
      list = "[";
      for (std::size_t i = 0; i < all.size(); ++i) {
        const v2::Pending &p = all[i];
        const std::string picks = std::to_string(p.picks[0]) + "," + std::to_string(p.picks[1]) + ","
                                  + std::to_string(p.picks[2]);
        // never the check itself: which of the three it is stays with the requesting device's screen
        list += std::string(i ? "," : "") + "{\"device\":" + quote(p.device) + ",\"name\":" + quote(p.name)
                + ",\"address\":" + quote(p.address) + ",\"scope\":\"" + v2::scopeName(p.want) + "\",\"picks\":["
                + picks + "],\"sec\":" + std::to_string((p.msLeft + 999) / 1000)
                // D52 page 2: the Mac's "Charts & notes only" cap up front (a full grant would be not-allowed)
                + ",\"macLimited\":" + (p.macLimited ? "true" : "false") + "}";
        key += p.device + ":" + picks + ":" + v2::scopeName(p.want) + (p.macLimited ? ":m" : "") + ";";
      }
      list += "]";
    }
    for (auto &cp : clients_) {
      Client &c = *cp;
      if (!c.v2 || c.dead || c.closing) continue;
      const v2::Device *d = registry_.byId(c.device);
      const bool approver = on && d && d->tier == v2::Tier::Trusted && d->approvedBy.empty();
      const std::string want = approver && !key.empty() ? key : std::string();
      if (want == c.reqKey) continue;
      c.reqKey = want;
      wsSend(c, "{\"t\":\"requests\",\"list\":" + (want.empty() ? std::string("[]") : list) + "}");
    }
  }
}

void Server::v2UpdateSubs() {
  v2::Sub u;
  for (auto &c : clients_) {
    if (!c->v2 || c->dead || c->closing) continue;
    u.slots |= c->sub.slots;
    u.out = u.out || c->sub.out;
    // N8 (Ryan, 2026-11-29): the spectrum (RTA) runs for trusted devices only; a control device's rta is ignored
    // (kept, so it counts once Allow makes it trusted), its levels are not
    if (c->sub.rta && c->trusted) {
      u.rta = true;
      if (std::find(u.rtaBy.begin(), u.rtaBy.end(), c->device) == u.rtaBy.end()) u.rtaBy.push_back(c->device);
    }
  }
  std::sort(u.rtaBy.begin(), u.rtaBy.end());
  const bool resend = subsResend_.exchange(false);
  if (u == subsSent_ && !(resend && u.any())) return;
  subsSent_ = u;
  std::lock_guard<std::mutex> g(mu_);
  v2Pending_.push_back({"", "{\"device\":null}", v2::subsJson(u), false});
}

// ---- addresses and QR

std::vector<std::pair<std::string, std::string>> localAddresses() {
  std::vector<std::pair<std::string, std::string>> out;
  ifaddrs *list = nullptr;
  if (getifaddrs(&list) != 0) return out;
  for (ifaddrs *i = list; i; i = i->ifa_next) {
    if (!i->ifa_addr || i->ifa_addr->sa_family != AF_INET) continue;
    if (!(i->ifa_flags & IFF_UP) || (i->ifa_flags & IFF_LOOPBACK)) continue;
    const auto *a = reinterpret_cast<const sockaddr_in *>(i->ifa_addr);
    const std::uint32_t h = ntohl(a->sin_addr.s_addr);
    if (!isLocalIPv4(h) || (h >> 24) == 127) continue;
    char buf[INET_ADDRSTRLEN] = {0};
    inet_ntop(AF_INET, &a->sin_addr, buf, sizeof buf);
    out.emplace_back(i->ifa_name ? i->ifa_name : "", buf);
  }
  freeifaddrs(list);
  auto rank = [](const std::pair<std::string, std::string> &p) {
    if (p.second.rfind("169.254.", 0) == 0) return 9;  // link-local: no DHCP; a phone rarely reaches it
    if (p.first == "en0") return 0;
    if (p.first == "en1") return 1;
    if (p.first.rfind("en", 0) == 0 || p.first.rfind("eth", 0) == 0 || p.first.rfind("wl", 0) == 0) return 2;
    if (p.first.rfind("bridge", 0) == 0) return 3;  // Internet Sharing: a phone on the Mac's own hotspot
    return 5;                                        // utun (VPN), docker…: last
  };
  std::stable_sort(out.begin(), out.end(), [&](const auto &a, const auto &b) { return rank(a) < rank(b); });
  return out;
}

std::string qrJson(const std::string &text) {
  const qrcodegen::QrCode qr = qrcodegen::QrCode::encodeText(text.c_str(), qrcodegen::QrCode::Ecc::MEDIUM);
  const int n = qr.getSize();
  std::string modules;
  modules.reserve(static_cast<std::size_t>(n * n));
  for (int y = 0; y < n; ++y) {
    for (int x = 0; x < n; ++x) modules += qr.getModule(x, y) ? '1' : '0';
  }
  return "{\"size\":" + std::to_string(n) + ",\"modules\":\"" + modules + "\"}";
}

}  // namespace rig::hostkit::remote
