#include "manifest.h"

#include <algorithm>
#include <cmath>
#include <functional>

#include "../base/text.h"
#include "store.h"

namespace rigplug {
namespace {

using Names = std::set<std::string, std::less<>>;

bool digit(char c) { return c >= '0' && c <= '9'; }
bool lowerAlpha(char c) { return c >= 'a' && c <= 'z'; }
bool alpha(char c) { return lowerAlpha(static_cast<char>(c | 32)); }
bool alnum(char c) { return alpha(c) || digit(c); }
bool all(std::string_view s, bool (*ok)(char)) { return std::all_of(s.begin(), s.end(), ok); }

/** (0|[1-9][0-9]*) */
bool number(std::string_view s) { return !s.empty() && all(s, digit) && (s.size() == 1 || s[0] != '0'); }

struct Semver {
  long long n[3] = {0, 0, 0};
  std::string pre;
};

/** `semver` also wants every number within 9 digits; the pattern alone doesn't. */
bool parseSemver(std::string_view s, Semver *out, bool shortNumbers) {
  const std::size_t plus = s.find('+');
  if (plus != std::string_view::npos) {
    for (const std::string &p : split(s.substr(plus + 1), '.'))
      if (p.empty() || !all(p, [](char c) { return alnum(c) || c == '-'; })) return false;
    s = s.substr(0, plus);
  }
  std::string_view pre;
  const std::size_t dash = s.find('-');
  if (dash != std::string_view::npos) {
    pre = s.substr(dash + 1);
    for (const std::string &p : split(pre, '.')) {
      if (p.empty() || !all(p, [](char c) { return alnum(c) || c == '-'; })) return false;
      if (all(p, digit) && !number(p)) return false;
    }
    s = s.substr(0, dash);
  }
  const std::vector<std::string> n = split(s, '.');
  if (n.size() != 3) return false;
  for (int i = 0; i < 3; ++i) {
    const std::string &x = n[static_cast<std::size_t>(i)];
    if (!number(x)) return false;
    if (x.size() > 9) {
      if (shortNumbers) return false;
    } else if (out) {
      out->n[i] = std::stoll(x);
    }
  }
  if (out) out->pre = pre;
  return true;
}

/** Semver 11.4: numbers by value and below text, a longer list last. */
int comparePre(const std::string &a, const std::string &b) {
  const std::vector<std::string> x = split(a, '.'), y = split(b, '.');
  for (std::size_t i = 0; i < x.size() && i < y.size(); ++i) {
    if (x[i] == y[i]) continue;
    const bool p = all(x[i], digit), q = all(y[i], digit);
    if (p != q) return p ? -1 : 1;
    if (p && x[i].size() != y[i].size()) return x[i].size() < y[i].size() ? -1 : 1;
    return x[i] < y[i] ? -1 : 1;
  }
  return x.size() == y.size() ? 0 : x.size() < y.size() ? -1 : 1;
}

bool licence(std::string_view s) {
  return !s.empty() && alnum(s[0]) && all(s, [](char c) { return alnum(c) || c == '.' || c == '+' || c == '-'; });
}
bool actionName(std::string_view s) {
  for (const std::string &p : split(s, '.'))
    if (p.empty() || !alpha(p[0]) || !all(p, alnum)) return false;
  return true;
}
bool settingKey(std::string_view s) {
  return !s.empty() && s.size() <= 64 && alpha(s[0]) && all(s, [](char c) { return alnum(c) || c == '_'; });
}
bool exportName(std::string_view s) {
  return !s.empty() && s.size() <= 64 && alpha(s[0]) && all(s, [](char c) { return alnum(c) || c == '.' || c == '-'; });
}
bool hostText(std::string_view s) {
  return !s.empty() && s.size() <= 253 && all(s, [](char c) { return alnum(c) || c == '.' || c == ':' || c == '-'; });
}
bool netHost(std::string_view s) { return s.starts_with("$setting:") ? settingKey(s.substr(9)) : hostText(s); }

bool ip4(std::string_view s) {
  const std::vector<std::string> p = split(s, '.');
  return p.size() == 4 && std::all_of(p.begin(), p.end(), [](const std::string &x) {
           return number(x) && x.size() <= 3 && std::stoi(x) <= 255;
         });
}
bool ip6(std::string_view s) {
  if (s.size() > 45) return false;
  int groups = 0;
  bool gap = false;
  std::size_t i = 0;
  if (s.starts_with("::")) {
    gap = true;
    i = 2;
    if (i == s.size()) return true;
  }
  while (true) {
    const std::size_t e = std::min(s.find(':', i), s.size());
    const std::string_view g = s.substr(i, e - i);
    if (e == s.size() && g.find('.') != std::string_view::npos) {
      if (!ip4(g)) return false;
      groups += 2;
      break;
    }
    if (g.empty() || g.size() > 4 || !all(g, [](char c) { return digit(c) || ((c | 32) >= 'a' && (c | 32) <= 'f'); }))
      return false;
    ++groups;
    if (e == s.size()) break;
    i = e + 1;
    if (i == s.size()) return false;
    if (s[i] == ':') {
      if (gap) return false;
      gap = true;
      if (++i == s.size()) break;
    }
  }
  return gap ? groups < 8 : groups == 8;
}
/** A `lan` entry's literal host: an address, `<name>.local`, or one label (RigNetHost.parse, then lanHostOK). */
bool lanHost(const std::string &host) {
  if (host.find(':') != std::string::npos) return ip6(host);
  if (ip4(host)) return true;
  const std::string low = lower(host);
  const std::vector<std::string> l = split(low, '.');
  for (const std::string &x : l)
    if (x.empty() || x.size() > 63 || x.front() == '-' || x.back() == '-' ||
        !all(x, [](char c) { return lowerAlpha(c) || digit(c) || c == '-'; }))
      return false;
  if (all(l.back(), digit) || l.back().starts_with("0x") || l.back() == "localhost") return false;
  return l.size() == 1 || (l.size() == 2 && l[1] == "local");
}

const Names kTopLevel = {"api", "id", "name", "version", "author", "description", "kind", "minRig", "entry", "license",
                         "permissions", "settings", "settingsVersion", "importer", "integration", "content", "panel",
                         "window", "sounds", "soundPack"};
const Names kTopics = {"song", "setlist", "snapshot", "transport", "lock", "library.index", "library.charts"};
const Names kTargets = {"samples", "pads", "patches"};
const Names kProtos = {"ws", "wss", "http", "https"};
const Names kSettingTypes = {"text", "number", "bool", "choice", "lan-host", "secret", "map"};

const Names &permissionsOf(Manifest::Kind k) {
  static const Names importer = {"read", "write", "convert", "quotaGB", "notify", "panel"};
  static const Names integration = {"read", "actions", "net", "exports", "notify", "play", "setlist", "window",
                                    "sounds", "songs", "keys", "panel"};
  static const Names none;
  return k == Manifest::Kind::importer ? importer : k == Manifest::Kind::integration ? integration : none;
}

struct Refused {
  std::string code, field, message;
};
[[noreturn]] void bad(std::string field, std::string message, std::string code = "invalid") {
  throw Refused{std::move(code), std::move(field), std::move(message)};
}

/** One pass over a manifest; the first problem is thrown. */
struct Checker {
  const J &o;
  const std::string &rig;

