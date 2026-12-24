// Sound packs a person brings: a folder or a zip, dropped on the window or chosen, into My Samples. Everything is copied
// into a hidden work folder there, read as My Samples will read it, and only then put in its place. Never over something
// that is there without asking. No window code (win.files); never on the UI thread.
#pragma once
#include <atomic>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <string>
#include <vector>

#include "json.h"

namespace rigwin::bring {

namespace fs = std::filesystem;

struct Pack {
  std::string name;                // its folder's name in My Samples
  fs::path from;                   // its folder, or the zip
  bool zipped = false;
  std::string inside;              // in the zip: "Samples/Piano/", or ""
  std::vector<std::string> files;  // under it, '/' between the parts: what is taken along
  std::int64_t bytes = 0;
  int left = 0;                    // files that aren't sounds, lists or notes: not taken
};
struct Seen {
  std::vector<Pack> packs;
  bool pads = false;   // no pack, but a folder with sounds in it: it can be the pad folder
  std::string why;     // neither, in words
};
/** What a dropped or chosen folder or zip is: a pack, a folder of packs (a whole My Samples), sounds, or nothing. */
Seen look(const fs::path &p, const fs::path &samples, const std::atomic<bool> &stop);

struct Tools {
  std::function<bool(const std::string &name)> replace;         // a different one is there: replace it?
  std::function<std::string(const fs::path &)> recycle;         // "" = it is in the Recycle Bin
};
struct Did {
  enum How { added, replaced, same, kept, refused };
  std::string name;
  How how = refused;
  std::string why;     // refused: a clause ("it holds no sound …")
  int sounds = 0, left = 0;
  bool songs = false;
  int hidden = 0;      // sounds whose id another pack has: My Samples shows that one
};
Did put(const Pack &p, const fs::path &samples, const Tools &t, const std::atomic<bool> &stop);

/** One or a few sentences about all of it, for a person. */
std::string said(const std::vector<Did> &d);

}  // namespace rigwin::bring
