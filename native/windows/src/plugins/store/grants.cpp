#include "grants.h"

#include <cmath>
#include <set>

namespace rigplug {

// ---- settings (RigPluginSettings) ---------------------------------------------------------------------------------

namespace {

constexpr std::size_t kSettingsMax = 16 << 10;

bool hostText(const std::string &s) {
  if (s.empty() || s.size() > 253) return false;
  for (const char c : s)
    if (!((c >= '0' && c <= '9') || ((c | 32) >= 'a' && (c | 32) <= 'z') || c == '.' || c == ':' || c == '-')) return false;
  return true;
}

const J *field(const Manifest &m, const std::string &key) {
  for (const J &f : m.settings.items())
    if (f["key"].str() == key) return &f;
  return nullptr;
}

}  // namespace

bool fitsSetting(const J &v, const J &f) {
  const std::string &type = f["type"].str();
  if (type == "text" || type == "secret") return v.isStr() && text::length(v.str()) <= 1024;
  if (type == "lan-host") return v.isStr() && hostText(v.str());
  if (type == "bool") return v.isBool();
  if (type == "number") {
    if (v.null()) return f["off"].yes();
    return v.isNum() && std::isfinite(v.num()) && !(f.has("min") && v.num() < f["min"].num()) &&
           !(f.has("max") && v.num() > f["max"].num());
  }
  if (type == "choice") {
    if (!v.isStr()) return false;
    for (const J &c : f["choices"].items())
      if (c["value"].str() == v.str()) return true;
    return false;
  }
  if (type != "map" || !v.isObj() || v.size() > 64) return false;
  for (const J::Field &x : v.fields())
    if (!text::isPlain(x.first, 1, 64) ||
        !((x.second.isStr() && text::length(x.second.str()) <= 256) || (x.second.isNum() && std::isfinite(x.second.num()))))
      return false;
  return true;
}

J fitSettings(const J &values, const Manifest &m) {
  J out = J::obj(), defaults = J::obj();
  for (const J &f : m.settings.items()) {
    const std::string &key = f["key"].str();
    if (f.has("default")) defaults.set(key, f["default"]);
    if (values.has(key) && fitsSetting(values[key], f)) out.set(key, values[key]);
    else if (f.has("default")) out.set(key, f["default"]);
  }
  return out.dump().size() <= kSettingsMax ? out : defaults;
}

std::set<std::string> secretSettings(const Manifest &m) {
  std::set<std::string> out;
  for (const J &f : m.settings.items())
    if (f["type"].str() == "secret") out.insert(f["key"].str());
  return out;
}

std::set<std::string> pinnedSettings(const Manifest &m) {
  std::set<std::string> out;
  for (const J &f : m.settings.items())
    if (f["type"].str() == "lan-host") out.insert(f["key"].str());
  for (const J &e : m.permissions["net"].items())
    if (e["host"].str().starts_with("$setting:")) out.insert(e["host"].str().substr(9));
  return out;
}

MergedSettings mergeSettings(const J &stored, const J &set, const std::vector<std::string> &unset, const Manifest &m,
                             bool secrets) {
  MergedSettings r{fitSettings(stored, m), std::nullopt};
  const auto no = [&](const std::string &key, const char *why) {
    r.error = SettingsError{key, why};
    return r;
  };
  for (const J::Field &x : set.fields()) {
    const J *f = field(m, x.first);
    const bool secret = f && (*f)["type"].str() == "secret";
    if (!f || (secret && !secrets)) return no(x.first, "not a setting of this plugin");
    if (secret && x.second.null()) {
      r.values.remove(x.first);
      continue;
    }
    if (!fitsSetting(x.second, *f) || (secret && x.second.str().empty())) return no(x.first, "doesn't fit the field");
    r.values.set(x.first, x.second);
  }
  for (const std::string &k : unset) {
    const J *f = field(m, k);
    if (!f || (*f)["type"].str() == "secret" || set.has(k)) return no(k, "not a setting of this plugin");
    r.values.remove(k);
  }
  if (r.values.dump().size() > kSettingsMax) return no("", "the settings are over 16 KiB in all");
  return r;
}

// ---- grants -------------------------------------------------------------------------------------------------------

namespace grants {
namespace {

/** permissions.md: 2 GB when a plugin that writes doesn't say. */
double quota(const J &p) { return p["write"].size() ? p["quotaGB"].num(2) : 0; }

}  // namespace

J added(const J &approved, const J &requested) {
  if (approved.none()) return requested;
  J out = J::obj();
  for (const J::Field &f : requested.fields()) {
    const std::string &k = f.first;
    const J &v = f.second;
    const J &had = approved[k];
    if (k == "quotaGB") continue;
    if (v.isArr()) {
      std::set<std::string> have;
      for (const J &x : had.items()) have.insert(x.sorted());
      J more = J::arr();
      for (std::size_t i = 0; i < v.size(); ++i) {
        const bool known = k == "read" ? had.at(i) == v.at(i) : have.contains(v.at(i).sorted());
        if (!known) more.push(v.at(i));
      }
      if (more.size()) out.set(k, more);
    } else if (v.isBool()) {
      if (v.yes() && !had.yes()) out.set(k, true);
    } else if (!(had == v)) {
      out.set(k, v);
    }
  }
  if (const double q = quota(requested); q > quota(approved)) out.set("quotaGB", q);
  return out;
}

bool covers(const J &approved, const J &requested) { return !approved.none() && !added(approved, requested).size(); }

bool coversUpdate(const J &approved, J requested, bool trusted) {
  if (trusted) requested.remove("exports");
  return covers(approved, requested);
}

bool same(const J &a, const J &b) { return !added(a, b).size() && !added(b, a).size(); }

ExportChange exportChange(const J &from, const J &to) {
  std::set<std::string> had, has;
  for (const J &e : from["exports"].items()) had.insert(e["name"].str());
  for (const J &e : to["exports"].items()) has.insert(e["name"].str());
  ExportChange c;
  for (const std::string &n : has) c.added += had.contains(n) ? 0 : 1;
  for (const J &e : from["exports"].items())
    if (!has.contains(e["name"].str()))
      c.gone.push(J::obj({{"name", e["name"]}, {"label", e.has("label") ? e["label"] : e["name"]}}));
  return c;
}

}  // namespace grants

// ---- the form -----------------------------------------------------------------------------------------------------

namespace form {

J view(const J &stored, const Manifest &m) {
  J values = fitSettings(stored, m), secrets = J::obj();
  for (const std::string &k : secretSettings(m)) {
    secrets.set(k, !values[k].str().empty());
    values.remove(k);
  }
  return J::obj({{"fields", m.settings}, {"values", values}, {"secrets", secrets}, {"version", m.settingsVersion}});
}

std::vector<std::string> missing(const J &values, const Manifest &m) {
  std::vector<std::string> out;
  for (const J &f : m.settings.items()) {
    if (!f["required"].yes()) continue;
    const J &v = values[f["key"].str()];
    if (v.none() || (v.isStr() && v.str().empty())) out.push_back(text::display(f["label"].str(), text::kLabel));
  }
  return out;
}

}  // namespace form
}  // namespace rigplug
