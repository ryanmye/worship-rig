// SURROUND (2.5, DECISIONS D75): how a sound from one direction reaches the two ears (headphones). The data is SADIE II
// subject D1 (Neumann KU 100, University of York, Apache License 2.0: LICENSE.sadie), changed as
// tools/surround/make-head-table.py says and kept in head_table.inc: minimum-phase filters and the delay between the
// ears, every 10 degrees round and every 15 from -30 to 75 up. Azimuth: 0 in front, 90 right, 180 behind; degrees.
#pragma once
#include <cstddef>
#include <vector>

namespace rig::surround {

/** The filter length at 48 kHz (1.33 ms); other rates keep the time, up to kMaxTaps. */
inline constexpr int kTaps48 = 64, kMaxTaps = 128;
inline constexpr int kFirTaps = kMaxTaps + 4;    // + the fraction of a frame of the delay, and to a multiple of 4
inline constexpr int kMaxDelay = 164;            // frames: 0.7 ms at 192 kHz and room to spare

/** One direction into one ear: `h` after `delay` whole frames. */
struct EarFilter {
  alignas(16) float h[kFirTaps];
  int delay = 0;
};

class HeadTable {
 public:
  /** Control thread: the table at this rate (allocates). */
  explicit HeadTable(double sampleRate);
  /** Audio thread: both ears' filters for one direction. Equal power: |left|^2 + |right|^2 = 1. */
  void filters(double az, double el, EarFilter &left, EarFilter &right) const;
  int taps() const { return taps_; }
  double sampleRate() const { return sr_; }

 private:
  void ear(double az, double el, float *h, double &delay) const;
  double sr_;
  int taps_, fir_;
  std::vector<float> h_;      // [elevation][azimuth][tap]
  std::vector<float> delay_;  // frames; + = this (left) ear hears it later
};

}  // namespace rig::surround
