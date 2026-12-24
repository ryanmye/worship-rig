// Sampler (T12): ports of the JS engine suites `sampler` and `undampedOptIn` (test/phase1/engine/suites.mjs:686,
// :1844) through the C API, plus unit tests of SamplerInstrument (polyphony cap and steal order, D1 cap, zone table
// swap, VoiceEnded, bend, tone, the allocation trap). The fixture samples are the JS suite's own
// (test/phase1/engine/fixtures: test-keys soft/loud C4 + A4 WAVs, test-mp3 C4), served from a temporary app dir whose
// manifest names them by absolute path.
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <memory>
#include <string>
#include <vector>

#include <unistd.h>

#include "helpers.h"
#include "inst/sampler.h"
#include "num/js_math.h"
#include "runtime/rt_guard.h"
#include "samples/buffer_cache.h"
#include "samples/manifest.h"
#include "yyjson.h"

namespace {

constexpr double kSR = 44100;  // suites.mjs SR
const double kPi = 3.141592653589793;

std::string fixtures() {
  return std::string(RIG_REPO_DIR) + "/test/phase1/engine/fixtures";
}

double db(double x) {
  return x > 0 ? 20 * std::log10(x) : -INFINITY;
}

double rms(const std::vector<float> &d, double a, double b) {
  const auto i0 = static_cast<std::size_t>(std::max(0.0, std::floor(a * kSR)));
  const auto i1 = std::min(d.size(), static_cast<std::size_t>(std::floor(b * kSR)));
  double s = 0;
  for (std::size_t i = i0; i < i1; ++i) s += double(d[i]) * d[i];
  return std::sqrt(s / static_cast<double>(std::max<std::size_t>(1, i1 - i0)));
}

/** Hann-windowed single-bin DFT magnitude at f over [a, b] (suites.mjs bandMag, as a ratio measure). */
double bandMag(const std::vector<float> &d, double a, double b, double f) {
  const auto i0 = static_cast<std::size_t>(a * kSR), i1 = std::min(d.size(), static_cast<std::size_t>(b * kSR));
  const double n = static_cast<double>(i1 - i0);
  double re = 0, im = 0;
  for (std::size_t i = i0; i < i1; ++i) {
    const double k = static_cast<double>(i - i0);
    const double w = 0.5 - 0.5 * std::cos(2 * kPi * k / (n - 1));
    re += w * d[i] * std::cos(2 * kPi * f * k / kSR);
    im -= w * d[i] * std::sin(2 * kPi * f * k / kSR);
  }
  return std::sqrt(re * re + im * im);
}

/** Strongest frequency in [lo, hi] over [a, b] (0.05 Hz scan, then a parabolic refinement). */
double peakHz(const std::vector<float> &d, double a, double b, double lo, double hi) {
  double best = lo, m = -1;
  for (double f = lo; f <= hi; f += 0.5) {
    const double v = bandMag(d, a, b, f);
    if (v > m) m = v, best = f;
  }
  double fb = best;
  for (double f = best - 0.5; f <= best + 0.5; f += 0.02) {
    const double v = bandMag(d, a, b, f);
    if (v > m) m = v, fb = f;
  }
  return fb;
}

/** First frame after `from` where |x| > thr, as seconds after `from` (-1: none). */
double onsetAfter(const std::vector<float> &d, double from, double to, double thr = 1e-3) {
  for (auto i = static_cast<std::size_t>(from * kSR); i < d.size() && i < to * kSR; ++i)
    if (std::fabs(d[i]) > thr) return static_cast<double>(i) / kSR - from;
  return -1;
}

/** A temporary app dir: <dir>/samples/manifest.json = `manifest`. Removed with the object. */
struct TempApp {
  std::filesystem::path dir;
  explicit TempApp(const std::string &name, const std::string &manifest, const std::string &user = "") {
    dir = std::filesystem::temp_directory_path() / ("rig-t12-" + name + "-" + std::to_string(::getpid()));
    std::filesystem::create_directories(dir / "samples");
    std::ofstream(dir / "samples" / "manifest.json") << manifest;
    if (!user.empty()) std::ofstream(dir / "user-manifest.json") << user;
  }
  ~TempApp() {
    std::error_code ec;
    std::filesystem::remove_all(dir, ec);
  }
  std::string app() const { return dir.generic_string(); }
  std::string userManifest() const { return (dir / "user-manifest.json").generic_string(); }
};

/** Offline engine with an app dir; renders the slot-0 tap (instrument -> strip, before sends and master). */
struct Eng {
  rig_engine *e = nullptr;
  std::vector<std::string> msgs;
  std::string appDir, userPath;
  Eng(const std::string &app, const std::string &user = "") : appDir(app), userPath(user) {
    rig_config cfg;
    rig_config_init(&cfg);
    cfg.mode = RIG_MODE_OFFLINE;
    cfg.flags = RIG_FLAG_TEST_API;
    cfg.sample_rate = kSR;
    cfg.app_dir = appDir.c_str();
    cfg.user_manifest = userPath.empty() ? nullptr : userPath.c_str();
    cfg.on_event = [](void *u, const char *j, size_t n) { static_cast<Eng *>(u)->msgs.emplace_back(j, n); };
    cfg.event_user = this;
    e = rig_create(&cfg, nullptr);
    REQUIRE(e != nullptr);
    post(R"({"v":1,"op":"hello","protocol":1,"id":1})");
    post(R"({"v":1,"op":"audio","action":"start","id":2})");
    REQUIRE(rig_test_tap(e, "slot0.pan") == RIG_OK);
  }
  ~Eng() { rig_destroy(e); }
  Eng(const Eng &) = delete;
  Eng &operator=(const Eng &) = delete;
  void post(const std::string &m) { rig_post(e, m.data(), m.size()); }
  std::string all() const {
    std::string s;
    for (const auto &m : msgs) s += m;
    return s;
  }
  void use(const std::string &id, const std::string &slotExtra = "") {
    msgs.clear();
    post(R"({"v":1,"op":"prepare","id":5,"patch":{"slots":[{"instrument":{"type":"sampler","id":")" + id +
         R"("},"gain":1)" + slotExtra + R"(},null,null,null]}})");
    long token = -1;
    for (const auto &r : msgs)
      if (const auto p = r.find("\"token\":"); p != std::string::npos)
        token = std::strtol(r.c_str() + p + 8, nullptr, 10);
    REQUIRE(token >= 0);
    post(R"({"v":1,"op":"commit","id":6,"token":)" + std::to_string(token) + R"(,"when":0})");
  }
  void on(int n, int vel, double t) {
    post(R"({"v":1,"op":"play","id":7,"e":"on","n":)" + std::to_string(n) + ",\"vel\":" + std::to_string(vel) +
         ",\"when\":" + std::to_string(t) + "}");
  }
  void off(int n, double t) {
    post(R"({"v":1,"op":"play","id":8,"e":"off","n":)" + std::to_string(n) + ",\"when\":" + std::to_string(t) + "}");
  }
  std::vector<float> render(double sec) {
    const auto frames = static_cast<std::size_t>(std::ceil(sec * kSR));
    std::vector<float> L(frames), R(frames);
    for (std::size_t d = 0; d < frames;) {
      const std::size_t n = std::min<std::size_t>(frames - d, 1000);
      float *p[2] = {L.data() + d, R.data() + d};
      REQUIRE(rig_offline_render(e, p, 2, static_cast<uint32_t>(n)) == RIG_OK);
      d += n;
    }
    return L;
  }
};

