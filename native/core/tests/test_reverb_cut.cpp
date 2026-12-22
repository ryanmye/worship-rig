// ATTACK (D72): the Room's low cut and high cut on the reverb's return (fx.reverb.lowCut / highCut): the filter's
// response, no step when it goes on, off or moves, and through the bridge: off = the return bit for bit, a live set, a
// commit, a second output pair's copy, the frozen drone.
#include <cmath>
#include <cstring>
#include <functional>
#include <string>
#include <vector>

#include "drone/drone_core.h"
#include "fx/reverb_unit.h"
#include "num/prng.h"
#include "test_model_util.h"
#include "time/automation.h"

namespace {

using t13::kSR;
using rig::fx::ReturnCut;

/** A sine through a cut, `script(cut, quantum)` before each quantum. */
std::vector<float> through(ReturnCut &c, double hz, double sec, const std::function<void(ReturnCut &, int)> &script) {
  std::vector<float> out;
  const int quanta = static_cast<int>(sec * kSR / 128);
  for (int q = 0; q < quanta; ++q) {
    c.hz().setContextTime(q * 128, kSR);
    script(c, q);
    float l[128], r[128];
    for (int i = 0; i < 128; ++i)
      l[i] = r[i] = static_cast<float>(0.5 * std::sin(2 * M_PI * hz * (q * 128 + i) / kSR));
    float *ch[2] = {l, r};
    c.process(ch, q * 128, kSR);
    CHECK(std::memcmp(l, r, sizeof l) == 0);
    out.insert(out.end(), l, l + 128);
  }
  return out;
}

double gainDb(rig::wa::BiquadType type, double off, double cut, double hz) {
  ReturnCut c(type, off);
  c.init(cut);
  const auto y = through(c, hz, 2, [](ReturnCut &, int) {});
  return 20 * std::log10(t13::rms(y, 1, 2) / (0.5 / std::sqrt(2.0)));
}

/** The largest second difference: a step in a sine shows here first. */
double kink(const std::vector<float> &d, double a, double b) {
  double m = 0;
  for (auto i = static_cast<std::size_t>(a * kSR) + 2; i < static_cast<std::size_t>(b * kSR); ++i)
    m = std::max(m, std::fabs(static_cast<double>(d[i]) - 2.0 * d[i - 1] + d[i - 2]));
  return m;
}

std::string song(const std::string &cuts) {
  return R"({"slots":[null],"fx":{"reverb":{"size":0.3,"damp":0.5,"predelay":0.02,"returnGain":1)" + cuts + "}}}";
}

/** An engine with white noise into the room from 0.05 s on. */
struct R : t13::Eng {
  explicit R(const std::string &patch) {
    REQUIRE(use(patch));
    rig::Mulberry32 r(5);
    std::vector<float> x(static_cast<std::size_t>(6 * kSR));
    for (float &v : x) v = static_cast<float>((r.next() * 2 - 1) * 0.25);
    const float *ch[2] = {x.data(), x.data()};
    REQUIRE(rig_test_inject(e, "fx.reverb.input", ch, 2, static_cast<uint32_t>(x.size()), 0.05, 1.0f) == RIG_OK);
    REQUIRE(rig_test_tap(e, "fx.reverb.output") == RIG_OK);
  }
};

/** Power below / above `split` Hz in [a, b) (a one-pole pair run twice is enough to tell them apart). */
double band(const std::vector<float> &d, double a, double b, double split, bool low) {
  rig::wa::Biquad f[2];
  for (auto &x : f)
    x.set(low ? rig::wa::BiquadType::Lowpass : rig::wa::BiquadType::Highpass, split, -3.01, 0, kSR);
  std::vector<float> y(d);
  for (auto &x : f) x.process(y.data(), y.data(), y.size());
  return t13::db(t13::rms(y, a, b));
}

}  // namespace

