// DRONEPAD (D62) test helpers, shared by the drone_pad suite (test_drone_pad.cpp) and DRONESPEED's drone_speed
// suite (test_drone_speed.cpp, D63): the generated test pack, the hold's seam figures, the seam methods and the
// deferred-bake host (review M1). Moved here unchanged from test_drone_pad.cpp, so both suites measure the same way.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <deque>
#include <filesystem>
#include <functional>
#include <fstream>
#include <initializer_list>
#include <memory>
#include <optional>
#include <sstream>
#include <string>
#include <vector>
#include <unistd.h>
#include "drone/drone_core.h"
#include "drone/drone_pad.h"
#include "drone/drone_service.h"
#include "drone/drone_unit.h"
#include "helpers.h"
#include "io/wav.h"
#include "num/prng.h"
#include "samples/cache_service.h"
#include "test_click_detector.h"
#include "test_drone_util.h"
#include "test_model_util.h"
#include "time/timer.h"

namespace dpt {

using namespace t16;
namespace dp = rig::drone;

inline constexpr double kSr = t13::kSR;
inline const std::string kApp = RIG_REPO_DIR "/app";  // gain-trims.json: the synth drone's trim, as the app plays it

/** A converted pad note: the converter repeats the source loop, so the sustained sound repeats exactly every loop
 *  (`loopSec`). Here a voice and two softer detuned ones per channel (other detunes left and right, harmonics at
 *  1/h^3 up to 4 kHz: a soft pad, its beating a few dB as a real one's) and an 8 % level movement, every frequency a
 *  whole number of cycles per loop; a linear attack and a linear fade at the end. */
inline std::vector<std::vector<float>> padNote(int midi, double sec, double sr, double attackSec, double fadeSec,
                                               double loopSec = 3.7) {
  const double f0 = 440 * std::pow(2, (midi - 69) / 12.0);
  const int harmonics = std::clamp(static_cast<int>(4000 / f0), 1, 24);
  constexpr int kN = 4096;
  std::vector<float> tab(kN + 1);
  for (int i = 0; i <= kN; ++i) {
    double v = 0;
    for (int h = 1; h <= harmonics; ++h) v += std::sin(2 * kPi * h * i / kN) / (h * h * h);
    tab[static_cast<std::size_t>(i)] = static_cast<float>(v);
  }
  const auto whole = [loopSec](double f) { return std::max(1.0, std::round(f * loopSec)) / loopSec; };
  const auto n = static_cast<std::size_t>(sec * sr);
  std::vector<std::vector<float>> ch(2, std::vector<float>(n));
  constexpr double kVoice[3] = {1, 0.3, 0.3};
  const double det[2][3] = {{1, 1.0035, 0.9968}, {1, 0.9961, 1.0041}};
  double ph[2][3] = {{0, 0.31, 0.67}, {0.13, 0.52, 0.88}};
  double fr[2][3];
  for (int c = 0; c < 2; ++c)
    for (int k = 0; k < 3; ++k) fr[c][k] = whole(f0 * det[c][k]);
  const double lfoHz = whole(0.21);
  for (std::size_t i = 0; i < n; ++i) {
    const double t = static_cast<double>(i) / sr;
    double env = t < attackSec ? t / attackSec : 1;
    if (t > sec - fadeSec) env *= std::max(0.0, (sec - t) / fadeSec);
    const double lfo = 1 + 0.08 * std::sin(2 * kPi * lfoHz * t);
    for (int c = 0; c < 2; ++c) {
      double v = 0;
      for (int k = 0; k < 3; ++k) {
        const double p = ph[c][k] * kN;
        const auto j = static_cast<std::size_t>(p);
        v += kVoice[k] * (tab[j] + (tab[j + 1] - tab[j]) * (p - static_cast<double>(j)));
        ph[c][k] += fr[c][k] / sr;
        if (ph[c][k] >= 1) ph[c][k] -= 1;
      }
      ch[static_cast<std::size_t>(c)][i] = static_cast<float>(0.3 * env * lfo * v);
    }
  }
  return ch;
}

/** The generated pack (once per process): "test-pad" (26 s notes C2..C5 every 6 semitones), "short-pad" (2 s),
 *  "missing-pad" (its file is not there). */
struct Pack {
  std::filesystem::path dir;
  Pack() {
    dir = std::filesystem::temp_directory_path() / ("rig-dronepad-" + std::to_string(::getpid()));
    std::filesystem::remove_all(dir);
    std::filesystem::create_directories(dir / "test-pad" / "v");
    std::filesystem::create_directories(dir / "short-pad" / "v");
    const char *names[] = {"C2", "Gb2", "C3", "Gb3", "C4", "Gb4", "C5"};
    for (int i = 0; i < 7; ++i) {
      const int midi = 36 + 6 * i;
      rig::io::writeWavPcm16((dir / "test-pad" / "v" / (std::string(names[i]) + ".wav")).generic_string(),
                             padNote(midi, 26, kSr, 1.5, 1.5, 2.9 + 0.4 * i), kSr);  // loops 2.9 .. 5.3 s
    }
    rig::io::writeWavPcm16((dir / "short-pad" / "v" / "C3.wav").generic_string(), padNote(48, 2, kSr, 0.3, 0.5), kSr);
    std::ofstream(dir / "manifest.json") << R"({"instruments":[
      {"id":"test-pad","name":"Test Pad","category":"pad","group":"Test / Pads","ext":"wav","maxSec":30,"gainTrim":4,
       "layers":[{"vel":[0,127],"dir":"test-pad/v","notes":["C2","Gb2","C3","Gb3","C4","Gb4","C5"]}]},
      {"id":"short-pad","name":"Short Pad","category":"pad","ext":"wav",
       "layers":[{"dir":"short-pad/v","notes":["C3"]}]},
      {"id":"missing-pad","name":"Missing Pad","category":"pad","ext":"wav","layers":[{"dir":"nowhere","notes":["C3"]}]}
    ]})";
  }
  ~Pack() {
    std::error_code ec;
    std::filesystem::remove_all(dir, ec);
  }
  std::string manifest() const { return (dir / "manifest.json").generic_string(); }
  std::string note(const char *name) const { return (dir / "test-pad" / "v" / (std::string(name) + ".wav")).generic_string(); }
};

