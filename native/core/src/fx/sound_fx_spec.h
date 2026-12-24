// SOUNDFX (D105): the effects of one sound as the song keeps them (slots.<i>.fx1, fx2 and slots.<i>.fx<Effect><Knob>).
// Values are the PARAMS table's; enums are member indices.
#pragma once

namespace rig::fx {

/** The members of slots.<i>.fx1 / fx2, in PARAMS order. */
enum class SoundFxKind : int { Off = 0, Rotary, Drive, Tremolo, Phaser, Ensemble, Compress, Count };
inline constexpr int kSoundFxPlaces = 2;

struct SoundFxSpec {
  int kind[kSoundFxPlaces] = {0, 0};
  double rotarySpeed = 0, rotaryStrength = 0.6;                      // 0 slow .. 1 fast; how much of the turning is heard
  double driveAmount = 0.35, driveTone = 0.5, driveCabinet = 1;      // warm .. rough; dark .. bright; 0 / 1
  double tremRate = 4.5, tremSync = 0, tremDepth = 0.5, tremPan = 1; // Hz; off|1/2|1/4|1/8|1/8t|1/16; 1 = side to side
  double phaserRate = 0.35, phaserDepth = 0.6, phaserColor = 0.3;
  double ensembleAmount = 0.5, ensembleRate = 0.5;
  double compAmount = 0.5, compFeel = 0;                             // quick|gentle

  bool operator==(const SoundFxSpec &) const = default;
  /** The effect of place `k`: the second place never repeats the first. */
  SoundFxKind at(int k) const {
    const int v = kind[k];
    if (v <= 0 || v >= static_cast<int>(SoundFxKind::Count) || (k > 0 && v == kind[0])) return SoundFxKind::Off;
    return static_cast<SoundFxKind>(v);
  }
  bool any() const { return at(0) != SoundFxKind::Off || at(1) != SoundFxKind::Off; }
};

}  // namespace rig::fx
