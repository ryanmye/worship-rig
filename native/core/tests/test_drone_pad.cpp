// DRONEPAD (DECISIONS D62): the drone plays a pad instrument (drone/drone_pad.h). A generated My Samples pack stands
// in for a converted Sunday Keys pad (loop-extended notes every 6 semitones: an attack, a moving body, a 1.5 s fade
// at the end, as the converter writes them; WAV here, M4A needs the host decoder). Covered: the sampler's sample
// choice, the body detection, a 120 s hold with no seam / gap / fade, key changes and sound changes that glide, the
// level match with the synth drone, the freeze state machine, fallbacks, and the seam measurements of the lane doc
// (the same body closed by the correlation-matched seam, an equal-power crossfade and a linear one).
// RIG_DRONEPAD_REAL=<dir with manifest.json and WAV notes> also measures real converted pads (Mac, lane doc).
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

using namespace t16;
namespace dp = rig::drone;

namespace {

constexpr double kSr = t13::kSR;
const std::string kApp = RIG_REPO_DIR "/app";  // gain-trims.json: the synth drone's trim, as the app plays it

/** A converted pad note: the converter repeats the source loop, so the sustained sound repeats exactly every loop
 *  (`loopSec`). Here a voice and two softer detuned ones per channel (other detunes left and right, harmonics at
 *  1/h^3 up to 4 kHz: a soft pad, its beating a few dB as a real one's) and an 8 % level movement, every frequency a
 *  whole number of cycles per loop; a linear attack and a linear fade at the end. */
std::vector<std::vector<float>> padNote(int midi, double sec, double sr, double attackSec, double fadeSec,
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
      rig::io::writeWavPcm16((dir / "test-pad" / "v" / (std::string(names[i]) + ".wav")).string(),
                             padNote(midi, 26, kSr, 1.5, 1.5, 2.9 + 0.4 * i), kSr);  // loops 2.9 .. 5.3 s
    }
    rig::io::writeWavPcm16((dir / "short-pad" / "v" / "C3.wav").string(), padNote(48, 2, kSr, 0.3, 0.5), kSr);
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
  std::string manifest() const { return (dir / "manifest.json").string(); }
  std::string note(const char *name) const { return (dir / "test-pad" / "v" / (std::string(name) + ".wav")).string(); }
};

Pack &pack() {
  static Pack p;
  return p;
}

const char *kTestPad = R"({"type":"sampler","id":"user:test-pad"})";

std::string padCfg(const char *inst, const std::string &rest) {
  return std::string(R"({"mode":"synth","instrument":)") + inst + (rest.empty() ? "" : ",") + rest + "}";
}

/** 50 ms RMS levels (dB) of d over [a, b). */
std::vector<double> windowsDb(const std::vector<float> &d, double sr, double a, double b) {
  std::vector<double> out;
  for (double t = a; t + 0.05 <= b; t += 0.05) out.push_back(t13::db(rmsSr(d, sr, t, t + 0.05)));
  return out;
}

/** First sample above 1e-6 after `from` (the loop's fade-in start). */
double onset(const std::vector<float> &d, double sr, double from) {
  for (auto i = static_cast<std::size_t>(from * sr); i < d.size(); ++i)
    if (std::fabs(d[i]) > 1e-6) return static_cast<double>(i) / sr;
  return -1;
}

