// FULLER (D83): samples the cache refused for room come back while the song plays: a realtime engine with a small cache,
// two or three samplers of generated WAVs (one loud sample each, so that a peak says whether it is there), and songs that
// don't fit beside each other.
#include <unistd.h>

#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <filesystem>
#include <mutex>
#include <string>
#include <thread>
#include <tuple>
#include <vector>

#include "api/engine.h"
#include "doctest.h"
#include "helpers.h"
#include "model/model.h"
#include "rig/rig_engine.h"
#include "samples/cache_service.h"

using Clock = std::chrono::steady_clock;

namespace {

constexpr int kSr = 48000;
constexpr double kSec = 5;  // mono float32: 0.92 MB a sample

/** 16-bit mono WAV of a sine. */
void writeWav(const std::string &path, double hz, double amp) {
  const auto n = static_cast<std::uint32_t>(kSec * kSr);
  std::FILE *f = std::fopen(path.c_str(), "wb");
  REQUIRE(f != nullptr);
  auto u32 = [&](std::uint32_t v) { std::fwrite(&v, 4, 1, f); };
  auto u16 = [&](std::uint16_t v) { std::fwrite(&v, 2, 1, f); };
  std::fwrite("RIFF", 1, 4, f), u32(36 + n * 2), std::fwrite("WAVEfmt ", 1, 8, f);
  u32(16), u16(1), u16(1), u32(kSr), u32(kSr * 2), u16(2), u16(16);
  std::fwrite("data", 1, 4, f), u32(n * 2);
  for (std::uint32_t i = 0; i < n; ++i)
    u16(static_cast<std::uint16_t>(static_cast<std::int16_t>(32000 * amp * std::sin(6.283185307 * hz * i / kSr))));
  std::fclose(f);
}

struct Files {
  std::string dir;
  Files() {
    dir = (std::filesystem::temp_directory_path() / ("rig_refill_" + std::to_string(::getpid()))).generic_string();
    std::filesystem::remove_all(dir);
    std::filesystem::create_directories(dir);
  }
  ~Files() { std::filesystem::remove_all(dir); }
  std::string list;
  /** Samples every 6 semitones from `lo`; the one at `loud` is 20 times as strong. */
  void add(const std::string &id, int lo, int n, int loud) {
    std::filesystem::create_directories(dir + "/" + id);
    std::string notes;
    for (int i = 0; i < n; ++i) {
      const int m = lo + 6 * i;
      writeWav(dir + "/" + id + "/" + std::to_string(m) + ".wav", 440 * std::pow(2, (m - 69) / 12.0), m == loud ? 0.8 : 0.04);
      notes += (i ? "," : "") + std::to_string(m);
    }
    list += (list.empty() ? "" : ",") + std::string(R"({"id":")") + id + R"(","name":")" + id + R"(","ext":"wav","notes":[)" +
            notes + R"(],"release":0.05,"layers":[{"vel":[0,127],"dir":")" + dir + "/" + id + R"("}]})";
  }
  std::string manifest() {
    const std::string p = dir + "/user-samples.json";
    std::FILE *f = std::fopen(p.c_str(), "wb");
    const std::string s = R"({"kind":"user-samples","instruments":[)" + list + "]}";
    std::fwrite(s.data(), 1, s.size(), f);
    std::fclose(f);
    return p;
  }
};

struct Rt {
  rig_engine *e = nullptr;
  std::mutex mu;
  std::string all, man;
  std::atomic<bool> stop{false};
  std::atomic<float> peak{0};
  std::thread audio;
  int id = 10;