  static std::string string(const std::string &field, const J &v, const std::string &label,
                            bool (*ok)(std::string_view) = nullptr, const std::string &hint = "") {
    const std::string &name = label.empty() ? field : label;
    if (!v.isStr()) bad(field, name + " must be a string");
    if (v.str().empty()) bad(field, name + " is empty");
    if (ok && !ok(v.str())) bad(field, name + " is not valid" + (hint.empty() ? "" : ": " + hint));
    return v.str();
  }
  static std::string plain(const std::string &field, const J &v, const std::string &label, int min, int max) {
    const std::string &name = label.empty() ? field : label;
    if (!v.isStr()) bad(field, name + " must be a string");
    if (min > 0 && v.str().empty()) bad(field, name + " is empty");
    if (!text::isPlain(v.str(), min, max))
      bad(field, name + " must be " + (min > 0 ? std::to_string(min) + " to " : "at most ") + std::to_string(max) +
                     " characters with no control or bidi characters");
    return v.str();
  }
  static void only(const J &d, const Names &allowed, const std::string &field) {
    std::set<std::string> keys;
    for (const J::Field &f : d.fields()) keys.insert(f.first);
    for (const std::string &k : keys)
      if (!allowed.contains(k))
        bad(field.empty() ? k : field + "." + k, "unknown field " + k + (field.empty() ? "" : " in " + field));
  }
  static const std::vector<J> &list(const std::string &field, const J &v, bool unique, std::size_t max = SIZE_MAX) {
    if (!v.isArr()) bad(field, field + " must be a list");
    if (v.items().empty()) bad(field, field + " is empty");
    if (v.size() > max) bad(field, field + " has more than " + std::to_string(max) + " items");
    std::set<std::string> seen;
    if (unique)
      for (const J &x : v.items())
        if (!seen.insert(x.sorted()).second) bad(field, field + " lists an item twice");
    return v.items();
  }
  static void yes(const J &p, const char *name, const std::string &message) {
    if (p.has(name) && !p[name].yes()) bad(std::string("permissions.") + name, message);
  }

