#include <algorithm>

#include "impl.h"
#include "signing.h"

namespace rigplug {

Impl::Impl(Services sv, Runs &r)
    : s(std::move(sv)), runs(r), net(s.net ? s.net : systemNet()), writer(s.log), store(s, writer) {
  if (!s.testKey.empty() && !keys::addTest(s.testKey)) log("the test key is not test-<name>:<base64 key>; ignored");
  loadCatalogue();
  store.revokedCheck = [this](const std::string &id, const std::string &v) { return current && current->revoked(id, v); };
  // nothing runs on a yes it doesn't have
  for (const Installed &p : store.list())
    if (p.enabled && !notApproved(p).empty()) store.setEnabled(p.id(), false);
}

Impl::~Impl() {
  alive.reset();
  for (auto &[id, f] : installing)
    if (f) f->cancelled = true;
  for (auto &[id, j] : jobs)
    if (j->fetch) j->fetch->cancelled = true;
}

void Impl::later(int ms, std::function<void()> f) {
  s.later(ms, [live = std::weak_ptr(alive), f = std::move(f)] {
    if (!live.expired()) f();
  });
}

void Impl::launch(bool safeStart) {
  safeStart_ = safeStart;
  applyRevocations();  // the last catalogue's, before anything starts
  install.run([left = store.leftovers()] {
    for (const fs::path &p : left) disk::remove(p);
  });
  checkFolders();
  launchPacks();
  const std::vector<Installed> all = store.list();
  log(std::to_string(all.size()) + " installed" + (safeStart ? " (safe start)" : ""));
  if (safeStart) return;
  for (const Installed &p : all)
    if (p.enabled && p.manifest->kind == Manifest::Kind::integration)
      if (const std::string why = start(p.id(), false); !why.empty()) log(p.id() + " not started: " + why);
}

void Impl::quit() {
  for (auto &[id, u] : pending) Installs::discard(u.staged);
  pending.clear();
  for (auto &[id, h] : held) disk::remove(h.work);
  held.clear();
  writer.flush();
}

// ---- may it run ---------------------------------------------------------------------------------------------------

std::string Impl::notApproved(const Installed &p) const {
  return grants::covers(store.approved(p.id()), p.manifest->permissions) ? "" : "needs approval";
}

J Impl::settingsOf(const Installed &p) { return fitSettings(store.settings(p.id()), *p.manifest); }

std::string Impl::needsSettings(const Installed &p) {
  std::string all;
  for (const std::string &l : form::missing(settingsOf(p), *p.manifest)) all += (all.empty() ? "" : ", ") + l;
  return all.empty() ? "" : "fill in its settings first: " + all;
}

std::string Impl::start(const std::string &id, bool byUser) {
  const Result<Installed> p = store.load(id);
  if (!p) return p.error().message;
  if (!p->enabled) return "not enabled";
  if (p->manifest->kind == Manifest::Kind::content) return "a sound pack runs no code";
  if (const std::string why = store.blocked(*p); !why.empty()) return why;
  if (runs.paused() && p->manifest->kind == Manifest::Kind::integration) return "Pause all plugins is on";
  if (const std::string why = notApproved(*p); !why.empty()) return why;
  if (const std::string why = needsSettings(*p); !why.empty()) return why;
  return runs.start(*p, byUser);
}

void Impl::setEnabled(const std::string &id, bool on) {
  store.setEnabled(id, on);
  if (!on) runs.stop(id, "disable", [] {});
  pushExports();
}

J Impl::approve(const std::string &id, const std::string &version, const J &shown) {
  const auto no = [](const std::string &why) { return J::obj({{"ok", false}, {"error", why}}); };
  const Result<Installed> p = store.load(id);
  if (!p) return no("not installed");
  if (p->manifest->version != version) return no("version " + p->manifest->version + " is installed now, not " + version);
  if (!shown.isObj() || !grants::same(shown, p->manifest->permissions))
    return no("it asks for other permissions now: look again");
  store.approve(id, p->manifest->permissions, kindName(p->manifest->kind));
  store.setEnabled(id, true);
  changed();
  pushExports();
  return J::obj({{"ok", true}});
}

// ---- the page -----------------------------------------------------------------------------------------------------

J Impl::list() {
  J items = J::arr(), problems = J::obj();
  for (const Installed &p : store.list()) {
    const Manifest &m = *p.manifest;
    const std::string &id = m.id;
    const RunView r = runs.view(id);
    const auto json = [](const std::string &t) { return J::parse(t).value_or(J(nullptr)); };
    const auto orNull = [](const J &v) { return v.none() ? J(nullptr) : v; };
    const std::string blocked = store.blocked(p);
    const auto automatic = autoUpdate(p);
    const autoupdate::Route from = route(p);
    items.push(J::obj(
        {{"id", id}, {"name", text::display(m.name, text::kName)}, {"version", m.version}, {"kind", kindName(m.kind)},
         {"author", text::display(m.author, text::kAuthor)},
         {"description", text::display(m.description, text::kDescription)}, {"license", m.license},
         {"signed", p.isSigned}, {"reserved", m.reserved}, {"keyId", p.isSigned ? J(p.keyId) : J(nullptr)},
         {"blocked", blocked.empty() ? J(nullptr) : J(blocked)}, {"revoked", store.revoked(id) == m.version},
         {"origin", orNull(store.of(id)["origin"])}, {"fromFolder", !store.fromCatalogue(id)},
         {"update", orNull(updateInfo(p))}, {"soundPack", orNull(packInfo(p))},
         {"autoUpdate", automatic ? J(*automatic) : J(nullptr)},
         {"updatesFrom", from == autoupdate::Route::none ? J(nullptr)
                         : from == autoupdate::Route::folder ? J("folder") : J("catalogue")},
         {"folderChanged", folderChanged(p)}, {"lastUpdate", orNull(store.of(id)["updated"])}, {"enabled", p.enabled},
         {"state", r.state}, {"reason", json(r.reasonJson)}, {"permissions", m.permissions}, {"settings", m.settings},
         {"approved", orNull(store.approved(id))}, {"canReload", store.source(id) && !store.fromCatalogue(id)},
         {"crashStopped", r.crashStopped}, {"missing", J::strings(form::missing(settingsOf(p), m))},
         {"status", json(r.statusJson)}, {"logs", r.logs}, {"playUnder", store.flag(id, "playUnder") == true},
         {"hearing", r.hearing}, {"net", json(r.netJson)}}));
  }
  for (const auto &[id, why] : store.problems()) problems.set(id, why);
  return J::obj({{"plugins", items}, {"problems", problems}, {"safeStart", safeStart_},
                 {"api", std::to_string(kApiMajor) + "." + std::to_string(kApiMinor)}, {"paused", runs.paused()},
                 {"developer", false}});
}

J Impl::saveSettings(const std::string &id, const J &body) {
  const Result<Installed> p = store.load(id);
  if (!p) return J::obj({{"ok", false}, {"error", "not installed"}});
  std::vector<std::string> unset;
  for (const J &k : body["unset"].items())
    if (k.isStr()) unset.push_back(k.str());
  const std::set<std::string> secret = secretSettings(*p->manifest);
  J all = J::obj();
  const auto no = [](const std::string &key, const std::string &why) {
    return J::obj({{"ok", false}, {"error", why}, {"key", key}});
  };
  for (const J::Field &f : body["values"].fields()) {
    if (secret.contains(f.first)) return no(f.first, "not a setting of this plugin");
    all.set(f.first, f.second);
  }
  for (const J::Field &f : body["secrets"].fields()) {
    if (!secret.contains(f.first)) return no(f.first, "not a secret setting of this plugin");
    all.set(f.first, f.second);
  }
  const MergedSettings r = mergeSettings(store.settings(id), all, unset, *p->manifest, true);
  if (r.error) return no(r.error->key, r.error->message);
  store.setSettings(id, r.values, *p->manifest);
  runs.settingsChanged(id, r.values);
  changed();
  return J::obj({{"ok", true}});
}

/** The controls a learned pedal or key may fire: each export of an enabled, allowed integration. */
J Impl::exports() {
  std::vector<std::string> out;
  for (const Installed &p : store.list())
    if (p.enabled && p.manifest->kind == Manifest::Kind::integration && notApproved(p).empty() && store.blocked(p).empty())
      for (const J &e : p.manifest->permissions["exports"].items()) out.push_back("plugin:" + p.id() + ":" + e["name"].str());
  std::sort(out.begin(), out.end());
  return J::strings(out);
}

void Impl::pushExports() {
  const std::string now = exports().dump();
  if (exportsPushed_ == now) return;
  exportsPushed_ = now;
  if (s.page) s.page("pluginExports", "[" + now + "]");
}

void Impl::changed() {
  runs.listChanged();
  if (!watching_ || changePending_) return;
  changePending_ = true;
  later(300, [this] {
    changePending_ = false;
    if (s.page) s.page("pluginChanged", "[]");
  });
}

void Impl::progress(const std::string &id, std::int64_t got, std::int64_t total, bool over, bool force) {
  const auto t = std::chrono::steady_clock::now();
  if (!watching_ || !s.page || (!force && t - lastBar_ < std::chrono::milliseconds(200))) return;
  lastBar_ = t;
  s.page("pluginProgress", J::arr({J::obj({{"id", id}, {"got", got}, {"total", total}, {"over", over}})}).dump());
}

namespace {
J answer(const Result<Installed> &r) {
  if (r) return J::obj({{"ok", true}, {"id", r->id()}, {"version", r->manifest->version}});
  return J::obj({{"ok", false}, {"error", r.error().message}, {"code", r.error().code}});
}
const J kOk = J::obj({{"ok", true}});
}  // namespace

bool Impl::handle(const std::string &m, const J &body, const std::function<void(std::string)> &reply) {
  const std::string id = body["id"].str();
  const auto say = [reply](const J &j) { reply(j.dump()); };
  const auto no = [reply](const std::string &why) { reply(J::obj({{"ok", false}, {"error", why}}).dump()); };
  if (m == "pluginList") {
    say(list());
  } else if (m == "pluginSetEnabled") {
    const bool on = body["on"].yes();
    if (on) {
      const Result<Installed> p = store.load(id);
      const std::string why = !p ? "not installed" : !notApproved(*p).empty() ? notApproved(*p) : store.blocked(*p);
      if (!why.empty()) return no(why), true;
    }
    setEnabled(id, on);
    changed();
    say(kOk);
  } else if (m == "pluginApprove") {
    const J r = approve(id, body["version"].str(), body["permissions"]);
    if (r["ok"].yes() && body["sounds"].isBool()) {
      store.set(id, "pack", body["sounds"]);
      if (body["sounds"].yes()) getPack(id, false, false, takeDownloaded(id), [](const std::string &) {});
    }
    say(r);
  } else if (m == "pluginSettings") {
    const Result<Installed> p = store.load(id);
    if (!p) return no("not installed"), true;
    say(form::view(store.settings(id), *p->manifest).set("ok", true));
  } else if (m == "pluginSetSettings") {
    say(saveSettings(id, body));
  } else if (m == "pluginWatch") {
    watching_ = body["on"].yes();
    say(kOk);
  } else if (m == "pluginExports") {
    say(J::obj({{"controls", exports()}}));
  } else if (m == "pluginInstallFromFolder") {
    if (!s.pickFolder) return no("not in this build"), true;
    s.pickFolder([this, live = std::weak_ptr(alive), say](const fs::path &p) {
      if (live.expired()) return;
      if (p.empty()) return say(J::obj({{"ok", false}, {"cancelled", true}}));
      installFolder(p, "", [say](const Result<Installed> &r) { say(answer(r)); });
    });
  } else if (m == "pluginReload") {
    const auto from = store.source(id);
    if (store.fromCatalogue(id) || !from) return no("not installed from a folder this PC still knows"), true;
    installFolder(*from, id, [say](const Result<Installed> &r) { say(answer(r)); });
  } else if (m == "pluginRemove") {
    remove(id, body["sounds"].yes(), [say](const std::string &why, const std::string &stayed) {
      J r = J::obj({{"ok", why.empty()}});
      if (!why.empty()) r.set("error", why);
      if (!stayed.empty()) r.set("soundsStayed", stayed);
      say(r);
    });
  } else if (m == "pluginCatalog") {
    if (!body["refresh"].yes()) return say(view()), true;
    openedSettings();
    refresh("settings", [this, say] { say(view()); });
  } else if (m == "pluginInstallAvailable") {
    installFrom(id, [say](const Result<Installed> &r) { say(answer(r)); });
  } else if (m == "pluginSetAutoUpdate") {
    if (!setAutoUpdate(id, body["on"].yes())) return no("it can’t update by itself"), true;
    changed();
    say(kOk);
  } else if (m == "pluginPackGet" || m == "pluginPackReplace") {
    const Result<Installed> p = store.load(id);
    if (!p || !p->manifest->pack) return no("it brings no sounds"), true;
    getPack(id, false, m == "pluginPackReplace", 0, [](const std::string &) {});
    tellPack(id);
    say(kOk);
  } else if (m == "pluginDownloadCancel") {
    cancelPack(id);
    if (const auto it = installing.find(id); it != installing.end() && bars.contains(id)) it->second->cancelled = true;
    say(kOk);
  } else if (m == "pluginPackInstruments") {
    packInstruments(id, reply);
  } else if (m == "pluginInstrumentsChanged") {
    runs.instrumentsChanged();
    examinePacks("", [] {});
    say(kOk);
  } else {
    return false;
  }
  return true;
}

// ---- install and remove -------------------------------------------------------------------------------------------

void Impl::installFolder(const fs::path &picked, const std::string &expect, const Installed1 &done) {
  bg(install,
     [this, picked]() -> Result<Staged> {
       const Result<fs::path> folder = pack::pluginFolder(picked);
       if (!folder) return folder.error();
       return store.stage(*folder);
     },
     [this, expect, done](const Result<Staged> &st) {
       if (!st) return done(st.error());
       const std::string id = st->manifest->id;
       if (!expect.empty() && id != expect) {
         Installs::discard(*st);
         return done(Error{"other-plugin", "that folder now holds " + id + ", not " + expect});
       }
       commitStaged(*st, "folder", nullptr, [this, done, id](const Result<Installed> &r) {
         if (r) followPack(id);
         done(r);
       });
     });
}

void Impl::commitStaged(const Staged &st, const std::string &origin, const std::function<Error()> &refuse,
                        const Installed1 &done) {
  const std::string id = st.manifest->id;
  runs.stop(id, "reload", [this, live = std::weak_ptr(alive), st, origin, refuse, done, id] {
    if (live.expired()) return Installs::discard(st);
    if (const Error e = refuse ? refuse() : Error{}) {
      Installs::discard(st);
      done(e);
      return changed();
    }
    const Result<Installed> p = store.commit(st, origin);
    if (!p) {
      done(p);
      return changed();
    }
    runs.forget(id);
    installedNow(id);
    dropHeld(id, p->manifest->pack ? &*p->manifest->pack : nullptr);
    examinePacks(id, [done, p] { done(p); });
    changed();
    pushExports();
  });
}

void Impl::remove(const std::string &id, bool sounds, const std::function<void(std::string, std::string)> &done) {
  runs.stop(id, "remove", [this, live = std::weak_ptr(alive), id, sounds, done] {
    if (live.expired()) return;
    runs.forget(id);
    dropPending(id);
    removePack(id, sounds, [this, id, done](const std::string &stayed) {
      const std::string why = store.remove(id);
      if (why.empty()) records.erase(id);
      done(why, stayed);
      changed();
      pushExports();
    });
  });
}

// ---- the public face ----------------------------------------------------------------------------------------------

Plugins::Plugins(Services s, Runs &runs) : d_(new Impl(std::move(s), runs)) {}
Plugins::~Plugins() = default;
void Plugins::launch(bool safeStart) { d_->launch(safeStart); }
void Plugins::quit() { d_->quit(); }

const std::vector<std::string> &Plugins::methods() {
  static const std::vector<std::string> m = {
      "pluginList", "pluginSetEnabled", "pluginApprove", "pluginSettings", "pluginSetSettings", "pluginWatch",
      "pluginExports", "pluginInstallFromFolder", "pluginReload", "pluginRemove", "pluginCatalog", "pluginInstallAvailable",
      "pluginSetAutoUpdate", "pluginPackGet", "pluginPackReplace", "pluginPackInstruments", "pluginDownloadCancel",
      "pluginInstrumentsChanged"};
  return m;
}
void Plugins::handle(const std::string &m, const J &body, std::function<void(std::string)> reply) {
  if (!d_->handle(m, body, reply)) reply(J::obj({{"error", "unknown method " + m}}).dump());
}
void Plugins::changed() { d_->changed(); }
void Plugins::refreshCatalogue(const std::string &reason) { d_->refresh(reason, [] {}); }
std::vector<Installed> Plugins::list() { return d_->store.list(); }
Result<Installed> Plugins::load(const std::string &id) { return d_->store.load(id); }
std::string Plugins::start(const std::string &id, bool byUser) { return d_->start(id, byUser); }
Plugins::Standing Plugins::standing(const Installed &p) {
  return {d_->store.blocked(p), !d_->needsSettings(p).empty(), d_->notApproved(p).empty()};
}
J Plugins::settings(const Installed &p) { return d_->settingsOf(p); }
std::optional<int> Plugins::settingsStoredVersion(const std::string &id) {
  const J &e = d_->store.of(id);
  return e.has("settings") ? std::optional(static_cast<int>(e["settingsVersion"].whole(1))) : std::nullopt;
}
void Plugins::storeSettings(const Installed &p, const J &values) { d_->store.setSettings(p.id(), values, *p.manifest); }
const J &Plugins::storage(const std::string &id) { return d_->store.storage(id); }
std::string Plugins::storageSet(const std::string &id, const std::string &key, const J &value, std::size_t max) {
  return d_->store.storageSet(id, key, value, max);
}
bool Plugins::playUnder(const std::string &id) { return d_->store.flag(id, "playUnder") == true; }
void Plugins::setPlayUnder(const std::string &id, bool on) { d_->store.set(id, "playUnder", on ? J(true) : J()); }
std::optional<std::vector<double>> Plugins::windowFrame(const std::string &id) {
  std::vector<double> f;
  for (const J &v : d_->store.of(id)["window"].items())
    if (v.isNum()) f.push_back(v.num());
  return f.size() == 4 ? std::optional(f) : std::nullopt;
}
void Plugins::setWindowFrame(const std::string &id, const std::vector<double> &f) {
  if (f.size() != 4 || windowFrame(id) == f) return;
  d_->store.set(id, "window", J::arr({f[0], f[1], f[2], f[3]}));
}
std::string Plugins::packGreeting(const Installed &p) {
  const J b = d_->packBrief(p.id(), *p.manifest);
  d_->told[p.id()] = b["state"].str();
  return b.none() ? "" : b.dump();
}
void Plugins::askForPack(const std::string &id, std::function<void(std::string)> answer) {
  d_->askForPack(id, answer);
}
fs::path Plugins::userSounds(const std::string &id) {
  const fs::path p = d_->store.root / disk::path(id) / ".sounds";
  std::error_code ec;
  if (validId(id)) fs::create_directories(p, ec);
  return disk::plain(p);
}

}  // namespace rigplug
