#include "midi_io.h"

#include <algorithm>
#include <bitset>
#include <condition_variable>
#include <cstdio>
#include <map>
#include <mutex>
#include <set>
#include <utility>

#include "bridge/json_out.h"
#include "precise_wait.h"
#include "yyjson.h"

namespace winio {

// ------------------------------------------------------------------------------------------------------- pure parts

std::size_t midiLength(std::uint8_t s) {
  if (s < 0x80) return 0;
  if (s >= 0xF8) return s == 0xF9 || s == 0xFD ? 0 : 1;
  switch (s & 0xF0) {
    case 0xC0:
    case 0xD0:
      return 2;
    case 0xF0:
      return s == 0xF1 || s == 0xF3 ? 2 : s == 0xF2 ? 3 : s == 0xF6 ? 1 : 0;
    default:
      return 3;
  }
}

void onMidiIn(MidiInPort *p, unsigned msg, std::uint32_t packed) {
  if (!p || (msg != kMimData && msg != kMimMoreData)) return;
  const std::uint8_t b[3] = {static_cast<std::uint8_t>(packed), static_cast<std::uint8_t>(packed >> 8),
                             static_cast<std::uint8_t>(packed >> 16)};
  const std::size_t n = midiLength(b[0]);
  // WinMM fills running status in; a word without a status byte, or with one where data belongs, is a broken driver's
  if (!n || (n > 1 && b[1] > 0x7F) || (n > 2 && b[2] > 0x7F) || !p->listening.load(std::memory_order_relaxed)) {
    p->ignored.fetch_add(1, std::memory_order_relaxed);
    return;
  }
  const std::uint64_t t = nowNs();  // now, not dwParam2: that one counts whole milliseconds
  if (EngineCall e{*p->gate}) rig_midi_in(e.get(), p->id.c_str(), b, n, t);
  p->messages.fetch_add(1, std::memory_order_relaxed);
}

std::vector<std::vector<std::uint8_t>> splitMidi(const std::uint8_t *b, std::size_t n) {
  std::vector<std::vector<std::uint8_t>> out;
  std::vector<std::uint8_t> cur;
  std::uint8_t running = 0;
  std::size_t need = 0;
  bool sysex = false;
  for (std::size_t i = 0; i < n; ++i) {
    const std::uint8_t c = b[i];
    if (c >= 0xF8) {
      if (midiLength(c)) out.push_back({c});
      continue;
    }
    if (sysex) {
      if (c < 0x80 || c == 0xF7) cur.push_back(c);
      if (c == 0xF7) out.push_back(std::move(cur));
      if (c < 0x80) continue;
      sysex = false;
      cur.clear();
      if (c == 0xF7) continue;
    }
    if (c == 0xF0) {
      sysex = true;
      running = 0;
      cur = {c};
      continue;
    }
    if (c >= 0x80) {
      cur = {c};
      need = midiLength(c);
      running = c < 0xF0 ? c : std::uint8_t{0};
    } else {
      if (cur.empty()) {
        if (!running) continue;
        cur = {running};
        need = midiLength(running);
      }
      cur.push_back(c);
    }
    if (need && cur.size() == need) {
      out.push_back(cur);
      cur.clear();
    }
    if (!need) cur.clear();
  }
  return out;
}

namespace {

/** "2- KeyLab 49" is how Windows calls a second KeyLab 49, or the first one in another socket. */
std::string plainName(const std::string &s) {
  std::size_t i = 0;
  while (i < s.size() && s[i] >= '0' && s[i] <= '9') ++i;
  if (i && s.size() > i + 2 && s[i] == '-' && s[i + 1] == ' ') return s.substr(i + 2);
  return s;
}

}  // namespace

std::vector<MidiIds::Named> MidiIds::assign(char kind, const std::vector<MidiPortInfo> &ports) {
  std::vector<Named> out(ports.size());
  std::vector<std::string> keys(ports.size());
  std::vector<unsigned> num(ports.size(), 0);
  std::set<std::pair<std::string, unsigned>> used;
  for (std::size_t i = 0; i < ports.size(); ++i) {
    keys[i] = std::string(1, kind) + '|' + plainName(ports[i].name) + '|' + std::to_string(ports[i].mid) + '|' +
              std::to_string(ports[i].pid);
    for (const Known &k : known_)
      if (!ports[i].path.empty() && k.key == keys[i] && k.path == ports[i].path && used.insert({k.key, k.n}).second)
        num[i] = k.n;
  }
  std::vector<std::size_t> rest;
  for (std::size_t i = 0; i < ports.size(); ++i)
    if (!num[i]) rest.push_back(i);
  std::stable_sort(rest.begin(), rest.end(), [&](std::size_t a, std::size_t b) { return ports[a].path < ports[b].path; });
  for (std::size_t i : rest) {
    unsigned n = 1;
    while (!used.insert({keys[i], n}).second) ++n;
    num[i] = n;
    if (ports[i].path.empty()) continue;
    std::erase_if(known_, [&](const Known &k) { return k.key == keys[i] && k.path == ports[i].path; });
    known_.push_back({keys[i], ports[i].path, n});
  }
  for (std::size_t i = 0; i < ports.size(); ++i) {
    std::uint64_t h = 1469598103934665603u;  // FNV-1a
    for (char c : keys[i]) h = (h ^ static_cast<unsigned char>(c)) * 1099511628211u;
    char id[40];
    std::snprintf(id, sizeof id, "%c%016llx", kind, static_cast<unsigned long long>(h));
    const std::string suffix = num[i] > 1 ? std::to_string(num[i]) : std::string();
    out[i].id = id + (suffix.empty() ? suffix : "-" + suffix);
    out[i].name = plainName(ports[i].name);
    if (out[i].name.empty()) out[i].name = kind == 'i' ? "MIDI input" : "MIDI output";
    if (!suffix.empty()) out[i].name += " (" + suffix + ")";
  }
  return out;
}

// ------------------------------------------------------------------------------------------------------------ MidiIo

struct MidiIo::Impl {
  using Clock = std::chrono::steady_clock;
  static constexpr std::uint64_t kLastNs = 250000000;  // what may still be on its way when the app ends
  struct Port {  // of the last look
    std::string id, name;
    MidiPortInfo info;
    std::size_t index = 0;
  };
  struct In {
    std::unique_ptr<MidiInPort> port;  // for the driver; never freed while the app runs
    void *h = nullptr;
    std::string path, name, error;
    bool busy = false;
    Clock::time_point retryAt{};
  };
  /** One output and the thread that owns it: a synth on a slow cable never makes another one late. */
  struct Out {
    std::string id;
    PreciseWait wake;
    // under `mu`
    std::multimap<std::uint64_t, std::vector<std::uint8_t>> queue;
    std::string path;   // of the open handle
    bool dead = false;  // pulled, or gone from the list: the handle is no good any more
    bool busy = false;
    // the thread's
    void *h = nullptr;
    std::string name;
    std::bitset<2048> on;     // channel << 7 | note: struck and not let go
    std::bitset<16> pedal;
    Clock::time_point retryAt{};
    bool missed = false;      // messages were lost while it wouldn't open
  };

