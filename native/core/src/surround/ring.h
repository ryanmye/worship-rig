// SURROUND (2.5, D75): ten fixed directions round the listener, for everything that has no place of its own: the
// reflections and the tail of the room (room.h) and the beds that come from all around (sound/). Each direction is one mono
// bus; the ring turns them into two ears (headphones) or two speakers. Left and right are mirror images, so a pair of
// directions costs two filters, not four. Audio thread only, fixed storage.
#pragma once
#include <cstddef>
#include <cstdint>

#include "graph/unit.h"
#include "surround/placer.h"

namespace rig::surround {

enum RingBus : int {  // left, right of each pair; then the two in the middle
  kFrontL, kFrontR,   // 52 degrees, 8 up
  kSideL, kSideR,     // 104, 5 up
  kBackL, kBackR,     // 152, 8 up
  kHighL, kHighR,     // 60, 52 up
  kFront, kBack,      // 0 and 180, 5 up
  kRing
};

class Ring {
 public:
  void clear();
  /** The table changed (another sample rate). */
  void refresh() { ready_ = false; }
  float *bus(int d) { return x_[d]; }
  /** This quantum's buses are not heard. */
  void drop();
  /** bus d += x * (g0 .. g1 over the quantum). */
  void add(int d, const float *x, float g0, float g1);
  /** Both ears / speakers of this quantum's buses, times the mode's shares, added to `out`; clears the buses. */
  void render(const Mix &mix, const HeadTable &table, double sampleRate, float *const out[2]);

 private:
  static constexpr int kPairsN = 4, kLong = kFirTaps + kMaxDelay;
  static constexpr std::size_t kHistR = kLong + kQ;
  void aim(const HeadTable &table);
  bool ready_ = false, heard_ = false;
  int taps_ = 0, tail_ = 0;
  alignas(16) float x_[kRing][kQ] = {};
  alignas(16) float sum_[kPairsN + 2][kLong] = {}, diff_[kPairsN][kLong] = {};  // near + far, near - far; the middle ones
  alignas(16) float hSum_[kPairsN + 2][kHistR] = {}, hDiff_[kPairsN][kHistR] = {};
  float dark_[kRing] = {};
};

}  // namespace rig::surround
