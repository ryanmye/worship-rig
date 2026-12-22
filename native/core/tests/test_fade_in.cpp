// ATTACK (D72): the fade-in of a sampled instrument's notes (slots.<i>.attack) and of one note (play {fade}), through
// the bridge on an offline engine. The sound is a made pad: 441 Hz (a period is 100 frames), full after 60 ms, so
// every test compares the faded render with the plain one sample by sample.
#include <cmath>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <string>
#include <vector>

#include <unistd.h>

#include "io/wav.h"
#include "test_model_util.h"

namespace {

using t13::kSR;
constexpr double kHalfPi = 1.5707963267948966;
constexpr double kSampleSec = 11;

/** <tmp>/samples/manifest.json with the made pad as "test-pad" (one layer, C4). */
struct PadApp {
  std::filesystem::path dir;
  PadApp() {
    dir = std::filesystem::temp_directory_path() / ("rig-fade-" + std::to_string(::getpid()));
    std::filesystem::create_directories(dir / "samples" / "pad");
    const auto n = static_cast<std::size_t>(kSampleSec * kSR);
    std::vector<float> x(n);
    for (std::size_t i = 0; i < n; ++i)
      x[i] = static_cast<float>(0.25 * std::min(1.0, static_cast<double>(i) / (0.06 * kSR)) *
                                std::sin(2 * M_PI * static_cast<double>(i) / 100));
    REQUIRE(rig::io::writeWavF32((dir / "samples" / "pad" / "C4.wav").string(), {x}, kSR));
    std::ofstream(dir / "samples" / "manifest.json")
        << R"({"instruments":[{"id":"test-pad","name":"Test Pad","category":"pad","ext":"wav","release":0.12,)"
        << R"("gainTrim":0,"layers":[{"vel":[0,127],"dir":")" << (dir / "samples" / "pad").string()
        << R"(","notes":["C4"]}]}]})";
  }
  ~PadApp() {
    std::error_code ec;
    std::filesystem::remove_all(dir, ec);
  }
};

std::string pad(const std::string &extra = "") {
  return t13::slot("sampler", "test-pad", 1, extra);
}

/** An engine playing one slot, tapped before the sends and the master. */
struct E : t13::Eng {
  explicit E(const PadApp &a, const std::string &slotJson) : t13::Eng(true, kSR, a.dir.string()) {
    REQUIRE(use(t13::patch({slotJson})));
    REQUIRE(rig_test_tap(e, "slot0.pan") == RIG_OK);
  }
  void on(int n, double when) { t13::Eng::on(n, when, 127); }  // full level: a single layer is 24 dB down at vel 1
  void onFade(int n, double when, double fade, const std::string &more = "") {
    call(R"({"v":1,"op":"play","e":"on","n":)" + std::to_string(n) + R"(,"vel":127,"when":)" + num(when) +
         R"(,"fade":)" + num(fade) + more + "}");
  }
};

double curve(double t, double fade) {
  const double x = t / fade;
  return x <= 0 ? 0 : x >= 1 ? 1 : std::sin(x * kHalfPi);
}

/** max |a - b * g(t)| over [from, to) s. */
template <class G>
double worst(const std::vector<float> &a, const std::vector<float> &b, double from, double to, G g) {
  double m = 0;
  for (auto i = static_cast<std::size_t>(from * kSR); i < static_cast<std::size_t>(to * kSR); ++i)
    m = std::max(m, std::fabs(a[i] - b[i] * g(static_cast<double>(i) / kSR)));
  return m;
}

double levelDb(const std::vector<float> &d, double at, double win = 0.02) {
  return 20 * std::log10(std::max(1e-9, t13::rms(d, at, at + win)) * std::sqrt(2.0) / 0.25);
}

/** The steepest step between two samples over [a, b) s. */
double steepest(const std::vector<float> &d, double a, double b) {
  double m = 0;
  for (auto i = static_cast<std::size_t>(a * kSR) + 1; i < static_cast<std::size_t>(b * kSR); ++i)
    m = std::max(m, static_cast<double>(std::fabs(d[i] - d[i - 1])));
  return m;
}

}  // namespace

