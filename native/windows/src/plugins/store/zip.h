// The packages (RigPluginZip): a zip's directory is read before anything is unpacked, and what isn't plain files with plain
// names refuses all of it. Unpacked here too: only what the check listed, no larger than it said, with its checksum.
#pragma once
#include <cstdint>
#include <string>
#include <vector>

#include "disk.h"
#include "files.h"

namespace rigplug::zip {

struct Limits {
  std::size_t files = files::kMaxFiles;
  std::int64_t bytes = sounds::kPackageMax, file = sounds::kFileMax;
};
struct Item {
  std::string name;
  std::uint32_t crc = 0, packed = 0, size = 0, at = 0;
  int method = 0;
};
/** The regular files it holds, by name, or why it can't be a package. */
Result<std::vector<Item>> scan(const std::filesystem::path &zip, const Limits &l = {});
/** Into `to` (made here). "" = done, else why not. */
std::string unpack(const std::filesystem::path &zip, const std::vector<Item> &items, const std::filesystem::path &to);

}  // namespace rigplug::zip
