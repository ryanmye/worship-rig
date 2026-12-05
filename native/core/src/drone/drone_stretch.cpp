// DRONESPEED (D63): the pad drone's time-stretch, our own WSOLA (drone/drone_stretch.h).
//
// Output hop k (H frames) is the crossfade of segment k-1's second half and segment k's first half; a segment is two
// hops of the input, Hann-windowed (sin^2 / cos^2 fades, which sum to one). Segment k sits near its nominal place
// k H speed in the input, moved by up to kPadStretchTolSec so its first half matches what segment k-1 would have
// played next (the input right after segment k-1's first half): the normalized cross-correlation of the two, found
// coarse on a decimated mono sum, then refined at full rate. Hops advance the output by H and the input by H speed,
// so the motion plays `speed` times as fast while every segment is played at its own rate (the pitch stays).
#include "drone/drone_stretch.h"

#include <algorithm>
#include <cmath>

#include "num/js_math.h"

namespace rig::drone {

namespace {

std::size_t hopFrames(double sr) {
  return static_cast<std::size_t>(std::max<long long>(16, std::llround(kPadStretchHopSec * sr)));
}
std::size_t tolFrames(double sr) {
  return static_cast<std::size_t>(std::max<long long>(1, std::llround(kPadStretchTolSec * sr)));
}
/** The nominal input position of segment k. */
std::size_t nominal(std::size_t k, std::size_t H, double speed) {
  return static_cast<std::size_t>(std::llround(static_cast<double>(k) * static_cast<double>(H) * speed));
}
/** The input `regions` hops need: the last segment's search window and its two hops. */
std::size_t inputFor(std::size_t regions, std::size_t H, std::size_t T, double speed) {
  if (regions == 0) return 0;
  return nominal(regions - 1, H, speed) + T + 2 * H;
}

/** sum a[i] b[i], i < n, in 8 float lanes (vectorizes without reassociation flags; deterministic). */
double dot(const float *a, const float *b, std::size_t n) {
  float acc[8] = {0, 0, 0, 0, 0, 0, 0, 0};
  std::size_t i = 0;
  for (; i + 8 <= n; i += 8)
    for (std::size_t l = 0; l < 8; ++l) acc[l] += a[i + l] * b[i + l];
  double s = 0;
  for (; i < n; ++i) s += static_cast<double>(a[i]) * b[i];
  for (float v : acc) s += static_cast<double>(v);
  return s;
}

/** Normalized cross-correlation of a[0, n) and b[0, n) (0 when either is silent). */
double ncc(const float *a, const float *b, std::size_t n) {
  const double ab = dot(a, b, n), aa = dot(a, a, n), bb = dot(b, b, n);
  return aa > 0 && bb > 0 ? ab / std::sqrt(aa * bb) : 0;
}

}  // namespace

double padSpeedOf(double v) {
  if (!std::isfinite(v)) return 1;
  const double c = std::clamp(v, kPadSpeedMin, kPadSpeedMax);
  return static_cast<double>(std::llround(c * 1000)) / 1000;
}

std::size_t padStretchInputFrames(std::size_t outFrames, double speed, double sr) {
  const std::size_t H = hopFrames(sr), T = tolFrames(sr);
  return inputFor((outFrames + H - 1) / H, H, T, speed);
}

std::size_t padStretchOutputFrames(std::size_t inFrames, double speed, double sr) {
  const std::size_t H = hopFrames(sr), T = tolFrames(sr);
  if (inFrames < T + 2 * H || !(speed > 0)) return 0;
  // the largest whole number of hops whose input fits, from the estimate, then exact
  auto r = static_cast<std::size_t>(static_cast<double>(inFrames - T - 2 * H) / (static_cast<double>(H) * speed)) + 1;
  while (r > 0 && inputFor(r, H, T, speed) > inFrames) --r;
  while (inputFor(r + 1, H, T, speed) <= inFrames) ++r;
  return r * H;
}

bool padStretch(const std::vector<float> (&in)[2], double speed, double sr, std::size_t outFrames,
                std::vector<float> (&out)[2], const std::function<bool()> &stale, PadStretchStats *stats) {
  const std::size_t n = in[0].size();
  const std::size_t H = hopFrames(sr), T = tolFrames(sr), D = kPadStretchDecim;
  outFrames = std::min(outFrames, padStretchOutputFrames(n, speed, sr));
  const std::size_t regions = (outFrames + H - 1) / H;
  for (std::vector<float> &v : out) v.assign(regions * H, 0.0f);
  PadStretchStats st;
  if (regions == 0) {
    for (std::vector<float> &v : out) v.clear();
    if (stats) *stats = st;
    return true;
  }
  // the search runs on the mono sum, coarse on its box-averaged decimation (with prefix energies), refined at full
  // rate: one position for both channels
  std::vector<float> mono(n);
  for (std::size_t i = 0; i < n; ++i) mono[i] = 0.5f * (in[0][i] + in[1][i]);
  const std::size_t nd = n / D, wd = H / D;
  std::vector<float> dm(nd);
  for (std::size_t j = 0; j < nd; ++j) {
    float s = 0;
    for (std::size_t q = 0; q < D; ++q) s += mono[j * D + q];
    dm[j] = s / static_cast<float>(D);
  }
  std::vector<double> pre(nd + 1, 0.0);
  for (std::size_t j = 0; j < nd; ++j) pre[j + 1] = pre[j] + static_cast<double>(dm[j]) * dm[j];
  // the fades: sin^2 in, cos^2 out (a Hann window's halves: they sum to one)
  std::vector<double> fin(H);
  for (std::size_t i = 0; i < H; ++i) {
    const double s = std::sin((js::kPi / 2) * (static_cast<double>(i) + 0.5) / static_cast<double>(H));
    fin[i] = s * s;
  }
  // hop 0: segment 0's first half as it is
  for (int c = 0; c < 2; ++c) std::copy(in[c].begin(), in[c].begin() + static_cast<std::ptrdiff_t>(H), out[c].begin());
  std::size_t prev = 0;  // segment k-1's input position
  double sumCorr = 0;
  for (std::size_t k = 1; k < regions; ++k) {
    if (stale && k % 64 == 0 && stale()) {
      for (std::vector<float> &v : out) v.clear();
      return false;
    }
    const std::size_t q = prev + H;  // what segment k-1 would play next: the template
    const std::size_t p = nominal(k, H, speed);
    const std::size_t lo = p > T ? p - T : 0, hi = std::min(p + T, n - 2 * H);
    // coarse: every decimated lag in [lo, hi]
    std::size_t best = std::min(std::max(p, lo), hi);
    const float *tm = mono.data() + q;
    double bestV = ncc(tm, mono.data() + best, H);
    if (wd >= 8 && q / D + wd <= nd) {
      const float *td = dm.data() + q / D;
      const double et = pre[q / D + wd] - pre[q / D];
      std::size_t bj = SIZE_MAX;
      double bv = -2;
      for (std::size_t j = (lo + D - 1) / D; j * D <= hi && j + wd <= nd; ++j) {
        const double ej = pre[j + wd] - pre[j];
        const double v = et > 0 && ej > 0 ? dot(td, dm.data() + j, wd) / std::sqrt(et * ej) : 0;
        if (v > bv) {
          bv = v;
          bj = j;
        }
      }
      if (bj != SIZE_MAX) {  // refine within +-D frames at full rate
        const std::size_t a = std::max(lo, bj * D > D ? bj * D - D : 0), b = std::min(hi, bj * D + D);
        for (std::size_t x = a; x <= b; ++x) {
          const double v = ncc(tm, mono.data() + x, H);
          if (v > bestV) {
            bestV = v;
            best = x;
          }
        }
      }
    }
    sumCorr += bestV;
    st.minCorr = std::min(st.minCorr, bestV);
    // the crossfade, correlation-matched per channel: (fo t + fi h) / sqrt(fo^2 + fi^2 + 2 fo fi rho) keeps the
    // level of two segments that match only partly (rho clamped to [0, 1], as makeSeamlessLoop's)
    for (int c = 0; c < 2; ++c) {
      const float *t = in[c].data() + q, *h = in[c].data() + best;
      const double rho = std::clamp(ncc(t, h, H), 0.0, 1.0);
      float *y = out[c].data() + k * H;
      for (std::size_t i = 0; i < H; ++i) {
        const double fi = fin[i], fo = 1 - fi;
        const double g = 1 / std::sqrt(fo * fo + fi * fi + 2 * fo * fi * rho);
        y[i] = static_cast<float>(g * (fo * t[i] + fi * h[i]));
      }
    }
    prev = best;
  }
  for (std::vector<float> &v : out) {
    v.resize(outFrames);
    v.shrink_to_fit();
  }
  st.segments = regions;
  st.meanCorr = regions > 1 ? sumCorr / static_cast<double>(regions - 1) : 1;
  if (stats) *stats = st;
  return true;
}

}  // namespace rig::drone
