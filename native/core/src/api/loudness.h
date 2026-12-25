// LEVELS (D112): how loud a song is, without a sound. An engine of its own in offline mode, on a thread of low priority, plays
// the song a short phrase and measures what would have come out (BS.1770-4: LUFS, gated; and the highest sample). The engine
// that plays isn't touched: no unit, no cache, no lock is shared. It goes away a few seconds after the last song, or on stop().
#pragma once
#include <atomic>
#include <condition_variable>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "rig/rig_engine.h"

namespace rig {

/** Loudness of a stereo signal at 48 kHz as it comes in (ITU-R BS.1770-4: K-weighting, 400 ms blocks every 100 ms, gates at
 *  -70 LUFS and 10 LU under the mean). */
class LoudnessMeter {
 public:
  static constexpr double kRate = 48000;
  void add(const float *left, const float *right, std::size_t n);
  /** -inf when nothing was loud enough. */
  double lufs() const;
  /** dBFS of the highest sample. */
  double peakDb() const;

 private:
  static constexpr std::size_t kHop = 4800;
  double z_[2][4] = {};
  double hop_ = 0;
  std::size_t inHop_ = 0;
  std::vector<double> hops_;  // energy of each 100 ms
  float peak_ = 0;
};

struct LoudnessJob {
  struct Note {
    double at = 0, length = 0.5;
    int note = 60, velocity = 80;
  };
  std::string patch;  // JSON, as for `prepare`
  double tempo = 0;
  std::vector<Note> notes;
  std::vector<std::pair<double, bool>> pedal;
  double seconds = 10;
};

struct LoudnessResult {
  bool ok = false;  // false: stopped, or the song can't be prepared
  double lufs = 0, peakDb = 0;
};

class LoudnessRunner {
 public:
  using Done = std::function<void(LoudnessResult)>;
  /** `cfg`: the playing engine's (its app folder, profile and file decoders are used). Offline: no thread, all inline. */
  explicit LoudnessRunner(const rig_config &cfg);
  ~LoudnessRunner();
  LoudnessRunner(const LoudnessRunner &) = delete;
  LoudnessRunner &operator=(const LoudnessRunner &) = delete;

  /** `done` runs on the runner's thread. `userManifest`: the My Samples of now ("" = none). [control] */
  void measure(LoudnessJob job, std::string userManifest, Done done);
  /** Every song still to come, and the one it is at, answer !ok; the second engine goes. [control] */
  void stop();

 private:
  struct Work {
    LoudnessJob job;
    std::string userManifest;
    Done done;
  };
  void loop();
  LoudnessResult run(const Work &w, unsigned turn);
  void drop();

  rig_config cfg_{};
  rig_host host_{};
  std::string appDir_, manifest_;
  bool threaded_ = true;
  rig_engine *engine_ = nullptr;  // the runner's thread only
  std::string answers_;           // what engine_ said to the last messages
  std::mutex mu_;
  std::condition_variable cv_;
  std::deque<Work> todo_;
  bool quit_ = false;
  std::atomic<unsigned> turn_{0};  // counts the stops
  std::thread thread_;
};

}  // namespace rig
