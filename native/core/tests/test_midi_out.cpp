// MIDIOUT (2.11, D103): a place that also, or only, plays an external synth. The synth here is a pretend one that keeps
// what a real one would: which notes sound, its pedal, its bend, its program. After whatever happens it must be silent.
#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <map>
#include <memory>
#include <random>
#include <set>
#include <string>
#include <vector>

#include "doctest.h"
#include "helpers.h"
#include "rig/rig_engine.h"

namespace {

constexpr double kSR = 48000;

struct Msg {
  std::string port;
  std::vector<int> b;
  double t;  // seconds: when it is to sound
};

struct Synth {  // one port and channel
  std::set<int> on;
  bool pedal = false;
  int bend = 8192, mod = 0, expr = 127, program = -1, bank = 0, doubles = 0;
};

const char *kPorts = R"([{"id":"1","name":"Juno","manufacturer":"R","state":"connected","kind":"output"},)"
                     R"({"id":"2","name":"Stage","manufacturer":"N","state":"connected","kind":"output"},)"
                     R"({"id":"3","name":"Stage","manufacturer":"N","state":"connected","kind":"input"}])";

struct Rig {
  rig_host host{};
  rig_engine *e = nullptr;
  std::string all;
  std::vector<Msg> out;
  std::map<std::pair<std::string, int>, Synth> synths;
  double clock = 0;
  std::vector<float> L;
  int id = 100;

  explicit Rig(bool ports = true) {
    host.struct_size = sizeof host;
    host.user = this;
    host.midi_send = [](void *u, const char *port, const uint8_t *b, size_t n, uint64_t ns) {
      auto *r = static_cast<Rig *>(u);
      const double t = ns ? static_cast<double>(ns) * 1e-9 - 1 : r->clock;
      if (!r->out.empty() && r->out.back().port == port) CHECK(t >= r->out.back().t - 1e-9);  // never backwards
      r->out.push_back({port, std::vector<int>(b, b + n), t});
      r->play(r->out.back());
    };
    host.host_time_ns = [](void *u) -> uint64_t {
      return static_cast<uint64_t>((static_cast<Rig *>(u)->clock + 1) * 1e9);
    };
    rig_config cfg;
    rig_config_init(&cfg);
    cfg.mode = RIG_MODE_OFFLINE;
    cfg.flags = RIG_FLAG_TEST_API;
    cfg.sample_rate = kSR;
    cfg.seed = 7;
    cfg.host = &host;
    cfg.on_event = [](void *u, const char *j, size_t n) { static_cast<Rig *>(u)->all.append(j, n); };
    cfg.event_user = this;
    e = rig_create(&cfg, nullptr);
    REQUIRE(e != nullptr);
    if (ports) plug(kPorts);
    call(R"({"v":1,"op":"hello","protocol":1,"id":1})");
    CHECK(rigtest::contains(all, "\"midiOut\""));
    call(R"({"v":1,"op":"audio","action":"start","id":2})");
  }
  ~Rig() { rig_destroy(e); }
  Rig(const Rig &) = delete;
  Rig &operator=(const Rig &) = delete;

