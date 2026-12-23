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
// `room` (AFTERGLOW, D97) sends more of the same bus to the song's Room, past the place's own send, so that what a plugin
// plays on a place of the player's can sit further away than the player does. Sampled instruments only, as the fades.
//
// The cut is a 12 dB/octave low-pass as a trapezoidal state-variable filter: it can sweep at any speed without a tick.
// Audio thread only; fixed storage.
#pragma once
#include <algorithm>
#include <bit>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>

#include "dsp/two.h"
#include "num/js_math.h"

namespace rig::inst {

inline constexpr double kPluginLevelMax = 1.5, kPluginLevelSecMin = 0.05, kPluginLevelSecMax = 60;
inline constexpr double kPluginCutMin = 1000, kPluginCutOff = 20000;  // Hz; 20 kHz = open, no filter
inline constexpr double kPluginSettleSec = 1.0;
inline constexpr double kPluginRoomMax = 1;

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
  /** The next voice made is (not) a plugin's; `spot` = its place round the listener (SURROUND, D75), -1 = none. */
  void tagNext(bool plugin, int spot) {
    next_ = plugin;
    nextSpot_ = static_cast<std::int8_t>(spot);
  }
  /** ARP (D76): the next voice made plays at `gain` (Op::NoteOn sub kNoteGain), whatever its velocity. */
  void gainNext(float gain) { nextGain_ = gain; }
  /** The held voices playing `note` are (not) a plugin's from now on (30 ms). */
  virtual void retag(int note, bool plugin) = 0;
  virtual bool anyTagged() const = 0;

 protected:
  bool next_ = false;
  std::int8_t nextSpot_ = -1;
  float nextGain_ = 1;
};

class SourceLevel {
 public:
  static constexpr std::size_t kMax = 128;
  static constexpr double kCross = 0.03;

