// Bus v2 on the real remote server over loopback sockets (D49; REMOTE-FULL §4.7, §4.9, §4.10): off by default, hello /
// welcome, the base (snapshot cache, catch-up from `have`), patches, tier and Lock gates, the trust machine end to end
// (Allow only from the Mac), size and rate limits, Remove / Forget / stop, address binding, meters and subscriptions.
#include <arpa/inet.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <sys/stat.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <mach/mach.h>  // K2CI skeptic PoC: the process footprint
#endif

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstdlib>
#include <fstream>
#include <chrono>
#include <memory>
#include <mutex>
#include <new>
#include <string>
#include <thread>
#include <vector>

#include "doctest.h"
#include "net_sys.h"
#include "remote_server.h"

using namespace rig::hostkit::remote;

namespace {

std::int64_t msNow() {
  return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch())
      .count();
}

int gDialRcvBuf = 0;  // K2CI skeptic PoC: SO_RCVBUF before connect (no receive autotuning), 0 = the system's

int dial(std::uint16_t port, const char *from = nullptr) {
  const int fd = socket(AF_INET, SOCK_STREAM, 0);
  if (gDialRcvBuf) setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &gDialRcvBuf, sizeof gDialRcvBuf);
  if (from) {
    sockaddr_in s{};
    s.sin_family = AF_INET;
    inet_pton(AF_INET, from, &s.sin_addr);
    if (bind(fd, reinterpret_cast<sockaddr *>(&s), sizeof s) != 0) {
      close(fd);
      return -1;
    }
  }
  sockaddr_in a{};
  a.sin_family = AF_INET;
  a.sin_port = htons(port);
  a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  if (connect(fd, reinterpret_cast<sockaddr *>(&a), sizeof a) != 0) {
    close(fd);
    return -1;
  }
  return fd;
}

void sendAll(int fd, const std::string &s) {
  std::size_t off = 0;
  while (off < s.size()) {
    const ssize_t n = send(fd, s.data() + off, s.size() - off, MSG_NOSIGNAL);
    if (n <= 0) return;
    off += static_cast<std::size_t>(n);
  }
}

std::string httpOnce(std::uint16_t port, const std::string &raw, const char *from = nullptr) {
  const int fd = dial(port, from);
  REQUIRE(fd >= 0);
  sendAll(fd, raw);
  std::string out;
  const std::int64_t end = msNow() + 3000;
  char buf[4096];
  while (msNow() < end) {
    pollfd p{fd, POLLIN, 0};
    if (poll(&p, 1, 50) <= 0) continue;
    const ssize_t n = recv(fd, buf, sizeof buf, 0);
    if (n <= 0) break;
    out.append(buf, static_cast<std::size_t>(n));
  }
  close(fd);
  return out;
}

std::string pairToken(std::uint16_t port, const std::string &code, const char *from = nullptr) {
  const std::string body = "{\"code\":\"" + code + "\"}";
  const std::string r = httpOnce(port,
                                 "POST /api/pair HTTP/1.1\r\nHost: 127.0.0.1:8450\r\nContent-Type: application/json\r\n"
                                 "Content-Length: " + std::to_string(body.size()) + "\r\n\r\n" + body, from);
  const auto i = r.find("{\"token\":\"");
  REQUIRE(i != std::string::npos);
  return r.substr(i + 10, 32);
}

/** A masked client frame (any length). */
std::string frame(const std::string &payload, std::uint8_t first = 0x81) {
  std::string f;
  f += static_cast<char>(first);
  const std::size_t n = payload.size();
  if (n < 126) {
    f += static_cast<char>(0x80 | n);
  } else if (n <= 0xFFFF) {
    f += static_cast<char>(0x80 | 126);
    f += static_cast<char>(n >> 8);
    f += static_cast<char>(n & 0xFF);
  } else {
    f += static_cast<char>(0x80 | 127);
    for (int b = 7; b >= 0; --b) f += static_cast<char>((static_cast<std::uint64_t>(n) >> (8 * b)) & 0xFF);
  }
  const char m[4] = {0x12, 0x34, 0x56, 0x78};
  f.append(m, 4);
  for (std::size_t i = 0; i < n; ++i) f += static_cast<char>(payload[i] ^ m[i & 3]);
  return f;
}

/** A WebSocket client: upgrade, auth, then text messages in and out. */
struct Ws {
  int fd = -1;
  std::string buf;
  std::vector<std::string> texts;
  std::vector<int> closes;
  std::vector<std::string> closeWhy;  // the close frames' reason text
  bool eof = false;
  bool handshake = true;  // the 101 head is not frames
  std::size_t got = 0;    // bytes received (K2CI-FIX: waitForProgress)
  std::int64_t maxGapMs = 0;  // K2CI-FIX: the longest wait for a byte in the last waitForProgress

  Ws(std::uint16_t port, const std::string &token, const char *from = nullptr, const std::string &ua = "") {
    fd = dial(port, from);
    REQUIRE(fd >= 0);
    std::string up = "GET /ws HTTP/1.1\r\nHost: 127.0.0.1:8450\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                     "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n";
    if (!ua.empty()) up += "User-Agent: " + ua + "\r\n";
    sendAll(fd, up + "\r\n");
    for (int k = 0; k < 100 && buf.find("\r\n\r\n") == std::string::npos; ++k) pump(10);
    const auto i = buf.find("\r\n\r\n");
    REQUIRE(i != std::string::npos);
    INFO(buf);
    REQUIRE(buf.rfind("HTTP/1.1 101", 0) == 0);
    buf.erase(0, i + 4);
    handshake = false;
    parse();
    send("{\"auth\":\"" + token + "\"}");
  }
  ~Ws() {
    if (fd >= 0) close(fd);
  }
  void send(const std::string &text) { sendAll(fd, frame(text)); }
  void parse() {
    if (handshake) return;
    for (;;) {
      if (buf.size() < 2) return;
      const auto op = static_cast<std::uint8_t>(buf[0]) & 0x0F;
      std::uint64_t len = static_cast<std::uint8_t>(buf[1]) & 0x7F;
      std::size_t hdr = 2;
      if (len == 126) {
        if (buf.size() < 4) return;
        len = (static_cast<std::uint64_t>(static_cast<std::uint8_t>(buf[2])) << 8) | static_cast<std::uint8_t>(buf[3]);
        hdr = 4;
      } else if (len == 127) {
        if (buf.size() < 10) return;
        len = 0;
        for (int b = 0; b < 8; ++b) len = (len << 8) | static_cast<std::uint8_t>(buf[2 + b]);
        hdr = 10;
      }
      if (buf.size() < hdr + len) return;
      const std::string payload = buf.substr(hdr, len);
      if (op == 0x1) texts.push_back(payload);
      if (op == 0x8 && payload.size() >= 2) {
        closes.push_back((static_cast<std::uint8_t>(payload[0]) << 8) | static_cast<std::uint8_t>(payload[1]));
        closeWhy.push_back(payload.substr(2));
      }
      buf.erase(0, hdr + len);
    }
  }
  void pump(int ms) {
    const std::int64_t end = msNow() + ms;
    char b[65536];
    while (msNow() < end && !eof) {
      pollfd p{fd, POLLIN, 0};
      if (poll(&p, 1, 10) <= 0) continue;
      const ssize_t n = recv(fd, b, sizeof b, 0);
      if (n <= 0) {
        eof = true;
        break;
      }
      buf.append(b, static_cast<std::size_t>(n));
      got += static_cast<std::size_t>(n);
    }
    parse();
  }
  /** The first text after `from` that contains `needle` (waits up to `ms`), or "". */
  std::string waitFor(const std::string &needle, int ms = 3000, std::size_t *from = nullptr) {
    std::size_t start = from ? *from : 0;
    const std::int64_t end = msNow() + ms;
    for (;;) {
      for (std::size_t i = start; i < texts.size(); ++i) {
        if (texts[i].find(needle) != std::string::npos) {
          if (from) *from = i + 1;
          return texts[i];
        }
      }
      if (msNow() > end || eof) return {};
      pump(20);
    }
  }
  /**
   * K2CI-FIX: waitFor whose deadline is progress, not wall time: it waits while bytes keep coming, and gives up ("")
   * at EOF, after `stallMs` with none, or after `capMs` in all (keep it under the server's 60 s wsIdleMs since the
   * socket last sent). For a reader on a deliberately small socket, whose drain rate is the box's: GitHub's 2-CPU
   * Linux runner took over 5 s for 786 KB (CI 46975025616), the Mac mini starved (background QoS beside 20 busy
   * loops) up to 20 s, an idle Mac 30 ms. `stallMs` is wide because a starved test process (that Mac run) went up
   * to ~3 s, and twice past 5 s, without reading at all: a gap that long is the box, not the server.
   */
  std::string waitForProgress(const std::string &needle, int stallMs = 15000, int capMs = 50000) {
    const std::int64_t end = msNow() + capMs;
    std::int64_t movedAt = msNow();
    std::size_t seen = got;
    maxGapMs = 0;
    for (;;) {
      for (const auto &t : texts) {
        if (t.find(needle) != std::string::npos) return t;
      }
      const std::int64_t now = msNow();
      maxGapMs = std::max(maxGapMs, now - movedAt);
      if (eof || now > end || now - movedAt > stallMs) return {};
      pump(20);
      if (got != seen) {
        seen = got;
        movedAt = msNow();
      }
    }
  }
  std::size_t count(const std::string &needle) const {
    std::size_t n = 0;
    for (const auto &t : texts) n += t.find(needle) != std::string::npos;
    return n;
  }
};

/**
 * Limits for the tests of other rules: trust messages, decisions and cooldowns unthrottled and a few snapshot
 * tokens (the busv2-review tests of those rules use the shipped V2Limits{}).
 */
v2::V2Limits relaxed() {
  v2::V2Limits l;
  l.trustPerSec = l.trustBurst = 1000;
  l.trustCooldownMs = 0;
  l.decisionGapMs = 0;
  l.snapBurst = 4;
  return l;
}

std::string busState(bool locked) {
  return std::string(R"({"v":1,"current":{"id":"a","name":"Way Maker","key":"E"},"modes":[],"master":1,)")
         + R"("masterDb":0,"droneOn":false,"droneKey":"E","audio":"running","latencyMs":5,)"
         + R"("midi":{"connected":false,"name":null},"lowResource":false,"recording":false,"windowVisible":true,)"
         + R"("memoryMB":null,"locked":)" + (locked ? "true" : "false") + "}";
}

struct V2Fixture {
  std::mutex mu;
  std::vector<std::pair<std::string, std::string>> page;  // (from, msg) the page received
  std::vector<std::string> busCommands;
  // busv2-review tests: a clock that moves only when the test says (`fake`), so bucket and cooldown rules are
  // checked without sleeping (deterministic on a slow 2-CPU box); and how often Settings was told to refresh
  std::atomic<std::int64_t> clock;
  std::atomic<int> infos{0};
  // reserve follow-ups: `hold` parks the server thread in the command hook (so newcomers queue up for one acceptAll
  // pass); `throwOnce` makes the server thread's next clock read throw std::bad_alloc (cifix N3)
  std::atomic<bool> hold{false}, held{false}, throwOnce{false};
  const std::thread::id testThread = std::this_thread::get_id();
  Server server;
  explicit V2Fixture(bool on = true, v2::V2Limits lim = relaxed(), bool fake = false, const std::string &app = "",
                     ServerTimeouts to = {})
      : clock(fake ? 1000000 : -1),
        server(ServerHooks{[this](const std::string &c) {
                             if (hold) {
                               held = true;
                               while (hold) std::this_thread::sleep_for(std::chrono::milliseconds(1));
                               held = false;
                             }
                             std::lock_guard<std::mutex> g(mu);
                             busCommands.push_back(c);
                           },
                           [this] { ++infos; }},
               Limits{}, to, [this] {
                 if (std::this_thread::get_id() != testThread && throwOnce.exchange(false)) throw std::bad_alloc();
                 const std::int64_t c = clock.load();
                 return c >= 0 ? c : msNow();
               }) {
    server.setV2Hook([this](const std::string &f, const std::string &m) {
      std::lock_guard<std::mutex> g(mu);
      page.emplace_back(f, m);
    });
    server.setV2Limits(lim);
    REQUIRE(server.setV2Enabled(on));
    if (!app.empty()) REQUIRE(server.setStaticRoot(app, "b1"));  // round 5: the full page's static route
    StartOptions o;
    o.bind = "127.0.0.1";
    o.anyPort = true;
    std::string err;
    REQUIRE(server.start(o, &err));
    REQUIRE(!server.setV2Enabled(!on));  // the switch is fixed while running
    REQUIRE(server.publishState(busState(false)));
  }
  std::uint16_t port() { return server.port(); }
  /** Move the fake clock and let the server take a turn. */
  void advance(std::int64_t ms) {
    clock += ms;
    server.publishV2(R"({"t":"m","o":[0,0]})");  // wakes the loop (only a meter subscriber would get it)
    std::this_thread::sleep_for(std::chrono::milliseconds(30));
  }
  std::string code() {
    const std::string j = server.infoJson();
    return j.substr(j.find("\"code\":\"") + 8, 6);
  }
  std::string token(const char *from = nullptr) { return pairToken(port(), code(), from); }
  /** The first page message (after index *at) whose msg contains `needle`; "" after `ms`. */
  std::pair<std::string, std::string> pageWait(const std::string &needle, int ms = 2000, std::size_t *at = nullptr) {
    const std::int64_t end = msNow() + ms;
    for (;;) {
      {
        std::lock_guard<std::mutex> g(mu);
        for (std::size_t i = at ? *at : 0; i < page.size(); ++i) {
          if (page[i].second.find(needle) != std::string::npos) {
            if (at) *at = i + 1;
            return page[i];
          }
        }
      }
      if (msNow() > end) return {};
      std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
  }
  std::size_t pageCount(const std::string &needle) {
    std::lock_guard<std::mutex> g(mu);
    std::size_t n = 0;
    for (const auto &p : page) n += p.second.find(needle) != std::string::npos;
    return n;
  }
};

/** The check number in the device's last `"pending":true` message (busv2-review S2: Allow needs it), or -1. */
int lastCheck(const Ws &w) {
  for (auto it = w.texts.rbegin(); it != w.texts.rend(); ++it) {
    static const std::string key = "\"pending\":true,\"check\":";
    const auto i = it->find(key);
    if (i != std::string::npos) return std::atoi(it->c_str() + i + key.size());
  }
  return -1;
}

/** A device said hello and has a base (the page answered the server's `need` with a snapshot). */
void helloWithBase(Ws &w, const std::string &extra = "") {
  w.waitFor("\"ready\"");  // the v1 view after auth
  w.send("{\"t\":\"hello\",\"v\":2" + extra + "}");
  REQUIRE(!w.waitFor("\"welcome\"").empty());
}

}  // namespace

TEST_SUITE("hostkit-remote-v2-server") {
  TEST_CASE("v2 off (the default): a hello is an ordinary bad command, nothing reaches the page") {
    V2Fixture f(false);
    Ws w(f.port(), f.token());
    w.waitFor("\"ready\"");
    w.send(R"({"t":"hello","v":2})");
    CHECK(!w.waitFor("\"error\":\"bad-id\"").empty());
    CHECK(w.count("welcome") == 0);
    CHECK(!f.server.publishV2(R"({"t":"ctl","seq":1})"));
    CHECK(f.server.infoJson().find("\"v2\"") == std::string::npos);
    CHECK(f.page.empty());
    // and the v1 commands work as before
    w.send(R"({"cmd":"nextSong","id":"a1"})");
    CHECK(!w.waitFor("\"id\":\"a1\",\"ok\":true").empty());
  }

  TEST_CASE("hello → welcome (control), the page is asked for a base; snap, then patches, ctl and ev") {
    V2Fixture f;
    Ws w(f.port(), f.token(), nullptr, "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X)");
    w.waitFor("\"ready\"");
    w.send(R"({"t":"hello","v":2,"have":null})");
    const std::string wel = w.waitFor("\"welcome\"");
    CHECK(wel.find("\"device\":\"d1\"") != std::string::npos);
    CHECK(wel.find("\"tier\":\"control\"") != std::string::npos);
    CHECK(wel.find("\"name\":\"iPhone\"") != std::string::npos);
    CHECK(wel.find("\"check\":null") != std::string::npos);
    const auto need = f.pageWait("\"need\"");
    CHECK(need.first == "{\"device\":null}");
    // a patch before the snapshot is not for this device (it has no base yet)
    CHECK(f.server.publishV2(R"({"t":"patch","seq":4,"set":[],"del":[]})"));
    CHECK(f.server.publishV2(R"({"t":"snap","seq":5,"lib":{"songs":{}},"inst":[],"ctl":{}})"));
    CHECK(f.server.publishV2(R"({"t":"patch","seq":6,"by":"mac","cause":null,"set":[["songs.a.name","X"]],"del":[]})"));
    CHECK(f.server.publishV2(R"({"t":"ctl","seq":6,"locked":false})"));
    CHECK(f.server.publishV2(R"({"t":"ev","type":"warn","detail":{}})"));
    CHECK(!w.waitFor("\"t\":\"ev\"").empty());
    CHECK(w.count("\"seq\":4") == 0);
    std::size_t at = 0;
    CHECK(!w.waitFor("\"t\":\"snap\"", 100, &at).empty());
    CHECK(!w.waitFor("\"seq\":6,\"by\"", 100, &at).empty());
    CHECK(!w.waitFor("\"t\":\"ctl\"", 100, &at).empty());
    // malformed page messages are refused
    CHECK(!f.server.publishV2(R"({"t":"patch","set":[]})"));
    CHECK(!f.server.publishV2(R"({"t":"ack","id":"x"})"));
    CHECK(!f.server.publishV2("not json"));
    CHECK(w.count("v\":1") == 0);  // no v1 views after the hello
    // a v1 state change sends no v1 view to a v2 socket
    f.server.publishState(busState(false).replace(busState(false).find("Way Maker"), 9, "Other"));
    w.pump(300);
    CHECK(w.count("\"song\":\"Other\"") == 0);
  }

  TEST_CASE("catch-up: a second device gets the cached snapshot + later patches; have within the ring only patches") {
    V2Fixture f;
    const std::string tok = f.token();
    {
      Ws a(f.port(), tok);
      helloWithBase(a);
      f.pageWait("\"need\"");
      f.server.publishV2(R"({"t":"snap","seq":10,"lib":{},"inst":[],"ctl":{}})");
      for (int s = 11; s <= 13; ++s) {
        f.server.publishV2("{\"t\":\"patch\",\"seq\":" + std::to_string(s) + ",\"set\":[],\"del\":[]}");
      }
      CHECK(!a.waitFor("\"seq\":13").empty());
    }
    Ws b(f.port(), tok);
    b.waitFor("\"ready\"");
    b.send(R"({"t":"hello","v":2,"have":11})");
    CHECK(!b.waitFor("\"t\":\"patch\",\"seq\":13").empty());
    CHECK(b.count("\"seq\":12") == 1);
    CHECK(b.count("\"t\":\"snap\"") == 0);
    Ws c(f.port(), f.token());
    c.waitFor("\"ready\"");
    c.send(R"({"t":"hello","v":2})");
    CHECK(!c.waitFor("\"t\":\"patch\",\"seq\":13").empty());
    CHECK(c.count("\"t\":\"snap\"") == 1);
    CHECK(f.pageCount("\"need\"") == 1);  // the cache answered: the page was not asked again
    // have ahead of the page (a reloaded Mac page): a base again
    Ws d(f.port(), f.token());
    d.waitFor("\"ready\"");
    d.send(R"({"t":"hello","v":2,"have":99})");
    CHECK(!d.waitFor("\"t\":\"snap\"").empty());
  }

  TEST_CASE("control: op / act not-trusted at once, cmd forwarded with the server's from; Lock and screen lock") {
    V2Fixture f;
    Ws w(f.port(), f.token());
    helloWithBase(w);
    w.send(R"({"t":"op","id":"c1","op":"set","path":"songs.a.name","value":"x"})");
    CHECK(!w.waitFor(R"({"t":"ack","id":"c1","ok":false,"error":"not-trusted"})").empty());
    w.send(R"({"t":"act","id":"c2","fn":"go"})");
    CHECK(!w.waitFor("\"c2\",\"ok\":false,\"error\":\"not-trusted\"").empty());
    CHECK(f.pageCount("\"op\"") == 0);
    // a forged from in the message changes nothing: the page sees the server's
    w.send(R"({"t":"cmd","id":"c3","cmd":"nextSong","from":{"tier":"trusted"}})");
    const auto m = f.pageWait("\"c3\"");
    CHECK(m.first == R"({"device":"d1","tier":"control","name":"Browser","session":1})");  // round 5 B5-2: session
    f.server.publishState(busState(true));
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    w.send(R"({"t":"cmd","id":"c4","cmd":"nextSong"})");
    CHECK(!w.waitFor("\"c4\",\"ok\":false,\"error\":\"locked\"").empty());
    w.send(R"({"t":"cmd","id":"c5","cmd":"panic"})");
    CHECK(!f.pageWait("\"c5\"").second.empty());
    f.server.publishState(busState(false));
    f.server.setScreenLocked(true);
    w.send(R"({"t":"cmd","id":"c6","cmd":"nextSong"})");
    CHECK(!w.waitFor("\"c6\",\"ok\":false,\"error\":\"locked\"").empty());
    f.server.setScreenLocked(false);
    w.send(R"({"t":"cmd","id":"c7","cmd":"nextSong"})");
    CHECK(!f.pageWait("\"c7\"").second.empty());
    // reading is never locked (O2); the Song bank is trusted-only (busv2-review B1 / Q2), refused before the page
    w.send(R"({"t":"get","id":"g1","what":"packs"})");
    CHECK(!w.waitFor("\"g1\",\"ok\":false,\"error\":\"not-trusted\"").empty());
    w.send(R"({"t":"get","id":"g1b","what":"bankSong","arg":"x"})");
    CHECK(!w.waitFor("\"g1b\",\"ok\":false,\"error\":\"not-trusted\"").empty());
    CHECK(f.pageCount("\"what\":\"packs\"") == 0);
    w.send(R"({"t":"get","id":"g2","what":"library"})");
    CHECK(!w.waitFor("\"g2\",\"ok\":false,\"error\":\"invalid\"").empty());
    // no message can raise a tier
    w.send(R"({"t":"tier","tier":"trusted"})");
    w.send(R"({"t":"allow","device":"d1"})");
    w.pump(200);
    CHECK(f.server.infoJson().find("\"tier\":\"trusted\"") == std::string::npos);
  }

  TEST_CASE("B1 (remote-mac-skeptic): v2 on, the screen lock refuses v1 /api/cmd and v1 WS too; v2 off: D34") {
    auto v1cmd = [](std::uint16_t port, const std::string &tok, const std::string &c, const std::string &id) {
      const std::string body = R"({"cmd":")" + c + R"(","id":")" + id + "\"}";
      return httpOnce(port, "POST /api/cmd HTTP/1.1\r\nHost: 127.0.0.1:8450\r\nContent-Type: application/json\r\n"
                            "X-Rig-Token: " + tok + "\r\nContent-Length: " + std::to_string(body.size()) + "\r\n\r\n"
                            + body);
    };
    {
      V2Fixture f;  // v2 on
      const std::string tok = f.token();
      Ws w(f.port(), tok);
      helloWithBase(w);
      Ws basic(f.port(), f.token());  // a basic-page phone (v1 WebSocket, no hello)
      REQUIRE(!basic.waitFor("\"locked\":false").empty());
      f.server.setScreenLocked(true);
      CHECK(!basic.waitFor("\"locked\":true").empty());  // the basic page shows "Mac locked" at once
      w.send(R"({"t":"cmd","id":"c1","cmd":"nextSong"})");
      CHECK(!w.waitFor("\"c1\",\"ok\":false,\"error\":\"locked\"").empty());
      const std::string r1 = v1cmd(f.port(), tok, "nextSong", "k1");  // the reviewer's PoC (screenlock-v1.mjs)
      CHECK(r1.find(R"({"id":"k1","ok":false,"error":"locked"})") != std::string::npos);
      basic.send(R"({"cmd":"droneOn","id":"k2"})");
      CHECK(!basic.waitFor(R"({"id":"k2","ok":false,"error":"locked"})").empty());
      const std::string rp = v1cmd(f.port(), tok, "panic", "k3");
      CHECK(rp.find(R"("id":"k3","ok":true)") != std::string::npos);
      std::this_thread::sleep_for(std::chrono::milliseconds(100));
      {
        std::lock_guard<std::mutex> g(f.mu);
        CHECK(f.busCommands.size() == 1);  // only the PANIC reached the page's v1 hook
        if (!f.busCommands.empty()) CHECK(f.busCommands[0].find("\"panic\"") != std::string::npos);
      }
      f.server.setScreenLocked(false);
      const std::string r2 = v1cmd(f.port(), tok, "nextSong", "k4");
      CHECK(r2.find(R"({"id":"k4","ok":true})") != std::string::npos);
    }
    {
      V2Fixture f(false);  // v2 off: exactly D34 (the shell does not feed the lock then, and it is ignored anyway)
      const std::string tok = f.token();
      f.server.setScreenLocked(true);
      const std::string r = v1cmd(f.port(), tok, "nextSong", "k5");
      CHECK(r.find(R"({"id":"k5","ok":true})") != std::string::npos);
    }
  }

  TEST_CASE("trust: request with a check number, Allow from the Mac only, then op / act pass under Lock; drop") {
    V2Fixture f;
    Ws w(f.port(), f.token());
    helloWithBase(w, R"(,"name":"Ryan's iPhone")");
    CHECK(!f.server.allowDevice("d1", 0));  // nothing pending yet
    w.send(R"({"t":"trust","want":true})");
    const std::string pend = w.waitFor("\"pending\":true");
    REQUIRE(!pend.empty());
    const auto ci = pend.find("\"check\":") + 8;
    const std::string check = pend.substr(ci, 2);
    const std::string info = f.server.infoJson();
    CHECK(info.find("\"v2\":true") != std::string::npos);
    const std::string want = "\"pending\":{\"device\":\"d1\",\"name\":\"Ryan's iPhone\",\"address\":\"127.0.0.1\","
                             "\"check\":" + check;
    CHECK(info.find(want) != std::string::npos);
    CHECK(!f.server.allowDevice("d9", std::atoi(check.c_str())));
    CHECK(!f.server.allowDevice("d1", std::atoi(check.c_str()) == 99 ? 98 : std::atoi(check.c_str()) + 1));
    CHECK(f.server.allowDevice("d1", std::atoi(check.c_str())));
    CHECK(!w.waitFor(R"({"t":"tier","tier":"trusted"})").empty());
    f.server.publishState(busState(true));
    f.server.setScreenLocked(true);
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    w.send(R"({"t":"op","id":"o1","op":"set","path":"songs.a.name","value":"x"})");
    const auto op = f.pageWait("\"o1\"");
    CHECK(op.first == R"({"device":"d1","tier":"trusted","name":"Ryan's iPhone","session":1})");
    w.send(R"({"t":"cmd","id":"o2","cmd":"nextSong"})");
    CHECK(!f.pageWait("\"o2\"").second.empty());
    // a big message is fine for a trusted device
    const std::string big = R"({"t":"op","id":"o3","op":"setChart","args":["a",{"text":")" + std::string(100000, 'x')
                            + "\"}]}";
    w.send(big);
    CHECK(!f.pageWait("\"o3\"").second.empty());
    // the device drops its own trust
    w.send(R"({"t":"trust","want":false})");
    CHECK(!w.waitFor(R"({"t":"tier","tier":"control"})").empty());
    w.send(R"({"t":"op","id":"o4","op":"set","path":"songs.a.name","value":"x"})");
    CHECK(!w.waitFor("\"o4\",\"ok\":false,\"error\":\"not-trusted\"").empty());
    // again, then "Make control" from the Mac
    std::size_t at = w.texts.size();
    w.send(R"({"t":"trust","want":true})");
    CHECK(!w.waitFor("\"pending\":true", 2000, &at).empty());
    CHECK(f.server.allowDevice("d1", lastCheck(w)));
    CHECK(f.server.setDeviceControl("d1"));
    CHECK(!w.waitFor(R"({"t":"tier","tier":"control"})", 2000, &at).empty());
    w.send(R"({"t":"op","id":"o5","op":"set","path":"songs.a.name","value":"x"})");
    CHECK(!w.waitFor("\"o5\",\"ok\":false,\"error\":\"not-trusted\"").empty());
    // deny
    w.send(R"({"t":"trust","want":true})");
    CHECK(!w.waitFor("\"pending\":true", 2000, &at).empty());
    CHECK(f.server.denyDevice("d1"));
    CHECK(!w.waitFor("\"pending\":false").empty());
    CHECK(!f.server.allowDevice("d1", lastCheck(w)));
  }

  TEST_CASE("sizes: a control device's message over 4 KB closes the socket (1009); a trusted one's over 256 KB too") {
    V2Fixture f;
    Ws w(f.port(), f.token());
    helloWithBase(w);
    w.send(R"({"t":"get","id":"g","what":"packs","pad":")" + std::string(5000, 'x') + "\"}");
    w.pump(500);
    REQUIRE(!w.closes.empty());
    CHECK(w.closes[0] == 1009);
    Ws t(f.port(), f.token());
    helloWithBase(t);
    t.send(R"({"t":"trust","want":true})");
    t.waitFor("\"pending\":true");
    REQUIRE(f.server.allowDevice("d2", lastCheck(t)));
    t.waitFor("\"tier\":\"trusted\"");
    t.send(R"({"t":"op","id":"x","pad":")" + std::string(300 * 1024, 'x') + "\"}");
    t.pump(800);
    REQUIRE(!t.closes.empty());
    CHECK(t.closes[0] == 1009);
  }

  TEST_CASE("rate limits: ops past the burst are refused; PANIC has its own bucket; big messages 2 per 10 s") {
    v2::V2Limits lim = relaxed();
    lim.opBurst = 3;
    lim.opPerSec = 0.001;
    lim.cmdBurst = 2;
    lim.cmdPerSec = 0.001;
    lim.bigMessage = 1000;
    lim.snapBurst = 1;
    lim.cachedBurst = 1;  // fix 8 / views review S8: a cached base has its own bucket now
    lim.cachedPerSec = 0.001;
    V2Fixture f(true, lim);
    Ws w(f.port(), f.token());
    helloWithBase(w);
    f.pageWait("\"need\"");
    f.server.publishV2(R"({"t":"snap","seq":1,"lib":{},"inst":[],"ctl":{}})");
    REQUIRE(!w.waitFor("\"t\":\"snap\"").empty());
    w.send(R"({"t":"trust","want":true})");
    w.waitFor("\"pending\":true");
    REQUIRE(f.server.allowDevice("d1", lastCheck(w)));
    w.waitFor("\"tier\":\"trusted\"");
    for (int i = 0; i < 5; ++i) w.send("{\"t\":\"op\",\"id\":\"r" + std::to_string(i) + "\",\"op\":\"set\"}");
    CHECK(!w.waitFor("\"r3\",\"ok\":false,\"error\":\"rate-limited\"").empty());
    CHECK(!w.waitFor("\"r4\",\"ok\":false,\"error\":\"rate-limited\"").empty());
    CHECK(f.pageCount("\"id\":\"r") == 3);
    for (int i = 0; i < 3; ++i) w.send("{\"t\":\"cmd\",\"id\":\"k" + std::to_string(i) + "\",\"cmd\":\"nextSong\"}");
    CHECK(!w.waitFor("\"k2\",\"ok\":false,\"error\":\"rate-limited\"").empty());
    w.send(R"({"t":"cmd","id":"p1","cmd":"panic"})");
    CHECK(!f.pageWait("\"p1\"").second.empty());
    const std::string pad(1200, 'x');
    for (int i = 0; i < 3; ++i) {
      w.send("{\"t\":\"get\",\"id\":\"b" + std::to_string(i) + "\",\"what\":\"packs\",\"p\":\"" + pad + "\"}");
    }
    CHECK(!w.waitFor("\"b2\",\"ok\":false,\"error\":\"rate-limited\"").empty());
    // get snapshot: served from the cache, within the cached bucket (here 1)
    w.send(R"({"t":"get","id":"s1","what":"snapshot"})");
    w.send(R"({"t":"get","id":"s2","what":"snapshot"})");
    CHECK(!w.waitFor("\"s2\",\"ok\":false,\"error\":\"rate-limited\"").empty());
  }

  TEST_CASE("Remove: bye removed, close 4001, the token is gone; Forget all: bye forgotten") {
    V2Fixture f;
    const std::string tok = f.token();
    Ws w(f.port(), tok);
    helloWithBase(w);
    Ws other(f.port(), f.token());
    helloWithBase(other);
    CHECK(f.server.removeDevice("d1"));
    CHECK(!f.server.removeDevice("d1"));
    CHECK(!w.waitFor("\"reason\":\"removed\"").empty());
    w.pump(300);
    REQUIRE(!w.closes.empty());
    CHECK(w.closes[0] == 4001);
    const std::string r = httpOnce(f.port(), "GET /api/state HTTP/1.1\r\nHost: 127.0.0.1:8450\r\nX-Rig-Token: " + tok
                                                 + "\r\n\r\n");
    CHECK(r.find(" 401 ") != std::string::npos);
    CHECK(other.closes.empty());
    f.server.forgetAll();
    CHECK(!other.waitFor("\"reason\":\"forgotten\"").empty());
    CHECK(f.server.infoJson().find("\"devices\":[]") != std::string::npos);
  }

  TEST_CASE("stop ends every device with bye remote-off; a new start has no devices and no trust") {
    V2Fixture f;
    Ws w(f.port(), f.token());
    helloWithBase(w);
    w.send(R"({"t":"trust","want":true})");
    w.waitFor("\"pending\":true");
    REQUIRE(f.server.allowDevice("d1", lastCheck(w)));
    f.server.stop();
    CHECK(!w.waitFor("\"reason\":\"remote-off\"").empty());
    StartOptions o;
    o.bind = "127.0.0.1";
    o.anyPort = true;
    std::string err;
    REQUIRE(f.server.start(o, &err));
    CHECK(f.server.infoJson().find("\"devices\":[]") != std::string::npos);
  }

  TEST_CASE("address binding (R3): a token paired from one address is refused from another") {
    V2Fixture f;
    const int probe = dial(f.port(), "127.0.0.2");
    if (probe < 0) {
      MESSAGE("no 127.0.0.2 on this machine: skipped");
      return;
    }
    close(probe);
    const std::string tok = f.token("127.0.0.1");
    Ws w(f.port(), tok, "127.0.0.2");
    w.waitFor("\"ready\"");
    w.send(R"({"t":"hello","v":2})");
    CHECK(!w.waitFor("\"reason\":\"address-changed\"").empty());
    w.pump(200);
    REQUIRE(!w.closes.empty());
    CHECK(w.closes[0] == 4001);
    Ws ok(f.port(), tok, "127.0.0.1");
    ok.waitFor("\"ready\"");
    ok.send(R"({"t":"hello","v":2})");
    CHECK(!ok.waitFor("\"welcome\"").empty());
  }

  TEST_CASE("replies go to their device only; meters only to subscribers; the page gets the subscription union") {
    V2Fixture f;
    Ws a(f.port(), f.token());
    helloWithBase(a);
    Ws b(f.port(), f.token());
    helloWithBase(b);
    f.pageWait("\"need\"");
    f.server.publishV2(R"({"t":"snap","seq":1,"lib":{},"inst":[],"ctl":{}})");
    a.waitFor("\"t\":\"snap\"");
    b.waitFor("\"t\":\"snap\"");
    CHECK(f.server.replyV2("d2", R"({"t":"ack","id":"z","ok":true})"));
    CHECK(!f.server.replyV2("d9", R"({"t":"ack","id":"z","ok":true})"));
    CHECK(!f.server.replyV2("d2", "[1]"));
    CHECK(!b.waitFor("\"id\":\"z\"").empty());
    a.pump(200);
    CHECK(a.count("\"id\":\"z\"") == 0);
    a.send(R"({"t":"sub","meters":{"slots":[0,1],"out":true}})");
    std::size_t at = 0;
    CHECK(f.pageWait(R"({"t":"subs","meters":{"slots":[0,1],"out":true,"rta":false}})", 2000, &at).first
          == "{\"device\":null}");
    // N8 (Ryan, 2026-11-29): a control device's spectrum is ignored; once trusted it counts (rtaBy names it)
    b.send(R"({"t":"sub","meters":{"rta":true}})");
    b.pump(300);
    CHECK(f.pageWait(R"("rta":true)", 100, &at).second.empty());
    b.send(R"({"t":"trust","want":true})");
    REQUIRE(!b.waitFor("\"pending\":true").empty());
    REQUIRE(f.server.allowDevice("d2", lastCheck(b)));
    CHECK(!f.pageWait(R"("slots":[0,1],"out":true,"rta":true,"rtaBy":["d2"])", 2000, &at).second.empty());
    b.send(R"({"t":"sub","meters":null})");
    CHECK(!f.pageWait(R"("slots":[0,1],"out":true,"rta":false})", 2000, &at).second.empty());
    CHECK(f.server.publishV2(R"({"t":"m","o":[10,12]})"));
    CHECK(!a.waitFor("\"t\":\"m\"").empty());
    b.pump(200);
    CHECK(b.count("\"t\":\"m\"") == 0);
    // a's socket closes: the union drops to nothing
    close(a.fd);
    a.fd = -1;
    CHECK(!f.pageWait(R"("slots":[],"out":false,"rta":false)", 2000, &at).second.empty());
    // a malformed sub is invalid
    b.send(R"({"t":"sub","id":"q","meters":{"slots":[44]}})");
    CHECK(!b.waitFor("\"q\",\"ok\":false,\"error\":\"invalid\"").empty());
  }

  TEST_CASE("meter subscriptions: a new page (clearState) learns them again; stop tells the page nothing is read") {
    V2Fixture f;
    Ws w(f.port(), f.token());
    helloWithBase(w);
    const std::string on = R"({"t":"subs","meters":{"slots":[],"out":true,"rta":false}})";
    const std::string off = R"({"t":"subs","meters":{"slots":[],"out":false,"rta":false}})";
    w.send(R"({"t":"sub","meters":{"out":true}})");
    std::size_t at = 0;
    CHECK(!f.pageWait(on, 2000, &at).second.empty());
    f.server.clearState();
    CHECK(!f.pageWait(on, 2000, &at).second.empty());
    f.server.stop();
    CHECK(!f.pageWait(off, 2000, &at).second.empty());
  }

  TEST_CASE("ping / pong; a hello again rebases; the page going away clears the base") {
    V2Fixture f;
    Ws w(f.port(), f.token());
    helloWithBase(w);
    w.send(R"({"t":"ping"})");
    CHECK(!w.waitFor("\"t\":\"pong\"").empty());
    f.pageWait("\"need\"");
    f.server.publishV2(R"({"t":"snap","seq":3,"lib":{},"inst":[],"ctl":{}})");
    w.waitFor("\"t\":\"snap\"");
    f.server.clearState();
    w.send(R"({"t":"hello","v":2,"have":3})");
    std::size_t at = 0;
    w.waitFor("\"welcome\"", 2000, &at);
    CHECK(f.pageCount("\"need\"") >= 1);
    std::this_thread::sleep_for(std::chrono::milliseconds(100));
    CHECK(f.pageCount("\"need\"") == 2);  // nothing cached after the page went away: asked again
  }
}

