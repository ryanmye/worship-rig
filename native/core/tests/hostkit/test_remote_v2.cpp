// Bus v2's pure pieces (D49; REMOTE-FULL §4.7, §4.9, §4.10): message parsing and the tier / Lock gate, names, the
// device registry and trust machine (fake clock and RNG), rate buckets, the feed (snapshot cache + patch ring).
#include <algorithm>
#include <cstdint>
#include <string>
#include <vector>

#include "doctest.h"
#include "remote_v2.h"

using namespace rig::hostkit::remote::v2;

namespace {

struct Clock {
  std::int64_t t = 1000000;
  std::uint8_t r = 0;
  Registry::NowMs now() {
    return [this] { return t; };
  }
  Registry::Random rnd() {
    return [this](std::uint8_t *p, std::size_t n) {
      for (std::size_t i = 0; i < n; ++i) p[i] = r++;
    };
  }
};

}  // namespace

TEST_SUITE("hostkit-remote-v2") {
  TEST_CASE("parseMessage: kinds, ids, fields; malformed is Bad") {
    Message m = parseMessage(R"({"t":"hello","v":2,"have":812,"name":"Ryan's iPhone"})");
    CHECK(m.kind == Kind::Hello);
    REQUIRE(m.have.has_value());
    CHECK(*m.have == 812);
    CHECK(m.name == "Ryan's iPhone");
    CHECK(parseMessage(R"({"t":"hello"})").kind == Kind::Hello);
    CHECK(!parseMessage(R"({"t":"hello","have":null})").have.has_value());
    CHECK(parseMessage(R"({"t":"hello","have":-1})").kind == Kind::Bad);
    CHECK(parseMessage(R"({"t":"hello","have":1.5})").kind == Kind::Bad);
    m = parseMessage(R"({"t":"cmd","id":"c44","cmd":"panic"})");
    CHECK(m.kind == Kind::Cmd);
    CHECK(m.id == "c44");
    CHECK(m.cmd == "panic");
    CHECK(parseMessage(R"({"t":"cmd","id":"bad id","cmd":"panic"})").id.empty());
    CHECK(parseMessage(R"({"t":"cmd","cmd":3})").kind == Kind::Bad);
    CHECK(parseMessage(R"({"t":"get","id":"g","what":"snapshot"})").what == "snapshot");
    m = parseMessage(R"({"t":"trust","want":true})");
    CHECK(m.kind == Kind::Trust);
    CHECK(m.want);
    CHECK(parseMessage(R"({"t":"trust","want":1})").kind == Kind::Bad);
    m = parseMessage(R"({"t":"sub","meters":{"slots":[0,3,3],"out":true,"rta":false}})");
    CHECK(m.kind == Kind::Sub);
    CHECK(m.slots == 0b1001u);
    CHECK(m.out);
    CHECK(!m.rta);
    CHECK(parseMessage(R"({"t":"sub","meters":null})").kind == Kind::Sub);
    CHECK(parseMessage(R"({"t":"sub","meters":{"slots":[16]}})").kind == Kind::Bad);
    CHECK(parseMessage(R"({"t":"sub","meters":{"slots":"x"}})").kind == Kind::Bad);
    CHECK(parseMessage(R"({"t":"sub","meters":[]})").kind == Kind::Bad);
    CHECK(parseMessage(R"({"t":"op","id":"c41","op":"set","path":"songs.x.name","value":"y"})").kind == Kind::Op);
    CHECK(parseMessage(R"({"t":"act","id":"c43","fn":"scenes.next","args":[]})").kind == Kind::Act);
    CHECK(parseMessage(R"({"t":"ping"})").kind == Kind::Ping);
    for (const char *bad : {"", "null", "[]", "{}", R"({"t":3})", R"({"t":"allow","device":"d1"})", "{\"t\":\"op\"",
                            R"({"t":"tier","tier":"trusted"})"}) {
      CHECK_MESSAGE(parseMessage(bad).kind == Kind::Bad, bad);
    }
    std::string deep = "{\"t\":\"op\",\"v\":";
    for (int i = 0; i < 70; ++i) deep += "[";
    for (int i = 0; i < 70; ++i) deep += "]";
    CHECK(parseMessage(deep + "}").kind == Kind::Bad);
  }

  TEST_CASE("gate: control may not op / act; under Lock only PANIC; trusted passes both") {
    auto g = [](Tier t, const char *json, bool locked) {
      auto r = gate(t, parseMessage(json), locked);
      return r ? *r : std::string("ok");
    };
    CHECK(g(Tier::Control, R"({"t":"op","op":"set"})", false) == "not-trusted");
    CHECK(g(Tier::Control, R"({"t":"act","fn":"go"})", false) == "not-trusted");
    CHECK(g(Tier::Control, R"({"t":"cmd","cmd":"nextSong"})", false) == "ok");
    CHECK(g(Tier::Control, R"({"t":"cmd","cmd":"nextSong"})", true) == "locked");
    CHECK(g(Tier::Control, R"({"t":"cmd","cmd":"panic"})", true) == "ok");
    CHECK(g(Tier::Control, R"({"t":"get","what":"snapshot"})", true) == "ok");
    CHECK(g(Tier::Control, R"({"t":"trust","want":true})", true) == "ok");
    CHECK(g(Tier::Control, R"({"t":"sub","meters":{"out":true}})", true) == "ok");
    CHECK(g(Tier::Trusted, R"({"t":"op","op":"set"})", true) == "ok");
    CHECK(g(Tier::Trusted, R"({"t":"cmd","cmd":"nextSong"})", true) == "ok");
    CHECK(g(Tier::Trusted, R"({"t":"nope"})", false) == "invalid");
    // busv2-review B1 / Q2: the Song bank is trusted-only, at the first gate too
    CHECK(g(Tier::Control, R"({"t":"get","what":"packs"})", false) == "not-trusted");
    CHECK(g(Tier::Control, R"({"t":"get","what":"bankSong"})", false) == "not-trusted");
    CHECK(g(Tier::Trusted, R"({"t":"get","what":"packs"})", true) == "ok");
    CHECK(g(Tier::Control, R"({"t":"get","what":"library"})", false) == "invalid");
  }

  TEST_CASE("busv2-review N3: the message the page gets is the parse written again") {
    const Message m = parseMessage("{ \"t\" : \"op\", \"id\":\"a\", \"v\":\"\\u0041\", \"v\":2, \"1\":0 }");
    CHECK(m.kind == Kind::Op);
    CHECK(m.json == R"({"1":0,"t":"op","id":"a","v":2})");  // JSON.parse's object: duplicates last-wins, indices first
  }

  TEST_CASE("busv2-review S2 / N7: invisibles, separators and mark stacks are cut; trimmed before the cut") {
    CHECK(cleanName("Ryan\xE2\x80\x8B's iPhone", "") == "Ryan's iPhone");      // U+200B ZWSP
    CHECK(cleanName("a\xE2\x81\xA0" "b\xD8\x9C\xE1\xA0\x8E" "c", "") == "abc");  // U+2060, U+061C, U+180E
    CHECK(cleanName("a\xE2\x80\xA8" "b\xE2\x80\xA9" "c", "") == "abc");             // U+2028, U+2029
    CHECK(cleanName("x\xF3\xA0\x80\x81y\xF3\xA0\x81\x81", "") == "xy");     // tag characters
    CHECK(cleanName("\xC2\xADs\xEF\xB8\x8F", "") == "s");                     // soft hyphen, VS16
    CHECK(cleanName("a\xC2\xA0\xE2\x80\x83 b", "") == "a b");                  // NBSP, EM SPACE: one space
    std::string zalgo = "Z";
    for (int i = 0; i < 40; ++i) zalgo += "\xCC\x81";  // U+0301 ×40
    CHECK(cleanName(zalgo, "") == "Z\xCC\x81\xCC\x81\xCC\x81");  // three kept (nameMarksMax)
    CHECK(cleanName(zalgo, "", 40, 1) == "Z\xCC\x81");
    CHECK(cleanName("\xCC\x81\xCC\x81" "abc", "") == "abc");  // marks with no base
    CHECK(cleanName("Vi\xE1\xBB\x87t", "") == "Vi\xE1\xBB\x87t");  // precomposed letters untouched
    // N7: leading spaces don't use up the length
    CHECK(cleanName(std::string(30, ' ') + std::string(40, 'n'), "") == std::string(40, 'n'));
    CHECK(cleanName(std::string(39, 'n') + " x", "") == std::string(39, 'n'));  // trimmed after the cut too
  }

  TEST_CASE("busv2-review round 2 N2-3: the reviewer's look-alikes fold; Unicode-wide marks are capped") {
    const char *names[] = {
        "Ryan's iPhone\xE2\xA0\x80",  // + U+2800 BRAILLE PATTERN BLANK (dropped)
        "Ryan's iP\xD5\xB0one",        // U+0570 ARMENIAN SMALL HO
        "Rya\xD5\xB8's iPhone",        // U+0578 ARMENIAN SMALL VO
        "Ryan\xD5\x9As iPhone",        // U+055A ARMENIAN APOSTROPHE
        "Ryan's iPh\xD6\x85ne",        // U+0585 ARMENIAN SMALL OH
        "Ryan\xCA\xB9s iPhone",        // U+02B9 MODIFIER LETTER PRIME
        "Ryan's \xE2\x85\xB0Phone",   // U+2170 SMALL ROMAN NUMERAL ONE
        "\xF0\x9D\x90\x91yan's iPhone",  // U+1D411 MATHEMATICAL BOLD CAPITAL R
        "Ryan's i\xE2\x93\x85hone",   // U+24C5 CIRCLED LATIN CAPITAL P
    };
    const std::string want = nameSkeleton(cleanName("Ryan's iPhone", ""));
    for (const char *n : names) CHECK_MESSAGE(nameSkeleton(cleanName(n, "")) == want, n);
    CHECK(cleanName("Ryan's iPhone\xE2\xA0\x80", "") == "Ryan's iPhone");
    std::string tibetan = "R", lao = "\xE0\xBA\x81";  // R, then U+0E81 LAO KO
    for (int i = 0; i < 39; ++i) tibetan += "\xE0\xBE\xB2";  // U+0FB2 TIBETAN SUBJOINED LETTER RA
    for (int i = 0; i < 39; ++i) lao += "\xE0\xBB\x88";     // U+0EC8 LAO TONE MAI EK
    CHECK(cleanName(tibetan, "") == "R\xE0\xBE\xB2\xE0\xBE\xB2\xE0\xBE\xB2");
    CHECK(cleanName(lao, "") == "\xE0\xBA\x81\xE0\xBB\x88\xE0\xBB\x88\xE0\xBB\x88");
  }

  TEST_CASE("busv2-review S2: nameSkeleton folds case, look-alikes and apostrophes; names unique on it") {
    CHECK(nameSkeleton("Ryan's iPhone") == "ryan's iphone");
    CHECK(nameSkeleton("RYAN\xE2\x80\x99S IPHONE") == "ryan's iphone");      // U+2019
    CHECK(nameSkeleton("Ry\xD0\xB0n's iPhone") == "ryan's iphone");           // Cyrillic а
    CHECK(nameSkeleton("\xEF\xBC\xB2yan's iPhone") == "ryan's iphone");      // fullwidth Ｒ
    CHECK(nameSkeleton("Ryan\xCC\x81's iPhone") == "ryan's iphone");          // a combining mark
    CHECK(nameSkeleton("\xC3\x89lise") == "\xC3\xA9lise");                  // É → é
    Clock c;
    Registry r(V2Limits{}, c.now(), c.rnd());
    std::string err;
    r.hello("tokA", "10.0.0.1", "", cleanName("Ryan's iPhone", ""), &err);
    Device *b = r.hello("tokB", "10.0.0.2", "", cleanName("Ryan\xE2\x80\x8B's iPhone", ""), &err);
    Device *e = r.hello("tokC", "10.0.0.3", "", cleanName("Ry\xD0\xB0n\xE2\x80\x99s iPhone", ""), &err);
    REQUIRE(b);
    REQUIRE(e);
    CHECK(b->name == "Ryan's iPhone #2");
    CHECK(e->name == "Ry\xD0\xB0n\xE2\x80\x99s iPhone #3");  // shown as sent, but not as another name
  }

  TEST_CASE("cleanName: control / bidi characters dropped, cut, trimmed, default from the User-Agent") {
    CHECK(cleanName("Ryan's iPhone", "") == "Ryan's iPhone");
    CHECK(cleanName("  a\x01\x1b[31mb\x7f  ", "") == "a[31mb");
    CHECK(cleanName("x\xE2\x80\xAEgnp.exe", "") == "xgnp.exe");  // U+202E RIGHT-TO-LEFT OVERRIDE
    CHECK(cleanName(std::string(100, 'n'), "") == std::string(40, 'n'));
    CHECK(cleanName("\xF0\x9F\x8E\xB9 Keys", "") == "\xF0\x9F\x8E\xB9 Keys");
    CHECK(cleanName("", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X)") == "iPhone");
    CHECK(cleanName("", "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X)") == "iPad");
    CHECK(cleanName("   ", "Mozilla/5.0 (Linux; Android 14)") == "Android");
    CHECK(cleanName("", "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5)") == "Mac");
    CHECK(cleanName("", "Mozilla/5.0 (Windows NT 10.0)") == "Windows");
    CHECK(cleanName("", "") == "Browser");
    CHECK(cleanName("\xff\xfe", "") == "\xEF\xBF\xBD\xEF\xBF\xBD");  // invalid bytes → U+FFFD, kept
  }

  TEST_CASE("registry: hello registers, binds the pairing address, unique names") {
    Clock c;
    Registry r(V2Limits{}, c.now(), c.rnd());
    std::string err;
    Device *a = r.hello("tokA", "192.168.1.5", "192.168.1.5", "iPhone", &err);
    REQUIRE(a);
    CHECK(a->id == "d1");
    CHECK(a->tier == Tier::Control);
    Device *b = r.hello("tokB", "192.168.1.6", "", "iPhone", &err);
    REQUIRE(b);
    CHECK(b->id == "d2");
    CHECK(b->name == "iPhone #2");
    CHECK(b->bindKey == "192.168.1.6");
    // the same token from another address: refused (pair again, O4)
    CHECK(r.hello("tokA", "192.168.1.9", "192.168.1.5", "iPhone", &err) == nullptr);
    CHECK(err == "address-changed");
    // a first hello from somewhere else than the pairing
    err.clear();
    CHECK(r.hello("tokC", "10.0.0.2", "10.0.0.1", "Laptop", &err) == nullptr);
    CHECK(err == "address-changed");
    // a renamed hello keeps the id
    Device *a2 = r.hello("tokA", "192.168.1.5", "192.168.1.5", "Ryan's iPhone", &err);
    REQUIRE(a2);
    CHECK(a2->id == "d1");
    CHECK(a2->name == "Ryan's iPhone");
    CHECK(r.size() == 2);
    CHECK(r.byId("d2")->token == "tokB");
    CHECK(r.byToken("tokA")->id == "d1");
  }

  TEST_CASE("trust machine: request → pending with a check number → allow → trusted; expiry, deny, drop, remove") {
    Clock c;
    V2Limits lim;
    Registry r(lim, c.now(), c.rnd());
    std::string err;
    Device *d = r.hello("tokA", "192.168.1.5", "192.168.1.5", "iPhone", &err);
    REQUIRE(d);
    CHECK_FALSE(r.allow("d1", 0));  // nothing pending: Allow does nothing
    const auto v0 = r.version();
    const int check = r.requestTrust(*d);
    CHECK(check >= 10);
    CHECK(check <= 99);
    CHECK(r.version() != v0);
    CHECK(r.requestTrust(*d) == check);  // one request at a time: the same number
    auto p = r.pending();
    REQUIRE(p);
    CHECK(p->device == "d1");
    CHECK(p->check == check);
    CHECK(p->address == "192.168.1.5");
    CHECK(p->msLeft == lim.trustPendingMs);
    CHECK(r.devicesJson().find("\"check\":" + std::to_string(check)) != std::string::npos);
    CHECK(d->tier == Tier::Control);
    CHECK_FALSE(r.allow("d2", check));
    CHECK_FALSE(r.allow("d1", check == 99 ? 98 : check + 1));  // busv2-review S2: not the card's number
    CHECK(r.allow("d1", check));
    CHECK(d->tier == Tier::Trusted);
    CHECK(!r.pending());
    CHECK(r.requestTrust(*d) == 0);  // already trusted
    CHECK(r.devicesJson().find("\"tier\":\"trusted\"") != std::string::npos);
    // Ryan 2026-11-29: last seen, full access since, and when it ends (idle or absolute, whichever first)
    CHECK(r.devicesJson().find(",\"lastSeenSec\":0,\"trustedSinceSec\":0,\"trustEndsSec\":"
                               + std::to_string(std::min(lim.trustedIdleMs, lim.trustedMaxMs) / 1000) + ",")
          != std::string::npos);
    c.t += 3600 * 1000;
    {
      const std::int64_t idleLeft = lim.trustedIdleMs - 3600 * 1000;
      const std::int64_t maxLeft = lim.trustedMaxMs - 3600 * 1000;
      CHECK(r.devicesJson().find(",\"lastSeenSec\":3600,\"trustedSinceSec\":3600,\"trustEndsSec\":"
                                 + std::to_string(std::min(idleLeft, maxLeft) / 1000) + ",")
            != std::string::npos);
      r.seen(*d);  // a message: the idle clock restarts, the absolute one doesn't
      CHECK(r.devicesJson().find(",\"lastSeenSec\":0,\"trustedSinceSec\":3600,\"trustEndsSec\":"
                                 + std::to_string(std::min(lim.trustedIdleMs, maxLeft) / 1000) + ",")
            != std::string::npos);
    }
    // drop to control (the device, or "Make control")
    CHECK(r.setControl("d1"));
    CHECK(d->tier == Tier::Control);
    CHECK(r.devicesJson().find(",\"trustedSinceSec\":null,\"trustEndsSec\":null,") != std::string::npos);
    CHECK_FALSE(r.setControl("d1"));
    // S3: asking again keeps the session's number (no re-roll), also after dropping a pending request
    CHECK(r.requestTrust(*d) == check);
    r.dropTrust(*d);
    CHECK(!r.pending());
    CHECK(r.requestTrust(*d) == check);
    // expiry: Allow after 2 min does nothing; a cooldown follows (S3)
    c.t += lim.trustPendingMs;
    CHECK(!r.pending());
    CHECK_FALSE(r.allow("d1", check));
    const auto gone = r.expire();
    REQUIRE(gone.size() == 1);
    CHECK(gone[0] == "d1");
    CHECK(r.expire().empty());
    std::int64_t wait = 0;
    CHECK(r.requestTrust(*d, &wait) == -1);
    CHECK(wait == lim.trustCooldownMs);
    c.t += lim.trustCooldownMs;
    CHECK(r.requestTrust(*d) == check);
    // deny: refused, and the next cooldown is twice as long
    CHECK(r.deny("d1"));
    CHECK_FALSE(r.allow("d1", check));
    CHECK(d->tier == Tier::Control);
    CHECK(r.requestTrust(*d, &wait) == -1);
    CHECK(wait == 2 * lim.trustCooldownMs);
    c.t += 2 * lim.trustCooldownMs;
    CHECK(r.requestTrust(*d) == check);
    // S2: a second decision within decisionGapMs is refused (a double click on a card that changed)
    Device *o = r.hello("tokO", "192.168.1.7", "", "Other", &err);
    REQUIRE(o);
    const int oc = r.requestTrust(*o);
    CHECK(r.allow("d1", check));
    CHECK(d->cooldownMs == 0);  // Allow ends the doubling
    c.t += lim.decisionGapMs - 1;
    CHECK_FALSE(r.allow(o->id, oc));
    c.t += 1;
    CHECK(r.allow(o->id, oc));
    CHECK(r.remove(o->id) == "tokO");
    // remove
    CHECK(r.remove("d1") == "tokA");
    CHECK(r.remove("d1").empty());
    CHECK(r.size() == 0);
    // a new pairing of the same phone starts at control, with a new number
    Device *n = r.hello("tokA2", "192.168.1.5", "192.168.1.5", "iPhone", &err);
    REQUIRE(n);
    CHECK(n->tier == Tier::Control);
    CHECK(n->id == "d3");
    CHECK(n->check == 0);
  }

  TEST_CASE("busv2-review S2: every pending request is listed, earliest first, with its address") {
    Clock c;
    V2Limits lim;
    Registry r(lim, c.now(), c.rnd());
    std::string err;
    Device *a = r.hello("tokA", "192.168.1.5", "", "Ryan's iPhone", &err);
    Device *b = r.hello("tokB", "192.168.1.66", "", "Ryan\xE2\x80\x8B's iPhone", &err);  // U+200B: cleaned away?
    REQUIRE(a);
    REQUIRE(b);
    r.requestTrust(*b);
    c.t += 20;
    r.requestTrust(*a);
    const auto all = r.pendingAll();
    REQUIRE(all.size() == 2);
    CHECK(all[0].device == "d2");
    CHECK(all[0].address == "192.168.1.66");
    CHECK(all[1].device == "d1");
    CHECK(r.pending()->device == "d2");
  }

  TEST_CASE("busv2-review B2.5: in flight per device, by count and bytes; old entries stop counting") {
    Clock c;
    V2Limits lim;
    lim.inflightMax = 3;
    lim.inflightBytes = 100;
    Registry r(lim, c.now(), c.rnd());
    std::string err;
    Device *d = r.hello("tok", "10.0.0.1", "", "x", &err);
    REQUIRE(d);
    CHECK(r.admit(*d, "a", 10));
    CHECK(r.admit(*d, "b", 10));
    CHECK(r.admit(*d, "c", 10));
    CHECK_FALSE(r.admit(*d, "d", 10));  // count
    r.answered(*d, "b");
    CHECK(r.admit(*d, "d", 10));
    r.answered(*d, "a");
    CHECK_FALSE(r.admit(*d, "e", 90));  // bytes: 20 + 90 > 100
    CHECK(r.admit(*d, "e", 80));
    c.t += lim.inflightMs;  // 10 s: c, d, e still count (round 2 N2-8: nothing after them was answered)
    CHECK_FALSE(r.admit(*d, "f", 10));
    r.answered(*d, "e");  // the page answered a later one: c and d are lost, no longer counted
    CHECK(r.admit(*d, "f", 100));
    r.dropInflight(*d);
    CHECK(d->inflight.empty());
    CHECK(d->inflightBytes == 0);
  }

  TEST_CASE("registry prune and clear end trust with the token") {
    Clock c;
    Registry r(V2Limits{}, c.now(), c.rnd());
    std::string err;
    Device *a = r.hello("tokA", "192.168.1.5", "", "A", &err);
    r.hello("tokB", "192.168.1.6", "", "B", &err);
    CHECK(r.allow("d1", r.requestTrust(*a)));
    r.prune([](const std::string &t) { return t == "tokB"; });
    CHECK(r.size() == 1);
    CHECK(r.byToken("tokA") == nullptr);
    r.clear();
    CHECK(r.size() == 0);
  }

  TEST_CASE("buckets: burst then rate") {
    Clock c;
    Registry r(V2Limits{}, c.now(), c.rnd());
    Bucket b;
    int n = 0;
    while (r.take(b, 10, 20)) ++n;
    CHECK(n == 20);
    c.t += 100;
    CHECK(r.take(b, 10, 20));
    CHECK_FALSE(r.take(b, 10, 20));
    Bucket snap;
    CHECK(r.take(snap, 0.2, 1));
    CHECK_FALSE(r.take(snap, 0.2, 1));
    c.t += 5000;
    CHECK(r.take(snap, 0.2, 1));
  }

  TEST_CASE("feed: classify page messages") {
    Feed f;
    auto t = [&](const std::string &j) { return f.classify(j).type; };
    CHECK(t(R"({"t":"snap","seq":5,"lib":{}})") == Feed::Type::Snap);
    CHECK(t(R"({"t":"patch","seq":6,"set":[],"del":[]})") == Feed::Type::Patch);
    CHECK(f.classify(R"({"t":"patch","seq":6})").seq == 6);
    CHECK(t(R"({"t":"patch","set":[]})") == Feed::Type::Bad);
    CHECK(t(R"({"t":"patch","seq":-1})") == Feed::Type::Bad);
    CHECK(t(R"({"t":"ctl","seq":6})") == Feed::Type::Ctl);
    CHECK(t(R"({"t":"ev","type":"warn"})") == Feed::Type::Ev);
    CHECK(t(R"({"t":"m","o":[1,2]})") == Feed::Type::Meter);
    CHECK(t(R"({"t":"m","x":")" + std::string(5000, 'a') + "\"}") == Feed::Type::Bad);
    CHECK(t(R"({"t":"ack","id":"x","ok":true})") == Feed::Type::Bad);
    CHECK(t("[1]") == Feed::Type::Bad);
    CHECK(t(R"({"t":"ev","x":")" + std::string(600 * 1024, 'a') + "\"}") == Feed::Type::Bad);
    // busv2-review B2.7 / S4: snap and patch by their head; a deep library is fine; a cut-off one is not
    std::string deep = R"({"t":"snap","seq":7,"lib":)";
    for (int i = 0; i < 200; ++i) deep += "{\"a\":";
    deep += "1";
    for (int i = 0; i < 200; ++i) deep += "}";
    CHECK(t(deep + "}") == Feed::Type::Snap);
    CHECK(f.classify(deep + "}").seq == 7);
    CHECK(t((deep + "}").substr(0, 120)) == Feed::Type::Bad);  // cut off
    CHECK(t(R"( { "t" : "patch" , "seq" : 12 , "set":[]} )") == Feed::Type::Patch);
    CHECK(t(R"({"t":"snap","seq":07,"lib":{}})") == Feed::Type::Bad);
    CHECK(t(R"({"t":"snap","seq":1.5,"lib":{}})") == Feed::Type::Bad);
    CHECK(t(R"({"t":"snap","seq":99999999999999999,"lib":{}})") == Feed::Type::Bad);
    CHECK(t(R"({"t":"snap","lib":{},"seq":1})") == Feed::Type::Bad);  // the page writes t, seq first
    CHECK(t(R"({"t":"patch","seq":1,"x":")" + std::string(600 * 1024, 'a') + "\"}") == Feed::Type::Bad);
    CHECK(t(R"({"t":"snap","seq":1,"x":")" + std::string(600 * 1024, 'a') + "\"}") == Feed::Type::Snap);
  }

  TEST_CASE("feed: patch ring catch-up, gaps, the snapshot base") {
    V2Limits lim;
    lim.ringPatches = 4;
    lim.ringBytes = 1000;
    Feed f(lim);
    CHECK(!f.after(0));
    CHECK(f.snapshot() == nullptr);
    f.setSnapshot(10, "S10");
    REQUIRE(f.snapshot());
    CHECK(f.latest() == 10);
    CHECK(f.after(10)->empty());
    for (std::uint64_t s = 11; s <= 13; ++s) f.addPatch(s, "P" + std::to_string(s));
    auto a = f.after(11);
    REQUIRE(a);
    REQUIRE(a->size() == 2);
    CHECK(*(*a)[0] == "P12");
    CHECK(*(*a)[1] == "P13");
    CHECK(f.after(10)->size() == 3);
    CHECK(!f.after(9));   // before the ring: needs the snapshot
    CHECK(!f.after(14));  // ahead (an old page's seq): needs the snapshot
    CHECK(f.snapshot());  // still a base: patches 11..13 are all here
    f.addPatch(14, "P14");
    f.addPatch(15, "P15");  // ring holds 12..15: 11 (after the snapshot) is gone
    CHECK(f.snapshot() == nullptr);
    CHECK(f.after(11)->size() == 4);
    CHECK(!f.after(10));
    // a reloaded page: seq starts over → the ring starts over
    f.addPatch(1, "Q1");
    CHECK(f.latest() == 1);
    CHECK(f.ringSize() == 1);
    CHECK(!f.after(15));
    CHECK(f.after(0)->size() == 1);
    // a snapshot older than the ring's start is no base
    f.addPatch(2, "Q2");
    f.addPatch(3, "Q3");
    f.addPatch(4, "Q4");
    f.addPatch(5, "Q5");  // ring 2..5
    CHECK_FALSE(f.setSnapshot(0, "S0"));  // N1: declined
    CHECK(f.snapshot() == nullptr);
    CHECK(f.setSnapshot(3, "S3"));
    REQUIRE(f.snapshot());
    CHECK(f.snapshotSeq() == 3);
    // bytes bound the ring too
    f.addPatch(6, std::string(999, 'x'));
    CHECK(f.ringBytes() <= 1000);
    CHECK(f.ringSize() == 1);
    f.clear();
    CHECK(!f.hasLatest());
    CHECK(f.snapshot() == nullptr);
    CHECK(f.ctl().empty());
  }

  TEST_CASE("subsJson") {
    Sub s;
    CHECK(subsJson(s) == R"({"t":"subs","meters":{"slots":[],"out":false,"rta":false}})");
    s.slots = 0b101;
    s.rta = true;
    CHECK(subsJson(s) == R"({"t":"subs","meters":{"slots":[0,2],"out":false,"rta":true,"rtaBy":[]}})");
    s.rtaBy = {"d1", "d3"};  // N8: the trusted devices the spectrum runs for
    CHECK(subsJson(s) == R"({"t":"subs","meters":{"slots":[0,2],"out":false,"rta":true,"rtaBy":["d1","d3"]}})");
  }

  TEST_CASE("withoutSpectrum (N8): a control device's copy of a meter message has no \"f\"") {
    CHECK(withoutSpectrum(R"({"t":"m","o":[10,12],"s":[[1,2]],"f":"AAEC"})") == R"({"t":"m","o":[10,12],"s":[[1,2]]})");
    CHECK(withoutSpectrum(R"({"t":"m","o":[10,12]})") == R"({"t":"m","o":[10,12]})");
    CHECK(withoutSpectrum(R"({"t":"m","f":"AAEC"})").empty());  // nothing left for it
    CHECK(withoutSpectrum(R"({"f":"AAEC","t":"m","o":[1,2]})") == R"({"t":"m","o":[1,2]})");
    CHECK(withoutSpectrum(R"({"t":"m","o":[1,2],"f":[1,2]})").empty());  // a form the page never writes: no copy
    CHECK(withoutSpectrum(R"({"t":"m","o":[1,2],"f":"A\"B"})").empty());
    CHECK(withoutSpectrum(R"({"t":"m","o":[1,2],"f":"AA","f":"BB"})").empty());
  }
}

