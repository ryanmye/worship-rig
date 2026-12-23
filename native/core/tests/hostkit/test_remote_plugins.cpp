// PHONECARD (Rig 2.7, D92): a playing plugin's controls on the phones: what is sent and when, who may press, the limits.
#include <string>

#include "doctest.h"
#include "js_json.h"
#include "remote_service.h"
#include "remote_v2.h"

using namespace rig::hostkit;
using namespace rig::hostkit::remote;

namespace {

struct Rig {
  std::int64_t t = 1000000;
  std::uint32_t counter = 0;
  Service svc;
  Rig() : svc(Limits{}, [this] { return t; }, [this](std::uint8_t *p, std::size_t n) {
    for (std::size_t i = 0; i < n; ++i) p[i] = static_cast<std::uint8_t>((2654435761u * ++counter) >> 13);
  }) {
    svc.openPairing();
  }
  std::string pair() { return svc.pair("192.168.1.20", svc.code()).token; }
  std::string opened() { return svc.pluginsOpened().value_or("-"); }
};
std::string state(bool locked = false) {
  return R"({"v":1,"current":{"id":"a","name":"A","key":"A"},"modes":[],"master":1,"masterDb":0,"droneOn":false,)"
         R"("droneKey":"A","audio":"running","latencyMs":5,"midi":{"connected":false,"name":null},"lowResource":false,)"
         R"("recording":false,"windowVisible":true,"memoryMB":null,"locked":)"
         + std::string(locked ? "true}" : "false}");
}
int gId = 0;
std::string body(const std::string &rest) {
  return "{\"cmd\":\"plugin\",\"id\":\"i" + std::to_string(++gId) + "\"," + rest + "}";
}
const std::string kPress = R"("do":"input","plugin":"org.x.amb","item":"toggle","seen":true)";
const std::string kSlide = R"("do":"input","plugin":"org.x.amb","item":"pad","value":0.5)";
const std::string kNone = R"({"ack":0,"list":[],"can":[{"id":"org.x.amb","title":"Ambient","name":"Ambient"}]})";
const std::string kPlays = R"({"ack":3,"list":[{"id":"org.x.amb","play":"playing"}],"can":[]})";
bool has(const std::string &s, const std::string &x) { return s.find(x) != std::string::npos; }
v2::Message msg(const std::string &rest) { return v2::parseMessage("{\"t\":\"plugin\",\"id\":\"a\"," + rest + "}"); }

}  // namespace

