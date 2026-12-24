// To the Recycle Bin, or not at all.
#pragma once
#include <filesystem>
#include <string>

namespace rigwin {

/** The whole file or folder; "" = it is in the Recycle Bin, else why it stayed, in words. Windows deletes for good what the
 *  Bin has no room for or a disk without one holds: that is refused here. Any thread, with or without COM. */
std::string recycle(const std::filesystem::path &p);

}  // namespace rigwin