// ---- busv2-review regressions (the reviewer's PoCs, /home/claude/scratch/busv2-review/poc_server.cpp, as tests).
// The fake clock moves only when a test says, so every rate and cooldown here is exact, not a race.

namespace {

std::string snapOf(std::uint64_t seq, std::size_t pad = 0) {
  return "{\"t\":\"snap\",\"seq\":" + std::to_string(seq) + ",\"lib\":{\"songs\":{},\"pad\":\"" + std::string(pad, 'x')
         + "\"},\"inst\":[],\"ctl\":{}}";
}

/** Pair, hello, and give the page's snapshot: a live control device. */
void liveDevice(V2Fixture &f, Ws &w, const std::string &extra = "", std::uint64_t seq = 1) {
  helloWithBase(w, extra);
  if (w.count("\"t\":\"snap\"") == 0) {
    f.server.publishV2(snapOf(seq));
    REQUIRE(!w.waitFor("\"t\":\"snap\"").empty());
  }
}

/** The device id in the socket's welcome. */
std::string deviceOf(Ws &w) {
  const std::string wel = w.waitFor("\"welcome\"");
  const auto i = wel.find("\"device\":\"");
  REQUIRE(i != std::string::npos);
  return wel.substr(i + 10, wel.find('"', i + 10) - (i + 10));
}

/** Ask for trust and Allow it with the card's number. */
void makeTrusted(V2Fixture &f, Ws &w, const std::string &device) {
  std::size_t at = w.texts.size();
  w.send(R"({"t":"trust","want":true})");
  REQUIRE(!w.waitFor("\"pending\":true", 2000, &at).empty());
  REQUIRE(f.server.allowDevice(device, lastCheck(w)));
  REQUIRE(!w.waitFor("\"tier\":\"trusted\"", 2000, &at).empty());
}

}  // namespace

