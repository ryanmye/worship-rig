// PHONECARD (Rig 2.7, D92). See remote_plugins.h.
#include "remote_plugins.h"

#include <algorithm>
#include <cmath>
#include <iterator>
#include <set>

#include "js_json.h"
#include "js_text.h"

namespace rig::hostkit::remote {

namespace {

bool allOf(const std::string &s, std::size_t max, bool item) {
  if (s.empty() || s.size() > max) return false;
  return std::all_of(s.begin(), s.end(), [item](char c) {
    return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '-'
           || (!item && ((c >= 'A' && c <= 'Z') || c == '.'));
  });
}

/** A boolean, a finite number or a short string, as JSON; "" for anything else. */
std::string scalar(const JVal *v) {
  std::string out;
  if (!v) return out;
  const bool ok = v->type == JVal::Bool || (v->type == JVal::Num && std::isfinite(v->num))
                  || (v->type == JVal::Str && v->str.size() <= 256);
  if (ok) jsonStringify(*v, out);
  return out;
}

std::string quote(std::string_view s) {
  std::string out;
  jsonQuote(s, out);
  return out;
}

}  // namespace

PluginMessage parsePlugin(const JVal &o) {
  using Do = PluginMessage::Do;
  PluginMessage m;
  const JVal *act = o.get("do");
  if (!act || act->type != JVal::Str) return m;
  if (act->str == "list") {
    m.act = Do::List;
    return m;
  }
  const JVal *plugin = o.get("plugin");
  if (!plugin || plugin->type != JVal::Str) return m;
  m.plugin = plugin->str;
  const bool named = allOf(m.plugin, 96, false);
  if (act->str == "open") {
    if (named || m.plugin.empty()) m.act = Do::Open;
  } else if (!named) {
    return m;
  } else if (act->str == "start") {
    m.act = Do::Start;
  } else if (act->str == "stop") {
    m.act = Do::Stop;
  } else if (act->str == "input") {
    const JVal *item = o.get("item");
    const JVal *value = o.get("value");
    const JVal *seen = o.get("seen");
    if (!item || item->type != JVal::Str || !allOf(item->str, 32, true)) return m;
    m.item = item->str;
    m.value = scalar(value);
    m.seen = scalar(seen);
    if ((!value || !m.value.empty()) && (!seen || !m.seen.empty())) m.act = Do::Input;
  }
  return m;
}

std::string pluginRefusal(const PluginMessage &m, bool full, bool locked, bool ready) {
  using Do = PluginMessage::Do;
  if (m.act == Do::Bad) return "bad-command";
  if (m.act == Do::List || m.act == Do::Open) return "";
  if (!ready) return "not-ready";
  return locked && !full ? "locked" : "";
}

bool PluginCards::publish(std::string_view json) {
  if (json.size() > kMax) return false;
  const ParseResult p = jsonParse(decodeUtf8(json), 16);
  if (!p.ok || p.tooDeep || p.value.type != JVal::Obj) return false;
  const JVal *list = p.value.get("list");
  const JVal *can = p.value.get("can");
  if (!list || list->type != JVal::Arr || !can || can->type != JVal::Arr) return false;
  can_.clear();
  jsonStringify(*can, can_);
  std::string shown;
  if (!list->arr.empty()) {
    const JVal *ack = p.value.get("ack");
    const JVal *asleep = p.value.get("asleep");
    const bool num = ack && ack->type == JVal::Num && ack->num >= 0 && ack->num < 9007199254740992.0;
    shown = "\"ack\":" + std::to_string(num ? static_cast<std::uint64_t>(ack->num) : 0);
    if (asleep && asleep->type == JVal::Bool && asleep->b) shown += ",\"asleep\":true";
    shown += ",\"list\":";
    jsonStringify(*list, shown);
  }
  if (shown != shown_) {
    shown_ = std::move(shown);
    ++seq_;
  }
  return true;
}

bool PluginCards::takeFrom(Bucket &b, double rate, double burst, std::int64_t now) {
  if (b.tokens < 0) b.tokens = burst;
  else b.tokens = std::min(burst, b.tokens + static_cast<double>(now - b.at) / 1000.0 * rate);
  b.at = now;
  if (b.tokens < 1) return false;
  b.tokens -= 1;
  return true;
}

PluginCards::Phone &PluginCards::phone(const std::string &token, std::int64_t now) {
  auto it = phones_.find(token);
  if (it == phones_.end()) {
    if (phones_.size() >= kPhones) {
      phones_.erase(std::min_element(phones_.begin(), phones_.end(),
                                     [](const auto &a, const auto &b) { return a.second.heard < b.second.heard; }));
    }
    it = phones_.emplace(token, Phone{}).first;
  }
  it->second.heard = now;
  return it->second;
}

bool PluginCards::take(const std::string &token, const PluginMessage &m, std::int64_t now) {
  Phone &p = phone(token, now);
  if (m.act != PluginMessage::Do::Input) return takeFrom(p.few, kFewPerSec, kFewBurst, now);
  return takeFrom(p.input, kPhonePerSec, kPhoneBurst, now) && takeFrom(all_, kAllPerSec, kAllBurst, now);
}

std::string PluginCards::accept(const PluginMessage &m, std::string_view device) {
  using Do = PluginMessage::Do;
  std::string j = "{\"do\":\"";
  j += m.act == Do::Input ? "input" : m.act == Do::Start ? "start" : "stop";
  j += "\",\"n\":" + std::to_string(++n_) + ",\"device\":" + quote(device) + ",\"id\":" + quote(m.plugin);
  if (m.act == Do::Input) {
    j += ",\"item\":" + quote(m.item);
    if (!m.value.empty()) j += ",\"value\":" + m.value;
    if (!m.seen.empty()) j += ",\"seen\":" + m.seen;
  }
  return j + "}";
}

void PluginCards::open(const std::string &token, const std::string &plugin, std::int64_t now) {
  phone(token, now).card = plugin;
}

void PluginCards::close(const std::string &token) {
  const auto it = phones_.find(token);
  if (it != phones_.end()) it->second.card.clear();
}

void PluginCards::heard(const std::string &token, std::int64_t now) {
  const auto it = phones_.find(token);
  if (it != phones_.end()) it->second.heard = now;
}

std::optional<std::string> PluginCards::opened(std::int64_t now) {
  std::set<std::string> ids;
  for (auto &[token, p] : phones_) {
    if (now - p.heard > kLeaseMs) p.card.clear();
    if (!p.card.empty()) ids.insert(p.card);
  }
  std::string list = "[";
  for (const std::string &id : ids) list += (list.size() > 1 ? "," : "") + quote(id);
  list += "]";
  if (list == openSent_) return std::nullopt;
  openSent_ = list;
  return "{\"do\":\"open\",\"ids\":" + list + "}";
}

void PluginCards::keep(const std::function<bool(const std::string &)> &paired) {
  for (auto it = phones_.begin(); it != phones_.end();) it = paired(it->first) ? std::next(it) : phones_.erase(it);
}

void PluginCards::clearPhones() { phones_.clear(); }

}  // namespace rig::hostkit::remote
