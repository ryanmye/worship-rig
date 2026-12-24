#include <algorithm>
#include <cmath>
#include <thread>

#include "impl.h"
#include "signing.h"
#include "zip.h"

namespace rigplug {

using autoupdate::FolderWatch;
using autoupdate::Route;
using autoupdate::Verdict;
using Clock = std::chrono::steady_clock;

namespace {
constexpr const char *kKept = ".catalogue.json";
constexpr const char *kDownloads = "https://github.com/ryanmye/worship-rig/releases/download";

double nowMs() {
  return std::round(std::chrono::duration<double, std::milli>(std::chrono::system_clock::now().time_since_epoch()).count());
}
double upSeconds() { return std::chrono::duration<double>(Clock::now().time_since_epoch()).count(); }
/** Which install: another one of the same version counts as another. */
std::string whichInstall(const Installed &p) { return p.manifest->version + " " + std::to_string(p.installedAt); }
}  // namespace

// ---- the kept catalogue -------------------------------------------------------------------------------------------

void Impl::loadCatalogue() {
  catalogueUrl = s.testCatalogue.empty() ? Catalog::kUrl : s.testCatalogue;
  if (!s.testDownloads.empty() && s.testDownloads != kDownloads) testOrigin = hosts::origin(s.testDownloads);
  if (!s.persist || !s.testCatalogue.empty()) return;
  const std::optional<std::string> d = disk::read(store.root, kKept, 4 << 20);
  const std::optional<J> o = d ? J::parse(*d) : std::nullopt;
  if (!o) return;
  if ((*o)["seq"].isInt()) lastSeq = (*o)["seq"].whole();
  lastDigest = (*o)["digest"].str();
  // checked again: a key the app no longer knows leaves no catalogue, but the floor of `seq` stays
  if (Result<Catalog> c = Catalog::parse((*o)["data"].str(), testOrigin)) current = std::move(*c);
}

void Impl::openedSettings() {
  checkFolders();
  examineFolders([] {});
}

void Impl::settle() {
  const std::vector<std::function<void()>> w = std::move(waiters);
  waiters.clear();
  changed();
  for (const auto &f : w) f();
}

void Impl::refresh(const std::string &reason, std::function<void()> done) {
  if (!s.network || !net) {
    lastError = {"unsupported", "the catalogue is not read in this build or run"};
    return done();
  }
  if (!s.updatesEnabled || !s.updatesEnabled()) {
    lastError = {"off", "update checks are off"};
    return done();
  }
  waiters.push_back(std::move(done));
  if (fetching) return;
  if (s.testCatalogue.empty() && lastNetwork && Clock::now() - *lastNetwork < std::chrono::seconds(60))
    return settle();  // the last answer stands: at most one request a minute
  lastNetwork = Clock::now();
  fetching = true;
  log("reading the catalogue (" + reason + ")");
  std::thread([this, live = std::weak_ptr(alive), n = net, url = catalogueUrl, agent = s.userAgent, post = s.post] {
    const std::string home = hosts::origin(url);
    auto a = std::make_shared<Answer>(n->get(url, agent, "application/json", [home](const std::string &u) {
      const auto p = hosts::parse(u);  // a redirect stays with the catalogue's own server
      return p && !p->user && p->origin() == home;
    }, Catalog::kMaxBytes, 15));
    post([this, live, a] {
      if (live.expired()) return;
      fetching = false;
      bool fresh = false;
      if (a->status != 200) {
        lastError = {"offline", a->status ? "HTTP " + std::to_string(a->status) : a->why};
      } else if (Result<Catalog> c = Catalog::parse(a->body, testOrigin); !c) {
        lastError = c.error();
      } else {
        lastError = Catalog::accept(*c, lastSeq, lastDigest);
        fresh = !lastError;
        if (fresh) {
          current = std::move(*c);
          lastSeq = current->seq;
          lastDigest = current->digest;
          fetchedAt = nowMs();
          if (s.persist && s.testCatalogue.empty())
            writer.put(store.root / kKept, J::obj({{"seq", current->seq}, {"digest", current->digest}, {"data", current->raw}}).dump());
          applyRevocations();
        }
      }
      if (!fresh) {
        log("the catalogue: " + lastError.message);
        return settle();
      }
      examineFolders([this] {
        planUpdates();
        planPacks();
        settle();
      });
    });
  }).detach();
}

void Impl::applyRevocations() {
  if (!current) return;
  bool any = false;
  for (const Installed &p : store.list()) {
    const std::string &id = p.id(), &v = p.manifest->version;
    if (!current->revoked(id, v) || store.revoked(id) == v) continue;
    store.set(id, "revoked", v);
    store.setEnabled(id, false);
    runs.stop(id, "disable", [] {});
    any = true;
    log(id + " " + v + " was withdrawn: stopped and disabled");
    const std::string words =
        p.manifest->kind == Manifest::Kind::content
            ? "version " + v + " was withdrawn. You can remove it in Settings › Sounds & Samples."
            : "version " + v + " was withdrawn, so it is turned off. Update or remove it in Settings › Plugins.";
    if (s.page) s.page("pluginNotify", J::arr({text::display(p.manifest->name, text::kName), words}).dump());
  }
  if (!any) return;
  pushExports();
  changed();
}

// ---- what follows the catalogue -----------------------------------------------------------------------------------

Route Impl::route(const Installed &p) {
  const auto u = untouched.find(p.id());
  const bool same = u != untouched.end() && u->second.first == whichInstall(p) && u->second.second;
  return autoupdate::route(p.isSigned, store.fromCatalogue(p.id()), current && current->lists(p.id()), same,
                           store.source(p.id()).has_value());
}

std::optional<bool> Impl::autoUpdate(const Installed &p) {
  const Route r = route(p);
  return r == Route::none ? std::nullopt : std::optional(autoupdate::on(r, store.flag(p.id(), "auto")));
}

/** Signed and listed, but being worked on in its folder: it stays with that folder. */
bool Impl::folderChanged(const Installed &p) {
  const auto u = untouched.find(p.id());
  return p.isSigned && current && current->lists(p.id()) && !store.fromCatalogue(p.id()) && u != untouched.end() &&
         u->second.first == whichInstall(p) && !u->second.second;
}

std::set<std::string> Impl::folderIds() {
  std::set<std::string> out;
  for (const Installed &p : store.list())
    if (!store.fromCatalogue(p.id()) && route(p) != Route::catalogue) out.insert(p.id());
  return out;
}

void Impl::examineFolders(std::function<void()> done) {
  struct Todo {
    Installed p;
    std::optional<fs::path> source;
    bool same = false;
  };
  std::vector<Todo> todo;
  for (const Installed &p : store.list())
    if (p.isSigned && !store.fromCatalogue(p.id()) && current && current->lists(p.id()))
      todo.push_back({p, store.source(p.id())});
  if (todo.empty()) return done();
  bg(looks,
     [todo = std::move(todo)]() mutable {
       for (Todo &t : todo) t.same = autoupdate::untouched(t.p, t.source);
       return std::move(todo);
     },
     [this, done = std::move(done)](const std::vector<Todo> &all) {
       for (const Todo &t : all) untouched[t.p.id()] = {whichInstall(t.p), t.same};
       changed();
       done();
     });
}

bool Impl::setAutoUpdate(const std::string &id, bool on) {
  const Result<Installed> p = store.load(id);
  const Route r = p ? route(*p) : Route::none;
  if (r == Route::none) return false;
  store.set(id, "auto", on);
  dropPending(id);
  if (!on) return true;
  if (r == Route::folder) checkFolders();
  else if (s.network && s.updatesEnabled && s.updatesEnabled()) planUpdates();
  return true;
}

void Impl::installedNow(const std::string &id) {
  dropPending(id);
  examineFolders([this] {
    if (s.network && s.updatesEnabled && s.updatesEnabled()) planUpdates();
  });
}

void Impl::dropPending(const std::string &id) {
  if (const auto it = pending.find(id); it != pending.end()) {
    const Staged st = it->second.staged;
    pending.erase(it);
    install.run([st] { Installs::discard(st); });
  }
  needsOK.erase(id);
  watches.erase(id);
  stamps.erase(id);
  ++lookAgain[id];
}

Verdict Impl::verdict(const Staged &st, Route r) {
  const std::string &id = st.manifest->id;
  const Result<Installed> p = store.load(id);
  if (!p) return {Verdict::no, "not installed"};
  if (route(*p) != r || autoUpdate(*p) != true) return {Verdict::no, "it no longer updates by itself"};
  return autoupdate::check(*p, st, r, store.approved(id), store.of(id)["approvedKind"].str(),
                           current && current->revoked(id, st.manifest->version));
}

/** A staged update: it goes in at a quiet moment, or waits for the user's Update, or it goes. The sounds it brings are made
 *  ready first, so both go in at once. */
void Impl::offer(const Staged &st, Route r, const std::function<void()> &then) {
  const std::string id = st.manifest->id, version = st.manifest->version;
  if (const auto it = pending.find(id); it != pending.end()) {
    Installs::discard(it->second.staged);
    pending.erase(it);
  }
  needsOK.erase(id);
  const Verdict v = verdict(st, r);
  if (v.what == Verdict::install) {
    pending[id] = {st, r};
    preparePack(st, [this, then] {
      tryQuiet();
      then();
    });
    scheduleQuiet();
  } else {
    Installs::discard(st);
    if (v.what == Verdict::ask) needsOK[id] = version;
    log(id + " " + version + (v.what == Verdict::ask ? " asks for more: it waits for the user" : " not taken: " + v.why));
    then();
  }
  changed();
}

// ---- an unsigned plugin's own folder ------------------------------------------------------------------------------

void Impl::checkFolders() {
  bool any = false;
  for (const Installed &p : store.list()) {
    if (store.flag(p.id(), "auto") != true || route(p) != Route::folder) continue;
    any = true;
    lookAt(p, *store.source(p.id()));
  }
  if (!any || folderTimer) return;
  folderTimer = true;
  later(15 * 60 * 1000, [this] {
    folderTimer = false;
    checkFolders();
  });
}

void Impl::lookAt(const Installed &p, const fs::path &dir) {
  const std::string id = p.id();
  if (!looking.insert(id).second) return;
  ++lookAgain[id];
  struct Saw {
    std::string stamp;
    bool same = false;
    std::optional<files::Look> now;
    std::optional<files::Names> names;
    std::map<std::string, std::int64_t> sizes;
  };
  const auto known = stamps.find(id);
  bg(looks,
     [p, dir, was = known == stamps.end() ? "" : known->second] {
       Saw w;
       w.stamp = files::manifestStamp(dir);
       w.same = !w.stamp.empty() && w.stamp == was;
       if (w.same) return w;
       w.now = files::lookAt(dir);
       if (w.now && w.now->waiting.empty()) {
         w.names = files::namesIn(dir);
         w.sizes = autoupdate::sizes(p);
       }
       return w;
     },
     [this, p, dir, id](const Saw &w) {
       looking.erase(id);
       const Result<Installed> q = store.load(id);
       if (w.same || !q || whichInstall(*q) != whichInstall(p) || autoUpdate(*q) != true) return;
       FolderWatch &f = watches[id];
       switch (f.look(w.now, w.names, id, p.manifest->version, w.sizes, upSeconds())) {
         case FolderWatch::Step::nothing: stamps[id] = w.stamp; break;
         case FolderWatch::Step::later: break;
         case FolderWatch::Step::again: lookLater(id, f.wait); break;
         case FolderWatch::Step::take: take(*q, dir, *w.now, w.names->version); break;
       }
     });
}

void Impl::lookLater(const std::string &id, double seconds) {
  const int turn = ++lookAgain[id];
  later(static_cast<int>(seconds * 1000) + 50, [this, id, turn] {
    if (lookAgain[id] != turn) return;
    const Result<Installed> p = store.load(id);
    const auto dir = store.source(id);
    if (p && dir && route(*p) == Route::folder && autoUpdate(*p) == true) lookAt(*p, *dir);
  });
}

/** The folder settled: copied and checked as any install, and only if nothing in it moved meanwhile. */
void Impl::take(const Installed &p, const fs::path &dir, const files::Look &seen, const std::string &version) {
  const std::string id = p.id();
  if (!looking.insert(id).second) return;
  bg(install,
     [this, dir, seen] {
       Result<Staged> st = store.stage(dir);
       const auto now = files::lookAt(dir);
       return std::pair{std::move(st), now && *now == seen};
     },
     [this, id, seen, version](const std::pair<Result<Staged>, bool> &r) {
       looking.erase(id);
       FolderWatch &f = watches[id];
       if (!r.second) {
         if (r.first) Installs::discard(*r.first);
         f.forget();
         return lookLater(id, FolderWatch::settle);
       }
       f.settled = seen;
       if (r.first) offer(*r.first, Route::folder, [] {});
       else log(id + " " + version + " in its folder not taken: " + r.first.error().message);
     });
}

// ---- Available ----------------------------------------------------------------------------------------------------

J Impl::view() {
  std::map<std::string, std::string> have;
  for (const Installed &p : store.list()) have[p.id()] = p.manifest->version;
  J busy = J::arr();
  for (const auto &x : installing) busy.push(x.first);
  J v = J::obj({{"ok", true}, {"off", !s.updatesEnabled || !s.updatesEnabled()}, {"fetching", fetching},
                {"installing", busy}, {"rigVersion", s.rigVersion},
                {"available", current ? current->offers(have, folderIds(), s.rigVersion) : J::arr()},
                {"packs", current ? current->packOffers(have, s.rigVersion) : J::arr()}});
  if (current) v.set("seq", current->seq).set("generated", current->generated);
  if (fetchedAt > 0) v.set("fetchedAt", fetchedAt);
  if (lastError) v.set("error", J::obj({{"code", lastError.code}, {"message", lastError.message}}));
  return v;
}

J Impl::updateInfo(const Installed &p) {
  const std::string &id = p.id();
  const auto ask = needsOK.find(id);
  const auto wait = pending.find(id);
  const Route r = route(p);
  if (r == Route::folder) {
    if (wait == pending.end() && ask == needsOK.end()) return J();
    const std::string v = wait != pending.end() ? wait->second.staged.manifest->version : ask->second;
    return J::obj({{"version", v}, {"pending", wait != pending.end()},
                   {"needsApproval", ask != needsOK.end() && ask->second == v}, {"folder", true}});
  }
  const std::optional<Release> e =
      current && r == Route::catalogue ? current->update(id, p.manifest->version, s.rigVersion) : std::nullopt;
  if (!e) return J();
  return J::obj({{"version", e->version}, {"pending", wait != pending.end()},
                 {"needsApproval", ask != needsOK.end() && ask->second == e->version}});
}

std::int64_t Impl::takeDownloaded(const std::string &id) {
  const auto it = downloaded.find(id);
  const std::int64_t n = it == downloaded.end() ? 0 : it->second;
  downloaded.erase(id);
  return n;
}

void Impl::installFrom(const std::string &id, const Installed1 &done) {
  if (!current) return done(Error{"not-found", "the catalogue isn't loaded yet"});
  const Result<Installed> have = store.load(id);
  const bool broken = !have && disk::look(store.root / disk::path(id) / "installed.json").there;
  if (validId(id) && broken && !store.fromCatalogue(id))
    return done(Error{"origin", id + " was added from a folder. Remove it first to install it from Worship Rig’s catalogue"});
  if (const Error e = current->installCheck(id, have ? have->manifest->version : "", have && folderIds().contains(id), s.rigVersion))
    return done(e);
  if (const auto it = pending.find(id); it != pending.end()) {  // the user's own install takes its place
    Installs::discard(it->second.staged);
    pending.erase(it);
  }
  const std::optional<Release> r = current->pick(id, s.rigVersion);
  if (installing.contains(id) || !r) return done(Error{"busy", "it is being installed already"});
  bars.insert(id);
  fetchPlugin(*r, [this, id, r, done](const Result<Staged> &st) {
    bars.erase(id);
    downloaded[id] = r->size;
    progress(id, r->size, r->size + soundsToCome(*r), true, true);
    if (!st) {
      done(st.error());
      return changed();
    }
    needsOK.erase(id);
    commitStaged(*st, "catalogue", nullptr, [this, id, done](const Result<Installed> &p) {
      if (p && p->manifest->kind == Manifest::Kind::content) {
        // it asks for nothing: Get was the yes, to its sounds too
        store.approve(id, p->manifest->permissions, kindName(p->manifest->kind));
        store.setEnabled(id, true);
        store.set(id, "pack", true);
        getPack(id, false, false, takeDownloaded(id), [](const std::string &) {});
      } else if (p) {
        followPack(id);
      }
      done(p);
    });
    changed();
  });
  changed();
}

std::shared_ptr<Impl::Fetch> Impl::download(const std::string &url, const fs::path &to, std::int64_t max, int retries,
                                            std::function<void(std::int64_t)> bar, Done done) {
  auto f = std::make_shared<Fetch>();
  if (!net) {
    done("there is no network in this build");
    return f;
  }
  std::thread([live = std::weak_ptr(alive), n = net, f, url, to, max, retries, agent = s.userAgent, origin = testOrigin,
               post = s.post, bar = std::move(bar), done = std::move(done)] {
    Clock::time_point last{};
    const std::string why = n->download(
        url, agent, [origin](const std::string &u) { return hosts::allowed(u, origin); }, to, max, retries, f->cancelled,
        [&](std::int64_t got) {
          if (Clock::now() - last < std::chrono::milliseconds(150)) return;
          last = Clock::now();
          post([live, bar, got] {
            if (!live.expired()) bar(got);
          });
        });
    if (live.expired()) return disk::remove(to.parent_path());  // the app is ending
    post([live, done, why] {
      if (!live.expired()) done(why);
    });
  }).detach();
  return f;
}

/** The whole way of a package: fetched, measured, unpacked, staged as signed. */
void Impl::fetchPlugin(const Release &r, const Staged1 &done) {
  const fs::path work = store.root / disk::path(".work-" + disk::unique());
  std::error_code ec;
  fs::create_directories(work, ec);
  log("downloading " + r.id + " " + r.version);
  const auto end = [this, id = r.id, done](const Result<Staged> &st) {
    installing.erase(id);
    if (!st) log(id + " not installed: " + st.error().message);
    done(st);
  };
  const auto bar = [this, id = r.id, size = r.size, more = soundsToCome(r)](std::int64_t got) {
    if (bars.contains(id)) progress(id, got, size + more, false, false);
  };
  installing[r.id] = download(r.url, work / "package.zip", r.size, 2, bar, [this, r, work, end](const std::string &why) {
    if (!why.empty()) {
      install.run([work] { disk::remove(work); });
      return end(Error{"download", why});
    }
    bg(install,
       [this, r, work]() -> Result<Staged> {
         const Result<Staged> st = [&]() -> Result<Staged> {
           const fs::path file = work / "package.zip";
           const std::int64_t size = disk::look(file).size;
           if (size != r.size)
             return Error{"checksum", "the download is " + std::to_string(size) + " bytes, not " + std::to_string(r.size)};
           if (disk::hash(work, "package.zip", r.size) != r.sha256)
             return Error{"checksum", "the download's SHA-256 doesn't match the catalogue"};
           const Result<std::vector<zip::Item>> items = zip::scan(file);
           if (!items) return items.error();
           if (const std::string w = zip::unpack(file, *items, work / "unzipped"); !w.empty()) return Error{"invalid", "unzip: " + w};
           Result<Staged> x = store.stage(work / "unzipped", true);
           if (x && (x->manifest->id != r.id || x->manifest->version != r.version)) {
             Installs::discard(*x);
             return Error{"invalid", "the package is " + x->manifest->id + " " + x->manifest->version + ", not " + r.id + " " + r.version};
           }
           return x;
         }();
         disk::remove(work);
         return st;
       },
       end);
  });
}

// ---- updates by themselves ----------------------------------------------------------------------------------------

void Impl::planUpdates() {
  if (!current) return;
  std::vector<std::string> todo;
  for (const Installed &p : store.list()) {
    const std::string &id = p.id();
    if (route(p) != Route::catalogue || autoUpdate(p) != true || installing.contains(id) || pending.contains(id)) continue;
    const auto e = current->update(id, p.manifest->version, s.rigVersion);
    const auto ask = needsOK.find(id);
    if (e && (ask == needsOK.end() || ask->second != e->version)) todo.push_back(id);
  }
  nextUpdate(std::move(todo));
}

void Impl::nextUpdate(std::vector<std::string> todo) {
  while (!todo.empty()) {
    const std::string id = todo.front();
    todo.erase(todo.begin());
    // asked again: the catalogue or the plugin may have changed since
    const Result<Installed> p = store.load(id);
    const auto e = p && current ? current->update(id, p->manifest->version, s.rigVersion) : std::nullopt;
    if (!e || installing.contains(id)) continue;
    fetchPlugin(*e, [this, todo](const Result<Staged> &st) {
      if (!st) return nextUpdate(todo);
      offer(*st, Route::catalogue, [this, todo] { nextUpdate(todo); });
    });
    return;
  }
}

void Impl::scheduleQuiet() {
  if (quietOn) return;
  quietOn = true;
  tryQuiet();
  later(quietPoll, [this] {
    quietOn = false;
    if (!pending.empty() || !held.empty()) scheduleQuiet();
  });
}

void Impl::tryQuiet() {
  if ((pending.empty() && held.empty()) || !s.askPage) return;
  s.askPage("pluginQuiet", "[]", [this, live = std::weak_ptr(alive)](const std::string &yes) {
    if (live.expired() || yes != "true") return;
    examineFolders([this] { applyPending(); });
  });
}

void Impl::applyPending() {
  std::vector<std::string> ids;
  for (const auto &x : pending) ids.push_back(x.first);
  for (const std::string &id : ids) applyOne(id);
  // sounds that were made ready by themselves: the plugin was updated before
  ids.clear();
  for (const auto &x : held)
    if (!pending.contains(x.first) && !updating.contains(x.first) && !runs.busy(x.first)) ids.push_back(x.first);
  for (const std::string &id : ids) putHeld(id, [] {});
}

void Impl::applyOne(const std::string &id) {
  const auto job = jobs.find(id);
  if (runs.busy(id) || runs.changing(id) || (job != jobs.end() && job->second->automatic)) return;  // the next time
  const Pending u = pending.at(id);
  pending.erase(id);
  updating.insert(id);
  const bool wasRunning = runs.live(id);
  const auto wasEnabled = std::make_shared<bool>(store.enabled(id));
  const Result<Installed> before = store.load(id);
  const J had = store.approved(id).none() || !before ? J() : before->manifest->permissions;
  commitStaged(
      u.staged, u.route == Route::folder ? "folder" : "catalogue",
      [this, u, id, wasEnabled]() -> Error {
        *wasEnabled = store.enabled(id);  // the user may have turned it off while it stopped
        const Verdict v = verdict(u.staged, u.route);
        if (v.what == Verdict::install) return {};
        if (v.what == Verdict::ask) needsOK[id] = u.staged.manifest->version;
        return v.what == Verdict::ask ? Error{"ask", "it asks for more"} : Error{"refused", v.why};
      },
      [this, id, wasRunning, wasEnabled, had](const Result<Installed> &p) {
        updating.erase(id);
        if (p) {
          log(id + " updated to " + p->manifest->version + " at a quiet moment");
          if (*wasEnabled && notApproved(*p).empty() && store.blocked(*p).empty()) {
            setEnabled(id, true);
            if (wasRunning) start(id, false);
          }
          const grants::ExportChange x = had.none() ? grants::ExportChange{} : grants::exportChange(had, p->manifest->permissions);
          if (s.page)
            s.page("pluginUpdated", J::arr({text::display(p->manifest->name, text::kName), p->manifest->version,
                                            J::obj({{"plugin", id}, {"added", x.added}, {"gone", x.gone}})}).dump());
        } else {
          log(id + " not updated: " + p.error().message);
          if (*wasEnabled && wasRunning) start(id, false);  // as it was
        }
        putHeld(id, [] {});  // in the same moment; it goes, should the plugin not have changed
        changed();
      });
}

}  // namespace rigplug
