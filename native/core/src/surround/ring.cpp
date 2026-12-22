#include "surround/ring.h"

#include <algorithm>
#include <cmath>
#include <cstring>

#include "surround/fir.h"

namespace rig::surround {
namespace {
struct Dir {
  double az, el;
};
constexpr Dir kPairDirs[] = {{52, 8}, {104, 5}, {152, 8}, {60, 52}};
constexpr Dir kMidDirs[] = {{0, 5}, {180, 5}};
/** The table is as loud as its input by ear (K-weighted); music has more of its energy low, where that is 1.5 dB less. */
constexpr float kGain = 1.19f;
}  // namespace

void Ring::clear() {
  std::memset(x_, 0, sizeof x_);
  std::memset(hSum_, 0, sizeof hSum_);
  std::memset(hDiff_, 0, sizeof hDiff_);
  std::memset(dark_, 0, sizeof dark_);
  heard_ = false;
  tail_ = 0;
}

void Ring::add(int d, const float *x, float g0, float g1) {
  if (g0 == 0 && g1 == 0) return;
  addRamp(x, g0, g1, x_[d]);
  heard_ = true;
}

void Ring::drop() {
  std::memset(x_, 0, sizeof x_);
  heard_ = false;
}

void Ring::aim(const HeadTable &table) {
  std::memset(sum_, 0, sizeof sum_);
  std::memset(diff_, 0, sizeof diff_);
  EarFilter left, right;
  int longest = 0;
  const int n = table.taps() + 4;
  for (int p = 0; p < kPairsN + 2; ++p) {
    const Dir d = p < kPairsN ? kPairDirs[p] : kMidDirs[p - kPairsN];
    table.filters(d.az, d.el, left, right);  // from the right: the right ear is the near one
    for (int i = 0; i < n; ++i) {
      sum_[p][right.delay + i] += 0.5f * right.h[i];
      sum_[p][left.delay + i] += 0.5f * left.h[i];
      if (p >= kPairsN) continue;
      diff_[p][right.delay + i] += 0.5f * right.h[i];
      diff_[p][left.delay + i] -= 0.5f * left.h[i];
    }
    longest = std::max({longest, left.delay + n, right.delay + n});
  }
  taps_ = std::min(kLong, (longest + 3) / 4 * 4);
  ready_ = true;
}

void Ring::render(const Mix &mix, const HeadTable &table, double sr, float *const out[2]) {
  if (heard_) tail_ = static_cast<int>(kHistR / kQ) + 1;
  else if (tail_ <= 0) return;
  else --tail_;
  heard_ = false;
  if (!ready_) aim(table);
  for (int p = 0; p < kPairsN + 2; ++p) {
    float *const hs = hSum_[p];
    std::memmove(hs, hs + kQ, (kHistR - kQ) * sizeof(float));
    float *const s = hs + kHistR - kQ;
    if (p >= kPairsN) {
      std::memcpy(s, x_[kFront + p - kPairsN], kQ * sizeof(float));
      continue;
    }
    float *const hd = hDiff_[p];
    std::memmove(hd, hd + kQ, (kHistR - kQ) * sizeof(float));
    float *const d = hd + kHistR - kQ;
    const float *const l = x_[2 * p], *const r = x_[2 * p + 1];
    for (std::size_t i = 0; i < kQ; ++i) {
      s[i] = l[i] + r[i];
      d[i] = r[i] - l[i];
    }
  }
  if (mix.head()) {
    alignas(16) float mid[kQ] = {}, side[kQ] = {};
    for (int p = 0; p < kPairsN + 2; ++p) {
      fir(hSum_[p] + kHistR - kQ, sum_[p], taps_, mid);
      if (p < kPairsN) fir(hDiff_[p] + kHistR - kQ, diff_[p], taps_, side);
    }
    for (std::size_t i = 0; i < kQ; ++i) {
      const float m = mid[i], s = side[i];
      mid[i] = m - s;   // left
      side[i] = m + s;  // right
    }
    addRamp(mid, kGain * mix.head0, kGain * mix.head1, out[0]);
    addRamp(side, kGain * mix.head0, kGain * mix.head1, out[1]);
  }
  if (mix.speak()) {
    const float c = onePole(1800, sr);
    for (int k = 0; k < kRing; ++k) {
      const Dir d = k < kFront ? kPairDirs[k / 2] : kMidDirs[k - kFront];
      const double az = (k < kFront && k % 2 == 0 ? -d.az : d.az) * js::kPi / 180;
      const double th = (std::sin(az) * std::cos(d.el * js::kPi / 180) * 0.92 + 1) * js::kPi / 4;
      const bool behind = std::cos(az) < -0.2;
      alignas(16) float y[kQ];
      float z = dark_[k];
      for (std::size_t i = 0; i < kQ; ++i) {
        z += c * (x_[k][i] - z);
        y[i] = behind ? 0.7f * x_[k][i] + 0.3f * z : x_[k][i];
      }
      dark_[k] = z;
      const float g[2] = {kGain * static_cast<float>(std::cos(th)), kGain * static_cast<float>(std::sin(th))};
      for (int e = 0; e < 2; ++e) addRamp(y, g[e] * mix.speak0, g[e] * mix.speak1, out[e]);
    }
  }
  std::memset(x_, 0, sizeof x_);
}

}  // namespace rig::surround
