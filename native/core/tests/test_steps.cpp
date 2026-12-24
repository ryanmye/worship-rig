// SEQ (D106) unit.steps: a place's own step pattern (arp "steps") and the key note, through the bridge on an offline
// engine, observed by the probe instrument (test_perform_probe.h), which logs each note with its frame.
#include <algorithm>
#include <cmath>
#include <cstring>
#include <map>
#include <random>
#include <set>
#include <string>
#include <vector>

#include "click/click_service.h"
#include "model/notefx.h"
#include "model/perform.h"
#include "test_model_util.h"
#include "test_perform_probe.h"

using t13::Eng;
using t13::patch;
using t13::slot;

namespace {

constexpr double kSR = t13::kSR;
constexpr double kGather = rig::NoteFx::kGather, kSettle = rig::NoteFx::kSettle;
using V = std::vector<int>;

std::int64_t fr(double t) { return std::llround(t * kSR); }
std::string probe(const std::string &extra = "") { return slot("t14probe", "p", 1, extra); }
/** A slot with a pattern, exact unless `more` names its Feel. */
std::string steps(const std::string &pattern, const std::string &more = "") {
  return probe(R"("arp":"steps","steps":")" + pattern + "\"" +
               (more.find("arpFeel") == std::string::npos ? ",\"arpFeel\":0" : "") + more);
}
std::string times(const std::string &s, int n) {
  std::string out;
  for (int i = 0; i < n; ++i) out += s;
  return out;
}

struct P {
  Eng e;
  explicit P(const std::vector<std::string> &slots, const std::string &song = R"("tempo":120)") {
    REQUIRE(e.use(patch(slots)));
    this->song(song);
    e.until(0.01);
    t14::clear();
  }
  void song(const std::string &fields) { e.call(R"({"v":1,"op":"song","id":9,)" + fields + "}"); }
  void click(const char *action, double when) {
    e.call(std::string(R"({"v":1,"op":"click","id":8,"action":")") + action + R"(","when":)" + Eng::num(when) + "}");
  }
  void play(const std::string &what, double when) {
    e.call(R"({"v":1,"id":22,"op":"play","e":")" + what + R"(","when":)" + Eng::num(when) + "}");
  }
  bool idle() { return e.model().perform().noteFx().idle(); }
};

std::vector<t14::Call> on(int channel = -1) { return t14::callsOf('N', channel); }
V notes(char op = 'N', int channel = -1) {
  V v;
  for (const auto &c : t14::callsOf(op, channel)) v.push_back(c.note);
  return v;
}
bool near(std::int64_t f, double t, std::int64_t by = 1) { return std::llabs(f - fr(t)) <= by; }

/** What sounds after the log (per channel · 1000 + note); a note struck while it sounds is a fault. */
std::set<int> ringing() {
  std::set<int> s;
  for (const auto &c : t14::calls()) {
    const int k = c.channel * 1000 + c.note;
    if (c.op == 'N') {
      INFO("note ", c.note, " at ", c.frame);
      CHECK(s.insert(k).second);
    }
    if (c.op == 'F' || c.op == 'D') s.erase(k);
    if (c.op == 'A' || c.op == 'K') s.clear();
  }
  return s;
}

}  // namespace

