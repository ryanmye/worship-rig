// STEMS (2.6, D78): a take with each part in its own file (src/rec/parts.h). What must hold: the parts, the drone, the
// plugin sounds and the Effects file add up to the mix before Lo-fi and the master; every file has the same length;
// Mix.wav is the file a take without parts gives; and nothing of it is there when the option is off.
#include <atomic>
#include <chrono>
#include <cmath>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <map>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <unistd.h>
#include <vector>

#include "thread_clock.h"
#include "api/engine.h"
#include "doctest.h"
#include "helpers.h"
#include "io/wav.h"
#include "rec/rec.h"
#include "test_drone_util.h"
#include "test_model_util.h"
#include "test_pad_util.h"

using namespace rigtest;
namespace fs = std::filesystem;
using rig::rec::PartFile;
using rig::rec::PartsTake;

namespace {

#if defined(__SANITIZE_ADDRESS__) || defined(__SANITIZE_THREAD__)
constexpr bool kSanitized = true;
#elif defined(__has_feature)
#if __has_feature(address_sanitizer) || __has_feature(thread_sanitizer) || __has_feature(undefined_behavior_sanitizer)
constexpr bool kSanitized = true;
#else
constexpr bool kSanitized = false;
#endif
#else
constexpr bool kSanitized = false;
#endif

struct Dir {
  fs::path p;
  explicit Dir(const char *name) : p(fs::temp_directory_path() / ("rig_parts_" + std::to_string(::getpid()) + name)) {
    fs::remove_all(p);
    fs::create_directories(p);
  }
  ~Dir() {
    std::error_code ec;
    fs::remove_all(p, ec);
  }
  /** The one take in here. */
  fs::path take() const {
    fs::path out;
    int n = 0;
    for (const auto &d : fs::directory_iterator(p))
      if (d.is_directory()) out = d.path(), ++n;
    REQUIRE(n == 1);
    return out;
  }
};

using Files = std::map<std::string, rig::io::WavData>;
Files wavs(const fs::path &dir) {
  Files out;
  for (const auto &f : fs::directory_iterator(dir)) {
    if (f.path().extension() != ".wav") continue;
    std::string err;
    REQUIRE_MESSAGE(rig::io::readWav(f.path().generic_string(), out[f.path().stem().generic_string()], &err), err);
  }
  return out;
}
std::string list(const Files &f) {
  std::string s;
  for (const auto &[k, w] : f) s += (s.empty() ? "" : "|") + k;
  return s;
}
bool sameLength(const Files &f) {
  for (const auto &[k, w] : f)
    if (w.frames() != f.at("Mix").frames() || w.ch.size() != 2) return false;
  return true;
}
/** The worst difference between everything but the mix (and the click) added up, and `l`/`r` from frame `from`. */
double sumDiff(const Files &f, const std::vector<float> &l, const std::vector<float> &r, std::size_t from) {
  const std::size_t n = f.at("Mix").frames();
  double worst = 0;
  for (std::size_t c = 0; c < 2; ++c) {
    std::vector<double> s(n, 0.0);
    for (const auto &[k, w] : f)
      if (k != "Mix" && k != "Click")
        for (std::size_t i = 0; i < n; ++i) s[i] += static_cast<double>(w.ch[c][i]);
    const std::vector<float> &want = c ? r : l;
    REQUIRE(want.size() >= from + n);
    for (std::size_t i = 0; i < n; ++i) worst = std::max(worst, std::fabs(s[i] - static_cast<double>(want[from + i])));
  }
  return worst;
}
double peak(const std::vector<float> &x, std::size_t a = 0, std::size_t b = SIZE_MAX) {
  double m = 0;
  for (std::size_t i = a; i < std::min(b, x.size()); ++i) m = std::max(m, std::fabs(static_cast<double>(x[i])));
  return m;
}
std::string recStart(const fs::path &dir, const char *names, bool parts = true) {
  return std::string(R"({"v":1,"op":"rec","action":"start","id":50,"dir":")") + dir.generic_string() + "\"" +
         (parts ? R"(,"parts":true)" : "") + (*names ? std::string(R"(,"names":)") + names : "") + "}";
}
std::string recNames(const char *names) {
  return std::string(R"({"v":1,"op":"rec","action":"names","id":51,"names":)") + names + "}";
}
const char *const kStop = R"({"v":1,"op":"rec","action":"stop","id":52})";
std::string slurp(const fs::path &p) {
  std::ifstream f(p, std::ios::binary);
  std::stringstream s;
  s << f.rdbuf();
  return s.str();
}

std::string voice(const char *id, double gain, double pan) {
  return R"({"instrument":{"type":"test","id":")" + std::string(id) + R"("},"gain":)" + t13::Eng::num(gain) + ",\"pan\":" +
         t13::Eng::num(pan) + R"(,"sends":{"reverb":0.6,"delay":0.5,"chorus":0.4},)" +
         R"("params":{"attack":0.01,"decay":0.1,"sustain":0.7,"release":0.4}})";
}

constexpr const char *kSongA = R"({"song":"Amazing Grace","slots":[{"part":"Keys","name":"Grand Piano"},)"
                               R"({"part":"Pad","name":"Warm / Wide: Pad"},null,null]})";
constexpr const char *kSongB = R"({"song":"Be Thou My Vision","slots":[{"part":"Keys","name":"Felt Piano"},null,)"
                               R"({"part":"Extra","name":"Bells"},null]})";

/** Two songs with Room, Echo and Chorus, a drone, a plugin's sound, the click, a PANIC and a Fade out; about 9 s. */
void service(t13::Eng &e, const fs::path &tmp, const std::function<void(double)> &at) {
  std::vector<float> rain(static_cast<std::size_t>(3 * t13::kSR));
  unsigned s = 1;
  for (float &v : rain) v = 0.1f * (static_cast<float>((s = s * 1664525u + 1013904223u) >> 8) / 8388608.0f - 1.0f);
  const std::string wav = (tmp / "rain.wav").generic_string();
  REQUIRE(rig::io::writeWavF32(wav, {rain}, t13::kSR));
  const std::string fx = R"("fx":{"reverb":{"size":0.6},"delay":{"feedback":0.4}})";
  REQUIRE(e.use(t13::patch({voice("sine", 0.7, -0.4), voice("saw", 0.3, 0.5), "null", "null"}, fx)));
  e.call(R"({"v":1,"op":"sound","action":"file","owner":"a","ref":"rain","path":")" + wav + "\"}");
  e.until(0.3);
  at(0.3);  // the take starts here
  e.on(57, 0.5);
  e.on(64, 0.6);
  e.until(1);
  t16::droneConfig(e, R"({"mode":"synth","gain":1,"fade":0.5})", 1);
  t16::droneKey(e, 2, false, 1);
  e.until(1.5);
  e.call(R"({"v":1,"op":"sound","action":"play","ref":"rain","room":0.7,"gain":0.8})");
  e.until(2.5);
  // the next song while the notes are held: the old sounds go on in the retiring channels
  REQUIRE(e.use(t13::patch({voice("saw", 0.4, 0.2), "null", voice("sine", 0.6, 0), "null"},
                           R"("fx":{"reverb":{"size":0.9},"delay":{"feedback":0.2}})")));
  at(2.5);
  e.off(57, 2.8);
  e.off(64, 3);
  e.on(72, 3.2);
  e.set("slots.0.gain", "0.8", 3.5, 0.5);
  e.until(5);
  e.call(R"({"v":1,"op":"play","e":"panic"})");
  e.until(5.6);
  e.on(60, 5.7);
  e.until(6.5);
  e.call(R"({"v":1,"op":"play","e":"off","n":60})");
  e.on(64, 6.6);
  e.until(7);
  e.call(R"({"v":1,"op":"play","e":"fade","seconds":0.5})");
  e.until(8);
}

}  // namespace

