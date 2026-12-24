// SOUNDFX (D105): up to two effects in a row on one sound, first thing in its strip (mix/slot_channel.h). Off = the strip
// has no SoundFx at all. Built on the control thread (nothing is allocated afterwards), run by the strip.
//
// Where: before the fader, the EQ and the sends. The drive then meets the sound at one level whatever the fader does (a
// fade doesn't clean it up), the EQ shapes what the effects made, and the Room hears a rotary turning in it.
//
// Every effect is this repository's own code after published designs, cited beside it in sound_fx.cpp. An effect that comes
// or goes fades against the untouched sound in 30 ms; knobs glide. Levels are matched: with an effect on, a sound is about
// as loud as without it.
#pragma once
#include <cstddef>
#include <cstdint>
#include <memory>

#include "fx/sound_fx_spec.h"

namespace rig::fx {

class SoundFx {
 public:
  static constexpr std::size_t kQuantum = 128;
  /** `bpm` 0 = the song has no tempo (a tremolo in time then plays at 90). */
  SoundFx(const SoundFxSpec &spec, double bpm, double sampleRate);
  ~SoundFx();
  SoundFx(const SoundFx &) = delete;
  SoundFx &operator=(const SoundFx &) = delete;

  // audio thread
  void set(const SoundFxSpec &spec);
  void setTempo(double bpm);
  void setSampleRate(double sampleRate);
  /** One quantum in place. */
  void process(float *left, float *right);
  /** A quantum in which the strip sleeps: rotors keep turning, a change of effect is made at once. */
  void idle();
  /** Something plays, fades or is about to. */
  bool on() const;

 private:
  struct Impl;
  std::unique_ptr<Impl> p_;
};

}  // namespace rig::fx
