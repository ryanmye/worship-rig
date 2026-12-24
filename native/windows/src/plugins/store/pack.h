// A plugin's own sampled sounds as a folder in My Samples (RigPluginPack.swift): what is there now, a download or a folder
// made ready in a hidden work folder beside its place, and the change of places.
#pragma once
#include <map>
#include <optional>
#include <string>

#include "disk.h"
#include "manifest.h"

namespace rigplug::pack {

namespace fs = std::filesystem;
inline constexpr std::size_t kFilesMax = 4000;
inline constexpr std::int64_t kBytesMax = 640ll << 20, kFileMax = 64ll << 20;
/** What must stay free on the disk after it. */
inline std::int64_t floor = 1ll << 30;

struct File {
  std::int64_t size = 0, mtime = 0;
  std::string sha;
  bool operator==(const File &) const = default;
};
using Files = std::map<std::string, File>;

/** What Rig put in My Samples for a plugin (<plugins>/<id>/.pack.json). */
struct Record {
  std::string name, version, digest;
  fs::path dir;
  Files files;
  bool operator==(const Record &) const = default;
  std::string json() const;
  static std::optional<Record> parse(std::string_view s);
};

/** The digest `soundPack.files` names: SHA-256 of the canonical JSON {path: SHA-256}. */
std::string digest(const Files &f);
/** Audio and plain text only, and nothing that would make it a pack of songs. */
bool allowed(const std::string &rel);
/** Every file of `dir`; one that `known` has at the same size and time isn't read again. nullopt: no such folder, or not
 *  all of it is on this PC. Reads every file: never on the UI thread. */
std::optional<Files> contents(const fs::path &dir, const Files &known = {});

/** older: as it was published once, or as Rig put it there. changed: the user's own: never written over. */
enum class Found { none, current, older, changed };
struct Look {
  Found found = Found::none;
  std::optional<Record> record;
};
Look look(const fs::path &dir, const PackSpec &spec, const std::optional<Record> &record);
/** By names, sizes and times alone: nothing moved since. */
bool untouched(const Record &r);

/** "" = room for `need` and what must stay free. `freeNow` < 0: unknown. */
std::string room(std::int64_t need, std::int64_t freeNow);

struct Ready {
  fs::path dir;
  Files files;
};
Result<Ready> unpack(const fs::path &zip, const PackSpec &spec, const fs::path &work);
/** The folder beside a plugin's own; nullopt: it isn't what the plugin names. */
std::optional<Result<Ready>> copy(const fs::path &from, const PackSpec &spec, const fs::path &work);

std::optional<fs::path> makeWork(const fs::path &samples);
/** `from` becomes `to`; what was there goes into `work`. "" = done; else the old one is back. */
std::string place(const fs::path &from, const fs::path &to, const fs::path &work);
void leftovers(const fs::path &samples);

/** The plugin in a folder the user chose: that one, or the one plugin's folder in it. */
Result<fs::path> pluginFolder(const fs::path &picked);

}  // namespace rigplug::pack
