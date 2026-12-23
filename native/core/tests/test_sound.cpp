// SOUNDS (D71): the plugins' recordings: src/sound. Three levels: the stream (decode, loop seam, resampling), the audio
// unit (ramps, underruns, limiter), and the engine (the `sound` op, its events, PANIC, Fade out, rate changes, threads).
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <unistd.h>
#include <vector>

#include "api/engine.h"
#include "helpers.h"
#include "io/wav.h"
#include "num/prng.h"
#include "runtime/rt_guard.h"
#include "sound/sound_service.h"
#include "sound/sound_stream.h"
#include "sound/sound_voice.h"

using namespace rigtest;
using namespace rig::sound;
namespace fs = std::filesystem;

namespace {

constexpr double kTau = 6.283185307179586;

struct Tmp {
  fs::path dir;
  Tmp() : dir(fs::temp_directory_path() / ("rig_sound_" + std::to_string(::getpid()))) { fs::create_directories(dir); }
  ~Tmp() {
    std::error_code ec;
    fs::remove_all(dir, ec);
  }
  std::string wav(const char *name, const std::vector<std::vector<float>> &ch, double sr) const {
    const std::string p = (dir / name).generic_string();
    REQUIRE(rig::io::writeWavF32(p, ch, sr));
    return p;
  }
};

std::vector<float> sine(double hz, double sec, double sr, double amp = 0.5) {
  std::vector<float> x(static_cast<std::size_t>(sec * sr));
  for (std::size_t i = 0; i < x.size(); ++i) x[i] = static_cast<float>(amp * std::sin(kTau * hz * double(i) / sr));
  return x;
}
/** Low-passed noise, like rain far away: neighbouring samples are close, so a click stands out. */
std::vector<float> noise(double sec, double sr, unsigned seed, double amp = 0.3) {
  std::vector<float> x(static_cast<std::size_t>(sec * sr));
  unsigned s = seed * 2654435761u + 1;
  double y = 0;
  for (float &v : x) {
    s = s * 1664525u + 1013904223u;
    y += 0.05 * ((double(s) / 4294967296.0 - 0.5) * 2 - y);
    v = static_cast<float>(y * amp * 6);
  }
  return x;
}
double maxStep(const std::vector<float> &x, std::size_t a, std::size_t b) {
  double m = 0;
  for (std::size_t i = std::max<std::size_t>(a, 1); i < std::min(b, x.size()); ++i)
    m = std::max(m, std::fabs(double(x[i]) - double(x[i - 1])));
  return m;
}
double rms(const std::vector<float> &x, std::size_t a, std::size_t b) {
  double e = 0;
  for (std::size_t i = a; i < b; ++i) e += double(x[i]) * double(x[i]);
  return std::sqrt(e / double(b - a));
}
double peak(const std::vector<float> &x, std::size_t a = 0, std::size_t b = SIZE_MAX) {
  double m = 0;
  for (std::size_t i = a; i < std::min(b, x.size()); ++i) m = std::max(m, std::fabs(double(x[i])));
  return m;
}

/** The left channel of `sec` seconds of a stream. */
std::vector<float> pullStream(SoundStream &s, double sec, double sr, std::vector<float> *right = nullptr) {
  std::vector<float> inter(static_cast<std::size_t>(sec * sr) * 2);
  const std::size_t got = s.fill(inter.data(), inter.size() / 2);
  std::vector<float> l(got);
  if (right) right->resize(got);
  for (std::size_t i = 0; i < got; ++i) {
    l[i] = inter[i * 2];
    if (right) (*right)[i] = inter[i * 2 + 1];
  }
  return l;
}

struct Sink final : rig::EventSink {
  std::vector<rig::Owned *> back;
  bool push(const rig::AudioEvent &e) override {
    if (e.kind == rig::EventKind::Garbage) back.push_back(static_cast<rig::Owned *>(e.ptr));
    return true;
  }
};

/** A SoundUnit fed by hand: no worker, no engine. */
struct Bench {
  SoundUnit u{48000};
  Sink sink;
  std::vector<float> l, r, roomL;
  std::int64_t at = 0;
  explicit Bench() { sink.back.reserve(64), l.reserve(1 << 21), r.reserve(1 << 21), roomL.reserve(1 << 21); }
  ~Bench() {
    for (auto *o : sink.back) delete o;
  }
  static void write(Voice &v, const std::vector<float> &x) {
    std::uint64_t h = v.head.load();
    REQUIRE(h - v.tail.load() + x.size() <= kRingFrames);
    for (float s : x) {
      v.ring[(h & (kRingFrames - 1)) * 2] = s;
      v.ring[(h & (kRingFrames - 1)) * 2 + 1] = s;
      ++h;
    }
    v.head.store(h);
  }
  std::shared_ptr<Voice> start(std::uint32_t id, double gain, double room, double fade) {
    auto v = std::make_shared<Voice>();
    auto *ref = new VoiceRef();
    ref->v = v;
    rig::Command c{};
    c.op = rig::opOf(SoundOp::Start);
    c.aux = id;
    c.p.ptr = static_cast<rig::Owned *>(ref);
    u.apply(c);
    cmd(SoundOp::Set, id, gain, room, fade);
    return v;
  }
  void cmd(SoundOp op, std::uint32_t id, double a, double b, double c) {
    rig::Command k{};
    k.op = rig::opOf(op);
    k.aux = id;
    k.f.a = a;
    k.f.b = b;
    k.f.c = c;
    u.apply(k);
  }
  void run(unsigned quanta) {
    rig::Bus out, room;
    for (unsigned q = 0; q < quanta; ++q) {
      room.clear(2);
      rig::RenderContext ctx{at, 48000, 0, rig::UnitSlot::Bed, &sink};
      rig::UnitIO io;
      io.out = &out;
      io.sends[rig::kSendReverb] = &room;
      {
        rig::rt::RenderScope scope;  // the allocation trap counts anything the unit allocates
        u.process(ctx, io);
      }
      l.insert(l.end(), out.ch[0], out.ch[0] + rig::kQ);
      r.insert(r.end(), out.ch[1], out.ch[1] + rig::kQ);
      roomL.insert(roomL.end(), room.ch[0], room.ch[0] + rig::kQ);
      at += rig::kQ;
    }
  }
};

std::string file(const char *owner, const char *ref, const std::string &path) {
  return std::string(R"({"v":1,"op":"sound","action":"file","owner":")") + owner + R"(","ref":")" + ref +
         R"(","path":")" + path + "\"}";
}
void start(OfflineEngine &e) {
  e.hello();
  e.call(R"({"v":1,"op":"audio","action":"start","id":2})");
}
std::string play(OfflineEngine &e, const char *ref, const char *more = "") {
  return e.call(std::string(R"({"v":1,"op":"sound","action":"play","id":9,"ref":")") + ref + "\"" + more + "}");
}
std::string joined(const OfflineEngine &e) {
  std::string all;
  for (const auto &m : e.msgs) all += m;
  return all;
}

}  // namespace