TEST_SUITE("steps") {
  TEST_CASE("the words: what is taken, what is refused, and back out") {
    rig::StepPattern p;
    CHECK_FALSE(rig::parseSteps("", p));
    CHECK_FALSE(rig::parseSteps(times("a807", 9), p));
    CHECK_FALSE(rig::parseSteps(times("a807", 7) + "a007", p));
    CHECK_FALSE(rig::parseSteps(times("a807", 7) + "b807", p));
    CHECK_FALSE(rig::parseSteps(times("a807", 7) + "a8x7", p));
    CHECK_FALSE(rig::parseSteps(times("a807", 7) + "a80", p));
    CHECK_FALSE(rig::parseSteps(times("a807", 64), p));
    CHECK(p.count == 0);
    const std::string good = times("1805-010.992h010a507o80328073990", 2);
    REQUIRE(rig::parseSteps(good, p));
    CHECK(p.count == 16);
    CHECK(p.at[3].length == 10);
    CHECK(rig::stepsText(p) == good);

    P q({probe()});
    CHECK(rigtest::contains(q.e.call(R"({"v":1,"op":"get","id":5,"what":"param","path":"slots.0.steps"})"),
                            "a847a607a707a627a807a607a727a647"));  // absent: the default, as PARAMS has it
    q.e.set("slots.0.steps", "\"" + good + "\"");
    CHECK(rigtest::contains(q.e.call(R"({"v":1,"op":"get","id":5,"what":"param","path":"slots.0.steps"})"), good.c_str()));
    CHECK(rigtest::contains(q.e.set("slots.0.steps", "\"a80\""), "bad-request"));
    CHECK(rigtest::contains(q.e.set("slots.0.steps", "3"), "bad-request"));
    CHECK(rigtest::contains(q.e.call(R"({"v":1,"op":"get","id":5,"what":"param","path":"slots.0.steps"})"), good.c_str()));
  }

  TEST_CASE("off is today's sound, bit for bit: absent fields, and a pattern that isn't on") {
    std::vector<std::vector<float>> audio;
    const std::string off = R"("steps":")" + times("1807", 8) + R"(","arpSwing":0.7,"keyNote":false)";
    for (const std::string &extra : {std::string(), off, R"("arp":"up")" + std::string(), R"("arp":"up",)" + off}) {
      Eng e;
      REQUIRE(e.use(patch({slot("test", "saw", 0.5, extra)})));
      e.on(60, 0.1);
      e.pedal(true, 0.2);
      e.on(64, 0.3);
      e.off(60, 0.5);
      e.off(64, 0.9);
      e.pedal(false, 1.1);
      e.until(1.5);
      audio.push_back(e.L);
    }
    REQUIRE(t13::rms(audio[0], 0.2, 0.4) > 0.001);
    CHECK(std::memcmp(audio[0].data(), audio[1].data(), audio[0].size() * sizeof(float)) == 0);
    CHECK(std::memcmp(audio[2].data(), audio[3].data(), audio[2].size() * sizeof(float)) == 0);
  }

  TEST_CASE("every step on its frame: which note, how strong, how long, rests, a note that goes on") {
    P p({steps("1805" "2603" ".807" "h990" "-804" "a409" "o807" "3807")});
    const double at = 0.1 + 37 / kSR;  // inside a quantum
    p.e.on(67, at);
    p.e.on(60, at + 0.004);
    p.e.on(64, at + 0.009);
    const long before = rigtest::g_rtAllocs;
    p.e.until(4.2);
    CHECK(rigtest::g_rtAllocs == before);
    const struct {
      int step, note;
      double length;
      int strength;
    } want[] = {{0, 60, 0.5, 80}, {1, 64, 0.3, 60}, {3, 67, 1.4, 99}, {5, 60, 0.9, 40}, {5, 64, 0.9, 40}, {5, 67, 0.9, 40},
                {6, 72, 0.7, 80}, {7, 67, 0.7, 80}};
    const auto n = on();
    REQUIRE(n.size() >= 16);
    const double t0 = at + kGather, step = 0.25;
    for (std::size_t i = 0; i < 16; ++i) {  // twice round
      INFO("note ", i);
      const auto &w = want[i % 8];
      const double t = t0 + (w.step + (i < 8 ? 0 : 8)) * step;
      CHECK(n[i].note == w.note);
      CHECK(near(n[i].frame, t));
      CHECK(n[i].a == doctest::Approx(std::min(1.0, 100 / 127.0 * (0.4 + 0.0075 * w.strength))));
      const auto off = t14::callsOf('F');
      CHECK(std::any_of(off.begin(), off.end(), [&](const t14::Call &c) {
        return c.note == w.note && near(c.frame, t + w.length * step);
      }));
    }
  }

  TEST_CASE("fewer notes than the pattern asks for: the highest there is; one key pulses") {
    P p({steps("1807" "2807" "3807" "h807" "a807" "o807" "1807" "1807")});
    p.e.on(60, 0.1);
    p.e.on(64, 0.1);
    p.e.until(1.45);
    CHECK(notes() == V{60, 64, 64, 64, 60, 64, 72});
    p.e.off(64, 1.45);
    p.e.until(3);
    p.e.off(60, 3);
    p.e.until(3.5);
    CHECK(ringing().empty());
    CHECK(p.idle());
  }

  TEST_CASE("a new chord takes over in the middle of the pattern, which goes on in its place, also without the click") {
    // every step its own strength: which step it is can be heard
    std::string s;
    for (int i = 0; i < 16; ++i) s += "1" + std::to_string(20 + 4 * i) + "5";
    auto place = [](const t14::Call &c, int vel) {
      return static_cast<int>(std::lround(((c.a / (vel / 127.0) - 0.4) / 0.0075 - 20) / 4));
    };
    for (const bool pedal : {false, true}) {
      INFO("pedal ", pedal);
      P p({steps(s)});
      if (pedal) p.e.pedal(true, 0.05);
      p.e.on(60, 0.1);
      if (pedal) p.e.off(60, 0.8), p.e.on(65, 1.0);  // every key was up; the pedal carries the pattern
      else p.e.on(65, 1.0), p.e.off(60, 1.05);
      p.e.until(2.0);
      if (pedal) p.e.off(65, 2.0);
      p.e.on(67, 2.0);
      if (!pedal) p.e.off(65, 2.02);
      p.e.until(5);
      const auto n = on();
      REQUIRE(n.size() >= 19);
      for (std::size_t i = 0; i < n.size(); ++i) {
        INFO("step ", i);
        CHECK(place(n[i], 100) == static_cast<int>(i % 16));
        CHECK(near(n[i].frame, 0.1 + kGather + 0.25 * static_cast<double>(i)));
        CHECK(n[i].note == (i < 4 ? 60 : i < 8 ? 65 : 67));
      }
      // no keys and no pedal: the next key begins it again
      p.e.off(67, 5.0);
      p.e.pedal(false, 5.0);
      p.e.until(5.3);
      t14::clear();
      p.e.on(60, 5.33);
      p.e.until(5.6);
      REQUIRE(!on().empty());
      CHECK(place(on()[0], 100) == 0);
      CHECK(near(on()[0].frame, 5.33 + kGather));
    }
  }

  TEST_CASE("with the click a two-bar pattern keeps to its bars, whenever a hand comes back") {
    std::string s;
    for (int i = 0; i < 16; ++i) s += "1" + std::to_string(20 + 4 * i) + "5";
    P p({steps(s)});
    std::vector<double> bars;
    dynamic_cast<rig::ClickServiceImpl *>(p.e.model().service<rig::ClickService>())
        ->setTickObserver([&](double t, rig::click::TickKind k) {
          if (k == rig::click::TickKind::Accent) bars.push_back(t);
        });
    p.click("start", 0.05);
    for (const double t : {1.3, 3.9, 7.37, 11.0}) {
      p.e.until(t - 0.2);
      p.e.on(60, t);
      p.e.off(60, t + 1.1);
    }
    p.e.until(13);
    REQUIRE(bars.size() >= 6);
    const auto n = on();
    CHECK(n.size() >= 16);
    for (const auto &c : n) {
      const double t = static_cast<double>(c.frame) / kSR - bars[0];
      const double x = t / 0.25;
      INFO("at ", x);
      const int k = static_cast<int>(std::lround(((c.a / (100 / 127.0) - 0.4) / 0.0075 - 20) / 4));
      CHECK(((std::lround(x) % 16) + 16) % 16 == k);
      // on the grid, or a moment after it for a hand that came late
      CHECK(x - std::lround(x) > -0.001);
      CHECK((x - std::lround(x)) * 0.25 < rig::NoteFx::kFollow + kGather);
    }
    CHECK(ringing().empty());
  }

  TEST_CASE("a note that goes on follows the hand: what both chords have sounds on, the rest turns, nothing twice") {
    P p({steps("a800" + times("-800", 7))});
    for (int n : {60, 64, 67}) p.e.on(n, 0.1);
    p.e.until(0.8);
    t14::clear();
    for (int n : {60, 65, 69}) p.e.on(n, 0.8 + 0.004 * (n - 60) / 5);  // F over C: the 60 is struck again by the hand
    for (int n : {64, 67}) p.e.off(n, 0.85);
    p.e.until(1.5);
    CHECK(notes() == V{65, 69});
    CHECK(notes('F') == V{64, 67});
    for (const auto &c : on()) CHECK(c.frame <= fr(0.85 + kSettle) + 256);
    p.e.until(2.0);
    CHECK(notes().size() == 2);
    p.e.until(2.3);  // the pattern comes round at .115 + 2 s
    CHECK(notes() == V{65, 69, 60, 65, 69});
    for (int n : {60, 65, 69}) p.e.off(n, 2.5);
    p.e.until(3);
    CHECK(p.idle());
    t14::clear();
    // chords from a hand that is slow with its fingers, 30 notes: never a doubled or a hanging one
    p.e.pedal(true, 3);
    double t = 3.05;
    for (int i = 0; i < 10; ++i, t += 0.7) {
      const int root = V{60, 65, 67, 57}[static_cast<std::size_t>(i % 4)];
      for (int k = 0; k < 3; ++k) {
        p.e.on(root + V{0, 4, 7}[static_cast<std::size_t>(k)], t + 0.02 * k, 70 + 5 * k);
        p.e.off(root + V{0, 4, 7}[static_cast<std::size_t>(k)], t + 0.6);
      }
      p.e.until(t + 0.2);
      const std::set<int> r = ringing();
      CHECK(r == std::set<int>{root, root + 4, root + 7});
    }
    p.e.pedal(false, t);
    p.e.until(t + 1);
    CHECK(ringing().empty());
  }

  TEST_CASE("the tempo changes under a long note: it ends where the next begins, with the click and without") {
    for (const bool click : {false, true}) {
      INFO("click ", click);
      P p({steps("1800" + times("-800", 3) + "h800" + times("-800", 3))});
      if (click) p.click("start", 0.05);
      p.e.until(1.0);
      p.e.on(60, 1.0);
      p.e.on(67, 1.0);
      p.e.until(1.3);
      p.song(R"("tempo":80)");
      p.e.until(3.2);
      p.song(R"("tempo":150)");
      p.e.until(6);
      const auto n = on(), f = t14::callsOf('F');
      REQUIRE(n.size() >= 4);
      for (std::size_t i = 1; i < n.size(); ++i) {
        INFO("note ", i);
        CHECK(std::llabs(f[i - 1].frame - n[i].frame) <= 2);
        CHECK(f[i - 1].note == n[i - 1].note);
      }
      p.e.off(60, 6);
      p.e.off(67, 6);
      p.e.until(6.5);
      CHECK(ringing().empty());
    }
  }

  TEST_CASE("a hand that comes while a long note should sound plays it now, not a bar later") {
    P p({steps("1800" + times("-800", 7) + "h800" + times("-800", 7))});
    std::vector<double> bars;
    dynamic_cast<rig::ClickServiceImpl *>(p.e.model().service<rig::ClickService>())
        ->setTickObserver([&](double t, rig::click::TickKind k) {
          if (k == rig::click::TickKind::Accent) bars.push_back(t);
        });
    p.click("start", 0.05);
    p.e.until(3.0);
    REQUIRE(bars.size() >= 2);
    p.e.on(60, bars[1] + 0.95);
    p.e.on(67, bars[1] + 0.95);
    p.e.until(bars[1] + 2.5);
    const auto n = on();
    REQUIRE(n.size() == 2);
    CHECK(n[0].note == 67);  // the second bar's note
    CHECK(near(n[0].frame, bars[1] + 0.95 + kGather));
    CHECK(n[1].note == 60);
    CHECK(near(n[1].frame, bars[1] + 2.0));
  }

  TEST_CASE("other meters: the pattern starts with the bar; dotted steps run over the bar lines") {
    std::string s;
    for (int i = 0; i < 8; ++i) s += "1" + std::to_string(20 + 8 * i) + "5";
    auto places = [&](const std::string &song, const char *rate) {
      P p({steps(s, R"(,"arpRate":")" + std::string(rate) + "\"")}, song);
      p.e.on(60, 0.1);
      p.e.until(6);
      V v;
      for (const auto &c : on()) v.push_back(static_cast<int>(std::lround(((c.a / (100 / 127.0) - 0.4) / 0.0075 - 20) / 8)));
      v.resize(14);
      return v;
    };
    CHECK(places(R"("tempo":120,"timeSig":"3/4")", "1/8") == V{0, 1, 2, 3, 4, 5, 0, 1, 2, 3, 4, 5, 0, 1});
    CHECK(places(R"("tempo":120,"timeSig":"6/8")", "1/8") == V{0, 1, 2, 3, 4, 5, 0, 1, 2, 3, 4, 5, 0, 1});
    CHECK(places(R"("tempo":120,"timeSig":"3/4")", "1/16") == V{0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 0, 1});
    CHECK(places(R"("tempo":120)", "1/8d") == V{0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5});
  }

  TEST_CASE("swing moves every second step, at the most onto the triplet; the notes still meet") {
    P p({steps(times("1800" "h800", 4), R"(,"arpSwing":1)")});
    p.e.on(60, 0.1);
    p.e.on(67, 0.1);
    p.e.until(3);
    const auto n = on(), f = t14::callsOf('F');
    REQUIRE(n.size() >= 10);
    for (std::size_t i = 0; i < 10; ++i) {
      CHECK(near(n[i].frame, 0.1 + kGather + 0.25 * static_cast<double>(i) + (i % 2 ? 0.25 / 3 : 0)));
      if (i) CHECK(std::llabs(f[i - 1].frame - n[i].frame) <= 1);
    }
  }

  TEST_CASE("Feel: the bar's first beat exact, the rest within 20 ms and never adding up; no two steps alike; repeats") {
    std::vector<std::pair<std::int64_t, double>> first;
    for (int run = 0; run < 2; ++run) {
      P p({steps(times("a807", 8), R"(,"arpFeel":0.5)")});
      for (int n : {60, 64, 67}) p.e.on(n, 0.1);
      p.e.until(33);
      std::vector<std::pair<std::int64_t, double>> low;
      for (const auto &c : on())
        if (c.note == 60) low.push_back({c.frame, c.a});
      REQUIRE(low.size() >= 128);
      double most = 0;
      std::set<double> strengths;
      for (std::size_t i = 0; i < 128; ++i) {
        const double off = static_cast<double>(low[i].first) / kSR - (0.1 + kGather + 0.25 * static_cast<double>(i));
        if (i % 8 == 0) CHECK(std::fabs(off) < 1.5 / kSR);
        most = std::max(most, std::fabs(off));
        strengths.insert(low[i].second);
      }
      CHECK(most > 0.002);
      CHECK(most < 0.02);
      CHECK(strengths.size() > 100);
      if (run) CHECK(low == first);
      first = low;
      for (int n : {60, 64, 67}) p.e.off(n, 33);
      p.e.until(34);
      CHECK(ringing().empty());
    }
  }

  TEST_CASE("PANIC, Fade out, off, another song, the keys: nothing hangs") {
    const std::string tied = "a800" + times("-800", 15);
    for (int how = 0; how < 5; ++how) {
      INFO("how ", how);
      P p({steps(tied, how == 4 ? R"(,"arpFeel":0.5)" : "")});
      for (int n : {60, 64, 67}) p.e.on(n, 0.1);
      p.e.until(1);
      if (how == 0) p.play("panic", 1.05);
      if (how == 1) p.e.call(R"({"v":1,"id":23,"op":"play","e":"fade","seconds":0.5,"when":1.05})");
      if (how == 2) {
        p.e.set("slots.0.arp", "\"off\"", 1.05);  // the keys still down go on as notes
        p.e.until(1.3);
        CHECK(ringing().size() == 3);
      }
      if (how == 3) {
        REQUIRE(p.e.use(patch({slot("test", "sine", 1)}), 1.05));
        p.e.until(3.0);  // it sounds on on its own instrument, round and round
        CHECK(ringing().size() == 3);
      }
      for (int n : {60, 64, 67}) p.e.off(n, 3.1);
      p.e.until(4);
      CHECK(ringing().empty());
      CHECK(p.idle());
    }
  }

  TEST_CASE("the click starts and stops, the pattern and its speed change under a long note: it ends, and on time") {
    P p({steps("1800" + times("-800", 15))});
    p.e.on(60, 0.1);
    p.e.until(1);
    p.click("start", 1.0);
    p.e.until(2.2);
    p.e.set("slots.0.steps", "\"" + times("1805", 8) + "\"", 2.2);
    p.e.until(3);
    CHECK(on().size() >= 3);
    p.e.set("slots.0.arpRate", "\"1/16\"", 3);
    p.click("stop", 3.3);
    p.e.until(4);
    p.e.set("slots.0.arp", "\"up\"", 4);
    p.e.until(5);
    p.e.off(60, 5);
    p.e.until(6);
    CHECK(ringing().empty());
    CHECK(p.idle());
  }

  TEST_CASE("Easy Chord feeds it; transpose, octave and range are the place's") {
    P p({steps("1807" "h807" "a807" "o807" "1807" "h807" "a807" "o807",
               R"(,"chord":"triad","octave":1,"transpose":2,"lowNote":60,"highNote":72)")});
    p.song(R"("key":{"pc":0,"minor":false})");
    p.e.on(50, 0.05);
    p.e.on(60, 0.1);
    p.e.until(1.05);
    CHECK(notes() == V{69, 78, 69, 74, 78, 81});  // G3 C4 E4 up an octave and a tone
  }

  TEST_CASE("the key note: held under every chord, struck again only when every key was up; the pedal; the key") {
    P p({probe(R"("keyNote":true,"mono":"lowest")")});
    p.song(R"("key":{"pc":2,"minor":false})");
    p.e.on(62, 0.1, 80);
    p.e.on(66, 0.11, 90);
    p.e.on(67, 0.5);
    p.e.off(62, 0.55);
    p.e.off(66, 0.56);
    p.e.pedal(true, 0.8);
    p.e.off(67, 0.9);
    p.e.on(69, 1.2);
    p.e.until(1.3);
    CHECK(notes() == V{38});
    CHECK(on()[0].vel == 80);
    CHECK(notes('F').empty());
    p.e.pedal(false, 1.4);
    p.e.until(1.5);
    CHECK(ringing() == std::set<int>{38});  // the 69 holds it
    p.e.off(69, 1.6);
    p.e.until(1.7);
    CHECK(ringing().empty());
    CHECK(p.idle());
    t14::clear();
    p.e.on(60, 2);
    p.song(R"("key":{"pc":7,"minor":false})");
    p.e.until(2.1);
    p.e.on(64, 2.2);  // a new key of the song: from the next chord
    p.e.until(2.3);
    CHECK(notes() == V{38, 43});
    p.e.off(60, 2.4);
    p.e.off(64, 2.4);
    p.e.until(2.5);
    CHECK(ringing().empty());
  }

  TEST_CASE("the key note under a pattern: it alone, with its octave; without a key the lowest note") {
    P p({steps("1807" "h807" "o807" "a807" "1807" "h807" "o807" "a807", R"(,"keyNote":true)"), probe(R"("keyNote":true)")});
    p.e.on(64, 0.1);
    p.e.on(60, 0.1);
    p.e.until(0.2);
    CHECK(notes('N', 1) == V{64, 60});  // no key: as Voices "Lowest note"
    p.e.off(64, 0.3);
    p.e.off(60, 0.3);
    p.e.until(0.5);
    p.song(R"("key":{"pc":9,"minor":true})");
    t14::clear();
    for (int n : {60, 64, 69}) p.e.on(n, 1);
    p.e.until(1.95);
    CHECK(notes('N', 0) == V{45, 45, 57, 45});
    CHECK(notes('N', 1) == V{45});
  }

  TEST_CASE("the work is bounded, at any rate and tempo") {
    for (const double bpm : {60.0, 72.0, 93.75, 187.5})
      for (const char *rate : {"1/4", "1/8", "1/8t", "1/16", "1/8d"})
        for (const bool click : {false, true}) {
          P p({steps(times("a807" "1807" "-800" ".807", 4), R"(,"arpSwing":1,"arpFeel":1,"arpRate":")" + std::string(rate) + "\"")},
              "\"tempo\":" + Eng::num(bpm));
          if (click) p.click("start", 0.1);
          p.e.on(60, 0.3);
          p.e.until(4);
          const double step = 60 / bpm * (std::strcmp(rate, "1/4") == 0 ? 1 : std::strcmp(rate, "1/8") == 0 ? 0.5
                                          : std::strcmp(rate, "1/8t") == 0 ? 1 / 3.0 : std::strcmp(rate, "1/16") == 0 ? 0.25 : 0.75);
          CHECK(static_cast<double>(p.e.model().perform().noteFx().pumps()) <= 4 / step + 6);
          CHECK(on().size() >= 2);
        }
  }

  TEST_CASE("fuzz: nothing hangs, nothing doubled, nothing plays on") {
    std::mt19937 rng(106);
    auto pick = [&](int n) { return static_cast<int>(rng() % static_cast<unsigned>(n)); };
    auto pattern = [&] {
      std::string s;
      const int n = 8 << pick(3);
      for (int i = 0; i < n; ++i) {
        s += "123hao.---"[pick(10)];
        s += std::to_string(10 + pick(90)) + std::to_string(pick(10));
      }
      return s;
    };
    const char *arps[] = {"off", "up", "steps", "steps", "steps", "piano"};
    const char *rates[] = {"1/4", "1/8", "1/8t", "1/16", "1/8d"};
    const char *sigs[] = {"4/4", "3/4", "6/8", "5/4"};
    for (int round = 0; round < 16; ++round) {
      INFO("round ", round);
      P p({steps(pattern()), steps(pattern(), R"(,"arpFeel":1,"arpSwing":0.6,"chord":"open")"),
           steps(pattern(), R"(,"arpFeel":0.5,"keyNote":true)"), probe(R"("keyNote":true)")});
      p.song(R"("key":{"pc":4,"minor":false})");
      double t = 0.02;
      std::set<int> down;
      for (int i = 0; i < 400; ++i) {
        t += pick(60) / 1000.0;
        p.e.until(std::max(0.0, t - (pick(3) ? 0 : 0.05)));
        const int k = pick(28), n = 48 + pick(24);
        const std::string s = "slots." + std::to_string(pick(4)) + ".";
        if (k < 9) p.e.on(n, t), down.insert(n);
        else if (k < 16) {
          if (!down.empty()) {
            auto it = std::next(down.begin(), pick(static_cast<int>(down.size())));
            p.e.off(*it, t);
            down.erase(it);
          }
        } else if (k < 18) p.e.pedal(pick(2) != 0, t);
        else if (k == 18) p.e.set(s + "arp", "\"" + std::string(arps[pick(6)]) + "\"", t);
        else if (k == 19) p.e.set(s + "steps", "\"" + pattern() + "\"", t);
        else if (k == 20) p.e.set(s + "arpRate", "\"" + std::string(rates[pick(5)]) + "\"", t);
        else if (k == 21) p.song(R"("tempo":)" + std::to_string(50 + pick(150)));
        else if (k == 22) p.click(pick(2) ? "start" : "stop", t);
        else if (k == 23) p.e.set(s + "keyNote", pick(2) ? "true" : "false", t);
        else if (k == 24) p.song(R"("timeSig":")" + std::string(sigs[pick(4)]) + "\"");
        else if (k == 25) p.song(R"("key":{"pc":)" + std::to_string(pick(12)) + R"(,"minor":false})");
        else if (k == 26 && pick(6) == 0) p.play("panic", t), down.clear();
        else if (pick(4) == 0)
          p.e.use(patch({steps(pattern(), R"(,"params":{"a":)" + std::to_string(i) + "}"), steps(pattern()), probe(),
                         probe(R"("keyNote":true)")}), t);
      }
      t += 0.1;
      for (int n : down) p.e.off(n, t);
      p.e.pedal(false, t);
      p.e.until(t + 0.6);
      CHECK(p.idle());
      std::map<int, int> open;
      for (const auto &c : t14::calls()) {
        const bool late = c.op == 'N' && c.frame > fr(t + 0.02);
        CHECK_FALSE(late);
        if (c.op == 'N') open[c.channel * 1000 + c.note] = 1;
        if (c.op == 'L') open[c.channel * 1000 + c.note] = 0, open[c.channel * 1000 + c.note2] = 1;  // the Bass place's mono line
        if (c.op == 'F' || c.op == 'D') open[c.channel * 1000 + c.note] = 0;
        if (c.op == 'A' || c.op == 'K')
          for (auto &[n, o] : open) o = 0;
      }
      for (const auto &[n, o] : open) {
        INFO("note ", n);
        CHECK(o == 0);
      }
    }
  }
}
