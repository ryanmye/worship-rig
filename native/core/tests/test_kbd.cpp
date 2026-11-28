// KBD (D42) unit.kbd: notes and pedals with a source (`play {from}`) and layer keyboard / channel filters
// (`song {inputs}`) in the native Perform (model/perform.cpp "per-source notes"). The web engine has no such path
// (D42: native only in 2.0), so these are native tests: the probe instrument (test_perform_probe.h) records what
// each layer was sent, and a synth render proves the unfiltered path is today's sound bit for bit.
#include <cmath>
#include <cstring>
#include <string>
#include <vector>

#include "model/perform.h"
#include "test_model_util.h"
#include "test_perform_probe.h"

using t13::Eng;
using t13::patch;
using t13::slot;

namespace {

std::string from(const std::string &port, const std::string &kb, int ch) {
  return R"(,"from":{"port":")" + port + R"(","keyboard":")" + kb + R"(","channel":)" + std::to_string(ch) + "}";
}

struct K {
  Eng e;
  explicit K(const std::vector<std::string> &slots) {
    REQUIRE(e.use(patch(slots)));
    e.until(0.01);
    t14::clear();
  }
  void on(int n, double when, const std::string &f, int vel = 100) {
    e.call(R"({"v":1,"op":"play","e":"on","n":)" + std::to_string(n) + ",\"vel\":" + std::to_string(vel) +
           ",\"when\":" + Eng::num(when) + f + "}");
  }
  void off(int n, double when, const std::string &f) {
    e.call(R"({"v":1,"op":"play","e":"off","n":)" + std::to_string(n) + ",\"when\":" + Eng::num(when) + f + "}");
  }
  void pedal(bool down, double when, const std::string &f) {
    e.call(std::string(R"({"v":1,"op":"play","e":"pedal","down":)") + (down ? "true" : "false") + ",\"when\":" +
           Eng::num(when) + f + "}");
  }
  std::string inputs(const std::string &arr) { return e.call(R"({"v":1,"id":30,"op":"song","inputs":)" + arr + "}"); }
  rig::Perform &perf() { return e.model().perform(); }
};

std::string probe(const std::string &extra = "") {
  return slot("t14probe", "p", 1, extra);
}

/** "N60@0 F60@1 L48>52@1" style log of note-ons / note-offs / fades / legato per layer (channel = the probe's origin slot). */
std::string log() {
  std::string s;
  for (const auto &c : t14::calls()) {
    if (c.op != 'N' && c.op != 'F' && c.op != 'D' && c.op != 'L') continue;
    s += c.op;
    s += std::to_string(c.note);
    if (c.op == 'L') s += ">" + std::to_string(c.note2);
    s += "@" + std::to_string(c.channel) + " ";
  }
  return s;
}

const std::string FP = from("in-1", "FP-10", 1), KS = from("in-2", "Keystation 49", 1),
                  KS2 = from("in-2", "Keystation 49", 2), PC = from("kb", "@computer", 0);

}  // namespace