/** Pool players audible above `thr`, by name. */
std::vector<std::string> audible(dp::DroneServiceImpl &s, double thr = 0.01) {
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

HoldFigures holdFigures(const std::vector<float> &d, const std::vector<dp::PadNoteLoop> &loops, double t0, double a,
                        double b) {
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
std::string clicksAt(const std::vector<float> &d, double a, double b, std::initializer_list<double> at) {
  std::string out;
  for (const auto &c : rigtest::clicks(d, kSr, a, b))
    for (double x : at)
      if (std::fabs(c.t - x) <= 0.02) out += std::to_string(c.t) + " ";
  return out;
}

/** Click times (s) in [a, b), for the failure message. */
std::string clickList(const std::vector<float> &d, double a, double b) {
  std::string out;
  for (const auto &c : rigtest::clicks(d, kSr, a, b)) out += std::to_string(c.t) + " ";
  return out;
}

/** Stereo level (dB) over [a, b): both channels' power, as the bake's level match measures it. */
double stereoDb(const t13::Eng &e, double a, double b) {
  const double l = t13::rms(e.L, a, b), r = t13::rms(e.R, a, b);
  return t13::db(std::sqrt(0.5 * (l * l + r * r)));
}

std::string allMsgs(const t13::Eng &e) {
  std::string w;
  for (const auto &m : e.msgs) w += m;
  return w;
}

/** A seam's level error (dB, worst 50 ms window) when `head` replaces `tail` over n frames with gains gH / gT: the
 *  window's power against the mean of the two signals' own powers there (what an unbroken sound would have). */
template <class GH, class GT>
double seamErrDb(const float *tail, const float *head, std::size_t n, double sr, GH gH, GT gT) {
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
SeamFigures seamFigures(const float *c, std::size_t loopLen, std::size_t xf, double sr) {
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

SeamTable seamTable(const dp::PadBakeRequest &req) {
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
std::vector<float> twice(const dp::AudioBuf &part) {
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

std::string joined(const std::vector<std::string> &v) {
  std::string s;
  for (const auto &x : v) s += "[" + x + "]";
  return s;
}

}  // namespace

TEST_SUITE("drone_pad") {
  TEST_CASE("padNotes: the sampler's choice (velocity layer, nearest sample, ties to the lower one)") {
    dp::PadInst in;
    in.layers = {{0, 63, {{48, "a48"}, {54, "a54"}}}, {64, 127, {{36, "b36"}, {42, "b42"}, {48, "b48"}}}};
    const auto n = dp::padNotes(in, {43, 45, 50});  // vel .8 -> 102: the upper layer
    REQUIRE(n.size() == 3);
    CHECK((n[0].sampleMidi == 42 && n[0].path == "b42"));
    CHECK((n[1].sampleMidi == 42 && n[1].path == "b42"));  // 3 below 48 and 3 above 42: the lower sample
    CHECK((n[2].sampleMidi == 48 && n[2].path == "b48"));
    const auto soft = dp::padNotes(in, {43}, 0.3);  // 38 -> the lower layer
    REQUIRE(soft.size() == 1);
    CHECK(soft[0].path == "a48");
    dp::PadInst none;
    CHECK(dp::padNotes(none, {43}).empty());
    CHECK(dp::padBakeKey(in, {48, 55, 60}, 48000) == "pad|||48,55,60|48000");  // review M7: the rate is in the key
  }

  TEST_CASE("padBody: from the settled attack to the start of the end fade") {
    const auto ch = padNote(48, 26, kSr, 1.5, 1.5);
    const float *p[2] = {ch[0].data(), ch[1].data()};
    const dp::PadBody b = dp::padBody(p, 2, ch[0].size(), kSr);
    const double s = static_cast<double>(b.start) / kSr, e = static_cast<double>(b.end) / kSr;
    MESSAGE("body " << s << " .. " << e << " s of 26 s (attack 1.5 s, fade from 24.5 s)");
    CHECK(s >= 1.5 - 1e-9);  // the attack ramps to 1 at 1.5 s
    CHECK(s < 2.4);
    CHECK(e > 23.8);
    CHECK(e <= 24.8 + 1e-9);  // the fade's first 0.25 s lose < 1.5 dB, and the last body block ends after them
    std::vector<float> silent(44100, 0.0f);
    const float *z[1] = {silent.data()};
    const dp::PadBody none = dp::padBody(z, 1, silent.size(), kSr);
    CHECK(none.end <= none.start);
  }

  TEST_CASE("padSeamErrorDb / padChooseLoop: a seam whose tone meets out of phase is measured, and avoided") {
    // a steady 220 Hz tone with a slow 3 % vibrato every 7.3 s: every lag that is a whole number of the tone's
    // periods correlates well over a 1.5 s template, but only near a whole number of vibrato cycles do they stay in
    // phase all through the seam
    const double sr = kSr;
    const std::size_t n = static_cast<std::size_t>(24 * sr);
    dp::PadPart part;
    part.ch[0].resize(n);
    double ph = 0;
    for (std::size_t i = 0; i < n; ++i) {
      const double t = static_cast<double>(i) / sr;
      ph += 220 * (1 + 0.03 * std::sin(2 * kPi * t / 7.3)) / sr;
      part.ch[0][i] = static_cast<float>(0.3 * std::sin(2 * kPi * ph));
    }
    part.ch[1] = part.ch[0];
    const float *chs[2] = {part.ch[0].data(), part.ch[1].data()};
    const auto xf = static_cast<std::size_t>(1.5 * sr);
    // half a tone period off a vibrato cycle: the seam cancels
    const double bad = dp::padSeamErrorDb(chs, 2, static_cast<std::size_t>(std::llround(7.3 * sr)) + 100, xf, sr);
    const dp::PadLoopChoice c = dp::padChooseLoop(part, sr, dp::kPadLoopSec, dp::kPadSeamSec);
    const double reps = static_cast<double>(c.len) / sr / 7.3;
    MESSAGE("vibrato tone: a seam 100 frames off " << bad << " dB; chosen " << static_cast<double>(c.len) / sr << " s ("
                                                   << reps << " vibrato cycles), corr " << c.corr << ", " << c.seamErrDb
                                                   << " dB");
    CHECK(bad < -6);
    CHECK(std::fabs(c.seamErrDb) < 0.5);
    CHECK(std::fabs(c.seamErrDb - dp::padSeamErrorDb(chs, 2, c.len, c.xf, sr)) < 1e-12);
  }

  TEST_CASE("bakePadLoop: one seamless loop per note at its own period, level-matched, deterministic") {
    Pack &pk = pack();
    dp::PadBakeRequest req;
    req.sampleRate = kSr;
    req.notes = {{48, 48, pk.note("C3"), {}}, {55, 54, pk.note("Gb3"), {}}, {60, 60, pk.note("C4"), {}}};
    const dp::PadBakeResult a = dp::bakePadLoop(req, nullptr);
    const dp::PadBakeResult b = dp::bakePadLoop(req, nullptr);
    REQUIRE(a.buffer);
    CHECK(a.error.empty());
    REQUIRE(a.buffer->parts.size() == 3);
    REQUIRE(a.loops.size() == 3);
    CHECK(a.seamOk);
    // the notes' source loops (Pack: 2.9 + 0.4 i s), the Gb3 sample played a semitone up
    const double period[3] = {3.7, 4.1 / std::pow(2, 1 / 12.0), 4.5};
    double ss = 0, peakSum = 0;
    for (std::size_t k = 0; k < 3; ++k) {
      const dp::PadNoteLoop &l = a.loops[k];
      const dp::AudioBuf &p = *a.buffer->parts[k];
      CHECK(l.note == req.notes[k].note);
      CHECK(l.loopSec >= 10 - 1e-9);  // at least half of kPadLoopSec
      CHECK(l.loopSec <= dp::kPadLoopSec + 1e-9);
      const double reps = l.loopSec / period[k];
      MESSAGE("note " << l.note << ": loop " << l.loopSec << " s = " << reps << " source loops; corr " << l.corr
                      << "; rho " << l.rho[0] << " / " << l.rho[1] << "; body " << l.bodyStartSec << " s + "
                      << l.bodySec << " s; seam step " << l.seamDelta << " <= " << l.bodyDelta);
      // a whole number of the note's source loops, give or take a pitch period or two (the seam level chooses)
      CHECK(std::fabs(reps - std::round(reps)) * period[k] < 0.011);
      CHECK(l.corr > 0.999);
      CHECK(std::fabs(l.seamErrDb) < 0.5);
      CHECK(l.rho[0] > 0.99);
      CHECK(l.seamSec == doctest::Approx(dp::kPadSeamSec));
      CHECK(l.seamOk);
      CHECK(p.data[0].size() == static_cast<std::size_t>(std::llround(l.loopSec * kSr)));
      CHECK(rigtest::maxAbsDiff(p.data[0], b.buffer->parts[k]->data[0]) == 0.0);
      CHECK(rigtest::maxAbsDiff(p.data[1], b.buffer->parts[k]->data[1]) == 0.0);
      double peak = 0, pss = 0;
      for (int c = 0; c < 2; ++c)
        for (float v : p.data[c]) {
          pss += static_cast<double>(v) * v;
          peak = std::max(peak, static_cast<double>(std::fabs(v)));
        }
      ss += pss / static_cast<double>(2 * p.data[0].size());
      peakSum += peak;
      // the wrap: the loop played twice, no click within 20 ms of it
      const std::vector<float> m = twice(p);
      for (const auto &c : rigtest::clicks(m, kSr, 0.01, static_cast<double>(m.size()) / kSr))
        CHECK(std::fabs(c.t - l.loopSec) > 0.02);
    }
    // the loop lengths differ (no common period the ear could pick up)
    CHECK(a.loops[0].loopSec != doctest::Approx(a.loops[1].loopSec));
    CHECK(a.loops[1].loopSec != doctest::Approx(a.loops[2].loopSec));
    CHECK(std::sqrt(ss) == doctest::Approx(dp::kPadTargetRms).epsilon(1e-4));
    CHECK(peakSum <= dp::kPadPeakMax + 1e-6);
    CHECK(a.buffer->sb.bytes > 0);
    MESSAGE("bake " << a.renderMs << " ms (3 WAV notes, 26 s each, at 44.1 kHz); gain " << a.gain);
    // HALFMEM: past the threshold the parts are kept int16
    dp::PadBakeRequest half = req;
    half.int16MinBytes = 1;
    const dp::PadBakeResult h = dp::bakePadLoop(half, nullptr);
    REQUIRE(h.buffer);
    CHECK(h.buffer->sb.bytes < a.buffer->sb.bytes);
    // a file that is not there, and too short a body
    dp::PadBakeRequest bad = req;
    bad.notes[1].path = (pk.dir / "nope.wav").string();
    const dp::PadBakeResult m1 = dp::bakePadLoop(bad, nullptr);
    CHECK_FALSE(m1.buffer);
    CHECK(rigtest::contains(m1.error, "could not decode nope.wav"));
    dp::PadBakeRequest shortReq;
    shortReq.sampleRate = kSr;
    shortReq.notes = {{48, 48, (pk.dir / "short-pad" / "v" / "C3.wav").string(), {}}};
    const dp::PadBakeResult m2 = dp::bakePadLoop(shortReq, nullptr);
    CHECK_FALSE(m2.buffer);
    CHECK(rigtest::contains(m2.error, "too short"));
  }

  TEST_CASE("a pad instrument drone holds 120 s: no seam, no gap, no fade; the voicing at pitch; no audio allocs") {
    Pack &pk = pack();
    t13::Eng e(true, kSr, kApp, pk.manifest());
    droneConfig(e, padCfg(kTestPad, R"("gain":1,"fade":2)"), 0);
    droneKey(e, 0, false, 0);
    const std::string warns = allMsgs(e);
    auto *s = service(e);
    REQUIRE(s->core()->effectiveMode() == "pad");
    REQUIRE(s->core()->lastPadBake());
    const dp::PadBakeResult &bk = *s->core()->lastPadBake();
    CHECK(bk.seamOk);
    REQUIRE(bk.loops.size() == 3);
    const long alloc0 = rigtest::g_rtAllocs;
    e.until(120);
    CHECK(rigtest::g_rtAllocs == alloc0);
    CHECK_FALSE(rigtest::contains(warns, "synth drone"));
    const std::vector<float> d = mono(e);
    const double t0 = onset(d, kSr, 0);
    REQUIRE(t0 >= 0);
    CHECK(t13::minWindowDb(d, 2.5, 120) > t13::db(t13::rms(d, 2.5, 120)) - 6);  // no gap (the content beats ~3 dB)
    CHECK_MESSAGE(rigtest::clicks(d, kSr, 0.1, 120).empty(), clickList(d, 0.1, 120));
    const HoldFigures h = holdFigures(d, bk.loops, t0, 3, 120);
    const double early = t13::db(t13::rms(d, 10, 30)), late = t13::db(t13::rms(d, 100, 120));
    MESSAGE("120 s hold: " << h.str() << "; 10-30 s " << early << " dB, 100-120 s " << late << " dB");
    CHECK(h.wraps >= 15);
    CHECK(h.seamStep <= h.bodyStep + 0.25);  // a seam's click or gap steps by many dB
    CHECK(std::fabs(h.seamVsBody) < 0.5);
    CHECK(h.seamMin > h.bodyLow - 1);
    CHECK(std::fabs(late - early) < 0.5);  // no fade
    // the synth drone's voicing for C (staticVoicing: C3 G3 C4) at pitch, from the C3 / Gb3 / C4 samples
    const double c3 = bandMag(d, 60, 70, 130.81), g3 = bandMag(d, 60, 70, 196.0), c4 = bandMag(d, 60, 70, 261.63);
    const double off = bandMag(d, 60, 70, 138.59);  // C#3
    CHECK(c3 > 10 * off);
    CHECK(g3 > 10 * off);
    CHECK(c4 > 10 * off);
    CHECK(audible(*s).size() == 1);
    auto *u = const_cast<dp::DroneUnit *>(s->unitForTests());
    CHECK(u->param(rig::kDroneSendGate)->intrinsic() == doctest::Approx(0.4).epsilon(1e-6));  // the synth's send
  }

  TEST_CASE("key changes glide (drone.fade, no restart, no click); a fast C -> G -> D race ends on D alone") {
    Pack &pk = pack();
    t13::Eng e(true, kSr, kApp, pk.manifest());
    droneConfig(e, padCfg(kTestPad, R"("gain":1,"fade":3)"), 0);
    droneKey(e, 0, false, 0);
    auto *s = service(e);
    e.until(8);
    const std::string cName = audible(*s).at(0);
    droneKey(e, 7, false, 8);  // G: G2 D3 G3
    e.until(8.05);
    // the C loop keeps playing (no restart) while the G loop comes in
    CHECK(audible(*s, 1e-4).size() == 2);
    e.until(16);
    REQUIRE(audible(*s).size() == 1);
    CHECK(rigtest::contains(audible(*s)[0], " G"));
    CHECK(s->core()->hardCuts() == 0);
    const std::vector<float> d = mono(e);
    CHECK_MESSAGE(rigtest::clicks(d, kSr, 4, 16).empty(), clickList(d, 4, 16));
    const double before = t13::db(t13::rms(d, 6, 8)), after = t13::db(t13::rms(d, 13, 16));
    const double dip = t13::minWindowDb(d, 8, 11.5);
    const double steady = std::min(t13::minWindowDb(d, 4, 8), t13::minWindowDb(d, 12, 16));
    MESSAGE("key change C -> G over 3 s: " << before << " dB before, " << after << " after; lowest 50 ms " << dip
                                           << " in the glide, " << steady << " held");
    // no gap: the glide is equal power, but G3 sounds in both voicings (the same sample at another phase), so the two
    // copies of it partly cancel mid-glide (about 2 dB here), as the synth drone's shared notes do
    CHECK(dip > steady - 3);
    CHECK(bandMag(d, 13, 16, 98.0) > 10 * bandMag(d, 13, 16, 130.81));  // G2 in, C3 gone
    // the race
    droneKey(e, 0, false, 16);
    e.until(16.005);
    droneKey(e, 7, false, 16.005);
    e.until(16.01);
    droneKey(e, 2, false, 16.01);
    e.until(22);
    REQUIRE(audible(*s).size() == 1);
    CHECK(rigtest::contains(audible(*s)[0], " D"));
    CHECK(s->core()->hardCuts() == 0);
    CHECK(s->core()->pool().size() <= dp::kMaxPads);
    (void)cName;
  }

  TEST_CASE("the key follows the song key as the synth drone's does (Easy Transpose = another key)") {
    Pack &pk = pack();
    struct K {
      int pc;
      bool minor;
    };
    for (K k : {K{0, false}, K{5, false}, K{10, false}, K{9, true}, K{6, false}}) {
      t13::Eng e(true, kSr, kApp, pk.manifest());
      droneConfig(e, padCfg(kTestPad, R"("gain":1,"fade":0.5)"), 0);
      droneKey(e, k.pc, k.minor, 0);
      e.until(3);
      const std::vector<float> d = mono(e);
      const std::vector<int> want = dp::staticVoicing(k.pc, 0.5);
      for (int n : want) {
        const double f = 440 * std::pow(2, (n - 69) / 12.0);
        const double on = bandMag(d, 1, 3, f), side = bandMag(d, 1, 3, f * std::pow(2, 1 / 12.0));
        CHECK_MESSAGE(on > 5 * side, "key " << k.pc << (k.minor ? "m" : "") << " note " << n);
      }
    }
  }

  TEST_CASE("synth <-> pad sound changes glide; the pad is level-matched to the synth drone") {
    Pack &pk = pack();
    t13::Eng e(true, kSr, kApp, pk.manifest());
    droneConfig(e, R"({"mode":"synth","gain":1,"fade":2})", 0);
    droneKey(e, 2, false, 0);
    auto *s = service(e);
    e.until(10);
    CHECK(s->core()->effectiveMode() == "synth");
    droneConfig(e, padCfg(kTestPad, ""), 10);  // a scene / Edit change of the sound
    CHECK(s->core()->effectiveMode() == "pad");
    e.until(20);
    droneConfig(e, R"({"instrument":null})", 20);  // back to the synth drone
    CHECK(s->core()->effectiveMode() == "synth");
    e.until(30);
    const std::vector<float> d = mono(e);
    const double synthDb = stereoDb(e, 6, 10), padDb = stereoDb(e, 14, 20), synth2 = stereoDb(e, 26, 30);
    const double steady =
        std::min({t13::minWindowDb(d, 6, 10), t13::minWindowDb(d, 14, 20), t13::minWindowDb(d, 26, 30)});
    MESSAGE("synth " << synthDb << " dB, pad " << padDb << " dB, synth again " << synth2 << " dB; lowest 50 ms in the "
                     << "switches " << t13::minWindowDb(d, 10, 13) << " / " << t13::minWindowDb(d, 20, 23) << ", held "
                     << steady);
    CHECK(std::fabs(padDb - synthDb) < 1.5);
    CHECK(t13::minWindowDb(d, 10, 13) > steady - 3);  // no gap (the drone-osc's own dips are as deep)
    CHECK(t13::minWindowDb(d, 20, 23) > steady - 3);
    CHECK(clicksAt(d, 9, 23, {10, 12, 20, 22}).empty());
    CHECK_MESSAGE(rigtest::clicks(d, kSr, 12.5, 20).empty(), clickList(d, 12.5, 20));  // the pad alone
    CHECK(s->core()->hardCuts() == 0);
    auto *u = const_cast<dp::DroneUnit *>(s->unitForTests());
    CHECK(u->param(rig::kDroneSendGate)->intrinsic() == doctest::Approx(0.4).epsilon(1e-6));
    CHECK(audible(*s).empty());  // the pad loop is gone
  }

  TEST_CASE("the store shape: an absent instrument keeps it, null clears it; it survives off / on; files win") {
    Pack &pk = pack();
    t13::Eng e(true, kSr, kApp, pk.manifest());
    droneConfig(e, padCfg(kTestPad, R"("fade":0.5)"), 0);
    droneKey(e, 0, false, 0);
    auto *s = service(e);
    CHECK(rigtest::contains(s->stateJson(), R"("instrument":{"type":"sampler","id":"user:test-pad"})"));
    e.until(2);
    droneConfig(e, R"({"mode":"off"})", 2);  // the ON tile
    e.until(4);
    droneConfig(e, R"({"mode":"synth"})", 4);
    CHECK(s->core()->effectiveMode() == "pad");
    e.until(6);
    droneConfig(e, R"({"mode":"files"})", 6);  // My Pads (none attached: the synth stands in, as today)
    CHECK(s->core()->effectiveMode() == "synth");
    e.until(8);
    droneConfig(e, R"({"mode":"synth","instrument":null})", 8);
    CHECK(s->core()->effectiveMode() == "synth");
    CHECK_FALSE(s->core()->instrument());
    CHECK_FALSE(rigtest::contains(s->stateJson(), "instrument"));
    droneConfig(e, R"({"instrument":{"type":"sampler"}})", 8);  // not a ref: cleared
    CHECK_FALSE(s->core()->instrument());
  }

  TEST_CASE("brightness past .6 adds the 9th with a new bake (crossfaded), as the synth drone revoices") {
    Pack &pk = pack();
    t13::Eng e(true, kSr, kApp, pk.manifest());
    droneConfig(e, padCfg(kTestPad, R"("gain":1,"fade":1,"brightness":0.5)"), 0);
    droneKey(e, 0, false, 0);
    e.until(5);
    droneConfig(e, R"({"brightness":0.8})", 5);
    e.until(10);
    const std::vector<float> d = mono(e);
    const double d4 = 293.66;  // C: root 48 + 14 = D4
    CHECK(bandMag(d, 7, 10, d4) > 5 * bandMag(d, 2, 5, d4));
    CHECK_MESSAGE(rigtest::clicks(d, kSr, 1, 10).empty(), clickList(d, 1, 10));
  }

  TEST_CASE("fallbacks: an unknown, non-sampler, missing or too-short instrument plays the synth drone, warned once") {
    Pack &pk = pack();
    struct C {
      const char *ref, *warn;
    };
    // skeptic S2: the instrument's name and why, never its raw id
    for (C c : {C{R"({"type":"sampler","id":"user:nope"})", "is no longer among your instruments"},
                C{R"({"type":"synth","id":"drone-osc"})",  // ruling 1: the synth drone itself
                  "Drone Oscillator cannot be the drone's pad instrument"},
                C{R"({"type":"sampler","id":"user:missing-pad"})", "could not decode"},
                C{R"({"type":"sampler","id":"user:short-pad"})", "too short"}}) {
      t13::Eng e(true, kSr, kApp, pk.manifest());
      std::string w = droneConfig(e, padCfg(c.ref, R"("gain":1,"fade":0.5)"), 0);
      w += droneKey(e, 0, false, 0);
      auto *s = service(e);
      CHECK_MESSAGE(s->core()->effectiveMode() == "synth", c.ref);
      CHECK_MESSAGE(rigtest::contains(w, c.warn), c.ref << ": " << w);
      CHECK_MESSAGE(rigtest::contains(w, "using the synth drone"), c.ref);
      CHECK_MESSAGE((!rigtest::contains(w, "user:nope") && !rigtest::contains(w, "(drone-osc)")), w);
      e.until(3);
      const std::vector<float> d = mono(e);
      CHECK(t13::rms(d, 2, 3) > 1e-3);  // the synth sounds
      std::string again = droneKey(e, 0, false, 3);
      again += droneKey(e, 7, false, 3.5);
      CHECK_FALSE(rigtest::contains(again, c.warn));  // once per instrument, not per key
    }
  }

  TEST_CASE("freeze: a frozen synth drone switched to a pad fades out under it; never thaws into a synth layer") {
    Pack &pk = pack();
    t13::Eng e(true, kSr, kApp, pk.manifest());
    droneConfig(e, R"({"__freezeOptions":{"loopSec":4,"prerollSec":3.5,"realtime":true}})", 0);
    droneConfig(e, R"({"mode":"synth","gain":0.5,"fade":1})", 0);
    droneKey(e, 2, false, 0);
    auto *s = service(e);
    e.until(4);
    e.call(R"({"v":1,"op":"config","id":5,"lowResource":true})");
    double t = 4;
    while (t < 30 && !(s->core()->frozen() && s->core()->layerCount() == 0)) e.until(t += 0.1);
    REQUIRE(s->core()->frozen());
    e.until(t += 2);
    droneConfig(e, padCfg(kTestPad, ""), t);
    const double tsw = t;
    CHECK(s->core()->effectiveMode() == "pad");
    for (double t2 = t; t2 < t + 6; t2 += 0.25) {  // the freeze poll runs every 0.25 s: no thaw, no layer
      e.until(t2);
      CHECK(s->core()->layerCount() == 0);
      CHECK_FALSE(s->core()->frozen());
    }
    e.until(t += 6);
    auto *u = const_cast<dp::DroneUnit *>(s->unitForTests());
    for (unsigned k = 0; k < dp::kMaxLoops; ++k) CHECK_FALSE(u->loopPlaying(k));
    CHECK(s->core()->renders() == 1);
    CHECK(u->param(rig::kDroneSendGate)->intrinsic() == doctest::Approx(0.4).epsilon(1e-6));
    const std::vector<float> d = mono(e);
    CHECK(clicksAt(d, tsw - 1, tsw + 2, {tsw, tsw + 1}).empty());
    CHECK_MESSAGE(rigtest::clicks(d, kSr, tsw + 1.5, t).empty(), clickList(d, tsw + 1.5, t));  // the pad alone
    const double steady = std::min(t13::minWindowDb(d, tsw - 2, tsw), t13::minWindowDb(d, tsw + 4, t));
    MESSAGE("frozen synth -> pad: lowest 50 ms " << t13::minWindowDb(d, tsw, tsw + 4) << " dB in the glide, " << steady
                                                 << " held");
    CHECK(t13::minWindowDb(d, tsw, tsw + 4) > steady - 1.5);
    // back to the synth drone: live, then frozen again (the kept loop, no new render)
    droneConfig(e, R"({"instrument":null})", t);
    CHECK(s->core()->effectiveMode() == "synth");
    double t3 = t;
    while (t3 < t + 20 && !s->core()->frozen()) e.until(t3 += 0.1);
    CHECK(s->core()->frozen());
  }

  TEST_CASE("review M1: bakes in flight: a fast C -> G -> D ends on D alone; off / cleared start nothing; bounded") {
    // the worker's bakes past their last stale check (keepGen false): only padTo's drop of pending loops keeps C or G
    // from starting once their bakes land
    {
      Deferred x(false);
      x.d->setKey(0, false, NAN, 0);
      x.run(0.01);
      x.d->setKey(7, false, NAN, x.h.now());
      x.run(0.02);
      x.d->setKey(2, false, NAN, x.h.now());
      x.run(0.03);
      CHECK(x.h.queue.size() == 3);  // three bakes in flight
      x.h.runBakes();
      x.run(6);
      const auto b = x.busy();
      MESSAGE("C -> G -> D in flight: busy " << joined(b));
      REQUIRE(b.size() == 1);
      CHECK(rigtest::contains(b[0], " D"));
      CHECK(x.playing() == 1);
      CHECK(x.d->effectiveMode() == "pad");
    }
    {  // C playing; G then D requested; G's bake lands after D's request
      Deferred x(false);
      x.d->setKey(0, false, NAN, 0);
      x.h.runBakes();
      x.run(4);
      x.d->setKey(7, false, NAN, x.h.now());
      x.run(4.5);
      x.d->setKey(2, false, NAN, x.h.now());
      x.run(5);
      x.h.runBakes();
      x.run(10);
      const auto b = x.busy();
      MESSAGE("C playing, G and D in flight: busy " << joined(b));
      REQUIRE(b.size() == 1);
      CHECK(rigtest::contains(b[0], " D"));
      CHECK(x.d->hardCuts() == 0);
    }
    for (int cleared = 0; cleared < 2; ++cleared) {  // the bake lands after the drone went off / the pad was cleared
      Deferred x(false);
      x.d->setKey(0, false, NAN, 0);
      x.run(1);
      if (cleared) {
        dp::DroneCore::Config c;
        c.instrument = std::optional<dp::PadRef>();
        x.d->configure(c, x.h.now());
      } else {
        x.d->setMode("off", x.h.now());
      }
      x.h.runBakes();
      x.run(6);
      CHECK_MESSAGE(x.busy().empty(), (cleared ? "cleared: " : "off: ") << joined(x.busy()));
      CHECK(x.playing() == 0);
    }
    {  // 40 key changes, each bake landing: one pad at the end, the pool bounded
      Deferred x(false);
      double t = 0;
      for (int i = 0; i < 40; ++i) {
        x.d->setKey((i * 5) % 12, false, NAN, x.h.now());
        x.h.runBakes();
        x.run(t += 1.5);
      }
      x.run(t += 4);
      MESSAGE("40 key changes: busy " << joined(x.busy()) << "; pool " << x.d->pool().size());
      CHECK(x.busy().size() == 1);
      CHECK(x.playing() == 1);
      CHECK(x.d->pool().size() <= dp::kMaxPads);
    }
  }

  TEST_CASE("review M9: a superseded bake stops before its files; review M7: a bake at an older rate is not reused") {
    {
      Deferred x;  // the real worker's check (PadBakeRequest::gen)
      x.d->setKey(0, false, NAN, 0);
      x.d->setKey(7, false, NAN, 0.01);
      x.d->setKey(2, false, NAN, 0.02);
      x.run(0.03);
      CHECK(x.h.queue.size() == 3);
      x.h.runBakes();
      CHECK(x.h.superseded == 2);  // C and G stop at once; D bakes
      x.run(6);
      const auto b = x.busy();
      REQUIRE(b.size() == 1);
      CHECK(rigtest::contains(b[0], " D"));
      CHECK(x.h.warnings.empty());  // a superseded bake is not a failure
      CHECK(x.d->effectiveMode() == "pad");
    }
    {
      Deferred x;
      x.d->setKey(0, false, NAN, 0);
      x.run(0.01);
      x.h.sr = 44100;  // the device's rate changes while C bakes at 48 kHz
      x.d->rateChanged(44100);
      x.h.runBakes();
      x.run(4);
      CHECK(x.playing() == 1);  // it plays (BufferSource resamples it)
      x.d->setKey(7, false, NAN, x.h.now());
      x.h.runBakes();
      x.run(8);
      x.d->setKey(0, false, NAN, x.h.now());  // back to C: baked again at the new rate, not the 48 kHz loop
      x.run(8.01);
      REQUIRE(x.h.rates.size() == 3);
      CHECK(x.h.rates[0] == 48000);
      CHECK(x.h.rates[2] == 44100);
      x.h.runBakes();
      x.run(12);
      CHECK(x.busy().size() == 1);
    }
  }

  TEST_CASE("skeptic S7: drone off or the instrument cleared stops the bake in flight (releaseEl's generation)") {
    for (int k = 0; k < 2; ++k) {
      Deferred x;  // the real worker's check (PadBakeRequest::gen)
      x.d->setKey(0, false, NAN, 0);
      x.run(0.01);
      REQUIRE(x.h.queue.size() == 1);
      dp::DroneCore::Config c;
      if (k == 0)
        c.mode = "off";
      else
        c.instrument = std::optional<dp::PadRef>{};
      x.d->configure(c, x.h.now());
      x.run(0.02);
      x.h.runBakes();
      CHECK_MESSAGE(x.h.superseded >= 1, (k == 0 ? "off" : "cleared"));  // stopped before its files, not baked
      x.run(4);
      CHECK(x.playing() == 0);
      CHECK(x.h.warnings.empty());
    }
  }

  TEST_CASE("skeptic S7: a frozen synth drone switched to a pad, its bake in flight: the freeze poll never thaws it") {
    Deferred x(true, true);
    x.d->setFreezeOptions(4, 1, 3.5);
    x.d->setKey(2, false, NAN, 0);
    x.run(4);
    x.d->setFrozen(true, x.h.now());
    double t = x.h.now();
    while (t < 30 && !(x.d->frozen() && x.d->layerCount() == 0)) x.run(t += 0.1);
    REQUIRE(x.d->frozen());
    REQUIRE(x.d->layerCount() == 0);
    x.run(t += 1);
    dp::DroneCore::Config c;
    c.instrument = dp::PadRef{"sampler", "p"};
    x.d->configure(c, x.h.now());
    REQUIRE(x.h.queue.size() == 1);  // the bake waits on the worker
    CHECK(x.d->effectiveMode() == "pad");
    for (double t2 = t; t2 < t + 1.5; t2 += 0.05) {  // the freeze poll steps 6 times: no thaw into a synth layer
      x.run(t2);
      CHECK(x.d->layerCount() == 0);
    }
    x.h.runBakes();
    x.run(t += 5);
    CHECK(x.d->layerCount() == 0);
    CHECK(x.playing() == 1);  // the pad took over from the frozen loop
    CHECK(x.h.warnings.empty());
  }

  TEST_CASE("skeptic S8: a bake frees each source after its last note; a file two notes share is kept till then") {
    Pack &pk = pack();
    dp::PadBakeRequest req;
    req.sampleRate = kSr;
    const std::string c3 = pk.note("C3"), gb3 = pk.note("Gb3"), c4 = pk.note("C4"), gb4 = pk.note("Gb4");
    req.notes = {{48, 48, c3, {}}, {55, 54, gb3, {}}, {60, 60, c4, {}}, {67, 66, gb4, {}}};
    const dp::PadParts all = dp::padParts(req, nullptr);
    REQUIRE(all.error.empty());
    REQUIRE(all.parts.size() == 4);
    REQUIRE(all.maxSrcFrames > 0);
    CHECK(all.peakSrcSamples > 0);
    CHECK(all.peakSrcSamples <= 2 * all.maxSrcFrames);  // one (stereo) file at a time, not four
    // C3 for notes 1 and 3: held while C4 loads for note 2, then freed; the parts are as when each renders alone
    req.notes = {{48, 48, c3, {}}, {60, 60, c4, {}}, {50, 48, c3, {}}};
    const dp::PadParts shared = dp::padParts(req, nullptr);
    REQUIRE(shared.error.empty());
    REQUIRE(shared.parts.size() == 3);
    CHECK(shared.peakSrcSamples > all.peakSrcSamples * 3 / 2);  // two files at once (the pack's are of one length)
    dp::PadBakeRequest one = req;
    one.notes = {{50, 48, c3, {}}};
    const dp::PadParts alone = dp::padParts(one, nullptr);
    REQUIRE(alone.parts.size() == 1);
    for (int c = 0; c < 2; ++c) CHECK(shared.parts[2].ch[c] == alone.parts[0].ch[c]);
  }

  TEST_CASE("review M2 / M3: a loop holds exactly its frames; a note renders only its loop and seam; long files") {
    Pack &pk = pack();
    dp::PadBakeRequest req;
    req.sampleRate = kSr;
    req.notes = {{48, 48, pk.note("C3"), {}}, {60, 60, pk.note("C4"), {}}};
    // M3: the parts stop at the longest loop and its seam (the 26 s files' bodies are longer)
    const dp::PadParts pp = dp::padParts(req, nullptr);
    REQUIRE(pp.parts.size() == 2);
    for (const dp::PadPart &p : pp.parts) {
      CHECK(p.ch[0].size() == dp::padPartFrames(kSr, req.loopSec, req.seamSec));
      CHECK(p.bodySec > 22);  // the body as it is, not as rendered
    }
    std::size_t lmax = 0, xf = 0;
    dp::padLoopFrames(1u << 30, kSr, req.loopSec, req.seamSec, lmax, xf);
    CHECK(lmax + xf <= dp::padPartFrames(kSr, req.loopSec, req.seamSec));
    // M2: float32 loops hold exactly their frames, and sb.bytes (the int16 rule's figure) is what they hold
    const dp::PadBakeResult r = dp::bakePadLoop(req, nullptr);
    REQUIRE(r.buffer);
    std::uint64_t held = 0;
    for (const auto &part : r.buffer->parts)
      for (int c = 0; c < 2; ++c) {
        CHECK(part->data[c].capacity() == part->data[c].size());
        held += part->data[c].capacity() * sizeof(float);
      }
    CHECK(r.buffer->sb.bytes == held);
    // a long file: only its first kPadMaxFileSec is held; a file past maxFileBytes is not read
    const std::string longPath = (pk.dir / "long-70s.wav").string();
    if (!std::filesystem::exists(longPath)) {
      const auto ch = padNote(48, 70, kSr, 1.5, 1.5);
      rig::io::writeWavPcm16(longPath, std::vector<std::vector<float>>{ch[0]}, kSr);
    }
    dp::PadBakeRequest lr;
    lr.sampleRate = kSr;
    lr.notes = {{48, 48, longPath, {}}};
    const dp::PadParts lp = dp::padParts(lr, nullptr);
    REQUIRE(lp.error.empty());
    CHECK(lp.maxSrcFrames == static_cast<std::size_t>(std::llround(dp::kPadMaxFileSec * kSr)));
    CHECK(lp.parts[0].ch[0].size() == dp::padPartFrames(kSr, lr.loopSec, lr.seamSec));
    lr.maxFileBytes = 1u << 20;
    const dp::PadBakeResult big = dp::bakePadLoop(lr, nullptr);
    CHECK_FALSE(big.buffer);
    CHECK(rigtest::contains(big.error, "long-70s.wav is too large for a drone pad"));
  }

  TEST_CASE("review M4: the seam-level choice, within a correlation margin of the best") {
    const std::vector<dp::PadLoopCandidate> c = {{1000, 0.999}, {1100, 0.990}, {1200, 0.960}, {1300, 0.90}};
    // the best-correlating one dips mid-seam; one a little lower keeps the level; one far lower keeps it best
    CHECK(dp::padPickLoop(c, {-3.0, -0.2, -0.5, 0.0}) == 1);
    CHECK(dp::padPickLoop(c, {-3.0, -0.6, -0.5, 0.0}) == 2);  // .960 is within .05 of .999
    CHECK(dp::padPickLoop(c, {-0.1, -0.6, -0.5, 0.0}) == 0);
    CHECK(dp::padPickLoop(c, {-0.3, 0.3, -0.5, 0.0}) == 0);  // a tie keeps the better-ranked
    CHECK(dp::padPickLoop({c[0]}, {-9.0}) == 0);
    CHECK(dp::kPadLoopCorrMargin == doctest::Approx(0.05));
  }

  TEST_CASE("review M5 / M6 / M8 / M11: unit size; long ids clear; a missing sample gives way; silent samples") {
    // M5: the frozen-loop players carry no set sources (base unit 454 KB; 860 KB with them on all 10 players)
    MESSAGE("sizeof(DroneUnit) " << sizeof(dp::DroneUnit) / 1024 << " KB");
    CHECK(sizeof(dp::DroneUnit) < 720u * 1024);
    // M6: a type or id past kPadRefMaxLen bytes clears the instrument
    Pack &pk = pack();
    {
      t13::Eng e(true, kSr, kApp, pk.manifest());
      droneConfig(e, padCfg(kTestPad, ""), 0);
      auto *s = service(e);
      REQUIRE(s->core()->instrument());
      const std::string ok(dp::kPadRefMaxLen, 'a'), tooLong(dp::kPadRefMaxLen + 1, 'a');
      droneConfig(e, R"({"instrument":{"type":"sampler","id":")" + ok + R"("}})", 0);
      CHECK((s->core()->instrument() && s->core()->instrument()->id == ok));
      droneConfig(e, R"({"instrument":{"type":"sampler","id":")" + tooLong + R"("}})", 0);
      CHECK_FALSE(s->core()->instrument());
      CHECK(s->stateJson().size() < 4096);
    }
    // M8: the nearest sample does not decode: the next nearest plays the note (as the sampler's zone table)
    dp::PadInst in;
    in.layers = {{0, 127, {{48, (pk.dir / "nope-48.wav").string()}, {54, pk.note("Gb3")}, {60, pk.note("C4")}}}};
    const auto notes = dp::padNotes(in, {50});
    REQUIRE(notes.size() == 1);
    CHECK(notes[0].sampleMidi == 48);
    REQUIRE(notes[0].alts.size() == 2);
    CHECK(notes[0].alts[0].midi == 54);
    CHECK(notes[0].alts[1].midi == 60);
    dp::PadBakeRequest req;
    req.sampleRate = kSr;
    req.notes = notes;
    const dp::PadBakeResult r = dp::bakePadLoop(req, nullptr);
    CHECK(r.error.empty());
    REQUIRE(r.buffer);
    CHECK(r.loops.size() == 1);
    req.notes[0].alts.clear();
    const dp::PadBakeResult none = dp::bakePadLoop(req, nullptr);
    CHECK_FALSE(none.buffer);
    CHECK(rigtest::contains(none.error, "could not decode nope-48.wav"));
    // M11: a silent file says so (not "too short")
    const std::string silent = (pk.dir / "silent.wav").string();
    rig::io::writeWavPcm16(silent, std::vector<std::vector<float>>{std::vector<float>(5 * 44100, 0.0f)}, kSr);
    dp::PadBakeRequest sr;
    sr.sampleRate = kSr;
    sr.notes = {{48, 48, silent, {}}};
    const dp::PadBakeResult z = dp::bakePadLoop(sr, nullptr);
    CHECK_FALSE(z.buffer);
    CHECK(z.error == "the samples are silent");
  }

  TEST_CASE("ruling 1: a built-in synth pad's notes are rendered offline, then looped as a sampler's") {
    dp::PadInst warm;
    warm.type = "synth";
    warm.id = warm.synthId = "warm-pad";
    const auto notes = dp::padNotes(warm, {50, 57, 62});
    REQUIRE(notes.size() == 3);
    for (std::size_t k = 0; k < 3; ++k) {
      CHECK(notes[k].sampleMidi == notes[k].note);  // each at its own pitch
      CHECK(notes[k].path.empty());
    }
    // the render: the engine's own synth, deterministic, stereo, sustained
    std::vector<float> a[2], b[2];
    std::string err;
    const long alloc0 = rigtest::g_rtAllocs;
    REQUIRE(dp::padRenderSynthNote("warm-pad", 57, 48000, 7, 6, a, &err));
    CHECK(rigtest::g_rtAllocs == alloc0);  // the instrument renders as on the audio thread: nothing in the scope
    REQUIRE(dp::padRenderSynthNote("warm-pad", 57, 48000, 7, 6, b, &err));
    CHECK(a[0].size() == 6u * 48000);
    CHECK(rigtest::maxAbsDiff(a[0], b[0]) == 0.0);
    CHECK(rigtest::maxAbsDiff(a[1], b[1]) == 0.0);
    CHECK(t13::rms(a[0], 4, 6) > 1e-3);
    CHECK(rigtest::maxAbsDiff(a[0], a[1]) > 0);                                              // its own stereo
    CHECK(bandMagSr(a[0], 48000, 4, 6, 220.0) > 10 * bandMagSr(a[0], 48000, 4, 6, 233.08));  // A3 at pitch
    CHECK_FALSE(dp::padRenderSynthNote("no-such-synth", 57, 48000, 7, 1, a, &err));
    CHECK(rigtest::contains(err, "no-such-synth"));
    // a key bakes through the same loop path
    dp::PadBakeRequest req;
    req.sampleRate = 48000;
    req.notes = notes;
    req.synthId = "warm-pad";
    const dp::PadBakeResult r = dp::bakePadLoop(req, nullptr);
    REQUIRE(r.buffer);
    CHECK(r.error.empty());
    CHECK(r.seamOk);
    REQUIRE(r.loops.size() == 3);
    for (const dp::PadNoteLoop &l : r.loops) {
      MESSAGE("warm-pad note " << l.note << ": loop " << l.loopSec << " s, corr " << l.corr << ", seam error "
                               << l.seamErrDb << " dB, body from " << l.bodyStartSec << " s");
      CHECK(l.loopSec >= 10 - 1e-9);
      CHECK(l.seamOk);
    }
    MESSAGE("warm-pad key D bake " << r.renderMs << " ms (render included)");
  }

  TEST_CASE("ruling 1: the six built-in synth pads hold as drones (Warm, Glass, Strings, Supersaw, Juno, Shimmer)") {
    Pack &pk = pack();
    for (const char *id : {"warm-pad", "glass-pad", "strings", "supersaw-pad", "juno-pad", "shimmer-pad"}) {
      t13::Eng e(true, kSr, kApp, pk.manifest());
      droneConfig(e, R"({"mode":"synth","gain":1,"fade":2})", 0);
      droneKey(e, 2, false, 0);
      e.until(8);
      auto *s = service(e);
      const std::string ref = std::string(R"({"type":"synth","id":")") + id + R"("})";
      droneConfig(e, padCfg(ref.c_str(), ""), 8);
      const std::string warns = allMsgs(e);
      CHECK_MESSAGE(s->core()->effectiveMode() == "pad", id);
      CHECK_MESSAGE(!rigtest::contains(warns, "synth drone"), id << ": " << warns);
      REQUIRE(s->core()->lastPadBake());
      const dp::PadBakeResult bk = *s->core()->lastPadBake();
      CHECK_MESSAGE(bk.seamOk, id);
      REQUIRE(bk.loops.size() == 3);
      e.until(70);
      const std::vector<float> d = mono(e);
      const double synthDb = stereoDb(e, 4, 8), padDb = stereoDb(e, 12, 70);
      const HoldFigures h = holdFigures(d, bk.loops, 8, 12, 70);
      const double early = t13::db(t13::rms(d, 12, 30)), late = t13::db(t13::rms(d, 52, 70));
      // the voicing for D (staticVoicing: D3 A3 D4) at pitch
      const double d3 = bandMag(d, 40, 50, 146.83), a3 = bandMag(d, 40, 50, 220.0), off = bandMag(d, 40, 50, 155.56);
      // the click detector's hits per second, looped against the synth's own note (it trips on these patches
      // themselves, as on the drone-osc: test_drone.cpp)
      std::vector<float> raw[2];
      std::string err;
      REQUIRE(dp::padRenderSynthNote(id, 50, kSr, 1, 20, raw, &err));
      const double rawRate = static_cast<double>(rigtest::clicks(raw[0], kSr, 2, 20).size()) / 18;
      const double loopRate = static_cast<double>(rigtest::clicks(d, kSr, 12, 70).size()) / 58;
      MESSAGE(std::string(id) << ": " << h.str() << "; pad " << padDb - synthDb
                              << " dB against the synth drone; 12-30 s " << early << ", 52-70 s " << late
                              << " dB; D3 / Eb3 " << d3 / off << ", A3 / Eb3 " << a3 / off << "; click hits "
                              << loopRate << " /s held, " << rawRate << " /s in the synth's own D3; bake "
                              << bk.renderMs << " ms");
      CHECK(loopRate <= rawRate + 1);  // the seams add none of their own
      CHECK(h.wraps >= 3);
      CHECK(h.seamStep <= h.bodyStep + 0.5);
      CHECK(std::fabs(h.seamVsBody) < 1);
      CHECK(h.seamMin > h.bodyLow - 3);
      CHECK(std::fabs(late - early) < 1);  // no fade
      CHECK(std::fabs(padDb - synthDb) < 1.5);
      CHECK(d3 > 10 * off);
      CHECK(a3 > 10 * off);
      CHECK(clicksAt(d, 7, 12, {8, 10}).empty());
      CHECK(s->core()->hardCuts() == 0);
      // a key change glides to a new bake of the same synth
      droneKey(e, 7, false, 70);
      e.until(76);
      CHECK(s->core()->effectiveMode() == "pad");
      const auto au = audible(*s);
      REQUIRE(au.size() == 1);
      CHECK(rigtest::contains(au[0], " G"));
    }
  }

  TEST_CASE("measurements: the seam methods on the same notes (aligned or fixed loop; matched, equal power, linear)") {
    Pack &pk = pack();
    dp::PadInst in;
    in.type = "sampler";
    in.id = "user:test-pad";
    const char *names[] = {"C2", "Gb2", "C3", "Gb3", "C4", "Gb4", "C5"};
    dp::PadInst::Layer layer;
    for (int i = 0; i < 7; ++i) layer.samples.push_back({36 + 6 * i, pk.note(names[i])});
    in.layers.push_back(layer);
    double worstAligned = 0, worstFixed = 0;
    for (int pc : {0, 2, 7, 10}) {
      dp::PadBakeRequest req;
      req.sampleRate = kSr;
      req.notes = dp::padNotes(in, dp::staticVoicing(pc, 0.5));
      const SeamTable t = seamTable(req);
      REQUIRE(t.error.empty());
      MESSAGE("generated pad, key " << pc << ", worst 50 ms level error (dB): chosen loop: matched " << t.alignedMatched
                                    << ", equal power " << t.alignedEqual << ", linear " << t.alignedLinear
                                    << " (corr >= " << t.minCorr << ", rho >= " << t.minRhoAligned
                                    << "); best correlation alone: matched " << t.corrOnlyMatched
                                    << "; fixed 20 s: matched " << t.fixedMatched << ", equal power " << t.fixedEqual
                                    << ", linear " << t.fixedLinear << " (rho <= " << t.maxRhoFixed
                                    << "); the notes mixed, 20 s: matched " << t.mixMatched);
      worstAligned = std::max(worstAligned, t.alignedMatched);
      worstFixed = std::max(worstFixed, t.fixedMatched);
      CHECK(t.minCorr > 0.999);
    }
    CHECK(worstAligned < 0.1);
    CHECK(worstAligned <= worstFixed);
  }

  TEST_CASE("measurements: real converted pads (RIG_DRONEPAD_REAL; skipped when unset)") {
    const char *dir = std::getenv("RIG_DRONEPAD_REAL");
    if (!dir || !*dir) {
      MESSAGE("RIG_DRONEPAD_REAL not set: skipped (lane doc: WAV copies of converted pads outside the repo)");
      return;
    }
    const std::string manifest = std::string(dir) + "/manifest.json";
    t13::Eng e(true, 48000, kApp, manifest);
    auto *s = service(e);
    auto *cs = dynamic_cast<rig::samples::CacheServiceImpl *>(e.model().service(rig::CacheService::kName));
    REQUIRE(cs);
    SeamTable all;
    all.minCorr = all.minRhoAligned = 1;
    double maxMs = 0, levelLo = 1e9, levelHi = -1e9, holdWorstStep = -1e9, holdWorstMin = 1e9, holdWorstMean = 0;
    unsigned keys = 0, notOk = 0;
    for (const std::string &id : cs->registry().userOrder()) {
      const auto inst = s->padInstrument("sampler", id);
      REQUIRE(inst);
      {  // the level match in the engine: the synth drone in D, then this pad (stereo power, 44.1 kHz)
        t13::Eng le(true, kSr, kApp, manifest);
        droneConfig(le, R"({"mode":"synth","gain":1,"fade":1})", 0);
        droneKey(le, 2, false, 0);
        le.until(6);
        const std::string ref = R"({"type":"sampler","id":")" + id + "\"}";
        droneConfig(le, padCfg(ref.c_str(), ""), 6);
        le.until(14);
        const double synthDb = stereoDb(le, 3, 6), padDb = stereoDb(le, 9, 14);
        std::printf("REAL %s level: synth %.2f dB, pad %.2f dB (%+.2f), %s\n", id.c_str(), synthDb, padDb,
                    padDb - synthDb, service(le)->core()->effectiveMode().c_str());
        levelLo = std::min(levelLo, padDb - synthDb);
        levelHi = std::max(levelHi, padDb - synthDb);
        le.until(74);  // a minute of the pad held in D
        const std::vector<float> d = mono(le);
        const double t0 = onset(d, kSr, 6);
        const HoldFigures h = holdFigures(d, service(le)->core()->lastPadBake()->loops, t0, 8, 74);
        std::printf("REAL %s hold: %s; clicks %zu\n", id.c_str(), h.str().c_str(),
                    rigtest::clicks(d, kSr, 8, 74).size());
        holdWorstStep = std::max(holdWorstStep, h.seamStep - h.bodyStep);
        holdWorstMin = std::min(holdWorstMin, h.seamMin - h.bodyLow);
        holdWorstMean = std::max(holdWorstMean, std::fabs(h.seamVsBody));
      }
      for (int pc = 0; pc < 12; ++pc) {
        dp::PadBakeRequest req;
        req.sampleRate = 48000;
        req.notes = dp::padNotes(*inst, dp::staticVoicing(pc, 0.5));
        const SeamTable t = seamTable(req);
        if (!t.error.empty()) {
          MESSAGE(id << " key " << pc << ": " << t.error);
          continue;
        }
        const dp::PadBakeResult r = dp::bakePadLoop(req, nullptr);
        std::string loops;
        for (const dp::PadNoteLoop &l : r.loops) {
          char b[64];
          std::snprintf(b, sizeof b, "%s%.2f", loops.empty() ? "" : "/", l.loopSec);
          loops += b;
        }
        std::printf(
            "REAL %s key %d: loops %s s, corr >= %.4f, rho >= %.3f (fixed <= %.3f); chosen matched %.2f / "
            "equal %.2f / linear %.2f dB; best corr alone matched %.2f dB; fixed 20 s matched %.2f / equal "
            "%.2f / linear %.2f dB; mixed 20 s matched %.2f dB; seams %s; gain %.2f; bake %.0f ms\n",
            id.c_str(), pc, loops.c_str(), t.minCorr, t.minRhoAligned, t.maxRhoFixed, t.alignedMatched, t.alignedEqual,
            t.alignedLinear, t.corrOnlyMatched, t.fixedMatched, t.fixedEqual, t.fixedLinear, t.mixMatched,
            r.seamOk ? "ok" : "NOT OK", r.gain, r.renderMs);
        ++keys;
        notOk += r.seamOk ? 0 : 1;
        maxMs = std::max(maxMs, r.renderMs);
        all.alignedMatched = std::max(all.alignedMatched, t.alignedMatched);
        all.alignedEqual = std::max(all.alignedEqual, t.alignedEqual);
        all.alignedLinear = std::max(all.alignedLinear, t.alignedLinear);
        all.corrOnlyMatched = std::max(all.corrOnlyMatched, t.corrOnlyMatched);
        all.fixedMatched = std::max(all.fixedMatched, t.fixedMatched);
        all.fixedEqual = std::max(all.fixedEqual, t.fixedEqual);
        all.fixedLinear = std::max(all.fixedLinear, t.fixedLinear);
        all.mixMatched = std::max(all.mixMatched, t.mixMatched);
        all.minCorr = std::min(all.minCorr, t.minCorr);
        all.minRhoAligned = std::min(all.minRhoAligned, t.minRhoAligned);
      }
    }
    std::printf(
        "REAL %u keys: worst |dB| chosen matched %.2f / equal %.2f / linear %.2f; best corr alone matched "
        "%.2f; fixed 20 s matched %.2f / "
        "equal %.2f / linear %.2f; mixed 20 s matched %.2f; corr >= %.4f; rho >= %.3f; seamCheck failures %u; "
        "slowest bake %.0f ms; pad - synth level %+.2f .. %+.2f dB\n",
        keys, all.alignedMatched, all.alignedEqual, all.alignedLinear, all.corrOnlyMatched, all.fixedMatched,
        all.fixedEqual, all.fixedLinear, all.mixMatched, all.minCorr, all.minRhoAligned, notOk, maxMs, levelLo,
        levelHi);
    std::printf(
        "REAL held a minute each: seam step - body step <= %+.2f dB; lowest seam window - body 1st percentile "
        ">= %+.2f dB; |seam blends vs body| <= %.2f dB\n",
        holdWorstStep, holdWorstMin, holdWorstMean);
  }

  // Listening (coordinator ruling 4, lane doc): RIG_DRONEPAD_AUDITION=<out dir> with RIG_DRONEPAD_REAL set renders 60 s
  // of the real pad drone per case through the offline engine and writes <out>/<n>-<pad>.wav (+12 dB, peaks checked)
  // and <out>/index.txt (what each file is; where every note's seams and the key change fall). Personal content: the
  // out dir is outside the repo, and so is the list of cases (skeptic S3: no pad's name in the source):
  // <RIG_DRONEPAD_REAL>/audition.txt, one case a line, "<My Samples id> <key> [<key at 30 s>]" (keys C, Db, ... B).
  TEST_CASE("audition: real pad drones written for listening (RIG_DRONEPAD_AUDITION; skipped when unset)") {
    const char *real = std::getenv("RIG_DRONEPAD_REAL");
    const char *out = std::getenv("RIG_DRONEPAD_AUDITION");
    if (!real || !*real || !out || !*out) {
      MESSAGE("RIG_DRONEPAD_AUDITION / RIG_DRONEPAD_REAL not set: skipped");
      return;
    }
    static const char *kNames[] = {"C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"};
    const auto pcOf = [&](const std::string &k) {
      for (int i = 0; i < 12; ++i)
        if (k == kNames[i]) return i;
      return -2;
    };
    struct Case {
      std::string id;
      int pc, pc2;  // pc2 >= 0: the key changes to it at 30 s
    };
    std::vector<Case> cases;
    {
      std::ifstream list(std::string(real) + "/audition.txt");
      std::string line;
      while (std::getline(list, line)) {
        std::istringstream ls(line);
        std::string id, k1, k2;
        if (!(ls >> id >> k1) || id[0] == '#') continue;
        ls >> k2;
        const Case c{id, pcOf(k1), k2.empty() ? -1 : pcOf(k2)};
        REQUIRE_MESSAGE((c.pc >= 0 && c.pc2 >= -1), line);
        cases.push_back(c);
      }
    }
    if (cases.empty()) {
      MESSAGE("no cases in " << std::string(real) << "/audition.txt: skipped");
      return;
    }
    std::filesystem::create_directories(out);
    std::ofstream index(std::string(out) + "/index.txt");
    index
        << "DRONEPAD audition renders (lane DRONEPAD, D62): the native engine's offline render of the drone playing a\n"
           "converted pad (My Samples, WAV copies of the converted m4a) through the drone chain, "
           "drone.gain\n"
           "1, fade 2 s, brightness .5 (staticVoicing: root, fifth, octave). 44.1 kHz stereo, written +12 dB (the "
           "drone\n"
           "sits near -31 dBFS RMS). The drone starts at 0 s and fades in over 2 s. Each held note loops on its own: "
           "its\n"
           "seams fall at (start + k x its loop length); the seam blend lasts 1.5 s from each. Personal content: do "
           "not\n"
           "share.\n\n";
    const double kGain = std::pow(10, 12 / 20.0);
    int n = 0;
    for (const Case &c : cases) {
      t13::Eng e(true, kSr, kApp, std::string(real) + "/manifest.json");
      const std::string ref = R"({"type":"sampler","id":"user:)" + c.id + "\"}";
      droneConfig(e, padCfg(ref.c_str(), R"("gain":1,"fade":2,"brightness":0.5)"), 0);
      droneKey(e, c.pc, false, 0);
      auto *s = service(e);
      REQUIRE(s->core()->effectiveMode() == "pad");
      std::vector<dp::PadNoteLoop> first = s->core()->lastPadBake()->loops, second;
      if (c.pc2 >= 0) {
        e.until(30);
        droneKey(e, c.pc2, false, 30);
        second = s->core()->lastPadBake()->loops;
      }
      e.until(60);
      const double t0 = onset(e.L, kSr, 0), t1 = c.pc2 >= 0 ? onset(e.L, kSr, 0) + 30 : 0;
      double peak = 0;
      std::vector<std::vector<float>> ch{e.L, e.R};
      for (auto &v : ch)
        for (float &x : v) {
          x = static_cast<float>(x * kGain);
          peak = std::max(peak, static_cast<double>(std::fabs(x)));
        }
      CHECK(peak < 1.0);
      char name[160];
      std::snprintf(name, sizeof name, "%d-%s-%s%s.wav", ++n, c.id.c_str(), kNames[c.pc],
                    c.pc2 >= 0 ? (std::string("-to-") + kNames[c.pc2]).c_str() : "");
      REQUIRE(rig::io::writeWavPcm16(std::string(out) + "/" + name, ch, kSr));
      index << name << ": " << c.id << ", key " << kNames[c.pc] << " major"
            << (c.pc2 >= 0 ? std::string(", changing to ") + kNames[c.pc2] + " at 30.0 s (a 2 s glide)" : "")
            << "; peak " << t13::db(peak) << " dBFS as written\n";
      const auto seams = [&](const std::vector<dp::PadNoteLoop> &loops, double start, double end, const char *what) {
        for (const dp::PadNoteLoop &l : loops) {
          index << "  " << what << "note " << l.note << ": loop " << l.loopSec << " s; seams at";
          for (double t = start + l.loopSec; t < end; t += l.loopSec) {
            char b[16];
            std::snprintf(b, sizeof b, " %.2f", t);
            index << b;
          }
          index << " s\n";
        }
      };
      seams(first, t0, c.pc2 >= 0 ? 32 : 60, c.pc2 >= 0 ? "before the change, " : "");
      if (c.pc2 >= 0) seams(second, t1, 60, "after the change, ");
    }
    MESSAGE("wrote " << n << " audition files and index.txt to " << std::string(out));
  }
}