  void plug(const char *json) { rig_host_midi_ports(e, json, std::strlen(json)); }
  std::string call(const std::string &m) {
    all.clear();
    rig_post(e, m.data(), m.size());
    return all;
  }
  void msg(const std::string &body) { call(R"({"v":1,"id":)" + std::to_string(++id) + "," + body + "}"); }
  void song(const std::string &patch) {
    const std::string r = call(R"({"v":1,"op":"prepare","id":3,"patch":)" + patch + "}");
    const std::size_t at = r.find("\"token\":");
    REQUIRE_MESSAGE(at != std::string::npos, r);
    call(R"({"v":1,"op":"commit","id":4,"token":)" + std::to_string(std::atoi(r.c_str() + at + 8)) + "}");
  }
  void on(int n, int vel = 100) {
    msg(R"("op":"play","e":"on","n":)" + std::to_string(n) + ",\"vel\":" + std::to_string(vel));
  }
  void off(int n) { msg(R"("op":"play","e":"off","n":)" + std::to_string(n)); }
  void pedal(bool d) { msg(std::string(R"("op":"play","e":"pedal","down":)") + (d ? "true" : "false")); }
  void set(const std::string &path, const std::string &v) {
    msg(R"("op":"set","path":")" + path + R"(","value":)" + v);
  }
  void run(double seconds) {
    float l[128], r[128];
    float *p[2] = {l, r};
    for (int i = 0; i < static_cast<int>(seconds * kSR / 128); ++i) {
      REQUIRE(rig_offline_render(e, p, 2, 128) == RIG_OK);
      L.insert(L.end(), l, l + 128);
      clock += 128 / kSR;
    }
  }
  void play(const Msg &m) {
    Synth &s = synths[{m.port, m.b[0] & 15}];
    switch (m.b[0] & 0xf0) {
      case 0x90:
        if (!s.on.insert(m.b[1]).second) ++s.doubles;
        break;
      case 0x80: s.on.erase(m.b[1]); break;
      case 0xc0: s.program = m.b[1]; break;
      case 0xe0: s.bend = m.b[1] | m.b[2] << 7; break;
      case 0xb0:
        if (m.b[1] == 64) s.pedal = m.b[2] >= 64;
        if (m.b[1] == 1) s.mod = m.b[2];
        if (m.b[1] == 11) s.expr = m.b[2];
        if (m.b[1] == 0) s.bank = m.b[2] << 7;
        if (m.b[1] == 32) s.bank |= m.b[2];
        if (m.b[1] == 121) s.expr = 127, s.mod = 0, s.pedal = false;
        if (m.b[1] == 123 || m.b[1] == 120) s.on.clear();
        break;
      default: break;
    }
  }
  Synth &synth(const char *port, int ch) { return synths[{port, ch}]; }
  std::size_t sounding() const {
    std::size_t n = 0;
    for (const auto &[k, s] : synths) n += s.on.size();
    return n;
  }
  std::vector<Msg> of(int status) const {
    std::vector<Msg> v;
    for (const Msg &m : out)
      if ((m.b[0] & 0xf0) == status) v.push_back(m);
    return v;
  }
  /** A message arrives at the input called Stage. */
  void in(std::vector<uint8_t> b) {
    rig_midi_in(e, "3", b.data(), b.size(), static_cast<uint64_t>((clock + 1) * 1e9));
    rig_post(e, "[]", 2);
  }
};

std::string place(const std::string &midiOut, const std::string &more = "") {
  return R"({"instrument":{"type":"synth","id":"warm-pad"},"gain":0.8)" +
         (midiOut.empty() ? std::string() : R"(,"midiOut":)" + midiOut) + (more.empty() ? "" : "," + more) + "}";
}
std::string songOf(const std::string &slots, const std::string &more = "") {
  return R"({"slots":[)" + slots + "]" + (more.empty() ? "" : "," + more) + "}";
}
const std::string kJuno = R"({"port":"Juno","channel":3,"program":12})";

}  // namespace

