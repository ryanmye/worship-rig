#include "surround/placer.h"

#include <algorithm>
#include <cmath>
#include <cstring>

#include "num/js_math.h"

namespace rig::surround {
namespace {

constexpr double kDeg = js::kPi / 180;
constexpr double kSplitHz = 160;

double wrap180(double a) {
  a = std::fmod(a + 180, 360.0);
  return (a < 0 ? a + 360 : a) - 180;
}

/** out += x * h, x[0] the first frame of this quantum with its past before it. Four taps a pass, so compilers make it
 *  SIMD without fast-math (no sums across a vector). */
void fir(const float *x, const float *h, int taps, float *out) {
  for (int k = 0; k < taps; k += 4) {
    const float a = h[k], b = h[k + 1], c = h[k + 2], d = h[k + 3];
    const float *const p = x - k - 3;
    for (std::size_t i = 0; i < kQ; ++i) out[i] += a * p[i + 3] + b * p[i + 2] + c * p[i + 1] + d * p[i];
  }
}

/** One quantum's gain ramp from g0 to g1 on x, added to y. */
void addRamp(const float *x, float g0, float g1, float *y) {
  const float s = (g1 - g0) / static_cast<float>(kQ);
  if (s == 0) {
    for (std::size_t i = 0; i < kQ; ++i) y[i] += x[i] * g0;
    return;
  }
  for (std::size_t i = 0; i < kQ; ++i) y[i] += x[i] * (g0 + s * static_cast<float>(i + 1));
}

float energy(const float *x) {
  float s[4] = {};
  for (std::size_t i = 0; i < kQ; i += 4)
    for (std::size_t k = 0; k < 4; ++k) s[k] += x[i + k] * x[i + k];
  return s[0] + s[1] + s[2] + s[3];
}

float onePole(double hz, double sr) {
  return hz >= 0.45 * sr ? 1.0f : static_cast<float>(1 - std::exp(-2 * js::kPi * hz / sr));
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

// ---- the level ----------------------------------------------------------------------------------------------------------

void Placer::Level::start(double prior) {
  in = 1e-6;  // about -80 dBFS for a tenth of a second: gone with the first real sound
  out = in / (prior * prior);
  gain = static_cast<float>(prior);
}

float Placer::Level::next(double eIn, double eOut, double lo, double hi, double sr) {
  const double keep = 1 - static_cast<double>(kQ) / (2.0 * sr);  // 2 s
  if (eIn + eOut > 1e-9) {
    in = in * keep + eIn;
    out = out * keep + eOut;
  }
  const double want = std::clamp(std::sqrt(in / std::max(out, 1e-30)), lo, hi);
  gain += static_cast<float>((want - static_cast<double>(gain)) * std::min(1.0, static_cast<double>(kQ) / (0.06 * sr)));
  return gain;
}

// ---- one place ----------------------------------------------------------------------------------------------------------

void Placer::reset(const Pos &p) {
  heard_ = p;
  ready_ = panned_ = false;
  step_ = 0;
  std::memset(low_, 0, sizeof low_);
  std::memset(air_, 0, sizeof air_);
  std::memset(hist_, 0, sizeof hist_);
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

void Placer::head(const HeadTable &table, const Pos &p, float *const ear[2]) {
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
  if (!step_) {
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
    // the darkening is a one-pole beside the sound itself; its own past is short, so it runs on this quantum only
    alignas(16) float low[kQ];
    float z = zDark_[s];
    for (std::size_t i = 0; i < kQ; ++i) {
      z += cDark * (x[i] - z);
      low[i] = (z - x[i]) * (dk0 + dkS * static_cast<float>(i + 1));
    }
    zDark_[s] = z;
    for (int e = 0; e < 2; ++e) {
      const double out = std::max(0.0, e ? -pan : pan);  // how far out on the other side
      const float far = static_cast<float>(0.35 * out), late = static_cast<float>(0.00012 * out * sr);
      const float g0 = panned_ ? gain_[s][e] : g[e], f0 = panned_ ? far_[s][e] : far, l0 = panned_ ? late_[s][e] : late;
      const float gS = (g[e] - g0) / n, fS = (far - f0) / n, lS = (late - l0) / n;
      gain_[s][e] = g[e];
      far_[s][e] = far;
      late_[s][e] = late;
      float w = zFar_[s][e];
      for (std::size_t i = 0; i < kQ; ++i) {
        const float k = static_cast<float>(i + 1), d = l0 + lS * k;
        const int whole = static_cast<int>(d);
        const float frac = d - static_cast<float>(whole);
        const float *const at = x + static_cast<std::ptrdiff_t>(i) - whole;
        const float v = at[0] + frac * (at[-1] - at[0]) + low[i];
        w += cFar * (v - w);
        ear[e][i] += (g0 + gS * k) * (v + (f0 + fS * k) * (w - v));
      }
      zFar_[s][e] = w;
    }
  }
  panned_ = true;
}

void Placer::process(const float *const in[2], const Pos &p, float width, const Mix &mix, const HeadTable &table,
                     double sr, float *const out[2]) {
  alignas(16) float mid[kQ], low[kQ];  // the lows, in the middle
  const float cLow = onePole(kSplitHz, sr), cAir = onePole(airHz(p.dist), sr);
  const float w0 = width_, wS = (width - w0) / static_cast<float>(kQ);
  width_ = width;
  double eIn = 0, eLow = 0;
  for (int s = 0; s < 2; ++s) std::memmove(hist_[s], hist_[s] + kQ, (kHist - kQ) * sizeof(float));
  float *const x[2] = {hist_[0] + kHist - kQ, hist_[1] + kHist - kQ};
  for (std::size_t i = 0; i < kQ; ++i) {
    const float m = 0.5f * (in[0][i] + in[1][i]), d = 0.5f * (in[0][i] - in[1][i]) * (w0 + wS * static_cast<float>(i + 1));
    x[0][i] = m + d;
    x[1][i] = m - d;
  }
  std::memset(mid, 0, sizeof mid);
  for (int s = 0; s < 2; ++s) {
    float a = low_[s][0], b = low_[s][1];
    for (std::size_t i = 0; i < kQ; ++i) {
      a += cLow * (x[s][i] - a);
      b += cLow * (a - b);
      low[i] = b;
      mid[i] += 0.5f * b;
      x[s][i] -= b;
    }
    eLow += static_cast<double>(energy(low));
    low_[s][0] = a;
    low_[s][1] = b;
    eIn += static_cast<double>(energy(x[s]));
    a = air_[s][0];
    b = air_[s][1];
    if (cAir < 1)
      for (std::size_t i = 0; i < kQ; ++i) {
        a += cAir * (x[s][i] - a);
        b += cAir * (a - b);
        x[s][i] = b;
      }
    else
      a = b = x[s][kQ - 1];
    air_[s][0] = a;
    air_[s][1] = b;
  }
  const auto add = [&](Level &l, float m0, float m1, float *const ear[2]) {
    const float g0 = l.gain, g1 = l.next(eIn, static_cast<double>(energy(ear[0]) + energy(ear[1])), 0.4, 3, sr);
    for (int e = 0; e < 2; ++e) addRamp(ear[e], g0 * m0, g1 * m1, out[e]);
  };
  if (mix.head()) {
    alignas(16) float y[2][kQ] = {};
    float *const ear[2] = {y[0], y[1]};
    head(table, p, ear);
    add(lHead_, mix.head0, mix.head1, ear);
  } else {
    ready_ = false;
  }
  if (mix.speak()) {
    alignas(16) float y[2][kQ] = {};
    float *const ear[2] = {y[0], y[1]};
    speakers(p, sr, ear);
    add(lSpeak_, mix.speak0, mix.speak1, ear);
  } else {
    panned_ = false;
  }
  // lows that differ left and right lose level in the middle (never more than 3 dB)
  const float g0 = lLow_.gain, g1 = lLow_.next(eLow, 2 * static_cast<double>(energy(mid)), 1, 1.4142, sr);
  for (int e = 0; e < 2; ++e) addRamp(mid, g0 * (mix.head0 + mix.speak0), g1 * (mix.head1 + mix.speak1), out[e]);
}

}  // namespace rig::surround
