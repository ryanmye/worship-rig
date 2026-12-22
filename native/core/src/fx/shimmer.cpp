#include "fx/shimmer.h"

#include <algorithm>
#include <cmath>
#include <cstring>

#include "graph/unit.h"
#include "num/js_math.h"
#include "pffft.h"

namespace rig::fx {
namespace {

constexpr std::size_t Q = kQ;
constexpr float kSilence = 3e-7f;      // -130 dBFS: below it the loop is let go
constexpr double kLow = 220;           // Hz: what comes out lower is left out (the Room's own feed starts at 180)
constexpr double kHigh = 4200;         // Hz: 12 dB an octave above, each time round
constexpr double kTilt = 2200;         // Hz: and 6 dB an octave above this, so that each octave is softer than the last
constexpr double kEnd = 11000;

/** Created once on first use (control side), read-only afterwards, as the convolver's. */
const PFFFT_Setup *setupFor(std::size_t n) {
  static PFFFT_Setup *const s2048 = pffft_new_setup(2048, PFFFT_REAL);
  static PFFFT_Setup *const s4096 = pffft_new_setup(4096, PFFFT_REAL);
  static PFFFT_Setup *const s8192 = pffft_new_setup(8192, PFFFT_REAL);
  static PFFFT_Setup *const s16384 = pffft_new_setup(16384, PFFFT_REAL);
  static PFFFT_Setup *const s32768 = pffft_new_setup(32768, PFFFT_REAL);
  return n <= 2048 ? s2048 : n == 4096 ? s4096 : n == 8192 ? s8192 : n == 16384 ? s16384 : s32768;
}

float *floats(std::size_t n) {
  auto *p = static_cast<float *>(pffft_aligned_malloc(n * sizeof(float)));
  std::memset(p, 0, n * sizeof(float));
  return p;
}

/** How much of a component that comes out at `hz` goes round. */
double weight(double hz) {
  if (hz >= kEnd) return 0;
  const double lo = hz / kLow, hi = hz / kHigh;
  const double l4 = lo * lo * lo * lo, h4 = hi * hi * hi * hi;
  const double x = std::max(0.0, (hz - 0.8 * kEnd) / (0.2 * kEnd));
  const double tl = hz / kTilt;
  return std::sqrt(l4 / (1 + l4) / (1 + h4) / (1 + tl * tl)) * (0.5 + 0.5 * js::cos(js::kPi * x));
}

}  // namespace

Shimmer::Shimmer(double sr) {
  n_ = 4096;
  while (n_ < 32768 && static_cast<double>(n_) < 0.12 * sr) n_ *= 2;  // 8192 at 44.1 and 48 kHz
  hop_ = n_ / 8;
  half_ = n_ / 2;
  third_ = n_ / 6;
  full_ = setupFor(n_);
  short_ = setupFor(half_);
  spec_ = floats(n_);
  work_ = floats(n_);
  tmp_ = floats(n_);
  in_.assign(n_, 0.0f);
  out_.assign(n_, 0.0f);
  win_.resize(n_);
  const auto hann = [](double x) { return 0.5 + 0.5 * js::cos(2 * js::kPi * x); };  // x = -1/2 .. 1/2
  const double n = static_cast<double>(n_);
  for (std::size_t i = 0; i < n_; ++i) win_[i] = static_cast<float>(hann((static_cast<double>(i) - n / 2) / n));
  // A grain is the analysis window (squeezed) times the synthesis window. Over the overlaps they add up to one.
  const auto synthesis = [&](std::vector<float> &w, std::size_t len, std::size_t mid, double factor) {
    w.assign(len, 0.0f);
    const auto at = [&](std::size_t i) {
      const double x = (static_cast<double>(i) - static_cast<double>(mid)) * factor / n;
      return std::fabs(x) >= 0.5 ? 0.0 : hann(x);
    };
    std::vector<double> sum(hop_, 0.0);
    for (std::size_t i = 0; i < len; ++i) sum[i % hop_] += at(i) * at(i);
    for (std::size_t i = 0; i < len; ++i) w[i] = static_cast<float>(at(i) / sum[i % hop_]);
  };
  synthesis(syn2_, half_, half_ / 2, 2);
  synthesis(syn3_, 2 * third_ + 1, third_, 3);
  w2_.assign(n_ / 4, 0.0f);
  w3_.assign(n_ / 6, 0.0f);
  setSampleRate(sr);
}

Shimmer::~Shimmer() {
  pffft_aligned_free(spec_);
  pffft_aligned_free(work_);
  pffft_aligned_free(tmp_);
}

std::size_t Shimmer::bytes() const {
  return sizeof(float) * (3 * n_ + in_.size() + out_.size() + win_.size() + syn2_.size() + syn3_.size() + w2_.size() +
                          w3_.size());
}

void Shimmer::setSampleRate(double sr) {
  const double n = static_cast<double>(n_);  // pffft is unnormalised
  for (std::size_t k = 0; k < w2_.size(); ++k) {
    const double sign = k % 2 ? -1 : 1;  // the middle of the long frame to the middle of the short one
    w2_[k] = k ? static_cast<float>(sign * weight(2 * static_cast<double>(k) * sr / n) / n) : 0.0f;
  }
  for (std::size_t k = 0; k < w3_.size(); ++k)
    w3_[k] = k ? static_cast<float>(weight(3 * static_cast<double>(k) * sr / n) / n) : 0.0f;
}

void Shimmer::reset() {
  std::memset(in_.data(), 0, n_ * sizeof(float));
  std::memset(out_.data(), 0, n_ * sizeof(float));
  w_ = r_ = fill_ = 0;
  quiet_ = 4 * n_;
  have_ = false;
}

void Shimmer::analyse() {
  // the last n_ samples, oldest first
  const std::size_t a = n_ - w_;
  for (std::size_t i = 0; i < a; ++i) tmp_[i] = in_[w_ + i] * win_[i];
  for (std::size_t i = a; i < n_; ++i) tmp_[i] = in_[i - a] * win_[i];
  pffft_transform_ordered(full_, tmp_, spec_, work_, PFFFT_FORWARD);
  have_ = true;
}

void Shimmer::octave(float gain) {
  const std::size_t bins = w2_.size();
  std::memset(tmp_, 0, half_ * sizeof(float));
  for (std::size_t k = 1; k < bins; ++k) {
    const float re = spec_[2 * k], im = spec_[2 * k + 1];
    const float m = w2_[k] / std::sqrt(re * re + im * im + 1e-30f);
    tmp_[2 * k] = (re * re - im * im) * m;
    tmp_[2 * k + 1] = 2 * re * im * m;
  }
  pffft_transform_ordered(short_, tmp_, tmp_, work_, PFFFT_BACKWARD);
  // played from the start of the next hop on
  const std::size_t base = r_ - r_ % hop_ + hop_;
  for (std::size_t i = 0; i < half_; ++i) out_[(base + i) & (n_ - 1)] += tmp_[i] * syn2_[i] * gain;
}

void Shimmer::twelfth(float gain) {
  const std::size_t bins = w3_.size();
  std::memset(tmp_, 0, n_ * sizeof(float));
  for (std::size_t k = 1; k < bins; ++k) {
    const float re = spec_[2 * k], im = spec_[2 * k + 1], a = re * re, b = im * im;
    const float m = w3_[k] / (a + b + 1e-30f);
    tmp_[2 * k] = re * (a - 3 * b) * m;
    tmp_[2 * k + 1] = im * (3 * a - b) * m;
  }
  pffft_transform_ordered(full_, tmp_, tmp_, work_, PFFFT_BACKWARD);
  const std::size_t base = r_ - r_ % hop_ + hop_ + half_ / 2 - third_;  // the same middle as the octave's grain
  for (std::size_t i = 0; i < syn3_.size(); ++i)
    out_[(base + i) & (n_ - 1)] += tmp_[(n_ / 2 + 3 * i - 3 * third_) & (n_ - 1)] * syn3_[i] * gain;
}

bool Shimmer::process(const float *in, float *out, float fifth) {
  float peak = 0;
  for (std::size_t i = 0; i < Q; ++i) peak = std::max(peak, std::fabs(in[i]));
  const bool silent = !(peak > kSilence);
  quiet_ = silent ? std::min(quiet_ + Q, 4 * n_) : 0;
  if (quiet_ >= 3 * n_) {  // the rings are all zeros
    std::memset(out, 0, Q * sizeof(float));
    return false;
  }
  // the frame completed by the previous quantum
  const std::size_t step = fill_ / Q;
  if (step == 0)
    analyse();
  else if (have_ && step == 1)
    octave(1 - 0.2f * fifth);
  else if (have_ && step == 2 && fifth > 0)
    twelfth(0.55f * fifth);
  std::memcpy(out, out_.data() + r_, Q * sizeof(float));
  std::memset(out_.data() + r_, 0, Q * sizeof(float));
  r_ = (r_ + Q) & (n_ - 1);
  if (silent)
    std::memset(in_.data() + w_, 0, Q * sizeof(float));
  else
    std::memcpy(in_.data() + w_, in, Q * sizeof(float));
  w_ = (w_ + Q) & (n_ - 1);
  fill_ = (fill_ + Q) % hop_;
  return true;
}

}  // namespace rig::fx
