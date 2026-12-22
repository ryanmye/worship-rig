// SURROUND (2.5, D75, step 2): the room round the listener for what a plugin places: without it a placed sound sits close
// to the head and the picture is narrow. One room for everything, through one ring of directions (ring.h):
//
// - reflections: the 22 strongest of a hall of 15 x 19 x 8 m for a source on the left (and mirrored, on the right), fed by
//   the two ears of the placed sound, so they lean to its side;
// - the tail: eight delay lines, 2.6 s, darker as it goes, from eight directions;
// - in headphones, the plugin's own share of the song's Room and Echo, spread round the listener (the units are copies of
//   the song's, model/outputs.cpp; the song's own keep everything the player plays, as it was).
//
// Distance says how much of the first two a sound has against its direct sound (roomShare); together they are as loud as
// the sound was. Audio thread only; built on the control thread.
#pragma once
#include <cstddef>
#include <cstdint>
#include <vector>

#include "graph/unit.h"
#include "surround/ring.h"

namespace rig::surround {

/** Amplitudes at a distance (m): together as loud as the sound (0.1 to 1.1 dB over 1 in energy: the room is darker). */
struct RoomShare {
  float direct = 1, early = 0, late = 0;
};
RoomShare roomShare(double metres);

class Room {
 public:
  explicit Room(double sampleRate);
  /** This quantum's placed sound, both ears, times its shares (at the quantum's ends). */
  void feed(const float *const ear[2], float early0, float early1, float late0, float late1);
  /** Silence, but for what was fed in this quantum. */
  void clear();
  /** The plugin's share of the song's Room (`echo` false) or Echo, stereo. */
  void spread(const Bus &in, bool echo);
  /** Everything of this quantum, added to `out`. */
  void render(const Mix &mix, const HeadTable &table, float *const out[2]);

 private:
  /** A delay line that is read and written a quantum at a time (every delay is at least one long). */
  struct Line {
    std::vector<float> x;
    std::size_t at = 0;
    void size(std::size_t n) { x.assign(n < kQ ? kQ : n, 0.0f); }
    void read(float *y) const;          // what goes in next comes out after x.size() frames
    void write(const float *y);
  };
  struct AllPass {
    Line line;
    float g = 0.55f;
    void process(float *x);
  };
  static constexpr int kLines = 8, kTaps = 22, kSpread = 12, kStages = 3;
  void early();
  void late();
  /** The feed above 160 Hz; returns its energy (what the room's shares are of). */
  float cutLows(float *x, float (&z)[2]) const;

  double sr_;
  bool fed_ = false;
  int left_ = 0, ring4_;  // quanta the tail still sounds; how many that is from the last feed
  float cHigh_, cLow_, cTone_, c2_;
  alignas(16) float in_[2][2][kQ] = {};  // [reflections, tail][ear]
  // reflections: a long line per side, read at each one's delay
  std::vector<float> past_[2], past2_[2];  // straight, and darker for those that met two walls
  std::size_t mask_ = 0, w_ = 0;
  int delay_[kTaps];
  float gain_[kTaps];
  float z_[2][2][2] = {}, zEarly_[2] = {}, zz_[2] = {}, zTone_ = 0;
  struct Level {
    double in = 1e-6, out = 1e-6;
    float gain = 1;
  } level_[2];
  float level(Level &l, float before, float after) const;
  // tail
  Line pre_, lines_[kLines];
  AllPass soften_[2];
  float damp_[kLines], keep_[kLines], zd_[kLines] = {}, lateGain_ = 1;
  // the song's Room and Echo
  AllPass apart_[kSpread][kStages];
  int spreadLeft_[2] = {};
  Ring ring_;
};

}  // namespace rig::surround