  std::unique_ptr<MidiApi> api;
  LogFn log;
  MidiTimings t;
  EngineGate gate;
  std::atomic<bool> abandoned{false};

  std::mutex mu;
  std::condition_variable cv, done;
  bool attached = false, quit = false, look = false, inEnded = false;
  int outsRunning = 0;
  std::set<std::string> wanted;
  std::vector<std::string> gone;     // device paths Windows says went, for the inputs
  std::set<std::string> renew;       // outputs the engine is to set up again: gone for one look
  std::vector<Port> inPorts, outPorts;
  std::map<std::string, In> ins;  // the port thread's; `mu` where diagJson reads it
  std::map<std::string, std::shared_ptr<Out>> outs;
  std::string sendError;
  std::uint64_t sent = 0, lateDropped = 0;

  MidiIds ids;            // port thread
  std::string published;  // port thread

  void say(const std::string &s) {
    if (log && !abandoned.load()) log(s);
  }

  // ---------------------------------------------------------------------------------------------------- port thread

  /** Two interfaces of one device ("\\?\usb#vid#serial#{class}\global") differ from the last "#{" on. */
  static bool sameDevice(const std::string &a, const std::string &b) {
    const auto head = [](const std::string &s) {
      std::string h = s.substr(0, s.rfind("#{"));
      for (char &c : h)
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c + 32);
      return h;
    };
    return !a.empty() && !b.empty() && head(a) == head(b);
  }

