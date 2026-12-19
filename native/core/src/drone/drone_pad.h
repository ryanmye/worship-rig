// DRONEPAD (DECISIONS D62): the drone plays a pad instrument (song.drone.instrument, a sampler: My Samples pads such
// as "Sunday Keys / Pads"). Such a sampler is a one-shot multisample (each note a file loop-extended to ~30 s with a
// fade at the end), so it cannot sustain as it is. The drone bakes seamless loops on its worker instead, one per held
// note: each note of the voicing (drone.js staticVoicing, the notes the synth drone holds) is read from the
// instrument's sample at the sampler's own pitch (nearest sample, playbackRate 2^(semitones/12), linear interpolation
// after the decodeAudioData resample) over the sustained body of the file (no attack, no end fade). Its loop length is
// one of the lags, within the body, at which the note's own sound repeats best (a loop-extended file repeats its
// source loop exactly, so the seam joins two copies of the same waveform; a long unlooped recording repeats only
// roughly): of the best-correlating lags, the one whose seam keeps the level best. The seam is the frozen drone's
// correlation-matched crossfade (drone_freeze.cpp makeSeamlessLoop). The notes' loops play together from one drone pad
// player, each looping its whole buffer: the drone holds for as long as it runs with no re-trigger at all, and the
// notes' loops, of different lengths, never line up into one audible period. A key change bakes the new key and
// crossfades to it over drone.fade. Lane doc: native/docs/lanes/DRONEPAD-LANE.md. Control-thread pieces (padNotes,
// padBakeKey) and the worker job (bakePadLoop); neither runs on the audio thread.
#pragma once
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include "drone/drone_stretch.h"
#include "drone/drone_unit.h"
#include "samples/decode.h"

