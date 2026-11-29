// KBD (D42) skeptic: randomized streams through the per-source note path (native/docs/reviews/kbd-skeptic.md).
//  - "any": every layer on Any. A model of controller.js (heldBySrc / heldCount / pedalBySrc, releaseSource, panic)
//    turns one random stream of several keyboards' notes and pedals into the calls the controller sent before KBD
//    (source-less, netted) and the calls it sends to a `noteSource` core (every source, with `from`). The two renders
//    must be memcmp-identical.
//  - "filtered": layer filters switched at random while notes are held, unplugs, panics, fades, mono and pedalHold
//    layers. Once every key and pedal is up, every probe voice must have had its note-off (or fade): no stuck note.
//  - KBD2 (D50): the pedal rule under filters. "one pedal": only the FP-10 sends CC64; the same stream into a routed
//    engine (a filter on an empty slot, every layer on Any) and an unrouted one gives the same probe log, frame for
//    frame: one pedal is the global pedal (option C). "two pedals": FP-10 -> layer 0, Keystation -> layer 1, each
//    with its own pedal; the routed engine's log per layer is the log of an engine that gets only that keyboard (two
//    separate rigs: option A). Both with unplugs mid-note (pedal down too) and panics; nothing left sounding. (No fades
//    there: fadeOutAll is the master's and the filtered path's own, see the cases.)
#include <algorithm>
#include <cstdlib>
#include <cstring>
#include <map>
#include <random>
#include <set>
#include <string>
#include <vector>

#include "model/perform.h"
#include "test_model_util.h"
#include "test_perform_probe.h"

using t13::Eng;
using t13::patch;
using t13::slot;

namespace {

struct Src {
  std::string port, kb;
  int ch;  // 1..16, 0 = none
  std::string key() const { return port + ":" + std::to_string(ch); }
  std::string from(bool withCh = true) const {
    std::string s = R"(,"from":{"port":")" + port + R"(","keyboard":")" + kb + "\"";
    if (withCh && ch) s += ",\"channel\":" + std::to_string(ch);
    return s + "}";
  }
};

const std::vector<Src> kSrcs = {{"in-1", "FP-10", 1}, {"in-2", "Keystation 49", 1}, {"in-2", "Keystation 49", 2},
                                {"@kb", "@computer", 0}, {"@ui", "@computer", 0}};
const char *kTouch = R"(,"touch":{"shape":0.5,"min":0,"max":1})";  // the FP-10's own curve (v11-touch / TOUCH)

std::string playOn(int n, int vel, double t, const std::string &extra) {
  return R"({"v":1,"op":"play","e":"on","n":)" + std::to_string(n) + ",\"vel\":" + std::to_string(vel) +
         ",\"when\":" + Eng::num(t) + extra + "}";
}
std::string playOff(int n, double t, const std::string &extra) {
  return R"({"v":1,"op":"play","e":"off","n":)" + std::to_string(n) + ",\"when\":" + Eng::num(t) + extra + "}";
}
std::string playPedal(bool d, double t, const std::string &extra) {
  return std::string(R"({"v":1,"op":"play","e":"pedal","down":)") + (d ? "true" : "false") + ",\"when\":" +
         Eng::num(t) + extra + "}";
}

/** kbd3-skeptic: a reference model of D50 and its KBD3 amendment for poly layers under filters, written from the
 *  rule's words (DECISIONS D50), not from perform.cpp. A voice is (layer, note). It sounds while a source that
 *  struck or joined it still holds its key, or while a pedal "token" is on it. A source letting go of the voice
 *  leaves a token if that source's D50 pedal is down at that moment: its keyboard's own pedal (any input with that
 *  name) once the keyboard has sent a pedal message, else "any pedal" ('*'). A token goes when its pedal goes up
 *  (a keyboard's: no input with that name down; '*': no input down). A press on a voice that no key holds re-strikes
 *  it (fade + new voice, no tokens); a press on a held voice joins it. A layer with sustain off ignores tokens. It
 *  gets the calls the controller model sends, and predicts the probe's N / F / D per call. */
