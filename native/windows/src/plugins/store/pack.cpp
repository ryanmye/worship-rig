#include "pack.h"

#include <algorithm>
#include <cmath>
#include <set>

#include "files.h"
#include "sha256.h"
#include "signing.h"
#include "zip.h"

namespace rigplug::pack {
namespace {

constexpr const char *kWork = ".rig-pack-";

/** Explorer's and Finder's own: they come by themselves and say nothing about who changed what. */
bool mine(const std::string &rel) {
  const std::string name = rel.substr(rel.rfind('/') + 1);
  return name != "desktop.ini" && name != "Thumbs.db" && name != "Icon\r";
}

Error bad(std::string code, std::string m) { return {std::move(code), std::move(m)}; }

/** The last look before it goes in place: the very files that were signed. */
Result<Ready> finish(const fs::path &dir, const PackSpec &spec) {
  std::optional<Files> f = contents(dir);
  if (!f || digest(*f) != spec.files || !f->contains("manifest.json"))
    return bad("checksum", "its files aren’t what was signed, so it was thrown away");
  return Ready{dir, std::move(*f)};
}

}  // namespace

std::string Record::json() const {
  J f = J::obj();
  for (const auto &[k, v] : files) f.set(k, J::arr({v.size, std::to_string(v.mtime), v.sha}));
  return J::obj({{"name", name}, {"version", version}, {"digest", digest}, {"dir", disk::utf8(dir)}, {"files", f}}).dump();
}

std::optional<Record> Record::parse(std::string_view s) {
  const std::optional<J> o = J::parse(s);
  if (!o || (*o)["dir"].str().empty() || (*o)["digest"].str().empty() || !(*o)["files"].isObj()) return std::nullopt;
  Record r{(*o)["name"].str(), (*o)["version"].str(), (*o)["digest"].str(), disk::path((*o)["dir"].str()), {}};
  for (const J::Field &f : (*o)["files"].fields()) {
    const std::string &t = f.second.at(1).str();
    if (t.empty() || t.size() > 19 || t.find_first_not_of("-0123456789") != std::string::npos) return std::nullopt;
    r.files[f.first] = {f.second.at(0).whole(), std::stoll(t), f.second.at(2).str()};
  }
  return r;
}

std::string digest(const Files &files) {
  J f = J::obj();
  for (const auto &[k, v] : files) f.set(k, v.sha);
  return sha256(canonicalJson(f).value_or(""));
}

bool allowed(const std::string &rel) {
  static const std::set<std::string> kinds = {"wav", "flac", "m4a", "aac", "mp3", "caf", "aif", "aiff", "json", "md", "txt"};
  const std::string low = lower(rel);
  const std::size_t dot = low.rfind('.');
  if (dot == std::string::npos || low.find('/', dot) != std::string::npos || !kinds.contains(low.substr(dot + 1))) return false;
  return !low.starts_with("songs/") && low != "pack.json";
}

std::optional<Files> contents(const fs::path &dir, const Files &known) {
  const std::optional<files::Look> l = files::lookAt(dir, kFilesMax * 2);
  if (!l || !l->waiting.empty()) return std::nullopt;
  Files out;
  for (const auto &[rel, e] : l->files) {
    if (!mine(rel)) continue;
    const auto k = known.find(rel);
    if (k != known.end() && k->second.size == e.size && k->second.mtime == e.mtime) {
      out[rel] = k->second;
      continue;
    }
    // a name no pack has: a hash that is nobody's
    out[rel] = {e.size, e.mtime, validRelativePath(rel) ? disk::hash(dir, rel, kFileMax).value_or("-") : "-"};
  }
  return out;
}

Look look(const fs::path &dir, const PackSpec &spec, const std::optional<Record> &record) {
  const disk::Entry e = disk::look(dir);
  if (!e.there) return {};
  if (!e.dir) return {Found::changed, std::nullopt};  // a link to a folder somewhere else is the user's arrangement
  const bool ours = record && record->dir == dir;
  const std::optional<Files> f = contents(dir, ours ? record->files : Files());
  if (!f) return {Found::changed, std::nullopt};
  if (f->empty()) return {Found::older, std::nullopt};  // an empty folder holds nothing of anybody's
  const std::string d = digest(*f);
  const auto rec = [&](const std::string &v) { return Record{spec.name, v, d, dir, *f}; };
  if (d == spec.files) return {Found::current, rec(spec.version)};
  if (ours && record->digest == d)
    return {compareVersions(record->version, spec.version) == 1 ? Found::current : Found::older, rec(record->version)};
  if (std::find(spec.earlier.begin(), spec.earlier.end(), d) != spec.earlier.end()) return {Found::older, rec("0.0.0")};
  return {Found::changed, std::nullopt};
}

bool untouched(const Record &r) {
  const std::optional<files::Look> l = files::lookAt(r.dir, kFilesMax * 2);
  if (!l || !l->waiting.empty()) return false;
  std::size_t n = 0;
  for (const auto &[rel, e] : l->files) {
    if (!mine(rel)) continue;
    const auto k = r.files.find(rel);
    if (k == r.files.end() || k->second.size != e.size || k->second.mtime != e.mtime) return false;
    ++n;
  }
  return n == r.files.size();
}

std::string room(std::int64_t need, std::int64_t freeNow) {
  if (freeNow < 0 || freeNow >= need + floor) return "";
  const auto mb = [](std::int64_t n) {
    return std::to_string(std::max<std::int64_t>(1, std::llround(static_cast<double>(n) / 1e6))) + " MB";
  };
  return "there isn’t enough room on the disk: it needs " + mb(need) + " and " + mb(floor) + " to spare, and " + mb(freeNow) +
         " are free";
}

Result<Ready> unpack(const fs::path &file, const PackSpec &spec, const fs::path &work) {
  const fs::path name = file.filename();
  if (disk::look(file).size != spec.size || disk::hash(file.parent_path(), disk::utf8(name), spec.size) != spec.sha256)
    return bad("checksum", "what came isn’t what was signed, so it was thrown away");
  const Result<std::vector<zip::Item>> items = zip::scan(file, {kFilesMax, kBytesMax, kFileMax});
  if (!items) return items.error();
  for (const zip::Item &i : *items)
    if (!i.name.starts_with(spec.name + "/") || !allowed(i.name.substr(spec.name.size() + 1)))
      return bad("invalid", "it holds " + i.name + ", which doesn’t belong in a folder of sounds");
  const fs::path out = work / "unzipped";
  if (const std::string why = zip::unpack(file, *items, out); !why.empty())
    return bad("failed", "it could not be unpacked: " + why);
  return finish(out / disk::path(spec.name), spec);
}

std::optional<Result<Ready>> copy(const fs::path &from, const PackSpec &spec, const fs::path &work) {
  const std::optional<Files> f = contents(from);
  if (!f || digest(*f) != spec.files) return std::nullopt;
  const fs::path to = work / "copy" / disk::path(spec.name);
  for (const auto &x : *f) {
    if (!allowed(x.first)) return bad("invalid", x.first + " doesn’t belong in a folder of sounds");
    const std::optional<std::string> d = disk::read(from, x.first, kFileMax);
    if (!d || !disk::writeNew(disk::join(to, x.first), *d).empty()) return bad("failed", x.first + " could not be copied");
  }
  return finish(to, spec);
}

std::optional<fs::path> makeWork(const fs::path &samples) {
  std::error_code ec;
  const fs::path s = disk::deep(samples), w = s / disk::path(kWork + disk::unique());
  fs::create_directories(s, ec);
  if (!fs::create_directory(w, ec) || ec) return std::nullopt;
  return w;
}

std::string place(const fs::path &from, const fs::path &to, const fs::path &work) {
  const fs::path old = work / disk::path("old-" + disk::unique()), aside = old / to.filename();  // `leftovers` knows it
  const bool there = disk::look(to).there;
  if (!disk::look(from).dir) return "the folder could not be put in My Samples: it is gone";
  if (there) {
    std::error_code ec;
    fs::create_directories(old, ec);
    if (const std::string why = disk::move(to, aside); !why.empty()) return "the old folder could not be moved: " + why;
  }
  const std::string why = disk::move(from, to);
  if (why.empty()) {
    if (there) disk::move(old, work / disk::path("done-" + disk::unique()));  // no longer one to bring back
    return "";
  }
  if (there) disk::move(aside, to);
  return "the folder could not be put in My Samples: " + why;
}

void leftovers(const fs::path &samples) {
  const fs::path s = disk::deep(samples);
  for (const std::string &n : disk::names(s).value_or(std::vector<std::string>())) {
    const std::string id = n.starts_with(kWork) ? n.substr(std::string_view(kWork).size()) : "";
    if (id.size() != 32 || id.find_first_not_of("0123456789abcdef") != std::string::npos) continue;
    const fs::path work = s / disk::path(n);
    // ended between the two moves of `place`: the old folder goes back
    for (const std::string &o : disk::names(work).value_or(std::vector<std::string>()))
      if (o.starts_with("old-"))
        for (const std::string &name : disk::names(work / disk::path(o)).value_or(std::vector<std::string>()))
          if (!disk::look(s / disk::path(name)).there) disk::move(work / disk::path(o) / disk::path(name), s / disk::path(name));
    disk::remove(work);
  }
}

Result<fs::path> pluginFolder(const fs::path &picked) {
  const auto kind = [](const fs::path &d) -> std::string {
    const std::optional<std::string> m = disk::read(d, "manifest.json", 1 << 20);
    const std::optional<J> o = m ? J::parse(*m) : std::nullopt;
    return !o ? "" : o->has("api") || o->has("kind") ? "plugin" : o->has("instruments") ? "sounds" : "";
  };
  if (disk::look(picked / "manifest.json").there) {
    if (kind(picked) != "sounds") return picked;
    return bad("invalid", "that is a folder of sounds. Choose the plugin’s own folder, or the one that holds both");
  }
  std::vector<fs::path> inside;
  for (const std::string &n : disk::names(picked).value_or(std::vector<std::string>()))
    if (n[0] != '.' && kind(picked / disk::path(n)) == "plugin") inside.push_back(picked / disk::path(n));
  return inside.size() == 1 ? inside[0] : picked;
}

}  // namespace rigplug::pack