  Manifest check() {
    only(o, kTopLevel, "");
    for (const char *k : {"api", "id", "name", "version", "author", "kind", "minRig", "license", "permissions"})
      if (!o.has(k)) bad(k, std::string(k) + " is missing");
    Manifest m;
    m.raw = o;
    m.api = string("api", o["api"], "", [](std::string_view s) {
      const std::vector<std::string> p = split(s, '.');
      return p.size() == 2 && number(p[0]) && number(p[1]);
    }, "MAJOR.MINOR, e.g. \"1.0\"");
    const std::vector<std::string> v = split(m.api, '.');
    if (v[0] != std::to_string(kApiMajor) || v[1].size() > 3 || std::stoi(v[1]) > kApiMinor)
      bad("api", "needs plugin API " + m.api + "; this Worship Rig has " + std::to_string(kApiMajor) + "." +
                     std::to_string(kApiMinor), "api-version");
    m.minor = std::stoi(v[1]);
    m.id = string("id", o["id"], "");
    if (!validId(m.id))
      bad("id", "id is not valid: reverse-DNS, [a-z0-9.-], 3 to 64 characters (com.example.my-plugin)");
    m.reserved = m.id == "com.ryanmye" || m.id.starts_with("com.ryanmye.");
    m.name = plain("name", o["name"], "", 1, 64);
    m.version = string("version", o["version"], "", [](std::string_view s) { return parseSemver(s, nullptr, false); },
                       "semver, e.g. 1.2.3");
    m.author = plain("author", o["author"], "", 1, 100);
    if (o.has("description")) m.description = plain("description", o["description"], "", 0, 1000);
    m.license = string("license", o["license"], "", licence, "one SPDX id (MIT) or LicenseRef-…");
    const std::string kind = string("kind", o["kind"], "");
    if (kind == "importer") m.kind = Manifest::Kind::importer;
    else if (kind == "integration") m.kind = Manifest::Kind::integration;
    else if (kind == "content") m.kind = Manifest::Kind::content;
    else bad("kind", "kind must be importer, integration or content");
    const bool content = m.kind == Manifest::Kind::content;
    m.minRig = string("minRig", o["minRig"], "", [](std::string_view s) {
      const std::vector<std::string> p = split(s, '.');
      return p.size() == 3 && std::all_of(p.begin(), p.end(), [](const std::string &x) { return number(x); });
    }, "a Worship Rig version, e.g. 2.0.0");
    if (compareVersions(m.minRig, rig).value_or(1) > 0)
      bad("minRig", "needs Worship Rig " + m.minRig + " (this is " + rig + ")", "api-version");

    for (const char *k : {"importer", "integration", "content"})
      if (k != kind && o.has(k)) bad(k, std::string(k) + " is not allowed when kind is " + kind);
    const bool soundsOnly = content && o.has("soundPack");  // a sound pack: nothing but its sounds
    if (soundsOnly && o.has("content"))
      bad("content", "content is not allowed beside soundPack: a sound pack has only its sounds");
    if (!o.has(kind) && !soundsOnly) bad(kind, kind + " is missing (kind " + kind + " needs it)");

    if (content) {
      for (const char *k : {"entry", "settings", "settingsVersion"})
        if (o.has(k)) bad(k, std::string("a content pack runs no code: no ") + k);
    } else {
      if (!o.has("entry")) bad("entry", "entry is missing");
      m.entry = string("entry", o["entry"], "");
      if (!validRelativePath(m.entry) || !m.entry.ends_with(".js"))
        bad("entry", "entry is not valid: a .js file inside the plugin folder (ASCII, no '..', no '/' first)");
    }
    if (!o["permissions"].isObj()) bad("permissions", "permissions must be an object");
    m.permissions = o["permissions"];
    const J &p = m.permissions;
    if (o.has("settingsVersion")) {
      const J &s = o["settingsVersion"];
      if (!s.isInt() || s.num() < 1 || s.num() > 1e9)
        bad("settingsVersion", "settingsVersion must be a whole number of 1 or more");
      m.settingsVersion = static_cast<int>(s.num());
    }
    settings(m);
    const auto needs = [&](const char *k, int minor) {
      if (p.has(k) && m.minor < minor) {
        const std::string api = "1." + std::to_string(minor);
        bad(std::string("permissions.") + k, std::string(k) + " needs plugin API " + api + " (set api to \"" + api + "\")");
      }
    };
    needs("play", 1);
    needs("setlist", 1);
    needs("songs", 4);
    needs("keys", 7);
    if (p.has("keys") && p.has("net"))  // what it hears can't leave the computer
      bad("permissions.keys", "a plugin that hears the player's notes can't have net");
    permissions(m);
    if (!soundsOnly) block(m, kind);
    else if (p.size()) bad("permissions", "a sound pack asks for no permissions");
    panel(m);
    window(m, kind);
    recordings(m, kind);
    if (o.has("soundPack")) {
      if (m.kind == Manifest::Kind::importer) bad("soundPack", "soundPack is not allowed when kind is " + kind);
      const int least = content ? 7 : 6;
      if (m.minor < least) {
        const std::string api = "1." + std::to_string(least);
        bad("soundPack", "soundPack needs plugin API " + api + " (set api to \"" + api + "\")");
      }
      Result<PackSpec> pack = parsePack(o["soundPack"]);
      if (!pack) bad("soundPack", pack.error().message);
      m.pack = *pack;
      if (content && !m.pack->downloads()) bad("soundPack", "soundPack needs url, sha256 and size when kind is content");
    }
    return m;
  }

