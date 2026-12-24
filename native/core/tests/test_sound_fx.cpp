// SOUNDFX (D105): the effects of one sound (fx/sound_fx.h) by themselves and through the bridge: nothing of them without
// one, about as loud with one, no step when one comes, goes or is turned, the rotors' own time, a tremolo in time, a drive
// that doesn't alias, nothing allocated, nothing left over after the sound.
#include <algorithm>
#include <cmath>
#include <string>
#include <vector>

#include "doctest.h"
#include "dsp/biquad.h"
#include "fx/sound_fx.h"
#include "helpers.h"
#include "num/prng.h"
#include "runtime/rt_guard.h"
#include "test_model_util.h"

namespace {

using rig::fx::SoundFx;
using rig::fx::SoundFxKind;
using rig::fx::SoundFxSpec;
using t13::slot;
using t13::patch;

constexpr double kRate = 48000;

struct Two {
  std::vector<float> l, r;
};

/** A chord with overtones, a little different on both sides, at `level` (rms). */
Two chord(double sec, double level, double sr = kRate) {
  Two s;
  const auto n = static_cast<std::size_t>(sec * sr / 128) * 128;
  s.l.assign(n, 0);
  s.r.assign(n, 0);
  double e = 0;
  for (const double f0 : {110.0, 164.8, 220.0, 277.2, 329.6})
    for (int h = 1; h <= 8; ++h)
      for (std::size_t i = 0; i < n; ++i) {
        const double w = 2 * M_PI * f0 * h * static_cast<double>(i) / sr, a = std::pow(h, -1.4);
        s.l[i] += static_cast<float>(a * std::sin(w + h));
        s.r[i] += static_cast<float>(a * std::sin(w + h + 0.4));
      }
  for (std::size_t i = 0; i < n; ++i) e += static_cast<double>(s.l[i]) * s.l[i];
  const auto g = static_cast<float>(level / std::sqrt(e / static_cast<double>(n)));
  for (std::size_t i = 0; i < n; ++i) s.l[i] *= g, s.r[i] *= g;
  return s;
}

void run(SoundFx &f, Two &s, double from, double to, double sr = kRate) {
  rig::rt::RenderScope scope;
  for (auto i = static_cast<std::size_t>(from * sr / 128) * 128; i + 128 <= s.l.size() && static_cast<double>(i) < to * sr; i += 128)
    f.process(&s.l[i], &s.r[i]);
}

double power(const Two &s, double from, double to, double sr = kRate) {
  double e = 0;
  const auto a = static_cast<std::size_t>(from * sr), b = std::min(s.l.size(), static_cast<std::size_t>(to * sr));
  for (std::size_t i = a; i < b; ++i) e += static_cast<double>(s.l[i]) * s.l[i] + static_cast<double>(s.r[i]) * s.r[i];
  return 10 * std::log10(e / 2 / static_cast<double>(b - a) + 1e-30);
}

SoundFxSpec with(SoundFxKind a, SoundFxKind b = SoundFxKind::Off) {
  SoundFxSpec s;
  s.kind[0] = static_cast<int>(a);
  s.kind[1] = static_cast<int>(b);
  return s;
}
constexpr SoundFxKind kAll[] = {SoundFxKind::Rotary, SoundFxKind::Drive, SoundFxKind::Tremolo,
                                SoundFxKind::Phaser, SoundFxKind::Ensemble, SoundFxKind::Compress};

/** The largest sample above 13 kHz: a step has it, nothing here does (the chord ends at 2.6 kHz). */
double ticks(const std::vector<float> &d, double from, double to) {
  std::vector<float> y(d);
  for (int k = 0; k < 4; ++k) {
    rig::wa::Biquad f;
    f.set(rig::wa::BiquadType::Highpass, 13000, -3.01, 0, kRate);
    f.process(y.data(), y.data(), y.size());
  }
  double m = 0;
  for (auto i = static_cast<std::size_t>(from * kRate); i < static_cast<std::size_t>(to * kRate); ++i)
    m = std::max(m, std::fabs(static_cast<double>(y[i])));
  return m;
}

}  // namespace