TEST_SUITE("hostkit-remote-v2-review") {
  TEST_CASE("B2.1: a repeated hello (one socket or new ones) is no snapshot each time: the device's snap bucket") {
    // fix 8 / views review S8: the page builds a snapshot only on `need` (the device's snap token, 1 per 5 s); a base
    // from the cached snapshot costs the cheaper cached bucket (burst 3, then 1 per 2 s). The B2 guarantee: 40 hellos
    // make the page build one snapshot, and the cache serves a bounded number of copies.
    const v2::V2Limits L{};
    REQUIRE(L.snapBurst == 1);
    const int burst = static_cast<int>(L.cachedBurst);
    V2Fixture f(true, L, true);
    const std::string tok = f.token();
    Ws w(f.port(), tok);
    helloWithBase(w);
    REQUIRE(!f.pageWait("\"need\"").second.empty());
    REQUIRE(f.server.publishV2(snapOf(1, 100000)));
    REQUIRE(!w.waitFor("\"t\":\"snap\"").empty());
    for (int i = 0; i < 40; ++i) {
      w.send(R"({"t":"hello","v":2})");
      if (i % 10 == 9) w.pump(5);
    }
    w.pump(300);
    CHECK(w.count("\"t\":\"snap\"") == 1 + burst);  // the page's, then the cached bucket's burst
    w.send(R"({"t":"get","id":"g1","what":"snapshot"})");
    CHECK(!w.waitFor("\"g1\",\"ok\":false,\"error\":\"rate-limited\"").empty());
    Ws w2(f.port(), tok);  // another socket of the same device shares the bucket
    w2.waitFor("\"ready\"");
    w2.send(R"({"t":"hello","v":2})");
    CHECK(!w2.waitFor("\"welcome\"").empty());
    w.pump(200);
    w2.pump(100);
    CHECK(w2.count("\"t\":\"snap\"") == 0);
    CHECK(f.pageCount("\"need\"") == 1);  // the page built one snapshot for all of it
    f.advance(2000);  // one cached token: one of the waiting bases goes
    w.pump(300);
    w2.pump(300);
    CHECK(w.count("\"t\":\"snap\"") + w2.count("\"t\":\"snap\"") == 2 + burst);
    f.advance(2000);
    w.pump(300);
    w2.pump(300);
    CHECK(w.count("\"t\":\"snap\"") + w2.count("\"t\":\"snap\"") == 3 + burst);  // both served; then nothing
    f.advance(5000);
    w.pump(200);
    w2.pump(200);
    CHECK(w.count("\"t\":\"snap\"") + w2.count("\"t\":\"snap\"") == 3 + burst);
    CHECK(f.pageCount("\"need\"") == 1);
    // a small catch-up costs nothing: a hello with `have` right after
    f.server.publishV2(R"({"t":"patch","seq":2,"set":[],"del":[]})");
    w.waitFor("\"seq\":2,\"set\"");
    Ws w3(f.port(), tok);
    w3.waitFor("\"ready\"");
    w3.send(R"({"t":"hello","v":2,"have":1})");
    CHECK(!w3.waitFor("\"t\":\"patch\",\"seq\":2").empty());
  }

  TEST_CASE("B2.2: hellos while no base is cached ask the page once; again only after 5 s or for a new page") {
    V2Fixture f(true, v2::V2Limits{}, true);
    Ws w(f.port(), f.token());
    helloWithBase(w);
    REQUIRE(!f.pageWait("\"need\"").second.empty());
    for (int i = 0; i < 50; ++i) w.send(R"({"t":"hello","v":2})");
    Ws w2(f.port(), f.token());
    helloWithBase(w2);
    w.pump(300);
    CHECK(f.pageCount("\"need\"") == 1);
    f.advance(4999);
    w.pump(100);
    CHECK(f.pageCount("\"need\"") == 1);
    f.advance(1);
    CHECK(!f.pageWait("\"need\"", 2000).second.empty());
    std::this_thread::sleep_for(std::chrono::milliseconds(100));
    CHECK(f.pageCount("\"need\"") == 2);
    f.server.publishV2(snapOf(1));  // the page answers: both waiting devices get it, the question ends
    CHECK(!w.waitFor("\"t\":\"snap\"").empty());
    CHECK(!w2.waitFor("\"t\":\"snap\"").empty());
    f.server.clearState();  // a reloaded page: nothing cached, and a waiting device is asked for at once
    Ws w3(f.port(), f.token());
    helloWithBase(w3);
    std::size_t at = 0;
    for (int k = 0; k < 3; ++k) f.pageWait("\"need\"", 2000, &at);
    CHECK(f.pageCount("\"need\"") == 3);
  }

  TEST_CASE("B1 / B2.3: get packs / bankSong: control refused before the page (Lock or not); trusted 4 then 2/s") {
    V2Fixture f(true, v2::V2Limits{}, true);
    Ws c(f.port(), f.token());
    liveDevice(f, c);
    f.server.publishState(busState(true));
    f.server.setScreenLocked(true);
    std::this_thread::sleep_for(std::chrono::milliseconds(30));
    for (int i = 0; i < 20; ++i) c.send("{\"t\":\"get\",\"id\":\"k" + std::to_string(i) + "\",\"what\":\"packs\"}");
    CHECK(!c.waitFor("\"k19\",\"ok\":false,\"error\":\"not-trusted\"").empty());
    CHECK(f.pageCount("\"what\":\"packs\"") == 0);
    Ws t(f.port(), f.token());
    liveDevice(f, t);
    makeTrusted(f, t, "d2");
    for (int i = 0; i < 10; ++i) t.send("{\"t\":\"get\",\"id\":\"p" + std::to_string(i) + "\",\"what\":\"packs\"}");
    CHECK(!t.waitFor("\"p9\",\"ok\":false,\"error\":\"rate-limited\"").empty());
    t.pump(100);
    CHECK(f.pageCount("\"what\":\"packs\"") == 4);
    CHECK(t.count("\"error\":\"rate-limited\"") == 6);
    f.advance(1000);
    for (int i = 0; i < 3; ++i) t.send("{\"t\":\"get\",\"id\":\"q" + std::to_string(i) + "\",\"what\":\"packs\"}");
    CHECK(!t.waitFor("\"q2\",\"ok\":false,\"error\":\"rate-limited\"").empty());
    // q2's refusal can reach the device before q1's forward reaches the page (CI ubuntu ee7a5720, 5 == 6 twice):
    // wait for the forwards with a bound instead of counting at once.
    for (int i = 0; i < 40 && f.pageCount("\"what\":\"packs\"") < 6; ++i) t.pump(50);
    CHECK(f.pageCount("\"what\":\"packs\"") == 6);
  }

  TEST_CASE("B2.4 / S3: trust toggles: 2 then 1 per 5 s; Settings refreshes coalesced") {
    V2Fixture f(true, v2::V2Limits{}, true);
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    w.pump(300);
    const int infos0 = f.infos.load();
    for (int i = 0; i < 25; ++i) {  // 50 messages: inside the per-IP burst (B2.6), so only the trust rule answers
      w.send(R"({"t":"trust","want":true})");
      w.send(R"({"t":"trust","want":false})");
    }
    CHECK(!w.waitFor("\"error\":\"rate-limited\"").empty());
    w.pump(400);
    CHECK(w.closes.empty());
    CHECK(w.count("\"t\":\"trust\",\"pending\":true") == 1);  // the first ask; its drop; then refused
    CHECK(w.count("\"error\":\"rate-limited\"") == 48);
    CHECK(f.infos.load() - infos0 <= 2);  // one refresh (the clock doesn't move: no second within 250 ms)
    f.advance(250);
    w.pump(100);
    CHECK(f.infos.load() - infos0 <= 3);
  }

  TEST_CASE("B2.5: unanswered messages for the page are capped per device; PANIC is never; an ack frees one") {
    v2::V2Limits lim;
    lim.inflightMax = 8;
    V2Fixture f(true, lim, true);
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    makeTrusted(f, w, "d1");
    for (int i = 0; i < 12; ++i) {
      w.send("{\"t\":\"op\",\"id\":\"o" + std::to_string(i)
             + "\",\"op\":\"set\",\"path\":\"songs.a.name\",\"value\":1}");
    }
    CHECK(!w.waitFor("\"o11\",\"ok\":false,\"error\":\"rate-limited\"").empty());
    CHECK(f.pageCount("\"op\":\"set\"") == 8);
    w.send(R"({"t":"cmd","id":"p1","cmd":"panic"})");
    CHECK(!f.pageWait("\"p1\"").second.empty());
    REQUIRE(f.server.replyV2("d1", R"({"t":"ack","id":"o3","ok":true})"));
    CHECK(!w.waitFor("\"id\":\"o3\",\"ok\":true").empty());
    w.send(R"({"t":"op","id":"o12","op":"set","path":"songs.a.name","value":1})");
    CHECK(!f.pageWait("\"o12\"").second.empty());
    w.send(R"({"t":"op","id":"o13","op":"set","path":"songs.a.name","value":1})");
    CHECK(!w.waitFor("\"o13\",\"ok\":false,\"error\":\"rate-limited\"").empty());
    f.advance(lim.inflightMs);  // o0..o2 were handed out before o3, which was answered: lost, no longer counted
    w.send(R"({"t":"op","id":"o14","op":"set","path":"songs.a.name","value":1})");
    CHECK(!f.pageWait("\"o14\"").second.empty());
    // an op without an id: nothing could answer it, so it never reaches the page
    w.send(R"({"t":"op","op":"set","path":"songs.a.name","value":"noid"})");
    w.pump(200);
    CHECK(f.pageCount("noid") == 0);
  }

  TEST_CASE("B2.6: a control device's messages count against v1's per-IP budget (30/s, burst 60)") {
    V2Fixture f(true, v2::V2Limits{}, true);
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    // round 2 N2-1: past the budget messages are refused; past twice the budget the socket closes
    for (int i = 0; i < 150; ++i) {
      w.send(R"({"t":"ping"})");
      if (i % 20 == 19) w.pump(5);
    }
    w.pump(500);
    REQUIRE(!w.closes.empty());
    CHECK(w.closes[0] == 1008);
    CHECK(w.count("\"t\":\"pong\"") < 60);
  }

  TEST_CASE("S1: v2 traffic keeps a token recently used; a trusted or connected device is never evicted") {
    V2Fixture f(true, v2::V2Limits{}, true);
    const std::string tt = f.token();
    std::vector<std::string> idle;
    {
      Ws w(f.port(), tt);
      liveDevice(f, w, R"(,"name":"Ryan's iPhone")");
      for (int i = 0; i < 7; ++i) {
        f.advance(1000);  // (also refills the loopback's per-IP budget, which the frozen clock would not)
        idle.push_back(f.token());  // band members pair and leave
      }
      f.advance(1000);
      w.send(R"({"t":"ping"})");  // the oldest pairing, but used last
      REQUIRE(!w.waitFor("\"t\":\"pong\"").empty());
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(100));  // its socket is gone: only lastUsed protects it
    f.advance(2000);
    const std::string ninth = f.token();
    {
      Ws back(f.port(), tt);
      CHECK(!back.waitFor("\"ready\"").empty());  // still paired: the LRU idle token went instead
      Ws gone(f.port(), idle[0]);
      gone.pump(300);
      REQUIRE(!gone.closes.empty());
      CHECK(gone.closes[0] == 4001);
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(100));
    // every slot kept (trusted, or with an open socket): a new pairing is refused, nobody is evicted. Eight trusted
    // devices one after another (one loopback address holds at most 4 sockets), the last one still connected.
    std::vector<std::string> all = {tt};
    all.insert(all.end(), idle.begin() + 1, idle.end());
    all.push_back(ninth);
    REQUIRE(all.size() == 8);
    std::unique_ptr<Ws> last;
    for (std::size_t i = 0; i < all.size(); ++i) {
      f.advance(5000);  // the per-IP budget, the decision gap and the snap bucket refill
      auto s = std::make_unique<Ws>(f.port(), all[i]);
      liveDevice(f, *s);
      makeTrusted(f, *s, deviceOf(*s));
      if (i + 1 == all.size()) last = std::move(s);
    }
    f.advance(2000);
    const std::string body = "{\"code\":\"" + f.code() + "\"}";
    const std::string r = httpOnce(f.port(), "POST /api/pair HTTP/1.1\r\nHost: 127.0.0.1:8450\r\nContent-Type: "
                                             "application/json\r\nContent-Length: " + std::to_string(body.size())
                                                 + "\r\n\r\n" + body);
    CHECK(r.find("\"too-many-phones\"") != std::string::npos);
    last->pump(200);
    CHECK(last->closes.empty());
    CHECK(f.server.infoJson().find("\"paired\":8") != std::string::npos);
  }

  TEST_CASE("S2: an invisible character is no new name; every request listed; Allow needs the card's number") {
    V2Fixture f(true, v2::V2Limits{}, true);
    Ws ryan(f.port(), f.token());
    liveDevice(f, ryan, R"(,"name":"Ryan's iPhone")");
    Ws evil(f.port(), f.token());
    liveDevice(f, evil, "," "\"name\":\"Ryan's\xE2\x80\x8B iPhone\"");
    evil.send(R"({"t":"trust","want":true})");
    REQUIRE(!evil.waitFor("\"pending\":true").empty());
    f.advance(20);
    ryan.send(R"({"t":"trust","want":true})");
    REQUIRE(!ryan.waitFor("\"pending\":true").empty());
    const std::string info = f.server.infoJson();
    CHECK(info.find("\"name\":\"Ryan's iPhone #2\"") != std::string::npos);
    const auto rq = info.find("\"requests\":[");
    REQUIRE(rq != std::string::npos);
    CHECK(info.find("\"device\":\"d2\"", rq) != std::string::npos);
    CHECK(info.find("\"device\":\"d1\"", rq) != std::string::npos);
    CHECK(info.find("\"address\":\"127.0.0.1\"", rq) != std::string::npos);
    const int mine = lastCheck(ryan), theirs = lastCheck(evil);
    if (mine != theirs) CHECK_FALSE(f.server.allowDevice("d2", mine));  // the number Ryan sees can't allow d2
    CHECK(f.server.allowDevice("d1", mine));
    CHECK_FALSE(f.server.allowDevice("d2", theirs));  // a second click within 1 s
    f.advance(1000);
    CHECK(f.server.allowDevice("d2", theirs));
  }

  TEST_CASE("S3: one check number per device per session; Not now and expiry start a doubling cooldown") {
    v2::V2Limits lim;
    lim.trustPerSec = lim.trustBurst = 1000;  // this test is about the number and the cooldown, not the bucket
    lim.trustPendingMs = 10000;               // (the fake clock must stay inside the socket's 60 s idle limit)
    V2Fixture f(true, lim, true);
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    std::size_t at = 0;
    int first = -1;
    for (int i = 0; i < 20; ++i) {
      w.send(R"({"t":"trust","want":true})");
      const std::string p = w.waitFor("\"pending\":true", 1000, &at);
      REQUIRE(!p.empty());
      if (first < 0) first = lastCheck(w);
      CHECK(lastCheck(w) == first);
      w.send(R"({"t":"trust","want":false})");
    }
    w.send(R"({"t":"trust","want":true})");
    REQUIRE(!w.waitFor("\"pending\":true", 1000, &at).empty());
    REQUIRE(f.server.denyDevice("d1"));
    w.send(R"({"t":"trust","want":true})");
    CHECK(!w.waitFor("\"error\":\"wait\",\"waitSec\":30", 1000, &at).empty());
    CHECK(f.server.infoJson().find("\"pending\":null") != std::string::npos);
    f.advance(30000);
    w.send(R"({"t":"trust","want":true})");
    CHECK(!w.waitFor("\"pending\":true,\"check\":" + std::to_string(first), 1000, &at).empty());
    f.advance(lim.trustPendingMs);  // nobody answers: it expires, and the next cooldown is 60 s
    CHECK(!w.waitFor("\"pending\":false", 1000, &at).empty());
    w.send(R"({"t":"trust","want":true})");
    CHECK(!w.waitFor("\"waitSec\":60", 1000, &at).empty());
  }

  TEST_CASE("S4 / B2.7: a library nested past any parser bound still publishes, and a new device gets it") {
    std::string deep = "{\"t\":\"snap\",\"seq\":3,\"lib\":";
    for (int i = 0; i < 300; ++i) deep += "{\"a\":";
    deep += "1";
    for (int i = 0; i < 300; ++i) deep += "}";
    deep += ",\"inst\":[],\"ctl\":{}}";
    V2Fixture f;
    Ws w(f.port(), f.token());
    helloWithBase(w);
    REQUIRE(!f.pageWait("\"need\"").second.empty());
    CHECK(f.server.publishV2(deep));
    CHECK(!w.waitFor("\"t\":\"snap\",\"seq\":3").empty());
  }

  TEST_CASE("S5: Remove and Forget all always send bye with the reason, then close 4001 with it (one path)") {
    for (int k = 0; k < 25; ++k) {
      V2Fixture f;
      Ws w(f.port(), f.token());
      liveDevice(f, w);
      std::atomic<bool> stop{false};
      std::thread spin([&] {  // many server turns, so Remove lands anywhere in one
        while (!stop) {
          f.server.publishV2(R"({"t":"ctl","seq":1})");
          std::this_thread::sleep_for(std::chrono::microseconds(50));
        }
      });
      std::this_thread::sleep_for(std::chrono::microseconds(300 + (k * 37) % 900));
      REQUIRE(f.server.removeDevice("d1"));
      w.pump(300);
      stop = true;
      spin.join();
      INFO("round " << k);
      CHECK(w.count("{\"t\":\"bye\",\"reason\":\"removed\"}") == 1);
      REQUIRE(!w.closes.empty());
      CHECK(w.closes[0] == 4001);
      CHECK(w.closeWhy[0] == "removed");
    }
    V2Fixture f;
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    f.server.forgetAll();
    CHECK(!w.waitFor("{\"t\":\"bye\",\"reason\":\"forgotten\"}").empty());
    w.pump(200);
    REQUIRE(!w.closes.empty());
    CHECK(w.closes[0] == 4001);
    CHECK(w.closeWhy[0] == "forgotten");
  }

  TEST_CASE("S6: deviceTier is the tier now; Remove drops what the device had queued") {
    V2Fixture f;
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    CHECK(f.server.deviceTier("d1") == v2::Tier::Control);
    makeTrusted(f, w, "d1");
    CHECK(f.server.deviceTier("d1") == v2::Tier::Trusted);
    CHECK(f.server.setDeviceControl("d1"));
    CHECK(f.server.deviceTier("d1") == v2::Tier::Control);
    CHECK(f.server.removeDevice("d1"));
    CHECK(!f.server.deviceTier("d1"));
    CHECK(!f.server.deviceTier("d9"));
  }

  TEST_CASE("S8: a hello right after Forget all never registers the device (no welcome, bye, 4001)") {
    for (int k = 0; k < 20; ++k) {
      V2Fixture f;
      Ws w(f.port(), f.token());
      w.waitFor("\"ready\"");
      f.server.forgetAll();
      w.send(R"({"t":"hello","v":2})");
      w.pump(300);
      INFO("round " << k);
      CHECK(w.count("welcome") == 0);
      REQUIRE(!w.closes.empty());
      CHECK(w.closes[0] == 4001);
      CHECK(f.server.infoJson().find("\"devices\":[]") != std::string::npos);
    }
  }

  TEST_CASE("N1: a snapshot older than the ring's latest goes out with the later patches; a declined one not at all") {
    V2Fixture f;
    Ws w(f.port(), f.token());
    helloWithBase(w);
    REQUIRE(!f.pageWait("\"need\"").second.empty());
    for (int s = 1; s <= 3; ++s) {
      f.server.publishV2("{\"t\":\"patch\",\"seq\":" + std::to_string(s) + ",\"set\":[],\"del\":[]}");
    }
    f.server.publishV2(R"({"t":"ctl","seq":3,"x":1})");
    CHECK(f.server.publishV2(snapOf(1)));
    std::size_t at = 0;
    CHECK(!w.waitFor("\"t\":\"snap\",\"seq\":1", 2000, &at).empty());
    CHECK(!w.waitFor("\"t\":\"patch\",\"seq\":2", 2000, &at).empty());
    CHECK(!w.waitFor("\"t\":\"patch\",\"seq\":3", 2000, &at).empty());
    CHECK(!w.waitFor("\"t\":\"ctl\",\"seq\":3", 2000, &at).empty());
    // a new page's patches 1..300 (the ring keeps 256): a snapshot at 1 is no base, and nobody gets it
    f.server.clearState();
    Ws w2(f.port(), f.token());
    helloWithBase(w2);
    for (int s = 1; s <= 300; ++s) {
      f.server.publishV2("{\"t\":\"patch\",\"seq\":" + std::to_string(s) + ",\"set\":[],\"del\":[]}");
    }
    CHECK_FALSE(f.server.publishV2(snapOf(1)));
    w2.pump(300);
    CHECK(w2.count("\"t\":\"snap\"") == 0);
  }

  TEST_CASE("N2 / N3: no state yet is locked for control; the page gets the message as the gate parsed it") {
    V2Fixture f;
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    w.send(R"({"t":"cmd","id":"c1","cmd":"nextSong","x":"A","x":"B"})");
    const auto m = f.pageWait("\"c1\"");
    CHECK(m.second == R"({"t":"cmd","id":"c1","cmd":"nextSong","x":"B"})");
    f.server.clearState();  // a reloaded Mac page: its Lock is not known yet
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    w.send(R"({"t":"cmd","id":"c2","cmd":"nextSong"})");
    CHECK(!w.waitFor("\"c2\",\"ok\":false,\"error\":\"locked\"").empty());
    w.send(R"({"t":"cmd","id":"c3","cmd":"panic"})");
    CHECK(!f.pageWait("\"c3\"").second.empty());
  }
}

// ---- busv2-review round 2 (REVIEW-2.md; PoCs in /home/claude/scratch/busv2-review/round2/poc2.cpp)

namespace {
bool canDial(std::uint16_t port, const char *from) {
  const int fd = dial(port, from);
  if (fd < 0) return false;
  close(fd);
  return true;
}
std::string pairBody(V2Fixture &f) {
  const std::string body = "{\"code\":\"" + f.code() + "\"}";
  return "POST /api/pair HTTP/1.1\r\nHost: 127.0.0.1:8450\r\nContent-Type: application/json\r\nContent-Length: "
         + std::to_string(body.size()) + "\r\n\r\n" + body;
}
}  // namespace

TEST_SUITE("hostkit-remote-v2-review2") {
  TEST_CASE("S2-1: basic-page tokens never lock pairing out; Settings lists them and Removes them") {
    V2Fixture f(true, v2::V2Limits{}, true);
    if (!canDial(f.port(), "127.0.0.2") || !canDial(f.port(), "127.0.0.3")) {
      MESSAGE("no 127.0.0.2 / 127.0.0.3 here: skipped");
      return;
    }
    std::vector<std::unique_ptr<Ws>> held;
    const char *ips[] = {"127.0.0.2", "127.0.0.3"};
    for (int i = 0; i < 8; ++i) {  // 8 pairings holding v1 WebSockets, no hello (4 sockets per address)
      f.advance(1000);
      const char *ip = ips[i / 4];
      held.push_back(std::make_unique<Ws>(f.port(), f.token(ip), ip));
      REQUIRE(!held.back()->waitFor("\"ready\"").empty());
    }
    const std::string info = f.server.infoJson();
    CHECK(info.find("\"devices\":[]") != std::string::npos);
    const auto b = info.find("\"basic\":[");
    REQUIRE(b != std::string::npos);
    CHECK(info.find("{\"id\":\"p1\",\"address\":\"127.0.0.2\"", b) != std::string::npos);
    CHECK(info.find("{\"id\":\"p8\",\"address\":\"127.0.0.3\"", b) != std::string::npos);
    // Ryan's phone pairs: the least recently used basic token goes (D45), its socket closes 4001
    f.advance(1000);
    const std::string r = httpOnce(f.port(), pairBody(f));
    CHECK(r.find("{\"token\":\"") != std::string::npos);
    held[0]->pump(300);
    REQUIRE(!held[0]->closes.empty());
    CHECK(held[0]->closes[0] == 4001);
    // Settings › Remote › Remove on a basic pairing
    CHECK(f.server.removePairing("p2"));
    CHECK_FALSE(f.server.removePairing("p2"));
    held[1]->pump(300);
    REQUIRE(!held[1]->closes.empty());
    CHECK(held[1]->closes[0] == 4001);
    CHECK(f.server.infoJson().find("{\"id\":\"p2\"") == std::string::npos);
    // a basic pairing that says hello becomes a listed device and leaves "basic"
    f.advance(5000);
    held[2]->send(R"({"t":"hello","v":2,"name":"Band phone"})");
    REQUIRE(!held[2]->waitFor("\"welcome\"").empty());
    const std::string after = f.server.infoJson();
    CHECK(after.find("\"name\":\"Band phone\"") != std::string::npos);
    CHECK(after.find("{\"id\":\"p3\"") == std::string::npos);
  }

  TEST_CASE("S2-2 / N2-7: act panic is PANIC: past a full in-flight cap and the op bucket, ahead of queued ops") {
    v2::V2Limits lim;
    lim.inflightMax = 4;
    lim.opBurst = 6;
    lim.opPerSec = 1;
    V2Fixture f(true, lim, true);
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    makeTrusted(f, w, "d1");
    for (int i = 0; i < 6; ++i) {
      w.send("{\"t\":\"op\",\"id\":\"o" + std::to_string(i) + "\",\"op\":\"set\",\"path\":\"songs.a.n\",\"value\":1}");
    }
    CHECK(!w.waitFor("\"o5\",\"ok\":false,\"error\":\"rate-limited\"").empty());  // the cap is full; so is the bucket
    CHECK(f.pageCount("\"op\":\"set\"") == 4);
    w.send(R"({"t":"act","id":"ap","fn":"panic","args":[]})");
    w.send(R"({"t":"act","fn":"panic"})");  // no id: PANIC goes anyway
    w.send(R"({"t":"cmd","id":"cp","cmd":"panic"})");
    CHECK(!f.pageWait("\"ap\"").second.empty());
    CHECK(!f.pageWait("\"cp\"").second.empty());
    CHECK(f.pageCount("\"fn\":\"panic\"") == 2);
    w.send(R"({"t":"act","id":"ap2","fn":"panic","args":[1]})");  // with arguments it is an ordinary act
    CHECK(!w.waitFor("\"ap2\",\"ok\":false,\"error\":\"rate-limited\"").empty());
    // a PANIC sent behind queued ops reaches the page first (one write, one server turn)
    REQUIRE(f.server.replyV2("d1", R"({"t":"ack","id":"o0","ok":true})"));
    REQUIRE(f.server.replyV2("d1", R"({"t":"ack","id":"o1","ok":true})"));
    f.advance(4000);  // the op bucket: 4 more
    std::string burst = frame(R"({"t":"op","id":"q1","op":"set","path":"songs.a.n","value":1})")
                        + frame(R"({"t":"op","id":"q2","op":"set","path":"songs.a.n","value":1})")
                        + frame(R"({"t":"cmd","id":"cq","cmd":"panic"})");
    sendAll(w.fd, burst);
    std::size_t at = 0;
    REQUIRE(!f.pageWait("\"cq\"", 2000, &at).second.empty());
    std::lock_guard<std::mutex> g(f.mu);
    std::size_t iq = 0, ic = 0;
    for (std::size_t i = 0; i < f.page.size(); ++i) {
      if (f.page[i].second.find("\"q1\"") != std::string::npos) iq = i;
      if (f.page[i].second.find("\"cq\"") != std::string::npos) ic = i;
    }
    REQUIRE(iq > 0);
    CHECK(ic < iq);
  }

  TEST_CASE("S2-3: a free catch-up counts the ctl: hellos with have=latest don't re-send a big ctl each time") {
    V2Fixture f(true, v2::V2Limits{}, true);
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    REQUIRE(f.server.publishV2("{\"t\":\"ctl\",\"seq\":1,\"big\":\"" + std::string(200000, 'c') + "\"}"));
    REQUIRE(!w.waitFor("\"t\":\"ctl\"").empty());
    const std::size_t before = w.count("\"t\":\"ctl\"");
    for (int i = 0; i < 50; ++i) {
      w.send(R"({"t":"hello","v":2,"have":1})");
      if (i % 10 == 9) w.pump(10);
    }
    w.pump(300);
    // fix 8 / views review S8: a big catch-up costs the cached bucket (burst 3, then 1 per 2 s), not one per hello
    const auto burst = static_cast<std::size_t>(v2::V2Limits{}.cachedBurst);
    CHECK(w.count("\"t\":\"ctl\"") - before == burst);
    f.advance(5000);
    w.pump(300);
    CHECK(w.count("\"t\":\"ctl\"") - before == burst + 1);  // one deferred base, then nothing
    // a small ctl: the catch-up stays free
    REQUIRE(f.server.publishV2(R"({"t":"ctl","seq":1,"x":1})"));
    w.pump(100);
    const std::size_t small = w.count("\"t\":\"ctl\"");
    w.send(R"({"t":"hello","v":2,"have":1})");
    w.pump(300);
    CHECK(w.count("\"t\":\"ctl\"") == small + 1);
    // the baseline song is a trusted get (remote-host serves it), not in the ctl
    w.send(R"({"t":"get","id":"b1","what":"baseline"})");
    CHECK(!w.waitFor("\"b1\",\"ok\":false,\"error\":\"not-trusted\"").empty());
  }

  TEST_CASE("N2-1: PANIC is never lost to the phone's own per-IP budget (v2 and v1)") {
    V2Fixture f(true, v2::V2Limits{}, true);
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    for (int i = 0; i < 70; ++i) {
      w.send(std::string(R"({"t":"sub","meters":{"out":)") + (i % 2 ? "true" : "false") + "}}");
      if (i % 10 == 9) w.pump(5);
    }
    w.send(R"({"t":"cmd","id":"p1","cmd":"panic"})");
    CHECK(!f.pageWait("\"p1\"").second.empty());
    w.pump(200);
    CHECK(w.closes.empty());
    // v1: the budget spent on HTTP (a polling page), then PANIC on the WebSocket still goes; anything else closes
    V2Fixture g(true, v2::V2Limits{}, true);
    Ws v(g.port(), g.token());
    REQUIRE(!v.waitFor("\"ready\"").empty());
    for (int i = 0; i < 60; ++i) httpOnce(g.port(), "GET /favicon.ico HTTP/1.1\r\nHost: 127.0.0.1:8450\r\n\r\n");
    v.send(R"({"cmd":"panic","id":"v1"})");
    CHECK(!v.waitFor("\"id\":\"v1\",\"ok\":true").empty());
    {
      std::lock_guard<std::mutex> lk(g.mu);
      CHECK(std::any_of(g.busCommands.begin(), g.busCommands.end(),
                        [](const std::string &c) { return c.find("\"panic\"") != std::string::npos; }));
    }
    v.send(R"({"cmd":"nextSong","id":"v2"})");
    v.pump(300);
    REQUIRE(!v.closes.empty());
    CHECK(v.closes[0] == 1008);
  }

  TEST_CASE("N2-7: library-sized ops have their own bucket (4, then 2/s); small ones are not held back by it") {
    V2Fixture f(true, relaxed(), true);
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    makeTrusted(f, w, "d1");
    for (int i = 0; i < 10; ++i) {
      w.send("{\"t\":\"op\",\"id\":\"h" + std::to_string(i) + "\",\"op\":\"duplicateSong\",\"args\":[\"a\"]}");
    }
    CHECK(!w.waitFor("\"h9\",\"ok\":false,\"error\":\"rate-limited\"").empty());
    CHECK(f.pageCount("duplicateSong") == 4);
    w.send(R"({"t":"act","id":"k1","fn":"keepTrial","args":[]})");
    CHECK(!w.waitFor("\"k1\",\"ok\":false,\"error\":\"rate-limited\"").empty());
    w.send(R"({"t":"op","id":"s1","op":"set","path":"songs.a.name","value":"x"})");
    CHECK(!f.pageWait("\"s1\"").second.empty());
    f.advance(1000);
    for (int i = 10; i < 14; ++i) {
      w.send("{\"t\":\"op\",\"id\":\"h" + std::to_string(i) + "\",\"op\":\"addSong\",\"args\":[null,{}]}");
    }
    CHECK(!w.waitFor("\"h13\",\"ok\":false,\"error\":\"rate-limited\"").empty());
    CHECK(f.pageCount("\"addSong\"") == 2);
  }

  TEST_CASE("N2-8: a page that answers nothing never gets more than the cap, across expiries; a new page resets") {
    V2Fixture f(true, relaxed(), true);
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    makeTrusted(f, w, "d1");
    auto ops = [&](int from, int to) {
      for (int i = from; i < to; ++i) {
        w.send("{\"t\":\"op\",\"id\":\"o" + std::to_string(i)
               + "\",\"op\":\"set\",\"path\":\"songs.a.n\",\"value\":1}");
        if (i % 10 == 9) w.pump(5);
      }
      w.pump(200);
    };
    ops(0, 40);
    CHECK(f.pageCount("\"op\":\"set\"") == 32);
    f.advance(10001);
    ops(40, 80);
    f.advance(10001);
    ops(80, 120);
    CHECK(f.pageCount("\"op\":\"set\"") == 32);
    f.server.clearState();  // a new page will answer nothing the old one was given
    f.server.publishState(busState(false));
    ops(120, 130);
    CHECK(f.pageCount("\"op\":\"set\"") == 42);
  }

  TEST_CASE("N2-6: a snap / patch without its head is refused, and the page is told once") {
    V2Fixture f;
    CHECK_FALSE(f.server.publishV2(R"({"seq":1,"t":"snap","lib":{}})"));
    CHECK_FALSE(f.server.publishV2(R"({"seq":2,"t":"patch","set":[]})"));
    CHECK(!f.pageWait("\"t\":\"refused\"").second.empty());
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    CHECK(f.pageCount("\"refused\"") == 1);
  }
}

// ---- busv2-review round 3 (REVIEW-3.md; PoCs in /home/claude/scratch/busv2-review/round3/poc3.cpp)

TEST_SUITE("hostkit-remote-v2-review3") {
  TEST_CASE("S3-1: PANIC, cmd or act, reaches the page from every tier, under every Lock; other acts stay trusted") {
    V2Fixture f(true, relaxed(), true);
    Ws c(f.port(), f.token());
    liveDevice(f, c);
    Ws t(f.port(), f.token());
    liveDevice(f, t);
    makeTrusted(f, t, "d2");
    struct Lock {
      const char *name;
      bool perform, screen, noState;
    };
    const Lock locks[] = {{"none", false, false, false}, {"perform", true, false, false},
                          {"screen", false, true, false}, {"no-state", false, false, true}};
    int n = 0;
    for (const Lock &l : locks) {
      if (l.noState) f.server.clearState();
      else f.server.publishState(busState(l.perform));
      f.server.setScreenLocked(l.screen);
      f.advance(3000);  // the panic buckets refill
      for (Ws *w : {&c, &t}) {
        const std::string tag = std::string(l.name) + (w == &c ? "-c" : "-t") + std::to_string(n++);
        w->send("{\"t\":\"act\",\"id\":\"a" + tag + "\",\"fn\":\"panic\",\"args\":[]}");
        w->send("{\"t\":\"act\",\"id\":\"b" + tag + "\",\"fn\":\"panic\"}");
        w->send("{\"t\":\"cmd\",\"id\":\"k" + tag + "\",\"cmd\":\"panic\"}");
        for (const char *p : {"a", "b", "k"}) {
          INFO(p << tag);
          CHECK(!f.pageWait("\"" + std::string(p) + tag + "\"").second.empty());
        }
      }
      INFO(l.name);
      c.send(R"({"t":"act","id":"g1","fn":"panic","args":[1]})");  // not PANIC: an act, trusted-only
      CHECK(!c.waitFor("\"g1\",\"ok\":false,\"error\":\"not-trusted\"").empty());
      c.texts.clear();
    }
  }

  TEST_CASE("S3-2: a drone / click / GO queued before a PANIC is followed by PANIC again") {
    V2Fixture f(true, relaxed(), true);
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    makeTrusted(f, w, "d1");
    sendAll(w.fd, frame(R"({"t":"cmd","id":"c1","cmd":"droneOn"})")
                      + frame(R"({"t":"act","id":"c2","fn":"startClick","args":[]})")
                      + frame(R"({"t":"cmd","id":"c3","cmd":"panic"})"));
    REQUIRE(!f.pageWait("\"c2\"").second.empty());
    std::this_thread::sleep_for(std::chrono::milliseconds(100));
    std::vector<std::string> order;
    {
      std::lock_guard<std::mutex> g(f.mu);
      for (const auto &p : f.page) {
        if (p.first == "{\"device\":null}") continue;
        if (p.second.find("droneOn") != std::string::npos) order.push_back("c1");
        else if (p.second.find("startClick") != std::string::npos) order.push_back("c2");
        else if (p.second.find("\"c3\"") != std::string::npos) order.push_back("c3");
        else if (p.second == R"({"t":"cmd","cmd":"panic"})") order.push_back("panic-again");
      }
    }
    // one write is one server turn on loopback: PANIC first, the queue in order, PANIC again after it
    CHECK(order == std::vector<std::string>{"c3", "c1", "c2", "panic-again"});
    // a PANIC with nothing queued before it goes once
    w.send(R"({"t":"cmd","id":"c4","cmd":"panic"})");
    REQUIRE(!f.pageWait("\"c4\"").second.empty());
    std::this_thread::sleep_for(std::chrono::milliseconds(100));
    CHECK(f.pageCount(R"({"t":"cmd","cmd":"panic"})") == 1);
  }

  TEST_CASE("S3-3: song-changing acts share the heavy bucket (4, then 2/s)") {
    V2Fixture f(true, relaxed(), true);
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    makeTrusted(f, w, "d1");
    const char *fns[] = {"selectSong", "cueSong", "go", "nextSong", "prevSong", "cueNext", "cuePrev"};
    for (int i = 0; i < 7; ++i) {
      w.send("{\"t\":\"act\",\"id\":\"s" + std::to_string(i) + "\",\"fn\":\"" + fns[i] + "\",\"args\":[]}");
    }
    CHECK(!w.waitFor("\"s6\",\"ok\":false,\"error\":\"rate-limited\"").empty());
    w.pump(100);
    CHECK(w.count("\"error\":\"rate-limited\"") == 3);
  }

  TEST_CASE("N3-1: over the per-IP budget a v2 hello carrying cmd:panic does not ride the v1 PANIC allowance") {
    V2Fixture f(true, v2::V2Limits{}, true);
    Ws v(f.port(), f.token());
    REQUIRE(!v.waitFor("\"ready\"").empty());
    for (int i = 0; i < 60; ++i) httpOnce(f.port(), "GET /favicon.ico HTTP/1.1\r\nHost: 127.0.0.1:8450\r\n\r\n");
    v.send(R"({"t":"hello","v":2,"cmd":"panic"})");
    v.pump(300);
    CHECK(v.count("welcome") == 0);
    REQUIRE(!v.closes.empty());
    CHECK(v.closes[0] == 1008);
  }

  TEST_CASE("N3-3: the page gets a canonical PANIC, never the fields sent with it") {
    V2Fixture f;
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    w.send(R"({"t":"act","id":"x1","fn":"panic","args":[],"op":"set","path":"songs.a.name","value":"smuggled"})");
    w.send(R"({"t":"cmd","id":"x2","cmd":"panic","pad":"zzzz"})");
    CHECK(f.pageWait("\"x1\"").second == R"({"t":"act","id":"x1","fn":"panic","args":[]})");
    CHECK(f.pageWait("\"x2\"").second == R"({"t":"cmd","id":"x2","cmd":"panic"})");
    CHECK(f.pageCount("smuggled") == 0);
  }

  TEST_CASE("N3-4: with all 16 slots held by paired sockets, a trusted device's reconnect still gets in") {
    V2Fixture f(true, relaxed(), true);
    const char *ips[] = {"127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.5", "127.0.0.6", "127.0.0.7"};
    for (const char *ip : ips) {
      if (!canDial(f.port(), ip)) {
        MESSAGE("no " << ip << ": skipped");
        return;
      }
    }
    const std::string tt = f.token("127.0.0.6");
    {
      Ws r(f.port(), tt, "127.0.0.6");
      liveDevice(f, r, R"(,"name":"Ryan's iPhone")");
      makeTrusted(f, r, "d1");
    }
    std::vector<std::string> toks;
    for (int i = 0; i < 7; ++i) toks.push_back(f.token(ips[i % 4]));
    std::vector<std::unique_ptr<Ws>> held;
    for (int i = 0; i < 16; ++i) {
      f.advance(100);
      held.push_back(std::make_unique<Ws>(f.port(), toks[i % 7], ips[i / 4]));
      REQUIRE(!held.back()->waitFor("\"ready\"").empty());
    }
    // someone else from a fifth address: no room, closed with no reply (as before)
    const int fd = dial(f.port(), "127.0.0.7");
    REQUIRE(fd >= 0);
    sendAll(fd, "GET /api/state HTTP/1.1\r\nHost: 127.0.0.1:8450\r\n\r\n");
    char buf[64];
    pollfd p{fd, POLLIN, 0};
    const bool replied = poll(&p, 1, 500) > 0 && recv(fd, buf, sizeof buf, 0) > 0;
    close(fd);
    CHECK_FALSE(replied);
    // Ryan's trusted phone reconnects: it gets in, and the oldest control socket makes room (1013)
    f.advance(5000);
    Ws back(f.port(), tt, "127.0.0.6");
    CHECK(!back.waitFor("\"ready\"").empty());
    back.send(R"({"t":"hello","v":2})");
    const std::string wel = back.waitFor("\"welcome\"");
    CHECK(wel.find("\"tier\":\"trusted\"") != std::string::npos);
    held[0]->pump(300);
    REQUIRE(!held[0]->closes.empty());
    CHECK(held[0]->closes[0] == 1013);
    int open = 0;
    for (auto &h : held) {
      h->pump(10);
      open += h->closes.empty() ? 1 : 0;
    }
    CHECK(open == 15);
  }
}

// ---- busv2-review round 4 (REVIEW-4.md; PoCs in /home/claude/scratch/busv2-review/round4/poc4.cpp)

TEST_SUITE("hostkit-remote-v2-review4") {
  TEST_CASE("S4-1: cmd nextSong / prevSong take the heavy bucket at both tiers; snapshot steps don't") {
    V2Fixture f(true, relaxed(), true);
    Ws c(f.port(), f.token());
    liveDevice(f, c);
    Ws t(f.port(), f.token());
    liveDevice(f, t);
    makeTrusted(f, t, "d2");
    for (Ws *w : {&c, &t}) {
      const std::string tag = w == &c ? "c" : "t";
      for (int i = 0; i < 10; ++i) {
        w->send("{\"t\":\"cmd\",\"id\":\"" + tag + "n" + std::to_string(i) + "\",\"cmd\":\""
                + (i % 2 ? "prevSong" : "nextSong") + "\"}");
      }
      CHECK(!w->waitFor("\"" + tag + "n9\",\"ok\":false,\"error\":\"rate-limited\"").empty());
      w->pump(100);
      CHECK(w->count("\"error\":\"rate-limited\"") == 6);  // 4 of 10 (the act forms share this bucket)
      w->send("{\"t\":\"act\",\"id\":\"" + tag + "a\",\"fn\":\"go\",\"args\":[]}");
    }
    CHECK(!t.waitFor("\"ta\",\"ok\":false,\"error\":\"rate-limited\"").empty());
    CHECK(f.pageCount("Song\"}") == 8);
    for (int i = 0; i < 10; ++i) {
      c.send("{\"t\":\"cmd\",\"id\":\"s" + std::to_string(i) + "\",\"cmd\":\"nextSnapshot\"}");
    }
    CHECK(!f.pageWait("\"s9\"").second.empty());
    f.advance(1000);  // 2 more a second
    c.send(R"({"t":"cmd","id":"late1","cmd":"nextSong"})");
    c.send(R"({"t":"cmd","id":"late2","cmd":"nextSong"})");
    c.send(R"({"t":"cmd","id":"late3","cmd":"nextSong"})");
    CHECK(!c.waitFor("\"late3\",\"ok\":false,\"error\":\"rate-limited\"").empty());
    CHECK(!f.pageWait("\"late2\"").second.empty());
  }

  TEST_CASE("N4-2: PANICs past their bucket still leave a PANIC last (12 drone / PANIC pairs in one write)") {
    V2Fixture f(true, relaxed(), true);
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    std::string burst;
    for (int i = 0; i < 12; ++i) {
      burst += frame("{\"t\":\"cmd\",\"id\":\"d" + std::to_string(i) + "\",\"cmd\":\"droneOn\"}");
      burst += frame("{\"t\":\"cmd\",\"id\":\"p" + std::to_string(i) + "\",\"cmd\":\"panic\"}");
    }
    sendAll(w.fd, burst);
    REQUIRE(!f.pageWait("\"d11\"").second.empty());
    w.pump(200);
    CHECK(w.count("\"error\":\"rate-limited\"") == 2);  // PANIC's burst is 10
    std::lock_guard<std::mutex> g(f.mu);
    std::string last;
    for (const auto &p : f.page) {
      if (p.first.find("\"device\":\"d1\"") != std::string::npos) last = p.second;
    }
    CHECK(last == R"({"t":"cmd","cmd":"panic"})");
  }

  TEST_CASE("N4-1: an overflow connection is only for a WebSocket: HTTP gets 503, a silent one closes at 1.5 s") {
    V2Fixture f(true, relaxed(), true);
    const char *ips[] = {"127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.5", "127.0.0.6"};
    for (const char *ip : ips) {
      if (!canDial(f.port(), ip)) {
        MESSAGE("no " << ip << ": skipped");
        return;
      }
    }
    const std::string tt = f.token("127.0.0.6");
    {
      Ws r(f.port(), tt, "127.0.0.6");
      liveDevice(f, r);
      makeTrusted(f, r, "d1");
    }
    std::vector<std::string> toks;
    for (int i = 0; i < 7; ++i) toks.push_back(f.token(ips[i % 4]));
    std::vector<std::unique_ptr<Ws>> held;
    for (int i = 0; i < 16; ++i) {
      f.advance(100);
      held.push_back(std::make_unique<Ws>(f.port(), toks[i % 7], ips[i / 4]));
      REQUIRE(!held.back()->waitFor("\"ready\"").empty());
    }
    f.advance(5000);
    const std::string r = httpOnce(f.port(), "GET /api/state HTTP/1.1\r\nHost: 127.0.0.1:8450\r\n\r\n", "127.0.0.6");
    CHECK(r.rfind("HTTP/1.1 503", 0) == 0);
    const int fd = dial(f.port(), "127.0.0.6");  // connected, says nothing
    REQUIRE(fd >= 0);
    std::this_thread::sleep_for(std::chrono::milliseconds(100));
    f.advance(2000);
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    char b[16];
    pollfd p{fd, POLLIN, 0};
    REQUIRE(poll(&p, 1, 1000) > 0);
    CHECK(recv(fd, b, sizeof b, 0) == 0);  // closed
    close(fd);
    int open = 0;
    for (auto &h : held) {
      h->pump(10);
      open += h->closes.empty() ? 1 : 0;
    }
    CHECK(open == 16);  // nobody was pushed out for it
  }
}

// ---- round 5 (REVIEW-5, static route and page core): B5-1 slot squatting by unpaired static sockets (the
// reviewer's poc5 "B" as a test, its three modes), S5-1 the end reason kept for the service, N5-4 the trusted idle
// limit, B5-2 the session in `from`.
namespace {
bool canBind(const char *ip) {
  const int fd = socket(AF_INET, SOCK_STREAM, 0);
  sockaddr_in s{};
  s.sin_family = AF_INET;
  inet_pton(AF_INET, ip, &s.sin_addr);
  const bool ok = bind(fd, reinterpret_cast<sockaddr *>(&s), sizeof s) == 0;
  close(fd);
  return ok;
}
/** A temporary app/ with a small module and a 6 MB one (past any kernel send buffer: tcp_wmem tops at 4 MB). */
struct SmallApp {
  std::string base, app;
  SmallApp() {
    char tmpl[] = "/tmp/rig-r5-XXXXXX";
    const char *d = mkdtemp(tmpl);
    REQUIRE(d != nullptr);
    base = d;
    app = base + "/app";
    for (const char *sub : {"", "/js", "/remote", "/remote/full"}) REQUIRE(mkdir((app + sub).c_str(), 0755) == 0);
    std::ofstream(app + "/js/store.js") << "export const store = 1;\n";
    std::ofstream big(app + "/js/huge6.js", std::ios::binary);
    for (std::size_t i = 0; i < (6u << 20) / 64; ++i) big << std::string(63, 'a' + static_cast<char>(i % 26)) << '\n';
  }
  ~SmallApp() {
    const std::string cmd = "rm -rf '" + base + "'";
    [[maybe_unused]] int rc = std::system(cmd.c_str());
  }
};
#if defined(_WIN32)
/** A connection made with it set has the segments of an ordinary network (1460 bytes) if Windows does that inside one
 *  machine; `gSegment` is what came of it. The loopback's own are 64 KB, and its receiver asks for more in such steps. */
bool gWifiSegments = false;
int gSegment = 0;
/** Threads that dial thousands of times a second (round 7's squatters, some 130 000 connections in one run) may run out of
 *  local ports or find the door shut for a moment: they try again. A phone's own dial never does: that one must work. */
thread_local bool gFlooding = false;
std::atomic<int> gRefused{0}, gRefusedWhy{0};
#endif
int dialBuf(std::uint16_t port, const char *from, int rcvbuf) {
#if defined(_WIN32)
  for (int tries = 0; gFlooding && tries < 200; ++tries) {
    sockaddr_in s{}, a{};
    s.sin_family = a.sin_family = AF_INET;
    inet_pton(AF_INET, from, &s.sin_addr);
    a.sin_port = htons(port);
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    const int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd >= 0 && bind(fd, reinterpret_cast<sockaddr *>(&s), sizeof s) == 0 && connect(fd, reinterpret_cast<sockaddr *>(&a), sizeof a) == 0)
      return fd;
    gRefusedWhy = WSAGetLastError();
    ++gRefused;
    close(fd);
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
  }
#endif
  const int fd = socket(AF_INET, SOCK_STREAM, 0);
#if defined(_WIN32)
  if (gWifiSegments) {
    const int mtu = 1500, mss = 1460;
    setsockopt(fd, IPPROTO_IP, IP_USER_MTU, &mtu, sizeof mtu);
    setsockopt(fd, IPPROTO_TCP, TCP_MAXSEG, &mss, sizeof mss);
  }
#endif
  if (rcvbuf) setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &rcvbuf, sizeof rcvbuf);
  sockaddr_in s{};
  s.sin_family = AF_INET;
  inet_pton(AF_INET, from, &s.sin_addr);
  REQUIRE(bind(fd, reinterpret_cast<sockaddr *>(&s), sizeof s) == 0);
  sockaddr_in a{};
  a.sin_family = AF_INET;
  a.sin_port = htons(port);
  a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  const bool in = connect(fd, reinterpret_cast<sockaddr *>(&a), sizeof a) == 0;
#if defined(_WIN32)
  if (!in) MESSAGE("connect from " << std::string(from) << ": Windows error " << WSAGetLastError());
#endif
  REQUIRE(in);
#if defined(_WIN32)
  if (gWifiSegments) {
    int len = sizeof gSegment;
    getsockopt(static_cast<SOCKET>(fd), IPPROTO_TCP, TCP_MAXSEG, reinterpret_cast<char *>(&gSegment), &len);
  }
#endif
  return fd;
}
/** This thread is a squatter (see gFlooding). */
void flooding() {
#if defined(_WIN32)
  gFlooding = true;
#endif
}
std::string staticGet(const std::string &path, const char *ver = "HTTP/1.1") {
  return "GET " + path + " " + ver + "\r\nHost: 127.0.0.1:8450\r\n\r\n";
}
/** Read one kept-alive response (head + Content-Length). */
std::string oneResponse(int fd, int ms = 2000) {
  std::string out;
  const std::int64_t end = msNow() + ms;
  char buf[8192];
  while (msNow() < end) {
    const auto h = out.find("\r\n\r\n");
    if (h != std::string::npos) {
      const auto cl = out.find("Content-Length: ");
      if (cl != std::string::npos && out.size() >= h + 4 + std::stoull(out.substr(cl + 16))) break;
    }
    pollfd p{fd, POLLIN, 0};
    if (poll(&p, 1, 20) <= 0) continue;
    const ssize_t n = recv(fd, buf, sizeof buf, 0);
    if (n <= 0) break;
    out.append(buf, static_cast<std::size_t>(n));
  }
  return out;
}
const char *kAttackers[] = {"127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.5"};
}  // namespace

TEST_SUITE("hostkit-remote-round5") {
  TEST_CASE("B5-1: 4 addresses × 6 unpaired static sockets (partial next request / mid-file / HTTP 1.0) can't keep "
            "out a new pairing, a v1 reconnect with PANIC or a v2 reconnect with PANIC") {
    for (const char *ip : kAttackers) {
      if (!canBind(ip)) {
        MESSAGE("no " << ip << ": skipped");
        return;
      }
    }
    SmallApp a;
    for (int mode = 0; mode < 3; ++mode) {
      CAPTURE(mode);
      V2Fixture f(true, relaxed(), false, a.app);
      REQUIRE(f.server.fullOn());
      const std::string v1tok = f.token(), v2tok = f.token();
      std::vector<int> fds;
      for (int i = 0; i < 24; ++i) {
        const char *ip = kAttackers[i / 6];
        if (mode == 0) {  // a small file with keep-alive, then one byte of the next request (poc5 mode 0)
          const int fd = dialBuf(f.port(), ip, 0);
          sendAll(fd, staticGet("/v/b1/js/store.js"));
          oneResponse(fd, 500);
          sendAll(fd, "G");
          fds.push_back(fd);
        } else {  // a 6 MB file into a 1 KB window, never read; mode 2 as HTTP/1.0 (closing after it)
          const int fd = dialBuf(f.port(), ip, 1024);
          sendAll(fd, staticGet("/v/b1/js/huge6.js", mode == 1 ? "HTTP/1.1" : "HTTP/1.0"));
          fds.push_back(fd);
        }
      }
      // round 6 S6-1: a response's first second counts as healthy (never forced out); past it, a reader that moves
      // nothing is a drip and evictable
      std::this_thread::sleep_for(std::chrono::milliseconds(300 + Server::kHealthyGraceMs));
      // a phone pairing gets in at once (its POST is answered)
      std::int64_t t0 = msNow();
      const std::string tok = pairToken(f.port(), f.code());
      CHECK(tok.size() == 32);
      CHECK(msNow() - t0 < 1500);
      // a basic page reconnecting (v1 WebSocket) sends PANIC: it reaches the bus
      t0 = msNow();
      {
        Ws w(f.port(), v1tok);
        CHECK(!w.waitFor("\"ready\"", 1500).empty());
        w.send(R"({"cmd":"panic","id":"p1"})");
        CHECK(!w.waitFor("\"id\":\"p1\",\"ok\":true", 1500).empty());
      }
      CHECK(msNow() - t0 < 2500);
      // a full page reconnecting (v2) sends PANIC: it reaches the page
      t0 = msNow();
      {
        Ws w(f.port(), v2tok);
        w.waitFor("\"ready\"", 1500);
        w.send(R"({"t":"hello","v":2,"name":"Phone"})");
        CHECK(!w.waitFor("\"welcome\"", 1500).empty());
        w.send(R"({"t":"cmd","id":"x1","cmd":"panic"})");
        CHECK(!f.pageWait("\"cmd\":\"panic\"", 1500).first.empty());
      }
      CHECK(msNow() - t0 < 2500);
      // fairness (N5-3): no attacker address holds more than its share of the unpaired room any more
      for (int fd : fds) close(fd);
    }
  }

  TEST_CASE("B5-1: a kept-alive socket's partial next request must be whole within 3 s; v2 on weakens no v1 limit") {
    SmallApp a;
    V2Fixture f(true, relaxed(), false, a.app);
    const int fd = dialBuf(f.port(), "127.0.0.1", 0);
    sendAll(fd, staticGet("/v/b1/js/store.js"));
    CHECK(oneResponse(fd).find("200 OK") != std::string::npos);
    sendAll(fd, "GET /v/b1/js/st");  // and nothing more
    const std::int64_t t0 = msNow();
    char b[64];
    for (;;) {
      pollfd p{fd, POLLIN, 0};
      if (poll(&p, 1, 50) > 0 && recv(fd, b, sizeof b, 0) <= 0) break;
      if (msNow() - t0 > 6000) break;
    }
    const std::int64_t took = msNow() - t0;
    CHECK(took >= 2800);
    CHECK(took < 4500);  // kFirstByteMs (3 s), not httpMs (15 s)
    close(fd);
    CHECK(Server::kMaxUnpairedFull <= Server::kMaxClients);  // never more unpaired room than v1's whole server
    CHECK(Server::kMaxUnpairedPerIpFull <= Server::kMaxClientsPerIp);
  }

  TEST_CASE("S5-1: a token removed (or forgotten) while its phone slept is told why when it comes back") {
    V2Fixture f;
    const std::string t1 = f.token();
    const std::string info = f.server.infoJson();
    const auto bi = info.find("\"basic\":[{\"id\":\"");
    REQUIRE(bi != std::string::npos);
    REQUIRE(f.server.removePairing(info.substr(bi + 16, info.find('"', bi + 16) - bi - 16)));
    std::this_thread::sleep_for(std::chrono::milliseconds(400));  // a few sweeps (round 4 cleared it at the first)
    {
      Ws w(f.port(), t1);
      for (int k = 0; k < 50 && w.closes.empty(); ++k) w.pump(20);
      REQUIRE(!w.closes.empty());
      CHECK(w.closes[0] == 4001);
      CHECK(w.closeWhy[0] == "removed");
    }
    const std::string t2 = f.token();
    f.server.forgetAll();
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    {
      Ws w(f.port(), t2);
      for (int k = 0; k < 50 && w.closes.empty(); ++k) w.pump(20);
      REQUIRE(!w.closes.empty());
      CHECK(w.closeWhy[0] == "forgotten");
    }
    {
      Ws w(f.port(), std::string(32, 'a'));  // never paired
      for (int k = 0; k < 50 && w.closes.empty(); ++k) w.pump(20);
      REQUIRE(!w.closes.empty());
      CHECK(w.closeWhy[0] == "not-paired");
    }
  }

  TEST_CASE("N5-4: a trusted device idle past trustedIdleMs drops to control; one that keeps talking stays") {
    v2::V2Limits lim = relaxed();
    lim.trustedIdleMs = 600;
    V2Fixture f(true, lim);
    Ws w(f.port(), f.token());
    helloWithBase(w);
    w.send(R"({"t":"trust","want":true})");
    REQUIRE(!w.waitFor("\"pending\":true").empty());
    REQUIRE(f.server.allowDevice("d1", lastCheck(w)));
    REQUIRE(!w.waitFor("\"tier\":\"trusted\"").empty());
    for (int k = 0; k < 9; ++k) {  // 900 ms of pings every 100 ms: still trusted
      w.send(R"({"t":"ping"})");
      w.pump(100);
    }
    CHECK(f.server.deviceTier("d1") == v2::Tier::Trusted);
    CHECK(w.count("{\"t\":\"tier\",\"tier\":\"control\"}") == 0);  // (the welcome said control, before Allow)
    std::this_thread::sleep_for(std::chrono::milliseconds(900));  // silent
    CHECK(!w.waitFor("{\"t\":\"tier\",\"tier\":\"control\",\"reason\":\"expired\"}", 1500).empty());
    CHECK(f.server.deviceTier("d1") == v2::Tier::Control);
    CHECK(v2::V2Limits{}.trustedIdleMs == 12LL * 60 * 60 * 1000);
  }

  TEST_CASE("B5-2: each v2 socket has its own session in `from`; a second socket of the same device another one") {
    V2Fixture f;
    const std::string tok = f.token();
    {
      Ws w(f.port(), tok);
      helloWithBase(w);
      w.send(R"({"t":"cmd","id":"c1","cmd":"nextSong"})");
      const auto m = f.pageWait("nextSong");
      CHECK(m.first.find("\"session\":1}") != std::string::npos);
      w.send(R"({"t":"hello","v":2})");  // a repeated hello keeps the session
      w.send(R"({"t":"cmd","id":"c2","cmd":"nextSnapshot"})");
      CHECK(f.pageWait("nextSnapshot").first.find("\"session\":1}") != std::string::npos);
    }
    Ws w2(f.port(), tok);  // the page reloaded: a new socket
    helloWithBase(w2);
    w2.send(R"({"t":"cmd","id":"c1","cmd":"panic"})");
    CHECK(f.pageWait("panic").first.find("\"session\":2}") != std::string::npos);
  }
}

// ---- round 6 (REVIEW-6): S6-1 a healthy page load is never forced out, N6-1 removed / forgotten survive an eviction
// flood, N6-3 the absolute trust limit.
namespace {
/** A reader for one static GET: reads at about `bps` (16 KB chunks), can be paused; counts what arrived. */
struct Reader {
  int fd = -1;
  std::atomic<std::size_t> got{0};
  std::atomic<bool> pause{false}, stop{false}, eof{false};
  std::thread th;
  Reader(std::uint16_t port, const char *ip, const std::string &path, std::size_t bps, int rcvbuf = 4096) {
    fd = dialBuf(port, ip, rcvbuf);
    sendAll(fd, staticGet(path));
    th = std::thread([this, bps] {
      char buf[16384];
      std::int64_t tick = msNow();
      std::size_t inTick = 0;
      while (!stop) {
        if (pause || inTick >= bps / 10) {
          std::this_thread::sleep_for(std::chrono::milliseconds(5));
          if (msNow() - tick >= 100) {
            tick = msNow();
            inTick = 0;
          }
          continue;
        }
        pollfd p{fd, POLLIN, 0};
        if (poll(&p, 1, 20) <= 0) continue;
        const ssize_t n = recv(fd, buf, std::min(sizeof buf, bps / 10 - inTick), 0);
        if (n <= 0) {
          eof = true;
          return;
        }
        got += static_cast<std::size_t>(n);
        inTick += static_cast<std::size_t>(n);
      }
    });
  }
  ~Reader() {
    stop = true;
    if (th.joinable()) th.join();
    close(fd);
  }
};
/** A pairing POST from `ip` (a wrong code is fine): the status line, or "" when the server closed it unanswered. */
std::string newcomer(std::uint16_t port, const char *ip) {
  const int fd = dialBuf(port, ip, 0);
  sendAll(fd, "POST /api/pair HTTP/1.1\r\nHost: 127.0.0.1:8450\r\nContent-Type: application/json\r\n"
              "Content-Length: 17\r\nConnection: close\r\n\r\n{\"code\":\"000000\"}");
  std::string r;
  char b[2048];
  const std::int64_t end = msNow() + 800;
  while (msNow() < end) {
    pollfd p{fd, POLLIN, 0};
    if (poll(&p, 1, 20) <= 0) continue;
    const ssize_t n = recv(fd, b, sizeof b, 0);
    if (n <= 0) break;
    r.append(b, static_cast<std::size_t>(n));
  }
  close(fd);
  return r.substr(0, r.find("\r\n"));
}
/** A static GET from `ip` (closing): its status line, or "" when closed unanswered. */
std::string staticNewcomer(std::uint16_t port, const char *ip) {
  const int fd = dialBuf(port, ip, 0);
  sendAll(fd, "GET /v/b1/js/store.js HTTP/1.1\r\nHost: 127.0.0.1:8450\r\nConnection: close\r\n\r\n");
  std::string r;
  char b[2048];
  const std::int64_t end = msNow() + 800;
  while (msNow() < end) {
    pollfd p{fd, POLLIN, 0};
    if (poll(&p, 1, 20) <= 0) continue;
    const ssize_t n = recv(fd, b, sizeof b, 0);
    if (n <= 0) break;
    r.append(b, static_cast<std::size_t>(n));
  }
  close(fd);
  return r.substr(0, r.find("\r\n"));
}
}  // namespace

TEST_SUITE("hostkit-remote-round6") {
#if defined(_WIN32)
  TEST_CASE("Windows: a send goes out in pieces, so a slow phone's download is seen to move") {
    // asked for more, Windows takes it whole and then nothing until all of it has left: 64 KB (kStreamChunk) at 24 KB/s
    // would look stopped for 2.7 s, past kStallMs
    const int l = socket(AF_INET, SOCK_STREAM, 0);
    sockaddr_in at{};
    at.sin_family = AF_INET;
    at.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    REQUIRE(bind(l, reinterpret_cast<sockaddr *>(&at), sizeof at) == 0);
    socklen_t len = sizeof at;
    REQUIRE(getsockname(l, reinterpret_cast<sockaddr *>(&at), &len) == 0);
    REQUIRE(listen(l, 1) == 0);
    const int phone = dialBuf(ntohs(at.sin_port), "127.0.0.1", 0);
    const int fd = sys::accept(l, nullptr, nullptr);
    REQUIRE(fd >= 0);
    sys::setUp(fd);
    const std::string chunk(Server::kStreamChunk, 'x');
    const std::ptrdiff_t n = sys::send(fd, chunk.data(), chunk.size());
    CHECK(n > 0);
    CHECK(n <= Server::kHealthyBps);  // a healthy phone (16 KB/s) moves one within a second
    sys::closeSocket(fd);
    close(phone);
    close(l);
  }

  TEST_CASE("Windows: what a sender sees of a reader at 24 KB/s, with ordinary segments (told, not judged)") {
    const int l = socket(AF_INET, SOCK_STREAM, 0);
    sockaddr_in at{};
    at.sin_family = AF_INET;
    at.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    REQUIRE(bind(l, reinterpret_cast<sockaddr *>(&at), sizeof at) == 0);
    socklen_t len = sizeof at;
    REQUIRE(getsockname(l, reinterpret_cast<sockaddr *>(&at), &len) == 0);
    REQUIRE(listen(l, 1) == 0);
    gWifiSegments = true;
    const int phone = dialBuf(ntohs(at.sin_port), "127.0.0.1", 64 * 1024);
    gWifiSegments = false;
    const int fd = sys::accept(l, nullptr, nullptr);
    REQUIRE(fd >= 0);
    sys::setUp(fd);
    std::atomic<bool> stop{false};
    std::thread reader([&] {
      char b[2458];
      while (!stop) {
        pollfd p{phone, POLLIN, 0};
        if (poll(&p, 1, 20) > 0) recv(phone, b, sizeof b, 0);
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
      }
    });
    const std::string chunk(Server::kStreamChunk, 'x');
    const std::int64_t t0 = msNow();
    std::int64_t last = t0;
    std::string steps;
    std::ptrdiff_t burst = 0;
    while (msNow() - t0 < 12000) {
      const std::ptrdiff_t n = sys::send(fd, chunk.data(), chunk.size());
      if (n > 0) {
        if (msNow() - last > 60) {
          steps += " +" + std::to_string(msNow() - last) + " ms after " + std::to_string(burst / 1024) + " KB,";
          burst = 0;
        }
        burst += n;
        last = msNow();
        continue;
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    stop = true;
    reader.join();
    MESSAGE("the sender could go on" << steps);
    sys::closeSocket(fd);
    close(phone);
    close(l);
  }

  TEST_CASE("Windows: a page load at 24 KB/s keeps its place, on a network with ordinary segments") {
    SmallApp a;
    V2Fixture f(true, relaxed(), false, a.app);  // the send buffer Windows gives the app
    struct Segments {
      Segments() { gWifiSegments = true; }
      ~Segments() { gWifiSegments = false; }
    };
    std::vector<std::unique_ptr<Reader>> all;
    {
      const Segments small;
      for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.4"}) {
        for (int i = 0; i < 4; ++i) {
          all.push_back(std::make_unique<Reader>(f.port(), ip, "/v/b1/js/huge6.js", 24 * 1024, 64 * 1024));
        }
      }
    }
    MESSAGE("segments of " << gSegment << " bytes");
    std::this_thread::sleep_for(std::chrono::milliseconds(8000));  // past what the buffers on both sides hold at once
    int in = 0;
    for (int k = 0; k < 8; ++k) {
      in += staticNewcomer(f.port(), "127.0.0.5") != "HTTP/1.1 503 Service Unavailable";
      std::this_thread::sleep_for(std::chrono::milliseconds(700));
    }
    MESSAGE("newcomers that took a place from a slow load: " << in << " of 8");
    if (gSegment > 0 && gSegment <= 1460) CHECK(in == 0);
    else MESSAGE("NOT TESTED: this machine's loopback keeps its large segments");
  }
#endif

  TEST_CASE("S6-1: a page load moving at a healthy rate is never forced out; the newcomer is refused, and gets in "
            "once a transfer stalls") {
    for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.5"}) {
      if (!canBind(ip)) {
        MESSAGE("no " << ip << ": skipped");
        return;
      }
    }
    SmallApp a;
    ServerTimeouts to;
    to.sendBufferBytes = 4096;  // loopback drains like Wi-Fi: the server's rate is the reader's
    V2Fixture f(true, relaxed(), false, a.app, to);
    const std::size_t size = 6u << 20;
    // the phone's page load first (the oldest sockets of the busiest addresses: the old forced victims), then two
    // addresses of readers that keep moving; all read at ~256 KB/s (16 times the healthy floor)
    std::vector<std::unique_ptr<Reader>> phone, others;
    for (int i = 0; i < 4; ++i) phone.push_back(std::make_unique<Reader>(f.port(), "127.0.0.2", "/v/b1/js/huge6.js",
                                                                        256 * 1024));
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    for (const char *ip : {"127.0.0.3", "127.0.0.4"}) {
      for (int i = 0; i < 4; ++i) others.push_back(std::make_unique<Reader>(f.port(), ip, "/v/b1/js/huge6.js",
                                                                          256 * 1024));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(1500));  // past every response's first second
    // 12 unpaired, all healthy: a static newcomer gets no normal slot (round 7: the reserve answers it 503), a
    // pairing gets in through the reserve, nobody's transfer is cut
    CHECK(staticNewcomer(f.port(), "127.0.0.5") == "HTTP/1.1 503 Service Unavailable");
    CHECK(!newcomer(f.port(), "127.0.0.5").empty());
    std::this_thread::sleep_for(std::chrono::milliseconds(200));
    for (auto &r : phone) CHECK(!r->eof);
    for (auto &r : others) CHECK(!r->eof);
    // one of the other readers stops reading: after kStallMs it is the one to go, and the newcomer gets in
    others[0]->pause = true;
    const std::int64_t paused = msNow();
    std::this_thread::sleep_for(std::chrono::milliseconds(Server::kStallMs + 500));
    std::string in = staticNewcomer(f.port(), "127.0.0.5");
#if defined(_WIN32)
    // Windows can go on taking a little for a small, full window for a moment after its reader stopped, so the 2 s
    // count from later than here. A socket that never counted as stalled would still fail
    while (in != "HTTP/1.1 200 OK" && msNow() - paused < 10000) {
      std::this_thread::sleep_for(std::chrono::milliseconds(250));
      in = staticNewcomer(f.port(), "127.0.0.5");
    }
#endif
    MESSAGE("in " << msNow() - paused << " ms after the reader stopped, which had " << others[0]->got.load() << " bytes");
    CHECK(in == "HTTP/1.1 200 OK");  // a normal slot, the stalled one's
    std::this_thread::sleep_for(std::chrono::milliseconds(200));
    for (std::size_t i = 1; i < others.size(); ++i) CHECK(!others[i]->eof);
    for (auto &r : phone) CHECK(!r->eof);
    others[0]->pause = false;
    // it was the victim: what was on its way when it was cut comes first (Windows holds more of it), then the end
    for (const std::int64_t cut = msNow() + 8000; !others[0]->eof && msNow() < cut;) {
      std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    CHECK(others[0]->eof);
    CHECK(others[0]->got < size);
    // the page load finishes whole
    const std::int64_t end = msNow() + 60000;
    for (auto &r : phone) {
      while (r->got < size + 100 && !r->eof && msNow() < end) {
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
      }
      CHECK(r->got > size);  // the head + 6 MB
      CHECK(r->got < size + 1024);
    }
    others.clear();
    phone.clear();
  }

  TEST_CASE("N6-1: a Remove's reason survives a 90-pairing eviction flood (removed / forgotten have their own log)") {
    V2Fixture f;
    const std::string removed = f.token();
    {
      Ws w(f.port(), removed);
      helloWithBase(w);
      REQUIRE(f.server.removeDevice("d1"));
      CHECK(!w.waitFor("\"reason\":\"removed\"").empty());
    }
    for (int i = 0; i < 90; ++i) {  // each pairing past the 8th evicts the least recent ("evicted" ×82)
      f.token();
      std::this_thread::sleep_for(std::chrono::milliseconds(40));  // under v1's 30/s per address
    }
    Ws w(f.port(), removed);
    for (int k = 0; k < 50 && w.closes.empty(); ++k) w.pump(20);
    REQUIRE(!w.closes.empty());
    CHECK(w.closes[0] == 4001);
    CHECK(w.closeWhy[0] == "removed");
    CHECK(Server::kEndedFinalMax == 256);
  }

  TEST_CASE("N6-3: trust ends trustedMaxMs after Allow however busy the device is; the device is told") {
    v2::V2Limits lim = relaxed();
    lim.trustedIdleMs = 0;      // only the absolute limit here
    lim.trustedMaxMs = 10000;
    V2Fixture f(true, lim, true);  // fake clock
    Ws w(f.port(), f.token());
    helloWithBase(w);
    w.send(R"({"t":"trust","want":true})");
    REQUIRE(!w.waitFor("\"pending\":true").empty());
    REQUIRE(f.server.allowDevice("d1", lastCheck(w)));
    REQUIRE(!w.waitFor("{\"t\":\"tier\",\"tier\":\"trusted\"}").empty());
    for (int k = 0; k < 9; ++k) {  // 9 s, a ping each second: still trusted
      f.advance(1000);
      w.send(R"({"t":"ping"})");
      w.pump(20);
    }
    CHECK(f.server.deviceTier("d1") == v2::Tier::Trusted);
    for (int k = 0; k < 3; ++k) {  // past 10 s: dropped, however busy
      f.advance(1000);
      w.send(R"({"t":"ping"})");
      w.pump(20);
    }
    CHECK(!w.waitFor("{\"t\":\"tier\",\"tier\":\"control\",\"reason\":\"expired\"}", 1500).empty());
    CHECK(f.server.deviceTier("d1") == v2::Tier::Control);
    CHECK(v2::V2Limits{}.trustedMaxMs == 24LL * 60 * 60 * 1000);
  }
}

// ---- switch-on review A (poc_a.cpp): an unauthenticated WebSocket upgrade held until the server closes it, and a
// basic page's reconnect with PANIC
namespace {
/**
 * Switch-on A B1: a bare `GET /ws` upgrade from `ip` that never authenticates, held until the server closes it.
 * True when it got its 101.
 */
bool holdUpgrade(std::uint16_t port, const char *ip, std::atomic<bool> &stop) {
  const int fd = dialBuf(port, ip, 0);
  sendAll(fd, "GET /ws HTTP/1.1\r\nHost: 127.0.0.1:8450\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
              "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n");
  std::string r;
  char b[2048];
  while (!stop) {
    pollfd p{fd, POLLIN, 0};
    if (poll(&p, 1, 20) <= 0) continue;
    const ssize_t n = recv(fd, b, sizeof b, 0);
    if (n <= 0) break;
    if (r.size() < 16) r.append(b, static_cast<std::size_t>(n));
  }
  close(fd);
  return r.rfind("HTTP/1.1 101", 0) == 0;
}
/** A v1 reconnect (basic page) from `ip` with `token`: true when its view and a PANIC ack come within `ms`. */
bool v1PanicReconnect(std::uint16_t port, const char *ip, const std::string &token, int ms) {
  const int fd = dialBuf(port, ip, 0);
  sendAll(fd, "GET /ws HTTP/1.1\r\nHost: 127.0.0.1:8450\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
              "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n");
  std::string r;
  char b[4096];
  bool sentAuth = false, sentPanic = false;
  const std::int64_t end = msNow() + ms;
  while (msNow() < end) {
    pollfd p{fd, POLLIN, 0};
    if (poll(&p, 1, 20) <= 0) continue;
    const ssize_t n = recv(fd, b, sizeof b, 0);
    if (n <= 0) break;
    r.append(b, static_cast<std::size_t>(n));
    if (!sentAuth && r.find("\r\n\r\n") != std::string::npos && r.rfind("HTTP/1.1 101", 0) == 0) {
      sendAll(fd, frame("{\"auth\":\"" + token + "\"}"));
      sentAuth = true;
    }
    if (sentAuth && !sentPanic && r.find("\"ready\"") != std::string::npos) {
      sendAll(fd, frame(R"({"cmd":"panic","id":"pz"})"));
      sentPanic = true;
    }
    if (r.find("\"id\":\"pz\",\"ok\":true") != std::string::npos) {
      close(fd);
      return true;
    }
  }
  close(fd);
  return false;
}
}  // namespace

// ---- round 7: the control-plane reserve. Under 12 healthy static readers from 3 addresses (normal unpaired room
// full, nothing evictable, nothing forcible: round 6 S6-1) plus reserve squatters re-opening partial heads from 4
// addresses as fast as they can, a pairing from a fresh address and a band phone's v1 / v2 reconnects with PANIC get
// in through the reserve, and no healthy transfer is cut.
TEST_SUITE("hostkit-remote-round7") {
  TEST_CASE("reserve: pairing within 2 s and v1 / v2 reconnects with PANIC within 2.5 s under 12 healthy readers and "
            "reserve squatters; no transfer is cut") {
    for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.5", "127.0.0.6", "127.0.0.7"}) {
      if (!canBind(ip)) {
        MESSAGE("no " << ip << ": skipped");
        return;
      }
    }
    SmallApp a;
    ServerTimeouts to;
    to.sendBufferBytes = 4096;  // loopback drains like Wi-Fi
    V2Fixture f(true, relaxed(), false, a.app, to);
    const std::string v1tok = f.token(), v2tok = f.token();  // a band phone, paired before (127.0.0.1)
    std::vector<std::unique_ptr<Reader>> readers;
    for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.4"}) {
      for (int i = 0; i < 4; ++i) readers.push_back(std::make_unique<Reader>(f.port(), ip, "/v/b1/js/huge6.js",
                                                                           256 * 1024));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(1500));  // all healthy, past the first second
    // the squatters: from 4 addresses, a socket with half a head every 50 ms each (the newest replaces the last)
    std::atomic<bool> stop{false};
    std::vector<std::thread> squat;
    // lane D52-ui3: a REQUIRE thrown below (a helper's wait) unwinds through here: the squatters are stopped and
    // joined, so it is reported as a failure, not std::terminate on a joinable thread (the "CRASHED: SIGABRT")
    struct JoinAll {
      std::atomic<bool> &stop;
      std::vector<std::thread> &threads;
      ~JoinAll() {
        stop = true;
        for (auto &th : threads) {
          if (th.joinable()) th.join();
        }
      }
    } joinAll{stop, squat};
    for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.5"}) {
      squat.emplace_back([&, ip] {
        flooding();
        int prev = -1;
        while (!stop) {
          const int fd = dialBuf(f.port(), ip, 0);
          sendAll(fd, "GET /v/b1/js/st");
          if (prev >= 0) close(prev);
          prev = fd;
          std::this_thread::sleep_for(std::chrono::milliseconds(50));
        }
        if (prev >= 0) close(prev);
      });
      // switch-on A B1: and from the same addresses, bare WebSocket upgrades that never authenticate, re-opened as
      // soon as the server closes them (they held the reserve: pairing 1/30, a v1 PANIC reconnect 0/30)
      squat.emplace_back([&, ip] {
        flooding();
        while (!stop) holdUpgrade(f.port(), ip, stop);
      });
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(500));
    // a phone pairing from a fresh address
    std::int64_t t0 = msNow();
    const std::string tok = pairToken(f.port(), f.code(), "127.0.0.6");
    CHECK(tok.size() == 32);
    CHECK(msNow() - t0 < 2000);
    // the band phone's basic page reconnects and sends PANIC
    t0 = msNow();
    {
      Ws w(f.port(), v1tok);
      CHECK(!w.waitFor("\"ready\"", 2000).empty());
      w.send(R"({"cmd":"panic","id":"p7"})");
      CHECK(!w.waitFor("\"id\":\"p7\",\"ok\":true", 2000).empty());
    }
    CHECK(msNow() - t0 < 2500);
    // and its full page (v2)
    t0 = msNow();
    {
      Ws w(f.port(), v2tok);
      w.waitFor("\"ready\"", 2000);
      w.send(R"({"t":"hello","v":2,"name":"Band phone"})");
      CHECK(!w.waitFor("\"welcome\"", 2000).empty());
      w.send(R"({"t":"cmd","id":"x7","cmd":"panic"})");
      CHECK(!f.pageWait("\"x7\"", 2000).first.empty());
    }
    CHECK(msNow() - t0 < 2500);
    // switch-on A B1: again and again, under both kinds of squatter (the review's measure: 30 tries each)
    int pairOk = 0, v1Ok = 0;
    const int tries = 10;
    for (int k = 0; k < tries; ++k) {  // (a phone's pace: kReservePerIpPerSec budgets each address's reserve entries)
      if (!newcomer(f.port(), "127.0.0.6").empty()) ++pairOk;  // any answer (a wrong code: 403) = it got a slot
      if (v1PanicReconnect(f.port(), "127.0.0.7", v1tok, 1500)) ++v1Ok;
      std::this_thread::sleep_for(std::chrono::milliseconds(600));
    }
    CHECK(pairOk == tries);
    CHECK(v1Ok == tries);
    // a static GET newcomer is not let into the reserve's control plane: 503 Retry-After: 2 (or no room at all)
    const std::string s = staticNewcomer(f.port(), "127.0.0.6");
    CHECK((s.empty() || s == "HTTP/1.1 503 Service Unavailable"));
    stop = true;
    for (auto &th : squat) th.join();
    for (auto &r : readers) CHECK(!r->eof);  // no healthy transfer was cut
    CHECK(Server::kReserve == 4);
    CHECK(Server::kReservePerIp == 1);
  }

  TEST_CASE("B1 re-check: 32 paced addresses (each re-upgrades just as its shield is due) can't hold the reserve; "
            "pairing and a v1 PANIC reconnect 10/10") {
    std::vector<std::string> atk;
    for (int i = 0; i < 32; ++i) atk.push_back("127.0.0." + std::to_string(10 + i));
    std::vector<std::string> need{"127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.6", "127.0.0.7"};
    need.insert(need.end(), atk.begin(), atk.end());
    for (const std::string &ip : need) {
      if (!canBind(ip.c_str())) {
        MESSAGE("no " << ip << ": skipped");
        return;
      }
    }
    SmallApp a;
    ServerTimeouts to;
    to.sendBufferBytes = 4096;
    to.limitLoopback = true;  // the accept budget per address as on a LAN
    V2Fixture f(true, relaxed(), false, a.app, to);
    const std::string v1tok = f.token();
    std::vector<std::unique_ptr<Reader>> readers;
    for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.4"}) {
      for (int i = 0; i < 4; ++i) readers.push_back(std::make_unique<Reader>(f.port(), ip, "/v/b1/js/huge6.js",
                                                                           256 * 1024));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(1500));
    std::atomic<bool> stop{false};
    std::vector<std::thread> squat;
    struct JoinAll {
      std::atomic<bool> &stop;
      std::vector<std::thread> &threads;
      ~JoinAll() {
        stop = true;
        for (auto &th : threads) {
          if (th.joinable()) th.join();
        }
      }
    } joinAll{stop, squat};
    // the re-check PoC (recheck-a B1, SMART): staggered over 1.5 s, each address upgrades again as soon as its
    // per-address shield is due (1510 ms after its last 101). Before the fix: 24 addresses 1/10, 32 0/10
    for (int i = 0; i < 32; ++i) {
      squat.emplace_back([&, i] {
        const std::string &ip = atk[static_cast<std::size_t>(i)];
        std::this_thread::sleep_for(std::chrono::milliseconds(i * 1500 / 32));
        std::int64_t last101 = -100000;
        while (!stop) {
          while (!stop && msNow() < last101 + 1510) std::this_thread::sleep_for(std::chrono::milliseconds(5));
          const std::int64_t t = msNow();
          if (holdUpgrade(f.port(), ip.c_str(), stop)) last101 = t;
          else std::this_thread::sleep_for(std::chrono::milliseconds(10));
        }
      });
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(1500));
    int pairOk = 0, v1Ok = 0;
    for (int k = 0; k < 10; ++k) {
      if (!newcomer(f.port(), "127.0.0.6").empty()) ++pairOk;
      if (v1PanicReconnect(f.port(), "127.0.0.7", v1tok, 1500)) ++v1Ok;
      std::this_thread::sleep_for(std::chrono::milliseconds(600));
    }
    stop = true;
    for (auto &th : squat) th.join();
    CHECK(pairOk == 10);
    CHECK(v1Ok == 10);
    for (auto &r : readers) CHECK(!r->eof);
    CHECK(Server::kReserveShieldMax == 2);
    CHECK(Server::kShieldStrikeMs == 60000);
  }
}

