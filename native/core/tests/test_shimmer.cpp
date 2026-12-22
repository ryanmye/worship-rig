// SHIMMER (D77): the pitch shifter in the Room's feedback path (fx/shimmer.h, ReverbUnit::shimmer): a clean octave and
// nothing else; off = the Room as it was, bit for bit; on, it can't run away, step or go on for ever; and through the
// bridge: a live set, a commit, the other copies of the Room, the frozen drone.
#include <algorithm>
#include <cmath>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

#include "drone/drone_core.h"
#include "dsp/biquad.h"
#include "fx/reverb_service.h"
#include "fx/reverb_unit.h"
#include "fx/shimmer.h"
#include "num/prng.h"
#include "runtime/rt_guard.h"
#include "test_model_util.h"
#include "time/automation.h"

namespace {

using rig::fx::Shimmer;
using t13::kSR;

/** Level of the sine at `hz` in d[a, b) s, dB, under a window that keeps neighbours 8 Hz away out (Blackman, 1 s). */
double toneDb(const std::vector<float> &d, double hz, double a, double b, double sr = kSR) {
  const auto i0 = static_cast<std::size_t>(a * sr), n = static_cast<std::size_t>((b - a) * sr);
  REQUIRE(i0 + n <= d.size());
  double re = 0, im = 0, w = 0;
  for (std::size_t i = 0; i < n; ++i) {
    const double x = 2 * M_PI * static_cast<double>(i) / static_cast<double>(n);
    const double g = 0.42 - 0.5 * std::cos(x) + 0.08 * std::cos(2 * x), p = 2 * M_PI * hz * static_cast<double>(i) / sr;
    re += g * static_cast<double>(d[i0 + i]) * std::cos(p);
    im += g * static_cast<double>(d[i0 + i]) * std::sin(p);
    w += g;
  }
  return t13::db(2 * std::sqrt(re * re + im * im) / w);
}

std::vector<float> chord(const std::vector<double> &hz, double sec, double sr) {
  std::vector<float> x(static_cast<std::size_t>(sec * sr / 128) * 128);
  for (std::size_t i = 0; i < x.size(); ++i) {
    double v = 0;
    for (std::size_t k = 0; k < hz.size(); ++k)
      v += 0.2 * std::sin(2 * M_PI * hz[k] * static_cast<double>(i) / sr + static_cast<double>(k));
    x[i] = static_cast<float>(v);
  }
  return x;
}

std::vector<float> shift(const std::vector<float> &x, float fifth, double sr) {
  Shimmer s(sr);
  std::vector<float> y(x.size());
  const long before = rigtest::g_rtAllocs;
  {
    rig::rt::RenderScope scope;
    for (std::size_t i = 0; i < x.size(); i += 128) s.process(x.data() + i, y.data() + i, fifth);
  }
  CHECK(rigtest::g_rtAllocs == before);
  return y;
}

/** The largest sample above 13 kHz in d[a, b) s: nothing that goes through the shimmer reaches that far, a step does. */
double ticks(const std::vector<float> &d, double a, double b) {
  std::vector<float> y(d);
  for (int k = 0; k < 4; ++k) {
    rig::wa::Biquad f;
    f.set(rig::wa::BiquadType::Highpass, 13000, -3.01, 0, kSR);
    f.process(y.data(), y.data(), y.size());
  }
  double m = 0;
  for (auto i = static_cast<std::size_t>(a * kSR); i < static_cast<std::size_t>(b * kSR); ++i)
    m = std::max(m, std::fabs(static_cast<double>(y[i])));
  return m;
}

std::string song(const std::string &more, const std::string &size = "0.3", const std::string &damp = "0.5") {
  return R"({"slots":[null],"fx":{"reverb":{"size":)" + size + R"(,"damp":)" + damp +
         R"(,"predelay":0.02,"returnGain":1)" + more + "}}}";
}

/** An engine with `x` into the room from 0.05 s on. */
struct Rig : t13::Eng {
  Rig(const std::string &patch, const std::vector<float> &x) {
    REQUIRE(use(patch));
    const float *ch[2] = {x.data(), x.data()};
    REQUIRE(rig_test_inject(e, "fx.reverb.input", ch, 2, static_cast<uint32_t>(x.size()), 0.05, 1.0f) == RIG_OK);
    REQUIRE(rig_test_tap(e, "fx.reverb.output") == RIG_OK);
  }
};

std::vector<float> noise(double sec, double level = 0.25) {
  rig::Mulberry32 r(5);
  std::vector<float> x(static_cast<std::size_t>(sec * kSR));
  for (float &v : x) v = static_cast<float>((r.next() * 2 - 1) * level);
  return x;
}

}  // namespace

