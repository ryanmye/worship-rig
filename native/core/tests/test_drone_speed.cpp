// DRONESPEED (DECISIONS D63): the pad drone's Speed, song.drone.padSpeed (drone/drone_stretch.h). A pad's own motion
// plays faster or slower while its pitch stays: each note is stretched (our own WSOLA) when its loop is baked, on the
// drone worker, and the loop search and the seam run on the stretched audio. Covered: the pitch kept and an amplitude
// LFO's rate scaled (a synthetic pad with a known LFO at 0.5x, 1x and 2x), the seams of a 120 s hold at 0.5x and 2x
// (the drone_pad suite's figures, test_drone_pad_util.h), 1x bit-identical, a speed change mid-hold that glides,
// stale bakes dropped (bakes in flight on the deferred host), the configure key, the synth drone unchanged, and a
// built-in synth pad at both ends. RIG_DRONEPAD_REAL also measures real converted pads at 0.5x and 2x (lane doc), and
// RIG_DRONESPEED_AUDITION writes audition renders of them (both outside the repo).
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdint>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <new>
#include <sstream>
#include <string>
#include <vector>

#include "drone/drone_core.h"
#include "drone/drone_pad.h"
#include "drone/drone_service.h"
#include "drone/drone_stretch.h"
#include "drone/drone_unit.h"
#include "helpers.h"
#include "io/wav.h"
#include "samples/cache_service.h"
#include "test_click_detector.h"
#include "test_drone_pad_util.h"
#include "test_drone_util.h"
#include "test_model_util.h"

using namespace t16;
using namespace dpt;
namespace dp = rig::drone;

namespace {

constexpr double kLfoF0 = 196.0;  // G3, the note the LFO pad is played at (no repitch)
constexpr double kLfoHz = 0.8;    // its amplitude LFO
constexpr double kLfoDepth = 0.5;

/** A synthetic pad note with a known motion: a harmonic tone at kLfoF0 (1/h^2 harmonics, the right channel's phases
 *  offset) whose amplitude swells at kLfoHz by +-kLfoDepth; a 0.5 s attack, a 1 s fade at the end. */
std::vector<std::vector<float>> lfoNote(double sec, double sr) {
  const auto n = static_cast<std::size_t>(sec * sr);
  std::vector<std::vector<float>> ch(2, std::vector<float>(n));
  for (std::size_t i = 0; i < n; ++i) {
    const double t = static_cast<double>(i) / sr;
    double env = std::min(1.0, t / 0.5) * std::min(1.0, std::max(0.0, (sec - t) / 1.0));
    env *= 1 + kLfoDepth * std::sin(2 * kPi * kLfoHz * t);
    for (int c = 0; c < 2; ++c) {
      double v = 0;
      for (int h = 1; h <= 6; ++h) v += std::sin(2 * kPi * h * kLfoF0 * t + c * 0.7 * h) / (h * h);
      ch[static_cast<std::size_t>(c)][i] = static_cast<float>(0.2 * env * v);
    }
  }
  return ch;
}

/** The LFO pad's file (60 s, written once per process next to the test pack). */
const std::string &lfoPath() {
  static const std::string p = [] {
    const std::string path = (pack().dir / "lfo-pad-G3.wav").generic_string();
    rig::io::writeWavPcm16(path, lfoNote(60, kSr), kSr);
    return path;
  }();
  return p;
}

/** Skeptic S1's pack (once per process, its own manifest): "mid-pad", one 6 s C3 note. Key C's voicing plays its
 *  C4 an octave up, so that note's body is about 2.5 s at 1x and half that at 2x: long enough up to about 1.6x and
 *  too short above it (padParts' floor, 1.5 kPadMinLoopSec). */
struct MidPack {
  std::filesystem::path dir;
  MidPack() {
    dir = std::filesystem::temp_directory_path() / ("rig-dronespeed-mid-" + std::to_string(::getpid()));
    std::filesystem::remove_all(dir);
    std::filesystem::create_directories(dir / "mid-pad");
    rig::io::writeWavPcm16((dir / "mid-pad" / "C3.wav").generic_string(), padNote(48, 6, kSr, 0.5, 0.5), kSr);
    std::ofstream(dir / "manifest.json") << R"({"instruments":[
      {"id":"mid-pad","name":"Mid Pad","category":"pad","ext":"wav","layers":[{"dir":"mid-pad","notes":["C3"]}]}
    ]})";
  }
  ~MidPack() {
    std::error_code ec;
    std::filesystem::remove_all(dir, ec);
  }
  std::string manifest() const { return (dir / "manifest.json").generic_string(); }
  std::string note() const { return (dir / "mid-pad" / "C3.wav").generic_string(); }
};

MidPack &midPack() {
  static MidPack p;
  return p;
}

/** The rate (Hz) of the strongest amplitude movement of d (10 ms RMS envelope, its mean removed, Hann-windowed DFT
 *  scanned 0.1 .. 5 Hz in 1 mHz steps) and its depth (half the envelope's 5th..95th percentile span over its mean). */
struct Motion {
  double hz = 0, depth = 0;
};
Motion motionOf(const std::vector<float> &d, double sr) {
  const auto blk = static_cast<std::size_t>(0.01 * sr);
  std::vector<double> env;
  for (std::size_t i = 0; i + blk <= d.size(); i += blk) {
    double s = 0;
    for (std::size_t k = i; k < i + blk; ++k) s += static_cast<double>(d[k]) * d[k];
    env.push_back(std::sqrt(s / static_cast<double>(blk)));
  }
  Motion m;
  if (env.size() < 16) return m;
  double mean = 0;
  for (double v : env) mean += v / static_cast<double>(env.size());
  const double n = static_cast<double>(env.size()), fs = 100;
  double best = -1;
  for (double f = 0.1; f <= 5; f += 0.001) {
    double re = 0, im = 0;
    for (std::size_t k = 0; k < env.size(); ++k) {
      const double w = 0.5 - 0.5 * std::cos(2 * kPi * static_cast<double>(k) / (n - 1));
      re += w * (env[k] - mean) * std::cos(2 * kPi * f * static_cast<double>(k) / fs);
      im -= w * (env[k] - mean) * std::sin(2 * kPi * f * static_cast<double>(k) / fs);
    }
    const double mag = re * re + im * im;
    if (mag > best) {
      best = mag;
      m.hz = f;
    }
  }
  std::vector<double> s = env;
  std::sort(s.begin(), s.end());
  m.depth = 0.5 * (s[s.size() * 95 / 100] - s[s.size() * 5 / 100]) / mean;
  return m;
}

/** The fundamental (Hz) of d over [a, b) s: the normalized autocorrelation's highest peak between 100 and 400 Hz,
 *  parabolically interpolated. */
double fundamentalOf(const std::vector<float> &d, double sr, double a, double b) {
  const auto i0 = static_cast<std::size_t>(a * sr), i1 = std::min(d.size(), static_cast<std::size_t>(b * sr));
  const auto l0 = static_cast<std::size_t>(sr / 400), l1 = static_cast<std::size_t>(sr / 100);
  if (i1 <= i0 + l1 + 2) return 0;
  const std::size_t w = i1 - i0 - l1 - 2;
  std::vector<double> r(l1 + 2, 0.0);
  for (std::size_t L = l0 - 1; L <= l1 + 1; ++L) {
    double xy = 0, xx = 0, yy = 0;
    for (std::size_t i = i0; i < i0 + w; ++i) {
      xy += static_cast<double>(d[i]) * d[i + L];
      xx += static_cast<double>(d[i]) * d[i];
      yy += static_cast<double>(d[i + L]) * d[i + L];
    }
    r[L] = xy / std::sqrt(xx * yy);
  }
  std::size_t best = l0;
  for (std::size_t L = l0; L <= l1; ++L)
    if (r[L] > r[best]) best = L;
  const double y0 = r[best - 1], y1 = r[best], y2 = r[best + 1];
  const double den = y0 - 2 * y1 + y2;
  const double off = den != 0 ? 0.5 * (y0 - y2) / den : 0;
  return sr / (static_cast<double>(best) + off);
}

std::vector<float> monoOf(const dp::PadPart &p) {
  std::vector<float> m(p.ch[0].size());
  for (std::size_t i = 0; i < m.size(); ++i) m[i] = 0.5f * (p.ch[0][i] + p.ch[1][i]);
  return m;
}

std::string speedCfg(double speed, const std::string &rest) {
  char b[64];
  std::snprintf(b, sizeof b, "\"padSpeed\":%.3f", speed);
  return padCfg(kTestPad, std::string(b) + (rest.empty() ? "" : ",") + rest);
}

/** The drone_pad hold's two extreme figures taken wrap by wrap (`offset` 0), or at the same places moved by `offset`
 *  of each loop (a control of equal coverage from the same render): the largest 50 ms step within 0.1 s of each
 *  note's wraps (t0 + k L + offset L), and the lowest 50 ms window over each seam blend (seamSec from there).
 *  HoldFigures compares the
 *  extremes of the windows at any seam with those of the others; at 2x three notes' seams cover ~3/4 of the time,
 *  so its "elsewhere" is the smaller sample and its extremes are lower whatever the seams do (shifting every seam
 *  by 0.5 .. 9.5 s gives the same 2.15 dB step and -34.86 dB window as the real seams: the music's). */