// ---- fix 8 (views lane): the per-address 6 count unpaired sockets only; a base from the snapshot cache costs no snap
// token (a reload within 5 s mounts at once); the welcome carries the static build id (views review S5).
TEST_SUITE("hostkit-remote-fix8") {
  TEST_CASE("per-address cap: an address with an authed WebSocket can still open 6 static sockets; a 7th is refused") {
    SmallApp a;
    ServerTimeouts to;
    to.sendBufferBytes = 4096;  // loopback drains like Wi-Fi: each transfer stays busy (not evictable)
    V2Fixture f(true, relaxed(), false, a.app, to);
    REQUIRE(f.server.fullOn());
    Ws w(f.port(), f.token());  // the phone's full page, from 127.0.0.1
    helloWithBase(w);
    std::vector<std::unique_ptr<Reader>> load;
    for (int i = 0; i < 6; ++i) {
      load.push_back(std::make_unique<Reader>(f.port(), "127.0.0.1", "/v/b1/js/huge6.js", 256 * 1024));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(1200));
    for (auto &r : load) {
      CHECK(!r->eof);  // all 6 served (before fix 8 the WebSocket took one of them: the 6th was refused)
      CHECK(r->got > 64 * 1024);
    }
    // the 7th unpaired one from the address: all 6 are healthy transfers, so it is refused (the reserve's 503)
    CHECK(staticNewcomer(f.port(), "127.0.0.1") == "HTTP/1.1 503 Service Unavailable");
    w.send(R"({"t":"ping"})");
    CHECK(!w.waitFor("\"t\":\"pong\"").empty());  // the WebSocket was never a victim
    CHECK(w.closes.empty());
    for (auto &r : load) CHECK(!r->eof);
    CHECK(Server::kMaxClientsPerIpFull == 6);
  }

  TEST_CASE("S8: a reload right after the first base mounts from the cache at once; the page still builds one") {
    V2Fixture f(true, v2::V2Limits{}, true);  // the default limits, a fake clock (nothing refills unless advanced)
    const std::string tok = f.token();
    {
      Ws w(f.port(), tok);
      helloWithBase(w);
      REQUIRE(!f.pageWait("\"need\"").second.empty());
      REQUIRE(f.server.publishV2(snapOf(1, 100000)));
      REQUIRE(!w.waitFor("\"t\":\"snap\"").empty());
    }
    for (int k = 0; k < 2; ++k) {  // two reloads within the same instant: each gets the cached snapshot
      Ws w(f.port(), tok);
      helloWithBase(w);
      CHECK(!w.waitFor("\"t\":\"snap\",\"seq\":1", 1000).empty());
    }
    CHECK(f.pageCount("\"need\"") == 1);
    // with no cached snapshot (a new page) the page must build one: that waits for the device's snap token (spent on
    // the first base, 1 per 5 s), as in B2.1
    f.server.clearState();
    Ws w(f.port(), tok);
    helloWithBase(w);
    w.pump(300);
    CHECK(f.pageCount("\"need\"") == 1);
    f.advance(5000);
    w.pump(300);
    CHECK(f.pageCount("\"need\"") == 2);
    CHECK(v2::V2Limits{}.snapBurst == 1);
    CHECK(v2::V2Limits{}.cachedBurst == 3);
  }

  TEST_CASE("S5: the welcome carries the static build id with a static root, and no build field without one") {
    {
      SmallApp a;
      V2Fixture f(true, relaxed(), false, a.app);
      Ws w(f.port(), f.token());
      w.waitFor("\"ready\"");
      w.send(R"({"t":"hello","v":2})");
      const std::string wel = w.waitFor("\"welcome\"");
      CHECK(wel.find(",\"build\":\"b1\"}") != std::string::npos);
    }
    V2Fixture f;  // v2 on, no static root (the basic page only)
    Ws w(f.port(), f.token());
    w.waitFor("\"ready\"");
    w.send(R"({"t":"hello","v":2})");
    const std::string wel = w.waitFor("\"welcome\"");
    REQUIRE(!wel.empty());
    CHECK(wel.find("\"build\"") == std::string::npos);
    CHECK(wel.find("\"check\":") != std::string::npos);  // the rest unchanged (additive)
  }
}

// ---- fix 8, Ryan's decisions (2026-11-29): two Removes in a row close the pairing window until New code; N8 the
// spectrum (RTA) for trusted devices only.
namespace {
/** A pairing POST with `code`: the whole HTTP response. */
std::string pairRaw(std::uint16_t port, const std::string &code) {
  const std::string body = "{\"code\":\"" + code + "\"}";
  return httpOnce(port, "POST /api/pair HTTP/1.1\r\nHost: 127.0.0.1:8450\r\nContent-Type: application/json\r\n"
                        "Content-Length: " + std::to_string(body.size()) + "\r\n\r\n" + body);
}
}  // namespace

TEST_SUITE("hostkit-remote-fix8") {
  TEST_CASE("two Removes in a row close the pairing window until New code; one does not; a pairing between resets") {
    REQUIRE(Service::kRemovesToClose == 2);
    V2Fixture f;
    const auto closed = [&] { return f.server.infoJson().find("\"pairingSec\":0,") != std::string::npos; };
    const std::string basicId = [&] {  // a phone on the basic page (Remove pairing in Settings)
      f.token();
      const std::string info = f.server.infoJson();
      const auto bi = info.find("\"basic\":[{\"id\":\"");
      REQUIRE(bi != std::string::npos);
      return info.substr(bi + 16, info.find('"', bi + 16) - bi - 16);
    }();
    for (int k = 0; k < 3; ++k) {  // d1, d2, d3: three devices
      Ws w(f.port(), f.token());
      helloWithBase(w);
    }
    REQUIRE(!closed());
    // one Remove: still open, the removed phone can pair straight back
    REQUIRE(f.server.removeDevice("d1"));
    CHECK(!closed());
    CHECK(f.token().size() == 32);  // a successful pairing: the count starts over
    // one more Remove after that pairing: still open (not in a row)
    REQUIRE(f.server.removeDevice("d2"));
    CHECK(!closed());
    // a second Remove in a row (a basic page's pairing counts too): closed, pairing-closed even with the right code
    REQUIRE(f.server.removePairing(basicId));
    CHECK(closed());
    std::string r = pairRaw(f.port(), f.code());
    CHECK(r.find("403") != std::string::npos);
    CHECK(r.find("\"error\":\"pairing-closed\"") != std::string::npos);
    // New code reopens it and resets the count: one Remove after it leaves it open
    f.server.newCode();
    CHECK(!closed());
    REQUIRE(f.server.removeDevice("d3"));
    CHECK(!closed());
    CHECK(f.token().size() == 32);
    // a Remove that finds nothing is no Remove
    CHECK_FALSE(f.server.removeDevice("d9"));
    CHECK_FALSE(f.server.removePairing("p999"));
    CHECK(!closed());
  }

  TEST_CASE("N8: a control device's rta is ignored (levels kept, no spectrum in its meters); trusted only; Make "
            "control stops it") {
    V2Fixture f;
    Ws c(f.port(), f.token());  // d1, control
    liveDevice(f, c);
    Ws t(f.port(), f.token());  // d2, made trusted
    liveDevice(f, t);
    t.send(R"({"t":"trust","want":true})");
    REQUIRE(!t.waitFor("\"pending\":true").empty());
    REQUIRE(f.server.allowDevice("d2", lastCheck(t)));
    REQUIRE(!t.waitFor("\"tier\":\"trusted\"").empty());
    std::size_t at = 0;
    c.send(R"({"t":"sub","meters":{"out":true,"rta":true}})");
    CHECK(!f.pageWait(R"({"t":"subs","meters":{"slots":[],"out":true,"rta":false}})", 2000, &at).second.empty());
    c.pump(200);
    CHECK(f.pageWait(R"("rta":true)", 100, &at).second.empty());  // ignored: not refused, no ack
    CHECK(c.count("\"t\":\"ack\"") == 0);
    t.send(R"({"t":"sub","meters":{"rta":true}})");
    CHECK(!f.pageWait(R"("out":true,"rta":true,"rtaBy":["d2"])", 2000, &at).second.empty());
    // the page's meter message: the trusted device gets it whole, the control one without "f"
    REQUIRE(f.server.publishV2(R"({"t":"m","o":[10,12],"f":"AAECAw"})"));
    CHECK(!t.waitFor("\"f\":\"AAECAw\"").empty());
    CHECK(!c.waitFor(R"({"t":"m","o":[10,12]})").empty());
    CHECK(c.count("\"f\":") == 0);
    // spectrum only (nothing else left for control): the control device gets no copy
    REQUIRE(f.server.publishV2(R"({"t":"m","f":"AAECAw"})"));
    for (int k = 0; k < 50 && t.count("\"t\":\"m\"") < 2; ++k) t.pump(20);
    CHECK(t.count("\"t\":\"m\"") == 2);
    c.pump(200);
    CHECK(c.count("\"t\":\"m\"") == 1);
    // Make control: the union drops the spectrum at once, and its meters lose "f" too
    REQUIRE(f.server.setDeviceControl("d2"));
    CHECK(!f.pageWait(R"({"t":"subs","meters":{"slots":[],"out":true,"rta":false}})", 2000, &at).second.empty());
    REQUIRE(!t.waitFor("\"tier\":\"control\"").empty());
    t.send(R"({"t":"sub","meters":{"out":true,"rta":true}})");
    t.pump(200);
    REQUIRE(f.server.publishV2(R"({"t":"m","o":[3,4],"f":"AAECAw"})"));
    CHECK(!t.waitFor(R"({"t":"m","o":[3,4]})").empty());
    CHECK(t.count("\"f\":") == 2);  // the two from before, none since
  }
}

