// A plugin's network on Windows: what the Mac's tests say (native/apple/tests/plugins/net.swift), over net_rules and the
// broker, which here talks to a fake server on this machine. Two seams, in tests only: made-up names (Hub::fakeNames,
// slowNames), and 127.0.0.1 standing for a device on the network (Hub::loopbackAsLan).
#include <doctest.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <deque>
#include <memory>
#include <mutex>
#include <set>
#include <thread>

#include "net_broker.h"
#include "net_sys.h"

using namespace rigplug;
using namespace rigplug::net;
namespace sys = rig::hostkit::remote::sys;
using Clock = std::chrono::steady_clock;

namespace {

Addr addr(const std::string &s) {
  auto a = v4(s);
  if (!a) a = v6(s);
  REQUIRE_MESSAGE(a, s);
  return *a;
}
J json(const std::string &s) {
  const auto j = J::parse(s);
  REQUIRE_MESSAGE(j, s);
  return *j;
}
std::string wsServer(int op, const std::string &p, bool fin = true, bool masked = false, int rsv = 0) {
  std::string d{static_cast<char>((fin ? 0x80 : 0) | rsv | op)};
  const int m = masked ? 0x80 : 0;
  const auto n = p.size();
  if (n < 126) d += static_cast<char>(m | static_cast<int>(n));
  else if (n <= 0xFFFF) d += {static_cast<char>(m | 126), static_cast<char>(n >> 8), static_cast<char>(n & 0xFF)};
  else {
    d += static_cast<char>(m | 127);
    for (int i = 56; i >= 0; i -= 8) d += static_cast<char>((static_cast<std::uint64_t>(n) >> i) & 0xFF);
  }
  if (masked) d += std::string(4, '\0');
  return d + p;
}

}  // namespace

// ---- the rules -----------------------------------------------------------------------------------------------------------

TEST_CASE("net: every address has its class") {
  const std::pair<const char *, Class> cases[] = {
      {"10.0.0.1", Class::privateLan}, {"172.16.0.1", Class::privateLan}, {"172.31.255.255", Class::privateLan}, {"172.32.0.1", Class::publicUnicast},
      {"192.168.1.20", Class::privateLan}, {"169.254.1.1", Class::linkLocal}, {"127.0.0.1", Class::loopback}, {"127.255.0.1", Class::loopback},
      {"0.0.0.0", Class::unspecified}, {"0.1.2.3", Class::reserved}, {"100.64.0.1", Class::reserved}, {"224.0.0.251", Class::multicast},
      {"255.255.255.255", Class::reserved}, {"192.0.2.1", Class::reserved}, {"198.18.0.1", Class::reserved}, {"8.8.8.8", Class::publicUnicast},
      {"93.184.216.34", Class::publicUnicast}, {"::1", Class::loopback}, {"::", Class::unspecified}, {"::ffff:10.0.0.1", Class::mapped},
      {"::ffff:127.0.0.1", Class::mapped}, {"::ffff:8.8.8.8", Class::mapped}, {"::10.0.0.1", Class::mapped}, {"64:ff9b::c0a8:101", Class::mapped},
      {"64:ff9b:1::1", Class::mapped}, {"2002:c0a8:101::1", Class::mapped}, {"2001:0:4136:e378::1", Class::mapped}, {"2001:db8::1", Class::reserved},
      {"fd12:3456::1", Class::ula}, {"fc00::1", Class::ula}, {"fe80::1", Class::linkLocal}, {"febf::1", Class::linkLocal}, {"fec0::1", Class::reserved},
      {"ff02::1", Class::multicast}, {"2606:4700::1", Class::publicUnicast}, {"100::1", Class::reserved}, {"4000::1", Class::reserved},
      {"169.254.169.254", Class::metadata}, {"169.254.170.2", Class::metadata}, {"fd00:ec2::254", Class::metadata},
      {"169.254.169.253", Class::linkLocal}, {"fd00:ec2::253", Class::ula}};
  for (const auto &[s, want] : cases) CHECK_MESSAGE(addr(s).kind() == want, s << ": " << name(addr(s).kind()));
  for (const char *s : {"10.1.2.3", "192.168.0.9", "169.254.9.9", "fd00::9", "fe80::9"}) {
    CHECK_MESSAGE(allowed(addr(s).kind(), "lan"), s);
    CHECK_MESSAGE(!allowed(addr(s).kind(), "internet"), s);
  }
  for (const char *s : {"127.0.0.1", "::1", "0.0.0.0", "::", "::ffff:192.168.1.1", "64:ff9b::a00:1", "100.64.1.1", "224.0.0.1", "ff02::1", "169.254.169.254"}) {
    CHECK_MESSAGE(!allowed(addr(s).kind(), "lan"), s);
    CHECK_MESSAGE(!allowed(addr(s).kind(), "internet"), s);
  }
  CHECK(allowed(addr("8.8.8.8").kind(), "internet"));
  CHECK(!allowed(addr("8.8.8.8").kind(), "lan"));
  CHECK(!allowed(addr("10.0.0.1").kind(), "other"));
  CHECK(ownAddresses().count(addr("127.0.0.1")));
}

TEST_CASE("net: a host is strictly a host") {
  const std::string bad[] = {"192.168.1.20:80", "192.168.1.20:5280", "user@192.168.1.20", "192.168.1.20/x", "host/path", "host#x", "host?x", "fe80::1%en0", "[::1]:80",
                             "[fe80::1", "a..b", "-a.b", "a-.b", "host.", ".host", "127.1", "0177.0.0.1", "01.2.3.4", "1.2.3.256", "0x7f.0.0.1", "a.0x7f", "10.0.0", "localhost",
                             "LOCALHOST", "x.localhost", "h\xC4\xB1st.example", "a_b.example", "", " ", "a b", "1.2.3.4.5", std::string(64, 'a') + ".example", "example.123",
                             "192.168.1.20 ", "%31%39%32.168.1.1", "::ffff:1.2.3.4:80", "1:2:3:4:5:6:7:8:9"};
  for (const auto &s : bad) CHECK_MESSAGE(!Host::parse(s), s);
  const std::pair<const char *, const char *> ok[] = {{"192.168.1.20", "192.168.1.20"}, {"SetList.local", "setlist.local"}, {"fe80::1", "fe80::1"}, {"[fd00::2]", "fd00::2"},
                                                      {"0.0.0.0", "0.0.0.0"}, {"a-b.c-d.example", "a-b.c-d.example"}};
  for (const auto &[s, want] : ok) {
    const auto h = Host::parse(s);
    REQUIRE_MESSAGE(h, s);
    CHECK(h->text() == want);
  }
  CHECK(!Host::parse("[fd00::2]", false));
}

