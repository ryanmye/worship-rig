#include <algorithm>

#include <rig/rig_hostkit.h>

#include "impl.h"

namespace rigplug {

using pack::Found;

namespace {

/** A download's words, to follow "its sounds: ". */
std::string plainly(std::string why) {
  if (why.starts_with("HTTP 404")) return "they aren’t at the address the plugin names (404)";
  if (why.starts_with("HTTP")) return "the server answered " + why;
  return why;
}

/** My Samples as the scanner reads `roots`. */
J scan(const std::vector<fs::path> &roots) {
  J r = J::arr();
  for (const fs::path &p : roots) r.push(disk::utf8(p));
  char *raw = rig_hostkit_user_samples_manifest_json(r.dump().c_str());
  const J out = raw ? J::parse(raw).value_or(J()) : J();
  rig_hostkit_free(raw);
  return out;
}

/** The recordings of an instrument as the scanner lists it, by their hashes. */
std::set<std::string> prints(const J &instrument) {
  std::set<std::string> out;
  for (const J &l : instrument["layers"].items()) {
    std::vector<fs::path> files;
    for (const J::Field &f : l["files"].fields()) files.push_back(disk::path(f.second.str()));
    if (const fs::path dir = disk::path(l["dir"].str()); files.empty() && !dir.empty())
      for (const std::string &n : disk::names(dir).value_or(std::vector<std::string>()))
        if (n[0] != '.') files.push_back(dir / disk::path(n));
    for (const fs::path &f : files)
      if (const auto h = disk::hash(f.parent_path(), disk::utf8(f.filename()), 1ll << 30)) out.insert(*h);
  }
  return out;
}

/** The finished folder as My Samples would read it; "" = fine. A sound another of the user's folders has under the same id
 *  must be the same recordings, or one of the two would silently win. */
std::string readable(const fs::path &dir, const std::vector<fs::path> &roots, const std::string &name) {
  const J mine = scan({dir.parent_path()});
  if (!mine["instruments"].size() || mine["errors"].size()) return "My Samples can’t read what it holds";
  const J all = scan(roots);
  std::map<std::string, const J *> theirs;
  for (const J &i : all["instruments"].items())
    if (i["pack"].str() != name) theirs.emplace(i["id"].str(), &i);
  std::map<std::string, int> clash;
  for (const J &i : mine["instruments"].items()) {
    const auto t = theirs.find(i["id"].str());
    if (t != theirs.end() && prints(i) != prints(*t->second)) ++clash[(*t->second)["pack"].str()];
  }
  if (clash.empty()) return "";
  const auto most = std::max_element(clash.begin(), clash.end(), [](const auto &a, const auto &b) { return a.second < b.second; });
  const std::string es = most->second == 1 ? "" : "s";
  return "your folder “" + text::display(most->first, 64) + "” has " + std::to_string(most->second) + " other sound" + es +
         " under the same name" + es + ". Take it out of My Samples first";
}

}  // namespace

// ---- what there is ------------------------------------------------------------------------------------------------

/** The folder `name` in My Samples, or where it would go. */
fs::path Impl::place(const std::string &name) {
  const std::vector<fs::path> roots = s.sampleRoots ? s.sampleRoots() : std::vector<fs::path>();
  for (const fs::path &r : roots)
    if (disk::look(r / disk::path(name)).there) return r / disk::path(name);
  return (roots.empty() ? fs::path() : roots[0]) / disk::path(name);
}

std::optional<pack::Record> Impl::packRecord(const std::string &id) {
  if (const auto it = records.find(id); it != records.end()) return it->second;
  const auto d = validId(id) ? disk::read(store.root / disk::path(id), ".pack.json", 4 << 20) : std::nullopt;
  const std::optional<pack::Record> r = d ? pack::Record::parse(*d) : std::nullopt;
  if (r) records[id] = *r;
  return r;
}

void Impl::setPackRecord(const std::string &id, const std::optional<pack::Record> &r) {
  const fs::path file = store.root / disk::path(id) / ".pack.json";
  if (r) {
    records[id] = *r;
    if (const std::string why = disk::writeOver(file, r->json()); !why.empty()) log(id + ": .pack.json: " + why);
  } else {
    records.erase(id);
    disk::remove(file);
  }
}

void Impl::launchPacks() {
  bg(packWork, [roots = s.sampleRoots ? s.sampleRoots() : std::vector<fs::path>()] {
    for (const fs::path &r : roots) pack::leftovers(r);
    return 0;
  }, [](int) {});
  examinePacks("", [this] {
    for (const Installed &p : store.list())
      if (p.manifest->pack && store.flag(p.id(), "packBusy") == true) {  // the app ended in the middle
        log(p.id() + ": its sounds were cut short, once more");
        getPack(p.id(), true, false, 0, [](const std::string &) {});
      }
  });
}

void Impl::examinePacks(const std::string &only, std::function<void()> done) {
  struct Todo {
    std::string id;
    PackSpec spec;
    fs::path dir;
    std::optional<pack::Record> record;
    pack::Look look;
  };
  std::vector<Todo> todo;
  if (s.sampleRoots && !s.sampleRoots().empty())
    for (const Installed &p : store.list())
      if (p.manifest->pack && (only.empty() || only == p.id()))
        todo.push_back({p.id(), *p.manifest->pack, place(p.manifest->pack->name), packRecord(p.id()), {}});
  if (todo.empty()) return done();
  bg(packWork,
     [todo = std::move(todo)]() mutable {
       for (Todo &t : todo) t.look = pack::look(t.dir, t.spec, t.record);
       return std::move(todo);
     },
     [this, done = std::move(done)](const std::vector<Todo> &all) {
       const bool home = s.sampleRoots && !s.sampleRoots().empty() && disk::look(s.sampleRoots()[0]).there;
       for (const Todo &t : all) {
         if (!store.load(t.id)) continue;  // removed meanwhile
         found[t.id] = {t.spec.files, t.look.found};
         if (t.look.record && t.look.record != t.record) setPackRecord(t.id, t.look.record);
         if (t.record && t.look.found == Found::none && home) {
           // the user deleted it: that stands until they ask for it again
           setPackRecord(t.id, std::nullopt);
           store.set(t.id, "pack", false);
         }
         tellPack(t.id);
       }
       changed();
       done();
     });
}

std::string Impl::packState(const std::string &id, const PackSpec &sp) {
  if (const auto j = jobs.find(id); j != jobs.end() && !j->second->automatic) return "getting";
  const auto f = found.find(id);
  if (f == found.end() || f->second.files != sp.files) return "checking";
  if (const auto h = held.find(id); h != held.end() && h->second.spec == sp) return "waiting";
  switch (f->second.found) {
    case Found::none: return "missing";
    case Found::current: return "ready";
    case Found::older: return "old";
    default: return "changed";
  }
}

J Impl::packInfo(const Installed &p) {
  if (!p.manifest->pack) return J();
  const PackSpec &sp = *p.manifest->pack;
  const auto j = jobs.find(p.id());
  const auto why = failed.find(p.id());
  const auto wanted = store.flag(p.id(), "pack");
  return J::obj({{"name", sp.name}, {"version", sp.version}, {"size", sp.size ? sp.size : sp.bytes}, {"bytes", sp.bytes},
                 {"state", packState(p.id(), sp)}, {"wanted", wanted ? J(*wanted) : J(nullptr)},
                 {"can", (p.isSigned && sp.downloads()) || beside(p, sp, std::nullopt).has_value()},
                 {"got", j == jobs.end() ? 0 : j->second->base + j->second->got},
                 {"total", j == jobs.end() ? 0 : j->second->base + j->second->total},
                 {"why", why == failed.end() ? J(nullptr) : J(why->second)}});
}

J Impl::packBrief(const std::string &id, const Manifest &m) {
  if (!m.pack) return J();
  std::string st = packState(id, *m.pack);
  if (st == "checking") st = packRecord(id) ? "ready" : "missing";
  if (st == "waiting") st = "old";
  return J::obj({{"state", st}, {"version", m.pack->version}});
}

void Impl::tellPack(const std::string &id) {
  const Result<Installed> p = store.load(id);
  if (!p || !runs.live(id)) return;
  const J b = packBrief(id, *p->manifest);
  if (b.none() || told[id] == b["state"].str()) return;
  told[id] = b["state"].str();
  runs.packChanged(id, b.dump());
}

/** The folder of sounds beside the one the plugin was added from. */
std::optional<fs::path> Impl::beside(const Installed &p, const PackSpec &sp, const std::optional<fs::path> &source) {
  const std::optional<fs::path> from = source ? source : store.source(p.id());
  if (!from) return std::nullopt;
  const fs::path up = from->parent_path(), d = up / disk::path(sp.name);
  std::error_code ec;
  if (s.sampleRoots)
    for (const fs::path &r : s.sampleRoots())
      if (fs::equivalent(r, up, ec) && !ec) return std::nullopt;
  return disk::look(d / "manifest.json").there ? std::optional(d) : std::nullopt;
}

// ---- getting them -------------------------------------------------------------------------------------------------

void Impl::getPack(const std::string &id, bool automatic, bool replace, std::int64_t base, const Done &done) {
  const Result<Installed> p = store.load(id);
  if (!p || !p->manifest->pack) return done("it brings no sounds");
  const PackSpec sp = *p->manifest->pack;
  if (const auto it = jobs.find(id); it != jobs.end()) {
    const JobPtr j = it->second;
    j->done.push_back(done);
    if (j->automatic && !automatic && j->spec == sp) {  // on its way already, now for the user: with a bar, and in at once
      j->automatic = false;
      store.set(id, "packBusy", true);
      store.set(id, "pack", true);
      barOf(*j, true, false);
      changed();
    }
    return;
  }
  if (const auto h = held.find(id); !automatic && h != held.end() && h->second.spec == sp) {
    store.set(id, "pack", true);
    return putHeld(id, [done] { done(""); });
  }
  beginPack(id, sp, p->isSigned, beside(*p, sp, std::nullopt), automatic, replace, base, done);
}

void Impl::askForPack(const std::string &id, const std::function<void(std::string)> &answer) {
  examinePacks(id, [this, id, answer] {
    const Result<Installed> p = store.load(id);
    if (!p || !p->manifest->pack) return answer("missing");
    const std::string was = packState(id, *p->manifest->pack);
    if (was == "missing" || was == "old" || was == "waiting") {
      log(id + " asks for its sounds, on the user's press");
      getPack(id, false, false, 0, [](const std::string &) {});
      tellPack(id);
    }
    answer(was == "waiting" ? "getting" : packBrief(id, *p->manifest)["state"].str());
  });
}

/** The user updated the plugin: its sounds follow, if they were wanted before. */
void Impl::followPack(const std::string &id) {
  const Result<Installed> p = store.load(id);
  if (store.approved(id).none() || !p || !p->manifest->pack) return;
  const std::string st = packState(id, *p->manifest->pack);
  const auto wanted = store.flag(id, "pack");
  if ((st == "old" && wanted != false) || (st == "missing" && wanted == true))
    getPack(id, false, false, takeDownloaded(id), [](const std::string &) {});
}

/** For an update that waits for a quiet moment: the new version's sounds, if they aren't here. */
void Impl::preparePack(const Staged &st, const std::function<void()> &done) {
  const std::string id = st.manifest->id;
  const Result<Installed> p = store.load(id);
  const auto h = held.find(id);
  if (!st.manifest->pack || !p || jobs.contains(id) || (h != held.end() && h->second.spec == *st.manifest->pack)) return done();
  dropHeld(id);
  const PackSpec sp = *st.manifest->pack;
  const std::optional<fs::path> from = beside(*p, sp, st.keyId.empty() ? std::optional(st.source) : std::nullopt);
  beginPack(id, sp, !st.keyId.empty(), from, true, false, 0, [done](const std::string &) { done(); });
}

void Impl::beginPack(const std::string &id, const PackSpec &sp, bool isSigned, const std::optional<fs::path> &from,
                     bool automatic, bool replace, std::int64_t base, const Done &done) {
  if (!s.sampleRoots || s.sampleRoots().empty()) return done("there is no My Samples folder");
  const JobPtr j = std::make_shared<Job>();
  j->id = id;
  j->spec = sp;
  j->automatic = automatic;
  j->base = base;
  j->total = sp.size;
  j->done = {done};
  jobs[id] = j;
  failed.erase(id);
  const fs::path to = place(sp.name);
  barOf(*j, true, false);
  changed();
  bg(packWork, [to, sp, record = packRecord(id)] { return pack::look(to, sp, record); },
     [this, j, id, sp, isSigned, from, replace, to](const pack::Look &l) {
       if (jobs[id] != j) return;
       if (j->cancelled) return endPack(j, "cancelled");
       if (const Result<Installed> p = store.load(id); p && p->manifest->pack == sp) found[id] = {sp.files, l.found};
       const bool automatic = j->automatic;  // the user may have asked since
       const auto wanted = store.flag(id, "pack");
       if (l.found == Found::current) {
         if (l.record) setPackRecord(id, l.record);
         store.set(id, "pack", true);
         return endPack(j, "");
       }
       if (l.found == Found::changed && !replace)
         return endPack(j, "the folder “" + sp.name + "” in My Samples isn’t as it came, so it was left alone", true);
       if (automatic && ((l.found == Found::none && wanted != true) || (l.found == Found::older && wanted == false)))
         return endPack(j, "not asked for", true);
       store.set(id, "packBusy", !automatic || store.flag(id, "packBusy") == true ? J(true) : J());
       if (!automatic || !wanted) store.set(id, "pack", true);
       fetchPack(j, isSigned, from, to, replace);
     });
}

void Impl::fetchPack(const JobPtr &j, bool isSigned, const std::optional<fs::path> &from, const fs::path &to, bool replace) {
  struct Begun {
    std::string why;
    fs::path work;
    std::optional<Result<pack::Ready>> copied;
  };
  const fs::path home = s.sampleRoots()[0];
  bg(packWork,
     [home, sp = j->spec, from] {
       Begun b;
       const auto work = pack::makeWork(home);
       if (!work) {
         b.why = "My Samples can’t be written to";
         return b;
       }
       b.work = *work;
       b.why = pack::room(sp.bytes + sp.size, disk::freeBytes(home));
       if (b.why.empty() && from) b.copied = pack::copy(*from, sp, *work);
       return b;
     },
     [this, j, isSigned, from, to, replace](const Begun &b) {
       if (!b.why.empty()) return failPack(j, b.work, b.why);
       if (jobs[j->id] != j || j->cancelled) return failPack(j, b.work, "cancelled");
       if (b.copied) return packCame(j, b.work, to, replace, [r = *b.copied] { return r; });
       const PackSpec &sp = j->spec;
       if (!isSigned || !sp.downloads() || !s.network)
         return failPack(j, b.work, from ? "the folder “" + sp.name + "” beside the plugin isn’t the one this version names"
                                         : "they aren’t beside the plugin’s folder");
       log(j->id + ": downloading its sounds, " + sp.name + " " + sp.version);
       const fs::path zip = b.work / "sounds.zip";
       j->fetch = download(sp.url, zip, sp.size, 4,
                           [this, j](std::int64_t got) {
                             j->got = got;
                             barOf(*j, false, false);
                           },
                           [this, j, work = b.work, zip, to, replace](const std::string &why) {
                             if (j->cancelled) return failPack(j, work, "cancelled");
                             if (!why.empty()) return failPack(j, work, plainly(why));
                             packCame(j, work, to, replace, [zip, sp = j->spec, work] { return pack::unpack(zip, sp, work); });
                           });
     });
}

/** The finished folder, checked as My Samples will read it, then into place (or held for a quiet moment). */
void Impl::packCame(const JobPtr &j, const fs::path &work, const fs::path &to, bool replace,
                    std::function<Result<pack::Ready>()> unpack) {
  bg(packWork,
     [unpack = std::move(unpack), roots = s.sampleRoots(), name = j->spec.name]() -> Result<pack::Ready> {
       Result<pack::Ready> r = unpack();
       if (!r) return r;
       if (const std::string why = readable(r->dir, roots, name); !why.empty()) return Error{"invalid", why};
       return r;
     },
     [this, j, work, to, replace](const Result<pack::Ready> &r) {
       if (!r) return failPack(j, work, r.error().message);
       if (jobs[j->id] != j || j->cancelled) return failPack(j, work, "cancelled");
       const Held h{j->spec, work, to, *r};
       if (j->automatic) {
         held[j->id] = h;
         scheduleQuiet();
         return endPack(j, "");
       }
       putPack(j->id, h, replace, [this, j](const std::string &why) { endPack(j, why); });
     });
}

void Impl::failPack(const JobPtr &j, const fs::path &work, const std::string &why) {
  if (!work.empty()) packWork.run([work] { disk::remove(work); });
  endPack(j, j->cancelled ? "cancelled" : why);
}

/** `quiet`: it isn't a failure to show again. */
void Impl::endPack(const JobPtr &j, const std::string &why, bool quiet) {
  const auto it = jobs.find(j->id);
  if (it == jobs.end() || it->second != j) return;
  jobs.erase(it);
  store.set(j->id, "packBusy", J());
  if (!why.empty() && why != "cancelled" && !quiet) {
    failed[j->id] = why;
    log(j->id + ": its sounds: " + why);
  }
  if (j->cancelled && !j->automatic) store.set(j->id, "pack", false);
  barOf(*j, true, true);
  for (const Done &d : j->done) d(why);
  examinePacks(j->id, [] {});
}

// ---- into place ---------------------------------------------------------------------------------------------------

void Impl::putHeld(const std::string &id, const std::function<void()> &done) {
  const auto it = held.find(id);
  if (it == held.end()) return done();
  const Held h = it->second;
  held.erase(it);
  const Result<Installed> p = store.load(id);
  if (!p || p->manifest->pack != h.spec) {  // the plugin's update didn't happen
    packWork.run([work = h.work] { disk::remove(work); });
    return done();
  }
  putPack(id, h, false, [this, id, h, done](const std::string &why) {
    if (!why.empty()) failed[id] = why;
    log(id + ": its sounds" + (why.empty() ? " are " + h.spec.version + " now" : ": " + why));
    examinePacks(id, done);
  });
}

void Impl::putPack(const std::string &id, const Held &h, bool replace, const Done &done) {
  bg(packWork,
     [h, replace, record = packRecord(id), recycle = s.recycle]() -> std::string {
       std::string why;
       // looked at again: it may have changed since
       if (pack::look(h.to, h.spec, record).found == Found::changed) {
         if (!replace) {
           why = "the folder “" + h.spec.name + "” in My Samples was changed, so it was left alone";
         } else {
           why = recycle ? recycle(h.to) : "there is no Recycle Bin here";
           if (!why.empty()) why = "the old folder could not go to the Recycle Bin: " + why;
         }
       }
       if (why.empty()) why = pack::place(h.ready.dir, h.to, h.work);
       disk::remove(h.work);
       return why;
     },
     [this, id, h, done](const std::string &why) {
       if (why.empty()) {
         setPackRecord(id, pack::Record{h.spec.name, h.spec.version, pack::digest(h.ready.files), h.to, h.ready.files});
         found[id] = {h.spec.files, Found::current};
         if (s.rescanSamples) s.rescanSamples();
       }
       done(why);
     });
}

void Impl::dropHeld(const std::string &id, const PackSpec *unless) {
  const auto it = held.find(id);
  if (it == held.end() || (unless && it->second.spec == *unless)) return;
  packWork.run([work = it->second.work] { disk::remove(work); });
  held.erase(it);
}

void Impl::cancelPack(const std::string &id) {
  const auto it = jobs.find(id);
  if (it == jobs.end()) return;
  const JobPtr j = it->second;
  j->cancelled = true;
  if (j->fetch) {
    j->fetch->cancelled = true;
    endPack(j, "cancelled");  // at once; the download notices by itself and takes its folder with it
  }
}

void Impl::removePack(const std::string &id, bool sounds, const Done &done) {
  const std::optional<pack::Record> r = packRecord(id);
  cancelPack(id);
  dropHeld(id);
  found.erase(id);
  failed.erase(id);
  told.erase(id);
  if (!sounds || !r) return done("");
  bg(packWork,
     [r, recycle = s.recycle]() -> std::string {
       if (!pack::untouched(*r)) return "the folder was changed";
       return recycle ? recycle(r->dir) : "there is no Recycle Bin here";
     },
     [this, done](const std::string &why) {
       if (why.empty() && s.rescanSamples) s.rescanSamples();
       done(why);
     });
}

/** After a catalogue was read: sounds the user said yes to that are older than their plugin, or didn't come the last time. */
void Impl::planPacks() {
  examinePacks("", [this] {
    for (const Installed &p : store.list()) {
      const std::string &id = p.id();
      if (!p.manifest->pack || !p.isSigned || !p.manifest->pack->downloads() || jobs.contains(id) || held.contains(id) ||
          autoUpdate(p) != true || store.flag(id, "pack") == false)
        continue;
      const std::string st = packState(id, *p.manifest->pack);
      if (st == "old" || (st == "missing" && store.flag(id, "pack") == true)) getPack(id, true, false, 0, [](const std::string &) {});
    }
  });
}

void Impl::barOf(const Job &j, bool force, bool over) {
  if (!j.automatic) progress(j.id, j.base + j.got, j.base + j.total, over, force);
}

/** What Remove asks about: the ids My Samples has from the folder; the page finds the songs that use them. */
void Impl::packInstruments(const std::string &id, const std::function<void(std::string)> &reply) {
  const std::optional<pack::Record> r = packRecord(id);
  if (!r || !s.sampleRoots) return reply(R"({"ok":true,"ids":[],"known":false})");
  bg(packWork,
     [r, roots = s.sampleRoots()] {
       J ids = J::arr();
       const J all = scan(roots);
       for (const J &i : all["instruments"].items())
         if (i["pack"].str() == r->name) ids.push(i["id"]);
       return J::obj({{"ok", true}, {"ids", ids}, {"known", pack::untouched(*r)}, {"name", r->name}}).dump();
     },
     [reply](const std::string &a) { reply(a); });
}

}  // namespace rigplug
