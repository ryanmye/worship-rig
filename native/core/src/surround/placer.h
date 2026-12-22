// SURROUND (2.5, D75): one place around the listener. A stereo sound goes in; out come the two ears (headphones) or the
// two speakers. Its left and right are two directions, `width` degrees apart. Audio thread only, fixed storage.
//
//   in -> narrowed by the place's own width -> below 160 Hz: the middle (an ear later, no quieter) -----------> +
//                                           -> the rest -> air (what distance takes from the highs) -> ears -> level -> +
//
// - Headphones: 2 directions x 2 ears, each a short filter after a delay (head_table.h). While the place moves, two sets
//   of filters run and cross every 8 quanta.
// - Speakers: equal power by sin(azimuth), the farther side a little later and darker, what is behind a little darker.
// - The level: a place sounds as loud as the sound itself does unplaced. The two directions of a sound whose sides are
//   alike add up more than those of a wide one, so the gain follows a slow measure of both energies.
#pragma once
#include <cstddef>
#include <cstdint>

#include "graph/unit.h"
#include "surround/fir.h"
#include "surround/head_table.h"

namespace rig::surround {

/** A position: degrees (0 in front, 90 right, 180 behind; up), metres, and the degrees between its left and right. */
struct Pos {
  double az = 0, el = 0, dist = 6, width = 16;
};
inline constexpr double kElMin = -30, kElMax = 75, kDistMin = 2, kDistMax = 60, kWidthMax = 120;
/** In range; NaN and the like become the default. */
Pos clampPos(Pos p);

/** A slow move between two positions: the short way round, eased, never faster than kMaxDegPerSec. */
inline constexpr double kMaxDegPerSec = 10;
class Glide {
 public:
  void jump(const Pos &p) {
    from_ = to_ = p;
    dur_ = 0;
  }
  /** From where it is at `t` (s) to `p` over `secs`, longer if that is too fast. */
  void to(const Pos &p, double secs, double t);
  Pos at(double t) const;
  bool moving(double t) const { return t < t0_ + dur_; }
  double end() const { return t0_ + dur_; }

 private:
  Pos from_, to_;
  double t0_ = 0, dur_ = 0;
};

/** How much of the placed sound comes out as headphones / speakers at a quantum's ends; the rest plays unplaced. */
struct Mix {
  float head0 = 0, head1 = 0, speak0 = 0, speak1 = 0;
  bool head() const { return head0 > 0 || head1 > 0; }
  bool speak() const { return speak0 > 0 || speak1 > 0; }
  bool on() const { return head() || speak(); }
  float plain0() const { return 1 - head0 - speak0; }
  float plain1() const { return 1 - head1 - speak1; }
};

class Placer {
 public:
  /** A sound starts here: no memory of the last one but its level. */
  void reset(const Pos &p);
  /** One quantum. `width` = the place's own narrowing 0..1 (1 = as it is); `direct` = its level beside its room
   *  (room.h roomShare); adds to `out`. */
  void process(const float *const in[2], const Pos &p, float width, float direct, const Mix &mix,
               const HeadTable &table, double sampleRate, float *const out[2]);
  /** The table changed (another sample rate). */
  void refresh() { ready_ = false; }
  /** The next sound is another one: its level is not known. */
  void forget() { levelled_ = false; }

 private:
  static constexpr int kMove = 8;  // quanta a move's crossing takes
  static constexpr std::size_t kHist = kMaxDelay + kFirTaps + kQ;
  void aim(const HeadTable &table, const Pos &p, EarFilter set[2][2]) const;
  void head(const HeadTable &table, const Pos &p, float *const ear[2], float *const low[2]);
  void speakers(const Pos &p, double sampleRate, float *const ear[2]);

  Pos heard_;  // the position of set cur_
  EarFilter set_[2][2][2];  // [set][side][ear]
  int cur_ = 0, step_ = 0;  // step_ > 0: crossing to set 1 - cur_
  bool ready_ = false, panned_ = false;
  float width_ = 1, direct_ = 1;
  float low_[2][2] = {}, air_[2][2] = {};
  alignas(16) float hist_[2][kHist] = {};
  alignas(16) float mid_[kMaxDelay + kQ] = {};  // the lows, both sides together
  // speakers, [side][ear]: gain, share and memory of the farther ear's darker half, its delay; per side: behind
  float gain_[2][2] = {}, far_[2][2] = {}, late_[2][2] = {}, dark_[2] = {}, zFar_[2][2] = {}, zDark_[2] = {};
  Level lHead_, lSpeak_, lLow_;
  bool levelled_ = false;
  float zLoud_[3][2] = {};  // in; ears, speakers
};

}  // namespace rig::surround
