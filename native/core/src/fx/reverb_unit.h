// T04 internals of the reverb (kind "reverb", fx/reverb.h): the immutable stereo kernel of one IR key, the attachable
// convolver "unit" (fx.js Reverb unit: two predelay lines + ConvolverNode + out gain) and the render object.
// Used by fx/reverb.cpp, fx/reverb_service.cpp and the tests; nothing else needs it.
//
// Render chain per quantum (contract 3.4; fx.js:579-1122):
//   io.in -> HPF 180 Hz -> LPF 9 kHz (Butterworth, Q = 20 log10(SQRT1_2) dB) -> for each occupied slot:
//     [connected ? input : silence] -> predelay line A x pg[0] + line B x pg[1] -> convolver -> x out gain
//   sum of the slots -> low cut -> high cut (ReturnCut; off = the samples pass untouched) -> x returnGain
//   (param 0) -> x wheel (param 1) -> io.out
// SHIMMER (D77): while it is on, the sum of the slots (before the cuts) goes through the pitch shifter (fx/shimmer.h) and,
// from the next quantum on, into the slots with their input. Off: neither is touched.
// Up to kSlots units render at once (the active one and up to three still fading out after quick size changes;
// JS keeps every fading unit connected too). A slot whose input has been silent for longer than its predelay buffer
// plus its convolver tail is skipped (its state is all zeros then; output unchanged), which is the native form of
// Chromium's tail-time node disabling and of the JS FX idle sleep.
#pragma once
#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include "dsp/biquad.h"
#include "dsp/convolver.h"
#include "fx/reverb.h"
#include "fx/shimmer.h"
#include "graph/unit.h"
#include "time/param.h"

namespace rig::fx {

inline constexpr unsigned kReverbSlots = 4;
inline constexpr double kReverbFade = 0.8;     // Reverb.fade (unit crossfade, s)
inline constexpr double kReverbJoin = 0.01;    // SNAPTIME: a snapshot's size and damp are one change
inline constexpr double kPredelayFade = 0.5;   // Reverb.pdFade (s)
inline constexpr double kPredelayMax = 0.5;    // DelayNode maxDelayTime of the predelay lines (s)
// NEXTSONG (D91): at a song change the old room's input closes with this time constant (it follows the new room's 0.8 s) and
// is cut once that has settled; the room itself rings to its end
inline constexpr double kRingTau = 0.2, kRingClosed = 2.5;
inline constexpr double kIdleAfterFade = 0.05;  // the outgoing unit is disconnected fade + 0.05 s after the swap

/** The convolver kernels of one IR key (both channels); immutable, shared (control-side refcount). */
struct ReverbKernel {
  std::string key;
  double sampleRate = 0;
  std::size_t length = 0;
  std::unique_ptr<wa::ConvolverKernel> ch[2];
  std::size_t bytes() const { return ch[0] ? ch[0]->bytes() + ch[1]->bytes() : 0; }

  /** IR (fx/ir_gen) + kernel spectra for (size, damp) at `sampleRate`. Control thread / IR worker. */
  static std::shared_ptr<const ReverbKernel> build(double sampleRate, std::uint32_t engineSeed, double size,
                                                   double damp);
  /** From given IR channels (tests, frozen drone). */
  static std::shared_ptr<const ReverbKernel> fromIr(std::string key, double sampleRate, const float *l,
                                                    const float *r, std::size_t length);
};

/** One DelayNode with Chromium's a-rate kernel (delay.cc + cpu/x86/delay_sse2.cc, emulated in scalar float), stereo
 *  (the two channel kernels share their write index). Buffer length 128 + ceil(0.5 s x rate) as Chromium. */
class PredelayLine {
 public:
  PredelayLine() = default;
  void allocate(double sampleRate);  // control side
  void clear();
  /** out[c][i] = in delayed by delayTimes[i] seconds (a-rate values, already clamped to 0..0.5). */
  void process(const float *const in[2], float *const out[2], const float *delayTimes);
  std::size_t length() const { return len_; }

 private:
  std::vector<float> buf_[2];
  std::size_t len_ = 0, w_ = 0;
  float sr_ = 0;
};

/** Payload of ReverbOp::AttachKernel: a running convolver unit (kernel + state + its two predelay lines) and where
 *  and how to start it. Allocated on the control side (convolver state is ~8 MB for the 8 s space), handed back as
 *  Garbage when replaced or released. */
struct ConvUnit final : Owned {
  std::shared_ptr<const ReverbKernel> kernel;
  std::unique_ptr<wa::Convolver> conv[2];
  PredelayLine line[2];
  // attach request
  unsigned slot = 0;
  double when = 0;       // fade start (engine s); the unit is connected (fed) from the command's quantum on
  double fade = 0;       // 0: out gain set to 1 at `when` (engine start / first build)
  double predelay = 0.02;
  int fadeOutSlot = -1;  // the unit that was active: equal-power fade 1 -> 0 at `when`, disconnected at idle
  double rate = 0;  // INTERFACE-CHANGE(OUT): the rate the predelay lines were sized for (cloneForCopy)

