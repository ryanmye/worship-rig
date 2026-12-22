// NEXTSONG (D91): a song's first notes before its others (which they are; a prepare that waits for them alone; the rest
// joining the playing song), and a song change that lets the old song go on as it was: held notes of every kind of
// instrument, the room, the pads that fade across. Each check of the sound is made with `carry` and without it.
#include <atomic>
#include <chrono>
#include <cmath>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "doctest.h"
#include "samples/cache_service.h"
#include "samples/first_notes.h"
#include "test_click_detector.h"
#include "test_model_util.h"

using rig::samples::firstNotes;
using t13::db;
using t13::Eng;
using t13::patch;
using t13::rms;
using t13::slot;

namespace {

rig::samples::SamplerDef defOf(int lo, int hi, int step, std::vector<std::pair<int, int>> layers) {
  rig::samples::SamplerDef d;
  for (const auto &l : layers) {
    rig::samples::Layer L;
    L.lo = l.first, L.hi = l.second;
    for (int m = lo; m <= hi; m += step) L.samples.push_back({m, "x"});
    d.layers.push_back(L);
  }
  return d;
}

/** The chosen notes of layer `l`. */
std::vector<int> chosen(const rig::samples::SamplerDef &d, const std::vector<char> &f, std::size_t l) {
  std::vector<int> out;
  std::size_t k = 0;
  for (std::size_t i = 0; i < d.layers.size(); ++i)
    for (const auto &s : d.layers[i].samples)
      if (f[k++] && i == l) out.push_back(s.midi);
  return out;
}

int farthest(const std::vector<int> &notes, int a, int b) {
  int far = 0;
  for (int k = a; k <= b; ++k) {
    int near = 999;
    for (int m : notes) near = std::min(near, std::abs(m - k));
    far = std::max(far, near);
  }
  return far;
}

/** A change from `a` to `b` at 1.5 s with note 60 held from 0.2 s; `opts` are extra members of the prepare. */
std::vector<float> change(const std::string &a, const std::string &b, const std::string &opts, double offAt = 9, double end = 3) {
  Eng e(true, t13::kSR, RIG_REPO_DIR "/app");
  REQUIRE(e.use(a));
  e.on(60, 0.2);
  if (offAt < 1.5) e.off(60, offAt);
  e.until(1.5);
  if (!b.empty()) {
    const std::string r = e.call(R"({"v":1,"op":"prepare","id":3)" + opts + R"(,"patch":)" + b + "}");
    REQUIRE(e.commit(std::strtol(r.c_str() + r.find("\"token\":") + 8, nullptr, 10)));
  }
  if (offAt >= 1.5 && offAt < 9) {
    e.until(offAt);
    e.off(60, offAt);
  }
  e.until(end);
  return e.L;
}

/** The largest difference between two renders in [a, b) seconds. */
double farOff(const std::vector<float> &x, const std::vector<float> &y, double a, double b) {
  double m = 0;
  for (auto i = static_cast<std::size_t>(a * t13::kSR); i < static_cast<std::size_t>(b * t13::kSR); ++i)
    m = std::max(m, std::fabs(static_cast<double>(x[i]) - static_cast<double>(y[i])));
  return m;
}

const char *const kCarry = R"(,"carry":true)";

}  // namespace

