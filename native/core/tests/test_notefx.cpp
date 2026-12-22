// ARP (D76) unit.notefx: Easy Chord and the arpeggiator (model/notefx.{h,cpp}, Op::StepCut) through the bridge on an
// offline engine, observed by the probe instrument (test_perform_probe.h), which logs each note with its frame.
#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <map>
#include <random>
#include <set>
#include <string>
#include <vector>

#include "click/click_service.h"
#include "model/notefx.h"
#include "model/perform.h"
#include "model/piano_figure.h"
#include "test_model_util.h"
#include "test_perform_probe.h"

using t13::Eng;
using t13::patch;
using t13::slot;

namespace {

constexpr double kSR = t13::kSR;
constexpr double kGather = rig::NoteFx::kGather;

std::int64_t fr(double t) { return std::llround(t * kSR); }

/** The probe; an arpeggio plays exactly unless the slot names its Feel. */
std::string probe(const std::string &extra = "") {
  const bool exact = extra.find("\"arp\"") != std::string::npos && extra.find("arpFeel") == std::string::npos;
  return slot("t14probe", "p", 1, exact ? extra + ",\"arpFeel\":0" : extra);
}

struct P {
  Eng e;
  explicit P(const std::vector<std::string> &slots, const std::string &song = R"("tempo":120)") {
    REQUIRE(e.use(patch(slots)));
    this->song(song);
    e.until(0.01);
    t14::clear();
  }
  void song(const std::string &fields) { e.call(R"({"v":1,"op":"song","id":9,)" + fields + "}"); }
  void key(int pc, bool minor = false) {
    song(R"("key":{"pc":)" + std::to_string(pc) + R"(,"minor":)" + (minor ? "true" : "false") + "}");
  }
  void click(const char *action, double when) {
    e.call(std::string(R"({"v":1,"op":"click","id":8,"action":")") + action + R"(","when":)" + Eng::num(when) + "}");
  }
  void play(const std::string &what, double when) {
    e.call(R"({"v":1,"id":22,"op":"play","e":")" + what + R"(","when":)" + Eng::num(when) + "}");
  }
  void from(const char *ev, const char *port, int n, double when, int place = -1) {
    e.call(std::string(R"({"v":1,"id":23,"op":"play","e":")") + ev + R"(","vel":90,"n":)" + std::to_string(n) +
           R"(,"when":)" + Eng::num(when) + R"(,"from":{"port":")" + port + "\"" +
           (place >= 0 ? ",\"slot\":" + std::to_string(place) : "") + "}}");
  }
};

std::vector<int> notes(char op = 'N', int channel = -1) {
  std::vector<int> v;
  for (const auto &c : t14::callsOf(op, channel)) v.push_back(c.note);
  return v;
}
std::vector<std::int64_t> frames(char op = 'N', int channel = -1) {
  std::vector<std::int64_t> v;
  for (const auto &c : t14::callsOf(op, channel)) v.push_back(c.frame);
  return v;
}
using V = std::vector<int>;

V chord(int note, int pc, bool minor, int kind, bool bass) {
  int n[5];
  const int k = rig::NoteFx::chordNotes(note, pc, minor, kind, bass, n);
  return V(n, n + k);
}

/** Loudness (ITU-R BS.1770 K-weighting, both channels) of a 48 kHz stretch, LUFS, ungated. */
double loudness(const std::vector<std::vector<float>> &x, std::size_t a, std::size_t b) {
  double sum = 0;
  for (const auto &ch : x) {
    double z[4] = {};
    for (std::size_t i = a; i < b; ++i) {
      const double w = ch[i] - -1.69065929318241 * z[0] - 0.73248077421585 * z[1];
      const double y = 1.53512485958697 * w + -2.69169618940638 * z[0] + 1.19839281085285 * z[1];
      z[1] = z[0], z[0] = w;
      const double u = y - -1.99004745483398 * z[2] - 0.99007225036621 * z[3];
      const double v = u - 2 * z[2] + z[3];
      z[3] = z[2], z[2] = u;
      sum += v * v;
    }
  }
  return -0.691 + 10 * std::log10(sum / static_cast<double>(b - a) + 1e-20);
}

/** Notes sounding once the log is over (N and L up, F and D down, A and K all). */
std::set<int> ringing(int channel = -1) {
  std::set<int> s;
  for (const auto &c : t14::calls()) {
    if (channel >= 0 && c.channel != channel) continue;
    if (c.op == 'N') s.insert(c.note);
    if (c.op == 'L') s.erase(c.note), s.insert(c.note2);
    if (c.op == 'F' || c.op == 'D') s.erase(c.note);
    if (c.op == 'A' || c.op == 'K') s.clear();
  }
  return s;
}

/** Every step's frame is on the grid t0 + k * step (frames), k ascending. */
void onGrid(const std::vector<std::int64_t> &f, double t0, double step) {
  for (std::size_t i = 0; i < f.size(); ++i) {
    INFO("step ", i);
    CHECK(std::llabs(f[i] - fr(t0 + static_cast<double>(i) * step)) <= 1);  // (the rounding of a sum)
  }
}

}  // namespace

TEST_SUITE("notefx") {
  TEST_CASE("the chords: every scale key in C and in G minor, keys outside the scale, the kinds, the bass note") {
    // close, folded into G3..F#4, so neighbours share their notes' places
    CHECK(chord(60, 0, false, rig::kChordTriad, false) == V{55, 60, 64});  // C
    CHECK(chord(62, 0, false, rig::kChordTriad, false) == V{57, 62, 65});  // Dm
    CHECK(chord(64, 0, false, rig::kChordTriad, false) == V{55, 59, 64});  // Em
    CHECK(chord(65, 0, false, rig::kChordTriad, false) == V{57, 60, 65});  // F
    CHECK(chord(67, 0, false, rig::kChordTriad, false) == V{55, 59, 62});  // G
    CHECK(chord(69, 0, false, rig::kChordTriad, false) == V{57, 60, 64});  // Am
    CHECK(chord(71, 0, false, rig::kChordTriad, false) == V{59, 62, 65});  // Bdim
    CHECK(chord(72, 0, false, rig::kChordTriad, false) == V{67, 72, 76});  // an octave up
    for (int n : {61, 63, 66, 68, 70})  // outside: the scale note just below
      CHECK(chord(n, 0, false, rig::kChordTriad, true) == chord(n - 1, 0, false, rig::kChordTriad, true));
    CHECK(chord(67, 7, true, rig::kChordTriad, false) == V{62, 67, 70});   // Gm
    CHECK(chord(70, 7, true, rig::kChordTriad, false) == V{62, 65, 70});   // Bb
    CHECK(chord(74, 7, true, rig::kChordTriad, false) == V{62, 65, 69});   // Dm (the natural minor's fifth)
    CHECK(chord(60, 0, false, rig::kChordTriad, true) == V{48, 55, 60, 64});
    CHECK(chord(67, 0, false, rig::kChordTriad, true) == V{43, 55, 59, 62});
    CHECK(chord(60, 0, false, rig::kChordSus2, false) == V{55, 60, 62});
    CHECK(chord(60, 0, false, rig::kChordAdd9, false) == V{55, 60, 64, 74});
    CHECK(chord(65, 0, false, rig::kChordAdd9, false) == V{57, 60, 65, 67});
    CHECK(chord(60, 0, false, rig::kChordOpen, false) == V{55, 64, 72});
    for (int n : {64, 71}) {  // a second a semitone up would clash: a plain triad
      CHECK(chord(n, 0, false, rig::kChordSus2, false) == chord(n, 0, false, rig::kChordTriad, false));
      CHECK(chord(n, 0, false, rig::kChordAdd9, false) == chord(n, 0, false, rig::kChordTriad, false));
    }
    // every chord, key and kind: in the key, ascending, within its octave (and the bass, the ninth, the open third)
    for (int pc = 0; pc < 12; ++pc)
      for (int minor = 0; minor < 2; ++minor)
        for (int kind = 1; kind <= 4; ++kind)
          for (int n = 40; n < 90; ++n) {
            const V v = chord(n, pc, minor, kind, true);
            CHECK(std::is_sorted(v.begin(), v.end()));
            CHECK(std::adjacent_find(v.begin(), v.end()) == v.end());
            CHECK(v.back() - v.front() <= 34);
            for (int x : v) CHECK(rig::NoteFx::chordRoot(x, pc, minor) == x);
            CHECK((v.front() - rig::NoteFx::chordRoot(n, pc, minor)) % 12 == 0);
          }
  }

  TEST_CASE("off is today's notes: absent fields and fields at their defaults") {
    std::vector<std::string> logs;
    std::vector<std::vector<float>> audio;
    for (const char *extra :
         {"", R"("arp":"off","arpRate":"1/16","arpOctaves":3,"arpLength":0.3,"chord":"off","chordBass":true)"}) {
      P p({probe(extra), slot("test", "saw", 0.5, extra)});
      p.e.pedal(true, 0.05);
      p.e.on(60, 0.1);
      p.e.on(64, 0.13);
      p.e.off(60, 0.3);
      p.e.on(60, 0.4);
      p.click("start", 0.45);
      p.e.off(64, 0.5);
      p.e.off(60, 0.6);
      p.e.pedal(false, 0.8);
      p.e.until(1.5);
      std::string s;
      for (const auto &c : t14::calls())
        s += c.op + std::to_string(c.note) + "@" + std::to_string(c.frame) + ":" + Eng::num(c.a) + " ";
      logs.push_back(s);
      audio.push_back(p.e.L);
      CHECK(p.e.model().perform().noteFx().idle());
    }
    CHECK(logs[0].size() > 40);
    CHECK(logs[0] == logs[1]);
    REQUIRE(t13::rms(audio[0], 0.2, 0.4) > 0.001);
    CHECK(std::memcmp(audio[0].data(), audio[1].data(), audio[0].size() * sizeof(float)) == 0);
  }

  TEST_CASE("Easy Chord: one key, one chord in the key heard; the next replaces it, also over the pedal") {
    P p({probe(R"("chord":"triad")")});
    p.key(2);                    // hear D …
    p.song(R"("transpose":2)");  // … play C
    p.e.on(60, 0.1, 80);
    p.e.until(0.2);
    CHECK(notes() == V{57, 62, 66});  // D major
    for (const auto &c : t14::callsOf('N')) {
      CHECK(c.frame == fr(0.1));
      CHECK(c.vel == 80);
      CHECK(c.a == doctest::Approx(80 / 127.0));
    }
    t14::clear();
    p.e.on(65, 0.3);  // G over the held D: the D is struck again (as a re-struck pedaled note), A and F# go
    p.e.until(0.4);
    CHECK(notes() == V{59, 62, 67});
    CHECK(notes('F') == V{57, 66});
    CHECK(notes('D') == V{62});
    t14::clear();
    p.e.off(60, 0.45);  // the older key: nothing
    p.e.until(0.5);
    CHECK(t14::calls().empty());
    p.e.pedal(true, 0.55);
    p.e.off(65, 0.6);
    p.e.until(0.65);
    CHECK(notes('F').empty());  // the pedal has it
    p.e.on(67, 0.7);            // A: the pedal carries one chord to the next, not both
    p.e.off(67, 0.8);
    p.e.until(0.9);
    CHECK(ringing() == std::set<int>{57, 61, 64});
    p.e.pedal(false, 1.0);
    p.e.until(1.1);
    CHECK(ringing().empty());
    CHECK(p.e.model().perform().noteFx().idle());
  }

  TEST_CASE("Easy Chord: back to the key still held; octave and transpose of the place; the range is the key's") {
    P p({probe(R"("chord":"open","chordBass":true,"octave":1,"transpose":-2,"lowNote":60,"highNote":72)")});
    p.key(0);
    p.e.on(59, 0.05);  // outside the range
    p.e.on(60, 0.1);
    p.e.until(0.2);
    CHECK(notes() == V{58, 65, 74, 82});  // C3 G3 E4 C5, + 10; the bass is under the range
    p.e.on(62, 0.3);
    p.e.off(62, 0.4);
    p.e.until(0.5);
    CHECK(ringing() == std::set<int>{58, 65, 74, 82});
    p.e.off(60, 0.6);
    p.e.until(0.7);
    CHECK(ringing().empty());
  }

  TEST_CASE("Easy Chord on a Mono place plays the root, in the mono line") {
    P p({probe(R"("chord":"triad","mono":"lowest")")});
    p.key(0);
    p.e.on(61, 0.1);  // C#: C
    p.e.on(64, 0.2);
    p.e.off(61, 0.3);
    p.e.off(64, 0.4);
    p.e.until(0.5);
    CHECK(notes() == V{60});
    REQUIRE(t14::callsOf('L').size() == 1);  // the line goes on to the E
    CHECK(t14::callsOf('L')[0].note2 == 64);
    CHECK(ringing().empty());
  }

  TEST_CASE("Easy Chord is about as loud as the one key: piano, pads, strings and organ, every kind") {
    const struct {
      const char *type, *id;
    } sounds[] = {{"sampler", "salamander-piano"}, {"synth", "warm-pad"}, {"synth", "strings"}, {"synth", "glass-pad"},
                  {"organ", "gospel"}, {"sampler", "ep-rhodes"}};
    const int keys[] = {60, 62, 64, 65, 67, 69, 71};
    std::string table = "chord against the key alone, LU (mean of the seven scale keys; lowest and highest key)";
    auto each = [&](const char *type, const char *id, const std::string &extra) {
      Eng e(true, 48000, std::string(RIG_REPO_DIR) + "/app");
      REQUIRE(e.use(patch({slot(type, id, 1, extra)})));
      e.call(R"({"v":1,"op":"song","id":9,"key":{"pc":0,"minor":false}})");
      REQUIRE(rig_test_tap(e.e, "slot0.pan") == RIG_OK);
      e.render(12800, 128);
      std::vector<double> out;
      const std::size_t hold = 128 * 937, gap = 128 * 1500;  // 2.5 s and 4 s
      for (const int n : keys) {
        const double t = e.model().now();
        e.on(n, t, 90);
        const auto x = e.render(hold, 128);
        out.push_back(loudness(x, 0, hold));
        e.off(n, e.model().now());
        e.render(gap, 128);
      }
      return out;
    };
    for (const auto &q : sounds) {
      const std::vector<double> one = each(q.type, q.id, "");
      REQUIRE(one[0] > -70);
      for (const char *kind : {"triad", "sus2", "add9", "open"})
        for (const bool bass : {false, true}) {
          const std::vector<double> c = each(q.type, q.id, std::string(R"("chord":")") + kind + R"(","chordBass":)" +
                                                               (bass ? "true" : "false"));
          double mean = 0, lo = 99, hi = -99;
          for (std::size_t i = 0; i < c.size(); ++i) {
            const double d = c[i] - one[i];
            mean += d / static_cast<double>(c.size());
            lo = std::min(lo, d), hi = std::max(hi, d);
          }
          char b[128];
          std::snprintf(b, sizeof b, "\n  %-17s %-5s %-4s %5.1f  (%4.1f .. %4.1f)", q.id, kind, bass ? "bass" : "", mean, lo,
                        hi);
          table += b;
          INFO(std::string(b));
          CHECK(std::fabs(mean) <= 1.0);
        }
    }
    MESSAGE(table);
  }

  TEST_CASE("the arpeggiator: every step on its frame, in each order, over the octaves; its length") {
    struct Row {
      const char *extra;
      double step;
      V want;
    };
    const Row rows[] = {
        {R"("arp":"up")", 0.25, {60, 64, 67, 60, 64, 67, 60}},
        {R"("arp":"down","arpRate":"1/4")", 0.5, {67, 64, 60, 67}},
        {R"("arp":"updown","arpRate":"1/16")", 0.125, {60, 64, 67, 64, 60, 64, 67, 64, 60}},
        {R"("arp":"played","arpRate":"1/8t")", 1.0 / 6, {64, 60, 67, 64, 60, 67}},
        {R"("arp":"up","arpRate":"1/8d","arpOctaves":2)", 0.375, {60, 64, 67, 72, 76}},
        {R"("arp":"down","arpOctaves":3,"arpRate":"1/16","arpLength":1)", 0.125, {91, 88, 84, 79, 76, 72, 67, 64, 60, 91}},
    };
    for (const Row &r : rows) {
      INFO(std::string(r.extra));
      P p({probe(r.extra)});
      const double at = 0.1 + 37 / kSR;  // inside a quantum
      p.e.on(64, at);
      p.e.on(60, at + 0.004);  // fingers land one after another
      p.e.on(67, at + 0.009);
      const long before = rigtest::g_rtAllocs;
      p.e.until(1.95);
      CHECK(rigtest::g_rtAllocs == before);
      V got = notes();
      REQUIRE(got.size() >= r.want.size());
      got.resize(r.want.size());
      CHECK(got == r.want);
      onGrid(frames(), at + kGather, r.step);
      const double len = std::strstr(r.extra, "arpLength") ? 1.0 : 0.8;
      onGrid(frames('F'), at + kGather + len * r.step, r.step);
    }
  }

  TEST_CASE("random: only the held notes, never one twice in a row, the same render every time") {
    V first;
    for (int run = 0; run < 2; ++run) {
      P p({probe(R"("arp":"random","arpRate":"1/16","arpOctaves":2)")});
      for (int n : {60, 63, 67}) p.e.on(n, 0.1);
      p.e.until(6);
      const V got = notes();
      REQUIRE(got.size() > 40);
      const std::set<int> seen(got.begin(), got.end());
      CHECK(seen == std::set<int>{60, 63, 67, 72, 75, 79});
      CHECK(std::adjacent_find(got.begin(), got.end()) == got.end());
      if (run) CHECK(got == first);
      first = got;
    }
  }

  TEST_CASE("keys: a new one joins, one let go leaves, the last one stops it at once, a key alone repeats") {
    P p({probe(R"("arp":"up")")});
    p.e.on(60, 0.1);
    p.e.on(64, 0.4);  // after the steps at .115 and .365
    p.e.off(60, 0.9);
    p.e.off(64, 1.4);  // while the step of 1.365 sounds
    p.e.until(3);
    CHECK(notes() == V{60, 60, 60, 64, 64, 64});
    onGrid(frames(), 0.1 + kGather, 0.25);
    CHECK(frames('F').back() == fr(1.4));
    CHECK(ringing().empty());
    CHECK(p.e.model().perform().noteFx().idle());
    // the next key starts at once, in its own time
    t14::clear();
    p.e.on(62, 3.33);
    p.e.until(3.7);
    onGrid(frames(), 3.33 + kGather, 0.25);
  }

  TEST_CASE("the pedal keeps it going; the next chord takes over without piling up; pedal hold; pedal off") {
    P p({probe(R"("arp":"up")"), probe(R"("arp":"up","sustain":false)"), probe(R"("arp":"up","pedalHold":2)")});
    p.e.pedal(true, 0.05);
    for (int n : {60, 64}) p.e.on(n, 0.1);
    for (int n : {60, 64}) p.e.off(n, 0.3);
    p.e.until(1);
    CHECK(notes('N', 0) == V{60, 64, 60, 64});
    CHECK(notes('N', 1) == V{60});  // this place ignores the pedal
    t14::clear();
    p.e.on(65, 1.05);
    p.e.on(69, 1.06);
    p.e.off(65, 1.2);
    p.e.off(69, 1.2);
    p.e.until(2);
    CHECK(notes('N', 0) == V{65, 69, 65, 69});  // no C or E any more, from the bottom, on the steps it had
    onGrid(frames('N', 0), 0.1 + kGather + 4 * 0.25, 0.25);
    t14::clear();
    p.e.until(5);
    CHECK(notes('N', 0).size() == 12);
    for (std::int64_t f : frames('N', 2)) CHECK(f <= fr(3.2));  // 2 s under the pedal
    CHECK(notes('N', 2).size() == 5);
    t14::clear();
    p.e.pedal(false, 5.1);
    p.e.until(6);
    for (std::int64_t f : frames('N')) CHECK(f < fr(5.1));
    CHECK(ringing().empty());
    CHECK(p.e.model().perform().noteFx().idle());
  }

  TEST_CASE("with the click: the steps are the click's own beats, also from a key a little early or late") {
    for (double press : {1.02, 1.045, 1.06, 1.1, 1.2}) {
      INFO("press ", press);
      P p({probe(R"("arp":"up","arpRate":"1/4")"), probe(R"("arp":"up","arpRate":"1/8")")});
      std::vector<std::int64_t> ticks;
      dynamic_cast<rig::ClickServiceImpl *>(p.e.model().service<rig::ClickService>())
          ->setTickObserver([&](double t, rig::click::TickKind) { ticks.push_back(fr(t)); });
      p.click("start", 0.05);  // beats at .05? (60 ms after now at the least)
      p.e.until(1.0);
      p.e.on(60, press);
      p.e.until(4);
      REQUIRE(ticks.size() >= 7);
      const auto f = frames('N', 0), g = frames('N', 1);
      REQUIRE(f.size() >= 5);
      // the first plays at the key, or on the beat when that is at most 30 ms off; all the others on beats
      CHECK(f[0] >= fr(press));
      CHECK(f[0] <= fr(press + 0.03));
      for (std::size_t i = 1; i < f.size(); ++i) {
        CHECK(std::find(ticks.begin(), ticks.end(), f[i]) != ticks.end());
        CHECK(f[i] - f[i - 1] >= fr(0.25));  // no flam
        CHECK(std::find(g.begin(), g.end(), f[i]) != g.end());  // two places, one time
      }
    }
  }

  TEST_CASE("the click starts and stops under a running arpeggio: it joins, and goes on in the same time") {
    P p({probe(R"("arp":"up","arpRate":"1/4")")});
    p.e.on(60, 0.1);
    p.e.until(1.3);
    std::vector<std::int64_t> ticks;
    dynamic_cast<rig::ClickServiceImpl *>(p.e.model().service<rig::ClickService>())
        ->setTickObserver([&](double t, rig::click::TickKind) { ticks.push_back(fr(t)); });
    p.click("start", 1.35);
    p.e.until(3.2);
    for (std::int64_t f : frames())
      if (f > fr(1.4)) CHECK(std::find(ticks.begin(), ticks.end(), f) != ticks.end());
    p.click("stop", 3.2);
    p.e.until(6);
    const auto f = frames();
    REQUIRE(f.size() >= 10);
    for (std::size_t i = 4; i < f.size(); ++i) CHECK(std::llabs(f[i] - f[i - 1] - fr(0.5)) <= 1);
  }

  TEST_CASE("the tempo changes: without the click from that moment on, with it where the click changes") {
    P p({probe(R"("arp":"up","arpRate":"1/4")")});
    p.e.on(60, 0.1);
    p.e.until(1.3);  // steps at .115 .615 1.115; 1.615 is half a beat and a bit away
    const double now = p.e.model().now();
    p.song(R"("tempo":60)");
    p.e.until(5);
    const double left = (1.615 - now) * 2;
    const auto f = frames();
    REQUIRE(f.size() >= 6);
    CHECK(f[2] == fr(1.115));
    for (std::size_t i = 3; i < f.size(); ++i) CHECK(std::llabs(f[i] - fr(now + left + static_cast<double>(i - 3))) <= 1);

    P q({probe(R"("arp":"up","arpRate":"1/8")")});
    std::vector<std::int64_t> ticks;
    dynamic_cast<rig::ClickServiceImpl *>(q.e.model().service<rig::ClickService>())
        ->setTickObserver([&](double t, rig::click::TickKind) { ticks.push_back(fr(t)); });
    q.click("start", 0.1);
    q.e.on(60, 0.3);
    for (int i = 0; i < 12; ++i) {
      q.e.until(1 + 0.31 * i);
      q.song(R"("tempo":)" + std::to_string(90 + 7 * i));
    }
    q.e.until(8);
    const auto g = frames();
    std::size_t hit = 0;
    for (std::int64_t t : ticks)
      if (t > fr(0.4) && t < fr(7.9)) {
        CHECK(std::find(g.begin(), g.end(), t) != g.end());
        ++hit;
      }
    CHECK(hit > 10);
    for (std::size_t i = 1; i < g.size(); ++i) CHECK(g[i] - g[i - 1] > fr(0.1));
  }

  TEST_CASE("6/8: an eighth is the click's small beat") {
    P p({probe(R"("arp":"up","arpRate":"1/8")")}, R"("tempo":60,"timeSig":"6/8")");
    std::vector<std::int64_t> ticks;
    dynamic_cast<rig::ClickServiceImpl *>(p.e.model().service<rig::ClickService>())
        ->setTickObserver([&](double t, rig::click::TickKind) { ticks.push_back(fr(t)); });
    p.click("start", 0.1);
    p.e.on(60, 0.4);
    p.e.until(4);
    const auto f = frames();
    REQUIRE(f.size() >= 9);
    for (std::size_t i = 1; i < f.size(); ++i) CHECK(std::find(ticks.begin(), ticks.end(), f[i]) != ticks.end());
    CHECK(std::llabs(f[3] - f[2] - fr(1.0 / 3)) <= 1);
  }

  TEST_CASE("PANIC and the end of a Fade out stop it and what was on its way; the steps don't end a Fade out") {
    for (const bool fade : {false, true}) {
      P p({probe(R"("arp":"up","arpRate":"1/16")"), probe(R"("chord":"add9")")});
      p.e.pedal(true, 0.05);
      for (int n : {60, 64, 67}) p.e.on(n, 0.1);
      p.e.until(1);
      if (fade) p.e.call(R"({"v":1,"id":23,"op":"play","e":"fade","seconds":1,"when":1.05})");
      else p.play("panic", 1.05);
      p.e.until(1.5);
      CHECK(p.e.model().perform().faded() == fade);
      p.e.until(4);
      const std::int64_t end = fr(fade ? 2.05 : 1.05);
      for (std::int64_t f : frames()) CHECK(f <= end + 128);
      if (fade) CHECK(frames('N', 0).back() > fr(1.8));  // it goes on while it fades
      CHECK(ringing().empty());
      CHECK(p.e.model().perform().noteFx().idle());
      p.e.off(60, 4.1);
      p.e.pedal(false, 4.2);
      p.e.until(4.5);
    }
  }

  TEST_CASE("a song change: held keys go on on their instrument, on the beat; new keys play the new song") {
    P p({probe(R"("arp":"up","arpRate":"1/16","arpLength":1)")});
    p.key(0);
    p.e.on(60, 0.1);
    p.e.on(64, 0.1);
    p.e.until(1.02);
    REQUIRE(p.e.use(patch({slot("test", "sine", 1, R"("params":{"attack":0.5})"), probe(R"("chord":"triad")")}), 1.05));
    p.e.on(60, 1.5);
    p.e.until(2);
    onGrid(frames('N', 0), 0.1 + kGather, 0.125);  // not a step lost, none twice
    CHECK(frames('N', 0).size() == 16);
    CHECK(notes('N', 1) == V{55, 60, 64});
    CHECK(p.e.L.size() > 0);
    p.e.off(64, 2.1);
    p.e.off(60, 2.1);  // (the re-struck 60 let go of the first one at 1.5)
    p.e.until(3);
    for (std::int64_t f : frames('N', 0)) CHECK(f < fr(2.1));
    CHECK(ringing().empty());
  }

  TEST_CASE("settings under held keys: off leaves the notes held, on starts them, a rate change keeps the beat") {
    P p({probe(R"("arp":"up","arpRate":"1/4")")});
    p.e.on(60, 0.1);
    p.e.on(64, 0.1);
    p.e.until(1);
    t14::clear();
    p.e.set("slots.0.arpRate", "\"1/8\"", 1.0);
    p.e.until(1.9);
    onGrid(frames(), 0.1 + kGather + 1.0, 0.25);
    t14::clear();
    p.e.set("slots.0.arp", "\"off\"", 1.95);
    p.e.until(3);
    CHECK(notes() == V{60, 64});
    CHECK(ringing() == std::set<int>{60, 64});
    p.e.set("slots.0.chord", "\"triad\"", 3.0);  // from the next key
    p.e.set("slots.0.arp", "\"down\"", 3.05);
    p.e.until(3.1);
    t14::clear();
    p.e.until(4);
    CHECK(notes() == V{59, 55, 64});  // the chord of the last key, E minor, down from its E (Easy Chord feeds it)
    p.e.off(60, 4);
    p.e.off(64, 4);
    p.e.until(5);
    CHECK(ringing().empty());
  }

  TEST_CASE("Easy Chord feeds the arpeggiator: a new key starts its chord from the first note, on the step") {
    P p({probe(R"("arp":"up","chord":"triad","arpOctaves":2)")});
    p.key(0);
    p.e.on(60, 0.1);
    p.e.on(65, 0.7);
    p.e.off(60, 0.72);
    p.e.until(1.5);
    CHECK(notes() == V{55, 60, 64, 57, 60, 65});  // one key: no wait for others
    onGrid(frames(), 0.1, 0.25);
  }

  TEST_CASE("Mono with the arpeggiator: only the lowest key, over the octaves") {
    P p({probe(R"("arp":"up","mono":"lowest","arpOctaves":2)")});
    for (int n : {64, 48, 60}) p.e.on(n, 0.1);
    p.e.until(1);
    CHECK(notes() == V{48, 60, 48, 60});
  }

  TEST_CASE("a plugin's notes stay as they are; the player's key on the same note plays through the effect") {
    for (const int place : {-1, 0}) {
      INFO("place ", place);
      P p({probe(R"("arp":"up","chord":"triad")")});
      p.key(0);
      p.from("on", "@plugin:x#0", 60, 0.1, place);
      p.e.until(0.9);
      CHECK(notes() == V{60});
      p.from("on", "mk", 60, 1.0);
      p.e.until(1.6);
      CHECK(notes() == V{60, 55, 60, 64});
      CHECK(notes('F').front() == 60);
      p.from("off", "mk", 60, 1.7);  // the plugin's hold doesn't keep the player's arpeggio going
      p.e.until(3);
      CHECK(notes().size() == 4);
      p.from("off", "@plugin:x#0", 60, 3.1, place);
      p.e.until(3.5);
      CHECK(ringing().empty());
    }
  }

  TEST_CASE("Feel: exact on every bar's first beat, a few ms at the most elsewhere, never drifting; the click is the clock") {
    for (const char *feel : {"0.5", "1"})
      for (const char *rate : {"1/4", "1/8", "1/8t", "1/16"}) {
        INFO("feel ", std::string(feel), " rate ", std::string(rate));
        P p({probe(R"("arp":"updown","arpOctaves":2,"arpFeel":)" + std::string(feel) + R"(,"arpRate":")" + rate + "\"")},
            R"("tempo":72)");
        std::vector<std::pair<double, rig::click::TickKind>> ticks;
        dynamic_cast<rig::ClickServiceImpl *>(p.e.model().service<rig::ClickService>())
            ->setTickObserver([&](double t, rig::click::TickKind k) { ticks.push_back({t, k}); });
        p.click("start", 0.1);
        for (int n : {55, 59, 62}) p.e.on(n, 0.09);
        p.e.until(60);
        const auto f = frames();
        const double step = 60.0 / 72 * (rate[2] == '4' ? 1 : rate[2] == '1' ? 0.25 : std::strlen(rate) == 4 ? 1.0 / 3 : 0.5);
        const double most = std::min(0.02, 0.12 * step) + 0.013;  // (the second finger of two)
        double worst = 0, sum = 0;
        for (std::int64_t x : f) {
          const double g = (static_cast<double>(x) / kSR - 0.1) / step, off = (g - std::round(g)) * step;
          worst = std::max(worst, std::fabs(off));
          sum += off;
        }
        CHECK(worst <= most);
        CHECK(worst > 0.001);
        CHECK(std::fabs(sum / static_cast<double>(f.size())) < 0.005);
        int bars = 0;
        for (const auto &[t, k] : ticks)
          if (k == rig::click::TickKind::Accent && t < 59) {
            CHECK(std::find(f.begin(), f.end(), fr(t)) != f.end());
            ++bars;
          }
        CHECK(bars == 18);
      }
  }

  TEST_CASE("Feel: accents, touch, overlap and small changes; the same render every time; the pattern starts with the bar") {
    std::vector<std::string> logs;
    for (int run = 0; run < 2; ++run) {
      P p({probe(R"("arp":"updown","arpOctaves":2,"arpFeel":0.5)")});  // 1/8 at 120: eight a bar, six notes
      for (int n : {60, 64, 67}) p.e.on(n, 0.1, 60);
      p.e.until(32.1);  // 16 bars
      for (int n : {60, 64, 67}) p.e.off(n, 32.11);
      for (int n : {60, 64, 67}) p.e.on(n, 32.2, 110);
      p.e.until(40);
      std::string s;
      std::vector<double> down, weak;
      std::map<int, std::string> bars;
      int left = 0, two = 0;
      std::vector<int> per(200, 0);
      for (const auto &c : t14::callsOf('N')) {
        s += std::to_string(c.note) + "@" + std::to_string(c.frame) + ":" + Eng::num(c.a) + " ";
        const double at = (static_cast<double>(c.frame) / kSR - 0.115) / 0.25;
        const int k = static_cast<int>(std::lround(at));
        if (k >= 128) continue;
        ++per[static_cast<std::size_t>(k)];
        bars[k / 8] += std::to_string(c.note) + " ";
        if (k % 8 == 0 && per[static_cast<std::size_t>(k)] == 1) {
          CHECK(c.note == 60);
          down.push_back(c.a);
        } else if (k % 2) {
          weak.push_back(c.a);
        }
      }
      for (int k = 0; k < 128; ++k) left += per[static_cast<std::size_t>(k)] == 0, two += per[static_cast<std::size_t>(k)] == 2;
      logs.push_back(s);
      const auto mean = [](const std::vector<double> &v) {
        double m = 0;
        for (double x : v) m += x / static_cast<double>(v.size());
        return m;
      };
      CHECK(mean(down) > 1.08 * mean(weak));  // the beat leans
      std::set<std::string> different;
      for (const auto &[b, notes] : bars) different.insert(notes);
      MESSAGE("16 bars: " << different.size() << " different, " << left << " steps left out, " << two << " in twos");
      CHECK(different.size() >= 5);
      CHECK(left <= 10);
      CHECK(two <= 16);
      CHECK(left + two >= 2);
      // harder keys: the line grows into them over a few steps
      const auto n = t14::callsOf('N');
      std::vector<double> after;
      for (const auto &c : n)
        if (c.frame > fr(32.2)) after.push_back(c.a);
      REQUIRE(after.size() > 20);
      CHECK(after[1] < 0.93 * after[14]);
      CHECK(ringing().size() <= 5);
    }
    CHECK(logs[0] == logs[1]);
  }

  TEST_CASE("Feel: notes run into each other; one struck again ends its own earlier step, never the new one") {
    P p({probe(R"("arp":"up","arpFeel":1,"arpRate":"1/16")")});
    p.e.on(60, 0.1);
    p.e.on(64, 0.1);
    p.e.until(6);
    std::map<int, std::int64_t> on;
    int both = 0;
    for (const auto &c : t14::calls()) {
      if (c.op == 'N') {
        CHECK_FALSE(on.count(c.note));  // let go before it is struck again
        both += !on.empty();
        on[c.note] = c.frame;
      } else if (c.op == 'F') {
        CHECK(on.count(c.note) == 1);
        on.erase(c.note);
      }
    }
    CHECK(both > 30);
    p.e.off(60, 6);
    p.e.off(64, 6);
    p.e.until(7);
    CHECK(frames('F').back() <= fr(6 + rig::NoteFx::kRing) + 128);
    CHECK(frames('F').back() > fr(6.05));  // the hand lifts, it isn't cut
    CHECK(ringing().empty());
    CHECK(p.e.model().perform().noteFx().idle());
  }

  TEST_CASE("piano: the figures: room, a singing top, wide touch, no bar twice; in the chord and the key") {
    const std::vector<std::vector<int>> prog = {{55, 59, 62}, {54, 57, 62}, {55, 59, 64}, {55, 60, 64},
                                                {55, 59, 62}, {57, 62, 66}, {59, 64, 67}, {60, 64, 67}};
    double busy[3] = {};
    for (int f = 0; f < 3; ++f) {
      rig::PianoMind mind;
      std::set<std::string> bars;
      std::map<int, int> gaps;
      double last = -1, soft = 9, loud = 0;
      int onsets = 0, steps = 0, moves = 0, top = -1;
      const int n = 64;
      for (int b = 0; b < n; ++b) {
        const std::vector<int> &ch = prog[static_cast<std::size_t>(b % 8)];
        rig::PianoAsk a;
        a.tones = ch.data();
        a.count = 3;
        a.octaves = 2;
        a.force = 0.35 + 0.2 * f;
        a.keyPc = 7;
        const rig::PianoFigure x = rig::pianoFigure(a, mind);
        std::string bar;
        REQUIRE(x.count >= 3);
        CHECK(x.notes[0].at == 0);
        for (int i = 0; i < x.count; ++i) {
          const rig::PianoNote &y = x.notes[i];
          CHECK(rig::NoteFx::chordRoot(y.sn, 7, false) == y.sn);
          CHECK(y.sn >= 34);
          CHECK(std::fabs(y.late) <= 0.045f);
          bar += std::to_string(y.at) + ":" + std::to_string(y.sn) + " ";
          soft = std::min<double>(soft, y.level), loud = std::max<double>(loud, y.level);
          const double t = 8.0 * b + y.at;
          if (last < 0 || t > last + 0.01) ++onsets;
          if (last >= 0 && t > last + 0.01) ++gaps[static_cast<int>(std::lround(2 * (t - last)))];
          last = t;
        }
        bars.insert(bar);
        if (top >= 0) ++moves, steps += std::abs(mind.top - top) <= 2;
        top = mind.top;
      }
      busy[f] = static_cast<double>(onsets) / n;
      int most = 0, all = 0;
      for (const auto &[g, c] : gaps) most = std::max(most, c), all += c;
      MESSAGE("force " << 0.35 + 0.2 * f << ": " << busy[f] << " onsets a bar, " << bars.size() << " different bars of " << n
                       << ", commonest gap " << 100 * most / all << " %, top line by step or still "
                       << 100 * steps / moves << " %, softest / strongest " << soft / loud);
      CHECK(bars.size() >= 56);
      CHECK(100 * steps / moves >= 50);
      CHECK(soft / loud < 0.55);
      CHECK(most < 0.75 * all);
    }
    CHECK(busy[0] >= 3);
    CHECK(busy[0] <= 4.8);
    CHECK(busy[1] <= 6.5);
    CHECK(busy[2] <= 7.8);
    CHECK(busy[0] < busy[1]);
    CHECK(busy[1] < busy[2]);
  }

  TEST_CASE("piano: one pedal: it rings until the chord changes, which is on the beat; the hand lifts; the same again") {
    std::vector<std::string> logs;
    for (int run = 0; run < 2; ++run) {
      P p({probe(R"("arp":"piano","arpOctaves":2,"arpFeel":0.5)")}, R"("tempo":72)");
      p.key(7);
      p.click("start", 0.1);
      const std::vector<std::vector<int>> prog = {{55, 59, 62}, {54, 57, 62}, {55, 59, 64}, {55, 60, 64}};
      const double bar = 240.0 / 72;
      const auto in = [&](int b, int n) {
        const std::vector<int> &ch = prog[static_cast<std::size_t>(b % 4)];
        return b < 8 && std::find(ch.begin(), ch.end(), n) != ch.end();
      };
      std::vector<std::pair<double, int>> hand;  // time, note (negative: up)
      for (int b = 0; b < 8; ++b) {  // each chord a little early or late, before the last is let go; shared notes stay down
        const double t = 0.1 + b * bar + (b % 3 - 1) * 0.02 + (b ? 0 : 0.02);
        double finger = 0;
        for (int n : prog[static_cast<std::size_t>(b % 4)]) {
          if (!b || !in(b - 1, n)) hand.push_back({t + finger, n}), finger += 0.006;
          if (!in(b + 1, n)) hand.push_back({0.13 + (b + 1) * bar + ((b + 1) % 3 - 1) * 0.02, -n});
        }
      }
      std::stable_sort(hand.begin(), hand.end(), [](const auto &x, const auto &y) { return x.first < y.first; });
      for (const auto &[t, n] : hand) {
        p.e.until(t - 0.004);
        if (n > 0) p.e.on(n, t, 70);
        else p.e.off(-n, t);
      }
      p.e.until(0.1 + 9 * bar);
      std::string s;
      std::set<int> ring;
      std::size_t most = 0;
      int early = 0;
      for (const auto &c : t14::calls()) {
        const double t = (static_cast<double>(c.frame) / kSR - 0.1) / bar;
        s += c.op + std::to_string(c.note) + "@" + std::to_string(c.frame) + " ";
        if (std::getenv("RIG_ROLL") && c.op == 'N') std::printf("%6.3f %3d %.2f\n", t * 8, c.note, c.a);
        if (c.op == 'N') {
          const std::vector<int> &ch = prog[static_cast<std::size_t>(std::floor(t + 0.03)) % 4];
          bool of = false;
          for (int x : ch) of = of || (c.note - x) % 12 == 0;
          if (!of && (c.note - 9) % 12 != 0) {  // (a ninth)
            ++early;
            if (std::getenv("RIG_ROLL")) std::printf("not in the chord: %.3f %d\n", t * 8, c.note);
          }
          ring.insert(c.note);
        } else if (c.op == 'F') {
          ring.erase(c.note);
        }
        most = std::max(most, ring.size());
      }
      logs.push_back(s);
      CHECK(early <= 3);  // the old chord isn't played into the new one
      CHECK(most >= 4);
      CHECK(ringing().empty());
      CHECK(p.e.model().perform().noteFx().idle());
      // the bass is on the click, or with the hand when it is a moment late
      const auto f = frames();
      for (int b = 0; b < 8; ++b) {
        const std::int64_t at = fr(0.1 + b * bar);
        CHECK(std::any_of(f.begin(), f.end(), [&](std::int64_t x) { return x >= at - 1 && x <= at + fr(0.05); }));
      }
    }
    CHECK(logs[0] == logs[1]);
    CHECK(logs[0].size() > 300);
  }

  TEST_CASE("the work is bounded: about one look per step at any rate, tempo and start, with the click and without") {
    // a step whose send time lies a rounding error after a quantum's start made its timer due at once, for ever
    // (found by the 72 BPM demo at 48 kHz)
    std::uint64_t most = 0;
    for (const double sr : {44100.0, 48000.0, 96000.0})
      for (const double bpm : {60.0, 72.0, 75.0, 90.0, 93.75, 120.0, 187.5, 0.0})
        for (const char *rate : {"1/4", "1/8", "1/8t", "1/16", "1/8d"})
          for (const bool click : {false, true}) {
            Eng e(true, sr);
            REQUIRE(e.use(patch({probe(R"("arp":"up","arpRate":")" + std::string(rate) + "\"")})));
            t14::clear();
            if (bpm > 0) e.call(R"({"v":1,"op":"song","id":9,"tempo":)" + Eng::num(bpm) + "}");
            if (click) e.call(R"({"v":1,"op":"click","id":8,"action":"start","when":0.3})");
            e.on(60, 0.3);
            for (int i = 0; i < 8; ++i) e.render(static_cast<std::size_t>(sr / 2 / 128) * 128, 128);
            const std::uint64_t steps = t14::callsOf('N').size();
            const std::uint64_t pumps = e.model().perform().noteFx().pumps();
            INFO("sr ", sr, " bpm ", bpm, " rate ", std::string(rate), " click ", click, " steps ", steps, " looks ", pumps);
            CHECK(steps >= 3);
            CHECK(pumps <= steps + 4);
            most = std::max(most, pumps);
          }
    MESSAGE("most looks in 4 s: " << most);
  }