  void settings(Manifest &m) {
    m.settings = J::arr();
    if (!o.has("settings")) return;
    if (!o["settings"].isArr()) bad("settings", "settings must be a list");
    if (o["settings"].size() > 32) bad("settings", "settings has more than 32 fields");
    std::set<std::string> keys;
    J defaults = J::obj();
    std::size_t i = 0;
    for (const J &d : o["settings"].items()) {
      const std::string f = "settings[" + std::to_string(i++) + "]";
      if (!d.isObj()) bad(f, f + " must be an object");
      for (const char *r : {"key", "type", "label"})
        if (!d.has(r)) bad(f, f + "." + r + " is missing");
      const std::string key =
          string(f, d["key"], f + ".key", settingKey, "a letter, then letters, digits or _ (at most 64)");
      const std::string type = d["type"].str();
      if (!kSettingTypes.contains(type))
        bad(f, f + ".type must be one of bool, choice, lan-host, map, number, secret, text");
      plain(f, d["label"], f + ".label", 1, 200);
      Names allowed = {"key", "type", "label", "required"};
      if (type != "secret") allowed.insert("default");
      if (type == "number") allowed.insert({"min", "max", "off"});
      if (type == "choice") allowed.insert("choices");
      only(d, allowed, f);
      if (!keys.insert(key).second) bad(f, "settings key " + key + " appears twice");
      for (const char *b : {"required", "off"})
        if (d.has(b) && !d[b].isBool()) bad(f, f + "." + b + " must be true or false");
      for (const char *n : {"min", "max"})
        if (d.has(n) && !d[n].isNum()) bad(f, f + "." + n + " must be a number");
      std::vector<std::string> choices;
      if (type == "choice") {
        if (!d.has("choices")) bad(f, f + ".choices is missing");
        for (const J &c : list(f + ".choices", d["choices"], false, 64)) {
          if (!c.isObj()) bad(f, f + ".choices are {value, label}");
          only(c, {"value", "label"}, f + ".choices");
          for (const char *r : {"value", "label"})
            if (!c.has(r)) bad(f, f + ".choices need " + r);
          const std::string v = plain(f, c["value"], f + ".choices value", 1, 64);
          plain(f, c["label"], f + ".choices label", 1, 200);
          if (std::find(choices.begin(), choices.end(), v) != choices.end()) bad(f, f + ".choices has " + v + " twice");
          choices.push_back(v);
        }
      }
      if (d.has("default")) {
        const J &v = d["default"];
        bool ok = v.isStr();
        if (type == "number") ok = v.isNum();
        else if (type == "bool") ok = v.isBool();
        else if (type == "map") ok = map(v);
        else if (type == "text") ok = ok && text::isPlain(v.str(), 0, 1024);
        else if (type == "lan-host") ok = ok && hostText(v.str());
        if (!ok) bad(f, f + ".default does not fit type " + type);
        if (type == "choice" && std::find(choices.begin(), choices.end(), v.str()) == choices.end())
          bad(f, f + ".default " + v.str() + " is not one of the choices");
        if (type == "number" && d.has("min") && v.num() < d["min"].num()) bad(f, f + ".default is below min");
        if (type == "number" && d.has("max") && v.num() > d["max"].num()) bad(f, f + ".default is above max");
        defaults.set(key, v);
      }
      if (type == "number" && d.has("min") && d.has("max") && d["min"].num() > d["max"].num())
        bad(f, f + ".min is above max");
      m.settings.push(d);
    }
    if (defaults.dump().size() > 16u << 10)
      bad("settings", "the settings defaults are over 16 KiB of JSON together");
  }

  static bool map(const J &v) {
    if (!v.isObj() || v.size() > 64) return false;
    for (const J::Field &f : v.fields())
      if (!text::isPlain(f.first, 1, 64) || !(f.second.isNum() || (f.second.isStr() && text::length(f.second.str()) <= 256)))
        return false;
    return true;
  }