  Rt(const std::string &manifest, std::uint32_t hardMb) : man(manifest) {
    rig_config cfg;
    rig_config_init(&cfg);
    cfg.mode = RIG_MODE_REALTIME;
    cfg.sample_rate = kSr;
    cfg.app_dir = RIG_REPO_DIR "/app";
    cfg.user_manifest = man.c_str();
    cfg.cache_mb = 4;  // hard: 6 MB, unless hardMb is more
    cfg.cache_hard_mb = hardMb;
    cfg.on_event = [](void *u, const char *j, size_t n) {
      auto *r = static_cast<Rt *>(u);
      std::lock_guard<std::mutex> lk(r->mu);
      r->all.append(j, n);
    };
    cfg.event_user = this;
    e = rig_create(&cfg, nullptr);
    REQUIRE(e != nullptr);
    ask(R"("op":"hello","protocol":1)");
    ask(R"("op":"audio","action":"start")");
    audio = std::thread([this] {
      std::vector<float> l(480), r(480);
      float *out[2] = {l.data(), r.data()};
      auto next = Clock::now();
      while (!stop) {
        rig_render(e, out, 2, 480, 0);
        float p = peak.load();
        for (float x : l) p = std::max(p, std::abs(x));
        peak = p;
        next += std::chrono::milliseconds(10);
        std::this_thread::sleep_until(next);
        if (Clock::now() > next + std::chrono::milliseconds(50)) next = Clock::now();
      }
    });
  }
  ~Rt() {
    stop = true;
    audio.join();
    rig_destroy(e);
  }
  std::string ask(const std::string &body, int ms = 20000) {
    const std::string re = "\"re\":" + std::to_string(++id) + ",", m = "{\"v\":1,\"id\":" + std::to_string(id) + "," + body + "}";
    REQUIRE(rig_post(e, m.data(), m.size()) == RIG_OK);
    for (const auto end = Clock::now() + std::chrono::milliseconds(ms); Clock::now() < end;) {
      {
        std::lock_guard<std::mutex> lk(mu);
        const auto at = all.find(re);
        if (at != std::string::npos) return all.substr(at, 6000);
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
    FAIL("no reply to " << body);
    return {};
  }
  void play(const char *what, int note) {
    const std::string m = std::string(R"({"v":1,"op":"play","e":")") + what + "\",\"vel\":100,\"n\":" + std::to_string(note) + "}";
    REQUIRE(rig_post(e, m.data(), m.size()) == RIG_OK);
  }
  void song(const std::string &inst, const std::string &place = "", const std::string &patch = "") {
    const std::string r = ask(R"("op":"prepare","patch":{"slots":[{"instrument":{"type":"sampler","id":"user:)" + inst +
                              R"("},"gain":1,"highNote":127,"mono":"off")" + place + "}]" + patch + "}");
    const auto at = r.find("\"token\":");
    REQUIRE(at != std::string::npos);
    ask(R"("op":"commit","token":)" + std::to_string(std::strtol(r.c_str() + at + 8, nullptr, 10)));
  }
  double stat(const char *key) {
    const std::string r = ask(R"("op":"get","what":"stats")"), k = std::string("\"") + key + "\":";
    const auto at = r.find(k);
    REQUIRE(at != std::string::npos);
    return std::strtod(r.c_str() + at + k.size(), nullptr);
  }
  /** Until nothing is missing (or `ms`): how many are. */
  int lackingAfter(int ms) {
    int n = 0;
    for (const auto end = Clock::now() + std::chrono::milliseconds(ms); Clock::now() < end;) {
      n = static_cast<int>(stat("samplesLacking"));
      if (!n) break;
      std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    return n;
  }
  float heard(int note) {
    std::this_thread::sleep_for(std::chrono::milliseconds(400));
    peak = 0;
    play("on", note);
    std::this_thread::sleep_for(std::chrono::milliseconds(400));
    const float p = peak.load();
    play("off", note);
    return p;
  }
};

}  // namespace

