// DRONESPEED (D63): the pad drone's time-stretch, our own WSOLA (drone/drone_stretch.h).
//
// Output hop k (H frames) is the crossfade of segment k-1's second half and segment k's first half; a segment is two
// hops of the input, Hann-windowed (sin^2 / cos^2 fades, which sum to one). Segment k sits near its nominal place
// k H speed in the input, moved by up to kPadStretchTolSec so its first half matches what segment k-1 would have
// played next (the input right after segment k-1's first half): the normalized cross-correlation of the two over
// both channels, found coarse on a box-averaged decimation, then refined at full rate. Hops advance the output by H
// and the input by H speed, so the motion plays `speed` times as fast while every segment is played at its own rate
// (the pitch stays).
#include "drone/drone_stretch.h"

#include <algorithm>
#include <cmath>
#include <cstdint>  // SIZE_MAX: libstdc++ (Linux CI) doesn't pull it in through <algorithm>/<cmath> (RED a8f0958d)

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
  const std::size_t n = std::min(in[0].size(), in[1].size());
  const std::size_t H = hopFrames(sr), T = tolFrames(sr), D = kPadStretchDecim;
  outFrames = std::min(outFrames, padStretchOutputFrames(n, speed, sr));
  const std::size_t regions = (outFrames + H - 1) / H;
  PadStretchStats st;
  // review M1: exactly outFrames (no resize, no shrink_to_fit copy at the end)
  for (std::vector<float> &v : out) {
    v.clear();
    v.shrink_to_fit();
    v.assign(outFrames, 0.0f);
  }
  if (regions == 0) {
    if (stats) *stats = st;
    return true;
  }
  const float *L = in[0].data(), *R = in[1].data();
  // review M5: candidates are scored on both channels (their products summed over their energies summed), not on the
  // mono sum, which an out-of-phase pair cancels; one position still serves both channels (the stereo image stays)
  const auto energy = [&](std::size_t x) { return dot(L + x, L + x, H) + dot(R + x, R + x, H); };
  const auto score = [&](std::size_t q, double eq, std::size_t x) {
    const double ex = energy(x);
    return eq > 0 && ex > 0 ? (dot(L + q, L + x, H) + dot(R + q, R + x, H)) / std::sqrt(eq * ex) : 0.0;
  };
  // review M1: no full-rate or decimated copy of the input. The coarse search box-averages, per segment, only the
  // template and the candidates' span into small scratch buffers (sliding energies, no prefix array)
  const std::size_t wd = H / D, span = (2 * T) / D + 1;  // decimated template; coarse candidates at most
  std::vector<float> scratch(2 * wd + 2 * (span + wd));
  float *tdL = scratch.data(), *tdR = tdL + wd, *cdL = tdR + wd, *cdR = cdL + span + wd;
  const auto decimate = [&](std::size_t at, std::size_t count, float *dl, float *dr) {
    for (std::size_t j = 0; j < count; ++j) {
      float a = 0, b = 0;
      for (std::size_t i = 0; i < D; ++i) {
        a += L[at + j * D + i];
        b += R[at + j * D + i];
      }
      dl[j] = a / static_cast<float>(D);
      dr[j] = b / static_cast<float>(D);
    }
  };
  // the fades: sin^2 in, cos^2 out (a Hann window's halves: they sum to one)
  std::vector<double> fin(H);
  for (std::size_t i = 0; i < H; ++i) {
    const double s = std::sin((js::kPi / 2) * (static_cast<double>(i) + 0.5) / static_cast<double>(H));
    fin[i] = s * s;
  }
  st.heldSamples = 2 * outFrames + scratch.size() + 2 * fin.size();  // fin: doubles, two floats each
  // hop 0: segment 0's first half as it is
  for (int c = 0; c < 2; ++c) {
    const std::size_t m = std::min(H, outFrames);
    std::copy(in[c].begin(), in[c].begin() + static_cast<std::ptrdiff_t>(m), out[c].begin());
  }
  std::size_t prev = 0;  // segment k-1's input position
  double sumCorr = 0;
  for (std::size_t k = 1; k < regions; ++k) {
    if (stale && k % 64 == 0 && stale()) {
      for (std::vector<float> &v : out) {
        v.clear();
        v.shrink_to_fit();
      }
      return false;
    }
    const std::size_t q = prev + H;  // what segment k-1 would play next: the template
    const std::size_t p = nominal(k, H, speed);
    const std::size_t lo = p > T ? p - T : 0, hi = std::min(p + T, n - 2 * H);
    const double eq = energy(q);
    std::size_t best = std::min(std::max(p, lo), hi);
    double bestV = score(q, eq, best);
    if (wd >= 8 && hi >= lo) {
      // coarse: the template from q and the candidates lo, lo + D, ... (review M7: candidate j is exactly lo + j D)
      const std::size_t m = (hi - lo) / D + 1;
      decimate(q, wd, tdL, tdR);
      decimate(lo, m + wd - 1, cdL, cdR);
      const double et = dot(tdL, tdL, wd) + dot(tdR, tdR, wd);
      double ej = dot(cdL, cdL, wd) + dot(cdR, cdR, wd);
      std::size_t bj = SIZE_MAX;
      double bv = -2;
      for (std::size_t j = 0; j < m; ++j) {
        const double v = et > 0 && ej > 0
                             ? (dot(tdL, cdL + j, wd) + dot(tdR, cdR + j, wd)) / std::sqrt(et * ej)
                             : 0;
        if (v > bv) {
          bv = v;
          bj = j;
        }
        if (j + 1 < m) {  // slide the window's energy by one decimated frame
          const std::size_t o = j + wd;
          ej += static_cast<double>(cdL[o]) * cdL[o] + static_cast<double>(cdR[o]) * cdR[o] -
                static_cast<double>(cdL[j]) * cdL[j] - static_cast<double>(cdR[j]) * cdR[j];
          ej = std::max(ej, 0.0);
        }
      }
      if (bj != SIZE_MAX) {  // refine within +-D frames of it at full rate
        const std::size_t x0 = lo + bj * D;
        const std::size_t a = std::max(lo, x0 > D ? x0 - D : 0), b = std::min(hi, x0 + D);
        for (std::size_t x = a; x <= b; ++x) {
          const double v = score(q, eq, x);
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
    const std::size_t m = std::min(H, outFrames - k * H);
    for (int c = 0; c < 2; ++c) {
      const float *t = in[c].data() + q, *h = in[c].data() + best;
      const double rho = std::clamp(ncc(t, h, H), 0.0, 1.0);
      float *y = out[c].data() + k * H;
      for (std::size_t i = 0; i < m; ++i) {
        const double fi = fin[i], fo = 1 - fi;
        const double g = 1 / std::sqrt(fo * fo + fi * fi + 2 * fo * fi * rho);
        y[i] = static_cast<float>(g * (fo * t[i] + fi * h[i]));
      }
    }
    prev = best;
  }
  st.segments = regions;
  st.meanCorr = regions > 1 ? sumCorr / static_cast<double>(regions - 1) : 1;
  if (stats) *stats = st;
  return true;
}

}  // namespace rig::drone
