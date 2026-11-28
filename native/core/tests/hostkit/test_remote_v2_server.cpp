// Bus v2 on the real remote server over loopback sockets (D49; REMOTE-FULL §4.7, §4.9, §4.10): off by default, hello /
// welcome, the base (snapshot cache, catch-up from `have`), patches, tier and Lock gates, the trust machine end to end
// (Allow only from the Mac), size and rate limits, Remove / Forget / stop, address binding, meters and subscriptions.
#include <arpa/inet.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include <atomic>
#include <chrono>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "doctest.h"
#include "remote_server.h"

using namespace rig::hostkit::remote;

namespace {

std::int64_t msNow() {
  return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch())
      .count();
}

int dial(std::uint16_t port, const char *from = nullptr) {
  const int fd = socket(AF_INET, SOCK_STREAM, 0);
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
  bool eof = false;
  bool handshake = true;  // the 101 head is not frames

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
  std::size_t count(const std::string &needle) const {
    std::size_t n = 0;
    for (const auto &t : texts) n += t.find(needle) != std::string::npos;
    return n;
  }
};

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
  Server server;
  explicit V2Fixture(bool on = true, v2::V2Limits lim = {})
      : server(ServerHooks{[this](const std::string &c) {
                             std::lock_guard<std::mutex> g(mu);
                             busCommands.push_back(c);
                           },
                           nullptr}) {
    server.setV2Hook([this](const std::string &f, const std::string &m) {
      std::lock_guard<std::mutex> g(mu);
      page.emplace_back(f, m);
    });
    server.setV2Limits(lim);
    REQUIRE(server.setV2Enabled(on));
    StartOptions o;
    o.bind = "127.0.0.1";
    o.anyPort = true;
    std::string err;
    REQUIRE(server.start(o, &err));
    REQUIRE(!server.setV2Enabled(!on));  // the switch is fixed while running
    REQUIRE(server.publishState(busState(false)));
  }
  std::uint16_t port() { return server.port(); }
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
    CHECK(m.first == R"({"device":"d1","tier":"control","name":"Browser"})");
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
    // reading is never locked (O2)
    w.send(R"({"t":"get","id":"g1","what":"packs"})");
    CHECK(!f.pageWait("\"g1\"").second.empty());
    w.send(R"({"t":"get","id":"g2","what":"library"})");
    CHECK(!w.waitFor("\"g2\",\"ok\":false,\"error\":\"invalid\"").empty());
    // no message can raise a tier
    w.send(R"({"t":"tier","tier":"trusted"})");
    w.send(R"({"t":"allow","device":"d1"})");
    w.pump(200);
    CHECK(f.server.infoJson().find("\"tier\":\"trusted\"") == std::string::npos);
  }

  TEST_CASE("trust: request with a check number, Allow from the Mac only, then op / act pass under Lock; drop") {
    V2Fixture f;
    Ws w(f.port(), f.token());
    helloWithBase(w, R"(,"name":"Ryan's iPhone")");
    CHECK(!f.server.allowDevice("d1"));  // nothing pending yet
    w.send(R"({"t":"trust","want":true})");
    const std::string pend = w.waitFor("\"pending\":true");
    REQUIRE(!pend.empty());
    const auto ci = pend.find("\"check\":") + 8;
    const std::string check = pend.substr(ci, 2);
    const std::string info = f.server.infoJson();
    CHECK(info.find("\"v2\":true") != std::string::npos);
    const std::string want = "\"pending\":{\"device\":\"d1\",\"name\":\"Ryan's iPhone\",\"check\":" + check;
    CHECK(info.find(want) != std::string::npos);
    CHECK(!f.server.allowDevice("d9"));
    CHECK(f.server.allowDevice("d1"));
    CHECK(!w.waitFor(R"({"t":"tier","tier":"trusted"})").empty());
    f.server.publishState(busState(true));
    f.server.setScreenLocked(true);
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    w.send(R"({"t":"op","id":"o1","op":"set","path":"songs.a.name","value":"x"})");
    const auto op = f.pageWait("\"o1\"");
    CHECK(op.first == R"({"device":"d1","tier":"trusted","name":"Ryan's iPhone"})");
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
    CHECK(f.server.allowDevice("d1"));
    CHECK(f.server.setDeviceControl("d1"));
    CHECK(!w.waitFor(R"({"t":"tier","tier":"control"})", 2000, &at).empty());
    w.send(R"({"t":"op","id":"o5","op":"set","path":"songs.a.name","value":"x"})");
    CHECK(!w.waitFor("\"o5\",\"ok\":false,\"error\":\"not-trusted\"").empty());
    // deny
    w.send(R"({"t":"trust","want":true})");
    CHECK(!w.waitFor("\"pending\":true", 2000, &at).empty());
    CHECK(f.server.denyDevice("d1"));
    CHECK(!w.waitFor("\"pending\":false").empty());
    CHECK(!f.server.allowDevice("d1"));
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
    REQUIRE(f.server.allowDevice("d2"));
    t.waitFor("\"tier\":\"trusted\"");
    t.send(R"({"t":"op","id":"x","pad":")" + std::string(300 * 1024, 'x') + "\"}");
    t.pump(800);
    REQUIRE(!t.closes.empty());
    CHECK(t.closes[0] == 1009);
  }

  TEST_CASE("rate limits: ops past the burst are refused; PANIC has its own bucket; big messages 2 per 10 s") {
    v2::V2Limits lim;
    lim.opBurst = 3;
    lim.opPerSec = 0.001;
    lim.cmdBurst = 2;
    lim.cmdPerSec = 0.001;
    lim.bigMessage = 1000;
    V2Fixture f(true, lim);
    Ws w(f.port(), f.token());
    helloWithBase(w);
    w.send(R"({"t":"trust","want":true})");
    w.waitFor("\"pending\":true");
    REQUIRE(f.server.allowDevice("d1"));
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
    // get snapshot: once per 5 s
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
    REQUIRE(f.server.allowDevice("d1"));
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
    b.send(R"({"t":"sub","meters":{"rta":true}})");
    CHECK(!f.pageWait(R"("slots":[0,1],"out":true,"rta":true)", 2000, &at).second.empty());
    b.send(R"({"t":"sub","meters":null})");
    CHECK(!f.pageWait(R"("slots":[0,1],"out":true,"rta":false)", 2000, &at).second.empty());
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