TEST_SUITE("reverb") {
  TEST_CASE("ReturnCut: -3 dB at the cut, 12 dB an octave past it, flat on the other side") {
    using T = rig::wa::BiquadType;
    CHECK(gainDb(T::Highpass, 20, 300, 300) == doctest::Approx(-3.01).epsilon(0.01));
    CHECK(gainDb(T::Highpass, 20, 300, 150) == doctest::Approx(-12.3).epsilon(0.01));
    CHECK(gainDb(T::Highpass, 20, 300, 75) == doctest::Approx(-24.1).epsilon(0.01));
    CHECK(std::fabs(gainDb(T::Highpass, 20, 300, 2400)) < 0.01);
    CHECK(gainDb(T::Lowpass, 20000, 4000, 4000) == doctest::Approx(-3.01).epsilon(0.01));
    CHECK(gainDb(T::Lowpass, 20000, 4000, 8000) < -12);
    CHECK(std::fabs(gainDb(T::Lowpass, 20000, 4000, 500)) < 0.01);
  }

  TEST_CASE("ReturnCut: off leaves the samples alone, and on / move / off makes no step") {
    using T = rig::wa::BiquadType;
    for (const bool low : {true, false}) {
      const double off = low ? 20 : 20000, a = low ? 400 : 1500, b = low ? 120 : 600, tone = low ? 300 : 900;
      ReturnCut plain(low ? T::Highpass : T::Lowpass, off), c(low ? T::Highpass : T::Lowpass, off);
      const auto x = through(plain, tone, 3, [](ReturnCut &, int) {});
      const auto y = through(c, tone, 3, [&](ReturnCut &k, int q) {
        const double t = q * 128 / kSR;
        if (q == 172) rig::wa::setNow(k.hz(), a, t);  // 0.5 s
        if (q == 345) rig::wa::setNow(k.hz(), b, t);  // 1 s
        if (q == 517) rig::wa::setNow(k.hz(), off, t);  // 1.5 s
      });
      for (std::size_t i = 0; i < x.size(); ++i)
        if (i < 172 * 128 || i > 2.0 * kSR) REQUIRE(x[i] == y[i]);
      CHECK(t13::rms(y, 0.8, 1) < 0.96 * t13::rms(x, 0.8, 1));  // it did cut
      INFO("kink ", kink(y, 0.4, 2.1), " plain ", kink(x, 0.4, 2.1));
      CHECK(kink(y, 0.4, 2.1) < 1.6 * kink(x, 0.4, 2.1));
    }
  }

  TEST_CASE("fx.reverb.lowCut / highCut through the bridge: off is the old return bit for bit; set, commit, back") {
    const long before = rigtest::g_rtAllocs;
    R ref(song("")), same(song(R"(,"lowCut":20,"highCut":20000)")), cut(song(R"(,"lowCut":600,"highCut":2000)")),
        live(song(""));
    for (R *e : {&ref, &same, &cut, &live}) e->until(1.5);
    REQUIRE(t13::rms(ref.L, 1, 1.5) > 1e-4);
    CHECK(std::memcmp(ref.L.data(), same.L.data(), ref.L.size() * sizeof(float)) == 0);
    CHECK(band(cut.L, 1, 1.5, 300, true) < band(ref.L, 1, 1.5, 300, true) - 9);
    CHECK(band(cut.L, 1, 1.5, 4000, false) < band(ref.L, 1, 1.5, 4000, false) - 9);
    // live: the same cut after the ramp, then off again = the plain return, sample for sample
    CHECK(rigtest::contains(live.set("fx.reverb.lowCut", "600"), "\"applied\":true"));
    live.set("fx.reverb.highCut", "2000");
    CHECK(rigtest::contains(live.call(R"({"v":1,"op":"get","id":9,"what":"param","path":"fx.reverb.lowCut"})"),
                            "\"value\":600"));
    for (R *e : {&ref, &cut, &live}) e->until(3);
    double d = 0;
    for (auto i = static_cast<std::size_t>(2.5 * kSR); i < live.L.size(); ++i)
      d = std::max(d, static_cast<double>(std::fabs(live.L[i] - cut.L[i])));
    CHECK(d < 1e-5);
    live.set("fx.reverb.lowCut", "null");
    live.set("fx.reverb.highCut", "20000");
    // a commit carries them: the next song has none / has them
    REQUIRE(cut.use(song("")));
    REQUIRE(ref.use(song("")));
    for (R *e : {&ref, &cut, &live}) e->until(4.5);
    const auto i0 = static_cast<std::size_t>(3.6 * kSR);
    CHECK(std::memcmp(ref.L.data() + i0, cut.L.data() + i0, (ref.L.size() - i0) * sizeof(float)) == 0);
    REQUIRE(cut.use(song(R"(,"lowCut":600)")));
    CHECK(rigtest::contains(cut.call(R"({"v":1,"op":"get","id":9,"what":"param","path":"fx.reverb.lowCut"})"),
                            "\"value\":600"));
    cut.until(6);
    ref.until(6);
    CHECK(band(cut.L, 5.5, 6, 300, true) < band(ref.L, 5.5, 6, 300, true) - 9);
    CHECK(rigtest::g_rtAllocs == before);
  }

  TEST_CASE("the frozen drone's loop has the Room's cuts") {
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
    q.reverb.lowCut = 1000;
    const auto cut = rig::drone::renderDroneLoop(q);
    REQUIRE(plain.buffer);
    REQUIRE(cut.buffer);
    CHECK(band(cut.buffer->data[0], 0, 2, 400, true) < band(plain.buffer->data[0], 0, 2, 400, true) - 1);
  }
}
