#include "surround/room.h"

#include <algorithm>
#include <cmath>
#include <cstring>

#include "surround/fir.h"

namespace rig::surround {
namespace {

/** The hall's strongest reflections for a source 60 degrees left, 6 m away, the listener a little off the middle: ms after
 *  the direct sound, the ring's direction (for the source on the left; mirrored for the right), gain, walls met. */
struct Reflection {
  float ms;
  RingBus to;
  float gain;
  int walls;
};
constexpr Reflection kReflections[] = {
    {3.76f, kFrontL, .617f, 1},  {17.25f, kFrontL, .378f, 1}, {19.29f, kFrontL, .267f, 2}, {21.21f, kHighL, .339f, 1},
    {23.07f, kFront, .323f, 1},  {24.83f, kFront, .233f, 2},  {31.46f, kFrontL, .201f, 2}, {31.49f, kHighL, .201f, 2},
    {32.97f, kFrontL, .195f, 2}, {33.18f, kHighL, .194f, 2},  {34.60f, kBackL, .252f, 1},  {35.77f, kHighL, .185f, 2},
    {35.98f, kBackL, .184f, 2},  {42.63f, kBackL, .164f, 2},  {45.00f, kBackL, .157f, 2},  {60.17f, kSideR, .169f, 1},
    {61.11f, kSideR, .125f, 2},  {62.68f, kBack, .123f, 2},   {67.50f, kSideR, .116f, 2},  {68.36f, kFrontR, .115f, 2},
    {74.38f, kSideR, .107f, 2},  {78.57f, kSideR, .102f, 2}};

RingBus mirrored(RingBus d) {
  return d >= kFront ? d : static_cast<RingBus>(d ^ 1);
}

constexpr double kTail = 2.6;        // s to -60 dB, below about 1 kHz
constexpr double kTailHigh = 1.1;    // at 5 kHz
constexpr double kLineMs[] = {29.85, 33.35, 38.90, 42.77, 46.90, 49.98, 54.52, 58.27};
/** The all-passes that make the copies of the song's Room unlike each other, ms; none shorter than a quantum. */
constexpr double kApartMs[12][3] = {{3.1, 5.9, 11.3}, {3.7, 6.7, 10.1}, {4.3, 7.3, 12.7}, {3.3, 8.3, 9.7},
                                    {4.7, 6.1, 13.1}, {3.5, 7.9, 10.7}, {4.1, 5.5, 12.1}, {3.9, 8.9, 11.9},
                                    {4.9, 7.1, 9.1},  {3.2, 6.5, 13.7}, {4.5, 8.1, 10.3}, {3.6, 5.3, 12.5}};

}  // namespace

RoomShare roomShare(double metres) {
  // against the direct sound, dB: near, middle, far, horizon
  constexpr double kAt[] = {2.5, 6, 16, 45}, kEarly[] = {-15, -10, -7, -5}, kLate[] = {-19, -14, -9, -4};
  // the room is darker than the sound, so the ear misses this much of the whole
  constexpr double kMakeUp[] = {0.1, 0.3, 0.6, 1.1};
  const double m = std::clamp(metres, kAt[0], kAt[3]);
  int k = 0;
  while (k < 2 && m > kAt[k + 1]) ++k;
  const double x = std::log(m / kAt[k]) / std::log(kAt[k + 1] / kAt[k]);
  const double e = std::pow(10, (kEarly[k] + (kEarly[k + 1] - kEarly[k]) * x) / 20);
  const double l = std::pow(10, (kLate[k] + (kLate[k + 1] - kLate[k]) * x) / 20);
  const double d = std::pow(10, (kMakeUp[k] + (kMakeUp[k + 1] - kMakeUp[k]) * x) / 20) / std::sqrt(1 + e * e + l * l);
  return {static_cast<float>(d), static_cast<float>(e * d), static_cast<float>(l * d)};
}

// ---- parts ------------------------------------------------------------------------------------------------------------

void Room::Line::read(float *y) const {
  const std::size_t n = x.size(), a = std::min(kQ, n - at);
  std::memcpy(y, x.data() + at, a * sizeof(float));
  if (a < kQ) std::memcpy(y + a, x.data(), (kQ - a) * sizeof(float));
}

void Room::Line::write(const float *y) {
  const std::size_t n = x.size(), a = std::min(kQ, n - at);
  std::memcpy(x.data() + at, y, a * sizeof(float));
  if (a < kQ) std::memcpy(x.data(), y + a, (kQ - a) * sizeof(float));
  at = (at + kQ) % n;
}

void Room::AllPass::process(float *x) {
  alignas(16) float d[kQ], w[kQ];
  line.read(d);
  for (std::size_t i = 0; i < kQ; ++i) {
    const float y = d[i] - g * x[i];
    w[i] = x[i] + g * y;
    x[i] = y;
  }
  line.write(w);
}

Room::Room(double sr) : sr_(sr) {
  const auto frames = [sr](double ms) { return static_cast<std::size_t>(std::lround(ms * 0.001 * sr)); };
  std::size_t n = 1;
  while (n < frames(80) + 2 * kQ) n *= 2;
  mask_ = n - 1;
  for (int c = 0; c < 2; ++c) {
    past_[c].assign(n, 0.0f);
    past2_[c].assign(n, 0.0f);
  }
  double e = 0;
  for (const Reflection &r : kReflections) e += static_cast<double>(r.gain) * static_cast<double>(r.gain);
  for (int t = 0; t < kTaps; ++t) {
    delay_[t] = static_cast<int>(frames(static_cast<double>(kReflections[t].ms)));
    gain_[t] = kReflections[t].gain / static_cast<float>(std::sqrt(e));
  }
  cHigh_ = onePole(160, sr);
  cLow_ = onePole(6000, sr);
  cTone_ = onePole(1700, sr);  // the tail starts darker than the sound
  c2_ = onePole(3000, sr);
  pre_.size(frames(35));
  soften_[0].line.size(frames(5.3));
  soften_[1].line.size(frames(12.7));
  double mean = 0;
  for (int k = 0; k < kLines; ++k) {
    lines_[k].size(frames(kLineMs[k]));
    const double sec = static_cast<double>(lines_[k].x.size()) / sr;
    const double low = std::pow(10, -3 * sec / kTail), high = std::pow(10, -3 * sec / kTailHigh);
    // a one-pole (1 - a) / (1 - a z^-1) that is high / low at 5 kHz
    const double r = high / low * (high / low), c = std::cos(2 * js::kPi * std::min(5000.0, 0.4 * sr) / sr);
    const double b = (1 - r * c) / (1 - r), a = b - std::sqrt(b * b - 1);
    damp_[k] = static_cast<float>(a);
    keep_[k] = static_cast<float>(low);
    mean += low * low / kLines;
  }
  lateGain_ = static_cast<float>(1.16 * std::sqrt((1 - mean) / kLines));  // the whole tail as strong as what went in
  for (int s = 0; s < kSpread; ++s)
    for (int k = 0; k < kStages; ++k) apart_[s][k].line.size(frames(kApartMs[s][k]));
  ring4_ = static_cast<int>(1.4 * kTail * sr / static_cast<double>(kQ));
  ring_.clear();
}

float Room::level(Level &l, float before, float after) const {
  const double keep = 1 - static_cast<double>(kQ) / (2.0 * sr_);
  if (before + after > 1e-9f) {
    l.in = l.in * keep + static_cast<double>(before);
    l.out = l.out * keep + static_cast<double>(after);
  }
  const double want = std::clamp(std::sqrt(l.in / std::max(l.out, 1e-30)), 0.7, 4.0);
  l.gain += static_cast<float>((want - static_cast<double>(l.gain)) *
                               std::min(1.0, static_cast<double>(kQ) / (0.1 * sr_)));
  return l.gain;
}

float Room::cutLows(float *x, float (&z)[2]) const {
  float a = z[0], b = z[1];
  for (std::size_t i = 0; i < kQ; ++i) {
    a += cHigh_ * (x[i] - a);
    const float u = x[i] - a;
    b += cHigh_ * (u - b);
    x[i] = u - b;
  }
  z[0] = a;
  z[1] = b;
  return energy(x);
}

void Room::clear() {
  const auto zero = [](std::vector<float> &v) { std::memset(v.data(), 0, v.size() * sizeof(float)); };
  for (int c = 0; c < 2; ++c) {
    zero(past_[c]);
    zero(past2_[c]);
  }
  zero(pre_.x);
  for (AllPass &a : soften_) zero(a.line.x);
  for (Line &l : lines_) zero(l.x);
  for (auto &s : apart_)
    for (AllPass &a : s) zero(a.line.x);
  std::memset(z_, 0, sizeof z_);
  std::memset(zz_, 0, sizeof zz_);
  std::memset(zEarly_, 0, sizeof zEarly_);
  zTone_ = 0;
  std::memset(zd_, 0, sizeof zd_);
  spreadLeft_[0] = spreadLeft_[1] = left_ = 0;
  ring_.clear();
}

// ---- a quantum ----------------------------------------------------------------------------------------------------------

void Room::feed(const float *const ear[2], float e0, float e1, float l0, float l1) {
  for (int c = 0; c < 2; ++c) {
    addRamp(ear[c], e0, e1, in_[0][c]);
    addRamp(ear[c], l0, l1, in_[1][c]);
  }
  fed_ = true;
}

void Room::early() {
  float before = 0, after = 0;
  float *const y[2] = {in_[0][0], in_[0][1]};
  for (int c = 0; c < 2; ++c) {
    before += cutLows(y[c], z_[0][c]);
    float z = zEarly_[c];
    for (std::size_t i = 0; i < kQ; ++i) y[c][i] = z += cLow_ * (y[c][i] - z);
    zEarly_[c] = z;
    after += energy(y[c]);
  }
  const float g0 = level_[0].gain, g1 = level(level_[0], before, after);
  const float s = (g1 - g0) / static_cast<float>(kQ);
  for (int c = 0; c < 2; ++c) {
    float z = zz_[c];
    for (std::size_t i = 0; i < kQ; ++i) {
      const float v = y[c][i] * (g0 + s * static_cast<float>(i + 1));
      z += c2_ * (v - z);
      past_[c][(w_ + i) & mask_] = v;
      past2_[c][(w_ + i) & mask_] = z;
    }
    zz_[c] = z;
    for (int t = 0; t < kTaps; ++t) {
      const float *const p = kReflections[t].walls > 1 ? past2_[c].data() : past_[c].data();
      const std::size_t a = (w_ - static_cast<std::size_t>(delay_[t])) & mask_;
      alignas(16) float x[kQ];
      const std::size_t k = std::min(kQ, mask_ + 1 - a);
      std::memcpy(x, p + a, k * sizeof(float));
      if (k < kQ) std::memcpy(x + k, p, (kQ - k) * sizeof(float));
      ring_.add(c ? mirrored(kReflections[t].to) : kReflections[t].to, x, gain_[t], gain_[t]);
    }
  }
  w_ = (w_ + kQ) & mask_;
}

void Room::late() {
  alignas(16) float x[kQ], y[kQ], v[kLines][kQ], sum[kQ] = {};
  float before = 0, z0 = zTone_;
  for (int c = 0; c < 2; ++c) before += cutLows(in_[1][c], z_[1][c]);
  for (std::size_t i = 0; i < kQ; ++i) x[i] = z0 += cTone_ * (0.7071f * (in_[1][0][i] + in_[1][1][i]) - z0);
  zTone_ = z0;
  const float g0 = level_[1].gain, g1 = level(level_[1], before, energy(x));
  std::memset(y, 0, sizeof y);
  addRamp(x, g0, g1, y);
  pre_.read(x);
  pre_.write(y);
  for (AllPass &a : soften_) a.process(x);
  for (int k = 0; k < kLines; ++k) {
    lines_[k].read(v[k]);
    float z = zd_[k];
    const float a = damp_[k], g = keep_[k] * (1 - a);
    for (std::size_t i = 0; i < kQ; ++i) {
      z = g * v[k][i] + a * z;
      v[k][i] = z;
      sum[i] += z;
    }
    zd_[k] = z;
  }
  for (int k = 0; k < kLines; ++k) {
    // a reflection of the eight (I - 2/8 11'): loses nothing, mixes every line into every other
    const float sign = k % 3 == 1 ? -1.0f : 1.0f;
    for (std::size_t i = 0; i < kQ; ++i) y[i] = v[k][i] - 0.25f * sum[i] + sign * x[i];
    lines_[k].write(y);
    ring_.add(k, v[k], lateGain_, lateGain_);
  }
}

void Room::spread(const Bus &in, bool echo) {
  int &left = spreadLeft_[echo ? 1 : 0];
  if (energy(in.ch[0]) + (in.channels > 1 ? energy(in.ch[1]) : 0.0f) > 1e-14f) left = 20;  // the all-passes' own end
  if (left <= 0) return;
  --left;
  // each side of the return on its own side of the listener, from several directions, each copy unlike the others.
  // Together 1.4 dB stronger than what comes in: the placed sound the Room is fed from is that much weaker
  struct To {
    int bus;
    float gain;
  };
  constexpr To kRoom[4] = {{kFrontL, .55f}, {kSideL, .49f}, {kBackL, .49f}, {kHighL, .347f}};
  constexpr To kEcho[2][2] = {{{kFrontL, .345f}, {kSideL, .345f}}, {{kSideL, .345f}, {kBackL, .345f}}};
  const int first = echo ? 8 : 0, n = echo ? 2 : 4;
  for (int c = 0; c < 2; ++c) {
    const float *const x = in.ch[in.channels > 1 ? c : 0];
    for (int k = 0; k < n; ++k) {
      alignas(16) float y[kQ];
      std::memcpy(y, x, sizeof y);
      for (AllPass &a : apart_[first + 2 * k + c]) a.process(y);
      if (!echo) ring_.add(kRoom[k].bus + c, y, kRoom[k].gain, kRoom[k].gain);
      else
        for (const To &t : kEcho[k]) ring_.add(t.bus + c, y, t.gain, t.gain);
    }
  }
}

void Room::render(const Mix &mix, const HeadTable &table, float *const out[2]) {
  if (fed_) left_ = ring4_;
  if (left_ > 0) {
    early();
    late();
    --left_;
  }
  fed_ = false;
  std::memset(in_, 0, sizeof in_);
  ring_.render(mix, table, sr_, out);
}

}  // namespace rig::surround
