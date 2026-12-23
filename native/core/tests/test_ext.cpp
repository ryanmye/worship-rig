// AUHOST (D90): external instruments (rig_ext.h) with a fake shell. The fake plugin plays a constant level per held key
// (velocity / 127 * 0.25 on the left, half on the right), so onsets, levels and gaps can be read off the samples.
#include <atomic>
#include <chrono>
#include <cmath>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "doctest.h"
#include "inst/ext_service.h"
#include "rig/rig_ext.h"
#include "test_model_util.h"

namespace {

struct FakePlugin {
  struct Midi {
    std::int64_t frame;  // rendered frames before it, plus its offset
    int a, b, c;
  };
  rig_ext_source *src = nullptr;
  std::uint32_t id = 0, epoch = 0;
  std::string instrument, state;
  double rate = 0;
  std::atomic<bool> closed{false};
  bool nan = false;
  float level[128] = {};
  bool pedal = false, down[128] = {};
  std::int64_t rendered = 0;
  std::vector<Midi> log;
  std::atomic<int> wakes{0};

  void ready() {
    epoch = rig_ext_ready(src, [](void *p) { static_cast<FakePlugin *>(p)->wakes.fetch_add(1); }, this, 7);
  }
  /** One turn of the render thread. False when there is nothing to do. */
  bool step() {
    auto b = std::make_unique<rig_ext_block>();
    if (rig_ext_next(src, epoch, b.get()) != 1) return false;
    float l[RIG_EXT_MAX_FRAMES], r[RIG_EXT_MAX_FRAMES];
    std::uint32_t e = 0;
    for (std::uint32_t i = 0; i < b->frames; ++i) {
      for (; e < b->event_count && b->events[e].offset <= i; ++e) {
        const rig_ext_event &x = b->events[e];
        if (x.reset) {
          log.push_back({rendered + i, -1, 0, 0});
          for (float &v : level) v = 0;
          continue;
        }
        log.push_back({rendered + i, x.bytes[0], x.bytes[1], x.bytes[2]});
        if (x.bytes[0] == 0x90)
          level[x.bytes[1]] = static_cast<float>(x.bytes[2]) / 127.0f * 0.25f, down[x.bytes[1]] = true;
        if (x.bytes[0] == 0x80) {
          down[x.bytes[1]] = false;
          if (!pedal) level[x.bytes[1]] = 0;
        }
        if (x.bytes[0] == 0xb0 && x.bytes[1] == 64) {
          pedal = x.bytes[2] >= 64;
          for (int n = 0; n < 128 && !pedal; ++n)
            if (!down[n]) level[n] = 0;
        }
      }
      float s = 0;
      for (float v : level) s += v;
      l[i] = nan ? NAN : s;
      r[i] = s * 0.5f;
    }
    rendered += b->frames;
    rig_ext_push(src, epoch, l, r);
    return true;
  }
  int count(int status, int d1 = -1) const {
    int n = 0;
    for (const Midi &m : log) n += m.a == status && (d1 < 0 || m.b == d1);
    return n;
  }
};

struct FakeShell {
  std::mutex mu;
  std::map<std::uint32_t, std::unique_ptr<FakePlugin>> all;
  bool autoReady = true;
  const char *refuse = nullptr;
  rig_ext_host host{};
  FakeShell() {
    host.struct_size = sizeof host;
    host.user = this;
    host.open = [](void *u, rig_ext_source *s, const rig_ext_open_info *i) {
      auto *me = static_cast<FakeShell *>(u);
      std::lock_guard<std::mutex> lk(me->mu);
      auto p = std::make_unique<FakePlugin>();
      p->src = s;
      p->id = i->id;
      p->instrument = i->instrument;
      p->state = i->state;
      p->rate = i->sample_rate;
      FakePlugin *q = p.get();
      me->all[i->id] = std::move(p);
      if (me->refuse) rig_ext_failed(s, me->refuse);
      else if (me->autoReady) q->ready();
    };
    host.close = [](void *u, std::uint32_t id) {
      auto *me = static_cast<FakeShell *>(u);
      std::lock_guard<std::mutex> lk(me->mu);
      me->all[id]->closed = true;
    };
    host.rate = [](void *u, std::uint32_t id, double sr) {
      auto *me = static_cast<FakeShell *>(u);
      std::lock_guard<std::mutex> lk(me->mu);
      me->all[id]->rate = sr;
    };
  }
  ~FakeShell() {
    for (auto &[id, p] : all) rig_ext_release(p->src);
  }
  FakePlugin &last() { return *all.rbegin()->second; }
  std::size_t open() const {
    std::size_t n = 0;
    for (const auto &[id, p] : all) n += !p->closed;
    return n;
  }
};

const char *kDry = R"("gain":1,"sends":{"reverb":0,"delay":0,"chorus":0},"highNote":127,"mono":"off")";
std::string slot(const std::string &id, const std::string &state = "", const std::string &more = "") {
  return R"({"instrument":{"type":"au","id":")" + id + R"(","name":"Fake","song":"s1","state":")" + state + "\"}," + kDry +
         (more.empty() ? "" : "," + more) + "}";
}
std::string patch(const std::string &slots, const std::string &more = "") {
  return "{\"slots\":[" + slots + "]" + (more.empty() ? "" : "," + more) + "}";
}

