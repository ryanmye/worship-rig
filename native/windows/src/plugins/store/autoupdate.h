// Plugins that update by themselves (RigPluginAutoUpdate.swift): which, from where, and the last word on each update.
#pragma once
#include <map>
#include <optional>
#include <string>

#include "installs.h"

namespace rigplug::autoupdate {

/** catalogue: signed, and installed from there, or listed there and unchanged since it was added from a folder.
 *  folder: unsigned, from a folder this PC still knows. none: only by hand. */
enum class Route { none, catalogue, folder };
Route route(bool isSigned, bool fromCatalogue, bool listed, bool untouched, bool hasFolder);
/** The user's switch: without a choice on for the catalogue, off for a folder. */
bool on(Route r, std::optional<bool> choice);

struct Verdict {
  enum What { install, ask, no } what = no;  // ask: it wants more than was allowed, so it waits for the user
  std::string why;
};
Verdict check(const Installed &now, const Staged &next, Route route, const J &approved, const std::string &approvedKind,
              bool withdrawn);

/** Is `p`, signed and added from `source`, still what was added? Reads every file: never on the UI thread. */
bool untouched(const Installed &p, const std::optional<fs::path> &source);

/** One plugin's folder, looked at now and then; `t` in seconds. A newer version is taken once two looks `kSettle` apart saw
 *  the same files, `kSlow` when the copy looks half done. */
struct FolderWatch {
  static inline double settle = 30, slow = 600;
  enum class Step { nothing, later, again, take };
  Step look(const std::optional<files::Look> &now, const std::optional<files::Names> &names, const std::string &id,
            const std::string &version, const std::map<std::string, std::int64_t> &installed, double t);
  double wait = 0;                      // for `again`
  std::optional<files::Look> settled;   // refused, or waiting for the user: not again until a file changes
  void forget() { seen_.reset(); }

 private:
  std::optional<files::Look> seen_;
  double since_ = 0;
};
/** The installed version's files and their sizes. */
std::map<std::string, std::int64_t> sizes(const Installed &p);

}  // namespace rigplug::autoupdate
