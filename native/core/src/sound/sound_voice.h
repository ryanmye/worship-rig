// SOUNDS (2.3, DECISIONS D71): one playing recording of a plugin, shared by three threads.
//   worker   decodes, loops and resamples the file into `ring` (sound_stream.h, sound_service.cpp)
//   audio    plays the ring with its gain ramps (sound_unit.cpp); never allocates, locks or touches the file
//   control  starts, changes and stops it, and frees it once `done`
#pragma once
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <memory>

#include "graph/unit.h"
#include "surround/placer.h"

namespace rig::sound {

inline constexpr std::size_t kRingFrames = std::size_t{1} << 17;  // 2.7 s at 48 kHz, 1 MiB
inline constexpr unsigned kPerOwner = 6;     // playing at once per plugin
inline constexpr unsigned kPlayingMax = 12;  // over all plugins
inline constexpr unsigned kVoicesMax = 24;   // the unit's slots: playing plus fading out
inline constexpr double kTrim = 0.5;         // gain 1 plays the file 6 dB down
inline constexpr float kCeiling = 0.5f;      // -6 dBFS: the peak of every sound together, before the master chain
inline constexpr double kMinRampSec = 0.01;  // the shortest start, gain change or stop
inline constexpr double kPanicSec = 0.03;    // as PANIC fades the instruments' voices
inline constexpr std::uint64_t kNoEnd = UINT64_MAX;

struct Voice {
  Voice() : ring(new float[kRingFrames * 2]()) {}
  std::unique_ptr<float[]> ring;       // interleaved L R
  std::atomic<std::uint64_t> head{0};  // frames written (worker)
  std::atomic<std::uint64_t> tail{0};  // frames played (audio)
  /** A one-shot's length in ring frames once the worker has written all of it. */
  std::atomic<std::uint64_t> end{kNoEnd};
  std::atomic<std::uint32_t> underruns{0};
  std::atomic<bool> done{false};     // audio: it will not read the ring again
  std::atomic<bool> natural{false};  // set before `done`: a one-shot played to its end
};

/** SoundOp::Start's payload: the audio side's reference, freed on the control thread. */
struct VoiceRef final : Owned {
  std::shared_ptr<Voice> v;
};

enum class SoundOp : std::uint16_t {
  Start = 0x2200,  // Owned payload VoiceRef, aux = voice id; silent until its Set
  Set,             // aux = voice id, a = gain, b = room, c = seconds; NaN gain / room = unchanged
  Stop,            // aux = voice id (0 = every voice), c = seconds
  // SURROUND (D75)
  Place,           // Owned payload PlaceRef, aux = voice id: the voice has a position from here on
  Move,            // aux = voice id, a = az, b = el, c = dist, d = width, e = seconds (a silent one jumps)
};

/** SoundOp::Place's payload: what a sound with a position needs on the audio side. */
struct PlaceRef final : Owned {
  surround::Glide where;
  surround::Placer placer;
  std::uint32_t table = 0;
  float share = 0;  // 1 = placed; a sound that already plays unplaced crosses over
};

inline constexpr const char *kKindSound = "sound";

/** The bed unit (UnitSlot::Bed): out = every voice, limited to kCeiling; sends[reverb] += the voices' room share. */
class SoundUnit final : public Unit {
 public:
  explicit SoundUnit(double sr);
  ~SoundUnit() override;
  void process(const RenderContext &ctx, UnitIO &io) override;
  void apply(const Command &c) override;
  void setSampleRate(double sr) override;
  std::uint32_t liveVoices() const override;

 private:
  struct Ramp {
    float value = 0, target = 0, step = 0;
    std::uint32_t left = 0;
    void to(float t, std::uint32_t frames);
    float next() {
      if (left) value = --left ? value + step : target;
      return value;
    }
  };
  struct Slot {
    VoiceRef *ref = nullptr;
    std::uint32_t id = 0;
    bool started = false, stopping = false;
    Ramp gain, room, starve;
    PlaceRef *place = nullptr;  // SURROUND (D75)
    double fade = 0;  // the first Set's fade counts from the first frame heard, not from the call
  };
  void start(const Command &c);
  void finish(const RenderContext &ctx, Slot &s, bool natural);
  bool play(const RenderContext &ctx, Slot &s);
  /** One quantum of a placed voice: its n ring frames, in place, before its gain (SURROUND, D75). */
  void place(const RenderContext &ctx, Slot &s, float (&x)[2][kQ]);
  void limit(float *const *x);
  std::uint32_t frames(double sec) const;

  double sr_, now_ = 0;
  Slot slots_[kVoicesMax];
  Owned *refused_[8] = {};  // no slot free: given back at the next quantum
  void refuse(Owned *o);
  // limiter: kLook frames of look-ahead (delay line), window minimum, release, then a box average of kLook, so the
  // gain has reached the needed value when the peak comes out of the delay
  static constexpr unsigned kLook = 64;
  static constexpr unsigned kBuses = 4;  // out L R, room L R
  float mix_[kBuses][kQ];
  float delay_[kBuses][kLook] = {};
  float need_[kLook], env_[kLook];
  double envSum_ = kLook;
  float envNow_ = 1, release_ = 0;
  unsigned pos_ = 0;
  unsigned quiet_ = 1u << 20;  // frames since something played (the delay line is empty after kLook)
};

}  // namespace rig::sound