struct Ref {
  struct Layer {
    std::string kb;
    int ch = 0;
    bool sustain = true;
  };
  struct Voice {
    std::set<std::string> holders, tokens;
  };
  std::vector<Layer> layers;
  std::map<std::pair<int, int>, Voice> v;
  std::map<std::string, bool> down;          // port -> its pedal
  std::map<std::string, std::string> name;   // port -> keyboard name
  std::set<std::string> known;               // keyboards that have sent a pedal message
  std::vector<std::string> out;              // the probe calls expected so far for the current event
  static bool every(const Src &s) { return s.port == "@kb" || s.port == "@ui"; }
  bool accepts(const Layer &l, const Src &s) const {
    return every(s) || ((l.kb.empty() || l.kb == s.kb) && (l.ch == 0 || l.ch == s.ch));
  }
  bool kbDown(const std::string &kb) const {
    for (auto &[p, d] : down)
      if (d && name.at(p) == kb) return true;
    return false;
  }
  bool anyDown() const {
    for (auto &[p, d] : down)
      if (d) return true;
    return false;
  }
  void emit(char op, int layer, int n) { out.push_back(op + std::to_string(layer) + ":" + std::to_string(n)); }
  void on(const Src &s, int n) {
    for (int i = 0; i < static_cast<int>(layers.size()); ++i) {
      if (!accepts(layers[static_cast<std::size_t>(i)], s)) continue;
      auto it = v.find({i, n});
      if (it != v.end() && !it->second.holders.empty()) {
        it->second.holders.insert(s.key());
        continue;
      }
      if (it != v.end()) emit('D', i, n);
      emit('N', i, n);
      v[{i, n}] = Voice{{s.key()}, {}};
    }
  }
  void off(const Src &s, int n) {
    const std::string tok = known.count(s.kb) ? s.kb : std::string("*");
    const bool pd = tok == "*" ? anyDown() : kbDown(s.kb);
    for (auto it = v.begin(); it != v.end();) {
      Voice &x = it->second;
      if (it->first.second != n || !x.holders.erase(s.key())) {
        ++it;
        continue;
      }
      if (pd) x.tokens.insert(tok);
      if (x.holders.empty() && (x.tokens.empty() || !layers[static_cast<std::size_t>(it->first.first)].sustain)) {
        emit('F', it->first.first, n);
        it = v.erase(it);
      } else {
        ++it;
      }
    }
  }
  void pedal(const Src &s, bool d) {
    name[s.port] = s.kb;
    known.insert(s.kb);
    if (down[s.port] == d) return;
    down[s.port] = d;
    if (d) return;
    const bool kbUp = !kbDown(s.kb), allUp = !anyDown();
    for (auto it = v.begin(); it != v.end();) {
      Voice &x = it->second;
      if (kbUp) x.tokens.erase(s.kb);
      if (allUp) x.tokens.erase("*");
      if (x.holders.empty() && x.tokens.empty()) {
        emit('F', it->first.first, it->first.second);
        it = v.erase(it);
      } else {
        ++it;
      }
    }
  }
  void panic() {
    v.clear();
    for (auto &[p, d] : down) d = false;
  }
};

/** controller.js's note path, for both engines: `legacy` gets the netted source-less calls (pre-KBD), `src` gets
 *  every source's call with `from` (sourceMode()). Either may be null. kbd3-skeptic: `table` = the sources (ports)
 *  it knows; `ref` (may be null) gets the same calls as `src`. */
struct Ctl {
  Eng *legacy = nullptr, *src = nullptr;
  const std::vector<Src> *table = &kSrcs;
  Ref *ref = nullptr;
  std::map<std::string, std::set<int>> held;  // heldBySrc
  std::map<int, int> count;                   // heldCount
  std::map<std::string, bool> pedalBy;        // pedalBySrc (by port)
  std::set<std::string> pedalSent;            // KBD
  std::set<std::string> heard;                // KBD2 (D50): MIDI inputs whose first CC64 the engine has had
  bool pedalDown = false;

