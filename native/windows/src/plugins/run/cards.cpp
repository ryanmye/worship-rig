#include "cards.h"

namespace rigplug::cards {

std::vector<J> pick(const J &items) {
  std::vector<J> all;
  for (const J &x : items.items()) {
    if (x["type"].str() != "row") all.push_back(x);
    else for (const J &y : x["items"].items()) all.push_back(y);
  }
  std::vector<J> out;
  for (const J &x : all) if (x["mini"].yes() && out.size() < 4) out.push_back(x);
  if (!out.empty()) return out;
  const auto first = [&](auto f) { return static_cast<size_t>(std::find_if(all.begin(), all.end(), f) - all.begin()); };
  const auto type = [](const char *t) { return [t](const J &x) { return x["type"].str() == t; }; };
  size_t main = first([](const J &x) { return x["type"].str() == "button" && x["style"].str() == "primary"; });
  if (main == all.size()) main = first([](const J &x) { return x["type"].str() == "button" || x["type"].str() == "toggle"; });
  const std::set<size_t> at = {first(type("status")), main, first(type("choice")), first(type("slider"))};
  for (const size_t i : at) if (i < all.size()) out.push_back(all[i]);
  return out;
}

bool same(const J &item, const J &seen) {
  if (item["type"].str() != "button" || seen.none()) return true;
  if (item["pressed"].isBool()) return seen == item["pressed"];
  return seen.isStr() && seen.str() == item["label"].str();
}

const Playing::Card *Playing::find(const std::string &id) const {
  const auto it = std::find_if(list_.begin(), list_.end(), [&](const Card &c) { return c.id == id; });
  return it == list_.end() ? nullptr : &*it;
}

void Playing::heard(const std::string &id, bool on, const std::string &why) {
  if (why == "player") byPlayer_.insert(id);
  else if (on || !why.empty()) byPlayer_.erase(id);
  const auto it = std::find_if(list_.begin(), list_.end(), [&](const Card &c) { return c.id == id; });
  if (on) {
    if (it != list_.end()) it->play = Play::playing;
    else list_.insert(list_.begin(), {id, Play::playing});
  } else if (it != list_.end()) {
    if (byPlayer_.count(id)) it->play = Play::paused;
    else list_.erase(it);
  }
}

std::vector<Phones::Entry> Phones::list() const {
  std::vector<Entry> out;
  for (const auto &c : plays.list()) if (out.size() < kMax) out.push_back({c.id, c.play, isOpen(c.id)});
  for (const auto &id : open) {
    if (!knows(id) || std::any_of(out.begin(), out.end(), [&](const Entry &e) { return e.id == id; })) continue;
    const auto c = plays.find(id);
    out.push_back({id, c ? c->play : Play::stopped, true});
  }
  return out;
}
std::vector<std::string> Phones::gone() const {
  std::vector<std::string> out;
  for (const auto &id : open) if (!knows(id)) out.push_back(id);
  return out;
}
std::vector<std::string> Phones::can() const {
  std::vector<std::string> out;
  for (const auto &c : plays.list()) out.push_back(c.id);
  for (const auto &id : able) if (!plays.find(id)) out.push_back(id);
  if (out.size() > kMax) out.resize(kMax);
  return out;
}

}  // namespace rigplug::cards
