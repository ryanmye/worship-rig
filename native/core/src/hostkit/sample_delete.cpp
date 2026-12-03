// Delete My Samples sounds (sample_delete.h, lane DELSOUNDS). POSIX file calls; JSON through js_json.h.
#include "sample_delete.h"

#include <sys/stat.h>
#include <unistd.h>

#include <atomic>
#include <cerrno>
#include <cstring>
#include <set>
#include <unordered_map>
#include <unordered_set>

#include "fs_node.h"
#include "samples.h"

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

/** The sample paths of `inst` (scanUserSamples' rules: files values, else L.dir ?? inst.dir ?? inst.id). */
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
        if (list->type == JVal::Arr) {
          for (const JVal &v : list->arr) {
            Entry e;
            const JVal *id = field(v, "id");
            if (id && id->type == JVal::Str && !id->str.empty()) e.id = id->str;
            readSegs(v, e.id, e);
            p.entries.push_back(std::move(e));
          }
        } else {
          for (const JMember &m : list->obj) {
            Entry e;
            e.id = m.first;
            if (objLike(&m.second)) readSegs(m.second, e.id, e);
            p.entries.push_back(std::move(e));
          }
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

/** The folder `id` can go with alone ("" = none), and why not. */
std::string ownFolder(const Pack &p, const std::string &id, const Context &cx, std::string *why) {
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
    return std::string();
  };
  if (!found) return no("it is no longer in its pack's manifest.json");
  if (unsafe || mine.size() != 1 || mine.begin()->empty()) return no("its files are not in a folder of their own");
  const std::string &f = *mine.begin();
  if (f[0] == '.' || f == "songs" || f == "manifest.json") return no("its files are not in a folder of their own");
  if (others.count(f)) return no("its folder is shared with other sounds of the pack");
  const std::string path = jsPathJoin(p.scan->dir, f);
  if (const char *w = unsafeTarget(path, true, cx.rootsReal, cx.protectReal)) return no(w);
  return path;
}

/** Can `id` go without the rest of its pack (its own folder, or the pack's only entry)? */
bool alone(const Pack &p, const std::string &id, const Context &cx) {
  bool onlyEntry = !p.entries.empty();
  for (const Entry &e : p.entries) onlyEntry = onlyEntry && e.id == id;
  if (onlyEntry) return true;
  return !ownFolder(p, id, cx, nullptr).empty();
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
  if (list->type == JVal::Arr) {
    std::vector<JVal> keep;
    for (JVal &v : list->arr) {
      const JVal *id = field(v, "id");
      if (id && id->type == JVal::Str && gone.count(id->str)) continue;
      keep.push_back(std::move(v));
    }
    list->arr = std::move(keep);
    *left = list->arr.size();
  } else {
    std::vector<JMember> keep;
    for (JMember &m : list->obj) {
      if (!gone.count(m.first)) keep.push_back(std::move(m));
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

/** Rewrite the pack's manifest.json without `gone` (the old one to the Trash first; see sample_delete.h). */
void rewrite(const Pack &p, const std::unordered_set<std::string> &gone, const Context &cx, TrashFn trash, void *user,
             Result &res) {
  const std::string mf = jsPathJoin(p.scan->dir, "manifest.json");
  const std::string label = p.scan->slug + "/manifest.json";
  std::size_t left = 0;
  const JVal next = without(p, gone, &left);
  std::string text;
  pretty(next, text, 0);
  text.push_back('\n');
  std::string err;
  const bool canTrash = unsafeTarget(mf, false, cx.rootsReal, cx.protectReal) == nullptr;
  if (left == 0 && canTrash) {
    // the last sound of a pack that can't go whole (songs/ beside it): no list left, no manifest (a scan then skips
    // the folder without an error line)
    if (trash(mf, &err, user)) return;
    res.error(label + ": could not be moved to the Trash (" + err + "); written with an empty list instead");
    err.clear();
  }
  static std::atomic<unsigned> seq{0};
  const std::string tmp = jsPathJoin(p.scan->dir, ".manifest.json.delsounds-" + std::to_string(::getpid()) + "-" +
                                                      std::to_string(seq++));
  if (!writeFileAtomic(tmp, text, &err)) {
    res.error(label + ": the new list could not be written (" + err + "); it still names the deleted sounds");
    return;
  }
  if (canTrash) {
    if (!trash(mf, &err, user)) {
      res.error(label + ": the old list could not be moved to the Trash (" + err + "); replaced");
    }
  }
  if (::rename(tmp.c_str(), mf.c_str()) != 0) {
    const std::string why = std::strerror(errno);
    ::unlink(tmp.c_str());
    if (!writeFileAtomic(mf, text, &err)) {
      res.error(label + ": the new list could not be saved (" + why + "); the old one is in the Trash");
    }
  }
}

}  // namespace

const char *unsafeTarget(const std::string &path, bool dir, const std::vector<std::string> &rootsReal,
                         const std::vector<std::string> &protectReal) {
  if (path.size() < 2 || path[0] != '/') return "not an absolute path";
  for (std::size_t i = 1; i <= path.size(); ++i) {  // no empty, '.' or '..' segment, no trailing '/'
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
  if (!fsRealpath(path, &real, nullptr) || real != path) return "a link above it leads elsewhere";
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
  for (const std::string &id : s.order) {
    const Pack &p = packs.at(s.packOf[id]);
    const bool one = alone(p, id, cx);
    std::string blocked;
    if (!p.wholeBlocked.empty()) {
      bool onlyEntry = !p.entries.empty();
      for (const Entry &e : p.entries) onlyEntry = onlyEntry && e.id == id;
      if (onlyEntry) {
        blocked = p.wholeBlocked;
      } else if (!one) {
        std::string why;
        ownFolder(p, id, cx, &why);
        blocked = why + ", and the pack can't be removed whole: " + p.wholeBlocked;
      }
    }
    insts += (insts.empty() ? "" : ",") + std::string("{\"id\":") + quote(kUserPrefix + id) + ",\"name\":" +
             quote(s.nameOf[id]) + ",\"pack\":" + quote(s.packOf[id]) + ",\"alone\":" + (one ? "true" : "false") +
             ",\"blocked\":" + nullOr(blocked) + "}";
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
    for (const std::string &id : want) {
      std::string why;
      const std::string folder = ownFolder(p, id, cx, &why);
      if (folder.empty()) {
        bool onlyEntry = !p.entries.empty();
        for (const Entry &e : p.entries) onlyEntry = onlyEntry && e.id == id;
        res.refuse(id, onlyEntry || all ? p.wholeBlocked : why + ": delete the whole pack (" + slug + ") instead");
        continue;
      }
      err.clear();
      if (trash(folder, &err, user)) {
        gone.insert(id);
        res.trash(id, slug, "folder", folder);
      } else {
        res.error(folder + ": could not be moved to the Trash (" + err + ")");
        res.refuse(id, "could not be moved to the Trash");
      }
    }
    if (!gone.empty()) rewrite(p, gone, cx, trash, user, res);
  }
  const bool ok = res.asked && res.refused.empty() && res.errors.empty();
  return coreSafeJson(std::string("{\"ok\":") + (ok ? "true" : "false") + ",\"trashed\":[" + res.trashed +
                      "],\"refused\":[" + res.refused + "],\"errors\":[" + res.errors + "]}");
}

}  // namespace rig::hostkit
