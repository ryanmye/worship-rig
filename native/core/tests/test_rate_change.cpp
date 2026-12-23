// A held note through a change of sample rate (2.10): headphones at 44.1 kHz plugged into a Mac that plays at 48, an
// interface at 96. Whatever plays the note, it goes on at its pitch, its level and its colour: as on a Mac that had
// the new rate all along.
#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <tuple>

#include "doctest.h"
#include "io/wav.h"
#include "test_drone_util.h"
#include "test_model_util.h"

using namespace t13;

namespace {

constexpr double kPi = 3.14159265358979323846;
constexpr double kSwitch = 0.8, kAfter = 1.4;

struct Case {
  std::string name, patch;  // patch empty = the drone
  int vel = 100;
  std::string drone = "", user = "";
};

void setRate(Eng &e, double rate) {
  rig_device_info d{};
  d.struct_size = sizeof d;
  d.sample_rate = rate;
  d.channels = 2;
  rig_host_audio_started(e.e, &d);
}

/** What is heard after kSwitch of a note held since 0.05 s on a device at `from`, `to` from kSwitch on. */
std::vector<float> play(const Case &c, double from, double to) {
  Eng e(true, from, RIG_REPO_DIR "/app", c.user);
  if (!c.patch.empty()) {
    REQUIRE_MESSAGE(e.use(c.patch), c.name);
    e.on(60, 0.05, c.vel);
  } else {
    e.call(R"({"v":1,"op":"drone","id":9,"files":[{"name":"Pad - C.wav","path":")" RIG_REPO_DIR
           R"(/test/phase1/engine/fixtures/pads/Test Pad - C.wav"}]})");
    t16::droneConfig(e, c.drone, 0);
    t16::droneKey(e, 0, false, 0);
  }
  e.render(static_cast<std::size_t>(kSwitch * from / 128) * 128, 128);
  if (to != from) setRate(e, to);
  auto o = e.render(static_cast<std::size_t>(kAfter * to / 128) * 128, 128);
  std::vector<float> m(o[0].size());
  for (std::size_t i = 0; i < m.size(); ++i) m[i] = 0.5f * (o[0][i] + 0.7f * o[1][i]);
  return m;
}

double levelDb(const std::vector<float> &x, double a, double b, double sr) {
  double s = 0;
  std::size_t n = 0;
  for (auto i = static_cast<std::size_t>(a * sr); i < std::min(x.size(), static_cast<std::size_t>(b * sr)); ++i, ++n)
    s += static_cast<double>(x[i]) * x[i];
  return 10 * std::log10(s / static_cast<double>(std::max<std::size_t>(n, 1)) + 1e-14);
}

/** Magnitudes on a grid of 10 cents from 80 Hz over 7 octaves, of 0.6 s from 0.3 s on. */
std::vector<double> spectrum(const std::vector<float> &x, double sr) {
  const auto i0 = static_cast<std::size_t>(0.3 * sr), n = static_cast<std::size_t>(0.6 * sr);
  std::vector<double> w(n), out(840);
  for (std::size_t i = 0; i < n; ++i)
    w[i] = x[i0 + i] * (0.5 - 0.5 * std::cos(2 * kPi * static_cast<double>(i) / static_cast<double>(n)));
  for (std::size_t k = 0; k < out.size(); ++k) {
    const double c = 2 * std::cos(2 * kPi * 80 * std::pow(2.0, static_cast<double>(k) / 120) / sr);
    double s1 = 0, s2 = 0;
    for (double v : w) {
      const double s0 = v + c * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    out[k] = std::sqrt(std::max(0.0, s1 * s1 + s2 * s2 - c * s1 * s2)) / static_cast<double>(n);
  }
  return out;
}

struct Drift {
  double cents, first, later, top;  // dB: the first 0.3 s, the rest, and above 2.5 kHz
};
Drift drift(const std::vector<float> &want, const std::vector<float> &got, double sr) {
  Drift d{};
  const std::vector<double> a = spectrum(want, sr), b = spectrum(got, sr);
  double best = -1, ta = 0, tb = 0;
  for (int s = -130; s <= 130; ++s) {
    double ab = 0, aa = 0, bb = 0;
    for (int i = std::max(0, -s); i < static_cast<int>(a.size()) - std::max(0, s); ++i) {
      const double x = a[static_cast<std::size_t>(i)], y = b[static_cast<std::size_t>(i + s)];
      ab += x * y, aa += x * x, bb += y * y;
    }
    const double r = ab / std::sqrt(aa * bb + 1e-30);
    if (r > best) best = r, d.cents = s * 10.0;
  }
  double all = 0;
  for (double v : a) all += v * v;
  ta = tb = 1e-5 * all;  // a sine has no top: its noise says nothing
  for (std::size_t k = 597; k < a.size(); ++k) ta += a[k] * a[k], tb += b[k] * b[k];
  d.top = 10 * std::log10((tb + 1e-16) / (ta + 1e-16));
  d.first = levelDb(got, 0.02, 0.3, sr) - levelDb(want, 0.02, 0.3, sr);
  d.later = levelDb(got, 0.3, 1.4, sr) - levelDb(want, 0.3, 1.4, sr);
  return d;
}

}  // namespace