// ---- D52 (Ryan 2026-11-29): the charts level, request scopes, approval from a full-access phone, New code from it
namespace {
/** The ack for `id` on `w` ("" after the wait). */
std::string ackOf(Ws &w, const std::string &id) { return w.waitFor("\"t\":\"ack\",\"id\":\"" + id + "\""); }
/** Ask for `scope` on `w` and return the check number. */
int requestScope(Ws &w, const char *scope) {
  std::size_t at = w.texts.size();
  w.send(std::string(R"({"t":"trust","want":true,"scope":")") + scope + "\"}");
  REQUIRE(!w.waitFor("\"pending\":true", 2000, &at).empty());
  return lastCheck(w);
}
/** A pick that is not the check (one of the three when `list` has them). */
int wrongPick(int check) { return check == 99 ? 98 : check + 1; }
}  // namespace

TEST_SUITE("hostkit-remote-d52") {
  TEST_CASE("charts level: Allow a charts request; chart and notes go to the page (under Lock too), nothing else") {
    V2Fixture f(true, relaxed());
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    const std::string dev = deviceOf(w);
    const int check = requestScope(w, "charts");
    CHECK(!w.waitFor("\"scope\":\"charts\"").empty());
    CHECK(f.server.infoJson().find("\"scope\":\"charts\"") != std::string::npos);
    REQUIRE(f.server.allowDevice(dev, check));
    REQUIRE(!w.waitFor("{\"t\":\"tier\",\"tier\":\"charts\"}").empty());
    CHECK(f.server.deviceTier(dev) == v2::Tier::Charts);
    CHECK(f.server.infoJson().find("\"tier\":\"charts\"") != std::string::npos);
    // a chart (10 KB: past a control device's 4 KB) and notes reach the page, stamped charts
    const std::string text(10000, 'C');
    w.send(R"({"t":"op","id":"c1","op":"set","path":"songs.a.chart","value":{"text":")" + text + "\"}}");
    auto m = f.pageWait("\"c1\"");
    REQUIRE(!m.first.empty());
    CHECK(m.first.find("\"tier\":\"charts\"") != std::string::npos);
    w.send(R"({"t":"op","id":"c2","op":"set","path":"songs.a.notes","value":"Capo 2"})");
    CHECK(!f.pageWait("\"c2\"").first.empty());
    w.send(R"({"t":"op","id":"c3","op":"setChart","args":["a",{"text":"G C D"}]})");
    CHECK(!f.pageWait("\"c3\"").first.empty());
    // nothing else
    w.send(R"({"t":"op","id":"x1","op":"set","path":"songs.a.name","value":"x"})");
    CHECK(ackOf(w, "x1").find("\"error\":\"not-trusted\"") != std::string::npos);
    w.send(R"({"t":"op","id":"x2","op":"set","path":"songs.a.patch.slots.0.gain","value":0.5})");
    CHECK(ackOf(w, "x2").find("\"error\":\"not-trusted\"") != std::string::npos);
    w.send(R"({"t":"act","id":"x3","fn":"go"})");
    CHECK(ackOf(w, "x3").find("\"error\":\"not-trusted\"") != std::string::npos);
    w.send(R"({"t":"get","id":"x4","what":"packs"})");
    CHECK(ackOf(w, "x4").find("\"error\":\"not-trusted\"") != std::string::npos);
    w.send(R"({"t":"allow","id":"x5","device":"d9","check":10})");
    CHECK(ackOf(w, "x5").find("\"error\":\"not-trusted\"") != std::string::npos);
    // D56: D52's peek is gone (an unknown get); a confirmed chart write reaches the page with its `live` flag
    w.send(R"({"t":"get","id":"g1","what":"pendingChart","arg":"a"})");
    CHECK(ackOf(w, "g1").find("\"error\":\"invalid\"") != std::string::npos);
    w.send(R"({"t":"op","id":"c4","op":"setChart","args":["a",{"text":"G"}],"live":true})");
    CHECK(f.pageWait("\"c4\"").second.find("\"live\":true") != std::string::npos);
    // Perform Lock: Ryan 2026-11-29 (switch-on S5): charts and notes still go; its commands are PANIC-only
    REQUIRE(f.server.publishState(busState(true)));
    std::this_thread::sleep_for(std::chrono::milliseconds(100));
    w.send(R"({"t":"op","id":"l1","op":"setChart","args":["a",{"text":"x"}]})");
    CHECK(!f.pageWait("\"l1\"").first.empty());
    w.send(R"({"t":"op","id":"l1b","op":"set","path":"songs.a.name","value":"x"})");
    CHECK(ackOf(w, "l1b").find("\"error\":\"not-trusted\"") != std::string::npos);
    w.send(R"({"t":"cmd","id":"l2","cmd":"nextSong"})");
    CHECK(ackOf(w, "l2").find("\"error\":\"locked\"") != std::string::npos);
    w.send(R"({"t":"cmd","id":"l3","cmd":"panic"})");
    CHECK(!f.pageWait("\"l3\"").first.empty());
    REQUIRE(f.server.publishState(busState(false)));
    // the screen lock too: notes still go, Next does not
    f.server.setScreenLocked(true);
    w.send(R"({"t":"op","id":"l4","op":"set","path":"songs.a.notes","value":"y"})");
    CHECK(!f.pageWait("\"l4\"").first.empty());
    w.send(R"({"t":"cmd","id":"l5","cmd":"nextSong"})");
    CHECK(ackOf(w, "l5").find("\"error\":\"locked\"") != std::string::npos);
    f.server.setScreenLocked(false);
    // raising to full access needs a request and Allow; lowering does not
    const int again = requestScope(w, "full");
    CHECK(again == check);
    CHECK(f.server.deviceTier(dev) == v2::Tier::Charts);
    REQUIRE(f.server.allowDevice(dev, again));
    REQUIRE(!w.waitFor("{\"t\":\"tier\",\"tier\":\"trusted\"}").empty());
    std::size_t at = w.texts.size();
    w.send(R"({"t":"trust","want":true,"scope":"charts"})");  // the device lowers itself
    CHECK(!w.waitFor("{\"t\":\"tier\",\"tier\":\"charts\"}", 2000, &at).empty());
    CHECK(f.server.deviceTier(dev) == v2::Tier::Charts);
    CHECK_FALSE(f.server.setDeviceCharts(dev));  // already
    REQUIRE(f.server.setDeviceControl(dev));
    CHECK(f.server.deviceTier(dev) == v2::Tier::Control);
    CHECK_FALSE(f.server.setDeviceCharts(dev));  // raising: never without Allow
    // Settings may grant less than asked ("Charts & notes only")
    const int c3 = requestScope(w, "full");
    CHECK_FALSE(f.server.allowDeviceAs(dev, c3, v2::Tier::Trusted) == false);
    CHECK(f.server.deviceTier(dev) == v2::Tier::Trusted);
    REQUIRE(f.server.setDeviceCharts(dev));
    CHECK(f.server.deviceTier(dev) == v2::Tier::Charts);
  }

  TEST_CASE("phone approval: the list (picks, never the check), Allow from a phone, wrong pick, self, over-scope, "
            "the 1 s rule, no chains, Remove takes its admissions") {
    v2::V2Limits lim = relaxed();
    lim.approvalsPerHour = 100;
    lim.decisionGapMs = 1000;
    V2Fixture f(true, lim, true);  // fake clock: the 1 s rule without sleeping
    Ws a(f.port(), f.token());     // Ryan's phone, allowed at the Mac
    liveDevice(f, a);
    const std::string da = deviceOf(a);
    makeTrusted(f, a, da);
    f.advance(1100);
    Ws b(f.port(), f.token());  // the guest who fixes a chart
    liveDevice(f, b);
    const std::string db = deviceOf(b);
    const int cb = requestScope(b, "charts");
    const std::string list = a.waitFor("\"device\":\"" + db + "\"");
    REQUIRE(!list.empty());
    CHECK(list.rfind("{\"t\":\"requests\",\"list\":[", 0) == 0);
    CHECK(list.find("\"scope\":\"charts\"") != std::string::npos);
    CHECK(list.find("\"check\"") == std::string::npos);  // never which one is the answer
    const auto pk = list.find("\"picks\":[");
    REQUIRE(pk != std::string::npos);
    const std::string picks = list.substr(pk + 9, list.find(']', pk) - pk - 9);
    CHECK(("," + picks + ",").find("," + std::to_string(cb) + ",") != std::string::npos);
    b.pump(100);
    CHECK(b.count("\"t\":\"requests\"") == 0);  // a control device is never sent the list
    // never itself; never more than was asked
    a.send(R"({"t":"allow","id":"s1","device":")" + da + R"(","check":10})");
    CHECK(ackOf(a, "s1").find("\"error\":\"not-allowed\"") != std::string::npos);
    a.send(R"({"t":"allow","id":"o1","device":")" + db + R"(","check":)" + std::to_string(cb) + R"(,"scope":"full"})");
    CHECK(ackOf(a, "o1").find("\"error\":\"not-allowed\"") != std::string::npos);
    // the right pick: b gets the charts level; the Mac is told who allowed it
    a.send(R"({"t":"allow","id":"ok1","device":")" + db + R"(","check":)" + std::to_string(cb) + "}");
    CHECK(ackOf(a, "ok1").find("\"ok\":true") != std::string::npos);
    CHECK(!b.waitFor("{\"t\":\"tier\",\"tier\":\"charts\"}").empty());
    CHECK(f.server.deviceTier(db) == v2::Tier::Charts);
    std::string info = f.server.infoJson();
    CHECK(info.find("\"lastApproval\":{\"n\":1,\"device\":\"" + db + "\"") != std::string::npos);
    CHECK(info.find("\"by\":\"" + da + "\"") != std::string::npos);
    CHECK(info.find("\"approvedBy\":\"" + da + "\"") != std::string::npos);
    CHECK(!a.waitFor("{\"t\":\"requests\",\"list\":[]}").empty());  // the list is empty again
    // a third device: within 1 s of the last decision → rate-limited; then a wrong pick ends it as Not now
    Ws c(f.port(), f.token());
    liveDevice(f, c);
    const std::string dc = deviceOf(c);
    const int cc = requestScope(c, "full");
    a.send(R"({"t":"allow","id":"r1","device":")" + dc + R"(","check":)" + std::to_string(cc) + "}");
    CHECK(ackOf(a, "r1").find("\"error\":\"rate-limited\"") != std::string::npos);
    f.advance(1100);
    std::size_t at = c.texts.size();
    a.send(R"({"t":"allow","id":"w1","device":")" + dc + R"(","check":)" + std::to_string(wrongPick(cc)) + "}");
    CHECK(ackOf(a, "w1").find("\"error\":\"wrong-pick\"") != std::string::npos);
    CHECK(!c.waitFor("{\"t\":\"trust\",\"pending\":false}", 2000, &at).empty());
    CHECK(f.server.deviceTier(dc) == v2::Tier::Control);
    // asked again (no cooldown in these limits): a phone may also say Not now
    f.advance(1100);
    requestScope(c, "full");
    a.send(R"({"t":"deny","id":"n1","device":")" + dc + "\"}");
    CHECK(ackOf(a, "n1").find("\"ok\":true") != std::string::npos);
    // full access from a phone: allowed, but it may not approve (no chains) and gets no list
    f.advance(1100);
    const int cc2 = requestScope(c, "full");
    a.send(R"({"t":"allow","id":"ok2","device":")" + dc + R"(","check":)" + std::to_string(cc2) + "}");
    CHECK(ackOf(a, "ok2").find("\"ok\":true") != std::string::npos);
    CHECK(!c.waitFor("{\"t\":\"tier\",\"tier\":\"trusted\"}").empty());
    f.advance(1100);
    Ws d(f.port(), f.token());
    liveDevice(f, d);
    const std::string dd = deviceOf(d);
    const int cd = requestScope(d, "charts");
    a.waitFor("\"device\":\"" + dd + "\"");
    c.pump(200);
    CHECK(c.count("\"device\":\"" + dd + "\"") == 0);
    c.send(R"({"t":"allow","id":"ch1","device":")" + dd + R"(","check":)" + std::to_string(cd) + "}");
    CHECK(ackOf(c, "ch1").find("\"error\":\"not-allowed\"") != std::string::npos);
    c.send(R"({"t":"newCode","id":"ch2"})");
    CHECK(ackOf(c, "ch2").find("\"error\":\"not-allowed\"") != std::string::npos);
    // Remove the approver (a lost phone): what it allowed drops to control
    std::size_t atb = b.texts.size(), atc = c.texts.size();
    REQUIRE(f.server.removeDevice(da));
    CHECK(!b.waitFor("{\"t\":\"tier\",\"tier\":\"control\",\"reason\":\"approver-ended\"}", 2000, &atb).empty());
    CHECK(!c.waitFor("{\"t\":\"tier\",\"tier\":\"control\",\"reason\":\"approver-ended\"}", 2000, &atc).empty());
    CHECK(f.server.deviceTier(db) == v2::Tier::Control);
    CHECK(f.server.deviceTier(dc) == v2::Tier::Control);
  }

  TEST_CASE("phone approval: the Mac's switch off, the hourly cap; no 60 s rule any more (REVIEW-7 N7-4)") {
    v2::V2Limits lim = relaxed();
    lim.approvalsPerHour = 2;
    V2Fixture f(true, lim, true);
    Ws a(f.port(), f.token());
    liveDevice(f, a);
    const std::string da = deviceOf(a);
    makeTrusted(f, a, da);
    Ws b(f.port(), f.token());
    liveDevice(f, b);
    const std::string db = deviceOf(b);
    const int cb = requestScope(b, "charts");
    REQUIRE(!a.waitFor("\"device\":\"" + db + "\"").empty());
    // off at the Mac: an empty list, every answer not-allowed
    CHECK(f.server.infoJson().find("\"phonesCanApprove\":true") != std::string::npos);
    std::size_t at = a.texts.size();
    f.server.setPhonesCanApprove(false);
    CHECK(f.server.infoJson().find("\"phonesCanApprove\":false") != std::string::npos);
    CHECK(!a.waitFor("{\"t\":\"requests\",\"list\":[]}", 2000, &at).empty());
    const std::string ok = R"({"t":"allow","id":"ID","device":")" + db + R"(","check":)" + std::to_string(cb) + "}";
    auto allowAs = [&](const std::string &id) {
      std::string s = ok;
      s.replace(s.find("ID"), 2, id);
      a.send(s);
      return ackOf(a, id);
    };
    CHECK(allowAs("off1").find("\"error\":\"not-allowed\"") != std::string::npos);
    a.send(R"({"t":"newCode","id":"off2"})");
    CHECK(ackOf(a, "off2").find("\"error\":\"not-allowed\"") != std::string::npos);
    CHECK(f.server.deviceTier(db) == v2::Tier::Control);
    at = a.texts.size();
    f.server.setPhonesCanApprove(true);
    CHECK(!a.waitFor("\"device\":\"" + db + "\"", 2000, &at).empty());
    // the hourly cap (2 here): two decisions, then rate-limited until the bucket refills
    a.send(R"({"t":"newCode","id":"h1"})");
    CHECK(ackOf(a, "h1").find("\"ok\":true") != std::string::npos);
    CHECK(allowAs("h2").find("\"ok\":true") != std::string::npos);
    CHECK(f.server.deviceTier(db) == v2::Tier::Charts);
    a.send(R"({"t":"newCode","id":"h3"})");
    CHECK(ackOf(a, "h3").find("\"error\":\"rate-limited\"") != std::string::npos);
    CHECK(v2::V2Limits{}.approvalsPerHour == 4);
  }

  TEST_CASE("New code from a phone: the code and link to it only; never past two Removes (the Mac's New code)") {
    V2Fixture f(true, relaxed());
    Ws a(f.port(), f.token());
    liveDevice(f, a);
    const std::string da = deviceOf(a);
    makeTrusted(f, a, da);
    Ws other(f.port(), f.token());
    liveDevice(f, other);
    const std::string before = f.code();
    a.send(R"({"t":"newCode","id":"n1"})");
    const std::string ack = ackOf(a, "n1");
    REQUIRE(ack.find("\"ok\":true") != std::string::npos);
    const std::string code = f.code();
    CHECK(code != before);
    CHECK(ack.find("\"code\":\"" + code + "\"") != std::string::npos);
    CHECK(ack.find("\"url\":\"http://127.0.0.1:8450/#p=" + code + "\"") != std::string::npos);
    CHECK(f.server.infoJson().find("\"pairingSec\":0,") == std::string::npos);
    other.pump(200);
    CHECK(other.count(code) == 0);  // to that phone only
    CHECK(pairToken(f.port(), code).size() == 32);  // it works
    // two Removes in a row close pairing; a phone can't reopen it, the Mac can
    f.token();  // two phones on the basic page
    f.token();
    for (int k = 0; k < 2; ++k) {
      const std::string j = f.server.infoJson();
      const auto bi = j.find("\"basic\":[{\"id\":\"");
      REQUIRE(bi != std::string::npos);
      REQUIRE(f.server.removePairing(j.substr(bi + 16, j.find('"', bi + 16) - bi - 16)));
    }
    REQUIRE(f.server.infoJson().find("\"pairingSec\":0,") != std::string::npos);
    a.send(R"({"t":"newCode","id":"n2"})");
    CHECK(ackOf(a, "n2").find("\"error\":\"not-allowed\"") != std::string::npos);
    CHECK(f.server.infoJson().find("\"pairingSec\":0,") != std::string::npos);
    f.server.newCode();
    a.send(R"({"t":"newCode","id":"n3"})");
    CHECK(ackOf(a, "n3").find("\"ok\":true") != std::string::npos);
  }
}

// ---- REVIEW-7 (D52 review): the reviewer's PoCs (round7/poc7.cpp) as ctests, and the fixes they check
namespace {
std::vector<int> picksIn(Ws &w, const std::string &dev, std::size_t *at) {
  const std::string l = w.waitFor("\"device\":\"" + dev + "\"", 2000, at);
  const auto i = l.find("\"picks\":[");
  std::vector<int> out;
  if (i == std::string::npos) return out;
  std::size_t j = i + 9;
  for (int k = 0; k < 3; ++k) {
    out.push_back(std::atoi(l.c_str() + j));
    j = l.find_first_of(",]", j) + 1;
  }
  return out;
}
std::string tierNow(V2Fixture &f, const std::string &dev) {
  const auto t = f.server.deviceTier(dev);
  return !t ? "gone" : v2::tierName(*t);
}
std::string allowMsg(const std::string &id, const std::string &dev, int check) {
  return "{\"t\":\"allow\",\"id\":\"" + id + "\",\"device\":\"" + dev + "\",\"check\":" + std::to_string(check) + "}";
}
}  // namespace

TEST_SUITE("hostkit-remote-review7") {
  TEST_CASE("N7-1: the three picks are the same on every request of a session (the check can't be told apart)") {
    V2Fixture f(true, relaxed());
    Ws a(f.port(), f.token());
    liveDevice(f, a);
    makeTrusted(f, a, deviceOf(a));
    Ws x(f.port(), f.token());
    liveDevice(f, x);
    const std::string dev = deviceOf(x);
    std::size_t at = 0;
    std::vector<int> first;
    for (int round = 0; round < 3; ++round) {
      const int check = requestScope(x, round == 1 ? "charts" : "full");
      std::vector<int> p = picksIn(a, dev, &at);
      REQUIRE(p.size() == 3);
      CHECK(std::count(p.begin(), p.end(), check) == 1);
      if (round == 0) first = p;
      else CHECK(p == first);  // before: the two decoys were redrawn, so the check was the one number in every list
      x.send(R"({"t":"trust","want":false})");
      a.waitFor("{\"t\":\"requests\",\"list\":[]}", 2000, &at);
    }
  }

  TEST_CASE("stolen full-access phone: New code, then 3 admissions before the hourly cap; Remove leaves 0") {
    V2Fixture f(true, relaxed());
    Ws s(f.port(), f.token());
    liveDevice(f, s);
    const std::string sid = deviceOf(s);
    makeTrusted(f, s, sid);
    s.send(R"({"t":"newCode","id":"n1"})");
    CHECK(ackOf(s, "n1").find("\"ok\":true") != std::string::npos);
    int admitted = 0;
    std::vector<std::string> ids;
    std::string last;
    for (int i = 0; i < 5; ++i) {
      std::this_thread::sleep_for(std::chrono::milliseconds(300));  // under v1's per-address budget (30/s)
      const std::string r = pairRaw(f.port(), f.code());
      const auto tk = r.find("{\"token\":\"");
      if (tk == std::string::npos) MESSAGE("pair " << i << ": " << r);
      REQUIRE(tk != std::string::npos);
      Ws w(f.port(), r.substr(tk + 10, 32));  // (one at a time: v1's 4 sockets per address, v2 on without /full/)
      liveDevice(f, w);
      ids.push_back(deviceOf(w));
      const int check = requestScope(w, "full");
      s.send(allowMsg("a" + std::to_string(i), ids.back(), check));
      last = ackOf(s, "a" + std::to_string(i));
      if (last.find("\"ok\":true") != std::string::npos) ++admitted;
    }
    CHECK(admitted == 3);  // New code + 3 = the 4 an hour
    CHECK(last.find("\"error\":\"rate-limited\"") != std::string::npos);
    const std::string info = f.server.infoJson();
    CHECK(info.find("\"admitted\":[\"" + ids[0] + "\",\"" + ids[1] + "\",\"" + ids[2] + "\"]") != std::string::npos);
    REQUIRE(f.server.removeDevice(sid));
    int still = 0;
    for (const std::string &d : ids) still += f.server.deviceTier(d) == v2::Tier::Trusted;
    CHECK(still == 0);
    CHECK(f.server.infoJson().find("\"lastRevocation\":{\"n\":1,\"reason\":\"approver-ended\"") != std::string::npos);
  }

  TEST_CASE("S7-2: the approver going idle ends its admissions; Phones can approve off ends every admission") {
    v2::V2Limits lim = relaxed();
    lim.trustedIdleMs = 10000;
    V2Fixture f(true, lim, true);  // fake clock
    Ws a(f.port(), f.token());
    liveDevice(f, a);
    const std::string aid = deviceOf(a);
    makeTrusted(f, a, aid);
    Ws x(f.port(), f.token());
    liveDevice(f, x);
    const std::string xid = deviceOf(x);
    a.send(allowMsg("a1", xid, requestScope(x, "full")));
    REQUIRE(ackOf(a, "a1").find("\"ok\":true") != std::string::npos);
    std::size_t at = x.texts.size();
    for (int i = 0; i < 6; ++i) {  // x keeps pinging, the approver is silent
      f.advance(2500);
      x.send(R"({"t":"ping"})");
      x.pump(20);
    }
    CHECK(tierNow(f, aid) == "control");
    CHECK(tierNow(f, xid) == "control");  // before: still "trusted" until the shared 24 h
    CHECK(!x.waitFor(R"({"t":"tier","tier":"control","reason":"approver-ended"})", 2000, &at).empty());
    CHECK(f.server.infoJson().find("\"reason\":\"approver-ended\",\"by\":\"" + aid + "\"") != std::string::npos);
    CHECK(f.server.infoJson().find("\"devices\":[{\"id\":\"" + xid + "\"") != std::string::npos);
    // the switch: Ryan's phone (allowed again at the Mac) admits x again; Phones can approve off ends it
    a.send(R"({"t":"ping"})");
    a.pump(20);
    makeTrusted(f, a, aid);
    f.advance(10);
    x.send(R"({"t":"ping"})");
    a.send(allowMsg("a2", xid, requestScope(x, "charts")));
    REQUIRE(ackOf(a, "a2").find("\"ok\":true") != std::string::npos);
    CHECK(tierNow(f, xid) == "charts");
    at = x.texts.size();
    f.server.setPhonesCanApprove(false);
    CHECK(tierNow(f, xid) == "control");
    CHECK(tierNow(f, aid) == "trusted");  // the Mac's own Allow stays
    CHECK(!x.waitFor(R"({"t":"tier","tier":"control","reason":"approvals-off"})", 2000, &at).empty());
    CHECK(f.server.infoJson().find("\"reason\":\"approvals-off\"") != std::string::npos);
  }

  TEST_CASE("N7-4: no 60 s approver rule: a phone silent for 50 s still approves (the rule never was a boundary)") {
    V2Fixture f(true, relaxed(), true);
    Ws a(f.port(), f.token());
    liveDevice(f, a);
    makeTrusted(f, a, deviceOf(a));
    Ws x(f.port(), f.token());
    liveDevice(f, x);
    const std::string xid = deviceOf(x);
    const int check = requestScope(x, "charts");
    f.advance(50000);  // (inside the sockets' 60 s idle limit)
    a.send(allowMsg("q1", xid, check));
    CHECK(ackOf(a, "q1").find("\"ok\":true") != std::string::npos);
  }

  TEST_CASE("N7-2: a Mac 'Charts & notes only' can't be raised by a phone (macLimited); the Mac's Allow to full can") {
    V2Fixture f(true, relaxed());
    Ws a(f.port(), f.token());
    liveDevice(f, a);
    makeTrusted(f, a, deviceOf(a));
    Ws x(f.port(), f.token());
    liveDevice(f, x);
    const std::string xid = deviceOf(x);
    int check = requestScope(x, "full");
    REQUIRE(f.server.allowDeviceAs(xid, check, v2::Tier::Charts));  // Ryan at the Mac: "Charts & notes only"
    CHECK(f.server.infoJson().find("\"macLimited\":true") != std::string::npos);
    check = requestScope(x, "full");  // the guest asks again for full
    a.send(allowMsg("r1", xid, check));
    CHECK(ackOf(a, "r1").find("\"error\":\"not-allowed\"") != std::string::npos);
    CHECK(tierNow(f, xid) == "charts");
    a.send(R"({"t":"allow","id":"r2","device":")" + xid + R"(","check":)" + std::to_string(check)
           + R"(,"scope":"charts"})");  // charts it may confirm (no raise)
    CHECK(ackOf(a, "r2").find("\"error\":\"invalid\"") == std::string::npos);
    check = requestScope(x, "full");
    REQUIRE(f.server.allowDevice(xid, check));  // only the Mac lifts it
    CHECK(tierNow(f, xid) == "trusted");
    CHECK(f.server.infoJson().find("\"macLimited\":true") == std::string::npos);
    REQUIRE(f.server.setDeviceCharts(xid));  // Make charts at the Mac limits it too
    CHECK(f.server.infoJson().find("\"macLimited\":true") != std::string::npos);
  }

  TEST_CASE("Ryan: a Mac Allow raising a phone-approved charts device to full starts a fresh 24 h, the Mac its "
            "approver") {
    v2::V2Limits lim = relaxed();
    lim.trustedIdleMs = 0;
    V2Fixture f(true, lim, true);
    Ws a(f.port(), f.token());
    liveDevice(f, a);
    const std::string aid = deviceOf(a);
    makeTrusted(f, a, aid);
    f.advance(30000);
    a.send(R"({"t":"ping"})");
    Ws x(f.port(), f.token());
    liveDevice(f, x);
    const std::string xid = deviceOf(x);
    a.send(allowMsg("c1", xid, requestScope(x, "charts")));
    REQUIRE(ackOf(a, "c1").find("\"ok\":true") != std::string::npos);
    std::string info = f.server.infoJson();
    CHECK(info.find("\"approvedBy\":\"" + aid + "\"") != std::string::npos);
    CHECK(info.find("\"trustedSinceSec\":30,") != std::string::npos);  // the approver's clock
    const int check = requestScope(x, "full");
    REQUIRE(f.server.allowDevice(xid, check));
    info = f.server.infoJson();
    CHECK(info.find("\"approvedBy\":\"" + aid + "\"") == std::string::npos);
    const auto at = info.find("\"id\":\"" + xid + "\"");
    REQUIRE(at != std::string::npos);
    CHECK(info.find("\"trustedSinceSec\":0,", at) < info.find('}', at));  // fresh at the Mac's Allow
    // and Remove of the phone no longer takes it
    REQUIRE(f.server.removeDevice(aid));
    CHECK(tierNow(f, xid) == "trusted");
  }

  TEST_CASE("S7-1: the page hears every tier change and device gone ({\"t\":\"tier\",\"device\",\"tier\"} notices)") {
    V2Fixture f(true, relaxed());
    Ws x(f.port(), f.token());
    liveDevice(f, x);
    const std::string xid = deviceOf(x);
    REQUIRE(f.server.allowDevice(xid, requestScope(x, "charts")));
    std::size_t at = 0;
    CHECK(!f.pageWait("{\"t\":\"tier\",\"device\":\"" + xid + "\",\"tier\":\"charts\"}", 2000, &at).first.empty());
    REQUIRE(f.server.setDeviceControl(xid));
    CHECK(!f.pageWait("{\"t\":\"tier\",\"device\":\"" + xid + "\",\"tier\":\"control\"}", 2000, &at).first.empty());
    REQUIRE(f.server.removeDevice(xid));
    const auto m = f.pageWait("{\"t\":\"tier\",\"device\":\"" + xid + "\",\"tier\":null}", 2000, &at);
    CHECK(m.first == "{\"device\":null}");  // a server notice
  }
}

// ---- D52 page 2 follow-up: the phones' request list says when the Mac capped a device at Charts & notes
TEST_SUITE("hostkit-remote-d52-core2") {
  TEST_CASE("requests list: macLimited on each entry (false, then true after the Mac's 'Charts & notes only')") {
    V2Fixture f(true, relaxed());
    Ws a(f.port(), f.token());
    liveDevice(f, a);
    makeTrusted(f, a, deviceOf(a));
    Ws x(f.port(), f.token());
    liveDevice(f, x);
    const std::string xid = deviceOf(x);
    std::size_t at = 0;
    int check = requestScope(x, "full");
    std::string l = a.waitFor("\"device\":\"" + xid + "\"", 2000, &at);
    REQUIRE(!l.empty());
    CHECK(l.find("\"macLimited\":false}") != std::string::npos);
    REQUIRE(f.server.allowDeviceAs(xid, check, v2::Tier::Charts));  // Ryan at the Mac: "Charts & notes only"
    check = requestScope(x, "full");  // the guest asks for full again
    l = a.waitFor("\"device\":\"" + xid + "\"", 2000, &at);
    REQUIRE(!l.empty());
    CHECK(l.find("\"macLimited\":true}") != std::string::npos);
    const std::string info = f.server.infoJson();  // Settings' request cards carry it too
    const auto rq = info.find("\"requests\":[");
    REQUIRE(rq != std::string::npos);
    CHECK(info.find("\"macLimited\":true}", rq) != std::string::npos);
    // a phone's full grant is refused, as the cap says
    a.send(allowMsg("m1", xid, check));
    CHECK(ackOf(a, "m1").find("\"error\":\"not-allowed\"") != std::string::npos);
  }
}


