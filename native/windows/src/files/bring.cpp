#include "bring.h"

#include <rig/rig_hostkit.h>

#include <algorithm>
#include <map>
#include <set>

#include "disk.h"
#include "pack.h"
#include "zip.h"

namespace rigwin::bring {

using rigplug::J;
namespace disk = rigplug::disk;
namespace zip = rigplug::zip;
namespace pack = rigplug::pack;

namespace {

constexpr std::size_t kFiles = 20000;
constexpr std::int64_t kFile = 512ll << 20, kAll = 16ll << 30;
constexpr int kDeep = 8;
constexpr const char *kCancelled = "Worship Rig was closing";

std::string lower(std::string s) {
  for (char &c : s) c = c >= 'A' && c <= 'Z' ? static_cast<char>(c + 32) : c;
  return s;
}
std::string leaf(const std::string &rel) { return rel.substr(rel.rfind('/') + 1); }
std::string ext(const std::string &rel) {
  const std::string n = leaf(rel);
  const std::size_t dot = n.rfind('.');
  return dot == std::string::npos ? "" : lower(n.substr(dot + 1));
}
bool sound(const std::string &rel) {
  static const std::set<std::string> kinds = {"wav", "aif", "aiff", "aifc", "flac", "m4a", "aac", "mp4", "mp3", "caf", "ogg", "opus"};
  return kinds.contains(ext(rel));
}
/** What a pack is made of: sounds, its lists and songs, notes and licences. No program ever comes along. */
bool taken(const std::string &rel) {
  static const std::set<std::string> kinds = {"json", "txt", "md"};
  return sound(rel) || kinds.contains(ext(rel)) || lower(leaf(rel)) == "license" || lower(leaf(rel)) == "licence";
}
bool passedOver(const std::string &name) {
  const std::string l = lower(name);
  return name.empty() || name[0] == '.' || l == "__macosx" || l == "thumbs.db" || l == "desktop.ini";
}

struct Tree {
  std::vector<std::pair<std::string, std::int64_t>> files;  // '/' between the parts
  std::string why;
};

/** The files under a folder, never through a link. */
Tree walk(const fs::path &base, const std::atomic<bool> &stop) {
  Tree t;
  std::vector<std::pair<std::string, int>> todo = {{"", 0}};
  while (!todo.empty() && t.why.empty()) {
    const auto [at, deep] = todo.back();
    todo.pop_back();
    const auto names = disk::names(at.empty() ? base : disk::join(base, at));
    if (!names) {
      if (at.empty()) t.why = "Windows can’t read that folder";
      continue;
    }
    for (const std::string &n : *names) {
      if (stop) return {{}, kCancelled};
      if (passedOver(n)) continue;
      const std::string rel = at.empty() ? n : at + "/" + n;
      const disk::Entry e = disk::look(disk::join(base, rel));
      if (e.dir && deep < kDeep) todo.push_back({rel, deep + 1});
      if (!e.file) continue;
      if (e.away && taken(rel)) t.why = "some of its files are only in the cloud. Have your sync program keep the folder on this PC first";
      t.files.push_back({rel, e.size});
      if (t.files.size() > kFiles) t.why = "it holds more than " + std::to_string(kFiles) + " files";
    }
  }
  std::sort(t.files.begin(), t.files.end());
  return t;
}

Tree listed(const fs::path &file) {
  Tree t;
  const auto items = zip::scan(file, {kFiles, kAll, kFile, true});
  if (!items) {
    t.why = "that zip can’t be read here: " + items.error().message + ". Unpack it in Explorer (right-click, Extract All) and add the folder";
    return t;
  }
  for (const zip::Item &i : *items)
    if (!passedOver(leaf(i.name))) t.files.push_back({i.name, i.size});
  std::sort(t.files.begin(), t.files.end());
  return t;
}

/** The folders that are packs, by what lies in them, at most two folders down: "" is the top. Nothing inside a pack is one. */
std::vector<std::string> packsIn(const Tree &t) {
  std::set<std::string> found;
  for (const auto &[rel, size] : t.files) {
    std::string dir;
    const std::size_t cut = rel.rfind('/');
    const std::string up = cut == std::string::npos ? "" : rel.substr(0, cut);
    if (leaf(rel) == "manifest.json" || leaf(rel) == "pack.json") dir = up;
    else if (ext(rel) == "json" && leaf(up) == "songs") dir = up == "songs" ? "" : up.substr(0, up.size() - 6);
    else continue;
    if (std::count(dir.begin(), dir.end(), '/') < 2) found.insert(dir);
  }
  std::vector<std::string> out;
  for (const std::string &d : found)
    if (std::none_of(found.begin(), found.end(), [&](const std::string &o) { return o != d && (o.empty() || d.starts_with(o + "/")); })) out.push_back(d);
  return out;
}

/** The name as Windows can hold it. */
std::string folderName(std::string n) {
  for (char &c : n) c = static_cast<unsigned char>(c) < 0x20 || std::string_view("<>:\"/\\|?*").find(c) != std::string_view::npos ? '-' : c;
  while (!n.empty() && (n.back() == '.' || n.back() == ' ')) n.pop_back();
  while (!n.empty() && (n.front() == '.' || n.front() == ' ')) n.erase(0, 1);
  if (n.empty()) n = "Sounds";
  return zip::plainName(n) ? n : "Sounds " + n;
}

J ask(char *(*f)(const char *), const fs::path &root) {
  char *raw = f(J::arr({disk::utf8(root)}).dump().c_str());
  const J out = raw ? J::parse(raw).value_or(J()) : J();
  rig_hostkit_free(raw);
  return out;
}

bool sameAs(const fs::path &there, const fs::path &fresh, const std::atomic<bool> &stop) {
  const Tree a = walk(there, stop), b = walk(fresh, stop);
  if (!a.why.empty() || !b.why.empty() || a.files != b.files) return false;
  for (const auto &[rel, size] : a.files) {
    if (stop) return false;
    // the names and lengths of every sound, and every list to the letter
    if (!sound(rel) && disk::hash(there, rel, kFile) != disk::hash(fresh, rel, kFile)) return false;
  }
  return true;
}

std::string many(std::size_t n, const std::string &one) { return std::to_string(n) + " " + one + (n == 1 ? "" : "s"); }

}  // namespace

Seen look(const fs::path &picked, const fs::path &samples, const std::atomic<bool> &stop) {
  Seen s;
  std::error_code ec;
  const fs::path real = fs::canonical(picked, ec);  // what was picked may itself be a link
  const disk::Entry e = ec ? disk::Entry() : disk::look(real);
  if (!e.dir && !e.file) {
    s.why = "it is no longer there";
    return s;
  }
  const bool zipped = e.file;
  if (zipped && ext(disk::utf8(real.filename())) != "zip") {
    s.why = "that is neither a folder nor a zip";
    return s;
  }
  if (e.dir) {
    const fs::path home = fs::weakly_canonical(samples, ec);
    for (fs::path up = real; !ec; up = up.parent_path()) {
      if (up == home) {
        s.why = "it is in My Samples already. Rescan finds what is new there";
        return s;
      }
      if (up == up.parent_path()) break;
    }
  }
  const Tree t = zipped ? listed(real) : walk(real, stop);
  if (!t.why.empty()) {
    s.why = t.why;
    return s;
  }
  const std::string own = disk::utf8(zipped ? real.stem() : real.filename());
  for (const std::string &dir : packsIn(t)) {
    Pack p;
    p.name = folderName(dir.empty() ? own : leaf(dir));
    p.from = zipped ? real : dir.empty() ? real : disk::join(real, dir);
    p.zipped = zipped;
    p.inside = zipped && !dir.empty() ? dir + "/" : "";
    const std::string under = dir.empty() ? "" : dir + "/";
    for (const auto &[rel, size] : t.files) {
      if (!rel.starts_with(under)) continue;
      const std::string r = rel.substr(under.size());
      if (!taken(r)) {
        ++p.left;
        continue;
      }
      p.files.push_back(r);
      p.bytes += size;
      if (size > kFile) s.why = "“" + rel + "” is larger than " + std::to_string(kFile >> 20) + " MB";
    }
    s.packs.push_back(std::move(p));
  }
  if (!s.why.empty()) s.packs.clear();
  if (s.packs.empty() && s.why.empty()) {
    const bool some = std::any_of(t.files.begin(), t.files.end(), [](const auto &f) { return sound(f.first); });
    s.pads = some && !zipped;
    if (!s.pads)
      s.why = some ? "it holds sounds but no manifest.json, which says how they make an instrument"
                   : "there is no sound pack in it (a folder with a manifest.json and its sounds)";
  }
  return s;
}

Did put(const Pack &p, const fs::path &samples, const Tools &t, const std::atomic<bool> &stop) {
  Did d;
  d.name = p.name;
  d.left = p.left;
  const auto no = [&](const std::string &why) {
    d.how = Did::refused;
    d.why = why;
    return d;
  };
  if (!p.zipped) {
    // a plugin is a folder with a manifest.json too
    const auto m = disk::read(p.from, "manifest.json", 1 << 20);
    const auto j = m ? J::parse(*m) : std::nullopt;
    if (j && j->isObj() && !j->has("instruments") && j->has("api")) return no("that is a plugin: add it in Settings › Plugins");
  }
  const auto work = pack::makeWork(samples);
  if (!work) return no("My Samples can’t be written to");
  struct Tidy {
    fs::path w;
    ~Tidy() { disk::remove(w); }
  } tidy{*work};
  if (const std::string why = pack::room(p.bytes, disk::freeBytes(samples)); !why.empty()) return no(why);

  // ---- copied
  const fs::path all = *work / "new", dir = all / disk::path(p.name);
  if (p.zipped) {
    auto items = zip::scan(p.from, {kFiles, kAll, kFile, true});
    if (!items) return no(items.error().message);
    const std::set<std::string> want(p.files.begin(), p.files.end());
    std::vector<zip::Item> mine;
    for (const zip::Item &i : *items)
      if (i.name.starts_with(p.inside) && want.contains(i.name.substr(p.inside.size()))) mine.push_back(i);
    const fs::path out = *work / "unzipped";
    for (const zip::Item &i : mine) {
      if (stop) return no(kCancelled);
      if (const std::string why = zip::unpack(p.from, {i}, out); !why.empty()) return no(why);
    }
    std::error_code ec;
    fs::create_directories(disk::deep(all), ec);
    const fs::path at = p.inside.empty() ? out : disk::join(out, p.inside.substr(0, p.inside.size() - 1));
    if (const std::string why = disk::move(at, dir); !why.empty()) return no("it could not be unpacked: " + why);
  } else {
    for (const std::string &rel : p.files) {
      if (stop) return no(kCancelled);
      const auto data = disk::read(p.from, rel, kFile);
      if (!data) return no("“" + rel + "” can’t be read");
      if (const std::string why = disk::writeNew(disk::join(dir, rel), *data); !why.empty()) return no("“" + rel + "” could not be copied: " + why);
    }
  }

  // ---- read as My Samples will
  const J got = ask(rig_hostkit_user_samples_manifest_json, all);
  d.sounds = static_cast<int>(got["instruments"].size());
  d.songs = rig_hostkit_has_patches(J::arr({disk::utf8(all)}).dump().c_str()) == 1;
  if (!d.sounds && !d.songs) {
    std::string first = got["errors"].size() ? got["errors"].at(0).str() : "";
    if (const std::size_t at = first.find("manifest.json: "); at != std::string::npos) first.erase(0, at);
    return no(first.empty() ? "there is no sound in it that Worship Rig can read" : "its list can’t be used (" + first + ")");
  }
  const auto here = [](const J &layer) {
    for (const J::Field &f : layer["files"].fields())
      if (!disk::look(disk::path(f.second.str())).file) return false;
    return layer["files"].size() || !disk::names(disk::path(layer["dir"].str())).value_or(std::vector<std::string>()).empty();
  };
  for (const J &i : got["instruments"].items())
    for (const J &l : i["layers"].items())
      if (!here(l)) return no("sound files that its list names are missing. Take the whole folder");

  // ---- in its place
  const fs::path to = samples / disk::path(p.name);
  const bool there = disk::look(to).there;
  if (there && sameAs(to, dir, stop)) {
    d.how = Did::same;
    return d;
  }
  const J mine = ask(rig_hostkit_user_samples_manifest_json, samples);
  std::set<std::string> others;
  for (const J &i : mine["instruments"].items())
    if (i["pack"].str() != p.name) others.insert(i["id"].str());
  for (const J &i : got["instruments"].items()) d.hidden += others.contains(i["id"].str());
  if (d.sounds && d.hidden == d.sounds && !d.songs) return no("My Samples has " + std::string(d.sounds == 1 ? "this sound" : "these sounds") + " already, in another folder");
  if (there) {
    if (!t.replace || !t.replace(p.name)) {
      d.how = Did::kept;
      return d;
    }
    if (stop) return no(kCancelled);
    if (const std::string why = t.recycle ? t.recycle(to) : "there is no Recycle Bin"; !why.empty()) return no("the folder that is there stayed: " + why);
  }
  if (const std::string why = disk::move(dir, to); !why.empty())
    return no("it could not be put in My Samples: " + why + (there ? ". The one before is in the Recycle Bin" : ""));
  d.how = there ? Did::replaced : Did::added;
  return d;
}

std::string said(const std::vector<Did> &all) {
  std::string s;
  const auto add = [&s](const std::string &x) { s += (s.empty() ? "" : " ") + x; };
  const auto what = [](int sounds, bool songs) {
    return sounds ? many(static_cast<std::size_t>(sounds), "sound") + (songs ? " and songs" : "") : std::string("songs");
  };
  std::vector<const Did *> in;
  for (const Did &d : all)
    if (d.how == Did::added || d.how == Did::replaced) in.push_back(&d);
  if (in.size() == 1) {
    add("“" + in[0]->name + "” is in My Samples: " + what(in[0]->sounds, in[0]->songs) + "." + (in[0]->how == Did::replaced ? " The one before is in the Recycle Bin." : ""));
  } else if (in.size() > 1) {
    int sounds = 0;
    bool songs = false;
    for (const Did *d : in) sounds += d->sounds, songs = songs || d->songs;
    add(many(in.size(), "pack") + " are in My Samples: " + what(sounds, songs) + ".");
  }
  int hidden = 0, left = 0;
  for (const Did *d : in) hidden += d->hidden, left += d->left;
  if (hidden) add(many(static_cast<std::size_t>(hidden), "sound") + (hidden == 1 ? " doesn’t" : " don’t") + " show, because another pack has the same.");
  if (left) add(many(static_cast<std::size_t>(left), "other file") + " in it " + (left == 1 ? "was" : "were") + " not copied.");
  std::size_t same = 0, more = 0;
  for (const Did &d : all) same += d.how == Did::same;
  if (same == 1) add("“" + std::find_if(all.begin(), all.end(), [](const Did &d) { return d.how == Did::same; })->name + "” is in My Samples already.");
  else if (same) add(many(same, "pack") + " are in My Samples already.");
  for (const Did &d : all) {
    if (d.how == Did::kept) add("“" + d.name + "” was left as it is.");
    if (d.how != Did::refused) continue;
    if (++more <= 3) add("“" + d.name + "” was not added: " + d.why + ".");
  }
  if (more > 3) add(std::to_string(more - 3) + " more were not added.");
  return s;
}

}  // namespace rigwin::bring