std::string fixtureManifest() {
  const std::string f = fixtures();
  return R"({"instruments":[
    {"id":"test-keys","name":"Test Keys","category":"piano","ext":"wav","release":0.12,"gainTrim":0,"layers":[
      {"vel":[0,63],"dir":")" + f + R"(/test-keys/soft","notes":["C4","A4"]},
      {"vel":[64,127],"dir":")" + f + R"(/test-keys/loud","notes":["C4","A4"]}]},
    {"id":"test-mp3","name":"Test MP3","category":"mallet","ext":"mp3","release":0.12,"gainTrim":0,"layers":[
      {"vel":[0,127],"dir":")" + f + R"(/test-mp3","notes":["C4"]}]},
    {"id":"test-missing","name":"Test Missing","category":"guitar","ext":"wav","release":0.12,"gainTrim":0,"layers":[
      {"vel":[0,127],"dir":")" + f + R"(/test-keys/soft","notes":["C4","D4"]}]}]})";
}

/** A decoded sample for unit tests (engine rate kSR, float storage). */
std::unique_ptr<rig::samples::Stored> loadWav(const std::string &path, int midi) {
  rig::samples::LoadRequest rq;
  rq.url = path;
  rq.midi = midi;
  rq.engineRate = kSR;
  auto o = rig::samples::loadSampleFile(rq, nullptr);
  REQUIRE(o.status == rig::samples::LoadOutcome::Status::Ok);
  return std::move(o.buffer);
}

struct Events final : rig::EventSink {
  std::vector<rig::AudioEvent> ev;
  bool push(const rig::AudioEvent &e) override {
    if (ev.size() < ev.capacity()) ev.push_back(e);  // never allocates (capacity reserved by the test)
    return true;
  }
};

/** Renders a unit directly, one quantum at a time, from frame 0. */
struct UnitRig {
  rig::SamplerInstrument &u;
  Events sink;
  rig::Bus bus;
  std::int64_t frame = 0;
  explicit UnitRig(rig::SamplerInstrument &x) : u(x) { sink.ev.reserve(4096); }
  void quantum(std::vector<float> *L = nullptr) {
    rig::RenderContext ctx{frame, kSR, static_cast<std::uint64_t>(frame / 128), rig::UnitSlot::Inst0, &sink};
    rig::UnitIO io;
    io.out = &bus;
    u.process(ctx, io);
    if (L) L->insert(L->end(), bus.ch[0], bus.ch[0] + rig::kQ);
    frame += static_cast<std::int64_t>(rig::kQ);
  }
  void until(double sec, std::vector<float> *L = nullptr) {
    while (static_cast<double>(frame) < sec * kSR) quantum(L);
  }
};

std::int64_t fr(double t) {
  return std::llround(t * kSR);
}

}  // namespace