  void on(const Src &s, int n, int vel, double t) {
    auto &set = held[s.key()];
    if (set.count(n)) return;  // duplicate from the same source
    set.insert(n);
    const int c = count[n]++;
    const std::string touch = s.port == "in-1" ? kTouch : "";
    if (src) src->call(playOn(n, vel, t, touch + s.from()));
    if (ref) ref->on(s, n);
    if (legacy && c == 0) legacy->call(playOn(n, vel, t, touch));
  }
  void off(const Src &s, int n, double t) {
    auto it = held.find(s.key());
    if (it == held.end() || !it->second.count(n)) return;
    it->second.erase(n);
    const int c = --count[n];
    if (c <= 0) count.erase(n);
    if (src) src->call(playOff(n, t, s.from()));
    if (ref) ref->off(s, n);
    if (legacy && c <= 0) legacy->call(playOff(n, t, ""));
  }
  void updatePedal(double t) {
    bool any = false;
    for (auto &[p, d] : pedalBy) any = any || d;
    if (src) {
      for (auto &[p, d] : pedalBy) {
        if (d == (pedalSent.count(p) != 0)) continue;
        if (d) pedalSent.insert(p);
        else pedalSent.erase(p);
        src->call(playPedal(d, t, portFrom(p)));
        if (ref) ref->pedal(srcOf(p), d);
      }
      for (auto it = pedalSent.begin(); it != pedalSent.end();) {
        if (pedalBy.count(*it)) {
          ++it;
          continue;
        }
        const std::string p = *it;
        it = pedalSent.erase(it);
        src->call(playPedal(false, t, portFrom(p)));
        if (ref) ref->pedal(srcOf(p), false);
      }
    }
    if (any != pedalDown) {
      pedalDown = any;
      if (legacy) legacy->call(playPedal(any, t, ""));
    }
  }
  void pedal(const std::string &port, bool d, double t) {
    pedalBy[port] = d;
    updatePedal(t);
    // KBD2 (D50): controller.js cc 64 sends a MIDI keyboard's first CC64 even when it changes nothing (an "up")
    if (src && port[0] != '@' && heard.insert(port).second && !pedalSent.count(port)) {
      src->call(playPedal(false, t, portFrom(port)));
      if (ref) ref->pedal(srcOf(port), false);
    }
  }
  std::string portFrom(const std::string &p) const {
    for (const Src &s : *table)
      if (s.port == p) return s.from(false);
    return "";
  }
  const Src &srcOf(const std::string &p) const {
    for (const Src &s : *table)
      if (s.port == p) return s;
    return table->front();
  }
  /** releaseSource(inputId): every channel's notes, then its pedal. */
  void unplug(const std::string &port, double t) {
    for (auto &[k, set] : held) {
      if (k.rfind(port + ":", 0) != 0) continue;
      const Src *s = nullptr;
      for (const Src &x : *table)
        if (x.key() == k) s = &x;
      for (int n : std::vector<int>(set.begin(), set.end())) off(*s, n, t);
    }
    if (pedalBy.erase(port)) updatePedal(t);
  }
  void panic(double t) {
    const std::string m = R"({"v":1,"op":"play","e":"panic","when":)" + Eng::num(t) + "}";
    if (src) src->call(m);
    if (legacy) legacy->call(m);
    if (ref) ref->panic();
    held.clear();
    count.clear();
    pedalBy.clear();
    pedalSent.clear();
    pedalDown = false;  // (heard stays: the engine keeps which keyboards have a pedal)
  }
  void fade(double t) {
    const std::string m = R"({"v":1,"op":"play","e":"fade","seconds":0.2,"when":)" + Eng::num(t) + "}";
    if (src) src->call(m);
    if (legacy) legacy->call(m);
  }
  void releaseAll(double t) {
    for (auto &[k, set] : held) {
      const Src *s = nullptr;
      for (const Src &x : *table)
        if (x.key() == k) s = &x;
      for (int n : std::vector<int>(set.begin(), set.end())) off(*s, n, t);
    }
    for (auto &[p, d] : pedalBy) d = false;
    updatePedal(t);
  }
};

/** KBD2: one generated event, replayed into several engines (the probe log is global: one engine at a time). */
struct Ev {
  enum Kind { On, Off, Pedal, Unplug, Fade, Panic } kind;
  std::size_t src;
  int n, vel;
  bool down;
  double t;
};
/** A random stream over the sources `srcs` (indexes into kSrcs); pedals only from the ports in `pedals`. */
std::vector<Ev> stream(unsigned seed, const std::vector<std::size_t> &srcs, const std::set<std::string> &pedals,
                       double until, bool fades = true) {
  std::mt19937 rng(seed);
  auto U = [&](int lo, int hi) { return std::uniform_int_distribution<int>(lo, hi)(rng); };
  std::vector<Ev> out;
  // every keyboard with a pedal reports it at rest first ("up"; the controller sends a first CC64 as it comes)
  for (std::size_t s : srcs)
    if (pedals.count(kSrcs[s].port) && kSrcs[s].ch <= 1) out.push_back({Ev::Pedal, s, 0, 0, false, 0.03});
  for (double t = 0.05; t < until; t += 0.002 + 0.001 * U(0, 20)) {
    const std::size_t s = srcs[static_cast<std::size_t>(U(0, static_cast<int>(srcs.size()) - 1))];
    const int r = U(0, 199), n = 50 + U(0, 12);
    if (r < 80) out.push_back({Ev::On, s, n, U(1, 127), false, t});
    else if (r < 160) out.push_back({Ev::Off, s, n, 0, false, t});
    else if (r < 190) {
      if (pedals.count(kSrcs[s].port)) out.push_back({Ev::Pedal, s, 0, 0, U(0, 2) != 0, t});
    } else if (r < 196) out.push_back({Ev::Unplug, s, 0, 0, false, t});
    else if (r < 198) {
      if (fades) out.push_back({Ev::Fade, s, 0, 0, false, t});
    }
    else if (r < 199) out.push_back({Ev::Panic, s, 0, 0, false, t});
  }
  return out;
}
/** Replay `evs` into `e` through the controller model (only the events `keep(src, kind)` accepts), release every key
 *  and pedal at the end, render on; returns the probe log (op, layer, note, note2, frame, level, velocity). */
