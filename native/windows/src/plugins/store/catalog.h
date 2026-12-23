// The signed catalogue (RigPluginCatalog.swift; native/docs/plugin-api): what Settings › Plugins › Available and More
// sounds offer, which release this Rig takes, and what was withdrawn. Pure: catalog_host drives it.
#pragma once
#include <map>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <vector>

#include "../base/json.h"
#include "result.h"

namespace rigplug {

/** Where a download may start or be redirected to: https on github.com or GitHub's asset hosts, or (tests) one origin. */
namespace hosts {
struct Url {
  std::string scheme, host;  // lowercase
  int port = 0;
  bool user = false;
  std::string origin() const { return scheme + "://" + host + ":" + std::to_string(port); }
};
/** nullopt: not an address this Rig would open (spaces, controls, no host). */
std::optional<Url> parse(std::string_view url);
bool allowed(std::string_view url, const std::string &testOrigin);
std::string origin(std::string_view url);  // "" when it isn't one
}  // namespace hosts

/** One release of a listed plugin. */
struct Release {
  std::string id, name, version, minRig, description, kind;
  std::string url, sha256;
  std::int64_t size = 0;
  std::vector<std::string> permissions;  // the summary, for people
  struct Shelf {
    std::string group, label;
  };
  std::optional<Shelf> shelf;  // it is in the catalogue's `packs`
  struct Pack {
    std::string name, version;
    std::int64_t size = 0;
  };
  std::optional<Pack> pack;  // the sounds that come with it, only said here
};

class Catalog {
 public:
  static constexpr const char *kUrl = "https://ryanmye.github.io/worship-rig/plugins/index.json";
  static constexpr std::size_t kMaxBytes = 1 << 20;

  static Result<Catalog> parse(std::string_view bytes, const std::string &testOrigin = "");

  std::int64_t seq = 0;
  std::string generated, digest;
  std::string raw;  // as fetched

  bool lists(const std::string &id) const;
  bool revoked(const std::string &id, const std::string &version) const;
  /** The release of `id` this Rig works with: the newest it can run, else the least it would need. */
  std::optional<Release> pick(const std::string &id, const std::string &rig) const;
  /** The release that would update `id` from `installed`. */
  std::optional<Release> update(const std::string &id, const std::string &installed, const std::string &rig) const;
  /** No code: `id` may be installed now. */
  Error installCheck(const std::string &id, const std::string &installed, bool fromFolder, const std::string &rig) const;
  /** Available's rows; `installed`: id -> version, `fromFolder`: those the catalogue never replaces. */
  J offers(const std::map<std::string, std::string> &installed, const std::set<std::string> &fromFolder,
           const std::string &rig) const;
  /** More sounds' rows. */
  J packOffers(const std::map<std::string, std::string> &installed, const std::string &rig) const;
  /** install | installed | update | older | needs-rig */
  static std::string state(const Release &r, const std::string &installed, const std::string &rig);
  /** No code: `next` may take the place of the last one accepted. */
  static Error accept(const Catalog &next, std::optional<std::int64_t> lastSeq, const std::string &lastDigest);

 private:
  std::optional<Release> pick(const Release &top, const std::string &rig) const;
  std::vector<Release> plugins_;
  std::map<std::string, std::vector<Release>> later_;  // `newer` and `large`
  std::map<std::string, std::set<std::string>> revoked_;
};

}  // namespace rigplug
