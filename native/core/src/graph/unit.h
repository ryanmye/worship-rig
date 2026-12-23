// Render units: the pluggable audio-thread objects the Graph renders in a FIXED topology (contract section 3 diagram).
// FROZEN by T00b. A module (reverb, delay, strip, instrument, ...) implements `Unit`, registers a factory for its
// kind name in api/registry.h from its own `<name>_register.cpp`, and the Model attaches instances to a UnitSlot with
// Op::AttachUnit. Nothing in graph/ changes when a module lands.
//
// Topology per quantum (graph.cpp, orchestrator-owned):
//   Surround (no sound of its own: where a plugin's sound is placed; D75)
//   for each channel c in {Inst0..15 + Strip0..15, RetireInst/RetireStrip 0..31}:   [T00c D3: 16 slots]
//     inst  -> instBus (source: io.in = null)          [inject "slot0.strip" is added to slot 0's instBus]
//     strip -> stripOut, += sends[Reverb|Delay|Chorus] [tap "slot0.pan"/"slot1.pan" = Strip0/1 out]
//     sum += stripOut
//   Drone -> droneOut, += sends[Reverb]; sum += droneOut
//   Bed -> bedOut, += sends[Reverb]                 (absent: nothing)   [SOUNDS D71]
//   [inject fx.reverb.input / fx.delay.input / fx.chorus.input into the send buses]
//   Reverb(sendReverb) -> sum += out; Delay(sendDelay) -> sum += out; Chorus(sendChorus) -> sum += out
//   [inject/tap fx.sum]
//   Lofi(sum) -> eqIn; eqIn += bedOut (absent: pass-through)      [inject fx.eqIn, tap fx.lofi.output]
//   MasterChain(eqIn) -> out         (absent: pass-through)       [unit-local: tap fx.eqOut/fx.master, inject preComp]
//   Click -> clickBus (mono); main: out += click, aux: device channels 3-4 (record flag: Recorder sees it)
//   Meter(in = out), Recorder(in = out [+ click]) are sinks (io.out = null); a take with parts (STEMS D78) also hands the
//   Recorder every strip's and the drone's output, the send FX returns, the bed and the recorded click (parts_tap.h)
#pragma once
#include <cstddef>
#include <cstdint>
#include <cstring>

#include "rig/rig_engine.h"
#include "runtime/command.h"

namespace rig {
namespace wa {
class Param;
}
class Instrument;
namespace surround {
class Field;
}
class PartsTap;

inline constexpr std::size_t kQ = RIG_QUANTUM_FRAMES;

/** One quantum of up to 2 channels. `channels` follows Web Audio channel-count propagation (1 = mono source). */
struct Bus {
  alignas(16) float ch[2][kQ];
  unsigned channels = 2;