TEST_SUITE("hostkit-remote-d52-core2") {
  TEST_CASE("lastRevocation names the approver whose drop cascaded (by / byName); the Mac's switch is by null") {
    V2Fixture f(true, relaxed());
    Ws a(f.port(), f.token());
    liveDevice(f, a, R"(,"name":"Ryan's iPhone")");
    const std::string aid = deviceOf(a);
    makeTrusted(f, a, aid);
    Ws x(f.port(), f.token());
    liveDevice(f, x);
    const std::string xid = deviceOf(x);
    a.send(allowMsg("a1", xid, requestScope(x, "charts")));
    REQUIRE(ackOf(a, "a1").find("\"ok\":true") != std::string::npos);
    // the switch: the Mac's, so no approver
    f.server.setPhonesCanApprove(false);
    std::string info = f.server.infoJson();
    CHECK(info.find("\"lastRevocation\":{\"n\":1,\"reason\":\"approvals-off\",\"by\":null,\"byName\":null,")
          != std::string::npos);
    f.server.setPhonesCanApprove(true);
    a.send(allowMsg("a2", xid, requestScope(x, "charts")));
    REQUIRE(ackOf(a, "a2").find("\"ok\":true") != std::string::npos);
    // Remove the approving phone: its name, though it is gone from the registry
    REQUIRE(f.server.removeDevice(aid));
    info = f.server.infoJson();
    CHECK(info.find("\"lastRevocation\":{\"n\":2,\"reason\":\"approver-ended\",\"by\":\"" + aid
                    + "\",\"byName\":\"Ryan's iPhone\",\"devices\":[{\"id\":\"" + xid + "\"")
          != std::string::npos);
  }
}

// ---- switch-on review A (poc_a.cpp A-3): one code-paired token can't hold every slot
namespace {
/** An authed v1 WebSocket with `token` from `ip` (the raw socket), or -1 when refused before its 101. */
int authedV1(std::uint16_t port, const char *ip, const std::string &token) {
  const int fd = dialBuf(port, ip, 0);
  sendAll(fd, "GET /ws HTTP/1.1\r\nHost: 127.0.0.1:8450\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
              "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n");
  std::string r;
  char b[4096];
  const std::int64_t end = msNow() + 500;
  while (msNow() < end && r.find("\r\n\r\n") == std::string::npos) {
    pollfd p{fd, POLLIN, 0};
    if (poll(&p, 1, 20) <= 0) continue;
    const ssize_t n = recv(fd, b, sizeof b, 0);
    if (n <= 0) break;
    r.append(b, static_cast<std::size_t>(n));
  }
  if (r.rfind("HTTP/1.1 101", 0) != 0) {
    close(fd);
    return -1;
  }
  sendAll(fd, frame("{\"auth\":\"" + token + "\"}"));
  return fd;
}
/** Is the socket still open (no close frame, no EOF)? Reads what is there. */
bool stillOpen(int fd) {
  char b[8192];
  for (;;) {
    pollfd p{fd, POLLIN, 0};
    if (poll(&p, 1, 10) <= 0) return true;
    const ssize_t n = recv(fd, b, sizeof b, 0);
    if (n <= 0) return false;
    for (ssize_t q = 0; q < n; ++q) {
      if (static_cast<unsigned char>(b[q]) == 0x88) return false;
    }
  }
}
}  // namespace

TEST_SUITE("hostkit-remote-switchon-a") {
  TEST_CASE("S1: one token from one address holds at most kMaxSocketsPerToken authed sockets; pairing and a band "
            "phone's PANIC reconnect get in; a trusted token keeps its limits") {
    for (const char *ip : {"127.0.0.2", "127.0.0.6", "127.0.0.7"}) {
      if (!canBind(ip)) {
        MESSAGE("no " << ip << ": skipped");
        return;
      }
    }
    SmallApp a;
    V2Fixture f(true, relaxed(), false, a.app);
    REQUIRE(f.server.fullOn());
    const std::string bandTok = f.token();          // a band phone (127.0.0.1)
    const std::string evil = f.token("127.0.0.2");  // the code holder's one pairing
    std::vector<int> held;
    for (int k = 0; k < 30; ++k) {
      const int fd = authedV1(f.port(), "127.0.0.2", evil);
      if (fd >= 0) held.push_back(fd);
      std::this_thread::sleep_for(std::chrono::milliseconds(30));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    int alive = 0;
    for (int fd : held) alive += stillOpen(fd) ? 1 : 0;
    CHECK(alive <= Server::kMaxSocketsPerToken);  // the PoC: 24
    CHECK(alive >= 1);
    int pairOk = 0, bandOk = 0;
    for (int k = 0; k < 10; ++k) {
      if (!newcomer(f.port(), "127.0.0.6").empty()) ++pairOk;
      if (v1PanicReconnect(f.port(), "127.0.0.7", bandTok, 1500)) ++bandOk;
      std::this_thread::sleep_for(std::chrono::milliseconds(200));
    }
    CHECK(pairOk == 10);  // the PoC: 0/10
    CHECK(bandOk == 10);  // the PoC: 0/10
    for (int fd : held) close(fd);
    // a trusted device's token keeps the existing limits: 4 sockets of Ryan's phone stay open
    Ws t(f.port(), bandTok);
    helloWithBase(t);
    makeTrusted(f, t, deviceOf(t));
    std::vector<int> mine;
    for (int k = 0; k < 3; ++k) {
      const int fd = authedV1(f.port(), "127.0.0.1", bandTok);
      REQUIRE(fd >= 0);
      mine.push_back(fd);
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    for (int fd : mine) CHECK(stillOpen(fd));
    t.pump(50);
    CHECK(t.closes.empty());
    for (int fd : mine) close(fd);
    CHECK(Server::kMaxSocketsPerToken == 3);
  }

  TEST_CASE("S1 re-check: 8 tokens minted from one address (Service::pair's 8) hold at most kMaxPairedPerIp authed "
            "sockets between them; a fresh pairing gets in; another address's tokens are not counted") {
    for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.6"}) {
      if (!canBind(ip)) {
        MESSAGE("no " << ip << ": skipped");
        return;
      }
    }
    SmallApp a;
    V2Fixture f(true, relaxed(), false, a.app);
    REQUIRE(f.server.fullOn());
    std::vector<std::string> toks;
    for (int k = 0; k < 8; ++k) toks.push_back(f.token("127.0.0.2"));  // one code holder, 8 pairings
    const std::string other = f.token("127.0.0.3");
    const int otherFd = authedV1(f.port(), "127.0.0.3", other);
    REQUIRE(otherFd >= 0);
    std::vector<int> held;
    for (int r = 0; r < 4; ++r) {
      for (const std::string &t : toks) {
        const int fd = authedV1(f.port(), "127.0.0.2", t);
        if (fd >= 0) held.push_back(fd);
        std::this_thread::sleep_for(std::chrono::milliseconds(30));
      }
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(400));
    int alive = 0;
    for (int fd : held) alive += stillOpen(fd) ? 1 : 0;
    CHECK(alive <= Server::kMaxPairedPerIp);  // before: 24 (8 × 3), pairing 0/10
    CHECK(alive >= 1);
    CHECK(stillOpen(otherFd));
    int pairOk = 0;
    for (int k = 0; k < 10; ++k) {
      if (!newcomer(f.port(), "127.0.0.6").empty()) ++pairOk;
      std::this_thread::sleep_for(std::chrono::milliseconds(200));
    }
    CHECK(pairOk == 10);
    for (int fd : held) close(fd);
    close(otherFd);
    CHECK(Server::kMaxPairedPerIp == 8);  // re-check 2: 8 (it was 4); the global cap bounds the total
  }

  TEST_CASE("v1 (re-check): with the full page off, 4 basic-page tabs on one token stay open (no token cap)") {
    SmallApp a;
    V2Fixture f(false, relaxed(), false, a.app);
    REQUIRE(!f.server.fullOn());
    const std::string tok = f.token();
    std::vector<int> tabs;
    for (int k = 0; k < 4; ++k) {
      const int fd = authedV1(f.port(), "127.0.0.1", tok);
      REQUIRE(fd >= 0);
      tabs.push_back(fd);
      std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(400));
    for (int fd : tabs) CHECK(stillOpen(fd));  // before: the oldest closed with 1013 as each 4th authed
    for (int fd : tabs) close(fd);
  }
}

TEST_SUITE("hostkit-remote-switchon-a") {
  TEST_CASE("N3: a phone's Not now and wrong pick end a request without the cooldown; the Mac's Not now starts it") {
    v2::V2Limits lim = relaxed();
    lim.trustCooldownMs = 30000;  // the shipped cooldown (relaxed() has none)
    V2Fixture f(true, lim);
    Ws a(f.port(), f.token());  // a full-access phone (stolen, say)
    liveDevice(f, a);
    makeTrusted(f, a, deviceOf(a));
    Ws x(f.port(), f.token());  // Ryan's laptop asking for full access
    liveDevice(f, x);
    const std::string xid = deviceOf(x);
    int check = requestScope(x, "full");
    a.send(R"({"t":"deny","id":"d1","device":")" + xid + "\"}");
    CHECK(ackOf(a, "d1").find("\"ok\":true") != std::string::npos);
    std::this_thread::sleep_for(std::chrono::milliseconds(1100));  // S2's 1 s rule
    check = requestScope(x, "full");  // asks again at once: no cooldown
    a.send(allowMsg("w1", xid, check == 99 ? 98 : check + 1));
    CHECK(ackOf(a, "w1").find("\"error\":\"wrong-pick\"") != std::string::npos);
    std::this_thread::sleep_for(std::chrono::milliseconds(1100));
    check = requestScope(x, "full");  // again at once; the Mac's Allow still works
    REQUIRE(f.server.allowDevice(xid, check));
    CHECK(f.server.deviceTier(xid) == v2::Tier::Trusted);
    // the Mac's Not now still starts the cooldown
    Ws y(f.port(), f.token());
    liveDevice(f, y);
    const std::string yid = deviceOf(y);
    requestScope(y, "charts");
    std::this_thread::sleep_for(std::chrono::milliseconds(1100));
    REQUIRE(f.server.denyDevice(yid));
    std::size_t at = y.texts.size();
    y.send(R"({"t":"trust","want":true,"scope":"charts"})");
    CHECK(!y.waitFor("\"error\":\"wait\"", 2000, &at).empty());
  }
}

// ---- reserve follow-ups (switch-on A re-check 2; cifix-933f011 S1, N1-N3): the strike map, the global non-trusted
// cap, NAT'd phones, a reconnect whose auth comes one congested Wi-Fi round trip after its 101, the pre-read's nits.
namespace {
/** An upgrade from `ip` that has had its 101 (the raw socket; nothing sent after the head), or -1. */
int upgradedOnly(std::uint16_t port, const char *ip) {
  const int fd = dialBuf(port, ip, 0);
  sendAll(fd, "GET /ws HTTP/1.1\r\nHost: 127.0.0.1:8450\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
              "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n");
  std::string r;
  char b[4096];
  const std::int64_t end = msNow() + 1000;
  while (msNow() < end && r.find("\r\n\r\n") == std::string::npos) {
    pollfd p{fd, POLLIN, 0};
    if (poll(&p, 1, 20) <= 0) continue;
    const ssize_t n = recv(fd, b, sizeof b, 0);
    if (n <= 0) break;
    r.append(b, static_cast<std::size_t>(n));
  }
  if (r.rfind("HTTP/1.1 101", 0) != 0) {
    close(fd);
    return -1;
  }
  return fd;
}
/** v1PanicReconnect with `delay` ms between the 101 and the auth frame (a phone's Wi-Fi round trip; cifix S1). */
bool v1ReconnectAfter(std::uint16_t port, const char *ip, const std::string &token, int ms, int delay) {
  const int fd = dialBuf(port, ip, 0);
  sendAll(fd, "GET /ws HTTP/1.1\r\nHost: 127.0.0.1:8450\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
              "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n");
  std::string r;
  char b[4096];
  bool sentAuth = false, sentPanic = false;
  const std::int64_t end = msNow() + ms;
  while (msNow() < end) {
    pollfd p{fd, POLLIN, 0};
    if (poll(&p, 1, 20) <= 0) continue;
    const ssize_t n = recv(fd, b, sizeof b, 0);
    if (n <= 0) break;
    r.append(b, static_cast<std::size_t>(n));
    if (!sentAuth && r.find("\r\n\r\n") != std::string::npos && r.rfind("HTTP/1.1 101", 0) == 0) {
      std::this_thread::sleep_for(std::chrono::milliseconds(delay));
      sendAll(fd, frame("{\"auth\":\"" + token + "\"}"));
      sentAuth = true;
    }
    if (sentAuth && !sentPanic && r.find("\"ready\"") != std::string::npos) {
      sendAll(fd, frame(R"({"cmd":"panic","id":"pd"})"));
      sentPanic = true;
    }
    if (r.find("\"id\":\"pd\",\"ok\":true") != std::string::npos) {
      close(fd);
      return true;
    }
  }
  close(fd);
  return false;
}
/** Park the server thread in its command hook (a v1 PANIC on the authed socket `trig`); release with f.hold = false. */
void holdServer(V2Fixture &f, int trig) {
  static int n = 0;  // a new id each time (a repeated id is answered from the dedupe cache, no command)
  f.hold = true;
  sendAll(trig, frame("{\"cmd\":\"panic\",\"id\":\"hold" + std::to_string(++n) + "\"}"));
  const std::int64_t end = msNow() + 3000;
  while (!f.held && msNow() < end) std::this_thread::sleep_for(std::chrono::milliseconds(1));
  if (!f.held) {
    std::string got;
    char b[8192];
    for (;;) {
      pollfd p{trig, POLLIN, 0};
      if (poll(&p, 1, 10) <= 0) break;
      const ssize_t n = recv(trig, b, sizeof b, 0);
      if (n <= 0) {
        got += "<EOF>";
        break;
      }
      for (ssize_t q = 0; q < n; ++q) got += (b[q] >= 32 && b[q] < 127) ? b[q] : '.';
    }
    INFO("the trigger socket got: " << got);
    REQUIRE(f.held.load());
  }
}
/** The status line of what `fd` receives within `ms` ("" when closed unanswered or nothing came). */
std::string statusOf(int fd, int ms = 1500) {
  std::string r;
  char b[2048];
  const std::int64_t end = msNow() + ms;
  while (msNow() < end && r.find("\r\n") == std::string::npos) {
    pollfd p{fd, POLLIN, 0};
    if (poll(&p, 1, 20) <= 0) continue;
    const ssize_t n = recv(fd, b, sizeof b, 0);
    if (n <= 0) break;
    r.append(b, static_cast<std::size_t>(n));
  }
  return r.substr(0, r.find("\r\n"));
}
/** EOF (or a reset) on `fd` within `ms`? */
bool eofWithin(int fd, int ms) {
  char b[4096];
  const std::int64_t end = msNow() + ms;
  while (msNow() < end) {
    pollfd p{fd, POLLIN, 0};
    if (poll(&p, 1, 20) <= 0) continue;
    if (recv(fd, b, sizeof b, 0) <= 0) return true;
  }
  return false;
}
/**
 * A server-to-client frame stream after its 101 (`buf` keeps a partial frame between calls): false once a close frame
 * or EOF came. stillOpen() looks for a 0x88 byte anywhere, which a 136-byte frame's length also is.
 */
bool wsOpen(int fd, std::string &buf) {
  char b[8192];
  for (;;) {
    pollfd p{fd, POLLIN, 0};
    if (poll(&p, 1, 10) <= 0) break;
    const ssize_t n = recv(fd, b, sizeof b, 0);
    if (n <= 0) return false;
    buf.append(b, static_cast<std::size_t>(n));
  }
  for (;;) {
    if (buf.size() < 2) return true;
    std::uint64_t len = static_cast<std::uint8_t>(buf[1]) & 0x7F;
    std::size_t hdr = 2;
    if (len == 126) {
      if (buf.size() < 4) return true;
      len = (static_cast<std::uint64_t>(static_cast<std::uint8_t>(buf[2])) << 8) | static_cast<std::uint8_t>(buf[3]);
      hdr = 4;
    } else if (len == 127) {
      if (buf.size() < 10) return true;
      len = 0;
      for (int k = 0; k < 8; ++k) len = (len << 8) | static_cast<std::uint8_t>(buf[2 + k]);
      hdr = 10;
    }
    if ((static_cast<std::uint8_t>(buf[0]) & 0x0F) == 0x8) return false;
    if (buf.size() < hdr + len) return true;
    buf.erase(0, hdr + len);
  }
}
/** wsOpen over a set of sockets (`bufs` parallel to `fds`): how many are open. */
int openCount(const std::vector<int> &fds, std::vector<std::string> &bufs) {
  bufs.resize(fds.size());
  int n = 0;
  for (std::size_t i = 0; i < fds.size(); ++i) n += wsOpen(fds[i], bufs[i]) ? 1 : 0;
  return n;
}
}  // namespace

TEST_SUITE("hostkit-remote-reserve2") {
  TEST_CASE("re-check 2 strike map: only strikes younger than 60 s count; a full map never refuses a new address") {
    StrikeMap m(Server::kShieldStrikeMs, Server::kStrikesMax);
    for (std::size_t i = 0; i < Server::kStrikesMax; ++i) m.strike("10.0." + std::to_string(i), 0);
    CHECK(m.size() == Server::kStrikesMax);
    CHECK(m.struck("10.0.7", 1000));
    CHECK_FALSE(m.struck("192.168.1.20", 1000));   // before: a full map struck every new address (fail closed)
    CHECK_FALSE(m.struck("192.168.1.20", 61000));  // …for good, until a restart (no new strike pruned it)
    CHECK_FALSE(m.struck("10.0.7", 60000));        // expired
    m.strike("192.168.1.21", 61000);               // pruned as it goes: only live strikes are kept
    CHECK(m.size() == 1);
    CHECK(m.struck("192.168.1.21", 61000));
    CHECK_FALSE(m.struck("192.168.1.21", 121000));
    // live strikes past the cap (never reached: the shield cap allows ~480 a minute): the oldest goes, never the new
    StrikeMap small(60000, 4);
    for (int i = 0; i < 6; ++i) small.strike("a" + std::to_string(i), i);
    CHECK(small.size() == 4);
    CHECK(small.struck("a5", 10));
    CHECK_FALSE(small.struck("a0", 10));
    CHECK_FALSE(small.struck("never", 10));
  }

  TEST_CASE("re-check 2 link-local: with v2 on a 169.254 peer is local only when it dialed the Mac's own 169.254 "
            "address (reserve skeptic S-1); v1 takes it as before") {
    const char *ip = "169.254.77.2";
    if (!canBind(ip)) {
      MESSAGE("no " << std::string(ip) << " on this machine (add 169.254.77.2/32 to lo): skipped");
      return;
    }
    const std::string req = "GET /api/state HTTP/1.1\r\nHost: 127.0.0.1:8450\r\n\r\n";
    {
      V2Fixture f(true);  // bound to 127.0.0.1: the peer dialed a non-link-local address of the Mac
      CHECK(httpOnce(f.port(), req, ip).empty());
    }
    {
      V2Fixture f(false);  // v1: as before
      CHECK(httpOnce(f.port(), req, ip).rfind("HTTP/1.1 401", 0) == 0);
    }
    // a server on the Mac's own 169.254 address (a phone on the same self-assigned link): answered. Before: refused
    // here unless some other, non-loopback interface held a 169.254 address
    Server srv(ServerHooks{}, Limits{}, ServerTimeouts{});
    REQUIRE(srv.setV2Enabled(true));
    StartOptions o;
    o.bind = ip;
    o.anyPort = true;
    std::string err;
    REQUIRE(srv.start(o, &err));
    const int fd = socket(AF_INET, SOCK_STREAM, 0);
    sockaddr_in a{};
    a.sin_family = AF_INET;
    inet_pton(AF_INET, ip, &a.sin_addr);
    REQUIRE(bind(fd, reinterpret_cast<sockaddr *>(&a), sizeof a) == 0);
    a.sin_port = htons(srv.port());
    REQUIRE(connect(fd, reinterpret_cast<sockaddr *>(&a), sizeof a) == 0);
    sendAll(fd, req);
    CHECK(statusOf(fd) == "HTTP/1.1 401 Unauthorized");
    close(fd);
    srv.stop();
  }

  TEST_CASE("cifix N1 / N2: the pre-read runs only when a newcomer needs room; reserve sockets it answered free their "
            "slot in the same pass (4 bogus requests + a pairing in one pass: the pairing gets in)") {
    std::vector<std::string> need{"127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.6"};
    for (int i = 0; i < 7; ++i) need.push_back("127.0.0." + std::to_string(10 + i));
    for (const std::string &ip : need) {
      if (!canBind(ip.c_str())) {
        MESSAGE("no " << ip << ": skipped");
        return;
      }
    }
    SmallApp a;
    ServerTimeouts to;
    to.sendBufferBytes = 4096;
    V2Fixture f(true, relaxed(), false, a.app, to);
    const int trig = authedV1(f.port(), "127.0.0.1", f.token());
    REQUIRE(trig >= 0);
    std::vector<std::unique_ptr<Reader>> readers;  // the round-7 precondition: normal room full, nothing may go
    for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.4"}) {
      for (int i = 0; i < 4; ++i) readers.push_back(std::make_unique<Reader>(f.port(), ip, "/v/b1/js/huge6.js",
                                                                           256 * 1024));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(1500));
    const std::string bogus = "GET /api/nope HTTP/1.1\r\nHost: 127.0.0.1:8450\r\n\r\n";
    // N2: three newcomers into free reserve slots in one pass: nobody needs to go, so nothing is pre-read
    const std::uint64_t reads0 = f.server.reservePreReads();
    holdServer(f, trig);
    std::vector<int> fds;
    for (int i = 0; i < 3; ++i) {
      fds.push_back(dialBuf(f.port(), ("127.0.0." + std::to_string(10 + i)).c_str(), 0));
      sendAll(fds.back(), bogus);
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    f.hold = false;
    for (int fd : fds) CHECK(statusOf(fd) == "HTTP/1.1 404 Not Found");  // in the reserve, answered by the poll loop
    CHECK(f.server.reservePreReads() == reads0);  // before: 3 (each newcomer read the ones before it)
    for (int fd : fds) close(fd);
    fds.clear();
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    // N1: four whole bogus requests, then a pairing, in one pass. The pairing's pre-read answers all four (404,
    // flushed): they no longer count, so it gets a slot. Before: closing sockets are unpickable, and it was refused
    holdServer(f, trig);
    for (int i = 0; i < 4; ++i) {
      fds.push_back(dialBuf(f.port(), ("127.0.0." + std::to_string(13 + i)).c_str(), 0));
      sendAll(fds.back(), bogus);
    }
    const int pair = dialBuf(f.port(), "127.0.0.6", 0);
    sendAll(pair, "POST /api/pair HTTP/1.1\r\nHost: 127.0.0.1:8450\r\nContent-Type: application/json\r\n"
                  "Content-Length: 17\r\nConnection: close\r\n\r\n{\"code\":\"000000\"}");
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    f.hold = false;
    CHECK(statusOf(pair) == "HTTP/1.1 403 Forbidden");  // a wrong code, answered: it had a slot (before: "")
    for (int fd : fds) CHECK(statusOf(fd) == "HTTP/1.1 404 Not Found");
    CHECK(f.server.reservePreReads() > reads0);  // (that pass did need room)
    for (int fd : fds) close(fd);
    close(pair);
    close(trig);
    for (auto &r : readers) CHECK(!r->eof);
  }

  TEST_CASE("cifix N3: an exception while a newcomer is being admitted closes the newcomer's socket (no fd leak)") {
    V2Fixture f(true);
    const int trig = authedV1(f.port(), "127.0.0.1", f.token());
    REQUIRE(trig >= 0);
    holdServer(f, trig);
    f.throwOnce = true;  // the next clock read on the server thread throws: acceptAll's, after accept()
    const int n = dialBuf(f.port(), "127.0.0.1", 0);
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    f.hold = false;
    CHECK(eofWithin(n, 2000));  // before: its fd leaked (accepted, then the unwind skipped it): no EOF, ever
    CHECK_FALSE(f.throwOnce.load());
    CHECK(eofWithin(trig, 2000));  // loop()'s catch dropped the rest, as it always did
    close(n);
    close(trig);
    CHECK(f.token().size() == 32);  // and the server goes on
  }
}

TEST_SUITE("hostkit-remote-switchon-a") {
  TEST_CASE("re-check 2: 8 tokens used from 6 addresses hold at most 20 non-trusted authed sockets; a fresh pairing "
            "gets in; a trusted device's sockets are not counted") {
    for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.5", "127.0.0.6", "127.0.0.7",
                           "127.0.0.8"}) {
      if (!canBind(ip)) {
        MESSAGE("no " << std::string(ip) << ": skipped");
        return;
      }
    }
    SmallApp a;
    V2Fixture f(true, relaxed(), false, a.app);
    REQUIRE(f.server.fullOn());
    const char *from[] = {"127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.5", "127.0.0.6", "127.0.0.7"};
    // each token 3 (kMaxSocketsPerToken), each address 4: within both caps. Past 20 the sockets come in through the
    // reserve (2/s per address): a refused one tries again
    const auto fill = [&](const std::vector<std::string> &toks, std::vector<int> &held) {
      for (int r = 0; r < 3; ++r) {
        for (std::size_t k = 0; k < toks.size(); ++k) {
          for (int n = 0; n < 8; ++n) {
            const int fd = authedV1(f.port(), from[(r * 8 + static_cast<int>(k)) % 6], toks[k]);
            if (fd >= 0) {
              held.push_back(fd);
              break;
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(300));
          }
          std::this_thread::sleep_for(std::chrono::milliseconds(30));
        }
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(400));
    };
    std::vector<std::string> toks;
    for (int k = 0; k < 8; ++k) toks.push_back(f.token("127.0.0.2"));  // one code holder, 8 pairings
    std::vector<int> held;
    fill(toks, held);
    std::vector<std::string> bufs;
    CHECK(openCount(held, bufs) == f.server.maxPairedNonTrusted());  // before: 24 (the reserve refused at 24)
    int pairOk = 0;
    for (int k = 0; k < 10; ++k) {  // (a phone's pace: the reserve's 2/s per address)
      if (!newcomer(f.port(), "127.0.0.8").empty()) ++pairOk;
      std::this_thread::sleep_for(std::chrono::milliseconds(600));
    }
    CHECK(pairOk == 10);  // before: 0/10
    for (int fd : held) close(fd);
    held.clear();
    bufs.clear();
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    // Ryan's trusted phone (its pairing pushes out the oldest of the 8): its sockets come in on top of the 20 and
    // close none of them
    const std::string mineTok = f.token();
    Ws t(f.port(), mineTok);
    helloWithBase(t);
    makeTrusted(f, t, deviceOf(t));
    fill(std::vector<std::string>(toks.begin() + 1, toks.end()), held);  // 7 tokens: 21
    const int alive = openCount(held, bufs);
    CHECK(alive == f.server.maxPairedNonTrusted());  // re-check 2 S-2: the trusted socket is outside the 20
    std::vector<int> mine;
    for (int k = 0; k < 3; ++k) {
      int fd = -1;
      for (int n = 0; n < 8 && fd < 0; ++n) {
        fd = authedV1(f.port(), "127.0.0.1", mineTok);
        if (fd < 0) std::this_thread::sleep_for(std::chrono::milliseconds(300));
      }
      REQUIRE(fd >= 0);
      mine.push_back(fd);
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    std::vector<std::string> mineBufs;
    CHECK(openCount(mine, mineBufs) == 3);
    CHECK(openCount(held, bufs) == alive);
    t.pump(50);
    CHECK(t.closes.empty());
    for (int fd : mine) close(fd);
    for (int fd : held) close(fd);
    CHECK(f.server.maxPairedNonTrusted() == 20);
  }

  TEST_CASE("re-check 2: 5 phones behind one NAT address keep their sockets (kMaxPairedPerIp 8, not 4)") {
    if (!canBind("127.0.0.2")) {
      MESSAGE("no 127.0.0.2: skipped");
      return;
    }
    SmallApp a;
    V2Fixture f(true, relaxed(), false, a.app);
    REQUIRE(f.server.fullOn());
    std::vector<int> phones;
    for (int k = 0; k < 5; ++k) {
      const int fd = authedV1(f.port(), "127.0.0.2", f.token("127.0.0.2"));
      REQUIRE(fd >= 0);
      phones.push_back(fd);
      std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(400));
    for (int fd : phones) CHECK(stillOpen(fd));  // before: the oldest closed 1013 (and it would rotate on for good)
    for (int fd : phones) close(fd);
    CHECK(Server::kMaxPairedPerIp == 8);
  }

  TEST_CASE("re-check 2: the global cap never closes a socket whose PANIC is queued; the token's next oldest goes") {
    for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.5", "127.0.0.6"}) {
      if (!canBind(ip)) {
        MESSAGE("no " << std::string(ip) << ": skipped");
        return;
      }
    }
    SmallApp a;
    V2Fixture f(true, relaxed(), false, a.app);
    REQUIRE(f.server.fullOn());
    std::vector<std::string> t;
    for (int k = 0; k < 7; ++k) t.push_back(f.token("127.0.0.2"));
    // t0: a v2 device A first (the oldest socket of all), then 2 more; t1..t5: 3 each; t6: 2. 20 in all
    Ws dev(f.port(), t[0], "127.0.0.2");
    helloWithBase(dev);
    std::vector<int> fds;
    auto open = [&](const char *ip, const std::string &tok) {
      std::this_thread::sleep_for(std::chrono::milliseconds(5));
      const int fd = authedV1(f.port(), ip, tok);
      REQUIRE(fd >= 0);
      fds.push_back(fd);
      return fd;
    };
    const int a2 = open("127.0.0.2", t[0]);  // A's token's next oldest
    open("127.0.0.2", t[0]);
    for (int k = 1; k <= 5; ++k) {
      for (int j = 0; j < 3; ++j) open(k <= 2 ? "127.0.0.3" : k <= 4 ? "127.0.0.4" : "127.0.0.6", t[k]);
    }
    open("127.0.0.5", t[6]);
    const int trig = open("127.0.0.5", t[6]);
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    std::vector<std::string> bufs;
    REQUIRE(1 + openCount(fds, bufs) == 20);  // dev and 19
    // the 21st (t6's third) upgrades in the reserve; then, in one turn, A sends PANIC and it authenticates
    const int b = upgradedOnly(f.port(), "127.0.0.5");
    REQUIRE(b >= 0);
    holdServer(f, trig);
    dev.send(R"({"t":"cmd","id":"x21","cmd":"panic"})");
    sendAll(b, frame("{\"auth\":\"" + t[6] + "\"}"));
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    f.hold = false;
    CHECK(!f.pageWait("\"x21\"", 2000).first.empty());
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    dev.pump(50);
    CHECK(dev.closes.empty());  // A, the oldest of a busiest token, had its PANIC queued: kept
    const auto i2 = static_cast<std::size_t>(std::find(fds.begin(), fds.end(), a2) - fds.begin());
    CHECK_FALSE(wsOpen(a2, bufs[i2]));  // before: nothing closed (21 open)
    std::string bb;
    CHECK(wsOpen(b, bb));
    CHECK(openCount(fds, bufs) == 18);  // only a2 of the 19 (dev the 20th, b the 21st)
    for (int fd : fds) close(fd);
    close(b);
  }
}

TEST_SUITE("hostkit-remote-round7") {
  TEST_CASE("cifix S1: a band phone's reconnect whose auth comes 300 ms after its 101 (past the 250 ms shield) gets in "
            "10/10 under the round-7 squatters; a fresh pairing too") {
    for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.5", "127.0.0.6", "127.0.0.7"}) {
      if (!canBind(ip)) {
        MESSAGE("no " << ip << ": skipped");
        return;
      }
    }
    SmallApp a;
    ServerTimeouts to;
    to.sendBufferBytes = 4096;
    V2Fixture f(true, relaxed(), false, a.app, to);
    const std::string v1tok = f.token("127.0.0.7");  // the band phone paired from its own address
    std::vector<std::unique_ptr<Reader>> readers;
    for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.4"}) {
      for (int i = 0; i < 4; ++i) readers.push_back(std::make_unique<Reader>(f.port(), ip, "/v/b1/js/huge6.js",
                                                                           256 * 1024));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(1500));
    std::atomic<bool> stop{false};
    std::vector<std::thread> squat;
    struct JoinAll {
      std::atomic<bool> &stop;
      std::vector<std::thread> &threads;
      ~JoinAll() {
        stop = true;
        for (auto &th : threads) {
          if (th.joinable()) th.join();
        }
      }
    } joinAll{stop, squat};
    for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.5"}) {  // round 7's two kinds
      squat.emplace_back([&, ip] {
        flooding();
        int prev = -1;
        while (!stop) {
          const int fd = dialBuf(f.port(), ip, 0);
          sendAll(fd, "GET /v/b1/js/st");
          if (prev >= 0) close(prev);
          prev = fd;
          std::this_thread::sleep_for(std::chrono::milliseconds(50));
        }
        if (prev >= 0) close(prev);
      });
      squat.emplace_back([&, ip] {
        flooding();
        while (!stop) holdUpgrade(f.port(), ip, stop);
      });
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(500));
    // the skeptic's PoC (cifix-933f011 v1Delayed): 300 ms was 10/15 even at 2 s spacing (struck), 150 ms 25/30
    int v1Ok = 0, pairOk = 0;
    const int tries = 10;
    for (int k = 0; k < tries; ++k) {
      if (v1ReconnectAfter(f.port(), "127.0.0.7", v1tok, 2000, k % 2 ? 150 : 300)) ++v1Ok;
      if (!newcomer(f.port(), "127.0.0.6").empty()) ++pairOk;
      std::this_thread::sleep_for(std::chrono::milliseconds(600));
    }
    CHECK(v1Ok == tries);
    CHECK(pairOk == tries);
    stop = true;
    for (auto &th : squat) th.join();
    for (auto &r : readers) CHECK(!r->eof);
    CHECK(Server::kReserveProvenFloorMs == 750);
#if defined(_WIN32)
    MESSAGE("squatters' dials that failed: " << gRefused.load() << ", the last with Windows error " << gRefusedWhy.load());
#endif
  }
}