TEST_SUITE("next_song") {
  TEST_CASE("the first notes: the middle in the soft and medium layers, every key near a medium sample") {
    const auto d = defOf(21, 108, 3, {{0, 52}, {53, 96}, {97, 127}});
    const auto f = firstNotes(d, nullptr);
    CHECK(farthest(chosen(d, f, 1), 48, 79) <= 1);
    CHECK(farthest(chosen(d, f, 0), 48, 79) <= 1);
    CHECK(farthest(chosen(d, f, 1), 21, 108) <= rig::samples::kFirstReach);
    CHECK(chosen(d, f, 2).empty());
    const auto n = std::count(f.begin(), f.end(), 1);
    CHECK(n <= static_cast<long>(f.size()) * 2 / 5);
    // one layer, a sample for every key: a third of the middle
    const auto one = defOf(21, 108, 1, {{0, 127}});
    const auto g = firstNotes(one, nullptr);
    CHECK(farthest(chosen(one, g, 0), 48, 79) <= 1);
    CHECK(std::count(g.begin(), g.end(), 1) <= 20);
  }

  TEST_CASE("the first notes: what was played on it the last time, as loud as it was") {
    const auto d = defOf(21, 108, 3, {{0, 52}, {53, 96}, {97, 127}});
    rig::samples::PlayedNotes p;
    p.add(84, 120);
    p.add(87, 120);
    CHECK(firstNotes(d, &p) == firstNotes(d, nullptr));  // two keys say nothing
    for (int k : {90, 93, 96}) p.add(k, 120);
    const auto f = firstNotes(d, &p);
    CHECK(farthest(chosen(d, f, 2), 84, 96) <= 1);
    CHECK(chosen(d, f, 2).front() >= 84);
    CHECK(farthest(chosen(d, f, 1), 21, 108) <= rig::samples::kFirstReach);
  }

  TEST_CASE("a held note keeps its sound under the change, whatever plays it") {
    const std::vector<std::pair<std::string, std::string>> kinds = {
        {"synth", "warm-pad"}, {"synth", "supersaw-pad"}, {"synth", "sub-bass"}, {"organ", "gospel"},
        {"sampler", "bright-piano"}, {"sampler", "ep-rhodes"}};
    for (const auto &k : kinds) {
      CAPTURE(k.second);
      // the next song has the same sound, 12 dB down, darker by its EQ, off to the side
      const std::string a = patch({slot(k.first, k.second, 0.8)});
      const std::string b = patch({slot(k.first, k.second, 0.2, R"("pan":0.6,"eq":{"high":-12})")});
      const auto held = change(a, "", ""), was = change(a, b, ""), now = change(a, b, kCarry);
      const double want = db(rms(held, 1.7, 2.7));
      CHECK(std::fabs(db(rms(now, 1.7, 2.7)) - want) < 0.05);
      CHECK(want - db(rms(was, 1.7, 2.7)) > 6);  // without: it went down with the new song's fader
      CHECK(farOff(now, held, 1.4, 2.7) < 1e-4);  // sample for sample: no click either
      // the same settings: one channel goes on, as before
      const auto same = change(a, a, kCarry);
      CHECK(std::fabs(db(rms(same, 1.7, 2.7)) - want) < 0.05);
    }
  }

  TEST_CASE("the old room rings to its end at its own level; without carry it is faded") {
    const auto wet = [](double size, double ret) {
      return patch({R"({"instrument":{"type":"sampler","id":"bright-piano"},"gain":0.8,"sends":{"reverb":1,"delay":0,"chorus":0}})"},
                   R"("fx":{"reverb":{"size":)" + Eng::num(size) + R"(,"damp":0.3,"returnGain":)" + Eng::num(ret) + "}}");
    };
    const std::string a = wet(0.95, 1.2), b = wet(0.2, 0.6);
    const auto stay = change(a, "", "", 1.0, 6), was = change(a, b, "", 1.0, 6), now = change(a, b, kCarry, 1.0, 6);
    CHECK(std::fabs(db(rms(now, 2.5, 5)) - db(rms(stay, 2.5, 5))) < 1.0);
    CHECK(db(rms(stay, 2.5, 5)) - db(rms(was, 2.5, 5)) > 20);
    CHECK(rigtest::clicks(now, t13::kSR, 1.4, 6).empty());
  }

  TEST_CASE("back to a room that still rings, and many rooms in a row: no click, the rooms are given back") {
    const auto wet = [](double size) {
      return patch({R"({"instrument":{"type":"synth","id":"sub-bass"},"gain":0.8,"sends":{"reverb":1,"delay":0,"chorus":0}})"},
                   R"("fx":{"reverb":{"size":)" + Eng::num(size) + R"(,"damp":0.3,"returnGain":1}})");
    };
    Eng e(true, t13::kSR, RIG_REPO_DIR "/app");
    REQUIRE(e.use(wet(0.9)));
    e.on(60, 0.1);
    e.off(60, 1.0);
    double t = 1.2;
    for (double size : {0.5, 0.9, 0.3, 0.7, 0.1, 1.0, 0.9}) {
      e.until(t);
      const std::string r = e.call(R"({"v":1,"op":"prepare","id":3,"carry":true,"patch":)" + wet(size) + "}");
      REQUIRE(e.commit(std::strtol(r.c_str() + r.find("\"token\":") + 8, nullptr, 10)));
      e.on(64, t + 0.05);
      e.off(64, t + 0.3);
      t += 0.4;
    }
    e.until(14);
    for (const auto &c : rigtest::clicks(e.L, t13::kSR, 1.1, 14)) MESSAGE("click at " << c.t << " of " << c.dd);
    CHECK(rigtest::clicks(e.L, t13::kSR, 1.1, 14).empty());
    CHECK(rms(e.L, 3.9, 4.4) > 1e-4);  // the last room sounds
    CHECK(rms(e.L, 13.5, 14) < 1e-5);
  }

  TEST_CASE("Fade the pads across: a pad let go after the change takes that long, a piano its own time") {
    const std::string a = patch({slot("sampler", "bright-piano", 0.8), slot("synth", "warm-pad", 0.8)});
    const std::string only = patch({"null", slot("synth", "warm-pad", 0.8)});
    const std::string b = patch({slot("synth", "bell", 0.5)});
    const auto now = change(only, b, R"(,"carry":true,"padFade":6,"pads":[1])", 2.0, 5);
    const auto own = change(only, b, kCarry, 2.0, 5);
    CHECK(db(rms(now, 3.4, 3.6)) - db(rms(own, 3.4, 3.6)) > 12);
    const auto held = change(only, "", "", 2.0, 5);  // (a saw pad's own edges read as clicks: compared, not counted)
    CHECK(farOff(now, held, 1.4, 2.0) < 1e-4);
    const std::string keys = patch({slot("sampler", "bright-piano", 0.8)});
    CHECK(change(keys, b, R"(,"carry":true,"padFade":6,"pads":[])", 2.0, 4) == change(keys, b, kCarry, 2.0, 4));
  }

  TEST_CASE("realtime: a prepare that wants the first notes is answered by them, the others join the song") {
    using Clock = std::chrono::steady_clock;
    struct Rt {
      std::mutex mu;
      std::string all;
    } rt;
    rig_config cfg;
    rig_config_init(&cfg);
    cfg.mode = RIG_MODE_REALTIME;
    cfg.sample_rate = 48000;
    cfg.app_dir = RIG_REPO_DIR "/app";
    cfg.on_event = [](void *u, const char *j, size_t n) {
      auto *r = static_cast<Rt *>(u);
      std::lock_guard<std::mutex> lk(r->mu);
      r->all.append(j, n);
    };
    cfg.event_user = &rt;
    rig_engine *e = rig_create(&cfg, nullptr);
    REQUIRE(e != nullptr);
    auto &model = reinterpret_cast<rig::Engine *>(e)->model();
    auto *cs = dynamic_cast<rig::samples::CacheServiceImpl *>(model.service<rig::CacheService>());
    REQUIRE(cs != nullptr);
    static std::atomic<int> loads{0};
    loads = 0;
    cs->cache().setLoader([](const rig::samples::LoadRequest &rq) {  // 20 ms a sample, 0.3 s of a sine
      std::this_thread::sleep_for(std::chrono::milliseconds(20));
      ++loads;
      std::vector<float> ch[1];
      ch[0].resize(static_cast<std::size_t>(rq.engineRate * 0.3));
      const double w = 6.283185307179586 * 440.0 * std::pow(2.0, (rq.midi - 69) / 12.0) / rq.engineRate;
      for (std::size_t i = 0; i < ch[0].size(); ++i) ch[0][i] = static_cast<float>(0.3 * std::sin(w * static_cast<double>(i)));
      rig::samples::LoadOutcome o;
      o.buffer = rig::samples::makeStored(rig::samples::processSample(ch, 1, rq.engineRate, rq.midi, rq.opts), rq.engineRate,
                                          rq.storage);
      o.status = rig::samples::LoadOutcome::Status::Ok;
      return o;
    });
    std::atomic<bool> stop{false};
    std::thread audio([&] {
      std::vector<float> l(480), r(480);
      float *out[2] = {l.data(), r.data()};
      auto next = Clock::now();
      while (!stop) {
        rig_render(e, out, 2, 480, 0);
        next += std::chrono::milliseconds(10);
        std::this_thread::sleep_until(next);
      }
    });
    int id = 10;
    auto ask = [&](const std::string &body) {
      const std::string re = "\"re\":" + std::to_string(++id) + ",";
      const std::string m = "{\"v\":1,\"id\":" + std::to_string(id) + "," + body + "}";
      rig_post(e, m.data(), m.size());
      for (const auto end = Clock::now() + std::chrono::seconds(20); Clock::now() < end;) {
        {
          std::lock_guard<std::mutex> lk(rt.mu);
          const std::size_t at = rt.all.find(re);
          if (at != std::string::npos) return rt.all.substr(at, rt.all.find('\n', at) - at);
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
      }
      return std::string();
    };
    auto stat = [&](const char *key) {
      const std::string s = ask(R"("op":"get","what":"stats")");
      const std::size_t at = s.find(std::string("\"") + key + "\":");
      return at == std::string::npos ? -1.0 : std::strtod(s.c_str() + at + std::strlen(key) + 3, nullptr);
    };
    ask(R"("op":"hello","protocol":1,"app":"t")");
    ask(R"("op":"audio","action":"start")");
    const std::string song = patch({slot("sampler", "salamander-piano", 0.8)});
    const std::string r = ask(R"("op":"prepare","first":true,"patch":)" + song);
    const int atReply = loads;
    CHECK(atReply < 60);  // of 90
    CHECK(rigtest::contains(ask(R"("op":"commit","token":)" + r.substr(r.find("\"token\":") + 8, 1)), "\"committed\":true"));
    CHECK(stat("samplesComing") > 0);
    {
      std::lock_guard<std::mutex> lk(rt.mu);
      CHECK(rigtest::contains(rt.all, "\"loaded\":{\"salamander-piano\":false},\"first\":{\"salamander-piano\":true}"));
    }
    for (int i = 0; i < 400 && stat("samplesComing") > 0; ++i) std::this_thread::sleep_for(std::chrono::milliseconds(10));
    CHECK(loads == 90);
    CHECK(stat("samplesComing") == 0);
    CHECK(stat("samplerPartialTables") >= 1);
    CHECK(stat("samplesLacking") == 0);
    // ahead of its turn: the first notes of another song, priced and loaded as such
    const std::string up = R"("patches":[)" + patch({slot("sampler", "upright-piano", 0.8)}) + "]";
    loads = 0;
    ask(R"("op":"cache","action":"preload","pin":"add","parts":["first"],)" + up);
    CHECK(loads > 0);
    CHECK(loads < 35);  // of 69
    const std::string st = ask(R"("op":"get","what":"sampleStatus",)" + up);
    CHECK(rigtest::contains(st, "\"loaded\":[false]"));
    CHECK(rigtest::contains(st, "\"first\":[true]"));
    const std::string some = ask(R"("op":"cache","action":"estimate","parts":["first"],)" + up);
    CHECK(rigtest::contains(some, "\"exact\":true"));
    stop = true;
    audio.join();
    rig_destroy(e);
  }
}