TEST_SUITE("rec_parts") {
  TEST_CASE("parts + drone + Plugin sounds + Effects = the mix before the master, across a song change and PANIC") {
    Dir d("_sum");
    fs::create_directories(d.p / "rec");
    t13::Eng e;
    REQUIRE(rig_test_tap(e.e, "fx.lofi.output") == RIG_OK);  // what goes into the master chain
    const long allocs = g_rtAllocs;
    std::size_t from = 0;
    service(e, d.p, [&](double t) {
      if (t > 1) {
        CHECK(contains(e.call(recNames(kSongB)), "\"done\":true"));
        return;
      }
      from = e.L.size();
      const std::string r = e.call(recStart(d.p / "rec", kSongA));
      REQUIRE_MESSAGE(contains(r, "\"ok\":true"), r);
      CHECK(contains(r, "\"state\":\"recording\""));
      CHECK(contains(r, "\"parts\":true"));
      CHECK(contains(e.call(recStart(d.p / "rec", kSongA)), "\"busy\""));
    });
    const std::string end = e.call(kStop);
    CHECK(contains(end, "\"state\":\"stopped\""));
    CHECK(contains(end, "\"files\":7"));
    CHECK(g_rtAllocs == allocs);
    const fs::path take = fs::directory_iterator(d.p / "rec")->path();
    CHECK(contains(end, (take.generic_string() + "\"").c_str()));
    CHECK(take.filename().generic_string().ends_with(" Amazing Grace + 1 more"));
    const Files f = wavs(take);
    CHECK(list(f) == "Drone|Effects|Extra - Bells|Keys - Grand Piano + 1 more|Mix|Pad - Warm Wide Pad|Plugin sounds");
    CHECK(sameLength(f));
    CHECK(f.at("Mix").frames() == e.L.size() - from);
    const double worst = sumDiff(f, e.L, e.R, from);
    MESSAGE("parts against the mix before the master: worst sample " << worst << ", the mix peaks at " << peak(e.L));
    CHECK(peak(e.L) > 0.2);
    CHECK(worst < 2e-6);
    for (const auto &[k, w] : f) CHECK_MESSAGE(peak(w.ch[0]) > 1e-3, k);
    // a part that comes in late is silent until then, at the same place as in the mix
    const auto late = static_cast<std::size_t>(2 * t13::kSR);
    CHECK(peak(f.at("Extra - Bells").ch[0], 0, late) == 0);
    CHECK(slurp(take / "What played.txt") == "0:00  Amazing Grace\n      Keys: Grand Piano\n      Pad: Warm / Wide: Pad\n"
                                             "0:02  Be Thou My Vision\n      Keys: Felt Piano\n      Extra: Bells\n");
  }

  TEST_CASE("Mix.wav is the file a take without parts gives, byte for byte; the option off makes one plain file") {
    Dir d("_mix");
    std::string plain, withParts;
    for (const bool parts : {false, true}) {
      const fs::path to = d.p / (parts ? "on" : "off");
      fs::create_directories(to);
      t13::Eng e;
      service(e, d.p, [&](double t) {
        if (t < 1) e.call(recStart(to, parts ? kSongA : "", parts));
      });
      e.call(kStop);
      const fs::path at = fs::directory_iterator(to)->path();
      CHECK(fs::is_directory(at) == parts);
      (parts ? withParts : plain) = slurp(parts ? at / "Mix.wav" : at);
    }
    REQUIRE(plain.size() > 1000000);
    CHECK(plain == withParts);
  }

  TEST_CASE("the click has a file of its own only when recordings have the click") {
    for (const bool rec : {false, true}) {
      Dir d("_click");
      t13::Eng e;
      REQUIRE(e.use(t13::patch({voice("sine", 0.7, 0), "null", "null", "null"})));
      e.call(std::string(R"({"v":1,"op":"click","action":"config","id":4,"output":"main","level":1,"record":)") +
             (rec ? "true" : "false") + "}");
      e.call(R"({"v":1,"op":"song","id":3,"tempo":120})");
      e.call(R"({"v":1,"op":"click","action":"start","id":6,"when":0.05})");
      e.call(recStart(d.p, ""));
      e.on(60, 0.1);
      e.until(2);
      e.call(kStop);
      const Files f = wavs(d.take());
      CHECK(list(f) == (rec ? "Click|Effects|Mix|Sound 1" : "Effects|Mix|Sound 1"));
      CHECK(sameLength(f));
    }
  }

  TEST_CASE("other output pairs and Surround's room are in the sum too") {
    {
      Dir d("_pairs");
      rig_config cfg;
      rig_config_init(&cfg);
      cfg.mode = RIG_MODE_OFFLINE;
      cfg.flags = RIG_FLAG_TEST_API;
      cfg.sample_rate = 48000;
      cfg.output_channels = 4;
      cfg.seed = 7;
      cfg.on_event = [](void *, const char *, size_t) {};
      rig_engine *e = rig_create(&cfg, nullptr);
      REQUIRE(e);
      const auto post = [&](const std::string &m) { rig_post(e, m.data(), m.size()); };
      post(R"({"v":1,"op":"hello","protocol":1,"id":1})");
      post(R"({"v":1,"op":"audio","action":"start","id":2})");
      std::string two = voice("saw", 0.3, 0.5);
      two.insert(two.size() - 1, R"(,"output":2)");
      post(R"({"v":1,"op":"prepare","id":3,"patch":)" + t13::patch({voice("sine", 0.2, 0), two, "null", "null"}) + "}");
      post(R"({"v":1,"op":"commit","token":1,"id":4})");
      post(recStart(d.p, ""));
      post(R"({"v":1,"op":"play","e":"on","n":57,"vel":90,"when":0.1})");
      post(R"({"v":1,"op":"play","e":"off","n":57,"when":1})");
      std::vector<std::vector<float>> o(4, std::vector<float>(96000));
      float *p[4] = {o[0].data(), o[1].data(), o[2].data(), o[3].data()};
      REQUIRE(rig_offline_render(e, p, 4, 96000) == RIG_OK);
      post(kStop);
      rig_destroy(e);
      const Files f = wavs(d.take());
      CHECK(list(f) == "Effects|Mix|Sound 1|Sound 2");
      CHECK(peak(o[2]) > 0.01);
      // the same song all on Main, tapped before the master
      t13::Eng m(true, 48000);
      REQUIRE(rig_test_tap(m.e, "fx.lofi.output") == RIG_OK);
      REQUIRE(m.use(t13::patch({voice("sine", 0.2, 0), voice("saw", 0.3, 0.5), "null", "null"})));
      m.call(R"({"v":1,"op":"play","e":"on","n":57,"vel":90,"when":0.1})");
      m.call(R"({"v":1,"op":"play","e":"off","n":57,"when":1})");
      const auto want = m.render(96000, 128);
      const double worst = sumDiff(f, want[0], want[1], 0);
      MESSAGE("two output pairs: worst sample " << worst);
      CHECK(worst < 1e-5);
    }
    {
      Dir d("_around");
      padtest::PadApp app;
      t13::Eng e(true, t13::kSR, app.dir.generic_string());
      REQUIRE(rig_test_tap(e.e, "fx.lofi.output") == RIG_OK);
      REQUIRE(e.use(t13::patch({padtest::pad(R"("sends":{"reverb":0.5,"delay":0.3,"chorus":0})"), "null", "null",
                                "null"})));
      e.call(R"({"v":1,"op":"config","id":8,"surround":"headphones"})");
      e.call(R"({"v":1,"op":"play","e":"spot","spot":1,"pos":{"az":90,"el":0,"dist":4,"width":16},"seconds":0})");
      e.until(0.1);
      e.call(recStart(d.p, ""));
      const std::size_t from = e.L.size();
      e.call(R"({"v":1,"op":"play","e":"on","n":60,"vel":127,"when":0.2,"spot":1,)"
             R"("from":{"port":"@plugin:org.example.a#0","slot":0}})");
      e.until(3);
      e.call(kStop);
      const Files f = wavs(d.take());
      CHECK(list(f) == "Effects|Mix|Sound 1");
      const double worst = sumDiff(f, e.L, e.R, from);
      MESSAGE("Surround: worst sample " << worst << ", Effects peak " << peak(f.at("Effects").ch[1]));
      CHECK(peak(f.at("Effects").ch[1]) > 1e-3);
      CHECK(worst < 2e-6);
    }
  }

  TEST_CASE("a sample rate change ends the take with every file whole; a second take the same minute gets (2)") {
    Dir d("_rate");
    OfflineEngine e(48000);
    e.hello();
    e.call(R"({"v":1,"op":"audio","action":"start","id":2})");
    e.call(R"({"v":1,"op":"prepare","id":3,"patch":)" + t13::patch({voice("sine", 0.7, 0), "null", "null", "null"}) + "}");
    e.call(R"({"v":1,"op":"commit","token":1,"when":0})");
    e.call(recStart(d.p, ""));
    e.call(R"({"v":1,"op":"play","e":"on","n":60,"vel":100})");
    e.render(24000);
    rig_device_info info{};
    info.struct_size = sizeof info;
    info.sample_rate = 44100;
    info.channels = 2;
    rig_host_audio_started(e.e, &info);
    e.msgs.clear();
    e.render(1024);
    std::string all;
    for (auto &m : e.msgs) all += m;
    CHECK(contains(all, "\"state\":\"stopped\""));
    CHECK(contains(all, "sample rate changed"));
    CHECK(sameLength(wavs(d.take())));
    CHECK(contains(e.call(kStop), "\"path\":null"));
    // at once, before the audio thread has rendered again (an audio restart splits a take this way)
    e.call(recStart(d.p, R"({"song":"../..: a?"})"));
    e.render(1024);
    const std::string r = e.call(kStop);
    CHECK_MESSAGE(contains(r, "\"state\":\"stopped\""), r);
    CHECK(std::distance(fs::directory_iterator(d.p), fs::directory_iterator()) == 2);  // nothing left the folder
  }

  TEST_CASE("the ring takes a quantum whole or not at all, and says what it lost") {
    auto s = std::make_unique<rig::RecShared>();
    rig::RecUnit u(s.get());
    auto ring = std::make_unique<rig::rec::PartsRing>();
    s->parts = ring.get();
    rig::PartsTap *tap = u.asParts();
    rig::Bus mix, part;
    mix.clear(2);
    part.clear(1);
    rig::UnitIO io;
    io.in = &mix;
    const rig::RenderContext ctx{0, 48000, 0, rig::UnitSlot::Recorder, nullptr};
    const std::size_t rec = 2 + 4 * rig::kQ, cap = rig::rec::PartsRing::kFloats / rec;
    for (std::size_t q = 0; q < cap + 10; ++q) {
      mix.ch[0][0] = static_cast<float>(q);
      part.ch[0][5] = static_cast<float>(q) + 0.5f;
      REQUIRE(tap->beginParts());
      tap->addPart(3, part, true);
      u.process(ctx, io);
    }
    CHECK(ring->quanta.load() == cap);
    CHECK(ring->dropped.load() == 10 * rig::kQ);
    std::size_t bad = 0;
    std::uint32_t mask = 0, own = 0;
    for (std::size_t q = 0; q < cap; ++q) {
      float x[2 + 4 * rig::kQ];
      if (!ring->peek(mask, own) || mask != 8u || own != 8u) ++bad;
      ring->read(0, x, rec);
      const float want = static_cast<float>(q) + 0.5f;
      if (x[2] != static_cast<float>(q) || x[2 + 2 * rig::kQ + 5] != want || x[2 + 3 * rig::kQ + 5] != want) ++bad;
      ring->next(mask);
    }
    CHECK(bad == 0);
    CHECK_FALSE(ring->peek(mask, own));
    s->parts = nullptr;
    CHECK_FALSE(tap->beginParts());
  }

  TEST_CASE("headers: a long take of a part becomes RF64; names keep to letters a file can have") {
    PartFile f;
    Dir d("_head");
    REQUIRE(f.open((d.p / "a.wav").generic_string(), 48000, PartFile::Format::Float32));
    const std::string small = f.header(48000), big = f.header(std::uint64_t{48000} * 3600 * 4);
    CHECK(small.size() == 94);
    CHECK(big.size() == 94);
    CHECK(small.substr(0, 4) == "RIFF");
    CHECK(small.substr(12, 4) == "JUNK");
    CHECK(big.substr(0, 4) == "RF64");
    CHECK(big.substr(12, 4) == "ds64");
    std::uint64_t data = 0;
    for (int i = 7; i >= 0; --i) data = data << 8 | static_cast<unsigned char>(big[28 + static_cast<std::size_t>(i)]);
    CHECK(data == std::uint64_t{48000} * 3600 * 4 * 8);
    using rig::rec::fileWords;
    CHECK(fileWords("  ..Oh / Come:  All\n") == "Oh Come All");
    CHECK(fileWords("...") == "");
    const std::string e30 = [] { std::string s; for (int i = 0; i < 40; ++i) s += "\xC3\xA9"; return s; }();
    CHECK(fileWords(e30).size() == 60);
    CHECK(fileWords("a" + e30).size() == 59);  // not half an e-acute
  }

  TEST_CASE("realtime: the writer thread; stop answers at once and says `saving`; a nearly full disk ends the take") {
    Dir d("_live");
    std::string all;
    std::mutex mu;
    struct Sink {
      std::string *all;
      std::mutex *mu;
    } sink{&all, &mu};
    rig_config cfg;
    rig_config_init(&cfg);
    cfg.sample_rate = 48000;
    const std::string dir = d.p.generic_string();
    cfg.recordings_dir = dir.c_str();
    cfg.on_event = [](void *u, const char *j, size_t n) {
      auto *s = static_cast<Sink *>(u);
      std::lock_guard<std::mutex> lk(*s->mu);
      s->all->append(j, n);
    };
    cfg.event_user = &sink;
    rig_engine *e = rig_create(&cfg, nullptr);
    REQUIRE(e);
    const auto post = [&](const std::string &m) { rig_post(e, m.data(), m.size()); };
    const auto wait = [&](const char *needle, int ms) {
      for (int i = 0; i < ms; ++i) {
        {
          std::lock_guard<std::mutex> lk(mu);
          if (all.find(needle) != std::string::npos) return true;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
      }
      return false;
    };
    post(R"({"v":1,"op":"hello","protocol":1,"app":"t","id":1})");
    post(R"({"v":1,"op":"audio","action":"start","id":2})");
    post(R"({"v":1,"op":"prepare","id":3,"patch":)" +
         t13::patch({voice("saw", 0.5, 0), voice("sine", 0.5, 0), "null", "null"}) + "}");
    post(R"({"v":1,"op":"commit","token":1,"id":4})");
    REQUIRE(wait("\"re\":4,", 3000));
    std::atomic<bool> stop{false};
    std::thread audio([&] {
      std::vector<float> l(480), r(480);
      float *p[2] = {l.data(), r.data()};
      auto next = std::chrono::steady_clock::now();
      while (!stop) {
        rig_render(e, p, 2, 480, 0);
        next += std::chrono::milliseconds(10);
        std::this_thread::sleep_until(next);
      }
    });
    const auto startTake = [&] {
      post(R"({"v":1,"op":"rec","action":"start","parts":true,"id":5,"names":)" + std::string(kSongA) + "}");
      REQUIRE(wait("\"re\":5,", 3000));
      {
        std::lock_guard<std::mutex> lk(mu);
        REQUIRE_MESSAGE(contains(all, "\"parts\":true"), all);
      }
      post(R"({"v":1,"op":"play","e":"on","n":57,"vel":100})");
    };
    startTake();
    std::this_thread::sleep_for(std::chrono::milliseconds(1300));
    const Files mid = wavs(d.take());  // a crash now leaves files that line up
    CHECK(mid.size() == 4);
    CHECK(sameLength(mid));
    CHECK(mid.at("Mix").frames() > 24000);
    CHECK(wait("\"level\":{", 1000));
    post(R"({"v":1,"op":"rec","action":"stop","id":6})");
    REQUIRE(wait("\"re\":6,", 3000));
    REQUIRE(wait("\"state\":\"stopped\"", 3000));
    {
      std::lock_guard<std::mutex> lk(mu);
      CHECK(contains(all, "\"saving\":true"));
      CHECK(all.find("\"saving\":true") < all.find("\"state\":\"stopped\""));
      CHECK(contains(all, "\"files\":4"));
      CHECK_FALSE(contains(all, "droppedFrames"));
      all.clear();
    }
    const Files done = wavs(d.take());
    CHECK(sameLength(done));
    CHECK(done.at("Mix").frames() > 48000);
    CHECK(d.take().filename().generic_string().ends_with(" Amazing Grace"));
    fs::remove_all(d.take());

    startTake();
    PartsTake::freeForTest = 1 << 20;
    CHECK(wait("\"state\":\"error\"", 3000));
    post(R"({"v":1,"op":"rec","action":"start","parts":true,"id":7})");  // and none starts on it
    CHECK(wait("\"re\":7,\"ok\":false", 3000));
    PartsTake::freeForTest = -1;
    {
      std::lock_guard<std::mutex> lk(mu);
      CHECK(contains(all, "The disk is nearly full."));
      all.clear();
    }
    const Files saved = wavs(d.take());
    CHECK(sameLength(saved));
    CHECK(saved.at("Mix").frames() > 24000);
    fs::remove_all(d.take());

    startTake();  // rig_destroy with a take open: the files are closed first
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    stop = true;
    audio.join();
    rig_destroy(e);
    const Files last = wavs(d.take());
    CHECK(last.size() == 4);
    CHECK(sameLength(last));
    CHECK(last.at("Mix").frames() > 4800);
  }

  TEST_CASE("what it costs the audio thread: sixteen places, the drone, Effects, a sound and the click") {
    auto s = std::make_unique<rig::RecShared>();
    rig::RecUnit u(s.get());
    auto ring = std::make_unique<rig::rec::PartsRing>();
    s->parts = ring.get();
    rig::PartsTap *tap = u.asParts();
    rig::Bus b;
    b.clear(2);
    for (std::size_t i = 0; i < rig::kQ; ++i) b.ch[0][i] = b.ch[1][i] = 0.25f;
    rig::UnitIO io;
    io.in = &b;
    const rig::RenderContext ctx{0, 48000, 0, rig::UnitSlot::Recorder, nullptr};
    constexpr int kN = 1000;
    // this thread's own time: a shared machine's pauses are not the recorder's
    const auto now = [] {
      timespec ts{};
      clock_gettime(CLOCK_THREAD_CPUTIME_ID, &ts);
      return static_cast<double>(ts.tv_sec) * 1e6 + static_cast<double>(ts.tv_nsec) / 1e3;
    };
    const double t0 = now();
    for (int q = 0; q < kN; ++q) {
      tap->beginParts();
      for (unsigned t = 0; t < rig::kPartTracks; ++t) tap->addPart(t, b, true);
      u.process(ctx, io);
    }
    const double us = (now() - t0) / kN;
    MESSAGE("a quantum with all 21 files: " << us << " us of " << 128 / 0.048 << " us");
    if (!kSanitized) CHECK(us < 100);  // 116 us under TSan on a CI machine
  }
}
