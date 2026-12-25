// Engine: the object behind rig_engine*. Owns Model + Graph + queues, the control thread (realtime mode) or the
// offline driver, the render FIFO adapter and the event sink.
#pragma once
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <semaphore>
#include <string>
#include <thread>
#include <vector>

#include "rig/rig_engine.h"
#include "rig/rig_ext.h"
#include "graph/graph.h"
#include "model/model.h"
#include "runtime/clock_map.h"
#include "runtime/midi_ports.h"
#include "runtime/mpsc.h"
#include "runtime/seqlock.h"
#include "time/timer.h"

namespace rig {

class Bridge;
struct LoudnessJob;
struct LoudnessResult;
class LoudnessRunner;
class MeterServiceImpl;
class RecServiceImpl;
namespace sound {
class SoundServiceImpl;
}
namespace samples {
class CacheServiceImpl;
}
namespace ext {
class ExtService;
}

struct MidiIn {
  std::uint64_t hostTimeNs;
  std::uint16_t port;
  std::uint8_t len;
  std::uint8_t bytes[13];
};

/** INTERFACE-CHANGE(OUT) D42: channels the core renders for a device / config count (2 .. RIG_MAX_OUTPUT_CHANNELS). */
unsigned clampOutChannels(std::uint32_t n);

class Engine final : public CommandSink {
 public:
  static Engine *create(const rig_config &cfg, rig_status *err);
  ~Engine() override;

  // CommandSink
  bool send(Command c) override;
  TimeBase timeBase() const override { return graph_.timeBase(); }
  void emit(std::string &&json) override;  // queue one message for the event callback (flushed per turn / offline)
  void at(double t, std::function<void(double)> fn) override;
  /** INTERFACE-CHANGE(D4): the Model's effective engine-wide voice limit goes straight to the graph (lock-free). */
  void setVoiceLimit(std::uint32_t total) override { graph_.setVoiceLimit(total); }
  /** INTERFACE-CHANGE(W3A): the Model's audio sleep (model/sleep.h) suspends / resumes rendering; `state` event. */
  void sleepChanged(bool render, double wakeMs, int queued) override;
  double outputLatency() const override { return latencySec_; }
  /** INTERFACE-CHANGE(W3A) T00c O2: Model::commit -> rig_meters.slot_count. */
  void setSlotCount(std::uint32_t n) override { graph_.setSlotCount(n); }
  /** INTERFACE-CHANGE(OUT) D42: the device's channels (the click and the Model's pair fallback read it). */
  unsigned outputChannels() const override { return outCh_; }
  std::uint32_t bankQuietQuanta(unsigned pair) const override { return graph_.bankQuietQuanta(pair); }

  /** Current engine rate (the rate of the time grid; changes with the device, contract 6.3). */
  double sampleRate() const { return graph_.timeBase().sampleRate; }

  rig_status post(const char *json, std::size_t len);
  rig_status render(float *const *out, uint32_t channels, uint32_t frames, uint64_t hostTimeNs);
  rig_status offlineRender(float *const *out, uint32_t channels, uint32_t frames);
  rig_status midiIn(const char *port, const std::uint8_t *bytes, std::size_t len, std::uint64_t hostTimeNs);
  rig_status midiPorts(const char *json, std::size_t len);
  /** Port id of a rig_midi_in index (runtime/midi_ports.h); "" when unknown. [any] */
  std::string midiPortId(std::uint16_t index) const;
  const ClockMap &clockMap() const { return clock_; }
  void hostAudioStarted(const rig_device_info &info);
  void hostAudioState(rig_device_state s, const char *msg);
  void hostDevicesChanged();
  rig_status getMeters(rig_meters *out) const;
  /** Engine time of the next frame to render: monotonic across device rate changes (SETUP_REVIEW 16). */
  /** AUHOST (D90): rig_ext_install. [any] */
  bool installExt(const rig_ext_host *h);
  double engineTime() const { return graph_.timeBase().time(); }
  /** rig_host_memory_pressure / rig_set_paths: run on the control thread (inline offline). [any] */
  void memoryPressure(int level);
  void setPaths(const char *userManifest, const char *padsDir);

  rig_status testTap(const char *node);
  rig_status testInject(const char *node, const float *const *data, uint32_t channels, uint64_t frames, double start,
                        float gain);
  std::size_t testQuery(const char *what, char *buf, std::size_t cap);

