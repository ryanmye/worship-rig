// SURROUND (2.5, D75): a plugin's music around the listener (src/surround). The head table against the measured data, one
// place (its directions, its level, its moves), the field's pairs, and the engine: Off is bit for bit what it was, the
// player's notes never move, and nothing that starts, moves, stops or changes mode clicks.
#include <algorithm>
#include <cmath>
#include <complex>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

#include "num/prng.h"
#include "surround/field.h"
#include "test_pad_util.h"

using namespace rig::surround;

namespace {

struct Reference {
  int az, el;
  float lag;         // us, + = the left ear later
  float level[34];   // dB, 17 third octaves from 250 Hz: left, then right
};
constexpr Reference kReference[] = {
#include "surround_reference.inc"
};

/** Power of h in a third octave round fc, dB. */
double band(const std::vector<double> &h, double fc, double sr) {
  double sum = 0;
  constexpr int kPoints = 24;
  for (int k = 0; k < kPoints; ++k) {
    const double f = fc / 1.122 + (fc * 1.122 - fc / 1.122) * (k + 0.5) / kPoints;
    std::complex<double> z = 0;
    for (std::size_t i = 0; i < h.size(); ++i) z += h[i] * std::polar(1.0, -2 * M_PI * f * double(i) / sr);
    sum += std::norm(z);
  }
  return 10 * std::log10(sum / kPoints + 1e-30);
}
double third(int k) { return 250 * std::pow(2.0, k / 3.0); }

/** How much later (us) `b` comes than `a`: the peak of their cross-correlation below about 1.4 kHz. */
double lag(const std::vector<double> &a, const std::vector<double> &b, double sr) {
  const auto low = [&](std::vector<double> x) {
    const double c = 1 - std::pow(0.83, 48000 / sr);
    double z = 0, y = 0;
    for (double &v : x) z += c * (v - z), y += c * (z - y), v = y;
    return x;
  };
  const std::vector<double> x = low(a), y = low(b);
  const int most = int(0.0011 * sr);
  std::vector<double> c;
  for (int d = -most; d <= most; ++d) {
    double s = 0;
    for (int i = std::max(0, -d); i < int(x.size()) - std::max(0, d); ++i) s += x[std::size_t(i)] * y[std::size_t(i + d)];
    c.push_back(s);
  }
  const auto i = std::size_t(std::max_element(c.begin(), c.end()) - c.begin());
  double at = double(i) - most;
  if (i > 0 && i + 1 < c.size()) at += 0.5 * (c[i - 1] - c[i + 1]) / (c[i - 1] - 2 * c[i] + c[i + 1]);
  return at / sr * 1e6;
}

std::vector<float> pink(std::size_t n, std::uint32_t seed) {
  rig::Mulberry32 r(seed);
  std::vector<float> x(n);
  double b0 = 0, b1 = 0, b2 = 0;
  for (float &v : x) {
    const double w = r.next() * 2 - 1;
    b0 = 0.99765 * b0 + w * 0.0990460;
    b1 = 0.96300 * b1 + w * 0.2965164;
    b2 = 0.57000 * b2 + w * 1.0526913;
    v = float(0.05 * (b0 + b1 + b2 + w * 0.1848));
  }
  return x;
}

/** One Placer fed by hand. `at(t)` the position, `mix(q)` the mode's shares. */
template <class At, class MixAt>
std::vector<std::vector<float>> place(const std::vector<float> &l, const std::vector<float> &r, double sr, At at,
                                      MixAt mix) {
  static std::vector<std::pair<double, std::shared_ptr<HeadTable>>> tables;
  std::shared_ptr<HeadTable> t;
  for (auto &x : tables)
    if (x.first == sr) t = x.second;
  if (!t) tables.push_back({sr, t = std::make_shared<HeadTable>(sr)});
  auto p = std::make_unique<Placer>();
  p->reset(clampPos(at(0.0)));
  std::vector<std::vector<float>> out(2, std::vector<float>(l.size()));
  for (std::size_t i = 0; i + rig::kQ <= l.size(); i += rig::kQ) {
    const float *const in[2] = {l.data() + i, r.data() + i};
    float *const o[2] = {out[0].data() + i, out[1].data() + i};
    p->process(in, clampPos(at(double(i) / sr)), 1, 1, mix(i / rig::kQ), *t, sr, o);
  }
  return out;
}
Mix only(Mode m) {
  Mix x;
  (m == Mode::Headphones ? x.head0 : x.speak0) = 1;
  (m == Mode::Headphones ? x.head1 : x.speak1) = 1;
  return x;
}
double power(const std::vector<float> &x, std::size_t a = 0, std::size_t b = SIZE_MAX) {
  double s = 0;
  b = std::min(b, x.size());
  for (std::size_t i = a; i < b; ++i) s += double(x[i]) * double(x[i]);
  return s / double(b - a);
}
double db(double p) { return 10 * std::log10(p + 1e-30); }

// ---- the engine --------------------------------------------------------------------------------------------------------

using padtest::pad;
using padtest::PadApp;
using t13::kSR;

struct E : t13::Eng {
  explicit E(const PadApp &a, const std::vector<std::string> &slots) : t13::Eng(true, kSR, a.dir.generic_string()) {
    REQUIRE(use(t13::patch(slots)));
  }
  std::string mode(const char *m) {
    return call(std::string(R"({"v":1,"op":"config","id":8,"surround":")") + m + "\"}");
  }
  std::string spot(int i, double az, double secs = 0, double width = 16, double dist = 6, double el = 0) {
    return call(R"({"v":1,"op":"play","id":9,"e":"spot","spot":)" + std::to_string(i) + ",\"pos\":{\"az\":" + num(az) +
                ",\"el\":" + num(el) + ",\"dist\":" + num(dist) + ",\"width\":" + num(width) + "},\"seconds\":" +
                num(secs) + "}");
  }
  /** A plugin's note at `place`, in `spot` (-1: none). */
  void plug(const char *ev, int n, double when, int spot = -1, int place = 0) {
    call(std::string(R"({"v":1,"op":"play","e":")") + ev + R"(","n":)" + std::to_string(n) + ",\"vel\":127,\"when\":" +
         num(when) + (spot >= 0 ? ",\"spot\":" + std::to_string(spot) : "") +
         R"(,"from":{"port":"@plugin:org.example.a#)" + std::to_string(place) + R"(","slot":)" + std::to_string(place) +
         "}}");
  }
  void player(const char *ev, int n, double when) {
    call(std::string(R"({"v":1,"op":"play","e":")") + ev + R"(","n":)" + std::to_string(n) + ",\"vel\":127,\"when\":" +
         num(when) + R"(,"from":{"port":"in-1","keyboard":"FP-10"}})");
  }
};
bool same(const std::vector<float> &a, const std::vector<float> &b, double from = 0) {
  const auto i = static_cast<std::size_t>(from * kSR);
  return a.size() == b.size() && std::memcmp(a.data() + i, b.data() + i, (a.size() - i) * sizeof(float)) == 0;
}
bool same(const E &a, const E &b, double from = 0) { return same(a.L, b.L, from) && same(a.R, b.R, from); }
/** The largest second difference over [a, b) s of both sides: a step or a tick in a sine shows here first. */
double kink(const E &e, double a, double b) {
  double m = 0;
  for (const auto *d : {&e.L, &e.R})
    for (auto i = static_cast<std::size_t>(a * kSR) + 2; i < static_cast<std::size_t>(b * kSR); ++i)
      m = std::max(m, std::fabs(static_cast<double>((*d)[i]) - 2.0 * (*d)[i - 1] + (*d)[i - 2]));
  return m;
}
double level(const E &e, double a, double b) {
  const auto i = std::size_t(a * kSR), j = std::size_t(b * kSR);
  return db(power(e.L, i, j) + power(e.R, i, j));
}
double tilt(const E &e, double a, double b) {  // right against left, dB
  const auto i = std::size_t(a * kSR), j = std::size_t(b * kSR);
  return db(power(e.R, i, j)) - db(power(e.L, i, j));
}

}  // namespace

TEST_SUITE("surround") {
  TEST_CASE("the table: every direction reaches both ears as the measured data says, between its own points too") {
    for (double sr : {48000.0, 44100.0, 96000.0}) {
      const HeadTable t(sr);
      std::vector<double> err;
      double worstLag = 0;
      for (const Reference &ref : kReference) {
        EarFilter ear[2];
        t.filters(ref.az, ref.el, ear[0], ear[1]);
        std::vector<double> h[2];
        for (int e = 0; e < 2; ++e) {
          h[e].assign(std::size_t(kMaxDelay + kFirTaps), 0.0);
          for (int i = 0; i < kFirTaps; ++i) h[e][std::size_t(ear[e].delay + i)] = double(ear[e].h[i]);
          for (int k = 0; k < 17; ++k) err.push_back(std::fabs(band(h[e], third(k), sr) - double(ref.level[e * 17 + k])));
        }
        const double us = lag(h[1], h[0], sr);
        worstLag = std::max(worstLag, std::fabs(us - double(ref.lag)));
      }
      std::sort(err.begin(), err.end());
      double mean = 0;
      for (double e : err) mean += e / double(err.size());
      const double p95 = err[err.size() * 95 / 100];
      MESSAGE("rate ", sr, ": level error mean ", mean, " dB, 95 % ", p95, " dB, worst ", err.back(), " dB; lag within ",
              worstLag, " us");
      CHECK(mean < 0.6);
      CHECK(p95 < 2);
      CHECK(worstLag < 65);  // at one place, 62 degrees; elsewhere under 35
    }
  }

  TEST_CASE("one place: level, time and colour between the ears, through the whole of it") {
    const std::size_t n = 48000 * 6 / rig::kQ * rig::kQ;
    const auto l = pink(n, 1), r = pink(n, 2);
    std::vector<float> click(rig::kQ * 32);
    click[rig::kQ * 4] = 0.5f;
    double worstDiff = 0, worstLag = 0, worstLoud = 0;
    for (const Reference &ref : kReference) {
      const auto at = [&](double) { return Pos{double(ref.az), double(ref.el), 2, 0}; };
      const auto head = [](std::size_t) { return only(Mode::Headphones); };
      const auto i = place(click, click, 48000, at, head);
      const std::vector<double> a(i[0].begin(), i[0].end()), b(i[1].begin(), i[1].end());
      worstLag = std::max(worstLag, std::fabs(lag(b, a, 48000) - double(ref.lag)));
      for (int k = 3; k < 17; ++k)  // from 500 Hz: below, the lows in the middle come in
        worstDiff = std::max(worstDiff, std::fabs(band(b, third(k), 48000) - band(a, third(k), 48000) -
                                                  double(ref.level[17 + k] - ref.level[k])));
      for (Mode m : {Mode::Headphones, Mode::Speakers}) {
        const auto o = place(l, r, 48000, at, [&](std::size_t) { return only(m); });
        const double loud = db(power(o[0], n / 2) + power(o[1], n / 2)) - db(power(l, n / 2) + power(r, n / 2));
        worstLoud = std::max(worstLoud, std::fabs(loud));
      }
    }
    MESSAGE("between the ears: level within ", worstDiff, " dB, lag within ", worstLag, " us; loudness within ", worstLoud,
            " dB");
    CHECK(worstDiff < 5);  // single third octaves, in the notches of the far ear
    CHECK(worstLag < 60);
    CHECK(worstLoud < 0.5);
  }

  TEST_CASE("Off is what it was, bit for bit: with spots, with the unit there, and again after it was on") {
    PadApp app;
    const std::vector<std::string> song = {pad(R"("pan":0.2,"width":0.7)")};
    E plain(app, song), spots(app, song), off(app, song), back(app, song);
    CHECK(rigtest::contains(off.mode("off"), R"("surround":"off")"));
    CHECK(rigtest::contains(back.mode("headphones"), R"("surround":"headphones")"));
    for (E *e : {&spots, &off, &back}) CHECK(rigtest::contains(e->spot(3, -90), "\"ok\":true"));
    for (E *e : {&plain, &spots, &off, &back}) {
      const int s = e == &plain ? -1 : 3;
      e->plug("on", 60, 0.1, s);
      e->plug("on", 67, 0.4, s);
      e->player("on", 55, 0.6);
      e->plug("off", 60, 2.5);
    }
    back.until(1);
    CHECK(rigtest::contains(back.mode("off"), R"("surround":"off")"));
    for (E *e : {&plain, &spots, &off, &back}) e->until(4);
    CHECK(level(plain, 1, 4) > -40);
    CHECK(same(plain, spots));
    CHECK(same(plain, off));
    CHECK_FALSE(same(plain, back));
    CHECK(same(plain, back, 1.2));  // 100 ms to cross, and the filters' own end
  }

  TEST_CASE("a plugin's note comes from its spot, as loud as unplaced; the player's on the same place never moves") {
    PadApp app;
    for (const char *m : {"headphones", "speakers"}) {
      const std::vector<std::string> song = {pad(R"("eq":{"b4":{"on":true,"type":"bell","hz":441,"db":4,"q":1}})")};
      E both(app, song), its(app, song), mine(app, song), dry(app, song);
      for (E *e : {&both, &its}) {
        e->mode(m);
        e->spot(0, 90);
        e->spot(1, -90);
      }
      for (E *e : {&both, &its, &dry}) {
        e->plug("on", 60, 0.1, 0);
        e->plug("off", 60, 1.6);
        e->plug("on", 60, 2.6, 1);
      }
      for (E *e : {&both, &mine}) e->player("on", 67, 0.7);
      const long before = rigtest::g_rtAllocs;
      for (E *e : {&both, &its, &mine, &dry}) e->until(4);
      CHECK(rigtest::g_rtAllocs == before);
      INFO(std::string(m), " tilt ", tilt(its, 0.8, 1.5), " / ", tilt(its, 3, 4), " level ", level(its, 0.8, 1.5), " unplaced ",
           level(dry, 0.8, 1.5));
      CHECK(tilt(its, 0.8, 1.5) > 2);
      CHECK(tilt(its, 3, 4) < -2);
      CHECK(tilt(its, 0.8, 1.5) == doctest::Approx(-tilt(its, 3, 4)).epsilon(0.3));
      // a lone sine and its own reflections beat; "a place and its room" below has the real figure
      CHECK(std::fabs(level(its, 0.8, 1.5) - level(dry, 0.8, 1.5)) < 5);
      double w = 0;
      for (std::size_t i = 0; i < both.L.size(); ++i)
        w = std::max({w, std::fabs(double(both.L[i]) - double(its.L[i]) - double(mine.L[i])),
                      std::fabs(double(both.R[i]) - double(its.R[i]) - double(mine.R[i]))});
      CHECK(w < 1e-6);
    }
  }

  TEST_CASE("no click: a mode that comes and goes, a spot that moves, a note the player takes, a stop, PANIC") {
    PadApp app;
    const std::vector<std::string> song = {pad(R"("release":0.5)")};
    E e(app, song), plain(app, song);  // plain: the same notes, never placed
    e.spot(0, 60);
    e.spot(1, -120, 0, 40);
    const auto both = [&](const auto &f) { f(e), f(plain); };
    both([](E &x) {
      x.plug("on", 48, 0.05, 0);  // the made sample is 11 s long at 60: 22 here
      x.plug("on", 50, 0.05, 1);
      x.until(1);
    });
    const double calm = kink(plain, 0.5, 1);
    double worst = 0;
    const auto until = [&](double t, const std::string &what) {
      const double t0 = double(e.L.size()) / kSR;
      both([&](E &x) { x.until(t); });
      const double k = kink(e, t0, t) / std::max(calm, kink(plain, t0, t));
      INFO(what, " ", t, ": ", k, " times as sharp as the same unplaced");
      CHECK(k < 1.7);  // one ear hears a sound from its side up to 3 dB louder, and the ways of two add up
      worst = std::max(worst, k);
    };
    const char *const modes[] = {"headphones", "speakers", "off", "speakers", "headphones", "off", "headphones"};
    for (int i = 0; i < 7; ++i) {
      e.mode(modes[i]);
      until(1.5 + i * 0.5, modes[i]);
    }
    e.mode("speakers");  // turned over in the middle of a turn
    until(4.54, "half way");
    e.mode("headphones");
    until(5, "and back");
    e.spot(0, -60, 2);  // 120 degrees: 18 s at the limit
    until(8, "a move");
    e.spot(0, 0, 1);
    until(10, "another way in the middle of it");
    e.mode("speakers");
    until(12, "a move in speakers");
    both([](E &x) { x.player("on", 48, 12.01); });
    until(12.5, "the player takes it");
    both([](E &x) { x.plug("off", 50, 12.55); });
    until(14, "an end");
    both([](E &x) { x.plug("on", 52, 14.05, 1); });
    until(15, "a start");
    // PANIC, at several points of the wave: how sharp its 30 ms begin depends on where the wave is
    double placed = 0, unplaced = 0;
    for (int i = 0; i < 6; ++i) {
      const double t0 = 15 + i + i * 0.0007;
      both([&](E &x) {
        x.until(t0);
        x.call(R"({"v":1,"op":"play","e":"panic"})");
        x.until(t0 + 0.3);
        x.plug("on", 52, t0 + 0.35, 1);
      });
      placed = std::max(placed, kink(e, t0, t0 + 0.25));
      unplaced = std::max(unplaced, kink(plain, t0, t0 + 0.25));
      CHECK(level(e, t0 + 0.2, t0 + 0.3) < level(e, t0 - 0.2, t0) - 15);  // the room rings out, as the song's own does
    }
    INFO("PANIC ", placed / unplaced);
    CHECK(placed < 1.7 * unplaced);
    MESSAGE("sharpest moment ", worst, " times the same unplaced");
  }

  TEST_CASE("the room: as strong as the distance says, 2.6 s, unlike in the two ears, gone when it has rung out") {
    for (double m : {2.0, 2.5, 6.0, 10.0, 16.0, 45.0, 60.0}) {
      const RoomShare s = roomShare(m);
      const double all = db(double(s.direct * s.direct + s.early * s.early + s.late * s.late));
      CHECK(all > 0);
      CHECK(all < 1.2);
    }
    CHECK(20 * std::log10(roomShare(6).early / roomShare(6).direct) == doctest::Approx(-10));
    CHECK(20 * std::log10(roomShare(45).late / roomShare(45).direct) == doctest::Approx(-4));
    const HeadTable t(48000);
    for (Mode mode : {Mode::Headphones, Mode::Speakers}) {
      Room room(48000);
      const Mix mix = only(mode);
      const std::size_t on = 48000 * 4 / rig::kQ, all = 48000 * 8 / rig::kQ;
      const auto l = pink(on * rig::kQ, 5), r = pink(on * rig::kQ, 6);
      std::vector<std::vector<float>> o(2, std::vector<float>(all * rig::kQ));
      const long before = rigtest::g_rtAllocs;
      for (std::size_t q = 0; q < all; ++q) {
        const float *const ear[2] = {l.data() + (q % on) * rig::kQ, r.data() + (q % on) * rig::kQ};
        if (q < on) room.feed(ear, 0, 0, 0.5f, 0.5f);  // the tail alone, at -6 dB
        float *const out[2] = {o[0].data() + q * rig::kQ, o[1].data() + q * rig::kQ};
        room.render(mix, t, out);
      }
      CHECK(rigtest::g_rtAllocs == before);
      const auto at = [&](double a, double b) {
        return db(power(o[0], std::size_t(a * 48000), std::size_t(b * 48000)) +
                  power(o[1], std::size_t(a * 48000), std::size_t(b * 48000)));
      };
      const double steady = at(3, 4), in = db(power(l) + power(r));
      double lr = 0;
      for (std::size_t i = 48000 * 3; i < 48000 * 4; ++i) lr += double(o[0][i]) * double(o[1][i]);
      lr /= 48000 * std::sqrt(power(o[0], 48000 * 3, 48000 * 4) * power(o[1], 48000 * 3, 48000 * 4));
      const double fall = (at(4.2, 4.4) - at(5.2, 5.4));  // dB in a second
      MESSAGE((mode == Mode::Headphones ? "headphones" : "speakers"), ": the tail ", steady - in, " dB, ears alike ", lr,
              ", falls ", fall, " dB a second");
      CHECK(steady - in == doctest::Approx(-7.5).epsilon(0.3));  // of the noise's part above 160 Hz
      CHECK(fall > 60 / 2.9);
      CHECK(fall < 60 / 2.0);
      CHECK(std::fabs(lr) < 0.6);
      CHECK(at(7.8, 8) < steady - 70);
    }
  }

  TEST_CASE("a place and its room together are as loud as the sound, near or far, in both modes") {
    const std::size_t quanta = 48000 * 7 / rig::kQ;
    const auto l = pink(quanta * rig::kQ, 9), r = pink(quanta * rig::kQ, 10);
    const HeadTable t(48000);
    for (Mode mode : {Mode::Headphones, Mode::Speakers})
      for (double m : {2.5, 6.0, 16.0, 45.0}) {
        const Mix mix = only(mode);
        auto p = std::make_unique<Placer>();
        Room room(48000);
        const Pos pos{62, 5, m, 30};
        const RoomShare s = roomShare(m);
        p->reset(pos);
        double in = 0, out = 0;
        for (std::size_t q = 0; q < quanta; ++q) {
          const float *const x[2] = {l.data() + q * rig::kQ, r.data() + q * rig::kQ};
          float y[2][rig::kQ] = {};
          float *const o[2] = {y[0], y[1]};
          p->process(x, pos, 1, s.direct, mix, t, 48000, o);
          const float *const ear[2] = {y[0], y[1]};
          const float e = s.early / s.direct, v = s.late / s.direct;
          room.feed(ear, e, e, v, v);
          room.render(mix, t, o);
          if (q < quanta / 2) continue;
          for (int c = 0; c < 2; ++c)
            for (std::size_t i = 0; i < rig::kQ; ++i) in += double(x[c][i]) * x[c][i], out += double(y[c][i]) * y[c][i];
        }
        INFO(m, " m: ", db(out / in));
        CHECK(std::fabs(db(out / in)) < 1.8);  // by energy; by ear within 0.5
      }
  }

  TEST_CASE("a placed note leaves its room behind: far more than near; none of it comes back after Off") {
    PadApp app;
    E dry(app, {pad()}), near(app, {pad()}), far(app, {pad()}), again(app, {pad()});
    for (E *e : {&dry, &near, &far, &again}) {
      if (e != &dry) {
        e->mode("headphones");
        e->spot(0, 40, 0, 16, e == &near ? 2.5 : 45);
      }
      e->plug("on", 60, 0.1, 0);
      e->plug("off", 60, 1.5);
    }
    again.until(2.2);
    again.mode("off");
    again.until(2.5);
    again.mode("headphones");
    for (E *e : {&dry, &near, &far, &again}) e->until(4);
    const double sound = level(far, 0.8, 1.5), tail = level(far, 2.6, 3.1);
    INFO("far ", tail - sound, " dB, near ", level(near, 2.6, 3.1) - sound, ", unplaced ", level(dry, 2.6, 3.1) - sound,
         ", off and on again ", level(again, 2.7, 3.1) - sound);
    CHECK(tail > sound - 40);
    CHECK(level(near, 2.6, 3.1) < tail - 6);
    CHECK(level(dry, 2.6, 3.1) < tail - 40);
    CHECK(level(again, 2.7, 3.1) < tail - 40);
  }

  TEST_CASE("the plugin's share of the Room and Echo comes from all around; the player's stays where it was") {
    PadApp app;
    const std::string wet = t13::slot("sampler", "test-pad", 1, R"("sends":{"reverb":1,"delay":0.5,"chorus":0})");
    const std::string song = R"({"slots":[)" + wet.substr(0, wet.find(R"("sends":{"reverb":0)")) +
                             R"("sends":{"reverb":1,"delay":0.5,"chorus":0}}]})";
    E both(app, {pad()}), its(app, {pad()}), mine(app, {pad()});
    for (E *e : {&both, &its, &mine}) REQUIRE(e->use(song));
    for (E *e : {&both, &its}) {
      e->mode("headphones");
      e->spot(0, 0, 0, 10);
      e->plug("on", 60, 0.1, 0);
      e->plug("off", 60, 1.5);
      CHECK(rigtest::contains(e->model().attachedKind(rig::UnitSlot::SurroundReverb), "reverb"));
    }
    for (E *e : {&both, &mine}) {
      e->player("on", 67, 0.3);
      e->player("off", 67, 1.2);
    }
    const long before = rigtest::g_rtAllocs;
    for (E *e : {&both, &its, &mine}) e->until(4);
    CHECK(rigtest::g_rtAllocs == before);
    double w = 0;
    for (std::size_t i = 0; i < both.L.size(); ++i)
      w = std::max(w, std::fabs(double(both.L[i]) - double(its.L[i]) - double(mine.L[i])));
    CHECK(w < 2e-6);
    CHECK(level(its, 2.2, 3) > -60);
    // Off again: the copies go once their tail is over
    its.mode("off");
    its.until(5);
    CHECK(level(its, 4.2, 5) < level(its, 3, 4));
    its.until(18);
    CHECK(its.model().attachedKind(rig::UnitSlot::SurroundReverb).empty());
    CHECK(level(its, 17.5, 18) < -100);
  }

  TEST_CASE("SHIMMER (D77): the plugin's share of a Room with shimmer blooms around the listener too") {
    PadApp app;
    const auto song = [](const char *shimmer) {
      const std::string wet = t13::slot("sampler", "test-pad", 1);
      return R"({"slots":[)" + wet.substr(0, wet.find(R"("sends":{"reverb":0)")) +
             R"("sends":{"reverb":1,"delay":0,"chorus":0}}],"fx":{"reverb":{"size":0.5,"damp":0.3,"predelay":0.02,)" +
             R"("returnGain":1)" + shimmer + "}}}";
    };
    E off(app, {pad()}), on(app, {pad()});
    REQUIRE(off.use(song("")));
    REQUIRE(on.use(song(R"(,"shimmer":1)")));
    for (E *e : {&off, &on}) {
      e->mode("headphones");
      e->spot(0, 60, 0, 10);
      e->plug("on", 60, 0.1, 0);
      e->plug("off", 60, 2);
      CHECK(rigtest::contains(e->model().attachedKind(rig::UnitSlot::SurroundReverb), "reverb"));
      e->until(4);
    }
    // the pad is one sine: past it there is only what the shimmer made
    const auto above = [](std::vector<float> d) {
      rig::wa::Biquad f;
      for (int k = 0; k < 3; ++k) {
        f.reset();
        f.set(rig::wa::BiquadType::Highpass, 800, -3.01, 0, t13::kSR);
        f.process(d.data(), d.data(), d.size());
      }
      return t13::db(t13::rms(d, 2.5, 3.5));
    };
    INFO("off ", above(off.L), " ", above(off.R), " on ", above(on.L), " ", above(on.R));
    CHECK(above(on.L) > above(off.L) + 12);
    CHECK(above(on.R) > above(off.R) + 12);
  }

  TEST_CASE("Mono output turns it off and on again; low-resource mode leaves it as chosen; no iPad") {
    PadApp app;
    E a(app, {pad()}), plain(app, {pad()});
    CHECK(rigtest::contains(a.call(R"({"v":1,"op":"hello","protocol":1,"id":1})"), "\"surround\""));
    a.spot(0, 90);
    a.plug("on", 60, 0.05, 0);
    plain.plug("on", 60, 0.05);
    a.mode("headphones");
    a.until(1);
    CHECK(tilt(a, 0.5, 1) > 2);
    CHECK(rigtest::contains(a.call(R"({"v":1,"op":"config","id":4,"mono":true})"), "\"ok\":true"));
    plain.until(1);
    plain.call(R"({"v":1,"op":"config","id":4,"mono":true})");
    CHECK(rigtest::contains(a.mode("headphones"), R"("surround":"off")"));  // it says what plays
    a.until(3), plain.until(3);
    CHECK(same(a, plain, 2));
    a.call(R"({"v":1,"op":"config","mono":false})");
    a.until(4);
    CHECK(tilt(a, 3.5, 4) > 2);
    // the mode that sounds stays, and one that is chosen in it plays: the bytes of an engine that isn't in it
    E low(app, {pad()}), full(app, {pad()});
    for (E *e : {&low, &full}) {
      e->spot(0, 90);
      e->mode("speakers");
      e->plug("on", 60, 0.05, 0);
      e->until(0.5);
    }
    low.call(R"({"v":1,"op":"config","lowResource":true})");
    CHECK(rigtest::contains(low.mode("headphones"), R"("surround":"headphones")"));
    full.mode("headphones");
    low.until(2), full.until(2);
    CHECK(same(low, full, 0));
    low.call(R"({"v":1,"op":"config","lowResource":false})");
    low.until(3), full.until(3);
    CHECK(same(low, full, 0));

    rig_config cfg;
    rig_config_init(&cfg);
    cfg.mode = RIG_MODE_OFFLINE;
    cfg.profile = RIG_PROFILE_IPAD;
    std::string said;
    cfg.on_event = [](void *u, const char *j, size_t n) { static_cast<std::string *>(u)->append(j, n); };
    cfg.event_user = &said;
    rig_engine *ipad = rig_create(&cfg, nullptr);
    REQUIRE(ipad);
    const std::string hello = R"({"v":1,"op":"hello","protocol":1,"id":1})", on = R"({"v":1,"op":"config","id":2,"surround":"headphones"})";
    rig_post(ipad, hello.data(), hello.size());
    CHECK_FALSE(rigtest::contains(said, "\"surround\""));
    said.clear();
    rig_post(ipad, on.data(), on.size());
    CHECK(rigtest::contains(said, R"("surround":"off")"));
    rig_destroy(ipad);
  }

  TEST_CASE("a move keeps to 10 degrees a second and goes the short way; a silent spot jumps") {
    Glide g;
    g.jump(Pos{168, 0, 45, 40});
    g.to(Pos{-155, 0, 45, 40}, 1, 0);  // 37 degrees across the back
    CHECK(g.at(g.end() / 2).az == doctest::Approx(-173.5));
    double fastest = 0;
    for (double t = 0.05; t < g.end(); t += 0.05) {
      double d = std::fabs(g.at(t).az - g.at(t - 0.05).az);
      fastest = std::max(fastest, std::min(d, 360 - d) / 0.05);
    }
    CHECK(fastest < 10.01);
    CHECK(fastest > 9.5);
    PadApp app;
    E e(app, {pad()});
    e.mode("headphones");
    e.spot(0, 90);
    e.plug("on", 60, 0.05, 0);
    e.plug("off", 60, 0.5);
    e.until(2);
    e.spot(0, -90, 60);
    e.plug("on", 60, 2.05, 0);
    e.until(3);
    CHECK(tilt(e, 0.3, 0.5) > 2);
    CHECK(tilt(e, 2.5, 3) < -2);
  }

  TEST_CASE("a song switch in the middle of placed notes, and more places at once than there is room for") {
    PadApp app;
    std::vector<std::string> song;
    for (int i = 0; i < 4; ++i) song.push_back(pad(R"("release":1)"));
    E e(app, song);
    e.mode("headphones");
    for (int s = 0; s < 16; ++s) e.spot(s, s * 22.5 - 180, 0, 30);
    for (int s = 0; s < 16; ++s)
      for (int p = 0; p < 4; ++p) e.plug("on", 48 + s, 0.05 + 0.01 * s, s, p);
    const long before = rigtest::g_rtAllocs;
    e.until(1);
    for (int s = 0; s < 16; ++s) e.spot(s, s * 22.5 - 90, 5, 60);
    e.until(2);
    const double busy = level(e, 1.5, 2);
    CHECK(busy > -20);
    CHECK(e.use(t13::patch({pad()})));
    e.until(2.5);
    e.plug("on", 72, 2.55, 2, 0);
    e.until(8);
    CHECK(rigtest::g_rtAllocs == before);
    CHECK(level(e, 7, 8) > -40);   // the new song's note
    CHECK(level(e, 7, 8) < busy);
  }
}