TEST_SUITE("ratechange") {
  TEST_CASE("a held note keeps its pitch, level and colour when the device's rate changes") {
    // a sound of My Samples with one layer: soft notes go through a low-pass of their own
    const auto dir = std::filesystem::temp_directory_path() / ("rig-ratechange-" + std::to_string(std::rand()));
    std::filesystem::create_directories(dir);
    const std::string user = (dir / "user.json").generic_string();
    std::ofstream(user) << R"({"instruments":[{"id":"str","name":"str","ext":"wav","category":"strings","layers":)"
                        << R"([{"vel":[0,127],"files":{"C4":")" << (dir / "C4.wav").generic_string()
                        << R"("}}]}]})";
    std::vector<float> saw(3 * 44100);
    for (std::size_t i = 0; i < saw.size(); ++i)
      for (int h = 1; h <= 40; ++h)
        saw[i] += static_cast<float>(0.3 / h * std::sin(2 * kPi * 261.6256 * h * static_cast<double>(i) / 44100));
    REQUIRE(rig::io::writeWavF32((dir / "C4.wav").string(), {saw}, 44100));
    const auto one = [](const char *type, const char *id, const std::string &extra = "") {
      return patch({slot(type, id, 1, extra)});
    };
    std::vector<Case> cases = {
        {"strings of My Samples, soft", one("sampler", "user:str"), 30, "", user},
        {"piano", one("sampler", "salamander-piano")},
        {"marimba", one("sampler", "marimba"), 60},
        {"organ", one("organ", "full")},
        {"warm pad", one("synth", "warm-pad")},
        {"strings", one("synth", "strings")},
        {"glass pad", one("synth", "glass-pad")},
        {"FM piano", one("synth", "dx-epiano")},
        {"Juno pad", one("synth", "juno-pad")},
        {"square lead", one("synth", "square-lead")},
        {"shimmer pad", one("synth", "shimmer-pad")},
        {"brass, with an EQ", one("synth", "analog-brass", R"("eq":{"bands":[{"type":"peak","hz":900,"db":9,"q":1}]})")},
        {"drone", "", 0, R"({"mode":"synth","gain":1,"fade":0.1})"},
        {"drone from a pad file", "", 0, R"({"mode":"files","gain":1,"fade":0.1})"},
    };
    if (const char *more = std::getenv("RIG_RATE_IDS")) {  // "synth/bell organ/church ...": any of the catalogue
      cases.clear();
      std::istringstream in(more);
      for (std::string id; in >> id;)
        cases.push_back({id, one(id.substr(0, id.find('/')).c_str(), id.substr(id.find('/') + 1).c_str())});
    }
    for (const Case &c : cases) {
      for (const double to : {44100.0, 96000.0}) {
        const Drift d = drift(play(c, to, to), play(c, 48000, to), to);
        char line[160];
        std::snprintf(line, sizeof line, "%s at %.0f: %.0f cents, %+.2f dB at first, %+.2f dB later, %+.2f dB on top",
                      c.name.c_str(), to, d.cents, d.first, d.later, d.top);
        CAPTURE(line);
        if (std::getenv("RIG_RATE_IDS") || std::getenv("RIG_RATE_SHOW")) std::printf("%s\n", line);
        CHECK(d.cents == 0);
        CHECK(std::fabs(d.first) < 0.4);
        CHECK(std::fabs(d.later) < 0.4);
        CHECK(std::fabs(d.top) < 1);
      }
    }
    std::error_code ec;
    std::filesystem::remove_all(dir, ec);
  }
}
