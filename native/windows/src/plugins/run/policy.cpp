#include "policy.h"

#include <cmath>
#include <cstdio>

#include "text.h"

namespace rigplug {

namespace {

std::string n2s(double v) { return J(v).dump(); }
bool numIn(const J &v, double lo, double hi) { return v.isNum() && v.num() >= lo && v.num() <= hi; }
bool wholeIn(const J &v, double lo, double hi) { return v.isInt() && v.num() >= lo && v.num() <= hi; }
std::string cut(const std::string &s, size_t n) { return text::encode(text::decode(s).substr(0, n)); }

/** The first field (by name) that isn't in `known`; "" = none. */
std::string unknown(const J &o, const std::set<std::string> &known) {
  std::string first;
  for (const auto &[k, v] : o.fields()) {
    if (!known.count(k) && (first.empty() || k < first)) first = k;
  }
  return first;
}

}  // namespace

// ---- play ----------------------------------------------------------------------------------------------------------

namespace play {

const std::set<std::string> kMethods = {"play.start", "play.notes", "play.stop", "play.level", "play.spots"};

static bool isSpot(const J &v) { return v.isStr() && text::isWord(v.str(), 32, "_-"); }

std::string checkPos(const J &p, const std::set<std::string> &more) {
  if (!p.isObj()) return "a position is {az, el?, dist?, width?}";
  std::set<std::string> known = {"az", "el", "dist", "width"};
  known.insert(more.begin(), more.end());
  if (const auto k = unknown(p, known); !k.empty()) return "unknown field " + cut(k, 32);
  const auto within = [&p](const char *k, double lo, double hi) { return p[k].none() || numIn(p[k], lo, hi); };
  if (p["az"].none() || !within("az", -180, 180)) return "az is -180 to 180 degrees (0 in front, 90 right, 180 behind)";
  if (!within("el", -30, 75)) return "el is -30 to 75 degrees up";
  static const std::set<std::string> words = {"near", "middle", "far", "horizon"};
  if (p["dist"].isStr() ? !words.count(p["dist"].str()) : !within("dist", 2, 60)) return "dist is near, middle, far, horizon or 2 to 60 metres";
  if (!within("width", 0, 120)) return "width is 0 to 120 degrees";
  return "";
}

static Refusal checkLevel(const J &a, int minor) {
  const auto bad = [](const std::string &why) { return Error{"invalid", "play.level: " + why}; };
  if (minor < 3) return bad("needs plugin API 1.3 (set api to \"1.3\")");
  if (!numIn(a["level"], 0, 1.5)) return bad("level is 0 to 1.5");
  if (!numIn(a["secs"], 0.05, 60)) return bad("secs is 0.05 to 60");
  if (a.has("place") && !wholeIn(a["place"], 0, kPlaceMax)) return bad("place is a whole number from 0 to 15");
  if (a.has("cut") && !numIn(a["cut"], 1000, 20000)) return bad("cut is 1000 to 20000 Hz");
  if (a.has("room")) {
    if (minor < 7) return bad("room needs plugin API 1.7 (set api to \"1.7\")");
    if (!numIn(a["room"], 0, 1)) return bad("room is 0 to 1");
  }
  return std::nullopt;
}

static Refusal checkSpots(const J &a, int minor) {
  const auto bad = [](const std::string &why, const char *code = "invalid") { return Error{code, "play.spots" + why}; };
  if (minor < 4) return bad(": needs plugin API 1.4 (set api to \"1.4\")");
  const J &list = a["spots"];
  if (!list.isArr() || !list.size()) return bad(" {spots}: a list of 1 or more spots");
  if (list.size() > kSpotsMax) return bad(": at most 16 spots a session", "too-large");
  if (a.has("secs") && !numIn(a["secs"], 1, 120)) return bad(": secs is 1 to 120");
  std::set<std::string> seen;
  for (size_t i = 0; i < list.size(); ++i) {
    const J &s = list.at(i);
    const std::string at = " spots[" + std::to_string(i) + "]: ";
    if (!s.isObj() || !isSpot(s["id"])) return bad(at + "id is 1 to 32 of a-z, 0-9, _ and -");
    if (!seen.insert(s["id"].str()).second) return bad(at + s["id"].str() + " is there twice");
    if (const auto why = checkPos(s, {"id"}); !why.empty()) return bad(at + why);
  }
  return std::nullopt;
}

Refusal check(const std::string &method, const J &a, int minor) {
  if (method == "play.level") return checkLevel(a, minor);
  if (method == "play.start" && a.has("away")) {
    if (minor < 7) return Error{"invalid", "play.start: away needs plugin API 1.7 (set api to \"1.7\")"};
    if (!numIn(a["away"], 0.1, 5)) return Error{"invalid", "play.start: away is 0.1 to 5 seconds"};
  }
  if (method == "play.spots") return checkSpots(a, minor);
  if (method != "play.notes") return std::nullopt;
  const J &list = a["events"];
  if (!list.isArr() || !list.size()) return Error{"invalid", "play.notes {events}: a list of 1 or more events"};
  if (list.size() > kEvents) return Error{"too-large", "play.notes: at most 64 events a call"};
  static const std::set<std::string> known = {"at", "note", "vel", "dur", "place", "fade", "spot"};
  for (size_t i = 0; i < list.size(); ++i) {
    const J &e = list.at(i);
    const auto bad = [i](const std::string &why) { return Error{"invalid", "play.notes events[" + std::to_string(i) + "]: " + why}; };
    if (!e.isObj()) return bad("an event is {at, note, vel, dur, place?, fade?, spot?}");
    if (const auto k = unknown(e, known); !k.empty()) return bad("unknown field " + cut(k, 32));
    if (!e["at"].isNum() || e["at"].num() < 0) return bad("at is session seconds, 0 or more");
    if (!wholeIn(e["note"], kNoteMin, kNoteMax)) return bad("note is a whole number from 21 to 108");
    if (!wholeIn(e["vel"], 1, kVelMax)) return bad("vel is a whole number from 1 to 96");
    if (!numIn(e["dur"], kDurMin, kDurMax)) return bad("dur is 0.05 to 60.0 seconds");
    if (e.has("place") && !wholeIn(e["place"], 0, kPlaceMax)) return bad("place is a whole number from 0 to 15");
    if (e.has("fade")) {
      if (minor < 3) return bad("fade needs plugin API 1.3 (set api to \"1.3\")");
      if (!numIn(e["fade"], 0, kFadeMax)) return bad("fade is 0 to 8 seconds");
    }
    if (e.has("spot")) {
      if (minor < 4) return bad("spot needs plugin API 1.4 (set api to \"1.4\")");
      if (!isSpot(e["spot"])) return bad("spot is the id of a spot of play.spots");
    }
  }
  return std::nullopt;
}

J startAnswer(const J &page) {
  J caps = J::obj({{"eventsPerCall", kEvents}, {"notesPerSecond", 12}, {"maxSounding", 16}, {"velMax", kVelMax}, {"aheadSec", 10},
                   {"durMin", kDurMin}, {"durMax", kDurMax}, {"noteMin", kNoteMin}, {"noteMax", kNoteMax}, {"pendingMax", 256},
                   {"placeMax", kPlaceMax}, {"fadeMax", kFadeMax}, {"levelMax", 1.5}, {"places", page["places"].yes()},
                   {"level", page["level"].yes()}, {"room", page["room"].yes()}});
  if (const std::string &m = page["surround"]["mode"].str(); surround::isMode(m)) caps.set("surround", J::obj({{"mode", m}, {"spots", kSpotsMax}}));
  return J::obj({{"now", page["now"].num()}, {"caps", caps}});
}

}  // namespace play

namespace surround {
bool isMode(const std::string &m) { return m == "off" || m == "headphones" || m == "speakers"; }
bool hears(const Manifest &m) { return m.apiMinor >= 4 && (m.has("play") || m.has("sounds")); }
Refusal check(const J &a) {
  if (isMode(a["mode"].str())) return std::nullopt;
  return Error{"invalid", "surround.set {mode}: mode is off, headphones or speakers"};
}
}  // namespace surround

std::map<std::string, int64_t> PlayRuns::everyone(const std::string &reason, const std::string &except) const {
  if (reason != "panic" && reason != "fade") return {};
  auto out = heard_;
  out.erase(except);
  return out;
}

// ---- sounds --------------------------------------------------------------------------------------------------------

namespace sounds {

const std::set<std::string> kMethods = {"sounds.list", "sounds.play", "sounds.set", "sounds.stop", "sounds.import", "sounds.remove"};
const std::set<std::string> kExtensions = {"wav", "flac", "m4a", "aac", "mp3", "caf", "aif", "aiff"};

bool validId(const std::string &s) { return text::isWord(s, 32, "-") && s[0] != '-'; }

Refusal check(const std::string &method, const J &a, int minor) {
  const auto bad = [&method](const std::string &why) { return Error{"invalid", method + ": " + why}; };
  if (method != "sounds.play" && method != "sounds.set" && method != "sounds.remove" && method != "sounds.stop") return std::nullopt;
  if ((method != "sounds.stop" || a.has("id")) && !(a["id"].isStr() && validId(a["id"].str()))) return bad("id is a sound's id");
  const auto range = [&a](const char *k, double hi) { return a[k].none() || numIn(a[k], 0, hi); };
  if (!range("gain", 1)) return bad("gain is 0 to 1");
  if (!range("room", 1)) return bad("room is 0 to 1");
  if (!range("fade", kFadeMax)) return bad("fade is 0 to 30 seconds");
  if (!range("offset", kSecMax)) return bad("offset is 0 to 900 seconds");
  if (a.has("loop") && !a["loop"].isBool()) return bad("loop is true or false");
  if ((method == "sounds.play" || method == "sounds.set") && a.has("pos")) {
    if (minor < 4) return bad("pos needs plugin API 1.4 (set api to \"1.4\")");
    if (a["pos"].str() != "around") {
      if (const auto why = play::checkPos(a["pos"]); !why.empty()) return bad("pos: " + why + " or \"around\"");
    }
    if (a.has("secs") && !numIn(a["secs"], 1, 120)) return bad("secs is 1 to 120");
  }
  if (method == "sounds.set" && a["gain"].none() && a["room"].none() && a["pos"].none()) return bad("gain or room is missing");
  return std::nullopt;
}

}  // namespace sounds

// ---- songs ---------------------------------------------------------------------------------------------------------

namespace songs {

const std::set<std::string> kMethods = {"songs.make", "songs.list", "songs.read", "songs.remove", "instruments.find"};
const char *format() {
  return
#include "song_format.inc"
      ;
}

namespace {

struct No {
  Error e;
};
[[noreturn]] void no(const std::string &message, const char *code = "invalid") { throw No{{code, message}}; }

const J &shape() {
  static const J f = *J::parse(format());
  return f;
}
std::string joined(const J &words) {
  std::string s;
  for (const J &w : words.items()) {
    if (w.str() != "#") s += (s.empty() ? "" : ", ") + w.str();
  }
  return s;
}
void only(const J &o, const std::set<std::string> &keys, const std::string &at) {
  if (const auto k = unknown(o, keys); !k.empty()) no((at.empty() ? "" : at + ": ") + std::string("unknown field ") + cut(k, 40));
}
bool wordIn(const J &words, const std::string &s) {
  for (const J &w : words.items()) {
    if (w.str() == s) return true;
  }
  return false;
}
size_t utf16(const std::string &s) {
  size_t n = 0;
  for (const char32_t c : text::decode(s)) n += c > 0xFFFF ? 2 : 1;
  return n;
}

/** `v` against a row of the format ("n" a number, "b" true or false, a list the words it takes), or an object of rows. */
void fits(const J &v, const J &row, const std::string &at) {
  if (row.isObj()) {
    if (!v.isObj()) no(at + ": an object");
    std::set<std::string> keys;
    for (const auto &[k, x] : row.fields()) keys.insert(k);
    only(v, keys, at);
    for (const auto &[k, x] : v.fields()) fits(x, row[k], at + "." + k);
  } else if (row.isArr()) {
    if (v.isStr() && v.str() != "#" && wordIn(row, v.str())) return;
    if (v.isNum() && wordIn(row, "#")) return;
    no(at + ": one of " + joined(row));
  } else if (row.str() == "b") {
    if (!v.isBool()) no(at + ": true or false");
  } else if (!v.isNum()) {
    no(at + ": a number");
  }
}

void checkText(const J &v, const std::string &at) {
  const bool blank = v.str().find_first_not_of(" \t\r\n\f\v") == std::string::npos;
  if (!v.isStr() || blank || utf16(v.str()) > 300) no(at + ": 1-300 characters");
}
void checkKind(const J &v, const std::string &at) {
  if (v.isStr() && wordIn(shape()["kinds"], v.str())) return;
  std::vector<std::string> k;
  for (const J &w : shape()["kinds"].items()) k.push_back(w.str());
  std::sort(k.begin(), k.end());
  no(at + ": one of " + joined(J::strings(k)));
}

void checkPlace(J p, const std::string &at, int minor) {
  if (!p.isObj()) no(at + ": an object");
  const J wishes = p["instrument"];
  p.remove("instrument");
  if (!wishes.isArr() || !wishes.size()) no(at + ".instrument: a list of wishes");
  if (wishes.size() > 8) no(at + ".instrument: at most 8 wishes", "too-large");
  for (size_t i = 0; i < wishes.size(); ++i) {
    const J &w = wishes.at(i);
    const std::string where = at + ".instrument[" + std::to_string(i) + "]";
    if (!w.isObj() || !w.size()) no(where + ": {id?, name?, kind?}, at least one of them");
    only(w, {"id", "name", "kind"}, where);
    for (const char *k : {"id", "name"}) {
      if (w.has(k)) checkText(w[k], where + "." + k);
    }
    if (w.has("kind")) checkKind(w["kind"], where + ".kind");
  }
  for (const char *k : {"empty", "muted"}) {
    if (p.has(k) && !p[k].isBool()) no(at + "." + k + ": true or false");
    p.remove(k);
  }
  if (p.has("range")) {
    const J &r = p["range"];
    if (!r.isArr() || r.size() != 2 || !r.at(0).isNum() || !r.at(1).isNum()) no(at + ".range: [low, high]");
    p.remove("range");
  }
  if (p.has("reach")) {
    if (minor < 6) no(at + ".reach needs plugin API 1.6 (set api to \"1.6\")");
    const J &r = p["reach"];
    if (!r.isArr() || r.size() != 2 || !wholeIn(r.at(0), 0, 127) || !wholeIn(r.at(1), 0, 127)) no(at + ".reach: [low, high], whole keys 0-127");
    p.remove("reach");
  }
  if (p.has("fixedVelocity")) {
    if (!p["fixedVelocity"].isNum()) no(at + ".fixedVelocity: a number");
    p.remove("fixedVelocity");
  }
  if (p.has("params")) {
    const J &o = p["params"];
    if (!o.isObj()) no(at + ".params: an object");
    if (o.size() > 64) no(at + ".params: at most 64", "too-large");
    for (const auto &[k, v] : o.fields()) {
      bool ok = !k.empty() && k.size() <= 64 && !(k[0] >= '0' && k[0] <= '9') && (v.isBool() || v.isNum());
      for (const char c : k) ok = ok && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_');
      if (!ok) no(at + ".params: a control's key with a number, true or false");
    }
    p.remove("params");
  }
  fits(p, shape()["place"], at);
}

void make(const J &a, int minor) {
  only(a, {"name", "song", "force"}, "");
  if (!a["name"].isStr() || a["name"].str().empty() || text::length(a["name"].str()) > 240) no("name: 1-60 characters");
  if (a.has("force") && !a["force"].isBool()) no("force: true or false");
  const J &song = a["song"];
  if (!song.isObj()) no("song: an object");
  only(song, {"key", "tempo", "volume", "notes", "halfMemory", "places", "fx"}, "song");
  if (song.has("halfMemory")) {
    if (minor < 6) no("song.halfMemory needs plugin API 1.6 (set api to \"1.6\")");
    if (!song["halfMemory"].isBool()) no("song.halfMemory: true or false");
  }
  if (song.has("key")) {
    const std::string &k = song["key"].str();
    size_t i = 0;
    bool ok = !k.empty() && k[0] >= 'A' && k[0] <= 'G';
    if (ok) ++i;
    if (ok && i < k.size() && (k[i] == '#' || k[i] == 'b')) ++i;
    if (ok && i < k.size() && k[i] == 'm') ++i;
    if (!ok || i != k.size()) no("song.key: a key name like G, Bb or F#m");
  }
  if (song.has("tempo") && !song["tempo"].null() && !song["tempo"].isNum()) no("song.tempo: a number");
  if (song.has("volume") && !song["volume"].isNum()) no("song.volume: a number");
  if (song.has("notes")) {
    if (!song["notes"].isStr()) no("song.notes: text");
    if (utf16(song["notes"].str()) > 2000) no("song.notes: at most 2000 characters", "too-large");
  }
  const J &places = song["places"];
  if (!places.isArr() || !places.size()) no("song.places: 1-16 places");
  if (places.size() > 16) no("song.places: at most 16", "too-large");
  for (size_t i = 0; i < places.size(); ++i) checkPlace(places.at(i), "places[" + std::to_string(i) + "]", minor);
  if (song.has("fx")) fits(song["fx"], shape()["fx"], "fx");
}

}  // namespace

Refusal check(const std::string &method, const J &a, int minor) {
  try {
    if (method == "songs.make") {
      make(a, minor);
    } else if (method == "songs.list") {
      only(a, {}, "");
    } else if (method == "songs.read" || method == "songs.remove") {
      only(a, {"id"}, "");
      if (!a["id"].isStr() || a["id"].str().empty() || text::length(a["id"].str()) > 128) no("id: a song's id");
    } else if (method == "instruments.find") {
      only(a, {"name", "kind", "limit"}, "");
      if (a.has("name")) checkText(a["name"], "name");
      if (a.has("kind")) checkKind(a["kind"], "kind");
      if (a.has("limit") && !wholeIn(a["limit"], 1, 50)) no("limit: 1-50");
    }
    return std::nullopt;
  } catch (const No &x) {
    return Error{x.e.code, method + " " + x.e.message};
  }
}

}  // namespace songs

Refusal checkSetlist(const std::string &method, const J &a) {
  const auto bad = [&method](const std::string &why, const char *code = "invalid") { return Error{code, method + why}; };
  if (method == "setlist.undo") return a.size() ? Refusal(bad(" takes no arguments")) : std::nullopt;
  if (method != "setlist.set") return std::nullopt;
  if (const auto k = unknown(a, {"name", "items", "hands"}); !k.empty()) return bad(": unknown field " + k);
  if (!a["name"].isStr() || a["name"].str().empty() || text::length(a["name"].str()) > 240) return bad(" name: 1-60 characters");
  if (a.has("hands") && a["hands"].str() != "follow" && a["hands"].str() != "keep") return bad(" hands: \"follow\" or \"keep\"");
  const J &items = a["items"];
  if (!items.isArr()) return bad(" items: an array");
  if (items.size() > 100) return bad(" items: at most 100", "too-large");
  for (size_t i = 0; i < items.size(); ++i) {
    const J &o = items.at(i);
    const std::string at = " items[" + std::to_string(i) + "]";
    if (!o.isObj() || !unknown(o, {"song", "key"}).empty() || !o["song"].isStr() || o["song"].str().empty() || text::length(o["song"].str()) > 128) {
      return bad(at + ": {song, key?}");
    }
    if (o.has("key") && (!o["key"].isStr() || o["key"].str().empty() || text::length(o["key"].str()) > 4)) {
      return bad(at + ".key: a key name like G, Bb or F#m");
    }
  }
  return std::nullopt;
}

namespace keys {
Refusal check(const J &a) {
  if (a["on"].isBool()) return std::nullopt;
  return Error{"invalid", "keys.listen {on}: on is true or false"};
}
J data(const std::string &name, const J &d) {
  if (name == "keys.forget") {
    static const std::set<std::string> reasons = {"panic", "song", "audio", "page"};
    return reasons.count(d["reason"].str()) ? J::obj({{"reason", d["reason"]}}) : J();
  }
  if (name != "keys.notes" || !d["now"].isNum() || d["now"].num() < 0 || !d["playing"].isBool() || !d["notes"].isArr() || d["notes"].size() > 64) return {};
  J notes = J::arr();
  for (const J &n : d["notes"].items()) {
    if (!wholeIn(n["note"], 0, 127) || !wholeIn(n["vel"], 1, 127) || !n["at"].isNum() || n["at"].num() < 0 || !numIn(n["dur"], 0, 600)) return {};
    notes.push(J::obj({{"note", n["note"]}, {"vel", n["vel"]}, {"at", n["at"]}, {"dur", n["dur"]}}));
  }
  return J::obj({{"now", d["now"]}, {"playing", d["playing"]}, {"notes", notes}});
}
}  // namespace keys

// ---- the panel -----------------------------------------------------------------------------------------------------

namespace {

constexpr size_t kItems = 48, kOptionsMax = 48, kOptionsBefore16 = 24;
constexpr int kMini = 4;

struct Type {
  std::set<std::string> fields;
  std::vector<const char *> required;
  bool input = false, mini = false;
};
const std::map<std::string, Type> &types() {
  static const std::map<std::string, Type> t = {
      {"heading", {{"text"}, {"text"}}},
      {"text", {{"text", "tone"}, {"text"}, false, true}},
      {"button", {{"label", "style", "pressed", "disabled"}, {"label"}, true, true}},
      {"toggle", {{"label", "value", "disabled"}, {"label", "value"}, true, true}},
      {"choice", {{"label", "options", "value", "disabled"}, {"options", "value"}, true, true}},
      {"slider", {{"label", "min", "max", "step", "value", "valueText", "disabled"}, {"label", "min", "max", "value"}, true, true}},
      {"row", {{"items"}, {"items"}}},
      {"status", {{"text"}, {"text"}, false, true}},
      {"surround", {{}, {}}},
  };
  return t;
}

[[noreturn]] void bad(const std::string &why) { throw Error{"invalid", why}; }

std::string shownText(const J &v, const std::string &field, int max, bool required) {
  if (!v.isStr()) bad(field + " must be a string");
  std::string t = text::display(v.str(), max);
  if (required && t.empty()) bad(field + " is empty");
  return t;
}
bool optionValue(const J &v) { return v.isNum() || (v.isStr() && text::isPlain(v.str(), 1, 64)); }

J cleanItem(const J &o, bool inRow, const std::string &at) {
  if (!o.isObj()) bad(at + " must be an object");
  const auto t = types().find(o["type"].str());
  if (!o["type"].isStr() || t == types().end()) {
    bad(at + ".type " + (o["type"].isStr() ? "\"" + text::display(o["type"].str(), 24) + "\"" : "missing") + " is not an item type");
  }
  const std::string &type = t->first;
  const Type &rule = t->second;
  if (inRow && type != "button" && type != "toggle") bad(at + ": a row holds buttons and toggles only");
  std::set<std::string> known = rule.fields;
  known.insert({"type", "id"});
  if (rule.mini) known.insert("mini");
  if (const auto k = unknown(o, known); !k.empty()) bad(at + ": a " + type + " has no field " + text::display(k, 32));
  for (const char *k : rule.required) {
    if (o[k].none() || (o[k].null() && std::string(k) != "value")) bad(at + ": a " + type + " needs " + k);
  }
  J out = J::obj({{"type", type}});
  if (o.has("id")) {
    if (!o["id"].isStr() || !text::isWord(o["id"].str(), 32, "_-")) bad(at + ".id must be 1 to 32 of a-z, 0-9, _ and -");
    out.set("id", o["id"]);
  } else if (rule.input) {
    bad(at + ": a " + type + " needs an id (it sends input)");
  }
  for (const char *k : {"disabled", "pressed", "mini"}) {
    if (o[k].none()) continue;
    if (!o[k].isBool()) bad(at + "." + k + " must be true or false");
    out.set(k, o[k]);
  }
  if (type == "heading" || type == "status" || type == "text") {
    out.set("text", shownText(o["text"], at + ".text", 200, true));
    if (o.has("tone")) {
      const std::string &tone = o["tone"].str();
      if (tone != "plain" && tone != "muted" && tone != "warn") bad(at + ".tone must be plain, muted or warn");
      out.set("tone", tone);
    }
  } else if (type == "button") {
    out.set("label", shownText(o["label"], at + ".label", 40, true));
    if (o.has("style")) {
      if (o["style"].str() != "primary" && o["style"].str() != "plain") bad(at + ".style must be primary or plain");
      out.set("style", o["style"]);
    }
  } else if (type == "toggle") {
    out.set("label", shownText(o["label"], at + ".label", 40, true));
    if (!o["value"].isBool()) bad(at + ".value must be true or false");
    out.set("value", o["value"]);
  } else if (type == "choice") {
    if (o.has("label")) out.set("label", shownText(o["label"], at + ".label", 40, false));
    const J &opts = o["options"];
    if (!opts.isArr() || opts.size() < 2 || opts.size() > kOptionsMax) bad(at + ".options must be a list of 2 to 48 options");
    J clean = J::arr();
    for (size_t i = 0; i < opts.size(); ++i) {
      const std::string f = at + ".options[" + std::to_string(i) + "]";
      const J &d = opts.at(i);
      if (!d.isObj()) bad(f + " must be {value, label}");
      if (const auto k = unknown(d, {"value", "label"}); !k.empty()) bad(f + " has no field " + text::display(k, 32));
      if (!optionValue(d["value"])) bad(f + ".value must be a string of 1 to 64 characters or a number");
      for (const J &c : clean.items()) {
        if (c["value"] == d["value"]) bad(f + ".value is listed twice");
      }
      clean.push(J::obj({{"value", d["value"]}, {"label", shownText(d["label"], f + ".label", 24, true)}}));
    }
    J value = nullptr;
    if (!o["value"].null()) {
      for (const J &c : clean.items()) {
        if (c["value"] == o["value"]) value = o["value"];
      }
      if (value.null()) bad(at + ".value is not one of its options");
    }
    out.set("options", clean);
    out.set("value", value);
  } else if (type == "slider") {
    out.set("label", shownText(o["label"], at + ".label", 40, true));
    if (!o["min"].isNum() || !o["max"].isNum() || o["min"].num() >= o["max"].num()) bad(at + ": min and max must be numbers with min < max");
    out.set("min", o["min"]).set("max", o["max"]);
    if (o.has("step")) {
      if (!o["step"].isNum() || o["step"].num() <= 0) bad(at + ".step must be > 0");
      out.set("step", o["step"]);
    }
    if (!o["value"].isNum()) bad(at + ".value must be a number");
    out.set("value", std::clamp(o["value"].num(), o["min"].num(), o["max"].num()));
    if (o.has("valueText")) out.set("valueText", shownText(o["valueText"], at + ".valueText", 40, false));
  } else if (type == "row") {
    const J &m = o["items"];
    if (!m.isArr() || !m.size() || m.size() > 4) bad(at + ".items must be a list of 1 to 4 buttons or toggles");
    J clean = J::arr();
    for (size_t i = 0; i < m.size(); ++i) clean.push(cleanItem(m.at(i), true, at + ".items[" + std::to_string(i) + "]"));
    out.set("items", clean);
  }
  return out;
}

template <class F>
void eachItem(const J &items, F f) {  // rows' members too, in order
  for (const J &it : items.items()) {
    f(it);
    for (const J &m : it["items"].items()) f(m);
  }
}
int marked(const J &items) {
  int n = 0;
  eachItem(items, [&n](const J &x) { n += x["mini"].yes(); });
  return n;
}
const Error kTooMany{"invalid", "at most 4 items may have mini"};

/** The item with this id, in the list or in a row of it. */
J *seek(J &items, const std::string &id, bool &inRow) {
  for (J &it : items.items()) {
    inRow = false;
    if (it["id"].isStr() && it["id"].str() == id) return &it;
    if (!it.has("items")) continue;
    for (J &m : it.get("items").items()) {
      inRow = true;
      if (m["id"].isStr() && m["id"].str() == id) return &m;
    }
  }
  return nullptr;
}

}  // namespace

Refusal PanelModel::check(const J &raw, J &clean) {
  if (!raw.isArr()) return Error{"invalid", "panel.set {items}: items must be a list"};
  size_t n = 0;
  for (const J &x : raw.items()) n += 1 + (x["items"].isArr() ? x["items"].size() : 0);
  if (n > kItems) return Error{"too-large", "a panel has at most 48 items (rows' too): " + std::to_string(n)};
  try {
    J out = J::arr();
    for (size_t i = 0; i < raw.size(); ++i) out.push(cleanItem(raw.at(i), false, "items[" + std::to_string(i) + "]"));
    std::set<std::string> seen;
    std::string twice;
    eachItem(out, [&](const J &x) {
      if (x["id"].isStr() && !seen.insert(x["id"].str()).second && twice.empty()) twice = x["id"].str();
    });
    if (!twice.empty()) return Error{"invalid", "id " + twice + " is used twice"};
    if (marked(out) > kMini) return kTooMany;
    clean = std::move(out);
    return std::nullopt;
  } catch (const Error &e) {
    return e;
  }
}

Refusal PanelModel::set(const J &args) {
  J clean;
  if (auto e = check(args["items"], clean)) return e;
  items_ = std::move(clean);
  return std::nullopt;
}

Refusal PanelModel::update(const J &args) {
  if (items_.none()) return Error{"invalid", "panel.update: send panel.set first"};
  if (!args["id"].isStr()) return Error{"invalid", "panel.update {id, props}: id must be a string"};
  if (!args["props"].isObj()) return Error{"invalid", "panel.update {id, props}: props must be an object"};
  for (const char *k : {"type", "id", "items"}) {
    if (args["props"].has(k)) return Error{"invalid", std::string("panel.update can't change ") + k};
  }
  J next = items_;
  bool inRow = false;
  J *it = seek(next, args["id"].str(), inRow);
  if (!it) return Error{"invalid", "panel.update: no item has id " + text::display(args["id"].str(), 32)};
  J merged = *it;
  for (const auto &[k, v] : args["props"].fields()) merged.set(k, v);
  try {
    *it = cleanItem(merged, inRow, args["id"].str());
  } catch (const Error &e) {
    return e;
  }
  if (marked(next) > kMini) return kTooMany;
  items_ = std::move(next);
  return std::nullopt;
}

J PanelModel::find(const std::string &id) const {
  J out;
  eachItem(items_, [&](const J &x) {
    if (out.none() && x["id"].isStr() && x["id"].str() == id) out = x;
  });
  return out;
}

J PanelModel::input(const std::string &id, const J &value) {
  bool inRow = false;
  J *it = seek(items_, id, inRow);
  if (!it || (*it)["disabled"].yes()) return {};
  const std::string type = (*it)["type"].str();
  J data = J::obj({{"id", id}});
  if (type == "button") return data;
  J next;
  if (type == "toggle" && value.isBool()) {
    next = value;
  } else if (type == "choice") {
    for (const J &o : (*it)["options"].items()) {
      if (o["value"] == value) next = value;
    }
  } else if (type == "slider" && value.isNum()) {
    next = std::clamp(value.num(), (*it)["min"].num(), (*it)["max"].num());
  }
  if (next.none()) return {};
  it->set("value", next);
  return data.set("value", next);
}

bool isLongChoice(const J &x) { return x["options"].isArr() && x["options"].size() > kOptionsBefore16; }
bool hasLongChoice(const J &items) {
  for (const J &x : items.items()) {
    if (isLongChoice(x) || hasLongChoice(x["items"])) return true;
  }
  return false;
}
bool hasMini(const J &items) {
  for (const J &x : items.items()) {
    if (x.has("mini") || hasMini(x["items"])) return true;
  }
  return false;
}

Refusal checkSettingsSet(const J &args, const Manifest &m, J &set, std::vector<std::string> &unset) {
  const J &values = args["values"];
  if (!values.isObj() || !values.size() || values.size() > 32) return Error{"invalid", "settings.set {values}: an object of 1 to 32 settings"};
  const auto pinned = pinnedSettings(m);
  set = J::obj();
  unset.clear();
  std::vector<std::string> names;
  for (const auto &[k, v] : values.fields()) names.push_back(k);
  std::sort(names.begin(), names.end());
  for (const std::string &k : names) {
    const std::string at = "settings.set: " + text::display(k, 64);
    const J *f = nullptr;
    for (const J &x : m.settings.items()) {
      if (x["key"].str() == k) f = &x;
    }
    if (!f) return Error{"invalid", at + " is not a setting of this plugin"};
    const std::string &type = (*f)["type"].str();
    if (type == "secret") return Error{"invalid", at + " is a secret, typed by the user in Settings"};
    if (pinned.count(k)) {
      return Error{"invalid", at + " holds a network address the user typed; changing it would move the plugin's network grant"};
    }
    const J &v = values[k];
    if (v.null() && !(type == "number" && (*f)["off"].yes())) {
      if ((*f)["required"].yes()) return Error{"invalid", at + " is required, so it can't be cleared"};
      unset.push_back(k);
      continue;
    }
    if (!fitsSetting(v, *f)) return Error{"invalid", "settings.set: the value for " + text::display(k, 64) + " doesn't fit the field"};
    set.set(k, v);
  }
  return std::nullopt;
}

PanelTab panelTab(const std::string &run, Kind kind, const std::string &blocked, bool paused, bool missing, bool approved) {
  if (run == "running") return {"running", false, ""};
  if (run == "starting" || run == "restarting") return {"starting", false, ""};
  if (run == "stopping") return {"stopped", false, "Stopping…"};
  if (run == "suspended") return {"stopped", false, "Suspended until Worship Rig restarts: it sent too many messages"};
  if (!blocked.empty()) return {"stopped", false, text::display(blocked, 120)};
  if (!approved) return {"stopped", false, "Needs approval in Settings › Plugins"};
  if (paused && kind == Kind::Integration) return {"stopped", false, "Pause all plugins is on (Settings › Plugins)"};
  if (missing) return {"stopped", false, "Fill in its settings first (Settings › Plugins)"};
  return {"stopped", true, ""};
}

// ---- the window ----------------------------------------------------------------------------------------------------

std::string windowTitle(const std::string &name) { return text::display(name, text::kName) + " (plugin)"; }

Box windowPlace(const std::optional<Box> &saved, Box size, Box least, const std::vector<Box> &screens) {
  if (screens.empty()) return size;
  const auto overlap = [](const Box &a, const Box &b) {
    const double w = std::min(a.x + a.w, b.x + b.w) - std::max(a.x, b.x);
    const double h = std::min(a.y + a.h, b.y + b.h) - std::max(a.y, b.y);
    return w > 0 && h > 0 ? w * h : 0;
  };
  Box want = size;
  Box screen = screens[0];
  bool centre = true;
  if (saved && std::isfinite(saved->x) && std::isfinite(saved->y) && std::isfinite(saved->w) && std::isfinite(saved->h) && saved->w > 0 && saved->h > 0) {
    want = *saved;
    double most = 0;
    for (const Box &s : screens) {
      if (const double a = overlap(s, want); a > most) {
        most = a;
        screen = s;
        centre = false;
      }
    }
  }
  const double w = std::min(std::max(want.w, least.w), screen.w);
  const double h = std::min(std::max(want.h, least.h), screen.h);
  if (centre) return {std::round(screen.x + (screen.w - w) / 2), std::round(screen.y + (screen.h - h) / 2), w, h};
  return {std::min(std::max(want.x, screen.x), screen.x + screen.w - w), std::min(std::max(want.y, screen.y), screen.y + screen.h - h), w, h};
}

static const std::string kHead = R"({"v":1,"t":"event","name":"window.message","data":{"data":)";
size_t WindowInbox::wrap() { return kHead.size() + 2; }
bool WindowInbox::take(const std::string &text, double now) {
  return !text.empty() && text.size() + wrap() <= max_ && bucket_.take(now) && queue_.add(text.size());
}
std::string WindowInbox::event(const std::string &json) { return J::parse(json) ? kHead + json + "}}" : ""; }

std::vector<std::string> openFeatures(const J &up, bool window) {
  std::vector<std::string> names = {"rtc", "wt", "md", "sp"};
  if (window) names.insert(names.end(), {"ac", "cb", "sh"});
  std::erase_if(names, [&up](const std::string &k) { return up[k].str() == "undefined"; });
  return names;
}

}  // namespace rigplug
