// SOAK (2.6): a seeded random player over what 2.6 added, together: the arpeggiator and Easy Chord (D76), shimmer (D77),
// a take with parts (D78) and the per-note gain, under song changes with held keys and pedal, tempo, key and Easy
// Transpose changes, Surround, a plugin's notes, the click, Fade out and PANIC. Each lane tested its own part alone.
// A run is a list of acts made from the seed; a failing one is cut down to the acts it needs (shrink) and printed.
//   RIG_COMBO=<first>-<last> RIG_COMBO_SEC=<seconds of playing> ./rig_tests -ts=combo      (ctest: two short seeds)
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <ctime>
#include <filesystem>
#include <functional>
#include <map>
#include <random>
#include <set>
#include <string>
#include <thread>
#include <unistd.h>
#include <vector>

#include "thread_clock.h"
#include "api/engine.h"
#include "io/wav.h"
#include "test_click_detector.h"
#include "test_model_util.h"
#include "test_pad_util.h"

namespace fs = std::filesystem;
using rigtest::contains;
using t13::Eng;

namespace {

struct Act {
  enum Kind { Msg, Song, On, Off, Pedal, Panic, Fade, Rate } k = Msg;
  double t = 0;
  std::string s;  // Msg: the message without its `when`; Song: the patch; On / Off / Pedal: the `from`
  int n = 0, vel = 0;
  double v = 0;
  bool plugin = false;
};

constexpr double kQuietAfter = 0.45;  // nothing is played this long after a PANIC or the end of a Fade out

std::string num(double v) { return Eng::num(v); }

/** The acts of one seed. `smooth`: soft sounds and no arpeggiator, so that a step in the sound is a fault. */
std::vector<Act> acts(unsigned seed, double secs, bool smooth) {
  std::mt19937 rng(seed * 7919u + 13);
  const auto U = [&](int lo, int hi) { return std::uniform_int_distribution<int>(lo, hi)(rng); };
  const auto F = [&](double lo, double hi) { return lo + (hi - lo) * U(0, 1000) / 1000.0; };
  const auto P = [&](int pct) { return U(0, 99) < pct; };
  const auto pick = [&](std::initializer_list<const char *> l) { return std::string(l.begin()[U(0, int(l.size()) - 1)]); };
  std::vector<Act> out;
  int slots = 4;
  const auto noteFx = [&] {
    std::string x;
    if (!smooth && P(60))
      x += R"("arp":")" + pick({"up", "down", "updown", "played", "random", "piano", "steps"}) + R"(","arpRate":")" +
           pick({"1/4", "1/8", "1/8t", "1/16", "1/8d"}) + R"(","arpOctaves":)" + num(U(1, 3)) + R"(,"arpLength":)" +
           num(F(0.1, 1)) + R"(,"arpFeel":)" + num(P(30) ? 0 : F(0, 1)) + ",";
    if (P(45)) x += R"("chord":")" + pick({"triad", "sus2", "add9", "open"}) + R"(","chordBass":)" + (P(50) ? "true," : "false,");
    return x;
  };
  const auto patch = [&] {
    slots = P(75) ? 4 : U(5, 9);
    std::string p = R"({"slots":[)";
    for (int i = 0; i < slots; ++i) {
      if (i) p += ",";
      if (i > 0 && P(35)) {
        p += "null";
        continue;
      }
      const std::string inst =
          smooth ? R"("sampler","id":"test-pad")"  // sines with a soft start: any corner in the sound is ours
                 : pick({R"("synth","id":"warm-pad")", R"("sampler","id":"test-pad")", R"("synth","id":"soft-keys")",
                         R"("synth","id":"pluck")", R"("organ","id":"gospel")"});
      p += R"({"instrument":{"type":)" + inst + R"(},"gain":)" + num(F(0.1, 0.8)) + R"(,"pan":)" + num(F(-1, 1)) + "," + noteFx();
      if (P(20)) p += R"("mono":")" + pick({"lowest", "highest"}) + "\",";
      if (P(20)) p += R"("octave":)" + num(U(-2, 2)) + ",";
      if (P(15)) p += R"("attack":)" + num(F(0.1, 3)) + ",";
      if (P(20)) p += R"("release":)" + num(F(0.05, 4)) + ",";
      if (P(10)) p += R"("pedalHold":)" + num(U(2, 5)) + ",";
      if (P(15)) p += R"("sustain":false,)";
      if (P(20)) p += R"("lowNote":)" + num(U(30, 55)) + R"(,"highNote":)" + num(U(60, 100)) + ",";
      p += R"("sends":{"reverb":)" + num(F(0, 1)) + R"(,"delay":)" + num(P(50) ? 0 : F(0, 0.6)) + R"(,"chorus":)" + num(P(60) ? 0 : F(0, 1)) + "}}";
    }
    p += R"(],"fx":{"reverb":{"size":)" + num(P(40) ? 1 : F(0, 1)) + R"(,"damp":)" + num(P(30) ? 0 : F(0, 1));
    if (P(60)) p += R"(,"shimmer":)" + num(P(40) ? 1 : F(0, 1)) + R"(,"shimmerFifth":)" + num(U(0, 1));
    if (P(20)) p += R"(,"lowCut":)" + num(F(20, 600));
    if (P(20)) p += R"(,"highCut":)" + num(F(1500, 20000));
    return p + R"(},"delay":{"time":)" + num(F(0.05, 0.8)) + R"(,"feedback":)" + num(F(0, 0.6)) + "}}}";
  };
  const std::string srcs[] = {R"({"port":"in-1","keyboard":"FP-10","channel":1})", R"({"port":"in-2","keyboard":"Keystation","channel":1})",
                              R"({"port":"@ui","keyboard":"@computer"})"};
  std::map<std::pair<int, int>, double> held;  // (source, note) -> since
  double t = 0.1;
  const auto add = [&](Act a) {
    a.t = t;
    out.push_back(std::move(a));
  };
  const auto msg = [&](const std::string &s) { add({Act::Msg, 0, s}); };
  add({Act::Song, 0, patch()});
  if (P(50)) msg(R"("op":"config","surround":")" + pick({"headphones", "speakers"}) + "\"");
  bool take = P(70), click = false;
  if (take) msg(R"("op":"rec","action":"start","parts":true)");
  while (t < secs) {
    t += P(30) ? F(0, 0.02) : F(0.02, 0.35);
    const int r = U(0, 999);
    if (r < 420) {
      const int s = P(80) ? 0 : U(1, 2), n = U(36, 84);
      if (!held.count({s, n}) && held.size() < 14) {
        held[{s, n}] = t;
        add({Act::On, 0, srcs[s], n, U(1, 127)});
      }
    } else if (r < 740) {
      if (held.empty()) continue;
      auto it = held.begin();
      std::advance(it, U(0, int(held.size()) - 1));
      add({Act::Off, 0, srcs[it->first.first], it->first.second});
      held.erase(it);
    } else if (r < 800) {
      add({Act::Pedal, 0, srcs[P(80) ? 0 : 1], 0, 0, double(U(0, 1))});
    } else if (r < 830) {
      add({Act::Song, 0, patch()});
    } else if (r < 860) {
      msg(P(50) ? R"("op":"song","tempo":)" + num(U(40, 220)) : R"("op":"song","timeSig":")" + pick({"4/4", "3/4", "6/8"}) + "\"");
    } else if (r < 890) {
      msg(P(50) ? R"("op":"song","transpose":)" + num(U(-11, 11))
                : R"("op":"song","key":{"pc":)" + num(U(0, 11)) + R"(,"minor":)" + (P(40) ? "true}" : "false}"));
    } else if (r < 925) {  // a plugin's note, some with a spot, a fade-in or a place
      const int n = U(40, 80);
      const std::string from = R"({"port":"@plugin:org.example.a#0")" + (P(60) ? R"(,"slot":)" + num(U(0, 3)) : std::string()) + "}";
      const std::string more = (P(50) ? R"(,"spot":)" + num(U(0, 3)) : std::string()) + (P(40) ? R"(,"fade":)" + num(F(0, 2)) : std::string());
      add({Act::On, 0, from + more, n, U(1, 127), 0, true});
      if (P(75)) {
        const double was = t;
        t += F(0.05, 1);
        add({Act::Off, 0, from, n, 0, 0, true});
        t = was + F(0, 0.05) < t ? t : was;
      }
    } else if (r < 940) {
      msg(P(50) ? R"("op":"play","e":"spot","spot":)" + num(U(0, 3)) + R"(,"pos":{"az":)" + num(U(-180, 180)) + R"(,"el":)" + num(U(-30, 80)) + R"(},"seconds":)" + num(F(0, 3))
                : R"("op":"play","e":"level","level":)" + num(F(0, 1.5)) + R"(,"seconds":)" + num(F(0.05, 3)));
    } else if (r < 980) {
      const std::string s = "slots." + std::to_string(U(0, 3)) + ".";
      const auto set = [&](const std::string &path, const std::string &v) { msg(R"("op":"set","path":")" + path + R"(","value":)" + v); };
      switch (U(0, smooth ? 5 : 9)) {
        case 0: set("fx.reverb.shimmer", num(P(40) ? 0 : F(0, 1))); break;
        case 1: set("fx.reverb.shimmerFifth", num(U(0, 1))); break;
        case 2: set("fx.reverb.size", num(F(0, 1))); break;
        case 3: set(s + "chord", "\"" + pick({"off", "triad", "sus2", "add9", "open"}) + "\""); break;
        case 4: set(s + "gain", num(F(0, 1))); break;
        case 5: set(s + "chordBass", P(50) ? "true" : "false"); break;
        case 6: set(s + "arp", "\"" + pick({"off", "off", "up", "piano", "random", "steps"}) + "\""); break;
        case 7: set(s + "arpRate", "\"" + pick({"1/4", "1/8t", "1/16"}) + "\""); break;
        case 8: set(s + "arpFeel", num(P(50) ? 0 : 1)); break;
        default: set(s + "arpLength", num(F(0.1, 1)));
      }
    } else if (r < 986) {
      if (smooth) continue;
      click = !click;
      msg(click ? R"("op":"click","action":"start","countIn":0)" : R"("op":"click","action":"stop")");
    } else if (r < 990) {
      take = !take;
      msg(take ? R"("op":"rec","action":"start","parts":true)" : R"("op":"rec","action":"stop")");
    } else if (r < 993) {
      if (!take && !smooth) add({Act::Rate, 0, "", 0, 0, P(50) ? 48000.0 : 44100.0});
    } else {
      if (click) msg(R"("op":"click","action":"stop")"), click = false;
      const double s = F(0.05, 1.5);
      const bool panic = P(65);
      add(panic ? Act{Act::Panic, 0, "", 0, 0, 0} : Act{Act::Fade, 0, "", 0, 0, s});
      if (panic) held.clear();
      t += kQuietAfter + (panic ? 0 : s);
    }
  }
  if (click) msg(R"("op":"click","action":"stop")");
  std::stable_sort(out.begin(), out.end(), [](const Act &a, const Act &b) { return a.t < b.t; });
  return out;
}

