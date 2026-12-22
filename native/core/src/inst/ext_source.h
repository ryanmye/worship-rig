// AUHOST (D90): the shared half of an external instrument (rig_ext.h): the ring pair between the unit on the audio
// thread (inst/ext_inst.h) and the shell's render thread, and the hub the shell installs its host in.
//
// Frames here are the source's own count (128 per quantum rendered since the unit began): the engine's frame numbers are
// rescaled at a rate change, these only grow. Audio is addressed by frame, so a block that comes late is simply not read.
#pragma once
#include <atomic>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <string>

#include "rig/rig_ext.h"
#include "runtime/spsc.h"

namespace rig::ext {

enum class State : std::uint32_t { Loading = 0, Ready = 1, Failed = 2 };

struct Event {
  enum Kind : std::uint8_t { Midi = 0, Reset = 1, Start = 2 };  // Start: rendering begins (again) at `frame`
  std::int64_t frame;
  std::uint32_t epoch;
  Kind kind;
  std::uint8_t bytes[3];
};

/** The engine's side of the shell's host. Sources and units keep it alive; detach() when the engine goes. */
class Hub : public std::enable_shared_from_this<Hub> {
 public:
  using Post = std::function<void(std::function<void()>)>;
  explicit Hub(Post post) : post_(std::move(post)) {}
  bool install(const rig_ext_host *h);
  bool installed() const;
  /** Null without a host. The caller owns the unit's reference. */
  rig_ext_source *open(const std::string &type, const std::string &id, const std::string &state, double sampleRate);
  void close(std::uint32_t id);
  void rate(std::uint32_t id, double sampleRate);
  void tempo(double bpm);
  /** Something about source `id` changed: onChange(id, newState | "") on the control thread. */
  void changed(std::uint32_t id, std::string state, bool hasState);
  void onChange(std::function<void(std::uint32_t, const std::string *)> fn) { onChange_ = std::move(fn); }
  void detach();
  bool attached() const;

 private:
  mutable std::recursive_mutex mu_;  // a host may answer (rig_ext_ready / _failed) from inside open()
  rig_ext_host host_{};
  bool installed_ = false, gone_ = false;
  std::uint32_t nextId_ = 0;
  double tempo_ = 0;
  Post post_;
  std::function<void(std::uint32_t, const std::string *)> onChange_;
};

}  // namespace rig::ext

struct rig_ext_source {
  static constexpr std::size_t kRing = 16384;
  std::atomic<int> refs{2};
  std::uint32_t id = 0;
  std::shared_ptr<rig::ext::Hub> hub;

  // audio thread -> render thread
  rig::SpscQueue<rig::ext::Event, 1024> events;
  std::atomic<std::int64_t> want{0}, from{0};  // from: where rendering last began (Start)
  // render thread -> audio thread
  std::atomic<std::int64_t> done{0};
  float ring[2][kRing] = {};
  // state | epoch << 2; reason: a static string
  std::atomic<std::uint32_t> state{0};
  std::atomic<const char *> reason{""};
  std::atomic<std::uint32_t> ownLatency{0};
  void (*wake)(void *) = nullptr;  // written once, before `state` first says Ready
  void *wakeArg = nullptr;
  std::mutex readyMu;
  // for rig_ext_get_stats and the service
  std::atomic<std::uint32_t> latency{0}, late{0};
  std::atomic<std::uint64_t> rendered{0};

  // render thread only
  std::uint32_t workerEpoch = 0;
  std::int64_t pos = 0, blockAt = 0;
  std::uint32_t blockFrames = 0;
  bool started = false, hasPeek = false;
  rig::ext::Event peek{};

  static constexpr std::uint32_t pack(rig::ext::State s, std::uint32_t epoch) {
    return static_cast<std::uint32_t>(s) | epoch << 2;
  }
  rig::ext::State now(std::uint32_t *epoch = nullptr) const {
    const std::uint32_t v = state.load(std::memory_order_acquire);
    if (epoch) *epoch = v >> 2;
    return static_cast<rig::ext::State>(v & 3u);
  }
};
