// DRONESPEED (DECISIONS D63): the pad drone's Speed (song.drone.padSpeed, 0.5 .. 2): a pad's own motion (its pulse,
// swell or shimmer) plays faster or slower while its pitch stays. The time-stretch is our own WSOLA (waveform-
// similarity overlap-add; no third-party code), run when a key's loops are baked, on the drone worker, never on the
// audio thread: each held note is rendered at its pitch as before (drone_pad.cpp padParts), then stretched, and the
// loop search and the correlation-matched seam run on the stretched audio. Speed 1 never stretches (bit-identical).
// Lane doc: native/docs/lanes/DRONESPEED-LANE.md.
#pragma once
#include <cstddef>
#include <functional>
#include <vector>

namespace rig::drone {

inline constexpr double kPadSpeedMin = 0.5;  // D63: song.drone.padSpeed's range (the store clamps it the same way)
inline constexpr double kPadSpeedMax = 2.0;
/** WSOLA's hop and crossfade (each segment is two hops long, Hann-windowed): 30 ms holds three periods of the
 *  drone's lowest note (G2, 98 Hz) and follows a pad's pulse up to ~8 Hz at 2x. */
inline constexpr double kPadStretchHopSec = 0.03;
/** How far a segment may move from its nominal place to line up with the sound it continues (one period of 67 Hz:
 *  every note of the voicing, G2 and up, finds an in-phase position). */
inline constexpr double kPadStretchTolSec = 0.015;
/** The coarse search's decimation (box-averaged, per channel), then refined at full rate within +-this many frames. */
inline constexpr unsigned kPadStretchDecim = 4;

/** song.drone.padSpeed as the drone plays it: clamped to [kPadSpeedMin, kPadSpeedMax] and rounded to 1/1000 (the
 *  bake cache key's resolution); not a finite number = 1 (the default, absent). */
double padSpeedOf(double v);

/** The input frames padStretch needs to give exactly `outFrames` at `speed` (sampleRate `sr`). */
std::size_t padStretchInputFrames(std::size_t outFrames, double speed, double sr);
/** The most output frames `inFrames` of input give at `speed` (the inverse of padStretchInputFrames). */
std::size_t padStretchOutputFrames(std::size_t inFrames, double speed, double sr);

/** Figures of one stretch (tests and the lane doc). */
struct PadStretchStats {
  std::size_t segments = 0;
  double meanCorr = 0;  // the chosen segments' normalized correlation with the sound they continue (both channels)
  double minCorr = 1;
  /** review M1: the float samples padStretch holds besides its input, at its peak: its output (two channels) and its
   *  work buffers (a double counts two). The bake adds the input (PadParts::peakStretchSamples). */
  std::size_t heldSamples = 0;
};

/** WSOLA: `in` (two channels of equal length; the second may be a copy of the first) played `speed` times as fast at
 *  the same pitch, into `out` (exactly `outFrames` when in holds padStretchInputFrames(outFrames, ...), else as
 *  many as it gives). One segment position serves both channels (the stereo image stays); each crossfade is
 *  correlation-matched per channel (makeSeamlessLoop's gain), so a crossfade of two partly uncorrelated segments
 *  keeps the level. `stale` (may be empty) is asked every 64 segments; true stops it (returns false, `out`
 *  emptied). Worker; allocates. Deterministic. */
bool padStretch(const std::vector<float> (&in)[2], double speed, double sr, std::size_t outFrames,
                std::vector<float> (&out)[2], const std::function<bool()> &stale = {},
                PadStretchStats *stats = nullptr);

}  // namespace rig::drone
