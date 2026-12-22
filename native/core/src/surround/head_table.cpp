#include "surround/head_table.h"

#include <algorithm>
#include <cmath>
#include <cstdint>

#include "num/js_math.h"

namespace rig::surround {
namespace {
constexpr int kAz = 36, kEl = 8, kDataTaps = 128;
constexpr int kLead = 8;  // frames, at rates other than the data's
constexpr double kAzStep = 10, kElStep = 15, kElMin = -30;
#include "surround/head_table.inc"
static_assert(sizeof(kTableTaps) / sizeof(kTableTaps[0]) == kAz * kEl * kDataTaps);
static_assert(sizeof(kTableDelay) / sizeof(kTableDelay[0]) == kAz * kEl);
}  // namespace

HeadTable::HeadTable(double sr) : sr_(sr) {
  const double k = sr / 48000;
  taps_ = std::clamp(static_cast<int>(std::ceil(kTaps48 * k / 4)) * 4, 16, kMaxTaps);
  fir_ = taps_ + 4;
  h_.assign(static_cast<std::size_t>(kAz * kEl * taps_), 0.0f);
  delay_.resize(kAz * kEl);
  const int fade = taps_ / 8;
  std::vector<double> wrap(static_cast<std::size_t>(taps_));
  for (int d = 0; d < kAz * kEl; ++d) {
    const std::int16_t *const x = kTableTaps + d * kDataTaps;
    float *const y = h_.data() + d * taps_;
    delay_[static_cast<std::size_t>(d)] = static_cast<float>(kTableDelay[d] * 1e-9 * sr);
    for (int i = 0; i < taps_; ++i) {
      double v;
      if (k == 1) {
        v = x[i];
      } else {
        // the response read between its taps: a windowed sinc, low-passed at the lower of the two rates
        // (a few frames of lead for both ears: the first tap is the loudest, and its sinc starts before it)
        const double at = (i - kLead) / k, cut = std::min(1.0, k);
        v = 0;
        for (int j = std::max(0, static_cast<int>(at) - 15); j <= std::min(kDataTaps - 1, static_cast<int>(at) + 16); ++j) {
          const double u = at - j, w = u / 16.5, p = js::kPi * u * cut;
          if (std::fabs(w) >= 1) continue;
          v += x[j] * (std::fabs(p) < 1e-9 ? 1 : std::sin(p) / p) * (0.5 + 0.5 * std::cos(js::kPi * w)) * cut;
        }
        v /= k;
      }
      if (i >= taps_ - fade) v *= 0.5 + 0.5 * std::cos(js::kPi * (i - (taps_ - fade) + 1) / (fade + 1));
      y[i] = static_cast<float>(v * static_cast<double>(kTableScale));
    }
  }
}

void HeadTable::ear(double az, double el, float *h, double &delay) const {
  double a = std::fmod(az, 360.0) / kAzStep;
  if (a < 0) a += kAz;
  const double e = std::clamp((el - kElMin) / kElStep, 0.0, static_cast<double>(kEl - 1));
  const int a0 = static_cast<int>(a) % kAz, a1 = (a0 + 1) % kAz;
  const int e0 = std::min(static_cast<int>(e), kEl - 2), e1 = e0 + 1;
  const float fa = static_cast<float>(a - std::floor(a)), fe = static_cast<float>(e - e0);
  const int at[4] = {e0 * kAz + a0, e0 * kAz + a1, e1 * kAz + a0, e1 * kAz + a1};
  const float w[4] = {(1 - fe) * (1 - fa), (1 - fe) * fa, fe * (1 - fa), fe * fa};
  delay = 0;
  std::fill(h, h + taps_, 0.0f);
  for (int k = 0; k < 4; ++k) {
    const float *const x = h_.data() + at[k] * taps_;
    for (int i = 0; i < taps_; ++i) h[i] += w[k] * x[i];
    delay += static_cast<double>(w[k]) * static_cast<double>(delay_[static_cast<std::size_t>(at[k])]);
  }
}

void HeadTable::filters(double az, double el, EarFilter &left, EarFilter &right) const {
  EarFilter *const out[2] = {&left, &right};
  for (int side = 0; side < 2; ++side) {
    float h[kMaxTaps];
    double d;
    ear(side ? -az : az, el, h, d);
    // the farther ear is later, the nearer one is not; the fraction of a frame by cubic interpolation (1 frame more
    // for both ears)
    d = std::clamp(d, 0.0, static_cast<double>(kMaxDelay - 1));
    EarFilter &o = *out[side];
    o.delay = static_cast<int>(d);
    const double f = 1 + (d - o.delay);
    const float c[4] = {static_cast<float>(-(f - 1) * (f - 2) * (f - 3) / 6), static_cast<float>(f * (f - 2) * (f - 3) / 2),
                        static_cast<float>(-f * (f - 1) * (f - 3) / 2), static_cast<float>(f * (f - 1) * (f - 2) / 6)};
    std::fill(o.h, o.h + kFirTaps, 0.0f);
    for (int j = 0; j < 4; ++j)
      for (int i = 0; i < taps_; ++i) o.h[i + j] += h[i] * c[j];
  }
}

}  // namespace rig::surround
