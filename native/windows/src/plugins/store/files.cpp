#include "files.h"

#include <algorithm>

#include "../base/text.h"
#include "sha256.h"

namespace rigplug::files {
namespace {

Error invalid(std::string m) { return {"invalid", std::move(m)}; }

std::optional<Error> walk(const fs::path &base, const std::string &rel, const std::set<std::string> &sounds, Listing &out,
                          std::int64_t &bytes) {
  const std::optional<std::vector<std::string>> names = disk::names(rel.empty() ? base : disk::join(base, rel));
  if (!names) return invalid("cannot list " + rel);
  for (const std::string &name : *names) {
    const std::string r = rel.empty() ? name : rel + "/" + name;
    if (name[0] == '.') {
      out.skipped.push_back(r);
      continue;
    }
    if (name == "desktop.ini" || name == "Thumbs.db") {  // Explorer's own, as Finder's .DS_Store
      out.skipped.push_back(r);
      continue;
    }
    if (name == "__MACOSX") return invalid(r + ": an archive's __MACOSX folder (api.md §3)");
    if (!validRelativePath(r))
      return invalid("the file name " + rigplug::quoted(r) + " is not allowed (A-Z a-z 0-9 _ space . - only, no leading dot)");
    const disk::Entry e = disk::look(disk::join(base, r));
    if (!e.there) return invalid("cannot read " + r);
    if (e.link) return invalid(r + " is a symbolic link (not allowed in a plugin)");
    if (e.dir) {
      if (auto why = walk(base, r, sounds, out, bytes)) return why;
    } else if (e.file) {
      out.files.push_back(r);
      bytes += e.size;
      if (out.files.size() > kMaxFiles) return Error{"too-large", "more than " + std::to_string(kMaxFiles) + " files"};
      if (e.size > limit(r, sounds) || bytes > total(sounds))
        return Error{"too-large", "over " + std::to_string(total(sounds) >> 20) + " MB of files, or " + r + " is over " +
                                      std::to_string(limit(r, sounds) >> 20) + " MB"};
    } else {
      return invalid(r + " is not a regular file");
    }
  }
  return std::nullopt;
}

/** Names that downloads and sync programs give a file on its way. */
bool onItsWay(const std::string &name) {
  const std::string low = lower(name);
  for (const char *s : {".icloud", ".part", ".partial", ".download", ".crdownload", ".tmp"})
    if (low.ends_with(s)) return true;
  return false;
}

bool lookIn(const fs::path &dir, const std::string &rel, int depth, std::size_t max, Look &out) {
  const std::optional<std::vector<std::string>> names = disk::names(rel.empty() ? dir : disk::join(dir, rel));
  if (depth > 32 || !names) return false;
  for (const std::string &name : *names) {
    const std::string r = rel.empty() ? name : rel + "/" + name;
    if (onItsWay(name)) out.waiting = r + " is still on its way";
    if (name[0] == '.') continue;
    const disk::Entry e = disk::look(disk::join(dir, r));
    if (!e.there) return false;
    if (e.away) out.waiting = r + " is not on this PC";
    if (e.dir) {
      if (!e.away && !lookIn(dir, r, depth + 1, max, out)) return false;
      continue;
    }
    out.files[r] = e;
    if (out.files.size() > max) return false;
  }
  return true;
}

}  // namespace

std::optional<std::pair<std::string, std::string>> caseClash(const std::vector<std::string> &paths) {
  std::map<std::string, std::string> seen;
  for (const std::string &p : paths)
    if (const auto [it, fresh] = seen.emplace(lower(p), p); !fresh) return std::pair{it->second, p};
  return std::nullopt;
}

std::int64_t limit(const std::string &rel, const std::set<std::string> &sounds) {
  return sounds.contains(rel) ? sounds::kFileMax : kMaxFileBytes;
}
std::int64_t total(const std::set<std::string> &sounds) { return sounds.empty() ? kMaxBytes : sounds::kPackageMax; }

Result<Listing> list(const fs::path &root, const std::set<std::string> &sounds) {
  std::error_code ec;
  const fs::path real = fs::canonical(root, ec);  // the folder the user chose may itself be a link
  if (ec) return invalid(disk::utf8(root) + " cannot be read");
  if (!disk::look(real).dir) return invalid(disk::utf8(root) + " is not a folder");
  Listing out;
  std::int64_t bytes = 0;
  if (auto why = walk(real, "", sounds, out, bytes)) return *why;
  std::sort(out.files.begin(), out.files.end());
  if (const auto clash = caseClash(out.files)) return invalid(clash->first + " and " + clash->second + " differ only in case");
  return out;
}

Result<std::map<std::string, std::string>> copy(const fs::path &src, const std::vector<std::string> &files,
                                                const fs::path &dst, const std::set<std::string> &sounds) {
  std::error_code ec;
  const fs::path base = fs::canonical(src, ec);
  if (ec) return invalid(disk::utf8(src) + " cannot be read");
  if (!fs::create_directory(disk::deep(dst), ec) || ec) return Error{"failed", "cannot make " + disk::utf8(dst)};
  std::map<std::string, std::string> hashes;
  std::int64_t bytes = 0;
  for (const std::string &rel : files) {
    if (disk::look(disk::join(base, rel)).away)
      return invalid(rel + " is only in the cloud. Let your sync program keep the folder on this PC first");
    const std::optional<std::string> data = disk::read(base, rel, limit(rel, sounds));
    if (!data) return invalid(rel + " changed or is no longer a plain file");
    bytes += static_cast<std::int64_t>(data->size());
    if (bytes > total(sounds)) return Error{"too-large", "over " + std::to_string(total(sounds) >> 20) + " MB of files"};
    if (const std::string why = disk::writeNew(disk::join(dst, rel), *data); !why.empty())
      return Error{"failed", "cannot write " + rel + ": " + why};
    hashes[rel] = rigplug::sha256(*data);
  }
  return hashes;
}

std::optional<Look> lookAt(const fs::path &dir, std::size_t max) {
  std::error_code ec;
  const fs::path real = fs::canonical(dir, ec);
  if (ec) return std::nullopt;
  const disk::Entry e = disk::look(real);
  if (!e.dir) return std::nullopt;
  Look out;
  if (e.away) {
    out.waiting = "the folder is not on this PC";
    return out;
  }
  if (!lookIn(real, "", 0, max, out)) return std::nullopt;
  return out;
}

std::string manifestStamp(const fs::path &dir) {
  const disk::Entry e = disk::look(dir / "manifest.json");
  return e.there ? std::to_string(e.ino) + " " + std::to_string(e.size) + " " + std::to_string(e.mtime) : "";
}

std::optional<Names> namesIn(const fs::path &dir) {
  const std::optional<std::string> d = disk::read(dir, "manifest.json", Manifest::kMaxBytes16);
  const std::optional<J> o = d ? J::parse(*d) : std::nullopt;
  if (!o || !validId((*o)["id"].str()) || !validSemver((*o)["version"].str())) return std::nullopt;
  return Names{(*o)["id"].str(), (*o)["version"].str()};
}

}  // namespace rigplug::files
