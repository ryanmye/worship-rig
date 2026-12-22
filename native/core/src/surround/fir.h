// SURROUND (2.5, D75): the small loops the placers, the ring and the room share.
#pragma once
#include <cmath>
#include <cstddef>

#include "graph/unit.h"
#include "num/js_math.h"

namespace rig::surround {

/** out += x * h, x[0] the first frame of this quantum with its past before it; `out` overlaps neither. */
void fir(const float *x, const float *h, int taps, float *out);

/** y += x * (g0 .. g1 over the quantum). */
inline void addRamp(const float *__restrict x, float g0, float g1, float *__restrict y) {
  const float s = (g1 - g0) / static_cast<float>(kQ);
  if (s == 0) {
    for (std::size_t i = 0; i < kQ; ++i) y[i] += x[i] * g0;
    return;
  }
  for (std::size_t i = 0; i < kQ; ++i) y[i] += x[i] * (g0 + s * static_cast<float>(i + 1));
}

inline float energy(const float *x) {
  float s[4] = {};
  for (std::size_t i = 0; i < kQ; i += 4)
    for (std::size_t k = 0; k < 4; ++k) s[k] += x[i + k] * x[i + k];
  return s[0] + s[1] + s[2] + s[3];
}

/** The energy of two signals as the ear weighs it (K-weighting's shelf: 4 dB more above about 1.5 kHz; `c` = its
 *  one-pole's step, loudnessStep). What recurs is run side by side: each filter waits for its own last value only. */
double loudness(const float *const x[2], float (&z)[2], float c);

/** A gain that makes what comes out as loud as what went in, by a slow measure of both (2 s). */
struct Level {
  double in = 0, out = 0;
  float gain = 1;
  void start(double prior);
  float next(double eIn, double eOut, double lo, double hi, double sampleRate);
};

/** The step of a one-pole low-pass at `hz` (1: open). */
inline float onePole(double hz, double sr) {
  return hz >= 0.45 * sr ? 1.0f : static_cast<float>(1 - std::exp(-2 * js::kPi * hz / sr));
}

inline float loudnessStep(double sr) {
  return onePole(1500, sr);
}

}  // namespace rig::surround