  std::vector<Port> named(char kind, std::vector<MidiPortInfo> l) {
    const auto n = ids.assign(kind, l);
    std::vector<Port> out;
    for (std::size_t i = 0; i < l.size(); ++i) out.push_back({n[i].id, n[i].name, std::move(l[i]), i});
    return out;
  }

  void closeIn(In &in) {
    if (!in.h) return;
    in.port->listening = false;
    api->closeIn(in.h);
    in.h = nullptr;
  }

  void lookAgain() {
    std::vector<Port> i = named('i', api->inputs()), o = named('o', api->outputs());
    std::vector<std::string> went;
    std::set<std::string> want;
    {
      std::lock_guard<std::mutex> lk(mu);
      went.swap(gone);
      want = wanted;
      const auto pulled = [&](const Port &p) {
        return std::any_of(went.begin(), went.end(), [&](const std::string &x) { return sameDevice(x, p.info.path); });
      };
      // Pulled and put back between two looks: the list never lacked it, but the engine must hear that it was gone (held
      // notes end; a synth gets its program again). So it is left out of this look, and the next one comes at once.
      const auto out = std::erase_if(o, [&](const Port &p) { return pulled(p) || renew.count(p.id); });
      const auto in = std::erase_if(i, pulled);
      renew.clear();
      if (out + in) look = true;
      for (auto &[id, x] : outs) {
        const bool there = std::any_of(o.begin(), o.end(), [&, &k = id](const Port &p) { return p.id == k; });
        const bool mine = std::any_of(went.begin(), went.end(), [&, &y = x](const std::string &g) { return sameDevice(g, y->path); });
        if (there && !mine) continue;
        x->dead = true;
        x->busy = false;
        x->queue.clear();
        x->wake.wake();
      }
      inPorts = i;
      outPorts = std::move(o);
    }
    // a port that is no longer there, no longer wanted, or was pulled and put back between two looks (dead handle)
    for (auto &[id, in] : ins) {
      const bool there = std::any_of(i.begin(), i.end(), [&](const Port &p) { return p.id == id; });
      const bool pulled = std::any_of(went.begin(), went.end(), [&](const std::string &p) { return sameDevice(p, in.path); });
      if (in.h && (!there || !want.count(id) || pulled)) {
        closeIn(in);
        say("MIDI: " + in.name + (there ? " closed." : " is gone."));
      }
      if (!there || !want.count(id)) {
        std::lock_guard<std::mutex> lk(mu);
        in.busy = false;
        in.error.clear();
        in.retryAt = {};
      }
    }
    for (const Port &p : i) {
      if (!want.count(p.id)) continue;
      In *in = nullptr;
      {
        std::lock_guard<std::mutex> lk(mu);
        in = &ins[p.id];
        if (!in->port) {
          in->port = std::make_unique<MidiInPort>();
          in->port->id = p.id;
          in->port->gate = &gate;
        }
        in->path = p.info.path;
        in->name = p.name;
      }
      if (in->h || Clock::now() < in->retryAt) continue;
      std::string err;
      in->port->listening = true;
      const MidiOpen r = api->openIn(p.index, p.info, in->port.get(), &in->h, &err);
      std::lock_guard<std::mutex> lk(mu);
      if (r == MidiOpen::kOk) {
        in->busy = false;
        in->error.clear();
        say("MIDI: listening to " + p.name + ".");
        continue;
      }
      in->h = nullptr;
      in->port->listening = false;
      in->retryAt = Clock::now() + std::chrono::milliseconds(t.retry);
      in->busy = r == MidiOpen::kBusy;
      const std::string words = r == MidiOpen::kBusy   ? "in use by another program"
                                : r == MidiOpen::kGone ? "not there any more"
                                                       : "won't open (" + err + ")";
      if (words != in->error) say("MIDI: " + p.name + " is " + words + "; trying again every few seconds.");
      in->error = words;
    }
    publish();
  }