/** The gains (their params now) of the pool's playing pad elements: skeptic S2 reads the loop's own gain. */
std::vector<double> padGains(dp::DroneServiceImpl &s) {
  std::vector<double> out;
  auto *u = const_cast<dp::DroneUnit *>(s.unitForTests());
  for (const auto &el : s.core()->pool())
    if (u->padPlaying(el.idx)) out.push_back(u->param(dp::kParamPadGain0 + el.idx)->intrinsic());
  return out;
}

struct WrapFigures {
  double step = 0, low = 1e9;
};
WrapFigures wrapFigures(const std::vector<float> &d, const std::vector<dp::PadNoteLoop> &loops, double t0, double a,
                        double b, double offset) {
  WrapFigures w;
  const auto win = [&](double t) { return t13::db(rmsSr(d, kSr, t, t + 0.05)); };
  for (const dp::PadNoteLoop &l : loops)
    for (double at = t0 + l.loopSec * (1 + offset); at + l.seamSec + 0.15 < b; at += l.loopSec) {
      if (at - 0.15 < a) continue;
      for (double t = at - 0.1; t < at + 0.1; t += 0.01) w.step = std::max(w.step, std::fabs(win(t) - win(t - 0.05)));
      for (double t = at; t + 0.05 <= at + l.seamSec; t += 0.05) w.low = std::min(w.low, win(t));
    }
  return w;
}

/** The 120 s hold of the drone_pad suite at `speed` (its figures; the two coverage-bound extremes taken wrap by
 *  wrap, WrapFigures). */
void holdAt(double speed) {
  Pack &pk = pack();
  t13::Eng e(true, kSr, kApp, pk.manifest());
  droneConfig(e, speedCfg(speed, R"("gain":1,"fade":2)"), 0);
  droneKey(e, 0, false, 0);
  const std::string warns = allMsgs(e);
  auto *s = service(e);
  REQUIRE(s->core()->effectiveMode() == "pad");
  REQUIRE(s->core()->lastPadBake());
  const dp::PadBakeResult &bk = *s->core()->lastPadBake();
  CHECK(bk.speed == speed);
  CHECK(bk.seamOk);
  REQUIRE(bk.loops.size() == 3);
  REQUIRE(bk.stretch.size() == 3);
  const long alloc0 = rigtest::g_rtAllocs;
  e.until(120);
  CHECK(rigtest::g_rtAllocs == alloc0);  // the audio thread plays the stretched loops as any other: no allocation
  CHECK_FALSE(rigtest::contains(warns, "synth drone"));
  const std::vector<float> d = mono(e);
  const double t0 = onset(d, kSr, 0);
  REQUIRE(t0 >= 0);
  CHECK(t13::minWindowDb(d, 2.5, 120) > t13::db(t13::rms(d, 2.5, 120)) - 6);  // no gap
  CHECK_MESSAGE(rigtest::clicks(d, kSr, 0.1, 120).empty(), clickList(d, 0.1, 120));
  const HoldFigures h = holdFigures(d, bk.loops, t0, 3, 120);
  const double early = t13::db(t13::rms(d, 10, 30)), late = t13::db(t13::rms(d, 100, 120));
  std::string loops;
  for (const dp::PadNoteLoop &l : bk.loops) loops += std::to_string(l.loopSec).substr(0, 5) + " ";
  std::string corr;
  for (const dp::PadStretchStats &x : bk.stretch) corr += std::to_string(x.meanCorr).substr(0, 5) + " ";
  MESSAGE("120 s hold at " << speed << "x: " << h.str() << "; 10-30 s " << early << " dB, 100-120 s " << late
                           << " dB; loops " << loops << "s; stretch mean corr " << corr << "; bake " << bk.renderMs
                           << " ms");
  // the wraps against nine controls of equal coverage (each wrap moved by 0.1 .. 0.9 of its loop), drone_pad's bounds
  const WrapFigures at = wrapFigures(d, bk.loops, t0, 3, 120, 0);
  WrapFigures ctl;
  for (int k = 1; k <= 9; ++k) {
    const WrapFigures w = wrapFigures(d, bk.loops, t0, 3, 120, 0.1 * k);
    ctl.step = std::max(ctl.step, w.step);
    ctl.low = std::min(ctl.low, w.low);
  }
  MESSAGE("  wrap by wrap: largest step " << at.step << " dB at the wraps, " << ctl.step << " in the controls; lowest "
                                          << "window " << at.low << " dB in the blends, " << ctl.low
                                          << " in the controls");
  CHECK(h.wraps >= 15);
  // review M8: this guards slow level steps at the wraps; clicks are the click detector's (above) and seamCheck's,
  // and a slow +-2 dB bump over 300 ms passes it, as it passes drone_pad's 1x figure (the midway review's claim 3)
  CHECK(at.step <= ctl.step + 0.25);
  CHECK(std::fabs(h.seamVsBody) < 0.5);
  CHECK(at.low > ctl.low - 1);
  CHECK(std::fabs(late - early) < 0.5);
  for (const dp::PadNoteLoop &l : bk.loops) {
    MESSAGE("  note " << l.note << ": loop " << l.loopSec << " s, corr " << l.corr << ", seam error " << l.seamErrDb
                      << " dB, rho " << l.rho[0] << " / " << l.rho[1] << ", seam step " << l.seamDelta << " / body "
                      << l.bodyDelta);
    CHECK(l.seamOk);
    CHECK(l.corr > 0.9);
  }
  // the voicing for C (C3 G3 C4) at pitch
  const double c3 = bandMag(d, 60, 70, 130.81), g3 = bandMag(d, 60, 70, 196.0), c4 = bandMag(d, 60, 70, 261.63);
  const double off = bandMag(d, 60, 70, 138.59);
  CHECK(c3 > 10 * off);
  CHECK(g3 > 10 * off);
  CHECK(c4 > 10 * off);
  CHECK(audible(*s).size() == 1);
}

}  // namespace