TEST_SUITE("sampler") {
  TEST_CASE("sampler suite: layers, onset trim, repitch, undamped top, mp3 onset (suites.mjs sampler)") {
    TempApp app("suite", fixtureManifest());
    Eng e(app.app());
    e.use("test-keys");
    e.on(60, 110, 0.5);  // loud layer, onset trim
    e.off(60, 1.2);
    e.on(60, 30, 1.5);  // soft layer
    e.off(60, 2.2);
    e.on(62, 30, 2.5);  // repitch C4 -> D4
    e.off(62, 3.2);
    e.on(93, 30, 3.5);  // >= 90 (factory piano) ignores release
    e.off(93, 3.6);
    const auto d = e.render(5.5);
    const double onset = onsetAfter(d, 0.5, 0.7);
    const double h1 = bandMag(d, 0.6, 1.15, 3 * 261.63) / bandMag(d, 0.6, 1.15, 261.63);
    const double h2 = bandMag(d, 1.6, 2.15, 3 * 261.63) / bandMag(d, 1.6, 2.15, 261.63);
    const double f = peakHz(d, 2.6, 3.15, 250, 340);
    const double ringing = db(rms(d, 3.8, 4.1));
    INFO("onset ", onset, " h1 ", h1, " h2 ", h2, " f ", f, " ringing ", ringing);
    CHECK(onset >= 0);
    CHECK(onset < 0.004);
    CHECK(h1 > 0.4);
    CHECK(h2 < 0.01);
    CHECK(std::fabs(f / 293.66 - 1) < 0.005);
    CHECK(ringing > -60);

    Eng e2(app.app());
    e2.use("test-mp3");
    e2.on(60, 100, 0.5);
    const auto d2 = e2.render(1.5);
    const double onset2 = onsetAfter(d2, 0.5, 0.8);
    INFO("mp3 onset ", onset2);
    CHECK(onset2 >= 0);
    CHECK(onset2 < 0.004);
  }

  TEST_CASE("missing sample: warned once, the instrument still plays (suites.mjs sampler)") {
    TempApp app("missing", fixtureManifest());
    Eng e(app.app());
    e.use("test-missing");
    e.on(62, 100, 0.1);
    const auto d = e.render(1.0);
    const std::string all = e.all();
    std::size_t warns = 0;
    for (std::size_t p = 0; (p = all.find("\"ev\":\"warn\"", p)) != std::string::npos; ++p) {
      const std::size_t end = all.find('}', p);
      if (all.substr(p, end - p).find("D4") != std::string::npos) ++warns;
    }
    CHECK(warns == 1);
    CHECK(db(rms(d, 0.3, 0.8)) > -50);
  }

  TEST_CASE("polyphony: cap 32 steals oldest released then oldest held; D1 default 64; pool 128") {
    auto c4 = loadWav(fixtures() + "/test-keys/loud/C4.wav", 60);
    auto *z = new rig::SamplerZones();
    z->layers.push_back({0, 127, {{60, c4.get()}}});
    rig::SamplerSetup s;
    rig::SamplerInstrument u(s, z, kSR);
    CHECK(u.voiceCap() == rig::kSamplerDefaultCap);
    u.setVoiceCap(32);  // the JS SAMPLER_MAX_VOICES the suite checks
    UnitRig r(u);
    // pedal held in the Model: no note-off reaches the instrument; 40 notes 10 ms apart
    rig::SamplerInstrument::Counts at32, at40;
    for (int i = 0; i < 40; ++i) {  // issued up front, as the suite does (allocation happens at call time)
      u.noteOn(36 + i, 90, 90 / 127.0f, fr(0.1 + i * 0.01));
      if (i == 31) at32 = u.counts();
      if (i == 39) at40 = u.counts();
    }
    CHECK(at32.held + at32.released == 32);
    CHECK(at32.killed == 0);
    CHECK(at40.held + at40.released == 32);
    CHECK(at40.killed == 8);
    // released voices go first: release 4 of the oldest held ones, the next note takes the earliest released
    u.noteOff(70, fr(0.6), false);
    u.noteOff(69, fr(0.6), false);
    r.until(0.61);
    u.noteOn(100, 90, 90 / 127.0f, fr(0.61));
    const auto c = u.counts();
    CHECK(c.held + c.released == 32);
    CHECK(c.released == 1);

    rig::SamplerInstrument u2(s, nullptr, kSR);
    u2.setVoiceCap(1000);
    CHECK(u2.voiceCap() == rig::kSamplerPoolVoices);
  }

  TEST_CASE("D1 default cap 64: 70 held notes keep 64 sounding") {
    auto c4 = loadWav(fixtures() + "/test-keys/soft/C4.wav", 60);
    auto *z = new rig::SamplerZones();
    z->layers.push_back({0, 127, {{60, c4.get()}}});
    rig::SamplerInstrument u(rig::SamplerSetup{}, z, kSR);
    UnitRig r(u);
    for (int i = 0; i < 70; ++i) u.noteOn(30 + i, 80, 80 / 127.0f, fr(0.01 + i * 0.001));
    const auto c0 = u.counts();
    CHECK(c0.held == 64);
    CHECK(c0.killed == 6);
    r.until(0.2);  // the 6 stolen voices faded (20 ms) and ended
    const auto c = u.counts();
    CHECK(c.held == 64);
    CHECK(c.killed == 0);
    CHECK(u.liveVoices() == 64);
  }

  TEST_CASE("voices end: VoiceEnded per voice, release follows the release param, undamped ignores note-off") {
    auto c4 = loadWav(fixtures() + "/test-keys/soft/C4.wav", 60);
    auto *z = new rig::SamplerZones();
    z->layers.push_back({0, 127, {{60, c4.get()}, {91, c4.get()}}});  // 91 plays the same file at rate 1
    rig::SamplerSetup s;
    s.undampedFrom = 90;
    s.release = 0.12;
    rig::SamplerInstrument u(s, z, kSR);
    UnitRig r(u);
    u.noteOn(60, 100, 100 / 127.0f, fr(0.1));
    u.noteOn(91, 100, 100 / 127.0f, fr(0.1));
    r.until(0.5);
    u.noteOff(60, fr(0.5), false);
    u.noteOff(91, fr(0.5), false);
    // stop at release + 1.3 x (0.12 x 6.9) = 1.08 s after the note-off
    r.until(1.7);
    REQUIRE(r.sink.ev.size() == 1);
    CHECK(r.sink.ev[0].kind == rig::EventKind::VoiceEnded);
    CHECK(r.sink.ev[0].f.a == 0.0);  // UnitSlot::Inst0
    CHECK(r.sink.ev[0].frame >= fr(0.5 + 0.12 * 6.9 * 1.3) - 128);
    CHECK(r.sink.ev[0].frame <= fr(0.5 + 0.12 * 6.9 * 1.3) + 128);
    CHECK(u.liveVoices() == 1);  // the undamped one rings to the end of its buffer
    r.until(4.0);
    CHECK(u.liveVoices() == 0);
    CHECK(r.sink.ev.size() == 2);
  }

  TEST_CASE("zone table swap: matching instSeq replaces the table, the old one goes back as Garbage") {
    auto c4 = loadWav(fixtures() + "/test-keys/soft/C4.wav", 60);
    rig::SamplerSetup s;
    s.instSeq = 7;
    auto *z0 = new rig::SamplerZones();
    z0->instSeq = 7;
    rig::SamplerInstrument u(s, z0, kSR);
    UnitRig r(u);
    u.noteOn(60, 100, 100 / 127.0f, fr(0.01));
    r.until(0.1);
    CHECK(u.liveVoices() == 0);  // nothing decoded yet: silent, no voice
    auto *z1 = new rig::SamplerZones();
    z1->instSeq = 7;
    z1->layers.push_back({0, 127, {{60, c4.get()}}});
    rig::Command c{};
    c.op = rig::opOf(rig::SamplerOp::Zones);
    c.sub = rig::kSubOwnedPayload;
    c.aux = 7;
    c.p.ptr = static_cast<rig::Owned *>(z1);
    u.apply(c);
    CHECK(u.zones() == z1);
    auto *stale = new rig::SamplerZones();
    stale->instSeq = 8;  // another instance's table
    c.aux = 8;
    c.p.ptr = static_cast<rig::Owned *>(stale);
    u.apply(c);
    CHECK(u.zones() == z1);
    r.quantum();
    int garbage = 0;
    for (const auto &e : r.sink.ev)
      if (e.kind == rig::EventKind::Garbage) {
        ++garbage;
        delete static_cast<rig::Owned *>(e.ptr);
      }
    CHECK(garbage == 2);
    u.noteOn(60, 100, 100 / 127.0f, r.frame);
    CHECK(u.liveVoices() == 1);
  }

  TEST_CASE("bend retunes live and new voices; tone and morph move the tone corner") {
    auto a4 = loadWav(fixtures() + "/test-keys/soft/A4.wav", 69);
    auto *z = new rig::SamplerZones();
    z->layers.push_back({0, 127, {{69, a4.get()}}});
    rig::SamplerInstrument u(rig::SamplerSetup{}, z, kSR);
    CHECK(u.toneHz() == kSR / 2);  // tone 1: Nyquist (exact bypass)
    UnitRig r(u);
    std::vector<float> L;
    u.noteOn(69, 100, 100 / 127.0f, fr(0.05));
    u.setBend(2, fr(0.6));
    r.until(1.2, &L);
    const double f0 = peakHz(L, 0.1, 0.55, 400, 520);
    const double f1 = peakHz(L, 0.7, 1.15, 400, 520);
    INFO("f0 ", f0, " f1 ", f1);
    CHECK(std::fabs(f0 / 440 - 1) < 0.003);
    CHECK(std::fabs(f1 / (440 * std::pow(2, 2 / 12.0)) - 1) < 0.003);
    u.setParam(rig::kSamplerTone, 0.5, 1.2, 0);
    CHECK(u.toneHz() == doctest::Approx(500 * std::sqrt(40.0)));
    rig::Command m{};
    m.op = rig::opOf(rig::SamplerOp::Morph);
    m.f.a = 1;
    m.f.b = 1.3;
    u.apply(m);
    CHECK(u.toneHz() == doctest::Approx(500 * std::pow(40, 0.8)));
    u.setParam(rig::kSamplerRelease, 9, 1.3, 0);
    CHECK(u.paramValue(rig::kSamplerRelease) == 1.5);  // RELEASE_RANGE
    CHECK(rig::samplerParamIndex("tone") == rig::kSamplerTone);
    CHECK(rig::samplerParamIndex("attack") == -1);
  }

  TEST_CASE("audio thread: no allocation while rendering, stealing, bending and swapping tables") {
    auto c4 = loadWav(fixtures() + "/test-keys/loud/C4.wav", 60);
    auto *z = new rig::SamplerZones();
    z->layers.push_back({0, 127, {{60, c4.get()}}});
    rig::SamplerInstrument u(rig::SamplerSetup{}, z, kSR);
    u.setVoiceCap(32);
    UnitRig r(u);
    auto *z2 = new rig::SamplerZones();
    z2->layers.push_back({0, 127, {{60, c4.get()}}});
    const long before = rigtest::g_rtAllocs;
    {
      rig::rt::RenderScope scope;
      for (int i = 0; i < 60; ++i) {
        u.noteOn(40 + (i % 50), 100, 100 / 127.0f, r.frame + 17);
        if (i % 3 == 0) u.noteOff(40 + (i % 50), r.frame + 60, false);
        if (i == 20) u.setBend(-1, r.frame);
        if (i == 30) {
          rig::Command c{};
          c.op = rig::opOf(rig::SamplerOp::Zones);
          c.sub = rig::kSubOwnedPayload;
          c.p.ptr = static_cast<rig::Owned *>(z2);
          u.apply(c);
        }
        r.quantum();
      }
      u.allNotesOff(r.frame);
      for (int i = 0; i < 40; ++i) r.quantum();
    }
    CHECK(rigtest::g_rtAllocs == before);
    for (const auto &e : r.sink.ev)
      if (e.kind == rig::EventKind::Garbage) delete static_cast<rig::Owned *>(e.ptr);
  }

  TEST_CASE("undampedOptIn: undampedFrom defaults and opt-in; damped notes decay after note-off (suites.mjs)") {
    const std::string url = fixtures() + "/test-keys/soft/C4.wav";  // claimed as G6 (91): plays at rate 1
    auto entry = [&](const std::string &id, const std::string &extra) {
      return R"({"id":")" + id + R"(","name":")" + id + R"(","ext":"wav","release":0.12,)" + extra +
             R"("layers":[{"vel":[0,127],"files":{"G6":")" + url + R"("}}]})";
    };
    const std::string factory = "{\"instruments\":[" + entry("f-piano", R"("category":"piano",)") + "," +
                                entry("f-strings", R"("category":"strings",)") + "," +
                                entry("f-piano-off", R"("category":"piano","undampedFrom":null,)") + "]}";
    const std::string user = "{\"instruments\":[" + entry("piano", R"("category":"piano",)") + "," +
                             entry("strings", R"("category":"strings",)") + "," +
                             entry("optin", R"("category":"strings","undampedFrom":90,)") + "]}";
    {
      yyjson_doc *fd = yyjson_read(factory.data(), factory.size(), 0);
      yyjson_doc *ud = yyjson_read(user.data(), user.size(), 0);
      rig::samples::NormalizeOptions fo, uo;
      uo.idPrefix = "user:";
      uo.group = "My Samples";
      uo.secondary = true;
      auto f = rig::samples::normalizeManifest(yyjson_doc_get_root(fd), "/m/manifest.json", fo);
      auto u = rig::samples::normalizeManifest(yyjson_doc_get_root(ud), "/u/manifest.json", uo);
      REQUIRE(f.size() == 3);
      REQUIRE(u.size() == 3);
      CHECK(f[0].undampedFrom == 90);
      CHECK(f[1].undampedFrom == -1);
      CHECK(f[2].undampedFrom == -1);
      CHECK(u[0].undampedFrom == -1);
      CHECK(u[1].undampedFrom == -1);
      CHECK(u[2].undampedFrom == 90);
      CHECK(u[2].id == "user:optin");
      yyjson_doc_free(fd);
      yyjson_doc_free(ud);
    }
    TempApp app("undamped", factory, user);
    auto decay = [&](const std::string &id) {
      Eng e(app.app(), app.userManifest());
      e.use(id);
      e.on(91, 100, 0.1);
      e.off(91, 1.0);
      const auto d = e.render(2.2);
      return db(rms(d, 1.6, 1.9)) - db(rms(d, 0.8, 0.95));  // level after note-off re held
    };
    const double fPiano = decay("f-piano"), fStrings = decay("f-strings"), uPiano = decay("user:piano"),
                 uStrings = decay("user:strings"), uOptIn = decay("user:optin");
    INFO("f-piano ", fPiano, " f-strings ", fStrings, " user:piano ", uPiano, " user:strings ", uStrings,
         " user:optin ", uOptIn);
    CHECK(fPiano > -10);
    CHECK(uOptIn > -10);
    CHECK(fStrings < -30);
    CHECK(uPiano < -30);
    CHECK(uStrings < -30);
  }

  TEST_CASE("slot params: initial tone/release from the patch, slots.<i>.release overrides the release") {
    TempApp app("params", fixtureManifest());
    Eng a(app.app());
    a.use("test-keys", R"(,"release":0.05)");  // seconds to -60 dB at note-off (sustain)
    a.on(60, 100, 0.1);
    a.off(60, 0.5);
    const auto da = a.render(1.0);
    Eng b(app.app());
    b.use("test-keys", R"(,"params":{"release":1.5})");  // tau 1.5 s: still loud 0.3 s after the note-off
    b.on(60, 100, 0.1);
    b.off(60, 0.5);
    const auto dbb = b.render(1.0);
    const double held = db(rms(da, 0.3, 0.45));
    INFO("held ", held, " override ", db(rms(da, 0.6, 0.8)), " long ", db(rms(dbb, 0.6, 0.8)));
    CHECK(db(rms(da, 0.6, 0.8)) < held - 60);
    CHECK(db(rms(dbb, 0.6, 0.8)) > held - 6);
  }

  TEST_CASE("ReleaseOverride is read at release: a change while the note is held applies to it (contract 2.3)") {
    auto c4 = loadWav(fixtures() + "/test-keys/soft/C4.wav", 60);
    auto *z = new rig::SamplerZones();
    z->layers.push_back({0, 127, {{60, c4.get()}}});
    rig::SamplerSetup s;
    s.release = 0.12;  // own release: tau 0.12 s, -60 dB after 0.83 s
    rig::SamplerInstrument u(s, z, kSR);
    UnitRig r(u);
    std::vector<float> L;
    u.noteOn(60, 100, 100 / 127.0f, fr(0.05));
    r.until(0.3, &L);
    rig::Command c{};
    c.op = rig::opOf(rig::SamplerOp::ReleaseOverride);
    c.f.a = 0.05;  // slots.<i>.release set while the key is down
    u.apply(c);
    u.noteOff(60, fr(0.5), false);
    r.until(1.0, &L);
    const double held = db(rms(L, 0.3, 0.45)), after = db(rms(L, 0.6, 0.8));
    INFO("held ", held, " after ", after);
    CHECK(after < held - 60);  // the instrument's own release would still be within ~25 dB here
  }

  // ---- ALIVE (D99): what a manifest may ask for; without it all of the above is untouched ----

  TEST_CASE("ALIVE: the manifest's fields; key-up sounds are never a velocity's layer") {
    const auto read = [](const std::string &json) {
      yyjson_doc *d = yyjson_read(json.data(), json.size(), 0);
      auto v = rig::samples::normalizeManifest(yyjson_doc_get_root(d), "/p/manifest.json", {});
      yyjson_doc_free(d);
      return v;
    };
    const auto a = read(R"({"instruments":[{"id":"g","takes":9,"halfPedal":true,"layers":[
      {"role":"release","vel":[999,999],"dir":"rel","notes":["C4"],"level":-25,"fall":4},
      {"vel":[64,127],"dir":"b","notes":["C4"],"level":-3,"gain":1.5},
      {"vel":[0,63],"dir":"a","notes":["C4"],"level":-20,"gain":-6}]}]})");
    REQUIRE(a.size() == 1);
    CHECK(a[0].alive.smooth);
    CHECK(a[0].alive.takes == 6);
    CHECK(a[0].alive.pedal);
    CHECK(a[0].alive.fall == 4);
    CHECK(a[0].layers.back().release);
    CHECK(a[0].layers[0].level == -20);
    CHECK(a[0].layers[1].gain == 1.5);
    for (int v : {0, 63, 64, 127}) CHECK(rig::samples::layerFor(a[0].layers, v) == (v > 63 ? 1 : 0));
    // a level missing on one layer: the files' own levels, as ever; nothing asked: nothing on
    const auto b = read(R"({"instruments":[{"id":"g","layers":[{"vel":[0,63],"dir":"a","notes":["C4"],"level":-20},
      {"vel":[64,127],"dir":"b","notes":["C4"]}]}]})");
    CHECK_FALSE(b[0].alive.smooth);
    CHECK(b[0].alive.takes == 1);
    CHECK_FALSE(b[0].alive.pedal);
    CHECK(read(R"({"instruments":[{"id":"g","layers":[{"role":"release","dir":"r","notes":["C4"]}]}]})").empty());
  }

  TEST_CASE("ALIVE: levels join the layers, a repeated note takes another recording, the same one for the same seed") {
    std::unique_ptr<rig::samples::Stored> buf[3];
    for (auto &b : buf) b = loadWav(fixtures() + "/test-keys/loud/C4.wav", 60);
    const auto setup = [](int takes) {
      rig::SamplerSetup s;
      s.multiLayer = true;
      s.alive.takes = takes;
      s.curve = {{20, -18}, {62, -14}, {106, -10}};
      return s;
    };
    const auto zones = [&] {
      auto *z = new rig::SamplerZones();
      const double level[3] = {-18, -14, -10};
      for (int i = 0; i < 3; ++i) {
        rig::SamplerZones::Layer l;
        l.lo = i == 0 ? 0 : i == 1 ? 41 : 85;
        l.hi = i == 0 ? 40 : i == 1 ? 84 : 127;
        l.level = l.gain = level[i];  // the files are equally loud
        l.samples.push_back({60, buf[i].get()});
        z->layers.push_back(std::move(l));
      }
      return z;
    };
    const auto loud = [&](int vel) {
      rig::SamplerInstrument u(setup(1), zones(), kSR);
      UnitRig r(u);
      std::vector<float> out;
      u.noteOn(60, vel, static_cast<float>(vel / 127.0), 0);
      r.until(0.4, &out);
      return db(rms(out, 0.05, 0.35));
    };
    CHECK(loud(41) - loud(40) == doctest::Approx(4.0 / 42).epsilon(0.05));  // over the edge as within a layer
    CHECK(loud(62) - loud(61) == doctest::Approx(4.0 / 42).epsilon(0.05));
    CHECK(loud(106) - loud(20) == doctest::Approx(8).epsilon(0.01));

    const auto line = [&](int takes, std::uint32_t seed) {
      auto s = setup(takes);
      s.seed = seed;
      rig::SamplerInstrument u(s, zones(), kSR);
      UnitRig r(u);
      std::vector<const rig::SampleBuffer *> out;
      for (int i = 0; i < 40; ++i) {
        u.noteOn(60, 62, static_cast<float>(62 / 127.0), r.frame);
        out.push_back(u.lastSample());
        r.quantum();
        u.noteOff(60, r.frame, false);
      }
      return out;
    };
    const auto one = line(1, 1), three = line(3, 1);
    CHECK(std::count(one.begin(), one.end(), buf[1].get()) == 40);
    CHECK(three[0] == buf[1].get());  // a first strike is its own layer's
    for (std::size_t i = 1; i < three.size(); ++i) CHECK(three[i] != three[i - 1]);
    for (const auto &b : buf) CHECK(std::count(three.begin(), three.end(), b.get()) > 4);
    CHECK(line(3, 1) == three);
    CHECK(line(3, 2) != three);
  }

  TEST_CASE("ALIVE: the damper's sound, the pedal that catches a note, nothing allocated") {
    auto c4 = loadWav(fixtures() + "/test-keys/loud/C4.wav", 60);
    auto rel = loadWav(fixtures() + "/test-keys/soft/C4.wav", 60);
    const auto make = [&](bool pedal, double fall) {
      auto *z = new rig::SamplerZones();
      z->layers.push_back({0, 127, {{60, c4.get()}}});
      rig::SamplerZones::Layer l;
      l.lo = l.hi = rig::samples::kReleaseVel;
      l.release = true;
      l.samples.push_back({60, rel.get()});
      z->layers.push_back(std::move(l));
      rig::SamplerSetup s;
      s.alive.pedal = pedal;
      s.alive.fall = fall;
      return std::make_unique<rig::SamplerInstrument>(s, z, kSR);
    };
    const auto after = [&](bool halfPedal, double depth, double at) {  // how loud 0.5 s after the key was let go
      auto u = make(halfPedal, 0);
      UnitRig r(*u);
      std::vector<float> out;
      u->noteOn(60, 100, 100 / 127.0f, 0);
      r.until(0.3, &out);
      if (at < 0) u->pedalAt(depth, r.frame);
      u->noteOff(60, r.frame, false);
      r.until(0.35, &out);
      if (at >= 0) u->pedalAt(depth, r.frame);
      r.until(0.9, &out);
      return db(rms(out, 0.8, 0.85));
    };
    const double damped = after(false, 1, -1), half = after(true, 45 / 127.0, -1), caught = after(true, 1, 0.05);
    INFO("damped ", damped, " half ", half, " caught ", caught);
    CHECK(after(true, 0, -1) == damped);
    CHECK(after(true, 20 / 127.0, -1) == damped);  // the felt is still on the string
    CHECK(half > damped + 6);
    CHECK(caught > damped + 10);

    auto u = make(true, 6);
    UnitRig r(*u);
    u->noteOn(60, 100, 100 / 127.0f, 0);
    const long before = rigtest::g_rtAllocs;
    {
      rig::rt::RenderScope scope;
      r.quantum();
      u->noteOff(60, r.frame, false);
      CHECK(u->keyUps() == 1);
      for (int i = 0; i < 120; ++i) {  // more than there are places for
        u->noteOn(60, 100, 100 / 127.0f, r.frame);
        u->noteOff(60, r.frame, false);
        u->pedalAt(i % 3 / 2.0, r.frame);
        r.quantum();
      }
      CHECK(u->keyUps() <= 24);
      CHECK(u->keyUps() > 8);
      u->allNotesOff(r.frame);
      for (int i = 0; i < 40; ++i) r.quantum();
      CHECK(u->keyUps() == 0);
    }
    CHECK(rigtest::g_rtAllocs == before);
    u->pedalAt(1, r.frame);
    u->noteOn(60, 100, 100 / 127.0f, r.frame);
    u->noteOff(60, r.frame, false);
    CHECK(u->keyUps() == 0);  // a damper that is off the string makes no sound
    u->kill();
  }

  TEST_CASE("ALIVE: play {e:'pedal', value} reaches a piano that asks for it, and holds nothing by itself") {
    const std::string f = fixtures();
    const auto manifest = [&](const char *more) {
      return R"({"instruments":[{"id":"p","category":"piano","ext":"wav","release":0.12)" + std::string(more) +
             R"(,"layers":[{"vel":[0,127],"dir":")" + f + R"(/test-keys/loud","notes":["C4"]}]}]})";
    };
    const auto run = [&](const char *more, const char *place) {
      TempApp app("alive", manifest(more));
      Eng e(app.app());
      e.use("p");
      e.on(60, 100, 0.1);
      e.post(R"({"v":1,"op":"play","e":"pedal","value":1,"when":0.2})");
      e.post(R"({"v":1,"op":"play","e":"pedal","down":true,"when":0.2})");
      e.off(60, 0.4);
      e.post(std::string(R"({"v":1,"op":"play","e":"pedal","value":)") + place + R"(,"when":0.6})");
      e.post(R"({"v":1,"op":"play","e":"pedal","down":false,"when":0.6})");
      const auto d = e.render(1.3);
      CHECK(e.all().find("bad-request") == std::string::npos);
      return db(rms(d, 1.1, 1.2));
    };
    const double plain = run("", "0.4"), up = run(R"(,"halfPedal":true)", "0"), half = run(R"(,"halfPedal":true)", "0.4");
    INFO("plain ", plain, " up ", up, " half ", half);
    CHECK(plain == up);
    CHECK(half > up + 6);
    // half way down and a PANIC: the pedal is up for Rig, so what is played next is damped as ever; a snapshot that brings an
    // arpeggio while the foot is there takes the pedal away from the instrument too (2.9: the lanes together)
    const auto next = [&](const char *between) {
      TempApp a("alive-panic", manifest(R"(,"halfPedal":true)"));
      Eng e(a.app());
      e.use("p");
      e.post(R"({"v":1,"op":"play","e":"pedal","value":0.4,"when":0.05})");
      if (*between) e.post(between);
      e.on(60, 100, 0.3);
      e.off(60, 0.5);
      const auto d = e.render(1.2);
      return db(rms(d, 1.0, 1.1));
    };
    const double rings = next(""), damped = next(R"({"v":1,"op":"play","e":"panic","when":0.1})");
    INFO("rings ", rings, " after a PANIC ", damped);
    CHECK(rings > damped + 6);
    CHECK(next(R"({"v":1,"op":"set","path":"slots.0.mono","value":"lowest","when":0.1})") < rings - 6);
    TempApp app("alive-bad", manifest(""));
    Eng e(app.app());
    e.post(R"({"v":1,"op":"play","e":"pedal","id":9})");
    CHECK(e.all().find("'down' is required") != std::string::npos);
  }

  // ---- LOOPS (D104) ----

  TEST_CASE("LOOPS: a held note goes round between its loop's ends and leaves with its key; without, or cut short, it plays out") {
    const std::string f = fixtures();
    const auto run = [&](const std::string &more, const char *maxSec) {
      TempApp app("loops", R"({"instruments":[{"id":"p","category":"strings","ext":"wav","release":0.05,"undampedFrom":null,"maxSec":)" +
                               std::string(maxSec) + R"(,"layers":[{"vel":[0,127],"dir":")" + f + R"(/test-keys/loud","notes":["C4"])" + more +
                               "}]}]}");
      Eng e(app.app());
      e.use("p");
      e.on(60, 100, 0.1);
      e.off(60, 5.0);
      return e.render(6);
    };
    const auto d = run(R"(,"loops":{"C4":[0.5,1.5]})", "30");  // the file is 2.5 s
    const double first = db(rms(d, 0.7, 1.5));
    INFO("first ", first, " later ", db(rms(d, 4, 4.9)), " after ", db(rms(d, 5.6, 5.9)));
    CHECK(db(rms(d, 1.7, 2.5)) == doctest::Approx(first).epsilon(0.02));  // the second and the fourth time round
    CHECK(db(rms(d, 3.7, 4.5)) == doctest::Approx(first).epsilon(0.02));
    CHECK(db(rms(d, 5.6, 5.9)) < first - 60);
    CHECK(db(rms(run("", "30"), 4, 4.9)) < first - 60);
    CHECK(db(rms(run(R"(,"loops":{"C4":[0.5,1.5]})", "2"), 4, 4.9)) < first - 60);  // it has a fade at its end: no loop
  }

  TEST_CASE("LOOPS: a loop needs a from, a to and some length; layers of the same velocities are takes of each other") {
    const std::string json = R"({"instruments":[{"id":"g","takes":4,"layers":[
      {"vel":[0,63],"dir":"a","notes":["C4","D4","E4","F4"],"level":-9,"loops":{"C4":[1,4.5],"D4":[2,1],"E4":[1,1.01],"F4":3,"X":[1,2]}},
      {"vel":[0,63],"dir":"b","notes":["C4"],"level":-9},{"vel":[64,127],"dir":"c","notes":["C4"],"level":-2}]}]})";
    yyjson_doc *doc = yyjson_read(json.data(), json.size(), 0);
    const auto v = rig::samples::normalizeManifest(yyjson_doc_get_root(doc), "/p/manifest.json", {});
    yyjson_doc_free(doc);
    REQUIRE(v.size() == 1);
    const auto &x = v[0].layers[0].samples;
    CHECK(x[0].loopFrom == 1);
    CHECK(x[0].loopTo == 4.5);
    for (std::size_t i = 1; i < x.size(); ++i) CHECK(x[i].loopTo == 0);

    std::unique_ptr<rig::samples::Stored> buf[3];
    for (auto &b : buf) b = loadWav(fixtures() + "/test-keys/loud/C4.wav", 60);
    rig::SamplerSetup s;
    s.multiLayer = true;
    s.alive.takes = 4;
    s.curve = {{31.5, -9}, {95.5, -2}};
    auto *z = new rig::SamplerZones();
    for (int i = 0; i < 3; ++i) {
      rig::SamplerZones::Layer l;
      l.lo = i < 2 ? 0 : 64;
      l.hi = i < 2 ? 63 : 127;
      l.level = i < 2 ? -9 : -2;
      l.samples.push_back({60, buf[i].get()});
      z->layers.push_back(std::move(l));
    }
    rig::SamplerInstrument u(s, z, kSR);
    UnitRig r(u);
    for (int i = 0; i < 6; ++i) {  // two takes in turn; the louder layer is 7 dB away and no take of it
      u.noteOn(60, 60, static_cast<float>(60 / 127.0), r.frame);
      CHECK(u.lastSample() == buf[i % 2].get());
      r.quantum();
      u.noteOff(60, r.frame, false);
    }
  }

  TEST_CASE("cost per 128-frame block (printed; no timing assertion on a shared box)") {
    auto c4 = loadWav(fixtures() + "/test-keys/loud/C4.wav", 60);
    for (const bool multi : {false, true}) {
      for (const int voices : {1, 16, 64}) {
        auto *z = new rig::SamplerZones();
        z->layers.push_back({0, 127, {{60, c4.get()}}});
        rig::SamplerSetup s;
        s.multiLayer = multi;  // single-layer sets run a per-voice velocity LPF
        rig::SamplerInstrument u(s, z, kSR);
        u.setVoiceCap(128);
        UnitRig r(u);
        for (int i = 0; i < voices; ++i) u.noteOn(50 + i % 20, 100, 100 / 127.0f, 0);
        r.quantum();
        const int blocks = 300;  // 0.87 s: every voice still sounds (the 2.4 s file repitched at most 1.5x)
        const auto t0 = std::chrono::steady_clock::now();
        for (int b = 0; b < blocks; ++b) r.quantum();
        const double us =
            std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - t0).count() / blocks;
        CHECK(u.liveVoices() == static_cast<unsigned>(voices));
        MESSAGE(std::string(multi ? "multi-layer " : "single-layer (voice LPF) "), voices, " voices: ", us,
                " us per 128-frame block (", 100 * us / (128e6 / 48000), " % of a 48 kHz block)");
      }
    }
  }
}
