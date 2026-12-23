// AUHOST (D90): "inst.au", an instrument the shell renders (rig_ext.h). Audio thread: turns the Model's notes, pedal,
// bend and wheels into MIDI, asks for frames, and plays what came back `latency` frames later. Never waits.
#pragma once
#include <cstdint>

#include "inst/ext_source.h"
#include "inst/instrument.h"

namespace rig::ext {

inline constexpr const char *kKindAu = "inst.au";
inline constexpr const char *kTypeAu = "au";

/** Op::InstParam indices of this instrument (perform.cpp sends them). */
enum ExtParam : std::uint32_t { kExtMod = 0, kExtExpression = 1 };

class ExtInstrument final : public Instrument {
 public:
  static constexpr unsigned kMaxExtra = 512;       // most frames added to the latency after late blocks
  static constexpr double kRestAfter = 5;          // s of silence with no key held: ask for nothing
  static constexpr double kRetiredTail = 8;        // s a retired one may sound on with no key held
  static constexpr float kSilence = 1e-4f;         // -80 dBFS
  static constexpr int kDeclick = 64;

  /** Owns one reference of `s` (null: silent for good), opened at rate `sr`. */
  ExtInstrument(rig_ext_source *s, double sr) : s_(s), sr_(sr) {}
  ~ExtInstrument() override;

  void process(const RenderContext &ctx, UnitIO &io) override;
  void noteOn(int note, int vel, float velGain, std::int64_t frame) override;
  void noteOff(int note, std::int64_t frame, bool forced) override;
  void fadeNote(int note, std::int64_t frame, double seconds) override;
  void nextNoteGain(float gain) override { noteGain_ = gain; }
  void allNotesOff(std::int64_t frame) override;
  void kill() override;
  void sustain(bool down, std::int64_t frame) override;
  void setBend(double semis, std::int64_t frame) override { setBendRange(semis, 0, frame); }
  void setBendRange(double semis, double range, std::int64_t frame) override;
  void setParam(std::uint32_t index, double value, double time, double glide) override;
  void setSampleRate(double sr) override;
  bool holdsVoice(int) const override { return false; }
  unsigned outputChannels() const override { return 2; }
  std::uint32_t liveVoices() const override { return live_; }

  const rig_ext_source *source() const { return s_; }

 private:
  /** The source's state now: true while it plays (and begins, the first time or again after a crash or rate change). */
  bool ready();
  std::int64_t localOf(std::int64_t frame) const;
  void push(Event::Kind kind, std::int64_t at, std::uint8_t a = 0, std::uint8_t b = 0, std::uint8_t c = 0);
  void midi(std::int64_t frame, std::uint8_t a, std::uint8_t b, std::uint8_t c = 0);
  void rouse();
  void controllers(std::int64_t at);
  void bendOut(std::int64_t at);
  void quieten(double seconds);
  void cutOff(std::int64_t at);

  rig_ext_source *s_;
  double sr_;
  std::uint32_t epoch_ = 0;     // the source's epoch this unit plays; 0 = not ready
  std::uint32_t over_ = 0;      // the epoch a rate change ended
  std::int64_t local_ = 0;      // the source frame the next quantum begins at
  std::int64_t engineNext_ = kFrameNow;  // the engine frame of the same instant
  std::int64_t start_ = 0, lastAt_ = 0;
  bool resting_ = false, startOwed_ = false, offOwed_ = false, resetOwed_ = false;
  // what the plugin should hold: sent again after a reset or a new start
  std::uint8_t held_[128] = {};
  unsigned heldCount_ = 0;
  bool pedal_ = false;
  double bend_ = 0, range_ = 0, rangeSent_ = -1;
  int cc_[2] = {-1, -1};
  float noteGain_ = 1;
  // output
  unsigned latency_ = 0, extra_ = 0;
  std::int64_t lateAt_ = INT64_MIN;
  bool gap_ = false;
  float last_[2] = {0, 0};
  bool sounding_ = false;       // the last quantum had audio (declick on both edges)
  double gate_ = 1, gateStep_ = 0;
  std::int64_t openAt_ = INT64_MIN;  // after PANIC: output opens at this source frame
  bool shut_ = false;
  std::uint32_t quiet_ = 0, alone_ = 0;  // quanta below kSilence / retired with no key held
  std::uint32_t live_ = 0;
};

}  // namespace rig::ext
