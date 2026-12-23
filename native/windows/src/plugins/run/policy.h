// What a plugin's calls may say, checked here before the page or the engine sees them: play, sounds, songs, setlists,
// surround, keys, the panel's items, the window's messages. Ported from RigPluginPlayPolicy / SoundPolicy / SongPolicy /
// Panel / WindowPolicy / KeysPolicy.swift, same numbers and words; tests/plugins_run_test.cpp runs the Mac's vectors.
// Plain C++: no window, no browser.
#pragma once
#include <map>
#include <optional>
#include <set>
#include <string>
#include <vector>

#include "run_limits.h"
#include "store.h"

namespace rigplug {

/** nullopt = fine; else the API's code and the words. */
using Refusal = std::optional<Error>;

/** The permission is there and grants something (true, or a list with an entry). */
bool allows(const Manifest &m, std::string_view permission);

namespace play {
constexpr int kNoteMin = 21, kNoteMax = 108, kVelMax = 96, kEvents = 64, kPlaceMax = 15, kSpotsMax = 16;
constexpr double kDurMin = 0.05, kDurMax = 60, kFadeMax = 8;
extern const std::set<std::string> kMethods;
Refusal check(const std::string &method, const J &a, int minor);
/** A position {az, el?, dist?, width?}: "" or what is wrong. `more`: other fields it may have. */
std::string checkPos(const J &v, const std::set<std::string> &more = {});
/** play.start's answer from the page's: {now, caps}, nothing else of the page's. */
J startAnswer(const J &page);
}  // namespace play

namespace surround {
bool isMode(const std::string &m);
/** Who may ask for it and hears of it: a plugin of API 1.4 that may make sound. */
bool hears(const Manifest &m);
Refusal check(const J &a);
}  // namespace surround

namespace sounds {
constexpr int kLabelMax = 64, kPlayingMax = 6, kUserCountMax = 100;
constexpr double kSecMax = 900, kFadeMax = 30;
constexpr int64_t kPackageFileMax = 64ll << 20, kUserFileMax = 320ll << 20, kUserQuota = 1ll << 30;
constexpr int kListBytes = 256 * 1024;
extern const std::set<std::string> kMethods;
Refusal check(const std::string &method, const J &a, int minor);
}  // namespace sounds

namespace songs {
extern const std::set<std::string> kMethods;
Refusal check(const std::string &method, const J &a, int minor);
/** The rows of the song format, as the page has them (a test compares). */
const char *format();
}  // namespace songs

Refusal checkSetlist(const std::string &method, const J &a);

namespace keys {
Refusal check(const J &a);
/** The page's keys.notes / keys.forget, built again field by field; absent when it isn't one. */
J data(const std::string &name, const J &d);
}  // namespace keys

/** The runs that have a play session open on the page, or have had one (they hear of PANIC and Fade out too). */
class PlayRuns {
 public:
  const std::map<std::string, int64_t> &playing() const { return playing_; }
  void started(const std::string &id, int64_t session) { playing_[id] = heard_[id] = session; }
  void closed(const std::string &id) { playing_.erase(id); }
  /** The run is over. True when the page has a session to end. */
  bool ended(const std::string &id) {
    heard_.erase(id);
    return playing_.erase(id) > 0;
  }
  /** The page reloaded: every session went with it. The runs to tell. */
  std::map<std::string, int64_t> reloaded() {
    playing_.clear();
    return std::exchange(heard_, {});
  }
  /** play.stopped for everyone (PANIC, Fade out) but the one that had its own. */
  std::map<std::string, int64_t> everyone(const std::string &reason, const std::string &except) const;

 private:
  std::map<std::string, int64_t> playing_, heard_;
};

// ---- the panel ----------------------------------------------------------------------------------------------------

/** The panel of one run: the cleaned items Rig draws, and what the user's input does to them. */
class PanelModel {
 public:
  /** An array; absent before the first panel.set of the run. */
  const J &items() const { return items_; }
  Refusal set(const J &args);
  Refusal update(const J &args);
  /** The user's input on an item: panel.input's data, or absent when it doesn't fit the item as it stands. */
  J input(const std::string &id, const J &value);
  J find(const std::string &id) const;
  static Refusal check(const J &raw, J &clean);

 private:
  J items_;
};
bool hasMini(const J &items);
bool hasLongChoice(const J &items);
bool isLongChoice(const J &item);
/** settings.set {values}: what to store and what to clear, all or nothing. */
Refusal checkSettingsSet(const J &args, const Manifest &m, J &set, std::vector<std::string> &unset);

struct PanelTab {
  std::string state;  // running | starting | stopped
  bool canStart = false;
  std::string why;
};
/** What a plugin's tab says. `blocked`, `missing`: why it can't start ("" = it can). */
PanelTab panelTab(const std::string &runState, Manifest::Kind kind, const std::string &blocked, bool paused, bool missing, bool approved);

// ---- the window ---------------------------------------------------------------------------------------------------

std::string windowTitle(const std::string &pluginName);
struct Box {
  double x = 0, y = 0, w = 0, h = 0;
};
/** Where a window opens: its last place brought back onto a screen that is there now, else the first screen's middle. */
Box windowPlace(const std::optional<Box> &saved, Box size, Box least, const std::vector<Box> &screens);

/** Messages handed on and not taken yet: past either bound the next one isn't accepted. */
class WindowQueue {
 public:
  bool add(size_t n) {
    if (messages_ >= 120 || bytes_ + n > (4u << 20)) return false;
    ++messages_;
    bytes_ += n;
    return true;
  }
  void taken(size_t n) {
    if (messages_) --messages_;
    bytes_ -= std::min(bytes_, n);
  }

 private:
  size_t messages_ = 0, bytes_ = 0;
};

/** The window page's messages on their way to the plugin's main page. */
class WindowInbox {
 public:
  explicit WindowInbox(const Limits &l) : bucket_(l.windowSend), max_(static_cast<size_t>(l.maxMessageBytes)) {}
  /** Whether `text` may go on: size, rate, queue. */
  bool take(const std::string &text, double now);
  void taken(size_t n) { queue_.taken(n); }
  /** The event around one JSON value; "" when it isn't one (so it can't close the object and add fields). */
  static std::string event(const std::string &json);
  static size_t wrap();

 private:
  Bucket bucket_;
  WindowQueue queue_;
  size_t max_;
};

/** The names of what the page has and must not have (guard.js's `up`), [] = it may run. */
std::vector<std::string> openFeatures(const J &up, bool window);

}  // namespace rigplug