  void permissions(Manifest &m) {
    const J &p = m.permissions;
    std::set<std::string> asked;
    for (const J::Field &f : p.fields()) asked.insert(f.first);
    for (const std::string &k : asked) {
      if (permissionsOf(m.kind).contains(k)) continue;
      const bool known =
          permissionsOf(Manifest::Kind::importer).contains(k) || permissionsOf(Manifest::Kind::integration).contains(k);
      bad("permissions." + k, known ? "a " + std::string(kindName(m.kind)) + " plugin cannot ask for " + k
                                    : "unknown permission " + k);
    }
    yes(p, "notify", "notify must be true (leave it out for no toasts)");
    m.notify = p["notify"].yes();
    yes(p, "play", "play must be true (leave it out for no notes)");
    yes(p, "setlist", "setlist must be true (leave it out for no setlists)");
    yes(p, "songs", "songs must be true (leave it out for no songs)");
    yes(p, "keys", "keys must be true (leave it out to hear nothing)");
    yes(p, "convert", "convert must be true (leave it out for no conversion)");
    if (p.has("quotaGB") &&
        (!p["quotaGB"].isNum() || !(p["quotaGB"].num() > 0) || p["quotaGB"].num() > Manifest::kMaxQuotaGB))
      bad("permissions.quotaGB", "quotaGB must be a number above 0 and at most 60");
    for (const char *k : {"convert", "quotaGB"})
      if (p.has(k) && !p.has("write")) bad(std::string("permissions.") + k, std::string(k) + " needs permissions.write");
    if (p.has("write"))
      for (const J &x : list("permissions.write", p["write"], true))
        if (!kTargets.contains(x.str())) bad("permissions.write", "write lists samples, pads and/or patches");
    if (p.has("read") && m.kind == Manifest::Kind::importer) {
      std::size_t i = 0;
      for (const J &d : list("permissions.read", p["read"], false, 16)) {
        const std::string f = "permissions.read[" + std::to_string(i++) + "]";
        if (!d.isObj()) bad(f, f + " must be {pick, label, types}");
        only(d, {"pick", "label", "types"}, f);
        if (d["pick"].str() != "file" && d["pick"].str() != "folder") bad(f, f + ".pick must be file or folder");
        plain(f, d["label"], f + ".label", 1, 200);
        for (const J &t : list(f + ".types", d["types"], true, 32))
          if (t.str().size() < 2 || t.str()[0] != '.' || !all(std::string_view(t.str()).substr(1), alnum))
            bad(f, f + ".types lists extensions like \".pkg\"");
      }
    } else if (p.has("read")) {
      for (const J &x : list("permissions.read", p["read"], true))
        if (!kTopics.contains(x.str()))
          bad("permissions.read",
              "read lists topics: library.charts, library.index, lock, setlist, snapshot, song, transport");
    }
    if (p.has("actions")) {
      for (const J &x : list("permissions.actions", p["actions"], true)) {
        if (!actionName(x.str())) bad("permissions.actions", "actions must be action names");
        if (const std::string why = actions::refusal(x.str()); !why.empty()) bad("permissions.actions", why);
        m.actions.push_back(x.str());
      }
    }
    if (p.has("net")) {
      std::set<std::string> hosts;
      for (const J &s : m.settings.items())
        if (s["type"].str() == "lan-host" || s["type"].str() == "text") hosts.insert(s["key"].str());
      std::size_t i = 0;
      for (const J &d : list("permissions.net", p["net"], false)) {
        const std::string f = "permissions.net[" + std::to_string(i++) + "]";
        if (!d.isObj()) bad(f, f + " must be {proto, host, port, scope}");
        only(d, {"proto", "host", "port", "scope"}, f);
        if (!kProtos.contains(d["proto"].str())) bad(f, f + ".proto must be ws, wss, http or https");
        const std::string host =
            string(f, d["host"], f + ".host", netHost, "a host name, an address or $setting:<key>");
        const bool setting = host.starts_with("$setting:");
        if (setting && !hosts.contains(host.substr(9)))
          bad(f, f + ".host names a setting that is not a lan-host or text field");
        if (!d["port"].isInt() || d["port"].num() < 1 || d["port"].num() > 65535) bad(f, f + ".port must be 1 to 65535");
        const std::string &scope = d["scope"].str();
        if (scope != "lan" && scope != "internet") bad(f, f + ".scope must be lan or internet");
        // a public name its author controls could be pointed at any device on the network
        if (scope == "lan" && !setting && !lanHost(host))
          bad(f, f + ".host under lan must be an address, a .local name, a single-label name or $setting:<key>");
      }
    }
    if (p.has("exports")) {
      std::set<std::string> names;
      std::size_t i = 0;
      for (const J &d : list("permissions.exports", p["exports"], false)) {
        const std::string f = "permissions.exports[" + std::to_string(i++) + "]";
        if (!d.isObj()) bad(f, f + " must be {name, label}");
        only(d, {"name", "label"}, f);
        for (const char *r : {"name", "label"})
          if (!d.has(r)) bad(f, f + "." + r + " is missing");
        const std::string name =
            string(f, d["name"], f + ".name", exportName, "a letter, then letters, digits, '.' or '-' (at most 64)");
        if (!names.insert(name).second) bad(f, f + ".name " + name + " is listed twice");
        plain(f, d["label"], f + ".label", 1, 200);
      }
    }
  }

  void block(const Manifest &m, const std::string &kind) {
    const J &b = o[kind];
    if (!b.isObj()) bad(kind, kind + " must be an object");
    if (m.kind == Manifest::Kind::importer) {
      only(b, {"outputs"}, kind);
      if (!b.has("outputs")) bad(kind, "an importer needs importer.outputs");
      std::set<std::string> write;
      for (const J &x : m.permissions["write"].items()) write.insert(x.str());
      for (const J &x : list("importer.outputs", b["outputs"], true)) {
        if (!kTargets.contains(x.str())) bad(kind, "importer.outputs lists samples, pads and/or patches");
        if (!write.contains(x.str()))
          bad(kind, "importer.outputs has " + x.str() + " but permissions.write does not");
      }
    } else if (m.kind == Manifest::Kind::integration) {
      only(b, {"keepPlayingOnDisconnect"}, kind);
      if (b.has("keepPlayingOnDisconnect") && !b["keepPlayingOnDisconnect"].isBool())
        bad(kind, "integration.keepPlayingOnDisconnect must be true or false");
    } else {
      if (m.permissions.size()) bad("permissions", "a content pack asks for no permissions");
      only(b, {"samples", "patchPacks", "pads"}, kind);
      if (!b.size()) bad(kind, "a content pack lists at least one folder");
      for (const char *k : {"pads", "patchPacks", "samples"})
        if (b.has(k))
          for (const J &x : list(std::string("content.") + k, b[k], true))
            if (!validRelativePath(x.str()))
              bad(kind, std::string("content.") + k + " must list folders inside the pack");
    }
  }