template <class Keep>
std::vector<t14::Call> replay(Eng &e, const std::vector<Ev> &evs, Keep keep) {
  t14::clear();
  Ctl c;
  c.src = &e;
  double t = 0.05;
  for (const Ev &x : evs) {
    t = x.t;
    e.until(t - 0.004);
    const Src &s = kSrcs[x.src];
    const bool mine = keep(s, x.kind);
    switch (x.kind) {
      case Ev::On:
        if (mine) c.on(s, x.n, x.vel, t);
        break;
      case Ev::Off:
        if (mine) c.off(s, x.n, t);
        break;
      case Ev::Pedal:
        if (mine) c.pedal(s.port, x.down, t);
        break;
      case Ev::Unplug:
        if (mine) c.unplug(s.port, t);
        break;
      case Ev::Fade:
        c.fade(t);
        break;
      case Ev::Panic:
        c.panic(t);
        break;
    }
  }
  c.releaseAll(t);
  e.until(t + 1.0);
  rig::Perform &p = e.model().perform();
  CHECK(p.held().empty());
  CHECK(p.soundingCount() == 0);
  CHECK(p.pedaledCount() == 0);
  CHECK_FALSE(p.pedal());
  return t14::calls();
}
std::string callsText(const std::vector<t14::Call> &v, int channel = -1) {
  std::string s;
  for (const auto &c : v) {
    if (channel >= 0 && c.channel != channel) continue;
    s += c.op;
    s += std::to_string(c.channel) + ":" + std::to_string(c.note) + ">" + std::to_string(c.note2) + "@" +
         std::to_string(c.frame) + "/" + Eng::num(c.a) + "/" + std::to_string(c.vel) + " ";
  }
  return s;
}
/** Voices left without a note-off in a probe log (N starts, F / D end, L moves the mono line, A / K end all). */
std::string leftSounding(const std::vector<t14::Call> &v) {
  std::map<int, std::set<int>> on;
  for (const auto &x : v) {
    std::set<int> &s = on[x.channel];
    if (x.op == 'N') s.insert(x.note);
    else if (x.op == 'F' || x.op == 'D') s.erase(x.note);
    else if (x.op == 'L') {
      s.erase(x.note);
      s.insert(x.note2);
    } else if (x.op == 'A' || x.op == 'K') s.clear();
  }
  std::string left;
  for (auto &[ch, s] : on)
    for (int x : s) left += std::to_string(x) + "@" + std::to_string(ch) + " ";
  return left;
}

/** Render both engines up to just before `t`, so timers (pedalHold, fadeOutAll) interleave with the calls. */
void advance(Eng *a, Eng *b, double t) {
  if (a) a->until(t - 0.004);
  if (b) b->until(t - 0.004);
}

}  // namespace

