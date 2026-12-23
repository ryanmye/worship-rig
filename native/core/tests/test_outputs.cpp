// Lane OUT (D42, native/docs/lanes/IO-2.0.md): output pairs. Every layer (slot), the drone and the click play on an
// output pair; a pair other than Main carries its own copy of the master effects (FX bank).
//  - everything on Main: an 8-channel engine renders channels 1-2 bit-for-bit as a 2-channel one, 3-8 silent
//  - the outputs summed equal the normal mix (|diff| <= 1e-5) with reverb, delay and chorus sends on both pairs
//  - a pair the device lacks plays on Main (bit-exact) with one warning
//  - live re-route (`song {outputs}`), the click on a pair, the meter / recorder sum, bank lifecycle
//  - the CPU cost per extra pair (printed; recorded in CONTRACT_CHANGES "OUT")
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "doctest.h"
#include "fx/reverb_unit.h"
#include "helpers.h"

using namespace rigtest;

namespace {

constexpr double kSr = 48000;

struct Eng {
  rig_engine *e = nullptr;
  unsigned ch;
  std::vector<std::string> msgs;
  explicit Eng(unsigned channels) : ch(channels) {
    rig_config cfg;
    rig_config_init(&cfg);
    cfg.mode = RIG_MODE_OFFLINE;
    cfg.flags = RIG_FLAG_TEST_API;
    cfg.sample_rate = kSr;
    cfg.seed = 7;
    cfg.output_channels = channels;
    cfg.on_event = [](void *u, const char *j, size_t n) { static_cast<Eng *>(u)->msgs.emplace_back(j, n); };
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
    std::string all;
    for (auto &s : msgs) all += s;
    return all;
  }
  /** Render `frames` into `ch` planes (chunks of 480: not a multiple of 128, the FIFO path). */
  std::vector<std::vector<float>> render(std::size_t frames) {
    std::vector<std::vector<float>> out(ch, std::vector<float>(frames));
    for (std::size_t d = 0; d < frames;) {
      const std::size_t n = std::min<std::size_t>(480, frames - d);
      std::vector<float *> p(ch);
      for (unsigned c = 0; c < ch; ++c) p[c] = out[c].data() + d;
      REQUIRE(rig_offline_render(e, p.data(), ch, static_cast<uint32_t>(n)) == RIG_OK);
      d += n;
    }
    return out;
  }
};

long tokenOf(const std::string &reply) {
  const std::size_t p = reply.find("\"token\":");
  return p == std::string::npos ? -1 : std::strtol(reply.c_str() + p + 8, nullptr, 10);
}

std::size_t count(const std::string &s, const char *needle) {
  std::size_t n = 0;
  for (std::size_t p = s.find(needle); p != std::string::npos; p = s.find(needle, p + 1)) ++n;
  return n;
}

/** Two test-voice slots (sine low, saw high) with reverb / delay / chorus sends; `out1` = slot 1's `output` field
 *  ("" = absent). Quiet levels keep the master compressors and the clipper in their linear range. */
std::string gSends = R"("sends":{"reverb":0.5,"delay":0.4,"chorus":0.3},)";
std::string patch(const std::string &out0, const std::string &out1) {
  const auto slot = [](const char *id, int lo, int hi, const std::string &out) {
    return std::string(R"({"instrument":{"type":"test","id":")") + id + R"("},"gain":0.12,"pan":0.3,"lowNote":)" +
           std::to_string(lo) + R"(,"highNote":)" + std::to_string(hi) +
           "," + gSends +
           R"("params":{"attack":0.01,"decay":0.1,"sustain":0.7,"release":0.2})" +
           (out.empty() ? "" : R"(,"output":)" + out) + "}";
  };
  return R"({"slots":[)" + slot("sine", 0, 63, out0) + "," + slot("saw", 64, 127, out1) +
         R"(,null,null],"fx":{"reverb":{"size":0.3},"delay":{"feedback":0.3}}})";
}

/** hello, audio start, prepare + commit at once, notes on both slots; renders `seconds` and returns the planes. */
std::vector<std::vector<float>> play(Eng &e, const std::string &p, double seconds, std::string *events = nullptr) {
  std::string ev;
  ev += e.call(R"({"v":1,"op":"hello","protocol":1,"id":1})");
  ev += e.call(R"({"v":1,"op":"audio","action":"start","id":2})");
  const std::string r = e.call(R"({"v":1,"op":"prepare","id":3,"patch":)" + p + "}");
  ev += r;
  ev += e.call(R"({"v":1,"op":"commit","id":4,"token":)" + std::to_string(tokenOf(r)) + "}");
  ev += e.call(R"({"v":1,"op":"play","e":"on","n":57,"vel":90,"when":0.05})");
  ev += e.call(R"({"v":1,"op":"play","e":"on","n":76,"vel":90,"when":0.1})");
  ev += e.call(R"({"v":1,"op":"play","e":"off","n":57,"when":0.6})");
  ev += e.call(R"({"v":1,"op":"play","e":"off","n":76,"when":0.7})");
  auto out = e.render(static_cast<std::size_t>(seconds * kSr));
  for (auto &m : e.msgs) ev += m;
  if (events) *events = ev;
  return out;
}

double peak(const std::vector<float> &x) {
  double m = 0;
  for (float v : x) m = std::max(m, static_cast<double>(std::fabs(v)));
  return m;
}

double sumDiff(const std::vector<float> &a, const std::vector<float> &b, const std::vector<float> &ref) {
  double m = 0;
  for (std::size_t i = 0; i < ref.size(); ++i)
    m = std::max(m, std::fabs(static_cast<double>(a[i]) + static_cast<double>(b[i]) - static_cast<double>(ref[i])));
  return m;
}

}  // namespace

TEST_SUITE("outputs") {
  TEST_CASE("everything on Main: 8 channels = today's 2 bit-for-bit, channels 3-8 silent, no bank") {
    Eng two(2), eight(8);
    const auto a = play(two, patch("", ""), 1.5);
    std::string ev;
    const auto b = play(eight, patch("1", ""), 1.5, &ev);  // an explicit 1 = Main = absent
    REQUIRE(peak(a[0]) > 1e-3);
    CHECK(std::memcmp(a[0].data(), b[0].data(), a[0].size() * sizeof(float)) == 0);
    CHECK(std::memcmp(a[1].data(), b[1].data(), a[1].size() * sizeof(float)) == 0);
    for (unsigned c = 2; c < 8; ++c) CHECK(peak(b[c]) == 0.0);
    CHECK(!contains(ev, "\"code\":\"output\""));
    const std::string st = eight.call(R"({"v":1,"op":"get","what":"state","id":9})");
    CHECK(contains(st, R"("banks":[])"));
    const std::string st2 = two.call(R"({"v":1,"op":"get","what":"state","id":9})");
    CHECK(!contains(st2, "\"outputs\""));  // the default state is unchanged
  }

  TEST_CASE("a slot on Out 3-4 takes its effects: Main + Out 3-4 = the normal mix (1e-5), each side its own") {
    Eng two(2), eight(8);
    const auto a = play(two, patch("", ""), 3.0);
    std::string ev;
    const auto b = play(eight, patch("", "2"), 3.0, &ev);
    CHECK(!contains(ev, "\"code\":\"output\""));
    const double dl = sumDiff(b[0], b[2], a[0]), dr = sumDiff(b[1], b[3], a[1]);
    MESSAGE("sum identity: max |main + out34 - normal| L " << dl << " R " << dr << "; peaks normal " << peak(a[0])
                                                          << " main " << peak(b[0]) << " out34 " << peak(b[2]));
    CHECK(dl <= 1e-5);
    CHECK(dr <= 1e-5);
    CHECK(peak(b[0]) > 1e-3);
    CHECK(peak(b[2]) > 1e-3);
    for (unsigned c = 4; c < 8; ++c) CHECK(peak(b[c]) == 0.0);
    // the reverb tail of the saw rings on Out 3-4 after the note (its effects went with it), Main's is the sine's
    const auto tail = static_cast<std::size_t>(1.2 * kSr);
    const std::vector<float> t2(b[2].begin() + static_cast<long>(tail), b[2].end());
    CHECK(peak(t2) > 1e-5);
    const std::string st = eight.call(R"({"v":1,"op":"get","what":"state","id":9})");
    CHECK(contains(st, R"("banks":[2])"));
    CHECK(contains(st, R"("bankMissed":0)"));
  }

  TEST_CASE("OUTCOMP (D101): the song's compressor per output pair: on as before, off on that pair alone") {
    const std::string loud = [] {
      std::string p = patch("", "2");
      for (std::size_t at; (at = p.find("\"gain\":0.12")) != std::string::npos;) p.replace(at, 11, "\"gain\":0.9");
      p.insert(p.find("\"fx\":{") + 6, R"("comp":{"amount":1},)");
      return p;
    }();
    const auto off = [](Eng &e, const char *list) {
      e.call(R"({"v":1,"op":"hello","protocol":1,"id":1})");
      e.call(std::string(R"({"v":1,"op":"config","id":9,"compOff":)") + list + "}");
    };
    Eng plain(4), on(4), without(4), late(4), dry(4);
    const auto a = play(plain, loud, 1.0);
    off(on, "[1, 9, 0]");  // no such pairs, and Main always has it
    CHECK(play(on, loud, 1.0) == a);
    off(without, "[2]");
    const auto b = play(without, loud, 1.0);
    CHECK(b[0] == a[0]);
    CHECK(b[1] == a[1]);
    CHECK(contains(without.call(R"({"v":1,"op":"get","what":"state","id":7})"), "\"compOff\":[2]"));
    // the pair without it = the pair of a song that has no compressor
    std::string noComp = loud;
    noComp.replace(noComp.find("\"amount\":1"), 10, "\"amount\":0");
    const auto c = play(dry, noComp, 1.0);
    CHECK(b[2] == c[2]);
    CHECK(b[2] != a[2]);
    // switched while it plays, then a song's own change of amount, then back on
    play(late, loud, 1.0);
    late.call(R"({"v":1,"op":"play","e":"on","n":76,"vel":90,"when":1})");
    late.call(R"({"v":1,"op":"play","e":"on","n":57,"vel":90,"when":1})");
    late.render(24000);
    const auto level = [&] {
      late.render(24000);
      return 20 * std::log10(peak(late.render(24000)[2]));
    };
    const double with = level();
    off(late, "[2]");
    const double less = level();
    CHECK(less > with + 6);
    late.call(R"({"v":1,"op":"set","path":"fx.comp.amount","value":0.99})");
    CHECK(std::fabs(level() - less) < 1);
    off(late, "[]");
    CHECK(std::fabs(level() - with) < 3);  // the chorus and the echoes breathe
  }

  TEST_CASE("a pair the device lacks plays on Main, bit-exact, with one warning") {
    Eng two(2), twoB(2), four(4);
    const auto a = play(two, patch("", ""), 1.0);
    std::string ev;
    const auto b = play(twoB, patch("3", "2"), 1.0, &ev);
    CHECK(std::memcmp(a[0].data(), b[0].data(), a[0].size() * sizeof(float)) == 0);
    CHECK(count(ev, "\"code\":\"output\"") == 1);
    CHECK(contains(ev, "Out 3\xE2\x80\x93" "4, Out 5\xE2\x80\x93" "6"));
    // the same request again (re-commit) does not warn again
    const std::string r = twoB.call(R"({"v":1,"op":"prepare","id":5,"patch":)" + patch("3", "2") + "}");
    const std::string c = twoB.call(R"({"v":1,"op":"commit","id":6,"token":)" + std::to_string(tokenOf(r)) + "}");
    CHECK(!contains(c, "\"code\":\"output\""));
    // 4 channels: Out 3-4 exists, Out 5-6 does not
    std::string ev4;
    const auto d = play(four, patch("3", "2"), 1.0, &ev4);
    CHECK(count(ev4, "\"code\":\"output\"") == 1);
    CHECK(contains(ev4, "no Out 5\xE2\x80\x93" "6,"));
    CHECK(peak(d[2]) > 1e-3);
    const std::string st = four.call(R"({"v":1,"op":"get","what":"state","id":9})");
    CHECK(contains(st, R"("banks":[2])"));
  }

  TEST_CASE("song {outputs}: a live strip moves at `when`; back on Main the bank goes once quiet") {
    Eng e(8);
    play(e, patch("", ""), 0.3);
    std::string r = e.call(R"({"v":1,"op":"song","id":7,"outputs":{"slots":[null,4]}})");
    CHECK(contains(r, R"("result":{"pairs":4,"channels":8})"));
    auto b = e.render(static_cast<std::size_t>(0.5 * kSr));
    CHECK(peak(b[6]) > 1e-3);  // Out 7-8 = pair number 4
    CHECK(peak(b[2]) == 0.0);
    std::string st = e.call(R"({"v":1,"op":"get","what":"state","id":9})");
    CHECK(contains(st, R"("banks":[4])"));
    CHECK(contains(st, R"("slots":[1,4,1)"));
    e.call(R"({"v":1,"op":"song","id":8,"outputs":{"slots":[null,null]}})");
    e.call(R"({"v":1,"op":"play","e":"off","n":76})");
    e.call(R"({"v":1,"op":"play","e":"off","n":57})");
    e.render(static_cast<std::size_t>(12 * kSr));  // tails ring out, then 0.5 s quiet
    st = e.call(R"({"v":1,"op":"get","what":"state","id":9})");
    CHECK(contains(st, R"("banks":[])"));
    b = e.render(static_cast<std::size_t>(0.2 * kSr));
    for (unsigned c = 2; c < 8; ++c) CHECK(peak(b[c]) == 0.0);
  }

  TEST_CASE("click on a pair: output 3 = channels 5-6 (and 'aux' = 3-4 as before); 4 channels: 5-6 falls back") {
    for (unsigned ch : {8u, 4u}) {
      CAPTURE(ch);
      Eng e(ch);
      e.call(R"({"v":1,"op":"hello","protocol":1,"id":1})");
      e.call(R"({"v":1,"op":"audio","action":"start","id":2})");
      e.call(R"({"v":1,"op":"song","id":3,"tempo":120})");
      const std::string r = e.call(R"({"v":1,"op":"click","action":"config","id":4,"output":3,"level":1})");
      e.call(R"({"v":1,"op":"click","action":"start","id":5,"when":0.01})");
      const auto b = e.render(9600);
      if (ch == 8) {
        CHECK(contains(r, R"("result":{"output":"aux","auxAvailable":true})"));
        CHECK(peak(b[4]) == doctest::Approx(0.5).epsilon(2e-3));
        CHECK(b[4] == b[5]);
        CHECK(peak(b[2]) == 0.0);
        CHECK(peak(b[0]) == 0.0);
      } else {
        CHECK(contains(r, R"("output":"main","auxAvailable":false)"));
        CHECK(contains(r, "no outputs 5"));
        CHECK(peak(b[0]) == doctest::Approx(0.5).epsilon(2e-3));
      }
    }
  }

  TEST_CASE("the out meter hears every pair (whole mix) when everything plays on Out 3-4") {
    Eng e(4);
    play(e, patch("2", "2"), 0.4);
    rig_meters m{};
    m.struct_size = sizeof m;
    REQUIRE(rig_get_meters(e.e, &m) == RIG_OK);
    CHECK(m.out_peak[0] > 1e-3f);
  }

  TEST_CASE("CPU: cost per extra output pair (FX bank), printed for CONTRACT_CHANGES OUT") {
    // 8 slots of test voices, one note each, every slot sending to reverb / delay / chorus; slots spread over k pairs
    const auto run = [](unsigned pairs) {
      Eng e(16);
      e.call(R"({"v":1,"op":"hello","protocol":1,"id":1})");
      e.call(R"({"v":1,"op":"audio","action":"start","id":2})");
      std::string slots;
      for (int i = 0; i < 8; ++i) {
        const int out = pairs ? 2 + i % static_cast<int>(pairs) : 1;
        slots += std::string(i ? "," : "") + R"({"instrument":{"type":"test","id":"saw"},"gain":0.05,"lowNote":)" +
                 std::to_string(40 + 5 * i) + R"(,"highNote":)" + std::to_string(44 + 5 * i) +
                 R"(,"sends":{"reverb":0.5,"delay":0.4,"chorus":0.3},"output":)" + std::to_string(out) + "}";
      }
      const std::string r = e.call(R"({"v":1,"op":"prepare","id":3,"patch":{"slots":[)" + slots + "]}}");
      e.call(R"({"v":1,"op":"commit","id":4,"token":)" + std::to_string(tokenOf(r)) + "}");
      for (int i = 0; i < 8; ++i) e.call(R"({"v":1,"op":"play","e":"on","n":)" + std::to_string(42 + 5 * i) + "}");
      e.render(static_cast<std::size_t>(0.5 * kSr));  // warm-up
      const auto t0 = std::chrono::steady_clock::now();
      e.render(static_cast<std::size_t>(4 * kSr));
      return std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count() / 4.0;  // s per audio s
    };
    const double base = run(0), one = run(1), three = run(3), seven = run(7);
    MESSAGE("render time per audio second, 8 saw slots with sends, 16 channels: Main only " << base * 1e3
            << " ms; 1 extra pair " << one * 1e3 << " ms; 3 " << three * 1e3 << " ms; 7 " << seven * 1e3
            << " ms => per extra pair ~" << (seven - base) / 7 * 1e3 << " ms (" << (seven - base) / 7 * 100
            << " % of one core)");
    CHECK(seven > 0);
  }

  TEST_CASE("memory: a bank's reverb copy holds one convolver state of the active space (printed)") {
    for (double size : {0.3, 0.5, 1.0}) {
      auto k = rig::fx::ReverbKernel::build(kSr, 7, size, 0.5);
      rig::fx::ConvUnit u(k, kSr);
      MESSAGE("reverb size " << size << ": IR " << k->length / kSr << " s, kernel (shared) "
                             << k->bytes() / 1048576.0 << " MB, a bank's state " << u.bytes() / 1048576.0 << " MB");
      CHECK(u.bytes() > 0);
    }
  }
}
