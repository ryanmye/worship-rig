// SOUNDS (2.3, DECISIONS D71): the control side of the bed player: the `sound` op, the worker that decodes, and what
// plays now. Rig's Swift side names each file it lets a plugin play (action `file`: owner, ref, path); the page then
// plays refs and never sees a path.
#pragma once
#include <atomic>
#include <condition_variable>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "model/services.h"
#include "sound/sound_stream.h"
#include "sound/sound_voice.h"

namespace rig {
class Model;
}

namespace rig::sound {

/** One voice's decoding: made on the control thread, then the worker's alone but for the atomics. */
struct Job {
  std::shared_ptr<Voice> voice;
  SoundSpec spec;
  std::unique_ptr<SoundStream> stream;
  bool over = false;                // nothing left to decode
  std::atomic<bool> failed{false};  // set after `error`
  std::string error;
  std::atomic<double> period{0};  // seconds (loops), for a restart at another rate
};

class SoundServiceImpl final : public SoundService {
 public:
  explicit SoundServiceImpl(Model &m) : m_(m) {}
  ~SoundServiceImpl() override;

  std::string op(const yyjson_val *msg) override;
  void stopAll(const char *reason, double fade) override;
  bool sounding() const override { return !playing_.empty(); }
  void onRateChanged(double sampleRate) override;
  std::string statsFields() override;
  /** Control thread, every loop turn (realtime) or before every quantum (offline: also decodes). */
  void pump(bool offline);
  /** One pass over the jobs: opens, tops the rings up, drops what is done. True = something was written. */
  static bool decodePass(std::vector<std::shared_ptr<Job>> &jobs, const rig_host *host);

 private:
  struct File {
    std::string owner, path;
    std::uint64_t frames = 0;
  };
  struct Playing {
    std::uint32_t id = 0;
    std::string ref, owner;
    std::shared_ptr<Job> job;
    double gain = 1, room = 0, offset = 0, rate = 48000;
    bool loop = false, stopping = false;
    bool placed = false, around = false;  // SURROUND (D75): it has a position (`pos`), or comes from all around
    surround::Pos pos;
    std::vector<std::shared_ptr<Job>> more;  // around: the other readers
  };
  /** `pos` of a play or a set into p.placed / around / pos; false = there is none. */
  static bool readPos(const yyjson_val *m, Playing &p);
  /** The voice's place as `p` has it; `was` = what it had. */
  void sendPlace(Playing &p, const Playing &was, double secs);
  bool aroundFull(const Playing *but) const;
  std::string play(const yyjson_val *m);
  std::string set(const yyjson_val *m);
  bool begin(Playing p, const File &f, double fade);
  void sendSet(std::uint32_t id, double gain, double room, double fade);
  void sendStop(Playing &p, double fade);
  void post(std::shared_ptr<Job> job);
  void workerLoop();
  const rig_host *host() const;
  void event(const Playing &p, const char *state, const std::string &message);

  Model &m_;
  std::map<std::string, File> files_;  // ref -> file
  std::vector<Playing> playing_;       // stopping ones too, until the audio side is done with them
  std::uint32_t nextId_ = 0;
  std::uint64_t underruns_ = 0;  // of sounds gone
  std::mutex mu_;                // jobs_, quit_
  std::condition_variable cv_;
  std::vector<std::shared_ptr<Job>> jobs_;
  bool quit_ = false;
  std::thread worker_;
};

}  // namespace rig::sound
