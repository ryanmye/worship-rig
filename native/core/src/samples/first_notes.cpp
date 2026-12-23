#include "samples/first_notes.h"

#include <algorithm>
#include <bit>
#include <cstdlib>

namespace rig::samples {
namespace {

/** The layer that plays velocity `v` (the sampler's own rule: the one that holds it, else the nearest). */
std::size_t layerAt(const SamplerDef &def, int v) {
  std::size_t best = 0;
  int bd = 1 << 20;
  for (std::size_t i = 0; i < def.layers.size(); ++i) {
    const Layer &L = def.layers[i];
    if (L.samples.empty()) continue;
    const int d = v < L.lo ? L.lo - v : v > L.hi ? v - L.hi : 0;
    if (d < bd) bd = d, best = i;
  }
  return best;
}

std::size_t nearest(const Layer &L, int key) {
  std::size_t best = 0;
  for (std::size_t i = 1; i < L.samples.size(); ++i)
    if (std::abs(L.samples[i].midi - key) < std::abs(L.samples[best].midi - key)) best = i;
  return best;
}

}  // namespace

int PlayedNotes::count() const {
  return std::popcount(keys[0].load(std::memory_order_relaxed)) + std::popcount(keys[1].load(std::memory_order_relaxed));
}

std::vector<char> firstNotes(const SamplerDef &def, const PlayedNotes *played) {
  std::vector<std::size_t> at;  // flat index of each layer's first sample
  std::size_t n = 0;
  for (const Layer &L : def.layers) at.push_back(n), n += L.samples.size();
  std::vector<char> out(n, 0);
  if (!n) return out;
  const bool known = played && played->count() >= kFirstMinKeys;
  const std::size_t medium = layerAt(def, 80);
  std::vector<char> want(def.layers.size(), 0);
  want[medium] = want[layerAt(def, 45)] = 1;
  if (known) {
    const std::uint32_t loud = played->loud.load(std::memory_order_relaxed);
    for (int b = 0; b < 32; ++b)
      if (loud >> b & 1) want[layerAt(def, b * 4 + 2)] = 1;
  }
  /** Is some chosen sample of layer `l` within `reach` of `key`? */
  auto near = [&](std::size_t l, int key, int reach) {
    const Layer &L = def.layers[l];
    for (std::size_t i = 0; i < L.samples.size(); ++i)
      if (out[at[l] + i] && std::abs(L.samples[i].midi - key) <= reach) return true;
    return false;
  };
  for (std::size_t l = 0; l < def.layers.size(); ++l) {
    if (!want[l] || def.layers[l].samples.empty()) continue;
    for (int key = 0; key < 128; ++key) {
      if (known ? !played->has(key) : key < kFirstLo || key > kFirstHi) continue;
      // a sample a semitone away does for a moment; where every key has its own, that is a third of them
      if (!near(l, key, 1)) out[at[l] + nearest(def.layers[l], known ? key : std::min(key + 1, kFirstHi))] = 1;
    }
  }
  const Layer &M = def.layers[medium];
  for (int key = 21; key <= 108 && !M.samples.empty(); ++key) {
    if (near(medium, key, kFirstReach)) continue;
    std::size_t s = nearest(M, std::min(key + kFirstReach - 1, 108));
    if (std::abs(M.samples[s].midi - key) > kFirstReach) s = nearest(M, key);
    out[at[medium] + s] = 1;
  }
  return out;
}

}  // namespace rig::samples
