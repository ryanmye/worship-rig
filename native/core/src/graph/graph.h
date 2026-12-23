// Render graph (audio thread). Executes Commands, renders 128-frame quanta through the FIXED topology of
// graph/unit.h over pluggable units. Orchestrator-owned and frozen after T00b: modules never edit it; they register
// units (api/registry.h) that the Model attaches with Op::AttachUnit.
//
// Clock (contract 6.3, SETUP_REVIEW 15/16): `frame()` is the TIME-GRID frame: engine time = frame / sampleRate,
// always. A device rate change is handed over lock-free (requestSampleRate, any thread) and adopted by the audio
// thread between two quanta: the grid is rebased to frame' = ceil(frame * new / old) (engine time continues, moves
// forward by < 1 sample, never backwards), pending command frames are rescaled the same way, every unit gets
// setSampleRate, and a RateChanged event tells the control side to rebuild rate-dependent tables. `rendered()` counts
// frames actually rendered (statistics only).
#pragma once
#include <atomic>
#include <cstddef>
#include <cstdint>

#include "graph/epoch.h"
#include "graph/unit.h"
#include "mix/slot_spec.h"
#include "rig/rig_engine.h"
#include "runtime/command.h"
#include "runtime/seqlock.h"
#include "runtime/spsc.h"

namespace rig {

using CommandQueue = SpscQueue<Command, 16384>;
using EventQueue = SpscQueue<AudioEvent, 4096>;
// INTERFACE-CHANGE(T08): Garbage never shares the event ring (SETUP_REVIEW 18, WAVE0B_REVIEW V13). Its own ring is
// sized above every pointer that can be in flight (command ring 16384 + pending heap 8192 + 105 units); a full ring
// parks the pointer in a fixed stash retried every quantum, so a slow control thread delays frees but never leaks.
using GarbageQueue = SpscQueue<AudioEvent, 32768>;

struct GraphStats {  // written on the audio thread, read anywhere (relaxed)
  std::atomic<std::uint32_t> heapDropped{0}, voicesStolen{0}, paramDropped{0}, eventsDropped{0}, rateChanges{0};
  std::atomic<std::uint64_t> quanta{0};
  // INTERFACE-CHANGE(T08): garbage parked because its ring was full / lost because the stash was full too
  std::atomic<std::uint32_t> garbageParked{0}, garbageLost{0};
  // INTERFACE-CHANGE(D4): voices stolen by the engine-wide voice limit (not by the per-slot caps)
  std::atomic<std::uint32_t> limitSteals{0};
};

/** Published once per quantum (seqlock): what the control side needs to map engine time <-> frames. */
struct TimeBase {
  std::int64_t frame = 0;       // time-grid frame of the next quantum to render
  double sampleRate = 48000;    // rate of that grid
  std::uint64_t rendered = 0;   // frames rendered in total
  std::uint64_t epoch = 0;
  double time() const { return static_cast<double>(frame) / sampleRate; }
};

/** Frees what a never-applied command owns (shutdown path; control thread). */
void freeCommandPayload(const Command &c);
/** Frees a Garbage event's object (control thread). */
void freeGarbage(const AudioEvent &e);

class Graph final : private EventSink {
 public:
  static constexpr std::size_t kHeap = 8192;

  Graph(double sampleRate, CommandQueue &in, EventQueue &out, Seqlock<rig_meters> &meters);
  ~Graph();
  Graph(const Graph &) = delete;
  Graph &operator=(const Graph &) = delete;

  /** Move queued commands into the pending heap (audio thread; offline: the caller's thread). */
  void drainCommands();
  /** Render one quantum of RIG_QUANTUM_FRAMES into out[0..channels). Applies due commands first. */
  void renderQuantum(float *const *out, unsigned channels);

  /** AUHOST (D90): frames of the device callback that renders now (RenderContext::hostFrames). */
  void setHostFrames(std::uint32_t n) { hostFrames_.store(n, std::memory_order_relaxed); }
  /** Any thread, lock-free: the rate the next quantum is rendered at (rig_host_audio_started). */
  void requestSampleRate(double sr) { requestedSr_.store(sr, std::memory_order_release); }

