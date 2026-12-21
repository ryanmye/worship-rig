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

/** "N60@0 F60@1 L48>52@1": note-ons / note-offs / fades / legato per layer (channel = the probe's origin slot). */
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

/** PLAYNOTES (D67): a plugin's note source aimed at one place (`from.slot`); slot -1 = not aimed. */
std::string plug(int slot) {
  return R"(,"from":{"port":"@plugin:local.test")" + (slot >= 0 ? R"(,"slot":)" + std::to_string(slot) : "") + "}";
}

const std::string FP = from("in-1", "FP-10", 1), KS = from("in-2", "Keystation 49", 1),
                  KS2 = from("in-2", "Keystation 49", 2), PC = from("@kb", "@computer", 0),
                  UI = from("@ui", "@computer", 0), NORD = from("in-3", "Nord", 1);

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
    k.on(65, 0.16, PC);   // the computer keys: every layer (D50, "Play every layer")
    k.e.until(0.3);
    CHECK(log() == "N60@0 N60@3 N62@1 N62@3 N64@1 N64@2 N64@3 N65@0 N65@1 N65@2 N65@3 ");
    t14::clear();
    k.off(60, 0.30, FP);
    k.off(62, 0.31, KS);
    k.off(64, 0.32, KS2);
    k.off(65, 0.33, PC);
    k.e.until(0.4);
    CHECK(log() == "F60@0 F60@3 F62@1 F62@3 F64@1 F64@2 F64@3 F65@0 F65@1 F65@2 F65@3 ");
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

  TEST_CASE("D50 one pedal: a keyboard that never sent a pedal message is held by any pedal (option C)") {
    K k({probe(), probe(), probe(R"("highNote":127,"mono":"off")")});
    k.inputs(R"([{"keyboard":"FP-10"},{"keyboard":"Keystation 49"},null])");
    k.pedal(true, 0.05, FP);
    CHECK(k.perf().pedal());  // the readout: the sustain as a whole
    CHECK(k.perf().pedalKnown("FP-10"));
    CHECK_FALSE(k.perf().pedalKnown("Keystation 49"));
    k.on(62, 0.10, KS);
    k.off(62, 0.15, KS);  // the Keystation has no pedal: the FP-10's holds its notes (its layer and Any)
    k.on(60, 0.20, FP);
    k.off(60, 0.25, FP);  // the FP-10's notes: under its own pedal
    k.e.until(0.3);
    CHECK(log() == "N62@1 N62@2 N60@0 N60@2 ");
    CHECK(k.perf().pedaledCount() == 4);
    t14::clear();
    k.pedal(false, 0.30, FP);  // the one pedal lets go of everything, in the order it was held
    k.e.until(0.35);
    CHECK(log() == "F62@1 F62@2 F60@0 F60@2 ");
    CHECK_FALSE(k.perf().pedal());
    CHECK(k.perf().pedaledCount() == 0);
    // a mono layer from the pedal-less keyboard: its final release waits for the FP-10's pedal too
    K m({probe(), probe(R"("highNote":127,"mono":"lowest")")});
    m.inputs(R"([{"keyboard":"FP-10"},null])");
    m.pedal(true, 0.05, FP);
    m.on(48, 0.10, KS);
    m.off(48, 0.12, KS);
    m.e.until(0.2);
    CHECK(log() == "N48@1 ");
    m.pedal(false, 0.20, FP);
    m.e.until(0.25);
    CHECK(log() == "N48@1 F48@1 ");
  }

  TEST_CASE("D50 two pedals: once a keyboard has sent a pedal message, its notes are held by its own pedal only") {
    K k({probe(), probe(), probe(R"("highNote":127,"mono":"off")")});
    k.inputs(R"([{"keyboard":"FP-10"},{"keyboard":"Keystation 49"},null])");
    k.pedal(false, 0.02, KS);  // the Keystation's first CC64 is "up" (the controller still sends it): it has a pedal
    CHECK(k.perf().pedalKnown("Keystation 49"));
    k.pedal(true, 0.05, FP);
    k.on(62, 0.10, KS);
    k.off(62, 0.15, KS);  // its own pedal is up: released at once, the FP-10's pedal doesn't hold it
    k.on(60, 0.20, FP);
    k.off(60, 0.25, FP);  // under the FP-10's pedal
    k.e.until(0.3);
    CHECK(log() == "N62@1 N62@2 F62@1 F62@2 N60@0 N60@2 ");
    t14::clear();
    k.pedal(true, 0.30, KS);
    k.on(64, 0.32, KS);
    k.off(64, 0.34, KS);  // under the Keystation's pedal
    k.pedal(false, 0.40, KS);  // lets go of its own only
    k.e.until(0.45);
    CHECK(log() == "N64@1 N64@2 F64@1 F64@2 ");
    t14::clear();
    k.pedal(false, 0.50, FP);
    k.e.until(0.55);
    CHECK(log() == "F60@0 F60@2 ");
    CHECK(k.perf().pedaledCount() == 0);
  }

  TEST_CASE("D50: a pedal-less keyboard's notes under the others' pedals go when the last of them goes up") {
    K k({probe(), probe(), probe(R"("highNote":127,"mono":"off")")});
    k.inputs(R"([{"keyboard":"FP-10"},{"keyboard":"Keystation 49"},null])");
    k.pedal(true, 0.05, FP);
    k.pedal(true, 0.06, KS);
    k.on(67, 0.10, NORD);  // a third keyboard, no pedal: the Any layer only
    k.off(67, 0.12, NORD);  // held by any pedal
    k.on(60, 0.14, KS);
    k.off(60, 0.16, KS);  // under the Keystation's pedal
    k.pedal(false, 0.20, KS);
    k.e.until(0.25);
    CHECK(log() == "N67@2 N60@1 N60@2 F60@1 F60@2 ");  // the Nord's 67 stays: the FP-10's pedal is still down
    t14::clear();
    k.pedal(false, 0.30, FP);
    k.e.until(0.35);
    CHECK(log() == "F67@2 ");
    CHECK(k.perf().pedaledCount() == 0);
  }

  TEST_CASE("D50: the memory is by device name (a re-plug keeps it), for the session (panic keeps it)") {
    K k({probe(), probe(R"("highNote":127,"mono":"off")")});
    k.inputs(R"([{"keyboard":"FP-10"},null])");
    k.pedal(true, 0.02, KS);
    // unplug: the controller's releaseSource sends the input's pedal up; the re-plugged Keystation is a new input id
    k.pedal(false, 0.04, KS);
    const std::string KSb = from("in-7", "Keystation 49", 1);
    k.pedal(true, 0.05, FP);
    k.on(62, 0.10, KSb);
    k.off(62, 0.12, KSb);  // still the Keystation, which has a pedal (up): not held by the FP-10's
    k.e.until(0.2);
    CHECK(log() == "N62@1 F62@1 ");
    k.e.call(R"({"v":1,"id":22,"op":"play","e":"panic","when":0.2})");
    CHECK(k.perf().pedalKnown("Keystation 49"));
    CHECK(k.perf().pedalKnown("FP-10"));
    // an input whose first calls came without a name (no 'devices' event yet): its pedal counts for the name
    K u({probe(), probe(R"("highNote":127,"mono":"off")")});
    u.inputs(R"([{"keyboard":"FP-10"},null])");
    u.pedal(false, 0.02, from("in-9", "", 1));
    CHECK(u.perf().pedalKnown("\x1fin-9"));
    u.pedal(true, 0.03, FP);
    u.on(62, 0.10, from("in-9", "Nord", 1));
    u.off(62, 0.12, from("in-9", "Nord", 1));  // the Nord (named now) has a pedal: the FP-10's doesn't hold it
    u.e.until(0.2);
    CHECK(u.perf().pedalKnown("Nord"));
    CHECK(log() == "N62@1 F62@1 ");
  }

  TEST_CASE("D50: the on-screen keys and the computer keys play every layer, under the same pedal rule") {
    K k({probe(), probe(), probe(R"("highNote":127,"mono":"off")")});
    k.inputs(R"([{"keyboard":"FP-10"},{"keyboard":"Keystation 49","channel":2},null])");
    k.on(60, 0.10, UI);
    k.on(62, 0.11, PC);
    k.e.until(0.2);
    CHECK(log() == "N60@0 N60@1 N60@2 N62@0 N62@1 N62@2 ");
    t14::clear();
    k.pedal(true, 0.20, FP);
    k.off(60, 0.22, UI);  // the on-screen keys never sent a pedal: the FP-10's holds them
    k.e.until(0.25);
    CHECK(log() == "");
    k.pedal(true, 0.30, UI);  // the on-screen pedal: now the computer keyboard ('@computer') has its own
    k.pedal(false, 0.31, UI);
    k.off(62, 0.32, PC);  // the computer keys share the name: released (their pedal is up)
    k.pedal(false, 0.40, FP);
    k.e.until(0.45);
    CHECK(log() == "F62@0 F62@1 F62@2 F60@0 F60@1 F60@2 ");
    CHECK(k.perf().pedaledCount() == 0);
    CHECK(k.perf().held().empty());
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

  // kbd2-skeptic: the D50 rule's orderings the builder's cases don't pin (stuck notes / wrong releases)
  TEST_CASE("kbd2-skeptic: a pedal-less keyboard's note held by pedal A, then B pressed: released by the last up") {
    K k({probe(), probe(), probe(R"("highNote":127,"mono":"off")")});
    k.inputs(R"([{"keyboard":"FP-10"},{"keyboard":"Keystation 49"},null])");
    k.pedal(false, 0.01, NORD);  // the Nord has a pedal (at rest)
    // (a) A down, note let go, B down, A up (still held: B), B up (released)
    k.pedal(true, 0.02, FP);
    k.on(62, 0.05, KS);
    k.off(62, 0.06, KS);
    k.pedal(true, 0.08, NORD);
    k.pedal(false, 0.10, FP);
    k.e.until(0.12);
    CHECK(log() == "N62@1 N62@2 ");
    k.pedal(false, 0.15, NORD);
    k.e.until(0.18);
    CHECK(log() == "N62@1 N62@2 F62@1 F62@2 ");
    t14::clear();
    // (b) A down, note let go, B down, B up (still held: A), A up (released)
    k.pedal(true, 0.20, FP);
    k.on(64, 0.21, KS);
    k.off(64, 0.22, KS);
    k.pedal(true, 0.23, NORD);
    k.pedal(false, 0.25, NORD);
    k.e.until(0.27);
    CHECK(log() == "N64@1 N64@2 ");
    k.pedal(false, 0.30, FP);
    k.e.until(0.33);
    CHECK(log() == "N64@1 N64@2 F64@1 F64@2 ");
    CHECK(k.perf().pedaledCount() == 0);
    CHECK_FALSE(k.perf().pedal());
  }

  TEST_CASE("kbd2-skeptic: a keyboard's first pedal message while another pedal holds its notes: nothing sticks") {
    K k({probe(), probe(), probe(R"("highNote":127,"mono":"off")")});
    k.inputs(R"([{"keyboard":"FP-10"},{"keyboard":"Keystation 49"},null])");
    k.pedal(true, 0.02, FP);
    k.on(60, 0.05, KS);
    k.off(60, 0.06, KS);  // under any pedal (the Keystation has none yet)
    k.on(62, 0.07, KS);   // still held on the key
    k.pedal(false, 0.08, KS);  // its first CC64, "up": it has a pedal now
    CHECK(k.perf().pedalKnown("Keystation 49"));
    k.off(62, 0.09, KS);  // its own pedal is up: released at once
    k.e.until(0.1);
    CHECK(log() == "N60@1 N60@2 N62@1 N62@2 F62@1 F62@2 ");  // 60 stays under the sustain as a whole
    t14::clear();
    k.pedal(true, 0.10, KS);
    k.pedal(false, 0.12, KS);  // the Keystation's pedal never held 60: still held (the FP-10's is down)
    k.e.until(0.14);
    CHECK(log() == "");
    k.pedal(false, 0.15, FP);  // the last pedal up: 60 goes
    k.e.until(0.18);
    CHECK(log() == "F60@1 F60@2 ");
    CHECK(k.perf().pedaledCount() == 0);
    // a key held while its keyboard's first CC64 is a "down": the note goes under that pedal
    t14::clear();
    K m({probe(), probe(R"("highNote":127,"mono":"off")")});
    m.inputs(R"([{"keyboard":"FP-10"},null])");
    m.pedal(true, 0.02, FP);
    m.on(48, 0.05, NORD);
    m.pedal(true, 0.06, NORD);
    m.off(48, 0.07, NORD);
    m.pedal(false, 0.10, FP);  // not the Nord's pedal
    m.e.until(0.12);
    CHECK(log() == "N48@1 ");
    m.pedal(false, 0.15, NORD);
    m.e.until(0.18);
    CHECK(log() == "N48@1 F48@1 ");
    CHECK(m.perf().pedaledCount() == 0);
  }

  TEST_CASE("kbd2-skeptic: unplugging the pedal's keyboard lets go of the pedal-less keyboard's notes it held") {
    K k({probe(), probe(), probe(R"("highNote":127,"mono":"off")")});
    k.inputs(R"([{"keyboard":"FP-10"},{"keyboard":"Keystation 49"},null])");
    k.pedal(true, 0.02, FP);
    k.on(60, 0.05, KS);
    k.off(60, 0.06, KS);
    k.on(64, 0.07, FP);
    // the controller's releaseSource('in-1'): its note-offs (its pedal still down), then its pedal up
    k.off(64, 0.10, FP);
    k.pedal(false, 0.10, FP);
    k.e.until(0.12);
    CHECK(log() == "N60@1 N60@2 N64@0 N64@2 F60@1 F60@2 F64@0 F64@2 ");  // pedaled order
    CHECK(k.perf().pedaledCount() == 0);
    CHECK_FALSE(k.perf().pedal());
    // re-plugged (a new input id, same name): still "with a pedal"; the pedal-less Keystation's notes are free
    t14::clear();
    k.on(62, 0.20, KS);
    k.off(62, 0.21, KS);
    k.e.until(0.23);
    CHECK(log() == "N62@1 N62@2 F62@1 F62@2 ");
  }

  TEST_CASE("kbd2-skeptic: filters off and on again with notes under two keyboards' pedals: nothing sticks") {
    K k({probe(), probe(), probe(R"("highNote":127,"mono":"off")")});
    k.inputs(R"([{"keyboard":"FP-10"},{"keyboard":"Keystation 49"},null])");
    k.pedal(true, 0.02, FP);
    k.pedal(true, 0.03, KS);
    k.on(60, 0.05, FP);
    k.off(60, 0.06, FP);  // under the FP-10's pedal
    k.inputs("[]");  // a song with every layer on Any
    k.pedal(false, 0.10, FP);  // today's rule: the sustain as a whole is still down (the Keystation's)
    k.e.until(0.12);
    CHECK(log() == "N60@0 N60@2 ");
    k.on(62, 0.13, KS);
    k.off(62, 0.14, KS);
    k.inputs(R"([{"keyboard":"FP-10"},{"keyboard":"Keystation 49"},null])");  // filters back on
    k.e.until(0.16);
    // repedal at the inputs call (no `when`: now, before 62's frame): the FP-10's pedal is up
    CHECK(log() == "N60@0 N60@2 F60@0 F60@2 N62@0 N62@1 N62@2 ");
    k.pedal(false, 0.20, KS);
    k.e.until(0.22);
    CHECK(log() == "N60@0 N60@2 F60@0 F60@2 N62@0 N62@1 N62@2 F62@0 F62@1 F62@2 ");
    CHECK(k.perf().pedaledCount() == 0);
    CHECK_FALSE(k.perf().pedal());
  }

  TEST_CASE("kbd2-skeptic: two keyboards with one name share the pedal; either one's pedal-up only when both up") {
    K k({probe(), probe(R"("highNote":127,"mono":"off")")});
    k.inputs(R"([{"keyboard":"FP-10"},null])");
    const std::string FPb = from("in-5", "FP-10", 1);
    k.pedal(true, 0.02, FP);
    k.pedal(true, 0.03, FPb);
    k.on(60, 0.05, FPb);
    k.off(60, 0.06, FPb);
    k.pedal(false, 0.08, FPb);  // the other FP-10's pedal is still down
    k.e.until(0.1);
    CHECK(log() == "N60@0 N60@1 ");
    k.pedal(false, 0.12, FP);
    k.e.until(0.14);
    CHECK(log() == "N60@0 N60@1 F60@0 F60@1 ");
    CHECK(k.perf().pedaledCount() == 0);
  }

  TEST_CASE("kbd2-skeptic: panic with a pedal-less keyboard's notes held; the rule holds afterwards") {
    K k({probe(), probe(), probe(R"("highNote":127,"mono":"off")")});
    k.inputs(R"([{"keyboard":"FP-10"},{"keyboard":"Keystation 49"},null])");
    k.pedal(true, 0.02, FP);
    k.on(60, 0.05, KS);
    k.off(60, 0.06, KS);
    k.e.call(R"({"v":1,"id":22,"op":"play","e":"panic","when":0.08})");
    CHECK(k.perf().pedaledCount() == 0);
    CHECK_FALSE(k.perf().pedal());
    k.e.until(0.1);
    t14::clear();
    k.on(62, 0.12, KS);
    k.off(62, 0.13, KS);  // no pedal down after the panic: released
    k.pedal(true, 0.15, FP);  // the controller's next CC64 from the FP-10
    k.on(64, 0.16, KS);
    k.off(64, 0.17, KS);  // held by the FP-10's again
    k.e.until(0.2);
    CHECK(log() == "N62@1 N62@2 F62@1 F62@2 N64@1 N64@2 ");
    k.pedal(false, 0.22, FP);
    k.e.until(0.25);
    CHECK(log() == "N62@1 N62@2 F62@1 F62@2 N64@1 N64@2 F64@1 F64@2 ");
  }

  // KBD3 (D50 amendment, Ryan 2026-11-29: "potentially this could be annoying", kbd2-skeptic O1 / question 2): a voice
  // on a layer that takes both keyboards, held on both, sounds while either still holds it (its key, or its pedal)
  TEST_CASE("KBD3: the FP-10's pedal only: the shared note waits for it, in both release orders (pad and mono)") {
    K k({probe(), probe(), probe(R"("highNote":127,"mono":"off")")});
    k.inputs(R"([{"keyboard":"FP-10"},{"keyboard":"Keystation 49"},null])");
    k.pedal(false, 0.01, KS);  // both keyboards have a pedal; only the FP-10's goes down
    k.pedal(true, 0.02, FP);
    k.on(60, 0.05, FP);
    k.on(60, 0.06, KS);
    k.e.until(0.08);
    CHECK(log() == "N60@0 N60@2 N60@1 ");  // one Any voice, two holders
    t14::clear();
    // (a) the FP-10 lets go first (its pedal down), then the Keystation (its pedal up): the Any voice stays
    k.off(60, 0.10, FP);
    k.off(60, 0.11, KS);
    k.e.until(0.13);
    CHECK(log() == "F60@1 ");  // before KBD3: "F60@1 F60@2 " (the last releaser's pedal decided)
    CHECK(k.perf().pedaledCount() == 2);
    k.pedal(false, 0.15, FP);
    k.e.until(0.17);
    CHECK(log() == "F60@1 F60@0 F60@2 ");
    t14::clear();
    // (b) the Keystation first, then the FP-10: held by the FP-10's pedal (as before)
    k.pedal(true, 0.20, FP);
    k.on(62, 0.21, FP);
    k.on(62, 0.22, KS);
    k.off(62, 0.23, KS);
    k.off(62, 0.24, FP);
    k.e.until(0.26);
    CHECK(log() == "N62@0 N62@2 N62@1 F62@1 ");
    k.pedal(false, 0.28, FP);
    k.e.until(0.30);
    CHECK(log() == "N62@0 N62@2 N62@1 F62@1 F62@0 F62@2 ");
    CHECK(k.perf().pedaledCount() == 0);
    CHECK(k.perf().held().empty());
    CHECK(k.perf().soundingCount() == 0);
    // a mono Any layer: its final release waits for the FP-10's pedal too, in either order
    t14::clear();
    K m({probe(), probe(R"("highNote":127,"mono":"lowest")")});
    m.inputs(R"([{"keyboard":"FP-10"},null])");
    m.pedal(false, 0.01, KS);
    m.pedal(true, 0.02, FP);
    m.on(48, 0.05, FP);
    m.on(48, 0.06, KS);
    m.off(48, 0.07, FP);
    m.off(48, 0.08, KS);
    m.e.until(0.1);
    CHECK(log() == "N48@0 N48@1 ");  // layer 0 under the pedal, the mono line held
    m.pedal(false, 0.12, FP);
    m.e.until(0.14);
    CHECK(log() == "N48@0 N48@1 F48@0 F48@1 ");
    t14::clear();
    m.pedal(true, 0.20, FP);
    m.on(50, 0.21, KS);
    m.on(50, 0.22, FP);
    m.off(50, 0.23, KS);
    m.off(50, 0.24, FP);
    m.pedal(false, 0.26, FP);
    m.e.until(0.28);
    CHECK(log() == "N50@1 N50@0 F50@0 F50@1 ");
  }

  TEST_CASE("KBD3: the Keystation's pedal only, and both pedals: the voice goes when its last pedal is up") {
    K k({probe(), probe(), probe(R"("highNote":127,"mono":"off")")});
    k.inputs(R"([{"keyboard":"FP-10"},{"keyboard":"Keystation 49"},null])");
    k.pedal(false, 0.01, FP);
    // pedal B only: the Keystation lets go first (its pedal down), the FP-10 last (its pedal up)
    k.pedal(true, 0.02, KS);
    k.on(60, 0.05, FP);
    k.on(60, 0.06, KS);
    k.off(60, 0.07, KS);
    k.off(60, 0.08, FP);
    k.e.until(0.1);
    CHECK(log() == "N60@0 N60@2 N60@1 F60@0 ");  // the FP-10's own layer goes; the Any voice stays (the Keystation's)
    k.pedal(false, 0.12, KS);
    k.e.until(0.14);
    CHECK(log() == "N60@0 N60@2 N60@1 F60@0 F60@1 F60@2 ");
    t14::clear();
    // both pedals, the FP-10's lifted first, then the Keystation's
    k.pedal(true, 0.20, FP);
    k.pedal(true, 0.21, KS);
    k.on(62, 0.22, FP);
    k.on(62, 0.23, KS);
    k.off(62, 0.24, FP);
    k.off(62, 0.25, KS);
    k.pedal(false, 0.27, FP);
    k.e.until(0.29);
    CHECK(log() == "N62@0 N62@2 N62@1 F62@0 ");  // the Any voice: still the Keystation's pedal
    k.pedal(false, 0.30, KS);
    k.e.until(0.32);
    CHECK(log() == "N62@0 N62@2 N62@1 F62@0 F62@2 F62@1 ");
    t14::clear();
    // both pedals, the Keystation's lifted first, then the FP-10's (before KBD3 the Any voice went with the first)
    k.pedal(true, 0.40, FP);
    k.pedal(true, 0.41, KS);
    k.on(64, 0.42, FP);
    k.on(64, 0.43, KS);
    k.off(64, 0.44, FP);
    k.off(64, 0.45, KS);
    k.pedal(false, 0.47, KS);
    k.e.until(0.49);
    CHECK(log() == "N64@0 N64@2 N64@1 F64@1 ");  // the Any voice: still the FP-10's pedal
    k.pedal(false, 0.50, FP);
    k.e.until(0.52);
    CHECK(log() == "N64@0 N64@2 N64@1 F64@1 F64@0 F64@2 ");
    CHECK(k.perf().pedaledCount() == 0);
    CHECK_FALSE(k.perf().pedal());
    // a pedal that went up and down again while the other keyboard still held the key doesn't catch the note
    t14::clear();
    k.pedal(true, 0.60, FP);
    k.on(65, 0.61, FP);
    k.on(65, 0.62, KS);
    k.off(65, 0.63, FP);  // the FP-10's pedal holds the Any voice too
    k.pedal(false, 0.64, FP);  // ... not any more
    k.pedal(true, 0.65, FP);   // pressed again: it holds what the FP-10 lets go of from now on
    k.off(65, 0.66, KS);  // the Keystation's pedal is up: the Any voice goes
    k.e.until(0.68);
    CHECK(log() == "N65@0 N65@2 N65@1 F65@0 F65@2 F65@1 ");
    k.pedal(false, 0.70, FP);
    CHECK(k.perf().pedaledCount() == 0);
  }

  TEST_CASE("KBD3: a pedal-less keyboard and one with a pedal share a note: held by that pedal either way") {
    K k({probe(), probe(R"("highNote":127,"mono":"off")")});
    k.inputs(R"([{"keyboard":"FP-10"},null])");
    k.pedal(true, 0.02, FP);  // the Nord never sends a pedal message: any pedal holds its notes
    k.on(60, 0.05, FP);
    k.on(60, 0.06, NORD);
    k.off(60, 0.07, FP);
    k.off(60, 0.08, NORD);
    k.on(62, 0.10, NORD);
    k.on(62, 0.11, FP);
    k.off(62, 0.12, NORD);
    k.off(62, 0.13, FP);
    k.e.until(0.15);
    CHECK(log() == "N60@0 N60@1 N62@1 N62@0 ");
    CHECK(k.perf().pedaledCount() == 4);
    k.pedal(false, 0.20, FP);
    k.e.until(0.22);
    CHECK(log() == "N60@0 N60@1 N62@1 N62@0 F60@0 F60@1 F62@1 F62@0 ");  // pedaled order
    t14::clear();
    // with the FP-10's pedal up the Nord's release isn't held, whatever the FP-10 did before
    k.pedal(true, 0.30, FP);
    k.on(64, 0.31, FP);
    k.on(64, 0.32, NORD);
    k.off(64, 0.33, FP);
    k.pedal(false, 0.34, FP);
    k.off(64, 0.35, NORD);
    k.e.until(0.37);
    CHECK(log() == "N64@0 N64@1 F64@0 F64@1 ");
    CHECK(k.perf().pedaledCount() == 0);
    // the on-screen keys (they play every layer) and the FP-10 on the FP-10's layer: one voice, the same rule
    t14::clear();
    k.pedal(true, 0.40, UI);
    k.pedal(false, 0.41, UI);  // the on-screen pedal: '@computer' has its own (up)
    k.pedal(true, 0.42, FP);
    k.on(67, 0.43, FP);
    k.on(67, 0.44, UI);
    k.off(67, 0.45, FP);
    k.off(67, 0.46, UI);
    k.e.until(0.48);
    CHECK(log() == "N67@0 N67@1 ");  // held: the FP-10 still holds it with its pedal
    k.pedal(false, 0.50, FP);
    k.e.until(0.52);
    CHECK(log() == "N67@0 N67@1 F67@0 F67@1 ");
  }

  TEST_CASE("KBD3: a re-strike from the other keyboard joins or re-strikes as KBD did (no extra voice)") {
    K k({probe(), probe(), probe(R"("highNote":127,"mono":"off")")});
    k.inputs(R"([{"keyboard":"FP-10"},{"keyboard":"Keystation 49"},null])");
    k.pedal(false, 0.01, KS);
    k.pedal(true, 0.02, FP);
    k.on(60, 0.05, FP);
    k.on(60, 0.06, KS);
    k.off(60, 0.07, FP);  // the Any voice: the Keystation's key and the FP-10's pedal
    k.on(60, 0.08, FP);   // the FP-10 again: its own layer re-strikes its pedaled voice, the Any voice is joined
    k.e.until(0.1);
    CHECK(log() == "N60@0 N60@2 N60@1 D60@0 N60@0 ");
    t14::clear();
    k.off(60, 0.10, FP);
    k.off(60, 0.11, KS);  // both let go: under the FP-10's pedal
    k.on(60, 0.12, KS);   // a pedaled voice struck again: faded and started again (startSlot, as one keyboard)
    k.e.until(0.14);
    CHECK(log() == "F60@1 N60@1 D60@2 N60@2 ");
    k.off(60, 0.15, KS);
    k.pedal(false, 0.16, FP);
    k.e.until(0.18);
    CHECK(log() == "F60@1 N60@1 D60@2 N60@2 F60@1 F60@2 F60@0 ");
    CHECK(k.perf().pedaledCount() == 0);
    CHECK(k.perf().soundingCount() == 0);
  }

  TEST_CASE("KBD3: filters off and on while a pedal holds a shared note: nothing sticks, nothing is caught late") {
    K k({probe(), probe(), probe(R"("highNote":127,"mono":"off")")});
    const std::string F = R"([{"keyboard":"FP-10"},{"keyboard":"Keystation 49"},null])";
    k.inputs(F);
    k.pedal(false, 0.01, KS);
    k.pedal(true, 0.02, FP);
    k.on(60, 0.05, FP);
    k.on(60, 0.06, KS);
    k.off(60, 0.07, FP);  // the FP-10's pedal on the Any voice
    k.inputs("[]");       // an Any-only song
    k.pedal(false, 0.10, FP);  // the sustain as a whole up: the FP-10's pedaled layer-0 voice goes
    k.inputs(F);  // filters back on: the pedal left on the Any voice while they were off is up
    k.off(60, 0.12, KS);  // the Keystation's pedal is up: released
    k.e.until(0.14);
    CHECK(log() == "N60@0 N60@2 N60@1 F60@0 F60@2 F60@1 ");
    CHECK(k.perf().pedaledCount() == 0);
    t14::clear();
    // the last holder lets go while filters are off: today's rule (the sustain as a whole)
    k.pedal(true, 0.20, FP);
    k.on(62, 0.21, FP);
    k.on(62, 0.22, KS);
    k.off(62, 0.23, FP);
    k.inputs("[]");
    k.off(62, 0.24, KS);  // the FP-10's pedal is down: held
    k.e.until(0.26);
    CHECK(log() == "N62@0 N62@2 N62@1 ");
    k.inputs(F);
    k.pedal(false, 0.30, FP);
    k.e.until(0.32);
    CHECK(log() == "N62@0 N62@2 N62@1 F62@0 F62@2 F62@1 ");
    CHECK(k.perf().pedaledCount() == 0);
    CHECK(k.perf().soundingCount() == 0);
    CHECK(k.perf().held().empty());
  }

  TEST_CASE("KBD3: panic and unplug with a shared note held by one keyboard's pedal") {
    K k({probe(), probe(), probe(R"("highNote":127,"mono":"off")")});
    k.inputs(R"([{"keyboard":"FP-10"},{"keyboard":"Keystation 49"},null])");
    k.pedal(false, 0.01, KS);
    k.pedal(true, 0.02, FP);
    k.on(60, 0.05, FP);
    k.on(60, 0.06, KS);
    k.off(60, 0.07, FP);
    k.e.call(R"({"v":1,"id":22,"op":"play","e":"panic","when":0.08})");
    CHECK(k.perf().soundingCount() == 0);
    CHECK(k.perf().pedaledCount() == 0);
    CHECK(k.perf().sourcesHolding(60) == 0);
    k.off(60, 0.09, KS);  // the controller cleared it too; a stray one changes nothing
    k.e.until(0.1);
    t14::clear();
    // the rule holds after the panic (the FP-10's next CC64 after the panic is a down)
    k.pedal(true, 0.12, FP);
    k.on(62, 0.13, FP);
    k.on(62, 0.14, KS);
    k.off(62, 0.15, FP);
    k.off(62, 0.16, KS);
    k.e.until(0.18);
    CHECK(log() == "N62@0 N62@2 N62@1 F62@1 ");
    k.pedal(false, 0.19, FP);
    k.e.until(0.2);
    t14::clear();
    // unplug the FP-10 (its pedal down) while both hold 64: releaseSource sends its note-off, then its pedal up; the
    // Keystation still holds the key, and its release (its pedal up) is not held by the gone FP-10's pedal
    k.pedal(true, 0.30, FP);
    k.on(64, 0.31, FP);
    k.on(64, 0.32, KS);
    k.off(64, 0.33, FP);
    k.pedal(false, 0.33, FP);
    k.e.until(0.35);
    CHECK(log() == "N64@0 N64@2 N64@1 F64@0 ");
    k.off(64, 0.36, KS);
    k.e.until(0.38);
    CHECK(log() == "N64@0 N64@2 N64@1 F64@0 F64@2 F64@1 ");
    t14::clear();
    // unplug the Keystation (pedal-up, the last key holder) while the FP-10's pedal holds the shared note: still
    // held by the FP-10's pedal, which lets it go
    k.pedal(true, 0.40, FP);
    k.on(65, 0.41, FP);
    k.on(65, 0.42, KS);
    k.off(65, 0.43, FP);
    k.off(65, 0.44, KS);
    k.pedal(false, 0.44, KS);  // releaseSource's pedal up (here a no-op: its pedal was up)
    k.e.until(0.46);
    CHECK(log() == "N65@0 N65@2 N65@1 F65@1 ");
    k.pedal(false, 0.50, FP);
    k.e.until(0.52);
    CHECK(log() == "N65@0 N65@2 N65@1 F65@1 F65@0 F65@2 ");
    CHECK(k.perf().pedaledCount() == 0);
    CHECK(k.perf().soundingCount() == 0);
    CHECK_FALSE(k.perf().pedal());
  }

  // kbd3-skeptic F1: the builder's "known edge" (a pedal lifted and pressed again while filters are off, with the
  // other keyboard still holding the key): the pedal left on the shared voice came off only at that pedal's next lift
  TEST_CASE("kbd3-skeptic: a pedal lifted and pressed again while filters are off doesn't hold the shared voice") {
    K k({probe(), probe(), probe(R"("highNote":127,"mono":"off")")});
    const std::string F = R"([{"keyboard":"FP-10"},{"keyboard":"Keystation 49"},null])";
    k.inputs(F);
    k.pedal(false, 0.01, KS);
    k.pedal(true, 0.02, FP);
    k.on(60, 0.05, FP);
    k.on(60, 0.06, KS);
    k.off(60, 0.07, FP);  // the FP-10's pedal on the Any voice (layer 2); its own layer 0 under its pedal
    k.inputs("[]");
    k.pedal(false, 0.10, FP);  // every pedal up: layer 0 goes (the sustain as a whole), the Any voice's pedal too
    k.pedal(true, 0.11, FP);   // pressed again: it holds only what the FP-10 lets go of from now on
    k.inputs(F);
    k.off(60, 0.12, KS);  // the Keystation's pedal is up: the Any voice goes (before F1: it rang until 0.20)
    k.e.until(0.14);
    CHECK(log() == "N60@0 N60@2 N60@1 F60@0 F60@2 F60@1 ");
    CHECK(k.perf().pedaledCount() == 0);
    k.pedal(false, 0.20, FP);
    k.e.until(0.22);
    t14::clear();
    // the same with the Keystation's pedal down throughout (the sustain as a whole never goes up while unrouted)
    k.pedal(true, 0.30, KS);
    k.pedal(true, 0.31, FP);
    k.on(62, 0.32, FP);
    k.on(62, 0.33, KS);
    k.off(62, 0.34, FP);  // layer 0 under the FP-10's pedal; the FP-10's pedal on the Any voice
    k.inputs("[]");
    k.pedal(false, 0.36, FP);  // the OR keeps sounding (the Keystation's pedal): nothing goes
    k.pedal(true, 0.37, FP);
    k.inputs(F);
    k.off(62, 0.38, KS);  // the Keystation lets go with its pedal down: layers 1 and 2 under its pedal
    k.pedal(false, 0.40, KS);  // the Any voice goes with it (before F1: it waited for the FP-10's next lift)
    k.e.until(0.42);
    CHECK(log() == "N62@0 N62@2 N62@1 F62@2 F62@1 ");
    CHECK(k.perf().pedaledCount() == 1);  // layer 0 (the FP-10's own): under its pedal, as KBD2's repedal leaves it
    k.pedal(false, 0.44, FP);
    k.e.until(0.46);
    CHECK(log() == "N62@0 N62@2 N62@1 F62@2 F62@1 F62@0 ");
    CHECK(k.perf().pedaledCount() == 0);
    CHECK(k.perf().soundingCount() == 0);
  }

  // kbd3-skeptic: what the reference model in kbd-fuzz leaves out: a mono line and a numeric pedalHold
  TEST_CASE("kbd3-skeptic: three keyboards on a mono Any layer; a pedalHold layer times from the last release") {
    K k({probe(R"("highNote":127,"mono":"lowest")"), probe(R"("highNote":127,"mono":"off","pedalHold":2)"),
         probe(R"("highNote":127,"mono":"off")")});
    k.inputs(R"([null,null,{"keyboard":"Nobody"}])");  // routed; layers 0 and 1 on Any (the Nord: no pedal)
    k.pedal(false, 0.01, KS);
    k.pedal(true, 0.02, FP);
    k.pedal(true, 0.03, KS);
    k.on(48, 0.05, FP);
    k.on(48, 0.06, KS);
    k.on(48, 0.07, NORD);
    k.off(48, 0.08, FP);    // the FP-10's pedal on both voices
    k.off(48, 0.09, NORD);  // the Nord's: any pedal (the sustain as a whole)
    k.off(48, 0.30, KS);    // the Keystation's (down): the mono line and the pedalHold voice wait for all three
    k.e.until(0.32);
    CHECK(log() == "N48@0 N48@1 ");
    k.pedal(false, 0.33, FP);  // the Keystation's pedal and the sustain as a whole still hold them
    k.e.until(0.35);
    CHECK(log() == "N48@0 N48@1 ");
    // pedalHold 2 s (its minimum) from the last release (0.30): the 25 % fade at 2.30, not 2.08 (the FP-10's)
    k.e.until(2.25);
    CHECK(log() == "N48@0 N48@1 ");
    k.e.until(2.34);
    CHECK(log() == "N48@0 N48@1 D48@1 ");
    k.pedal(false, 2.40, KS);  // the last pedal up: the mono line goes
    k.e.until(2.42);
    CHECK(log() == "N48@0 N48@1 D48@1 F48@0 ");
    CHECK(k.perf().pedaledCount() == 0);
    t14::clear();
    // the line moves to another keyboard's note: that note's own keyboard decides (its pedal is up: it goes)
    k.pedal(true, 2.50, FP);
    k.on(50, 2.51, FP);
    k.on(55, 2.52, KS);
    k.off(50, 2.53, FP);  // the line glides to the Keystation's 55 (the FP-10's pedal holds 50 on layer 1 only)
    k.off(55, 2.54, KS);
    k.e.until(2.56);
    CHECK(log() == "N50@0 N50@1 N55@1 L50>55@0 F55@0 F55@1 ");
    k.pedal(false, 2.57, FP);
    k.e.until(2.59);
    CHECK(log() == "N50@0 N50@1 N55@1 L50>55@0 F55@0 F55@1 F50@1 ");
    CHECK(k.perf().pedaledCount() == 0);
    CHECK(k.perf().soundingCount() == 0);
  }

  TEST_CASE("PLAYNOTES: hello minor 8 and noteSlot; an aimed note plays its one place, whatever range or filter") {
    // places: 0 a split (C4 and up), 1 a split (below C4), 2 filtered to the FP-10, 3 empty
    K k({probe(R"("lowNote":60,"highNote":127)"), probe(R"("lowNote":0,"highNote":59)"),
         probe(R"("lowNote":0,"highNote":127)"), "null"});
    const std::string h = k.e.call(R"({"v":1,"op":"hello","protocol":1,"id":12})");
    const std::size_t mi = h.find("\"minor\":");
    REQUIRE(mi != std::string::npos);
    CHECK(std::strtol(h.c_str() + mi + 8, nullptr, 10) >= 8);
    CHECK(rigtest::contains(h, "\"noteSlot\""));
    k.on(48, 0.10, plug(0));  // below place 0's range: plays there anyway (the plugin chose it), nowhere else
    k.on(72, 0.12, plug(1));  // above place 1's range
    k.e.until(0.2);
    CHECK(log() == "N48@0 N72@1 ");
    t14::clear();
    k.on(50, 0.20, plug(3));   // an empty place: skipped
    k.on(52, 0.21, plug(9));   // a place the song doesn't have: skipped
    k.on(54, 0.22, plug(-1));  // not aimed: every place whose range covers it (1 and 2)
    k.e.until(0.3);
    CHECK(log() == "N54@1 N54@2 ");
    t14::clear();
    k.inputs(R"([null,null,{"keyboard":"FP-10"},null])");
    k.on(55, 0.30, plug(2));   // aimed at the filtered place: plays (the filter is for the player's keyboards)
    k.on(57, 0.31, plug(-1));  // not aimed: the filtered place doesn't take plugin notes
    k.e.until(0.4);
    CHECK(log() == "N55@2 N57@1 ");
    t14::clear();
    for (int n : {48, 72, 50, 52, 54, 55, 57}) k.off(n, 0.40, plug(n == 48 ? 0 : n == 72 ? 1 : n == 50 ? 3 : n == 52 ? 9
                                                                  : n == 55 ? 2 : -1));
    k.e.until(0.5);
    CHECK(log() == "F48@0 F72@1 F54@1 F54@2 F55@2 F57@1 ");
    CHECK(k.perf().held().empty());
    CHECK(k.perf().soundingCount() == 0);
  }

  TEST_CASE("PLAYNOTES: aimed and unaimed sources of one note, no filters: each holds only its own voices") {
    K k({probe(R"("lowNote":0,"highNote":127)"), probe(R"("lowNote":0,"highNote":127)"),
         probe(R"("lowNote":0,"highNote":127)")});
    // the plugin's note on place 1, then the player's same note: the player gets every place, sharing place 1
    k.on(60, 0.10, plug(1));
    k.on(60, 0.12, FP);
    k.e.until(0.2);
    CHECK(log() == "N60@1 N60@0 N60@2 ");
    t14::clear();
    k.off(60, 0.20, plug(1));  // the player still holds place 1's voice
    k.e.until(0.25);
    CHECK(log() == "");
    k.off(60, 0.30, FP);
    k.e.until(0.35);
    CHECK(log() == "F60@1 F60@0 F60@2 ");
    CHECK(k.perf().soundingCount() == 0);
    t14::clear();
    // the player first (netted, today's path), then the plugin on place 0, then on place 2 (another source)
    k.on(62, 0.40, FP);
    k.on(62, 0.42, plug(0));
    k.on(62, 0.43, plug(2));
    k.e.until(0.5);
    CHECK(log() == "N62@0 N62@1 N62@2 ");  // joins the player's voices: no second strike
    CHECK(k.perf().sourcesHolding(62) == 3);
    t14::clear();
    k.off(62, 0.50, FP);  // the player lets go: places 0 and 2 stay with the plugin, place 1 goes
    k.e.until(0.55);
    CHECK(log() == "F62@1 ");
    t14::clear();
    k.off(62, 0.60, plug(2));
    k.off(62, 0.61, plug(0));
    k.e.until(0.7);
    CHECK(log() == "F62@2 F62@0 ");
    t14::clear();
    // an aimed note on an empty place holds the note silently: the player's note still sounds everywhere after it
    K e({probe(R"("lowNote":0,"highNote":127)"), "null"});
    e.on(64, 0.10, plug(1));
    e.on(64, 0.12, FP);
    e.e.until(0.2);
    CHECK(log() == "N64@0 ");
    t14::clear();
    e.off(64, 0.20, FP);
    e.off(64, 0.21, plug(1));
    e.e.until(0.3);
    CHECK(log() == "F64@0 ");
    CHECK(e.perf().held().empty());
    CHECK(e.perf().soundingCount() == 0);
  }

  TEST_CASE("PLAYNOTES: a panic forgets aimed notes; a later aimed note plays again") {
    K k({probe(R"("lowNote":0,"highNote":127)"), probe(R"("lowNote":0,"highNote":127)")});
    k.on(60, 0.10, plug(1));
    k.e.until(0.15);
    k.e.call(R"({"v":1,"op":"play","e":"panic"})");
    k.e.until(0.2);
    CHECK(k.perf().soundingCount() == 0);
    t14::clear();
    k.on(60, 0.30, plug(1));
    k.e.until(0.35);
    CHECK(log() == "N60@1 ");
    k.off(60, 0.40, plug(1));
    k.e.until(0.45);
    CHECK(k.perf().held().empty());
  }
}