  void publish() {
    rig::JsonOut j;
    j.beginArray();
    for (const Port &p : inPorts) {
      j.begin().kv("id", p.id).kv("name", p.name).kv("manufacturer", "").kv("state", "connected").kv("kind", "input");
      const auto it = ins.find(p.id);
      if (it != ins.end() && it->second.busy) j.kvBool("busy", true);
      j.end();
    }
    {
      std::lock_guard<std::mutex> lk(mu);  // the outputs' threads say when one is busy
      for (const Port &p : outPorts) {
        j.begin().kv("id", p.id).kv("name", p.name).kv("manufacturer", "").kv("state", "connected").kv("kind", "output");
        const auto it = outs.find(p.id);
        if (it != outs.end() && it->second->busy) j.kvBool("busy", true);
        j.end();
      }
    }
    j.endArray();
    const std::string s = j.take();
    if (s == published) return;
    EngineCall e{gate};
    if (!e) return;
    rig_host_midi_ports(e.get(), s.data(), s.size());
    published = s;
  }

  void runPorts() {
    if (api)
      api->init([this](std::string path) {
        std::lock_guard<std::mutex> lk(mu);
        if (!path.empty()) gone.push_back(std::move(path));
        look = true;
        cv.notify_all();
      });
    std::unique_lock<std::mutex> lk(mu);
    cv.wait(lk, [&] { return attached || quit; });
    while (!quit) {
      look = false;  // a look may ask for the next one
      lk.unlock();
      if (api)
        lookAgain();
      else
        publish();
      lk.lock();
      cv.wait_for(lk, std::chrono::milliseconds(api ? t.poll : 60000), [&] { return quit || look; });
    }
    lk.unlock();
    for (auto &[id, in] : ins) closeIn(in);
    if (api) api->uninit();
    lk.lock();
    inEnded = true;
    done.notify_all();
  }

  // -------------------------------------------------------------------------------------------------- output threads

  void close(Out &o) {
    if (o.h) api->closeOut(o.h);
    o.h = nullptr;
    o.on.reset();
    o.pedal.reset();
  }

  /** What still sounds on the synth because of us. */
  static void note(Out &o, const std::vector<std::uint8_t> &m) {
    if (m.size() < 3) return;
    const std::size_t ch = m[0] & 15u, k = ch << 7 | m[1];
    switch (m[0] & 0xF0) {
      case 0x90: o.on[k] = m[2] > 0; break;
      case 0x80: o.on[k] = false; break;
      case 0xB0:
        if (m[1] == 64) o.pedal[ch] = m[2] >= 64;
        if (m[1] == 120 || m[1] == 123)
          for (std::size_t n = 0; n < 128; ++n) o.on[ch << 7 | n] = false;
        break;
      default: break;
    }
  }

