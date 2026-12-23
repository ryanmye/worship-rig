// The phone remote as the Windows app runs it: the page's calls, the real server, and a phone on 127.0.0.1.
#define DOCTEST_CONFIG_IMPLEMENT_WITH_MAIN
#include <doctest.h>

#include <arpa/inet.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include <chrono>
#include <deque>
#include <mutex>
#include <thread>

#include "remote_shell.h"

using namespace rigwin;
using rigplug::J;

namespace {

const std::string kState =
    R"({"v":1,"current":{"id":"a","name":"Way Maker","key":"E"},"modes":[],"master":1,"masterDb":0,"droneOn":false,)"
    R"("droneKey":"E","audio":"running","latencyMs":5,"midi":{"connected":false,"name":null},"lowResource":false,)"
    R"("recording":false,"windowVisible":true,"memoryMB":null})";

struct App {
  std::mutex mu;
  std::deque<std::function<void()>> todo;
  std::vector<std::string> js, log, plugin, states;
  std::vector<RemoteSettings> saved;
  int pluginChanges = 0, opened = 0;
  std::string firewall = "none", network = "private";
  std::unique_ptr<RemoteShell> r;

  explicit App(RemoteSettings s = {}) {
    RemoteHooks h;
    h.post = [this](std::function<void()> f) {
      std::lock_guard<std::mutex> l(mu);
      todo.push_back(std::move(f));
    };
    h.run = [this](const std::string &s2) { js.push_back(s2); };
    h.log = [this](const std::string &s2) { log.push_back(s2); };
    h.save = [this](const RemoteSettings &s2) { saved.push_back(s2); };
    h.plugin = [this](const std::string &s2) { plugin.push_back(s2); };
    h.pluginsChanged = [this] { ++pluginChanges; };
    h.state = [this](const std::string &s2) { states.push_back(s2); };
    h.openMain = [this] { ++opened; };
    h.look = [this](int, std::function<void(std::string, std::string)> done) { done(firewall, network); };
    h.appDir = std::string(RIG_REPO) + "/app";
    h.build = "2.9.0-test";
    r = std::make_unique<RemoteShell>(h, s);
  }
  void drain() {
    for (;;) {
      std::function<void()> f;
      {
        std::lock_guard<std::mutex> l(mu);
        if (todo.empty()) return;
        f = std::move(todo.front());
        todo.pop_front();
      }
      f();
    }
  }
  /** Runs what is posted until `f` holds. */
  template <class F>
  bool until(F f, int ms = 4000) {
    const auto end = std::chrono::steady_clock::now() + std::chrono::milliseconds(ms);
    for (;;) {
      drain();
      if (f()) return true;
      if (std::chrono::steady_clock::now() > end) return false;
      std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
  }
  bool ran(const std::string &what) const {
    for (const auto &s : js)
      if (s.find(what) != std::string::npos) return true;
    return false;
  }
  J call(const char *m, J b = J::obj()) {
    const auto j = J::parse(r->call(m, b));
    REQUIRE(j);
    return *j;
  }
  J on() {
    const J i = call("remoteSetEnabled", J::obj({{"on", true}}));
    REQUIRE_MESSAGE(i["on"].yes(), i.dump());
    return i;
  }
};

/** One HTTP request to the server; status 0 = nobody there. */
struct Answer {
  int status = 0;
  std::string head, body;
};
Answer http(int port, const std::string &method, const std::string &path, const std::string &body = "",
            const std::string &token = "") {
  const int fd = static_cast<int>(socket(AF_INET, SOCK_STREAM, 0));
  sockaddr_in a{};
  a.sin_family = AF_INET;
  a.sin_port = htons(static_cast<std::uint16_t>(port));
  a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  Answer r;
  if (connect(fd, reinterpret_cast<sockaddr *>(&a), sizeof a) != 0) {
    close(fd);
    return r;
  }
  std::string s = method + " " + path + " HTTP/1.1\r\nHost: 127.0.0.1:" + std::to_string(port) + "\r\n";
  if (!token.empty()) s += "X-Rig-Token: " + token + "\r\n";
  if (!body.empty()) s += "Content-Type: application/json\r\nContent-Length: " + std::to_string(body.size()) + "\r\n";
  s += "\r\n" + body;
  send(fd, s.data(), static_cast<int>(s.size()), 0);
  std::string in;
  char buf[4096];
  for (int i = 0; i < 100; ++i) {
    pollfd p{fd, POLLIN, 0};
    if (poll(&p, 1, 50) <= 0) continue;
    const auto n = recv(fd, buf, sizeof buf, 0);
    if (n <= 0) break;
    in.append(buf, static_cast<std::size_t>(n));
  }
  close(fd);
  const std::size_t cut = in.find("\r\n\r\n");
  if (in.size() < 12 || cut == std::string::npos) return r;
  r.status = std::atoi(in.c_str() + 9);
  r.head = in.substr(0, cut);
  r.body = in.substr(cut + 4);
  return r;
}
std::string pair(int port, const J &info) {
  const Answer a = http(port, "POST", "/api/pair", "{\"code\":\"" + info["code"].str() + "\"}");
  REQUIRE_MESSAGE(a.status == 200, a.body);
  return J::parse(a.body).value()["token"].str();
}

}  // namespace

TEST_CASE("off until asked for; on: the page, a pairing, a command, off again") {
  App a;
  a.r->restore();
  CHECK(a.r->port() == 0);
  CHECK(a.call("remoteInfo")["on"].yes() == false);
  CHECK(a.saved.empty());
  const J i = a.on();
  CHECK(a.saved.size() == 1);
  CHECK(a.saved[0].on);
  CHECK(i["port"].num() >= 8450);
  CHECK(i["port"].num() <= 8459);
  CHECK(i["port"].num() == a.r->port());
  CHECK(i["code"].str().size() == 6);
  CHECK(i["fullRemote"].isBool());
  CHECK(i["screenLocked"].isBool());
  CHECK(i["phonesCanApprove"].yes());
  a.drain();
  CHECK(a.ran("__rigShell.remoteInfo("));
  CHECK(a.pluginChanges == 1);

  const int port = a.r->port();
  const Answer page = http(port, "GET", "/");
  CHECK(page.status == 200);
  CHECK(page.body.find("Worship Rig") != std::string::npos);
  CHECK(page.head.find("Content-Security-Policy") != std::string::npos);
  const std::string token = pair(port, i);
  CHECK(a.until([&] { return a.call("remoteInfo")["paired"].num() == 1; }));

  // the page's state is what a phone sees, and a phone's command reaches the page with the relay's mark
  CHECK(http(port, "POST", "/api/cmd", R"({"cmd":"nextSong","id":"1"})", token).body.find("not-ready") != std::string::npos);
  CHECK(a.call("busPublish", J::obj({{"json", kState}}))["ok"].yes());
  CHECK(a.states.size() == 1);
  CHECK(a.call("busPublish", J::obj({{"json", kState}}))["ok"].yes());
  CHECK(a.states.size() == 1);  // no news
  const Answer cmd = http(port, "POST", "/api/cmd", R"({"cmd":"nextSong","id":"2"})", token);
  CHECK_MESSAGE(cmd.status == 200, cmd.body);
  CHECK(a.until([&] { return a.ran("__rigShell.bus("); }));
  CHECK(a.ran("\\\"via\\\":\\\"remote\\\""));

  CHECK(a.call("remoteSetEnabled", J::obj({{"on", false}}))["on"].yes() == false);
  CHECK(a.r->port() == 0);
  CHECK(http(port, "GET", "/").status == 0);
  CHECK(a.saved.back().on == false);
  CHECK(a.pluginChanges == 2);
}

TEST_CASE("the page's state: checked; gone with the page; a phone then waits") {
  App a;
  const J i = a.on();
  const std::string token = pair(a.r->port(), i);
  CHECK(a.call("busPublish", J::obj({{"json", "{}"}}))["error"].isStr());
  CHECK(a.call("busPublish", J::obj({{"json", 5}}))["error"].str() == "expected a JSON string");
  CHECK(a.r->lastState().empty());
  a.call("busPublish", J::obj({{"json", kState}}));
  CHECK(a.r->lastState() == kState);
  CHECK(http(a.r->port(), "POST", "/api/cmd", R"({"cmd":"nextSong","id":"1"})", token).status == 200);
  a.r->pageGone();
  CHECK(a.r->lastState().empty());
  CHECK(a.states.back().empty());
  CHECK(http(a.r->port(), "POST", "/api/cmd", R"({"cmd":"nextSong","id":"2"})", token).body.find("not-ready") != std::string::npos);
}

TEST_CASE("on again at the next start; a setting that is absent or odd is the safe one") {
  App a(RemoteSettings::from(*J::parse(R"({"on":true,"full":true,"phonesCanApprove":false})")));
  a.r->restore();
  CHECK(a.r->port() > 0);
  const J i = a.call("remoteInfo");
  CHECK(i["fullRemote"].yes());
  CHECK(i["v2"].yes());
  CHECK(i["phonesCanApprove"].isBool());
  CHECK_FALSE(i["phonesCanApprove"].yes());
  CHECK(a.saved.empty());  // nothing changed
  const RemoteSettings d = RemoteSettings::from(*J::parse(R"({"on":"yes","full":1,"phonesCanApprove":null})"));
  CHECK_FALSE(d.on);
  CHECK_FALSE(d.full);
  CHECK(d.phonesCanApprove);
  CHECK(RemoteSettings::from(d.json()).phonesCanApprove);
}

TEST_CASE("Full remote: the running server starts again with it, the full page is served, decisions need a request") {
  App a;
  const J before = a.on();
  pair(a.r->port(), before);
  const J i = a.call("remoteSetFull", J::obj({{"on", true}}));
  CHECK(i["on"].yes());
  CHECK(i["v2"].yes());
  CHECK(i["paired"].num() == 0);  // phones pair again
  const int port = a.r->port();
  CHECK(http(port, "GET", "/basic/").status == 200);
  const Answer full = http(port, "GET", "/full/");
  CHECK(full.status == 200);
  CHECK(full.body.find("/v/2.9.0-test/") != std::string::npos);
  CHECK(http(port, "GET", "/v/2.9.0-test/remote/full/main.js").status == 200);
  CHECK(http(port, "GET", "/v/2.9.0-test/js/engine/audio.js").status == 404);
  CHECK(http(port, "GET", "/v/2.9.0-test/js/native-shell/40-bus.js").status == 404);
  CHECK(http(port, "GET", "/v/2.9.0-test/../native/VERSION").status != 200);
  CHECK(a.call("remotePublish", J::obj({{"json", "nonsense"}}))["ok"].yes() == false);
  CHECK(a.call("remoteReply", J::obj({{"json", "{}"}}))["error"].str() == "expected device and json");
  CHECK(a.call("remoteAllow", J::obj({{"device", "d1"}}))["error"].str() == "expected a check number");
  const J no = a.call("remoteAllow", J::obj({{"device", "d1"}, {"check", 42}}));
  CHECK(no["ok"].isBool());
  CHECK_FALSE(no["ok"].yes());
  CHECK(a.call("remoteAllowScope", J::obj({{"device", "d1"}, {"check", 42}, {"scope", "all"}}))["error"].str() == "expected a scope");
  CHECK(a.call("remoteRemove", J::obj())["error"].str() == "the remote is off");
  CHECK(a.call("remoteElse")["error"].str() == "not available here");
}

TEST_CASE("Windows locked: a phone may only PANIC while Full remote is on; the page hears it") {
  App a(RemoteSettings{true, true, true});
  a.r->restore();
  const J i = a.call("remoteInfo");
  const std::string token = pair(a.r->port(), i);
  a.call("busPublish", J::obj({{"json", kState}}));
  a.r->screenLocked(true);
  a.r->screenLocked(true);
  CHECK(a.ran("__rigShell.remoteScreenLocked(true)"));
  CHECK(a.call("remoteInfo")["screenLocked"].yes());
  CHECK(http(a.r->port(), "POST", "/api/cmd", R"({"cmd":"nextSong","id":"1"})", token).body.find("locked") != std::string::npos);
  CHECK(http(a.r->port(), "POST", "/api/cmd", R"({"cmd":"panic","id":"2"})", token).status == 200);
  a.r->screenLocked(false);
  CHECK(http(a.r->port(), "POST", "/api/cmd", R"({"cmd":"nextSong","id":"3"})", token).status == 200);
}

TEST_CASE("what Windows' firewall and network say reaches Settings while it is on") {
  App a;
  a.firewall = "blocked";
  a.network = "public";
  CHECK_FALSE(a.on().has("firewall"));  // not known yet
  a.drain();
  const J i = a.call("remoteInfo");
  CHECK(i["firewall"].str() == "blocked");
  CHECK(i["network"].str() == "public");
  CHECK(a.ran("\\\"firewall\\\":\\\"blocked\\\""));
  a.call("remoteSetEnabled", J::obj({{"on", false}}));
  CHECK_FALSE(a.call("remoteInfo").has("firewall"));
}

TEST_CASE("the tray's commands: checked, never with a phone's mark; openMain stays here") {
  App a;
  CHECK(a.r->localCommand(R"({"v":1,"type":"nextSong"})").empty());
  CHECK(a.ran("nextSong"));
  CHECK_FALSE(a.r->localCommand(R"({"v":1,"type":"nextSong","via":"remote"})").empty());
  CHECK_FALSE(a.r->localCommand(R"({"v":1,"type":"format"})").empty());
  CHECK_FALSE(a.r->localCommand("nonsense").empty());
  CHECK(a.r->localCommand(R"({"v":1,"type":"openMain"})").empty());
  CHECK(a.opened == 1);
}

TEST_CASE("the plugins' cards only while it is on; gone while calls are on their way: no crash") {
  auto a = std::make_unique<App>();
  CHECK_FALSE(a->r->publishPlugins(R"({"ack":0,"list":[],"can":[]})"));
  const J i = a->on();
  CHECK(a->r->publishPlugins(R"({"ack":0,"list":[],"can":[]})"));
  CHECK_FALSE(a->r->publishPlugins("nonsense"));
  pair(a->r->port(), i);  // the server says its news
  a->r.reset();
  a->drain();
}

TEST_CASE("the full page's files are named after the build") {
  CHECK(remoteBuildId("2.9.0-alpha.2", "worship-rig-core 2.9.0 (abcdef1234)") == "2.9.0-alpha.2-abcdef1");
  CHECK(remoteBuildId("2.9.0", "worship-rig-core 2.9.0 (nogit)") == "2.9.0");
  CHECK(remoteBuildId("a name with spaces", "x") == "dev");
  CHECK(coreSha("nothing").empty());
}
