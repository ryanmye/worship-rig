// Lane OUT (D42) skeptic review (native/docs/reviews/out-skeptic.md): cases the builder's tests/test_outputs.cpp
// does not cover.
//  - sums: the drone on Out 5-6 and the click on Out 7-8 with the layers on Main / Out 3-4: every pair summed = the
//    2-channel mix (1e-5)
//  - F1: a reverb space the pool brings back with Reactivate (song A, B, A again) plays on a bank that was built
//    after A left (the bank copied only the active space)
//  - F2: a layer reused across a song switch that moves it to another pair: its old note rings out where it started
//  - the device loses the pair mid-note (8 -> 2 channels): no dropout, the sum is still the mix, one warning, the
//    tail ends, the bank goes
#include <algorithm>
#include <cmath>
#include <cstring>
#include <string>
#include <vector>

#include "doctest.h"
#include "helpers.h"
#include "rig/rig_engine.h"

using namespace rigtest;

namespace {

constexpr double kSr = 48000;

struct Eng {
  rig_engine *e = nullptr;
  unsigned ch;
  std::vector<std::string> msgs, all;
  explicit Eng(unsigned channels) : ch(channels) {
    rig_config cfg;
    rig_config_init(&cfg);
    cfg.mode = RIG_MODE_OFFLINE;
    cfg.flags = RIG_FLAG_TEST_API;
    cfg.sample_rate = kSr;
    cfg.seed = 7;
    cfg.output_channels = channels;
    cfg.on_event = [](void *u, const char *j, size_t n) {
      static_cast<Eng *>(u)->msgs.emplace_back(j, n);
      static_cast<Eng *>(u)->all.emplace_back(j, n);
    };
    cfg.event_user = this;
    e = rig_create(&cfg, nullptr);
    REQUIRE(e != nullptr);
  }
  ~Eng() { rig_destroy(e); }
  Eng(const Eng &) = delete;
  Eng &operator=(const Eng &) = delete;
  std::string call(const std::string &m) {
    msgs.clear();
    rig_post(e, m.data(), m.size());
    std::string s;
    for (auto &x : msgs) s += x;
    return s;
  }
  /** Appends `frames` (a multiple of 128: no FIFO residue across a device change) to `out` (ch planes). */
  void render(std::size_t frames, std::vector<std::vector<float>> &out) {
    if (out.size() != ch) out.assign(ch, {});
    const std::size_t at = out[0].size();
    for (auto &p : out) p.resize(at + frames);
    for (std::size_t d = 0; d < frames; d += 128) {
      std::vector<float *> p(ch);
      for (unsigned c = 0; c < ch; ++c) p[c] = out[c].data() + at + d;
      REQUIRE(rig_offline_render(e, p.data(), ch, 128) == RIG_OK);
    }
  }
  void start() {
    call(R"({"v":1,"op":"hello","protocol":1,"id":1})");
    call(R"({"v":1,"op":"audio","action":"start","id":2})");
  }
  void song(const std::string &patch) {
    const std::string r = call(R"({"v":1,"op":"prepare","id":3,"patch":)" + patch + "}");
    const std::size_t p = r.find("\"token\":");
    REQUIRE(p != std::string::npos);
    call(R"({"v":1,"op":"commit","id":4,"token":)" + std::to_string(std::strtol(r.c_str() + p + 8, nullptr, 10)) +
         "}");
  }
  std::size_t warnings(const char *code) const {
    std::size_t n = 0;
    for (auto &m : all) n += contains(m, (std::string("\"code\":\"") + code + "\"").c_str()) ? 1 : 0;
    return n;
  }
};

const char *gChorus = "0.3";  // F1 sets 0: a bank built mid-session has its own chorus LFO phase (review O2)
std::string slot(const char *id, int lo, int hi, const std::string &out, const char *rel = "0.2") {
  return std::string(R"({"instrument":{"type":"test","id":")") + id + R"("},"gain":0.12,"pan":0.3,"lowNote":)" +
         std::to_string(lo) + R"(,"highNote":)" + std::to_string(hi) +
         R"(,"sends":{"reverb":0.5,"delay":0.4,"chorus":)" + gChorus +
         R"(},"params":{"attack":0.01,"decay":0.1,"sustain":0.7,)" +
         R"("release":)" + rel + "}" + (out.empty() ? "" : R"(,"output":)" + out) + "}";
}
std::string patch2(const std::string &out0, const std::string &out1, double size = 0.3, const char *rel1 = "0.2") {
  return R"({"slots":[)" + slot("sine", 0, 63, out0) + "," + slot("saw", 64, 127, out1, rel1) +
         R"(,null,null],"fx":{"reverb":{"size":)" + std::to_string(size) + R"(},"delay":{"feedback":0.3}}})";
}

double peak(const std::vector<float> &x, std::size_t from = 0, std::size_t to = SIZE_MAX) {
  double m = 0;
  for (std::size_t i = from; i < std::min(to, x.size()); ++i) m = std::max(m, static_cast<double>(std::fabs(x[i])));
  return m;
}

/** max |sum of channels (c, c+2, c+4, ...) of `b` - ref[c]| over [from, to). */
double pairSumDiff(const std::vector<std::vector<float>> &b, const std::vector<std::vector<float>> &ref, unsigned c,
                   std::size_t from = 0, std::size_t to = SIZE_MAX) {
  double m = 0;
  for (std::size_t i = from; i < std::min(to, ref[c].size()); ++i) {
    double s = 0;
    for (unsigned k = c; k < b.size(); k += 2) s += b[k][i];
    m = std::max(m, std::fabs(s - static_cast<double>(ref[c][i])));
  }
  return m;
}

void notes(Eng &e, double on, double off) {
  e.call(R"({"v":1,"op":"play","e":"on","n":57,"vel":90,"when":)" + std::to_string(on) + "}");
  e.call(R"({"v":1,"op":"play","e":"on","n":76,"vel":90,"when":)" + std::to_string(on + 0.05) + "}");
  e.call(R"({"v":1,"op":"play","e":"off","n":57,"when":)" + std::to_string(off) + "}");
  e.call(R"({"v":1,"op":"play","e":"off","n":76,"when":)" + std::to_string(off + 0.1) + "}");
}

}  // namespace

TEST_SUITE("outputs-skeptic") {
  TEST_CASE("everything on Main with the drone and the click: 16 channels = 2 bit-for-bit, 3-16 silent") {
    Eng two(2), sixteen(16);
    std::vector<std::vector<float>> a, b;
    for (Eng *e : {&two, &sixteen}) {
      e->start();
      e->song(patch2("", "1"));
      e->call(R"({"v":1,"op":"song","id":5,"tempo":120})");
      e->call(R"({"v":1,"op":"drone","id":6,"config":{"mode":"synth","gain":0.25},"when":0})");
      e->call(R"({"v":1,"op":"drone","id":7,"key":{"pc":2,"minor":false},"when":0})");
      e->call(R"({"v":1,"op":"click","action":"config","id":9,"level":0.3,"output":"main"})");
      e->call(R"({"v":1,"op":"click","action":"start","id":10,"when":0.02})");
      notes(*e, 0.05, 0.8);
      e->render(static_cast<std::size_t>(std::lround(2.0 * kSr / 128)) * 128, e == &two ? a : b);
      e->song(patch2("", ""));  // a second song (strips reused / retired), still all Main
      notes(*e, 2.05, 2.5);
      e->render(static_cast<std::size_t>(std::lround(2.0 * kSr / 128)) * 128, e == &two ? a : b);
    }
    REQUIRE(peak(a[0]) > 1e-3);
    CHECK(std::memcmp(a[0].data(), b[0].data(), a[0].size() * sizeof(float)) == 0);
    CHECK(std::memcmp(a[1].data(), b[1].data(), a[1].size() * sizeof(float)) == 0);
    for (unsigned c = 2; c < 16; ++c) CHECK(peak(b[c]) == 0.0);
    CHECK(sixteen.warnings("output") == 0);
  }

  TEST_CASE("sums: layers on Main / Out 3-4, drone on Out 5-6, click on Out 7-8 = the 2-channel mix (1e-5)") {
    Eng two(2), eight(8);
    std::vector<std::vector<float>> a, b;
    for (Eng *e : {&two, &eight}) {
      const bool multi = e == &eight;
      e->start();
      e->song(patch2("", multi ? "2" : ""));
      e->call(R"({"v":1,"op":"song","id":5,"tempo":120})");
      e->call(R"({"v":1,"op":"drone","id":6,"config":{"mode":"synth","gain":0.25},"when":0})");
      e->call(R"({"v":1,"op":"drone","id":7,"key":{"pc":2,"minor":false},"when":0})");
      if (multi) {
        const std::string r = e->call(R"({"v":1,"op":"song","id":8,"outputs":{"slots":[null,2],"drone":3}})");
        CHECK(contains(r, R"("pairs":4)"));
      }
      const std::string c = e->call(std::string(R"({"v":1,"op":"click","action":"config","id":9,"level":0.3,)") +
                                    (multi ? R"("output":4})" : R"("output":"main"})"));
      CHECK(contains(c, multi ? R"("output":"aux","auxAvailable":true)" : R"("output":"main")"));
      e->call(R"({"v":1,"op":"click","action":"start","id":10,"when":0.02})");
      notes(*e, 0.05, 0.8);
      e->render(static_cast<std::size_t>(std::lround(3.0 * kSr / 128)) * 128, multi ? b : a);
    }
    // The drone's pair is sent after the commit (controller order), so its bank is built while the commit's FX ramps
    // run and steps to their targets (outputs.cpp provisionBank resync): ~0.3 % of the drone's level until ~0.8 s,
    // linear in its level (not the compressor: the drone alone shows it). Exact once the ramps are done.
    const std::size_t settled = static_cast<std::size_t>(1.0 * kSr);
    const double el = pairSumDiff(b, a, 0, 0, settled), er = pairSumDiff(b, a, 1, 0, settled);
    const double dl = pairSumDiff(b, a, 0, settled), dr = pairSumDiff(b, a, 1, settled);
    MESSAGE("drone + click on other pairs: max |sum of pairs - normal| first 1 s L " << el << " R " << er
            << "; after L " << dl << " R " << dr << "; peaks normal " << peak(a[0]) << ", main " << peak(b[0])
            << ", 3-4 " << peak(b[2]) << ", 5-6 " << peak(b[4]) << ", 7-8 " << peak(b[6]));
    CHECK(el <= 1e-2 * peak(b[4]));
    CHECK(er <= 1e-2 * peak(b[4]));
    CHECK(dl <= 1e-5);
    CHECK(dr <= 1e-5);
    for (unsigned c : {0u, 2u, 4u, 6u}) CHECK(peak(b[c]) > 1e-3);
    CHECK(eight.warnings("output") == 0);
  }

  TEST_CASE("F1: song A, B, then A's space again with a layer on Out 3-4 (pool Reactivate): the bank plays A's") {
    Eng two(2), four(4);
    std::vector<std::vector<float>> a, b;
    gChorus = "0";  // the bank is built at song C's prepare, mid-session: its chorus LFO would start then (O2)
    for (Eng *e : {&two, &four}) {
      auto &o = e == &two ? a : b;
      e->start();
      e->song(patch2("", "", 0.3));
      notes(*e, 0.05, 0.4);
      e->render(static_cast<std::size_t>(std::lround(4.0 * kSr / 128)) * 128, o);
      e->song(patch2("", "", 0.9));
      notes(*e, 4.05, 4.4);
      e->render(static_cast<std::size_t>(std::lround(5.0 * kSr / 128)) * 128, o);
      o.assign(e->ch, {});
      // A's space again (an idle render slot of the pool); slot 1 is a new instance in both engines (another release),
      // so the 4-channel one's move to Out 3-4 (no reuse across pairs, F2) is not the difference measured
      e->song(patch2("", e == &four ? "2" : "", 0.3, "0.25"));
      notes(*e, 9.05, 9.4);
      e->render(static_cast<std::size_t>(std::lround(3.0 * kSr / 128)) * 128, o);
    }
    const double dl = pairSumDiff(b, a, 0), dr = pairSumDiff(b, a, 1);
    gChorus = "0.3";
    MESSAGE("reactivated space: max |main + out34 - normal| L " << dl << " R " << dr << "; out34 peak "
                                                                << peak(b[2]));
    CHECK(peak(b[2]) > 1e-3);
    CHECK(dl <= 1e-5);
    CHECK(dr <= 1e-5);
  }

  TEST_CASE("F3: a bank built mid-session (song 2 puts a layer on Out 3-4): Main + Out 3-4 = the mix from its start") {
    // A fresh master compressor starts fully compressing (Chromium: detector 0) and releases over ~0.25 s; the
    // bank's copy is built next to a primary that has run for seconds, so it must start released (F3)
    Eng two(2), four(4);
    std::vector<std::vector<float>> a, b;
    gChorus = "0";  // O2: a bank built mid-session has its own chorus LFO phase
    for (Eng *e : {&two, &four}) {
      auto &o = e == &two ? a : b;
      e->start();
      e->song(patch2("", ""));
      notes(*e, 0.05, 0.4);
      e->render(static_cast<std::size_t>(std::lround(3.0 * kSr / 128)) * 128, o);
      o.assign(e->ch, {});
      e->song(patch2("", e == &four ? "2" : "", 0.3, "0.25"));  // a new instance in both engines
      notes(*e, 3.02, 3.4);
      e->render(static_cast<std::size_t>(std::lround(2.0 * kSr / 128)) * 128, o);
    }
    gChorus = "0.3";
    const double dl = pairSumDiff(b, a, 0), dr = pairSumDiff(b, a, 1);
    MESSAGE("mid-session bank: max |main + out34 - normal| L " << dl << " R " << dr << "; out34 peak " << peak(b[2]));
    CHECK(peak(b[2]) > 1e-3);
    CHECK(dl <= 1e-5);
    CHECK(dr <= 1e-5);
  }

  TEST_CASE("N1: a bank a prepared song needs is not removed before its commit (unused + quiet meanwhile)") {
    Eng e(4);
    std::vector<std::vector<float>> o;
    e.start();
    e.song(patch2("", "2"));
    notes(e, 0.05, 0.3);
    e.render(static_cast<std::size_t>(std::lround(1.0 * kSr / 128)) * 128, o);
    e.song(patch2("", ""));  // Out 3-4 unused: its removal check is armed
    const std::string r = e.call(R"({"v":1,"op":"prepare","id":3,"patch":)" + patch2("", "2") + "}");
    e.render(static_cast<std::size_t>(std::lround(15.0 * kSr / 128)) * 128, o);  // quiet for long
    CHECK(contains(e.call(R"({"v":1,"op":"get","what":"state","id":9})"), R"("banks":[2])"));
    const std::size_t p = r.find("\"token\":");
    REQUIRE(p != std::string::npos);
    e.call(R"({"v":1,"op":"commit","id":4,"token":)" + std::to_string(std::strtol(r.c_str() + p + 8, nullptr, 10)) +
           "}");
    e.song(patch2("", ""));  // and once nothing wants it, it goes
    e.render(static_cast<std::size_t>(std::lround(15.0 * kSr / 128)) * 128, o);
    CHECK(contains(e.call(R"({"v":1,"op":"get","what":"state","id":9})"), R"("banks":[])"));
  }

  TEST_CASE("F2: a reused layer moved to Out 3-4 by the next song leaves its held note ringing out on Main") {
    Eng e(4);
    std::vector<std::vector<float>> o;
    e.start();
    e.song(patch2("", ""));
    e.call(R"({"v":1,"op":"play","e":"on","n":76,"vel":90,"when":0.05})");  // the saw (slot 1), held
    e.render(static_cast<std::size_t>(std::lround(1.0 * kSr / 128)) * 128, o);
    const std::size_t sw = o[0].size();
    e.song(patch2("", "2"));  // same instrument, same params, another pair
    e.render(static_cast<std::size_t>(std::lround(0.1 * kSr / 128)) * 128, o);
    const std::size_t dry = static_cast<std::size_t>(0.04 * kSr);  // before the bank's delay / reverb come in
    MESSAGE("after the switch: Main peak " << peak(o[0], sw, sw + dry) << ", Out 3-4 peak "
                                           << peak(o[2], sw, sw + dry));
    CHECK(peak(o[0], sw, sw + dry) > 1e-3);  // the old note's release on Main
    CHECK(peak(o[2], sw, sw + dry) < 1e-6);  // nothing of it jumped to 3-4
    e.call(R"({"v":1,"op":"play","e":"on","n":77,"vel":90})");  // a new note plays on 3-4
    const std::size_t n0 = o[0].size();
    e.render(static_cast<std::size_t>(std::lround(0.3 * kSr / 128)) * 128, o);
    CHECK(peak(o[2], n0) > 1e-3);
  }

  TEST_CASE("the device loses Out 3-4 mid-note (8 -> 2 channels): no dropout, sum = mix, one warning, bank goes") {
    Eng two(2), eight(8);
    std::vector<std::vector<float>> a, b;
    for (Eng *e : {&two, &eight}) {
      auto &o = e == &two ? a : b;
      e->start();
      e->song(patch2("", e == &eight ? "2" : ""));
      notes(*e, 0.05, 1.0);
      e->render(128 * 225, o);  // 0.6 s: both notes held
      if (e == &eight) {
        rig_device_info info{};
        info.struct_size = sizeof info;
        info.sample_rate = kSr;
        info.channels = 2;
        info.device_id = "built-in";
        rig_host_audio_started(e->e, &info);
      }
      e->render(static_cast<std::size_t>(std::lround(2.4 * kSr / 128)) * 128, o);
    }
    const std::size_t sw = 128 * 225;
    const double before = std::max(pairSumDiff(b, a, 0, 0, sw), pairSumDiff(b, a, 1, 0, sw));
    const double after = std::max(pairSumDiff(b, a, 0, sw), pairSumDiff(b, a, 1, sw));
    MESSAGE("device change: max |sum - normal| before " << before << ", after " << after << "; 3-4 peak after "
                                                        << peak(b[2], sw));
    CHECK(before <= 1e-5);
    CHECK(after <= 1e-5);  // the bank's tail folds into Main, the strip moves to Main: nothing lost or doubled
    CHECK(peak(b[2], sw) == 0.0);
    CHECK(eight.warnings("output") == 1);
    std::vector<std::vector<float>> t;
    eight.render(static_cast<std::size_t>(std::lround(12.0 * kSr / 128)) * 128, t);
    const std::string st = eight.call(R"({"v":1,"op":"get","what":"state","id":9})");
    CHECK(contains(st, R"("banks":[])"));
    CHECK(peak(t[0], t[0].size() - 4800) < 1e-6);  // nothing stuck
  }
}