  void clear(unsigned n = 2) {
    std::memset(ch, 0, sizeof ch);
    channels = n;
  }
  /** this += src with Web Audio "speakers" up-mix (mono into stereo = both channels); stereo into mono keeps
   *  this bus stereo (a mixing bus takes the max channel count). */
  void add(const Bus &src) {
    if (src.channels == 1) {
      for (std::size_t i = 0; i < kQ; ++i) ch[0][i] += src.ch[0][i];
      if (channels == 2)
        for (std::size_t i = 0; i < kQ; ++i) ch[1][i] += src.ch[0][i];
      return;
    }
    if (channels == 1) {  // widen: the existing mono content goes to both channels first
      std::memcpy(ch[1], ch[0], sizeof ch[0]);
      channels = 2;
    }
    for (int c = 0; c < 2; ++c)
      for (std::size_t i = 0; i < kQ; ++i) ch[c][i] += src.ch[c][i];
  }
};

/** Base of command payloads that go back through a Garbage event (GarbageKind::Owned) and are deleted on the
 *  control thread through this virtual destructor: modules derive their payload structs from it. */
struct Owned {
  virtual ~Owned() = default;
  /** INTERFACE-CHANGE(OUT) D42: a fresh copy of this payload for the same op sent to an output pair's FX bank (control
   *  thread, before either is sent). Null = this payload cannot be copied; the bank copy then misses that op. */
  virtual Owned *cloneForCopy() const { return nullptr; }
};

/** Fixed unit slots of the graph. Values are frozen (Command::target, test point table, ParamTarget); code uses the
 *  names and the helpers below, never the numbers.
 *  INTERFACE-CHANGE(T00c) D3: 16 sound slots per song (DECISIONS D3). Was 4 slots (Inst 0..3, Strip 4..7) and 16
 *  retiring channels (8..39), Drone 40 .. Count 49. The lost-VoiceEnded bits (Graph::takeEndedSlots) cover all of
 *  them (two 64-bit words). */
enum class UnitSlot : std::uint16_t {
  Inst0 = 0,          // Inst0..Inst15 = 0..15: the instrument of slot i
  Strip0 = 16,        // Strip0..Strip15 = 16..31: the SlotChannel (strip) of slot i
  RetireInst0 = 32,   // 32..63: retiring channels' instruments (T13; contract 1.2 commit)
  RetireStrip0 = 64,  // 64..95: retiring channels' strips
  Drone = 96,
  Reverb = 97,
  Delay = 98,
  Chorus = 99,
  Lofi = 100,
  MasterChain = 101,
  Click = 102,
  Meter = 103,     // sink: per-quantum peaks, slot taps, RTA (T08)
  Recorder = 104,  // sink: rec ring (T08)
  // INTERFACE-CHANGE(OUT) D42: the FX banks of output pairs 1..7 (Out 3-4 .. Out 15-16). Bank p holds copies of
  // Reverb, Delay, Chorus, Lofi and MasterChain (in that order, the order of the primaries 97..101) in
  // bankSlot(p, fx) = Bank0 + 5 (p - 1) + (fx - Reverb). Empty unless a layer or the drone plays on that pair.
  Bank0 = 105,
  // SOUNDS (D71): the plugins' recordings (src/sound). Rendered before the send FX; its out joins eqIn (after lofi,
  // before the master chain, so master level, Fade out, mono, the catcher, meter and recorder apply), its Room share the
  // reverb send. Attached with the first sound: without one the graph renders exactly what it did.
  Bed = 140,
  // SURROUND (D75): the field round the listener (src/surround/field.h). Rendered before everything else; it has no sound
  // of its own. Attached with the first use of Surround or of a plugin's spots; without it the graph renders exactly
  // what it did.
  Surround = 141,
  // ... and copies of the song's Reverb and Delay for what is placed, in headphones: their returns come from all around
  // the listener instead of between the ears (model/outputs.cpp keeps them like the originals)
  SurroundReverb = 142,
  SurroundDelay = 143,
  Count = 144
};
inline constexpr std::size_t kUnitSlots = static_cast<std::size_t>(UnitSlot::Count);
/** kChannels = sound slots per song (1..16 used; rig_engine.h RIG_MAX_SLOTS). kRetiring = retiring channels: two per
 *  slot, so two back-to-back switches of full 16-slot songs (eight of 4-slot songs) still fade out gaplessly. */
inline constexpr std::size_t kChannels = 16, kRetiring = 32;
static_assert(kChannels == RIG_MAX_SLOTS, "rig_engine.h RIG_MAX_SLOTS");
static_assert(static_cast<std::size_t>(UnitSlot::Strip0) == kChannels, "Inst0..15 then Strip0..15");
static_assert(static_cast<std::size_t>(UnitSlot::RetireStrip0) ==
                  static_cast<std::size_t>(UnitSlot::RetireInst0) + kRetiring, "RetireInst then RetireStrip");
static_assert(static_cast<std::size_t>(UnitSlot::Drone) ==
                  static_cast<std::size_t>(UnitSlot::RetireStrip0) + kRetiring, "globals after the channels");
// INTERFACE-CHANGE(OUT) D42: output pairs. Pair 0 = Main (device channels 1-2), pair p = channels 2p+1..2p+2.
inline constexpr unsigned kOutputPairs = RIG_MAX_OUTPUT_CHANNELS / 2;
inline constexpr unsigned kBankFx = 5;  // Reverb, Delay, Chorus, Lofi, MasterChain
static_assert(static_cast<std::size_t>(UnitSlot::MasterChain) - static_cast<std::size_t>(UnitSlot::Reverb) + 1 ==
                  kBankFx, "the five bank FX primaries are contiguous");
static_assert(static_cast<std::size_t>(UnitSlot::Bed) ==
                  static_cast<std::size_t>(UnitSlot::Bank0) + kBankFx * (kOutputPairs - 1), "one bank per extra pair");
/** True for the primaries a bank copies (Reverb .. MasterChain). */
constexpr bool isBankFx(UnitSlot s) {
  return s >= UnitSlot::Reverb && s <= UnitSlot::MasterChain;
}
/** The copy of primary `fx` in the bank of pair p (1..kOutputPairs-1). */
constexpr UnitSlot bankSlot(unsigned pair, UnitSlot fx) {
  return static_cast<UnitSlot>(static_cast<std::uint16_t>(UnitSlot::Bank0) + kBankFx * (pair - 1) +
                               (static_cast<std::uint16_t>(fx) - static_cast<std::uint16_t>(UnitSlot::Reverb)));
}
/** SURROUND (D75): the pair index the Model keeps the copies round the listener under (Reverb and Delay only). */
inline constexpr unsigned kAroundBank = kOutputPairs;
/** The copy of primary `fx` in bank `pair` (1..kOutputPairs-1, or kAroundBank); Count = that bank has none. */
constexpr UnitSlot copySlot(unsigned pair, UnitSlot fx) {
  if (pair != kAroundBank) return bankSlot(pair, fx);
  return fx == UnitSlot::Reverb  ? UnitSlot::SurroundReverb
         : fx == UnitSlot::Delay ? UnitSlot::SurroundDelay
                                 : UnitSlot::Count;
}
constexpr bool isBankSlot(UnitSlot s) {
  return s >= UnitSlot::Bank0 && s < UnitSlot::Bed;
}
/** Pair of a bank slot (1..7), 0 for any other slot. */
constexpr unsigned bankPairOf(UnitSlot s) {
  return isBankSlot(s) ? 1u + (static_cast<unsigned>(s) - static_cast<unsigned>(UnitSlot::Bank0)) / kBankFx : 0u;
}
/** The primary a bank slot copies (Reverb .. MasterChain); `s` itself for any other slot. */
constexpr UnitSlot bankPrimaryOf(UnitSlot s) {
  return isBankSlot(s) ? static_cast<UnitSlot>(static_cast<unsigned>(UnitSlot::Reverb) +
                                               (static_cast<unsigned>(s) - static_cast<unsigned>(UnitSlot::Bank0)) %
                                                   kBankFx)
                       : s;
}
constexpr UnitSlot instSlot(std::size_t i) {
  return static_cast<UnitSlot>(static_cast<std::uint16_t>(UnitSlot::Inst0) + i);
}
constexpr UnitSlot stripSlot(std::size_t i) {
  return static_cast<UnitSlot>(static_cast<std::uint16_t>(UnitSlot::Strip0) + i);
}
constexpr UnitSlot retireInstSlot(std::size_t i) {
  return static_cast<UnitSlot>(static_cast<std::uint16_t>(UnitSlot::RetireInst0) + i);
}
constexpr UnitSlot retireStripSlot(std::size_t i) {
  return static_cast<UnitSlot>(static_cast<std::uint16_t>(UnitSlot::RetireStrip0) + i);
}
// INTERFACE-CHANGE(T00c) D3: slot-kind predicates (control and audio side).
constexpr bool isInstSlot(UnitSlot s) {
  return static_cast<std::size_t>(s) < kChannels;
}
constexpr bool isRetireInstSlot(UnitSlot s) {
  const auto v = static_cast<std::size_t>(s), b = static_cast<std::size_t>(UnitSlot::RetireInst0);
  return v >= b && v < b + kRetiring;
}
constexpr bool isRetireStripSlot(UnitSlot s) {
  const auto v = static_cast<std::size_t>(s), b = static_cast<std::size_t>(UnitSlot::RetireStrip0);
  return v >= b && v < b + kRetiring;
}

/** Command::target of the Param* ops: unit slot in the high 16 bits, the unit's own param index in the low 16. */
constexpr std::uint32_t paramTarget(UnitSlot s, std::uint32_t index) {
  return (static_cast<std::uint32_t>(s) << 16) | (index & 0xffffu);
}
constexpr UnitSlot paramUnit(std::uint32_t target) {
  return static_cast<UnitSlot>(target >> 16);
}
constexpr std::uint32_t paramIndex(std::uint32_t target) {
  return target & 0xffffu;
}

/** Send buses (post-pan sends of the strips; the drone's send gate). */
enum SendBus : unsigned { kSendReverb = 0, kSendDelay = 1, kSendChorus = 2, kSendBuses = 3 };

/** Audio -> control events from inside a unit (voice ended, module events). Never blocks, never allocates. */
class EventSink {
 public:
  virtual bool push(const AudioEvent &e) = 0;  // false = ring full (counted, Dropped event later)

