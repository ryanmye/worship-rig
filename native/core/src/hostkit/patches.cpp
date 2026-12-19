// Patch-pack scanner (patches.h): server.js:433-705, line for line where it matters. POSIX file calls only (macOS,
// iPadOS, Linux); every message is server.js's text, Node's fs error texts included ("ENOENT: no such file or
// directory, realpath '<path>'": libuv's uv_strerror table).
#include "patches.h"

#include <dirent.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <climits>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <optional>

#include "fs_node.h"
#include "js_json.h"
#include "js_text.h"
#include "sha1.h"

namespace rig::hostkit {

namespace {

std::string join3(const std::string &a, const std::string &b, const std::string &c) {
  return jsPathJoin(jsPathJoin(a, b), c);
}

double jsRound(double x) {  // Math.round
  const double f = std::floor(x);
  return x - f >= 0.5 ? f + 1 : f;
}

// ---- the scan -----------------------------------------------------------------------------------------------------

struct PackDir {
  std::string slug, dir, root;
  std::optional<std::string> skip;
};

/** server.js listPackDirs */
std::vector<PackDir> listPackDirs(const std::vector<std::string> &roots, std::vector<std::string> &errors) {
  std::vector<PackDir> out;
  std::unordered_set<std::string> slugs;
  bool capped = false;
  for (const std::string &root : roots) {
    std::string rootReal;
    struct stat st;
    std::vector<Dirent> entries;
    if (!fsRealpath(root, &rootReal, nullptr) || !fsStat(rootReal, &st, nullptr) || !S_ISDIR(st.st_mode)) continue;
    if (!fsReaddir(rootReal, &entries)) continue;
    localeSort(entries, [](const Dirent &e) -> const std::string & { return e.name; });
    for (const Dirent &e : entries) {
      if (capped) break;
      if (e.name.rfind('.', 0) == 0 || !(e.isDir || e.isLink)) continue;
      if (slugs.size() >= kUserPacksMax) {
        capped = true;
        errors.push_back(packsCapError(root, e.name));
        break;
      }
      std::string dir;
      struct stat ds;
      if (!fsRealpath(jsPathJoin(rootReal, e.name), &dir, nullptr) || !fsStat(dir, &ds, nullptr) ||
          !S_ISDIR(ds.st_mode)) {
        continue;
      }
      if (!within(rootReal, dir)) {
        errors.push_back(jsPathJoin(root, e.name) + ": is a link to a folder outside My Samples (" + dir +
                         "); skipped");
        continue;
      }
      if (slugs.count(e.name)) {
        PackDir p{e.name, dir, rootReal, std::nullopt};
        p.skip = jsPathJoin(root, e.name) + ": a pack named \"" + e.name +
                 "\" was already found in an earlier folder; skipped";
        out.push_back(std::move(p));
        continue;
      }
      slugs.insert(e.name);
      out.push_back(PackDir{e.name, dir, rootReal, std::nullopt});
    }
  }
  return out;
}

bool endsWithJsonI(const std::string &n) {  // /\.json$/i
  if (n.size() < 5) return false;
  std::string t = n.substr(n.size() - 5);
  for (char &c : t) c = static_cast<char>(c >= 'A' && c <= 'Z' ? c - 'A' + 'a' : c);
  return t == ".json";
}

/** server.js packSongFiles */
std::vector<std::string> packSongFiles(const std::string &dir) {
  std::vector<Dirent> entries;
  if (!fsReaddir(jsPathJoin(dir, "songs"), &entries)) return {};
  std::vector<std::string> out;
  for (const Dirent &e : entries) {
    if (e.name.rfind('.', 0) != 0 && endsWithJsonI(e.name) && (e.isFile || e.isLink)) out.push_back(e.name);
  }
  localeSort(out, [](const std::string &s) -> const std::string & { return s; });
  return out;
}

struct PackMeta {
  std::string mode = "auto";
  std::optional<std::string> name;
};

/** server.js readPackJson */
PackMeta readPackJson(const std::string &dir, const std::string &label, std::vector<std::string> &errors) {
  const std::string f = jsPathJoin(dir, "pack.json");
  auto bad = [&](const std::string &msg) {
    errors.push_back(label + "/pack.json: " + msg + "; read as \"auto\"");
    return PackMeta{};
  };
  struct stat st;
  FsError err;
  if (!fsStat(f, &st, &err)) return err.enoent ? PackMeta{} : bad(err.message);
  if (st.st_size > kPackJsonMaxBytes) return bad("pack.json is too large");
  std::string text;
  if (!fsReadText(f, &text, &err)) return err.enoent ? PackMeta{} : bad(err.message);
  const ParseResult j = jsonParse(text, kMaxDepth);
  if (!j.ok) return bad(j.error);
  if (!j.value.isPlainObj()) return bad("pack.json must be an object such as {\"mode\": \"bank\"}");
  PackMeta out;
  if (const JVal *m = j.value.get("mode")) {
    if (m->type == JVal::Str && (m->str == "auto" || m->str == "bank")) {
      out.mode = m->str;
    } else {
      errors.push_back(label + "/pack.json: \"mode\" must be \"auto\" or \"bank\"; read as \"auto\"");
    }
  }
  if (const JVal *n = j.value.get("name"); n && n->type == JVal::Str) {
    const std::string t = jsTrim(n->str);
    if (!t.empty()) out.name = jsSliceStart(t, 120);
  }
  return out;
}

struct Entry {
  const JVal *song = nullptr;  // `rest` is this object without its "id" and "bank" keys
  std::optional<double> schema;
  const JVal *bank = nullptr;  // a plain object, or null
};

/** server.js checkPatchEntry: the entry, or why it was skipped. */
std::optional<std::string> checkPatchEntry(const JVal &raw, Entry *e) {
  if (!raw.isPlainObj()) return std::string("not a song object");
  const JVal *song = nullptr;
  const JVal *bank = nullptr;
  bool bankSet = false;
  const JVal *kind = raw.get("kind");
  const bool kindIs = [&](const char *k) { return kind && kind->type == JVal::Str && kind->str == k; }("song");
  if (kindIs) {
    song = raw.get("song");
    const JVal *s = raw.get("schema");
    if (s && s->type == JVal::Num && std::isfinite(s->num)) e->schema = s->num;
    bank = raw.get("bank");
    bankSet = bank != nullptr;
  } else if ((kind && kind->type == JVal::Str && kind->str == "library") || raw.get("songs")) {
    return std::string("a whole library, not a song (export single songs, or put songs in an array)");
  } else {
    song = &raw;
  }
  const JVal *patch = song && song->isPlainObj() ? song->get("patch") : nullptr;
  if (!song || !song->isPlainObj() || !patch || !patch->isPlainObj()) {
    return std::string("no song in it (expected \"kind\": \"song\" and a \"song\" with a \"patch\")");
  }
  if (const JVal *slots = patch->get("slots")) {
    const long long n = slots->type == JVal::Arr ? static_cast<long long>(slots->arr.size()) : -1;
    if (n < 1 || n > static_cast<long long>(kMaxSlots)) {
      return "\"patch.slots\" must be a list of 1 to " + std::to_string(kMaxSlots) + " slots";
    }
  }
  if (const JVal *name = song->get("name"); name && name->type != JVal::Str)
    return std::string("\"name\" must be text");
  if (!bankSet) bank = song->get("bank");  // `if (bank === undefined) bank = ownBank`
  e->song = song;
  e->bank = bank && bank->isPlainObj() ? bank : nullptr;
  return std::nullopt;
}

/** JSON.stringify(rest) for `const { id, bank, ...rest } = song`. */
void stringifyRest(const JVal &song, std::string &out) {
  out.push_back('{');
  bool first = true;
  for (const auto &kv : song.obj) {
    if (kv.first == "id" || kv.first == "bank") continue;
    if (!first) out.push_back(',');
    first = false;
    jsonQuote(kv.first, out);
    out.push_back(':');
    jsonStringify(kv.second, out);
  }
  out.push_back('}');
}

/** JS truthiness of a JSON value. */
bool truthy(const JVal *v) {
  if (!v) return false;
  switch (v->type) {
    case JVal::Null:
      return false;
    case JVal::Bool:
      return v->b;
    case JVal::Num:
      return v->num != 0 && !std::isnan(v->num);
    case JVal::Str:
      return !v->str.empty();
    default:
      return true;
  }
}

/** server.js userRefsOf (on `rest`, which has the same `patch`). Property reads on a primitive give undefined. */
std::vector<std::string> userRefsOf(const JVal &song) {
  std::vector<std::string> out;
  const JVal *patch = song.get("patch");
  const JVal *slots = truthy(patch) ? patch->get("slots") : nullptr;
  if (!slots || slots->type != JVal::Arr) return out;
  for (const JVal &s : slots->arr) {
    if (!truthy(&s)) continue;
    const JVal *inst = s.get("instrument");
    if (!truthy(inst)) continue;
    const JVal *ref = inst->get("id");
    if (ref && ref->type == JVal::Str && ref->str.rfind("user:", 0) == 0) out.push_back(ref->str);
  }
  return out;
}

struct Pack {
  std::string slug, mode;
  std::optional<std::string> name;
  std::size_t songs = 0, files = 0;
};

std::string quoted(const std::string &s) {
  std::string o;
  jsonQuote(s, o);
  return o;
}

}  // namespace

std::string scanUserPatchesJson(const std::vector<std::string> &roots, const ScanOptions &o) {
  std::vector<std::string> errors;
  std::vector<std::string> patches;  // each one already JSON
  std::vector<Pack> packs;
  long long total = 0;
  for (const PackDir &p : listPackDirs(roots, errors)) {
    const std::vector<std::string> files = packSongFiles(p.dir);
    if (files.empty()) continue;
    if (p.skip) {
      errors.push_back(*p.skip);
      continue;
    }
    if (p.slug.find(':') != std::string::npos) {
      errors.push_back(p.slug + ": a pack folder name must not contain \":\"; skipped");
      continue;
    }
    if (jsLength(p.slug) > kSlugMax) {
      errors.push_back(jsSliceStart(p.slug, 40) + "\xE2\x80\xA6: a pack folder name must be at most " +
                       std::to_string(kSlugMax) + " characters; skipped");
      continue;
    }
    const PackMeta meta = readPackJson(p.dir, p.slug, errors);
    Pack pack{p.slug, meta.mode, meta.name, 0, 0};
    if (files.size() > kFilesMax) {
      errors.push_back(p.slug + "/songs: more than " + std::to_string(kFilesMax) + " files; only the first " +
                       std::to_string(kFilesMax) + " are read");
    }
    for (std::size_t fi = 0; fi < files.size() && fi < kFilesMax; ++fi) {
      const std::string &file = files[fi];
      const std::string label = p.slug + "/songs/" + file;
      if (jsLength(file) > kFileNameMax) {
        errors.push_back(label + ": the file name must be at most " + std::to_string(kFileNameMax) +
                         " characters; skipped");
        continue;
      }
      if (patches.size() >= kSongsMax) {
        errors.push_back(label + ": more than " + std::to_string(kSongsMax) + " pack songs in all; skipped");
        break;
      }
      const std::string abs = join3(p.dir, "songs", file);
      std::string real, text;
      struct stat st;
      FsError err;
      std::optional<std::string> why;
      if (!fsRealpath(abs, &real, &err)) {
        why = err.message;
      } else if (!within(p.dir, real)) {
        why = "is a link to a file outside the pack";
      } else if (!fsStat(real, &st, &err)) {
        why = err.message;
      } else if (!S_ISREG(st.st_mode)) {
        continue;
      } else if (st.st_size > kFileMaxBytes) {
        why = "is larger than " + std::to_string(kFileMaxBytes / 1048576) + " MB";
      } else if (total + st.st_size > kTotalMaxBytes) {
        why = "the pack songs are too large in all";
      } else {
        total += st.st_size;
        if (!fsReadText(real, &text, &err)) why = err.message;
      }
      ParseResult json;
      if (!why) {
        json = jsonParse(text, kMaxDepth);
        if (!json.ok) why = "not valid JSON (" + json.error + ")";
      }
      if (why) {
        errors.push_back(label + ": " + *why + "; skipped");
        continue;
      }
      if (json.tooDeep) {
        errors.push_back(label + ": nested too deeply; skipped");
        continue;
      }
      const bool isArr = json.value.type == JVal::Arr;
      std::vector<const JVal *> list;
      if (isArr) {
        for (const JVal &v : json.value.arr) list.push_back(&v);
      } else {
        list.push_back(&json.value);
      }
      if (isArr && list.empty()) errors.push_back(label + ": the song list is empty");
      if (list.size() > kSongsPerFileMax) {
        errors.push_back(label + ": more than " + std::to_string(kSongsPerFileMax) + " songs; only the first " +
                         std::to_string(kSongsPerFileMax) + " are read");
      }
      const double mtime = jsRound(mtimeMs(st));
      std::size_t used = 0;
      for (std::size_t i = 0; i < list.size() && i < kSongsPerFileMax; ++i) {
        const std::string where = isArr ? label + " #" + std::to_string(i) : label;
        if (patches.size() >= kSongsMax) break;
        Entry e;
        if (auto bad = checkPatchEntry(*list[i], &e)) {
          errors.push_back(where + ": " + *bad + "; skipped");
          continue;
        }
        if (o.checkUserIds) {
          for (const std::string &ref : userRefsOf(*e.song)) {
            if (o.userIds.count(ref)) continue;
            errors.push_back(where + ": uses \"" + ref + "\", which no My Samples pack has; it will not sound");
          }
        }
        std::string songJson, bankJson;
        stringifyRest(*e.song, songJson);
        if (e.bank) jsonStringify(*e.bank, bankJson);
        const std::string schemaJson = e.schema ? jsNumberToString(*e.schema) : std::string();
        const std::string body =
            "[" + (e.schema ? schemaJson : "null") + "," + songJson + "," + (e.bank ? bankJson : "null") + "]";
        const std::string hash = sha1Hex(body).substr(0, 16);
        const std::string packId = p.slug + ":" + file + (isArr ? "#" + std::to_string(i) : "");
        std::string out = "{\"packId\":" + quoted(packId) + ",\"pack\":" + quoted(p.slug) +
                          ",\"file\":" + quoted(file) + ",\"n\":" + (isArr ? std::to_string(i) : "null") +
                          ",\"mtime\":" + jsNumberToString(mtime) + ",\"hash\":" + quoted(hash) +
                          ",\"mode\":" + quoted(meta.mode) + ",\"song\":" + songJson;
        if (e.schema) out += ",\"schema\":" + schemaJson;
        if (e.bank) out += ",\"bank\":" + bankJson;
        out.push_back('}');
        patches.push_back(std::move(out));
        used += 1;
      }
      pack.files += 1;
      pack.songs += used;
    }
    packs.push_back(std::move(pack));
  }
  std::string out = "{\"patches\":[";
  for (std::size_t i = 0; i < patches.size(); ++i) {
    if (i) out.push_back(',');
    out += patches[i];
  }
  out += "],\"packs\":[";
  for (std::size_t i = 0; i < packs.size(); ++i) {
    const Pack &k = packs[i];
    if (i) out.push_back(',');
    out += "{\"slug\":" + quoted(k.slug) + ",\"mode\":" + quoted(k.mode) + ",\"songs\":" + std::to_string(k.songs) +
           ",\"files\":" + std::to_string(k.files);
    if (k.name) out += ",\"name\":" + quoted(*k.name);
    out.push_back('}');
  }
  out += "],\"errors\":[";
  for (std::size_t i = 0; i < errors.size(); ++i) {
    if (i) out.push_back(',');
    jsonQuote(errors[i], out);
  }
  out += "]}";
  return out;
}

bool hasUserPatches(const std::vector<std::string> &roots) {
  std::vector<std::string> ignored;
  for (const PackDir &p : listPackDirs(roots, ignored)) {
    if (!p.skip && !packSongFiles(p.dir).empty()) return true;
  }
  return false;
}

}  // namespace rig::hostkit
