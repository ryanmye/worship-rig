// The person's own sounds of one plugin (RigPluginSoundStore): copies in <plugins>/<id>/.sounds with an index.json. An
// update of the plugin leaves them, Remove deletes them. On one thread, never the UI's.
#pragma once
#include <filesystem>
#include <functional>
#include <string>
#include <vector>

#include "policy.h"

namespace rigplug {

struct UserSound {
  std::string id, label, file;
  SoundInfo info;
  double seconds() const { return info.rate > 0 ? static_cast<double>(info.frames) / info.rate : 0; }
  /** How it plays unless the plugin says: a long recording is a bed, a short one plays once. */
  bool loop() const { return seconds() >= 10; }
};

class UserSounds {
 public:
  using Check = std::function<Result<SoundInfo>(const fs::path &, std::int64_t maxBytes)>;
  UserSounds(fs::path dir, Check check) : dir_(std::move(dir)), check_(std::move(check)) {}

  std::vector<UserSound> list() const;
  fs::path path(const UserSound &s) const;
  bool there(const UserSound &s) const;
  static std::int64_t used(const std::vector<UserSound> &l);

  struct Room {  // tests
    std::int64_t quota = sounds::kUserQuota, max = sounds::kUserFileMax, free = -1, floor = 2ll << 30;
  };
  /** Copies one picked file in and checks the copy; else why not, in words that go on after the file's name. */
  Result<UserSound> add(const fs::path &src, const Room &room);
  Result<UserSound> add(const fs::path &src) { return add(src, Room{}); }
  bool remove(const std::string &id);  // false: no such sound

 private:
  std::string save(const std::vector<UserSound> &l) const;
  fs::path dir_;
  Check check_;
};

}  // namespace rigplug
