// The level of a plugin's own notes on one instrument (ATTACK, D73: plugin API 1.3 `play.level`; Op::PluginLevel).
//
// A note-on from a plugin tags its voice (Command::sub kNotePlugin, VoicePool's VoiceTags). While the level is not at
// rest (1, no ramp, no cut), the tagged voices render into a bus of their own, which is scaled sample by sample, filtered
// and added to the instrument's bus; every other voice renders where it always did. At rest nothing is split, so an
// instrument no plugin has turned down renders bit for bit as before.
//
// - `move`: level and cut run from where they are now to the target (a raised cosine; the cut in octaves), from the
//   command's own frame.
// - `settle`: the session is over. Notes that are leaving keep the level they have (they would swell back up in their
//   release otherwise); the level is 1 again once they are gone, or runs there in a second when a new session's first
//   note comes before that.
// - A voice that changes hands (a mono line's next note is the player's, the player presses a key the plugin holds)
//   crosses between the two buses in 30 ms.
//
// The cut is a 12 dB/octave low-pass as a trapezoidal state-variable filter: it can sweep at any speed without a tick.
// Audio thread only; fixed storage.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>

#include "num/js_math.h"

namespace rig::inst {

inline constexpr double kPluginLevelMax = 1.5, kPluginLevelSecMin = 0.05, kPluginLevelSecMax = 60;
inline constexpr double kPluginCutMin = 1000, kPluginCutOff = 20000;  // Hz; 20 kHz = open, no filter
inline constexpr double kPluginSettleSec = 1.0;

/** A ramp from one level (and cut) to another; the control side keeps the same one (Perform::levels_). */
struct LevelRamp {
  double from = 1, to = 1, cutFrom = kPluginCutOff, cutTo = kPluginCutOff;
  double t0 = 0, dur = 0;  // s
  /** 0..1 along the raised cosine at t. */
  double shape(double t) const {
    const double x = dur > 0 ? (t - t0) / dur : 1;
    return x <= 0 ? 0 : x >= 1 ? 1 : (1 - js::cos(js::kPi * x)) / 2;
  }
  double level(double t) const { return from + (to - from) * shape(t); }
  double cut(double t) const {
    return cutFrom == cutTo ? cutTo : cutFrom * js::pow(cutTo / cutFrom, shape(t));
  }
  bool done(double t) const { return t >= t0 + dur; }
  bool atRest(double t) const { return done(t) && to == 1 && cutTo >= kPluginCutOff; }
};

/** Which voices of a pool are a plugin's (VoicePool derives from it). */
class VoiceTags {
 public:
  virtual ~VoiceTags() = default;
  /** The next voice made is (not) a plugin's. */
  void tagNext(bool plugin) { next_ = plugin; }
  /** The held voices playing `note` are (not) a plugin's from now on (30 ms). */
  virtual void retag(int note, bool plugin) = 0;
  virtual bool anyTagged() const = 0;

 protected:
  bool next_ = false;
};

class SourceLevel {
 public:
  static constexpr std::size_t kMax = 128;
  static constexpr double kCross = 0.03;

  void move(const LevelRamp &r) {
    ramp_ = r;
    settling_ = false;
  }
  /** From where it is now at t. */
  void moveFromNow(double to, double secs, double cut, double t) {
    LevelRamp r;
    r.from = ramp_.level(t);
    r.to = to;
    r.cutFrom = ramp_.cut(t);
    r.cutTo = cut;
    r.t0 = t;
    r.dur = secs;
    move(r);
  }
  void settle(double t) {
    if (settling_) return;
    ramp_.from = ramp_.to = ramp_.level(t);
    ramp_.cutFrom = ramp_.cutTo = ramp_.cut(t);
    ramp_.dur = 0;
    ramp_.t0 = t;
    settling_ = true;
  }
  /** A plugin's note starts at t. */
  void onNote(double t) {
    if (settling_) moveFromNow(1, kPluginSettleSec, kPluginCutOff, t);
  }
  double level(double t) const { return ramp_.level(t); }
  double cut(double t) const { return ramp_.cut(t); }
  /** Where the cut is heading (a `move` that doesn't name one leaves it so). */
  double cutTarget() const { return settling_ ? kPluginCutOff : ramp_.cutTo; }
  bool settling() const { return settling_; }

  /** Before the voices of a quantum: whether the tagged ones need their own bus. `tags` may be null. */
  bool begin(double t, double sr, std::size_t n, const VoiceTags *tags) {
    if (settling_ && !(tags && tags->anyTagged())) {
      ramp_ = LevelRamp{};
      settling_ = false;
    }
    t_ = t;
    sr_ = sr;
    split_ = !(ramp_.atRest(t) && cutMix_ == 0);
    if (split_) {
      std::memset(l_, 0, n * sizeof(float));
      std::memset(r_, 0, n * sizeof(float));
      std::memset(x_, 0, n * sizeof(float));
    } else {
      std::memset(ic_, 0, sizeof ic_);
    }
    return split_;
  }

