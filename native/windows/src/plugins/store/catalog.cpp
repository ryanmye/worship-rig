#include "catalog.h"

#include <algorithm>

#include "../base/text.h"
#include "manifest.h"
#include "sha256.h"
#include "signing.h"
#include "store.h"

namespace rigplug {
namespace hosts {

std::optional<Url> parse(std::string_view u) {
  for (const char c : u)
    if (c <= 0x20 || c >= 0x7F || c == '\\' || c == '"' || c == '<' || c == '>') return std::nullopt;
  const std::size_t s = u.find("://");
  if (s == std::string_view::npos || !s) return std::nullopt;
  Url out;
  out.scheme = lower(u.substr(0, s));
  std::string_view a = u.substr(s + 3, u.find_first_of("/?#", s + 3) - (s + 3));
  if (const std::size_t at = a.rfind('@'); at != std::string_view::npos) {
    out.user = true;
    a = a.substr(at + 1);
  }
  out.port = out.scheme == "http" ? 80 : 443;
  if (const std::size_t c = a.rfind(':'); c != std::string_view::npos && a.back() != ']') {
    const std::string p(a.substr(c + 1));
    if (p.empty() || p.size() > 5 || p.find_first_not_of("0123456789") != std::string::npos) return std::nullopt;
    out.port = std::stoi(p);
    a = a.substr(0, c);
  }
  out.host = lower(a);
  if (out.host.empty() || out.host.find('%') != std::string::npos) return std::nullopt;
  return out;
}

std::string origin(std::string_view url) {
  const auto u = parse(url);
  return u ? u->origin() : "";
}

bool allowed(std::string_view url, const std::string &testOrigin) {
  const auto u = parse(url);
  if (!u || u->user) return false;
  if (!testOrigin.empty()) return u->origin() == testOrigin;
  const std::string_view cdn = ".githubusercontent.com";
  return u->scheme == "https" && u->port == 443 &&
         (u->host == "github.com" || (u->host.size() > cdn.size() && u->host.ends_with(cdn)));
}

}  // namespace hosts

namespace {

constexpr std::size_t kMaxEntries = 500, kMaxLater = 8;
constexpr std::int64_t kMaxZip = sounds::kPackageMax + (8 << 20), kMaxPackZip = 512ll << 20;

bool fits(const Release &r, const std::string &rig) { return compareVersions(r.minRig, rig).value_or(1) <= 0; }
bool below(const std::string &a, const std::string &b) { return compareVersions(a, b) == -1; }

struct Bad {
  std::string at;
};

std::int64_t whole(const J &v, std::int64_t most, const char *at) {
  if (!v.isInt() || v.num() <= 0 || v.num() > static_cast<double>(most)) throw Bad{at};
  return v.whole();
}

/** The fields each release has of its own; `r` holds what it shares with its entry. */
Release release(const J &e, Release r, const std::string &testOrigin) {
  r.version = e["version"].str();
  if (!validSemver(r.version)) throw Bad{"version"};
  r.minRig = e["minRig"].str();
  if (!validRigVersion(r.minRig)) throw Bad{"minRig"};
  if (e.has("description")) {
    if (!e["description"].isStr()) throw Bad{"description"};
    r.description = e["description"].str();
  }
  if (!text::isPlain(r.description, 0, 1000)) throw Bad{"description"};
  const J &zip = e["zip"];
  r.url = zip["url"].str();
  if (r.url.size() > 2048 || !hosts::allowed(r.url, testOrigin)) throw Bad{"zip.url"};
  r.sha256 = zip["sha256"].str();
  if (!isHex64(r.sha256)) throw Bad{"zip.sha256"};
  r.size = whole(zip["size"], kMaxZip, "zip.size");
  r.pack.reset();
  if (e.has("soundPack")) {
    const J &p = e["soundPack"];
    if (!validPackName(p["name"].str()) || !validSemver(p["version"].str())) throw Bad{"soundPack"};
    r.pack = Release::Pack{p["name"].str(), p["version"].str(), whole(p["size"], kMaxPackZip, "soundPack")};
  }
  r.permissions.clear();
  if (e.has("permissionsSummary")) {
    if (!e["permissionsSummary"].isArr() || e["permissionsSummary"].size() > 32) throw Bad{"permissionsSummary"};
    for (const J &t : e["permissionsSummary"].items()) {
      if (!t.isStr() || !text::isPlain(t.str(), 1, 200)) throw Bad{"permissionsSummary"};
      r.permissions.push_back(t.str());
    }
  }
  return r;
}

Release entry(const J &e, const std::string &testOrigin) {
  if (!e.isObj()) throw Bad{"not an object"};
  Release r;
  r.id = e["id"].str();
  if (!validId(r.id)) throw Bad{"id"};
  r.name = e["name"].str();
  if (!text::isPlain(r.name, 1, 64)) throw Bad{"name"};
  r.kind = e["kind"].str();
  if (r.kind != "importer" && r.kind != "integration" && r.kind != "content") throw Bad{"kind"};
  return release(e, r, testOrigin);
}

std::optional<Release::Shelf> shelf(const J &o, const Release &e) {
  if (e.kind != "content" || !e.pack) return std::nullopt;
  if (!o.has("group") && !o.has("label")) return Release::Shelf{e.id, ""};
  const std::string &g = o["group"].str(), &l = o["label"].str();
  if (g.empty() || g[0] == '-' || !text::isWord(g, 32, "-") || !text::isPlain(l, 1, 24)) return std::nullopt;
  return Release::Shelf{g, l};
}

}  // namespace

Result<Catalog> Catalog::parse(std::string_view bytes, const std::string &testOrigin) {
  if (bytes.size() > kMaxBytes) return Error{"invalid", "the catalogue is over 1 MiB"};
  std::optional<J> o = J::parse(bytes);
  if (!o || !o->isObj()) return Error{"invalid", "the catalogue is not a JSON object"};
  const std::optional<std::string> sig = unbase64((*o)["sig"].str());
  if (!sig || sig->size() != 64) return Error{"bad-signature", "the catalogue has no signature"};
  o->remove("sig");
  if (!(*o)["keyId"].isStr()) return Error{"bad-signature", "the catalogue names no key"};
  const std::optional<std::string> canon = canonicalJson(*o);
  if (!canon) return Error{"invalid", "the catalogue holds a value with no canonical form"};
  if (const std::string why = keys::verify(*sig, *canon, (*o)["keyId"].str()); !why.empty())
    return Error{"bad-signature", why};

  // signed: now every field. One bad entry refuses all of it: that is a mistake of ours, and it should be loud
  Catalog c;
  c.raw = bytes;
  c.digest = rigplug::sha256(*canon);
  const auto bad = [](const std::string &m) { return Error{"invalid", m}; };
  if (!(*o)["seq"].isInt() || (*o)["seq"].num() < 0) return bad("seq");
  c.seq = (*o)["seq"].whole();
  if (!(*o)["generated"].isStr() || (*o)["generated"].str().size() > 64) return bad("generated");
  c.generated = (*o)["generated"].str();
  const J &listed = (*o)["plugins"], &packs = (*o)["packs"], &gone = (*o)["revoked"];
  if (!listed.isArr() || listed.size() > kMaxEntries) return bad("plugins");
  if (!packs.none() && (!packs.isArr() || packs.size() > kMaxEntries)) return bad("packs");
  std::set<std::string> seen;
  for (std::size_t k = 0; k < listed.size() + packs.size(); ++k) {
    const bool onShelf = k >= listed.size();
    const J &x = onShelf ? packs.at(k - listed.size()) : listed.at(k);
    const std::string at = onShelf ? "packs[" + std::to_string(k - listed.size()) + "]" : "plugins[" + std::to_string(k) + "]";
    try {
      Release e = entry(x, testOrigin);
      if (!seen.insert(e.id).second) return bad(at + ": " + e.id + " listed twice");
      if (onShelf && !(e.shelf = shelf(x, e)))
        return bad(at + ": a sound pack is kind content, with soundPack, and group and label together");
      std::vector<Release> more;
      for (const std::string field : {"newer", "large"}) {
        const J &l = x[field];
        if (l.none()) continue;
        if (!l.isArr() || l.size() > kMaxLater) return bad(at + "." + field);
        for (std::size_t i = 0; i < l.size(); ++i) {
          const std::string here = at + "." + field + "[" + std::to_string(i) + "]: ";
          if (!l.at(i).isObj()) return bad(here + "not an object");
          Release r = e;
          try {
            r = release(l.at(i), r, testOrigin);
          } catch (const Bad &b) {
            return bad(here + b.at);
          }
          if (compareVersions(r.version, e.version) != 1) return bad(here + r.version + " is not above " + e.version);
          for (const Release &m : more)
            if (compareVersions(m.version, r.version) == 0) return bad(here + r.version + " listed twice");
          more.push_back(std::move(r));
        }
      }
      if (!more.empty()) c.later_[e.id] = std::move(more);
      c.plugins_.push_back(std::move(e));
    } catch (const Bad &b) {
      return bad(at + ": " + b.at);
    }
  }
  if (!gone.none() && !gone.isArr()) return bad("revoked");
  for (std::size_t i = 0; i < gone.size(); ++i) {
    const J &r = gone.at(i);
    const std::string at = "revoked[" + std::to_string(i) + "]";
    if (!validId(r["id"].str()) || !r["versions"].isArr() || r["versions"].size() > 1000) return bad(at);
    for (const J &v : r["versions"].items()) {
      if (!validSemver(v.str())) return bad(at + ".versions");
      c.revoked_[r["id"].str()].insert(v.str());
    }
  }
  return c;
}

bool Catalog::lists(const std::string &id) const {
  return std::any_of(plugins_.begin(), plugins_.end(), [&](const Release &r) { return r.id == id; });
}

bool Catalog::revoked(const std::string &id, const std::string &version) const {
  const auto it = revoked_.find(id);
  return it != revoked_.end() && it->second.contains(version);
}

std::optional<Release> Catalog::pick(const std::string &id, const std::string &rig) const {
  for (const Release &r : plugins_)
    if (r.id == id) return pick(r, rig);
  return std::nullopt;
}

std::optional<Release> Catalog::pick(const Release &top, const std::string &rig) const {
  std::vector<Release> live{top};
  if (const auto it = later_.find(top.id); it != later_.end()) live.insert(live.end(), it->second.begin(), it->second.end());
  std::erase_if(live, [&](const Release &r) { return revoked(r.id, r.version); });
  if (live.empty()) return std::nullopt;
  std::vector<Release> some;
  std::copy_if(live.begin(), live.end(), std::back_inserter(some), [&](const Release &r) { return fits(r, rig); });
  if (some.empty()) {  // none it can run: the newest of those that need the least
    std::string least = live[0].minRig;
    for (const Release &r : live)
      if (below(r.minRig, least)) least = r.minRig;
    std::copy_if(live.begin(), live.end(), std::back_inserter(some), [&](const Release &r) { return r.minRig == least; });
  }
  return *std::max_element(some.begin(), some.end(), [](const Release &a, const Release &b) { return below(a.version, b.version); });
}

std::string Catalog::state(const Release &r, const std::string &installed, const std::string &rig) {
  if (!fits(r, rig)) return "needs-rig";
  if (installed.empty()) return "install";
  const int c = compareVersions(r.version, installed).value_or(0);
  return c > 0 ? "update" : c == 0 ? "installed" : "older";
}

std::optional<Release> Catalog::update(const std::string &id, const std::string &installed, const std::string &rig) const {
  std::optional<Release> r = pick(id, rig);
  if (!r || state(*r, installed, rig) != "update") return std::nullopt;
  return r;
}

Error Catalog::installCheck(const std::string &id, const std::string &installed, bool fromFolder,
                            const std::string &rig) const {
  const auto top = std::find_if(plugins_.begin(), plugins_.end(), [&](const Release &r) { return r.id == id; });
  if (top == plugins_.end()) return {"not-found", id + " is not in the catalogue"};
  const std::optional<Release> r = pick(*top, rig);
  if (!r) return {"revoked", top->version + " was withdrawn"};
  if (!installed.empty() && fromFolder)
    return {"origin", id + " was added from a folder. Remove it first to install it from Worship Rig’s catalogue"};
  const std::string s = state(*r, installed, rig);
  if (s == "needs-rig") return {"needs-rig", "needs Worship Rig " + r->minRig + " (this is " + rig + ")"};
  if (s == "installed") return {"installed", r->version + " is already installed"};
  if (s == "older") return {"downgrade", r->version + " is older than the installed " + installed};
  return {};
}

J Catalog::offers(const std::map<std::string, std::string> &installed, const std::set<std::string> &fromFolder,
                  const std::string &rig) const {
  J out = J::arr();
  for (const Release &top : plugins_) {
    const std::optional<Release> r = top.shelf ? std::nullopt : pick(top, rig);
    if (!r) continue;
    const auto have = installed.find(r->id);
    const std::string mine = have == installed.end() ? "" : have->second;
    J summary = J::arr();
    for (const std::string &t : r->permissions) summary.push(text::display(t, text::kLabel));
    J o = J::obj({{"id", r->id}, {"name", text::display(r->name, text::kName)}, {"version", r->version},
                  {"minRig", r->minRig}, {"kind", r->kind}, {"size", r->size},
                  {"description", text::display(r->description, text::kDescription)}, {"permissionsSummary", summary},
                  {"state", !mine.empty() && fromFolder.contains(r->id) ? "folder" : state(*r, mine, rig)}});
    if (!mine.empty()) o.set("installed", mine);
    if (r->pack) o.set("soundPack", J::obj({{"name", r->pack->name}, {"version", r->pack->version}, {"size", r->pack->size}}));
    out.push(o);
  }
  return out;
}

J Catalog::packOffers(const std::map<std::string, std::string> &installed, const std::string &rig) const {
  J out = J::arr();
  for (const Release &top : plugins_) {
    const std::optional<Release> r = top.shelf ? pick(top, rig) : std::nullopt;
    if (!r || !r->pack || !fits(*r, rig)) continue;  // one that needs a later Rig isn't shown: nothing to do about it here
    const auto have = installed.find(r->id);
    out.push(J::obj({{"id", r->id}, {"name", text::display(r->name, text::kName)}, {"version", r->version},
                     {"description", text::display(r->description, text::kDescription)}, {"size", r->pack->size},
                     {"group", top.shelf->group}, {"label", text::display(top.shelf->label, 24)},
                     {"state", state(*r, have == installed.end() ? "" : have->second, rig)}}));
  }
  return out;
}

Error Catalog::accept(const Catalog &next, std::optional<std::int64_t> lastSeq, const std::string &lastDigest) {
  if (!lastSeq) return {};
  if (next.seq < *lastSeq)
    return {"rollback", "an older catalogue (" + std::to_string(next.seq) + " < " + std::to_string(*lastSeq) + ")"};
  if (next.seq == *lastSeq && !lastDigest.empty() && lastDigest != next.digest)
    return {"rollback", "a changed catalogue with the same seq (" + std::to_string(*lastSeq) + ")"};
  return {};
}

}  // namespace rigplug