/** Renders quanta with the plugins keeping up (or not). */
struct Rig {
  FakeShell shell;
  t13::Eng e;
  std::vector<float> l, r;
  Rig() { REQUIRE(rig_ext_install(e.e, &shell.host) == RIG_OK); }
  void run(int quanta, bool keepUp = true) {
    REQUIRE(rig_test_tap(e.e, "slot0.pan") == RIG_OK);
    for (int k = 0; k < quanta; ++k) {
      auto o = e.render(128, 128);
      l.insert(l.end(), o[0].begin(), o[0].end());
      r.insert(r.end(), o[1].begin(), o[1].end());
      if (keepUp)
        for (auto &[id, p] : shell.all)
          while (p->step()) {
          }
    }
  }
  std::size_t onset(std::size_t from = 0, float over = 1e-6f) const {
    for (std::size_t i = from; i < l.size(); ++i)
      if (std::fabs(l[i]) > over) return i;
    return l.size();
  }
  float step(std::size_t from, std::size_t to) const {  // the biggest jump between two samples
    float m = 0;
    for (std::size_t i = std::max<std::size_t>(from, 1); i < std::min(to, l.size()); ++i) m = std::max(m, std::fabs(l[i] - l[i - 1]));
    return m;
  }
};

}  // namespace

TEST_SUITE("ext") {
  TEST_CASE("a note starts exactly one buffer late, at its velocity, and stops when released") {
    Rig g;
    REQUIRE(g.e.use(patch(slot("a"))));
    CHECK(g.shell.last().instrument == "a");
    CHECK(g.shell.last().rate == doctest::Approx(t13::kSR));
    g.run(4);
    g.e.on(60, 700 / t13::kSR, 127);
    g.e.off(60, 2700 / t13::kSR);
    g.run(40);
    CHECK(g.onset() == 700 + 128);  // sub-quantum exact
    CHECK(g.l[1500] == doctest::Approx(0.25).epsilon(0.02));
    CHECK(g.r[1500] == doctest::Approx(0.125).epsilon(0.02));
    CHECK(std::fabs(g.l[2700 + 128]) < 1e-6);
    CHECK(g.shell.last().wakes.load() > 0);
  }

  TEST_CASE("bridge: `ext` says how the place is doing, and why not") {
    Rig g;
    g.shell.refuse = "missing";
    const long t = g.e.prepare(patch(slot("gone")));
    std::string all;
    const std::string m = "{\"v\":1,\"op\":\"commit\",\"id\":9,\"token\":" + std::to_string(t) + "}";
    all = g.e.call(m);
    CHECK(rigtest::contains(all, "\"ev\":\"ext\""));
    CHECK(rigtest::contains(all, "\"state\":\"failed\""));
    CHECK(rigtest::contains(all, "\"reason\":\"missing\""));
    g.e.on(60, 0);
    g.run(10);
    CHECK(g.onset() == g.l.size());
    g.e.msgs.clear();
    g.shell.last().ready();  // installed meanwhile: it plays
    std::string later;
    for (auto &x : g.e.msgs) later += x;
    CHECK(rigtest::contains(later, "\"state\":\"ready\""));
    CHECK(rigtest::contains(later, "\"ownLatency\":7"));
    g.e.off(60, 0);
    g.e.on(62, 0);
    g.run(10);
    CHECK(g.onset() < g.l.size());
  }

  TEST_CASE("without a shell the place is silent and nothing else changes") {
    t13::Eng e;
    REQUIRE(e.use(patch(slot("a"))));
    e.on(60, 0);
    auto o = e.render(4096, 128);
    for (float x : o[0]) REQUIRE(x == 0.0f);
  }

  TEST_CASE("PANIC: a 30 ms fade, the plugin is reset, the next note plays in full") {
    Rig g;
    REQUIRE(g.e.use(patch(slot("a"))));
    g.run(2);
    g.e.on(60, 0, 127);
    g.run(20);
    const std::size_t at = g.l.size();
    g.e.call(R"({"v":1,"op":"play","e":"panic"})");
    g.run(30);
    CHECK(g.step(at, g.l.size()) < 0.01f);
    CHECK(std::fabs(g.l[at + 1600]) < 1e-6);
    CHECK(g.shell.last().count(-1) == 1);
    CHECK(g.shell.last().count(0xb0, 123) == 1);
    const std::size_t again = g.l.size();
    g.e.on(64, 0, 127);
    g.run(6);
    CHECK(g.l[again + 400] == doctest::Approx(0.25).epsilon(0.02));
  }

  TEST_CASE("late audio: no click, counted, a second time adds 128 frames") {
    Rig g;
    REQUIRE(g.e.use(patch(slot("a"))));
    g.run(2);
    g.e.on(60, 0, 127);
    g.run(20);
    auto stats = [&] {
      rig_ext_stats s{};
      s.struct_size = sizeof s;
      rig_ext_get_stats(g.shell.last().src, &s);
      return s;
    };
    CHECK(stats().latency == 128);
    CHECK(stats().late == 0);
    const std::size_t at = g.l.size();
    g.run(6, false);  // the plugin stalls for 6 blocks
    CHECK(stats().late == 1);
    CHECK(stats().behind > 512);
    g.run(20);
    CHECK(g.step(at, g.l.size()) < 0.01f);
    CHECK(g.l.back() == doctest::Approx(0.25).epsilon(0.02));
    CHECK(stats().latency == 128);
    g.run(3, false);
    g.run(20);
    CHECK(stats().late == 2);
    CHECK(stats().latency == 256);
    CHECK(g.step(at, g.l.size()) < 0.01f);
  }

  TEST_CASE("a crash: silent without a click, then it plays again after a new start") {
    Rig g;
    REQUIRE(g.e.use(patch(slot("a"))));
    g.run(2);
    g.e.on(60, 0, 127);
    g.run(20);
    const std::size_t at = g.l.size();
    FakePlugin &p = g.shell.last();
    rig_ext_failed(p.src, "crashed");
    g.run(5);
    CHECK(g.step(at, g.l.size()) < 0.01f);
    CHECK(std::fabs(g.l.back()) < 1e-6);
    const std::uint32_t old = p.epoch;
    for (float &v : p.level) v = 0;
    p.ready();
    auto b = std::make_unique<rig_ext_block>();
    CHECK(rig_ext_next(p.src, old, b.get()) == -1);  // the old render thread ends
    g.run(3);
    CHECK(std::fabs(g.l.back()) < 1e-6);  // the note held through the crash doesn't come back by itself
    g.e.off(60, 0);
    g.e.on(60, 0, 127);
    g.run(6);
    CHECK(g.l.back() == doctest::Approx(0.25).epsilon(0.02));
  }

  TEST_CASE("rest: after 5 s of silence nothing is asked; the next note is as exact as the first") {
    Rig g;
    REQUIRE(g.e.use(patch(slot("a"))));
    g.run(static_cast<int>(6 * t13::kSR / 128));
    const int w = g.shell.last().wakes.load();
    g.run(100);
    CHECK(g.shell.last().wakes.load() == w);
    const std::size_t at = g.l.size() + 200;
    g.e.on(60, static_cast<double>(at) / t13::kSR, 127);
    g.run(10);
    CHECK(g.onset() == at + 128);
  }

  TEST_CASE("pedal: the Model holds, the plugin gets CC64; not where Rig itself lets notes go") {
    Rig g;
    REQUIRE(g.e.use(patch(slot("a"))));
    g.run(2);
    g.e.pedal(true, 0);
    g.e.on(60, 0, 127);
    g.run(2);
    g.e.off(60, 0);
    g.run(6);
    CHECK(g.shell.last().count(0xb0, 64) == 1);
    CHECK(g.shell.last().count(0x80) == 0);
    CHECK(g.l.back() == doctest::Approx(0.25).epsilon(0.02));
    g.e.pedal(false, 0);
    g.run(6);
    CHECK(g.shell.last().count(0xb0, 64) == 2);
    CHECK(g.shell.last().count(0x80, 60) == 1);
    CHECK(std::fabs(g.l.back()) < 1e-6);
    REQUIRE(g.e.use(patch(slot("a", "", R"("pedalHold":3)"))));
    g.e.pedal(true, 0);
    g.run(3);
    CHECK(g.shell.last().count(0xb0, 64) == 2);
  }

  TEST_CASE("bend is the whole wheel, after the song's range; wheels only when the song has no use for them") {
    Rig g;
    REQUIRE(g.e.use(patch(slot("a"), R"("bend":{"mode":"pitch","range":5},"modWheel":{"target":"none"})")));
    g.run(2);
    FakePlugin &p = g.shell.last();
    REQUIRE(p.count(0xb0, 6) == 1);
    for (const auto &m : p.log)
      if (m.a == 0xb0 && m.b == 6) CHECK(m.c == 5);
    CHECK(p.count(0xb0, 1) == 0);  // never moved: the plugin's own setting stays
    g.e.call(R"({"v":1,"op":"play","e":"bend","x":1})");
    g.e.call(R"({"v":1,"op":"play","e":"wheel","src":"mod","value":0.5})");
    g.e.call(R"({"v":1,"op":"play","e":"wheel","src":"expr","value":0.5})");
    g.run(8);
    CHECK(p.log.back().a != 0);
    bool top = false;
    for (const auto &m : p.log) top = top || (m.a == 0xe0 && m.b == 127 && m.c == 127);
    CHECK(top);
    CHECK(p.count(0xb0, 1) == 1);
    CHECK(p.count(0xb0, 11) == 0);  // the song's expression pedal moves a level
  }

  TEST_CASE("song switch: a held note rings on in the old plugin; settings decide what is kept") {
    Rig g;
    REQUIRE(g.e.use(patch(slot("a", "s"))));
    g.run(2);
    REQUIRE(g.e.use(patch(slot("a", "s", R"("pan":0.1)"))));  // the same plugin and settings: kept
    CHECK(g.shell.all.size() == 1);
    g.e.on(60, 0, 127);
    g.run(6);
    REQUIRE(g.e.use(patch(slot("a", "t"))));
    CHECK(g.shell.all.size() == 2);
    CHECK(g.shell.last().state == "t");
    g.run(static_cast<int>(3 * t13::kSR / 128));
    CHECK(g.shell.open() == 2);  // held
    CHECK(g.shell.all.begin()->second->level[60] > 0);
    g.e.off(60, 0);
    g.run(static_cast<int>(2 * t13::kSR / 128));
    CHECK(g.shell.open() == 1);
    CHECK(g.shell.all.begin()->second->closed);
  }

  TEST_CASE("a sound the plugin starts by itself is heard from its first sample") {
    Rig g;
    REQUIRE(g.e.use(patch(slot("a"))));
    g.run(static_cast<int>(2 * t13::kSR / 128));
    REQUIRE(g.onset() == g.l.size());
    g.shell.last().level[1] = 0.2f;
    const std::size_t at = g.l.size();  // the next block it renders is the one after this quantum
    g.run(10);
    CHECK(g.onset() == at + 128);
  }

  TEST_CASE("a retired plugin that never goes quiet is faded after 8 s") {
    Rig g;
    REQUIRE(g.e.use(patch(slot("a", "s"))));
    g.run(2);
    g.shell.last().level[1] = 0.2f;  // a drone of its own
    g.run(4);
    REQUIRE(g.e.use(patch(slot("a", "t"))));
    g.run(static_cast<int>(7 * t13::kSR / 128));
    CHECK(g.shell.open() == 2);
    g.run(static_cast<int>(4 * t13::kSR / 128));
    CHECK(g.shell.open() == 1);
  }

  TEST_CASE("settings changed in the plugin's window reach the page, and the next prepare keeps the plugin") {
    Rig g;
    REQUIRE(g.e.use(patch(slot("a", "s"))));
    g.e.msgs.clear();
    rig_ext_state(g.shell.last().src, "new");
    std::string all;
    for (auto &x : g.e.msgs) all += x;
    CHECK(rigtest::contains(all, "\"saved\":\"new\""));
    CHECK(rigtest::contains(all, "\"song\":\"s1\""));
    REQUIRE(g.e.use(patch(slot("a", "new"))));
    CHECK(g.shell.all.size() == 1);
  }

  TEST_CASE("the song's tempo reaches the shell when it changes") {
    Rig g;
    static double last;
    static int told;
    last = told = 0;
    g.shell.host.tempo = [](void *, double bpm) { last = bpm, ++told; };
    REQUIRE(rig_ext_install(g.e.e, &g.shell.host) == RIG_OK);
    g.e.call(R"({"v":1,"op":"song","tempo":72})");
    g.e.call(R"({"v":1,"op":"song","tempo":72,"transpose":2})");
    CHECK(last == 72);
    CHECK(told == 1);
  }

  TEST_CASE("\"Try again\": a failed one is asked for again") {
    Rig g;
    g.shell.refuse = "failed";
    REQUIRE(g.e.use(patch(slot("a"))));
    g.shell.refuse = nullptr;
    REQUIRE(g.e.use(patch(slot("a"))));
    CHECK(g.shell.all.size() == 2);
  }

  TEST_CASE("NaN from a plugin never reaches the mix") {
    Rig g;
    REQUIRE(g.e.use(patch(slot("a"))));
    g.shell.last().nan = true;
    g.e.on(60, 0);
    g.run(20);
    for (float x : g.l) REQUIRE(std::isfinite(x));
  }

  TEST_CASE("everything survives the engine: the shell's calls are no-ops afterwards") {
    FakeShell shell;
    {
      t13::Eng e;
      REQUIRE(rig_ext_install(e.e, &shell.host) == RIG_OK);
      REQUIRE(e.use(patch(slot("a"))));
      e.render(256, 128);
    }
    CHECK(shell.last().closed);
    rig_ext_state(shell.last().src, "x");
    rig_ext_failed(shell.last().src, "crashed");
    CHECK(rig_ext_ready(shell.last().src, [](void *) {}, nullptr, 0) == 0);
  }

  TEST_CASE("realtime: `prepare` is answered once the plugin plays, and the neighbours are loaded ahead") {
    FakeShell shell;
    shell.autoReady = false;
    struct Out {
      std::mutex mu;
      std::string all;
      bool has(const char *s) {
        std::lock_guard<std::mutex> lk(mu);
        return all.find(s) != std::string::npos;
      }
    } out;
    rig_config cfg;
    rig_config_init(&cfg);
    cfg.on_event = [](void *u, const char *j, size_t n) {
      auto *o = static_cast<Out *>(u);
      std::lock_guard<std::mutex> lk(o->mu);
      o->all.append(j, n);
    };
    cfg.event_user = &out;
    rig_engine *e = rig_create(&cfg, nullptr);
    REQUIRE(e);
    REQUIRE(rig_ext_install(e, &shell.host) == RIG_OK);
    auto post = [&](const std::string &m) { rig_post(e, m.data(), m.size()); };
    auto wait = [&](auto fn) {
      for (int i = 0; i < 400 && !fn(); ++i) std::this_thread::sleep_for(std::chrono::milliseconds(5));
      return fn();
    };
    auto count = [&] {
      std::lock_guard<std::mutex> lk(shell.mu);
      return shell.all.size();
    };
    post(R"({"v":1,"op":"hello","protocol":1,"id":1})");
    post(R"({"v":1,"op":"prepare","id":2,"patch":)" + patch(slot("a", "s")) + "}");
    CHECK(wait([&] { return out.has("\"re\":2"); }));  // the first song: nothing plays that could play on
    post(R"({"v":1,"op":"commit","id":20,"token":1})");
    CHECK(wait([&] { return out.has("\"state\":\"loading\""); }));
    post(R"({"v":1,"op":"prepare","id":5,"patch":)" + patch(slot("c", "s")) + "}");
    REQUIRE(wait([&] { return count() == 2; }));
    std::this_thread::sleep_for(std::chrono::milliseconds(60));
    CHECK_FALSE(out.has("\"re\":5"));  // a switch: the old song plays on until the plugin does
    shell.last().ready();
    CHECK(wait([&] { return out.has("\"re\":5"); }));
    post(R"({"v":1,"op":"cache","action":"preload","pin":"add","id":3,"patches":[)" + patch(slot("b", "u")) + "]}");
    CHECK(wait([&] { return count() == 3; }));
    shell.last().ready();
    post(R"({"v":1,"op":"prepare","id":4,"patch":)" + patch(slot("b", "u")) + "}");
    CHECK(wait([&] { return out.has("\"re\":4"); }));
    CHECK(count() == 3);  // the one loaded ahead
    rig_destroy(e);
  }

  TEST_CASE("the device's rate changes: the shell is told, silence until the plugin is set up again, then it plays") {
    FakeShell shell;
    rig_config cfg;
    rig_config_init(&cfg);
    std::atomic<bool> committed{false};
    cfg.on_event = [](void *u, const char *j, size_t n) {
      if (std::string(j, n).find("\"re\":3") != std::string::npos) static_cast<std::atomic<bool> *>(u)->store(true);
    };
    cfg.event_user = &committed;
    rig_engine *e = rig_create(&cfg, nullptr);
    REQUIRE(e);
    REQUIRE(rig_ext_install(e, &shell.host) == RIG_OK);
    auto post = [&](const std::string &m) { rig_post(e, m.data(), m.size()); };
    std::vector<float> l(256), r(256);
    // the loudest sample of `blocks` device blocks, the plugin keeping up
    auto play = [&](int blocks) {
      float peak = 0;
      for (int k = 0; k < blocks; ++k) {
        float *out[2] = {l.data(), r.data()};
        rig_render(e, out, 2, 256, 0);
        for (float x : l) peak = std::max(peak, std::fabs(x));
        std::lock_guard<std::mutex> lk(shell.mu);
        for (auto &[id, p] : shell.all)
          while (!p->closed && p->step()) {
          }
        std::this_thread::sleep_for(std::chrono::microseconds(500));
      }
      return peak;
    };
    post(R"({"v":1,"op":"hello","protocol":1,"id":1})");
    post(R"({"v":1,"op":"audio","action":"start"})");
    post(R"({"v":1,"op":"prepare","id":2,"patch":)" + patch(slot("a")) + "}");
    post(R"({"v":1,"op":"commit","id":3,"token":1})");
    // however long this machine builds the song (the sanitizers' took more than 100 blocks: the note came before it)
    for (int i = 0; i < 1000 && !committed; ++i) play(10);
    REQUIRE(committed);
    play(100);
    post(R"({"v":1,"op":"play","e":"on","n":60,"vel":127})");
    CHECK(play(100) > 0.01f);
    rig_device_info d{};
    d.struct_size = sizeof d;
    d.device_id = "other";
    d.device_name = "Other";
    d.sample_rate = 44100;
    d.channels = 2;
    d.buffer_frames = 256;
    rig_host_audio_started(e, &d);
    play(300);  // the old sound's tail in the master chain goes too
    {
      std::lock_guard<std::mutex> lk(shell.mu);
      CHECK(shell.last().rate == 44100);
      for (float &v : shell.last().level) v = 0;
    }
    CHECK(play(50) < 1e-3f);
    post(R"({"v":1,"op":"play","e":"off","n":60})");
    shell.last().ready();  // set up at the new rate
    play(20);
    post(R"({"v":1,"op":"play","e":"on","n":62,"vel":127})");
    CHECK(play(100) > 0.01f);
    rig_destroy(e);
  }

  TEST_CASE("threads: a device, a control loop and render threads that come and go (for TSan)") {
    FakeShell shell;
    rig_config cfg;
    rig_config_init(&cfg);
    cfg.on_event = [](void *, const char *, size_t) {};
    rig_engine *e = rig_create(&cfg, nullptr);
    REQUIRE(e);
    REQUIRE(rig_ext_install(e, &shell.host) == RIG_OK);
    auto post = [&](const std::string &m) { rig_post(e, m.data(), m.size()); };
    post(R"({"v":1,"op":"hello","protocol":1,"id":1})");
    post(R"({"v":1,"op":"audio","action":"start"})");
    std::atomic<bool> stop{false};
    std::thread device([&] {
      std::vector<float> l(256), r(256);
      float *out[2] = {l.data(), r.data()};
      while (!stop) {
        rig_render(e, out, 2, 256, 0);
        std::this_thread::sleep_for(std::chrono::microseconds(300));
      }
    });
    std::thread plugins([&] {
      while (!stop) {
        std::vector<FakePlugin *> now;
        {
          std::lock_guard<std::mutex> lk(shell.mu);
          for (auto &[id, p] : shell.all)
            if (!p->closed) now.push_back(p.get());
        }
        for (FakePlugin *p : now)
          while (p->step()) {
          }
        std::this_thread::sleep_for(std::chrono::microseconds(200));
      }
    });
    for (int k = 1; k <= 12; ++k) {
      post(R"({"v":1,"op":"prepare","id":)" + std::to_string(100 + k) + ",\"patch\":" + patch(slot("a", k % 2 ? "s" : "t")) +
           "}");
      post(R"({"v":1,"op":"commit","token":)" + std::to_string(k) + "}");
      for (int i = 0; i < 6; ++i) {
        post(R"({"v":1,"op":"play","e":"on","vel":90,"n":)" + std::to_string(50 + i) + "}");
        std::this_thread::sleep_for(std::chrono::milliseconds(4));
        post(R"({"v":1,"op":"play","e":"off","n":)" + std::to_string(50 + i) + "}");
      }
      if (k % 4 == 0) post(R"({"v":1,"op":"play","e":"panic"})");
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(100));
    std::uint64_t rendered = 0;
    {
      std::lock_guard<std::mutex> lk(shell.mu);
      for (auto &[id, p] : shell.all) {
        rig_ext_stats st{};
        st.struct_size = sizeof st;
        rig_ext_get_stats(p->src, &st);
        rendered += st.rendered;
      }
    }
    stop = true;
    device.join();
    plugins.join();
    CHECK(rendered > 0);
    rig_destroy(e);
  }
}
