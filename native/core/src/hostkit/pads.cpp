// My Pads (lane N4): server.js walkPads / listPads, ported (pads.h). Every fs call goes through fs_node (Node's
// realpath / stat / readdir as the other scanners use them), so names are decoded as Node decodes them and the walk
// visits what server.js visits, in the same order.
#include "pads.h"

#include <sys/stat.h>

#include <set>

#include "fs_node.h"
#include "js_json.h"

namespace rig::hostkit {

namespace {

// server.js PAD_EXTS
const char *const kPadExts[] = {".mp3", ".wav", ".m4a", ".ogg", ".flac", ".aiff", ".aif"};

/** path.extname(name) (POSIX) for a single name that does not start with '.' (the walk skips those first): from the
 *  last '.', '' when there is none. */
std::string extname(const std::string &name) {
  const std::size_t dot = name.rfind('.');
  if (dot == std::string::npos || dot == 0) return {};
  return name.substr(dot);
}

struct Walk {
  std::string rootReal;
  std::vector<std::string> out;
  std::set<std::string> seen;
  std::size_t dirs = 0;  // server.js `dirs.size`: folders whose stat succeeded

  void walk(const std::string &dir, const std::string &relBase, int depth) {
    if (depth > kPadsMaxDepth || out.size() >= kPadsMaxFiles || dirs >= kPadsMaxDirs) return;
    std::string real;
    if (!fsRealpath(dir, &real, nullptr)) return;
    if (!within(rootReal, real) || seen.count(real)) return;
    seen.insert(real);
    std::vector<Dirent> entries;
    struct stat st;
    if (!fsStat(dir, &st, nullptr)) return;
    ++dirs;  // dirs.set(dir, mtimeMs) comes before the readdir, so a folder that cannot be read still counts
    if (!fsReaddir(dir, &entries)) return;
    localeSort(entries, [](const Dirent &e) -> const std::string & { return e.name; });
    for (const Dirent &e : entries) {
      if (!e.name.empty() && e.name[0] == '.') continue;
      const std::string rel = relBase.empty() ? e.name : relBase + "/" + e.name;
      const std::string abs = jsPathJoin(dir, e.name);
      bool isDir = e.isDir, isFile = e.isFile;
      if (e.isLink) {
        std::string target;
        if (!fsRealpath(abs, &target, nullptr)) continue;
        if (!within(rootReal, target)) continue;  // escapes the pad folder (L6)
        struct stat ts;
        if (!fsStat(target, &ts, nullptr)) continue;
        isDir = S_ISDIR(ts.st_mode);
        isFile = S_ISREG(ts.st_mode);
      }
      if (isDir) {
        walk(abs, rel, depth + 1);
      } else if (isFile && isPadFile(e.name)) {
        out.push_back(rel);
        if (out.size() >= kPadsMaxFiles) return;
      }
    }
  }
};

}  // namespace

bool isPadFile(const std::string &name) {
  std::string ext = extname(name);
  for (char &c : ext) {
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
  }
  for (const char *p : kPadExts) {
    if (ext == p) return true;
  }
  return false;
}

std::vector<std::string> walkPads(const std::string &root) {
  Walk w;
  if (!fsRealpath(root, &w.rootReal, nullptr)) return {};
  w.walk(root, "", 0);
  return std::move(w.out);
}

std::string listPadsJson(const std::string &rootIn) {
  if (rootIn.empty()) return "[]";  // server.js: `if (!padsRoot) return []`
  const std::string root = jsPathResolve(rootIn);
  struct stat st;
  if (!fsStat(root, &st, nullptr) || !S_ISDIR(st.st_mode)) return R"({"error":"missing"})";
  std::string out = "[";
  bool first = true;
  for (const std::string &rel : walkPads(root)) {
    const std::size_t slash = rel.rfind('/');
    const std::string name = slash == std::string::npos ? rel : rel.substr(slash + 1);  // path.basename(rel)
    if (!first) out.push_back(',');
    first = false;
    out += "{\"name\":";
    jsonQuote(name, out);
    out += ",\"path\":";
    jsonQuote(rel, out);
    out.push_back('}');
  }
  out.push_back(']');
  return out;
}

}  // namespace rig::hostkit