TEST_SUITE("drone_speed") {
  TEST_CASE("padSpeedOf, the cache key, the stretch's frames and a synth note's render length") {
    CHECK(dp::padSpeedOf(1) == 1);
    CHECK(dp::padSpeedOf(0.1) == 0.5);
    CHECK(dp::padSpeedOf(3) == 2);
    CHECK(dp::padSpeedOf(-1) == 0.5);
    CHECK(dp::padSpeedOf(NAN) == 1);
    CHECK(dp::padSpeedOf(INFINITY) == 1);
    CHECK(dp::padSpeedOf(1.2344) == doctest::Approx(1.234).epsilon(1e-12));
    CHECK(dp::padSpeedOf(1.0004) == 1);  // within the key's resolution of 1: no stretch
    dp::PadInst in;
    in.type = "sampler";
    in.id = "user:p";
    CHECK(dp::padBakeKey(in, {48, 55, 60}, 48000) == "pad|sampler|user:p|48,55,60|48000");
    CHECK(dp::padBakeKey(in, {48, 55, 60}, 48000, 1) == "pad|sampler|user:p|48,55,60|48000");  // D62's key at 1
    CHECK(dp::padBakeKey(in, {48, 55, 60}, 48000, 2) == "pad|sampler|user:p|48,55,60|48000|x2000");
    CHECK(dp::padBakeKey(in, {48, 55, 60}, 48000, 0.5) == "pad|sampler|user:p|48,55,60|48000|x500");
    CHECK(dp::padBakeKey(in, {48, 55, 60}, 48000, 1.25) != dp::padBakeKey(in, {48, 55, 60}, 48000, 1.3));
    for (double sp : {0.5, 0.73, 1.5, 2.0})
      for (std::size_t out : {std::size_t{1}, std::size_t{1440}, std::size_t{1032001}}) {
        const std::size_t in2 = dp::padStretchInputFrames(out, sp, 48000);
        CHECK(dp::padStretchOutputFrames(in2, sp, 48000) >= out);
        CHECK(dp::padStretchOutputFrames(in2 - 1, sp, 48000) < out + 1440);
      }
    CHECK(dp::padSynthSec(1, dp::kPadLoopSec, dp::kPadSeamSec, 48000) == dp::kPadSynthSec);  // D62's, exactly
    CHECK(dp::padSynthSec(2, dp::kPadLoopSec, dp::kPadSeamSec, 48000) > dp::kPadSynthSec + 21.5);
    CHECK(dp::padSynthSec(0.5, dp::kPadLoopSec, dp::kPadSeamSec, 48000) < dp::kPadSynthSec - 10);
  }

  TEST_CASE("a stretched pad keeps its pitch, and its amplitude LFO runs at 0.5x, 1x and 2x its rate") {
    dp::PadBakeRequest req;
    req.sampleRate = kSr;
    req.notes = {{55, 55, lfoPath(), {}}};
    Motion at1;
    for (double sp : {1.0, 0.5, 2.0}) {
      req.speed = sp;
      const dp::PadParts pp = dp::padParts(req, nullptr);
      REQUIRE(pp.error.empty());
      REQUIRE(pp.parts.size() == 1);
      const dp::PadPart &p = pp.parts[0];
      // the 60 s body covers (loop + seam) x speed at every speed: the part is the loop and its seam, as at 1
      CHECK(p.ch[0].size() == dp::padPartFrames(kSr, req.loopSec, req.seamSec));
      CHECK(p.ch[1].size() == p.ch[0].size());
      CHECK(pp.stretch.size() == (sp == 1 ? 0u : 1u));
      const std::vector<float> m = monoOf(p);
      const Motion mo = motionOf(m, kSr);
      const double f0 = fundamentalOf(m, kSr, 4, 6), f1 = fundamentalOf(m, kSr, 15, 17);
      const double on = bandMagSr(m, kSr, 2, 20, kLfoF0),
                   semi = bandMagSr(m, kSr, 2, 20, kLfoF0 * std::pow(2, 1 / 12.));
      MESSAGE(sp << "x: LFO " << mo.hz << " Hz (depth " << mo.depth << "), fundamental " << f0 << " / " << f1
                 << " Hz, G3 / Ab3 " << on / semi
                 << (pp.stretch.empty() ? std::string()
                                        : "; stretch corr mean " + std::to_string(pp.stretch[0].meanCorr) + ", min " +
                                              std::to_string(pp.stretch[0].minCorr)));
      CHECK(mo.hz == doctest::Approx(kLfoHz * sp).epsilon(0.02));  // the motion at the speed
      CHECK(f0 == doctest::Approx(kLfoF0).epsilon(0.003));         // the pitch kept
      CHECK(f1 == doctest::Approx(kLfoF0).epsilon(0.003));
      CHECK(on > 30 * semi);
      if (sp == 1) {
        at1 = mo;
        CHECK(mo.depth == doctest::Approx(kLfoDepth).epsilon(0.1));
      } else {
        CHECK(mo.depth == doctest::Approx(at1.depth).epsilon(0.1));  // the swell is not smeared away
        CHECK(pp.stretch[0].meanCorr > 0.99);
      }
      // and the key bakes to a seamless loop on the stretched audio
      const dp::PadBakeResult r = dp::bakePadLoop(req, nullptr);
      REQUIRE(r.buffer);
      CHECK(r.seamOk);
      CHECK(r.speed == sp);
      REQUIRE(r.loops.size() == 1);
      // the loop is a whole number of LFO cycles at this speed (the correlation finds the stretched period)
      const double cycles = r.loops[0].loopSec * kLfoHz * sp;
      MESSAGE(sp << "x: loop " << r.loops[0].loopSec << " s = " << cycles << " LFO cycles; corr " << r.loops[0].corr
                 << "; seam error " << r.loops[0].seamErrDb << " dB");
      CHECK(std::fabs(cycles - std::round(cycles)) < 0.02);
      CHECK(r.loops[0].corr > 0.99);
      CHECK(std::fabs(r.loops[0].seamErrDb) < 0.5);
    }
  }

  TEST_CASE("padStretch: a stale bake stops mid-stretch; a short input gives what it can") {
    const auto ch = lfoNote(10, 48000);
    std::vector<float> in[2] = {ch[0], ch[1]}, out[2];
    int asked = 0;
    CHECK_FALSE(dp::padStretch(in, 2, 48000, 200000, out, [&] { return ++asked >= 2; }));
    CHECK(asked == 2);  // asked every 64 segments: stopped at the second check
    CHECK(out[0].empty());
    dp::PadStretchStats st;
    REQUIRE(dp::padStretch(in, 2, 48000, 1000000, out, {}, &st));
    CHECK(out[0].size() == dp::padStretchOutputFrames(in[0].size(), 2, 48000));
    CHECK(out[0].size() < in[0].size() / 2);
    CHECK(out[0].size() > in[0].size() / 2 - 48000 / 5);
    CHECK(st.segments > 100);
    // deterministic
    std::vector<float> again[2];
    REQUIRE(dp::padStretch(in, 2, 48000, 1000000, again));
    CHECK(rigtest::maxAbsDiff(out[0], again[0]) == 0.0);
    CHECK(rigtest::maxAbsDiff(out[1], again[1]) == 0.0);
    // noise (no segment matches another): the correlation-matched crossfades keep its level, hop after hop (a plain
    // sin^2 / cos^2 crossfade of uncorrelated segments dips 3 dB mid-hop)
    {
      std::vector<float> nz[2], ns[2];
      rig::Mulberry32 rng(7);
      for (std::vector<float> &v : nz) {
        v.resize(10 * 48000);
        for (float &x : v) x = static_cast<float>(0.2 * (rng.next() - 0.5));
      }
      for (double sp : {0.5, 2.0}) {
        REQUIRE(dp::padStretch(nz, sp, 48000, 4 * 48000, ns));
        const double inDb = t13::db(rmsSr(nz[0], 48000, 0, 4)), outDb = t13::db(rmsSr(ns[0], 48000, 0, 4));
        double lo = 1e9;  // the lowest 15 ms window (half a hop) against the whole
        for (double t = 0.1; t + 0.015 < 3.9; t += 0.015) lo = std::min(lo, t13::db(rmsSr(ns[0], 48000, t, t + 0.015)));
        MESSAGE("noise at " << sp << "x: " << inDb << " dB in, " << outDb << " dB out; lowest 15 ms window " << lo);
        CHECK(std::fabs(outDb - inDb) < 0.1);  // review M8: the lane doc's figure is what this guards (measured ~0.02)
        CHECK(lo > outDb - 1.5);
      }
    }
    // a superseded request (review M9's generation) bakes nothing at a speed either
    dp::PadBakeRequest req;
    req.sampleRate = 48000;
    req.notes = {{55, 55, lfoPath(), {}}};
    req.speed = 2;
    auto gen = std::make_shared<std::atomic<std::uint64_t>>(1);
    req.gen = gen;
    req.genAt = 1;
    CHECK(dp::bakePadLoop(req, nullptr).buffer);
    req.genAt = 0;
    const dp::PadBakeResult stale = dp::bakePadLoop(req, nullptr);
    CHECK_FALSE(stale.buffer);
    CHECK(stale.error == "superseded");
  }

  TEST_CASE("review M1: padStretch holds its output and small work buffers only, and counts exactly what it holds") {
    const auto ch = lfoNote(45, 48000);
    const std::vector<float> in[2] = {ch[0], ch[1]};
    for (double sp : {0.5, 2.0}) {
      const std::size_t outFrames = dp::padPartFrames(48000, dp::kPadLoopSec, dp::kPadSeamSec);
      std::vector<float> out[2];
      dp::PadStretchStats st;
      rigtest::resetTrackedBytes();
      rigtest::trackBytes(true);
      const bool ok = dp::padStretch(in, sp, 48000, outFrames, out, {}, &st);
      rigtest::trackBytes(false);
      REQUIRE(ok);
      const std::size_t got = out[0].size();
      const std::size_t work = st.heldSamples - 2 * got;  // besides the output
      MESSAGE(sp << "x: " << in[0].size() << " frames in, " << got << " out; asked operator new for "
                 << rigtest::trackedBytes() << " bytes; counted " << st.heldSamples * 4 << " (work " << work * 4
                 << ")");
      CHECK(out[0].capacity() == got);  // exactly its frames (no slack, no shrink_to_fit copy)
      CHECK(st.heldSamples >= 2 * got);
      // everything it allocated is counted, and nothing else: the count is what it held at its peak
#if defined(_WIN32)
      // Microsoft's std::allocator asks for 39 bytes more per block of 4 KB up, to align it to 32
      CHECK(rigtest::trackedBytes() >= st.heldSamples * sizeof(float));
      CHECK((rigtest::trackedBytes() - st.heldSamples * sizeof(float)) % 39 == 0);
      CHECK(rigtest::trackedBytes() - st.heldSamples * sizeof(float) <= 39 * 8);
#else
      CHECK(rigtest::trackedBytes() == st.heldSamples * sizeof(float));
#endif
      CHECK(work < 4 * 1440);  // a few hops' worth at any length: no copy of the input (the old mono, dm, pre: 1.75 n)
    }
    {  // skeptic N4: the tally sees the over-aligned operator new as well (explicit calls: a new-expression may be
       // elided)
      rigtest::resetTrackedBytes();
      rigtest::trackBytes(true);
      void *p = ::operator new(1000, std::align_val_t(64));
      void *q = ::operator new[](24, std::align_val_t(128), std::nothrow);
      rigtest::trackBytes(false);
      CHECK(rigtest::trackedBytes() == 1024);
      CHECK(reinterpret_cast<std::uintptr_t>(p) % 64 == 0);
      CHECK(reinterpret_cast<std::uintptr_t>(q) % 128 == 0);
      ::operator delete(p, std::align_val_t(64));
      ::operator delete[](q, std::align_val_t(128));
    }
    // the bake's figure: each note's part at pitch plus all its stretch held
    dp::PadBakeRequest req;
    req.sampleRate = 48000;
    req.notes = {{55, 55, lfoPath(), {}}};
    req.speed = 2;
    const dp::PadParts pp = dp::padParts(req, nullptr);
    REQUIRE(pp.parts.size() == 1);
    REQUIRE(pp.stretch.size() == 1);
    const std::size_t outLen = pp.parts[0].ch[0].size();
    const std::size_t len = dp::padStretchInputFrames(outLen, 2, 48000);
    CHECK(pp.peakStretchSamples == 2 * len + pp.stretch[0].heldSamples);
    CHECK(pp.peakStretchSamples > 2 * (len + outLen));  // the work buffers are in it
  }

  TEST_CASE("review M5: an out-of-phase pair (R = -L) is aligned as well as L alone, and keeps its level") {
    const auto ch = lfoNote(30, 48000);
    const std::vector<float> same[2] = {ch[0], ch[0]};
    std::vector<float> anti[2] = {ch[0], ch[0]};
    for (float &x : anti[1]) x = -x;
    for (double sp : {0.5, 2.0}) {
      std::vector<float> a[2], b[2];
      dp::PadStretchStats sa, sb;
      REQUIRE(dp::padStretch(anti, sp, 48000, 20 * 48000, a, {}, &sa));
      REQUIRE(dp::padStretch(same, sp, 48000, 20 * 48000, b, {}, &sb));
      const double inDb = t13::db(rmsSr(ch[0], 48000, 1, 29));
      const double l = t13::db(rmsSr(a[0], 48000, 1, 19)), r = t13::db(rmsSr(a[1], 48000, 1, 19));
      MESSAGE(sp << "x, R = -L: L " << l - inDb << " dB, R " << r - inDb << " dB; corr mean " << sa.meanCorr
                 << " min " << sa.minCorr << " (R = L: " << sb.meanCorr << ")");
      CHECK(sa.meanCorr > 0.99);
      CHECK(sa.meanCorr == doctest::Approx(sb.meanCorr).epsilon(1e-9));
      CHECK(std::fabs(l - inDb) < 0.25);  // the LFO's own cycles differ over the two spans (the mono sum: -1.1 dB)
      CHECK(std::fabs(r - inDb) < 0.25);
      CHECK(rigtest::maxAbsDiff(a[0], b[0]) == 0.0);  // the same positions as for L alone
      double sum = 0;
      for (std::size_t i = 0; i < a[0].size(); ++i)
        sum = std::max(sum, std::fabs(static_cast<double>(a[0][i]) + a[1][i]));
      CHECK(sum == 0.0);  // R stays -L
    }
  }

  TEST_CASE("review M7: the refine is centred on the coarse match: a looped noise splices exactly in step") {
    // a noise burst of 997 frames repeated (different in each channel): it matches itself only at whole periods, and
    // there exactly (corr 1); a frame off is uncorrelated. The coarse search's box averages place the match within
    // +-2 frames and the +-4 refine finds it; a refine window off-centre by the template's grid (up to 3 frames)
    // misses it at some hops
    constexpr std::size_t kP = 997;
    std::vector<float> in[2];
    rig::Mulberry32 rng(11);
    for (std::vector<float> &v : in) {
      std::vector<float> burst(kP);
      for (float &x : burst) x = static_cast<float>(0.4 * (rng.next() - 0.5));
      v.resize(10 * 48000);
      for (std::size_t i = 0; i < v.size(); ++i) v[i] = burst[i % kP];
    }
    for (double sp : {0.5, 0.73, 1.37, 2.0}) {
      std::vector<float> out[2];
      dp::PadStretchStats st;
      REQUIRE(dp::padStretch(in, sp, 48000, 4 * 48000, out, {}, &st));
      MESSAGE("looped noise at " << sp << "x: corr mean " << st.meanCorr << ", min " << st.minCorr);
      CHECK(st.minCorr > 0.9999);
    }
  }

  TEST_CASE("the seams stay clean at 0.5x: 120 s held (the drone_pad hold figures), no audio-thread allocation") {
    holdAt(0.5);
  }

  TEST_CASE("the seams stay clean at 2x: 120 s held (the drone_pad hold figures), no audio-thread allocation") {
    holdAt(2);
  }

  TEST_CASE("1x is bit-identical: padSpeed 1 (or absent, null, 1.0004) renders exactly what D62 renders") {
    Pack &pk = pack();
    std::vector<float> ref[2];
    for (const char *sp : {"", R"("padSpeed":1)", R"("padSpeed":null)", R"("padSpeed":1.0004)", R"("padSpeed":"x")"}) {
      t13::Eng e(true, kSr, kApp, pk.manifest());
      droneConfig(e, padCfg(kTestPad, std::string(R"("gain":1,"fade":1)") + (*sp ? "," : "") + sp), 0);
      droneKey(e, 7, false, 0);
      e.until(15);
      auto *s = service(e);
      REQUIRE(s->core()->lastPadBake());
      CHECK(s->core()->lastPadBake()->stretch.empty());  // no stretch at all
      CHECK(s->core()->padSpeed() == 1);
      CHECK_FALSE(rigtest::contains(s->stateJson(), "padSpeed"));
      if (ref[0].empty()) {
        ref[0] = e.L;
        ref[1] = e.R;
        continue;
      }
      CHECK_MESSAGE(rigtest::maxAbsDiff(e.L, ref[0]) == 0.0, sp);
      CHECK_MESSAGE(rigtest::maxAbsDiff(e.R, ref[1]) == 0.0, sp);
    }
    // the bake itself: a request at 1 is D62's
    dp::PadBakeRequest req;
    req.sampleRate = kSr;
    req.notes = {{48, 48, pk.note("C3"), {}}, {60, 60, pk.note("C4"), {}}};
    const dp::PadBakeResult a = dp::bakePadLoop(req, nullptr);
    req.speed = 1.0;
    const dp::PadBakeResult b = dp::bakePadLoop(req, nullptr);
    REQUIRE((a.buffer && b.buffer));
    for (std::size_t k = 0; k < 2; ++k)
      for (int c = 0; c < 2; ++c) CHECK(a.buffer->parts[k]->data[c] == b.buffer->parts[k]->data[c]);
  }

  TEST_CASE("a speed change mid-hold re-bakes and glides over drone.fade (no hard cut, no click, no gap); cached") {
    Pack &pk = pack();
    t13::Eng e(true, kSr, kApp, pk.manifest());
    droneConfig(e, padCfg(kTestPad, R"("gain":1,"fade":3)"), 0);
    droneKey(e, 0, false, 0);
    auto *s = service(e);
    e.until(8);
    CHECK(s->core()->lastPadBake()->speed == 1);
    droneConfig(e, R"({"padSpeed":2})", 8);
    CHECK(s->core()->padSpeed() == 2);
    CHECK(s->core()->lastPadBake()->speed == 2);
    CHECK(rigtest::contains(s->stateJson(), R"("padSpeed":2)"));
    e.until(8.05);
    CHECK(audible(*s, 1e-4).size() == 2);  // the 1x loop keeps playing (no restart) while the 2x loop comes in
    e.until(16);
    CHECK(audible(*s).size() == 1);
    CHECK(s->core()->hardCuts() == 0);
    const std::vector<float> d = mono(e);
    CHECK_MESSAGE(rigtest::clicks(d, kSr, 4, 16).empty(), clickList(d, 4, 16));
    const double dip = t13::minWindowDb(d, 8, 11.5);
    const double steady = std::min(t13::minWindowDb(d, 4, 8), t13::minWindowDb(d, 12, 16));
    const double before = stereoDb(e, 5, 8), after = stereoDb(e, 12, 16);
    MESSAGE("1x -> 2x over 3 s: " << before << " dB before, " << after << " after; lowest 50 ms " << dip
                                  << " in the glide, " << steady << " held");
    CHECK(dip > steady - 3);  // the same notes at another phase, as a key change's shared note
    CHECK(std::fabs(after - before) < 1);
    // back to 1x: the cached 1x bake (the speed is in the cache key), gliding again
    droneConfig(e, R"({"padSpeed":1})", 16);
    CHECK(s->core()->lastPadBake()->speed == 2);  // no new bake
    CHECK_FALSE(rigtest::contains(s->stateJson(), "padSpeed"));
    e.until(24);
    CHECK(audible(*s).size() == 1);
    CHECK(s->core()->hardCuts() == 0);
    const std::vector<float> d2 = mono(e);
    CHECK_MESSAGE(rigtest::clicks(d2, kSr, 16, 24).empty(), clickList(d2, 16, 24));
    // the same speed again: nothing happens
    const std::size_t pool = s->core()->pool().size();
    droneConfig(e, R"({"padSpeed":1})", 24);
    e.until(24.05);
    CHECK(audible(*s, 1e-4).size() == 1);
    CHECK(s->core()->pool().size() == pool);
  }

  TEST_CASE("skeptic S1: a pad that fell back at one speed bakes again at the next (1x -> 2x -> 1x, and a drag)") {
    MidPack &mp = midPack();
    {  // the pack does what it says: its C4 is long enough at 1x .. 1.4x, too short at 1.8x and 2x
      dp::PadBakeRequest req;
      req.sampleRate = kSr;
      req.notes = {{60, 48, mp.note(), {}}};
      for (double sp : {1.0, 1.2, 1.3, 1.4, 1.8, 2.0}) {
        req.speed = sp;
        const dp::PadParts pp = dp::padParts(req, nullptr);
        if (sp < 1.6) CHECK_MESSAGE(pp.error.empty(), sp << ": " << pp.error);
        else CHECK_MESSAGE(rigtest::contains(pp.error, "too short"), sp << ": " << pp.error);
      }
    }
    const char *mid = R"({"type":"sampler","id":"user:mid-pad"})";
    t13::Eng e(true, kSr, kApp, mp.manifest());
    droneConfig(e, padCfg(mid, R"("gain":1,"fade":2)"), 0);
    droneKey(e, 0, false, 0);
    auto *s = service(e);
    e.until(8);
    CHECK(s->core()->effectiveMode() == "pad");
    droneConfig(e, R"({"padSpeed":2})", 8);  // too short at 2x: the synth drone takes over, gliding
    CHECK(s->core()->effectiveMode() == "synth");
    CHECK(rigtest::contains(allMsgs(e), "too short"));
    e.until(14);
    CHECK(audible(*s, 1e-4).empty());
    droneConfig(e, R"({"padSpeed":1})", 14);  // back to 1x: the pad again (the cached 1x bake), gliding
    CHECK(s->core()->effectiveMode() == "pad");
    e.until(22);
    CHECK(audible(*s).size() == 1);
    CHECK(s->core()->hardCuts() == 0);
    // the drone_pad suite's checks for a synth <-> pad glide (the synth drone's own patches trip the click detector,
    // so it is checked at the glide ends, and the pad held alone throughout)
    const std::vector<float> d = mono(e);
    const double steady =
        std::min({t13::minWindowDb(d, 4, 8), t13::minWindowDb(d, 11, 14), t13::minWindowDb(d, 17, 22)});
    CHECK(t13::minWindowDb(d, 8, 11) > steady - 3);  // no gap
    CHECK(t13::minWindowDb(d, 14, 17) > steady - 3);
    CHECK(clicksAt(d, 7, 17, {8, 10, 14, 16}).empty());
    CHECK_MESSAGE(rigtest::clicks(d, kSr, 16.5, 22).empty(), clickList(d, 16.5, 22));  // the pad alone
    // a drag across the edge: 1.4 (pad), 2 and 1.8 (too short: the synth drone), 1.3 and 1.2 (the pad again)
    double at = 22;
    for (double sp : {1.4, 2.0, 1.8, 1.3, 1.2}) {
      char c[32];
      std::snprintf(c, sizeof c, R"({"padSpeed":%.1f})", sp);
      droneConfig(e, c, at);
      CHECK_MESSAGE(s->core()->effectiveMode() == std::string(sp < 1.6 ? "pad" : "synth"), sp);
      at += 0.25;
      e.until(at);
    }
    e.until(32);
    CHECK(s->core()->effectiveMode() == "pad");
    REQUIRE(s->core()->lastPadBake());
    CHECK(s->core()->lastPadBake()->speed == 1.2);
    CHECK(audible(*s).size() == 1);
    CHECK(s->core()->hardCuts() == 0);
    const std::vector<float> d2 = mono(e);
    CHECK(t13::minWindowDb(d2, 22, 25.5) > steady - 3);
    CHECK_MESSAGE(rigtest::clicks(d2, kSr, 25.5, 32).empty(), clickList(d2, 25.5, 32));  // the pad alone
    // the instrument removed while fallen back: the synth drone, and a speed change then keeps it
    droneConfig(e, R"({"padSpeed":2})", 32);
    CHECK(s->core()->effectiveMode() == "synth");
    droneConfig(e, R"({"instrument":null})", 33);
    CHECK(s->core()->effectiveMode() == "synth");
    const std::size_t layers = s->core()->layerCount();
    droneConfig(e, R"({"padSpeed":1})", 34);  // no restart (it would glide the synth drone into itself)
    CHECK(s->core()->layerCount() == layers);
    CHECK(s->core()->effectiveMode() == "synth");
    e.until(38);
    CHECK(audible(*s, 1e-4).empty());
    // R2-1: the pad back while the synth drone still glides out (its layer fading), then too short again: that
    // fading layer is not a synth drone that holds, so the fallback glides in a new one and the pad goes
    droneConfig(e, padCfg(mid, ""), 38);
    CHECK(s->core()->effectiveMode() == "pad");
    e.until(38.5);
    const std::size_t layers2 = s->core()->layerCount();
    droneConfig(e, R"({"padSpeed":2})", 38.5);
    CHECK(s->core()->effectiveMode() == "synth");
    CHECK(s->core()->layerCount() == layers2 + 1);
    e.until(42);
    CHECK(audible(*s, 1e-4).empty());
    CHECK(s->core()->hardCuts() == 0);
  }

  TEST_CASE("skeptic R2-1: a pad that fails at every speed keeps its synth drone through Speed moves (no glide)") {
    // a missing file never bakes again on a speed change (R2-1 a); a body too short at every speed bakes again and
    // fails again, and the synth drone that took over plays on untouched (R2-1 b). Each against the same fallback
    // held without a speed change: the 1 s windows within 1 dB (before the fix: -3.5 to -4.8 dB at each move)
    Pack &pk = pack();
    for (const char *id : {"missing-pad", "short-pad"}) {
      std::vector<float> ctl;
      for (int run = 0; run < 3; ++run) {  // the control; 2x then 0.8x; a 10-step drag then 0.8x
        t13::Eng e(true, kSr, kApp, pk.manifest());
        const std::string ref = std::string(R"({"type":"sampler","id":"user:)") + id + "\"}";
        droneConfig(e, padCfg(ref.c_str(), R"("gain":1,"fade":2)"), 0);
        droneKey(e, 0, false, 0);
        auto *s = service(e);
        e.until(8);
        REQUIRE(s->core()->effectiveMode() == "synth");
        REQUIRE(s->core()->lastPadBake());
        const std::size_t layers = s->core()->layerCount();
        std::vector<std::pair<double, double>> moves;  // (when, speed)
        if (run == 1) moves = {{10, 2}, {16, 0.8}};
        if (run == 2) {
          for (int k = 1; k <= 10; ++k) moves.push_back({10 + 0.05 * k, 1 + 0.1 * k});
          moves.push_back({16, 0.8});
        }
        for (const auto &[at, sp] : moves) {
          e.until(at);
          char c[40];
          std::snprintf(c, sizeof c, R"({"padSpeed":%.2f})", sp);
          droneConfig(e, c, at);
          CHECK_MESSAGE(s->core()->effectiveMode() == "synth", std::string(id) << " at " << sp);
          // no new synth layer, no glide
          CHECK_MESSAGE(s->core()->layerCount() == layers, std::string(id) << " at " << sp);
        }
        e.until(24);
        const dp::PadBakeResult &bk = *s->core()->lastPadBake();
        const std::vector<float> d = mono(e);
        CHECK(s->core()->hardCuts() == 0);
        CHECK(audible(*s, 1e-4).empty());
        if (run == 0) {
          ctl = d;
          CHECK(bk.speed == 1);
          // another key is not the synth drone that sounds: its fallback glides to the synth drone in that key
          droneKey(e, 2, false, 24);
          CHECK(s->core()->effectiveMode() == "synth");
          CHECK(s->core()->layerCount() == layers + 1);
          continue;
        }
        // R2-1 (a): the missing pad's last bake is still the one at 1x; the short pad baked again at the last speed
        CHECK_MESSAGE(bk.speed == (std::string(id) == "missing-pad" ? 1 : 0.8), std::string(id) << ": " << bk.speed);
        double worst = 0;
        for (double t = 8; t + 1 <= 24; t += 0.5)
          worst = std::max(worst, std::fabs(t13::db(t13::rms(d, t, t + 1)) - t13::db(t13::rms(ctl, t, t + 1))));
        // skeptic R3-N6: one std::string label (a bare const char * streams into doctest's message as a pointer; so
        // `std::string(id)` above too); the parentheses keep `+` from binding after MESSAGE's own `mb *`
        MESSAGE((std::string(id) + (run == 1 ? ", 2x then 0.8x" : ", a 10-step drag then 0.8x"))
                                << ": 1 s windows within " << worst << " dB of the control; max sample difference "
                                << rigtest::maxAbsDiff(d, ctl));
        CHECK(worst < 1);
      }
    }
  }

  TEST_CASE("skeptic P7 (2.0.2): a frozen fallback holds through a failed retry at a new Speed; a thaw reopens sends") {
    // low resource froze the short pad's fallback into a loop; a Speed move retries the bake, which fails again: the
    // loop plays on (before the fix: glided out under a new live synth layer, 1 s windows -0.7 .. -3.0 dB). Against
    // the same run with no move
    Pack &pk = pack();
    const char *ref = R"({"type":"sampler","id":"user:short-pad"})";
    std::vector<float> ctl;
    for (int run = 0; run < 2; ++run) {
      t13::Eng e(true, kSr, kApp, pk.manifest());
      droneConfig(e, R"({"__freezeOptions":{"loopSec":4,"prerollSec":3.5,"realtime":true}})", 0);
      droneConfig(e, padCfg(ref, R"("gain":1,"fade":2)"), 0);
      droneKey(e, 0, false, 0);
      auto *s = service(e);
      auto *u = const_cast<dp::DroneUnit *>(s->unitForTests());
      e.until(4);
      REQUIRE(s->core()->effectiveMode() == "synth");
      e.call(R"({"v":1,"op":"config","id":5,"lowResource":true})");
      double t = 4;
      while (t < 30 && !(s->core()->frozen() && s->core()->layerCount() == 0)) e.until(t += 0.1);
      REQUIRE(s->core()->frozen());
      e.until(t = std::ceil(t) + 2);
      const double tm = t;
      const unsigned renders = s->core()->renders();
      if (run == 1) {
        droneConfig(e, R"({"padSpeed":2})", tm);
        REQUIRE(s->core()->lastPadBake());
        CHECK(s->core()->lastPadBake()->speed == 2);  // the retry ran (and failed)
      }
      CHECK(s->core()->effectiveMode() == "synth");
      CHECK(s->core()->frozen());
      CHECK(s->core()->layerCount() == 0);
      e.until(t += 6);
      CHECK(s->core()->frozen());
      CHECK(s->core()->layerCount() == 0);
      CHECK(s->core()->renders() == renders);
      CHECK(u->param(rig::kDroneSendGate)->intrinsic() == doctest::Approx(0).epsilon(1e-6));
      const std::vector<float> d = mono(e);
      if (run == 0) {
        ctl = d;
      } else {
        double worst = 0;
        for (double w = tm - 1; w + 1 <= t; w += 0.5)
          worst = std::max(worst, std::fabs(t13::db(t13::rms(d, w, w + 1)) - t13::db(t13::rms(ctl, w, w + 1))));
        MESSAGE("frozen fallback, 2x at " << tm << " s: 1 s windows within " << worst << " dB of the control");
        CHECK(worst < 1);
      }
      // low resource off: the thaw brings the live synth with its reverb send (sendMuted_ set again by the hold)
      e.call(R"({"v":1,"op":"config","id":6,"lowResource":false})");
      e.until(t += 5);
      CHECK_FALSE(s->core()->frozen());
      CHECK(s->core()->layerCount() == 1);
      CHECK(u->param(rig::kDroneSendGate)->intrinsic() == doctest::Approx(0.4).epsilon(1e-6));
      CHECK(s->core()->hardCuts() == 0);
    }
  }

  TEST_CASE("skeptic R3-N1 (2.0.2): chord follow on the fallback holds through a failed retry at a new Speed") {
    // the fallback synth follows C E G; a Speed move retries and fails: the follow voices play on (before the fix:
    // faded out for the static drone, 1 s windows -0.6 .. -3.1 dB). A key change still brings the static drone in
    // the new key, as on the synth drone
    Pack &pk = pack();
    const char *ref = R"({"type":"sampler","id":"user:short-pad"})";
    std::vector<float> ctl;
    for (int run = 0; run < 2; ++run) {
      t13::Eng e(true, kSr, kApp, pk.manifest());
      droneConfig(e, padCfg(ref, R"("gain":1,"fade":2,"chordFollow":true)"), 0);
      droneKey(e, 0, false, 0);
      auto *s = service(e);
      e.until(4);
      REQUIRE(s->core()->effectiveMode() == "synth");
      s->droneNotesChanged({48}, 4.5);
      s->droneNotesChanged({48, 52}, 4.5);
      s->droneNotesChanged({48, 52, 55}, 4.5);
      e.until(10);
      REQUIRE(s->core()->followCount() == 4);
      const std::size_t layers = s->core()->layerCount();
      if (run == 1) {
        droneConfig(e, R"({"padSpeed":2})", 10);
        REQUIRE(s->core()->lastPadBake());
        CHECK(s->core()->lastPadBake()->speed == 2);
      }
      CHECK(s->core()->effectiveMode() == "synth");
      CHECK(s->core()->followCount() == 4);
      CHECK(s->core()->layerCount() == layers);
      e.until(16);
      CHECK(s->core()->followCount() == 4);
      const std::vector<float> d = mono(e);
      if (run == 0) {
        ctl = d;
      } else {
        double worst = 0;
        for (double w = 9; w + 1 <= 16; w += 0.5)
          worst = std::max(worst, std::fabs(t13::db(t13::rms(d, w, w + 1)) - t13::db(t13::rms(ctl, w, w + 1))));
        MESSAGE("chord follow on the fallback, 2x at 10 s: 1 s windows within " << worst << " dB of the control");
        CHECK(worst < 1);
      }
      // another key: the follow voices started in C, so the fallback glides to the static drone in D
      droneKey(e, 2, false, 16);
      CHECK(s->core()->effectiveMode() == "synth");
      CHECK(s->core()->followCount() == 0);
      CHECK(s->core()->layerCount() == layers + 1);
      e.until(20);
      CHECK(s->core()->hardCuts() == 0);
    }
  }

  TEST_CASE("stale bakes are dropped: 1x -> 2x -> 0.5x in flight ends on 0.5x alone; superseded bakes stop") {
    for (int keepGen = 0; keepGen < 2; ++keepGen) {
      Deferred x(keepGen != 0);
      x.d->setKey(0, false, NAN, 0);
      x.h.runBakes();
      x.run(4);
      for (double sp : {2.0, 0.5}) {
        dp::DroneCore::Config c;
        c.padSpeed = sp;
        x.d->configure(c, x.h.now());
        x.run(x.h.now() + 0.01);
      }
      CHECK(x.h.queue.size() == 2);  // both in flight
      x.h.runBakes();
      x.run(10);
      const auto b = x.busy();
      MESSAGE(std::string(keepGen ? "worker's own check" : "control thread only")
              << ": busy " << joined(b) << "; superseded " << x.h.superseded);
      REQUIRE(b.size() == 1);
      CHECK(x.playing() == 1);
      REQUIRE(x.d->lastPadBake());
      CHECK(x.d->lastPadBake()->speed == 0.5);  // a stale result never reaches lastPadBake (seq check first)
      CHECK(x.h.speeds == std::vector<double>{1, 2, 0.5});
      CHECK(x.d->hardCuts() == 0);
      CHECK(x.h.superseded == (keepGen ? 1 : 0));  // the 2x bake stops before its files
      CHECK(x.h.warnings.empty());
    }
    {  // a speed change while the drone is off, or on the synth drone, or with no instrument, starts no bake
      Deferred x(true, true);  // live: the synth drone, no instrument
      x.d->setKey(0, false, NAN, 0);
      x.run(2);
      dp::DroneCore::Config c;
      c.padSpeed = 2;
      x.d->configure(c, x.h.now());
      x.run(3);
      CHECK(x.h.queue.empty());
      CHECK(x.d->effectiveMode() == "synth");
      // then the instrument: one bake, at 2x
      dp::DroneCore::Config ci;
      ci.instrument = dp::PadRef{"sampler", "p"};
      x.d->configure(ci, x.h.now());
      REQUIRE(x.h.queue.size() == 1);
      CHECK(x.h.speeds.back() == 2);
    }
  }

  TEST_CASE("drone.configure padSpeed: clamped, null / not a number = 1, absent keeps it; stateJson; the synth drone") {
    Pack &pk = pack();
    t13::Eng e(true, kSr, kApp, pk.manifest());
    auto *s = service(e);
    droneConfig(e, R"({"mode":"synth","padSpeed":1.5})", 0);
    CHECK(s->core()->padSpeed() == 1.5);
    CHECK(rigtest::contains(s->stateJson(), R"("padSpeed":1.5)"));
    droneConfig(e, R"({"gain":0.4})", 0);  // absent: kept
    CHECK(s->core()->padSpeed() == 1.5);
    droneConfig(e, R"({"padSpeed":9})", 0);
    CHECK(s->core()->padSpeed() == 2);
    droneConfig(e, R"({"padSpeed":0.01})", 0);
    CHECK(s->core()->padSpeed() == 0.5);
    droneConfig(e, R"({"padSpeed":null})", 0);
    CHECK(s->core()->padSpeed() == 1);
    droneConfig(e, R"({"padSpeed":0.75})", 0);
    droneConfig(e, R"({"padSpeed":"fast"})", 0);
    CHECK(s->core()->padSpeed() == 1);
    droneConfig(e, R"({"padSpeed":true})", 0);
    CHECK(s->core()->padSpeed() == 1);
    // the synth drone ignores it: a render with speed changes is the render without them, sample for sample
    std::vector<float> ref;
    for (int withSpeed = 0; withSpeed < 2; ++withSpeed) {
      t13::Eng f(true, kSr, kApp, pk.manifest());
      droneConfig(f, R"({"mode":"synth","gain":1,"fade":1})", 0);
      droneKey(f, 2, false, 0);
      f.until(4);
      if (withSpeed) droneConfig(f, R"({"padSpeed":2})", 4);
      f.until(6);
      if (withSpeed) droneConfig(f, R"({"padSpeed":0.5})", 6);
      f.until(10);
      CHECK(service(f)->core()->effectiveMode() == "synth");
      if (!withSpeed)
        ref = f.L;
      else
        CHECK(rigtest::maxAbsDiff(f.L, ref) == 0.0);
    }
  }

  TEST_CASE("a rebuilt drone unit (a rate change re-attaches it) keeps padSpeed and bakes at it") {
    Pack &pk = pack();
    t13::Eng e(true, kSr, kApp, pk.manifest());
    droneConfig(e, speedCfg(1.5, R"("gain":1,"fade":1)"), 0);
    droneKey(e, 2, false, 0);
    e.until(3);
    const dp::DroneCore *before = service(e)->core();
    REQUIRE(before->lastPadBake());
    CHECK(before->lastPadBake()->speed == 1.5);
    REQUIRE(e.model().attachUnit(rig::UnitSlot::Drone, "drone", 3));
    e.until(8);
    auto *s = service(e);
    REQUIRE(s->core() != before);  // a new core, the old one's song state re-applied (buildUnit)
    CHECK(s->core()->padSpeed() == 1.5);
    CHECK(s->core()->effectiveMode() == "pad");
    REQUIRE(s->core()->lastPadBake());
    CHECK(s->core()->lastPadBake()->speed == 1.5);
    CHECK(rigtest::contains(s->stateJson(), R"("padSpeed":1.5)"));
  }

  TEST_CASE("the six built-in synth pads at 0.5x and 2x: rendered longer or shorter, stretched, seamless") {
    for (const char *id : {"warm-pad", "glass-pad", "strings", "supersaw-pad", "juno-pad", "shimmer-pad"})
      for (double sp : {0.5, 1.0, 2.0}) {
        dp::PadInst inst;
        inst.type = "synth";
        inst.id = inst.synthId = id;
        dp::PadBakeRequest req;
        req.sampleRate = 48000;
        req.notes = dp::padNotes(inst, {50, 57, 62});
        req.synthId = id;
        req.speed = sp;
        const dp::PadBakeResult r = dp::bakePadLoop(req, nullptr);
        REQUIRE(r.buffer);
        CHECK_MESSAGE(r.seamOk, std::string(id) << " " << sp);
        REQUIRE(r.loops.size() == 3);
        double minCorr = 1, worstErr = 0, minLoop = 1e9;
        for (const dp::PadNoteLoop &l : r.loops) {
          minCorr = std::min(minCorr, l.corr);
          worstErr = std::max(worstErr, std::fabs(l.seamErrDb));
          minLoop = std::min(minLoop, l.loopSec);
          CHECK(l.loopSec >= 10 - 1e-9);  // the render covered (loop + seam) x speed: the longest loops are searched
          CHECK(l.seamOk);
        }
        MESSAGE(std::string(id) << " key D at " << sp << "x: loops >= " << minLoop << " s, corr >= " << minCorr
                                << ", |seam error| <= " << worstErr << " dB; bake " << r.renderMs << " ms (render "
                                << dp::padSynthSec(sp, dp::kPadLoopSec, dp::kPadSeamSec, 48000)
                                << " s a note); a note while "
                                << "stretching " << r.peakStretchSamples * 4 / 1048576.0 << " MiB; the set "
                                << r.buffer->sb.bytes / 1048576.0 << " MiB");
      }
  }

  // review M3: chorus-heavy synth pads are where WSOLA is weakest: drone_pad's synth-pad hold (ruling 1) at 0.5x and
  // 2x, with its click rate against the synth's own note and its level against the synth drone; the two
  // coverage-bound extremes wrap by wrap against equal-coverage controls, as holdAt
  TEST_CASE("review M3: stretched built-in synth pads hold as drones at 0.5x and 2x (Strings, Supersaw, Warm)") {
    // skeptic S2: each pad is also held at 1x in the same way, and that run is the reference for the click rate, the
    // glide's ends and the glide's shape; the pad's own gain is read directly (its loops' level wander cannot hide a
    // fade there), the acoustic early / late figure stays as a backstop
    Pack &pk = pack();
    for (const char *id : {"strings", "supersaw-pad", "warm-pad"}) {
      std::vector<float> raw[2];
      std::string err;
      REQUIRE(dp::padRenderSynthNote(id, 50, kSr, 1, 20, raw, &err));
      const double rawRate = static_cast<double>(rigtest::clicks(raw[0], kSr, 2, 20).size()) / 18;
      double rate1x = 0, mid1x = 0;
      std::size_t ends1x = 0;
      for (double sp : {1.0, 0.5, 2.0}) {
        t13::Eng e(true, kSr, kApp, pk.manifest());
        droneConfig(e, R"({"mode":"synth","gain":1,"fade":2})", 0);
        droneKey(e, 2, false, 0);
        e.until(8);
        auto *s = service(e);
        const std::string ref = std::string(R"({"type":"synth","id":")") + id + R"("})";
        char sb[48];
        std::snprintf(sb, sizeof sb, "\"padSpeed\":%.3f", sp);
        droneConfig(e, padCfg(ref.c_str(), sb), 8);
        const std::string warns = allMsgs(e);
        CHECK_MESSAGE(s->core()->effectiveMode() == "pad", id);
        CHECK_MESSAGE(!rigtest::contains(warns, "synth drone"), std::string(id) << ": " << warns);
        REQUIRE(s->core()->lastPadBake());
        const dp::PadBakeResult bk = *s->core()->lastPadBake();
        CHECK(bk.speed == sp);
        CHECK_MESSAGE(bk.seamOk, id);
        REQUIRE(bk.loops.size() == 3);
        const long alloc0 = rigtest::g_rtAllocs;
        e.until(9);  // half way through the glide: the incoming loop's gain (equal power from 0 to 1)
        const std::vector<double> gm = padGains(*s);
        REQUIRE(gm.size() == 1);
        double gainOff = 0;  // the loop's gain from the glide's end to 70 s: 1 throughout
        for (double t = 10.5; t <= 70; t += 0.5) {
          e.until(t);
          const std::vector<double> g = padGains(*s);
          REQUIRE(g.size() == 1);
          gainOff = std::max(gainOff, std::fabs(g[0] - 1));
        }
        CHECK(rigtest::g_rtAllocs == alloc0);
        const std::vector<float> d = mono(e);
        const double synthDb = stereoDb(e, 4, 8), padDb = stereoDb(e, 12, 70);
        const HoldFigures h = holdFigures(d, bk.loops, 8, 12, 70);
        const double early = t13::db(t13::rms(d, 12, 30)), late = t13::db(t13::rms(d, 52, 70));
        const double d3 = bandMag(d, 40, 50, 146.83), a3 = bandMag(d, 40, 50, 220.0);
        const double off = bandMag(d, 40, 50, 155.56);
        const double loopRate = static_cast<double>(rigtest::clicks(d, kSr, 12, 70).size()) / 58;
        std::size_t ends = 0;  // detector hits within 20 ms of the glide's start and end
        for (const auto &c : rigtest::clicks(d, kSr, 7, 12))
          ends += std::fabs(c.t - 8) <= 0.02 || std::fabs(c.t - 10) <= 0.02;
        const double steady = std::min(t13::minWindowDb(d, 4, 8), t13::minWindowDb(d, 12, 70));
        const double gap = t13::minWindowDb(d, 7.5, 10.5);
        const WrapFigures at = wrapFigures(d, bk.loops, 8, 12, 70, 0);
        WrapFigures ctl;
        for (int k = 1; k <= 9; ++k) {
          const WrapFigures w = wrapFigures(d, bk.loops, 8, 12, 70, 0.1 * k);
          ctl.step = std::max(ctl.step, w.step);
          ctl.low = std::min(ctl.low, w.low);
        }
        std::string corr;
        for (const dp::PadStretchStats &x : bk.stretch) corr += std::to_string(x.meanCorr).substr(0, 5) + " ";
        MESSAGE(std::string(id) << " at " << sp << "x: " << h.str() << "; wraps: step " << at.step << " (controls "
                                << ctl.step << "), low " << at.low << " (controls " << ctl.low << "); pad "
                                << padDb - synthDb << " dB against the synth drone; 12-30 s " << early
                                << ", 52-70 s " << late << " dB; gain half way " << gm[0]
                                << ", after the glide off 1 by " << gainOff << "; lowest 50 ms in the glide "
                                << gap - steady << " dB against held; "
                                << "click hits " << loopRate << " /s held (1x " << rate1x << ", the synth's own D3 "
                                << rawRate << "), " << ends << " at the glide's ends (1x " << ends1x
                                << "); stretch corr " << corr << "; bake " << bk.renderMs << " ms");
        CHECK(gainOff < 0.01);  // 0.09 dB: no fade at all, whatever the loops' level does
        CHECK(gap > steady - 3);  // no gap in the glide (drone_pad's bound)
        CHECK(h.wraps >= 3);
        CHECK(at.step <= ctl.step + 0.5);
        CHECK(at.low > ctl.low - 3);
        CHECK(std::fabs(h.seamVsBody) < 1);
        // the backstop: the loops repeat exactly, so the level only wanders with the three notes' loops (Supersaw at
        // 0.5x: 12-30 s against 52-70 s 1.02 dB, a +-0.65 dB wander of about a minute, N5)
        CHECK(std::fabs(late - early) < 1.5);
        CHECK(std::fabs(padDb - synthDb) < 1.5);
        CHECK(d3 > 10 * off);
        CHECK(a3 > 10 * off);
        CHECK(s->core()->hardCuts() == 0);
        CHECK(audible(*s).size() == 1);
        if (sp == 1) {
          rate1x = loopRate;
          mid1x = gm[0];
          ends1x = ends;
          continue;
        }
        // against the same pad at 1x: the stretch adds no clicks of its own (Strings trips the detector ~16 times a
        // second held at 1x, ~100 in its raw note: the raw note is no reference for the stretch)
        CHECK(loopRate <= rate1x * 1.25 + 1);
        // the glide's ends: the hits two 40 ms windows would hold by chance at the 1x held rate (Poisson, mean + two
        // standard deviations), no more
        const double lambda = rate1x * 0.08;
        const double endsMax = std::max(static_cast<double>(ends1x), lambda + 2 * std::sqrt(lambda));
        CHECK_MESSAGE(static_cast<double>(ends) <= endsMax, clicksAt(d, 7, 12, {8, 10}));
        CHECK(std::fabs(gm[0] - mid1x) < 0.01);  // the glide's shape is 1x's
      }
    }
  }


  TEST_CASE("measurements: bake time and memory at 0.5x, 1x and 2x (generated pad, key C and D)") {
    Pack &pk = pack();
    dp::PadInst in;
    in.type = "sampler";
    in.id = "user:test-pad";
    const char *names[] = {"C2", "Gb2", "C3", "Gb3", "C4", "Gb4", "C5"};
    dp::PadInst::Layer layer;
    for (int i = 0; i < 7; ++i) layer.samples.push_back({36 + 6 * i, pk.note(names[i])});
    in.layers.push_back(layer);
    for (double sp : {0.5, 1.0, 2.0})
      for (int pc : {0, 2}) {
        dp::PadBakeRequest req;
        req.sampleRate = 48000;
        req.notes = dp::padNotes(in, dp::staticVoicing(pc, 0.8));
        req.speed = sp;
        double ms = 1e9;
        dp::PadBakeResult r;
        for (int rep = 0; rep < 3; ++rep) {
          r = dp::bakePadLoop(req, nullptr);
          ms = std::min(ms, r.renderMs);
        }
        const dp::PadParts pp = dp::padParts(req, nullptr);
        REQUIRE(r.buffer);
        CHECK(r.seamOk);
        std::string loops;
        for (const dp::PadNoteLoop &l : r.loops) loops += std::to_string(l.loopSec).substr(0, 5) + " ";
        MESSAGE("generated pad, key " << pc << " (4 notes, 26 s files) at " << sp << "x: bake " << ms
                                      << " ms (best of 3); sources held at most " << pp.peakSrcSamples * 4 / 1048576.0
                                      << " MiB; a note while stretching " << pp.peakStretchSamples * 4 / 1048576.0
                                      << " MiB; the set " << r.buffer->sb.bytes / 1048576.0 << " MiB; loops " << loops
                                      << "s");
      }
  }

  // RIG_DRONEPAD_REAL (the DRONEPAD lane's WAV copies of converted pads, outside the repo): each pad at 0.5x, 1x and
  // 2x, key D: the bake (seams, time, memory) and a minute held in the engine (the drone_pad hold figures).
  // RIG_DRONESPEED_AUDITION=<out dir> also writes 40 s of each audition case (<RIG_DRONEPAD_REAL>/audition.txt, the
  // DRONEPAD list) at 0.5x and 2x. Personal content: nothing of it is in the repo, and no pad is named here.
  TEST_CASE("measurements: real converted pads at 0.5x and 2x (RIG_DRONEPAD_REAL; skipped when unset)") {
    const char *dir = std::getenv("RIG_DRONEPAD_REAL");
    if (!dir || !*dir) {
      MESSAGE("RIG_DRONEPAD_REAL not set: skipped");
      return;
    }
    const std::string manifest = std::string(dir) + "/manifest.json";
    t13::Eng e(true, 48000, kApp, manifest);
    auto *s = service(e);
    auto *cs = dynamic_cast<rig::samples::CacheServiceImpl *>(e.model().service(rig::CacheService::kName));
    REQUIRE(cs);
    for (double sp : {0.5, 1.0, 2.0}) {
      double maxMs = 0, maxStretchMiB = 0, maxSrcMiB = 0, worstStep = -1e9, worstMin = 1e9, worstMean = 0;
      double minCorr = 1, minLoop = 1e9;
      unsigned keys = 0, notOk = 0, pads = 0, held = 0, beatsAll = 0;
      double excess = 0;
      for (const std::string &id : cs->registry().userOrder()) {
        const auto inst = s->padInstrument("sampler", id);
        REQUIRE(inst);
        ++pads;
        for (int pc = 0; pc < 12; ++pc) {
          dp::PadBakeRequest req;
          req.sampleRate = 48000;
          req.notes = dp::padNotes(*inst, dp::staticVoicing(pc, 0.5));
          req.speed = sp;
          const dp::PadBakeResult r = dp::bakePadLoop(req, nullptr);
          const dp::PadParts pp = dp::padParts(req, nullptr);
          if (!r.buffer) {
            std::printf("REALSPEED pad %u key %d at %.1fx: %s\n", pads, pc, sp, r.error.c_str());
            continue;
          }
          ++keys;
          notOk += r.seamOk ? 0 : 1;
          maxMs = std::max(maxMs, r.renderMs);
          maxStretchMiB = std::max(maxStretchMiB, pp.peakStretchSamples * 4 / 1048576.0);
          maxSrcMiB = std::max(maxSrcMiB, pp.peakSrcSamples * 4 / 1048576.0);
          for (const dp::PadNoteLoop &l : r.loops) {
            minCorr = std::min(minCorr, l.corr);
            minLoop = std::min(minLoop, l.loopSec);
          }
        }
        for (int hk : {2, 9}) {  // a minute held in D, and in A
          t13::Eng le(true, kSr, kApp, manifest);
          const std::string ref = R"({"type":"sampler","id":")" + id + "\"}";
          char extra[64];
          std::snprintf(extra, sizeof extra, R"("padSpeed":%.3f,"gain":1,"fade":1)", sp);
          droneConfig(le, padCfg(ref.c_str(), extra), 0);
          droneKey(le, hk, false, 0);
          le.until(64);
          const std::vector<float> d = mono(le);
          const double t0 = onset(d, kSr, 0);
          const auto &loops = service(le)->core()->lastPadBake()->loops;
          const HoldFigures h = holdFigures(d, loops, t0, 4, 64);
          // skeptic S3: the wraps against nine controls of equal coverage (holdAt's metric), wrap by wrap
          const WrapFigures at = wrapFigures(d, loops, t0, 4, 64, 0);
          double ctlMean = 0, ctlMax = -1e9;
          for (int k = 1; k <= 9; ++k) {
            const WrapFigures w = wrapFigures(d, loops, t0, 4, 64, 0.1 * k);
            ctlMean += w.step / 9;
            ctlMax = std::max(ctlMax, w.step);
          }
          beatsAll += at.step > ctlMax ? 1 : 0;
          excess += at.step - ctlMean;
          ++held;
          std::printf("REALSPEED pad %u key %s at %.1fx held: %s; clicks %zu; wraps: step %.2f dB, controls mean "
                      "%.2f max %.2f (%+.2f against the mean%s)\n",
                      pads, hk == 2 ? "D" : "A", sp, h.str().c_str(), rigtest::clicks(d, kSr, 4, 64).size(), at.step,
                      ctlMean, ctlMax, at.step - ctlMean, at.step > ctlMax ? ", above every control" : "");
          worstStep = std::max(worstStep, h.seamStep - h.bodyStep);
          worstMin = std::min(worstMin, h.seamMin - h.bodyLow);
          worstMean = std::max(worstMean, std::fabs(h.seamVsBody));
        }
      }
      std::printf(
          "REALSPEED %.1fx: %u pads, %u keys; seamCheck failures %u; loop corr >= %.3f; shortest loop %.2f s; "
          "slowest bake %.0f ms; sources held <= %.1f MiB; a note while stretching <= %.1f MiB; held a minute in D "
          "and A: seam step - body step <= %+.2f dB, lowest seam window - body 1st percentile >= %+.2f dB, |seam "
          "blends vs body| <= %.2f dB; wraps above every control on %u of %u pad-keys (chance %.1f), %+.2f dB "
          "against the mean control on average\n",
          sp, pads, keys, notOk, minCorr, minLoop, maxMs, maxSrcMiB, maxStretchMiB, worstStep, worstMin, worstMean,
          beatsAll, held, held / 10.0, held ? excess / held : 0.0);
    }
    const char *out = std::getenv("RIG_DRONESPEED_AUDITION");
    if (!out || !*out) return;
    static const char *kNames[] = {"C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"};
    std::ifstream list(std::string(dir) + "/audition.txt");
    std::filesystem::create_directories(out);
    std::ofstream index(std::string(out) + "/index.txt");
    index << "DRONESPEED audition renders (lane DRONESPEED, D63): the native engine's offline render of the pad drone "
             "at\n0.5x and 2x Speed, 40 s each, drone.gain 1, fade 2 s, written +12 dB. Personal content: do not "
             "share.\n\n";
    std::string line;
    int n = 0;
    while (std::getline(list, line)) {
      std::istringstream ls(line);
      std::string id, k1;
      if (!(ls >> id >> k1) || id[0] == '#') continue;
      int pc = -1;
      for (int i = 0; i < 12; ++i)
        if (k1 == kNames[i]) pc = i;
      REQUIRE_MESSAGE(pc >= 0, line);
      for (double sp : {0.5, 2.0}) {
        t13::Eng ae(true, kSr, kApp, manifest);
        const std::string ref = R"({"type":"sampler","id":"user:)" + id + "\"}";
        char extra[64];
        std::snprintf(extra, sizeof extra, R"("padSpeed":%.3f,"gain":1,"fade":2)", sp);
        droneConfig(ae, padCfg(ref.c_str(), extra), 0);
        droneKey(ae, pc, false, 0);
        ae.until(40);
        std::vector<std::vector<float>> ch{ae.L, ae.R};
        double peak = 0;
        for (auto &v : ch)
          for (float &x : v) {
            x = static_cast<float>(x * std::pow(10, 12 / 20.0));
            peak = std::max(peak, static_cast<double>(std::fabs(x)));
          }
        CHECK(peak < 1.0);
        char name[160];
        std::snprintf(name, sizeof name, "%d-%s-%s-%sx.wav", ++n, id.c_str(), kNames[pc], sp == 0.5 ? "0.5" : "2");
        REQUIRE(rig::io::writeWavPcm16(std::string(out) + "/" + name, ch, kSr));
        index << name << ": " << id << ", key " << kNames[pc] << " major at " << sp << "x; peak " << t13::db(peak)
              << " dBFS as written; loops";
        for (const dp::PadNoteLoop &l : service(ae)->core()->lastPadBake()->loops) index << " " << l.loopSec;
        index << " s\n";
      }
    }
    MESSAGE("wrote " << n << " audition files to " << std::string(out));
  }
}
