// NEXTSONG (D91): the part of a sampler that must be decoded before its song can play: what the player used on it the last
// time (else the middle of the keyboard) in the soft and medium layers, and enough of the medium layer that every key has
// a sample near it. The rest follows while the song plays.
#pragma once
#include <atomic>
#include <cstdint>
#include <vector>

#include "samples/manifest.h"

namespace rig::samples {

/** Keys and loudness played on one sampler unit. The audio thread adds, the control thread reads. */
struct PlayedNotes {
  std::atomic<std::uint64_t> keys[2] = {0, 0};
  std::atomic<std::uint32_t> loud{0};  // bit = velocity / 4
  void add(int note, int vel) {
    keys[note >> 6 & 1].fetch_or(1ull << (note & 63), std::memory_order_relaxed);
    loud.fetch_or(1u << (vel >> 2 & 31), std::memory_order_relaxed);
  }
  bool has(int note) const { return keys[note >> 6 & 1].load(std::memory_order_relaxed) >> (note & 63) & 1; }
  int count() const;
};

inline constexpr int kFirstLo = 48, kFirstHi = 79;  // C3 to G5: what is played before anything is known
inline constexpr int kFirstMinKeys = 4;              // fewer keys than this say nothing about the song
inline constexpr int kFirstReach = 6;                // semitones from any piano key to its nearest first sample

/** One flag per sample, in the def's order (layers, then samples): true = part of the first notes. */
std::vector<char> firstNotes(const SamplerDef &def, const PlayedNotes *played);

}  // namespace rig::samples