  TEST_CASE("fuzz: nothing hangs, nothing plays on, steps stay ahead of the audio thread") {
    std::mt19937 rng(76);
    auto pick = [&](int n) { return static_cast<int>(rng() % static_cast<unsigned>(n)); };
    const char *arps[] = {"off", "up", "down", "updown", "piano", "random"};
    const char *rates[] = {"1/4", "1/8", "1/8t", "1/16", "1/8d"};
    const char *chords[] = {"off", "triad", "sus2", "add9", "open"};
    for (int round = 0; round < 12; ++round) {
      INFO("round ", round);
      P p({probe(R"("arp":"up")"), probe(R"("chord":"triad")"), probe(R"("arp":"random","chord":"open","mono":"highest","arpFeel":1)")});
      double t = 0.02;
      std::set<int> down;
      for (int i = 0; i < 400; ++i) {
        t += pick(60) / 1000.0;
        p.e.until(std::max(0.0, t - (pick(3) ? 0 : 0.05)));
        const int k = pick(24);
        const int n = 48 + pick(24);
        const std::string s = "slots." + std::to_string(pick(3)) + ".";
        if (k < 9) p.e.on(n, t), down.insert(n);
        else if (k < 16) {
          if (!down.empty()) {
            auto it = std::next(down.begin(), pick(static_cast<int>(down.size())));
            p.e.off(*it, t);
            down.erase(it);
          }
        } else if (k < 18) p.e.pedal(pick(2) != 0, t);
        else if (k == 18) p.e.set(s + "arp", "\"" + std::string(arps[pick(6)]) + "\"", t);
        else if (k == 19) p.e.set(s + "chord", "\"" + std::string(chords[pick(5)]) + "\"", t);
        else if (k == 20) p.e.set(s + "arpRate", "\"" + std::string(rates[pick(5)]) + "\"", t);
        else if (k == 21) p.song(R"("tempo":)" + std::to_string(50 + pick(150)));
        else if (k == 22) p.click(pick(2) ? "start" : "stop", t);
        else if (pick(3) == 0) p.e.use(patch({probe(R"("arp":"down","arpFeel":0.5,"params":{"a":)" + std::to_string(i) + "}"),
                                              probe(R"("chord":"open")"), probe()}), t);
      }
      t += 0.1;
      for (int n : down) p.e.off(n, t);
      p.e.pedal(false, t);
      p.e.until(t + 0.5);
      CHECK(p.e.model().perform().noteFx().idle());
      const auto all = t14::calls();
      for (const auto &c : all) {
        const bool late = c.op == 'N' && c.frame > fr(t + 0.02);
        CHECK_FALSE(late);
      }
      // each instrument (they share the log): as many note-ons as note-offs at the end per note
      std::map<int, int> open;
      for (const auto &c : all) {
        if (c.op == 'N') open[c.channel * 1000 + c.note] = 1;
        if (c.op == 'L') open[c.channel * 1000 + c.note] = 0, open[c.channel * 1000 + c.note2] = 1;
        if (c.op == 'F' || c.op == 'D') open[c.channel * 1000 + c.note] = 0;
      }
      for (const auto &[n, o] : open) {
        INFO("note ", n);
        CHECK(o == 0);
      }
    }
  }
}