  // Used by the bridge (control thread / offline caller).
  Model &model() { return model_; }
  Graph &graph() { return graph_; }
  void flush();
  const rig_config &config() const { return cfg_; }
  std::uint32_t seed() const { return seed_; }
  bool realtime() const { return cfg_.mode == RIG_MODE_REALTIME; }
  const rig_host *host() const { return cfg_.host ? &host_ : nullptr; }
  std::string statsJson();
  /** LEVELS (D112): how loud a song is (api/loudness.h); `done` on the control thread. */
  void measureLoudness(LoudnessJob job, std::function<void(LoudnessResult)> done);
  void stopLoudness();
  /** core3f T3: one realtime control-loop iteration (from its wake to just before its flush; recorded before the flush,
   *  so whatever that flush delivers is ordered after the record: skeptic F1) that took kLongIterationMs or more:
   *  the loop was held by its own work (or a lock), as opposed to a tick gap from the thread not being scheduled. */
  struct LongIteration {
    std::chrono::steady_clock::time_point start;
    double ms = 0;
  };
  static constexpr double kLongIterationMs = 10;
  /** The long iterations recorded so far (the last kLongIterationsKept), any thread. Tests: a tick gap with no long
   *  iteration in its window is the box (scheduling), not the engine. */
  std::vector<LongIteration> longIterations() const;
  /** `audio start|restart|output`: asks the host on the device thread (never blocks the control thread; R25) and
   *  arms the 5 s watchdog. Emits `state` before the caller's reply (G9). "" = accepted, else an error code
   *  (`busy` while a start is pending for restart/output, `unsupported` when the host has no audio_start). */
  const char *requestAudio(const std::string &action, const std::string &deviceId, double latency,
                           std::uint32_t bufferFrames = 0);
  /** T00c D2: host buffer size requested by `audio {bufferFrames}` (kept across restarts; default 128) and the size
   *  the host granted (rig_device_info.buffer_frames; 0 = not reported yet). */
  std::uint32_t bufferFramesRequested() const { return bufferReq_; }
  std::uint32_t bufferFramesGranted() const { return bufferGrant_; }
  /** Most frames the 128-frame FIFO holds back after a host block of `b` frames: 128 - gcd(b, 128), 0 for a
   *  multiple of 128 (64 -> 64, 192 -> 64, 441 -> 127; T00c review: the residue cycles through every multiple of the
   *  gcd, so (128 - b mod 128) mod 128 is only its value after the first block). */
  static std::uint32_t fifoResidue(std::uint32_t b) {
    std::uint32_t g = RIG_QUANTUM_FRAMES;  // gcd(b, 128) by Euclid (b = 0: 128, no residue)
    for (std::uint32_t x = b; x != 0;) {
      const std::uint32_t t = g % x;
      g = x;
      x = t;
    }
    return (RIG_QUANTUM_FRAMES - g) % RIG_QUANTUM_FRAMES;
  }
  /** `audio sleep|wake` (engine side: suspend/resume rendering after the Model's ramp). */
  bool sleepAudio(double ramp);
  bool wakeAudio(double ramp);
  bool audioPending() const { return pending_; }
  bool audioStarted() const { return started_.load(std::memory_order_acquire); }
  /** `state` event / audio reply fields. */
  std::string stateFieldsJson(const char *state, double sr = 0) const;
  const char *deviceState() const { return devState_; }
  bool awake() const { return awake_; }
  void setAwake(bool a) { awake_ = a; }
  unsigned outChannels() const { return outCh_; }
  std::string deviceListJson();
  /** Tick builder (contract 6.5 `tick`): realtime control loop at MeterService::tickHz; public for tests. */
  std::string buildTick(bool withStats);
  void log(int level, const std::string &msg);

 private:
  explicit Engine(const rig_config &cfg);
  void controlLoop();
  void processMessage(const std::string &json);
  void drainAudioEvents();
  void drainMidi();  // midiQ_ -> Model::midiBytes (control thread; offline: the caller's thread)
  void drainGarbage();
  void checkWatchdog();
  void pumpRec(bool offline);
  /** mackit O1: integrate finished sample decodes (realtime control loop; offline decodes run inline). */
  void pumpCache();
  void hostCall(std::function<void()> fn);
  void hostCallLoop();
  void fifoRead(float *const *out, uint32_t channels, uint32_t frames, bool offline);
  void renderOne();
  void emitTick();
  void emitState(const char *state, bool restarted);
  void postHostEvent(std::string &&json);
  /** Run fn on the control thread (realtime: queued + wake; offline: inline). */
  void onControl(std::function<void()> fn);
  /** Wake the control loop: at most one release in flight (binary semaphore). [any, RT-safe] */
  void wakeControl();
  static UnitEnv makeEnv(const rig_config &cfg, std::uint32_t seed);

