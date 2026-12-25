// LEVELS (D112): the meter against BS.1770's own numbers, and the op `loudness`: a song measured by an engine beside the one
// that plays, which hears nothing of it; stopped at once; gone with its owner.
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "api/loudness.h"
#include "doctest.h"
#include "helpers.h"
#include "test_model_util.h"

namespace {

using rig::LoudnessMeter;
using t13::Eng;
using t13::patch;
using t13::slot;

std::vector<float> sine(double hz, double level, double sec) {
  std::vector<float> x(static_cast<std::size_t>(sec * LoudnessMeter::kRate));
  for (std::size_t i = 0; i < x.size(); ++i)
    x[i] = static_cast<float>(level * std::sin(2 * M_PI * hz * static_cast<double>(i) / LoudnessMeter::kRate));
  return x;
}

double field(const std::string &json, const std::string &key) {
  const std::size_t at = json.find("\"" + key + "\":");
  return at == std::string::npos ? NAN : std::strtod(json.c_str() + at + key.size() + 3, nullptr);
}

std::string ask(const std::string &patchJson, int id = 9) {
  return R"({"v":1,"op":"loudness","id":)" + std::to_string(id) + R"(,"action":"measure","patch":)" + patchJson +
         R"(,"notes":[[0,48,1.5,80],[0.01,60,1.5,80],[1,67,0.9,82]],"pedal":[[0.1,1],[2,0]],"seconds":2.5})";
}
std::string master(double v) {
  return R"("fx":{"master":{"volume":)" + Eng::num(v) + "}}";
}

/** A realtime engine without a device, and what it said. */
struct Live {
  std::mutex mu;
  std::condition_variable cv;
  std::string said;
  rig_engine *e = nullptr;
  Live() {
    rig_config cfg;
    rig_config_init(&cfg);
    cfg.on_event = [](void *u, const char *j, size_t n) {
      auto *l = static_cast<Live *>(u);
      std::lock_guard<std::mutex> lk(l->mu);
      l->said.append(j, n);
      l->cv.notify_all();
    };
    cfg.event_user = this;
    e = rig_create(&cfg, nullptr);
    REQUIRE(e != nullptr);
    post(R"({"v":1,"op":"hello","protocol":1,"id":1})");
  }
  ~Live() { rig_destroy(e); }
  void post(const std::string &m) { rig_post(e, m.data(), m.size()); }
  bool hears(const std::string &what, int seconds = 30) {
    std::unique_lock<std::mutex> lk(mu);
    return cv.wait_for(lk, std::chrono::seconds(seconds), [&] { return said.find(what) != std::string::npos; });
  }
};

}  // namespace

TEST_SUITE("loudness") {
  TEST_CASE("the meter: BS.1770's calibration tone, its gate, silence, and the peak") {
    const auto tone = sine(997, 1, 5), none = std::vector<float>(tone.size(), 0.0f);
    LoudnessMeter left;
    left.add(tone.data(), none.data(), tone.size());
    CHECK(left.lufs() == doctest::Approx(-3.01).epsilon(0.01));  // the standard's own: 0 dBFS in one channel
    CHECK(left.peakDb() == doctest::Approx(0).epsilon(0.01));
    const auto low = sine(1000, std::pow(10, -23.0 / 20), 20);
    LoudnessMeter both;
    for (std::size_t i = 0; i < low.size(); i += 1000) both.add(&low[i], &low[i], 1000);
    CHECK(both.lufs() == doctest::Approx(-23.0).epsilon(0.005));  // EBU Tech 3341, case 1
    std::vector<float> rest(low.size(), 0.0f);
    both.add(rest.data(), rest.data(), rest.size());
    CHECK(both.lufs() == doctest::Approx(-23.0).epsilon(0.01));  // the silence after it doesn't count
    LoudnessMeter nothing;
    nothing.add(rest.data(), rest.data(), rest.size());
    CHECK(std::isinf(nothing.lufs()));
  }

  TEST_CASE("the op: louder by what the level is louder; nothing to hear; bad requests; the player hears nothing of it") {
    Eng e, alone;
    CHECK(rigtest::contains(e.call(R"({"v":1,"op":"hello","protocol":1,"id":1})"), "\"loudness\""));
    const std::string song = patch({slot("synth", "warm-pad", 0.8)}, master(0.4));
    for (Eng *x : {&e, &alone}) {
      REQUIRE(x->use(song));
      x->on(60, 0.1);
      x->until(0.5);
    }
    const std::string a = e.call(ask(patch({slot("synth", "warm-pad", 0.8)}, master(0.25))));
    const std::string b = e.call(ask(patch({slot("synth", "warm-pad", 0.8)}, master(0.5))));
    CHECK(field(a, "lufs") < -10);
    CHECK(field(b, "lufs") - field(a, "lufs") == doctest::Approx(6.02).epsilon(0.03));
    CHECK(field(b, "peak") - field(a, "peak") == doctest::Approx(6.02).epsilon(0.05));
    CHECK(field(a, "peak") > field(a, "lufs"));
    const std::string off = e.call(ask(patch({slot("synth", "warm-pad", 0)})));
    CHECK(rigtest::contains(off, "\"ok\":true"));
    CHECK(std::isnan(field(off, "lufs")));
    CHECK(rigtest::contains(e.call(R"({"v":1,"op":"loudness","id":4,"action":"measure"})"), "bad-request"));
    CHECK(rigtest::contains(e.call(R"({"v":1,"op":"loudness","id":4,"action":"stop"})"), "\"ok\":true"));
    for (Eng *x : {&e, &alone}) x->until(2);
    CHECK(e.L == alone.L);
    CHECK(e.R == alone.R);
  }

  TEST_CASE("beside a live engine: answers in order; stop answers every one that waits; destroyed in the middle") {
    const std::string one = patch({slot("synth", "warm-pad", 0.8)}, master(0.5));
    Live l;
    l.post(ask(one, 11));
    REQUIRE(l.hears("\"re\":11"));
    CHECK(field(l.said.substr(l.said.find("\"re\":11")), "lufs") < -10);
    for (int id = 21; id < 27; ++id) l.post(ask(one, id));
    l.post(R"({"v":1,"op":"loudness","id":30,"action":"stop"})");
    for (int id = 21; id < 27; ++id) CHECK(l.hears("\"re\":" + std::to_string(id)));
    CHECK(l.hears("\"stopped\":true"));
    l.post(ask(one, 41));
    CHECK(l.hears("\"re\":41"));  // and it starts again
    l.post(ask(one, 42));
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
  }
}