  ConvUnit(std::shared_ptr<const ReverbKernel> k, double sampleRate);
  std::size_t bytes() const;
  /** INTERFACE-CHANGE(OUT) D42: the same kernel with fresh (silent) state and the same attach request. */
  Owned *cloneForCopy() const override;
};

/** AttachKernel (fx/reverb.h): p.ptr = ConvUnit (kSubOwnedPayload). SetPredelay: aux = slot, a = seconds,
 *  b = when, c = 0 crossfade to the idle line (Reverb._pdTo) / 1 set both lines now (Reverb._setUnitPd on a
 *  silent unit). */

/**
 * ATTACK (D72): one cut on the reverb's return, a 12 dB/octave Butterworth section per channel (-3 dB at `hz`). Off (hz
 * at its row's end: 20 Hz low cut, 20 kHz high cut) it does not touch the samples. Turning it on or off crosses over
 * linearly in 30 ms at the cut itself (never by way of the row's end); between two cuts the Hz glides in octaves (tau
 * 40 ms), coefficients once per quantum. The param holds the Hz asked for and is set, not ramped.
 */
class ReturnCut {
 public:
  static constexpr double kXfade = 0.03, kGlideTau = 0.04;
  ReturnCut(wa::BiquadType type, double off) : type_(type), off_(off), hz_(off, 1.0f, 96000.0f) {}
  /** Control side, before the unit is attached: start at `hz`, already on or off. */
  void init(double hz);
  wa::Param &hz() { return hz_; }
  double mix() const { return mix_; }
  void process(float *const ch[2], std::int64_t frame0, double sampleRate);

 private:
  bool on(double hz) const { return type_ == wa::BiquadType::Highpass ? hz > off_ * 1.005 : hz < off_ * 0.995; }

  wa::BiquadType type_;
  double off_;
  wa::Param hz_;
  wa::Biquad f_[2];
  double mix_ = 0;         // 0 = bypassed .. 1 = filtered
  double at_ = 0;          // the Hz the filters are at (0 = fresh filters)
  double setSr_ = 0;
};

class ReverbUnit final : public Unit {
 public:
  ReverbUnit(double sampleRate, double returnGain);
  ~ReverbUnit() override;

  void process(const RenderContext &ctx, UnitIO &io) override;
  void apply(const Command &c) override;
  wa::Param *param(std::uint32_t index) override;
  void setSampleRate(double sr) override;
  std::uint32_t liveVoices() const override;

  /** ATTACK (D72): control side, before the unit is attached: the return's cuts (Hz; 20 / 20000 = off). */
  void initCuts(double lowCut, double highCut);
  /** SHIMMER (D77): control side, before the unit is attached. */
  void initShimmer(double amount, double fifth);
  /** The loop's gain for an amount 0..1. */
  static double shimmerGain(double amount);
  /** Control side, before the unit is attached: the first unit, active at once (Reverb.init). */
  void installInitial(ConvUnit *u);
  /** INTERFACE-CHANGE(out-skeptic F1): control side, before the unit is attached: a unit parked in its render slot
   *  (disconnected, silent), as the primary's idle slots are, so a later Reactivate of that slot finds its space. */
  void installIdle(ConvUnit *u);
  /** Test/bench introspection. */
  const ConvUnit *slotUnit(unsigned s) const { return slots_[s].unit; }
  unsigned activeSlot() const { return active_; }
  bool slotRendering(unsigned s) const { return slots_[s].unit && !slots_[s].skipping; }

 private:
  struct Slot {
    ConvUnit *unit = nullptr;
    wa::Param delayTime[2]{wa::Param(0.02, 0.0f, 0.5f), wa::Param(0.02, 0.0f, 0.5f)};
    wa::Param pg[2]{wa::Param(1.0), wa::Param(0.0)};
    wa::Param out{wa::Param(0.0)};
    wa::Param in{wa::Param(1.0)};  // NEXTSONG: read only while `ringing`
    bool ringing = false, closed = false;
    double ringScale = 1;  // SNAPTIME: how far in a long crossfade had brought the room when it began to ring out
    unsigned cur = 0;  // the predelay line carrying the signal
    bool connected = false, skipping = true;
    std::int64_t disconnectFrame = -1;  // frame from which the input is cut (fading unit gone idle)
    std::size_t silentFrames = 0;
  };
  void start(unsigned s, double when, double fade, double predelay, int fadeOutSlot);
  void setUnitPd(Slot &sl, double p);
  void pdTo(Slot &sl, double p, double when);
  void giveBackLater(Owned *p);
  void shimmer(const RenderContext &ctx, const float *const wet[2]);
  void renderSlot(const RenderContext &ctx, Slot &sl, const float *const feed[2], float *const acc[2]);

  double sr_;
  wa::Biquad hpf_[2], lpf_[2];
  wa::Param ret_, wheel_{wa::Param(1.0)};
  ReturnCut lowCut_{wa::BiquadType::Highpass, 20.0}, highCut_{wa::BiquadType::Lowpass, 20000.0};  // ATTACK (D72)
  // SHIMMER (D77): the params hold what was asked for; the loop's gain and the fifth's glide to it
  Shimmer shimmer_;
  wa::Param shimmerAmount_{wa::Param(0.0, 0.0f, 1.0f)}, shimmerFifth_{wa::Param(0.0, 0.0f, 1.0f)};
  double loop_ = 0, fifth_ = 0;
  bool looping_ = false, fed_ = false;  // the shifter has history; loopBack_ holds this quantum's share
  alignas(16) float loopBack_[kQ] = {};
  Slot slots_[kReverbSlots];
  unsigned active_ = 0;
  double nextTime_ = 0;  // engine time of the next quantum to render (commands apply before it)
  alignas(16) float zeros_[kQ] = {};
  Owned *garbage_[16] = {};
  unsigned garbageN_ = 0;
};

/** The registry factory (fx/reverb.h makeReverb) builds through the engine's ReverbPool when one exists. */
Unit *makeStandaloneReverb(const UnitEnv &env, const UnitSpec &spec);

}  // namespace rig::fx