 protected:
  ~EventSink() = default;
};

struct RenderContext {
  std::int64_t frame0;  // first time-grid frame of the quantum: engine time of frame f = f / sampleRate
  double sampleRate;    // current rate (changes only between quanta, Unit::setSampleRate is called first)
  std::uint64_t epoch;  // quantum counter since creation (graph/epoch.h)
  UnitSlot self;        // the slot being rendered (for events)
  EventSink *events;
  // INTERFACE-CHANGE(SURROUND) D75: where a plugin's sound is placed; null = nowhere (Surround is off, or this quantum's
  // channel plays on another output pair)
  surround::Field *field = nullptr;
  // INTERFACE-CHANGE(AUHOST) D90: frames per device callback (offline 128): how far behind an external instrument plays
  std::uint32_t hostFrames = RIG_QUANTUM_FRAMES;
};

struct UnitIO {
  const Bus *in = nullptr;           // null for sources (instruments, drone, click)
  Bus *out = nullptr;                // OVERWRITTEN by the unit (set out->channels); null for sinks
  Bus *sends[kSendBuses] = {};       // ACCUMULATED (+=) by strips and the drone; null for other units
  const Bus *inject = nullptr;       // unit-local test injection (see Unit::kInject*), else null
  std::uint32_t injectPoint = 0;
  Bus *tap = nullptr;                // unit-local test tap to fill (see Unit::kTap*), else null
  std::uint32_t tapPoint = 0;
  // INTERFACE-CHANGE(SURROUND) D75: a plugin's placed voices, beside `out`: an instrument fills it (channels stays 0 when
  // it has none), its strip takes it past pan and width. Null = nothing is placed this quantum. `placedWidth`: the
  // strip's own narrowing (0..1), which the instrument applies before it places.
  Bus *placed = nullptr;
  float placedWidth = 1;
  // INTERFACE-CHANGE(AFTERGLOW) D97: what a plugin's notes send to the Room beside the strip's own send: the instrument
  // fills it (channels stays 0 when there is none), its strip takes it past pan, width and EQ to sends[kSendReverb].
  Bus *far = nullptr;
  Bus *placedSends[kSendBuses] = {};  // ACCUMULATED by strips and the bed player: the sends of what is placed (or null)
};

/**
 * Base of every render object. Construction, destruction and setup happen on the control thread (or a worker);
 * process/apply/param/setSampleRate run on the audio thread and must be real-time safe (no allocation, locks, I/O).
 * Ownership: the Model allocates, the graph holds the raw pointer between AttachUnit and the Garbage event.
 */
class Unit {
 public:
  virtual ~Unit() = default;