std::string text(const Act &a) {
  static const char *const k[] = {"msg", "song", "on", "off", "pedal", "panic", "fade", "rate"};
  return num(std::round(a.t * 1e4) / 1e4) + " " + k[a.k] + " " + (a.n ? std::to_string(a.n) + "/" + std::to_string(a.vel) + " " : "") + num(a.v) + " " + a.s;
}

struct Outcome {
  std::string fail;  // empty = every rule held
  double at = 0;
  // what was seen
  double peak = 0, tail = 0, cpu = 0, sum = 0;
  unsigned voices = 0;
  int steps = 0;
};

struct Rules {
  bool smooth = false, tapped = false;
};

double cpuNow() {
  timespec ts;
  clock_gettime(CLOCK_THREAD_CPUTIME_ID, &ts);
  return double(ts.tv_sec) + 1e-9 * double(ts.tv_nsec);
}

Outcome run(const std::vector<Act> &list, unsigned seed, const Rules &rules, const std::string &app) {
  Outcome o;
  const fs::path dir = fs::temp_directory_path() / ("rig_combo_" + std::to_string(::getpid()));
  fs::remove_all(dir);
  fs::create_directories(dir);
  Eng e(true, 48000, app);
  if (rules.tapped) REQUIRE(rig_test_tap(e.e, "fx.sum") == RIG_OK);
  double sr = 48000;
  const long allocs = rigtest::g_rtAllocs;
  const auto fail = [&](const std::string &w) {
    if (o.fail.empty()) o.fail = w, o.at = rig_engine_time(e.e);
  };
  std::vector<float> L, R;  // the whole run (one rate: a click is looked for up to the first change of rate)
  double silentFrom = 1e300, silentTo = 0;
  bool dark = false;  // the master is faded out
  std::mt19937 blocks(seed);
  const auto until = [&](double to) {
    while (o.fail.empty()) {
      const double now = rig_engine_time(e.e);
      const auto left = static_cast<std::int64_t>(std::llround((to - now) * sr));
      if (left <= 0) return;
      // a take holds whole quanta: with one to compare, the blocks are whole quanta too
      const std::size_t n = rules.tapped ? 128 * std::size_t(1 + blocks() % 4)
                                         : static_cast<std::size_t>(std::min<std::int64_t>(left, 64 + std::int64_t(blocks() % 449)));
      const double c0 = cpuNow();
      const auto x = e.render(n, n);
      o.cpu += cpuNow() - c0;
      for (const auto &c : x)
        for (const float v : c) {
          if (!std::isfinite(v)) return fail("not a number");
          o.peak = std::max(o.peak, std::fabs(double(v)));
        }
      L.insert(L.end(), x[0].begin(), x[0].end());
      R.insert(R.end(), x[1].begin(), x[1].end());
      if (!rules.tapped && o.peak > 1.0001) return fail("the output peaks at " + num(o.peak));
      if (rigtest::g_rtAllocs != allocs) return fail("an allocation in the render");
      const rig_meters m = e.meters();
      o.voices = std::max(o.voices, m.voices);
      const double t = rig_engine_time(e.e);
      if (t > silentFrom && t < silentTo) {
        if (m.voices) return fail(std::to_string(m.voices) + " voices after PANIC or Fade out");
        if (dark && !rules.tapped)
          for (const auto &c : x)
            for (const float v : c)
              if (std::fabs(v) > 2e-4) return fail("sound after a Fade out: " + num(v));
      }
    }
  };
  struct Take {
    std::size_t from, to;
    fs::path at;
  };
  std::vector<Take> takes;
  bool taking = false;
  const auto stopTake = [&] {
    if (!taking) return;
    e.call(R"({"v":1,"op":"rec","id":9,"action":"stop"})");
    takes.back().to = L.size();
    taking = false;
  };
  std::set<std::pair<std::string, int>> down;
  std::set<std::string> pedals;
  const auto play = [&](const std::string &m) { e.call(R"({"v":1,"id":8,"op":"play",)" + m + "}"); };
  double end = 0;
  for (const Act &a : list) {
    until(a.t);
    if (!o.fail.empty()) break;
    end = std::max(end, a.t);
    const std::string from = R"(,"from":)" + a.s, port = a.s.substr(0, a.s.find('}') + 1);
    switch (a.k) {
      case Act::Msg: {
        if (contains(a.s, R"("rec")")) {
          if (!contains(a.s, "start")) {
            stopTake();
            break;
          }
          if (taking) break;
          const fs::path d = dir / std::to_string(takes.size());
          fs::create_directories(d);
          const std::string r = e.call(R"({"v":1,"id":9,)" + a.s + R"(,"dir":")" + d.generic_string() + "\"}");
          if (contains(r, "\"ok\":true")) taking = true, takes.push_back({L.size(), 0, d});
          else fail("rec start: " + r);
          break;
        }
        const std::string r = e.call(R"({"v":1,"id":9,)" + a.s + "}");
        if (contains(r, "\"internal\"")) fail("internal: " + r);
        break;
      }
      case Act::Song: {
        const long token = e.prepare(a.s);
        if (token < 0 || !e.commit(token)) fail("a song was refused");
        break;
      }
      case Act::On:
        if (!down.insert({port, a.n}).second) break;  // as the controller: one key once
        dark = false;
        silentTo = 0;
        play(R"("e":"on","n":)" + std::to_string(a.n) + R"(,"vel":)" + std::to_string(a.vel) + from);
        break;
      case Act::Off:
        if (down.erase({port, a.n})) play(R"("e":"off","n":)" + std::to_string(a.n) + from);
        break;
      case Act::Pedal:
        if (a.v != 0) pedals.insert(port);
        else pedals.erase(port);
        play(std::string(R"("e":"pedal","down":)") + (a.v != 0 ? "true" : "false") + from);
        break;
      case Act::Panic:
        play(R"("e":"panic")");
        down.clear();
        pedals.clear();
        silentFrom = rig_engine_time(e.e) + 0.08;  // 30 ms, the quantum it lands in and the block it shows in
        silentTo = a.t + kQuietAfter - 0.03;
        break;
      case Act::Fade:
        play(R"("e":"fade","seconds":)" + num(a.v));
        silentFrom = rig_engine_time(e.e) + a.v + 0.08;
        silentTo = a.t + a.v + kQuietAfter - 0.03;
        dark = true;
        break;
      case Act::Rate: {
        if (taking || a.v == sr) break;
        rig_device_info i{};
        i.struct_size = sizeof i;
        i.sample_rate = sr = a.v;
        i.channels = 2;
        i.buffer_frames = 128;
        rig_host_audio_started(e.e, &i);
        break;
      }
    }
  }
  // every key and pedal up: each voice ends (the longest release here is 4 s, pedalHold's fade 1.25 s), then silence
  until(end + 0.2);
  for (const auto &[port, n] : down) play(R"("e":"off","n":)" + std::to_string(n) + R"(,"from":)" + port);
  for (const auto &port : pedals) play(R"("e":"pedal","down":false,"from":)" + port);
  const double up = rig_engine_time(e.e);
  until(up + 9);
  if (o.fail.empty() && e.meters().voices)
    fail(std::to_string(e.meters().voices) + " voices still sound 9 s after the last key and pedal");
  stopTake();
  for (double t = up + 10; o.fail.empty(); t += 1) {
    const std::size_t from = L.size();
    until(t);
    double p = 0;
    for (std::size_t i = from; i < L.size(); ++i) p = std::max({p, std::fabs(double(L[i])), std::fabs(double(R[i]))});
    o.tail = t - up;
    if (p < 1e-4) break;
    if (o.tail > 60) fail("sound 60 s after the last key: " + num(p));
  }
  if (o.fail.empty()) {
    const std::string s = e.call(R"({"v":1,"op":"get","what":"stats","id":5})");
    for (const char *k : {"\"heapDropped\":", "\"eventsDropped\":", "\"paramDropped\":", "\"cmdDropped\":"}) {
      const std::size_t at = s.find(k);
      if (at != std::string::npos && std::strtol(s.c_str() + at + std::string(k).size(), nullptr, 10)) fail(std::string("dropped: ") + k);
    }
  }
  if (o.fail.empty() && rules.tapped)  // parts + Effects = the mix before Lo-fi and the master
    for (const Take &k : takes) {
      if (k.to - k.from < 1000) continue;
      const fs::path take = fs::directory_iterator(k.at)->path();
      std::vector<double> l(k.to - k.from), r(l);
      for (const auto &f : fs::directory_iterator(take)) {
        if (f.path().extension() != ".wav" || f.path().stem() == "Mix" || f.path().stem() == "Click") continue;
        rig::io::WavData w;
        std::string err;
        if (!rig::io::readWav(f.path().generic_string(), w, &err) || w.frames() != l.size()) {
          fail("a part's file: " + f.path().stem().generic_string() + " " + err + " " + std::to_string(w.frames()) + " frames for " + std::to_string(l.size()));
          break;
        }
        for (std::size_t i = 0; i < l.size(); ++i) l[i] += double(w.ch[0][i]), r[i] += double(w.ch[1][i]);
      }
      if (!o.fail.empty()) break;
      for (std::size_t i = 0; i < l.size(); ++i)
        o.sum = std::max({o.sum, std::fabs(l[i] - double(L[k.from + i])), std::fabs(r[i] - double(R[k.from + i]))});
      if (o.sum > 3e-6) fail("parts and mix differ by " + num(o.sum));
    }
  if (o.fail.empty() && rules.smooth) {
    for (const auto *x : {&L, &R})
      for (const auto &h : rigtest::clicks(*x, 48000, 0.2, double(x->size()) / 48000, 0.004)) {
        ++o.steps;
        fail("a step of " + num(h.dd) + " (around it " + num(h.lm) + ") at " + num(h.t));
        o.at = h.t;
      }
  }
  std::error_code ec;
  fs::remove_all(dir, ec);
  return o;
}