  void sendNow(Out &o, const std::vector<std::uint8_t> &bytes) {
    std::string err;
    if (!o.h) {
      if (Clock::now() < o.retryAt) {
        o.missed = true;
        return;
      }
      Port p;
      {
        std::lock_guard<std::mutex> lk(mu);
        const auto it = std::find_if(outPorts.begin(), outPorts.end(), [&](const Port &x) { return x.id == o.id; });
        if (it == outPorts.end()) return;
        p = *it;
      }
      o.name = p.name;
      const MidiOpen r = api->openOut(p.index, p.info, &o.h, &err);
      std::lock_guard<std::mutex> lk(mu);
      const bool busy = r == MidiOpen::kBusy;
      if (busy != o.busy || r == MidiOpen::kGone) {
        o.busy = busy;
        look = true;  // the page says it, or the list is an old one
        cv.notify_all();
      }
      if (r == MidiOpen::kOk) {
        o.path = p.info.path;
        if (std::exchange(o.missed, false)) {  // its program and pedal went nowhere
          renew.insert(o.id);
          look = true;
          cv.notify_all();
        }
      } else {
        o.h = nullptr;
        o.missed = true;
        o.retryAt = Clock::now() + std::chrono::milliseconds(r == MidiOpen::kGone ? 0 : t.retry);
        err = p.name + (busy ? " is in use by another program" : r == MidiOpen::kGone ? " is not there any more" : " won't open (" + err + ")");
        if (err != sendError) say("MIDI out: " + err + ".");
        sendError = err;
        return;
      }
    }
    bool ok = true;
    for (const auto &m : splitMidi(bytes.data(), bytes.size())) {
      ok = api->send(o.h, m.data(), m.size()) && ok;
      note(o, m);
    }
    if (!ok) {  // most likely pulled, and Windows says so in a moment
      err = o.name + " takes no MIDI";
      close(o);
      o.missed = true;
      o.retryAt = Clock::now() + std::chrono::milliseconds(200);
    }
    std::lock_guard<std::mutex> lk(mu);
    if (ok) ++sent;
    if (!ok) {
      look = true;
      cv.notify_all();
    }
    if (err != sendError && !err.empty()) say("MIDI out: " + err + ".");
    sendError = err;
  }

  void runOut(Out &o) {
    raiseThread();
    std::uint64_t last = 0;  // when it stops in any case, once the app ends
    for (;;) {
      std::uint64_t next = UINT64_MAX;
      std::vector<std::vector<std::uint8_t>> due;
      bool dead = false;
      {
        std::lock_guard<std::mutex> lk(mu);
        const std::uint64_t now = nowNs();
        if (quit) {
          // the app ends: the note-offs that are on their way still go, at their time; the clock doesn't
          if (!last) last = now + kLastNs;
          std::erase_if(o.queue, [&](const auto &x) { return x.first > last || (x.second.size() == 1 && x.second[0] == 0xF8); });
          if (o.queue.empty() || now >= last) break;
        }
        dead = std::exchange(o.dead, false);
        while (!o.queue.empty() && o.queue.begin()->first <= now) {
          auto &[at, bytes] = *o.queue.begin();
          // clock ticks that are long past (the PC slept) would come as a burst
          if (bytes.size() == 1 && bytes[0] == 0xF8 && now - at > 100000000u)
            ++lateDropped;
          else
            due.push_back(std::move(bytes));
          o.queue.erase(o.queue.begin());
        }
        if (!o.queue.empty()) next = o.queue.begin()->first;
      }
      if (dead) {
        close(o);
        o.retryAt = {};
        o.missed = false;  // the engine hears of it by the list
      }
      for (const auto &b : due) sendNow(o, b);
      if (due.empty()) o.wake.until(next);
    }
    if (o.h) {  // nothing of ours rings on in a synth
      for (std::size_t k = 0; k < o.on.size(); ++k) {
        if (!o.on[k]) continue;
        const std::uint8_t off[3] = {static_cast<std::uint8_t>(0x80 | k >> 7), static_cast<std::uint8_t>(k & 127), 64};
        api->send(o.h, off, 3);
      }
      for (std::size_t c = 0; c < 16; ++c) {
        if (!o.pedal[c]) continue;
        const std::uint8_t up[3] = {static_cast<std::uint8_t>(0xB0 | c), 64, 0};
        api->send(o.h, up, 3);
      }
    }
    close(o);
    std::lock_guard<std::mutex> lk(mu);
    --outsRunning;
    done.notify_all();
  }
};

MidiIo::MidiIo(std::unique_ptr<MidiApi> api, LogFn log, MidiTimings t) : d_(std::make_shared<Impl>()) {
  d_->api = std::move(api);
  d_->log = std::move(log);
  d_->t = t;
  // detached for the same reason as AudioOut's thread: a driver that never returns must not keep the app from quitting
  std::thread([d = d_] { d->runPorts(); }).detach();
}

MidiIo::~MidiIo() { detach(); }