  void panel(Manifest &m) {
    const bool asks = m.permissions.has("panel");
    yes(m.permissions, "panel", "panel must be true (leave it out for no sidebar tab)");
    if (asks && m.minor < 1) bad("permissions.panel", "panel needs plugin API 1.1 (set api to \"1.1\")");
    if (!o.has("panel")) {
      if (asks) bad("permissions.panel", "permissions.panel needs a panel block");
      return;
    }
    if (!o["panel"].isObj()) bad("panel", "panel must be an object {title}");
    only(o["panel"], {"title"}, "panel");
    m.panelTitle = plain("panel", o["panel"]["title"], "panel.title", 1, 12);
    if (!asks) bad("panel", "panel needs permissions.panel");
  }

  void window(Manifest &m, const std::string &kind) {
    const bool asks = m.permissions.has("window");
    yes(m.permissions, "window", "window must be true (leave it out for no window)");
    if (asks && m.minor < 2) bad("permissions.window", "window needs plugin API 1.2 (set api to \"1.2\")");
    if (!o.has("window")) {
      if (asks) bad("permissions.window", "permissions.window needs a window block");
      return;
    }
    if (m.kind != Manifest::Kind::integration) bad("window", "window is not allowed when kind is " + kind);
    const J &b = o["window"];
    if (!b.isObj()) bad("window", "window must be an object {entry, title, width, height}");
    only(b, {"entry", "title", "width", "height", "minWidth", "minHeight"}, "window");
    for (const char *k : {"entry", "title", "width", "height"})
      if (!b.has(k)) bad("window", std::string("window.") + k + " is missing");
    WindowSpec w;
    w.entry = string("window", b["entry"], "window.entry");
    if (!validRelativePath(w.entry) || !w.entry.ends_with(".html"))
      bad("window",
          "window.entry is not valid: a .html file inside the plugin folder (ASCII, no '..', no '/' first)");
    w.title = plain("window", b["title"], "window.title", 1, 24);
    const auto size = [&](const char *k) {
      if (b.has(k) && (!b[k].isNum() || !std::isfinite(b[k].num()) || b[k].num() <= 0))
        bad("window", std::string("window.") + k + " must be a number above 0");
      return b[k].num();
    };
    w.width = std::clamp(std::round(size("width")), 320.0, 1600.0);
    w.height = std::clamp(std::round(size("height")), 240.0, 1200.0);
    w.minWidth = std::clamp(std::round(size("minWidth")), 320.0, w.width);
    w.minHeight = std::clamp(std::round(size("minHeight")), 240.0, w.height);
    if (!asks) bad("window", "window needs permissions.window");
    m.window = w;
  }

  void recordings(Manifest &m, const std::string &kind) {
    const bool asks = m.permissions.has("sounds");
    yes(m.permissions, "sounds", "sounds must be true (leave it out for no sounds)");
    if (asks && m.minor < 2) bad("permissions.sounds", "sounds needs plugin API 1.2 (set api to \"1.2\")");
    if (!o.has("sounds")) return;
    if (m.kind != Manifest::Kind::integration) bad("sounds", "sounds is not allowed when kind is " + kind);
    std::set<std::string> ids;
    std::size_t i = 0;
    for (const J &d : list("sounds", o["sounds"], false, m.minor >= 6 ? 320 : m.minor >= 3 ? 64 : 32)) {
      const std::string f = "sounds[" + std::to_string(i++) + "]";
      if (!d.isObj()) bad("sounds", f + " must be {id, file, label, …}");
      only(d, {"id", "file", "label", "loop", "gain", "credit"}, "sounds");
      for (const char *r : {"id", "file", "label"})
        if (!d.has(r)) bad("sounds", f + "." + r + " is missing");
      SoundSpec s;
      s.id = string("sounds", d["id"], f + ".id", sounds::validId, "1 to 32 of a-z 0-9 -");
      if (s.id.starts_with("u-")) bad("sounds", f + ".id can't start with u- (the user's own sounds do)");
      if (!ids.insert(s.id).second) bad("sounds", "sounds has the id " + s.id + " twice");
      s.file = string("sounds", d["file"], f + ".file");
      if (!sounds::validFile(s.file))
        bad("sounds", f + ".file is not valid: a .wav, .flac, .m4a, .aac, .mp3, .caf, .aif or .aiff file inside the "
                          "plugin folder");
      s.label = plain("sounds", d["label"], f + ".label", 1, 64);
      if (d.has("loop") && !d["loop"].isBool()) bad("sounds", f + ".loop must be true or false");
      s.loop = d["loop"].yes();
      if (d.has("gain") && (!d["gain"].isNum() || d["gain"].num() < 0 || d["gain"].num() > 1))
        bad("sounds", f + ".gain must be 0 to 1");
      s.gain = d["gain"].num(1);
      if (d.has("credit")) s.credit = plain("sounds", d["credit"], f + ".credit", 1, 200);
      m.sounds.push_back(std::move(s));
    }
    if (!asks) bad("sounds", "sounds needs permissions.sounds");
  }
};

}  // namespace

// ---- shared rules -------------------------------------------------------------------------------------------------

std::vector<std::string> split(std::string_view s, char at) {
  std::vector<std::string> out;
  for (std::size_t i = 0;;) {
    const std::size_t e = s.find(at, i);
    out.emplace_back(s.substr(i, e == std::string_view::npos ? e : e - i));
    if (e == std::string_view::npos) return out;
    i = e + 1;
  }
}

std::string lower(std::string_view s) {
  std::string o(s);
  for (char &c : o)
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c + 32);
  return o;
}

