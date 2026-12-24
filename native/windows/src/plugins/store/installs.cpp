#include "installs.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <thread>

#include "grants.h"
#include "sha256.h"
#include "signing.h"

#if defined(_WIN32)
#include <windows.h>
#include <dpapi.h>
#endif

namespace rigplug {
namespace {

constexpr std::int64_t kRecordMax = 1 << 20;

double now() {
  return std::chrono::duration<double>(std::chrono::system_clock::now().time_since_epoch()).count();
}

J infoJson(const SoundInfo &i) {
  return J::obj({{"frames", i.frames}, {"rate", i.rate}, {"channels", i.channels}, {"bytes", i.bytes}});
}
std::optional<SoundInfo> info(const J &o) {
  SoundInfo i;
  i.frames = o["frames"].whole();
  i.bytes = o["bytes"].whole();
  i.rate = o["rate"].num();
  i.channels = static_cast<int>(o["channels"].whole());
  if (i.frames <= 0 || i.bytes <= 0 || !(i.rate > 0) || (i.channels != 1 && i.channels != 2)) return std::nullopt;
  return i;
}

std::optional<std::map<std::string, std::string>> hashes(const J &o) {
  if (!o.isObj()) return std::nullopt;
  std::map<std::string, std::string> out;
  for (const J::Field &f : o.fields()) {
    if (!f.second.isStr()) return std::nullopt;
    out[f.first] = f.second.str();
  }
  return out;
}

/** The key that signed the installed files, checked now. */
Result<std::string> signer(const fs::path &dir, const std::string &id, const std::string &version,
                           const std::map<std::string, std::string> &files) {
  const std::optional<std::string> d = disk::read(dir, Signature::kFile, Signature::kMaxBytes);
  const Result<Signature> sig = d ? Signature::parse(*d) : Result<Signature>(Error{"bad-signature", ""});
  if (!sig || sig->files != files) return Error{"bad-signature", "its signature no longer matches its files"};
  if (const std::string why = sig->verify(id, version); !why.empty()) return Error{"bad-signature", why};
  return sig->keyId;
}

/** com.ryanmye.* is for plugins Worship Rig signed; "" = fine. */
std::string reservedRule(const Manifest &m, const std::string &keyId) {
  if (!m.reserved || keys::pinned(keyId) || keyId.starts_with("test-")) return "";
  return m.id + " is reserved for Worship Rig's own plugins, which must be signed by Worship Rig. Install it from "
                "Available instead";
}

/** The files a manifest declares as sounds, read before the folder is listed: they may be larger. */
std::set<std::string> declaredSounds(const fs::path &dir) {
  std::set<std::string> out;
  const std::optional<std::string> d = disk::read(dir, "manifest.json", Manifest::kMaxBytes16);
  const std::optional<J> o = d ? J::parse(*d) : std::nullopt;
  if (!o || !(*o)["permissions"]["sounds"].yes()) return out;
  for (const J &s : (*o)["sounds"].items())
    if (sounds::validFile(s["file"].str())) out.insert(s["file"].str());
  return out;
}

const char kDigits[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

}  // namespace

std::string base64(std::string_view b) {
  std::string o;
  for (std::size_t i = 0; i < b.size(); i += 3) {
    std::uint32_t v = 0;
    for (std::size_t k = 0; k < 3; ++k) v = v << 8 | (i + k < b.size() ? static_cast<unsigned char>(b[i + k]) : 0u);
    for (std::size_t k = 0; k < 4; ++k) o += i + k > b.size() ? '=' : kDigits[v >> (18 - 6 * k) & 63];
  }
  return o;
}

#if defined(_WIN32)
std::string protect(const std::string &secret) {
  std::string copy = secret;
  DATA_BLOB in{static_cast<DWORD>(copy.size()), reinterpret_cast<BYTE *>(copy.data())}, out{};
  if (!CryptProtectData(&in, L"Worship Rig plugin setting", nullptr, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &out)) return "";
  const std::string s = base64({reinterpret_cast<const char *>(out.pbData), out.cbData});
  LocalFree(out.pbData);
  return s;
}
std::optional<std::string> unprotect(const std::string &kept) {
  std::optional<std::string> raw = unbase64(kept);
  if (!raw) return std::nullopt;
  DATA_BLOB in{static_cast<DWORD>(raw->size()), reinterpret_cast<BYTE *>(raw->data())}, out{};
  if (!CryptUnprotectData(&in, nullptr, nullptr, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &out)) return std::nullopt;
  std::string s(reinterpret_cast<const char *>(out.pbData), out.cbData);
  SecureZeroMemory(out.pbData, out.cbData);
  LocalFree(out.pbData);
  return s;
}
#else  // the tests elsewhere
std::string protect(const std::string &secret) { return base64("not a secret:" + secret); }
std::optional<std::string> unprotect(const std::string &kept) {
  const std::optional<std::string> s = unbase64(kept);
  return s ? std::optional(s->substr(13)) : std::nullopt;
}
#endif

// ---- the files of an installed one --------------------------------------------------------------------------------

std::optional<std::string> readFile(const Installed &p, std::string_view rel, std::size_t max) {
  const auto it = p.files.find(std::string(rel));
  if (it == p.files.end() || !validRelativePath(rel)) return std::nullopt;
  std::optional<std::string> d = disk::read(p.dir, rel, static_cast<std::int64_t>(max));
  if (!d || sha256(*d) != it->second) return std::nullopt;
  return d;
}

std::optional<fs::path> checkedPath(const Installed &p, std::string_view rel) {
  static std::mutex m;
  static std::map<std::string, disk::Entry> known;  // "<path> <hash>" -> what it looked like then
  const auto it = p.files.find(std::string(rel));
  if (it == p.files.end() || !validRelativePath(rel)) return std::nullopt;
  const fs::path file = disk::join(p.dir, rel);
  const std::string key = disk::utf8(file) + " " + it->second;
  const disk::Entry e = disk::look(file);
  {
    const std::lock_guard l(m);
    const auto k = known.find(key);
    if (k != known.end() && e.file && k->second == e) return disk::plain(file);
  }
  if (disk::hash(p.dir, rel, sounds::kFileMax) != it->second) return std::nullopt;
  const std::lock_guard l(m);
  known[key] = e;
  return disk::plain(file);
}

// ---- state --------------------------------------------------------------------------------------------------------

Installs::Installs(const Services &s, Writer &w) : root(disk::deep(s.root)), s_(s), w_(w) {
  if (!s_.persist) return;
  const std::optional<std::string> d = disk::read(root, ".state.json", 16 << 20);
  if (const std::optional<J> o = d ? J::parse(*d) : std::nullopt; o && o->isObj()) state_ = *o;
}

void Installs::save() {
  if (s_.persist) w_.put(root / ".state.json", state_.dump());
}

const J &Installs::of(const std::string &id) const { return state_[id]; }

void Installs::set(const std::string &id, const char *key, J v) {
  J &e = state_.get(id);
  if (!e.isObj()) e = J::obj();
  e.set(key, std::move(v));
  save();
}

std::vector<std::string> Installs::ids() const {
  std::vector<std::string> out;
  for (const J::Field &f : state_.fields()) out.push_back(f.first);
  std::sort(out.begin(), out.end());
  return out;
}

std::optional<bool> Installs::flag(const std::string &id, const char *key) const {
  const J &v = of(id)[key];
  return v.isBool() ? std::optional(v.yes()) : std::nullopt;
}

void Installs::approve(const std::string &id, const J &permissions, const std::string &kind) {
  set(id, "approved", permissions);
  set(id, "approvedKind", kind);
}

std::optional<fs::path> Installs::source(const std::string &id) const {
  const std::string &s = of(id)["source"].str();
  return s.empty() ? std::nullopt : std::optional(disk::path(s));
}

std::string Installs::blocked(const Installed &p) const {
  return revoked(p.id()) == p.manifest->version ? "this version was withdrawn: update or remove it" : "";
}

J Installs::settings(const std::string &id) const {
  const J &e = of(id);
  if (!e.has("settings")) return J();
  J v = e["settings"];
  for (const J::Field &f : e["secrets"].fields())
    if (const std::optional<std::string> s = unprotect(f.second.str())) v.set(f.first, *s);
  return v;
}

void Installs::setSettings(const std::string &id, const J &values, const Manifest &m) {
  J open = values, secrets = J::obj();
  for (const std::string &k : secretSettings(m)) {
    if (values.has(k)) {
      const std::string kept = protect(values[k].str());
      if (kept.empty() && s_.log) s_.log("plugins: " + id + ": a secret setting could not be stored");
      else secrets.set(k, kept);
    }
    open.remove(k);
  }
  set(id, "settings", open);
  set(id, "secrets", secrets.size() ? secrets : J());
  set(id, "settingsVersion", m.settingsVersion);
}

// ---- what is there ------------------------------------------------------------------------------------------------

std::vector<Installed> Installs::list() {
  problems_.clear();
  std::vector<Installed> out;
  for (const std::string &id : disk::names(root).value_or(std::vector<std::string>())) {
    if (id[0] == '.') continue;
    Result<Installed> p = load(id);
    if (p) out.push_back(*p);
    else problems_[id] = p.error().message;
  }
  return out;
}

Result<Installed> Installs::load(const std::string &id) {
  if (!validId(id)) return Error{"invalid", "not a plugin id"};
  const fs::path base = root / disk::path(id);
  const std::optional<std::string> d = disk::read(base, "installed.json", kRecordMax);
  const J rec = d ? J::parse(*d).value_or(J()) : J();
  const std::string &version = rec["version"].str();
  const auto files = hashes(rec["files"]);
  if (rec["id"].str() != id || !validSemver(version) || !files)
    return Error{"invalid", "installed.json is missing or damaged"};
  Installed p;
  p.dir = base / disk::path(version);
  p.files = *files;
  if (rec["signed"].yes()) {
    const Result<std::string> key = signer(p.dir, id, version, p.files);
    if (!key) return key.error();
    p.keyId = *key;
    p.isSigned = true;
  }
  const std::optional<std::string> bytes = readFile(p, "manifest.json", Manifest::kMaxBytes16);
  if (!bytes) return Error{"invalid", "manifest.json changed since it was installed"};
  Result<Manifest> m = Manifest::parse(*bytes, s_.rigVersion);
  if (!m) return m.error();
  if (m->id != id || m->version != version) return Error{"invalid", "manifest.json is not " + id + " " + version};
  p.manifest = std::make_shared<const Manifest>(std::move(*m));
  p.installedAt = rec["installedAt"].num();
  p.enabled = enabled(id);
  for (const J::Field &f : rec["sounds"].fields())
    if (const auto i = info(f.second)) p.sounds[f.first] = *i;
  return p;
}

std::optional<Installs::Before> Installs::before(const std::string &id) const {
  const fs::path base = root / disk::path(id);
  const std::optional<std::string> d = disk::read(base, "installed.json", kRecordMax);
  const J rec = d ? J::parse(*d).value_or(J()) : J();
  const auto files = hashes(rec["files"]);
  if (!validSemver(rec["version"].str()) || !files) return std::nullopt;
  Before b{rec["version"].str(), rec["signed"].yes(), false};
  b.isSigned = b.wasSigned && signer(base / disk::path(b.version), id, b.version, *files);
  return b;
}

// ---- install and remove -------------------------------------------------------------------------------------------

Result<Staged> Installs::stage(const fs::path &from, bool requireSigned) const {
  std::error_code ec;
  const fs::path src = fs::canonical(from, ec);
  if (ec) return Error{"invalid", disk::utf8(from) + " cannot be read"};
  const std::set<std::string> declared = declaredSounds(src);
  const Result<files::Listing> listing = files::list(src, declared);
  if (!listing) return listing.error();
  const std::set<std::string> present(listing->files.begin(), listing->files.end());
  const bool signedFolder = present.contains(Signature::kFile);
  if (requireSigned && !signedFolder) return Error{"bad-signature", "the package is not signed (no SIGNATURE.json)"};
  std::optional<Signature> sig;
  if (signedFolder) {
    if (!listing->skipped.empty())
      return Error{"bad-signature", listing->skipped[0] + ": a signed plugin has no dot files"};
    const std::optional<std::string> d = disk::read(src, Signature::kFile, Signature::kMaxBytes);
    if (!d) return Error{"bad-signature", "SIGNATURE.json cannot be read"};
    const Result<Signature> s = Signature::parse(*d);
    if (!s) return s.error();
    sig = *s;
    for (const std::string &f : present)
      if (f != Signature::kFile && !sig->files.contains(f))
        return Error{"bad-signature", f + " is not listed in SIGNATURE.json"};
    for (const auto &f : sig->files)
      if (!present.contains(f.first)) return Error{"bad-signature", f.first + " is listed but missing"};
  }
  const std::optional<std::string> bytes =
      present.contains("manifest.json") ? disk::read(src, "manifest.json", Manifest::kMaxBytes16 + 1) : std::nullopt;
  if (!bytes) return Error{"invalid", "the folder has no manifest.json"};
  Result<Manifest> parsed = Manifest::parse(*bytes, s_.rigVersion);
  if (!parsed) return parsed.error();
  Staged s;
  s.manifest = std::make_shared<const Manifest>(std::move(*parsed));
  s.source = src;
  const Manifest &m = *s.manifest;
  if (m.kind == Manifest::Kind::content && (!m.pack || !requireSigned))
    return Error{"invalid", !m.pack ? "Worship Rig can’t install this kind of pack"
                                    : "a sound pack comes from Settings › Sounds & Samples › More sounds"};
  if (!sig)
    if (const std::string why = reservedRule(m, ""); !why.empty()) return Error{"invalid", why};
  if (!m.entry.empty() && !present.contains(m.entry)) return Error{"invalid", "entry " + m.entry + " is not in the folder"};
  if (m.window && !present.contains(m.window->entry))
    return Error{"invalid", "window.entry " + m.window->entry + " is not in the folder"};
  for (const SoundSpec &x : m.sounds)
    if (!present.contains(x.file)) return Error{"invalid", "sounds: " + x.file + " is not in the folder"};

  const fs::path base = root / disk::path(m.id);
  fs::create_directories(base, ec);
  if (!disk::look(base).dir) return Error{"failed", "cannot make the plugin's folder"};
  s.staging = base / disk::path(".staging-" + disk::unique());
  const auto no = [&](const std::string &code, const std::string &why) {
    discard(s);
    return Error{code, why};
  };
  auto copied = files::copy(src, listing->files, s.staging, declared);
  if (!copied) return no(copied.error().code, copied.error().message);
  s.hashes = std::move(*copied);
  // the manifest that was checked is the one that was copied
  if (s.hashes["manifest.json"] != sha256(*bytes)) return no("invalid", "manifest.json changed while it was copied");
  if (sig) {
    s.hashes.erase(Signature::kFile);
    for (const auto &[p, h] : sig->files)
      if (s.hashes[p] != h) return no("bad-signature", p + " doesn't match its signed hash");
    if (s.hashes != sig->files) return no("bad-signature", "the files don't match SIGNATURE.json");
    if (const std::string why = sig->verify(m.id, m.version); !why.empty()) return no("bad-signature", why);
    const Result<std::string> again = signer(s.staging, m.id, m.version, s.hashes);
    if (!again || *again != sig->keyId) return no("bad-signature", "SIGNATURE.json changed while copied");
    if (const std::string why = reservedRule(m, sig->keyId); !why.empty()) return no("invalid", why);
    s.keyId = sig->keyId;
  }
  // each sound is decoded once here, so it can't fail on stage. A plugin may bring 320: half the processor's cores do it
  if (!m.sounds.empty() && !s_.checkSound) return no("failed", "sounds can't be checked in this build");
  std::vector<std::optional<Result<SoundInfo>>> seen(m.sounds.size());
  std::atomic<std::size_t> next{0};
  std::atomic<bool> bad{false};
  const auto work = [&] {
    for (std::size_t i; !bad && (i = next++) < m.sounds.size();) {
      seen[i] = s_.checkSound(disk::plain(disk::join(s.staging, m.sounds[i].file)), sounds::kFileMax);
      if (!*seen[i]) bad = true;
    }
  };
  {
    std::vector<std::thread> more;
    const unsigned n = std::clamp(std::thread::hardware_concurrency() / 2, 1u, 6u);
    for (unsigned k = 1; k < n && k < m.sounds.size(); ++k) more.emplace_back(work);
    work();
    for (std::thread &t : more) t.join();
  }
  for (std::size_t i = 0; i < seen.size(); ++i) {
    if (seen[i] && !*seen[i])
      return no("invalid", "the sound " + m.sounds[i].file + " can’t be used: " + seen[i]->error().message);
    if (seen[i]) s.sounds[m.sounds[i].id] = **seen[i];
  }
  return s;
}

Result<Installed> Installs::commit(const Staged &s, const std::string &origin) {
  const Manifest &m = *s.manifest;
  const std::string &id = m.id;
  const fs::path base = root / disk::path(id);
  const auto no = [&](const std::string &code, const std::string &why) {
    discard(s);
    return Error{code, why};
  };
  if (!disk::look(s.staging).dir) return Error{"failed", "the copy went away before it was installed"};
  const std::optional<Before> was = before(id);
  const std::string had = !disk::look(base / "installed.json").there ? "" : fromCatalogue(id) ? "catalogue" : "folder";
  if (!had.empty() && had != origin) {
    // a folder's and the catalogue's never replace each other, but for a signed one that goes on from the catalogue
    if (had == "catalogue")
      return no("origin", id + " is already installed from Worship Rig’s catalogue. Remove it first to add it from a folder");
    if (s.keyId.empty() || !was || !was->isSigned)
      return no("origin", id + " was added from a folder. Remove it first to install it from Worship Rig’s catalogue");
  }
  if (revokedCheck && revokedCheck(id, m.version))
    return no("revoked", id + " " + m.version + " was withdrawn by Worship Rig");

  std::vector<fs::path> old;
  for (const std::string &n : disk::names(base).value_or(std::vector<std::string>()))
    if (n[0] != '.' && n != "installed.json" && n != "data.json") old.push_back(base / disk::path(n));
  const fs::path dir = base / disk::path(m.version);
  std::vector<fs::path> trash;
  const auto aside = [&](const fs::path &p) {
    const fs::path a = base / disk::path(".old-" + disk::unique());
    const std::string why = disk::move(p, a);
    if (why.empty()) trash.push_back(a);
    return why;
  };
  if (disk::look(dir).there)
    if (const std::string why = aside(dir); !why.empty()) return no("failed", "the old copy is in use: " + why);
  if (const std::string why = disk::move(s.staging, dir); !why.empty()) {
    if (!trash.empty()) disk::move(trash[0], dir);
    return no("failed", "it could not be put in its place: " + why);
  }
  J files = J::obj(), found = J::obj();
  for (const auto &[p, h] : s.hashes) files.set(p, h);
  for (const auto &[k, i] : s.sounds) found.set(k, infoJson(i));
  J rec = J::obj({{"id", id}, {"version", m.version}, {"files", files}, {"signed", !s.keyId.empty()},
                  {"installedAt", now()}, {"api", m.api}});
  if (!s.keyId.empty()) rec.set("keyId", s.keyId);
  if (found.size()) rec.set("sounds", found);
  if (const std::string why = disk::writeOver(base / "installed.json", rec.sorted()); !why.empty()) {
    disk::remove(dir);
    if (!trash.empty()) disk::move(trash[0], dir);
    return Error{"failed", "it could not be recorded: " + why};
  }
  for (const fs::path &p : old)
    if (p != dir) aside(p);
  if (!trash.empty())
    trash_.run([trash] {
      for (const fs::path &p : trash) disk::remove(p);
    });
  removed_.erase(id);
  // signed before and not now: the yes was for a plugin Worship Rig had signed
  const bool unsignedNow = was && was->wasSigned && s.keyId.empty();
  if (was && was->wasSigned == s.keyId.empty()) set(id, "auto", J());
  if (was && was->version != m.version)
    set(id, "updated", J::obj({{"version", m.version}, {"at", std::round(now() * 1000)}}));
  const std::string kind = kindName(m.kind);
  const J &approvedKind = of(id)["approvedKind"];
  if (unsignedNow || (approvedKind.isStr() && approvedKind.str() != kind)) {
    set(id, "approved", J());
    set(id, "approvedKind", J());
  } else if (const J a = approved(id); grants::coversUpdate(a, m.permissions, origin == "catalogue" && was &&
                                                                                  was->wasSigned && !s.keyId.empty())) {
    // the yes shrinks to what it asks now, so a later version asking again for what this one dropped shows the sheet
    approve(id, m.permissions, kind);
  }
  setEnabled(id, false);
  set(id, "source", origin == "folder" ? J(disk::utf8(s.source)) : J());
  set(id, "origin", origin);
  Installed p;
  p.manifest = s.manifest;
  p.dir = dir;
  p.files = s.hashes;
  p.isSigned = !s.keyId.empty();
  p.keyId = s.keyId;
  p.installedAt = rec["installedAt"].num();
  p.sounds = s.sounds;
  return p;
}

std::string Installs::remove(const std::string &id) {
  if (!validId(id)) return "bad id";
  const fs::path base = root / disk::path(id);
  w_.drop(base / "data.json");
  stores_.erase(id);
  removed_.insert(id);
  if (disk::look(base).there) {
    // moved aside first: gone at once, or not at all
    const fs::path a = root / disk::path(".old-" + disk::unique());
    if (const std::string why = disk::move(base, a); !why.empty()) {
      removed_.erase(id);
      return "its folder is in use: " + why;
    }
    trash_.run([a] { disk::remove(a); });
  }
  state_.remove(id);
  save();
  return "";
}

std::vector<fs::path> Installs::leftovers() const {
  const auto old = [](const std::string &n) {
    return n.starts_with(".old-") || n.starts_with(".staging-") || n.starts_with(".tmp-") || n.starts_with(".work-");
  };
  std::vector<fs::path> out;
  for (const std::string &n : disk::names(root).value_or(std::vector<std::string>())) {
    if (old(n)) out.push_back(root / disk::path(n));
    if (n[0] == '.') continue;
    for (const std::string &x : disk::names(root / disk::path(n)).value_or(std::vector<std::string>()))
      if (old(x)) out.push_back(root / disk::path(n) / disk::path(x));
  }
  return out;
}

// ---- storage ------------------------------------------------------------------------------------------------------

const J &Installs::storage(const std::string &id) {
  static const J none = J::obj();
  if (removed_.contains(id) || !validId(id)) return none;
  const auto it = stores_.find(id);
  if (it != stores_.end()) return it->second;
  const std::optional<std::string> d = disk::read(root / disk::path(id), "data.json", 1 << 20);
  J o = d ? J::parse(*d).value_or(J::obj()) : J::obj();
  return stores_[id] = o.isObj() ? o : J::obj();
}

std::string Installs::storageSet(const std::string &id, const std::string &key, const J &v, std::size_t max) {
  if (removed_.contains(id) || !validId(id)) return "stopped";
  storage(id);
  J &o = stores_[id];
  if (v.none() || v.null()) {
    o.remove(key);
  } else {
    const J old = o[key];
    o.set(key, v);
    if (o.dump().size() > max) {
      o.set(key, old);
      return "too-large";
    }
  }
  w_.put(root / disk::path(id) / "data.json", o.dump());
  return "";
}

}  // namespace rigplug
