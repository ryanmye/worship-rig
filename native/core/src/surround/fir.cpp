#include "surround/fir.h"

#include <algorithm>
#include <cmath>
#include <cstring>

namespace rig::surround {
namespace {
#if defined(__GNUC__) || defined(__clang__)
using Four = float __attribute__((vector_size(16)));  // NEON or SSE; left to itself the compiler makes pairs of the taps
#else
struct Four {
  float v[4];
  friend Four operator+(Four a, const Four &b) {
    for (int i = 0; i < 4; ++i) a.v[i] += b.v[i];
    return a;
  }
  friend Four operator*(Four a, const Four &b) {
    for (int i = 0; i < 4; ++i) a.v[i] *= b.v[i];
    return a;
  }
};
#endif
Four load(const float *p) {
  Four v;
  std::memcpy(&v, p, sizeof v);
  return v;
}
}  // namespace

void fir(const float *x, const float *h, int taps, float *out) {
  constexpr std::size_t kLanes = 8, kBlock = 4 * kLanes;  // eight sums at a time stay in registers over all the taps
  static_assert(kQ % kBlock == 0);
  for (std::size_t i = 0; i < kQ; i += kBlock) {
    Four s[kLanes];
    for (std::size_t v = 0; v < kLanes; ++v) s[v] = load(out + i + 4 * v);
    const float *p = x + i;
    for (int k = 0; k < taps; ++k, --p) {
      const Four c = {h[k], h[k], h[k], h[k]};
      for (std::size_t v = 0; v < kLanes; ++v) s[v] = s[v] + c * load(p + 4 * v);
    }
    std::memcpy(out + i, s, sizeof s);
  }
}

double loudness(const float *const x[2], float (&z)[2], float c) {
  float s0 = 0, s1 = 0, w0 = z[0], w1 = z[1];
  for (std::size_t i = 0; i < kQ; ++i) {
    w0 += c * (x[0][i] - w0);
    w1 += c * (x[1][i] - w1);
    const float a = x[0][i] + 0.585f * (x[0][i] - w0), b = x[1][i] + 0.585f * (x[1][i] - w1);
    s0 += a * a;
    s1 += b * b;
  }
  z[0] = w0;
  z[1] = w1;
  return static_cast<double>(s0) + static_cast<double>(s1);
}

void Level::start(double prior) {
  in = 1e-6;  // about -80 dBFS for a tenth of a second: gone with the first real sound
  out = in / (prior * prior);
  gain = static_cast<float>(prior);
}

float Level::next(double eIn, double eOut, double lo, double hi, double sr) {
  const double keep = 1 - static_cast<double>(kQ) / (2.0 * sr);  // 2 s
  if (eIn + eOut > 1e-9) {
    in = in * keep + eIn;
    out = out * keep + eOut;
  }
  const double want = std::clamp(std::sqrt(in / std::max(out, 1e-30)), lo, hi);
  gain += static_cast<float>((want - static_cast<double>(gain)) * std::min(1.0, static_cast<double>(kQ) / (0.06 * sr)));
  return gain;
}

}  // namespace rig::surround