  void move(const LevelRamp &r) {
    ramp_ = r;
    settling_ = false;
  }
  /** AFTERGLOW (D97): the extra send to the Room, a ramp of its own (`level` = the send, 0 = none). */
  void moveRoom(const LevelRamp &r) { room_ = r; }
  void moveRoomFromNow(double to, double secs, double t) {
    LevelRamp r;
    r.from = room_.level(t);
    r.to = to;
    r.t0 = t;
    r.dur = secs;
    room_ = r;
  }
  double room(double t) const { return room_.level(t); }
  /** From where it is now at t. */
  void moveFromNow(double to, double secs, double cut, double t) {
    if (settling_) moveRoomFromNow(0, secs, t);  // the last session's extra Room goes with its level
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
    room_.from = room_.to = room_.level(t);
    room_.dur = 0;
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
      room_ = noRoom();
      settling_ = false;
    }
    t_ = t;
    sr_ = sr;
    if (!placedNow_) {  // nothing was placed: the next placed voice finds the cut as the unplaced ones have it
      placed_ = Cut{};
      placed_.mix = own_.mix;
    }
    placedNow_ = false;
    split_ = !(ramp_.atRest(t) && own_.mix == 0 && placed_.mix == 0 && !roomy());
    if (split_) {
      std::memset(l_, 0, n * sizeof(float));
      std::memset(r_, 0, n * sizeof(float));
      std::memset(x_, 0, n * sizeof(float));
    } else {
      own_ = placed_ = Cut{};
    }
    return split_;
  }

  /** One voice: draw(l, r, x) adds it to buffers. m0 / m1 = its share on the plugin's bus at the quantum's ends;
   *  `x` = the instrument's extra mono bus (the organ's key click) or null, `r` null = a mono instrument. ARP (D76):
   *  `gain` = the voice's own (VoiceTags::gainNext), 1 = drawn straight into the buses. */
  template <class Draw>
  void voice(float m0, float m1, std::size_t n, float *l, float *r, float *x, float gain, Draw &&draw) {
    if (gain != 1) {
      share(m0, m1, n, l, r, x, [&](float *vl, float *vr, float *vx) {
        alignas(16) float a[3][kMax] = {};
        draw(a[0], vr ? a[1] : nullptr, vx ? a[2] : nullptr);
        float *const to[3] = {vl, vr, vx};
        for (int c = 0; c < 3; ++c)
          if (to[c])
            for (std::size_t i = 0; i < n; ++i) to[c][i] += a[c][i] * gain;
      });
    } else {
      share(m0, m1, n, l, r, x, draw);
    }
  }
  /** One voice at its own level, between the instrument's bus and the plugin's. */
  template <class Draw>
  void share(float m0, float m1, std::size_t n, float *l, float *r, float *x, Draw &&draw) {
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

  /** SURROUND (D75): one voice of a plugin's that is placed: its share on the plugin's side goes whole to `spot` (its
   *  pair's bus), and `p0`..`p1` of that share still plays unplaced (a mode that comes or goes). */
  template <class Draw>
  void voicePlaced(float m0, float m1, float p0, float p1, std::size_t n, float *l, float *r, float *const *spot,
                   Draw &&draw) {
    if (m0 == 1 && m1 == 1 && p0 == 0 && p1 == 0) return draw(spot[0], spot[1], nullptr);
    alignas(16) float a[2][kMax] = {};
    draw(a[0], a[1], nullptr);
    float *const main[2] = {l, r}, *const own[2] = {split_ ? l_ : l, split_ ? r_ : r};
    for (int c = 0; c < 2; ++c)
      for (std::size_t i = 0; i < n; ++i) {
        const float k = static_cast<float>(i + 1) / static_cast<float>(n), m = m0 + (m1 - m0) * k;
        spot[c][i] += a[c][i] * m;
        own[c][i] += a[c][i] * m * (p0 + (p1 - p0) * k);
        main[c][i] += a[c][i] * (1 - m);
      }
  }
  /** SURROUND (D75): the placed voices' bus: the same level and cut. */
  void endPlaced(std::size_t n, float *l, float *r) {
    placedNow_ = true;
    if (!split_) return;
    alignas(16) float g[kMax];
    gains(g, n);
    float *const ch[3] = {l, r, nullptr};
    filter(placed_, ch, n);
    for (std::size_t i = 0; i < n; ++i) {
      l[i] *= g[i];
      r[i] *= g[i];
    }
  }

  /** After the voices: the plugin's bus, scaled and cut, into the instrument's. */
  void end(std::size_t n, float *l, float *r, float *x) {
    if (!split_) return;
    alignas(16) float g[kMax];
    gains(g, n);
    float *const own[3] = {l_, r ? r_ : nullptr, x ? x_ : nullptr}, *const main[3] = {l, r, x};
    filter(own_, own, n);
    for (int c = 0; c < 3; ++c)
      if (main[c])
        for (std::size_t i = 0; i < n; ++i) main[c][i] += own[c][i] * g[i];
  }
  /** AFTERGLOW (D97): after `end`: what goes to the Room beside the place's own send. False: nothing. */
  bool far(std::size_t n, float *l, float *r) const {
    if (!split_ || !roomy()) return false;
    alignas(16) float g[kMax];
    gains(g, n);
    const float a = static_cast<float>(room_.level(t_)),
                d = (static_cast<float>(room_.level(t_ + static_cast<double>(n) / sr_)) - a) / static_cast<float>(n);
    for (std::size_t i = 0; i < n; ++i) {
      const float k = g[i] * (a + d * static_cast<float>(i));
      l[i] = l_[i] * k;
      r[i] = r_[i] * k;
    }
    return true;
  }

 private:
  static LevelRamp noRoom() {
    LevelRamp r;
    r.from = r.to = 0;
    return r;
  }
  bool roomy() const { return room_.to != 0 || (!room_.done(t_) && room_.from != 0); }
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
  struct Cut {  // the low-pass: its state per channel, and how far it is in (0..1)
    double ic[3][2] = {};
    double mix = 0;
  };
  void filter(Cut &f, float *const ch[3], std::size_t n) const {
    const bool on = ramp_.cutTo < kPluginCutOff || (!ramp_.done(t_) && ramp_.cutFrom < kPluginCutOff);
    if (!on && f.mix == 0) return;
    if (f.mix == (on ? 1 : 0) && quiet(f, ch, n)) return;  // LEAN (D94): silence, and nothing rings
    const double cross = (on ? 1 : -1) / (kCross * sr_), k = std::sqrt(2.0);
    constexpr std::size_t kStep = 16;
    for (std::size_t o = 0; o < n; o += kStep) {
      const double hz = std::min(ramp_.cut(t_ + static_cast<double>(o) / sr_), 0.45 * sr_);
      const double g = std::tan(js::kPi * hz / sr_), a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
      const std::size_t e = std::min(n, o + kStep);
      const double mix0 = f.mix;
      if (ch[0] && ch[1]) {  // LEAN (D94): left and right side by side, the same bits
        const wa::Two va1 = wa::both(a1, a1), va2 = wa::both(a2, a2), va3 = wa::both(a3, a3), two = wa::both(2, 2);
        wa::Two z1 = wa::both(f.ic[0][0], f.ic[1][0]), z2 = wa::both(f.ic[0][1], f.ic[1][1]);
        for (std::size_t i = o; i < e; ++i) {
          f.mix = std::clamp(f.mix + cross, 0.0, 1.0);
          const wa::Two x = wa::both(ch[0][i], ch[1][i]), v3 = x - z2, v1 = va1 * z1 + va2 * v3,
                        v2 = z2 + va2 * z1 + va3 * v3;
          z1 = two * v1 - z1;
          z2 = two * v2 - z2;
          const wa::Two y = x + (v2 - x) * wa::both(f.mix, f.mix);
          ch[0][i] = static_cast<float>(y[0]);
          ch[1][i] = static_cast<float>(y[1]);
        }
        for (int c = 0; c < 2; ++c) f.ic[c][0] = z1[c], f.ic[c][1] = z2[c];
      }
      for (int c = ch[0] && ch[1] ? 2 : 0; c < 3; ++c) {
        if (!ch[c]) continue;
        double &z1 = f.ic[c][0], &z2 = f.ic[c][1];
        f.mix = mix0;
        for (std::size_t i = o; i < e; ++i) {
          f.mix = std::clamp(f.mix + cross, 0.0, 1.0);
          const double x = ch[c][i], v3 = x - z2, v1 = a1 * z1 + a2 * v3, v2 = z2 + a2 * z1 + a3 * v3;
          z1 = 2 * v1 - z1;
          z2 = 2 * v2 - z2;
          ch[c][i] = static_cast<float>(x + (v2 - x) * f.mix);
        }
      }
    }
  }
  /** Nothing comes in and the filter has nothing left: what comes out is what came in. (Zeros of the plus kind: the buses
   *  start as such; a filter that has rung out may hold the other kind, and one round makes them plus.) */
  static bool quiet(const Cut &f, float *const ch[3], std::size_t n) {
    for (int c = 0; c < 3; ++c) {
      if (!ch[c]) continue;
      if (f.ic[c][0] != 0 || f.ic[c][1] != 0 || std::signbit(f.ic[c][0]) || std::signbit(f.ic[c][1])) return false;
      std::uint32_t any = 0;
      for (std::size_t i = 0; i < n; ++i) any |= std::bit_cast<std::uint32_t>(ch[c][i]);
      if (any) return false;
    }
    return true;
  }

  LevelRamp ramp_, room_ = noRoom();
  bool settling_ = false, split_ = false, placedNow_ = false;
  double t_ = 0, sr_ = 48000;
  Cut own_, placed_;
  alignas(16) float l_[kMax] = {}, r_[kMax] = {}, x_[kMax] = {};
};

}  // namespace rig::inst
