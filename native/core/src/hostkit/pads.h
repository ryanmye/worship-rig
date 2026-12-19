// My Pads (lane N4): a port of server.js walkPads / listPads (server.js:183-243, 860-874) for the native shell's
// window.rig.listPads. The same caps, link checks, depth limit, skip rules and order as server.js, so a 1.x pad folder
// lists the same files in the native app; the answer leaves out server.js's `url` (the core opens `<padsDir>/<path>`
// itself, drone_service.cpp attachFiles). test/unit/hostkit/pads-parity.test.mjs compares both on generated trees.
// Divergences (CONTRACT_CHANGES "N4"):
//   - no listing cache: server.js keeps the last walk while every visited folder keeps its mtime; a walk of the caps'
//     2000 files is a few ms, and the shell lists only on start, Choose and Rescan;
//   - extensions are lowercased in ASCII only (server.js: String#toLowerCase). The two differ only for a character
//     whose full lowercase is ASCII, and the one such (U+212A KELVIN SIGN -> k) is in no pad extension.
#pragma once
#include <string>
#include <vector>

namespace rig::hostkit {

// server.js:71, 96-98
inline constexpr int kPadsMaxDepth = 4;
inline constexpr std::size_t kPadsMaxFiles = 2000;
inline constexpr std::size_t kPadsMaxDirs = 5000;

/** server.js PAD_EXTS.includes(path.extname(name).toLowerCase()). */
bool isPadFile(const std::string &name);

/** await walkPads(root): the pad files' paths relative to `root` ('/'-separated), in walk order. */
std::vector<std::string> walkPads(const std::string &root);

/** server.js listPads() without `url`, as JSON: `[{"name","path"}]`, `{"error":"missing"}` (not a folder), or `[]`
 *  for an empty `root` (no folder chosen). `root` is resolved first (setPadsRoot's path.resolve). */
std::string listPadsJson(const std::string &root);

}  // namespace rig::hostkit