inline Pack &pack() {
  static Pack p;
  return p;
}

inline const char *kTestPad = R"({"type":"sampler","id":"user:test-pad"})";

inline std::string padCfg(const char *inst, const std::string &rest) {
  return std::string(R"({"mode":"synth","instrument":)") + inst + (rest.empty() ? "" : ",") + rest + "}";
}

/** 50 ms RMS levels (dB) of d over [a, b). */
inline std::vector<double> windowsDb(const std::vector<float> &d, double sr, double a, double b) {
  std::vector<double> out;
  for (double t = a; t + 0.05 <= b; t += 0.05) out.push_back(t13::db(rmsSr(d, sr, t, t + 0.05)));
  return out;
}

/** First sample above 1e-6 after `from` (the loop's fade-in start). */
inline double onset(const std::vector<float> &d, double sr, double from) {
  for (auto i = static_cast<std::size_t>(from * sr); i < d.size(); ++i)
    if (std::fabs(d[i]) > 1e-6) return static_cast<double>(i) / sr;
  return -1;
}

/** Pool players audible above `thr`, by name. */
inline std::vector<std::string> audible(dp::DroneServiceImpl &s, double thr = 0.01) {
  std::vector<std::string> out;
  auto *u = const_cast<dp::DroneUnit *>(s.unitForTests());
  for (const auto &el : s.core()->pool())
    if (u->padPlaying(el.idx) && u->param(dp::kParamPadGain0 + el.idx)->intrinsic() > thr) out.push_back(el.name);
  return out;
}