  // Audio-thread views (offline driver: caller's thread).
  std::int64_t frame() const { return frame_; }
  double sampleRate() const { return sr_; }
  // Any thread.
  TimeBase timeBase() const { return timeBase_.read(); }
  const GraphStats &stats() const { return stats_; }
  std::uint64_t epoch() const { return epoch_.current(); }
  std::uint32_t liveVoices() const;
  // INTERFACE-CHANGE(T08) begin: control-thread consumers of the reliable paths (SETUP_REVIEW 18).
  /** Control thread: next handed-back object (free it with freeGarbage / Model::onAudioEvent). */
  bool popGarbage(AudioEvent &e) { return garbage_.pop(e); }
  /** Control thread: unit slots (bit = UnitSlot - 64 * word) whose VoiceEnded was lost to a full event ring since
   *  the last call; the owner rescans those slots (Dropped event, "ended bits"). T00c: two words (105 unit slots). */
  static constexpr unsigned kEndedWords = (kUnitSlots + 63) / 64;
  std::uint64_t takeEndedSlots(unsigned word = 0) {
    return word < kEndedWords ? endedLost_[word].exchange(0, std::memory_order_acq_rel) : 0;
  }
  // INTERFACE-CHANGE(T08) end
  /** INTERFACE-CHANGE(T00c) D3: slots of the committed song (1..16; 0 = none yet), copied into every meter
   *  snapshot (rig_meters.slot_count). Set by the bridge after a commit. [any] */
  void setSlotCount(std::uint32_t n) { slotCount_.store(n, std::memory_order_relaxed); }
  /** INTERFACE-CHANGE(CORE2B) (PARITY "UI parity" row 2, UIC S1): the Model's effective sustain and its count of held
   *  physical notes (Perform::pedal() / held(), control thread), copied into every meter snapshot (rig_meters.pedal /
   *  held). One relaxed atomic word: [held:16 | pedal:1]. Any thread, lock-free, wait-free on the audio thread. */
  void setPerformMeters(bool pedal, std::uint32_t held) {
    perfMeters_.store(((held < 0xffffu ? held : 0xffffu) << 1) | (pedal ? 1u : 0u), std::memory_order_relaxed);
  }
  /** Host-side numbers folded into the next meter snapshot (audio thread). */
  /** INTERFACE-CHANGE(D4): engine-wide voice limit, total voices counted by every instrument (slots + retiring
   *  channels); 0 = off. Any thread, lock-free; the audio thread adopts it at the start of the next quantum (before
   *  that quantum's commands), so a change applies live from the next note-on. Default off: the Engine sets the
   *  Model's effective value (DECISIONS D4 'auto') at creation. */
  void setVoiceLimit(std::uint32_t total) { voiceLimitReq_.store(total, std::memory_order_relaxed); }
  std::uint32_t voiceLimitRequested() const { return voiceLimitReq_.load(std::memory_order_relaxed); }
  /** INTERFACE-CHANGE(OUT) D42: consecutive quanta the FX bank of pair p (1..7) has rendered below 1e-6 peak (or
   *  not at all: no units). The Model deprovisions an unused bank once it is quiet. Any thread, relaxed. */
  std::uint32_t bankQuietQuanta(unsigned pair) const {
    return pair > 0 && pair < kOutputPairs ? bankQuiet_[pair].load(std::memory_order_relaxed) : 0xffffffffu;
  }
  void setHostStats(float cpu, std::uint32_t xruns) {
    cpu_ = cpu;
    xruns_ = xruns;
  }

 private:
  bool push(const AudioEvent &e) override;
  void apply(const Command &c);
  void applyParam(const Command &c);
  void cutSteps(const Command &c);                              // INTERFACE-CHANGE(ARP) D76
  void endSameStep(const Command &on);
  void moveSteps(std::uint32_t from, std::uint32_t to);
  void adoptRate(double sr);
  void garbage(GarbageKind k, void *p);
  void renderChannel(UnitSlot inst, UnitSlot strip, bool injectHere, const RenderContext &base, Bus *tapBus);
  unsigned livePair(UnitSlot s) const;  // INTERFACE-CHANGE(OUT): the slot's pair if its bank is live, else 0
  void renderBank(unsigned p, const RenderContext &base);  // INTERFACE-CHANGE(OUT)
  void runUnit(UnitSlot s, const RenderContext &base, UnitIO &io);
  void addInject(std::uint32_t point, Bus &bus);
  bool injectOverlaps(std::uint32_t point) const;
  void flushGarbageStash();                              // INTERFACE-CHANGE(T08)
  void slotAccumulate(std::size_t slot, const Bus &strip);  // INTERFACE-CHANGE(T00c) D3 / T08 #1
  void slotMeters();                                         // INTERFACE-CHANGE(T00c)
  void limitVoices(Unit *played, std::int64_t frame);        // INTERFACE-CHANGE(D4)