void MidiIo::attach(rig_engine *e) {
  d_->gate.open(e);
  std::lock_guard<std::mutex> lk(d_->mu);
  d_->attached = true;
  d_->cv.notify_all();
}

void MidiIo::detach() {
  d_->gate.shut();
  std::unique_lock<std::mutex> lk(d_->mu);
  d_->quit = true;
  d_->cv.notify_all();
  for (auto &[id, o] : d_->outs) o->wake.wake();
  if (!d_->done.wait_for(lk, std::chrono::milliseconds(d_->t.giveUp), [&] { return d_->inEnded && !d_->outsRunning; })) {
    d_->inEnded = true;
    d_->outsRunning = 0;
    lk.unlock();
    d_->say("MIDI: a driver doesn't close; leaving it.");
    d_->abandoned = true;
  }
}

void MidiIo::listen(const char *idsJson) {
  if (!idsJson) return;
  yyjson_doc *doc = yyjson_read(idsJson, std::char_traits<char>::length(idsJson), 0);
  yyjson_val *root = yyjson_doc_get_root(doc);
  if (yyjson_is_arr(root)) {
    std::set<std::string> want;
    std::size_t i, n;
    yyjson_val *v;
    yyjson_arr_foreach(root, i, n, v) if (yyjson_is_str(v)) want.insert(yyjson_get_str(v));
    std::lock_guard<std::mutex> lk(d_->mu);
    d_->wanted = std::move(want);
    d_->look = true;
    d_->cv.notify_all();
  }
  yyjson_doc_free(doc);
}

void MidiIo::send(const char *port, const std::uint8_t *bytes, std::size_t n, std::uint64_t ns) {
  if (!port || !bytes || !n || !d_->api) return;
  std::shared_ptr<Impl::Out> o;
  {
    std::lock_guard<std::mutex> lk(d_->mu);
    if (d_->quit) return;
    auto &x = d_->outs[port];
    if (!x) {
      if (std::none_of(d_->outPorts.begin(), d_->outPorts.end(), [&](const Impl::Port &p) { return p.id == port; })) {
        d_->outs.erase(port);
        return;
      }
      x = std::make_shared<Impl::Out>();
      x->id = port;
      ++d_->outsRunning;
      std::thread([d = d_, x] { d->runOut(*x); }).detach();
    }
    o = x;
    if (o->queue.size() >= 8192) return;
    // "Now" is a time too: behind what was due a moment ago and is still here, or a note's end would overtake the note
    o->queue.emplace(ns ? ns : nowNs(), std::vector<std::uint8_t>(bytes, bytes + n));
  }
  o->wake.wake();
}

std::string MidiIo::diagJson() {
  std::lock_guard<std::mutex> lk(d_->mu);
  rig::JsonOut j;
  j.begin().kv("driver", d_->api ? "WinMM" : "none").key("inputs").beginArray();
  for (const Impl::Port &p : d_->inPorts) {
    const auto it = d_->ins.find(p.id);
    const Impl::In *in = it == d_->ins.end() ? nullptr : &it->second;
    j.begin().kv("id", p.id).kv("name", p.name).kv("windowsName", p.info.name);
    j.kv("state", in && in->port && in->port->listening.load() ? std::string("open")
                  : in && !in->error.empty()                   ? in->error
                                                               : std::string("not used"));
    if (in && in->port) {
      j.kv("messages", static_cast<double>(in->port->messages.load()));
      j.kv("ignored", static_cast<double>(in->port->ignored.load()));
    }
    j.end();
  }
  j.endArray().key("outputs").beginArray();
  for (const Impl::Port &p : d_->outPorts) {
    const auto it = d_->outs.find(p.id);
    j.begin().kv("id", p.id).kv("name", p.name).kv("state", it == d_->outs.end() ? "not used" : it->second->busy ? "in use by another program" : "used").end();
  }
  j.endArray().kv("sent", static_cast<double>(d_->sent)).kv("droppedLate", static_cast<double>(d_->lateDropped));
  j.kv("sendError", d_->sendError).end();
  return j.take();
}

}  // namespace winio