TEST_SUITE("soundfx") {
  TEST_CASE("each effect does something, about as loud as the sound was, in mono too") {
    const Two dry = chord(6, 0.12);
    const double was = power(dry, 1, 6);
    Two mono = dry;
    for (std::size_t i = 0; i < dry.l.size(); ++i) mono.l[i] = mono.r[i] = 0.5f * (dry.l[i] + dry.r[i]);
    for (const SoundFxKind k : kAll) {
      INFO("effect ", static_cast<int>(k));
      Two s = dry;
      SoundFx f(with(k), 0, kRate);
      run(f, s, 0, 6);
      CHECK(std::fabs(power(s, 1, 6) - was) < 2.0);
      double diff = 0;
      for (std::size_t i = 48000; i < s.l.size(); ++i) diff = std::max(diff, std::fabs(static_cast<double>(s.l[i] - dry.l[i])));
      CHECK(diff > 0.02);
      for (std::size_t i = 0; i < s.l.size(); ++i) s.l[i] = s.r[i] = 0.5f * (s.l[i] + s.r[i]);
      CHECK(std::fabs(power(s, 1, 6) - power(mono, 1, 6)) < 3.0);
    }
  }

  TEST_CASE("an effect comes, changes and goes without a step; the same one twice plays once") {
    const Two dry = chord(8, 0.12);
    const double quiet = ticks(dry.l, 0.5, 7.9);
    for (const SoundFxKind k : kAll) {
      INFO("effect ", static_cast<int>(k));
      Two s = dry;
      SoundFx f(SoundFxSpec{}, 0, kRate);
      const long before = rigtest::g_rtAllocs;
      run(f, s, 0, 1);
      f.set(with(k));
      run(f, s, 1, 2);
      SoundFxSpec far = with(k);
      far.rotarySpeed = far.rotaryStrength = far.driveAmount = far.tremDepth = far.phaserDepth = far.phaserColor = 1;
      far.driveTone = far.driveCabinet = far.tremPan = far.ensembleRate = 0;
      far.ensembleAmount = 2;
      far.compAmount = far.compFeel = 1;
      far.tremRate = 9;
      far.phaserRate = 3;
      f.set(far);
      run(f, s, 2, 4);
      far.kind[0] = static_cast<int>(k == SoundFxKind::Phaser ? SoundFxKind::Ensemble : SoundFxKind::Phaser);
      f.set(far);
      run(f, s, 4, 5);
      f.set(SoundFxSpec{});
      run(f, s, 5, 8);
      CHECK(rigtest::g_rtAllocs == before);
      CHECK_FALSE(f.on());
      // a rough drive has overtones up there by nature: it is looked at where it comes and goes
      CHECK(ticks(s.l, 0.5, 1.9) < quiet + 0.0001);
      if (k != SoundFxKind::Drive) CHECK(ticks(s.l, 1.9, 4.9) < quiet + 0.0005);
      CHECK(ticks(s.l, 5.2, 7.9) < quiet + 0.0001);
      for (std::size_t i = 6 * 48000; i < s.l.size(); ++i) REQUIRE(s.l[i] == dry.l[i]);
    }
    Two once = dry, twice = dry;
    SoundFx a(with(SoundFxKind::Phaser), 0, kRate), b(with(SoundFxKind::Phaser, SoundFxKind::Phaser), 0, kRate);
    run(a, once, 0, 1);
    run(b, twice, 0, 1);
    for (std::size_t i = 0; i < 47000; ++i) REQUIRE(once.l[i] == twice.l[i]);
  }

  TEST_CASE("D108: what 2.11 stored sounds as it did, sample for sample") {
    // three samples of the left side a second and a bit into the chord, from the released 2.11.0
    struct Then {
      SoundFxSpec spec;
      double at[3];
    };
    Then list[] = {
        {with(SoundFxKind::Ensemble), {-0.0982955, 0.170405, -0.0703658}},
        {with(SoundFxKind::Ensemble), {-0.155457, -0.0123572, -0.0244714}},
        {with(SoundFxKind::Compress), {-0.183929, 0.163363, -0.0707336}},
        {with(SoundFxKind::Drive), {-0.0990726, 0.140745, -0.192788}},
    };
    list[1].spec.ensembleAmount = 1;
    list[1].spec.ensembleRate = 0.8;
    list[3].spec.driveAmount = 0.75;
    for (const Then &x : list) {
      Two s = chord(2, 0.12);
      SoundFx f(x.spec, 0, kRate);
      run(f, s, 0, 2);
      int k = 0;
      for (const std::size_t i : {50000, 60001, 70003}) CHECK(s.l[i] == doctest::Approx(x.at[k++]).epsilon(0.0005));
    }
  }

  TEST_CASE("D108: an ensemble past the middle widens on, as loud, and mono keeps it") {
    const Two dry = chord(6, 0.12);
    const auto alike = [](const Two &s) {
      double a = 0, b = 0, c = 0;
      for (std::size_t i = 48000; i < s.l.size(); ++i) {
        const double l = s.l[i], r = s.r[i];
        a += l * l, b += r * r, c += l * r;
      }
      return c / std::sqrt(a * b);
    };
    double last = alike(dry);
    for (const double amount : {0.5, 1.0, 1.4, 2.0}) {
      Two s = dry;
      SoundFxSpec p = with(SoundFxKind::Ensemble);
      p.ensembleAmount = amount;
      SoundFx f(p, 0, kRate);
      run(f, s, 0, 6);
      INFO("amount ", amount);
      CHECK(alike(s) < last - 0.04);
      last = alike(s);
      CHECK(std::fabs(power(s, 1, 6) - power(dry, 1, 6)) < 1.5);
      for (std::size_t i = 0; i < s.l.size(); ++i) s.l[i] = s.r[i] = 0.5f * (s.l[i] + s.r[i]);
      CHECK(std::fabs(power(s, 1, 6) - power(dry, 1, 6)) < 4.0);
    }
  }

  TEST_CASE("D108: the gentle compressor evens out, and leaves the stroke and the tail where they were") {
    // like a piano: a loud stroke, a soft one, a loud one that dies away
    Two dry = chord(9, 0.25);
    for (std::size_t i = 0; i < dry.l.size(); ++i) {
      const double t = static_cast<double>(i) / kRate;
      const double g = t < 2 ? std::exp(-1.2 * t) : t < 4 ? 0.12 * std::exp(-1.2 * (t - 2)) : std::exp(-1.5 * (t - 4));
      dry.l[i] *= static_cast<float>(g);
      dry.r[i] *= static_cast<float>(g);
    }
    const auto gain = [&](double feel, double from, double to) {
      Two s = dry;
      SoundFxSpec p = with(SoundFxKind::Compress);
      p.compAmount = 0.35;
      p.compFeel = feel;
      SoundFx f(p, 0, kRate);
      run(f, s, 0, 9);
      return power(s, from, to) - power(dry, from, to);
    };
    CHECK(gain(1, 2.5, 3.9) - gain(1, 4.05, 4.3) > 1.5);  // soft and loud are closer
    CHECK(gain(1, 4.0, 4.01) < 1.5);                      // the stroke itself
    CHECK(gain(0, 4.0, 4.01) > 2.5);
    CHECK(gain(1, 8, 8.9) < 1.0);  // the tail
    CHECK(gain(0, 8, 8.9) > 3.5);
  }

  TEST_CASE("the rotary takes its time: the horn is fast in about a second, the drum in about five") {
    // noise for the horn (hz 0), a low tone for the drum: how often its level goes up and down in a second
    const auto turns = [](double hz, double from, double to, double speedAt) {
      Two s;
      const auto n = static_cast<std::size_t>(14 * kRate / 128) * 128;
      s.l.resize(n);
      rig::Mulberry32 any(3);
      for (std::size_t i = 0; i < n; ++i)
        s.l[i] = static_cast<float>(hz > 0 ? 0.2 * std::sin(2 * M_PI * hz * static_cast<double>(i) / kRate) : 0.4 * any.next() - 0.2);
      s.r = s.l;
      SoundFxSpec p = with(SoundFxKind::Rotary);
      p.rotaryStrength = 1;
      SoundFx f(p, 0, kRate);
      run(f, s, 0, speedAt);
      p.rotarySpeed = 1;
      f.set(p);
      run(f, s, speedAt, 14);
      std::vector<double> level;
      for (std::size_t i = static_cast<std::size_t>(from * kRate); i < static_cast<std::size_t>(to * kRate); i += 480) {
        double e = 0;
        for (std::size_t j = i; j < i + 480; ++j) e += static_cast<double>(s.l[j]) * s.l[j];
        level.push_back(e);
      }
      const double mean = [&] {
        double m = 0;
        for (const double x : level) m += x;
        return m / static_cast<double>(level.size());
      }();
      int up = 0;
      bool high = level[0] > mean;
      for (const double x : level) {
        if (!high && x > 1.1 * mean) ++up, high = true;
        if (x < 0.9 * mean) high = false;
      }
      return up / (to - from);
    };
    CHECK(turns(0, 0, 10, 13) == doctest::Approx(0.8).epsilon(0.15));
    CHECK(turns(0, 6, 9, 5) > 6.0);
    CHECK(turns(0, 6, 9, 5) < 7.4);
    CHECK(turns(400, 1.5, 2.5, 1) < 4.5);  // the drum is still on its way
    CHECK(turns(400, 8, 12, 1) == doctest::Approx(5.7).epsilon(0.12));
  }

  TEST_CASE("a tremolo in time: eighths at 120 go round four times a second, from the first note on") {
    Two s = chord(5, 0.12);
    for (std::size_t i = 0; i < 48000; ++i) s.l[i] = s.r[i] = 0;
    SoundFxSpec p = with(SoundFxKind::Tremolo);
    p.tremPan = 0;
    p.tremDepth = 1;
    p.tremSync = 3;
    SoundFx f(p, 120, kRate);
    run(f, s, 0, 5);
    const auto level = [&](double at) { return power(s, at - 0.012, at + 0.012); };
    for (const double beat : {1.25, 2.0, 3.0, 4.5}) CHECK(level(beat) - level(beat + 0.125) > 12);
  }

  TEST_CASE("the drive: what isn't an overtone stays under -55 dB, warm and rough") {
    for (const double amount : {0.35, 1.0}) {
      constexpr std::size_t n = 1 << 15;
      const double bin = 1135, hz = bin * kRate / n;  // 1662 Hz
      Two s;
      s.l.resize(3 * n);
      for (std::size_t i = 0; i < s.l.size(); ++i) s.l[i] = static_cast<float>(0.3 * std::sin(2 * M_PI * hz * static_cast<double>(i) / kRate));
      s.r = s.l;
      SoundFxSpec p = with(SoundFxKind::Drive);
      p.driveAmount = amount;
      p.driveCabinet = 0;
      SoundFx f(p, 0, kRate);
      run(f, s, 0, 3);
      std::vector<double> x(s.l.begin() + n, s.l.begin() + 2 * n);
      double all = 0, rest = 0;
      for (const double v : x) all += v * v;
      for (int h = 0; h * hz < kRate / 2; ++h) {
        double re = 0, im = 0;
        for (std::size_t i = 0; i < n; ++i) {
          const double w = 2 * M_PI * std::fmod(bin * h * static_cast<double>(i) / n, 1.0);
          re += x[i] * std::cos(w);
          im += x[i] * std::sin(w);
        }
        for (std::size_t i = 0; i < n; ++i) {
          const double w = 2 * M_PI * std::fmod(bin * h * static_cast<double>(i) / n, 1.0);
          x[i] -= (h ? 2.0 : 1.0) / n * (re * std::cos(w) + im * std::sin(w));
        }
      }
      for (const double v : x) rest += v * v;
      INFO("amount ", amount);
      CHECK(10 * std::log10(rest / all) < -55);
    }
  }

  TEST_CASE("everything at once at every rate: no NaN, no more than it should, silence after silence") {
    for (const double sr : {44100.0, 48000.0, 96000.0, 192000.0})
      for (const SoundFxKind k : kAll) {
        Two s = chord(2, 0.25, sr);
        s.l.resize(s.l.size() + static_cast<std::size_t>(sr / 128) * 128 * 2, 0);
        s.r.resize(s.l.size(), 0);
        SoundFxSpec p = with(k, k == SoundFxKind::Drive ? SoundFxKind::Rotary : SoundFxKind::Drive);
        p.driveAmount = p.phaserColor = p.ensembleAmount = p.compAmount = 1;
        SoundFx f(p, 0, sr);
        run(f, s, 0, 4, sr);
        double top = 0;
        for (const float v : s.l) {
          REQUIRE(std::isfinite(v));
          top = std::max(top, std::fabs(static_cast<double>(v)));
        }
        CHECK(top < 2.5);
        CHECK(power(s, 3.5, 3.9, sr) < -90);
      }
  }

  TEST_CASE("through the bridge: knobs of an effect that is off change nothing; a live switch, a song change, reading back") {
    const std::string knobs = R"("fxDriveAmount":0.9,"fxRotarySpeed":1,"fxTremSync":"1/8")";
    t13::Eng plain, off, live;
    REQUIRE(plain.use(patch({slot("synth", "warm-pad")})));
    REQUIRE(off.use(patch({slot("synth", "warm-pad", 1, knobs)})));
    REQUIRE(live.use(patch({slot("synth", "warm-pad")})));
    for (t13::Eng *e : {&plain, &off, &live}) {
      e->on(48, 0.1);
      e->on(55, 0.1);
      e->until(1);
    }
    CHECK(plain.L == off.L);
    CHECK(plain.R == off.R);
    CHECK_FALSE(rigtest::contains(live.set("slots.0.fx1", "\"drive\""), "\"ok\":false"));
    live.set("slots.0.fxDriveAmount", "0.8");
    off.set("slots.0.fx2", "\"phaser\"");
    for (t13::Eng *e : {&plain, &off, &live}) e->until(3);
    CHECK(plain.L != off.L);
    CHECK(plain.L != live.L);
    CHECK(rigtest::contains(live.call(R"({"v":1,"op":"get","id":8,"what":"param","path":"slots.0.fx1"})"), "drive"));
    CHECK(rigtest::contains(live.call(R"({"v":1,"op":"get","id":8,"what":"param","path":"slots.0.fxDriveAmount"})"), "0.8"));
    // the next song has the same sound without them: the channel stays, the effect goes
    REQUIRE(live.use(patch({slot("synth", "warm-pad")})));
    REQUIRE(plain.use(patch({slot("synth", "warm-pad")})));
    CHECK(live.sg().counters().reused == 1);
    live.until(6);
    plain.until(6);
    CHECK(t13::db(t13::rms(live.L, 5, 6)) == doctest::Approx(t13::db(t13::rms(plain.L, 5, 6))).epsilon(0.02));
    CHECK(rigtest::contains(live.call(R"({"v":1,"op":"hello","protocol":1,"id":1})"), "\"soundFx\""));
  }
}
