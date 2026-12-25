// Sample manifests (M10): port of `normalizeManifest` (app/js/engine/sampler.js) and of the registry's manifest and
// gain-trims loading (app/js/engine/instruments.js). Sample "urls" are file paths here: the cache key is the path of
// the file (`<path>` for the legacy decode cap, `<path>#max=<s>` for a long variant).
#pragma once
#include <functional>
#include <map>
#include <string>
#include <string_view>
#include <vector>

#include "samples/process_sample.h"

struct yyjson_val;

namespace rig::samples {

inline constexpr double kReleaseMin = 0.02, kReleaseMax = 1.5;
inline constexpr double kGainTrimMaxDb = 30;
inline constexpr double kUserReleaseDefault = 0.15;
inline constexpr int kPianoUndampedFrom = 90;
inline constexpr int kTakesMax = 6;       // `takes` of an instrument
inline constexpr double kLoopMin = 0.05;  // LOOPS (D104): a shorter loop is a tone of its own, not a held note

/** LEAN (D94): a sample url with this at its end is the same file, kept at 16 bits whatever the cache's storage. */
inline constexpr const char *kHalfSep = "#i16";
/** The file of a sample url. */
std::string fileOf(const std::string &url);

struct SampleRef {
  int midi = 0;
  std::string url;  // file path (cache key base)
  // LOOPS (D104): seconds in the file between which a held note goes round (`loops` of its layer); 0, 0 = it plays out
  double loopFrom = 0, loopTo = 0;
};
struct Layer {
  int lo = 0, hi = 127;
  // ALIVE (D99): how loud the layer is at the middle of its velocities (dB, 0 = the loudest there is), and what its files
  // need to be that loud; release = key-up sounds, never chosen by velocity
  double level = 0, gain = 0;
  bool release = false;
  std::vector<SampleRef> samples;  // sorted by midi
};
/** Velocity no note has: where the key-up sounds' layer sits, so that no velocity picks it. */
inline constexpr int kReleaseVel = 999;

/** ALIVE (D99): what an instrument's manifest asks of the sampler beyond playing the nearest recording. All off. */
struct Alive {
  bool smooth = false;     // every layer has a `level`: loudness follows velocity without steps
  int takes = 1;           // recordings a repeated note may choose from (1 = always the same)
  bool pedal = false;      // the pedal catches what still rings, and half way it damps by halves
  double fall = 0;         // key-up sounds: dB a second quieter, the longer the note was held
};

struct SamplerDef {
  std::string id, name, group;
  std::vector<Layer> layers;  // sorted by lo
  double release = 0.12, gainTrimDb = 0;
  int undampedFrom = -1;  // -1 = off
  double widthDefault = 1;
  std::string category;  // USERKIND: of an entry that names no `group` of its own, else empty
  double maxSec = 0;  // 0 = the legacy 10 s / 16 s rule
  bool hasDecodeOpts = false;
  DecodeOpts decodeOpts;
  Alive alive;
  std::string license, attribution;
};

/** The sample of a layer that plays `key`: the nearest, of two the lower (the sampler's own rule). -1: it has none. */
int nearestSample(const Layer &L, int key);

/** The layer that plays velocity `v`: the one that holds it, else the nearest. -1: no layer has samples. */
int layerFor(const std::vector<Layer> &layers, int v);

struct NormalizeOptions {
  std::string idPrefix;  // 'user:' for My Samples
  std::string group;     // default group of entries without their own
  double defaultRelease = 0.12;
  bool secondary = false;  // a user manifest (no piano / keys defaults)
  std::function<void(const std::string &)> warn;
};

/** `json` = the parsed manifest (array, {instruments:[...]} or {instruments:{id:{...}}}); relative sample paths
 *  resolve against the directory of `manifestPath`, absolute ones are used as they are. */
std::vector<SamplerDef> normalizeManifest(const yyjson_val *json, const std::string &manifestPath,
                                          const NormalizeOptions &opts);

/** parseNoteName ("C#4", "Db3", "A0"); false outside 0..127 or unparseable. */
bool parseNoteName(std::string_view name, int &midi);

struct GainTrims {
  std::map<std::string, double> synth, organ;
  double droneTrim = 0;
};
/** gain-trims.json; false (and `trims` reset) when unreadable, with `err` set. */
bool loadGainTrims(const std::string &path, GainTrims &trims, std::string *err);

/** Samplers by id: the factory manifest first, user entries (`user:<id>`) from the merged My Samples manifest. */
class SampleRegistry {
 public:
  using Warn = std::function<void(const std::string &)>;
  /** Factory manifest `<appDir>/samples/manifest.json` + gain trims `<appDir>/js/engine/gain-trims.json`. */
  void loadFactory(const std::string &appDir, const Warn &warn);
  enum class UserResult { Loaded, NotServed, Failed };
  /** Replace the `user:` entries by the manifest at `path` ("" / missing file = not served: user entries go; an
   *  unreadable or malformed file keeps the previous entries: round2-engine m1). `dropped` gets every sample path of
   *  the old and new user entries (for BufferCache::invalidate). */
  UserResult reloadUser(const std::string &path, const Warn &warn, std::vector<std::string> &dropped);
  const SamplerDef *find(std::string_view id) const;
  /** LEAN (D94): the instrument as a song that asks for less memory has it: with `half` its samples are the 16-bit
   *  ones (urls of their own, kHalfSep), and only the samples that the keys lo..hi use are in it (lo > hi: all). Its
   *  layers keep their places. Control thread; valid until the next reload. */
  const SamplerDef *light(const SamplerDef &def, bool half, int lo, int hi) const;
  const std::map<std::string, SamplerDef, std::less<>> &all() const { return defs_; }
  /** The `user:` ids in the order the merged manifest lists them (the web registry's Map order; lane N2). */
  const std::vector<std::string> &userOrder() const { return userOrder_; }
  const GainTrims &gainTrims() const { return trims_; }
  std::size_t userCount() const;
  /** Number of sampler defs (the `instruments {count}` figure is the catalogue's; this is the sampler share). */
  std::size_t size() const { return defs_.size(); }

 private:
  std::map<std::string, SamplerDef, std::less<>> defs_;
  std::vector<std::string> userOrder_;
  mutable std::map<std::string, SamplerDef> light_;
  GainTrims trims_;
};

}  // namespace rig::samples