TEST_CASE("net: URLs") {
  const std::set<std::string> ws = {"ws", "wss"};
  const auto u = Url::parse("ws://192.168.1.20:5280/set?x=1#frag", ws);
  REQUIRE(u);
  CHECK(u->port == 5280);
  CHECK(u->target == "/set?x=1");
  CHECK(u->host.text() == "192.168.1.20");
  CHECK(Url::parse("WSS://SetList.local", ws)->port == 443);
  CHECK(Url::parse("WSS://SetList.local", ws)->target == "/");
  CHECK(Url::parse("ws://h.example?q", ws)->target == "/?q");
  CHECK(Url::parse("ws://[fd00::1]:81/", ws)->authority() == "[fd00::1]:81");
  CHECK(Url::parse("http://h.example:80/", {"http"})->authority() == "h.example");
  for (const std::string &s : {std::string("ws://user@192.168.1.20:5280/"), std::string("ws://192.168.1.20:5280@evil.example/"), std::string("ws://evil.example\\@x/"),
                               std::string("ws://192.168.1.20:99999/"), std::string("ws://192.168.1.20:0/"), std::string("ws://192.168.1.20:+80/"), std::string("ws://:80/"),
                               std::string("ws://192.168.1.20 /"), std::string("ws://h.example/\r\nHost: x"), std::string("ws://h.example/\xC3\xA4"), std::string("http://h.example/"),
                               std::string("ws:/h.example"), std::string("h.example"), std::string("ws://fd00::1/"), std::string("ws://[fd00::1%25en0]/"), std::string("ws://%68.example/"),
                               std::string("ws://127.1/"), std::string("ws://0x7f000001/"), std::string("ws://2130706433/"), std::string("ws://localhost:80/"), std::string("ws://[::1]x/"),
                               std::string("ws://h.example:80:81/"), std::string("ws://h.example:080/"), std::string("ws://h.example:0080/"), "ws://" + std::string(2100, 'a')}) {
    CHECK_MESSAGE(!Url::parse(s, ws), s.substr(0, 60));
  }
}

TEST_CASE("net: which entry allows a URL, and a setting that is more than a host") {
  const J net = json(R"([{"proto":"ws","host":"$setting:host","port":5280,"scope":"lan"},{"proto":"http","host":"api.example","port":443,"scope":"internet"},
    {"proto":"ws","host":"$setting:other","port":1,"scope":"lan"}])");
  const auto allows = [&](const char *url, const J &settings) {
    const auto u = Url::parse(url, {"ws", "wss", "http", "https"});
    return u && match(*u, entries(net, settings));
  };
  const J set = J::obj({{"host", "192.168.1.20"}});
  CHECK(allows("ws://192.168.1.20:5280/x", set));
  CHECK(!allows("ws://192.168.1.21:5280/x", set));
  CHECK(!allows("ws://192.168.1.20:5281/x", set));
  CHECK(!allows("wss://192.168.1.20:5280/x", set));
  CHECK(allows("http://API.example:443/", J::obj()));
  for (const char *v : {"192.168.1.20:80", "192.168.1.20/admin", "x@192.168.1.20", "evil.example#", "192.168.1.20:5280", "localhost", "127.1", ""}) {
    const J s = J::obj({{"host", v}});
    const Entries e = entries(net, s);
    CHECK_MESSAGE(std::none_of(e.list.begin(), e.list.end(), [](const Entry &x) { return x.port == 5280; }), v);
    CHECK_MESSAGE(!e.problems.empty(), v);
    CHECK_MESSAGE(!allows("ws://192.168.1.20:80/", s), v);
  }
  CHECK(entries(net, J::obj({{"host", 5}})).list.size() == 1);
  CHECK(allows("ws://[fd00::1]:5280/", J::obj({{"host", "fd00::1"}})));
  for (const char *p : {"\"$setting:port\"", "\"5280\"", "\"*\"", "true", "5280.5", "0", "65536", "null"}) {
    CHECK_MESSAGE(entries(json(std::string(R"([{"proto":"ws","host":"127.0.0.1","port":)") + p + R"(,"scope":"lan"}])"), json(R"({"port":5280})")).list.empty(), p);
  }
  CHECK(portOf(J(5280)) == 5280);
}

TEST_CASE("net: the check after DNS, and this PC") {
  Guard base;
  base.own = {addr("192.168.1.5"), addr("127.0.0.1"), addr("fe80::5")};
  const auto code = [&](std::vector<std::string> a, const std::string &scope = "lan", std::optional<int> port = {}, std::set<int> now = {}, bool test = false) {
    Guard g = base;
    g.scope = scope;
    g.port = port;
    g.rigPortsNow = std::move(now);
    g.loopbackAsLan = test;
    std::vector<Addr> l;
    for (const auto &s : a) l.push_back(addr(s));
    const auto e = g.check(l);
    if (e) for (const auto &s : a) CHECK_MESSAGE(e->message.find(s) == std::string::npos, e->message);  // no answer names an address
    return e ? e->code : "";
  };
  CHECK(code({"192.168.1.20"}) == "");
  CHECK(code({"192.168.1.5"}) == "scope");
  CHECK(code({"fe80::5"}) == "scope");
  CHECK(code({"192.168.1.20", "8.8.8.8"}) == "scope");
  CHECK(code({"8.8.8.8", "192.168.1.20"}) == "scope");
  CHECK(code({"8.8.8.8"}, "internet") == "");
  CHECK(code({"192.168.1.20"}, "internet") == "scope");
  CHECK(code({}) == "failed");
  for (const char *s : {"::ffff:192.168.1.20", "::1", "127.0.0.1", "127.0.0.2", "0.0.0.0", "::", "64:ff9b::c0a8:114"}) CHECK_MESSAGE(code({s}) == "scope", s);
  CHECK(code({"127.0.0.1"}, "lan", {}, {}, true) == "");
  CHECK(code({"127.0.0.2"}, "lan", {}, {}, true) == "scope");
  CHECK(code({"::1"}, "lan", {}, {}, true) == "scope");
  CHECK(code({"127.0.0.1"}, "internet", {}, {}, true) == "scope");
  // this PC: a lan entry's declared port that none of Rig's own servers uses
  for (const char *a : {"127.0.0.1", "::1", "127.0.0.2", "192.168.1.5", "fe80::5"}) {
    CHECK_MESSAGE(code({a}, "lan", 5280) == "", a);
    CHECK_MESSAGE(code({a}, "internet", 5280) == "scope", a);
    for (const int p : {8437, 8438, 8442, 8450, 8455, 8459}) CHECK_MESSAGE(code({a}, "lan", p) == "scope", a << " " << p);
    CHECK_MESSAGE(code({a}, "lan", 5280, {5280}) == "scope", a);
  }
  CHECK(code({"127.0.0.1", "192.168.1.20"}, "lan", 5280) == "");
  CHECK(code({"127.0.0.1", "8.8.8.8"}, "lan", 5280) == "scope");
  for (const char *a : {"::ffff:127.0.0.1", "0.0.0.0", "::", "::127.0.0.1", "64:ff9b::7f00:1", "169.254.169.254"}) CHECK_MESSAGE(code({a}, "lan", 5280) == "scope", a);
  CHECK(code({"192.168.1.20"}, "lan", 8450) == "");
  CHECK(code({"93.184.216.34"}, "lan", 5280) == "scope");
}

