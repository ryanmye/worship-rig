// LEAN (D94): a song that asks for less memory (`patch.halfMemory`, `slots.<i>.reach`): half the bytes, only the samples
// its keys use, and any other once it is played. A song that doesn't ask plays the same bits as ever, also right after one
// that did, on the same instrument.
#include <cmath>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <string>
#include <vector>

#include <unistd.h>

#include "io/wav.h"
#include "samples/cache_service.h"
#include "test_model_util.h"

using rigtest::contains;
using t13::kSR;

namespace {

/** "kit": two layers (soft to 63, loud from 64) of tones every 4 semitones from C3 to C6, each 0.5 s, mono. */
struct Kit {
  std::filesystem::path dir;
  std::string app, user;
  static constexpr int kLow = 48, kHigh = 84, kStep = 4, kKeys = 10;
  static constexpr double kMb = 2 * kKeys * 0.5 * kSR * 4 / (1024 * 1024);
  Kit() {
    dir = std::filesystem::temp_directory_path() / ("rig-light-" + std::to_string(::getpid()));
    std::string layers;
    for (int l = 0; l < 2; ++l) {
      const auto at = dir / ("v" + std::to_string(l));
      std::filesystem::create_directories(at);
      std::string notes;
      for (int k = kLow; k <= kHigh; k += kStep) {
        std::vector<float> x(static_cast<std::size_t>(0.5 * kSR));
        const double hz = 440 * std::pow(2, (k - 69) / 12.0);
        for (std::size_t i = 0; i < x.size(); ++i) {
          const double p = 6.283185307179586 * hz * static_cast<double>(i) / kSR;
          x[i] = static_cast<float>(0.3 * std::sin(p) + (l ? 0.1 : 0.03) * std::sin((k % 5 + 2) * p));
        }
        REQUIRE(rig::io::writeWavF32((at / (std::to_string(k) + ".wav")).generic_string(), {x}, kSR));
        notes += (notes.empty() ? "" : ",") + std::to_string(k);
      }
      layers += std::string(l ? "," : "") + R"({"vel":)" + (l ? "[64,127]" : "[0,63]") + R"(,"dir":")" + at.generic_string() +
                R"(","notes":[)" + notes + "]}";
    }
    app = RIG_REPO_DIR "/app";
    user = (dir / "manifest.json").generic_string();
    std::ofstream(user) << R"([{"id":"kit","name":"Kit","ext":"wav","release":0.05,"layers":[)" << layers << "]}]";
  }
  ~Kit() {
    std::error_code ec;
    std::filesystem::remove_all(dir, ec);
  }
};

std::string song(const std::string &place = "", bool half = false, const std::string &id = "user:kit") {
  return std::string("{") + (half ? "\"halfMemory\":true," : "") + "\"slots\":[" + t13::slot("sampler", id, 1, place) +
         "],\"fx\":{\"master\":{\"volume\":0.5}}}";
}

struct E : t13::Eng {
  explicit E(const Kit &k) : t13::Eng(true, kSR, k.app, k.user) {}
  rig::samples::CacheServiceImpl &svc() {
    return *dynamic_cast<rig::samples::CacheServiceImpl *>(model().service(rig::CacheService::kName));
  }
  double mb() { return svc().cache().decodedMB(); }
  long stat(const std::string &key) {
    const std::string s = call(R"({"v":1,"op":"get","id":9,"what":"stats"})");
    const std::size_t at = s.find("\"" + key + "\":");
    REQUIRE(at != std::string::npos);
    return std::strtol(s.c_str() + at + key.size() + 3, nullptr, 10);
  }
  double estimate(const std::string &patch) {
    const std::string s = call(R"({"v":1,"op":"cache","id":9,"action":"estimate","patches":[)" + patch + "]}");
    const std::size_t at = s.find("\"mb\":");
    REQUIRE(at != std::string::npos);
    return std::strtod(s.c_str() + at + 5, nullptr);
  }
  std::string status(const std::string &patch) {
    return call(R"({"v":1,"op":"get","id":9,"what":"sampleStatus","patches":[)" + patch + "]}");
  }
  /** What notes at these times render to, from `from` (s) on. */
  std::vector<float> play(double from, const std::vector<std::pair<int, int>> &notes) {
    until(from);
    const std::size_t a = L.size();
    double t = from + 0.01;
    for (const auto &[n, v] : notes) on(n, t, v), off(n, t + 0.2), t += 0.3;
    until(t + 0.4);
    return {L.begin() + static_cast<std::ptrdiff_t>(a), L.end()};
  }
};

double worst(const std::vector<float> &a, const std::vector<float> &b) {
  REQUIRE(a.size() == b.size());
  double w = 0;
  for (std::size_t i = 0; i < a.size(); ++i) w = std::max(w, std::fabs(static_cast<double>(a[i]) - b[i]));
  return w;
}