  /** One voice: draw(l, r, x) adds it to buffers. m0 / m1 = its share on the plugin's bus at the quantum's ends;
   *  `x` = the instrument's extra mono bus (the organ's key click) or null, `r` null = a mono instrument. */
  template <class Draw>
  void voice(float m0, float m1, std::size_t n, float *l, float *r, float *x, Draw &&draw) {
    if (!split_ || (m0 == 0 && m1 == 0)) {
      draw(l, r, x);
    } else if (m0 == 1 && m1 == 1) {
      draw(l_, r ? r_ : nullptr, x ? x_ : nullptr);
    } else {
      alignas(16) float a[3][kMax] = {};
      draw(a[0], r ? a[1] : nullptr, x ? a[2] : nullptr);
      float *const main[3] = {l, r, x}, *const own[3] = {l_, r_, x_};
      for (int c = 0; c < 3; ++c) {
        if (!main[c]) continue;
        for (std::size_t i = 0; i < n; ++i) {
          const float m = m0 + (m1 - m0) * static_cast<float>(i + 1) / static_cast<float>(n);
          own[c][i] += a[c][i] * m;
          main[c][i] += a[c][i] * (1 - m);
        }
      }
    }
  }

  /** After the voices: the plugin's bus, scaled and cut, into the instrument's. */
  void end(std::size_t n, float *l, float *r, float *x) {
    if (!split_) return;
    alignas(16) float g[kMax];
    gains(g, n);
    float *const own[3] = {l_, r ? r_ : nullptr, x ? x_ : nullptr}, *const main[3] = {l, r, x};
    filter(own, n);
    for (int c = 0; c < 3; ++c)
      if (main[c])
        for (std::size_t i = 0; i < n; ++i) main[c][i] += own[c][i] * g[i];
  }

 private:
  void gains(float *g, std::size_t n) const {
    if (ramp_.done(t_) || ramp_.from == ramp_.to) {
      std::fill(g, g + n, static_cast<float>(ramp_.to));
      return;
    }
    // cos(a + i step) by rotation, exact again at every quantum
    const double step = js::kPi / (ramp_.dur * sr_);
    double a = js::kPi * (t_ - ramp_.t0) / ramp_.dur;
    double s = js::sin(a), c = js::cos(a);
    const double sd = js::sin(step), cd = js::cos(step), mid = (ramp_.from + ramp_.to) / 2,
                 half = (ramp_.from - ramp_.to) / 2;
    for (std::size_t i = 0; i < n; ++i) {
      g[i] = static_cast<float>(a <= 0 ? ramp_.from : a >= js::kPi ? ramp_.to : mid + half * c);
      const double c1 = c * cd - s * sd;
      s = s * cd + c * sd;
      c = c1;
      a += step;
    }
  }
  void filter(float *const ch[3], std::size_t n) {
    const bool on = ramp_.cutTo < kPluginCutOff || (!ramp_.done(t_) && ramp_.cutFrom < kPluginCutOff);
    if (!on && cutMix_ == 0) return;
    const double cross = (on ? 1 : -1) / (kCross * sr_), k = std::sqrt(2.0);
    constexpr std::size_t kStep = 16;
    for (std::size_t o = 0; o < n; o += kStep) {
      const double hz = std::min(ramp_.cut(t_ + static_cast<double>(o) / sr_), 0.45 * sr_);
      const double g = std::tan(js::kPi * hz / sr_), a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
      const std::size_t e = std::min(n, o + kStep);
      const double mix0 = cutMix_;
      for (int c = 0; c < 3; ++c) {
        if (!ch[c]) continue;
        double &z1 = ic_[c][0], &z2 = ic_[c][1];
        cutMix_ = mix0;
        for (std::size_t i = o; i < e; ++i) {
          cutMix_ = std::clamp(cutMix_ + cross, 0.0, 1.0);
          const double x = ch[c][i], v3 = x - z2, v1 = a1 * z1 + a2 * v3, v2 = z2 + a2 * z1 + a3 * v3;
          z1 = 2 * v1 - z1;
          z2 = 2 * v2 - z2;
          ch[c][i] = static_cast<float>(x + (v2 - x) * cutMix_);
        }
      }
    }
  }

  LevelRamp ramp_;
  bool settling_ = false, split_ = false;
  double t_ = 0, sr_ = 48000, cutMix_ = 0;
  double ic_[3][2] = {};
  alignas(16) float l_[kMax] = {}, r_[kMax] = {}, x_[kMax] = {};
};

}  // namespace rig::inst