const char *kindName(Manifest::Kind k) {
  return k == Manifest::Kind::importer ? "importer" : k == Manifest::Kind::integration ? "integration" : "content";
}

bool validId(std::string_view s) {
  if (s.size() < 3 || s.size() > 64) return false;
  const std::vector<std::string> l = split(s, '.');
  if (l.size() < 2) return false;
  for (const std::string &x : l)
    if (x.empty() || x.front() == '-' || x.back() == '-' ||
        !all(x, [](char c) { return lowerAlpha(c) || digit(c) || c == '-'; }))
      return false;
  return true;
}

/** '/'-separated segments of A-Za-z0-9_ .- , none beginning with '.', ' ' or '-', or ending in ' ' or '.'. */
bool validRelativePath(std::string_view s) {
  if (s.size() > 1024) return false;
  for (const std::string &x : split(s, '/')) {
    if (x.empty() || x.size() > 255 || !(alnum(x.front()) || x.front() == '_')) return false;
    if (!(alnum(x.back()) || x.back() == '_' || x.back() == '-')) return false;
    if (!all(x, [](char c) { return alnum(c) || c == '_' || c == ' ' || c == '.' || c == '-'; })) return false;
  }
  return true;
}

bool isHex64(std::string_view s) {
  return s.size() == 64 && all(s, [](char c) { return digit(c) || (c >= 'a' && c <= 'f'); });
}

bool validSemver(std::string_view s) { return parseSemver(s, nullptr, true); }
bool validRigVersion(std::string_view s) { return s.find_first_of("-+") == std::string_view::npos && validSemver(s); }

std::optional<int> compareVersions(std::string_view a, std::string_view b) {
  Semver x, y;
  if (!parseSemver(a, &x, true) || !parseSemver(b, &y, true)) return std::nullopt;
  for (int i = 0; i < 3; ++i)
    if (x.n[i] != y.n[i]) return x.n[i] < y.n[i] ? -1 : 1;
  if (x.pre.empty() || y.pre.empty()) return x.pre.empty() == y.pre.empty() ? 0 : x.pre.empty() ? 1 : -1;
  return comparePre(x.pre, y.pre);
}

namespace sounds {
bool validId(std::string_view s) {
  return !s.empty() && s.size() <= 32 && s[0] != '-' &&
         all(s, [](char c) { return lowerAlpha(c) || digit(c) || c == '-'; });
}
bool validFile(std::string_view rel) {
  static const Names kinds = {"wav", "flac", "m4a", "aac", "mp3", "caf", "aif", "aiff"};
  const std::size_t dot = rel.rfind('.');
  return validRelativePath(rel) && dot != std::string_view::npos && kinds.contains(lower(rel.substr(dot + 1)));
}
}  // namespace sounds

bool validPackName(std::string_view s) {
  return s.size() >= 2 && s.size() <= 64 && alnum(s.front()) && alnum(s.back()) &&
         all(s, [](char c) { return alnum(c) || c == ' ' || c == '_' || c == '.' || c == '-'; });
}

Result<PackSpec> parsePack(const J &o) {
  const auto no = [](std::string m) { return Error{"invalid", std::move(m)}; };
  if (!o.isObj()) return no("soundPack must be an object");
  static const Names known = {"name", "version", "files", "bytes", "earlier", "url", "sha256", "size"};
  std::set<std::string> keys;
  for (const J::Field &f : o.fields()) keys.insert(f.first);
  for (const std::string &k : keys)
    if (!known.contains(k)) return no("soundPack has an unknown field " + k);
  const auto whole = [&](const char *k, int64_t most) {
    const int64_t v = o[k].isInt() ? o[k].whole() : 0;
    return v > 0 && v <= most ? v : 0;
  };
  constexpr int64_t kBytes = 640ll << 20, kZip = 512ll << 20;
  PackSpec p;
  p.name = o["name"].str();
  if (!validPackName(p.name)) return no("soundPack.name is the folder's name: 2 to 64 of A-Z a-z 0-9 space _ . -");
  p.version = o["version"].str();
  if (!validSemver(p.version)) return no("soundPack.version must be semver");
  p.files = o["files"].str();
  if (!isHex64(p.files)) return no("soundPack.files is the digest that rigp sounds prints");
  p.bytes = whole("bytes", kBytes);
  if (!p.bytes) return no("soundPack.bytes: 1 to " + std::to_string(kBytes));
  if (o.has("earlier")) {
    bool ok = o["earlier"].isArr() && o["earlier"].size() <= 64;
    for (const J &x : o["earlier"].items()) {
      ok = ok && isHex64(x.str());
      p.earlier.push_back(x.str());
    }
    if (!ok) return no("soundPack.earlier lists the digests of at most 64 earlier versions");
  }
  const int web = int(o.has("url")) + int(o.has("sha256")) + int(o.has("size"));
  if (web && web < 3) return no("soundPack needs url, sha256 and size together, or none");
  if (web) {
    p.url = o["url"].str();
    const std::size_t s = p.url.find("://"), host = s == std::string::npos ? 0 : s + 3;
    const std::string authority = p.url.substr(host, p.url.find_first_of("/?#", host) - host);
    const bool plain = all(p.url, [](char c) { return c > 0x20 && c < 0x7f && c != '"' && c != '<' && c != '>' && c != '\\'; });
    if (!host || s == 0 || authority.empty() || authority.find('@') != std::string::npos || !plain ||
        p.url.size() > 2048 || !p.url.ends_with(".zip"))
      return no("soundPack.url must be the address of a .zip");
    p.sha256 = o["sha256"].str();
    if (!isHex64(p.sha256)) return no("soundPack.sha256");
    p.size = whole("size", kZip);
    if (!p.size) return no("soundPack.size: 1 to " + std::to_string(kZip));
  }
  return p;
}

