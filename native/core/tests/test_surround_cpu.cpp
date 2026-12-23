// SURROUND (2.5, D75): what the worst allowed case costs the audio thread: every pair there is (24), all moving, in
// headphones, with the room, the copies of the song's largest Room and of the Echo, and four beds from all around; and the
// parts of it. Thread CPU time; the bound is skipped under sanitizers.
#include <time.h>

#include <algorithm>
#include <cstdlib>
#include <memory>
#include <string>
#include <vector>

#include "thread_clock.h"
#include "surround/field.h"
#include "test_pad_util.h"

using namespace rig::surround;

namespace {
#if defined(__SANITIZE_ADDRESS__) || defined(__SANITIZE_THREAD__)
constexpr bool kSanitized = true;
#elif defined(__has_feature)
#if __has_feature(address_sanitizer) || __has_feature(thread_sanitizer) || __has_feature(undefined_behavior_sanitizer)
constexpr bool kSanitized = true;
#else
constexpr bool kSanitized = false;
#endif
#else
constexpr bool kSanitized = false;
#endif
constexpr double kQuantumUs = 128.0 / 48000 * 1e6;

double threadUs() {
  timespec ts{};
  clock_gettime(CLOCK_THREAD_CPUTIME_ID, &ts);
  return static_cast<double>(ts.tv_sec) * 1e6 + static_cast<double>(ts.tv_nsec) / 1e3;
}
/** Thread time a quantum of f(), the median of batches. */
template <class F>
double cost(F &&f, int quanta = 400) {
  std::vector<double> t;
  for (int b = 0; b < 15; ++b) {
    const double a = threadUs();
    for (int i = 0; i < quanta / 15; ++i) f();
    t.push_back((threadUs() - a) / (quanta / 15));
  }
  std::sort(t.begin(), t.end());
  return t[t.size() / 2];
}
}  // namespace

TEST_SUITE("surround-cpu") {
  TEST_CASE("the parts: one place still and moving, the room") {
    const HeadTable table(48000);
    std::vector<float> l(rig::kQ), r(rig::kQ);
    for (std::size_t i = 0; i < rig::kQ; ++i) l[i] = float(0.1 * std::sin(0.05 * double(i))), r[i] = float(0.1 * std::sin(0.07 * double(i)));
    const float *const in[2] = {l.data(), r.data()};
    float y[2][rig::kQ] = {};
    float *const out[2] = {y[0], y[1]};
    Mix head, speak;
    head.head0 = head.head1 = speak.speak0 = speak.speak1 = 1;
    auto p = std::make_unique<Placer>();
    Pos at{30, 5, 6, 30};
    p->reset(at);
    cost([&] { p->process(in, at, 1, 1, head, table, 48000, out); });  // warm
    const double still = cost([&] { p->process(in, at, 1, 1, head, table, 48000, out); });
    const double moving = cost([&] { at.az += 0.03, p->process(in, at, 1, 1, head, table, 48000, out); });
    const double speakers = cost([&] { p->process(in, at, 1, 1, speak, table, 48000, out); });
    auto room = std::make_unique<Room>(48000);
    rig::Bus b;
    b.clear(2);
    std::copy(l.begin(), l.end(), b.ch[0]), std::copy(r.begin(), r.end(), b.ch[1]);
    const double around = cost([&] {
      room->feed(in, 0.3f, 0.3f, 0.2f, 0.2f);
      room->spread(b, false);
      room->spread(b, true);
      room->render(head, table, out);
    });
    MESSAGE("us a quantum (of ", kQuantumUs, "): a place in headphones ", still, ", moving ", moving, ", in speakers ",
            speakers, "; the room with Room and Echo spread ", around);
    CHECK(still > 0);
  }

  TEST_CASE("the worst allowed case, against the same song unplaced") {
    padtest::PadApp app;
    std::string slots;
    for (int i = 0; i < 4; ++i) {
      std::string s = padtest::pad();
      const std::string dry = R"("sends":{"reverb":0,"delay":0,"chorus":0})";
      s.replace(s.find(dry), dry.size(), R"("sends":{"reverb":0.5,"delay":0.5,"chorus":0})");
      slots += (i ? "," : "") + s;
    }
    const std::string patch = R"({"slots":[)" + slots + R"(],"fx":{"reverb":{"size":1}}})";
    const std::string wav = (app.dir / "samples" / "pad" / "C4.wav").generic_string();
    double us[3];
    int k = 0;
    for (const char *mode : {"off", "speakers", "headphones"}) {
      t13::Eng e(true, 48000, app.dir.generic_string());
      REQUIRE(e.use(patch));
      e.call(std::string(R"({"v":1,"op":"config","surround":")") + mode + "\"}");
      for (int s = 0; s < 16; ++s)
        e.call(R"({"v":1,"op":"play","e":"spot","spot":)" + std::to_string(s) + R"(,"pos":{"az":)" +
               std::to_string(s * 22 - 170) + R"(,"width":30}})");
      for (int b = 0; b < 4; ++b) {
        const std::string ref = "a/bed" + std::to_string(b);
        e.call(R"({"v":1,"op":"sound","action":"file","owner":"a","ref":")" + ref + R"(","path":")" + wav + "\"}");
        e.call(R"({"v":1,"op":"sound","action":"play","ref":")" + ref + R"(","loop":true,"room":0.3,"pos":"around"})");
      }
      for (int n = 0; n < 24; ++n) {  // 24 (place, spot) pairs; low notes last
        const int place = n % 4;
        e.call(R"({"v":1,"op":"play","e":"on","vel":90,"n":)" + std::to_string(30 + n / 4) + R"(,"spot":)" +
               std::to_string(n / 4 + place * 2) + R"(,"from":{"port":"@plugin:a#)" + std::to_string(place) +
               R"(","slot":)" + std::to_string(place) + "}}");
      }
      e.render(48000, 128);
      for (int s = 0; s < 16; ++s)
        e.call(R"({"v":1,"op":"play","e":"spot","seconds":60,"spot":)" + std::to_string(s) + R"(,"pos":{"az":)" +
               std::to_string(s * 22 - 80) + R"(,"width":30}})");
      e.render(24000 / 128 * 128, 128);
      float x[2][128];
      float *p[2] = {x[0], x[1]};
      // decoding is another thread's work in the app: here it runs inside the render call, the same in every mode but
      // for the beds' other readers, so it is part of the difference
      us[k++] = cost([&] { rig_offline_render(e.e, p, 2, 128); }, 1500);
    }
    MESSAGE("24 pairs all moving, 4 beds around, the largest Room, us a quantum: off ", us[0], ", speakers ", us[1],
            ", headphones ", us[2], ": Surround costs ", 100 * (us[2] - us[0]) / kQuantumUs, " % of one core at most, ",
            100 * (us[1] - us[0]) / kQuantumUs, " % in speakers");
    // 8 to 10 % on an M4; more for a slower Mac, and twice that on GitHub's shared runners (CI is set there)
    const double bound = std::getenv("CI") ? 0.5 : 0.25;
    if (!kSanitized) CHECK(us[2] - us[0] < bound * kQuantumUs);
  }
}
