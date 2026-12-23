// ATTACK (D73): the level of a plugin's own notes (`play {e:'level'}`, plugin API 1.3 play.level), through the bridge on
// an offline engine: what the player plays never moves, held notes follow sample by sample, a session that ends lets its
// notes go at the level they have, and nothing changes while no plugin has turned itself down.
#include <cmath>
#include <cstring>
#include <string>
#include <vector>

#include "inst/source_level.h"
#include "test_pad_util.h"

namespace {

using padtest::pad;
using padtest::PadApp;
using t13::kSR;

struct E : t13::Eng {
  explicit E(const PadApp &a, const std::vector<std::string> &slots, const char *tap = "slot0.pan")
      : t13::Eng(true, kSR, a.dir.generic_string()) {
    REQUIRE(use(t13::patch(slots)));
    REQUIRE(rig_test_tap(e, tap) == RIG_OK);
  }
  void note(const char *ev, int n, double when, const std::string &from, int vel = 127) {
    call(std::string(R"({"v":1,"op":"play","e":")") + ev + R"(","n":)" + std::to_string(n) + ",\"vel\":" +
         std::to_string(vel) + ",\"when\":" + num(when) + ",\"from\":" + from + "}");
  }
  void plug(const char *ev, int n, double when) { note(ev, n, when, R"({"port":"@plugin:org.example.a"})"); }
  void plugAt(const char *ev, int n, int place, double when) {
    note(ev, n, when, R"({"port":"@plugin:org.example.a#)" + std::to_string(place) + R"(","slot":)" +
         std::to_string(place) + "}");
  }
  void player(const char *ev, int n, double when) { note(ev, n, when, R"({"port":"in-1","keyboard":"FP-10"})"); }
  std::string level(double v, double secs, double when, const std::string &more = "") {
    return call(R"({"v":1,"op":"play","id":31,"e":"level","level":)" + num(v) + ",\"seconds\":" + num(secs) +
                ",\"when\":" + num(when) + more + "}");
  }
  void over(double when) { call(R"({"v":1,"op":"play","e":"level","when":)" + num(when) + "}"); }
};

double ramp(double t, double t0, double secs, double from, double to) {
  const double x = (t - t0) / secs;
  return x <= 0 ? from : x >= 1 ? to : from + (to - from) * (1 - std::cos(M_PI * x)) / 2;
}
double at(const std::vector<float> &d, double t, double win = 0.02) {
  return t13::rms(d, t, t + win);
}
/** The largest second difference over [a, b): a step or a tick in a sine shows here first. */
double kink(const std::vector<float> &d, double a, double b) {
  double m = 0;
  for (auto i = static_cast<std::size_t>(a * kSR) + 2; i < static_cast<std::size_t>(b * kSR); ++i)
    m = std::max(m, std::fabs(static_cast<double>(d[i]) - 2.0 * d[i - 1] + d[i - 2]));
  return m;
}
bool same(const std::vector<float> &a, const std::vector<float> &b, double from = 0) {
  const auto i = static_cast<std::size_t>(from * kSR);
  return a.size() == b.size() && std::memcmp(a.data() + i, b.data() + i, (a.size() - i) * sizeof(float)) == 0;
}

}  // namespace

TEST_SUITE("pluginlevel") {
  TEST_CASE("held notes follow the level sample by sample; the player's on the same place never move") {
    PadApp app;
    const std::vector<std::string> one = {pad()};
    E both(app, one), mine(app, one), its(app, one);
    for (E *e : {&both, &its}) {
      e->plug("on", 60, 0.1);
      e->plug("on", 72, 3.0);  // a new note starts at the level of now
    }
    for (E *e : {&both, &mine}) {
      e->player("on", 67, 0.5);
      e->player("off", 67, 2.0);
    }
    const double t0 = 1 + 45 / kSR;  // inside a quantum
    CHECK(rigtest::contains(both.level(0.25, 2, t0), "\"ok\":true"));
    both.level(1.5, 1, 4);
    const long before = rigtest::g_rtAllocs;
    for (E *e : {&both, &mine, &its}) e->until(6);
    CHECK(rigtest::g_rtAllocs == before);
    double w = 0;
    for (std::size_t i = 0; i < both.L.size(); ++i) {
      const double t = static_cast<double>(i) / kSR;
      const double g = t < 4 ? ramp(t, t0, 2, 1, 0.25) : ramp(t, 4, 1, 0.25, 1.5);
      w = std::max(w, std::fabs(both.L[i] - (mine.L[i] + its.L[i] * g)));
    }
    INFO("worst ", w);
    CHECK(w < 1e-6);
    CHECK(at(its.L, 3.5) > 0.1);
  }

  TEST_CASE("at rest nothing is split: a plugin's note, and a level of 1, render as the player's do, bit for bit") {
    PadApp app;
    for (const std::string &s : {pad(), t13::slot("synth", "warm-pad"), t13::slot("organ", "gospel")}) {
      E a(app, {s}), b(app, {s}), c(app, {s});
      a.player("on", 60, 0.1);
      b.plug("on", 60, 0.1);
      c.plug("on", 60, 0.1);
      c.level(1, 2, 0.5);
      for (E *e : {&a, &b, &c}) e->until(1.5);
      INFO(s);
      CHECK(at(a.L, 1.2) > 1e-4);
      CHECK(same(a.L, b.L));
      CHECK(same(a.L, c.L));
    }
    E a(app, {pad()});
    CHECK(rigtest::contains(a.call(R"({"v":1,"op":"hello","protocol":1,"id":1})"), "\"noteLevel\""));
    CHECK(rigtest::contains(a.level(0.5, 1, 0.1, R"(,"slot":16)"), "\"ok\":false"));
  }

  TEST_CASE("every kind of instrument follows it: level 0 is silence, and back up it plays again") {
    PadApp app;
    for (const char *s : {"synth:warm-pad", "synth:glass-pad", "synth:strings", "synth:sub-bass", "synth:soft-keys",
                          "synth:bell", "synth:drone-osc", "synth:supersaw-pad", "synth:juno-pad", "synth:shimmer-pad",
                          "synth:dx-epiano", "synth:pluck", "synth:poly-stab", "synth:analog-brass",
                          "synth:square-lead", "synth:808-sub", "synth:synth-bass", "organ:gospel", "organ:soft-pad",
                          "organ:full", "organ:church"}) {
      const std::string k(s);
      const std::size_t c = k.find(':');
      const std::string slot = t13::slot(k.substr(0, c), k.substr(c + 1));
      E x(app, {slot}), ref(app, {slot});
      x.level(0, 0.05, 0.01);
      for (E *e : {&x, &ref}) {
        e->plug("on", 60, 0.1);
        e->plug("on", 64, 0.6);
      }
      x.level(1, 0.2, 1.0);
      for (E *e : {&x, &ref}) {
        e->plug("on", 67, 1.4);
        e->until(1.8);
      }
      INFO(k, " ref ", at(ref.L, 0.65, 0.2), " silent ", t13::rms(x.L, 0.1, 0.95));
      CHECK(at(ref.L, 0.65, 0.2) > 1e-5);
      CHECK(t13::rms(x.L, 0.1, 0.95) < 1e-6);
      CHECK(at(x.L, 1.45, 0.3) > 1e-5);
    }
  }

  TEST_CASE("the session is over: notes leave at the level they have; the next one, once they are gone, is at 1") {
    PadApp app;
    const std::vector<std::string> s = {pad(R"("release":2)")};
    E x(app, s), ref(app, s);
    x.level(0.2, 0.05, 0.05);
    for (E *e : {&x, &ref}) {
      e->plug("on", 60, 0.2);
      e->plug("off", 60, 1);
    }
    x.over(1);
    for (E *e : {&x, &ref}) {
      e->plug("on", 60, 5);
      e->until(6);
    }
    double w = 0;
    for (auto i = static_cast<std::size_t>(0.2 * kSR); i < static_cast<std::size_t>(4 * kSR); ++i)
      w = std::max(w, std::fabs(x.L[i] - 0.2 * ref.L[i]));
    CHECK(w < 1e-6);
    CHECK(std::memcmp(x.L.data() + static_cast<long>(5 * kSR), ref.L.data() + static_cast<long>(5 * kSR),
                      static_cast<std::size_t>(0.9 * kSR) * sizeof(float)) == 0);
    // a new session's note while they still ring: up to 1 in a second, no step
    E y(app, s);
    y.level(0.2, 0.05, 0.05);
    y.plug("on", 60, 0.2);
    y.over(1);
    y.plug("on", 72, 1.5);
    y.until(3);
    CHECK(at(y.L, 1.4) == doctest::Approx(0.2 * at(ref.L, 0.9)).epsilon(0.02));
    CHECK(kink(y.L, 1.4, 1.6) < 1.5 * kink(ref.L, 0.5, 0.9));
    CHECK(at(y.L, 2.7) == doctest::Approx(std::sqrt(2.0) * at(ref.L, 0.9)).epsilon(0.03));
  }

  TEST_CASE("AFTERGLOW (D97): `room` sends more of a plugin's notes to the Room, never more of the player's") {
    PadApp app;
    const std::vector<std::string> one = {pad()};
    CHECK(rigtest::contains(E(app, one).call(R"({"v":1,"op":"hello","protocol":1,"id":1})"), "\"noteRoom\""));
    // what reaches the Room: the place's own send, and with `room` 0.5 half of the plugin's signal on top
    E dry(app, one), its(app, one, "fx.reverb.output"), more(app, one, "fx.reverb.output");
    more.level(1, 0.05, 0.05, R"(,"room":0.5)");
    for (E *e : {&dry, &its, &more}) {
      e->plug("on", 60, 0.2);
      e->until(1.5);
    }
    const double extra = t13::rms(more.L, 1, 1.4) - t13::rms(its.L, 1, 1.4);
    CHECK(extra > 0.2 * t13::rms(dry.L, 1, 1.4));
    CHECK(extra < 0.8 * t13::rms(dry.L, 1, 1.4));
    // the player's note on the same place: bit for bit as without it; and the dry sound of the plugin's doesn't move
    E pl(app, one, "fx.reverb.output"), plRoom(app, one, "fx.reverb.output"), dryRoom(app, one);
    plRoom.level(1, 0.05, 0.05, R"(,"room":1)");
    dryRoom.level(1, 0.05, 0.05, R"(,"room":1)");
    for (E *e : {&pl, &plRoom}) {
      e->player("on", 60, 0.2);
      e->until(1.2);
    }
    dryRoom.plug("on", 60, 0.2);
    dryRoom.until(1.5);
    CHECK(same(pl.L, plRoom.L));
    CHECK(same(dry.L, dryRoom.L));
    // no step on its way, and the session's end takes it along
    E y(app, one, "fx.reverb.output"), z(app, one, "fx.reverb.output");
    y.plug("on", 60, 0.2);
    y.level(1, 0.5, 0.8, R"(,"room":1)");
    y.over(1.6);
    y.plug("off", 60, 1.6);
    y.plug("on", 60, 5);
    z.plug("on", 60, 5);
    for (E *e : {&y, &z}) e->until(6);
    CHECK(kink(y.L, 0.78, 1.4) < 2.5 * kink(y.L, 1.4, 1.55));
    CHECK(at(y.L, 5.8) == doctest::Approx(at(z.L, 5.8)).epsilon(0.01));
  }

  TEST_CASE("PANIC and the end of a Fade out put it back to 1 by themselves") {
    PadApp app;
    for (const char *stop : {R"({"v":1,"op":"play","e":"panic","when":1})",
                             R"({"v":1,"op":"play","e":"fade","seconds":0.5,"when":1})"}) {
      E x(app, {pad()}), ref(app, {pad()});
      x.level(0.1, 0.05, 0.05);
      for (E *e : {&x, &ref}) {
        e->plug("on", 60, 0.2);
        e->call(stop);
        e->until(2.5);
        e->call(R"({"v":1,"op":"play","e":"off","n":60,"from":{"port":"@plugin:org.example.a"}})");
        e->plug("on", 60, 3);
        e->until(4);
      }
      CHECK(at(ref.L, 3.5) > 0.1);
      CHECK(at(x.L, 3.5) == doctest::Approx(at(ref.L, 3.5)).epsilon(1e-6));
    }
  }

  TEST_CASE("one place or all: a level on place 2 leaves place 1, a placed and an unplaced note both follow theirs") {
    PadApp app;
    for (const bool all : {false, true}) {
      E a(app, {pad(), pad()}, "slot0.pan"), b(app, {pad(), pad()}, "slot1.pan");
      for (E *e : {&a, &b}) {
        e->plug("on", 60, 0.1);
        e->plugAt("on", 72, 1, 0.1);
        e->level(0, 0.1, 0.5, all ? "" : R"(,"slot":1)");
        e->until(1);
      }
      CHECK((at(a.L, 0.8) < 1e-7) == all);
      CHECK(at(b.L, 0.8) < 1e-7);
      CHECK(at(b.L, 0.3) > 0.1);
    }
  }

  TEST_CASE("the player presses a key the plugin holds: the voice is the player's, up in 30 ms and out of its reach") {
    PadApp app;
    for (const std::string &s : {pad(), pad(R"("mono":"lowest")")}) {
      E x(app, {s}), ref(app, {s});
      for (E *e : {&x, &ref}) {
        e->plug("on", 60, 0.1);
        e->player("on", 60, 1);
      }
      x.level(0.1, 0.05, 0.3);
      x.level(0, 0.5, 2);
      for (E *e : {&x, &ref}) e->until(3);
      CHECK(at(x.L, 0.8) == doctest::Approx(0.1 * at(ref.L, 0.8)).epsilon(0.001));
      CHECK(at(x.L, 1.05) == doctest::Approx(at(ref.L, 1.05)).epsilon(0.001));
      CHECK(at(x.L, 2.8) == doctest::Approx(at(ref.L, 2.8)).epsilon(0.001));
      CHECK(kink(x.L, 0.9, 1.2) < 1.3 * kink(ref.L, 0.9, 1.2));
    }
    // the other way round: a plugin that joins the player's note does not get hold of it
    E y(app, {pad()}), ref(app, {pad()});
    for (E *e : {&y, &ref}) {
      e->player("on", 60, 0.1);
      e->plug("on", 60, 0.5);
    }
    y.level(0, 0.1, 1);
    for (E *e : {&y, &ref}) e->until(2);
    CHECK(same(y.L, ref.L));
  }

  TEST_CASE("a mono line passes from the plugin to the player and back on a legato instrument") {
    PadApp app;
    const std::string s = t13::slot("synth", "warm-pad", 1, R"("mono":"highest","params":{"attack":0.01})");
    E x(app, {s}), ref(app, {s});
    x.level(0, 0.05, 0.05);
    for (E *e : {&x, &ref}) {
      e->plug("on", 60, 0.1);
      e->player("on", 67, 1);    // glides on, now the player's
      e->player("off", 67, 2);  // back to the plugin's
      e->until(3);
    }
    CHECK(at(ref.L, 0.8) > 1e-3);
    CHECK(at(x.L, 0.8, 0.1) < 1e-6);
    CHECK(at(x.L, 1.6, 0.2) > 0.5 * at(ref.L, 1.6, 0.2));
    CHECK(at(x.L, 2.5, 0.1) < 1e-6);
  }

  TEST_CASE("an instrument that comes later (a change of sound) starts at the level of now; the old one goes on") {
    PadApp app;
    E x(app, {pad()});
    x.plug("on", 60, 0.1);
    x.level(0.1, 4, 0.5);
    x.until(1.5);
    REQUIRE(x.use(t13::patch({pad(R"("params":{"release":0.5})")})));
    x.plug("on", 72, 3);
    x.until(3.6);
    x.plug("on", 74, 5);
    x.until(6);
    E ref(app, {pad(R"("params":{"release":0.5})")});
    ref.plug("on", 72, 3);
    ref.until(3.6);
    CHECK(at(x.L, 3.4) == doctest::Approx(ramp(3.41, 0.5, 4, 1, 0.1) * at(ref.L, 3.4)).epsilon(0.02));
    CHECK(at(x.L, 5.8) < 0.2);
  }

  TEST_CASE("cut: a slow low-pass on the same notes; it sweeps without a tick and is gone when open again") {
    PadApp app;
    E x(app, {pad()}), ref(app, {pad()});
    for (E *e : {&x, &ref}) e->plug("on", 84, 0.1);  // 1764 Hz, 2.7 s long
    x.level(1, 0.2, 0.4, R"(,"cut":1000)");
    x.level(1, 0.05, 1.3, R"(,"cut":20000)");
    for (E *e : {&x, &ref}) e->until(2.4);
    REQUIRE(at(ref.L, 2.3) > 0.1);
    const double down = 20 * std::log10(at(x.L, 1.2) / at(ref.L, 1.2));
    INFO("down ", down, " kink ", kink(x.L, 0.35, 1.6), " plain ", kink(ref.L, 0.35, 1.6));
    CHECK(down == doctest::Approx(-10.3).epsilon(0.02));  // 12 dB an octave
    CHECK(kink(x.L, 0.35, 1.6) < 1.1 * kink(ref.L, 0.35, 1.6));
    CHECK(same(x.L, ref.L, 1.6));
  }

  // LEAN (D94): left and right are filtered side by side, and a filter at rest is skipped; the third bus still goes sample by
  // sample, so the same sound in all three must come out as the same bits
  TEST_CASE("the cut's three buses give the same bits for the same sound, also after silence") {
    using rig::inst::SourceLevel;
    struct Tags final : rig::inst::VoiceTags {
      void retag(int, bool) override {}
      bool anyTagged() const override { return true; }
    } tags;
    constexpr std::size_t kN = 128;
    SourceLevel lv;
    double t = 0;
    bool same = true, sounded = false;
    for (int q = 0; q < 3000; ++q, t += kN / 48000.0) {
      if (q == 2) lv.moveFromNow(0.5, 1, 1500, t);
      if (q == 1500) lv.moveFromNow(1, 0.5, 20000, t);  // open again: the filter goes out and then does nothing
      if (q == 2200) lv.moveFromNow(0.8, 0.5, 900, t);
      lv.begin(t, 48000, kN, &tags);
      float b[3][kN] = {};
      if (q % 900 < 300)  // sound, then long enough silence for the filter to be empty
        lv.voice(1, 1, kN, b[0], b[1], b[2], 1, [&](float *l, float *r, float *x) {
          for (std::size_t i = 0; i < kN; ++i) {
            const float v = std::sin(static_cast<float>(q * static_cast<int>(kN) + static_cast<int>(i)) * 0.11f);
            l[i] += v, r[i] += v, x[i] += v;
          }
        });
      lv.end(kN, b[0], b[1], b[2]);
      same = same && std::memcmp(b[0], b[2], sizeof b[0]) == 0 && std::memcmp(b[1], b[2], sizeof b[1]) == 0;
      sounded = sounded || b[2][64] != 0;
    }
    CHECK(same);
    CHECK(sounded);
  }
}
