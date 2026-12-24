// A plugin's recordings (RigPluginSounds.swift): bundled ones and the person's own. The page keeps Rig's stop rules, the
// engine plays; no page and no plugin sees a path. Files are checked, copied and decoded on one thread of their own, one
// after another, so a stop never overtakes its play.
#include <algorithm>

#include "disk.h"
#include "host.h"
#include "text.h"

namespace rigwin {

using rigplug::Error;
using rigplug::Installed;
using rigplug::Result;
using rigplug::UserSounds;

static double seconds(const rigplug::SoundInfo &i) { return i.rate > 0 ? static_cast<double>(i.frames) / i.rate : 0; }

std::shared_ptr<UserSounds> PluginHost::sounds(const std::string &id) { return std::make_shared<UserSounds>(store_->userSounds(id), s_.checkSound); }

void PluginHost::endSounds(Runner &r) {
  const auto it = playing_.find(r.id());
  if (it == playing_.end()) return;
  playing_.erase(it);
  a_.engine(J::obj({{"v", 1}, {"op", "sound"}, {"action", "forget"}, {"owner", r.id()}, {"fade", 0}}).dump());
  page("pluginSound", J::obj({{"plugin", r.id()}, {"session", r.run()}}), J::obj({{"op", "end"}}), {});
}

void PluginHost::sound(Runner &r, const std::string &m, const J &a, const Answer &done) {
  const std::string id = a["id"].str();
  const auto fail = [m, done](const std::string &code, const std::string &why) { done(Error{code, m + ": " + why}); };
  if (m == "sounds.list") {
    return listSounds(r.plugin(), false, [this, done, minor = r.manifest().minor](J v) {
      if (minor >= 4 && !surround_.empty()) v.set("surround", J::obj({{"mode", surround_}}));
      done(v);
    });
  }
  if (m == "sounds.play") return playSound(r, id, a, done);
  if (m == "sounds.set" || m == "sounds.stop") {  // behind a play whose file is still being checked
    return soundWork([this, w = r.weak_from_this(), run = r.run(), m, id, a, done, fail] {
      s_.post([this, w, run, m, id, a, done, fail] {
        const auto x = w.lock();
        if (!x || !x->running() || x->run() != run) return fail("stopped", "it is stopping");
        changeSound(*x, m, id, a, done);
      });
    });
  }
  if (m == "sounds.remove") {
    for (const auto &s : r.manifest().sounds) if (s.id == id) return fail("refused", "it came with the plugin");
    return removeSound(r.id(), id, [fail, done, id](bool was) { was ? done(J(nullptr)) : fail("invalid", "no sound " + id); });
  }
  // sounds.import
  if (picking_) return fail("busy", "a file picker is open");
  addSounds(r.id(), [this, id = r.id()](const J &v) {  // the person chose these files: Rig says itself which it couldn't take
    const auto x = runner(id);
    int n = 0;
    for (const J &f : v["failed"].items()) {
      if (x && n++ < 3) notify(*x, "“" + f["name"].str() + "” was not added: " + f["why"].str());
    }
  });
  done(J(nullptr));
}

void PluginHost::playSound(Runner &r, const std::string &id, const J &a, const Answer &done) {
  struct File {
    std::string path, code, why;
    rigplug::SoundInfo info;
    bool loop = false;
    double gain = 1;
  };
  const auto fail = [done](const std::string &code, const std::string &why) { done(Error{code, "sounds.play: " + why}); };
  soundWork([this, w = r.weak_from_this(), run = r.run(), p = r.plugin(), mine = sounds(r.id()), id, a, done, fail] {
    File f;
    const auto refuse = [&f](const char *code, const std::string &why) {
      f.code = code;
      f.why = why;
    };
    const auto &own = p.manifest->sounds;
    const auto s = std::find_if(own.begin(), own.end(), [&](const auto &x) { return x.id == id; });
    if (s != own.end()) {
      const auto info = p.sounds.find(id);
      const auto path = rigplug::checkedPath(p, s->file);
      if (info == p.sounds.end()) refuse("failed", id + " can’t be read");
      else if (!path) refuse("failed", "the file of " + id + " is gone, or changed since it was installed");
      else f = {rigplug::disk::utf8(*path), "", "", info->second, s->loop, s->gain};
    } else {
      const auto all = mine->list();
      const auto u = std::find_if(all.begin(), all.end(), [&](const auto &x) { return x.id == id; });
      if (u == all.end()) refuse("invalid", "no sound " + id);
      else if (!mine->there(*u)) refuse("failed", "the file of " + id + " is gone");
      else f = {rigplug::disk::utf8(mine->path(*u)), "", "", u->info, u->loop(), 1};
    }
    s_.post([this, w, run, f, id, a, done, fail] {
      const auto x = w.lock();
      if (!x || !x->running() || x->run() != run) return fail("stopped", "it is stopping");
      if (!f.code.empty()) return fail(f.code, f.why);
      const bool loop = a["loop"].isBool() ? a["loop"].yes() : f.loop;
      const double offset = a["offset"].num(0);
      if (offset >= seconds(f.info)) return fail("invalid", "offset is past the end of " + id);
      const std::string ref = x->id() + "/" + id;
      a_.engine(J::obj({{"v", 1}, {"op", "sound"}, {"action", "file"}, {"owner", x->id()}, {"ref", ref}, {"path", f.path}, {"frames", f.info.frames}}).dump());
      Playing &now = playing_[x->id()];
      if (now.run != run) now = {run, {}};
      now.ids.insert(id);
      J req = J::obj({{"op", "play"}, {"id", id}, {"ref", ref}, {"loop", loop}, {"gain", a["gain"].num(1) * f.gain}, {"room", a["room"].num(0)},
                      {"fade", a["fade"].num(loop ? 2 : 0)}, {"offset", offset}});
      for (const char *k : {"pos", "secs"}) if (a.has(k)) req.set(k, a[k]);
      page("pluginSound", from(*x, true), req, [this, plugin = x->id(), run, id, f, loop, done, answer = outcome("sounds.play", "value", done)](const J &v) {
        const auto it = playing_.find(plugin);
        if (!v["ok"].yes() && it != playing_.end() && it->second.run == run && !v["was"].yes()) it->second.ids.erase(id);
        sounding(plugin, "");
        if (v["ok"].yes()) return done(J::obj({{"duration", seconds(f.info)}, {"loop", loop}}));
        answer(v);
      });
    });
  });
}

void PluginHost::changeSound(Runner &r, const std::string &m, const std::string &id, const J &a, const Answer &done) {
  const bool set = m == "sounds.set";
  J req = J::obj({{"op", set ? "set" : "stop"}, {"fade", a["fade"].num(set ? 0.2 : 2)}});
  if (!id.empty()) req.set("id", id);
  double trim = 1;
  for (const auto &s : r.manifest().sounds) if (s.id == id) trim = s.gain;
  if (a.has("gain")) req.set("gain", a["gain"].num() * trim);
  if (a.has("room")) req.set("room", a["room"]);
  if (set) for (const char *k : {"pos", "secs"}) if (a.has(k)) req.set(k, a[k]);
  if (const auto it = playing_.find(r.id()); !set && it != playing_.end()) {
    if (id.empty()) it->second.ids.clear();
    else it->second.ids.erase(id);
    sounding(r.id(), "");
  }
  page("pluginSound", from(r, true), req, [set, done, answer = outcome(m, "value", done)](const J &v) {
    if (!v["ok"].yes()) return answer(v);
    done(set ? J::obj({{"playing", v["value"]["playing"].yes()}}) : J(nullptr));
  });
}

void PluginHost::listSounds(const Installed &p, bool credits, std::function<void(J)> done) {
  soundWork([this, p, credits, mine = sounds(p.id()), done = std::move(done)] {
    struct Row {
      J e;
      std::string id;
    };
    std::vector<Row> rows;
    for (const auto &s : p.manifest->sounds) {
      const auto i = p.sounds.find(s.id);
      const rigplug::SoundInfo info = i == p.sounds.end() ? rigplug::SoundInfo() : i->second;
      J e = J::obj({{"id", s.id}, {"label", s.label}, {"user", false}, {"loop", s.loop}, {"duration", seconds(info)}, {"bytes", info.bytes}});
      if (!rigplug::disk::look(rigplug::disk::join(p.dir, s.file)).file) e.set("missing", true);
      if (credits && !s.credit.empty()) e.set("credit", s.credit);
      rows.push_back({std::move(e), s.id});
    }
    const auto all = mine->list();
    for (const auto &u : all) {
      J e = J::obj({{"id", u.id}, {"label", u.label}, {"user", true}, {"loop", u.loop()}, {"duration", u.seconds()}, {"bytes", u.info.bytes}});
      if (!mine->there(u)) e.set("missing", true);
      rows.push_back({std::move(e), u.id});
    }
    s_.post([this, id = p.id(), rows = std::move(rows), used = UserSounds::used(all), done]() mutable {
      const auto it = playing_.find(id);
      J l = J::arr();
      for (auto &r : rows) l.push(r.e.set("playing", it != playing_.end() && it->second.ids.count(r.id) > 0));
      done(J::obj({{"sounds", l}, {"used", used}, {"quota", rigplug::sounds::kUserQuota}, {"maxPlaying", rigplug::sounds::kPlayingMax}}));
    });
  });
}

/** The page's own words about the run that plays. */
void PluginHost::soundEvent(const J &b, const Reply &reply) {
  const std::string id = b["id"].str(), name = b["name"].str(), why = b["data"]["reason"].str();
  const auto ok = [&](bool on) { reply(on ? R"({"ok":true})" : R"({"ok":false})"); };
  const auto it = playing_.find(id);
  const auto r = runner(id);
  if (it == playing_.end() || it->second.run != b["session"].whole(-1) || !r || r->run() != it->second.run) return ok(false);
  if (name == "sounds.ended") {
    const std::string s = b["data"]["id"].str();
    if ((why != "end" && why != "error") || !it->second.ids.erase(s)) return ok(false);
    event(*r, name, J::obj({{"id", s}, {"reason", why}}));
    sounding(id, "");
  } else if (name == "sounds.stopped") {
    if (why != "player" && why != "panic" && why != "fade" && why != "audio") return ok(false);
    it->second.ids.clear();
    event(*r, name, J::obj({{"reason", why}}));
    sounding(id, why);
  } else {
    return ok(false);
  }
  ok(true);
}

void PluginHost::addSounds(const std::string &id, std::function<void(J)> done) {
  if (std::exchange(picking_, true)) return done(J::obj({{"ok", false}, {"error", "a file picker is open"}}));
  a_.pickSounds([this, id, done](const std::vector<fs::path> &files) {
    if (files.empty()) {
      picking_ = false;
      return done(J::obj({{"ok", false}, {"cancelled", true}}));
    }
    soundWork([this, id, files, done, mine = sounds(id)] {
      J added = J::arr(), failed = J::arr();
      for (const auto &f : files) {
        const auto s = mine->add(f);
        if (s) added.push(s->id);
        else failed.push(J::obj({{"name", rigplug::text::display(rigplug::disk::utf8(f.filename()), 64)}, {"why", s.error().message}}));
      }
      s_.post([this, id, added, failed, done] {
        picking_ = false;
        if (added.size()) soundsChanged(id);
        done(J::obj({{"ok", true}, {"added", added}, {"failed", failed}}));
      });
    });
  });
}

void PluginHost::removeSound(const std::string &id, const std::string &sound, std::function<void(bool)> done) {
  if (!rigplug::validId(id)) return done(false);
  soundWork([this, id, sound, done, mine = sounds(id)] {
    const bool was = mine->remove(sound);
    s_.post([this, id, sound, done, was] {
      if (was) {
        const auto it = playing_.find(id);
        const auto r = runner(id);
        if (it != playing_.end() && it->second.ids.erase(sound) && r) {
          page("pluginSound", from(*r, true), J::obj({{"op", "stop"}, {"id", sound}, {"fade", 0.3}}), {});
          event(*r, "sounds.ended", J::obj({{"id", sound}, {"reason", "removed"}}));
          sounding(id, "");
        }
        soundsChanged(id);
      }
      done(was);
    });
  });
}

void PluginHost::soundsChanged(const std::string &id) {
  if (const auto r = runner(id)) event(*r, "sounds.changed", J::obj());
  store_->changed();
}

}  // namespace rigwin
