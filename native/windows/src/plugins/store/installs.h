// The plugins' folders and what is remembered of each (RigPluginStore.swift).
//
//   <root>/<id>/<version>/       the files, as copied at install; a signed one's SIGNATURE.json too (never served)
//   <root>/<id>/installed.json   {id, version, files: {path: sha256}, installedAt, signed, keyId?, sounds?}; `signed` is
//                                never believed: every load checks the signature again
//   <root>/<id>/data.json        the plugin's own storage
//   <root>/<id>/.pack.json       what Rig put in My Samples for it
//   <root>/.state.json           {<id>: {enabled, settings, settingsVersion, approved, approvedKind, source, origin, ...}},
//                                a secret setting's value under `secrets`, encrypted for this Windows account
#pragma once
#include <functional>
#include <map>
#include <optional>
#include <set>
#include <string>
#include <vector>

#include "files.h"
#include "queue.h"
#include "store.h"

namespace rigplug {

/** A folder copied and hashed beside its place, not installed yet. */
struct Staged {
  std::shared_ptr<const Manifest> manifest;
  fs::path staging, source;
  std::map<std::string, std::string> hashes;
  std::string keyId;  // "" = unsigned
  std::map<std::string, SoundInfo> sounds;
};

class Installs {
 public:
  Installs(const Services &s, Writer &w);

  // ---- what is there
  std::vector<Installed> list();
  /** Folders that didn't load at the last `list`, with why. */
  const std::map<std::string, std::string> &problems() const { return problems_; }
  Result<Installed> load(const std::string &id);

  // ---- install and remove
  /** The slow half, on a worker: list, check, copy, hash. Touches only files. */
  Result<Staged> stage(const fs::path &from, bool requireSigned = false) const;
  /** The quick half, on the UI thread: disabled after it, always. `origin`: catalogue | folder. */
  Result<Installed> commit(const Staged &s, const std::string &origin);
  static void discard(const Staged &s) { disk::remove(s.staging); }
  /** "" = gone, else why not. */
  std::string remove(const std::string &id);
  std::function<bool(const std::string &id, const std::string &version)> revokedCheck;
  /** What an earlier run left half done: asked before this one begins anything. */
  std::vector<fs::path> leftovers() const;

  // ---- remembered
  const J &of(const std::string &id) const;
  void set(const std::string &id, const char *key, J v);
  std::vector<std::string> ids() const;  // everything remembered
  bool enabled(const std::string &id) const { return of(id)["enabled"].yes(); }
  void setEnabled(const std::string &id, bool on) { set(id, "enabled", on); }
  J approved(const std::string &id) const { return of(id)["approved"]; }
  void approve(const std::string &id, const J &permissions, const std::string &kind);
  std::string origin(const std::string &id) const { return of(id)["origin"].str(); }
  bool fromCatalogue(const std::string &id) const { return origin(id) == "catalogue"; }
  std::optional<fs::path> source(const std::string &id) const;
  std::string revoked(const std::string &id) const { return of(id)["revoked"].str(); }
  /** Why it may not run at all, whatever its switch says; "" = it may. */
  std::string blocked(const Installed &p) const;
  std::optional<bool> flag(const std::string &id, const char *key) const;

  /** Every value with the secrets, as stored; absent when none ever were. */
  J settings(const std::string &id) const;
  void setSettings(const std::string &id, const J &values, const Manifest &m);

  // ---- the plugin's own storage
  const J &storage(const std::string &id);
  std::string storageSet(const std::string &id, const std::string &key, const J &v, std::size_t max);

  const fs::path root;

 private:
  struct Before {
    std::string version;
    bool wasSigned = false, isSigned = false;
  };
  std::optional<Before> before(const std::string &id) const;
  void save();
  const Services &s_;
  Writer &w_;
  J state_ = J::obj();
  std::map<std::string, std::string> problems_;
  std::map<std::string, J> stores_;
  std::set<std::string> removed_;  // a late storage.set of one that is gone goes nowhere
  mutable Queue trash_;            // old versions are deleted here
};

/** For this Windows account only; "" when it can't be. */
std::string protect(const std::string &secret);
std::optional<std::string> unprotect(const std::string &kept);
std::string base64(std::string_view bytes);

}  // namespace rigplug
