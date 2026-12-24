// The store's file calls. On Windows every path has "\\?\" (no 260 characters, no surprises in a name) and nothing here
// goes through a link: an entry is what lstat says it is, and a file is opened only when it really lies where its path says.
#pragma once
#include <cstdint>
#include <filesystem>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "result.h"

namespace rigplug::disk {

namespace fs = std::filesystem;

fs::path path(std::string_view utf8);
std::string utf8(const fs::path &p);  // without "\\?\"
/** For calls on it here (absolute, with "\\?\" on Windows). */
fs::path deep(const fs::path &p);
/** For everybody else: the same without it. */
fs::path plain(const fs::path &p);
/** `rel` ('/' between its parts) under `dir`. */
fs::path join(const fs::path &dir, std::string_view rel);

struct Entry {
  bool there = false, dir = false, file = false, link = false;
  bool away = false;  // only in the cloud: opening it would fetch it
  std::int64_t size = 0;
  std::int64_t mtime = 0;  // nanoseconds, or Windows' 100 ns: only ever compared
  std::uint64_t ino = 0;
  bool operator==(const Entry &) const = default;
};
Entry look(const fs::path &p);

/** The names in `dir`, sorted; nullopt when it can't be read. */
std::optional<std::vector<std::string>> names(const fs::path &dir);

/** The regular file `rel` under `dir`, at most `max` bytes, through no link; never fetched from the cloud. */
std::optional<std::string> read(const fs::path &dir, std::string_view rel, std::int64_t max);
/** Its SHA-256 the same way, without keeping the bytes. */
std::optional<std::string> hash(const fs::path &dir, std::string_view rel, std::int64_t max);

/** A new file (its folder is made); "" = written, else why not. */
std::string writeNew(const fs::path &p, std::string_view bytes);
/** Through a temporary file and a rename: the old file or the new one, never a half. */
std::string writeOver(const fs::path &p, std::string_view bytes);
/** "" = moved. Never over something that is there. A virus scanner or an indexer may hold it for a moment. */
std::string move(const fs::path &from, const fs::path &to);
void remove(const fs::path &p);  // a file or a whole folder, links themselves and not what they point at
/** Bytes free on the disk of `dir`; -1: unknown. */
std::int64_t freeBytes(const fs::path &dir);
std::string unique();  // for names of temporary things

}  // namespace rigplug::disk