namespace {
/** The field a refusal is about, beside its message (tests read both). */
thread_local std::string lastField;
}  // namespace
const std::string &refusedField() { return lastField; }

Result<Manifest> Manifest::parse(std::string_view bytes, const std::string &rigVersion) {
  lastField.clear();
  std::optional<J> o = bytes.size() > kMaxBytes16 ? std::nullopt : J::parse(bytes);
  std::size_t most = kMaxBytes;
  if (o && (*o)["api"].str().starts_with("1.")) {
    const std::string minor = (*o)["api"].str().substr(2);
    if (!minor.empty() && all(minor, digit) && (minor.size() > 1 || minor[0] >= '6')) most = kMaxBytes16;
  }
  if (bytes.size() > most) return Error{"too-large", "manifest.json is over " + std::to_string(most) + " bytes"};
  if (!o || !o->isObj()) return Error{"invalid", "manifest.json is not a JSON object"};
  try {
    return Checker{*o, rigVersion}.check();
  } catch (const Refused &r) {
    lastField = r.field;
    return Error{r.code, r.field + ": " + r.message};
  }
}

// ---- actions (RigPluginActions) -----------------------------------------------------------------------------------

namespace actions {

const Names &grantable() {
  static const Names s = {"selectSong", "nextSong", "prevSong", "cueSong", "clearCue", "go", "cueNext", "cuePrev",
                          "panic", "fadeOutAll", "transposeUp", "transposeDown", "transposeBy", "swell", "toggleClick",
                          "startClick", "stopClick", "scenes.go", "scenes.next", "scenes.prev", "prevSnapshot",
                          "nextSnapshot", "droneOn", "droneOff"};
  return s;
}
const Names &heavy() {
  static const Names s = {"addSong", "duplicateSong", "deleteSong", "resetToFactory", "addSetlist", "deleteSetlist",
                          "setChart", "addFromBank", "tryBankSong", "keepTrial", "backFromTrial", "selectSong",
                          "cueSong", "go", "nextSong", "prevSong", "cueNext", "cuePrev", "restartAudio", "record"};
  return s;
}
std::string refusal(std::string_view name) {
  static const std::map<std::string, std::string, std::less<>> excluded = {
      {"addFromBank", "adds a song to the library"}, {"tryBankSong", "adds a trial song to the library"},
      {"backFromTrial", "removes the trial song"}, {"keepTrial", "keeps a trial song in the library"},
      {"scenes.save", "edits a song's snapshots"}, {"scenes.remove", "edits a song's snapshots"},
      {"scenes.adjust", "edits a song's snapshots"}, {"scenes.take", "edits a song's snapshots"},
      {"record", "writes a recording to disk"}, {"restartAudio", "restarts the audio engine"},
      {"checkSet", "reads the computer's state"},
      {"revert", "rewrites the song to its saved state"}};
  static const Names never = {
      "addSong", "duplicateSong", "deleteSong", "resetToFactory", "addSetlist", "deleteSetlist", "addSlot",
      "insertSlot", "removeSlot", "moveSlot", "addToSetlist", "removeFromSetlist", "moveSong", "setSkip", "moveSetlist",
      "setCurrentSetlist", "setChart", "chartHistory", "notesHistory", "setMidiLearn", "setKeyboard", "importJSON",
      "applyDeviceSettings", "topUpPacks", "seedFactory", "setClick", "keepCurrent", "restoreKept", "allowOverwrite",
      "setReadOnly", "reload", "update", "setOutputName", "setOutputComp",
      "deletableSamples", "trashUserSamples", "set", "op"};
  const std::string n(name);
  if (grantable().contains(name)) return "";
  if (const auto it = excluded.find(name); it != excluded.end())
    return n + " is never grantable to a plugin (it " + it->second + ")";
  if (never.contains(name)) return n + " is never grantable to a plugin";
  return n + " is not a Worship Rig action";
}

}  // namespace actions
}  // namespace rigplug