TEST_SUITE("hostkit-remote-plugins") {
  TEST_CASE("nothing is sent while no plugin plays: the view is 2.6's, and what could play is only answered") {
    Rig r;
    const std::string tok = r.pair();
    REQUIRE(r.svc.setState(state()));
    const std::string before = r.svc.viewJson();
    CHECK(r.svc.setPlugins(kNone));
    CHECK(r.svc.viewJson() == before);  // to the byte, seq too
    const CommandResult l = r.svc.command(tok, body("\"do\":\"list\""));
    CHECK(l.ok);
    CHECK(has(l.replyJson, R"("ret":{"plugins":[{"id":"org.x.amb","title":"Ambient","name":"Ambient"}]})"));
    CHECK_FALSE(l.plugin);
    // one plays: the view has it; the same again moves nothing; the end takes it out
    CHECK(r.svc.setPlugins(kPlays));
    const std::string on = r.svc.viewJson();
    CHECK(has(on, R"(,"plugins":{"ack":3,"list":[{"id":"org.x.amb","play":"playing"}]}})"));
    CHECK(r.svc.setPlugins(kPlays));
    CHECK(r.svc.viewJson() == on);
    CHECK(r.svc.setPlugins(kNone));
    CHECK_FALSE(has(r.svc.viewJson(), "plugins"));
    // a reloading page: no cards either, and a press can't go (its Lock is unknown)
    r.svc.setPlugins(kPlays);
    r.svc.clearState();
    CHECK_FALSE(has(r.svc.viewJson(), "plugins"));
    CHECK(r.svc.command(tok, body(kPress)).error == "not-ready");
    // not the app's form, or too big: ignored
    CHECK_FALSE(r.svc.setPlugins("[]"));
    CHECK_FALSE(r.svc.setPlugins(R"({"list":[]})"));
    CHECK_FALSE(r.svc.setPlugins("{\"can\":[],\"list\":[\"" + std::string(PluginCards::kMax, 'x') + "\"]}"));
  }

  TEST_CASE("a press goes on numbered and rewritten; a retried one runs once; a value is never held for a retry") {
    Rig r;
    const std::string tok = r.pair();
    r.svc.setState(state());
    const std::string b = body(kPress + R"(,"via":"mac","user":true)");
    const CommandResult a = r.svc.command(tok, b);
    REQUIRE(a.plugin);
    CHECK(*a.plugin == R"({"do":"input","n":1,"device":"p1","id":"org.x.amb","item":"toggle","seen":true})");
    CHECK(has(a.replyJson, R"("ok":true,"ret":{"n":1}})"));
    CHECK_FALSE(a.bus);
    const CommandResult again = r.svc.command(tok, b);
    CHECK(again.repeated);
    CHECK_FALSE(again.plugin);
    CHECK(again.replyJson == a.replyJson);
    CHECK(has(*r.svc.command(tok, body(kSlide)).plugin, R"("n":2,"device":"p1","id":"org.x.amb","item":"pad","value":0.5)"));
    CHECK(has(*r.svc.command(tok, body(R"("do":"stop","plugin":"org.x.amb")")).plugin, R"({"do":"stop","n":3)"));
    // a slider's many never push a page command's id out of the list
    const CommandResult next = r.svc.command(tok, R"({"cmd":"nextSong","id":"song"})");
    REQUIRE(next.bus);
    for (int i = 0; i < 100; ++i) {
      r.t += 150;
      CHECK(r.svc.command(tok, body(kSlide)).ok);
    }
    CHECK(r.svc.command(tok, R"({"cmd":"nextSong","id":"song"})").repeated);
  }

  TEST_CASE("refused: under Perform Lock and the screen lock, unpaired, malformed") {
    Rig r;
    const std::string tok = r.pair();
    r.svc.setState(state(true));
    for (const std::string &x : {kPress, kSlide, std::string(R"("do":"start","plugin":"org.x.amb")"),
                                 std::string(R"("do":"stop","plugin":"org.x.amb")")}) {
      const CommandResult c = r.svc.command(tok, body(x));
      CHECK(c.error == "locked");
      CHECK_FALSE(c.plugin);
    }
    CHECK(r.svc.command(tok, body(R"("do":"open","plugin":"org.x.amb")")).ok);  // looking is allowed
    r.svc.setState(state(false));
    r.svc.setScreenLocked(true);
    CHECK(r.svc.command(tok, body(kPress)).error == "locked");
    r.svc.setScreenLocked(false);
    CHECK(r.svc.command(tok, body(kPress)).ok);
    CHECK(r.svc.command("nope", body(kPress)).status == 401);
    for (const char *bad : {R"("do":"force","plugin":"org.x.amb")", R"("do":"input","plugin":"org.x.amb")",
                            R"("do":"input","plugin":"a b","item":"x")", R"("do":"input","plugin":"a","item":"X y")",
                            R"("do":"input","plugin":"a","item":"x","value":{"a":1})",
                            R"("do":"input","plugin":"a","item":"x","value":null)", R"("do":"start","plugin":"")",
                            R"("plugin":"a")"}) {
      r.t += 1000;
      const CommandResult c = r.svc.command(tok, body(bad));
      INFO(bad);
      CHECK(c.status == 400);
      CHECK_FALSE(c.plugin);
    }
  }

  TEST_CASE("bus v2: Control and Charts & notes are refused under Lock, Full access works through it; all may look") {
    using v2::Tier;
    for (const std::string &x : {kPress, std::string(R"("do":"start","plugin":"org.x.amb")")}) {
      const v2::Message m = msg(x);
      REQUIRE(m.kind == v2::Kind::Plugin);
      CHECK(v2::gate(Tier::Control, m, true).value_or("") == "locked");
      CHECK(v2::gate(Tier::Charts, m, true).value_or("") == "locked");
      CHECK_FALSE(v2::gate(Tier::Trusted, m, true));
      CHECK_FALSE(v2::gate(Tier::Control, m, false));
    }
    CHECK_FALSE(v2::gate(Tier::Control, msg("\"do\":\"list\""), true));
    CHECK_FALSE(v2::gate(Tier::Control, msg(R"("do":"open","plugin":"")"), true));
    CHECK(v2::gate(Tier::Trusted, msg(R"("do":"nope","plugin":"a")"), false).value_or("") == "invalid");
  }

  TEST_CASE("rates: a phone's input, Start and Stop, and all phones together") {
    Rig r;
    r.svc.setState(state());
    const std::string a = r.pair(), b = r.pair(), c = r.pair();
    auto run = [&](const std::string &tok, const std::string &x) {
      int n = 0;
      while (r.svc.command(tok, body(x)).ok) ++n;
      return n;
    };
    CHECK(run(a, kSlide) == static_cast<int>(PluginCards::kPhoneBurst));
    CHECK(r.svc.command(a, body(kSlide)).status == 429);
    CHECK(run(b, kSlide) == static_cast<int>(PluginCards::kAllBurst - PluginCards::kPhoneBurst));
    CHECK(run(c, R"("do":"start","plugin":"a")") == static_cast<int>(PluginCards::kFewBurst));
    CHECK(r.svc.command(a, R"({"cmd":"nextSong","id":"n"})").ok);  // the page commands have their own
  }

  TEST_CASE("open cards: told once, kept by any word from the phone, gone 30 s after the last one or with the pairing") {
    Rig r;
    r.svc.setState(state());
    const std::string a = r.pair(), b = r.pair();
    CHECK(r.opened() == "-");
    r.svc.command(a, body(R"("do":"open","plugin":"org.x.amb")"));
    r.svc.command(b, body(R"("do":"open","plugin":"org.x.amb")"));
    CHECK(r.opened() == R"({"do":"open","ids":["org.x.amb"]})");
    CHECK(r.opened() == "-");
    r.svc.command(b, body(R"("do":"open","plugin":"")"));
    CHECK(r.opened() == "-");  // a still has it
    for (int i = 0; i < 6; ++i) {
      r.t += 10000;
      r.svc.plugins().heard(a, r.t);  // its ping
      CHECK(r.opened() == "-");
    }
    r.t += PluginCards::kLeaseMs + 1;
    CHECK(r.opened() == R"({"do":"open","ids":[]})");
    r.svc.command(a, body(R"("do":"open","plugin":"org.x.amb")"));
    CHECK(has(r.opened(), "org.x.amb"));
    r.svc.plugins().close(a);  // its last socket went
    CHECK(r.opened() == R"({"do":"open","ids":[]})");
    r.svc.command(a, body(R"("do":"open","plugin":"org.x.amb")"));
    CHECK(has(r.opened(), "org.x.amb"));
    r.svc.removeToken(a);
    CHECK(r.opened() == R"({"do":"open","ids":[]})");
  }
}
