// The card of a plugin that plays, on the phones (RigPluginPanel.swift: RigPluginCard, RigPluginCards, RigPhoneCards;
// D81, D92): which items it has, which plugins have one, and when a phone's press still means what the phone showed.
#pragma once
#include <algorithm>
#include <set>
#include <string>
#include <vector>

#include "json.h"

namespace rigplug::cards {

enum class Play { playing, paused, stopped };
inline const char *name(Play p) { return p == Play::playing ? "playing" : p == Play::paused ? "paused" : "stopped"; }

/** The items marked `mini`, else the panel's first status, main button, first choice and first slider, in its order. */
std::vector<J> pick(const J &items);
/** Is the button still what the phone showed when it was pressed (`seen`: its `pressed`, else its label)? */
bool same(const J &item, const J &seen);

/** Who plays; the one that started last first. */
class Playing {
 public:
  struct Card {
    std::string id;
    Play play;
  };
  /** It began or ended a session or a sound. `on`: it has one now; `why`: Rig's reason for an end ("" = its own call).
   *  Ended by the player's notes it is paused, by anything else gone. */
  void heard(const std::string &id, bool on, const std::string &why);
  const std::vector<Card> &list() const { return list_; }
  const Card *find(const std::string &id) const;

 private:
  std::vector<Card> list_;
  std::set<std::string> byPlayer_;
};

/** What the phones get: nothing while nothing plays and no phone has a card open. */
class Phones {
 public:
  static constexpr size_t kMax = 3;
  struct Entry {
    std::string id;
    Play play;
    bool open;
  };
  Playing plays;
  std::vector<std::string> open, able;  // open on phones; the enabled plugins that make sound, by name
  int64_t ack = 0;                      // the last message seen, whether anything came of it or not
  bool asleep = false;

  void saw(int64_t n) { ack = std::max(ack, n); }
  void reset() {
    open.clear();
    ack = 0;
    asleep = false;
  }
  bool knows(const std::string &id) const { return std::find(able.begin(), able.end(), id) != able.end() || plays.find(id); }
  bool isOpen(const std::string &id) const { return std::find(open.begin(), open.end(), id) != open.end(); }
  std::vector<Entry> list() const;
  std::vector<std::string> gone() const;
  std::vector<std::string> can() const;
};

}  // namespace rigplug::cards