/** The level envelope of a held pad drone (50 ms windows over [a, b)) at the notes' seams (a wrap of a note's loop,
 *  t0 + k L, and its seam blend over the following seamSec) against the rest: the largest step between neighbouring
 *  windows (0.1 s around the seams count as seam), the mean power, the lowest window at the seams against the 1st
 *  percentile of the others. */
struct HoldFigures {
  double seamStep = 0, bodyStep = 0, seamVsBody = 0, seamMin = 1e9, bodyLow = 0;
  unsigned wraps = 0;
  std::string str() const {
    char b[256];
    std::snprintf(b, sizeof b,
                  "%u wraps: 50 ms steps max %.2f dB at the seams, %.2f elsewhere; seam blends vs body %+.2f dB; "
                  "lowest window at a seam %.2f dB, 1st percentile elsewhere %.2f dB",
                  wraps, seamStep, bodyStep, seamVsBody, seamMin, bodyLow);
    return b;
  }
};

inline HoldFigures holdFigures(const std::vector<float> &d, const std::vector<dp::PadNoteLoop> &loops, double t0,
                               double a, double b) {
  HoldFigures h;
  const auto atSeam = [&](double t, double pad) {
    for (const dp::PadNoteLoop &l : loops) {
      const double ph = std::fmod(t - t0, l.loopSec);
      if (ph < l.seamSec + pad || ph > l.loopSec - pad - 0.05) return true;
    }
    return false;
  };
  for (const dp::PadNoteLoop &l : loops) h.wraps += static_cast<unsigned>((b - t0) / l.loopSec);
  const std::vector<double> w = windowsDb(d, kSr, a, b);
  double seamMean = 0, bodyMean = 0;
  unsigned ns = 0, nb = 0;
  std::vector<double> body;
  for (std::size_t i = 0; i < w.size(); ++i) {
    const double t = a + 0.05 * static_cast<double>(i);
    const double p = std::pow(10, w[i] / 10);
    if (atSeam(t, 0)) {
      seamMean += p, ++ns;
      h.seamMin = std::min(h.seamMin, w[i]);
    } else {
      bodyMean += p, ++nb;
      body.push_back(w[i]);
    }
    if (i == 0) continue;
    double &m = atSeam(t, 0.1) ? h.seamStep : h.bodyStep;
    m = std::max(m, std::fabs(w[i] - w[i - 1]));
  }
  if (ns && nb) h.seamVsBody = 10 * std::log10((seamMean / ns) / (bodyMean / nb));
  if (!body.empty()) {
    std::sort(body.begin(), body.end());
    h.bodyLow = body[body.size() / 100];
  }
  return h;
}

/** Clicks within 20 ms of a glide's start or end (`at`): the real drone-osc trips suites.mjs' click detector on its
 *  own now and then (test_drone.cpp droneKeyChange), so where the synth drone sounds only the glide's ends count. */
inline std::string clicksAt(const std::vector<float> &d, double a, double b, std::initializer_list<double> at) {
  std::string out;
  for (const auto &c : rigtest::clicks(d, kSr, a, b))
    for (double x : at)
      if (std::fabs(c.t - x) <= 0.02) out += std::to_string(c.t) + " ";
  return out;
}

/** Click times (s) in [a, b), for the failure message. */
inline std::string clickList(const std::vector<float> &d, double a, double b) {
  std::string out;
  for (const auto &c : rigtest::clicks(d, kSr, a, b)) out += std::to_string(c.t) + " ";
  return out;
}

/** Stereo level (dB) over [a, b): both channels' power, as the bake's level match measures it. */
inline double stereoDb(const t13::Eng &e, double a, double b) {
  const double l = t13::rms(e.L, a, b), r = t13::rms(e.R, a, b);
  return t13::db(std::sqrt(0.5 * (l * l + r * r)));
}

inline std::string allMsgs(const t13::Eng &e) {
  std::string w;
  for (const auto &m : e.msgs) w += m;
  return w;
}