TEST_CASE("net: WebSocket frames") {
  using K = ws::Event::Kind;
  const auto text = [](std::string s) { return ws::Event{K::text, 0, std::move(s)}; };
  ws::Decoder d(1000);
  CHECK(d.feed(wsServer(1, "hi")) == std::vector{text("hi")});
  auto e = d.feed(wsServer(1, "he", false));
  for (const auto &x : d.feed(wsServer(9, "\x01\x02") + wsServer(0, "llo"))) e.push_back(x);
  CHECK(e == std::vector{ws::Event{K::ping, 0, "\x01\x02"}, text("hello")});
  const std::string f = wsServer(1, std::string(300, 'a'));
  std::vector<ws::Event> parts;
  for (size_t i = 0; i < f.size(); i += 7) for (const auto &x : d.feed(f.substr(i, 7))) parts.push_back(x);
  CHECK(parts == std::vector{text(std::string(300, 'a'))});
  const auto fails = [](const std::vector<std::string> &frames, int code, const char *what) {
    ws::Decoder x(1000);
    std::vector<ws::Event> ev;
    for (const auto &fr : frames) for (auto &y : x.feed(fr)) ev.push_back(y);
    REQUIRE_MESSAGE(!ev.empty(), what);
    CHECK_MESSAGE(ev.back().kind == K::fail, what);
    CHECK_MESSAGE(ev.back().code == code, what << ": " << ev.back().code);
    CHECK_MESSAGE(x.feed(wsServer(1, "x")).empty(), what);
  };
  fails({wsServer(1, "x", true, true)}, 1002, "masked");
  fails({wsServer(2, "abc")}, 1003, "binary");
  fails({wsServer(1, std::string(1001, 'a'))}, 1009, "over the cap");
  fails({std::string("\x81\x7F\0\0\0\0\x80\0\0\0", 10) + std::string(10, '\0')}, 1009, "a huge frame's header");
  fails({std::string("\x81\x7F\x80\0\0\0\0\0\0\1", 10)}, 1002, "over 2^63");
  fails({wsServer(1, std::string(600, 'a'), false), wsServer(0, std::string(600, 'a'))}, 1009, "fragments over the cap");
  fails({wsServer(9, std::string(126, 'a'))}, 1002, "a ping over 125");
  fails({wsServer(9, "", false)}, 1002, "a fragmented ping");
  fails({wsServer(1, "\xC3\x28")}, 1007, "not UTF-8");
  fails({wsServer(1, "x", true, false, 0x40)}, 1002, "a reserved bit");
  fails({wsServer(0, "x")}, 1002, "a continuation of nothing");
  fails({wsServer(1, "a", false), wsServer(1, "b")}, 1002, "a new message inside");
  fails({wsServer(3, "")}, 1002, "an unknown opcode");
  fails({wsServer(8, "x")}, 1002, "a close of one byte");
  // after a close nothing is decoded, in the same read or a later one
  ws::Decoder c(1000);
  CHECK(c.feed(wsServer(8, "\x03\xE8") + wsServer(1, "late")) == std::vector{ws::Event{K::close, 1000, ""}});
  CHECK(c.feed(wsServer(1, "later")).empty());
  // 128 fragments are a message, 130 are none, and 100 000 empty ones cost nothing
  const auto frags = [](int n) {
    std::string s = wsServer(1, "a", false);
    for (int i = 1; i < n; ++i) s += wsServer(0, "a", i == n - 1);
    return ws::Decoder(64 * 1024).feed(s);
  };
  CHECK(frags(128) == std::vector{text(std::string(128, 'a'))});
  CHECK(frags(130).back().code == 1009);
  std::string empties("\x01\0", 2), pongs;
  for (int i = 0; i < 100000; ++i) empties += std::string(2, '\0');
  for (int i = 0; i < 32768; ++i) pongs += std::string("\x8A\0", 2);
  const auto t0 = Clock::now();
  CHECK(ws::Decoder(64 * 1024).feed(empties).back().code == 1009);
  CHECK(ws::Decoder(64 * 1024).feed(pongs).size() == 32768);
  CHECK(Clock::now() - t0 < std::chrono::seconds(1));
  // ours
  const std::string out = ws::frame(ws::Op::text, "hey", {1, 2, 3, 4});
  CHECK(out == std::string("\x81\x83\1\2\3\4") + static_cast<char>('h' ^ 1) + static_cast<char>('e' ^ 2) + static_cast<char>('y' ^ 3));
  CHECK(static_cast<unsigned char>(ws::frame(ws::Op::text, std::string(70000, 'x'))[1]) == (0x80 | 127));
  CHECK(ws::accept("dGhlIHNhbXBsZSBub25jZQ==") == "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
  http::Head h{101, {{"upgrade", "websocket"}, {"connection", "keep-alive, Upgrade"}, {"sec-websocket-accept", ws::accept("k")}}};
  CHECK(ws::accepted(h, "k"));
  CHECK(!ws::accepted(h, "other"));
  h.fields.emplace_back("sec-websocket-extensions", "x");
  CHECK(!ws::accepted(h, "k"));
  h.fields.pop_back();
  h.status = 200;
  CHECK(!ws::accepted(h, "k"));
}

TEST_CASE("net: HTTP") {
  const NetLimits l;
  const Url u = *Url::parse("http://192.168.1.20:8080/a/b?c", {"http"});
  const auto ok = http::request("POST", u, json(R"({"X-Key":"v"})"), "\xC3\xA9", l);
  REQUIRE(ok);
  CHECK(ok->rfind("POST /a/b?c HTTP/1.1\r\nHost: 192.168.1.20:8080\r\nX-Key: v\r\nContent-Length: 2\r\n", 0) == 0);
  CHECK(ok->substr(ok->size() - 6) == "\r\n\r\n\xC3\xA9");
  const std::pair<const char *, const char *> bad[] = {
      {"GET", R"({"X":"a\r\nHost: evil"})"}, {"GET", R"({"X":"a\nb"})"}, {"GET", R"({"X":"a\u0000"})"}, {"GET", R"({"Host":"evil"})"}, {"GET", R"({"content-length":"1"})"},
      {"GET", R"({"Transfer-Encoding":"chunked"})"}, {"GET", R"({"Proxy-Foo":"x"})"}, {"GET", R"({"Bad Name":"x"})"}, {"GET", R"({"X:":"x"})"}, {"GET", R"({"X":5})"},
      {"GET", R"({"X":"é"})"}, {"PATCH", "{}"}, {"GET", R"({"Connection":"keep-alive"})"}, {"GET", R"({"Upgrade":"h2c"})"}};
  for (const auto &[m, h] : bad) CHECK_MESSAGE(!http::request(m, u, json(h), std::nullopt, l), h);

  using State = http::Parser::State;
  const auto parse = [](const std::vector<std::string> &chunks, bool end = false, NetLimits lim = {}) {
    http::Parser p(lim);
    for (const auto &c : chunks) p.feed(c);
    if (end) p.end();
    return p;
  };
  auto p = parse({"HTTP/1.1 200 OK\r\nContent-Le", "ngth: 5\r\nX-A: 1\r\nx-a: 2\r\n\r\nhel", "lo"});
  CHECK(p.state == State::done);
  CHECK(p.body == "hello");
  CHECK(p.response.dictionary()["x-a"].str() == "1, 2");
  p = parse({"HTTP/1.1 100 Continue\r\n\r\n", "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n", "3;x=y\r\nabc\r\n2\r\nde\r\n0\r\nT: 1\r\n\r\n"});
  CHECK(p.state == State::done);
  CHECK(p.body == "abcde");
  p = parse({"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nA\r\n0123456789\r\n0\r\n\r\n"});
  CHECK(p.body.size() == 10);
  p = parse({"HTTP/1.0 200 OK\r\n\r\nto the end"}, true);
  CHECK(p.state == State::done);
  CHECK(p.body == "to the end");
  p = parse({"HTTP/1.1 204 No Content\r\n\r\n"});
  CHECK(p.state == State::done);
  const auto repeat = [](const std::string &s, int n) {
    std::string out;
    for (int i = 0; i < n; ++i) out += s;
    return out;
  };
  CHECK(parse({repeat("HTTP/1.1 103 Early Hints\r\n\r\n", 5) + "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"}).state == State::done);
  NetLimits small;
  small.bodyMaxBytes = 10;
  small.headMaxBytes = 64;
  struct Bad { std::vector<std::string> chunks; bool end; NetLimits lim; const char *code; };
  const std::string chunked = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n";
  std::vector<Bad> fails = {
      {{"HTTP/1.1 200 OK\r\nContent-Length: 11\r\n\r\n"}, false, small, "too-large"}, {{"HTTP/1.1 200 OK\r\n\r\n", std::string(11, 'x')}, false, small, "too-large"},
      {{chunked + "b\r\n"}, false, small, "too-large"}, {{"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Length: 3\r\n\r\n"}, false, l, "failed"},
      {{"HTTP/1.1 200 OK\r\nContent-Length: 3\r\nContent-Length: 4\r\n\r\n"}, false, l, "failed"}, {{"HTTP/1.1 200 OK\r\nTransfer-Encoding: gzip\r\n\r\n"}, false, l, "failed"},
      {{"HTTP/1.1 200 OK\r\nX: " + std::string(80, 'a')}, false, small, "failed"}, {{"HTTP/2 200\r\n\r\n"}, false, l, "failed"},
      {{"HTTP/1.1 200 OK\r\n X: folded\r\n\r\n"}, false, l, "failed"}, {{"HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nab"}, true, l, "failed"},
      {{"HTTP/1.1 200 OK\r\nContent-Length: -1\r\n\r\n"}, false, l, "failed"}, {{chunked + "0\r\n" + repeat("a: b\r\n", 101)}, false, l, "failed"},
      {{repeat("HTTP/1.1 100 Continue\r\n\r\n", 6) + "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"}, false, l, "failed"}};
  for (const char *size : {"-1", "+1", "-0", "0x1", "\xEF\xBC\x91", "1 1", "123456789"}) fails.push_back({{chunked + size + "\r\nxx\r\n0\r\n\r\n"}, false, l, "failed"});
  for (const auto &x : fails) {
    const auto q = parse(x.chunks, x.end, x.lim);
    CHECK_MESSAGE(q.state == State::fail, x.chunks[0].substr(0, 90));
    CHECK_MESSAGE(q.error.code == x.code, x.chunks[0].substr(0, 90) << ": " << q.error.message);
  }
  const auto to = [&](const char *loc, int status = 302) { return http::location({status, {{"location", loc}}}, u).value_or("-"); };
  CHECK(to("/x") == "http://192.168.1.20:8080/x");
  CHECK(to("c") == "http://192.168.1.20:8080/a/c");
  CHECK(to("//evil.example/") == "http://evil.example/");
  CHECK(to("https://x.example/") == "https://x.example/");
  CHECK(to("/x", 200) == "-");
}

// ---- the broker against a fake server ------------------------------------------------------------------------------------------

namespace {

/** Just enough HTTP and WebSocket. A thread for each connection. */
class Server {
 public:
  explicit Server(bool everywhere = false) {
    sys::init();
    if (everywhere) {
      listen(AF_INET, 0, true);
      listen(AF_INET6, port, true);
    } else {
      listen(AF_INET, 0, false);
    }
  }
  ~Server() { stop(); }
  void stop() {
    if (stopped_.exchange(true)) return;
    for (auto &t : listeners_) t.join();
    for (const int fd : fds_) sys::closeSocket(fd);
    for (auto &t : threads_) t.join();
  }
  int port = 0;
  std::atomic<int> accepted{0}, ended{0};
  std::vector<int> closeFrames() {
    const std::lock_guard<std::mutex> l(m_);
    return closes_;
  }

 private:
  void listen(int family, int want, bool any) {
    const int fd = sys::socket(family, SOCK_STREAM);
    if (fd < 0) return;
    sockaddr_storage a{};
    socklen_t n = sizeof(sockaddr_in);
    if (family == AF_INET) {
      auto *x = reinterpret_cast<sockaddr_in *>(&a);
      x->sin_family = AF_INET;
      x->sin_port = htons(static_cast<std::uint16_t>(want));
      x->sin_addr.s_addr = htonl(any ? INADDR_ANY : INADDR_LOOPBACK);
    } else {
      auto *x = reinterpret_cast<sockaddr_in6 *>(&a);
      x->sin6_family = AF_INET6;
      x->sin6_port = htons(static_cast<std::uint16_t>(want));
      x->sin6_addr = in6addr_any;
      n = sizeof *x;
      const int one = 1;
      setsockopt(sys::raw(fd), IPPROTO_IPV6, IPV6_V6ONLY, reinterpret_cast<const char *>(&one), sizeof one);
    }
    if (::bind(sys::raw(fd), reinterpret_cast<sockaddr *>(&a), n) != 0 || ::listen(sys::raw(fd), 64) != 0) {
      sys::closeSocket(fd);
      return;
    }
    getsockname(sys::raw(fd), reinterpret_cast<sockaddr *>(&a), &n);
    if (family == AF_INET) port = ntohs(reinterpret_cast<sockaddr_in *>(&a)->sin_port);
    sys::setUp(fd);
    fds_.push_back(fd);
    listeners_.emplace_back([this, fd] {
      while (!stopped_) {
        std::vector<sys::Poll> p = {sys::pollFor(fd, POLLIN)};
        if (sys::poll(p, 50) <= 0) continue;
        const int c = sys::accept(fd, nullptr, nullptr);
        if (c < 0) continue;
        sys::setUp(c);
        ++accepted;
        const std::lock_guard<std::mutex> l(m_);
        threads_.emplace_back([this, c] {
          serve(c);
          sys::closeSocket(c);
          ++ended;
        });
      }
    });
  }

  /** False: the connection is over. */
  bool more(int c, std::string *buf) {
    while (!stopped_) {
      std::vector<sys::Poll> p = {sys::pollFor(c, POLLIN)};
      if (sys::poll(p, 50) <= 0) continue;
      char b[65536];
      const auto n = sys::recv(c, b, sizeof b);
      if (n < 0 && sys::later()) continue;
      if (n <= 0) return false;
      buf->append(b, static_cast<size_t>(n));
      return true;
    }
    return false;
  }
  bool say(int c, const std::string &s) {
    for (size_t at = 0; at < s.size() && !stopped_;) {
      const auto n = sys::send(c, s.data() + at, s.size() - at);
      if (n < 0 && !sys::later()) return false;
      if (n > 0) {
        at += static_cast<size_t>(n);
        continue;
      }
      std::vector<sys::Poll> p = {sys::pollFor(c, POLLOUT)};
      sys::poll(p, 50);
    }
    return !stopped_;
  }

  void serve(int c) {
    std::string buf;
    size_t end;
    while ((end = buf.find("\r\n\r\n")) == std::string::npos) if (!more(c, &buf)) return;
    const std::string head = buf.substr(0, end + 2);
    buf.erase(0, end + 4);
    const size_t a = head.find(' ') + 1;
    const std::string path = head.substr(a, head.find(' ', a) - a);
    const std::string mark = "Sec-WebSocket-Key: ";
    if (const size_t k = head.find(mark); k != std::string::npos) {
      const size_t from = k + mark.size();
      if (path == "/refuse") {
        say(c, "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      say(c, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + ws::accept(head.substr(from, head.find("\r\n", from) - from)) + "\r\n\r\n");
      return websocket(c, buf);
    }
    http(c, path);
  }

  void http(int c, const std::string &path) {
    const std::string me = ":" + std::to_string(port), ok = "HTTP/1.1 200 OK\r\n", found = "HTTP/1.1 302 Found\r\nContent-Length: 0\r\nLocation: ";
    const auto repeat = [](const std::string &s, int n) {
      std::string out;
      for (int i = 0; i < n; ++i) out += s;
      return out;
    };
    const std::map<std::string, std::string> pages = {
        {"/ok", ok + "Content-Length: 2\r\nX-T: 1\r\n\r\nok"}, {"/same", found + "/ok\r\n\r\n"}, {"/other-host", found + "http://public.test" + me + "/ok\r\n\r\n"},
        {"/allowed-other", found + "http://lan2.test" + me + "/ok\r\n\r\n"}, {"/public-ip", found + "http://93.184.216.34" + me + "/ok\r\n\r\n"},
        {"/other-port", found + "http://lan.test:1/ok\r\n\r\n"}, {"/net-path", found + "//public.test" + me + "/ok\r\n\r\n"},
        {"/loop", found + "http://lan.test" + me + "/loop\r\n\r\n"}, {"/userinfo", found + "http://lan.test" + me + "@public.test/\r\n\r\n"},
        {"/big", ok + "\r\n" + std::string(70000, 'x')}, {"/chunked", ok + "Transfer-Encoding: chunked\r\n\r\n2\r\nab\r\n0\r\n\r\n"},
        {"/chunkneg", ok + "Transfer-Encoding: chunked\r\n\r\n-1\r\nxx\r\n0\r\n\r\n"}, {"/trailers", ok + "Transfer-Encoding: chunked\r\n\r\n0\r\n" + repeat("a: b\r\n", 5000) + "\r\n"},
        {"/interim", repeat("HTTP/1.1 100 Continue\r\n\r\n", 50) + ok + "Content-Length: 2\r\n\r\nok"}, {"/slashes", ok + "Content-Length: 40960\r\n\r\n" + std::string(40960, '/')}};
    std::string rest;
    if (path == "/slow") {
      while (more(c, &rest)) {}
      return;
    }
    const auto it = pages.find(path);
    say(c, it == pages.end() ? "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n" : it->second);
    part(c);
  }
  void part(int c) {  // what was said arrives before the end
#if defined(_WIN32)
    ::shutdown(sys::raw(c), SD_SEND);
#else
    ::shutdown(c, SHUT_WR);
#endif
    std::string rest;
    while (more(c, &rest)) {}
  }

  /** The client's text drives it. */
  void websocket(int c, std::string buf) {
    bool quiet = false;
    const auto b = [&](size_t i) { return static_cast<size_t>(static_cast<unsigned char>(buf[i])); };
    for (;;) {
      size_t len = 0, at = 2;
      const auto whole = [&] {
        if (buf.size() < 6) return false;
        len = b(1) & 0x7F;
        if (len == 126) len = b(2) << 8 | b(3), at = 4;
        return buf.size() >= at + 4 + len;
      };
      if (!whole()) {
        if (!more(c, &buf)) return;
        continue;
      }
      std::string p = buf.substr(at + 4, len);
      for (size_t i = 0; i < p.size(); ++i) p[i] = static_cast<char>(p[i] ^ buf[at + (i & 3)]);
      const int op = static_cast<int>(b(0) & 0x0F);
      buf.erase(0, at + 4 + len);
      if (op == 8) {
        const std::lock_guard<std::mutex> l(m_);
        closes_.push_back(p.size() < 2 ? 0 : static_cast<unsigned char>(p[0]) << 8 | static_cast<unsigned char>(p[1]));
        return;
      }
      if (op != 1) continue;
      std::string d;
      if (p == "flood") for (int i = 0; i < 300; ++i) d += wsServer(1, "m" + std::to_string(i));
      else if (p == "big") d = wsServer(1, std::string(70000, '\0'));
      else if (p == "quotes") d = wsServer(1, std::string(20000, '\1'));  // fits, but not as JSON
      else if (p == "binary") d = wsServer(2, "ab");
      else if (p == "masked") d = wsServer(1, "a", true, true);
      else if (p == "bye") d = wsServer(8, "\x03\xE8");
      else if (p == "ping") d = wsServer(9, "p");
      else if (p == "slashes") d = wsServer(1, std::string(40 * 1024, '/'));
      else if (p == "fragments") {
        d = std::string("\x01\0", 2);
        for (int i = 0; i < 100000; ++i) d += std::string(2, '\0');
      } else if (p == "pingflood" || p == "pongflood") {  // as fast as it goes, and it never reads again
        while (d.size() < 60 * 1024) d += wsServer(p == "pingflood" ? 9 : 10, std::string(125, '\0'));
        while (say(c, d)) {}
        return;
      } else if (p == "quiet") quiet = true;
      else if (!quiet) d = wsServer(1, "echo:" + p);
      if (!d.empty() && !say(c, d)) return;
    }
  }

  std::atomic<bool> stopped_{false};
  std::mutex m_;
  std::vector<int> closes_, fds_;
  std::vector<std::thread> listeners_;
  std::deque<std::thread> threads_;
};

/** The UI thread: this one, while something is waited for. */
struct Ui {
  std::mutex m;
  std::condition_variable cv;
  std::deque<std::function<void()>> todo;
  std::vector<std::pair<Clock::time_point, std::function<void()>>> timers;
  std::shared_ptr<Hub> hub = std::make_shared<Hub>(Hub::Setup{
      [this](std::function<void()> f) {
        const std::lock_guard<std::mutex> l(m);
        todo.push_back(std::move(f));
        cv.notify_one();
      },
      [this](int ms, std::function<void()> f) { timers.emplace_back(Clock::now() + std::chrono::milliseconds(ms), std::move(f)); }});

  bool until(const std::function<bool()> &f, double sec) {
    const auto end = Clock::now() + std::chrono::duration<double>(sec);
    for (;;) {
      std::function<void()> next;
      {
        std::unique_lock<std::mutex> l(m);
        if (todo.empty()) cv.wait_for(l, std::chrono::milliseconds(5));
        if (!todo.empty()) {
          next = std::move(todo.front());
          todo.pop_front();
        }
      }
      if (next) next();
      for (size_t i = 0; i < timers.size(); ++i) {
        if (Clock::now() < timers[i].first) continue;
        const auto t = std::move(timers[i].second);
        timers.erase(timers.begin() + static_cast<std::ptrdiff_t>(i--));
        t();
      }
      if (f()) return true;
      if (Clock::now() > end) return false;
    }
  }
  void wait(double sec) { until([] { return false; }, sec); }
};

struct Rig {
  Ui ui;
  J settings = J::obj({{"host", "lan.test"}});
  std::vector<std::pair<std::string, J>> events;
  std::set<int> rigPorts;
  int changes = 0;
  double clock = 0;

  std::shared_ptr<Broker> broker(const J &entries, NetLimits l = {}, const std::string &plugin = "org.example.t") {
    Broker::Setup s;
    s.plugin = plugin;
    s.entries = entries;
    s.limits = l;
    s.settings = [this] { return settings; };
    s.event = [this](const std::string &n, const J &d) { events.emplace_back(n, d); };
    s.changed = [this] { ++changes; };
    s.rigPortsNow = [this] { return rigPorts; };
    return std::make_shared<Broker>(ui.hub, std::move(s));
  }
  struct Answer {
    std::string code, message;
    J value;
  };
  Answer ask(const std::function<void(Broker::Done)> &f, double sec = 8) {
    const auto r = std::make_shared<std::optional<Answer>>();
    f([r](const Result<J> &v) { *r = v ? Answer{"", "", *v} : Answer{v.error().code, v.error().message, {}}; });
    ui.until([&] { return r->has_value(); }, sec);
    return r->value_or(Answer{"no answer", "", {}});
  }
  Answer open(Broker &b, const std::string &url) { return ask([&](auto d) { b.open(J::obj({{"url", url}}), d); }); }
  Answer send(Broker &b, const std::string &sock, const std::string &text) { return ask([&](auto d) { b.send(J::obj({{"sock", sock}, {"text", text}}), d); }); }
  Answer close(Broker &b, const std::string &sock) { return ask([&](auto d) { b.close(J::obj({{"sock", sock}}), d); }); }
  Answer get(Broker &b, const std::string &url, J more = J::obj()) {
    clock += 2.1;
    more.set("url", url);
    return ask([&](auto d) { b.http(more, clock, d); });
  }
  J closed(const std::string &sock, size_t from = 0, double sec = 5) {
    const auto find = [&]() -> const J * {
      for (size_t i = from; i < events.size(); ++i) if (events[i].first == "net.ws.closed" && events[i].second["sock"].str() == sock) return &events[i].second;
      return nullptr;
    };
    ui.until([&] { return find() != nullptr; }, sec);
    return find() ? *find() : J();
  }
  bool heard(const std::string &text, double sec = 5) {
    return ui.until([&] { return std::any_of(events.begin(), events.end(), [&](const auto &e) { return e.second["text"].str() == text; }); }, sec);
  }
};

J entry(const char *proto, const std::string &host, J port, const char *scope = "lan") {
  return J::obj({{"proto", proto}, {"host", host}, {"port", std::move(port)}, {"scope", scope}});
}
std::optional<Addr> ownLan() {
  for (const auto &a : ownAddresses()) if (a.v4() && a.kind() == Class::privateLan) return a;
  return std::nullopt;
}

}  // namespace

TEST_CASE("net: the broker lets nothing out but to what was checked") {
  Server srv;
  REQUIRE(srv.port);
  Rig r;
  const std::string at = ":" + std::to_string(srv.port);
  using List = std::vector<std::vector<std::string>>;
  std::map<std::string, List> dns = {
      {"lan.test", {{"127.0.0.1"}}}, {"lan2.test", {{"127.0.0.1"}}}, {"public.test", {{"93.184.216.34"}}}, {"rebind1.test", {{"93.184.216.34"}, {"127.0.0.1"}}},
      {"rebind2.test", {{"127.0.0.1"}, {"93.184.216.34"}}}, {"rebind3.test", {{"93.184.216.34"}, {"127.0.0.1"}}}, {"rebind4.test", {{"127.0.0.1"}, {"93.184.216.34"}}},
      {"mixed.test", {{"127.0.0.1", "93.184.216.34"}}}, {"mapped.test", {{"::ffff:127.0.0.1"}}}, {"loop6.test", {{"::1"}}}, {"loop2.test", {{"127.0.0.2"}}}};
  if (const auto own = ownLan()) dns["own.test"] = {{own->text()}};
  std::map<std::string, int> asked;
  r.ui.hub->loopbackAsLan = true;
  r.ui.hub->fakeNames = [&](const std::string &n) -> std::optional<std::vector<Addr>> {
    ++asked[n];
    const auto it = dns.find(n);
    if (it == dns.end()) return std::nullopt;
    std::vector<Addr> out;
    for (const auto &s : it->second[0]) out.push_back(addr(s));
    if (it->second.size() > 1) it->second.erase(it->second.begin());
    return out;
  };
  J entries = J::arr();
  for (const char *proto : {"ws", "http"}) for (const char *h : {"lan.test", "lan2.test", "rebind1.test", "rebind2.test", "rebind3.test", "rebind4.test", "mixed.test", "mapped.test", "loop6.test", "loop2.test", "own.test", "public.test"}) entries.push(entry(proto, h, srv.port));
  entries.push(entry("ws", "$setting:host", srv.port));
  entries.push(entry("ws", "127.0.0.1", srv.port, "internet"));
  NetLimits l;
  l.openTimeout = l.httpTimeout = 3;
  r.rigPorts = {srv.port};  // so ::1, 127.0.0.2 and this PC's own address are refused below; 127.0.0.1 is the stand-in
  const auto b = r.broker(entries, l);
  const auto sock = [&](const std::string &url) { return r.open(*b, url).value["sock"].str(); };
  const auto refused = [&](const std::string &url, const char *code) {
    const auto a = r.open(*b, url);
    CHECK_MESSAGE(a.code == code, url << ": " << a.code << " " << a.message);
  };

  const std::string s1 = sock("ws://lan.test" + at + "/chat");
  REQUIRE(!s1.empty());
  CHECK(b->connectedTo.back() == "127.0.0.1");
  CHECK(asked["lan.test"] == 1);
  CHECK(r.send(*b, s1, "hello").code == "");
  CHECK(r.heard("echo:hello"));
  r.send(*b, s1, "ping");
  r.send(*b, s1, "after-ping");
  CHECK(r.heard("echo:after-ping"));
  CHECK(r.close(*b, s1).code == "");
  CHECK(r.send(*b, s1, "x").code == "scope");
  CHECK(r.send(*b, "s99", "x").code == "scope");
  // the setting's host, and then something else in it
  r.settings = J::obj({{"host", "lan.test" + at}});
  refused("ws://public.test" + at + "/", "scope");
  const std::pair<std::string, const char *> odd[] = {{"127.0.0.1" + at, "scope"}, {"user@lan.test", "invalid"}, {"evil.test/x", "no-permission"}, {"evil2.test#", "no-permission"}, {"localhost", "invalid"}};
  for (const auto &[v, code] : odd) {
    r.settings = J::obj({{"host", v}});
    refused("ws://" + v.substr(0, v.find('/')) + "/", code);
  }
  r.settings = J::obj({{"host", "lan.test"}});
  refused("ws://lan.test:1/", "no-permission");
  refused("ws://evil.test" + at + "/", "no-permission");
  refused("ws://lan.test" + at + "@public.test/", "invalid");
  refused("http://lan.test" + at + "/", "invalid");
  // after DNS; a name is asked again for each connection
  refused("ws://public.test" + at + "/", "scope");
  refused("ws://rebind1.test" + at + "/", "scope");
  CHECK(!sock("ws://rebind1.test" + at + "/").empty());
  CHECK(!sock("ws://rebind2.test" + at + "/").empty());
  refused("ws://rebind2.test" + at + "/", "scope");
  for (const char *h : {"mixed.test", "mapped.test", "loop6.test", "loop2.test", "127.0.0.1"}) refused("ws://" + std::string(h) + at + "/", "scope");
  if (dns.count("own.test")) refused("ws://own.test" + at + "/", "scope");
  refused("ws://lan.test" + at + "/refuse", "failed");

  // each of these closes its socket, and the plugin hears why
  const auto after = [&](const std::string &say, size_t *messages = nullptr) {
    const std::string s = sock("ws://lan.test" + at + "/" + say);
    const size_t from = r.events.size();
    r.send(*b, s, say);
    const J c = r.closed(s, from);
    if (messages) *messages = static_cast<size_t>(std::count_if(r.events.begin() + static_cast<std::ptrdiff_t>(from), r.events.end(), [&](const auto &e) { return e.first == "net.ws.message" && e.second["sock"].str() == s; }));
    return c;
  };
  size_t n = 0;
  CHECK(after("flood", &n)["reason"].str() == "rate-limited");
  CHECK(n <= 50);
  CHECK(b->stats["wsFailed"] == 1);
  CHECK(after("big")["code"].num() == 1009);
  const J q = after("quotes");
  CHECK(q["reason"].str() == "too-large");
  CHECK(q["code"].num() == 1009);
  CHECK(after("binary")["code"].num() == 1003);
  CHECK(after("masked")["code"].num() == 1002);
  CHECK(after("fragments")["code"].num() == 1009);
  CHECK(after("bye")["code"].num() == 1000);
  CHECK(after("pingflood")["reason"].str() == "rate-limited");
  CHECK(after("pongflood")["code"].num() == 1008);
  // four at most
  for (int i = 0; i < 6; ++i) r.open(*b, "ws://lan.test" + at + "/");
  refused("ws://lan.test" + at + "/", "rate-limited");
  CHECK(b->openSockets() == 4);
  CHECK(b->status()["open"].num() == 4);
  b->closeAll();
  CHECK(r.open(*b, "ws://lan.test" + at + "/").code == "stopped");

  // http
  const auto h = r.broker(entries, l, "org.example.h");
  const auto get = [&](const std::string &path, const std::string &host = "lan.test", J more = J::obj()) { return r.get(*h, "http://" + host + at + path, std::move(more)); };
  const auto ok = get("/ok");
  CHECK_MESSAGE(ok.value["status"].num() == 200, ok.message);
  CHECK(ok.value["body"].str() == "ok");
  CHECK(ok.value["headers"]["x-t"].str() == "1");
  CHECK(get("/same").value["status"].num() == 200);
  CHECK(get("/chunked").value["body"].str() == "ab");
  CHECK(get("/slashes").value["body"].str().size() == 40960);
  CHECK(get("/ok", "lan2.test").code == "");
  const std::pair<const char *, const char *> pages[] = {{"/other-host", "scope"}, {"/public-ip", "scope"}, {"/allowed-other", "scope"}, {"/other-port", "scope"}, {"/net-path", "scope"},
                                                         {"/userinfo", "invalid"}, {"/loop", "failed"}, {"/big", "too-large"}, {"/chunkneg", "failed"}, {"/trailers", "failed"},
                                                         {"/interim", "failed"}, {"/slow", "timeout"}};
  for (const auto &[path, code] : pages) {
    const auto a = get(path);
    CHECK_MESSAGE(a.code == code, path << ": " << a.code << " " << a.message);
  }
  CHECK(get("/ok", "public.test").code == "scope");
  CHECK(get("/ok", "rebind3.test").code == "scope");
  CHECK(get("/ok", "rebind3.test").code == "");
  CHECK(get("/ok", "rebind4.test").code == "");
  CHECK(get("/ok", "rebind4.test").code == "scope");
  CHECK(get("/ok", "lan.test", json(R"({"headers":{"X":"a\r\nHost: evil"}})")).code == "invalid");
  CHECK(get("/ok", "lan.test", json(R"({"headers":{"Host":"evil"}})")).code == "invalid");
  CHECK(get("/ok", "lan.test", json(R"({"method":"PATCH"})")).code == "invalid");
  int limited = 0;
  for (int i = 0; i < 40; ++i) {
    r.clock -= 2.09;
    limited += get("/ok").code == "rate-limited";
  }
  CHECK(limited >= 10);
  CHECK(b->connections + h->connections == srv.accepted);
  h->closeAll();
  CHECK(get("/ok").code == "stopped");
}

TEST_CASE("net: closing, stopping, and names that never answer") {
  Server srv;
  Rig r;
  const std::string at = ":" + std::to_string(srv.port);
  r.ui.hub->loopbackAsLan = true;
  r.ui.hub->fakeNames = [](const std::string &) { return std::vector<Addr>{addr("127.0.0.1")}; };
  const J entries = J::arr({entry("ws", "lan.local", srv.port), entry("http", "lan.local", srv.port)});
  const auto sock = [&](Broker &b) { return r.open(b, "ws://lan.local" + at + "/").value["sock"].str(); };

  // unmetered pings and a server that never reads: one pong at a time waits, never a heap of them
  NetLimits wild;
  wild.wsControl = {1e9, 1e9};
  const auto a = r.broker(entries, wild);
  std::string s = sock(*a);
  r.send(*a, s, "pingflood");
  size_t most = 0;
  r.ui.until([&] {
    most = std::max(most, a->queued(s));
    return false;
  }, 2);
  CHECK(most <= 200);
  CHECK(a->openSockets() == 1);
  a->closeAll();
  // ... and its bytes count with the plugin's
  wild.sendQueueMax = 1000;
  const auto q = r.broker(entries, wild);
  s = sock(*q);
  r.send(*q, s, "pingflood");
  Clock::time_point since = Clock::now();
  CHECK(r.ui.until([&] {
    if (q->queued(s) < 131) since = Clock::now();
    return Clock::now() - since > std::chrono::milliseconds(500);
  }, 10));
  CHECK(r.send(*q, s, std::string(1000 - 8 - q->queued(s) + 1, 'x')).code == "busy");
  q->closeAll();

  // the last words arrive, the plugin's own and Rig's, also behind a backlog
  const auto c = r.broker(entries);
  s = sock(*c);
  r.send(*c, s, "slashes");
  CHECK(r.heard(std::string(40 * 1024, '/')));
  r.send(*c, s, "quiet");
  for (int i = 0; i < 4; ++i) r.send(*c, s, std::string(60 * 1024, 'x'));
  r.close(*c, s);
  CHECK(r.ui.until([&] { return srv.closeFrames() == std::vector{1000}; }, 4));
  s = sock(*c);
  r.send(*c, s, "quiet");
  r.send(*c, s, "flood");
  for (int i = 0; i < 4; ++i) r.send(*c, s, std::string(60 * 1024, 'x'));
  CHECK(r.closed(s)["code"].num() == 1008);
  CHECK(r.ui.until([&] { return srv.closeFrames() == std::vector{1000, 1008}; }, 4));
  // Settings hears of each change; only the last 16 addresses are kept
  r.changes = 0;
  s = sock(*c);
  CHECK(r.changes >= 2);
  int was = r.changes;
  r.close(*c, s);
  CHECK(r.changes > was);
  was = r.changes;
  r.open(*c, "ws://lan.local:1/");
  CHECK(r.changes > was);
  for (int i = 0; i < 20; ++i) r.get(*c, "http://lan.local" + at + "/ok");
  CHECK(c->connectedTo.size() == 16);
  CHECK(c->connections >= 21);
  c->closeAll();

  // stopped: what is under way is answered, its connection closed; a name that answers later opens nothing
  const auto d = r.broker(entries);
  std::string got;
  const int ended = srv.ended;
  d->http(J::obj({{"url", "http://lan.local" + at + "/slow"}}), 0, [&](const Result<J> &v) { got = v ? "ok" : v.error().code; });
  CHECK(r.ui.until([&] { return d->connections == 1; }, 3));
  d->closeAll();
  CHECK(got == "stopped");
  CHECK(r.ui.until([&] { return srv.ended > ended; }, 3));
  std::vector<std::function<void(std::vector<Addr>)>> waiting;
  r.ui.hub->fakeNames = nullptr;
  r.ui.hub->slowNames = [&](const std::string &, std::function<void(std::vector<Addr>)> back) { waiting.push_back(std::move(back)); };
  const auto answer = [&](std::vector<Addr> a2) {
    for (const auto &f : std::exchange(waiting, {})) f(a2);
    r.ui.until([&] { return r.ui.hub->resolving == 0; }, 2);
  };
  const auto e = r.broker(entries);
  const int before = srv.accepted;
  e->http(J::obj({{"url", "http://lan.local" + at + "/ok"}}), 0, [&](const Result<J> &v) { got = v ? "ok" : v.error().code; });
  e->closeAll();
  CHECK(got == "stopped");
  answer({addr("127.0.0.1")});
  r.ui.wait(0.3);
  CHECK(srv.accepted == before);

  // two lookups for one plugin, eight in all, held until the system really answers, over the plugin's restarts too
  NetLimits quick;
  quick.resolveTimeout = 0.2;
  std::vector<std::shared_ptr<Broker>> five;
  std::vector<std::string> codes;
  for (int i = 0; i < 5; ++i) five.push_back(r.broker(entries, quick, "org.example.p" + std::to_string(i)));
  const auto ask = [&](Broker &b) { b.http(J::obj({{"url", "http://lan.local" + at + "/ok"}}), r.clock += 2.1, [&](const Result<J> &v) { codes.push_back(v ? "ok" : v.error().code); }); };
  for (const auto &x : five) ask(*x), ask(*x);
  CHECK(waiting.size() == 8);
  CHECK(codes == std::vector<std::string>{"busy", "busy"});
  ask(*five[0]);
  CHECK(codes.back() == "busy");
  CHECK(r.ui.until([&] { return codes.size() == 11; }, 3));  // the eight timed out, and still hold their places
  five[0]->closeAll();
  const auto again = r.broker(entries, quick, "org.example.p0");
  ask(*again);
  CHECK(codes.back() == "busy");
  answer({});
  CHECK(r.ui.hub->resolving == 0);
  CHECK(r.ui.hub->resolvingBy.empty());
  ask(*again);
  CHECK(waiting.size() == 1);
  answer({});
}

TEST_CASE("net: this PC, only on a declared port that isn't Rig's own") {
  Server srv(true);
  Rig r;
  const std::string at = ":" + std::to_string(srv.port);
  const auto own = ownLan();
  r.ui.hub->fakeNames = [](const std::string &n) -> std::optional<std::vector<Addr>> { return n == "self.test" ? std::optional(std::vector{addr("127.0.0.1")}) : std::nullopt; };
  J entries = J::arr();
  for (const char *p : {"ws", "http"}) {
    for (const char *h : {"127.0.0.1", "::1", "$setting:host", "self.test"}) entries.push(entry(p, h, srv.port));
    for (const int port : {8438, 8450}) entries.push(entry(p, "127.0.0.1", port));
  }
  entries.push(entry("ws", "127.0.0.2", srv.port, "internet"));
  entries.push(entry("ws", "127.0.0.1", "$setting:port"));
  r.settings = J::obj({{"host", own ? own->text() : "192.168.1.250"}, {"port", srv.port + 1}});
  NetLimits l;
  l.openTimeout = l.httpTimeout = 4;
  l.sockets = 64;
  const auto b = r.broker(entries, l);
  std::vector<std::string> here = {"127.0.0.1", "[::1]", "self.test"};
  if (own) here.push_back(own->text());
  for (const auto &h : here) {
    const auto a = r.open(*b, "ws://" + h + at + "/");
    CHECK_MESSAGE(a.code == "", h << ": " << a.message);
    const auto g = r.get(*b, "http://" + h + at + "/ok");
    CHECK_MESSAGE(g.value["status"].num() == 200, h << ": " << g.message);
  }
  const auto code = [&](const std::string &url) { return url[0] == 'w' ? r.open(*b, url).code : r.get(*b, url).code; };
  const std::string next = ":" + std::to_string(srv.port + 1);
  CHECK(code("ws://127.0.0.1" + next + "/") == "no-permission");  // a port from a setting is no port
  CHECK(code("http://[::1]" + next + "/ok") == "no-permission");
  for (const char *u : {"ws://127.0.0.1:8450/", "http://127.0.0.1:8450/", "ws://127.0.0.1:8438/"}) CHECK_MESSAGE(code(u) == "scope", u);
  CHECK(code("ws://127.0.0.2" + at + "/") == "scope");
  r.rigPorts = {srv.port};
  CHECK(code("ws://127.0.0.1" + at + "/") == "scope");
  CHECK(code("http://[::1]" + at + "/ok") == "scope");
  r.rigPorts.clear();

  // the second look, once connected: a connection that ends on this PC though nobody allowed that
  std::string why;
  bool up = false;
  if (own) {
    std::atomic<int> n{0};
    r.ui.hub->loop.run([&] {
      Conn::Handlers h;
      h.ready = [&] { up = true, ++n; };
      h.closed = [&](bool, const std::string &w) { why = w, ++n; };
      r.ui.hub->loop.connect(*own, srv.port, false, "", h);
    });
    CHECK(r.ui.until([&] { return n > 0; }, 5));
    CHECK(!up);
    CHECK(why == "scope: the host is this PC (never a target)");
  }
  // nothing answers there any more, in words a plugin can show
  srv.stop();
  const std::string gone = "connection refused: nothing answers on that port";
  CHECK(r.get(*b, "http://127.0.0.1" + at + "/ok").message == gone);
  CHECK(r.open(*b, "ws://127.0.0.1" + at + "/").message == gone);
  b->closeAll();
}