TEST_SUITE("reverb") {
  TEST_CASE("Shimmer: a chord comes out an octave up, in tune, and nothing else does") {
    for (const double sr : {44100.0, 48000.0, 96000.0}) {
      const std::vector<double> notes{196, 233.08, 293.66, 349.23};
      const auto y = shift(chord(notes, 3, sr), 0, sr);
      INFO("rate ", sr);
      for (const double f : notes) {
        CHECK(toneDb(y, 2 * f, 1.5, 2.5, sr) == doctest::Approx(-14.5).epsilon(0.09));
        CHECK(toneDb(y, f, 1.5, 2.5, sr) < -50);
      }
      // between the notes: no sidebands of the frames' rate, no sum tones
      for (double f = 100; f < 4000; f += 7.3) {
        double nearest = 1e9;
        for (const double n : notes) nearest = std::min(nearest, std::fabs(f - 2 * n));
        if (nearest > 9) REQUIRE(toneDb(y, f, 1.5, 2.5, sr) < -48);
      }
    }
  }

  TEST_CASE("Shimmer: with a fifth, three times the note as well; highs are softer, lows stay out; silence ends it") {
    const auto y = shift(chord({440}, 3, kSR), 1, kSR);
    CHECK(toneDb(y, 880, 1.5, 2.5) > -18);
    CHECK(toneDb(y, 1320, 1.5, 2.5) > -23);
    CHECK(toneDb(y, 660, 1.5, 2.5) < -60);
    CHECK(toneDb(shift(chord({3000}, 3, kSR), 0, kSR), 6000, 1.5, 2.5) < -14 - 12);
    CHECK(toneDb(shift(chord({50}, 3, kSR), 0, kSR), 100, 1.5, 2.5) < -14 - 12);
    Shimmer s(kSR);
    auto x = chord({440}, 1, kSR);
    std::vector<float> o(128), zero(128);
    for (std::size_t i = 0; i < x.size(); i += 128) CHECK(s.process(x.data() + i, o.data(), 1));
    bool on = true;
    int quanta = 0;
    for (; on && quanta < 1000; ++quanta) on = s.process(zero.data(), o.data(), 1);
    CHECK(quanta * 128 < 4 * static_cast<int>(s.frame()));
    for (const float v : o) CHECK(v == 0.0f);
  }

  TEST_CASE("fx.reverb.shimmer through the bridge: off is the old Room bit for bit; set, commit, back") {
    const auto x = chord({330}, 9, kSR);
    const long before = rigtest::g_rtAllocs;
    Rig ref(song(""), x), same(song(R"(,"shimmer":0,"shimmerFifth":1)"), x), on(song(R"(,"shimmer":1)"), x),
        fifth(song(R"(,"shimmer":1,"shimmerFifth":1)"), x), live(song(""), x);
    CHECK(rigtest::contains(ref.call(R"({"v":1,"op":"hello","protocol":1,"id":1})"), "\"roomShimmer\""));
    for (Rig *e : {&ref, &same, &on, &fifth, &live}) e->until(3);
    REQUIRE(t13::rms(ref.L, 1, 3) > 1e-4);
    CHECK(std::memcmp(ref.L.data(), same.L.data(), ref.L.size() * sizeof(float)) == 0);
    CHECK(std::memcmp(ref.R.data(), same.R.data(), ref.R.size() * sizeof(float)) == 0);
    // the first instants are the Room's own: what goes round comes later
    CHECK(std::memcmp(ref.L.data(), on.L.data(), static_cast<std::size_t>(0.08 * kSR) * sizeof(float)) == 0);
    CHECK(toneDb(on.L, 660, 2, 3) > toneDb(ref.L, 660, 2, 3) + 30);
    CHECK(toneDb(on.L, 1320, 2, 3) > toneDb(ref.L, 1320, 2, 3) + 20);  // and round again
    CHECK(toneDb(on.L, 990, 2, 3) < -70);
    CHECK(toneDb(fifth.L, 990, 2, 3) > toneDb(on.L, 990, 2, 3) + 15);
    CHECK(std::fabs(toneDb(on.L, 330, 2, 3) - toneDb(ref.L, 330, 2, 3)) < 0.2);
    // live
    CHECK(rigtest::contains(live.set("fx.reverb.shimmer", "1"), "\"applied\":true"));
    CHECK(rigtest::contains(live.call(R"({"v":1,"op":"get","id":9,"what":"param","path":"fx.reverb.shimmer"})"),
                            "\"value\":1"));
    for (Rig *e : {&ref, &on, &live}) e->until(6);
    CHECK(toneDb(live.L, 660, 5, 6) == doctest::Approx(toneDb(on.L, 660, 5, 6)).epsilon(0.03));
    // off again by a set, and by a commit of a song without it
    live.set("fx.reverb.shimmer", "null");
    REQUIRE(on.use(song("")));
    REQUIRE(ref.use(song("")));
    for (Rig *e : {&ref, &on, &live}) e->until(12);
    for (const Rig *e : {&on, &live}) CHECK(toneDb(e->L, 660, 10.9, 11.9) < -110);
    CHECK(rigtest::g_rtAllocs == before);
  }

  TEST_CASE("the loop at its most, in the largest and brightest room, stays put for a minute and then dies away") {
    Rig e(song(R"(,"shimmer":1,"shimmerFifth":1)", "1", "0"), noise(60)),
        plain(song("", "1", "0"), noise(60));
    e.until(100);
    plain.until(60);
    const double early = t13::db(t13::rms(e.L, 20, 30)), late = t13::db(t13::rms(e.L, 50, 60));
    INFO("20-30 s ", early, " dB, 50-60 s ", late, " dB, without ", t13::db(t13::rms(plain.L, 50, 60)), " dB, 40 s on ",
         t13::db(t13::rms(e.L, 95, 100)));
    CHECK(std::fabs(late - early) < 0.5);
    CHECK(late < t13::db(t13::rms(plain.L, 50, 60)) + 6);
    CHECK(t13::rms(e.L, 95, 100) < 1e-5);
    float peak = 0;
    for (const float v : e.L) peak = std::max(peak, std::fabs(v));
    CHECK(peak < 6 * t13::rms(e.L, 50, 60));
  }

  TEST_CASE("moving the amount makes no step; a room that has gone quiet rests") {
    const auto x = chord({220, 277.18, 329.63}, 8, kSR);
    Rig still(song(R"(,"shimmer":1)"), x), moved(song(""), x);
    for (double t = 1; t < 6; t += 0.25) {
      moved.until(t);
      const int k = static_cast<int>(t * 4) % 4;
      moved.set("fx.reverb.shimmer", k == 0 ? "1" : k == 1 ? "0" : k == 2 ? "0.7" : "0.1");
      moved.set("fx.reverb.shimmerFifth", k < 2 ? "1" : "0");
    }
    for (Rig *e : {&still, &moved}) e->until(8);
    INFO("moved ", ticks(moved.L, 0.9, 7.9), " still ", ticks(still.L, 0.9, 7.9), " level ", t13::rms(moved.L, 1, 7.9));
    CHECK(ticks(moved.L, 0.9, 7.9) < 1e-4 * t13::rms(moved.L, 1, 7.9));

    rig::fx::ReverbUnit u(kSR, 1.0);
    u.initShimmer(1, 1);
    auto *cu = new rig::fx::ConvUnit(rig::fx::ReverbKernel::build(kSR, 7, 0.3, 0.5), kSR);
    u.installInitial(cu);
    rig::Bus in, out;
    rig::UnitIO io;
    io.in = &in;
    io.out = &out;
    in.clear(2);
    int awake = 0;
    const auto y = chord({440}, 1, kSR);
    const int quanta = static_cast<int>(40 * kSR / 128);
    for (int q = 0; q < quanta; ++q) {
      const std::size_t at = static_cast<std::size_t>(q) * 128;
      for (std::size_t i = 0; i < 128; ++i) in.ch[0][i] = in.ch[1][i] = at + i < y.size() ? y[at + i] : 0.0f;
      const rig::RenderContext ctx{q * 128, kSR, static_cast<std::uint64_t>(q), rig::UnitSlot::Reverb, nullptr};
      rig::rt::RenderScope scope;
      u.process(ctx, io);
      if (u.liveVoices()) awake = q;
    }
    INFO("rests after ", awake * 128 / kSR, " s");
    CHECK(awake < quanta - 100);
    CHECK(out.ch[0][5] == 0.0f);
  }

  TEST_CASE("a second output pair's copy of the Room shimmers too, and follows a change") {
    Rig one(song(R"(,"shimmer":0.8)"), chord({330}, 1, kSR));
    auto *pool = dynamic_cast<rig::fx::ReverbPool *>(one.model().service(rig::ReverbService::kName));
    REQUIRE(pool);
    one.until(0.1);
    const auto amount = [&] {
      const std::unique_ptr<rig::Unit> copy(pool->buildReplica());  // Out 3-4, and the room of a plugin's Surround
      REQUIRE(copy);
      auto *p = copy->param(rig::kReverbShimmer);
      REQUIRE(p);
      return p->processKRate(0, kSR);
    };
    CHECK(amount() == doctest::Approx(0.8));
    one.set("fx.reverb.shimmer", "0.3");
    CHECK(amount() == doctest::Approx(0.3));
    REQUIRE(one.use(song("")));
    CHECK(amount() == 0);
  }

  TEST_CASE("the frozen drone's loop has the Room's shimmer") {
    rig::drone::LoopRequest q;
    q.sampleRate = 44100;
    q.loopSec = 2;
    q.prerollSec = 2;
    q.seamSec = 0.5;
    q.reverb.hasIr = true;
    q.reverb.size = 0.3;
    q.reverb.damp = 0.5;
    q.reverb.predelay = 0.02;
    q.reverb.wet = 4;  // mostly room
    const auto plain = rig::drone::renderDroneLoop(q);
    q.reverb.shimmer = 1;
    const auto on = rig::drone::renderDroneLoop(q);
    REQUIRE(plain.buffer);
    REQUIRE(on.buffer);
    CHECK(on.seamOk);
    const auto high = [](const std::vector<float> &d) {
      rig::wa::Biquad f;
      f.set(rig::wa::BiquadType::Highpass, 1000, -3.01, 0, 44100);
      std::vector<float> y(d);
      f.process(y.data(), y.data(), y.size());
      return t13::db(t13::rms(y, 0.1, 2));
    };
    CHECK(high(on.buffer->data[0]) > high(plain.buffer->data[0]) + 1);
  }
}
