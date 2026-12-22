// SHIMMER (2.6, D77): the pitch shifter in the Room's feedback path. What it is given comes back an octave up (and, with
// `fifth`, a fifth above that as well), and the reverb plays it again: a chord blooms upwards.
//
// How: a frame of 170 ms (Hann, a new one every eighth of a frame) goes through an FFT; every bin keeps its magnitude and
// gets twice its phase, and the inverse transform is half as long. Twice the phase in half the time is the same sound an
// octave up. The factor is a whole number, so the phase needs no unwrapping and nothing is carried from frame to frame:
// a steady tone comes out as a steady tone (no grains to hear, unlike a delay line with crossfades), and there is nothing
// that could drift or ring. Three times the phase, every third sample: an octave and a fifth. Magnitudes are weighted on
// the way, so the loop gets no lows and soft highs without a filter of its own.
//
// It smears a note over its frame, which is right here: only the reverb's tail comes in, and the reverb plays what goes
// out. Mono: the Room's two sides are unlike each other and make what they are fed wide again.
//
// Audio thread: process() neither allocates nor locks; one frame's work is spread over three quanta. Everything is
// allocated and computed in the constructor (control side, or a worker).
#pragma once
#include <cstddef>
#include <vector>

struct PFFFT_Setup;

namespace rig::fx {

class Shimmer {
 public:
  explicit Shimmer(double sampleRate);
  ~Shimmer();
  Shimmer(const Shimmer &) = delete;
  Shimmer &operator=(const Shimmer &) = delete;

  /** The weights for another rate (the frame keeps its length in samples). No allocation. */
  void setSampleRate(double sampleRate);
  /** Forget everything heard so far. */
  void reset();
  /** 128 frames in, 128 out (about a frame's half later). `fifth` 0..1 = how much of the octave and a fifth.
   *  False: the output is silence, and so is all that is still to come. */
  bool process(const float *in, float *out, float fifth);

  std::size_t frame() const { return n_; }
  std::size_t bytes() const;

 private:
  void analyse();
  void octave(float gain);
  void twelfth(float gain);

  std::size_t n_, hop_, half_;            // frame, hop, frame / 2 (the octave's grain)
  std::size_t third_;                     // samples each side of the middle in the octave and fifth's grain
  const PFFFT_Setup *full_, *short_;      // FFT of n_ and of half_
  float *spec_ = nullptr, *work_ = nullptr, *tmp_ = nullptr;  // aligned
  std::vector<float> in_, out_;           // rings of n_
  std::vector<float> win_, syn2_, syn3_;  // analysis window; the synthesis windows, normalised for the hop
  std::vector<float> w2_, w3_;            // weight per bin, scale included
  std::size_t w_ = 0, r_ = 0, fill_ = 0;
  std::size_t quiet_ = 0;                 // frames of silence in a row at the input
  bool have_ = false;                     // spec_ holds a frame
};

}  // namespace rig::fx