  /** Render one quantum. Must write every frame of io.out (silence included) and set io.out->channels. */
  virtual void process(const RenderContext &ctx, UnitIO &io) = 0;
  /** Module opcodes (range table in runtime/command.h) and the core per-unit ops (notes for instruments). */
  virtual void apply(const Command &) {}
  /** Param timeline by the unit's own index (its header's enum); null = no such param (command dropped). */
  virtual wa::Param *param(std::uint32_t index) {
    (void)index;
    return nullptr;
  }
  /** Audio thread, between quanta, when the device rate changes: recompute coefficients only (no allocation).
   *  Rate-dependent tables (IRs, wavetables, resampled buffers) are rebuilt by the control side on the
   *  RateChanged event and re-attached. */
  virtual void setSampleRate(double sr) { (void)sr; }
  /** Hand a no-longer-used payload back to the control thread (never free on the audio thread). */
  static void giveBack(const RenderContext &ctx, Owned *p) {
    if (!p) return;
    AudioEvent e{};
    e.frame = ctx.frame0;
    e.kind = EventKind::Garbage;
    e.aux = static_cast<std::uint32_t>(GarbageKind::Owned);
    e.ptr = p;
    ctx.events->push(e);  // a full ring leaks it (counted); never frees here
  }
  /** Live voices (instruments) or 1 while a tail rings (FX); feeds meters/stats and retire polling. */
  virtual std::uint32_t liveVoices() const { return 0; }
  /** INTERFACE-CHANGE(D4): the unit as an Instrument (inst/instrument.h overrides it), null for every other unit. The
   *  Graph reaches the engine-wide voice limit's virtuals through it, without RTTI on the audio thread. */
  virtual Instrument *asInstrument() { return nullptr; }
  /** INTERFACE-CHANGE(SURROUND) D75: the unit as the field (surround/field.h), null for every other unit. */
  virtual surround::Field *asField() { return nullptr; }
  /** INTERFACE-CHANGE(STEMS) D78: the recorder as the taker of each part (graph/parts_tap.h), null for every other unit. */
  virtual PartsTap *asParts() { return nullptr; }
  /** INTERFACE-CHANGE(SURROUND) D75: a strip that can take io.placed; `width` = its narrowing now (0..1). */
  virtual bool takesPlaced(float &width) const {
    (void)width;
    return false;
  }
};

}  // namespace rig
