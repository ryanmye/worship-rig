// node:fs and node:path as the server.js scanners use them (POSIX; macOS, iPadOS, Linux), shared by the patch-pack
// scanner (patches.cpp, lane N1) and the My Samples scanner (samples.cpp, lane N2). Every error text is Node's
// (`ENOENT: no such file or directory, realpath '<path>'`: libuv's uv_strerror table), so the scanners' messages
// match server.js byte for byte.
#pragma once
#include <sys/stat.h>

#include <algorithm>
#include <string>
#include <vector>

#include "js_text.h"

namespace rig::hostkit {

/** The most fsReadText reads (a device or a growing file stops there; every scanner cap is far below). */
inline constexpr std::size_t kReadCapBytes = 16 * 1024 * 1024;

/** `path.normalize(p)` (POSIX). */
std::string jsPathNormalize(const std::string &p);
/** `path.join(a, b)` (POSIX). */
std::string jsPathJoin(const std::string &a, const std::string &b);
/** `path.resolve(p)` (POSIX): absolute against the working directory, normalised, no trailing '/'. */
std::string jsPathResolve(const std::string &p);

/** server.js within(): `real` is `rootReal` or inside it. */
bool within(const std::string &rootReal, const std::string &real);

/** A failed fs call: Node's `err.message`, and whether `err.code === 'ENOENT'`. */
struct FsError {
  std::string message;
  bool enoent = false;
};

/** Node's message for errno `e` of `syscall` (with ` '<path>'` when given). */
FsError fsError(int e, const char *syscall, const std::string *path);

/** fsp.realpath */
bool fsRealpath(const std::string &p, std::string *out, FsError *err);
/** fsp.stat */
bool fsStat(const std::string &p, struct stat *st, FsError *err);
/** fsp.readFile(p, 'utf8'): the bytes, decoded as Node does. O_NONBLOCK: a FIFO reads as empty instead of blocking. */
bool fsReadText(const std::string &p, std::string *out, FsError *err);

/** One fsp.readdir(dir, {withFileTypes: true}) entry. */
struct Dirent {
  std::string name;  // decoded (Node's readdir gives UTF-8 strings)
  bool isDir = false, isFile = false, isLink = false;
};

/** fsp.readdir(dir, {withFileTypes: true}): libuv's scandir order (strcmp of the raw names), '.' and '..' left out.
 *  `err` (optional): Node's `scandir` message. */
bool fsReaddir(const std::string &dir, std::vector<Dirent> *out, FsError *err = nullptr);

/** `entries.sort((a, b) => a.localeCompare(b, undefined, {numeric: true, sensitivity: 'base'}))` (stable). */
template <class T, class Key>
void localeSort(std::vector<T> &v, Key key) {
  std::stable_sort(v.begin(), v.end(), [&](const T &a, const T &b) { return jsLocaleCompare(key(a), key(b)) < 0; });
}

/** `stat.mtimeMs` (Node's msFromTimeSpec). */
double mtimeMs(const struct stat &st);

}  // namespace rig::hostkit
