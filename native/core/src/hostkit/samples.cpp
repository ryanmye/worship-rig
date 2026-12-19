// My Samples scanner (samples.h): server.js:271-433, line for line where it matters. POSIX file calls only (fs_node.h,
// Node's error texts); JS object semantics through js_json.h (key order of spreads and assignments, String()).
#include "samples.h"

#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

#include <atomic>
#include <cerrno>
#include <cmath>
#include <cstring>
#include <optional>
#include <unordered_set>

#include "fs_node.h"
#include "js_text.h"
#include "patches.h"  // kUserPacksMax, packsCapError

namespace rig::hostkit {

namespace {

std::string join3(const std::string &a, const std::string &b, const std::string &c) {
  return jsPathJoin(jsPathJoin(a, b), c);
}

/** JS truthiness of a JSON value (nullptr = undefined). */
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

/** `typeof v === 'object' && v !== null` */
bool isObjLike(const JVal *v) {
  return v && (v->type == JVal::Obj || v->type == JVal::Arr);
}

/** `x === undefined || x === null` */
bool nullish(const JVal *v) {
  return !v || v->type == JVal::Null;
}

/** Own property `key` of an object or array (an array has its indices and nothing else a JSON key can name). */
const JVal *prop(const JVal *v, const std::string &key) {
  if (!v) return nullptr;
  if (v->type == JVal::Obj) return v->get(key);
  return nullptr;  // array indices are never read by key here; strings / numbers have no JSON-named own keys
}

/** Object.entries(v) for an object or array: [key, value] in JS order. */
std::vector<std::pair<std::string, const JVal *>> entries(const JVal &v) {
  std::vector<std::pair<std::string, const JVal *>> out;
  if (v.type == JVal::Obj) {
    for (const auto &kv : v.obj) out.emplace_back(kv.first, &kv.second);
  } else if (v.type == JVal::Arr) {
    for (std::size_t i = 0; i < v.arr.size(); ++i) out.emplace_back(std::to_string(i), &v.arr[i]);
  }
  return out;
}

/** `{...v}` of an object or array (CreateDataProperty: "__proto__" is an ordinary key here). */
JVal spread(const JVal &v) {
  JVal o;
  o.type = JVal::Obj;
  for (auto &[k, x] : entries(v)) o.obj.push_back(JMember{k, *x});
  return o;
}

/** A WTF-8 lone surrogate (only a "\udXXX" escape makes one): encodeURIComponent would throw on it. */
bool hasLoneSurrogate(const std::string &s) {
  for (std::size_t i = 0; i + 1 < s.size(); ++i) {
    if (static_cast<unsigned char>(s[i]) == 0xED && static_cast<unsigned char>(s[i + 1]) >= 0xA0) return true;
  }
  return false;
}

bool asciiAlpha(char c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
}
bool asciiDigit(char c) {
  return c >= '0' && c <= '9';
}

/** server.js safeRel: a manifest-relative path that stays inside its pack, or nullopt. (Lone surrogates: samples.h) */
std::optional<std::string> safeRel(const JVal *rel) {
  if (!rel || rel->type != JVal::Str) return std::nullopt;
  const std::string &s = rel->str;
  if (s.find('\0') != std::string::npos || s.find('\\') != std::string::npos) return std::nullopt;
  // /^[a-z][a-z0-9+.-]*:/i
  if (!s.empty() && asciiAlpha(s[0])) {
    std::size_t i = 1;
    while (i < s.size() && (asciiAlpha(s[i]) || asciiDigit(s[i]) || s[i] == '+' || s[i] == '.' || s[i] == '-')) ++i;
    if (i < s.size() && s[i] == ':') return std::nullopt;
  }
  if (!s.empty() && s[0] == '/') return std::nullopt;
  if (hasLoneSurrogate(s)) return std::nullopt;  // samples.h: server.js's encodeRel would throw
  std::string out;
  std::size_t i = 0;
  while (i <= s.size()) {
    std::size_t j = s.find('/', i);
    if (j == std::string::npos) j = s.size();
    const std::string seg = s.substr(i, j - i);
    if (seg == "..") return std::nullopt;
    if (!seg.empty() && seg != ".") {
      if (!out.empty()) out.push_back('/');
      out += seg;
    }
    i = j + 1;
  }
  return out;
}

/** /^[a-z0-9]{1,5}$/i */
bool safeExtText(const std::string &s) {
  if (s.empty() || s.size() > 5) return false;
  for (char c : s) {
    if (!asciiAlpha(c) && !asciiDigit(c)) return false;
  }
  return true;
}

/** server.js safeExt (S5) */
bool safeExt(const JVal *e) {
  if (nullish(e)) return true;
  return e->type == JVal::Str && (e->str.empty() || safeExtText(e->str));
}

/** /^[A-G][#b]?-?\d$/ */
bool safeNoteName(const std::string &s) {
  std::size_t i = 0;
  if (i >= s.size() || s[i] < 'A' || s[i] > 'G') return false;
  ++i;
  if (i < s.size() && (s[i] == '#' || s[i] == 'b')) ++i;
  if (i < s.size() && s[i] == '-') ++i;
  if (i >= s.size() || !asciiDigit(s[i])) return false;
  return i + 1 == s.size();
}

/** server.js safeNotes (S5) */
bool safeNotes(const JVal *n) {
  if (!n || n->type != JVal::Arr) return false;
  for (const JVal &x : n->arr) {
    const bool name = x.type == JVal::Str && safeNoteName(x.str);
    const bool midi = x.type == JVal::Num && std::isfinite(x.num) && std::floor(x.num) == x.num && x.num >= 0 &&
                      x.num <= 127;
    if (!name && !midi) return false;
  }
  return true;
}

JVal str(const std::string &s) {
  JVal v;
  v.type = JVal::Str;
  v.str = s;
  return v;
}

/** server.js rewriteUserInstrument, with `join(rel)` = `<dir>/<rel>` (the pack's real folder) instead of a URL. */
std::optional<JVal> rewriteUserInstrument(const JVal &inst, const std::string &dir, std::vector<std::string> &errors) {
  const JVal *id = prop(&inst, "id");
  const JVal *layersV = prop(&inst, "layers");
  if (inst.type != JVal::Obj || !id || id->type != JVal::Str || id->str.empty() || !layersV ||
      layersV->type != JVal::Arr) {
    return std::nullopt;
  }
  if (!safeExt(prop(&inst, "ext")) || !safeExt(prop(&inst, "format"))) {
    errors.push_back("instrument \"" + id->str +
                     "\": \"ext\"/\"format\" must be a plain file extension such as \"wav\"; skipped");
    return std::nullopt;
  }
  const JVal *instNotes = prop(&inst, "notes");
  const bool instNotesOk = !instNotes || safeNotes(instNotes);
  auto join = [&](const std::string &rel) { return rel.empty() ? dir : dir + "/" + rel; };
  JVal layers;
  layers.type = JVal::Arr;
  for (std::size_t i = 0; i < layersV->arr.size(); ++i) {
    const JVal &L = layersV->arr[i];
    if (!isObjLike(&L)) continue;
    JVal out = spread(L);
    const JVal *files = prop(&L, "files");
    const bool usesNotes = !isObjLike(files);
    const JVal *lnotes = prop(&L, "notes");
    const bool notesOk = lnotes ? safeNotes(lnotes) : instNotesOk;
    if (!safeExt(prop(&L, "ext")) || (usesNotes && !notesOk)) {
      errors.push_back("instrument \"" + id->str + "\" layer " + std::to_string(i + 1) +
                       ": \"ext\" must be a plain file extension and \"notes\" note names (C4, Db4) or MIDI numbers; "
                       "layer skipped");
      continue;
    }
    if (!usesNotes) {
      JVal map;
      map.type = JVal::Obj;
      for (auto &[note, rel] : entries(*files)) {
        const std::optional<std::string> r = safeRel(rel);
        // `files[note] = …` on a plain object: "__proto__" is the prototype setter, which ignores a string
        if (r && !r->empty() && note != "__proto__") jsObjSet(map, note, str(join(*r)));
      }
      if (map.obj.empty()) continue;
      jsObjOrder(map);
      jsObjSet(out, "files", std::move(map));
    } else {
      const JVal *d = prop(&L, "dir");
      if (nullish(d)) d = prop(&inst, "dir");
      if (nullish(d)) d = id;  // L.dir ?? inst.dir ?? inst.id
      const std::optional<std::string> r = safeRel(d);
      if (!r) continue;
      jsObjSet(out, "dir", str(join(*r)));
    }
    layers.arr.push_back(std::move(out));
  }
  if (layers.arr.empty()) return std::nullopt;
  // const { dir, ...rest } = inst; if (!instNotesOk) delete rest.notes; return { ...rest, layers };
  JVal rest;
  rest.type = JVal::Obj;
  for (const auto &kv : inst.obj) {
    if (kv.first == "dir" || (!instNotesOk && kv.first == "notes")) continue;
    rest.obj.push_back(kv);
  }
  jsObjSet(rest, "layers", std::move(layers));
  return rest;
}

std::string quoted(const std::string &s) {
  std::string o;
  jsonQuote(s, o);
  return o;
}

void stringList(const std::vector<std::string> &v, std::string &out) {
  out.push_back('[');
  for (std::size_t i = 0; i < v.size(); ++i) {
    if (i) out.push_back(',');
    jsonQuote(v[i], out);
  }
  out.push_back(']');
}

void instrumentList(const SampleScan &s, std::string &out) {
  out.push_back('[');
  for (std::size_t i = 0; i < s.instruments.size(); ++i) {
    if (i) out.push_back(',');
    jsonStringify(s.instruments[i], out);
  }
  out.push_back(']');
}

}  // namespace

SampleScan scanUserSamples(const std::vector<std::string> &roots) {
  SampleScan s;
  std::unordered_set<std::string> ids, slugs;
  bool capped = false;
  for (const std::string &root : roots) {
    std::string rootReal;
    struct stat st;
    if (!fsRealpath(root, &rootReal, nullptr) || !fsStat(rootReal, &st, nullptr) || !S_ISDIR(st.st_mode)) continue;
    std::vector<Dirent> list;
    FsError err;
    if (!fsReaddir(rootReal, &list, &err)) {
      s.errors.push_back(root + ": " + err.message);
      continue;
    }
    localeSort(list, [](const Dirent &e) -> const std::string & { return e.name; });
    for (const Dirent &e : list) {
      if (capped) break;
      if (e.name.rfind('.', 0) == 0 || !(e.isDir || e.isLink)) continue;
      if (s.packs.size() >= kUserPacksMax) {
        capped = true;
        s.errors.push_back(packsCapError(root, e.name));
        break;
      }
      const std::string &slug = e.name;
      if (slugs.count(slug)) {
        s.errors.push_back(jsPathJoin(root, slug) + ": a pack named \"" + slug +
                           "\" was already found in an earlier folder; skipped");
        continue;
      }
      std::string dir;
      struct stat ds;
      if (!fsRealpath(jsPathJoin(rootReal, slug), &dir, nullptr) || !fsStat(dir, &ds, nullptr) ||
          !S_ISDIR(ds.st_mode)) {
        continue;
      }
      if (!within(rootReal, dir)) {
        s.errors.push_back(jsPathJoin(root, slug) + ": is a link to a folder outside My Samples (" + dir +
                           "); skipped. Move the folder here instead.");
        continue;
      }
      const std::string label = join3(root, slug, "manifest.json");
      const std::string mf = jsPathJoin(dir, "manifest.json");
      std::string text;
      struct stat ms;
      if (!fsStat(mf, &ms, &err)) {
        if (!err.enoent) s.errors.push_back(label + ": " + err.message);
        continue;
      }
      if (ms.st_size > kUserManifestMaxBytes) {
        s.errors.push_back(label + ": manifest.json is too large");
        continue;
      }
      if (!fsReadText(mf, &text, &err)) {
        if (!err.enoent) s.errors.push_back(label + ": " + err.message);
        continue;
      }
      const ParseResult json = jsonParse(text, kManifestMaxDepth);
      if (!json.ok) {
        s.errors.push_back(label + ": " + json.error);
        continue;
      }
      // the engine's normalizeManifest forms: a top-level array, {instruments:[…]}, or {instruments:{id:{…}}}
      std::vector<JVal> owned;  // the object-map form builds its entries
      std::vector<const JVal *> items;
      const JVal &j = json.value;
      const JVal *instruments = prop(&j, "instruments");
      bool found = true;
      if (j.type == JVal::Arr) {
        for (const JVal &v : j.arr) items.push_back(&v);
      } else if (instruments && instruments->type == JVal::Arr) {
        for (const JVal &v : instruments->arr) items.push_back(&v);
      } else if (instruments && instruments->type == JVal::Obj) {
        owned.reserve(instruments->obj.size());
        for (const auto &kv : instruments->obj) {
          JVal o;  // v && typeof v === 'object' ? { id, ...v } : null
          if (isObjLike(&kv.second)) {
            o.type = JVal::Obj;
            o.obj.push_back(JMember{"id", str(kv.first)});
            for (auto &[k, x] : entries(kv.second)) jsObjSet(o, k, *x);
            jsObjOrder(o);
          }
          owned.push_back(std::move(o));
        }
        for (const JVal &v : owned) items.push_back(&v);
      } else {
        found = false;
      }
      if (!found) {
        s.errors.push_back(label + ": no instrument list (expected \"instruments\": [...]); skipped");
        continue;
      }
      if (items.empty()) s.errors.push_back(label + ": the instrument list is empty");
      std::size_t count = 0;
      for (const JVal *inst : items) {
        std::vector<std::string> why;
        std::optional<JVal> r = rewriteUserInstrument(*inst, dir, why);
        for (const std::string &w : why) s.errors.push_back(slug + ": " + w);
        if (!r && !why.empty()) continue;
        if (!r) {
          const JVal *iid = inst->type == JVal::Obj ? inst->get("id") : nullptr;
          s.errors.push_back(slug + ": instrument " + (truthy(iid) ? "\"" + jsToString(*iid) + "\"" : "(no id)") +
                             " has no usable layers; skipped");
          continue;
        }
        const std::string rid = r->get("id")->str;
        if (ids.count(rid)) {
          s.errors.push_back(slug + ": instrument id \"" + rid + "\" is already used by another pack; skipped");
          continue;
        }
        ids.insert(rid);
        jsObjSet(*r, "pack", str(slug));
        s.instruments.push_back(std::move(*r));
        count += 1;
      }
      slugs.insert(slug);
      s.packs.push_back(SamplePack{slug, dir, rootReal, count});
    }
  }
  return s;
}

std::string sampleScanRawJson(const SampleScan &s) {
  std::string out = "{\"instruments\":";
  instrumentList(s, out);
  out += ",\"packs\":[";
  for (std::size_t i = 0; i < s.packs.size(); ++i) {
    const SamplePack &p = s.packs[i];
    if (i) out.push_back(',');
    out += "[" + quoted(p.slug) + ",{\"dir\":" + quoted(p.dir) + ",\"root\":" + quoted(p.root) +
           ",\"count\":" + std::to_string(p.count) + "}]";
  }
  out += "],\"errors\":";
  stringList(s.errors, out);
  out.push_back('}');
  return out;
}

std::string userSamplesManifestJson(const SampleScan &s, const std::vector<std::string> &roots) {
  std::string out = R"({"app":"worship-rig","kind":"user-samples","instruments":)";
  instrumentList(s, out);
  out += ",\"roots\":";
  stringList(roots, out);
  out += ",\"packs\":[";
  for (std::size_t i = 0; i < s.packs.size(); ++i) {
    if (i) out.push_back(',');
    out += "{\"slug\":" + quoted(s.packs[i].slug) + ",\"count\":" + std::to_string(s.packs[i].count) + "}";
  }
  out += "],\"errors\":";
  stringList(s.errors, out);
  out.push_back('}');
  return out;
}

std::string userSamplesSummaryJson(const SampleScan &s, const std::vector<std::string> &roots) {
  std::string out = "{\"count\":" + std::to_string(s.instruments.size()) + ",\"instruments\":[";
  for (std::size_t i = 0; i < s.instruments.size(); ++i) {
    const JVal &inst = s.instruments[i];
    const JVal *id = inst.get("id");
    const JVal *name = inst.get("name");
    if (i) out.push_back(',');
    out += "{\"id\":";
    jsonStringify(*id, out);
    out += ",\"name\":";
    jsonStringify(truthy(name) ? *name : *id, out);  // i.name || i.id
    out += ",\"pack\":";
    jsonStringify(*inst.get("pack"), out);
    out.push_back('}');
  }
  out += "],\"packs\":[";
  for (std::size_t i = 0; i < s.packs.size(); ++i) {
    const SamplePack &p = s.packs[i];
    if (i) out.push_back(',');
    out += "{\"slug\":" + quoted(p.slug) + ",\"dir\":" + quoted(p.dir) + ",\"count\":" + std::to_string(p.count) + "}";
  }
  out += "],\"roots\":";
  stringList(roots, out);
  out += ",\"errors\":";
  stringList(s.errors, out);
  out.push_back('}');
  return out;
}

std::string userSamplesInfoJson(const SampleScan &s, const std::vector<std::string> &roots, const char *dir) {
  const std::string d = dir ? quoted(dir) : std::string("null");
  std::string out = "{\"enabled\":true,\"dir\":" + d + ",\"path\":" + d + ",\"roots\":";
  stringList(roots, out);
  out += ",\"count\":" + std::to_string(s.instruments.size()) + ",\"packs\":[";
  for (std::size_t i = 0; i < s.packs.size(); ++i) {
    if (i) out.push_back(',');
    out += "{\"slug\":" + quoted(s.packs[i].slug) + ",\"count\":" + std::to_string(s.packs[i].count) + "}";
  }
  out += "],\"errors\":";
  stringList(s.errors, out);
  out.push_back('}');
  return out;
}

std::vector<std::string> userSampleRefs(const SampleScan &s) {
  std::vector<std::string> out;
  for (const JVal &inst : s.instruments) out.push_back("user:" + inst.get("id")->str);
  return out;
}

std::string coreSafeJson(const std::string &json) {
  std::string out;
  out.reserve(json.size());
  for (std::size_t i = 0; i < json.size(); ++i) {
    const char c = json[i];
    if (c == '\\' && i + 1 < json.size()) {
      // an escape: \uD800-\uDFFF here is a lone surrogate (jsonQuote writes pairs as UTF-8, and lowercase hex)
      if (json[i + 1] == 'u' && i + 5 < json.size() && (json[i + 2] == 'd' || json[i + 2] == 'D')) {
        const char h = json[i + 3];
        if ((h >= '8' && h <= '9') || (h >= 'a' && h <= 'f') || (h >= 'A' && h <= 'F')) {
          out += "\\ufffd";
          i += 5;
          continue;
        }
      }
      out.push_back(c);
      out.push_back(json[++i]);  // the escaped character, so "\\\\udc00" is never read as an escape
      continue;
    }
    out.push_back(c);
  }
  return out;
}

std::optional<std::string> safeRelPath(const JVal *rel) {
  return safeRel(rel);
}

bool writeFileAtomic(const std::string &path, const std::string &data, std::string *err) {
  auto fail = [&](const std::string &what) {
    if (err) *err = what + ": " + std::strerror(errno);
    return false;
  };
  const std::size_t slash = path.find_last_of('/');
  if (slash != std::string::npos && slash > 0) {  // mkdir -p of the parent
    const std::string parent = path.substr(0, slash);
    for (std::size_t i = 1; i <= parent.size(); ++i) {
      if (i == parent.size() || parent[i] == '/') {
        const std::string p = parent.substr(0, i);
        if (::mkdir(p.c_str(), 0755) != 0 && errno != EEXIST) return fail("mkdir " + p);
      }
    }
  }
  static std::atomic<unsigned> seq{0};  // two writers in one process (the shell's queue, devhost's threads) never share
  const std::string tmp = path + ".tmp-" + std::to_string(::getpid()) + "-" + std::to_string(seq++);
  const int fd = ::open(tmp.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
  if (fd < 0) return fail("open " + tmp);
  std::size_t done = 0;
  while (done < data.size()) {
    const ssize_t n = ::write(fd, data.data() + done, data.size() - done);
    if (n < 0) {
      if (errno == EINTR) continue;
      const int e = errno;
      ::close(fd);
      ::unlink(tmp.c_str());
      errno = e;
      return fail("write " + tmp);
    }
    done += static_cast<std::size_t>(n);
  }
  if (::close(fd) != 0) {
    const int e = errno;
    ::unlink(tmp.c_str());
    errno = e;
    return fail("close " + tmp);
  }
  if (::rename(tmp.c_str(), path.c_str()) != 0) {
    const int e = errno;
    ::unlink(tmp.c_str());
    errno = e;
    return fail("rename " + path);
  }
  return true;
}

}  // namespace rig::hostkit