/** Fewer acts that still break the same rule (the first two words of its text). */
std::vector<Act> shrink(std::vector<Act> list, const std::string &why, const std::function<Outcome(const std::vector<Act> &)> &go) {
  const auto kind = [](const std::string &s) {
    std::string k;
    for (const char c : s)
      if (!std::isdigit(static_cast<unsigned char>(c)) && c != '.') k += c;
    return k.substr(0, 12);
  };
  int budget = 160;
  for (std::size_t part = std::max<std::size_t>(1, list.size() / 2); part >= 1 && budget > 0; part /= 2) {
    for (std::size_t i = 0; i < list.size() && budget > 0;) {
      std::vector<Act> less(list.begin(), list.begin() + std::ptrdiff_t(i));
      less.insert(less.end(), list.begin() + std::ptrdiff_t(std::min(list.size(), i + part)), list.end());
      --budget;
      if (kind(go(less).fail) == kind(why)) list = std::move(less);
      else i += part;
    }
    if (part == 1) break;
  }
  return list;
}

}  // namespace

TEST_SUITE("combo") {
  TEST_CASE("what 2.6 added, played together at random: nothing stuck, no click, parts add up, PANIC and Fade out silent") {
    unsigned first = 4, last = 6;
    if (const char *r = std::getenv("RIG_COMBO")) std::sscanf(r, "%u-%u", &first, &last);
    const char *s = std::getenv("RIG_COMBO_SEC");
    const double secs = s ? std::atof(s) : 6;
    padtest::PadApp app;
    for (unsigned seed = first; seed <= last; ++seed) {
      const Rules rules{seed % 3 == 0, seed % 3 == 1};  // a third each: smooth (clicks), parts (tapped), the output
      const auto list = acts(seed, secs, rules.smooth);
      const auto go = [&](const std::vector<Act> &l) { return run(l, seed, rules, app.dir.generic_string()); };
      const Outcome o = go(list);
      MESSAGE("seed " << seed << std::string(rules.smooth ? " smooth" : rules.tapped ? " parts" : " output") << ": " << list.size()
                      << " acts, peak " << o.peak << ", voices " << o.voices << ", tail " << o.tail << " s, parts " << o.sum
                      << ", cpu " << o.cpu << " s " << (o.fail.empty() ? std::string("ok") : o.fail) << " @" << o.at);
      if (o.fail.empty()) continue;
      std::string few;
      if (!std::getenv("RIG_COMBO_NOSHRINK"))
        for (const Act &a : shrink(list, o.fail, go)) few += "\n  " + text(a);
      FAIL_CHECK("seed " << seed << ": " << o.fail << " @" << o.at << few);
    }
  }

  TEST_CASE("the same players with real threads: a device thread renders while the acts come; nothing is left sounding (TSan target)") {
    const char *s = std::getenv("RIG_COMBO_RT_SEC");
    const double secs = s ? std::atof(s) : 3;
    padtest::PadApp app;
    const fs::path dir = fs::temp_directory_path() / ("rig_combo_rt_" + std::to_string(::getpid()));
    for (unsigned seed = 201; seed <= 203; ++seed) {
      fs::remove_all(dir);
      fs::create_directories(dir);
      std::atomic<int> bad{0};
      std::atomic<long> token{-1};
      rig_config cfg;
      rig_config_init(&cfg);
      cfg.sample_rate = 48000;
      const std::string appDir = app.dir.generic_string();
      cfg.app_dir = appDir.c_str();
      struct Seen {
        std::atomic<int> &bad;
        std::atomic<long> &token;
      } seen{bad, token};
      cfg.event_user = &seen;
      cfg.on_event = [](void *u, const char *j, size_t n) {
        const std::string m(j, n);
        auto *x = static_cast<Seen *>(u);
        if (contains(m, "\"internal\"")) ++x->bad;
        if (const std::size_t at = m.rfind("\"token\":"); at != std::string::npos) x->token = std::strtol(m.c_str() + at + 8, nullptr, 10);
      };
      rig_engine *e = rig_create(&cfg, nullptr);
      REQUIRE(e);
      const auto post = [&](const std::string &m) { REQUIRE(rig_post(e, m.data(), m.size()) == RIG_OK); };
      post(R"({"v":1,"op":"hello","protocol":1,"id":1})");
      post(R"({"v":1,"op":"audio","action":"start","id":2})");
      std::atomic<bool> stop{false}, broken{false};
      std::thread device([&] {
        std::vector<float> l(512), r(512);
        float *p[2] = {l.data(), r.data()};
        auto next = std::chrono::steady_clock::now();
        for (unsigned i = 0; !stop; ++i) {
          const unsigned n = i % 3 ? 128 : 441;
          rig_render(e, p, 2, n, 0);
          for (unsigned k = 0; k < n; ++k)
            if (!std::isfinite(l[k]) || !std::isfinite(r[k])) broken = true;
          next += std::chrono::nanoseconds(static_cast<long long>(n * 1e9 / 48000));
          std::this_thread::sleep_until(next);
        }
      });
      const auto t0 = std::chrono::steady_clock::now();
      const auto sleepTo = [&](double t) { std::this_thread::sleep_until(t0 + std::chrono::duration_cast<std::chrono::steady_clock::duration>(std::chrono::duration<double>(t))); };
      bool taking = false;
      for (const Act &a : acts(seed, secs, false)) {
        sleepTo(a.t);
        const std::string from = R"(,"from":)" + a.s;
        switch (a.k) {
          case Act::Msg:
            if (contains(a.s, R"("rec")")) {
              const bool start = contains(a.s, "start");
              if (start == taking) break;
              taking = start;
              post(R"({"v":1,"id":9,)" + a.s + (start ? R"(,"dir":")" + dir.generic_string() + "\"}" : "}"));
            } else post(R"({"v":1,"id":9,)" + a.s + "}");
            break;
          case Act::Song: {
            token = -1;
            post(R"({"v":1,"op":"prepare","id":3,"patch":)" + a.s + "}");
            for (int i = 0; i < 4000 && token < 0; ++i) std::this_thread::sleep_for(std::chrono::milliseconds(1));
            REQUIRE(token >= 0);
            post(R"({"v":1,"op":"commit","id":4,"token":)" + std::to_string(token) + "}");
            break;
          }
          case Act::On:
            post(R"({"v":1,"op":"play","e":"on","n":)" + std::to_string(a.n) + R"(,"vel":)" + std::to_string(a.vel) + from + "}");
            break;
          case Act::Off: post(R"({"v":1,"op":"play","e":"off","n":)" + std::to_string(a.n) + from + "}"); break;
          case Act::Pedal: post(std::string(R"({"v":1,"op":"play","e":"pedal","down":)") + (a.v != 0 ? "true" : "false") + from + "}"); break;
          case Act::Fade: post(R"({"v":1,"op":"play","e":"fade","seconds":)" + num(a.v) + "}"); break;
          case Act::Panic: post(R"({"v":1,"op":"play","e":"panic"})"); break;
          case Act::Rate: break;
        }
      }
      if (taking) post(R"({"v":1,"op":"rec","action":"stop","id":9})");
      post(R"({"v":1,"op":"play","e":"panic"})");
      rig_meters m{};
      for (int i = 0; i < 300; ++i) {  // its 30 ms, and as long as a busy machine needs
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
        m.struct_size = sizeof m;
        rig_get_meters(e, &m);
        if (i > 20 && !m.voices) break;
      }
      CHECK(m.voices == 0);
      std::this_thread::sleep_for(std::chrono::milliseconds(300));
      m.struct_size = sizeof m;
      rig_get_meters(e, &m);
      CHECK(m.voices == 0);  // and no late step of the arpeggiator
      stop = true;
      device.join();
      rig_destroy(e);
      CHECK(bad == 0);
      CHECK_FALSE(broken);
    }
    fs::remove_all(dir);
  }
}
