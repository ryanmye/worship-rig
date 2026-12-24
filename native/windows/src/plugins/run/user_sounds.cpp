#include "user_sounds.h"

#include <algorithm>

#include "disk.h"
#include "text.h"

namespace rigplug {

fs::path UserSounds::path(const UserSound &s) const { return disk::join(dir_, s.file); }
bool UserSounds::there(const UserSound &s) const { return disk::look(path(s)).file; }
std::int64_t UserSounds::used(const std::vector<UserSound> &l) {
  std::int64_t n = 0;
  for (const auto &s : l) n += s.info.bytes;
  return n;
}

std::vector<UserSound> UserSounds::list() const {
  std::vector<UserSound> out;
  const auto t = disk::read(dir_, "index.json", 1 << 20);
  const auto j = t ? J::parse(*t) : std::nullopt;
  if (!j) return out;
  for (const J &e : j->items()) {
    UserSound s{e["id"].str(), "", e["file"].str(), {e["frames"].whole(), e["bytes"].whole(), e["rate"].num(), static_cast<int>(e["channels"].whole())}};
    const bool good = sounds::validId(s.id) && s.id.rfind("u-", 0) == 0 && e["label"].isStr() && validRelativePath(s.file) &&
                      s.file.find('/') == std::string::npos && s.info.frames > 0 && s.info.bytes >= 0 && s.info.rate > 0 && s.info.channels > 0;
    if (!good) continue;  // an index somebody edited names nothing outside its folder
    s.label = text::display(e["label"].str(), sounds::kLabelMax);
    out.push_back(std::move(s));
    if (out.size() == static_cast<size_t>(sounds::kUserCountMax)) break;
  }
  return out;
}

std::string UserSounds::save(const std::vector<UserSound> &l) const {
  J a = J::arr();
  for (const auto &s : l) {
    a.push(J::obj({{"id", s.id}, {"label", s.label}, {"file", s.file}, {"frames", s.info.frames}, {"bytes", s.info.bytes}, {"rate", s.info.rate}, {"channels", s.info.channels}}));
  }
  return disk::writeOver(dir_ / "index.json", a.dump());
}

Result<UserSound> UserSounds::add(const fs::path &src, const Room &room) {
  const auto no = [](std::string why) { return Result<UserSound>(Error{"invalid", std::move(why)}); };
  std::string ext = lower(disk::utf8(src.extension()));
  if (!ext.empty()) ext.erase(0, 1);
  if (ext == "m4p") return no("it is copy-protected (DRM), so other apps can’t play it");
  static const std::set<std::string> kinds = {"wav", "aif", "aiff", "flac", "m4a", "aac", "mp3", "caf"};
  if (!kinds.count(ext)) return no("it isn’t a WAV, AIFF, FLAC, M4A, AAC, MP3 or CAF file");
  auto all = list();
  if (all.size() >= static_cast<size_t>(sounds::kUserCountMax)) {
    return no("the plugin already has " + std::to_string(sounds::kUserCountMax) + " of your sounds: remove one first");
  }
  std::error_code ec;
  const fs::path real = fs::weakly_canonical(src, ec);  // a link the person picked: its file
  const auto size = ec ? 0 : static_cast<std::int64_t>(fs::file_size(real, ec));
  if (ec) return no("it can’t be found");
  if (size > room.max) return no("it is over " + std::to_string(room.max >> 20) + " MB");
  if (used(all) + size > room.quota) return no("your sounds for this plugin would be over " + std::to_string(room.quota >> 20) + " MB: remove one first");
  const std::int64_t free = room.free >= 0 ? room.free : disk::freeBytes(dir_.parent_path());
  if (free >= 0 && free - size < room.floor) return no("this PC’s disk is almost full");
  if (!disk::look(dir_.parent_path()).dir) return no("the plugin was removed");
  fs::create_directory(disk::deep(dir_), ec);
  std::string name = lower(disk::unique());
  std::erase_if(name, [](char c) { return !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'z')); });
  UserSound s;
  s.id = "u-" + name.substr(0, 12);
  s.file = s.id + "." + ext;
  const fs::path to = path(s);
  ec.clear();
  fs::copy_file(disk::deep(real), disk::deep(to), ec);
  if (ec) return no("it can’t be copied: " + ec.message());
  fs::permissions(disk::deep(to), fs::perms::owner_write, fs::perm_options::add, ec);  // a read-only original
  const auto info = check_(to, room.max);
  if (!info) {
    disk::remove(to);
    return info.error();
  }
  s.info = *info;
  s.label = text::display(disk::utf8(src.stem()), sounds::kLabelMax);
  if (s.label.empty()) s.label = "Sound";
  all.push_back(s);
  if (const auto why = save(all); !why.empty()) {
    disk::remove(to);
    return no("it can’t be saved");
  }
  return s;
}

bool UserSounds::remove(const std::string &id) {
  auto all = list();
  const auto it = std::find_if(all.begin(), all.end(), [&](const UserSound &s) { return s.id == id; });
  if (it == all.end()) return false;
  const UserSound s = *it;
  all.erase(it);
  save(all);
  disk::remove(path(s));
  return true;
}

}  // namespace rigplug