TEST_SUITE("midiout") {
  TEST_CASE("the notes as the place plays them, with pedal, bend and mod wheel; the song's program first") {
    Rig r;
    r.msg(R"("op":"song","transpose":2,"routing":{"modWheel":{"target":"none"}})");
    r.song(songOf(place(R"({"port":"Juno","channel":3,"program":12,"bank":645})",
                        R"("octave":1,"lowNote":48,"highNote":72,"velocityCurve":"fixed")"),
                  R"("modWheel":{"target":"none"})"));
    REQUIRE(r.out.size() == 3);
    CHECK(r.out[0].b == std::vector<int>{0xb2, 0, 5});
    CHECK(r.out[1].b == std::vector<int>{0xb2, 32, 5});
    CHECK(r.out[2].b == std::vector<int>{0xc2, 11});
    r.on(60, 30);
    r.on(47);  // below the place's range
    CHECK(r.of(0x90).size() == 1);
    CHECK(r.of(0x90)[0].b == std::vector<int>{0x92, 74, 100});  // +2 +12, the fixed curve
    r.pedal(true);
    CHECK(r.synth("1", 2).pedal);
    r.off(60);
    CHECK(r.sounding() == 1);  // Rig holds it, the synth's pedal too
    r.msg(R"("op":"play","e":"bend","x":1)");
    r.run(0.05);
    CHECK(r.synth("1", 2).bend == 16383);
    r.msg(R"("op":"play","e":"wheel","src":"mod","value":0.5)");
    r.run(0.05);
    CHECK(r.synth("1", 2).mod == 64);
    r.pedal(false);
    CHECK(!r.synth("1", 2).pedal);
    CHECK(r.sounding() == 0);
  }

  TEST_CASE("without the field: not a message, and with it Rig's own sound is the same to the bit; only: silent") {
    std::vector<float> sound[3];
    const std::string out[3] = {"", R"({"port":"Juno"})", R"({"port":"Juno","only":true})"};
    for (int i = 0; i < 3; ++i) {
      Rig r;
      r.song(songOf(place(out[i]) + "," + place(out[i], R"("arp":"up")")));
      r.on(60);
      r.run(0.4);
      r.off(60);
      r.run(0.4);
      sound[i] = r.L;
      if (i == 0) CHECK(r.out.empty());
      else CHECK(r.of(0x90).size() >= 2);
      CHECK(r.sounding() == 0);
    }
    CHECK(sound[0] == sound[1]);
    CHECK(sound[0] != sound[2]);
    CHECK(*std::max_element(sound[2].begin(), sound[2].end()) < 1e-6f);
  }

  TEST_CASE("a held note over a song change ends on the synth it began on, however long the key stays down") {
    Rig r;
    r.song(songOf(place(R"({"port":"Juno","channel":3,"program":12,"only":true})")));
    r.on(60);
    r.run(0.2);
    r.song(songOf(place(R"({"port":"Stage","channel":1})", R"("octave":-1)")));
    r.run(3);  // a retiring place without a voice of its own would have gone after a second
    CHECK(r.synth("1", 2).on == std::set<int>{60});
    r.on(64);
    CHECK(r.synth("2", 0).on == std::set<int>{52});
    r.off(60);
    CHECK(r.synth("1", 2).on.empty());
    r.off(64);
    CHECK(r.sounding() == 0);

    // the same synth and channel: another program ends what sounds there first, the same one leaves it alone
    r.song(songOf(place(kJuno)));
    r.on(60);
    r.out.clear();
    r.song(songOf(place(kJuno, R"("octave":1)")));
    CHECK(r.of(0xc0).empty());
    CHECK(r.sounding() == 1);
    r.song(songOf(place(R"({"port":"Juno","channel":3,"program":40})")));
    REQUIRE(r.of(0xc0).size() == 1);
    CHECK(r.sounding() == 0);
    r.off(60);
    CHECK(r.synth("1", 2).program == 39);
  }

  TEST_CASE("a mono line that goes on in the next song, whose synth isn't there, ends on the old one") {
    Rig r;
    r.song(songOf(place(kJuno, R"("mono":"lowest")")));
    r.on(67);
    r.song(songOf(place(R"({"port":"Gone"})", R"("mono":"lowest")")));
    CHECK(r.sounding() == 1);
    r.on(60);
    CHECK(r.sounding() == 0);
    r.off(60);
    r.off(67);
    CHECK(r.sounding() == 0);
  }

  TEST_CASE("PANIC, Fade out, the place switched off, another setting under held keys, quitting") {
    Rig r;
    r.song(songOf(place(kJuno)));
    r.on(60);
    r.pedal(true);
    r.msg(R"("op":"play","e":"panic")");
    CHECK(r.sounding() == 0);
    CHECK(!r.synth("1", 2).pedal);
    r.off(60);
    r.pedal(false);

    r.on(60);
    r.msg(R"("op":"play","e":"fade","seconds":1)");
    r.run(0.5);
    const int half = r.synth("1", 2).expr;
    CHECK(half < 40);
    CHECK(half > 0);
    CHECK(r.sounding() == 1);
    r.run(0.7);
    CHECK(r.sounding() == 0);
    CHECK(r.synth("1", 2).expr == 0);
    r.off(60);
    r.out.clear();
    r.on(62);
    REQUIRE(r.out.size() == 2);
    CHECK(r.out[0].b == std::vector<int>{0xb2, 11, 127});  // the volume is back before the note
    CHECK(r.sounding() == 1);

    r.set("slots.0.gain", "0");
    CHECK(r.sounding() == 0);
    r.on(65);
    CHECK(r.sounding() == 0);
    r.set("slots.0.gain", "0.8");
    r.off(62);
    r.off(65);

    r.on(67);
    r.pedal(true);
    r.msg(R"("op":"song","midiOut":[{"port":"Stage","channel":2}])");
    CHECK(r.sounding() == 0);
    CHECK(!r.synth("1", 2).pedal);
    CHECK(r.synth("2", 1).pedal);
    r.on(69);
    CHECK(r.synth("2", 1).on == std::set<int>{69});
    r.msg(R"("op":"song","midiOut":[null])");
    CHECK(r.sounding() == 0);
    CHECK(!r.synth("2", 1).pedal);

    r.msg(R"("op":"song","midiOut":[{"port":"Stage","channel":2}])");
    r.on(71);
    CHECK(r.sounding() == 1);
    r.msg(R"("op":"midi","action":"close")");
    CHECK(r.sounding() == 0);
    CHECK(!r.synth("2", 1).pedal);
    r.on(72);
    CHECK(r.sounding() == 0);
  }

  TEST_CASE("a port that isn't there, that goes, that comes back") {
    Rig r(false);
    r.plug("[]");
    r.song(songOf(place(kJuno)));
    r.on(60);
    r.off(60);
    CHECK(r.out.empty());
    r.on(60);
    r.pedal(true);
    r.plug(kPorts);  // it is switched on: its program and the pedal come, the held note waits for the next press
    CHECK(r.synth("1", 2).program == 11);
    CHECK(r.synth("1", 2).pedal);
    r.off(60);
    r.pedal(false);
    r.on(62);
    CHECK(r.sounding() == 1);
    r.plug("[]");  // the cable goes: the synth itself rings on
    r.off(62);
    r.on(64);
    CHECK(r.sounding() == 1);
    r.plug(kPorts);
    CHECK(r.sounding() == 0);  // and is told as soon as it can hear
    CHECK(r.of(0xc0).size() == 2);
    r.off(64);
    r.on(65);
    r.off(65);
    CHECK(r.sounding() == 0);
  }

  TEST_CASE("the arpeggiator: on its grid, never a step that was taken back, over when the keys are up") {
    Rig r;
    r.msg(R"("op":"song","tempo":120)");
    r.song(songOf(place(R"({"port":"Juno"})", R"("arp":"up","arpRate":"1/8","arpFeel":0)")));
    r.on(60);
    r.on(64);
    r.on(67);
    r.run(2.1);
    const auto on = r.of(0x90);
    REQUIRE(on.size() >= 8);
    for (std::size_t i = 1; i < on.size(); ++i) CHECK(on[i].t - on[i - 1].t == doctest::Approx(0.25).epsilon(1e-3));
    r.off(60);
    r.off(64);
    r.off(67);
    CHECK(r.sounding() == 0);
    const std::size_t n = r.of(0x90).size();
    r.run(0.5);
    CHECK(r.of(0x90).size() == n);
    CHECK(r.sounding() == 0);
  }

  TEST_CASE("a keyboard that is input and output: what comes back isn't played again, fingers are") {
    Rig r;
    r.msg(R"("op":"song","transpose":2)");
    r.song(songOf(place(R"({"port":"Stage"})")));
    r.msg(R"("op":"midi","action":"route","on":true,"input":"all")");
    r.in({0x90, 60, 90});
    REQUIRE(r.of(0x90).size() == 1);
    r.run(0.01);
    r.all.clear();
    r.in({0x90, 62, 90});  // the thru
    CHECK(r.of(0x90).size() == 1);
    CHECK(!rigtest::contains(r.all, "\"type\":\"msg\""));
    r.run(0.2);
    r.in({0x80, 62, 64});  // no off was sent yet: this is a finger's, and does no harm
    r.in({0x80, 60, 0});
    CHECK(r.sounding() == 0);
    r.in({0x80, 62, 64});
    r.run(0.1);
    r.in({0x90, 62, 90});  // the same key and strength, later: a finger
    CHECK(r.of(0x90).size() == 2);
    r.in({0x80, 62, 0});
    CHECK(r.sounding() == 0);
  }

  TEST_CASE("whatever happens, nothing hangs") {
    const char *more = std::getenv("RIG_MIDIOUT_SEEDS");  // the suite takes a few, a night takes thousands
    const unsigned last = more ? static_cast<unsigned>(std::atoi(more)) : 6;
    const char *from = std::getenv("RIG_MIDIOUT_FROM");
    for (unsigned seed = from ? static_cast<unsigned>(std::atoi(from)) : 1; seed <= last; ++seed) {
      CAPTURE(seed);
      std::mt19937 g(seed);
      const auto P = [&](int percent) { return static_cast<int>(g() % 100) < percent; };
      const auto pick = [&](std::vector<std::string> v) { return v[g() % v.size()]; };
      const auto outOf = [&] {
        return P(15) ? std::string("null")
                     : R"({"port":")" + pick({"Juno", "Stage", "Gone"}) + R"(","channel":)" + std::to_string(1 + g() % 3) +
                           (P(50) ? R"(,"program":)" + std::to_string(1 + g() % 4) : "") + (P(40) ? R"(,"only":true)" : "") + "}";
      };
      const auto aSong = [&] {
        std::string s;
        for (int i = 0; i < 3; ++i)
          s += (i ? "," : "") +
               place(outOf(), R"("octave":)" + std::to_string(static_cast<int>(g() % 3) - 1) + R"(,"arp":")" +
                                  pick({"off", "off", "up", "random", "piano"}) + R"(","chord":")" + pick({"off", "off", "triad"}) +
                                  R"(","mono":")" + pick({"off", "off", "lowest", "highest"}) + R"(","sustain":)" +
                                  pick({"true", "true", "false"}) + (P(20) ? R"(,"pedalHold":2)" : ""));
        return songOf(s, R"("bend":{"mode":"pitch","range":)" + pick({"2", "2", "12"}) + "}");
      };
      Rig r;
      r.msg(R"("op":"song","tempo":100)");
      r.song(aSong());
      std::set<int> held;
      for (int step = 0; step < 150; ++step) {
        const int what = static_cast<int>(g() % 100);
        const int n = 48 + static_cast<int>(g() % 24);
        if (what < 40) r.on(n, 1 + static_cast<int>(g() % 127)), held.insert(n);
        else if (what < 62 && !held.empty()) {
          auto it = std::next(held.begin(), static_cast<long>(g() % held.size()));
          r.off(*it);
          held.erase(it);
        } else if (what < 70) r.pedal(P(50));
        else if (what < 75) r.song(aSong());
        else if (what < 79) r.msg(R"("op":"song","midiOut":[)" + outOf() + "," + outOf() + "," + outOf() + "]");
        else if (what < 82) r.set("slots." + std::to_string(g() % 3) + ".arp", "\"" + pick({"off", "up", "down"}) + "\"");
        else if (what < 85) r.set("slots." + std::to_string(g() % 3) + ".gain", pick({"0", "0.7"}));
        else if (what < 87) r.msg(R"("op":"song","transpose":)" + std::to_string(static_cast<int>(g() % 7) - 3));
        else if (what < 89) r.msg(R"("op":"play","e":"panic")"), held.clear();
        else if (what < 91) r.msg(R"("op":"play","e":"fade","seconds":0.3)");
        else if (what < 94) r.msg(R"("op":"play","e":"bend","x":)" + pick({"0", "0.4", "-1"}));
        else if (what < 96) {
          r.plug("[]");
          if (P(70)) r.run(0.05);
          r.plug(kPorts);
        }
        if (P(70)) r.run(0.001 * static_cast<double>(g() % 200));
      }
      while (!held.empty()) r.off(*held.begin()), held.erase(held.begin());
      r.pedal(false);
      r.msg(R"("op":"play","e":"bend","x":0)");
      r.run(3.2);  // the longest pedalHold and the arpeggiator's ring
      CHECK(r.sounding() == 0);
      for (const auto &[k, s] : r.synths) {
        CHECK(s.doubles == 0);
        CHECK(!s.pedal);
        CHECK(s.bend == 8192);
      }
    }
  }

  TEST_CASE("the engine goes while keys are down") {
    {
      auto r = std::make_unique<Rig>();
      r->song(songOf(place(kJuno)));
      r->on(60);
      r->pedal(true);
      CHECK(r->sounding() == 1);
      rig_destroy(r->e);
      CHECK(r->sounding() == 0);
      CHECK(!r->synth("1", 2).pedal);
      r->e = nullptr;
    }
  }
}
