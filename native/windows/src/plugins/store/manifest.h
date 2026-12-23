// manifest.json, checked (RigPluginManifest.swift: the same rules, limits and words; the vectors in
// native/apple/tests/plugins/manifest-vectors.json run over both).
#pragma once
#include <cstdint>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <vector>

#include "../base/json.h"
#include "result.h"

namespace rigplug {

/** The plugin API this Rig speaks: this major, every minor up to its own. */
inline constexpr int kApiMajor = 1, kApiMinor = 7;

namespace actions {
/** What `permissions.actions` may name (remote-ops.js, test/unit/plugins/actions-mirror.test.mjs). */
const std::set<std::string, std::less<>> &grantable();
/** The slow ones, with a bucket of their own. */
const std::set<std::string, std::less<>> &heavy();
/** "" when it may be granted, else why not. */
std::string refusal(std::string_view name);
}  // namespace actions

struct WindowSpec {  // sizes already within 320x240 .. 1600x1200
  std::string entry, title;
  double width = 0, height = 0, minWidth = 0, minHeight = 0;
};

struct SoundSpec {
  std::string id, file, label;
  bool loop = false;
  double gain = 1;
  std::string credit;
};

/** `soundPack`: the plugin's own sampled sounds for My Samples. */
struct PackSpec {
  std::string name, version;
  std::string files;  // the digest of its files
  int64_t bytes = 0;  // in all
  std::vector<std::string> earlier;
  std::string url, sha256;  // empty: only from the folder beside the plugin's own
  int64_t size = 0;
  bool downloads() const { return !url.empty(); }
  bool operator==(const PackSpec &) const = default;
};

struct Manifest {
  enum class Kind { importer, integration, content };

  std::string api;
  int minor = 0;
  std::string id, name, version, author, description;
  Kind kind = Kind::integration;
  std::string minRig, entry, license;  // entry: empty for content
  J permissions;
  std::vector<std::string> actions;
  bool notify = false;
  J settings;  // an array of fields
  int settingsVersion = 1;
  std::optional<std::string> panelTitle;
  std::optional<WindowSpec> window;
  std::vector<SoundSpec> sounds;
  std::optional<PackSpec> pack;
  bool reserved = false;  // com.ryanmye.*
  J raw;

  static constexpr size_t kMaxBytes = 64 << 10, kMaxBytes16 = 192 << 10;
  static constexpr double kMaxQuotaGB = 60;

  /** An error's message begins with "<field>: ". */
  static Result<Manifest> parse(std::string_view bytes, const std::string &rigVersion);
};

/** The field the last refusal on this thread was about. */
const std::string &refusedField();

const char *kindName(Manifest::Kind k);
bool validId(std::string_view s);
bool validRelativePath(std::string_view s);
bool isHex64(std::string_view s);
bool validSemver(std::string_view s);
/** X.Y.Z, no more. */
bool validRigVersion(std::string_view s);
/** -1, 0, 1 by semver's precedence; nullopt when either isn't one. */
std::optional<int> compareVersions(std::string_view a, std::string_view b);
std::string lower(std::string_view ascii);
std::vector<std::string> split(std::string_view s, char at);

namespace sounds {  // RigPluginSoundPolicy's limits of a package
inline constexpr int64_t kFileMax = 64 << 20, kPackageMax = 256 << 20;
bool validId(std::string_view s);
bool validFile(std::string_view rel);
}  // namespace sounds

/** The manifest's `soundPack`, or why it isn't one. */
Result<PackSpec> parsePack(const J &x);
bool validPackName(std::string_view s);

}  // namespace rigplug
