// Delete My Samples sounds (sample_delete.h, lane DELSOUNDS). POSIX file calls (Windows: posix_files_win.h);
// JSON through js_json.h.
#include "sample_delete.h"

#if !defined(_WIN32)
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

#include <atomic>
#include <cerrno>
#include <cstdio>  // renameatx_np (macOS)
#include <cstring>
#include <optional>
#include <set>
#include <unordered_map>
#include <unordered_set>

#include "fs_node.h"
#include "samples.h"
#if defined(_WIN32)
#include "posix_files_win.h"
#endif

namespace rig::hostkit {

namespace {

constexpr const char *kUserPrefix = "user:";

std::string quote(const std::string &s) {
  std::string o;
  jsonQuote(s, o);
  return o;
}

std::string nullOr(const std::string &s) {
  return s.empty() ? "null" : quote(s);
}

bool objLike(const JVal *v) {
  return v && (v->type == JVal::Obj || v->type == JVal::Arr);
}

bool nullish(const JVal *v) {
  return !v || v->type == JVal::Null;
}

const JVal *field(const JVal &v, const char *key) {
  return v.type == JVal::Obj ? v.get(key) : nullptr;
}

/** One entry of a pack's manifest.json, as written there. */
struct Entry {
  std::string id;  // "" = none (not an object, or no string id): such a pack is never removed whole
  std::set<std::string> segs;  // the first path segment of every sample path ("" = the pack's top level)
  bool unsafe = false;         // a sample path that leaves the pack: the entry never goes alone
};

/** The id the scan gives an entry, or "" (unusable: not listed, never matched). scanUserSamples /
 *  rewriteUserInstrument: an object's own non-empty string `id`; the object-map form builds `{id: key, ...v}`, so an
 *  own `id` member (of any type) overrides the key (skeptic S1: the key alone named a different sound). */
std::string entryId(const JVal &v, const std::string *key) {
  if (!objLike(&v)) return "";
  const JVal *id = v.type == JVal::Obj ? v.get("id") : nullptr;
  if (!id) return key ? *key : "";
  return id->type == JVal::Str ? id->str : "";
}

/** The sample paths of `inst` (scanUserSamples' rules: files values, else L.dir ?? inst.dir ?? inst.id; `id` is the
 *  entry's id as entryId gives it). */
void readSegs(const JVal &inst, const std::string &id, Entry &e) {
  const JVal *layers = field(inst, "layers");
  if (!layers || layers->type != JVal::Arr) return;
  JVal idv;
  idv.type = JVal::Str;
  idv.str = id;
  auto add = [&](const JVal *rel) {
    const std::optional<std::string> r = safeRelPath(rel);
    if (!r) {
      e.unsafe = true;
      return;
    }
    e.segs.insert(r->substr(0, r->find('/')));
  };
  for (const JVal &L : layers->arr) {
    if (!objLike(&L)) continue;
    const JVal *files = field(L, "files");
    if (objLike(files)) {
      if (files->type == JVal::Obj) {
        for (const JMember &m : files->obj) add(&m.second);
      } else {
        for (const JVal &v : files->arr) add(&v);
      }
      continue;
    }
    const JVal *d = field(L, "dir");
    if (nullish(d)) d = field(inst, "dir");
    if (nullish(d)) d = &idv;
    add(d);
  }
}

/** A pack as its manifest.json has it now, with what can be removed. */
struct Pack {
  const SamplePack *scan = nullptr;
  std::string entryPath;  // <root real>/<slug>: what the Trash gets for the whole pack
  bool readOk = false;
  JVal json;
  std::vector<Entry> entries;
  std::vector<std::string> listed;  // the ids the scan lists for this pack (picker order)
  std::string wholeBlocked;         // "" = the folder can go whole
};

/** The pack's own entries list (the forms scanUserSamples reads), or nullptr. */
JVal *listOf(JVal &j) {
  if (j.type == JVal::Arr) return &j;
  if (j.type != JVal::Obj) return nullptr;
  for (JMember &m : j.obj) {
    if (m.first == "instruments" && (m.second.type == JVal::Arr || m.second.type == JVal::Obj)) return &m.second;
  }
  return nullptr;
}

struct Context {
  std::vector<std::string> rootsReal, protectReal;
};

bool exists(const std::string &p) {
  struct stat st;
  return ::lstat(p.c_str(), &st) == 0;
}

Pack readPack(const SamplePack &sp, const std::vector<std::string> &listed, const Context &cx) {
  Pack p;
  p.scan = &sp;
  p.listed = listed;
  p.entryPath = jsPathJoin(sp.root, sp.slug);
  std::string text;
  FsError err;
  if (fsReadText(jsPathJoin(sp.dir, "manifest.json"), &text, &err)) {
    ParseResult r = jsonParse(text, kManifestMaxDepth);
    if (r.ok && !r.tooDeep) {
      p.json = std::move(r.value);
      if (JVal *list = listOf(p.json)) {
        p.readOk = true;
        auto add = [&](const JVal &v, const std::string *key) {
          Entry e;
          e.id = entryId(v, key);
          readSegs(v, e.id, e);
          p.entries.push_back(std::move(e));
        };
        if (list->type == JVal::Arr) {
          for (const JVal &v : list->arr) add(v, nullptr);
        } else {
          for (const JMember &m : list->obj) add(m.second, &m.first);
        }
      }
    }
  }
  std::unordered_set<std::string> shown(listed.begin(), listed.end());
  if (!p.readOk) {
    p.wholeBlocked = "its manifest.json can no longer be read";
  } else if (p.entryPath != sp.dir) {
    p.wholeBlocked = "the pack folder is a link";
  } else if (exists(jsPathJoin(sp.dir, "songs"))) {
    p.wholeBlocked = "the pack folder also holds songs (songs/)";
  } else {
    for (const Entry &e : p.entries) {
      if (e.id.empty() || !shown.count(e.id)) {
        p.wholeBlocked = "its manifest.json lists entries the app does not show";
        break;
      }
    }
    if (p.wholeBlocked.empty()) {
      if (const char *why = unsafeTarget(p.entryPath, true, cx.rootsReal, cx.protectReal)) p.wholeBlocked = why;
    }
  }
  return p;
}

bool sameFile(const struct stat &a, const struct stat &b) {
  return a.st_dev == b.st_dev && a.st_ino == b.st_ino;
}

/** The folder a sound can go with alone. `path` "" = none (see `why`); `missing`: its folder is already gone (deleted
 *  in Finder, or an earlier delete that could not rewrite the list), so only its entry leaves the list (skeptic N3). */
struct Own {
  std::string path;
  bool missing = false;
};

Own ownFolder(const Pack &p, const std::string &id, const Context &cx, std::string *why) {
  std::set<std::string> mine, others;
  bool unsafe = false, found = false;
  for (const Entry &e : p.entries) {
    if (e.id == id) {
      found = true;
      unsafe = unsafe || e.unsafe;
      mine.insert(e.segs.begin(), e.segs.end());
    } else {
      others.insert(e.segs.begin(), e.segs.end());
    }
  }
  auto no = [&](const char *w) {
    if (why) *why = w;
    return Own{};
  };
  if (!found) return no("it is no longer in its pack's manifest.json");
  if (unsafe || mine.size() != 1 || mine.begin()->empty()) return no("its files are not in a folder of their own");
  const std::string &f = *mine.begin();
  if (f[0] == '.' || f == "songs" || f == "manifest.json") return no("its files are not in a folder of their own");
  if (others.count(f)) return no("its folder is shared with other sounds of the pack");
  const std::string path = jsPathJoin(p.scan->dir, f);
  struct stat st;
  if (::lstat(path.c_str(), &st) != 0) {
    if (errno != ENOENT) return no("its folder can't be read");
    return Own{path, true};
  }
  // skeptic N1: names compare as the volume does (APFS: case- and normalisation-insensitive by default), so the
  // folder is compared with songs/ and the other sounds' folders by what the names open, not by their bytes
  struct stat o;
  if (::lstat(jsPathJoin(p.scan->dir, "songs").c_str(), &o) == 0 && sameFile(st, o)) {
    return no("its files are in the pack's songs folder");
  }
  for (const std::string &g : others) {
    if (!g.empty() && ::lstat(jsPathJoin(p.scan->dir, g).c_str(), &o) == 0 && sameFile(st, o)) {
      return no("its folder is shared with other sounds of the pack");
    }
  }
  if (const char *w = unsafeTarget(path, true, cx.rootsReal, cx.protectReal)) return no(w);
  return Own{path, false};
}

/** Can `id` go without the rest of its pack (its own folder, or the pack's only entry)? */
bool alone(const Pack &p, const std::string &id, const Context &cx) {
  bool onlyEntry = !p.entries.empty();
  for (const Entry &e : p.entries) onlyEntry = onlyEntry && e.id == id;
  if (onlyEntry && p.wholeBlocked.empty()) return true;
  return !ownFolder(p, id, cx, nullptr).path.empty();
}

Context contextOf(const std::vector<std::string> &roots, const std::vector<std::string> &protect) {
  Context cx;
  for (const std::string &r : roots) {
    std::string real;
    if (fsRealpath(r, &real, nullptr)) cx.rootsReal.push_back(real);
  }
  for (const std::string &p : protect) {
    if (p.empty()) continue;
    std::string real;
    cx.protectReal.push_back(fsRealpath(p, &real, nullptr) ? real : jsPathResolve(p));
  }
  return cx;
}

std::string bareId(const std::string &id) {
  return id.rfind(kUserPrefix, 0) == 0 ? id.substr(std::strlen(kUserPrefix)) : id;
}

void indentTo(std::string &out, int n) {
  out.push_back('\n');
  out.append(static_cast<std::size_t>(n) * 2, ' ');
}

void pretty(const JVal &v, std::string &out, int depth) {
  if (v.type == JVal::Arr) {
    if (v.arr.empty()) {
      out += "[]";
      return;
    }
    out.push_back('[');
    for (std::size_t i = 0; i < v.arr.size(); ++i) {
      if (i) out.push_back(',');
      indentTo(out, depth + 1);
      pretty(v.arr[i], out, depth + 1);
    }
    indentTo(out, depth);
    out.push_back(']');
  } else if (v.type == JVal::Obj) {
    if (v.obj.empty()) {
      out += "{}";
      return;
    }
    out.push_back('{');
    for (std::size_t i = 0; i < v.obj.size(); ++i) {
      if (i) out.push_back(',');
      indentTo(out, depth + 1);
      jsonQuote(v.obj[i].first, out);
      out += ": ";
      pretty(v.obj[i].second, out, depth + 1);
    }
    indentTo(out, depth);
    out.push_back('}');
  } else {
    jsonStringify(v, out);
  }
}

/** The manifest without the entries of `gone`. */
JVal without(const Pack &p, const std::unordered_set<std::string> &gone, std::size_t *left) {
  JVal j = p.json;
  JVal *list = listOf(j);
  *left = 0;
  if (!list) return j;
  // by the id readPack gave each entry (entryId), never by an object-map key alone (skeptic S1)
  if (list->type == JVal::Arr) {
    std::vector<JVal> keep;
    for (JVal &v : list->arr) {
      const std::string id = entryId(v, nullptr);
      if (!id.empty() && gone.count(id)) continue;
      keep.push_back(std::move(v));
    }
    list->arr = std::move(keep);
    *left = list->arr.size();
  } else {
    std::vector<JMember> keep;
    for (JMember &m : list->obj) {
      const std::string id = entryId(m.second, &m.first);
      if (id.empty() || !gone.count(id)) keep.push_back(std::move(m));
    }
    list->obj = std::move(keep);
    *left = list->obj.size();
  }
  return j;
}

struct Result {
  std::string trashed, refused, errors;
  bool asked = false;
  void refuse(const std::string &id, const std::string &why) {
    refused += (refused.empty() ? "" : ",") + std::string("{\"id\":") + quote(kUserPrefix + id) + ",\"why\":" +
               quote(why) + "}";
  }
  void trash(const std::string &id, const std::string &pack, const char *what, const std::string &path) {
    trashed += (trashed.empty() ? "" : ",") + std::string("{\"id\":") + quote(kUserPrefix + id) + ",\"pack\":" +
               quote(pack) + ",\"what\":\"" + what + "\",\"path\":" + quote(path) + "}";
  }
  void error(const std::string &e) { errors += (errors.empty() ? "" : ",") + quote(e); }
};

/** Write `text` to the new file `name` in the folder `dfd` (never through a link, never over a file). */
bool writeAt(int dfd, const std::string &name, const std::string &text, std::string *err) {
  const int fd = ::openat(dfd, name.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644);
  if (fd < 0) {
    *err = std::strerror(errno);
    return false;
  }
  std::size_t at = 0;
  int e = 0;
  while (at < text.size()) {
    const ssize_t n = ::write(fd, text.data() + at, text.size() - at);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) {
      e = n < 0 ? errno : EIO;  // skeptic R2-N4: a write of 0 bytes sets no errno
      break;
    }
    at += static_cast<std::size_t>(n);
  }
  if (!e && ::fsync(fd) != 0) e = errno;
  const bool ok = !e;
  if (!ok) *err = std::strerror(e);
  if (::close(fd) != 0 && ok) {
    *err = std::strerror(errno);
    return false;
  }
  return ok;
}

int realRenameExcl(int dfd, const char *from, const char *to) {
#ifdef __APPLE__
  return ::renameatx_np(dfd, from, dfd, to, RENAME_EXCL);
#elif defined(_WIN32)
  return rigposix::renameExcl(dfd, from, to);
#else
  (void)dfd, (void)from, (void)to;
  errno = ENOTSUP;
  return -1;
#endif
}
int realLink(int dfd, const char *from, const char *to) {
  return ::linkat(dfd, from, dfd, to, 0);
}
int realRename(int dfd, const char *from, const char *to) {
  return ::renameat(dfd, from, dfd, to);
}
const RewriteOps kRealOps{realRenameExcl, realLink, realRename};
std::atomic<const RewriteOps *> gOps{&kRealOps};

/** How the new list takes manifest.json's place without replacing a file there (one that did not reach the Trash, or
 *  one written meanwhile), as the pack's volume allows: found with the temp file before the old list goes (skeptic
 *  R2-S1: exFAT has neither RENAME_EXCL nor hard links, and finding out afterwards left the pack with no list). */
enum class Commit { Excl, Link, Plain };

/** Put `cur` in manifest.json's place in `dfd` the `how` way; -1 + errno when it can't (EEXIST: a file is there). */
int commitAt(int dfd, const std::string &cur, Commit how) {
  const RewriteOps &ops = *gOps.load();
  if (how == Commit::Excl) return ops.renameExcl(dfd, cur.c_str(), "manifest.json");
  if (how == Commit::Link) {
    if (ops.link(dfd, cur.c_str(), "manifest.json") != 0) return -1;
    ::unlinkat(dfd, cur.c_str(), 0);
    return 0;
  }
  // Plain: only when no manifest.json is there; a writer racing in between these two calls is the window left
  struct stat st;
  if (::fstatat(dfd, "manifest.json", &st, AT_SYMLINK_NOFOLLOW) == 0) {
    errno = EEXIST;
    return -1;
  }
  if (errno != ENOENT) return -1;
  return ops.rename(dfd, cur.c_str(), "manifest.json");
}

/** Whether the pack's list could be rewritten now (checked before any of its sounds goes, skeptic R2-N1: the folder
 *  went and its entry stayed when the rewrite then failed): "" = yes, else why not. `trial`: also create and remove a
 *  temp file in the folder (the delete); the list only asks the system (access). */
std::string rewriteBlocked(const std::string &dir, const Context &cx, bool trial) {
  const std::string mf = jsPathJoin(dir, "manifest.json");
  if (const char *w = unsafeTarget(dir, true, cx.rootsReal, cx.protectReal)) return w;
  if (const char *w = unsafeTarget(mf, false, cx.rootsReal, cx.protectReal)) return w;
  if (!trial) return ::access(dir.c_str(), W_OK) == 0 ? "" : "the pack folder is read-only";
  const int dfd = ::open(dir.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (dfd < 0) return std::string("the pack folder can't be opened: ") + std::strerror(errno);
  const std::string probe = ".manifest.json.delsounds-check-" + std::to_string(::getpid());
  std::string why;
  const int fd = ::openat(dfd, probe.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644);
  if (fd < 0) {
    const int e = errno;
    why = e == EACCES || e == EPERM || e == EROFS ? std::string("the pack folder is read-only")
                                                  : std::string("no file can be made in the pack folder: ") +
                                                        std::strerror(e);
  } else {
    ::close(fd);
    ::unlinkat(dfd, probe.c_str(), 0);
  }
  ::close(dfd);
  return why;
}

/** Rewrite the pack's manifest.json without `gone` (`names`: theirs, for the messages). The old list goes to the
 *  Trash first and the new one takes its place; when anything fails the list is left exactly as it was, and when the
 *  old list did not reach the Trash nothing is ever written over it (skeptic S2). Returns whether the list changed. */
bool rewrite(const Pack &p, const std::unordered_set<std::string> &gone, const std::string &names, const Context &cx,
             TrashFn trash, void *user, Result &res) {
  const std::string &dir = p.scan->dir;
  const std::string mf = jsPathJoin(dir, "manifest.json");
  const std::string kept = p.scan->slug + "/manifest.json: the list still names " + names;
  auto fail = [&](const std::string &why) {
    res.error(kept + " (" + why + ")");
    return false;
  };
  // the folder and the list as unsafeTarget wants them (not a link, the real path is itself, inside a root, nothing
  // protected), checked again right before each step: the scan was a moment ago
  auto check = [&]() -> const char * {
    if (const char *w = unsafeTarget(dir, true, cx.rootsReal, cx.protectReal)) return w;
    return unsafeTarget(mf, false, cx.rootsReal, cx.protectReal);
  };
  if (const char *w = check()) return fail(w);
  std::size_t left = 0;
  const JVal next = without(p, gone, &left);
  std::string err;
  if (left == 0) {
    // the last sound of a pack that can't go whole (songs/ beside it): no list left, no manifest (a scan then skips
    // the folder without an error line)
    if (trash(mf, &err, user)) return true;
    return fail("it could not be moved to the Trash: " + err);
  }
  std::string text;
  pretty(next, text, 0);
  text.push_back('\n');
  // the folder by descriptor: the new list is written and renamed inside the folder that was checked, never through
  // a link swapped in for it later. What stays open: trash() takes a path (NSFileManager trashItemAtURL), so a swap
  // between the last check and that call moves the swapped-in file to the Trash (recoverable, never overwritten).
  const int dfd = ::open(dir.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  struct stat ds, ps;
  if (dfd < 0) return fail(std::string("the pack folder can't be opened: ") + std::strerror(errno));
  auto same = [&]() { return ::fstat(dfd, &ds) == 0 && ::lstat(dir.c_str(), &ps) == 0 && sameFile(ds, ps); };
  static std::atomic<unsigned> seq{0};
  const std::string tmp = ".manifest.json.delsounds-" + std::to_string(::getpid()) + "-" + std::to_string(seq++);
  std::string cur = tmp;  // the temp file's name now
  const RewriteOps &ops = *gOps.load();
  Commit how = Commit::Plain;
  bool ok = false;
  if (!same()) {
    fail("the pack folder changed meanwhile");
  } else if (!writeAt(dfd, tmp, text, &err)) {
    ::unlinkat(dfd, tmp.c_str(), 0);
    fail("the new list could not be written: " + err);
  } else {
    // what the volume can do, tried on the temp file itself (a second temp name) before the old list goes
    const std::string next2 = tmp + ".b";
    if (ops.renameExcl(dfd, tmp.c_str(), next2.c_str()) == 0) {
      how = Commit::Excl;
      cur = next2;
    } else if (ops.link(dfd, tmp.c_str(), next2.c_str()) == 0) {
      how = Commit::Link;
      ::unlinkat(dfd, tmp.c_str(), 0);
      cur = next2;
    }
    if (const char *w = check()) {
      ::unlinkat(dfd, cur.c_str(), 0);
      fail(w);
    } else if (!same()) {
      ::unlinkat(dfd, cur.c_str(), 0);
      fail("the pack folder changed meanwhile");
    } else if (!trash(mf, &err, user)) {
      ::unlinkat(dfd, cur.c_str(), 0);
      fail("it could not be moved to the Trash: " + err);
    } else {
      // a manifest.json is in the Trash from here on: the new list is never deleted
      ok = true;
      if (commitAt(dfd, cur, how) != 0) {
        const std::string why = std::strerror(errno);
        // keep it where it can be found: manifest.json.new when that name is free, else the temp name
        std::string keptAs = cur;
        struct stat st;
        if (::fstatat(dfd, "manifest.json.new", &st, AT_SYMLINK_NOFOLLOW) != 0 && errno == ENOENT &&
            ops.rename(dfd, cur.c_str(), "manifest.json.new") == 0) {
          keptAs = "manifest.json.new";
        }
        // skeptic R2-N3: the file in the Trash may not be the old list (a folder swapped right before the trash
        // call), so this says what is known
        res.error(p.scan->slug + "/manifest.json: a manifest.json went to the Trash, but the new list could not be "
                  "put in its place (" + why + "); the new list is kept as " + p.scan->slug + "/" + keptAs +
                  ": check the pack folder");
      }
    }
  }
  ::close(dfd);
  return ok;
}

}  // namespace

const char *unsafeTarget(const std::string &path, bool dir, const std::vector<std::string> &rootsReal,
                         const std::vector<std::string> &protectReal) {
#if defined(_WIN32)  // "C:/..." or "//server/share/..."
  const bool share = path.rfind("//", 0) == 0;
  if (!share && (path.size() < 4 || path[1] != ':' || path[2] != '/')) return "not an absolute path";
  const std::size_t first = share ? 2 : 3;
#else
  if (path.size() < 2 || path[0] != '/') return "not an absolute path";
  const std::size_t first = 1;
#endif
  for (std::size_t i = first; i <= path.size(); ++i) {  // no empty, '.' or '..' segment, no trailing '/'
    const std::size_t j = path.find('/', i);
    const std::string seg = path.substr(i, (j == std::string::npos ? path.size() : j) - i);
    if (seg.empty() || seg == "." || seg == "..") return "not a plain path";
    if (j == std::string::npos) break;
    i = j;
  }
  struct stat st;
  if (::lstat(path.c_str(), &st) != 0) return "not found";
  if (S_ISLNK(st.st_mode)) return "is a link";
  if (dir ? !S_ISDIR(st.st_mode) : !S_ISREG(st.st_mode)) return dir ? "not a folder" : "not a file";
  std::string real;
  if (!fsRealpath(path, &real, nullptr)) return "a link above it leads elsewhere";
  if (real != path) {
    // a link on the way, or the same folder spelled differently (case-insensitive and normalisation-insensitive
    // APFS finds "felt" for "Felt", NFC for NFD; skeptic N1: say which)
    for (std::size_t j = path.find('/', first); j != std::string::npos; j = path.find('/', j + 1)) {
      if (::lstat(path.substr(0, j).c_str(), &st) == 0 && S_ISLNK(st.st_mode)) return "a link above it leads elsewhere";
    }
    return "its folder's name is spelled differently on disk (case or accents)";
  }
  bool inside = false;
  for (const std::string &r : rootsReal) {
    if (path != r && within(r, path)) inside = true;
    if (within(path, r)) return "it holds a My Samples folder";
  }
  if (!inside) return "outside the My Samples folders";
  for (const std::string &p : protectReal) {
    if (within(p, path) || within(path, p)) return "a protected folder";
  }
  return nullptr;
}

const RewriteOps *setRewriteOpsForTest(const RewriteOps *ops) {
  return gOps.exchange(ops ? ops : &kRealOps);
}

std::string jsonPretty(const JVal &v) {
  std::string out;
  pretty(v, out, 0);
  return out;
}

namespace {

/** The scan, its packs by slug and the ids each lists. */
struct Scanned {
  SampleScan scan;
  std::unordered_map<std::string, const SamplePack *> packs;
  std::unordered_map<std::string, std::vector<std::string>> listed;  // slug → ids
  std::unordered_map<std::string, std::string> packOf, nameOf;       // id → slug / name
  std::vector<std::string> order;                                    // ids, picker order
};

void scanInto(Scanned &s, const std::vector<std::string> &roots) {
  s.scan = scanUserSamples(roots);
  for (const SamplePack &p : s.scan.packs) s.packs[p.slug] = &p;
  for (const JVal &inst : s.scan.instruments) {
    const JVal *id = inst.get("id"), *pack = inst.get("pack"), *name = inst.get("name");
    if (!id || id->type != JVal::Str || !pack || pack->type != JVal::Str) continue;
    s.listed[pack->str].push_back(id->str);
    s.packOf[id->str] = pack->str;
    s.nameOf[id->str] = name && name->type == JVal::Str && !name->str.empty() ? name->str : id->str;
    s.order.push_back(id->str);
  }
}

}  // namespace

std::string deletableSamplesJson(const std::vector<std::string> &roots, const std::vector<std::string> &protect) {
  const Context cx = contextOf(roots, protect);
  Scanned s;
  scanInto(s, roots);
  std::unordered_map<std::string, Pack> packs;
  std::string insts, packList;
  for (const SamplePack &sp : s.scan.packs) {
    Pack p = readPack(sp, s.listed[sp.slug], cx);
    const bool whole = p.wholeBlocked.empty();
    packList += (packList.empty() ? "" : ",") + std::string("{\"slug\":") + quote(sp.slug) +
                ",\"count\":" + std::to_string(p.listed.size()) + ",\"entries\":" + std::to_string(p.entries.size()) +
                ",\"whole\":" + (whole ? "true" : "false") + ",\"blocked\":" + nullOr(p.wholeBlocked) + "}";
    packs.emplace(sp.slug, std::move(p));
  }
  std::unordered_map<std::string, std::string> listBlocked;  // slug → rewriteBlocked, asked once per pack
  for (const std::string &id : s.order) {
    const Pack &p = packs.at(s.packOf[id]);
    // the same decisions trashUserSamplesJson takes (skeptic N2): the whole pack when it can go and this is its only
    // entry, else the sound's own folder (or, when that is already gone, its entry only) when the pack's list can be
    // rewritten (R2-N1), else blocked
    std::string why, blocked;
    const Own own = ownFolder(p, id, cx, &why);
    const bool one = alone(p, id, cx);
    bool onlyEntry = !p.entries.empty();
    for (const Entry &e : p.entries) onlyEntry = onlyEntry && e.id == id;
    if (!p.wholeBlocked.empty() && own.path.empty()) {
      blocked = onlyEntry ? p.wholeBlocked : why + ", and the pack can't be removed whole: " + p.wholeBlocked;
    } else if (!own.path.empty() && !(onlyEntry && p.wholeBlocked.empty())) {
      auto it = listBlocked.find(p.scan->slug);
      if (it == listBlocked.end()) {
        it = listBlocked.emplace(p.scan->slug, rewriteBlocked(p.scan->dir, cx, false)).first;
      }
      if (!it->second.empty()) blocked = "its pack's list can't be changed (" + it->second + ")";
    }
    insts += (insts.empty() ? "" : ",") + std::string("{\"id\":") + quote(kUserPrefix + id) + ",\"name\":" +
             quote(s.nameOf[id]) + ",\"pack\":" + quote(s.packOf[id]) + ",\"alone\":" + (one ? "true" : "false") +
             ",\"missing\":" + (one && own.missing ? "true" : "false") + ",\"blocked\":" + nullOr(blocked) + "}";
  }
  return coreSafeJson("{\"instruments\":[" + insts + "],\"packs\":[" + packList + "]}");
}

std::string trashUserSamplesJson(const std::vector<std::string> &roots, const std::vector<std::string> &ids,
                                 const std::vector<std::string> &protect, TrashFn trash, void *user) {
  const Context cx = contextOf(roots, protect);
  Scanned s;
  scanInto(s, roots);
  Result res;
  // the ids asked, by pack, in the order first asked
  std::vector<std::string> packOrder;
  std::unordered_map<std::string, std::vector<std::string>> asked;
  std::unordered_set<std::string> seen;
  for (const std::string &raw : ids) {
    const std::string id = bareId(raw);
    if (id.empty() || !seen.insert(id).second) continue;
    res.asked = true;
    auto it = s.packOf.find(id);
    if (it == s.packOf.end()) {
      res.refuse(id, "not found in My Samples");
      continue;
    }
    if (!asked.count(it->second)) packOrder.push_back(it->second);
    asked[it->second].push_back(id);
  }
  for (const std::string &slug : packOrder) {
    const std::vector<std::string> &want = asked[slug];
    const Pack p = readPack(*s.packs.at(slug), s.listed[slug], cx);
    if (!p.readOk) {
      for (const std::string &id : want) res.refuse(id, slug + ": its manifest.json can no longer be read");
      continue;
    }
    const std::unordered_set<std::string> wantSet(want.begin(), want.end());
    bool all = !p.entries.empty();
    for (const Entry &e : p.entries) all = all && !e.id.empty() && wantSet.count(e.id);
    std::string err;
    if (all && p.wholeBlocked.empty()) {
      if (const char *why = unsafeTarget(p.entryPath, true, cx.rootsReal, cx.protectReal)) {
        for (const std::string &id : want) res.refuse(id, why);
      } else if (trash(p.entryPath, &err, user)) {
        for (const std::string &id : want) res.trash(id, slug, "pack", p.entryPath);
      } else {
        res.error(slug + ": could not be moved to the Trash (" + err + ")");
        for (const std::string &id : want) res.refuse(id, "could not be moved to the Trash");
      }
      continue;
    }
    std::unordered_set<std::string> gone;
    std::vector<std::string> goneOrder, listOnly;
    // skeptic R2-N1: whether the list can be rewritten is known before any of the pack's folders goes
    std::optional<std::string> listBlocked;
    for (const std::string &id : want) {
      std::string why;
      const Own own = ownFolder(p, id, cx, &why);
      if (!own.path.empty()) {
        if (!listBlocked) listBlocked = rewriteBlocked(p.scan->dir, cx, true);
        if (!listBlocked->empty()) {
          res.refuse(id, "its pack's list can't be changed (" + *listBlocked + ")");
          continue;
        }
      }
      if (own.path.empty()) {
        bool onlyEntry = !p.entries.empty();
        for (const Entry &e : p.entries) onlyEntry = onlyEntry && e.id == id;
        res.refuse(id, (onlyEntry || all) && !p.wholeBlocked.empty()
                           ? p.wholeBlocked
                           : why + ": delete the whole pack (" + slug + ") instead");
        continue;
      }
      if (own.missing) {  // nothing to trash: only its entry leaves the list (reported once the list is rewritten)
        gone.insert(id);
        goneOrder.push_back(id);
        listOnly.push_back(id);
        continue;
      }
      err.clear();
      if (trash(own.path, &err, user)) {
        gone.insert(id);
        goneOrder.push_back(id);
        res.trash(id, slug, "folder", own.path);
      } else {
        res.error(own.path + ": could not be moved to the Trash (" + err + ")");
        res.refuse(id, "could not be moved to the Trash");
      }
    }
    if (gone.empty()) continue;
    std::string names;
    for (const std::string &id : goneOrder) names += (names.empty() ? "" : ", ") + id;
    const bool changed = rewrite(p, gone, names, cx, trash, user, res);
    for (const std::string &id : listOnly) {
      if (changed) res.trash(id, slug, "list", jsPathJoin(p.scan->dir, "manifest.json"));
      else res.refuse(id, "its pack's list could not be rewritten");
    }
  }
  const bool ok = res.asked && res.refused.empty() && res.errors.empty();
  return coreSafeJson(std::string("{\"ok\":") + (ok ? "true" : "false") + ",\"trashed\":[" + res.trashed +
                      "],\"refused\":[" + res.refused + "],\"errors\":[" + res.errors + "]}");
}

}  // namespace rig::hostkit