TEST_SUITE("sound") {
  TEST_CASE("a loop: level and samples stay even over its seams, the period is the file less the overlap") {
    Tmp t;
    const double sr = 48000;
    const auto x = noise(14, sr, 3);
    SoundStream s;
    std::string err;
    REQUIRE(s.open({t.wav("rain.wav", {x, noise(14, sr, 4)}, sr), true, 0, 0, sr}, nullptr, &err));
    CHECK(s.periodSec() == doctest::Approx(11).epsilon(1e-6));
    const auto y = pullStream(s, 40, sr);
    REQUIRE(y.size() == static_cast<std::size_t>(40 * sr));
    const double body = maxStep(x, 0, x.size());
    CHECK(maxStep(y, 0, y.size()) < body * 1.35);  // the tone below catches a hard splice whatever its luck
    const double level = rms(x, 0, x.size());
    for (std::size_t k = 0; k + 24000 < y.size(); k += 24000) {  // every half second, the seams included
      const double db = 20 * std::log10(rms(y, k, k + 24000) / level);
      CHECK(std::fabs(db) < 2.0);
    }
    // the first pass is the file itself; later ones repeat exactly
    CHECK(maxAbsDiff(std::vector<float>(x.begin(), x.begin() + 48000), y) == 0);
    const std::size_t p = static_cast<std::size_t>(11 * sr);
    double diff = 0;
    for (std::size_t i = p; i + p < y.size(); ++i) diff = std::max(diff, std::fabs(double(y[i]) - double(y[i + p])));
    CHECK(diff == 0);
  }

  TEST_CASE("a steady tone cut anywhere keeps its level over the seam") {
    Tmp t;
    const auto x = sine(100, 8.0037, 48000);  // the end is out of step with the start
    SoundStream s;
    REQUIRE(s.open({t.wav("tone.wav", {x}, 48000), true, 0, 0, 48000}, nullptr, nullptr));
    const auto y = pullStream(s, 30, 48000);
    CHECK(maxStep(y, 0, y.size()) < maxStep(x, 0, x.size()) * 1.6);
    for (std::size_t k = 0; k + 4800 <= y.size(); k += 4800)
      CHECK(peak(y, k, k + 4800) == doctest::Approx(0.5).epsilon(0.02));
  }

  TEST_CASE("44.1 kHz mono plays at pitch and length on a 48 kHz engine; an offset starts inside") {
    Tmp t;
    const std::string p = t.wav("tone441.wav", {sine(1000, 2, 44100)}, 44100);
    SoundStream s;
    REQUIRE(s.open({p, false, 0, 0, 48000}, nullptr, nullptr));
    CHECK(s.duration() == doctest::Approx(2));
    std::vector<float> r;
    const auto y = pullStream(s, 5, 48000, &r);
    CHECK(std::fabs(double(y.size()) - 96000) <= 2);
    CHECK(maxAbsDiff(y, r) == 0);
    double e = 0;
    for (std::size_t i = 2000; i < 90000; ++i)
      e = std::max(e, std::fabs(y[i] - 0.5 * std::sin(kTau * 1000 * double(i) / 48000)));
    CHECK(e < 0.002);
    // the end fade: a file cut while it is loud stops without a click
    SoundStream cut;
    REQUIRE(cut.open({t.wav("cut.wav", {std::vector<float>(48000, 0.4f)}, 48000), false, 0, 0, 48000}, nullptr, nullptr));
    const auto z = pullStream(cut, 5, 48000);
    CHECK(z.size() == 48000);
    CHECK(maxStep(z, 0, z.size()) < 0.4 / 480 * 1.1);
    CHECK(z.back() < 0.002f);
    SoundStream o;
    REQUIRE(o.open({p, false, 1.5, 0, 48000}, nullptr, nullptr));
    CHECK(std::fabs(double(pullStream(o, 5, 48000).size()) - 24000) <= 2);
    SoundStream down;  // 96 kHz down to 44.1: what the engine can't hold is gone, not folded back
    REQUIRE(down.open({t.wav("hi.wav", {sine(40000, 1, 96000)}, 96000), false, 0, 0, 44100}, nullptr, nullptr));
    const auto h = pullStream(down, 1, 44100);
    CHECK(peak(h, 500, h.size() - 500) < 0.003);
  }

  TEST_CASE("files that can't play say why; a float file's garbage never reaches the mix") {
    Tmp t;
    SoundStream s;
    std::string err;
    CHECK_FALSE(s.open({(t.dir / "gone.wav").generic_string(), false, 0, 0, 48000}, nullptr, &err));
    CHECK(contains(err, "gone"));
    const std::string txt = (t.dir / "notes.wav").generic_string();
    std::ofstream(txt) << "this is not a recording";
    CHECK_FALSE(s.open({txt, true, 0, 0, 48000}, nullptr, &err));
    CHECK_FALSE(s.open({t.wav("empty.wav", {std::vector<float>{}}, 48000), false, 0, 0, 48000}, nullptr, &err));
    CHECK_FALSE(s.open({t.wav("slow.wav", {std::vector<float>(100, 0.1f)}, 4000), false, 0, 0, 48000}, nullptr, &err));
    CHECK(contains(err, "sample rate"));
    std::vector<float> bad(48000, 0.1f);
    bad[10] = NAN, bad[20] = INFINITY, bad[30] = -1e30f;
    SoundStream b;
    REQUIRE(b.open({t.wav("bad.wav", {bad}, 48000), true, 0, 0, 48000}, nullptr, nullptr));
    const auto y = pullStream(b, 3, 48000);
    for (float v : y) REQUIRE(std::isfinite(v));
    CHECK(peak(y) <= 4.0);
    // a header that promises more than the file has: the loop closes at its real end
    const std::string cut = t.wav("cut.wav", {noise(6, 48000, 5)}, 48000);
    fs::resize_file(cut, fs::file_size(cut) - 48000 * 4);
    SoundStream c;
    if (c.open({cut, true, 0, 0, 48000}, nullptr, &err)) {
      const auto z = pullStream(c, 20, 48000);
      CHECK(z.size() == 960000);
      CHECK(maxStep(z, 0, z.size()) < maxStep(noise(6, 48000, 5), 0, 288000) * 1.35);
    }
  }

  TEST_CASE("start, gain changes and stop ramp: no step the tone itself doesn't make; nothing allocated") {
    Bench b;
    auto v = b.start(1, 0.5, 0, 0);
    const auto x = sine(100, 2, 48000);
    Bench::write(*v, x);
    const long before = g_rtAllocs;
    b.run(100);
    b.cmd(SoundOp::Set, 1, 0.1, 0, 0);
    b.run(100);
    b.cmd(SoundOp::Set, 1, 0.5, 0, 0.1);
    b.run(100);
    b.cmd(SoundOp::Stop, 1, 0, 0, 0);
    b.run(20);
    CHECK(g_rtAllocs == before);
    CHECK(maxStep(b.l, 0, b.l.size()) < 0.5 * maxStep(x, 0, x.size()) + 0.25 / 480 * 1.2);
    CHECK(peak(b.l, 6400, 12800) == doctest::Approx(0.25).epsilon(0.02));
    CHECK(peak(b.l, 14000, 25600) == doctest::Approx(0.05).epsilon(0.02));
    CHECK(peak(b.l, 32000, 38400) == doctest::Approx(0.25).epsilon(0.02));
    CHECK(v->done.load());
    CHECK_FALSE(v->natural.load());
    CHECK(b.sink.back.size() == 1);  // the unit gave its reference back
    CHECK(peak(b.l, 40000) == 0);
    CHECK(b.u.liveVoices() == 0);
  }

  TEST_CASE("a decoder that falls behind: the sound fades out, waits, and fades back in where it was") {
    Bench b;
    auto v = b.start(1, 1, 0, 0);
    const auto x = sine(100, 3, 48000, 0.4);
    Bench::write(*v, std::vector<float>(x.begin(), x.begin() + 24000));
    b.run(400);  // 51200 frames: the ring runs dry at 24000
    CHECK(v->underruns.load() == 1);
    CHECK_FALSE(v->done.load());
    CHECK(peak(b.l, 26000, 51200) == 0);
    const std::uint64_t kept = v->tail.load();
    CHECK(kept <= 24000);
    Bench::write(*v, std::vector<float>(x.begin() + 24000, x.begin() + 72000));
    b.run(200);
    CHECK(peak(b.l, 55000, 70000) == doctest::Approx(0.4).epsilon(0.02));
    CHECK(maxStep(b.l, 0, b.l.size()) < maxStep(x, 0, x.size()) + 0.4 / 256 * 1.2);
    b.cmd(SoundOp::Stop, 0, 0, 0, 0.03);
    b.run(20);
    CHECK(v->done.load());
    // stopped while dry: it still goes
    auto w = b.start(2, 1, 0, 0);
    Bench::write(*w, std::vector<float>(3000, 0.1f));
    b.run(60);
    b.cmd(SoundOp::Stop, 2, 0, 0, 0.03);
    b.run(20);
    CHECK(w->done.load());
  }

  TEST_CASE("a one-shot ends by itself; every slot taken gives the next one back") {
    Bench b;
    auto v = b.start(1, 1, 0, 0);
    Bench::write(*v, std::vector<float>(1000, 0.2f));  // shorter than the start's reserve
    v->end.store(1000);
    b.run(20);
    CHECK(v->done.load());
    CHECK(v->natural.load());
    std::vector<std::shared_ptr<Voice>> all;
    for (unsigned i = 0; i < kVoicesMax + 1; ++i) all.push_back(b.start(10 + i, 1, 0, 0));
    CHECK(all.back()->done.load());
    CHECK_FALSE(all.front()->done.load());
    b.run(2);
    CHECK(b.sink.back.size() == 2);
  }

  TEST_CASE("six loud sounds together never pass the ceiling, and one alone isn't touched") {
    Bench b;
    std::vector<std::shared_ptr<Voice>> v;
    for (std::uint32_t i = 0; i < 6; ++i) {
      v.push_back(b.start(i + 1, kTrim, 0.5, 0));
      Bench::write(*v.back(), sine(60.0 + i, 2, 48000, 1.0));
    }
    b.run(700);
    CHECK(peak(b.l) <= kCeiling + 1e-6);
    CHECK(peak(b.l) > kCeiling * 0.9);
    CHECK(maxStep(b.l, 0, b.l.size()) < 0.02);
    CHECK(maxAbsDiff(b.l, b.r) == 0);
    double e = 0;  // the Room share is half of the sound, limited alike
    for (std::size_t i = 1000; i < b.l.size(); ++i) e = std::max(e, std::fabs(double(b.roomL[i]) - 0.5 * double(b.l[i])));
    CHECK(e < 1e-5);
    Bench one;
    auto s = one.start(1, kTrim, 0, 0);
    const auto x = sine(100, 1, 48000, 0.99);
    Bench::write(*s, x);
    one.run(300);
    double d = 0;  // 63 frames of look-ahead, half the level, nothing else
    for (std::size_t i = 2000; i < 38000; ++i) d = std::max(d, std::fabs(double(one.l[i]) - 0.5 * double(x[i - 63])));
    CHECK(d < 1e-5);
  }

  TEST_CASE("the op: its capability (minor 9); play, set, stop, ended; caps and errors") {
    Tmp t;
    OfflineEngine e;
    const std::string hi = e.call(R"({"v":1,"op":"hello","protocol":1,"id":1})");
    CHECK(contains(hi, "\"sounds\""));
    const std::string rain = t.wav("rain.wav", {noise(8, 48000, 7)}, 48000);
    const std::string hit = t.wav("hit.wav", {noise(0.5, 44100, 8)}, 44100);
    e.call(file("p1", "p1/rain", rain));
    CHECK(contains(play(e, "p1/rain", R"(,"loop":true)"), "not-started"));
    e.call(R"({"v":1,"op":"audio","action":"start","id":2})");
    CHECK(contains(play(e, "nope"), "bad-request"));
    // nothing plays: the render is digital silence, and the bed isn't there
    CHECK(peak(e.render(4800)[0]) == 0);
    CHECK(contains(play(e, "p1/rain", R"(,"loop":true,"gain":0.5,"fade":0.5)"), "\"ok\":true"));
    auto x = e.render(96000)[0];
    const double full = rms(x, 48000, 96000);
    CHECK(full > 0.005);
    CHECK(rms(x, 0, 4800) < full * 0.4);  // still fading in
    // a second play of a loop only changes it
    play(e, "p1/rain", R"(,"loop":true,"gain":0.25)");
    x = e.render(96000)[0];
    CHECK(rms(x, 48000, 96000) == doctest::Approx(full / 2).epsilon(0.3));
    CHECK(contains(e.call(R"({"v":1,"op":"sound","action":"set","id":4,"ref":"p1/rain","gain":0.5,"fade":0})"),
                   "\"playing\":true"));
    CHECK(contains(e.call(R"({"v":1,"op":"sound","action":"set","id":5,"ref":"p1/hit","gain":0.5})"),
                   "\"playing\":false"));
    e.call(R"({"v":1,"op":"sound","action":"stop","owner":"p2"})");
    x = e.render(48000)[0];
    CHECK(rms(x, 24000, 48000) > full * 0.6);  // another plugin's stop: nothing to do with this one
    e.msgs.clear();
    e.call(R"({"v":1,"op":"sound","action":"stop","owner":"p1","fade":0.1})");
    x = e.render(48000)[0];
    CHECK(peak(x, 24000) < 1e-4);
    CHECK_FALSE(contains(joined(e), "\"ev\":\"sound\""));  // asked for: no event
    // a one-shot says when it ended
    e.call(file("p1", "p1/hit", hit));
    play(e, "p1/hit");
    e.msgs.clear();
    e.render(48000);
    CHECK(contains(joined(e), R"("ev":"sound","state":"ended","ref":"p1/hit")"));
    // a file that is gone: an event, not a crash
    e.call(file("p1", "p1/gone", (t.dir / "gone.wav").generic_string()));
    e.msgs.clear();
    play(e, "p1/gone");
    e.render(4800);
    CHECK(contains(joined(e), R"("state":"error","ref":"p1/gone")"));
    // six per plugin, twelve in all
    for (int o = 0; o < 3; ++o)
      for (int i = 0; i < 7; ++i) {
        const std::string owner = "q" + std::to_string(o), ref = owner + "/" + std::to_string(i);
        e.call(file(owner.c_str(), ref.c_str(), rain));
        CHECK(contains(play(e, ref.c_str(), R"(,"loop":true)"), "busy") == (i >= 6 || o >= 2));
      }
    e.render(4800);
    // the plugin's run is over: gone at once, and its files with it
    e.call(R"({"v":1,"op":"sound","action":"forget","owner":"q0"})");
    e.call(R"({"v":1,"op":"sound","action":"forget","owner":"q1"})");
    CHECK(peak(e.render(48000)[0], 9600) < 1e-3);
    CHECK(contains(play(e, "q0/1"), "bad-request"));
  }

  TEST_CASE("PANIC and a finished Fade out stop every sound and say so; the meter and sleep see them") {
    Tmp t;
    OfflineEngine e;
    start(e);
    e.call(file("p", "p/rain", t.wav("rain.wav", {noise(8, 48000, 7)}, 48000)));
    play(e, "p/rain", R"(,"loop":true)");
    e.render(24000);
    rig_meters m{};
    m.struct_size = sizeof m;
    REQUIRE(rig_get_meters(e.e, &m) == RIG_OK);
    CHECK(m.out_peak[0] > 0.01f);
    e.msgs.clear();
    e.call(R"({"v":1,"op":"play","e":"panic"})");
    CHECK(contains(joined(e), R"("ev":"sound","state":"stopped","reason":"panic")"));
    auto x = e.render(9600)[0];
    CHECK(peak(x, 4800) < 1e-3);
    e.call(R"({"v":1,"op":"play","e":"panic"})");
    CHECK_FALSE(contains(joined(e), "\"ev\":\"sound\",\"state\":\"stopped\",\"reason\":\"panic\"}{"));

    play(e, "p/rain", R"(,"loop":true)");
    e.render(24000);
    e.msgs.clear();
    e.call(R"({"v":1,"op":"play","e":"fade","seconds":1})");
    x = e.render(24000)[0];
    CHECK(rms(x, 0, 4800) > 4 * rms(x, 19200, 24000));  // the master takes it down
    CHECK(contains(play(e, "p/rain", R"(,"loop":true)"), "busy"));
    e.msgs.clear();
    e.render(48000);
    CHECK(contains(joined(e), R"("state":"stopped","reason":"fade")"));
    // a note later brings the master back: the rain must not come with it
    e.call(R"({"v":1,"op":"play","e":"on","n":60,"vel":90})");
    CHECK(peak(e.render(24000)[0], 2400) < 1e-4);
    // and a sound started after a Fade out is heard
    e.call(R"({"v":1,"op":"play","e":"fade","seconds":0.1})");
    e.render(9600);
    play(e, "p/rain", R"(,"loop":true)");
    CHECK(rms(e.render(48000)[0], 24000, 48000) > 0.005);
  }

  TEST_CASE("the Room share reaches the song's reverb, and a render without sounds is bit for bit what it was") {
    Tmp t;
    const std::string rain = t.wav("hit.wav", {noise(0.3, 48000, 9, 0.9)}, 48000);
    auto tail = [&](const char *more) {
      OfflineEngine e;
      start(e);
      e.call(R"({"v":1,"op":"prepare","id":3,"patch":{"slots":[null,null,null,null]}})");
      e.call(R"({"v":1,"op":"commit","token":1,"when":0})");
      e.call(file("p", "p/hit", rain));
      e.render(48000);
      play(e, "p/hit", more);
      return rms(e.render(72000)[0], 28800, 72000);
    };
    CHECK(tail(R"(,"room":1)") > 1e-5);
    CHECK(tail(R"(,"room":1)") > 20 * tail(""));
  }

  TEST_CASE("the worker: six loops on a realtime engine, a new device rate, stop frees them [threads]") {
    Tmp t;
    struct Rt {
      std::mutex mu;
      std::string all;
      rig_engine *e = nullptr;
      std::string text() {
        std::lock_guard<std::mutex> lk(mu);
        return all;
      }
    } rt;
    rig_config cfg;
    rig_config_init(&cfg);
    cfg.on_event = [](void *u, const char *j, size_t n) {
      auto *r = static_cast<Rt *>(u);
      std::lock_guard<std::mutex> lk(r->mu);
      r->all.append(j, n);
    };
    cfg.event_user = &rt;
    rt.e = rig_create(&cfg, nullptr);
    REQUIRE(rt.e);
    auto post = [&](const std::string &m) { rig_post(rt.e, m.data(), m.size()); };
    post(R"({"v":1,"op":"hello","protocol":1,"id":1})");
    post(R"({"v":1,"op":"audio","action":"start","id":2})");
    for (int i = 0; i < 6; ++i) {
      const std::string ref = "p/" + std::to_string(i);
      post(file("p", ref.c_str(), t.wav((std::to_string(i) + ".wav").c_str(), {noise(5, 44100, 20 + i)}, 44100)));
      post(R"({"v":1,"op":"sound","action":"play","ref":")" + ref + R"(","loop":true})");
    }
    std::vector<float> l(512), r(512);
    float *out[2] = {l.data(), r.data()};
    // renders `n` blocks a little faster than real time; the loudest sample
    auto run = [&](int n) {
      float pk = 0;
      for (int i = 0; i < n; ++i) {
        rig_render(rt.e, out, 2, 512, 0);
        for (float v : l) pk = std::max(pk, std::fabs(v));
        std::this_thread::sleep_for(std::chrono::milliseconds(3));
      }
      return pk;
    };
    CHECK(run(200) > 0.02f);
    rig_device_info di{};
    di.struct_size = sizeof di;
    di.sample_rate = 44100;
    di.channels = 2;
    di.buffer_frames = 512;
    rig_host_audio_started(rt.e, &di);
    run(60);
    CHECK(run(100) > 0.02f);  // they went on at the new rate
    post(R"({"v":1,"op":"get","what":"stats","id":7})");
    run(5);
    CHECK(contains(rt.text(), "\"sounds\":6"));
    CHECK(contains(rt.text(), "\"blockers\":[\"sounds\"]"));  // low-resource mode doesn't sleep under them
    CHECK_FALSE(contains(rt.text(), "\"state\":\"error\""));
    post(R"({"v":1,"op":"play","e":"panic"})");
    run(60);
    CHECK(run(20) < 1e-3f);
    post(R"({"v":1,"op":"get","what":"stats","id":8})");
    run(5);
    CHECK(contains(rt.text(), "\"sounds\":0"));
    CHECK(contains(rt.text(), "\"soundMB\":0"));
    // destroyed while sounds play and one is being opened
    post(R"({"v":1,"op":"sound","action":"play","ref":"p/0","loop":true})");
    run(5);
    post(R"({"v":1,"op":"sound","action":"play","ref":"p/1","loop":true})");
    rig_destroy(rt.e);
  }

  TEST_CASE("cost of six loops: the audio thread's share, the decoder's, the memory") {
    Bench b;
    std::vector<std::shared_ptr<Job>> jobs;
    Tmp t;
    const std::string p = t.wav("rain.wav", {noise(20, 44100, 7), noise(20, 44100, 8)}, 44100);
    for (std::uint32_t i = 0; i < 6; ++i) {
      auto j = std::make_shared<Job>();
      j->voice = b.start(i + 1, 0.3, 0.2, 0);
      j->spec = SoundSpec{p, true, 0, 0, 48000};
      jobs.push_back(j);
    }
    using clock = std::chrono::steady_clock;
    double dec = 0, aud = 0;
    const int secs = 30;
    for (int s = 0; s < secs; ++s) {
      const auto a = clock::now();
      while (SoundServiceImpl::decodePass(jobs, nullptr)) {
      }
      const auto c = clock::now();
      b.l.clear(), b.r.clear(), b.roomL.clear();
      b.run(375);
      aud += std::chrono::duration<double>(clock::now() - c).count();
      dec += std::chrono::duration<double>(c - a).count();
    }
    for (auto &j : jobs) CHECK(j->voice->underruns.load() == 0);
    MESSAGE("six stereo 44.1 kHz loops at 48 kHz: audio " << 100 * aud / secs << " % of one core, decoding "
                                                          << 100 * dec / secs << " %, rings 6 MiB, seams "
                                                          << 6.0 * double(jobs[0]->stream->seamFrames()) * 8 / 1048576
                                                          << " MiB");
    CHECK(aud / secs < 0.3);  // generous: sanitizers and slow runners
  }

  // ---- SURROUND (2.5, D75): where a sound sits -----------------------------------------------------------------------

  TEST_CASE("surround: a sound with a position is on its side and moves; a bed is all around; Off is as before") {
    Tmp t;
    const std::string bed = t.wav("bed.wav", {noise(40, 48000, 21), noise(40, 48000, 22)}, 48000);
    const auto mode = [](OfflineEngine &e, const char *m) {
      e.call(std::string(R"({"v":1,"op":"config","id":3,"surround":")") + m + "\"}");
    };
    const auto tilt = [](const std::vector<std::vector<float>> &o, std::size_t a, std::size_t b) {
      return 20 * std::log10(rms(o[1], a, b) / rms(o[0], a, b));
    };
    const auto alike = [](const std::vector<std::vector<float>> &o, std::size_t a, std::size_t b) {
      double s = 0;
      for (std::size_t i = a; i < b; ++i) s += double(o[0][i]) * double(o[1][i]);
      return s / double(b - a) / rms(o[0], a, b) / rms(o[1], a, b);
    };
    const auto ready = [&](OfflineEngine &e, const char *m) {
      start(e);
      if (m) mode(e, m);
      e.call(file("a", "a/rain", bed));
    };

    // Off, and no word of it: the same samples
    OfflineEngine plain, off, never;
    ready(plain, nullptr), ready(off, "off"), ready(never, nullptr);
    CHECK(contains(play(plain, "a/rain", R"(,"loop":true,"room":0.3)"), "\"ok\":true"));
    CHECK(contains(play(off, "a/rain", R"(,"loop":true,"room":0.3,"pos":{"az":90})"), "\"ok\":true"));
    CHECK(contains(play(never, "a/rain", R"(,"loop":true,"room":0.3,"pos":"around")"), "\"ok\":true"));
    const auto p = plain.render(48000 * 4), o = off.render(48000 * 4), n = never.render(48000 * 4);
    CHECK(rms(p[0], 48000, 96000) > 0.01);
    CHECK(maxAbsDiff(p[0], o[0]) + maxAbsDiff(p[1], o[1]) == 0);
    CHECK(maxAbsDiff(p[0], n[0]) + maxAbsDiff(p[1], n[1]) == 0);

    for (const char *m : {"headphones", "speakers"}) {
      const std::string which(m);
      OfflineEngine e;
      ready(e, m);
      const long before = g_rtAllocs;
      play(e, "a/rain", R"(,"loop":true,"pos":{"az":-90,"dist":2.5})");
      auto x = e.render(48000 * 3);
      INFO(which, " left ", tilt(x, 48000, 96000));
      CHECK(tilt(x, 48000, 48000 * 3) < -1.5);
      // it glides: 60 degrees at 10 a second at most
      const auto r = e.call(R"({"v":1,"op":"sound","action":"set","id":5,"ref":"a/rain","pos":{"az":-30,"dist":2.5},"secs":1})");
      CHECK(contains(r, "\"playing\":true"));
      x = e.render(48000 * 12);
      const double steady = maxStep(x[0], 48000 * 10, 48000 * 12), moving = maxStep(x[0], 0, 48000 * 9);
      CHECK(tilt(x, 48000 * 10, 48000 * 12) > tilt(x, 0, 48000));
      CHECK(moving < steady * 1.8);
      CHECK(g_rtAllocs == before);

      // all around: as loud as it was, the two ears no longer alike, no step when it comes, goes or changes
      OfflineEngine a;
      ready(a, m);
      play(a, "a/rain", R"(,"loop":true,"pos":"around")");
      const auto y = a.render(48000 * 6);
      const double loud = 20 * std::log10(std::hypot(rms(y[0], 96000, 288000), rms(y[1], 96000, 288000)) /
                                          std::hypot(rms(p[0], 96000, 192000), rms(p[1], 96000, 192000)));
      INFO(which, " around: ", loud, " dB, alike ", alike(y, 96000, 288000), " tilt ", tilt(y, 96000, 288000));
      CHECK(std::fabs(loud) < 2);
      CHECK(std::fabs(alike(y, 96000, 288000)) < 0.75);
      CHECK(std::fabs(tilt(y, 96000, 288000)) < 1);
      double worst = 0, calm = 0;  // while something changes; the steadiest of each mode's own, before and after
      const auto step = [&](const std::string &msg) {
        a.call(msg);
        const auto z = a.render(48000 * 3);
        worst = std::max({worst, maxStep(z[0], 0, 24000), maxStep(z[1], 0, 24000)});
        calm = std::max({calm, maxStep(z[0], 48000, 48000 * 3), maxStep(z[1], 48000, 48000 * 3)});
      };
      for (const char *k : {"off", "headphones", "speakers", "headphones"})
        step(std::string(R"({"v":1,"op":"config","surround":")") + k + "\"}");
      step(R"({"v":1,"op":"sound","action":"set","ref":"a/rain","pos":{"az":100}})");
      step(R"({"v":1,"op":"sound","action":"set","ref":"a/rain","pos":"around"})");
      step(R"({"v":1,"op":"sound","action":"stop","ref":"a/rain","fade":0.3})");
      INFO(which, " calm ", calm, " worst ", worst);
      CHECK(worst < calm * 1.3);
      a.render(48000 * 4);
      CHECK(contains(a.call(R"({"v":1,"op":"get","what":"stats","id":6})"), "\"sounds\":0"));
    }
  }

  TEST_CASE("surround: around is for a loop, four at once; a restart at another rate keeps it") {
    Tmp t;
    OfflineEngine e;
    start(e);
    e.call(R"({"v":1,"op":"config","surround":"headphones"})");
    for (int i = 0; i < 5; ++i) {
      const std::string ref = "a/bed" + std::to_string(i);
      e.call(file(i < 3 ? "a" : "b", ref.c_str(), t.wav(("b" + std::to_string(i) + ".wav").c_str(), {noise(9, 48000, 30 + i)}, 48000)));
      const bool ok = contains(play(e, ref.c_str(), R"(,"loop":true,"gain":0.3,"pos":"around")"), "\"ok\":true");
      CHECK(ok == (i < 4));
    }
    const long before = g_rtAllocs;
    auto x = e.render(48000 * 3);
    CHECK(rms(x[0], 48000, 48000 * 3) > 0.001);
    rig_device_info di{};
    di.struct_size = sizeof di;
    di.sample_rate = 44100;
    di.channels = 2;
    rig_host_audio_started(e.e, &di);
    x = e.render(44100 * 4);
    CHECK(g_rtAllocs == before);
    CHECK(rms(x[0], 44100 * 2, 44100 * 4) > 0.001);
    INFO(joined(e));
    CHECK_FALSE(contains(joined(e), "\"state\":\"error\""));
  }
}