TEST_SUITE("fade") {
  TEST_CASE("absent and 0 are the same render, bit for bit, and send the plain note-on") {
    PadApp app;
    E a(app, pad()), z(app, pad(R"("attack":0)"));
    for (E *x : {&a, &z}) {
      x->on(60, 0.1);
      x->off(60, 1.0);
      x->on(60, 1.1);
      x->until(2.5);
    }
    REQUIRE(t13::rms(a.L, 0.3, 0.9) > 0.05);
    CHECK(std::memcmp(a.L.data(), z.L.data(), a.L.size() * sizeof(float)) == 0);
    CHECK(rigtest::contains(a.call(R"({"v":1,"op":"get","id":9,"what":"param","path":"slots.0.attack"})"),
                            "\"value\":0"));
    const std::string hi = a.call(R"({"v":1,"op":"hello","protocol":1,"id":1})");
    CHECK(rigtest::contains(hi, "\"minor\":10"));
    CHECK(rigtest::contains(hi, "\"noteFade\""));
    CHECK(rigtest::contains(hi, "\"roomCut\""));
  }

  TEST_CASE("the curve: equal power from the note's own frame, over 1, 4 and 8 s; no allocation") {
    PadApp app;
    const double at = 0.1 + 37 / kSR;  // inside a quantum
    E ref(app, pad());
    ref.on(60, at);
    ref.until(10);
    const long before = rigtest::g_rtAllocs;
    std::string table = "level of a 60 ms pad (dB re full), s after the key:\n  fade";
    const double at_s[] = {0.03, 0.06, 0.12, 0.25, 0.5, 1, 2, 3, 4, 6, 8};
    char b[64];
    for (double t : at_s) table += (std::snprintf(b, sizeof b, "%8.2f", t), b);
    for (double fade : {0.0, 1.0, 4.0, 8.0}) {
      E x(app, pad("\"attack\":" + t13::Eng::num(fade)));
      x.on(60, at);
      x.until(10);
      if (fade > 0) {
        const double w = worst(x.L, ref.L, 0, 9.9, [&](double t) { return curve(t - at, fade); });
        INFO("fade ", fade, " worst ", w);
        CHECK(w < 2e-7);
        CHECK(t13::rms(x.L, at + fade, 9.9) > 0.1);
        CHECK(steepest(x.L, 0, 9.9) <= steepest(ref.L, 0, 9.9) + 1e-7);  // nothing steeper than the sound itself
      }
      table += (std::snprintf(b, sizeof b, "\n%4.0f s", fade), b);
      for (double t : at_s) table += (std::snprintf(b, sizeof b, "%8.1f", levelDb(x.L, at + t, 0.01)), b);
    }
    MESSAGE(table);
    CHECK(rigtest::g_rtAllocs == before);
  }

  TEST_CASE("early release and a steal: the note leaves from the level it had reached, without a step") {
    PadApp app;
    for (bool panic : {false, true}) {
      E ref(app, pad(R"("release":0.6)")), x(app, pad(R"("release":0.6,"attack":4)"));
      for (E *e : {&ref, &x}) {
        e->on(60, 0.1);
        if (panic) e->call(R"({"v":1,"op":"play","e":"panic","when":1.103})");  // 30 ms, as a steal's 20
        else e->off(60, 1.103);
        e->until(2.5);
      }
      const double held = curve(1.003, 4);  // -8.4 dB
      CHECK(worst(x.L, ref.L, 0, 1.1, [&](double t) { return curve(t - 0.1, 4); }) < 2e-7);
      const double w = worst(x.L, ref.L, 1.103, 2.4, [&](double) { return held; });
      INFO("panic ", panic, " worst ", w);
      CHECK(w < 2e-6);
      CHECK(t13::rms(x.L, 1.11, 1.12) > 0.005);
      CHECK(steepest(x.L, 1.09, 1.2) < 0.25 * 2 * M_PI / 100 * held * 1.1);
    }
    // the cap's steal: 64 held notes and a 65th; every voice is mid-fade
    E s(app, pad(R"("attack":4)"));
    for (int i = 0; i < 65; ++i) s.on(30 + i, 0.1 + 0.01 * i);
    s.until(1.2);
    CHECK(s.meters().voices == 64);
  }

  TEST_CASE("the pedal: a key let go under it goes on fading in; pedal up releases from there") {
    PadApp app;
    E ref(app, pad()), x(app, pad(R"("attack":2)"));
    for (E *e : {&ref, &x}) {
      e->pedal(true, 0.05);
      e->on(60, 0.1);
      e->off(60, 0.2);
      e->pedal(false, 1.1);
      e->until(2);
    }
    CHECK(worst(x.L, ref.L, 0, 1.0, [&](double t) { return curve(t - 0.1, 2); }) < 2e-7);
    CHECK(worst(x.L, ref.L, 1.1, 1.9, [&](double) { return curve(1.0, 2); }) < 2e-6);
  }

  TEST_CASE("a re-strike under the pedal crosses over in the fade-in's time instead of dropping out") {
    PadApp app;
    E x(app, pad(R"("attack":3)"));
    x.pedal(true, 0.05);
    x.on(60, 0.1);
    x.off(60, 0.2);
    x.on(60, 4.1);  // 4 s = a whole number of periods: old and new are in phase
    x.until(8);
    double low = 0;
    for (double t = 4.1; t < 7.2; t += 0.05) low = std::min(low, levelDb(x.L, t));
    MESSAGE("lowest level while a 3 s re-strike crosses over: " << low << " dB");
    CHECK(low > -8);  // the 250 ms release of a plain re-strike leaves -19 dB
    CHECK(levelDb(x.L, 7.3) == doctest::Approx(0).epsilon(0.1));
    CHECK(steepest(x.L, 4.0, 7.5) < 0.25 * 2 * M_PI / 100 * 1.5);
  }

  TEST_CASE("mono: the line swells in once; its next notes go on from the level it has reached") {
    PadApp app;
    E x(app, pad(R"("mono":"highest","attack":4)"));
    x.on(60, 0.1);
    x.on(72, 2.1);   // over the held C4, half way: -3 dB
    x.off(72, 3.1);  // back to C4, at 3/4
    x.off(60, 6.0);
    x.on(60, 8.0);  // a new line starts from silence
    x.until(9);
    auto level = [&](double t) { return 20 * std::log10(curve(t, 4)); };
    CHECK(levelDb(x.L, 2.0) == doctest::Approx(level(1.91)).epsilon(0.05));
    CHECK(levelDb(x.L, 2.3) == doctest::Approx(level(2.21)).epsilon(0.05));
    CHECK(levelDb(x.L, 3.3) == doctest::Approx(level(3.21)).epsilon(0.2));
    CHECK(levelDb(x.L, 4.5) == doctest::Approx(0).epsilon(0.1));
    CHECK(levelDb(x.L, 8.1) == doctest::Approx(level(0.11)).epsilon(0.05));
  }

  TEST_CASE("play {fade}: the note's own fade-in in place of the slot's, also aimed at a place and at 0") {
    PadApp app;
    const std::string from = R"(,"from":{"port":"@plugin:x#0","slot":0})";
    E ref(app, pad()), a(app, pad()), b(app, pad(R"("attack":6)")), c(app, pad(R"("attack":6)"));
    ref.on(60, 0.1);
    a.onFade(60, 0.1, 1.5);
    b.onFade(60, 0.1, 1.5, from);
    c.onFade(60, 0.1, 0);
    for (E *e : {&ref, &a, &b, &c}) e->until(2.5);
    CHECK(worst(a.L, ref.L, 0, 2.4, [](double t) { return curve(t - 0.1, 1.5); }) < 2e-7);
    CHECK(std::memcmp(a.L.data(), b.L.data(), a.L.size() * sizeof(float)) == 0);
    CHECK(std::memcmp(ref.L.data(), c.L.data(), ref.L.size() * sizeof(float)) == 0);
    // the next note is the slot's again; a fade past 8 s is 8 s
    a.onFade(62, 3, 99);
    a.on(64, 3);
    a.until(3.5);
    CHECK(t13::rms(a.L, 3.1, 3.4) > 0.1);
    CHECK(rigtest::contains(a.call(R"({"v":1,"op":"play","id":9,"e":"on","n":60,"fade":"x"})"), "\"ok\":false"));
  }

  TEST_CASE("slots.<i>.attack set while a note sounds: the next note takes it") {
    PadApp app;
    E ref(app, pad()), x(app, pad());
    for (E *e : {&ref, &x}) {
      e->on(60, 0.1);
      e->until(0.5);
    }
    CHECK(rigtest::contains(x.set("slots.0.attack", "1"), "\"applied\":true"));
    CHECK(rigtest::contains(x.call(R"({"v":1,"op":"get","id":9,"what":"param","path":"slots.0.attack"})"),
                            "\"value\":1"));
    for (E *e : {&ref, &x}) {
      e->off(60, 1);
      e->on(60, 3);
      e->until(5);
    }
    CHECK(worst(x.L, ref.L, 0, 2.9, [](double) { return 1.0; }) == 0.0);
    CHECK(worst(x.L, ref.L, 3, 4.9, [](double t) { return curve(t - 3, 1); }) < 2e-7);
  }

  TEST_CASE("only sampled instruments fade in: a synth renders the same with and without") {
    PadApp app;
    E a(app, t13::slot("synth", "warm-pad")), b(app, t13::slot("synth", "warm-pad", 1, R"("attack":5)"));
    for (E *e : {&a, &b}) {
      e->pedal(true, 0.05);
      e->on(60, 0.1);
      e->off(60, 0.2);
      e->on(60, 0.9);  // a re-strike under the pedal: the old voice leaves in 250 ms in both
      e->until(2);
    }
    CHECK(t13::rms(a.L, 0.5, 0.9) > 1e-4);
    CHECK(std::memcmp(a.L.data(), b.L.data(), a.L.size() * sizeof(float)) == 0);
  }
}