TEST_SUITE("kbd") {
  TEST_CASE("hello: minor 6 and the noteSource capability; song {inputs} and play {from} pass the schema") {
    K k({probe()});
    const std::string h = k.e.call(R"({"v":1,"op":"hello","protocol":1,"id":12})");
    const std::size_t mi = h.find("\"minor\":");
    REQUIRE(mi != std::string::npos);
    CHECK(std::strtol(h.c_str() + mi + 8, nullptr, 10) >= 6);
    CHECK(rigtest::contains(h, "\"noteSource\""));
    CHECK(rigtest::contains(k.inputs(R"([{"keyboard":"FP-10"},null,{"channel":2}])"), "\"ok\":true"));
    CHECK(k.perf().routed());
    CHECK(k.perf().layerInput(0).keyboard == "FP-10");
    CHECK(k.perf().layerInput(2).channel == 2);
    // junk is Any: a channel outside 1..16 or not whole, a keyboard that is not a string
    k.inputs(R"([{"keyboard":7,"channel":17},{"channel":2.5},"x"])");
    CHECK_FALSE(k.perf().routed());
    CHECK(rigtest::contains(k.e.call(R"({"v":1,"id":31,"op":"song","inputs":{}})"), "bad-request"));
    CHECK(rigtest::contains(
        k.e.call(R"({"v":1,"id":32,"op":"play","e":"on","n":60,"vel":90,"from":"in-1"})"), "bad-request"));
  }

  TEST_CASE("every layer on Any: per-source calls render bit for bit what the controller's netted calls did") {
    // two layers (a pad and a mono bass) so mono, pedal and the shared note all go through the netting
    const std::string P = patch({slot("synth", "warm-pad", 0.6), slot("organ", "gospel", 0.7, R"("mono":"lowest")")});
    Eng a, b;
    REQUIRE(a.use(P));
    REQUIRE(b.use(P));
    // a: what controller.js heldCount / updatePedal sent before KBD (source-less, netted)
    a.on(48, 0.10, 80);
    a.on(64, 0.20, 90);
    a.pedal(true, 0.25);
    a.off(48, 0.35);
    a.off(64, 0.40);
    a.pedal(false, 0.60);
    a.on(43, 0.70, 70);
    a.on(55, 0.72, 60);
    a.off(55, 0.80);
    a.off(43, 0.90);
    // b: every source's call with its source (what the controller sends to an engine with noteSource)
    auto on = [&](int n, double t, const std::string &f, int vel) {
      b.call(R"({"v":1,"op":"play","e":"on","n":)" + std::to_string(n) + ",\"vel\":" + std::to_string(vel) +
             ",\"when\":" + Eng::num(t) + f + "}");
    };
    auto off = [&](int n, double t, const std::string &f) {
      b.call(R"({"v":1,"op":"play","e":"off","n":)" + std::to_string(n) + ",\"when\":" + Eng::num(t) + f + "}");
    };
    auto ped = [&](bool d, double t, const std::string &f) {
      b.call(std::string(R"({"v":1,"op":"play","e":"pedal","down":)") + (d ? "true" : "false") + ",\"when\":" +
             Eng::num(t) + f + "}");
    };
    on(48, 0.10, FP, 80);
    on(48, 0.15, KS, 100);  // the same note on the other keyboard joins (no second note-on)
    on(64, 0.20, KS, 90);
    ped(true, 0.25, KS);
    off(48, 0.30, FP);  // still held by KS
    off(48, 0.35, KS);
    off(64, 0.40, KS);
    ped(true, 0.45, FP);   // the sustain stays down
    ped(false, 0.50, KS);  // still down (FP)
    ped(false, 0.60, FP);  // up: everything pedaled goes
    on(43, 0.70, PC, 70);
    on(55, 0.72, KS2, 60);
    off(55, 0.80, KS2);
    off(43, 0.90, PC);
    off(43, 0.91, PC);  // not held any more: nothing
    a.until(2.0);
    b.until(2.0);
    REQUIRE(a.L.size() == b.L.size());
    CHECK(t13::rms(a.L, 0.1, 2.0) > 1e-3);
    CHECK(std::memcmp(a.L.data(), b.L.data(), a.L.size() * sizeof(float)) == 0);
    CHECK(std::memcmp(a.R.data(), b.R.data(), a.R.size() * sizeof(float)) == 0);
    CHECK(b.model().perform().held().empty());
    CHECK(b.model().perform().soundingCount() == 0);
    CHECK_FALSE(b.model().perform().pedal());
  }

  TEST_CASE("a duplicate note-on from the same source strikes again (the controller lost step), filtered or not") {
    K k({probe(), probe(R"("highNote":127,"mono":"off")")});
    k.on(60, 0.10, FP);
    k.on(60, 0.12, FP);  // alone on the note: today's re-strike (noteOff + noteOn)
    k.on(60, 0.14, KS);
    k.on(60, 0.16, KS);  // another source holds it too: nothing
    k.e.until(0.2);
    CHECK(log() == "N60@0 N60@1 F60@0 F60@1 N60@0 N60@1 ");
    k.inputs(R"([{"keyboard":"FP-10"},null])");
    k.off(60, 0.20, KS);
    k.off(60, 0.21, FP);
    k.e.until(0.25);
    t14::clear();
    k.on(62, 0.30, FP);
    k.on(62, 0.32, FP);
    k.e.until(0.4);
    CHECK(log() == "N62@0 N62@1 F62@0 F62@1 N62@0 N62@1 ");
    CHECK(k.perf().sourcesHolding(62) == 1);
  }

  TEST_CASE("two inputs route to their own layers (keyboard by name, channel)") {
    K k({probe(), probe(), probe(), probe(R"("highNote":127,"mono":"off")")});
    k.inputs(R"([{"keyboard":"FP-10"},{"keyboard":"Keystation 49"},{"channel":2},null])");
    k.on(60, 0.10, FP);
    k.on(62, 0.12, KS);
    k.on(64, 0.14, KS2);  // Keystation channel 2: slot 1 (its keyboard), slot 2 (channel 2) and slot 3 (Any)
    k.on(65, 0.16, PC);   // the computer keys: the Any layer only
    k.e.until(0.3);
    CHECK(log() == "N60@0 N60@3 N62@1 N62@3 N64@1 N64@2 N64@3 N65@3 ");
    t14::clear();
    k.off(60, 0.30, FP);
    k.off(62, 0.31, KS);
    k.off(64, 0.32, KS2);
    k.off(65, 0.33, PC);
    k.e.until(0.4);
    CHECK(log() == "F60@0 F60@3 F62@1 F62@3 F64@1 F64@2 F64@3 F65@3 ");
    CHECK(k.perf().held().empty());
    CHECK(k.perf().soundingCount() == 0);
  }

  TEST_CASE("the same note on both keyboards: one voice per layer, released by its last holder") {
    K k({probe(), probe(), probe(R"("highNote":127,"mono":"off")")});
    k.inputs(R"([{"keyboard":"FP-10"},{"keyboard":"Keystation 49"},null])");
    k.on(60, 0.10, FP);
    k.on(60, 0.12, KS);
    k.e.until(0.2);
    CHECK(log() == "N60@0 N60@2 N60@1 ");  // the Any layer (2) is not struck again
    CHECK(k.perf().sourcesHolding(60) == 2);
    t14::clear();
    k.off(60, 0.20, FP);
    k.e.until(0.25);
    CHECK(log() == "F60@0 ");  // the Keystation still holds 60 on its own layer and on the Any layer
    t14::clear();
    k.off(60, 0.30, KS);
    k.e.until(0.35);
    CHECK(log() == "F60@2 F60@1 ");  // in the order the voices were started (one frame)
    CHECK(k.perf().held().empty());
  }

  TEST_CASE("the pedal on one keyboard doesn't hold the other's notes") {
    K k({probe(), probe(), probe(R"("highNote":127,"mono":"off")")});
    k.inputs(R"([{"keyboard":"FP-10"},{"keyboard":"Keystation 49"},null])");
    k.pedal(true, 0.05, FP);
    CHECK(k.perf().pedal());  // the readout: the sustain as a whole
    k.on(62, 0.10, KS);
    k.off(62, 0.15, KS);  // Keystation's notes: no pedal of its own, so released at once (its layer and Any)
    k.on(60, 0.20, FP);
    k.off(60, 0.25, FP);  // FP-10's notes: under its pedal
    k.e.until(0.3);
    CHECK(log() == "N62@1 N62@2 F62@1 F62@2 N60@0 N60@2 ");
    t14::clear();
    k.pedal(true, 0.30, KS);
    k.pedal(false, 0.35, KS);  // the Keystation's pedal lets go of nothing of the FP-10's
    k.e.until(0.4);
    CHECK(log() == "");
    k.pedal(false, 0.40, FP);
    k.e.until(0.45);
    CHECK(log() == "F60@0 F60@2 ");
    CHECK_FALSE(k.perf().pedal());
    CHECK(k.perf().pedaledCount() == 0);
  }

  TEST_CASE("unplugging a keyboard mid-note releases its notes and its pedal's (the controller's releaseSource)") {
    K k({probe(), probe(R"("highNote":127,"mono":"off")")});
    k.inputs(R"([{"keyboard":"FP-10"},null])");
    k.pedal(true, 0.05, FP);
    k.on(60, 0.10, FP);
    k.off(60, 0.12, FP);  // pedaled
    k.on(64, 0.14, FP);   // held
    k.on(67, 0.16, KS);   // the other keyboard's note keeps sounding
    k.e.until(0.2);
    t14::clear();
    // controller.js releaseSource(inputId) on 'disconnected': a note-off per held note, then the input's pedal up
    k.off(64, 0.20, FP);
    k.pedal(false, 0.20, FP);
    k.e.until(0.25);
    CHECK(log() == "F60@0 F60@1 F64@0 F64@1 ");  // the note-offs go under the pedal, its release lets all go
    CHECK(k.perf().held().size() == 1);  // 67 from the Keystation
    CHECK(k.perf().pedaledCount() == 0);
  }

  TEST_CASE("a mono layer shared by two keyboards keeps its line while either holds the note") {
    K k({probe(), probe(R"("highNote":127,"mono":"lowest")")});
    k.inputs(R"([{"keyboard":"FP-10"},null])");
    k.on(48, 0.10, FP);
    k.on(48, 0.12, KS);
    k.on(52, 0.14, KS);  // higher than the line: the lowest stays 48
    k.off(48, 0.16, FP);
    k.e.until(0.2);
    CHECK(log() == "N48@0 N48@1 F48@0 ");
    t14::clear();
    k.off(48, 0.20, KS);  // now the line moves to 52 (the probe has legatoTo, like the synths)
    k.off(52, 0.22, KS);
    k.e.until(0.3);
    CHECK(log() == "L48>52@1 F52@1 ");
  }

  TEST_CASE("filters switched on and off with notes held: nothing sticks") {
    K k({probe(), probe(R"("highNote":127,"mono":"off")")});
    // unfiltered: both keyboards hold 60 (one voice per layer), FP-10's pedal down
    k.on(60, 0.10, FP);
    k.on(60, 0.11, KS);
    k.pedal(true, 0.12, KS);
    k.e.until(0.15);
    CHECK(log() == "N60@0 N60@1 ");
    // a song with filters comes in while they are held
    k.inputs(R"([{"keyboard":"FP-10"},null])");
    t14::clear();
    k.on(62, 0.20, KS);  // slot 1 only now
    k.off(60, 0.21, FP);  // the old voices: still held by KS
    k.e.until(0.25);
    CHECK(log() == "N62@1 ");
    k.off(60, 0.30, KS);  // last holder, under the Keystation's pedal
    k.off(62, 0.31, KS);
    k.e.until(0.35);
    CHECK(log() == "N62@1 ");
    CHECK(k.perf().pedaledCount() == 3);
    k.inputs("[]");  // filters gone again
    k.pedal(false, 0.40, KS);
    k.e.until(0.45);
    CHECK(log() == "N62@1 F60@0 F60@1 F62@1 ");
    CHECK(k.perf().pedaledCount() == 0);
    CHECK(k.perf().soundingCount() == 0);
    CHECK(k.perf().held().empty());
  }

  TEST_CASE("an input's pedal that went up while the sustain as a whole held lets go when filters come on") {
    K k({probe(R"("highNote":127,"mono":"off")")});
    k.pedal(true, 0.05, FP);
    k.pedal(true, 0.06, KS);
    k.on(60, 0.10, KS);
    k.off(60, 0.12, KS);  // unfiltered: under the sustain as a whole (pedalPort 0)
    k.inputs(R"([null,{"keyboard":"FP-10"}])");  // filtered (slot 1 is empty, the flag counts)
    k.on(62, 0.14, KS);
    k.off(62, 0.16, KS);  // filtered: under the Keystation's pedal
    k.pedal(false, 0.18, KS);
    k.e.until(0.2);
    CHECK(log() == "N60@0 N62@0 F62@0 ");  // 60 stays: the FP-10 still holds the sustain
    k.pedal(false, 0.20, FP);
    k.e.until(0.25);
    CHECK(log() == "N60@0 N62@0 F62@0 F60@0 ");
    // panic clears every source's notes and pedals
    k.on(64, 0.30, FP);
    k.pedal(true, 0.30, KS);
    k.e.call(R"({"v":1,"id":22,"op":"play","e":"panic","when":0.32})");
    CHECK(k.perf().sourcesHolding(64) == 0);
    CHECK_FALSE(k.perf().pedal());
    k.e.until(0.35);
    t14::clear();
    k.on(64, 0.40, FP);  // plays again (the source no longer holds it)
    k.e.until(0.45);
    CHECK(log() == "N64@0 ");
  }
}