TEST_SUITE("hostkit-remote-reserve2") {
  TEST_CASE("E1: a shielded reserve upgrade that ends with a bogus auth strikes its address (its next upgrade is "
            "evictable at once)") {
    for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.10", "127.0.0.11", "127.0.0.12",
                           "127.0.0.13", "127.0.0.14"}) {
      if (!canBind(ip)) {
        MESSAGE("no " << std::string(ip) << ": skipped");
        return;
      }
    }
    SmallApp a;
    V2Fixture f(true, relaxed(), true, a.app);  // the fake clock: no floor or grace runs out unless the test says so
    REQUIRE(f.server.fullOn());
    // the normal room full of paired sockets (20, the non-trusted cap): newcomers go to the reserve
    std::vector<std::string> toks;
    for (int k = 0; k < 7; ++k) toks.push_back(f.token("127.0.0.2"));
    std::vector<int> paired;
    for (int k = 0; k < 20; ++k) {
      const int fd = authedV1(f.port(), k < 8 ? "127.0.0.2" : k < 16 ? "127.0.0.3" : "127.0.0.4",
                              toks[static_cast<std::size_t>(k / 3)]);
      REQUIRE(fd >= 0);
      paired.push_back(fd);
    }
    f.advance(10);
    std::vector<std::string> bufs;
    REQUIRE(openCount(paired, bufs) == 20);
    // a squatter's shielded upgrade from .10 answers its floor with {"auth":"x"}: 4001, and (now) a strike
    const int first = upgradedOnly(f.port(), "127.0.0.10");
    REQUIRE(first >= 0);
    sendAll(first, frame(R"({"auth":"0123456789abcdef0123456789abcdef"})"));
    CHECK(eofWithin(first, 2000));
    close(first);
    f.advance(1600);  // past kGraceMs: the address's next upgrade would be shielded again, unless struck
    const int s = upgradedOnly(f.port(), "127.0.0.10");
    REQUIRE(s >= 0);
    // four half heads in one pass: the fourth needs a victim, the oldest squatter
    holdServer(f, paired[0]);
    std::vector<int> half;
    for (int i = 11; i <= 14; ++i) {
      half.push_back(dialBuf(f.port(), ("127.0.0." + std::to_string(i)).c_str(), 0));
      sendAll(half.back(), "GET /v/b1/js/st");
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    f.hold = false;
    CHECK(eofWithin(s, 1500));  // struck, so a squatter: evicted. Before: still shielded (the clock never moved)
    close(s);
    for (int fd : half) close(fd);
    for (int fd : paired) close(fd);
  }
}

// ---- reserve skeptic (REVIEW-reserve-followups): B-1 readers + authed sockets, B-2 late valid auths, N-1 Forget all
namespace {
/** Upgrade from `ip`, send a valid auth `late` ms after the 101, wait for the view, close. True when it got its 101. */
bool lateAuthOnce(std::uint16_t port, const char *ip, const std::string &token, int late, std::atomic<bool> &stop) {
  const int fd = dialBuf(port, ip, 0);
  sendAll(fd, "GET /ws HTTP/1.1\r\nHost: 127.0.0.1:8450\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
              "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n");
  std::string r;
  char b[4096];
  std::int64_t at = -1;
  bool sent = false;
  const std::int64_t end = msNow() + 3000;
  while (!stop && msNow() < end) {
    if (at >= 0 && !sent && msNow() >= at + late) {
      sendAll(fd, frame("{\"auth\":\"" + token + "\"}"));
      sent = true;
    }
    pollfd p{fd, POLLIN, 0};
    if (poll(&p, 1, 2) <= 0) continue;
    const ssize_t n = recv(fd, b, sizeof b, 0);
    if (n <= 0) break;
    r.append(b, static_cast<std::size_t>(n));
    if (at < 0 && r.find("\r\n\r\n") != std::string::npos && r.rfind("HTTP/1.1 101", 0) == 0) at = msNow();
    if (sent && r.find("\"ready\"") != std::string::npos) break;
  }
  close(fd);
  return at >= 0;
}
}  // namespace

TEST_SUITE("hostkit-remote-switchon-a") {
  TEST_CASE("reserve skeptic B-1: 12 healthy readers + 12 authed sockets from 2 addresses can't fill the 24; pairing "
            "and a band phone's PANIC reconnect get in; no reader is cut") {
    for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.7", "127.0.0.9", "127.0.0.30",
                           "127.0.0.31"}) {
      if (!canBind(ip)) {
        MESSAGE("no " << std::string(ip) << ": skipped");
        return;
      }
    }
    SmallApp a;
    ServerTimeouts to;
    to.sendBufferBytes = 4096;
    V2Fixture f(true, relaxed(), false, a.app, to);
    std::vector<std::string> toks;
    for (int k = 0; k < 4; ++k) toks.push_back(f.token("127.0.0.30"));
    const std::string band = f.token("127.0.0.7");
    std::vector<std::unique_ptr<Reader>> readers;
    for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.4"}) {
      for (int i = 0; i < 4; ++i) readers.push_back(std::make_unique<Reader>(f.port(), ip, "/v/b1/js/huge6.js",
                                                                           64 * 1024));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(800));
    std::vector<int> held;
    for (int k = 0; k < 12; ++k) {  // the skeptic's FILL: 12 on 4 tokens from 2 addresses, past 8 through the reserve
      for (int n = 0; n < 10; ++n) {
        const int fd = authedV1(f.port(), k % 2 ? "127.0.0.31" : "127.0.0.30", toks[static_cast<std::size_t>(k % 4)]);
        if (fd >= 0) {
          held.push_back(fd);
          break;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(300));
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(150));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(400));
    std::vector<std::string> bufs;
    CHECK(openCount(held, bufs) <= f.server.maxPairedNonTrusted() - 12);  // before: 12, with the readers all 24
    int pairOk = 0, bandOk = 0;
    const int tries = 6;
    for (int k = 0; k < tries; ++k) {
      if (!newcomer(f.port(), "127.0.0.9").empty()) ++pairOk;
      if (v1PanicReconnect(f.port(), "127.0.0.7", band, 1500)) ++bandOk;
      std::this_thread::sleep_for(std::chrono::milliseconds(600));
    }
    CHECK(pairOk == tries);  // before: 0
    CHECK(bandOk == tries);  // before: 0
    for (auto &r : readers) CHECK(!r->eof);  // the healthy readers are never what goes
    for (int fd : held) close(fd);
  }
}

TEST_SUITE("hostkit-remote-round7") {
  TEST_CASE("reserve skeptic B-2: one token holder's late valid auths (3 proven addresses at 700 ms, 16 shielded at "
            "230 ms) floor at most 2 reserve slots: pairing and a band phone's PANIC reconnect get in") {
    std::vector<std::string> pIps, sIps;
    for (int i = 0; i < 3; ++i) pIps.push_back("127.0.0." + std::to_string(40 + i));
    for (int i = 0; i < 16; ++i) sIps.push_back("127.0.0." + std::to_string(60 + i));
    std::vector<std::string> need{"127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.6", "127.0.0.7"};
    need.insert(need.end(), pIps.begin(), pIps.end());
    need.insert(need.end(), sIps.begin(), sIps.end());
    for (const std::string &ip : need) {
      if (!canBind(ip.c_str())) {
        MESSAGE("no " << ip << ": skipped");
        return;
      }
    }
    SmallApp a;
    ServerTimeouts to;
    to.sendBufferBytes = 4096;
    to.limitLoopback = true;
    V2Fixture f(true, relaxed(), false, a.app, to);
    const std::string atk = f.token("127.0.0.40");
    const std::string band = f.token("127.0.0.7");
    for (const std::string &ip : pIps) {  // proven: each authenticates once (a code holder can, from any address)
      const int fd = authedV1(f.port(), ip.c_str(), atk);
      REQUIRE(fd >= 0);
      std::this_thread::sleep_for(std::chrono::milliseconds(100));
      close(fd);
    }
    std::vector<std::unique_ptr<Reader>> readers;
    for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.4"}) {
      for (int i = 0; i < 4; ++i) readers.push_back(std::make_unique<Reader>(f.port(), ip, "/v/b1/js/huge6.js",
                                                                           64 * 1024));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(1000));
    std::atomic<bool> stop{false};
    std::vector<std::thread> th;
    struct JoinAll {
      std::atomic<bool> &stop;
      std::vector<std::thread> &threads;
      ~JoinAll() {
        stop = true;
        for (auto &t : threads) {
          if (t.joinable()) t.join();
        }
      }
    } joinAll{stop, th};
    for (int i = 0; i < 3; ++i) {  // the proven floors (750 ms), a valid auth at 700 ms: never struck
      th.emplace_back([&, i] {
        const std::string &ip = pIps[static_cast<std::size_t>(i)];
        std::this_thread::sleep_for(std::chrono::milliseconds(i * 700 / 3));
        while (!stop) {
          if (!lateAuthOnce(f.port(), ip.c_str(), atk, 700, stop)) {
            std::this_thread::sleep_for(std::chrono::milliseconds(3));
          }
        }
      });
    }
    for (int i = 0; i < 16; ++i) {  // the shields (250 ms), one per address per 1.51 s, a valid auth at 230 ms
      th.emplace_back([&, i] {
        const std::string &ip = sIps[static_cast<std::size_t>(i)];
        std::this_thread::sleep_for(std::chrono::milliseconds(i * 1510 / 16));
        std::int64_t last = -100000;
        while (!stop) {
          while (!stop && msNow() < last + 1510) std::this_thread::sleep_for(std::chrono::milliseconds(2));
          const std::int64_t t = msNow();
          if (lateAuthOnce(f.port(), ip.c_str(), atk, 230, stop)) last = t;
          else std::this_thread::sleep_for(std::chrono::milliseconds(3));
        }
      });
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(2500));
    int pairOk = 0, bandOk = 0;
    const int tries = 8;
    for (int k = 0; k < tries; ++k) {
      if (!newcomer(f.port(), "127.0.0.6").empty()) ++pairOk;
      if (v1PanicReconnect(f.port(), "127.0.0.7", band, 2000)) ++bandOk;
      std::this_thread::sleep_for(std::chrono::milliseconds(600));
    }
    stop = true;
    for (auto &t : th) t.join();
    CHECK(pairOk == tries);  // before: 0/10 (all 4 slots floored)
    CHECK(bandOk == tries);
    for (auto &r : readers) CHECK(!r->eof);
  }
}

TEST_SUITE("hostkit-remote-reserve2") {
  TEST_CASE("reserve skeptic N-1: Forget all leaves no proof behind (the closed sockets' addresses are not proven "
            "again by the reap)") {
    for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.11", "127.0.0.12", "127.0.0.13",
                           "127.0.0.14", "127.0.0.20"}) {
      if (!canBind(ip)) {
        MESSAGE("no " << std::string(ip) << ": skipped");
        return;
      }
    }
    SmallApp a;
    V2Fixture f(true, relaxed(), true, a.app);  // the fake clock
    REQUIRE(f.server.fullOn());
    const int gone = authedV1(f.port(), "127.0.0.20", f.token("127.0.0.20"));
    REQUIRE(gone >= 0);
    f.advance(10);
    f.server.forgetAll();
    CHECK(eofWithin(gone, 2000));
    close(gone);
    f.advance(10);
    // the normal room full of paired sockets again (new pairings): newcomers go to the reserve
    std::vector<std::string> toks;
    for (int k = 0; k < 7; ++k) toks.push_back(f.token("127.0.0.2"));
    std::vector<int> paired;
    for (int k = 0; k < 20; ++k) {
      const int fd = authedV1(f.port(), k < 8 ? "127.0.0.2" : k < 16 ? "127.0.0.3" : "127.0.0.4",
                              toks[static_cast<std::size_t>(k / 3)]);
      REQUIRE(fd >= 0);
      paired.push_back(fd);
    }
    f.advance(10);
    // .20's upgrade: a fresh address's shield (250 ms), not a proven floor (750 ms)
    const int s = upgradedOnly(f.port(), "127.0.0.20");
    REQUIRE(s >= 0);
    f.advance(300);  // past the shield, inside a proven floor
    holdServer(f, paired[0]);
    std::vector<int> half;
    for (int i = 11; i <= 14; ++i) {
      half.push_back(dialBuf(f.port(), ("127.0.0." + std::to_string(i)).c_str(), 0));
      sendAll(half.back(), "GET /v/b1/js/st");
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    f.hold = false;
    CHECK(eofWithin(s, 1500));  // a squatter now: evicted. Before: the reap had proven .20 again (750 ms floor)
    close(s);
    for (int fd : half) close(fd);
    for (int fd : paired) close(fd);
  }
}

// ---- reserve skeptic re-check 2: S-2 (trusted sockets outside the 24), S-3 (one proven floor per token)
TEST_SUITE("hostkit-remote-switchon-a") {
  TEST_CASE("re-check 2 S-2 (SUNDAY, no attacker): iPad 3 + laptop 3 trusted, 7 band phones and a page load fill the "
            "normal room; band phones that blip and reconnect through the reserve close no other band phone") {
    std::vector<std::string> need{"127.0.0.8", "127.0.0.9", "127.0.0.40", "127.0.0.41", "127.0.0.42"};
    for (int i = 0; i < 7; ++i) need.push_back("127.0.0." + std::to_string(20 + i));
    for (const std::string &ip : need) {
      if (!canBind(ip.c_str())) {
        MESSAGE("no " << ip << ": skipped");
        return;
      }
    }
    SmallApp a;
    ServerTimeouts to;
    to.sendBufferBytes = 4096;
    V2Fixture f(true, relaxed(), false, a.app, to);
    const std::string trTok = f.token("127.0.0.8");
    Ws ipad(f.port(), trTok, "127.0.0.8");
    helloWithBase(ipad);
    makeTrusted(f, ipad, deviceOf(ipad));
    std::vector<int> trusted;  // the iPad's other 2 tabs, the laptop's 3 (one trusted pairing, as Ryan's)
    for (int i = 0; i < 5; ++i) {
      const int fd = authedV1(f.port(), i < 2 ? "127.0.0.8" : "127.0.0.9", trTok);
      REQUIRE(fd >= 0);
      trusted.push_back(fd);
      std::this_thread::sleep_for(std::chrono::milliseconds(40));
    }
    std::vector<std::string> bandTok, bandIp;
    std::vector<int> band;
    for (int i = 0; i < 7; ++i) {  // 7 band phones: with the trusted pairing, the 8 tokens
      bandIp.push_back("127.0.0." + std::to_string(20 + i));
      bandTok.push_back(f.token(bandIp.back().c_str()));
      band.push_back(authedV1(f.port(), bandIp.back().c_str(), bandTok.back()));
      REQUIRE(band.back() >= 0);
      std::this_thread::sleep_for(std::chrono::milliseconds(40));
    }
    // a phone loading the full page: 7 active static GETs; the normal room now holds 6 + 7 + 7 = 20
    std::vector<std::unique_ptr<Reader>> readers;
    for (int i = 0; i < 7; ++i) {
      readers.push_back(std::make_unique<Reader>(f.port(), i < 4 ? "127.0.0.40" : "127.0.0.41", "/v/b1/js/huge6.js",
                                                 64 * 1024));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(1200));
    std::vector<std::string> bufs(band.size());
    std::vector<std::string> trBufs;
    REQUIRE(openCount(band, bufs) == 7);
    int kicked = 0, back = 0;
    for (std::size_t i = 0; i < 3; ++i) {
      close(band[i]);  // the blip
      band[i] = -1;
      bufs[i].clear();
      std::this_thread::sleep_for(std::chrono::milliseconds(150));
      // another page-load socket takes the freed slot first: the phone's reconnect goes through the reserve
      readers.push_back(std::make_unique<Reader>(f.port(), "127.0.0.42", "/v/b1/js/huge6.js", 64 * 1024));
      std::this_thread::sleep_for(std::chrono::milliseconds(150));
      for (int n = 0; n < 6 && band[i] < 0; ++n) {
        band[i] = authedV1(f.port(), bandIp[i].c_str(), bandTok[i]);
        if (band[i] < 0) std::this_thread::sleep_for(std::chrono::milliseconds(300));
      }
      back += band[i] >= 0 ? 1 : 0;
      std::this_thread::sleep_for(std::chrono::milliseconds(300));
      for (std::size_t k = 0; k < band.size(); ++k) {
        if (band[k] >= 0 && !wsOpen(band[k], bufs[k])) {
          ++kicked;
          close(band[k]);
          band[k] = -2;  // (not counted again)
        }
      }
    }
    CHECK(back == 3);
    CHECK(kicked == 0);  // before (b2e223b): a band phone closed 1013 at each blip (the trusted 6 counted in the 20)
    CHECK(openCount(trusted, trBufs) == 5);
    ipad.pump(50);
    CHECK(ipad.closes.empty());
    for (std::size_t i = 0; i < readers.size(); ++i) {
      INFO("reader " << i << " got " << readers[i]->got.load());
      CHECK(!readers[i]->eof);
    }
    for (int fd : band) {
      if (fd >= 0) close(fd);
    }
    for (int fd : trusted) close(fd);
  }

  TEST_CASE("re-check 2 S-2 / re-check 3 S-4: at most kTrustedExtra trusted sockets (outside the 24): a 9th is "
            "refused (1013), the 8 open stay") {
    SmallApp a;
    V2Fixture f(true, relaxed(), false, a.app);
    const std::string trTok = f.token();
    Ws t(f.port(), trTok);
    helloWithBase(t);
    makeTrusted(f, t, deviceOf(t));
    std::vector<int> more;
    for (int i = 0; i < Server::kTrustedExtra; ++i) {  // 1 + 8 = 9
      const int fd = authedV1(f.port(), "127.0.0.1", trTok);
      REQUIRE(fd >= 0);
      more.push_back(fd);
      std::this_thread::sleep_for(std::chrono::milliseconds(40));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    t.pump(100);
    CHECK(t.closes.empty());  // the oldest stays (d69d443: it was closed)
    std::vector<std::string> bufs;
    CHECK(openCount(more, bufs) == Server::kTrustedExtra - 1);
    CHECK_FALSE(wsOpen(more.back(), bufs.back()));  // the 9th, refused
    for (int fd : more) close(fd);
    CHECK(Server::kTrustedExtra == 8);
  }

  TEST_CASE("re-check 2 S-2: trusted sockets don't squeeze the reserve: 12 readers + 8 attacker sockets + 4 trusted, a "
            "pairing still gets in") {
    for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.8", "127.0.0.9", "127.0.0.30",
                           "127.0.0.31"}) {
      if (!canBind(ip)) {
        MESSAGE("no " << std::string(ip) << ": skipped");
        return;
      }
    }
    SmallApp a;
    ServerTimeouts to;
    to.sendBufferBytes = 4096;
    V2Fixture f(true, relaxed(), false, a.app, to);
    const std::string trTok = f.token("127.0.0.8");
    Ws t(f.port(), trTok, "127.0.0.8");
    helloWithBase(t);
    makeTrusted(f, t, deviceOf(t));
    std::vector<int> trusted;
    for (int i = 0; i < 3; ++i) {
      const int fd = authedV1(f.port(), "127.0.0.8", trTok);
      REQUIRE(fd >= 0);
      trusted.push_back(fd);
    }
    std::vector<std::string> toks;
    for (int k = 0; k < 4; ++k) toks.push_back(f.token("127.0.0.30"));
    std::vector<std::unique_ptr<Reader>> readers;
    for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.4"}) {
      for (int i = 0; i < 4; ++i) readers.push_back(std::make_unique<Reader>(f.port(), ip, "/v/b1/js/huge6.js",
                                                                           64 * 1024));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(800));
    std::vector<int> held;
    for (int k = 0; k < 12; ++k) {
      for (int n = 0; n < 10; ++n) {
        const int fd = authedV1(f.port(), k % 2 ? "127.0.0.31" : "127.0.0.30", toks[static_cast<std::size_t>(k % 4)]);
        if (fd >= 0) {
          held.push_back(fd);
          break;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(300));
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(150));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(400));
    std::vector<std::string> bufs;
    CHECK(openCount(held, bufs) == f.server.maxPairedNonTrusted() - 12);
    int pairOk = 0;
    for (int k = 0; k < 6; ++k) {
      if (!newcomer(f.port(), "127.0.0.9").empty()) ++pairOk;
      std::this_thread::sleep_for(std::chrono::milliseconds(600));
    }
    CHECK(pairOk == 6);  // with the trusted 4 counted in the reserve's 24: 12 + 8 + 4, refused
    for (int fd : held) close(fd);
    for (int fd : trusted) close(fd);
  }
}

TEST_SUITE("hostkit-remote-round7") {
  TEST_CASE("re-check 2 S-3: one token's late valid auths from 4 proven addresses (and 16 shielded) hold at most one "
            "proven floor: a proven phone whose auth comes 150 ms late still gets in") {
    std::vector<std::string> pIps, sIps;
    for (int i = 0; i < 4; ++i) pIps.push_back("127.0.0." + std::to_string(40 + i));
    for (int i = 0; i < 16; ++i) sIps.push_back("127.0.0." + std::to_string(60 + i));
    std::vector<std::string> need{"127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.6", "127.0.0.7"};
    need.insert(need.end(), pIps.begin(), pIps.end());
    need.insert(need.end(), sIps.begin(), sIps.end());
    for (const std::string &ip : need) {
      if (!canBind(ip.c_str())) {
        MESSAGE("no " << ip << ": skipped");
        return;
      }
    }
    SmallApp a;
    ServerTimeouts to;
    to.sendBufferBytes = 4096;
    to.limitLoopback = true;
    V2Fixture f(true, relaxed(), false, a.app, to);
    const std::string atk = f.token("127.0.0.40");
    const std::string band = f.token("127.0.0.7");
    for (const std::string &ip : pIps) {
      const int fd = authedV1(f.port(), ip.c_str(), atk);
      REQUIRE(fd >= 0);
      std::this_thread::sleep_for(std::chrono::milliseconds(100));
      close(fd);
    }
    std::vector<std::unique_ptr<Reader>> readers;
    for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.4"}) {
      for (int i = 0; i < 4; ++i) readers.push_back(std::make_unique<Reader>(f.port(), ip, "/v/b1/js/huge6.js",
                                                                           64 * 1024));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(1000));
    std::atomic<bool> stop{false};
    std::vector<std::thread> th;
    struct JoinAll {
      std::atomic<bool> &stop;
      std::vector<std::thread> &threads;
      ~JoinAll() {
        stop = true;
        for (auto &t : threads) {
          if (t.joinable()) t.join();
        }
      }
    } joinAll{stop, th};
    for (int i = 0; i < 4; ++i) {
      th.emplace_back([&, i] {
        const std::string &ip = pIps[static_cast<std::size_t>(i)];
        std::this_thread::sleep_for(std::chrono::milliseconds(i * 720 / 4));
        while (!stop) {
          if (!lateAuthOnce(f.port(), ip.c_str(), atk, 720, stop)) {
            std::this_thread::sleep_for(std::chrono::milliseconds(3));
          }
        }
      });
    }
    for (int i = 0; i < 16; ++i) {
      th.emplace_back([&, i] {
        const std::string &ip = sIps[static_cast<std::size_t>(i)];
        std::this_thread::sleep_for(std::chrono::milliseconds(i * 1510 / 16));
        std::int64_t last = -100000;
        while (!stop) {
          while (!stop && msNow() < last + 1510) std::this_thread::sleep_for(std::chrono::milliseconds(2));
          const std::int64_t t = msNow();
          if (lateAuthOnce(f.port(), ip.c_str(), atk, 235, stop)) last = t;
          else std::this_thread::sleep_for(std::chrono::milliseconds(3));
        }
      });
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(2500));
    int pairOk = 0, bandOk = 0;
    const int tries = 8;
    for (int k = 0; k < tries; ++k) {
      if (!newcomer(f.port(), "127.0.0.6").empty()) ++pairOk;
      if (v1ReconnectAfter(f.port(), "127.0.0.7", band, 2000, 150)) ++bandOk;
      std::this_thread::sleep_for(std::chrono::milliseconds(600));
    }
    stop = true;
    for (auto &t : th) t.join();
    CHECK(pairOk == tries);
    CHECK(bandOk == tries);  // before (b2e223b): the token's two proven floors left the phone unfloored (0/10)
    for (auto &r : readers) CHECK(!r->eof);
  }
}

// ---- reserve skeptic re-check 3: S-4 (the trusted ceiling refuses the newcomer, never an open socket)
namespace {
/** Two trusted pairings (devices A from .8, B from .9): their tokens. */
std::pair<std::string, std::string> twoTrusted(V2Fixture &f) {
  const std::string ta = f.token("127.0.0.8"), tb = f.token("127.0.0.9");
  for (const auto &[tok, ip] : {std::make_pair(ta, "127.0.0.8"), std::make_pair(tb, "127.0.0.9")}) {
    Ws t(f.port(), tok, ip);
    helloWithBase(t);
    makeTrusted(f, t, deviceOf(t));
  }
  return {ta, tb};
}
}  // namespace

