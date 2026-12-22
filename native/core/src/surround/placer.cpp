#include "surround/placer.h"

#include <algorithm>
#include <cmath>
#include <cstring>

#include "num/js_math.h"
#include "surround/fir.h"
#include "surround/room.h"

namespace rig::surround {
namespace {

constexpr double kDeg = js::kPi / 180;
constexpr double kSplitHz = 160;

double wrap180(double a) {
  a = std::fmod(a + 180, 360.0);
  return (a < 0 ? a + 360 : a) - 180;
}

/** Air: three times nature's loss, as in films, -0.036 dB x metres x kHz^1.3. Two one-pole low-passes meet it where it
 *  is 6 dB: 12.9 kHz at 6 m, 6 at 16, 2.7 at 45. */
double airHz(double metres) {
  return metres <= 2 ? 1e9 : 1000 * std::pow(6 / (0.036 * metres), 1 / 1.3);
}

}  // namespace

Pos clampPos(Pos p) {
  const Pos d;
  Pos o;
  o.az = std::isfinite(p.az) ? wrap180(p.az) : d.az;
  o.el = std::isfinite(p.el) ? std::clamp(p.el, kElMin, kElMax) : d.el;
  o.dist = std::isfinite(p.dist) ? std::clamp(p.dist, kDistMin, kDistMax) : d.dist;
  o.width = std::isfinite(p.width) ? std::clamp(p.width, 0.0, kWidthMax) : d.width;
  return o;
}

// ---- moves ------------------------------------------------------------------------------------------------------------

void Glide::to(const Pos &p, double secs, double t) {
  const Pos a = at(t);
  from_ = a;
  to_ = p;
  t0_ = t;
  // each edge of the sound keeps the limit; the ease's fastest moment is 1.5 times its average
  const double turn = std::hypot(wrap180(p.az - a.az), p.el - a.el) + std::fabs(p.width - a.width) / 2;
  const double far = std::fabs(std::log2(p.dist / a.dist)) * 20;  // twice as far: as 20 degrees
  dur_ = std::max(std::isfinite(secs) ? secs : 0.0, 1.5 * std::max(turn, far) / kMaxDegPerSec);
}

Pos Glide::at(double t) const {
  if (!(t < t0_ + dur_)) return to_;
  double x = std::max(0.0, (t - t0_) / dur_);
  x = x * x * (3 - 2 * x);
  Pos p;
  p.az = wrap180(from_.az + wrap180(to_.az - from_.az) * x);
  p.el = from_.el + (to_.el - from_.el) * x;
  p.width = from_.width + (to_.width - from_.width) * x;
  p.dist = from_.dist * std::pow(to_.dist / from_.dist, x);
  return p;
}

// ---- one place ----------------------------------------------------------------------------------------------------------

void Placer::reset(const Pos &p) {
  heard_ = p;
  direct_ = roomShare(p.dist).direct;
  ready_ = panned_ = false;
  step_ = 0;
  std::memset(low_, 0, sizeof low_);
  std::memset(air_, 0, sizeof air_);
  std::memset(hist_, 0, sizeof hist_);
  std::memset(mid_, 0, sizeof mid_);
  std::memset(zLoud_, 0, sizeof zLoud_);
  std::memset(zFar_, 0, sizeof zFar_);
  std::memset(zDark_, 0, sizeof zDark_);
  if (!levelled_) {
    lHead_.start(0.85);
    lSpeak_.start(0.85);
    lLow_.start(1);
    levelled_ = true;
  }
}

void Placer::aim(const HeadTable &table, const Pos &p, EarFilter set[2][2]) const {
  for (int side = 0; side < 2; ++side)
    table.filters(p.az + (side ? 0.5 : -0.5) * p.width, p.el, set[side][0], set[side][1]);
}

void Placer::head(const HeadTable &table, const Pos &p, float *const ear[2], float *const low[2]) {
  if (!ready_) {
    aim(table, p, set_[cur_]);
    heard_ = p;
    ready_ = true;
    step_ = 0;
  }
  if (!step_ && std::fabs(wrap180(p.az - heard_.az)) + std::fabs(p.el - heard_.el) + std::fabs(p.width - heard_.width) >
                    0.02) {
    aim(table, p, set_[1 - cur_]);
    heard_ = p;
    step_ = 1;
  }
  const int taps = table.taps() + 4;
  const float *const now[2] = {hist_[0] + kHist - kQ, hist_[1] + kHist - kQ};
  // the lows come to the farther ear as late as the rest does (or the two would cancel round 160 Hz), but no quieter
  const auto lows = [&](int set, int e) { return mid_ + kMaxDelay - (set_[set][0][e].delay + set_[set][1][e].delay) / 2; };
  if (!step_) {
    for (int e = 0; e < 2; ++e) std::memcpy(low[e], lows(cur_, e), kQ * sizeof(float));
    for (int e = 0; e < 2; ++e)
      for (int s = 0; s < 2; ++s) fir(now[s] - set_[cur_][s][e].delay, set_[cur_][s][e].h, taps, ear[e]);
    return;
  }
  const float x0 = static_cast<float>(step_ - 1) / kMove, x1 = static_cast<float>(step_) / kMove;
  for (int e = 0; e < 2; ++e) {
    alignas(16) float y[2][kQ] = {};
    for (int k = 0; k < 2; ++k)
      for (int s = 0; s < 2; ++s) {
        const EarFilter &f = set_[k ? 1 - cur_ : cur_][s][e];
        fir(now[s] - f.delay, f.h, taps, y[k]);
      }
    addRamp(y[0], 1 - x0, 1 - x1, ear[e]);
    addRamp(y[1], x0, x1, ear[e]);
    std::memset(low[e], 0, kQ * sizeof(float));
    addRamp(lows(cur_, e), 1 - x0, 1 - x1, low[e]);
    addRamp(lows(1 - cur_, e), x0, x1, low[e]);
  }
  if (++step_ > kMove) {
    step_ = 0;
    cur_ = 1 - cur_;
  }
}

void Placer::speakers(const Pos &p, double sr, float *const ear[2]) {
  // a wide sound (a pad) goes less far out than a point: 0.62 against 0.88
  const double reach = 0.88 - 0.26 * std::clamp((p.width - 16) / 14, 0.0, 1.0);
  const float cFar = onePole(3500, sr), cDark = onePole(1800, sr);
  for (int s = 0; s < 2; ++s) {
    const double az = (p.az + (s ? 0.5 : -0.5) * std::max(p.width, 28.0)) * kDeg;
    const double pan = std::sin(az) * std::cos(p.el * kDeg) * reach, th = (pan + 1) * js::kPi / 4;
    const float g[2] = {static_cast<float>(std::cos(th)), static_cast<float>(std::sin(th))};
    // 30 % darker from a little behind the ears on
    const float dark = static_cast<float>(0.3 * std::clamp((-std::cos(az) - 0.1) / 0.2, 0.0, 1.0));
    const float n = static_cast<float>(kQ);
    const float dk0 = panned_ ? dark_[s] : dark, dkS = (dark - dk0) / n;
    dark_[s] = dark;
    const float *const x = hist_[s] + kHist - kQ;
    float g0[2], gS[2], f0[2], fS[2], l0[2], lS[2], w[2] = {zFar_[s][0], zFar_[s][1]}, z = zDark_[s];
    bool moves = false;
    for (int e = 0; e < 2; ++e) {
      const double out = std::max(0.0, e ? -pan : pan);  // how far out on the other side
      const float far = static_cast<float>(0.35 * out), late = static_cast<float>(0.00012 * out * sr);
      g0[e] = panned_ ? gain_[s][e] : g[e], f0[e] = panned_ ? far_[s][e] : far, l0[e] = panned_ ? late_[s][e] : late;
      gS[e] = (g[e] - g0[e]) / n, fS[e] = (far - f0[e]) / n, lS[e] = (late - l0[e]) / n;
      gain_[s][e] = g[e];
      far_[s][e] = far;
      late_[s][e] = late;
      moves = moves || lS[e] != 0;
    }
    alignas(16) float at[2][kQ];  // the sound at each side's delay (a line between two frames)
    for (int e = 0; e < 2; ++e) {
      if (!moves) {
        const int whole = static_cast<int>(l0[e]);
        const float frac = l0[e] - static_cast<float>(whole);
        const float *const p0 = x - whole;
        for (std::size_t i = 0; i < kQ; ++i) at[e][i] = p0[i] + frac * (p0[static_cast<std::ptrdiff_t>(i) - 1] - p0[i]);
        continue;
      }
      for (std::size_t i = 0; i < kQ; ++i) {
        const float d = l0[e] + lS[e] * static_cast<float>(i + 1);
        const int whole = static_cast<int>(d);
        const float *const p0 = x + static_cast<std::ptrdiff_t>(i) - whole;
        at[e][i] = p0[0] + (d - static_cast<float>(whole)) * (p0[-1] - p0[0]);
      }
    }
    for (std::size_t i = 0; i < kQ; ++i) {
      const float k = static_cast<float>(i + 1);
      z += cDark * (x[i] - z);
      const float low = (z - x[i]) * (dk0 + dkS * k);  // the darker half, beside the sound itself
      const float a = at[0][i] + low, b = at[1][i] + low;
      w[0] += cFar * (a - w[0]);
      w[1] += cFar * (b - w[1]);
      ear[0][i] += (g0[0] + gS[0] * k) * (a + (f0[0] + fS[0] * k) * (w[0] - a));
      ear[1][i] += (g0[1] + gS[1] * k) * (b + (f0[1] + fS[1] * k) * (w[1] - b));
    }
    zDark_[s] = z;
    zFar_[s][0] = w[0];
    zFar_[s][1] = w[1];
  }
  panned_ = true;
}

void Placer::process(const float *const in[2], const Pos &p, float width, float direct, const Mix &mix,
                     const HeadTable &table, double sr, float *const out[2]) {
  const float cLoud = loudnessStep(sr);
  std::memmove(mid_, mid_ + kQ, kMaxDelay * sizeof(float));
  float *const mid = mid_ + kMaxDelay;
  const float cLow = onePole(kSplitHz, sr), cAir = onePole(airHz(p.dist), sr);
  const float w0 = width_, wS = (width - w0) / static_cast<float>(kQ);
  width_ = width;
  const float d0 = direct_, d1 = direct_ = direct;
  for (int s = 0; s < 2; ++s) std::memmove(hist_[s], hist_[s] + kQ, (kHist - kQ) * sizeof(float));
  float *const x[2] = {hist_[0] + kHist - kQ, hist_[1] + kHist - kQ};
  float a[2] = {low_[0][0], low_[1][0]}, b[2] = {low_[0][1], low_[1][1]}, w[2] = {zLoud_[0][0], zLoud_[0][1]};
  float u[2] = {air_[0][0], air_[1][0]}, v[2] = {air_[0][1], air_[1][1]}, sLow[2] = {}, sIn[2] = {};
  for (std::size_t i = 0; i < kQ; ++i) {
    const float m = 0.5f * (in[0][i] + in[1][i]), d = 0.5f * (in[0][i] - in[1][i]) * (w0 + wS * static_cast<float>(i + 1));
    const float y[2] = {m + d, m - d};
    for (int s = 0; s < 2; ++s) {
      a[s] += cLow * (y[s] - a[s]);
      b[s] += cLow * (a[s] - b[s]);
      sLow[s] += b[s] * b[s];
      const float t = y[s] - b[s];
      w[s] += cLoud * (t - w[s]);
      const float l = t + 0.585f * (t - w[s]);
      sIn[s] += l * l;
      u[s] += cAir * (t - u[s]);
      v[s] += cAir * (u[s] - v[s]);
      x[s][i] = v[s];
    }
    mid[i] = 0.5f * (b[0] + b[1]);
  }
  for (int s = 0; s < 2; ++s) {
    low_[s][0] = a[s];
    low_[s][1] = b[s];
    zLoud_[0][s] = w[s];
    air_[s][0] = u[s];
    air_[s][1] = v[s];
  }
  const double eIn = static_cast<double>(sIn[0]) + static_cast<double>(sIn[1]);
  const double eLow = static_cast<double>(sLow[0]) + static_cast<double>(sLow[1]);
  // lows that differ left and right lose level in the middle (never more than 3 dB); the room has none, so they stay whole
  const float b0 = lLow_.gain, b1 = lLow_.next(eLow, 2 * static_cast<double>(energy(mid)), 1, 1.4142, sr);
  const auto add = [&](Level &l, float (&z)[2], float m0, float m1, float *const ear[2], const float *const lows[2]) {
    const float g0 = l.gain, g1 = l.next(eIn, loudness(ear, z, cLoud), 0.4, 3, sr);
    for (int e = 0; e < 2; ++e) {
      addRamp(ear[e], g0 * m0 * d0, g1 * m1 * d1, out[e]);
      addRamp(lows[e], b0 * m0, b1 * m1, out[e]);
    }
  };
  if (mix.head()) {
    alignas(16) float y[2][kQ] = {};
    float *const ear[2] = {y[0], y[1]};
    alignas(16) float lowEar[2][kQ];
    float *const lows[2] = {lowEar[0], lowEar[1]};
    head(table, p, ear, lows);
    add(lHead_, zLoud_[1], mix.head0, mix.head1, ear, lows);
  } else {
    ready_ = false;
  }
  if (mix.speak()) {
    alignas(16) float y[2][kQ] = {};
    float *const ear[2] = {y[0], y[1]};
    speakers(p, sr, ear);
    const float *const lows[2] = {mid, mid};
    add(lSpeak_, zLoud_[2], mix.speak0, mix.speak1, ear, lows);
  } else {
    panned_ = false;
  }
}

}  // namespace rig::surround