/** A seam's level error (dB, worst 50 ms window) when `head` replaces `tail` over n frames with gains gH / gT: the
 *  window's power against the mean of the two signals' own powers there (what an unbroken sound would have). */
template <class GH, class GT>
inline double seamErrDb(const float *tail, const float *head, std::size_t n, double sr, GH gH, GT gT) {
  const auto w = static_cast<std::size_t>(0.05 * sr);
  double worst = 0;
  for (std::size_t a = 0; a + w <= n; a += w) {
    double py = 0, ph = 0, pt = 0;
    for (std::size_t i = a; i < a + w; ++i) {
      const double x = static_cast<double>(i) / static_cast<double>(n);
      const double y = head[i] * gH(x) + tail[i] * gT(x);
      py += y * y;
      ph += static_cast<double>(head[i]) * head[i];
      pt += static_cast<double>(tail[i]) * tail[i];
    }
    const double e = 10 * std::log10(py / (0.5 * (ph + pt)));
    if (std::fabs(e) > std::fabs(worst)) worst = e;
  }
  return worst;
}

struct SeamFigures {
  double rho = 0, matched = 0, equalPower = 0, linear = 0;
};

/** The three seam methods on one channel: loop [0, loopLen), seam = head [0, xf) over tail [loopLen, ..). */
inline SeamFigures seamFigures(const float *c, std::size_t loopLen, std::size_t xf, double sr) {
  SeamFigures f;
  const float *head = c, *tail = c + loopLen;
  f.rho = dp::seamCorrelation(c, 0, loopLen, xf);
  const double rho = f.rho, hp = kPi / 2;
  const auto g = [rho](double x) { return 1 / std::sqrt(1 + rho * std::sin(2 * x * kPi / 2)); };
  f.matched = seamErrDb(
      tail, head, xf, sr, [&](double x) { return std::sin(x * hp) * g(x); },
      [&](double x) { return std::cos(x * hp) * g(x); });
  f.equalPower = seamErrDb(
      tail, head, xf, sr, [&](double x) { return std::sin(x * hp); }, [&](double x) { return std::cos(x * hp); });
  f.linear = seamErrDb(tail, head, xf, sr, [](double x) { return x; }, [](double x) { return 1 - x; });
  return f;
}

/** The lane doc's comparison on one bake's notes: per note, the chosen loop (padChooseLoop's length, as bakePadLoop
 *  bakes) against the best-correlating length alone and a fixed 20 s loop, each closed by the three seams; and the
 *  earlier design, the notes mixed first and the mix looped at 20 s. Worst of both channels, |dB|. */
struct SeamTable {
  double alignedMatched = 0, alignedEqual = 0, alignedLinear = 0, fixedMatched = 0, fixedEqual = 0, fixedLinear = 0;
  double corrOnlyMatched = 0, mixMatched = 0, minCorr = 1, minRhoAligned = 1, maxRhoFixed = -1;
  std::string error;
};