namespace rig::drone {

inline constexpr double kPadLoopSec = 20;       // the longest loop of a note (the frozen loop's 20 s)
inline constexpr double kPadSeamSec = 1.5;      // the seam crossfade (the frozen loop's kFreezeSeamSec)
inline constexpr double kPadMinLoopSec = 1;     // a shorter body fails (the drone falls back to the synth)
/** The bake error for a body too short to loop (DRONESPEED skeptic R2-1: the one failure another speed can change). */
inline constexpr const char *kPadTooShort = "the samples are too short to sustain";
inline constexpr double kPadVelocity = 0.8;     // the velocity the drone's layers play at (drone.js newLayer vel .8)
inline constexpr double kPadBlockSec = 0.05;    // body detection: RMS in 50 ms blocks
inline constexpr double kPadBodyDb = -1.5;      // a block within 1.5 dB of the file's median level is body
inline constexpr double kPadSettleSec = 0.5;    // after the first body block (the attack's overshoot settles)
inline constexpr unsigned kPadSearchDecim = 4;  // the loop search runs at a quarter of the rate, then refines
inline constexpr unsigned kPadLoopCandidates = 16;  // the best-correlating lengths whose seams are measured
/** review M4: only the candidates within this of the best correlation are chosen from (on 11 converted pads, 396
 *  notes, 0.05 keeps the worst seam error of the unrestricted choice, 14.7 dB; 0.02 lets it reach 25.9 dB). */
inline constexpr double kPadLoopCorrMargin = 0.05;
inline constexpr double kPadMaxFileSec = 60;  // review M3: a file is read this far (the sampler's kMaxSecMax)
inline constexpr std::uint64_t kPadMaxFileBytes = 64ull << 20;  // review M3: a larger file is not decoded at all
inline constexpr double kPadSynthSec = 26;  // ruling 1: a synth note is rendered this long (as a converted pad file)
inline constexpr int kPadSynthVel = 102;    // ruling 1: round(kPadVelocity * 127), as a slot's note at velocity .8
inline constexpr double kPadPeakMax = 0.891250938133746;  // -1 dBFS: the notes' peaks summed never pass it
/** RMS (both channels, the notes summed) of a baked key at unit level. Measured in the engine against the synth drone
 *  (drone_pad "measurements: real converted pads": stereo power, key D, drone.gain 1): 11 converted Sunday Keys pads
 *  came out 1.9 .. 3.9 dB (mean 3.0 dB) over the synth drone at 0.0855, so 0.0855 x 10^(-3.0 / 20). */
inline constexpr double kPadTargetRms = 0.0607;

/** A pad instrument the drone can play, resolved on the control thread: a sampler def's layers, or (ruling 1) a
 *  built-in synth patch (`synthId`; no layers), whose held notes are rendered offline on the worker. */
struct PadInst {
  std::string type, id, name;
  std::string synthId;  // ruling 1: a synth.js / synth-extra.js patch id ("warm-pad"); empty = a sampler
  struct Sample {
    int midi = 60;
    std::string path;
  };
  struct Layer {
    int lo = 0, hi = 127;
    std::vector<Sample> samples;  // sorted by midi
  };
  std::vector<Layer> layers;
};

/** A sample of a pad instrument's layer. */
struct PadSampleRef {
  int midi = 60;
  std::string path;
};
/** One held note of a bake: the sounding note, the sample that plays it (at 2^((note - sampleMidi)/12)); `alts`: the
 *  layer's other samples, nearest first, tried in turn when it does not decode (review M8). */
struct PadBakeNote {
  int note = 60, sampleMidi = 60;
  std::string path;
  std::vector<PadSampleRef> alts;
};

struct PadBakeRequest {
  std::vector<PadBakeNote> notes;
  double sampleRate = 48000;
  double loopSec = kPadLoopSec, seamSec = kPadSeamSec;
  double targetRms = kPadTargetRms;
  std::uint64_t int16MinBytes = 0;  // HALFMEM: a key whose loops decode to this many float32 bytes is kept int16
  std::uint64_t maxFileBytes = kPadMaxFileBytes;  // review M3: a larger file fails (tests lower it)
  /** Ruling 1: a synth patch id; each note is then rendered from it (kPadSynthSec, the engine seed `seed`) instead of
   *  read from a file, and the same loop path follows. Empty: the notes' files. */
  std::string synthId;
  std::uint32_t seed = 1;
  /** review M9: the drone's latest pad request; a bake whose `genAt` is no longer it stops ("superseded") before
   *  its next file or note (a fast C -> G -> D bakes D alone, not C and G first). Null: never stale. */
  std::shared_ptr<const std::atomic<std::uint64_t>> gen;
  std::uint64_t genAt = 0;
  /** DRONESPEED (D63): song.drone.padSpeed (padSpeedOf: 0.5 .. 2). Each note is rendered at its pitch over
   *  (loopSec + seamSec) x speed of its body (a synth's render is that much longer or shorter, kPadSynthSec at 1),
   *  then stretched by padStretch to the loop and its seam; the loop search runs on the stretched audio. 1: no
   *  stretch at all (the bake is bit-identical to one without the field). */
  double speed = 1;
};
/** Whether `req` was superseded (review M9; any thread). */
inline bool padStale(const PadBakeRequest &req) {
  return req.gen && req.gen->load(std::memory_order_relaxed) != req.genAt;
}

/** One note's loop as baked (figures for tests, the lane doc and the drone's state). */
struct PadNoteLoop {
  int note = 0;
  double loopSec = 0, seamSec = 0, bodyStartSec = 0, bodySec = 0;
  double corr = 0;         // the loop search's correlation at the chosen length (mono sum)
  double seamErrDb = 0;    // padSeamErrorDb at the chosen length (the worst 50 ms window, dB)
  double rho[2] = {0, 0};  // the seam correlation per channel (makeSeamlessLoop's)
  double seamDelta = 0, bodyDelta = 0;
  bool seamOk = true;
};

struct PadBakeResult {
  std::shared_ptr<const AudioBuf> buffer;  // a set: buffer->parts = one looping buffer per note; null = failed
  std::vector<PadNoteLoop> loops;
  double gain = 1;  // level match applied
  double renderMs = 0;
  bool seamOk = true;  // every note's
  std::string error;
  double speed = 1;                      // DRONESPEED: the speed it was baked at (padSpeedOf)
  std::vector<PadStretchStats> stretch;  // DRONESPEED: per note (empty at speed 1)
  std::size_t peakStretchSamples = 0;    // DRONESPEED: PadParts::peakStretchSamples
};

/** Ruling 1: one note of synth patch `synthId` held for `sec` from frame 0 (velocity kPadSynthVel, gain kPadVelocity),
 *  rendered offline at `sampleRate` (FTZ, as the graph renders), stereo. False (and `err`) when the id builds no
 *  instrument. Worker; allocates. */
bool padRenderSynthNote(const std::string &synthId, int note, double sampleRate, std::uint32_t seed, double sec,
                        std::vector<float> (&out)[2], std::string *err);
/** The samples a sampler plays `notes` with at velocity `vel01` (sampler.cpp noteOn: the layer containing
 *  round(vel01 * 127), else the nearest, ties to the lower layer; the nearest sample, ties to the lower one). Notes
 *  the instrument has no sample for are left out. A synth instrument (ruling 1) plays each note itself: {note, note,
 *  ""}. */
std::vector<PadBakeNote> padNotes(const PadInst &inst, const std::vector<int> &notes, double vel01 = kPadVelocity);

/** The sustained body of a decoded file, frames [start, end): from the first 50 ms block within kPadBodyDb of the
 *  median block level (+ kPadSettleSec) to the end of the last such block. end <= start: no body. */
struct PadBody {
  std::size_t start = 0, end = 0;
};
PadBody padBody(const float *const *ch, int nch, std::size_t frames, double sampleRate);

/** Each note of a bake at its pitch over its file's body, before any seam (worker). bakePadLoop's first step; the
 *  tests measure other seam methods on the same material. */
struct PadPart {
  int note = 0;
  std::vector<float> ch[2];
  double bodyStartSec = 0;  // where the body starts in the note's own time (output seconds)
  double bodySec = 0;       // the body's length at the note's pitch (`ch` holds at most padPartFrames of it)
};
struct PadParts {
  std::vector<PadPart> parts;
  std::string error;             // non-empty: no parts
  std::size_t maxSrcFrames = 0;  // review M3: the longest file as held (engine rate, at most kPadMaxFileSec of it)
  std::size_t peakSrcSamples = 0;  // skeptic S8: the most source samples (all channels) held at once
  /** DRONESPEED: the most samples (all channels) a note held at once while it was stretched (its render at pitch
   *  plus all the stretch holds: its output and work buffers, PadStretchStats::heldSamples, review M1); 0 at speed 1.
   *  A synth pad's note render is held besides (peakSrcSamples). Its stretches' figures, per note. */
  std::size_t peakStretchSamples = 0;
  std::vector<PadStretchStats> stretch;
};
PadParts padParts(const PadBakeRequest &req, const samples::HostDecodeFn &host);

/** The frames of a note padParts renders (review M3): the longest loop and its seam, all padChooseLoop and
 *  bakePadLoop ever read (padLoopFrames' loopLen + xf never pass it). */
std::size_t padPartFrames(double sampleRate, double loopSec, double seamSec);
/** Loop and seam lengths (frames) for a body of `avail` frames: the longest loop (loopSec) and seamSec when it is
 *  long enough, else a third of the body is the seam. */
void padLoopFrames(std::size_t avail, double sampleRate, double loopSec, double seamSec, std::size_t &loopLen,
                   std::size_t &xf);
/** Loop lengths in [lmin, lmax] (lmax + xf <= n) at which mono[L, L + xf) matches mono[0, xf) best (normalized
 *  cross-correlation: FFT at 1 / kPadSearchDecim of the rate over every lag, its `k` highest peaks refined at full
 *  rate), best first. */
struct PadLoopCandidate {
  std::size_t len = 0;
  double corr = 0;
};
std::vector<PadLoopCandidate> padLoopCandidates(const float *mono, std::size_t n, std::size_t xf, std::size_t lmin,
                                                std::size_t lmax, unsigned k);
/** The best of padLoopCandidates; `corr` = its correlation. */
std::size_t padFindLoop(const float *mono, std::size_t n, std::size_t xf, std::size_t lmin, std::size_t lmax,
                        double *corr);
/** The level error of the correlation-matched seam (makeSeamlessLoop's, per channel) of the loop [0, loopLen) closed
 *  over xf frames: the worst 50 ms window's power against the mean of the head's and the tail's there, in dB (0 = the
 *  seam keeps the level; a deep negative value = the head and the tail cancel mid-seam); the fade gains at each
 *  window's centre. */
double padSeamErrorDb(const float *const *ch, int nch, std::size_t loopLen, std::size_t xf, double sr);
/** Of `cands` (best correlation first) and their seam errors, the index of the one bakePadLoop takes: the smallest
 *  |errDb| among those within kPadLoopCorrMargin of the best correlation (review M4); ties keep the better-ranked. */
std::size_t padPickLoop(const std::vector<PadLoopCandidate> &cands, const std::vector<double> &errDb);
/** A note's loop as bakePadLoop chooses it: padLoopFrames' longest loop and seam for its body, then, of the
 *  kPadLoopCandidates lengths in [max(kPadMinLoopSec, longest / 2), longest] that correlate best, padPickLoop's. */
struct PadLoopChoice {
  std::size_t len = 0, xf = 0;
  double corr = 0, seamErrDb = 0;
};
PadLoopChoice padChooseLoop(const PadPart &part, double sampleRate, double loopSec, double seamSec);
/** Bake a key: one seamless loop per note, level-matched as a whole (worker; allocates). */
PadBakeResult bakePadLoop(const PadBakeRequest &req, const samples::HostDecodeFn &host);

/** The cache key of a bake: instrument, voicing and the engine rate ("pad|<type>|<id>|<notes>|<rate>"; review M7: a
 *  bake at an older rate is never found again); DRONESPEED: a speed other than 1 adds "|x<speed x 1000>" (speed 1
 *  keeps the key it always had). */
std::string padBakeKey(const PadInst &inst, const std::vector<int> &notes, double sampleRate, double speed = 1);
/** DRONESPEED: the seconds a synth pad's note is rendered at `speed`: kPadSynthSec at 1, plus or minus the source
 *  the loop and its seam take ((loopSec + seamSec) (speed - 1)) and the stretch's margin. */
double padSynthSec(double speed, double loopSec, double seamSec, double sampleRate);

}  // namespace rig::drone