  rig_config cfg_;
  rig_host host_{};
  std::string appDir_, userManifest_, padsDir_, recDir_, seedString_;
  std::uint32_t seed_ = 1;
  std::atomic<unsigned> outCh_;  // written by the host thread (device change), read on the audio thread
  CommandQueue cmdQ_;
  EventQueue evQ_;
  Seqlock<rig_meters> meters_;
  MpscQueue<MidiIn, 4096> midiQ_;
  std::atomic<std::uint32_t> midiDropped_{0}, midiRecv_{0};
  Graph graph_;
  Model model_;
  std::unique_ptr<Bridge> bridge_;
  std::unique_ptr<LoudnessRunner> loudness_;  // LEVELS (D112): made with the first song measured
  std::uint32_t seq_ = 0;
  TimerQueue timers_;
  std::atomic<bool> awake_{true};  // set on the control thread, read by rig_render (SETUP_REVIEW R1)
  std::atomic<bool> rtRunning_{false};
  std::atomic<bool> started_{false};  // audio started (or a driver with no host): rig_render produces sound

  // render FIFO adapter (host block size != 128)
  float fifo_[RIG_MAX_OUTPUT_CHANNELS][RIG_QUANTUM_FRAMES] = {};
  unsigned fifoPos_ = RIG_QUANTUM_FRAMES;  // == quantum: empty

  // realtime plumbing
  std::mutex inMu_;
  std::deque<std::string> inQ_;
  std::vector<std::string> hostEvents_;
  std::vector<std::function<void()>> hostCalls_;
  std::binary_semaphore wake_{0};
  std::atomic<bool> stop_{false};
  std::atomic<bool> wakePending_{false};
  static constexpr std::size_t kLongIterationsKept = 256;
  mutable std::mutex iterMu_;  // core3f T3: guards longIter_ / iterMaxMs_ (taken only for a long iteration or a read)
  std::vector<LongIteration> longIter_;
  double iterMaxMs_ = 0;
  std::thread control_;
  std::vector<std::string> outBatch_;
  std::mutex outMu_;
  std::int64_t lastTickFrame_ = 0;
  std::atomic<std::uint32_t> xruns_{0};
  std::atomic<std::uint64_t> cpuNsAccum_{0};
  std::uint32_t tapId_ = 0;
  bool hello_ = false;

  // T08 runtime: device requests off the control thread, watchdog, clock map, MIDI ports, tick pacing
  static constexpr double kWatchdogSec = 5.0;
  std::thread hostThread_;
  std::mutex hostMu_;
  std::condition_variable hostCv_;
  std::deque<std::function<void()>> hostJobs_;
  bool hostStop_ = false;
  bool pending_ = false;            // control thread: a start/restart waits for the host
  bool restartPending_ = false;
  bool loadStartSent_ = false;
  std::chrono::steady_clock::time_point deadline_{};
  const char *devState_ = "suspended";  // control thread view (state event)
  std::string deviceId_ = "default", deviceName_;
  double latencySec_ = 0;               // host-reported output latency + FIFO residue of the granted size (D2)
  std::uint32_t bufferReq_ = RIG_BUFFER_FRAMES_DEFAULT, bufferGrant_ = 0;  // T00c D2 (control thread)
  bool bufferExplicit_ = false;         // an `audio {bufferFrames}` was received (fallback for 1.0 hosts)
  // W3A: the sleep state is the Model's (Model::sleepState(), model/sleep.h)
  ClockMap clock_;
  MeterServiceImpl *meterSvc_ = nullptr;  // resolved once (services never change after Model construction)
  RecServiceImpl *recSvc_ = nullptr;
  sound::SoundServiceImpl *soundSvc_ = nullptr;  // SOUNDS (D71)
  ext::ExtService *extSvc_ = nullptr;            // AUHOST (D90)
  samples::CacheServiceImpl *cacheSvc_ = nullptr;
  /** mackit O1: the decode workers' wake (BufferCache::Config::wake) reaches wakeControl() through this link. The
   *  workers belong to the cache service, which dies with model_, after wake_ / wakePending_ (declared later, destroyed
   *  first): ~Engine clears `e` under `mu` before anything else, so a decode finishing during teardown wakes nobody. */
  struct WakeLink {
    std::mutex mu;
    Engine *e = nullptr;
  };
  std::shared_ptr<WakeLink> wakeLink_;
  MidiPortTable midiPorts_;
  std::chrono::steady_clock::time_point lastTick_{}, lastStats_{};
  std::atomic<std::uint32_t> garbageFreed_{0}, endedRescans_{0};
  friend class Bridge;
};

}  // namespace rig
