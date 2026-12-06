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
#include <cstdlib>
#include <filesystem>
#include <fstream>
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
    const std::string path = (pack().dir / "lfo-pad-G3.wav").string();
    rig::io::writeWavPcm16(path, lfoNote(60, kSr), kSr);
    return path;
  }();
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
      rigtest::g_tlBytes = 0;
      rigtest::g_tlTrackBytes = true;
      const bool ok = dp::padStretch(in, sp, 48000, outFrames, out, {}, &st);
      rigtest::g_tlTrackBytes = false;
      REQUIRE(ok);
      const std::size_t got = out[0].size();
      const std::size_t work = st.heldSamples - 2 * got;  // besides the output
      MESSAGE(sp << "x: " << in[0].size() << " frames in, " << got << " out; asked operator new for "
                 << rigtest::g_tlBytes << " bytes; counted " << st.heldSamples * 4 << " (work " << work * 4 << ")");
      CHECK(out[0].capacity() == got);  // exactly its frames (no slack, no shrink_to_fit copy)
      CHECK(st.heldSamples >= 2 * got);
      // everything it allocated is counted, and nothing else: the count is what it held at its peak
      CHECK(rigtest::g_tlBytes == st.heldSamples * sizeof(float));
      CHECK(work < 4 * 1440);  // a few hops' worth at any length: no copy of the input (the old mono, dm, pre: 1.75 n)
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
        CHECK_MESSAGE(r.seamOk, id << " " << sp);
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
    Pack &pk = pack();
    for (const char *id : {"strings", "supersaw-pad", "warm-pad"}) {
      std::vector<float> raw[2];
      std::string err;
      REQUIRE(dp::padRenderSynthNote(id, 50, kSr, 1, 20, raw, &err));
      const double rawRate = static_cast<double>(rigtest::clicks(raw[0], kSr, 2, 20).size()) / 18;
      for (double sp : {0.5, 2.0}) {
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
        CHECK_MESSAGE(!rigtest::contains(warns, "synth drone"), id << ": " << warns);
        REQUIRE(s->core()->lastPadBake());
        const dp::PadBakeResult bk = *s->core()->lastPadBake();
        CHECK(bk.speed == sp);
        CHECK_MESSAGE(bk.seamOk, id);
        REQUIRE(bk.loops.size() == 3);
        const long alloc0 = rigtest::g_rtAllocs;
        e.until(70);
        CHECK(rigtest::g_rtAllocs == alloc0);
        const std::vector<float> d = mono(e);
        const double synthDb = stereoDb(e, 4, 8), padDb = stereoDb(e, 12, 70);
        const HoldFigures h = holdFigures(d, bk.loops, 8, 12, 70);
        const double early = t13::db(t13::rms(d, 12, 30)), late = t13::db(t13::rms(d, 52, 70));
        const double d3 = bandMag(d, 40, 50, 146.83), a3 = bandMag(d, 40, 50, 220.0);
        const double off = bandMag(d, 40, 50, 155.56);
        const double loopRate = static_cast<double>(rigtest::clicks(d, kSr, 12, 70).size()) / 58;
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
                                << ", 52-70 s " << late << " dB; click hits " << loopRate << " /s held, " << rawRate
                                << " /s in the synth's own D3; stretch corr " << corr << "; bake " << bk.renderMs
                                << " ms");
        CHECK(loopRate <= rawRate + 1);  // the seams and the stretch add none of their own
        CHECK(h.wraps >= 3);
        CHECK(at.step <= ctl.step + 0.5);
        CHECK(at.low > ctl.low - 3);
        CHECK(std::fabs(h.seamVsBody) < 1);
        // no fade: the loops repeat exactly, so the level only wanders with the three notes' loops (Supersaw at 0.5x:
        // 4 s windows within 1.5 dB, 12-30 s against 52-70 s 1.02 dB; drone_pad's 1 dB is its 1x figure)
        CHECK(std::fabs(late - early) < 1.5);
        CHECK(std::fabs(padDb - synthDb) < 1.5);
        CHECK(d3 > 10 * off);
        CHECK(a3 > 10 * off);
        // the glide's ends (as drone_pad's): only where the pad's own hit rate leaves a 20 ms window meaningful
        // (Strings trips the detector 15 times a second held, 100 in its raw note: a hit there is chance)
        if (loopRate < 5) CHECK_MESSAGE(clicksAt(d, 7, 12, {8, 10}).empty(), clicksAt(d, 7, 12, {8, 10}));
        CHECK(s->core()->hardCuts() == 0);
        CHECK(audible(*s).size() == 1);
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
      unsigned keys = 0, notOk = 0, pads = 0;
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
        t13::Eng le(true, kSr, kApp, manifest);  // a minute held in D
        const std::string ref = R"({"type":"sampler","id":")" + id + "\"}";
        char extra[64];
        std::snprintf(extra, sizeof extra, R"("padSpeed":%.3f,"gain":1,"fade":1)", sp);
        droneConfig(le, padCfg(ref.c_str(), extra), 0);
        droneKey(le, 2, false, 0);
        le.until(64);
        const std::vector<float> d = mono(le);
        const double t0 = onset(d, kSr, 0);
        const HoldFigures h = holdFigures(d, service(le)->core()->lastPadBake()->loops, t0, 4, 64);
        std::printf("REALSPEED pad %u at %.1fx held: %s; clicks %zu\n", pads, sp, h.str().c_str(),
                    rigtest::clicks(d, kSr, 4, 64).size());
        worstStep = std::max(worstStep, h.seamStep - h.bodyStep);
        worstMin = std::min(worstMin, h.seamMin - h.bodyLow);
        worstMean = std::max(worstMean, std::fabs(h.seamVsBody));
      }
      std::printf(
          "REALSPEED %.1fx: %u pads, %u keys; seamCheck failures %u; loop corr >= %.3f; shortest loop %.2f s; "
          "slowest bake %.0f ms; sources held <= %.1f MiB; a note while stretching <= %.1f MiB; held a minute: seam "
          "step - body step <= %+.2f dB, lowest seam window - body 1st percentile >= %+.2f dB, |seam blends vs "
          "body| <= %.2f dB\n",
          sp, pads, keys, notOk, minCorr, minLoop, maxMs, maxSrcMiB, maxStretchMiB, worstStep, worstMin, worstMean);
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
