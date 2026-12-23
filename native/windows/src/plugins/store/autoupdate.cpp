#include "autoupdate.h"

#include "grants.h"
#include "signing.h"

namespace rigplug::autoupdate {

Route route(bool isSigned, bool fromCatalogue, bool listed, bool same, bool hasFolder) {
  if (!isSigned) return !fromCatalogue && hasFolder ? Route::folder : Route::none;
  return fromCatalogue || (listed && same) ? Route::catalogue : Route::none;
}

bool on(Route r, std::optional<bool> choice) { return r != Route::none && choice.value_or(r == Route::catalogue); }

Verdict check(const Installed &now, const Staged &next, Route route, const J &approved, const std::string &approvedKind,
              bool withdrawn) {
  const Manifest &m = *next.manifest;
  const bool nextSigned = !next.keyId.empty();
  if (m.id != now.id()) return {Verdict::no, "it is " + m.id + ", not " + now.id()};
  if (compareVersions(m.version, now.manifest->version) != 1)
    return {Verdict::no, m.version + " is not above the installed " + now.manifest->version};
  if (!nextSigned && (now.isSigned || route == Route::catalogue)) return {Verdict::no, "it is not signed"};
  if (withdrawn) return {Verdict::no, m.version + " was withdrawn"};
  // never allowed: it is off, and asks for everything when it is turned on. A folder's waits for the user
  if (approved.none()) return {route == Route::catalogue ? Verdict::install : Verdict::ask, ""};
  if (!approvedKind.empty() && approvedKind != kindName(m.kind)) return {Verdict::ask, ""};
  return {grants::coversUpdate(approved, m.permissions, route == Route::catalogue && now.isSigned && nextSigned)
              ? Verdict::install : Verdict::ask, ""};
}

bool untouched(const Installed &p, const std::optional<fs::path> &source) {
  for (const auto &[rel, sha] : p.files)
    if (disk::hash(p.dir, rel, sounds::kFileMax) != sha) return false;
  const std::optional<files::Look> look = source ? files::lookAt(*source) : std::nullopt;
  if (!look || look->files.empty()) return true;  // gone: what is installed counts
  if (const auto n = files::namesIn(*source); n && n->id != p.id()) return true;  // another plugin is there now
  std::size_t mine = 0;
  for (const auto &[rel, e] : look->files) {
    if (rel == Signature::kFile || rel == "desktop.ini") continue;
    const auto it = p.files.find(rel);
    if (it == p.files.end()) return false;
    ++mine;
    // one that is only in the cloud: by its size
    if (e.away ? e.size != disk::look(disk::join(p.dir, rel)).size
               : disk::hash(*source, rel, sounds::kFileMax) != it->second)
      return false;
  }
  return mine == p.files.size();
}

std::map<std::string, std::int64_t> sizes(const Installed &p) {
  std::map<std::string, std::int64_t> out;
  for (const auto &f : p.files)
    if (const disk::Entry e = disk::look(disk::join(p.dir, f.first)); e.there) out[f.first] = e.size;
  return out;
}

FolderWatch::Step FolderWatch::look(const std::optional<files::Look> &now, const std::optional<files::Names> &names,
                                    const std::string &id, const std::string &version,
                                    const std::map<std::string, std::int64_t> &installed, double t) {
  if (!now || !now->waiting.empty() || !names) {
    seen_.reset();
    return Step::later;
  }
  if (names->id != id || compareVersions(names->version, version) != 1) {
    seen_.reset();
    return Step::nothing;
  }
  if (now == settled) return Step::later;
  if (seen_ != now) {
    seen_ = now;
    since_ = t;
  }
  bool half = false, changed = false;  // a file the installed version has is missing, or only the manifest is new
  for (const auto &f : installed) half = half || !now->files.contains(f.first);
  for (const auto &[rel, e] : now->files) {
    const auto it = installed.find(rel);
    changed = changed || (rel != "manifest.json" && (it == installed.end() || it->second != e.size));
  }
  wait = (half || !changed ? slow : settle) - (t - since_);
  return wait <= 0 ? Step::take : Step::again;
}

}  // namespace rigplug::autoupdate