inline SeamTable seamTable(const dp::PadBakeRequest &req) {
  SeamTable t;
  dp::PadParts pp = dp::padParts(req, nullptr);
  if (!pp.error.empty()) {
    t.error = pp.error;
    return t;
  }
  const double sr = req.sampleRate;
  const auto worst = [](double &w, double v) { w = std::max(w, std::fabs(v)); };
  std::size_t mixLen = SIZE_MAX;
  for (const dp::PadPart &part : pp.parts) {
    const std::size_t avail = part.ch[0].size();
    mixLen = std::min(mixLen, avail);
    std::size_t lmax = 0, xf = 0;
    dp::padLoopFrames(avail, sr, req.loopSec, req.seamSec, lmax, xf);
    const auto minLoop = static_cast<std::size_t>(std::llround(dp::kPadMinLoopSec * sr));
    const std::size_t lmin = std::min(lmax, std::max(minLoop, lmax / 2));
    std::vector<float> mono(avail);
    for (std::size_t i = 0; i < avail; ++i) mono[i] = 0.5f * (part.ch[0][i] + part.ch[1][i]);
    double corr = 0;
    const std::size_t L1 = dp::padFindLoop(mono.data(), avail, xf, lmin, lmax, &corr);
    const dp::PadLoopChoice ch = dp::padChooseLoop(part, sr, req.loopSec, req.seamSec);
    const std::size_t L = ch.len;
    t.minCorr = std::min(t.minCorr, ch.corr);
    const std::size_t xa = std::min(xf, L / 2), xx = std::min(xf, lmax / 2);
    for (int c = 0; c < 2; ++c) {
      const SeamFigures a = seamFigures(part.ch[c].data(), L, xa, sr);
      const SeamFigures x = seamFigures(part.ch[c].data(), lmax, xx, sr);
      worst(t.corrOnlyMatched, seamFigures(part.ch[c].data(), L1, std::min(xf, L1 / 2), sr).matched);
      worst(t.alignedMatched, a.matched);
      worst(t.alignedEqual, a.equalPower);
      worst(t.alignedLinear, a.linear);
      worst(t.fixedMatched, x.matched);
      worst(t.fixedEqual, x.equalPower);
      worst(t.fixedLinear, x.linear);
      t.minRhoAligned = std::min(t.minRhoAligned, a.rho);
      t.maxRhoFixed = std::max(t.maxRhoFixed, x.rho);
    }
  }
  for (int c = 0; c < 2; ++c) {
    std::vector<float> mix(mixLen, 0.0f);
    for (const dp::PadPart &part : pp.parts)
      for (std::size_t i = 0; i < mixLen; ++i) mix[i] += part.ch[c][i];
    std::size_t loopLen = 0, xf = 0;
    dp::padLoopFrames(mixLen, sr, req.loopSec, req.seamSec, loopLen, xf);
    worst(t.mixMatched, seamFigures(mix.data(), loopLen, std::min(xf, loopLen / 2), sr).matched);
  }
  return t;
}

/** One part of a baked set, mono, played twice (the wrap at its length). */
inline std::vector<float> twice(const dp::AudioBuf &part) {
  const std::size_t n = part.data[0].size();
  std::vector<float> m(2 * n);
  for (std::size_t i = 0; i < n; ++i) m[i] = m[i + n] = 0.5f * (part.data[0][i] + part.data[1][i]);
  return m;
}

/** review M1: a DroneHost whose bakes wait on a queue (the drone worker, FIFO) until runBakes(): offline bakes run
 *  inline, so through the engine no bake is ever in flight when the next key comes. `keepGen` false: the bakes run as
 *  if past their last stale check (padStale), so only the control thread's own drops are tested. */
struct DeferredHost final : dp::DroneHost {
  double now() const override { return static_cast<double>(frame) / sr; }
  double sampleRate() const override { return sr; }
  std::uint32_t seed() const override { return 1; }
  bool offline() const override { return !live; }
  void send(rig::Command c, double when) override {
    const auto f = when > 0 ? static_cast<std::int64_t>(when * sr) : 0;
    c.frame = f > frame ? f : frame;
    pending.push_back(c);
  }
  void at(double t, std::function<void(double)> fn) override { timers.at(t, sr, std::move(fn)); }
  void warn(const std::string &m) override { warnings.push_back(m); }
  std::optional<dp::PadInst> padInstrument(const std::string &type, const std::string &id) override {
    if (type != "sampler" || id != inst.id) return std::nullopt;
    return inst;
  }
  void bakePad(const dp::PadBakeRequest &req, std::function<void(dp::PadBakeResult)> done) override {
    rates.push_back(req.sampleRate);
    speeds.push_back(req.speed);  // DRONESPEED
    queue.push_back({req, std::move(done)});
  }
  void runBakes() {
    while (!queue.empty()) {
      auto j = std::move(queue.front());
      queue.pop_front();
      if (!keepGen) j.first.gen = nullptr;
      dp::PadBakeResult r = dp::bakePadLoop(j.first, nullptr);
      if (r.error == "superseded") ++superseded;
      j.second(std::move(r));
    }
  }
  void apply(dp::DroneUnit &u) {
    std::vector<rig::Command> keep;
    for (const rig::Command &c : pending) {
      if (c.frame < frame + 128)
        u.apply(c);
      else
        keep.push_back(c);
    }
    pending.swap(keep);
  }
  double sr = 48000;
  bool keepGen = true;
  bool live = false;  // skeptic S7: a realtime host (freeze runs, its poll every 0.25 s); the bakes still wait
  std::int64_t frame = 0;
  rig::TimerQueue timers;
  std::vector<rig::Command> pending;
  std::deque<std::pair<dp::PadBakeRequest, std::function<void(dp::PadBakeResult)>>> queue;
  dp::PadInst inst;
  std::vector<double> rates;
  std::vector<double> speeds;  // DRONESPEED: each bake's padSpeed, in request order
  std::vector<std::string> warnings;
  int superseded = 0;
};

