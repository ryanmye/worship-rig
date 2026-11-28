// KBD (D42) skeptic: randomized streams through the per-source note path (native/docs/reviews/kbd-skeptic.md).
//  - "any": every layer on Any. A model of controller.js (heldBySrc / heldCount / pedalBySrc, releaseSource, panic)
//    turns one random stream of several keyboards' notes and pedals into the calls the controller sent before KBD
//    (source-less, netted) and the calls it sends to a `noteSource` core (every source, with `from`). The two renders
//    must be memcmp-identical.
//  - "filtered": layer filters switched at random while notes are held, unplugs, panics, fades, mono and pedalHold
//    layers. Once every key and pedal is up, every probe voice must have had its note-off (or fade): no stuck note.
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

/** controller.js's note path, for both engines: `legacy` gets the netted source-less calls (pre-KBD), `src` gets
 *  every source's call with `from` (sourceMode()). Either may be null. */
struct Ctl {
  Eng *legacy = nullptr, *src = nullptr;
  std::map<std::string, std::set<int>> held;  // heldBySrc
  std::map<int, int> count;                   // heldCount
  std::map<std::string, bool> pedalBy;        // pedalBySrc (by port)
  std::set<std::string> pedalSent;            // KBD
  bool pedalDown = false;

  void on(const Src &s, int n, int vel, double t) {
    auto &set = held[s.key()];
    if (set.count(n)) return;  // duplicate from the same source
    set.insert(n);
    const int c = count[n]++;
    const std::string touch = s.port == "in-1" ? kTouch : "";
    if (src) src->call(playOn(n, vel, t, touch + s.from()));
    if (legacy && c == 0) legacy->call(playOn(n, vel, t, touch));
  }
  void off(const Src &s, int n, double t) {
    auto it = held.find(s.key());
    if (it == held.end() || !it->second.count(n)) return;
    it->second.erase(n);
    const int c = --count[n];
    if (c <= 0) count.erase(n);
    if (src) src->call(playOff(n, t, s.from()));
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
      }
      for (auto it = pedalSent.begin(); it != pedalSent.end();) {
        if (pedalBy.count(*it)) {
          ++it;
          continue;
        }
        const std::string p = *it;
        it = pedalSent.erase(it);
        src->call(playPedal(false, t, portFrom(p)));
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
  }
  static std::string portFrom(const std::string &p) {
    for (const Src &s : kSrcs)
      if (s.port == p) return s.from(false);
    return "";
  }
  /** releaseSource(inputId): every channel's notes, then its pedal. */
  void unplug(const std::string &port, double t) {
    for (auto &[k, set] : held) {
      if (k.rfind(port + ":", 0) != 0) continue;
      const Src *s = nullptr;
      for (const Src &x : kSrcs)
        if (x.key() == k) s = &x;
      for (int n : std::vector<int>(set.begin(), set.end())) off(*s, n, t);
    }
    if (pedalBy.erase(port)) updatePedal(t);
  }
  void panic(double t) {
    const std::string m = R"({"v":1,"op":"play","e":"panic","when":)" + Eng::num(t) + "}";
    if (src) src->call(m);
    if (legacy) legacy->call(m);
    held.clear();
    count.clear();
    pedalBy.clear();
    pedalSent.clear();
    pedalDown = false;
  }
  void fade(double t) {
    const std::string m = R"({"v":1,"op":"play","e":"fade","seconds":0.2,"when":)" + Eng::num(t) + "}";
    if (src) src->call(m);
    if (legacy) legacy->call(m);
  }
  void releaseAll(double t) {
    for (auto &[k, set] : held) {
      const Src *s = nullptr;
      for (const Src &x : kSrcs)
        if (x.key() == k) s = &x;
      for (int n : std::vector<int>(set.begin(), set.end())) off(*s, n, t);
    }
    for (auto &[p, d] : pedalBy) d = false;
    updatePedal(t);
  }
};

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
        else if (r < 95) c.pedal(s.port, U(0, 1) == 1, t);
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
}