TEST_SUITE("sample_refill") {
  TEST_CASE("a song chosen while a big one still sounds gets every sample once that one is gone") {
    Files f;
    f.add("a", 48, 4, 60);  // 3.7 MB
    f.add("b", 48, 5, 72);  // 4.6 MB: fits alone (6 MB), not beside a; its loud sample is the last to be asked for
    Rt rt(f.manifest(), 0);
    rt.song("a");
    CHECK(rt.lackingAfter(5000) == 0);
    CHECK(rt.heard(60) > 0.1f);
    rt.play("on", 60);
    rt.song("b");  // a's voice and its table still hold a's samples
    CHECK(rt.stat("capRefused") > 0);
    rt.play("off", 60);
    CHECK(rt.lackingAfter(10000) == 0);
    CHECK(rt.stat("samplesRefilled") > 0);
    CHECK(rt.heard(72) > 0.1f);  // its own sample, not the quiet one a fourth below
    CHECK(rt.stat("decodedMB") <= 6.0);
    // back and forth: nothing is left out, nothing grows
    for (int i = 0; i < 3; ++i) {
      rt.song(i % 2 ? "b" : "a");
      CHECK(rt.lackingAfter(10000) == 0);
      CHECK(rt.stat("decodedMB") <= 6.0);
    }
  }

  TEST_CASE("a song that is too big by itself: the samples round the last note first; the Mac's own limit gives it room") {
    Files f;
    f.add("a", 48, 4, 60);
    f.add("c", 36, 8, 66);  // 7.3 MB
    const std::string m = f.manifest();
    {
      Rt rt(m, 0);
      rt.song("a");
      CHECK(rt.lackingAfter(5000) == 0);
      rt.song("c");
      rt.play("on", 66);
      rt.play("off", 66);
      std::this_thread::sleep_for(std::chrono::milliseconds(4000));
      const int lacks = rt.lackingAfter(100);
      CHECK(lacks > 0);
      CHECK(lacks <= 3);
      CHECK(rt.heard(66) > 0.1f);  // the one that is played is there
      CHECK(rt.stat("decodedMB") <= 6.0);
    }
    Rt rt(m, 9);
    rt.song("a");
    rt.song("c");
    CHECK(rt.lackingAfter(10000) == 0);
    CHECK(rt.heard(66) > 0.1f);
  }

  TEST_CASE("LEAN (D94): half the bytes; a key outside a place's reach brings its own sample while the song plays") {
    Files f;
    f.add("a", 48, 6, 78);  // 5.5 MB as floats; the loud one is the highest, out of reach
    Rt rt(f.manifest(), 0);
    rt.song("a", R"(,"reach":[48,60])", R"(,"halfMemory":true)");
    CHECK(rt.lackingAfter(5000) == 0);
    CHECK(rt.stat("decodedMB") == doctest::Approx(1.4).epsilon(0.05));  // three samples, 2 bytes a frame
    rt.play("on", 78);
    rt.play("off", 78);
    std::this_thread::sleep_for(std::chrono::milliseconds(600));
    CHECK(rt.stat("samplesReached") == 1);
    CHECK(rt.heard(78) > 0.1f);
    CHECK(rt.stat("decodedMB") == doctest::Approx(1.85).epsilon(0.05));
    // the same instrument in a song that doesn't ask: whole, and at 32 bits
    rt.song("a");
    CHECK(rt.lackingAfter(5000) == 0);
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    CHECK(rt.heard(78) > 0.1f);
    CHECK(rt.stat("referencedMB") == doctest::Approx(5.5).epsilon(0.05));
  }

  TEST_CASE("the iPad's limit and the default stay; a smaller one is not taken") {
    for (const auto &[profile, hard, want] : std::vector<std::tuple<rig_profile, std::uint32_t, int>>{
             {RIG_PROFILE_DESKTOP, 0, 1050}, {RIG_PROFILE_DESKTOP, 500, 1050}, {RIG_PROFILE_DESKTOP, 1638, 1638},
             {RIG_PROFILE_IPAD, 0, 320}, {RIG_PROFILE_IPAD, 1638, 320}}) {
      rig_config cfg;
      rig_config_init(&cfg);
      cfg.mode = RIG_MODE_OFFLINE;
      cfg.profile = profile;
      cfg.cache_hard_mb = hard;
      rig_engine *e = rig_create(&cfg, nullptr);
      REQUIRE(e != nullptr);
      auto *cs = dynamic_cast<rig::samples::CacheServiceImpl *>(
          reinterpret_cast<rig::Engine *>(e)->model().service<rig::CacheService>());
      REQUIRE(cs != nullptr);
      CHECK(cs->cache().hardCapBytes() == static_cast<std::uint64_t>(want) << 20);
      rig_destroy(e);
    }
  }
}
