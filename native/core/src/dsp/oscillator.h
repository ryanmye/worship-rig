// Oscillator: OscillatorNode semantics over a PeriodicWave (Chromium oscillator_node.cc port, Q11/Q12).
// Interface FROZEN by T00b; T11a implements (dsp/oscillator.cpp). Used by voices (T11/T15), the chorus and lofi LFOs
// (T05), the drone (T16). RT: no allocation after construction.
#pragma once
#include <cstddef>
#include <cstdint>

#include "dsp/periodic_wave.h"
#include "time/param.h"

namespace rig::wa {

class Oscillator {
 public:
  /** `wave` is borrowed (owner keeps it alive past the oscillator's detach epoch). */
  Oscillator(const PeriodicWave *wave, double frequency = 440.0, double detuneCents = 0.0);

  Param &frequency() { return freq_; }  // a-rate
  Param &detune() { return detune_; }   // a-rate (cents)
  /** 2.10: `phase_` counts table samples, and a table at 96 kHz has four times as many as one at 48: the place in the
   *  cycle is kept, or the oscillators of a held note would each jump to another one. */
  void setWave(const PeriodicWave *w) {
    if (w && wave_ && w->tableSize() != wave_->tableSize())
      phase_ *= static_cast<double>(w->tableSize()) / static_cast<double>(wave_->tableSize());
    wave_ = w;
  }

  /** start(t)/stop(t) at engine seconds (sub-sample accurate like Chromium: start frame = ceil(t*sr)). */
  void start(double t);
  void stop(double t);
  bool finished() const { return finished_; }

  /** Writes n frames for time-grid frames [frame0, frame0+n) (zeros before start / after stop). */
  void process(std::int64_t frame0, double sampleRate, float *out, std::size_t n);
  // INTERFACE-CHANGE(T11a): additive overload for FM. `freqMod` / `detuneMod` (null = none) are the audio-rate sums
  // of whatever is connected to the frequency / detune AudioParams (Chromium adds them to the param timeline per
  // sample and then treats the param as sample accurate), n floats each, aligned to the quantum start.
  void process(std::int64_t frame0, double sampleRate, float *out, std::size_t n, const float *freqMod,
               const float *detuneMod);
  // INTERFACE-CHANGE(T11a review): AudioParam.automationRate of frequency / detune (default a-rate). voice.js sets
  // `detune.automationRate = 'k-rate'` and connects bend / vibrato / drift into it (contract Q6): a k-rate param takes
  // its timeline value at the quantum start plus the FIRST frame of the connected-input sum, once per quantum.
  void setFrequencyRate(Param::Rate r) { freqRate_ = r; }
  void setDetuneRate(Param::Rate r) { detuneRate_ = r; }

 private:
  const PeriodicWave *wave_;
  Param freq_, detune_;
  double phase_ = 0.0;  // in table samples (Chromium virtual read index)
  double start_ = -1.0, stop_ = -1.0;
  bool finished_ = false;
  bool playing_ = false;  // INTERFACE-CHANGE(T11a): SCHEDULED -> PLAYING happened (start-phase offset applies once)
  Param::Rate freqRate_ = Param::Rate::ARate, detuneRate_ = Param::Rate::ARate;  // INTERFACE-CHANGE(T11a review)
};

}  // namespace rig::wa