TEST_SUITE("hostkit-remote-switchon-a") {
  TEST_CASE("re-check 3 S-4: trusted device B's 8 sockets close none of trusted device A's 3") {
    for (const char *ip : {"127.0.0.8", "127.0.0.9"}) {
      if (!canBind(ip)) {
        MESSAGE("no " << std::string(ip) << ": skipped");
        return;
      }
    }
    SmallApp a;
    V2Fixture f(true, relaxed(), false, a.app);
    const auto [ta, tb] = twoTrusted(f);
    std::vector<int> devA, devB;
    for (int i = 0; i < 3; ++i) {
      devA.push_back(authedV1(f.port(), "127.0.0.8", ta));
      REQUIRE(devA.back() >= 0);
      std::this_thread::sleep_for(std::chrono::milliseconds(60));
    }
    for (int i = 0; i < 8; ++i) {
      devB.push_back(authedV1(f.port(), "127.0.0.9", tb));
      std::this_thread::sleep_for(std::chrono::milliseconds(60));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    std::vector<std::string> bufA, bufB;
    CHECK(openCount(devA, bufA) == 3);  // d69d443: 0 (B's 6th to 8th closed A's three)
    CHECK(openCount(devB, bufB) == Server::kTrustedExtra - 3);  // B's last 3 are the ones refused
    for (int fd : devA) close(fd);
    for (int fd : devB) {
      if (fd >= 0) close(fd);
    }
  }

  TEST_CASE("re-check 3 S-4: 3 + 6 trusted sockets that redial like a page (500 ms) don't rotate: the first 8 are "
            "never closed over 10 s") {
    for (const char *ip : {"127.0.0.8", "127.0.0.9"}) {
      if (!canBind(ip)) {
        MESSAGE("no " << std::string(ip) << ": skipped");
        return;
      }
    }
    SmallApp a;
    V2Fixture f(true, relaxed(), false, a.app);
    const auto [ta, tb] = twoTrusted(f);
    struct Sock {
      int fd;
      std::string tok, ip, buf;
      std::int64_t downAt = -1;
      int closes = 0;
    };
    std::vector<Sock> socks;
    for (int i = 0; i < 9; ++i) {
      const bool isA = i < 3;
      Sock x{-1, isA ? ta : tb, isA ? "127.0.0.8" : "127.0.0.9", "", -1, 0};
      x.fd = authedV1(f.port(), x.ip.c_str(), x.tok);
      socks.push_back(x);
      std::this_thread::sleep_for(std::chrono::milliseconds(80));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    const std::int64_t end = msNow() + 10000;
    while (msNow() < end) {
      for (Sock &x : socks) {
        if (x.fd >= 0 && !wsOpen(x.fd, x.buf)) {
          ++x.closes;
          close(x.fd);
          x.fd = -1;
          x.buf.clear();
          x.downAt = msNow();
        }
        if (x.fd < 0 && x.downAt >= 0 && msNow() - x.downAt >= 500) {
          x.fd = authedV1(f.port(), x.ip.c_str(), x.tok);
          x.downAt = x.fd >= 0 ? -1 : msNow();
        }
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    int firstEight = 0;
    for (std::size_t i = 0; i < 8; ++i) firstEight += socks[i].closes;
    CHECK(firstEight == 0);  // d69d443: each redial closed the oldest (19 closes in 10 s, never settling)
    for (std::size_t i = 0; i < 8; ++i) CHECK(socks[i].fd >= 0);
    CHECK(socks[8].closes >= 1);  // the 9th is the one refused, again on each try
    for (Sock &x : socks) {
      if (x.fd >= 0) close(x.fd);
    }
  }
}

TEST_SUITE("hostkit-remote-switchon-a") {
  TEST_CASE("NITS N-9: a Full access device made Control with 8 sockets open is trimmed to kMaxSocketsPerToken at "
            "once (its newest go), not at some later auth") {
    SmallApp a;
    V2Fixture f(true, relaxed(), false, a.app);
    const std::string tok = f.token();
    Ws t(f.port(), tok);
    helloWithBase(t);
    const std::string dev = deviceOf(t);
    makeTrusted(f, t, dev);
    std::vector<int> more;
    for (int i = 0; i < Server::kTrustedExtra - 1; ++i) {  // 1 + 7 = 8 trusted sockets, the ceiling
      const int fd = authedV1(f.port(), "127.0.0.1", tok);
      REQUIRE(fd >= 0);
      more.push_back(fd);
      std::this_thread::sleep_for(std::chrono::milliseconds(40));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(200));
    std::vector<std::string> bufs;
    REQUIRE(openCount(more, bufs) == Server::kTrustedExtra - 1);
    REQUIRE(f.server.setDeviceControl(dev));
    std::this_thread::sleep_for(std::chrono::milliseconds(400));
    t.pump(100);
    CHECK(t.closes.empty());  // the page's own socket (the oldest) stays
    const int open = openCount(more, bufs);
    CHECK(open + 1 == Server::kMaxSocketsPerToken);  // before: 7 + 1 = 8, until some later non-trusted auth
    CHECK(wsOpen(more[0], bufs[0]));                 // the oldest kept, the newest closed
    CHECK_FALSE(wsOpen(more.back(), bufs.back()));
    for (int fd : more) close(fd);
  }

  TEST_CASE("NITS N-9: a Full access device made Control while 12 readers and 8 band sockets fill the normal room: "
            "the reserve takes a pairing again at once; the band keeps every socket") {
    for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.8", "127.0.0.9", "127.0.0.30",
                           "127.0.0.31"}) {
      if (!canBind(ip)) {
        MESSAGE("no " << std::string(ip) << ": skipped");
        return;
      }
    }
    SmallApp a;
    ServerTimeouts to;
    to.sendBufferBytes = 4096;
    V2Fixture f(true, relaxed(), false, a.app, to);
    const std::string trTok = f.token("127.0.0.8");
    Ws t(f.port(), trTok, "127.0.0.8");
    helloWithBase(t);
    const std::string dev = deviceOf(t);
    makeTrusted(f, t, dev);
    std::vector<int> trusted;
    for (int i = 0; i < Server::kTrustedExtra - 1; ++i) {
      const int fd = authedV1(f.port(), "127.0.0.8", trTok);
      REQUIRE(fd >= 0);
      trusted.push_back(fd);
      std::this_thread::sleep_for(std::chrono::milliseconds(40));
    }
    std::vector<std::string> toks;
    for (int k = 0; k < 4; ++k) toks.push_back(f.token(k % 2 ? "127.0.0.31" : "127.0.0.30"));
    std::vector<std::unique_ptr<Reader>> readers;
    for (const char *ip : {"127.0.0.2", "127.0.0.3", "127.0.0.4"}) {
      for (int i = 0; i < 4; ++i) readers.push_back(std::make_unique<Reader>(f.port(), ip, "/v/b1/js/huge6.js",
                                                                           64 * 1024));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(800));
    std::vector<int> band;  // 4 band phones, 2 sockets each: with the readers, the normal room's 20
    for (int k = 0; k < 8; ++k) {
      const int fd = authedV1(f.port(), k % 2 ? "127.0.0.31" : "127.0.0.30", toks[static_cast<std::size_t>(k / 2)]);
      REQUIRE(fd >= 0);
      band.push_back(fd);
      std::this_thread::sleep_for(std::chrono::milliseconds(60));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    std::vector<std::string> bandBufs, trBufs;
    REQUIRE(openCount(band, bandBufs) == 8);
    REQUIRE(openCount(trusted, trBufs) == Server::kTrustedExtra - 1);
    REQUIRE(f.server.setDeviceControl(dev));  // Make control: its 8 sockets now count as non-trusted (28 of 24)
    std::this_thread::sleep_for(std::chrono::milliseconds(400));
    int pairOk = 0;
    for (int k = 0; k < 6; ++k) {
      if (!newcomer(f.port(), "127.0.0.9").empty()) ++pairOk;
      std::this_thread::sleep_for(std::chrono::milliseconds(600));
    }
    CHECK(pairOk == 6);  // before: 0/6 (the reserve refuses at 24 until some non-trusted socket authenticates)
    CHECK(openCount(band, bandBufs) == 8);
    // the demoted device caused the overshoot, so its sockets go (newest first) until the 20 hold: all 8 here
    t.pump(50);
    CHECK(openCount(trusted, trBufs) == 0);
    CHECK(t.closes.size() == 1);
    for (std::size_t i = 0; i < readers.size(); ++i) {
      INFO("reader " << i << " got " << readers[i]->got.load());
      CHECK(!readers[i]->eof);
    }
    for (int fd : band) close(fd);
    for (int fd : trusted) close(fd);
  }
}

// nits-skeptic (native/docs/reviews/nits-skeptic.md): the NITS lane's skeptic review. Each case failed on the lane's
// tip 3055980b before its fix (the numbers are in the review).
TEST_SUITE("hostkit-remote-switchon-a") {
  TEST_CASE("nits-skeptic K-1: devices lowered in one batch (an approver's cascade) are trimmed together; the first "
            "one never pays for the next one's sockets") {
    SmallApp a;
    V2Fixture f(true, relaxed(), false, a.app);
    const std::string tb = f.token(), ta = f.token(), tc = f.token();
    Ws b(f.port(), tb);
    liveDevice(f, b);
    const std::string db = deviceOf(b);
    makeTrusted(f, b, db);
    Ws x(f.port(), ta);
    liveDevice(f, x);
    const std::string da = deviceOf(x);
    const int check = requestScope(x, "full");
    b.send(allowMsg("al", da, check));
    REQUIRE(ackOf(b, "al").find("\"ok\":true") != std::string::npos);
    REQUIRE(f.server.deviceTier(da) == v2::Tier::Trusted);
    // B 1 + 2 and A 1 + 4: the 8 trusted; C (a band phone) 2, all on 127.0.0.1
    std::vector<int> bs, as, cs;
    const auto open = [&](std::vector<int> &into, const std::string &tok, int n) {
      for (int i = 0; i < n; ++i) {
        const int fd = authedV1(f.port(), "127.0.0.1", tok);
        REQUIRE(fd >= 0);
        into.push_back(fd);
        std::this_thread::sleep_for(std::chrono::milliseconds(40));
      }
    };
    open(bs, tb, 2);
    open(as, ta, 4);
    open(cs, tc, 2);
    std::this_thread::sleep_for(std::chrono::milliseconds(200));
    std::vector<std::string> bb, ab, cb;
    REQUIRE(openCount(bs, bb) == 2);
    REQUIRE(openCount(as, ab) == 4);
    REQUIRE(openCount(cs, cb) == 2);
    // Make control on B: B, then A (its approver ended), in one batch. The address then holds 3 + 5 + 2 = 10
    // non-trusted sockets of its 8, all of it A's doing (A is 2 over its own 3)
    REQUIRE(f.server.setDeviceControl(db));
    std::this_thread::sleep_for(std::chrono::milliseconds(400));
    b.pump(100);
    x.pump(100);
    CHECK(f.server.deviceTier(da) == v2::Tier::Control);
    CHECK(b.closes.empty());
    CHECK(openCount(bs, bb) == 2);  // before: 0 (B, first in the batch, gave 2 for the address; then A went to 3)
    CHECK(x.closes.empty());
    CHECK(openCount(as, ab) == 2);  // A: its oldest 3 (x and 2 more)
    CHECK(openCount(cs, cb) == 2);
    for (int fd : bs) close(fd);
    for (int fd : as) close(fd);
    for (int fd : cs) close(fd);
  }

  TEST_CASE("nits-skeptic: tier ping-pong. A device raised at the trusted ceiling keeps its ≤ 3 sockets (S-4), but "
            "no cycle of Make control / Allow grows the trusted sockets past 8 + 3, and the other device keeps its 8") {
    SmallApp a;
    V2Fixture f(true, relaxed(), false, a.app);
    const std::string td = f.token(), tx = f.token();
    Ws d(f.port(), td);
    liveDevice(f, d);
    const std::string dd = deviceOf(d);
    makeTrusted(f, d, dd);
    std::vector<int> ds, xs;
    for (int i = 0; i < Server::kTrustedExtra - 1; ++i) {  // D: 1 + 7, the ceiling
      const int fd = authedV1(f.port(), "127.0.0.1", td);
      REQUIRE(fd >= 0);
      ds.push_back(fd);
      std::this_thread::sleep_for(std::chrono::milliseconds(40));
    }
    Ws x(f.port(), tx);
    liveDevice(f, x);
    const std::string dx = deviceOf(x);
    for (int i = 0; i < 2; ++i) {  // X (control): x and 2 more, its per-token 3
      const int fd = authedV1(f.port(), "127.0.0.1", tx);
      REQUIRE(fd >= 0);
      xs.push_back(fd);
      std::this_thread::sleep_for(std::chrono::milliseconds(40));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(200));
    std::vector<std::string> db, xb;
    REQUIRE(openCount(ds, db) == Server::kTrustedExtra - 1);
    REQUIRE(openCount(xs, xb) + 1 == Server::kMaxSocketsPerToken);
    std::vector<int> extra;
    for (int round = 0; round < 3; ++round) {
      INFO("round " << round);
      makeTrusted(f, x, dx);  // raised at the ceiling: 8 + 3 trusted, left open
      std::this_thread::sleep_for(std::chrono::milliseconds(200));
      CHECK(openCount(xs, xb) + 1 == Server::kMaxSocketsPerToken);
      for (const std::string *tok : {&tx, &td}) {  // past the ceiling: a newcomer of either goes
        const int fd = authedV1(f.port(), "127.0.0.1", *tok);
        REQUIRE(fd >= 0);
        extra.push_back(fd);
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(300));
      std::vector<std::string> eb;
      CHECK(openCount(extra, eb) == 0);
      REQUIRE(f.server.setDeviceControl(dx));
      std::this_thread::sleep_for(std::chrono::milliseconds(300));
      CHECK(openCount(xs, xb) + 1 == Server::kMaxSocketsPerToken);  // still within its 3
      CHECK(openCount(ds, db) == Server::kTrustedExtra - 1);         // D never pays
      d.pump(50);
      CHECK(d.closes.empty());
      x.pump(50);
      CHECK(x.closes.empty());
    }
    for (int fd : ds) close(fd);
    for (int fd : xs) close(fd);
    for (int fd : extra) close(fd);
  }

  TEST_CASE("nits-skeptic: Make control while the device's sockets are still authenticating: it ends within its 3") {
    SmallApp a;
    V2Fixture f(true, relaxed(), false, a.app);
    const std::string tx = f.token();
    Ws x(f.port(), tx);
    liveDevice(f, x);
    const std::string dx = deviceOf(x);
    makeTrusted(f, x, dx);
    for (int round = 0; round < 4; ++round) {
      INFO("round " << round);
      std::vector<int> fds;
      std::thread opener([&] {
        for (int i = 0; i < 7; ++i) {
          const int fd = authedV1(f.port(), "127.0.0.1", tx);
          if (fd >= 0) fds.push_back(fd);
          std::this_thread::sleep_for(std::chrono::milliseconds(5 * round));
        }
      });
      std::this_thread::sleep_for(std::chrono::milliseconds(10 + 15 * round));
      REQUIRE(f.server.setDeviceControl(dx));
      opener.join();
      std::this_thread::sleep_for(std::chrono::milliseconds(400));
      std::vector<std::string> bufs;
      x.pump(50);
      CHECK(openCount(fds, bufs) + (x.closes.empty() && !x.eof ? 1 : 0) <= Server::kMaxSocketsPerToken);
      for (int fd : fds) close(fd);
      std::this_thread::sleep_for(std::chrono::milliseconds(100));
      if (!x.closes.empty() || x.eof) break;  // x itself went (the oldest): the case is made
      makeTrusted(f, x, dx);
    }
  }

  TEST_CASE("nits-skeptic K-2: R2-N3's pieces (two patches, 400 + 200 KB, in one turn) reach a phone whose socket "
            "can't take them at once; a socket that stops reading is still dropped") {
    ServerTimeouts to;
    to.sendBufferBytes = 4096;  // loopback drains like Wi-Fi
    V2Fixture f(true, relaxed(), false, "", to);
    const auto patch = [](int seq, std::size_t kb) {
      return "{\"t\":\"patch\",\"seq\":" + std::to_string(seq) + R"(,"by":"mac","cause":null,"set":[["songs.s.chart",")"
             + std::string(kb * 1024, 'a' + static_cast<char>(seq)) + "\"]],\"del\":[]}";
    };
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    int small = 16 * 1024;
    setsockopt(w.fd, SOL_SOCKET, SO_RCVBUF, &small, sizeof small);
    // the phone reads, a little late: what the server could not send at once waits in its queue
    REQUIRE(f.server.publishV2(patch(2, 400)));
    REQUIRE(f.server.publishV2(patch(3, 200)));
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    // K2CI-FIX: every wait on a small socket here is on progress (Ws::waitForProgress), not 5 s of wall time: CI
    // drained these at ~115-190 KB/s (run 46975025616), right at the edge of 600 KB in 5.3 s
    CHECK(!w.waitForProgress("\"seq\":3").empty());  // before: dropped (EOF), the device reconnects and catches up
    CHECK_FALSE(w.eof);
    CHECK(w.count("\"t\":\"patch\"") == 2);
    // a socket that reads its catch-up (the pieces, seq 2 and 3), then stops reading: dropped once its queue passes
    // the patch ceiling (K2CI: kMaxOut + 2 x publishMax, then at most one more kMaxOut: about 1.5 MB), not held.
    // K2CI F2: before, its catch-up base dropped it at the hello (the first frame's flush ended the raised cap), so
    // this half checked nothing
    Ws s(f.port(), f.token());
    liveDevice(f, s, "", 3);
    CHECK(!s.waitForProgress("\"t\":\"patch\",\"seq\":3").empty());
    CHECK_FALSE(s.eof);
    setsockopt(s.fd, SOL_SOCKET, SO_RCVBUF, &small, sizeof small);
    // K2CI F1: the reader that keeps up is driven by progress, not wall time: each patch goes once the last one has
    // arrived (it used to be `w.pump(400)` between them, which assumed loopback drains ~600 KB/s; GitHub's Linux
    // runner did not)
#if defined(_WIN32)
    constexpr int kEnd = 16;  // Windows takes several of them for a phone that reads nothing before a send must wait
#else
    constexpr int kEnd = 8;
#endif
    for (int k = 4; k < kEnd; ++k) {
      INFO("seq " << k);
      w.send(R"({"t":"ping"})");  // K2CI-FIX: w's wsIdleMs counts from here, not from its hello
      REQUIRE(f.server.publishV2(patch(k, 500)));
      CHECK(!w.waitForProgress("\"t\":\"patch\",\"seq\":" + std::to_string(k)).empty());
      CHECK_FALSE(w.eof);
    }
    CHECK(w.count("\"t\":\"patch\"") == kEnd - 2);
    s.pump(3000);
    CHECK(s.eof);
    CHECK(s.count("\"t\":\"patch\"") < kEnd - 2);  // 2 caught up, fewer than the 4 that followed
  }

  TEST_CASE("K2CI: R2-N3's pieces of one save (2 x 393 KB, then 2 x 500 KB, each pair in one turn) reach a phone "
            "whose socket can't take them at once") {
    ServerTimeouts to;
    to.sendBufferBytes = 4096;  // loopback drains like Wi-Fi
    V2Fixture f(true, relaxed(), false, "", to);
    const auto patch = [](int seq, std::size_t kb) {
      return "{\"t\":\"patch\",\"seq\":" + std::to_string(seq) + R"(,"by":"mac","cause":null,"set":[["songs.s.chart",")"
             + std::string(kb * 1024, 'a' + static_cast<char>(seq)) + "\"]],\"del\":[]}";
    };
    Ws trig(f.port(), f.token());  // K2CI-FIX: a v1 socket that parks the server (holdServer)
    REQUIRE(!trig.waitFor("\"ready\"", 20000).empty());
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    int small = 16 * 1024;
    setsockopt(w.fd, SOL_SOCKET, SO_RCVBUF, &small, sizeof small);
    std::vector<std::string> sent;
    // K2CI-FIX: each pair is published while the server thread is parked, so both pieces are in one turn's batch
    // (before, a slow box could take a turn between them: the easier case). And each phase waits on progress, not
    // 5 s of wall time: GitHub's runner drained 786 KB in more than 5.3 s (seq 3 late, w never dropped), and a
    // phase 2 started on an undrained queue drops w by the per-socket bound, not by the rule under test
    // K2CI review N4: the longest wait for a byte while a pair drains. waitForProgress gives up only after 15 s with
    // none, so a server stall of up to 15 s would pass. 5 s: an idle Mac drains a pair in ~30 ms with gaps <= 1 ms,
    // beside 16 busy loops at normal priority the same (K2CI-FIX gap probe), and CI drained at a steady ~115-190 KB/s
    // with no long stall (runs 46956910754, 46975025616); the server polls every 200 ms, so 5 s is 25 of its turns.
    // Only the test process starved on purpose (background QoS under 16 nice-10 busy loops) reached 1.1-2.9 s, and
    // past 5 s only in runs whose fixture waits (1 s, 3 s) failed as well
    constexpr std::int64_t kMaxGapMs = 5000;
    const auto pair = [&](int a, std::size_t kb) {
      // K2CI review N5: wait for this ping's pong, not the last pair's (waitFor from 0 found it and did not wait)
      const std::size_t pongs = w.count("\"pong\"");
      std::size_t at = w.texts.size();
      w.send(R"({"t":"ping"})");  // wsIdleMs counts from here: the wait below may take up to 50 s
      REQUIRE(!w.waitFor("\"pong\"", 20000, &at).empty());
      CHECK(w.count("\"pong\"") == pongs + 1);
      holdServer(f, trig.fd);
      for (int k = a; k < a + 2; ++k) {
        sent.push_back(patch(k, kb));
        REQUIRE(f.server.publishV2(sent.back()));
      }
      f.hold = false;
      std::this_thread::sleep_for(std::chrono::milliseconds(300));  // the phone reads late: the queue fills
      const std::int64_t t0 = msNow();
      const std::size_t got0 = w.got;
      const bool last = !w.waitForProgress("\"t\":\"patch\",\"seq\":" + std::to_string(a + 1)).empty();
      INFO("seq " << a << ".." << a + 1 << ": " << (w.got - got0) << " B in " << (msNow() - t0) << " ms, longest gap "
                  << w.maxGapMs << " ms");
      CHECK_FALSE(w.eof);
      REQUIRE(last);  // the next pair starts on a drained queue
      CHECK(w.maxGapMs < kMaxGapMs);  // K2CI review N4: a long server stall fails here, not silently
    };
    // the control-character save of the review (2 x 393 KB): before, the second piece found the first still queued
    // (> kMaxOut), got no rise, and took the queue past the first piece's cap (786 > 649 KB): dropped
    pair(2, 393);
    // and two pieces near publishMax
    pair(4, 500);
    // all four, whole, once each and in order
    std::vector<std::string> patches;
    for (const auto &t : w.texts) {
      if (t.rfind("{\"t\":\"patch\"", 0) == 0) patches.push_back(t);
    }
    REQUIRE(patches.size() == sent.size());
    for (std::size_t k = 0; k < sent.size(); ++k) {
      INFO("patch " << k << ": " << patches[k].size() << " B, sent " << sent[k].size() << " B");
      CHECK((patches[k] == sent[k]));
    }
  }

  TEST_CASE("K2CI: a phone that missed R2-N3's pieces (400 + 200 KB) gets them in its catch-up on a socket that "
            "can't take them at once") {
    ServerTimeouts to;
    to.sendBufferBytes = 4096;  // loopback drains like Wi-Fi
    V2Fixture f(true, relaxed(), false, "", to);
    const auto patch = [](int seq, std::size_t kb) {
      return "{\"t\":\"patch\",\"seq\":" + std::to_string(seq) + R"(,"by":"mac","cause":null,"set":[["songs.s.chart",")"
             + std::string(kb * 1024, 'a' + static_cast<char>(seq)) + "\"]],\"del\":[]}";
    };
    Ws w(f.port(), f.token());
    liveDevice(f, w);  // the page's snapshot (seq 1) is now cached
    REQUIRE(f.server.publishV2(patch(2, 400)));
    REQUIRE(f.server.publishV2(patch(3, 200)));
    REQUIRE(!w.waitForProgress("\"t\":\"patch\",\"seq\":3").empty());  // K2CI-FIX: progress, not 5 s
    // the phone that was away: its base is the cached snapshot and both pieces. Before, the snapshot frame's flush
    // ended the raised cap (queue <= kMaxOut), and the 400 KB piece after it dropped the socket at once
    Ws p(f.port(), f.token());
    int small = 16 * 1024;
    setsockopt(p.fd, SOL_SOCKET, SO_RCVBUF, &small, sizeof small);
    liveDevice(f, p, "", 3);
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    CHECK(!p.waitForProgress("\"t\":\"patch\",\"seq\":3").empty());
    CHECK_FALSE(p.eof);
    CHECK(p.count("\"t\":\"patch\"") == 2);
  }
}

// ---- K2CI skeptic review: the out-queue bound, driven (native/docs/reviews/k2ci-skeptic.md)
//
// The server's queue for a socket can't be read from outside, so these cases account for it. A socket that has read
// everything stops reading; from then on the frames the server queues for it are known exactly (each message + its
// frame head), and the kernel holds K of them: what the client has not read (FIONREAD, a lower bound on K) plus at most
// the server's send buffer (sendBufferBytes 4096; 8 KB of slack is allowed). On macOS loopback K is large (~100-400 KB)
// and grows for a while after a publish, so each step waits for FIONREAD to settle. Whether the server still holds a
// socket is asked through the page: a PANIC from it (the one cmd outside the 30/s per-address budget) reaches the page
// only then, and a "dropped" answer is confirmed by reading the socket to EOF. A publish has been dispatched to every
// socket once the witness `w` (a reader) has it. PoC, skipped by default (timing-light but slow-ish, and it pins
// today's numbers); run with
//   rig_hostkit_tests -ts=hostkit-remote-k2ci-bound --no-skip
namespace {

constexpr std::size_t kOut = 256 * 1024;  // remote_server.cpp kMaxOut
constexpr std::size_t kSlack = 8192;      // the server's send buffer, at most

/** Sockets dialed while this lives get a small receive buffer, set before connect. */
struct SmallRcv {
  explicit SmallRcv(int n) { gDialRcvBuf = n; }
  ~SmallRcv() { gDialRcvBuf = 0; }
};
std::unique_ptr<Ws> nonReader(V2Fixture &f, const std::string &token) {
  SmallRcv r(4096);
  return std::make_unique<Ws>(f.port(), token);
}
/** A patch whose JSON is exactly `bytes` long. */
std::string patchBytes(std::uint64_t seq, std::size_t bytes, char fill = 'p') {
  const std::string head = "{\"t\":\"patch\",\"seq\":" + std::to_string(seq)
                           + R"(,"by":"mac","cause":null,"set":[["songs.s.chart",")";
  const std::string tail = "\"]],\"del\":[]}";
  REQUIRE(bytes >= head.size() + tail.size());
  return head + std::string(bytes - head.size() - tail.size(), fill) + tail;
}
/** What the server queues for a text message of `n` bytes (an unmasked frame). */
std::size_t frameOf(std::size_t n) { return n + (n < 126 ? 2 : n <= 0xFFFF ? 4 : 10); }
/** Bytes in the client's receive buffer, not read yet. */
std::size_t unreadOf(int fd) {
  int n = 0;
  ioctl(fd, FIONREAD, &n);
  return static_cast<std::size_t>(std::max(n, 0));
}
/** FIONREAD once it has stopped moving for 300 ms (at most 5 s). */
std::size_t settledUnread(int fd) {
  std::size_t last = unreadOf(fd);
  std::int64_t stable = msNow();
  const std::int64_t end = msNow() + 5000;
  while (msNow() - stable < 300 && msNow() < end) {
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
    const std::size_t now = unreadOf(fd);
    if (now != last) {
      last = now;
      stable = msNow();
    }
  }
  return last;
}
/** Does the server still hold `s`? */
bool stillHeld(V2Fixture &f, Ws &s, int ms = 2000) {
  static int n = 0;
  const std::string id = "kb" + std::to_string(++n);
  s.send(R"({"t":"cmd","id":")" + id + R"(","cmd":"panic"})");
  return !f.pageWait("\"" + id + "\"", ms).second.empty();
}
/** After a probe said "dropped": read `s` to its end; true when the server closed it (EOF), not a lost probe. */
bool closedByServer(Ws &s) {
  const std::int64_t end = msNow() + 10000;
  while (!s.eof && msNow() < end) {
    s.pump(50);
    s.texts.clear();
  }
  return s.eof;
}
/** Publish patch `seq` of `n` bytes; wait until the reader `w` has it (dispatched to every socket). */
void publishSeen(V2Fixture &f, Ws &w, std::uint64_t seq, std::size_t n) {
  REQUIRE(f.server.publishV2(patchBytes(seq, n)));
  REQUIRE(!w.waitForProgress("\"t\":\"patch\",\"seq\":" + std::to_string(seq) + ",").empty());
  w.texts.clear();
}
/**
 * Publish patches until `line` - (the fullest socket's queue) is <= publishMax, then one that ends exactly on `line`
 * (queue + patch == line at the settled K of the fullest). `*sum`: frames queued since the sockets stopped reading.
 * Returns the last patch's size.
 */
std::size_t fillTo(V2Fixture &f, Ws &w, const std::vector<Ws *> &ss, std::uint64_t *seq, std::size_t *sum,
                   std::size_t line) {
  const std::size_t P = v2::V2Limits{}.publishMax;
  for (;;) {
    std::size_t kMin = SIZE_MAX;
    for (Ws *s : ss) kMin = std::min(kMin, settledUnread(s->fd));
    const std::size_t q = *sum > kMin ? *sum - kMin : 0;
    REQUIRE(q + 1024 < line);
    const std::size_t need = line - q;
    const std::size_t n = need <= P ? need : std::min(P, need - 4096);
    publishSeen(f, w, ++*seq, n);
    *sum += frameOf(n);
    if (n == need) return n;
  }
}
/** relaxed(), and PANIC (the liveness probe) never rate-limited: the queue rules don't read these limits. */
v2::V2Limits pocLimits() {
  v2::V2Limits l = relaxed();
  l.panicPerSec = l.panicBurst = 1000;
  return l;
}
/** A process's physical footprint (macOS) in bytes, else 0. */
std::size_t footprint() {
#if defined(__APPLE__)
  task_vm_info_data_t vi{};
  mach_msg_type_number_t n = TASK_VM_INFO_COUNT;
  if (task_info(mach_task_self(), TASK_VM_INFO, reinterpret_cast<task_info_t>(&vi), &n) == KERN_SUCCESS) {
    return static_cast<std::size_t>(vi.phys_footprint);
  }
#endif
  return 0;
}

}  // namespace

TEST_SUITE("hostkit-remote-k2ci-bound" * doctest::skip()) {
  TEST_CASE("K2CI PoC 1: the patch path holds a socket that stops reading up to exactly kMaxOut + kMaxOut + "
            "2 x publishMax (1 572 864 B), and drops it past that") {
    ServerTimeouts to;
    to.sendBufferBytes = 4096;
    V2Fixture f(true, pocLimits(), false, "", to);
    const std::size_t P = v2::V2Limits{}.publishMax, M = kOut;
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    auto sp = nonReader(f, f.token());
    Ws &s = *sp;
    liveDevice(f, s);
    s.pump(200);
    s.texts.clear();
    REQUIRE(unreadOf(s.fd) == 0);
    // s reads nothing from here. Patches up to the rise line (queue + patch = kMaxOut + 2P): each rises, the last to
    // queue + patch + kMaxOut = 2 kMaxOut + 2P
    std::uint64_t seq = 1;
    std::size_t sum = 0;
    fillTo(f, w, {&s}, &seq, &sum, M + 2 * P);
    CHECK(stillHeld(f, s));
    // no rise past the line, but one of kMaxOut - 20 fills the queue to its cap exactly (cap - queue = kMaxOut - 10)
    publishSeen(f, w, ++seq, M - 20);
    sum += frameOf(M - 20);
    const bool heldAtCap = stillHeld(f, s);
    const std::size_t unread = settledUnread(s.fd);
    const std::size_t peakLo = sum - unread - kSlack;
    MESSAGE("PoC 1: " << seq - 1 << " patches, " << sum << " B of frames since the stop, kernel holds >= " << unread
                      << " B; held at a queue of >= " << peakLo << " B (bound 2 kMaxOut + 2 publishMax = "
                      << 2 * M + 2 * P << ")");
    CHECK(heldAtCap);
    CHECK(peakLo >= 2 * M + 2 * P - 16 * 1024);
    // one more piece: past the cap, dropped
    publishSeen(f, w, ++seq, P);
    CHECK_FALSE(stillHeld(f, s));
    CHECK(closedByServer(s));
  }

  TEST_CASE("K2CI PoC 2: past the rise line a patch gets no rise: a non-reader at ~1.25 MiB is dropped by one more "
            "piece") {
    ServerTimeouts to;
    to.sendBufferBytes = 4096;
    V2Fixture f(true, pocLimits(), false, "", to);
    const std::size_t P = v2::V2Limits{}.publishMax, M = kOut;
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    auto sp = nonReader(f, f.token());
    Ws &s = *sp;
    liveDevice(f, s);
    s.pump(200);
    s.texts.clear();
    std::uint64_t seq = 1;
    std::size_t sum = 0;
    // the queue to 1 KB short of the line (the last patch rises, cap = line - 1 KB + kMaxOut)
    fillTo(f, w, {&s}, &seq, &sum, M + 2 * P - 1024);
    CHECK(stillHeld(f, s));
    // a piece now: queue + piece > line, no rise; queue ~ line + P - K growth > cap (~line + kMaxOut): dropped
    publishSeen(f, w, ++seq, P);
    CHECK_FALSE(stillHeld(f, s));
    CHECK(closedByServer(s));
  }

  TEST_CASE("K2CI PoC 3: no patch sequence holds a non-reader above 1.5 MiB (seeded random sizes, 6 sockets)") {
    ServerTimeouts to;
    to.sendBufferBytes = 4096;
    V2Fixture f(true, pocLimits(), false, "", to);
    const std::size_t P = v2::V2Limits{}.publishMax, M = kOut;
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    std::uint64_t seq = 1, rng = 0x6b326369;  // "k2ci"
    const auto next = [&] {
      rng = rng * 6364136223846793005ULL + 1442695040888963407ULL;
      return static_cast<std::size_t>(rng >> 33);
    };
    std::size_t worst = 0;
    for (int trial = 0; trial < 6; ++trial) {
      INFO("trial " << trial);
      auto sp = nonReader(f, f.token());  // a device of its own
      Ws &s = *sp;
      s.waitFor("\"ready\"");
      s.send("{\"t\":\"hello\",\"v\":2,\"have\":" + std::to_string(seq) + "}");  // live at once: an empty catch-up
      REQUIRE(!s.waitFor("\"welcome\"").empty());
      s.pump(200);
      s.texts.clear();
      REQUIRE(unreadOf(s.fd) == 0);
      std::size_t sum = 0, peak = 0;
      int sent = 0;
      bool dropped = false;
      for (; sent < 24 && !dropped; ++sent) {
        const std::size_t pick = next() % 4;  // small, mid, near kMaxOut, near publishMax
        const std::size_t base = pick == 0 ? 2048 : pick == 1 ? 64 * 1024 : pick == 2 ? M - 4096 : P - 4096;
        const std::size_t n = base + next() % 4096;
        publishSeen(f, w, ++seq, n);
        sum += frameOf(n);
        if (stillHeld(f, s)) {
          peak = std::max(peak, sum - unreadOf(s.fd));  // >= the queue (K >= FIONREAD)
        } else {
          CHECK(closedByServer(s));  // a real drop, not a lost probe
          dropped = true;
        }
      }
      MESSAGE("trial " << trial << ": held at up to " << peak << " B (upper estimate); "
                       << std::string(dropped ? "dropped" : "still held") << " after " << sent << " patches");
      CHECK(peak <= 2 * M + 2 * P + kSlack);
      worst = std::max(worst, peak);
    }
    MESSAGE("PoC 3: the most any non-reader was held at (upper estimate): " << worst << " B");
  }

  TEST_CASE("K2CI PoC 4: after a base the cap is the base's (snapshot + ring + ctl + kMaxOut, ~5.75 MiB), not 1.5 "
            "MiB, and patches fill it") {
    ServerTimeouts to;
    to.sendBufferBytes = 4096;
    V2Fixture f(true, pocLimits(), false, "", to);
    const v2::V2Limits L{};
    const std::size_t P = L.publishMax, M = kOut;
    // the page's largest base: a snapshotMax snapshot, a full ring after it (ringBytes = 2 pieces), a publishMax ctl
    std::string snap = snapOf(1, 0);
    snap = snapOf(1, L.snapshotMax - snap.size());
    REQUIRE(snap.size() == L.snapshotMax);
    REQUIRE(f.server.publishV2(snap));
    REQUIRE(f.server.publishV2(patchBytes(2, P)));
    REQUIRE(f.server.publishV2(patchBytes(3, P)));
    std::string ctl = R"({"t":"ctl","seq":3,"pad":""})";
    ctl = R"({"t":"ctl","seq":3,"pad":")" + std::string(P - ctl.size(), 'c') + "\"}";
    REQUIRE(ctl.size() == P);
    REQUIRE(f.server.publishV2(ctl));
    const std::size_t total = snap.size() + 2 * P + ctl.size();
    Ws w(f.port(), f.token());  // the witness reads its base (the same ~5.5 MiB)
    helloWithBase(w);
    REQUIRE(!w.waitForProgress("\"t\":\"ctl\"").empty());
    w.texts.clear();
    auto sp = nonReader(f, f.token());
    Ws &s = *sp;
    s.waitFor("\"ready\"");
    s.pump(100);
    s.texts.clear();
    const std::size_t fp0 = footprint();
    s.send(R"({"t":"hello","v":2})");  // its welcome and base: never read
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    CHECK(stillHeld(f, s));
    // the base's frames (the welcome not counted: what is queued is a little more)
    std::size_t sum = frameOf(snap.size()) + 2 * frameOf(P) + frameOf(ctl.size());
    std::uint64_t seq = 3;
    // patches to 4 KB under the base's cap (total + kMaxOut): no rise (the queue is past the line), none needed
    fillTo(f, w, {&s}, &seq, &sum, total + M - 4096);
    const bool held = stillHeld(f, s);
    const std::size_t queued = sum - settledUnread(s.fd) - kSlack;  // lower estimate
    const std::size_t fp1 = footprint();
    MESSAGE("PoC 4: base " << total << " B, its cap " << total + M << " B; the non-reader held at >= " << queued
                           << " B queued; process footprint +" << (fp1 > fp0 ? fp1 - fp0 : 0) << " B");
    CHECK(held);
    CHECK(queued > 2 * M + 2 * P + 4 * 1024 * 1024);  // far past the patch path's 1.5 MiB
    publishSeen(f, w, ++seq, P);
    CHECK_FALSE(stillHeld(f, s));
    CHECK(closedByServer(s));
  }

  TEST_CASE("K2CI PoC 5: seven non-readers on one address (full page on), each at the patch cap at once") {
    SmallApp a;
    ServerTimeouts to;
    to.sendBufferBytes = 4096;
    V2Fixture f(true, pocLimits(), false, a.app, to);
    const std::size_t P = v2::V2Limits{}.publishMax, M = kOut;
    Ws w(f.port(), f.token());
    liveDevice(f, w);
    std::vector<std::unique_ptr<Ws>> owned;
    std::vector<Ws *> ss;
    std::string tok;
    for (int i = 0; i < 7; ++i) {
      if (i % 3 == 0) tok = f.token();  // kMaxSocketsPerToken = 3; kMaxPairedPerIp = 8 with w
      owned.push_back(nonReader(f, tok));
      Ws &s = *owned.back();
      ss.push_back(&s);
      s.waitFor("\"ready\"");
      s.send(R"({"t":"hello","v":2,"have":1})");
      REQUIRE(!s.waitFor("\"welcome\"").empty());
      s.pump(200);
      s.texts.clear();
    }
    for (Ws *s : ss) REQUIRE(stillHeld(f, *s));
    const std::size_t fp0 = footprint();
    std::uint64_t seq = 1;
    std::size_t sum = 0;
    fillTo(f, w, ss, &seq, &sum, M + 2 * P);
    publishSeen(f, w, ++seq, M - 20);
    sum += frameOf(M - 20);
    std::size_t held = 0, queued = 0;
    for (Ws *s : ss) {
      if (!stillHeld(f, *s)) continue;
      ++held;
      queued += sum - settledUnread(s->fd) - kSlack;
    }
    const std::size_t fp1 = footprint();
    MESSAGE("PoC 5: " << held << " of " << ss.size() << " non-readers held, >= " << queued
                      << " B queued in all; process footprint +" << (fp1 > fp0 ? fp1 - fp0 : 0) << " B");
    CHECK(held == ss.size());
    CHECK(queued >= held * (2 * M + 2 * P - 32 * 1024));
  }
}

// K2CI skeptic review: 7888b072's first hunk (a page snapshot's `more` frames queued before one flush) had no test:
// reverting it alone left every case green. This one fails with it reverted (the phone is dropped at the first piece).
TEST_SUITE("hostkit-remote-k2ci-review") {
  TEST_CASE("K2CI review: a page snapshot that comes with later pieces (Snap `more`: 400 + 200 KB) reaches a waiting "
            "phone whose socket can't take them at once") {
    ServerTimeouts to;
    to.sendBufferBytes = 4096;  // loopback drains like Wi-Fi
    V2Fixture f(true, relaxed(), false, "", to);
    std::unique_ptr<Ws> pp;
    {
      SmallRcv r(16 * 1024);
      pp = std::make_unique<Ws>(f.port(), f.token());
    }
    Ws &p = *pp;
    helloWithBase(p);  // nothing cached: the phone waits for the page's snapshot
    REQUIRE(!f.pageWait("\"need\"").second.empty());
    // the page had published two pieces (seq 2, 3) before its snapshot (seq 1) got out: the snapshot goes with them
    REQUIRE(f.server.publishV2(patchBytes(2, 400 * 1024)));
    REQUIRE(f.server.publishV2(patchBytes(3, 200 * 1024)));
    REQUIRE(f.server.publishV2(snapOf(1)));
    std::this_thread::sleep_for(std::chrono::milliseconds(300));  // the phone reads late
    CHECK(!p.waitForProgress("\"t\":\"patch\",\"seq\":3,").empty());
    CHECK_FALSE(p.eof);
    CHECK(p.count("\"t\":\"snap\"") == 1);
    CHECK(p.count("\"t\":\"patch\"") == 2);
  }
}