const std::vector<std::pair<int, int>> kNotes = {{60, 40}, {63, 100}, {66, 30}, {71, 120}};

}  // namespace

TEST_SUITE("lightsong") {
  TEST_CASE("halfMemory: half the bytes, the same music to 16 bits; the next song without it is the old one, bit for bit") {
    Kit kit;
    E plain(kit), half(kit);
    REQUIRE(plain.use(song()));
    REQUIRE(half.use(song("", true)));
    CHECK(plain.mb() == doctest::Approx(Kit::kMb).epsilon(0.02));
    CHECK(half.mb() == doctest::Approx(Kit::kMb / 2).epsilon(0.02));
    CHECK(half.estimate(song("", true)) == doctest::Approx(half.mb()).epsilon(0.001));
    const auto a = plain.play(0, kNotes), b = half.play(0, kNotes);
    const double w = worst(a, b);
    INFO("worst ", w);
    CHECK(w > 0);
    CHECK(w < 1.0 / 32768);
    // the same instrument, asked for as ever: its own float samples on a channel of its own
    const long reused = half.stat("channelsReused");
    REQUIRE(half.use(song()));
    REQUIRE(plain.use(song()));
    CHECK(half.stat("channelsReused") == reused);
    CHECK(worst(plain.play(3, kNotes), half.play(3, kNotes)) == 0);
  }

  TEST_CASE("reach: only the samples those keys use, and every note among them is bit for bit what it was") {
    Kit kit;
    E plain(kit), some(kit);
    REQUIRE(plain.use(song()));
    REQUIRE(some.use(song(R"("reach":[60,72])")));
    // C4 E4 G#4 C5 of ten, in both layers
    CHECK(some.mb() == doctest::Approx(Kit::kMb * 4 / 10).epsilon(0.02));
    CHECK(worst(plain.play(0, kNotes), some.play(0, kNotes)) == 0);
    CHECK(some.stat("samplesReached") == 0);
    // counted from the key as it is played: an octave up needs the samples an octave up
    E up(kit), upAll(kit);
    REQUIRE(up.use(song(R"("octave":1,"reach":[60,72])")));
    REQUIRE(upAll.use(song(R"("octave":1)")));
    CHECK(worst(upAll.play(0, kNotes), up.play(0, kNotes)) == 0);
    CHECK(up.stat("samplesReached") == 0);
  }

  TEST_CASE("a key outside plays at once from the nearest sample there is, and from its own the next time") {
    Kit kit;
    for (const bool half : {false, true}) {
      CAPTURE(half);
      E all(kit), some(kit);
      REQUIRE(all.use(song("", half)));
      REQUIRE(some.use(song(R"("reach":[60,64])", half)));
      const double before = some.mb();
      const auto a = all.play(0, {{84, 100}}), b = some.play(0, {{84, 100}});
      CHECK(t13::rms(b, 0.05, 0.15) > 0.3 * t13::rms(a, 0.05, 0.15));  // not silence
      CHECK(worst(a, b) > 0.01);                                      // from another sample
      some.until(2), all.until(2);
      CHECK(some.stat("samplesReached") == 1);  // its own, in the layer that was played
      CHECK(some.mb() == doctest::Approx(before + Kit::kMb / 20 * (half ? 0.5 : 1)).epsilon(0.02));
      CHECK(worst(all.play(2, {{84, 100}, {62, 100}}), some.play(2, {{84, 100}, {62, 100}})) == 0);
      CHECK(some.stat("samplesReached") == 1);
      some.play(4, {{84, 20}});  // softly: the other layer's
      some.until(5.5);
      CHECK(some.stat("samplesReached") >= 2);
    }
  }

  TEST_CASE("the shim, which asks by instrument, hears that such a song is loaded; a bad reach is none") {
    Kit kit;
    E e(kit);
    const std::string one = R"({"slots":[)" + t13::slot("sampler", "user:kit") + "]}";
    CHECK(contains(e.status(one), "\"loaded\":[false]"));
    e.call(R"({"v":1,"op":"cache","id":5,"action":"preload","pin":"replace","patches":[)" +
           song(R"("reach":[60,72])", true) + "]}");
    CHECK(contains(e.status(one), "\"loaded\":[true]"));
    CHECK(contains(e.status(song(R"("reach":[60,72])", true)), "\"loaded\":[true]"));
    for (const char *bad : {R"("reach":[72,60])", R"("reach":[60])", R"("reach":"all")", R"("reach":[-3,60])"}) {
      INFO(bad);
      CHECK(e.estimate(song(bad)) == doctest::Approx(e.estimate(song())));
    }
  }
}
