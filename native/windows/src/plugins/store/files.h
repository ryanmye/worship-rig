// A plugin's files (RigPluginFiles.swift, RigPluginFolderLook): what may be installed from a folder, the copy with its
// hashes, and what is in a folder now by names, sizes and times alone.
#pragma once
#include <map>
#include <optional>
#include <set>
#include <string>
#include <utility>
#include <vector>

#include "disk.h"
#include "manifest.h"
#include "result.h"

namespace rigplug::files {

namespace fs = std::filesystem;
inline constexpr std::size_t kMaxFiles = 2000;
inline constexpr std::int64_t kMaxBytes = 64ll << 20, kMaxFileBytes = 32ll << 20;

/** Two paths that differ only in case: Windows would make them one. */
std::optional<std::pair<std::string, std::string>> caseClash(const std::vector<std::string> &paths);
/** The most bytes of a file, or of all: recordings the manifest declares may be larger. */
std::int64_t limit(const std::string &rel, const std::set<std::string> &sounds);
std::int64_t total(const std::set<std::string> &sounds);

struct Listing {
  std::vector<std::string> files;    // sorted
  std::vector<std::string> skipped;  // dot files: never copied
};
/** Every regular file under `root`, or why the folder can't be a plugin. */
Result<Listing> list(const fs::path &root, const std::set<std::string> &sounds = {});
/** Copies `files` from `src` into the new folder `dst`: path -> SHA-256 of the bytes written. */
Result<std::map<std::string, std::string>> copy(const fs::path &src, const std::vector<std::string> &files,
                                                const fs::path &dst, const std::set<std::string> &sounds = {});

/** The files of a folder now, dot files left out. Nothing is opened. */
struct Look {
  std::map<std::string, disk::Entry> files;
  std::string waiting;  // why it isn't all here yet
  bool operator==(const Look &) const = default;
};
std::optional<Look> lookAt(const fs::path &dir, std::size_t max = kMaxFiles);
/** manifest.json's own stamp: the cheap look now and then. "" = gone. */
std::string manifestStamp(const fs::path &dir);
struct Names {
  std::string id, version;
};
/** What its manifest.json says it is, not checked further. */
std::optional<Names> namesIn(const fs::path &dir);

}  // namespace rigplug::files