TEST_SUITE("kbd-fuzz") {
  TEST_CASE("every layer on Any: random multi-keyboard streams render bit for bit the pre-KBD netted calls") {
    const std::string P = patch({
        slot("synth", "warm-pad", 0.5, R"("lowNote":0,"highNote":127,"mono":"off")"),
        slot("organ", "gospel", 0.5, R"("lowNote":0,"highNote":127,"mono":"lowest")"),
        slot("synth", "soft-keys", 0.5, R"("lowNote":0,"highNote":59,"mono":"off","pedalHold":0.25)"),
        slot("synth", "pluck", 0.5, R"("lowNote":60,"highNote":127,"mono":"off","sustain":false)"),
    });
    for (unsigned seed = 1; seed <= 6; ++seed) {
      CAPTURE(seed);
      Eng a, b;
      REQUIRE(a.use(P));
      REQUIRE(b.use(P));
      Ctl c;
      c.legacy = &a;
      c.src = &b;
      std::mt19937 rng(seed);
      auto U = [&](int lo, int hi) { return std::uniform_int_distribution<int>(lo, hi)(rng); };
      double t = 0.05;
      int events = 0;
      for (; t < 4.0; t += 0.002 + 0.001 * U(0, 25)) {
        advance(&a, &b, t);
        const Src &s = kSrcs[static_cast<std::size_t>(U(0, static_cast<int>(kSrcs.size()) - 1))];
        const int r = U(0, 99);
        const int n = 48 + U(0, 18);  // a narrow range, so sources share notes often
        if (r < 42) c.on(s, n, U(1, 127), t);
        else if (r < 84) c.off(s, n, t);
        else if (r < 95) c.pedal(s.port, U(0, 1) == 1, t);  // incl. "up" while up (D50: a first CC64 is sent)
        else if (r < 98) c.unplug(s.port, t);
        else if (r < 99) c.fade(t);
        else if (seed % 2) c.panic(t);
        ++events;
      }
      c.releaseAll(t);
      a.until(t + 2.0);
      b.until(t + 2.0);
      CHECK(events > 200);
      REQUIRE(a.L.size() == b.L.size());
      CHECK(t13::rms(a.L, 0.1, t) > 1e-4);
      CHECK(std::memcmp(a.L.data(), b.L.data(), a.L.size() * sizeof(float)) == 0);
      CHECK(std::memcmp(a.R.data(), b.R.data(), a.R.size() * sizeof(float)) == 0);
      rig::Perform &pb = b.model().perform();
      CHECK(pb.held().empty());
      CHECK(pb.soundingCount() == 0);
      CHECK(pb.pedaledCount() == 0);
      CHECK_FALSE(pb.pedal());
      for (int k = 0; k < 128; ++k) CHECK(pb.sourcesHolding(k) == 0);
    }
  }

  TEST_CASE("filters switched at random with notes held: no probe voice is left without its note-off") {
    auto probe = [](const std::string &extra) { return slot("t14probe", "p", 1, extra); };
    const std::string P = patch({
        probe(R"("lowNote":0,"highNote":127,"mono":"off")"),
        probe(R"("lowNote":0,"highNote":127,"mono":"off","pedalHold":0.15)"),
        probe(R"("lowNote":0,"highNote":127,"mono":"off","sustain":false)"),
        probe(R"("lowNote":0,"highNote":127,"mono":"off")"),
        probe(R"("lowNote":0,"highNote":127,"mono":"lowest")"),
    });
    const std::vector<std::string> configs = {
        "[]",
        R"([{"keyboard":"FP-10"},{"keyboard":"Keystation 49"},{"channel":2},null,null])",
        R"([{"keyboard":"FP-10"},null,null,{"keyboard":"Keystation 49"},{"keyboard":"FP-10"}])",
        R"([{"keyboard":"FP-10","channel":1},{"channel":2},null,null,{"keyboard":"Keystation 49"}])",
        R"([{"keyboard":"Nord"},null,null,null,null])",  // a name nobody plays: that layer is silent
    };
    for (unsigned seed = 11; seed <= 22; ++seed) {
      CAPTURE(seed);
      Eng b;
      REQUIRE(b.use(P));
      b.until(0.01);
      t14::clear();
      Ctl c;
      c.src = &b;
      std::mt19937 rng(seed);
      auto U = [&](int lo, int hi) { return std::uniform_int_distribution<int>(lo, hi)(rng); };
      std::size_t cfg = static_cast<std::size_t>(U(0, static_cast<int>(configs.size()) - 1));
      b.call(R"({"v":1,"id":40,"op":"song","inputs":)" + configs[cfg] + "}");
      double t = 0.05;
      for (; t < 3.0; t += 0.002 + 0.001 * U(0, 20)) {
        advance(nullptr, &b, t);
        const Src &s = kSrcs[static_cast<std::size_t>(U(0, static_cast<int>(kSrcs.size()) - 1))];
        const int r = U(0, 199);
        const int n = 50 + U(0, 12);
        if (r < 80) c.on(s, n, U(1, 127), t);
        else if (r < 160) c.off(s, n, t);
        else if (r < 186) c.pedal(s.port, U(0, 1) == 1, t);
        else if (r < 192) {
          cfg = static_cast<std::size_t>(U(0, static_cast<int>(configs.size()) - 1));
          b.call(R"({"v":1,"id":41,"op":"song","inputs":)" + configs[cfg] + ",\"when\":" + Eng::num(t) + "}");
        } else if (r < 196) c.unplug(s.port, t);
        else if (r < 198) c.fade(t);
        else if (r < 199) c.panic(t);
        else b.call(R"({"v":1,"id":42,"op":"play","e":"on","n":)" + std::to_string(n) +
                    R"(,"vel":90,"from":{"port":"in-1","keyboard":"FP-10","channel":1}})");  // a lost step
      }
      c.releaseAll(t);
      // the lost-step note-on above may hold a note the model doesn't know: let it go as the controller would
      for (int k = 0; k < 128; ++k) b.call(playOff(k, t, kSrcs[0].from()));
      b.until(t + 1.0);
      rig::Perform &p = b.model().perform();
      CHECK(p.held().empty());
      CHECK(p.soundingCount() == 0);
      CHECK(p.pedaledCount() == 0);
      CHECK_FALSE(p.pedal());
      // replay the probe log per layer: N starts a voice, F / D end it, L moves the mono line, A / K end all
      std::map<int, std::set<int>> on;
      int doubles = 0;
      for (const auto &x : t14::calls()) {
        std::set<int> &v = on[x.channel];
        switch (x.op) {
          case 'N':
            if (!v.insert(x.note).second) ++doubles;
            break;
          case 'F':
          case 'D':
            v.erase(x.note);
            break;
          case 'L':
            v.erase(x.note);
            v.insert(x.note2);
            break;
          case 'A':
          case 'K':
            v.clear();
            break;
          default:
            break;
        }
      }
      std::string left;
      for (auto &[ch, v] : on)
        for (int x : v) left += std::to_string(x) + "@" + std::to_string(ch) + " ";
      CHECK_MESSAGE(left.empty(), "still sounding: " << left);
      CHECK(doubles == 0);
    }
  }

  TEST_CASE("D50 one pedal under filters: the same probe log as the global pedal, frame for frame") {
    auto probe = [](const std::string &extra) { return slot("t14probe", "p", 1, extra); };
    const std::string P = patch({
        probe(R"("lowNote":0,"highNote":127,"mono":"off")"),
        probe(R"("lowNote":0,"highNote":127,"mono":"off","pedalHold":0.15)"),
        probe(R"("lowNote":0,"highNote":127,"mono":"off","sustain":false)"),
        probe(R"("lowNote":0,"highNote":127,"mono":"lowest")"),
    });
    // every source; the FP-10 is the only keyboard with a pedal (the computer keys never press Space here)
    const std::vector<std::size_t> all = {0, 1, 2, 3, 4};
    for (unsigned seed = 31; seed <= 38; ++seed) {
      CAPTURE(seed);
      // no fades: KBD's filtered path un-fades the master on every press and starts a voice for a press after
      // fadeOutAll has cleared the voices while keys stayed held (the netted path sends no noteOn for a note another
      // source holds); that is the filter path's own rule, not the pedal's (fades stay in the no-stuck case above)
      const std::vector<Ev> evs = stream(seed, all, {"in-1"}, 4.0, false);
      auto every = [](const Src &, Ev::Kind) { return true; };
      Eng a, b;
      REQUIRE(a.use(P));
      REQUIRE(b.use(P));
      a.until(0.01);
      b.until(0.01);
      // b: routed (a filter on the empty slot 4: every layer still on Any), so the D50 rule decides each release
      b.call(R"({"v":1,"id":40,"op":"song","inputs":[null,null,null,null,{"keyboard":"Nord"}]})");
      REQUIRE(b.model().perform().routed());
      const std::vector<t14::Call> la = replay(a, evs, every), lb = replay(b, evs, every);
      CHECK(la.size() > 50);
      CHECK(callsText(la) == callsText(lb));
      CHECK_MESSAGE(leftSounding(lb).empty(), "still sounding: " << leftSounding(lb));
      CHECK(b.model().perform().pedalKnown("FP-10"));
      CHECK_FALSE(b.model().perform().pedalKnown("Keystation 49"));
    }
  }

  TEST_CASE("D50 two pedals under filters: each keyboard's layer sounds as if it were a rig of its own") {
    // both keyboards have reported their pedal (a first CC64) before they play: before that, D50 holds a keyboard's
    // notes under any pedal (the one-pedal case above)
    auto probe = [](const std::string &extra) { return slot("t14probe", "p", 1, extra); };
    const std::string L0 = probe(R"("lowNote":0,"highNote":127,"mono":"off","pedalHold":0.15)");
    const std::string L1 = probe(R"("lowNote":0,"highNote":127,"mono":"lowest")");
    const std::string L2 = probe(R"("lowNote":0,"highNote":127,"mono":"off")");
    // the FP-10 (in-1) and the Keystation (in-2, channels 1 and 2), each with its own pedal
    const std::vector<std::size_t> kb = {0, 1, 2};
    auto fp = [](const Src &s, Ev::Kind) { return s.port == "in-1"; };
    auto ks = [](const Src &s, Ev::Kind) { return s.port == "in-2"; };
    // the Keystation's channel 2 notes, with its pedal and its unplugs (they come from either channel's source)
    auto ks2 = [](const Src &s, Ev::Kind k) {
      return s.port == "in-2" && (s.ch == 2 || k == Ev::Pedal || k == Ev::Unplug);
    };
    for (unsigned seed = 51; seed <= 58; ++seed) {
      CAPTURE(seed);
      // no fades: fadeOutAll is the master's (a note from either keyboard un-fades it and cancels its all-notes-off,
      // audio.js), so two separate rigs differ there by design
      const std::vector<Ev> evs = stream(seed, kb, {"in-1", "in-2"}, 4.0, false);
      // the references are unrouted engines (no filter: today's path, one keyboard each)
      Eng r, ef, ek, ek2;
      REQUIRE(r.use(patch({L0, L1, L2})));
      REQUIRE(ef.use(patch({L0, "null", "null"})));
      REQUIRE(ek.use(patch({"null", L1, "null"})));
      REQUIRE(ek2.use(patch({"null", "null", L2})));
      for (Eng *x : {&r, &ef, &ek, &ek2}) x->until(0.01);
      // layer 0: the FP-10; layer 1: the Keystation (either channel); layer 2: the Keystation's channel 2 only
      r.call(R"({"v":1,"id":40,"op":"song","inputs":[{"keyboard":"FP-10"},{"keyboard":"Keystation 49"},)"
             R"({"keyboard":"Keystation 49","channel":2}]})");
      const std::vector<t14::Call> lr = replay(r, evs, [](const Src &, Ev::Kind) { return true; });
      const std::vector<t14::Call> lf = replay(ef, evs, fp);
      const std::vector<t14::Call> lk = replay(ek, evs, ks);
      const std::vector<t14::Call> lk2 = replay(ek2, evs, ks2);
      CHECK(lr.size() > 50);
      CHECK(!callsText(lr, 2).empty());
      CHECK(callsText(lr, 0) == callsText(lf, 0));
      CHECK(callsText(lr, 1) == callsText(lk, 1));
      CHECK(callsText(lr, 2) == callsText(lk2, 2));
      CHECK_MESSAGE(leftSounding(lr).empty(), "still sounding: " << leftSounding(lr));
    }
  }

  TEST_CASE("kbd3-skeptic: D50 + KBD3 against a reference model, 3 keyboards, a twin, the computer keys, random "
            "pedals, unplugs, panics, routed layer changes") {
    // seven sources: the FP-10, the Keystation (channels 1 and 2), a Nord, a second "FP-10" (one name: one pedal
    // group), the computer and the on-screen keys (they play every layer; their pedal group is '@computer')
    const std::vector<Src> srcs = {{"in-1", "FP-10", 1}, {"in-2", "Keystation 49", 1}, {"in-2", "Keystation 49", 2},
                                   {"in-3", "Nord", 1},  {"in-4", "FP-10", 1},          {"@kb", "@computer", 0},
                                   {"@ui", "@computer", 0}};
    const std::vector<std::string> ports = {"in-1", "in-2", "in-3", "in-4", "@kb", "@ui"};
    auto probe = [](const std::string &extra) { return slot("t14probe", "p", 1, extra); };
    const std::string P = patch({
        probe(R"("lowNote":0,"highNote":127,"mono":"off")"),
        probe(R"("lowNote":0,"highNote":127,"mono":"off")"),
        probe(R"("lowNote":0,"highNote":127,"mono":"off","sustain":false)"),
        probe(R"("lowNote":0,"highNote":127,"mono":"off")"),
        probe(R"("lowNote":0,"highNote":127,"mono":"off")"),
    });
    // every config has a filter (routed: the D50 rule decides every release); Any layers in each
    struct Cfg {
      std::string json;
      std::vector<std::pair<std::string, int>> in;
    };
    const std::vector<Cfg> cfgs = {
        {R"([null,null,null,{"keyboard":"FP-10"},{"keyboard":"Keystation 49","channel":2}])",
         {{"", 0}, {"", 0}, {"", 0}, {"FP-10", 0}, {"Keystation 49", 2}}},
        {R"([{"keyboard":"Nord"},null,null,{"channel":1},{"keyboard":"Keystation 49"}])",
         {{"Nord", 0}, {"", 0}, {"", 0}, {"", 1}, {"Keystation 49", 0}}},
        {R"([null,{"keyboard":"FP-10"},null,null,{"keyboard":"Nobody"}])",
         {{"", 0}, {"FP-10", 0}, {"", 0}, {"", 0}, {"Nobody", 0}}},
    };
    const char *env = std::getenv("KBD3_MODEL_SEEDS");
    const unsigned seeds = env ? static_cast<unsigned>(std::atoi(env)) : 24u;
    std::size_t compared = 0, held2 = 0;
    for (unsigned seed = 1; seed <= seeds; ++seed) {
      CAPTURE(seed);
      std::mt19937 rng(seed * 7919u + 3u);
      auto U = [&](int lo, int hi) { return std::uniform_int_distribution<int>(lo, hi)(rng); };
      // which inputs have a pedal this run (at least one; a pedal-less keyboard is held by any pedal)
      std::set<std::string> pedals;
      while (pedals.empty())
        for (const std::string &p : ports)
          if (U(0, 1)) pedals.insert(p);
      Eng e;
      REQUIRE(e.use(P));
      e.until(0.01);
      Ref ref;
      std::size_t cfg = static_cast<std::size_t>(U(0, static_cast<int>(cfgs.size()) - 1));
      auto setCfg = [&](double t) {
        e.call(R"({"v":1,"id":40,"op":"song","inputs":)" + cfgs[cfg].json + ",\"when\":" + Eng::num(t) + "}");
        ref.layers.clear();
        for (std::size_t i = 0; i < cfgs[cfg].in.size(); ++i)
          ref.layers.push_back({cfgs[cfg].in[i].first, cfgs[cfg].in[i].second, i != 2});
      };
      setCfg(0.02);
      REQUIRE(e.model().perform().routed());
      t14::clear();
      Ctl c;
      c.src = &e;
      c.table = &srcs;
      c.ref = &ref;
      std::vector<std::vector<std::string>> want;
      auto close = [&] {
        if (ref.out.empty()) return;
        std::sort(ref.out.begin(), ref.out.end());
        want.push_back(std::move(ref.out));
        ref.out.clear();
      };
      double t = 0.05;
      for (; t < 4.0; t += 0.002 + 0.001 * U(0, 20)) {
        e.until(t - 0.004);
        const Src &s = srcs[static_cast<std::size_t>(U(0, static_cast<int>(srcs.size()) - 1))];
        const int r = U(0, 199), n = 55 + U(0, 6);  // seven notes: sources share notes often
        if (r < 78) c.on(s, n, U(1, 127), t);
        else if (r < 150) c.off(s, n, t);
        else if (r < 188) {
          if (pedals.count(s.port)) c.pedal(s.port, U(0, 1) == 1, t);
        } else if (r < 193) {
          c.unplug(s.port, t);
        } else if (r < 197) {
          cfg = static_cast<std::size_t>(U(0, static_cast<int>(cfgs.size()) - 1));
          setCfg(t);
        } else if (r < 198) {
          c.panic(t);
        }
        for (auto &[k, x] : ref.v)
          if (x.holders.size() + x.tokens.size() >= 2) ++held2;
        close();
      }
      c.releaseAll(t);
      close();
      e.until(t + 0.5);
      // the probe's N / F / D, one group per call frame (each event has its own `when`)
      std::vector<std::vector<std::string>> got;
      std::int64_t frame = -1;
      for (const auto &x : t14::calls()) {
        if (x.op != 'N' && x.op != 'F' && x.op != 'D') continue;
        if (x.frame != frame || got.empty()) got.emplace_back();
        frame = x.frame;
        got.back().push_back(x.op + std::to_string(x.channel) + ":" + std::to_string(x.note));
      }
      for (auto &g : got) std::sort(g.begin(), g.end());
      std::size_t k = 0;
      while (k < want.size() && k < got.size() && want[k] == got[k]) ++k;
      auto text = [](const std::vector<std::vector<std::string>> &v, std::size_t k) {
        std::string s;
        for (std::size_t i = k; i < v.size() && i < k + 3; ++i) {
          s += "[";
          for (const auto &x : v[i]) s += x + " ";
          s += "] ";
        }
        return s;
      };
      CHECK_MESSAGE(k == want.size(), "first difference at group " << k << ": want " << text(want, k) << " got "
                                                                   << text(got, k));
      CHECK(want.size() == got.size());
      CHECK(ref.v.empty());
      rig::Perform &p = e.model().perform();
      CHECK(p.soundingCount() == 0);
      CHECK(p.pedaledCount() == 0);
      CHECK_FALSE(p.pedal());
      compared += want.size();
    }
    MESSAGE("kbd3-skeptic model: " << compared << " call groups compared; " << held2
                                   << " event-voices with two or more holders / pedals");
    CHECK(held2 > seeds * 20);
  }
}