// ---- D52 (Ryan 2026-11-29): the charts level ("Charts & notes"), request scopes, phone approval in the registry
TEST_SUITE("hostkit-remote-v2-d52") {
  TEST_CASE("D52 parse: trust scope, allow / deny / newCode; a bad scope or check is Bad") {
    Message m = parseMessage(R"({"t":"trust","want":true,"scope":"charts"})");
    CHECK(m.kind == Kind::Trust);
    CHECK(m.scope == "charts");
    CHECK(parseMessage(R"({"t":"trust","want":true})").scope.empty());  // full, as before D52
    CHECK(parseMessage(R"({"t":"trust","want":true,"scope":"admin"})").kind == Kind::Bad);
    CHECK(parseMessage(R"({"t":"trust","want":true,"scope":""})").kind == Kind::Bad);
    m = parseMessage(R"({"t":"allow","id":"a1","device":"d3","check":47})");
    CHECK(m.kind == Kind::Allow);
    CHECK(m.device == "d3");
    CHECK(m.check == 47);
    CHECK(parseMessage(R"({"t":"allow","device":"d3","check":47,"scope":"charts"})").scope == "charts");
    CHECK(parseMessage(R"({"t":"allow","device":"d3","check":47,"scope":"root"})").kind == Kind::Bad);
    CHECK(parseMessage(R"({"t":"allow","device":"d3"})").kind == Kind::Bad);
    CHECK(parseMessage(R"({"t":"allow","device":"d3","check":1000})").kind == Kind::Bad);
    CHECK(parseMessage(R"({"t":"allow","device":"d 3","check":4})").kind == Kind::Bad);
    CHECK(parseMessage(R"({"t":"deny","device":"d3"})").kind == Kind::Deny);
    CHECK(parseMessage(R"({"t":"deny"})").kind == Kind::Bad);
    CHECK(parseMessage(R"({"t":"newCode","id":"n1"})").kind == Kind::NewCode);
    CHECK(std::string(tierName(Tier::Charts)) == "charts");
    CHECK(scopeTier("charts") == Tier::Charts);
    CHECK(scopeTier("full") == Tier::Trusted);
    CHECK(!scopeTier("trusted"));
  }

  TEST_CASE("D52 gate: charts writes charts and notes only, under Lock too (S5); answering is full access") {
    auto g = [](Tier t, const char *json, bool locked) {
      auto r = gate(t, parseMessage(json), locked);
      return r ? *r : std::string("ok");
    };
    const Tier C = Tier::Charts;
    CHECK(g(C, R"({"t":"op","op":"set","path":"songs.song_a1.chart","value":null})", false) == "ok");
    CHECK(g(C, R"({"t":"op","op":"set","path":"songs.factory:way-maker.notes","value":"x"})", false) == "ok");
    CHECK(g(C, R"({"t":"op","op":"setChart","args":["song_a1",{"text":"x"}]})", false) == "ok");
    // D55: the history steps are chart / notes writes
    CHECK(g(C, R"({"t":"op","op":"chartHistory","args":["song_a1","undo","v1"]})", false) == "ok");
    CHECK(g(C, R"({"t":"op","op":"notesHistory","args":["song_a1","restore","v2"]})", false) == "ok");
    // D56: a confirmed chart write for the song on the Mac's screen (`live`, remote-host's to read), under Lock too
    CHECK(g(C, R"({"t":"op","op":"setChart","args":["song_a1",{"text":"x"}],"live":true})", true) == "ok");
    CHECK(g(C, R"({"t":"op","op":"set","path":"songs.song_a1.chart","value":null,"live":true})", true) == "ok");
    CHECK(g(Tier::Control, R"({"t":"op","op":"chartHistory","args":["s","undo"]})", false) == "not-trusted");
    CHECK(g(C, R"({"t":"op","op":"set","path":"songs.song_a1.name","value":"x"})", false) == "not-trusted");
    CHECK(g(C, R"({"t":"op","op":"set","path":"songs.song_a1.chart.text","value":"x"})", false) == "not-trusted");
    CHECK(g(C, R"({"t":"op","op":"set","path":"songs.__proto__.chart","value":1})", false) == "not-trusted");
    CHECK(g(C, R"({"t":"op","op":"set","path":"settings.monoOutput","value":true})", false) == "not-trusted");
    CHECK(g(C, R"({"t":"op","op":"set","path":"songs..chart","value":1})", false) == "not-trusted");
    CHECK(g(C, R"({"t":"op","op":"set"})", false) == "not-trusted");
    CHECK(g(C, R"({"t":"op","op":"addSong","args":[]})", false) == "not-trusted");
    CHECK(g(C, R"({"t":"act","fn":"go"})", false) == "not-trusted");
    CHECK(g(C, R"({"t":"act","fn":"applyPendingChart","args":["s"]})", false) == "not-trusted");
    CHECK(g(C, R"({"t":"act","fn":"panic"})", true) == "ok");
    CHECK(g(C, R"({"t":"cmd","cmd":"panic"})", true) == "ok");
    CHECK(g(C, R"({"t":"cmd","cmd":"nextSong"})", false) == "ok");
    CHECK(g(C, R"({"t":"cmd","cmd":"nextSong"})", true) == "locked");
    // Ryan 2026-11-29 (switch-on S5): charts and notes also under Lock; every other op and its cmd stay refused
    CHECK(g(C, R"({"t":"op","op":"setChart","args":["s",{}]})", true) == "ok");
    CHECK(g(C, R"({"t":"op","op":"set","path":"songs.s.notes","value":""})", true) == "ok");
    CHECK(g(C, R"({"t":"op","op":"set","path":"songs.s.name","value":""})", true) == "not-trusted");
    // D56: D52's peek of a held chart is gone: an unknown get at every tier (remote-ops GETS: the same)
    CHECK(g(C, R"({"t":"get","what":"pendingChart","arg":"s"})", false) == "invalid");
    CHECK(g(Tier::Control, R"({"t":"get","what":"pendingChart","arg":"s"})", false) == "invalid");
    CHECK(g(Tier::Trusted, R"({"t":"get","what":"pendingChart","arg":"s"})", false) == "invalid");
    CHECK(g(C, R"({"t":"get","what":"packs"})", false) == "not-trusted");
    CHECK(g(C, R"({"t":"get","what":"baseline"})", false) == "not-trusted");
    CHECK(g(Tier::Control, R"({"t":"op","op":"setChart","args":["s",{}]})", false) == "not-trusted");
    for (const char *j : {R"({"t":"allow","device":"d2","check":40})", R"({"t":"deny","device":"d2"})",
                          R"({"t":"newCode"})"}) {
      CHECK(g(Tier::Control, j, false) == "not-trusted");
      CHECK(g(C, j, false) == "not-trusted");
      CHECK(g(Tier::Trusted, j, true) == "ok");
    }
  }

  TEST_CASE("D52 registry: a charts request, three picks with the check, lowering needs no Allow, limits apply") {
    Clock c;
    V2Limits lim;
    Registry r(lim, c.now(), c.rnd());
    std::string err;
    Device *d = r.hello("tokA", "10.0.0.5", "10.0.0.5", "iPad", &err);
    REQUIRE(d);
    CHECK(r.requestTrust(*d, nullptr, Tier::Control) == 0);  // nothing to ask for
    const int check = r.requestTrust(*d, nullptr, Tier::Charts);
    REQUIRE(check >= 10);
    auto p = r.pending();
    REQUIRE(p);
    CHECK(p->want == Tier::Charts);
    std::vector<int> picks(p->picks, p->picks + 3);
    CHECK(std::count(picks.begin(), picks.end(), check) == 1);
    for (int n : picks) CHECK((n >= 10 && n <= 99));
    CHECK(picks[0] != picks[1]);
    CHECK(picks[1] != picks[2]);
    CHECK(picks[0] != picks[2]);
    CHECK(r.devicesJson().find("\"scope\":\"charts\"") != std::string::npos);
    CHECK(r.requestTrust(*d, nullptr, Tier::Trusted) == check);  // asking again changes the scope, same number
    CHECK(r.pending()->want == Tier::Trusted);
    CHECK(r.requestTrust(*d, nullptr, Tier::Charts) == check);
    // the Mac grants no more than was asked
    CHECK(r.decide("d1", check, Tier::Trusted, nullptr) == Decision::OverTier);
    CHECK(r.decide("d1", check, Tier::Charts, nullptr) == Decision::Allowed);
    CHECK(d->tier == Tier::Charts);
    CHECK(d->approvedBy.empty());
    CHECK(r.devicesJson().find("\"tier\":\"charts\"") != std::string::npos);
    CHECK(r.requestTrust(*d, nullptr, Tier::Charts) == 0);  // has it
    // raising Charts to full access is a new request and Allow; lowering is at once
    c.t += 2000;
    const int again = r.requestTrust(*d, nullptr, Tier::Trusted);
    CHECK(again == check);
    CHECK(r.allow("d1", check));
    CHECK(d->tier == Tier::Trusted);
    CHECK(r.setCharts("d1"));
    CHECK(d->tier == Tier::Charts);
    CHECK_FALSE(r.setCharts("d1"));  // only ever down
    CHECK(r.setControl("d1"));
    CHECK_FALSE(r.setCharts("d1"));  // raising needs a request and Allow
    // the idle and absolute limits apply to the charts level
    c.t += 2000;
    r.requestTrust(*d, nullptr, Tier::Charts);
    REQUIRE(r.allow("d1", check));
    c.t += lim.trustedIdleMs + 1;
    const auto dropped = r.dropIdleTrust();
    CHECK(dropped.size() == 1);
    CHECK(d->tier == Tier::Control);
  }

  TEST_CASE("D52 registry: a phone approves at most its level, never itself; its admissions end with it") {
    Clock c;
    V2Limits lim;
    Registry r(lim, c.now(), c.rnd());
    std::string err;
    Device *a = r.hello("tokA", "10.0.0.5", "10.0.0.5", "Ryan's iPhone", &err);
    Device *b = r.hello("tokB", "10.0.0.6", "10.0.0.6", "Guest", &err);
    Device *ch = r.hello("tokC", "10.0.0.7", "10.0.0.7", "Charts", &err);
    REQUIRE(a);
    REQUIRE(b);
    REQUIRE(ch);
    const int ca = r.requestTrust(*a);
    REQUIRE(r.allow(a->id, ca));
    const std::int64_t since = a->trustedSince;
    c.t += 60LL * 60 * 1000;  // an hour later
    const int cb = r.requestTrust(*b, nullptr, Tier::Trusted);
    CHECK(r.decide(a->id, ca, std::nullopt, a) == Decision::NoRequest);  // itself: nothing pending
    CHECK(r.decide(b->id, cb, std::nullopt, b) == Decision::OverTier);   // never itself
    // a charts-level approver can't grant full access
    const int cc = r.requestTrust(*ch, nullptr, Tier::Charts);
    c.t += 2000;
    REQUIRE(r.allow(ch->id, cc));
    c.t += 2000;
    CHECK(r.decide(b->id, cb, std::nullopt, ch) == Decision::OverTier);
    CHECK(r.decide(b->id, cb == 99 ? 98 : cb + 1, std::nullopt, a) == Decision::WrongPick);
    CHECK(r.decide(b->id, cb, std::nullopt, a) == Decision::Allowed);
    CHECK(b->tier == Tier::Trusted);
    CHECK(b->approvedBy == a->id);
    CHECK(b->trustedSince == since);  // its trust ends when its approver's would (no fresh 24 h)
    CHECK(r.devicesJson().find("\"approvedBy\":\"" + a->id + "\"") != std::string::npos);
    CHECK(r.decide(b->id, cb, std::nullopt, a) == Decision::NoRequest);
    // the approver made control (or removed): what it allowed drops to control
    const auto gone = r.dropApprovedBy(a->id);
    REQUIRE(gone.size() == 1);
    CHECK(gone[0] == b->id);
    CHECK(b->tier == Tier::Control);
    CHECK(b->approvedBy.empty());
    // the absolute limit: an admission's clock is its approver's
    c.t += 2000;
    const int cb2 = r.requestTrust(*b, nullptr, Tier::Charts);
    REQUIRE(r.decide(b->id, cb2, std::nullopt, a) == Decision::Allowed);
    c.t = since + lim.trustedMaxMs + 1;
    r.seen(*a);
    r.seen(*b);
    const auto expired = r.dropIdleTrust();
    CHECK(std::count(expired.begin(), expired.end(), a->id) == 1);
    CHECK(std::count(expired.begin(), expired.end(), b->id) == 1);
  }
}