class FreeSink final : public rig::EventSink {
 public:
  bool push(const rig::AudioEvent &e) override {
    if (e.kind == rig::EventKind::Garbage && static_cast<rig::GarbageKind>(e.aux) == rig::GarbageKind::Owned)
      delete static_cast<rig::Owned *>(e.ptr);
    return true;
  }
};

/** A DroneCore + DroneUnit on a DeferredHost playing the generated test pad (the unit on the heap: ~0.7 MB). */
struct Deferred {
  DeferredHost h;
  std::unique_ptr<dp::DroneCore> d;
  std::unique_ptr<dp::DroneUnit> u;
  FreeSink sink;
  rig::Bus out, send;
  /** `live`: a realtime host (skeptic S7), and the drone starts as the synth drone (no instrument yet). */
  explicit Deferred(bool keepGen = true, bool live = false) {
    Pack &pk = pack();
    h.keepGen = keepGen;
    h.live = live;
    h.inst.type = "sampler";
    h.inst.id = "p";
    h.inst.name = "P";
    dp::PadInst::Layer L;
    const char *names[] = {"C2", "Gb2", "C3", "Gb3", "C4", "Gb4", "C5"};
    for (int i = 0; i < 7; ++i) L.samples.push_back({36 + 6 * i, pk.note(names[i])});
    h.inst.layers = {L};
    d = std::make_unique<dp::DroneCore>(h, rig::rngFor(1, "drone"));
    u = std::make_unique<dp::DroneUnit>(h.sr, d->unitInit(0));
    dp::DroneCore::Config c;
    c.mode = "synth";
    c.fade = 1;
    c.gain = 1;
    if (!live) c.instrument = dp::PadRef{"sampler", "p"};
    d->configure(c, 0);
  }
  void run(double until) {
    while (h.now() < until) {
      const std::int64_t q = h.frame / 128;
      h.timers.runDue(q);
      h.apply(*u);
      rig::RenderContext ctx{h.frame, h.sr, static_cast<std::uint64_t>(q), rig::UnitSlot::Drone, &sink};
      rig::UnitIO io;
      io.out = &out;
      send.clear(2);
      io.sends[rig::kSendReverb] = &send;
      u->process(ctx, io);
      h.frame += 128;
    }
  }
  /** The busy pool elements' names ("P D", ...), a pending one marked. */
  std::vector<std::string> busy() const {
    std::vector<std::string> v;
    for (const auto &e : d->pool())
      if (e.busy) v.push_back(e.name + (e.started ? "" : " (pending)"));
    return v;
  }
  int playing() const {
    int n = 0;
    for (unsigned k = 0; k < dp::kMaxPads; ++k) n += u->padPlaying(k) ? 1 : 0;
    return n;
  }
};

inline std::string joined(const std::vector<std::string> &v) {
  std::string s;
  for (const auto &x : v) s += "[" + x + "]";
  return s;
}

}  // namespace dpt