  double sr_;
  std::atomic<std::uint32_t> hostFrames_{RIG_QUANTUM_FRAMES};  // AUHOST (D90)
  std::atomic<double> requestedSr_;
  CommandQueue &in_;
  EventQueue &out_;
  Seqlock<rig_meters> &meters_;
  Seqlock<TimeBase> timeBase_;
  EpochCounter epoch_;
  std::int64_t frame_ = 0;
  std::uint64_t rendered_ = 0;
  Unit *units_[kUnitSlots] = {};
  // buses (one quantum each)
  Bus instBus_, stripBus_, sends_[kSendBuses], sum_, fxBus_, eqIn_, outBus_, clickBus_, tapBus_, bedBus_, placedBus_, farBus_;
  Bus aroundSends_[2], aroundOut_[2];  // SURROUND (D75): Reverb, Delay of what is placed, in headphones
  Bus *around_[kSendBuses] = {};
  Command heap_[kHeap];
  std::size_t heapN_ = 0;
  int tap_ = 0;  // index into kTapPoints (0 = out)
  InjectBuffer *inject_ = nullptr;
  bool clickAux_ = false, clickRecord_ = false;
  // INTERFACE-CHANGE(OUT) D42: output pairs. pairOf_ = pair of each strip / retiring strip / drone slot
  // (Op::OutputPair); clickPair_ = the aux click's pair (1 = 3-4). Per extra pair p: its sum, send buses, out and whether its bank has
  // units this quantum (bankLive_) / rendered (bankOut_ valid). Index 0 is unused (pair 0 = sum_, sends_, outBus_).
  PartsTap *parts_ = nullptr;  // INTERFACE-CHANGE(STEMS) D78: this quantum's taker of each part, or null
  std::uint8_t pairOf_[kUnitSlots] = {};
  unsigned clickPair_ = 1;
  bool bankLive_[kOutputPairs] = {}, anyBank_ = false;
  Bus bSum_[kOutputPairs], bSends_[kOutputPairs][kSendBuses], bOut_[kOutputPairs], bTmp_, bEq_, total_;
  std::atomic<std::uint32_t> bankQuiet_[kOutputPairs] = {};
  float peakRing_[64][2] = {};
  unsigned peakPos_ = 0;
  GraphStats stats_;
  float cpu_ = 0;
  std::uint32_t xruns_ = 0;
  std::uint32_t lostEvents_ = 0;
  // INTERFACE-CHANGE(T08): reliable garbage path, lost-VoiceEnded bits, per-slot 256-frame level (rig_meters
  // slot_peak / slot_rms: post-pan strip output, mono down-mix 0.5 (L + R), two quanta; contract 3.11 slotLevel).
  GarbageQueue garbage_;
  static constexpr std::size_t kGarbageStash = 1024;
  AudioEvent stash_[kGarbageStash] = {};
  std::size_t stashN_ = 0;
  std::atomic<std::uint64_t> endedLost_[kEndedWords] = {};
  float slotPeakQ_[kChannels][2] = {};
  double slotSqQ_[kChannels][2] = {};
  // INTERFACE-CHANGE(T00c) D3 / T08 #1: per-slot mono accumulator of this quantum (the slot's strip + its retiring
  // strips, summed sample-wise, then peak / rms), the origin slot + 1 of each retiring strip (0 = none) and whether
  // a retiring strip of that origin sounded this quantum (rig_meters.slot_retiring).
  float slotAcc_[kChannels][kQ] = {};
  bool slotHas_[kChannels] = {}, slotRetiring_[kChannels] = {};
  std::uint8_t retireOrigin_[kRetiring] = {};
  std::atomic<std::uint32_t> slotCount_{0};
  std::atomic<std::uint32_t> perfMeters_{0};  // INTERFACE-CHANGE(CORE2B): setPerformMeters
  // INTERFACE-CHANGE(D4): requested limit (any thread) and the audio thread's copy for this quantum (0 = off)
  std::atomic<std::uint32_t> voiceLimitReq_{0};
  std::uint32_t voiceLimit_ = 0;
};

}  // namespace rig
