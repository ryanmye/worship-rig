// SOUNDS (2.3): a recording as a continuous stereo stream at the engine's rate. Worker thread (realtime) or inline
// (offline): opens files, allocates; never the audio thread.
//
//   SoundReader (dr_wav, or the host's decoder) -> SoundStream: the loop's seam -> StreamResampler -> stereo frames
//
// A loop of N frames plays with the period P = N - X: its last X frames are mixed over its first X (X = kSeamSec, a
// quarter of a short file), with equal-power fades corrected for how alike the two are (drone_freeze.cpp's seam), so a
// recording needn't loop by itself. The mixed seam is kept in memory; the rest is read from the file as it plays.
#pragma once
#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include "rig/rig_engine.h"

namespace rig::sound {

inline constexpr double kSeamSec = 3.0;
inline constexpr std::size_t kSeamMaxFrames = std::size_t{1} << 18;
inline constexpr double kMaxSec = 15 * 60;
inline constexpr double kEndFadeSec = 0.01;  // a one-shot's last frames, so a file cut mid-wave ends without a click

/** An open recording, decoded in pieces: stereo out whatever the file has (mono on both sides). */
class SoundReader {
 public:
  virtual ~SoundReader() = default;
  double rate = 0;
  std::uint64_t frames = 0;
  /** Up to n frames; 0 at the end, -1 when the file can't be read. */
  virtual std::int64_t read(float *l, float *r, std::size_t n) = 0;
  virtual bool seek(std::uint64_t frame) = 0;
};

/** The host's streaming decoder when it has one, else WAV only. Null (and *err) when it can't be opened. */
std::unique_ptr<SoundReader> openSound(const std::string &path, const rig_host *host, std::string *err);

/** Windowed-sinc conversion of a stream of any length (the block decoder's resampler.h needs the whole file). */
class StreamResampler {
 public:
  /** in / out = input frames per output frame. */
  StreamResampler(double inRate, double outRate);
  bool bypass() const { return ratio_ == 1; }
  void push(const float *l, const float *r, std::size_t n);
  /** Output frames ready now, at most n. */
  std::size_t pull(float *interleaved, std::size_t n);
  /** The input ended: its last frames come out too. */
  void finish();

 private:
  static constexpr int kPhases = 128;
  double ratio_;
  int taps_;
  std::vector<float> kernel_;  // (kPhases + 1) x taps_
  std::vector<float> in_[2];
  std::size_t at_ = 0;  // integer read position in in_, plus
  double frac_ = 0;
};

struct SoundSpec {
  std::string path;
  bool loop = false;
  double offset = 0;             // seconds of the file's own time
  std::uint64_t maxFrames = 0;   // 0 = the file's own length; else what the host counted (some MP3 headers lie)
  double outRate = 48000;
  double part = 0;  // SURROUND (D75): a loop read this share of its length further on (another reader of the same bed)
};

class SoundStream {
 public:
  bool open(const SoundSpec &spec, const rig_host *host, std::string *err);
  /** n interleaved frames; fewer = a one-shot's end. `failed()` = the file stopped being readable. */
  std::size_t fill(float *out, std::size_t n);
  bool failed() const { return failed_; }
  double duration() const { return static_cast<double>(frames_) / rate_; }
  /** The file time (s) of a stream started at `offset` that has played `played` seconds. */
  static double position(double offset, double played, double periodSec, bool loop);
  double periodSec() const { return static_cast<double>(period_) / rate_; }
  std::size_t seamFrames() const { return seam_[0].size(); }

 private:
  std::size_t source(float *l, float *r, std::size_t n);
  bool makeSeam(std::string *err);
  std::unique_ptr<SoundReader> file_;
  std::unique_ptr<StreamResampler> rs_;
  std::vector<float> seam_[2], buf_[2];
  double rate_ = 48000;
  std::uint64_t frames_ = 0, period_ = 0, pos_ = 0;
  bool loop_ = false, wrapped_ = false, ended_ = false, finished_ = false, failed_ = false;
};

}  // namespace rig::sound
