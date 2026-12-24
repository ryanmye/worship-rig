// SOUNDFX (D105). See fx/sound_fx.h. Each effect: what it is after, then the code.
#include "fx/sound_fx.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>

#include "dsp/biquad.h"

namespace rig::fx {
namespace {

constexpr std::size_t kN = SoundFx::kQuantum;
constexpr double kPi = 3.14159265358979323846;
constexpr float kPiF = static_cast<float>(kPi);

float lerp(float a, float b, float x) { return a + (b - a) * x; }

/** A knob: one step a quantum towards where it was put, straight lines in between. */
struct Knob {
  float from = 0, to = 0, target = 0;
  void jump(double v) { from = to = target = static_cast<float>(v); }
  void aim(double v) { target = static_cast<float>(v); }
  void step(float k) {
    from = to;
    to += (target - to) * k;
    if (std::fabs(target - to) < 1e-5f * (1.0f + std::fabs(target))) to = target;
  }
  bool moving() const { return from != to; }
  float slope() const { return (to - from) / static_cast<float>(kN); }
};

/** A turning phase: its cosine and sine, sample by sample. */
struct Turn {
  float c = 1, s = 0, dc = 1, ds = 0;
  void rate(double cyclesPerSample) {
    const double w = 2 * kPi * cyclesPerSample;
    dc = static_cast<float>(std::cos(w));
    ds = static_cast<float>(std::sin(w));
    const float g = 1.5f - 0.5f * (c * c + s * s);  // keeps it on the circle
    c *= g;
    s *= g;
  }
  void next() {
    const float x = c * dc - s * ds;
    s = c * ds + s * dc;
    c = x;
  }
};

/** One pole, 6 dB an octave. */
struct Pole {
  float y = 0, k = 0;
  void set(double hz, double sr) { k = static_cast<float>(1 - std::exp(-2 * kPi * hz / sr)); }
  float low(float x) { return y += (x - y) * k; }
};

/** 40 ms of the past at 192 kHz, read between the samples with a 4-point cubic (Lagrange). */
struct Ring {
  static constexpr std::size_t kSize = 8192, kMask = kSize - 1;
  alignas(16) float d[kSize];
  void clear() { std::memset(d, 0, sizeof d); }
  float read(std::size_t w, float delay) const {
    const float back = delay < 2 ? 2 : delay;
    const auto whole = static_cast<std::size_t>(back);
    const float x = back - static_cast<float>(whole);  // from the sample `whole` ago towards the older one
    const std::size_t at = w - whole;
    const float a = d[(at + 1) & kMask], b = d[at & kMask], c = d[(at - 1) & kMask], e = d[(at - 2) & kMask];
    const float c1 = c - a * (1.0f / 3) - b * 0.5f - e * (1.0f / 6);
    const float c2 = 0.5f * (a + c) - b, c3 = (1.0f / 6) * (e - a) + 0.5f * (b - c);
    return ((c3 * x + c2) * x + c1) * x + b;
  }
};

/** tanh to within 3 % (its Pade approximant), flat from 3 on. */
float soft(float x) {
  const float v = std::clamp(x, -3.0f, 3.0f), q = v * v;
  return v * (27.0f + q) / (27.0f + 9.0f * q);
}

// ---- rotary speaker -------------------------------------------------------------------------------------------------
// J. Smith, S. Serafin, J. Abel, D. Berners, "Doppler Simulation and the Leslie" (DAFx-02): the horn as a source going round
// (a delay of r/c either way), its brightness hanging on the angle, one reflection from the cabinet; the drum below 800 Hz
// mostly a change of level. Speeds of a model 147 (48 and 400 a minute above, 40 and 342 below) and the times to get there
// of a 122 (horn 0.9 s up, 1.0 s down; drum 5.5 up, 4.8 down): the measurements collected by the HammondWiki and its
// readers. Two microphones, a quarter turn apart.

struct Rotary {
  static constexpr double kHorn[2] = {48 / 60.0, 400 / 60.0}, kDrum[2] = {40 / 60.0, 342 / 60.0};
  static constexpr double kHornTau[2] = {0.9 / 3, 1.0 / 3}, kDrumTau[2] = {5.5 / 3, 4.8 / 3};  // up, down: 95 % there
  static constexpr double kReach = 0.18 / 343;  // the horn's radius over the speed of sound: seconds
  Knob strength;
  double speed = 0, hornHz = kHorn[0], drumHz = kDrum[0];
  Turn horn, drum;
  wa::Biquad lo[2], hi[2];
  Pole bright[4], omni;
  std::size_t w = 0;
  double sr = 48000;

  void rates(double rate) {
    sr = rate;
    for (int k = 0; k < 2; ++k) {  // Linkwitz-Riley: two Butterworths each way, which add up flat
      lo[k].set(wa::BiquadType::Lowpass, 800, -3.0102999566, 0, sr);
      hi[k].set(wa::BiquadType::Highpass, 800, -3.0102999566, 0, sr);
    }
    for (Pole &p : bright) p.set(2600, sr);
    omni.set(180, sr);
  }
  void start(const SoundFxSpec &s, Ring *r) {
    aim(s);
    strength.jump(s.rotaryStrength);
    hornHz = kHorn[0] + (kHorn[1] - kHorn[0]) * speed;
    drumHz = kDrum[0] + (kDrum[1] - kDrum[0]) * speed;
    for (wa::Biquad &f : lo) f.reset();
    for (wa::Biquad &f : hi) f.reset();
    for (Pole &p : bright) p.y = 0;
    omni.y = 0;
    r[0].clear();
    r[1].clear();
    horn = Turn{};
    drum = Turn{0, 1, 1, 0};
  }
  void aim(const SoundFxSpec &s) {
    speed = std::clamp(s.rotarySpeed, 0.0, 1.0);
    strength.aim(s.rotaryStrength);
  }
  void turn() {
    const auto go = [&](double &hz, const double (&ends)[2], const double (&tau)[2]) {
      const double to = ends[0] + (ends[1] - ends[0]) * speed;
      hz += (to - hz) * (1 - std::exp(-static_cast<double>(kN) / (sr * (to > hz ? tau[0] : tau[1]))));
    };
    go(hornHz, kHorn, kHornTau);
    go(drumHz, kDrum, kDrumTau);
    horn.rate(hornHz / sr);
    drum.rate(-drumHz / sr);  // the other way round
  }
  void process(float *l, float *r, Ring *ring, float k) {
    turn();
    strength.step(k);
    float low[kN], high[kN];
    for (std::size_t i = 0; i < kN; ++i) low[i] = high[i] = 0.5f * (l[i] + r[i]);
    float *one[1] = {low}, *two[1] = {high};
    wa::Biquad *const los[2] = {&lo[0], &lo[1]}, *const his[2] = {&hi[0], &hi[1]};
    wa::Biquad::chain(los, 2, one, 1, kN);
    wa::Biquad::chain(his, 2, two, 1, kN);
    const float perSec = static_cast<float>(sr), slope = strength.slope();
    const float mid = static_cast<float>(kReach) * perSec + 3, back = 0.0017f * perSec;
    const float cm = std::sqrt(0.5f);  // the microphones 45 degrees to either side
    for (std::size_t i = 0; i < kN; ++i, ++w) {
      ring[0].d[w & Ring::kMask] = high[i];
      ring[1].d[w & Ring::kMask] = low[i];
      horn.next();
      drum.next();
      const float s = strength.from + slope * static_cast<float>(i + 1);
      const float reach = static_cast<float>(kReach) * perSec * (0.25f + 0.75f * s);
      const float body = ring[1].read(w, mid), under = omni.low(body);
      const float up = 1 / std::sqrt((1 - 0.27f * s) * (1 - 0.27f * s));  // what the turning takes, on average (measured)
      float *const out[2] = {l, r};
      for (int m = 0; m < 2; ++m) {
        const float side = m == 0 ? cm : -cm;
        const float a = horn.c * cm + horn.s * side;                  // 1 = the horn looks at this microphone
        const float b = -(horn.c * 0.809f + horn.s * (m == 0 ? -0.588f : 0.588f));  // ... at the wall behind it
        const float x = ring[0].read(w, mid - reach * a), y = ring[0].read(w, mid + back - reach * b);
        const float dull = bright[m].low(x), wall = bright[2 + m].low(y);
        const float away = 0.5f * (1 - a);
        const float top = dull * (1 - 0.45f * s * away) + (x - dull) * (1 - 0.88f * s * away) + 0.26f * s * wall * (1 + b);
        const float d = 0.5f * (1 - (drum.c * cm + drum.s * side));
        out[m][i] = up * (top + under + (body - under) * (1 - 0.62f * s * d));
      }
    }
  }
};

// ---- drive and cabinet ----------------------------------------------------------------------------------------------
// Two soft clippers in a row, the first off centre (even harmonics, as a valve stage), computed at eight times the rate. The
// halving filters are elliptic half-bands as two all-pass branches (R. Valenzuela, A. Constantinides, "Digital signal
// processing schemes for efficient interpolation and decimation", IEE Proc. G 130(6), 1983), coefficients from the theta
// series: 100 dB from 0.27 of the higher rate at the first step, 82 dB from 0.32, 64 dB from 0.325. The cabinet is the usual
// shape of a guitar combo's 12-inch speaker: nothing below 80 Hz, a dip in the boxy middle, a presence peak near 2.5 kHz,
// steep above 5 kHz.

template <std::size_t N>
struct HalfBand {
  std::array<float, N> a;
  float sx[N][2] = {}, sy[N][2] = {};
  /** One all-pass branch (odd or even coefficients) over a left and a right. */
  void branch(unsigned first, float (&v)[2]) {
    for (unsigned k = first; k < N; k += 2)
      for (unsigned c = 0; c < 2; ++c) {
        const float o = (v[c] - sy[k][c]) * a[k] + sx[k][c];
        sx[k][c] = v[c];
        sy[k][c] = o;
        v[c] = o;
      }
  }
  void up(const float (&in)[2], float (&o0)[2], float (&o1)[2]) {
    for (unsigned c = 0; c < 2; ++c) o0[c] = o1[c] = in[c];
    branch(0, o0);
    branch(1, o1);
  }
  void down(float (&i0)[2], float (&i1)[2], float (&out)[2]) {
    branch(0, i1);
    branch(1, i0);
    for (unsigned c = 0; c < 2; ++c) out[c] = 0.5f * (i0[c] + i1[c]);
  }
  void clear() {
    std::memset(sx, 0, sizeof sx);
    std::memset(sy, 0, sizeof sy);
  }
};
constexpr std::array<float, 8> kFirst = {0.040633460924f, 0.150505129023f, 0.300757055992f, 0.460774504961f,
                                         0.609524314896f, 0.738503841119f, 0.849223810392f, 0.949742783705f};
constexpr std::array<float, 4> kSecond = {0.063676135625f, 0.236978866492f, 0.486229080897f, 0.802361914049f};
constexpr std::array<float, 3> kThird = {0.098861885684f, 0.360363682884f, 0.743754643036f};

struct Drive {
  Knob amount, tone, cabinet;
  HalfBand<8> up1{kFirst}, down1{kFirst};
  HalfBand<4> up2{kSecond}, down2{kSecond};
  HalfBand<3> up3{kThird}, down3{kThird};
  wa::Biquad pre[2][2], cab[6][2], tilt[1][2], post[2][2];
  Pole dull[2];
  float env = 0;
  double sr = 48000;
  float toneAt = -1;
  float push = 1, gainFrom = 0, gainTo = 0, backFrom = 0, backTo = 0;

  void rates(double rate) {
    sr = rate;
    using T = wa::BiquadType;
    const auto both = [&](wa::Biquad (&f)[2], T t, double hz, double q, double db) {
      f[0].set(t, hz, q, db, sr);
      f[1].set(t, hz, q, db, sr);
    };
    both(pre[0], T::Lowshelf, 180, 0, -7);  // less bass into the clippers keeps a left hand clear; most of it comes back
    both(pre[1], T::Peaking, 900, 0.5, 2);
    both(post[0], T::Highpass, 18, -3.01, 0);
    both(post[1], T::Lowshelf, 180, 0, 5);
    both(cab[0], T::Highpass, 78, 0, 0);
    both(cab[1], T::Peaking, 115, 1.1, 2.5);
    both(cab[2], T::Peaking, 420, 0.8, -3);
    both(cab[3], T::Peaking, 2500, 0.9, 4);
    both(cab[4], T::Lowpass, 4900, -5.33, 0);  // a 4th-order Butterworth in two sections
    both(cab[5], T::Lowpass, 4900, 2.32, 0);
    for (Pole &p : dull) p.set(7000, sr);  // what is above only adds fizz
    toneAt = -1;
  }
  void start(const SoundFxSpec &s) {
    amount.jump(s.driveAmount);
    tone.jump(s.driveTone);
    cabinet.jump(s.driveCabinet);
    up1.clear();
    up2.clear();
    down1.clear();
    down2.clear();
    up3.clear();
    down3.clear();
    dull[0].y = dull[1].y = 0;
    const auto rest = [](wa::Biquad *f, std::size_t n) {
      for (std::size_t i = 0; i < n; ++i) f[i].reset();
    };
    rest(&pre[0][0], 4);
    rest(&cab[0][0], 12);
    rest(&tilt[0][0], 2);
    rest(&post[0][0], 4);
    env = 0;
    toneAt = -1;
    levels();
    gainFrom = gainTo;
    backFrom = backTo;
  }
  void aim(const SoundFxSpec &s) {
    amount.aim(s.driveAmount);
    tone.aim(s.driveTone);
    cabinet.aim(s.driveCabinet);
  }
  /** How hard the clippers are met, and what brings the sound back to the level it came with. */
  void levels() {
    gainFrom = gainTo;
    backFrom = backTo;
    gainTo = std::pow(10.0f, lerp(4, 36, amount.to) / 20);
    // a clipper met by g x e gives about g e / sqrt(1 + c (g e)^2). Undone in full at the level sounds usually have, by
    // three quarters as they get louder and softer: the hand is still heard, and nothing swells as a chord dies away.
    // c: from how high the clippers let it get.
    constexpr float kUsual = 0.14f;  // chords on this app's sounds: -15 to -20 dB, measured
    push = 1 + 1.6f * amount.to * amount.to;
    const float top = soft(push) / push, c = 0.65f / (top * top);
    const float at = 1 + c * gainTo * gainTo * kUsual * kUsual, now = 1 + c * gainTo * gainTo * env;
    const float half = std::sqrt(std::sqrt(now / at));
    backTo = (1.1f - 0.15f * amount.to) * std::sqrt(at) / gainTo * half * std::sqrt(half);
  }
  void process(float *l, float *r, float k) {
    amount.step(k);
    tone.step(k);
    cabinet.step(k);
    float e = 0;
    for (std::size_t i = 0; i < kN; ++i) e += l[i] * l[i] + r[i] * r[i];
    e /= static_cast<float>(2 * kN);
    env += (e - env) * static_cast<float>(1 - std::exp(-static_cast<double>(kN) / (sr * (e > env ? 0.012 : 0.18))));
    levels();
    if (tone.to != toneAt) {
      toneAt = tone.to;
      for (wa::Biquad &f : tilt[0]) f.set(wa::BiquadType::Highshelf, 1500, 0, (static_cast<double>(toneAt) - 0.5) * 18, sr);
    }
    float *ch[2] = {l, r};
    wa::Biquad *const ps[2] = {pre[0], pre[1]};
    wa::Biquad::chain(ps, 2, ch, 2, kN);
    const float dg = (gainTo - gainFrom) / static_cast<float>(kN), db = (backTo - backFrom) / static_cast<float>(kN);
    const float bias = 0.22f * (1 - 0.5f * amount.to * amount.to);
    const float bias0 = soft(bias);
    const auto shape = [&](float (&v)[2]) {
      for (float &x : v) x = soft(push * (soft(x + bias) - bias0)) / push;
    };
    for (std::size_t i = 0; i < kN; ++i) {
      const float g = gainFrom + dg * static_cast<float>(i + 1), b = backFrom + db * static_cast<float>(i + 1);
      float in[2] = {dull[0].low(l[i]) * g, dull[1].low(r[i]) * g}, p[2][2], q[2][2], t[2][2], h[2][2], out[2];
      up1.up(in, p[0], p[1]);
      for (int j = 0; j < 2; ++j) {
        up2.up(p[j], q[0], q[1]);
        for (int m = 0; m < 2; ++m) {
          up3.up(q[m], t[0], t[1]);
          shape(t[0]);
          shape(t[1]);
          down3.down(t[0], t[1], q[m]);
        }
        down2.down(q[0], q[1], h[j]);
      }
      down1.down(h[0], h[1], out);
      l[i] = out[0] * b;
      r[i] = out[1] * b;
    }
    wa::Biquad *const ts[3] = {post[0], post[1], tilt[0]};
    wa::Biquad::chain(ts, 3, ch, 2, kN);
    float wet[2][kN];
    std::memcpy(wet[0], l, sizeof wet[0]);
    std::memcpy(wet[1], r, sizeof wet[1]);
    float *wh[2] = {wet[0], wet[1]};
    wa::Biquad *const cs[6] = {cab[0], cab[1], cab[2], cab[3], cab[4], cab[5]};
    wa::Biquad::chain(cs, 6, wh, 2, kN);
    const float slope = cabinet.slope();
    for (std::size_t i = 0; i < kN; ++i) {
      const float c = cabinet.from + slope * static_cast<float>(i + 1);
      l[i] = lerp(l[i], wet[0][i], c);
      r[i] = lerp(r[i], wet[1][i], c);
    }
  }
};

// ---- tremolo --------------------------------------------------------------------------------------------------------
// The two classics: the level going up and down, or (as in the electric pianos with a stereo cabinet) the sound going from
// side to side at a steady power. The wave is a sine, a little flattened, as a lamp and a photocell make it. The first note
// after a silence starts it from the top, so in time with the song it goes with the hands.

struct Tremolo {
  static constexpr double kQuarters[6] = {0, 2, 1, 0.5, 1.0 / 3, 0.25};  // off|1/2|1/4|1/8|1/8t|1/16
  static constexpr double kNoTempo = 90;                                 // as the arpeggiator (model/notefx.h)
  Knob depth, side;
  Turn lfo;
  double hz = 4.5, freeHz = 4.5, sr = 48000;
  int sync = 0;
  int silent = 0;

  void start(const SoundFxSpec &s, double bpm) {
    aim(s);
    depth.jump(s.tremDepth);
    side.jump(s.tremPan);
    lfo = Turn{};
    silent = 1 << 20;
    hz = want(bpm);
  }
  void aim(const SoundFxSpec &s) {
    depth.aim(s.tremDepth);
    side.aim(s.tremPan);
    freeHz = s.tremRate;
    sync = std::clamp(static_cast<int>(s.tremSync), 0, 5);
  }
  double want(double bpm) const { return sync ? (bpm > 0 ? bpm : kNoTempo) / 60 / kQuarters[sync] : freeHz; }
  void process(float *l, float *r, float k, double bpm) {
    depth.step(k);
    side.step(k);
    const double to = want(bpm);
    hz = std::fabs(to - hz) < 1e-4 ? to : hz + (to - hz) * static_cast<double>(k);
    lfo.rate(hz / sr);
    const float dd = depth.slope(), ds = side.slope();
    float peak = 0;
    for (std::size_t i = 0; i < kN; ++i) peak = std::max(peak, std::max(std::fabs(l[i]), std::fabs(r[i])));
    if (peak < 1e-4f) {
      silent = std::min(silent + 1, 1 << 20);
    } else {
      if (silent * static_cast<double>(kN) > 0.15 * sr) lfo.c = 1, lfo.s = 0;
      silent = 0;
    }
    for (std::size_t i = 0; i < kN; ++i) {
      const float n = static_cast<float>(i + 1), d = depth.from + dd * n, p = side.from + ds * n;
      const auto wave = [](float x) { return x * (1.3f - 0.3f * x * x); };
      const float up = wave(lfo.c), across = wave(lfo.s);
      lfo.next();
      const float level = (1 - 0.5f * d * (1 - up)) * (1 + 0.51f * d);  // as loud on the ear as before
      // sin and cos of 45 degrees +- 45 d: the power of both sides together stays
      const float a = 0.25f * kPiF * d * across, a2 = a * a;
      const float sn = a * (1 - a2 * (1.0f / 6 - a2 * (1.0f / 120))), cs = 1 - a2 * (0.5f - a2 * (1.0f / 24 - a2 / 720));
      l[i] *= lerp(level, cs - sn, p);
      r[i] *= lerp(level, cs + sn, p);
    }
  }
};

// ---- phaser ---------------------------------------------------------------------------------------------------------
// Four first-order all-passes swept together and added to the sound, a little of their end back into their beginning: the
// layout of the classic pedals (F. Eichas, M. Fink, M. Holters, U. Zoelzer, "Physical Modeling of the MXR Phase 90 Guitar
// Effect Pedal", DAFx-14). The sweep is even in octaves; the right side runs 60 degrees behind the left.

struct Phaser {
  Knob depth, color;
  Turn lfo;
  double hz = 0.35, toHz = 0.35, sr = 48000;
  float at[2] = {0, 0}, x1[2][4] = {}, y1[2][4] = {}, last[2] = {0, 0};
  bool fresh = true;

  void start(const SoundFxSpec &s) {
    aim(s);
    depth.jump(s.phaserDepth);
    color.jump(s.phaserColor);
    hz = toHz;
    lfo = Turn{0, 1, 1, 0};
    std::memset(x1, 0, sizeof x1);
    std::memset(y1, 0, sizeof y1);
    last[0] = last[1] = 0;
    fresh = true;
  }
  void aim(const SoundFxSpec &s) {
    depth.aim(s.phaserDepth);
    color.aim(s.phaserColor);
    toHz = s.phaserRate;
  }
  void process(float *l, float *r, float k) {
    constexpr std::size_t kSeg = 16;
    depth.step(k);
    color.step(k);
    hz += (toHz - hz) * static_cast<double>(k);
    lfo.rate(hz * static_cast<double>(kSeg) / sr);
    const float dd = depth.slope(), dc = color.slope();
    float *const ch[2] = {l, r};
    for (std::size_t s = 0; s < kN; s += kSeg) {
      lfo.next();
      const float n = static_cast<float>(s + kSeg), d = depth.from + dd * n;
      const float fb = 0.62f * (color.from + dc * n);
      // the dips take some of the sound, what goes round adds some (measured)
      const float level = 1.47f - 0.38f * fb;
      const float turns[2] = {lfo.s, lfo.s * 0.5f - lfo.c * 0.866f};
      for (int c = 0; c < 2; ++c) {
        const float f = std::min(760.0f * std::exp2(1.9f * d * turns[c]), 0.4f * static_cast<float>(sr));
        const float t = std::tan(kPiF * f / static_cast<float>(sr)), to = (t - 1) / (t + 1);
        if (fresh) at[c] = to;
        const float step = (to - at[c]) / static_cast<float>(kSeg);
        float a = at[c];
        for (std::size_t i = s; i < s + kSeg; ++i) {
          a += step;
          const float x = ch[c][i];
          float v = x - fb * last[c];
          for (int j = 0; j < 4; ++j) {
            const float y = a * (v - y1[c][j]) + x1[c][j];
            x1[c][j] = v;
            y1[c][j] = y;
            v = y;
          }
          last[c] = v;
          ch[c][i] = level * 0.5f * (x + v);
        }
        at[c] = to;
      }
      fresh = false;
    }
  }
};

// ---- ensemble -------------------------------------------------------------------------------------------------------
// The string machines' ensemble: three delay lines, each moved by a slow and a fast wave together (about 0.6 and 6 Hz), a
// third of a turn apart, so that they never all go sharp or flat at once. Here one line comes from the left, one from the
// right, one from the middle; the lows stay as they are, and nothing is turned upside down, so mono keeps the sound.

struct Ensemble {
  Knob amount;
  double rate = 1, toRate = 1, sr = 48000;
  Turn slow, fast;
  Pole deep[2], air[2];
  std::size_t w = 0;

  void rates(double rateHz) {
    sr = rateHz;
    for (Pole &p : deep) p.set(140, sr);
    for (Pole &p : air) p.set(11000, sr);
  }
  void start(const SoundFxSpec &s, Ring *r) {
    aim(s);
    amount.jump(s.ensembleAmount);
    rate = toRate;
    slow = Turn{};
    fast = Turn{};
    for (Pole &p : deep) p.y = 0;
    for (Pole &p : air) p.y = 0;
    r[0].clear();
    r[1].clear();
  }
  void aim(const SoundFxSpec &s) {
    amount.aim(s.ensembleAmount);
    toRate = std::exp2(2 * (std::clamp(s.ensembleRate, 0.0, 1.0) - 0.5));
  }
  void process(float *l, float *r, Ring *ring, float k) {
    amount.step(k);
    const auto calmAt = [](double x) { return 1 / static_cast<float>(std::sqrt(x)); };  // faster is not also deeper
    const float calm0 = calmAt(rate);
    rate += (toRate - rate) * static_cast<double>(k);
    slow.rate(0.6 * rate / sr);
    fast.rate(5.9 * rate / sr);
    const float ms = static_cast<float>(sr) * 0.001f, da = amount.slope();
    const float dcalm = (calmAt(rate) - calm0) / static_cast<float>(kN);
    for (std::size_t i = 0; i < kN; ++i, ++w) {
      ring[0].d[w & Ring::kMask] = l[i];
      ring[1].d[w & Ring::kMask] = r[i];
      slow.next();
      fast.next();
      const float n = static_cast<float>(i + 1), a = amount.from + da * n, calm = calm0 + dcalm * n;
      // up to 1 it is an addition to the sound (2.11's whole range); from there to 2 it takes the sound's place, as in the
      // old machines, which let nothing through untouched (D108)
      const float e = std::max(0.0f, a - 1), f = a - e;
      const float ds = ms * (0.7f + 1.1f * f + 1.4f * e) * calm, df = ms * (0.10f * f + 0.05f * e) * calm, back = ms * 3 * e;
      const auto at = [&](float cs, float sn, float base) {
        return ms * base + back + ds * (slow.c * cs - slow.s * sn) + df * (fast.c * cs - fast.s * sn);
      };
      const float mid = at(1, 0, 6.4f);
      const float left = ring[0].read(w, at(-0.5f, 0.866f, 5.1f)), right = ring[1].read(w, at(-0.5f, -0.866f, 5.9f));
      const float both = 0.5f * (ring[0].read(w, mid) + ring[1].read(w, mid));
      const float dry = 1 - 0.32f * f - 0.50f * e, wet = 0.80f * f + 0.12f * e, own = 0.8f + 0.3f * e, mids = 0.6f - 0.25f * e;
      const float in[2] = {l[i], r[i]}, v[2] = {air[0].low(own * left + mids * both), air[1].low(own * right + mids * both)};
      float *const out[2] = {l, r};
      for (int c = 0; c < 2; ++c) {
        const float x = in[c] * dry + v[c] * wet, low = deep[c].low(x - in[c]);
        out[c][i] = x - low;
      }
    }
  }
};

// ---- compressor -----------------------------------------------------------------------------------------------------
// D. Giannoulis, M. Massberg, J. Reiss, "Digital Dynamic Range Compressor Design" (J. Audio Eng. Soc. 60(6), 2012): feed
// forward, levels in dB, a soft knee, the gain smoothed by a decoupled peak detector; both sides together. Two ways to do it:
// Quick (2.11's) goes with every note: it presses the loud ones and lifts what follows, up to 8 dB. Gentle (D108) goes with
// the phrase: a wider knee, a lower ratio, half a second to let go, half as much up, and less of that as a sound dies
// away, so neither the strokes nor the tail come forward.

struct Compress {
  Knob amount;
  float env = 0, held = 0, gain = 1;
  bool gentle = false;
  int settling = 0;  // segments after a change of feel: the gain walks to where the other way has it
  double sr = 48000;
  void start(const SoundFxSpec &s) {
    amount.jump(s.compAmount);
    gentle = s.compFeel > 0.5;
    settling = 0;
    env = held = 0;
    gain = 1;
    if (gentle) held = soften(-kUsualDb, amount.to);  // it starts from the sound as it is
  }
  void aim(const SoundFxSpec &s) {
    amount.aim(s.compAmount);
    if (gentle != (s.compFeel > 0.5)) settling = static_cast<int>(sr / 160);  // 0.1 s
    gentle = s.compFeel > 0.5;
  }
  static constexpr float kUsualDb = 14;
  /** Gentle: dB taken off at a level of `db`. */
  static float soften(float db, float a) {
    const float knee = 20, slope = 1 - 1 / lerp(1.15f, 3, a), x = db + 22;
    if (x <= -knee / 2) return 0;
    if (x >= knee / 2) return slope * x;
    const float y = x + knee / 2;
    return slope * y * y / (2 * knee);
  }
  /** Gentle: a segment's gain in dB. */
  float follow(float db, float a, float attack, float release) {
    const float cut = soften(db, a);
    held += (cut - held) * (cut > held ? attack : release);
    const float up = soften(-kUsualDb, a) - held;
    if (up <= 0) return up;
    const float most = (1.5f + 4 * a) * std::clamp((db + 52) / 20, 0.0f, 1.0f);
    return up * most / (up + most + 1e-6f);  // towards 1.5 to 5.5 dB, nothing under -52 dB
  }
  static float over(float db, float a) {  // dB taken off at a level of `db`
    const float knee = 12, slope = 1 - 1 / lerp(1.6f, 4, a), x = db - lerp(-19, -31, a);
    if (x <= -knee / 2) return 0;
    if (x >= knee / 2) return slope * x;
    const float y = x + knee / 2;
    return slope * y * y / (2 * knee);
  }
  void process(float *l, float *r, float k) {
    constexpr std::size_t kSeg = 16;
    amount.step(k);
    const float a = amount.to, scale = std::min(1.0f, a * 20);
    const auto pole = [&](double sec) { return static_cast<float>(1 - std::exp(-static_cast<double>(kSeg) / (sr * sec))); };
    const float mean = pole(gentle ? 0.02 : 0.008), attack = pole(gentle ? 0.012 : 0.018), release = pole(gentle ? 0.5 : 0.26);
    const float make = scale * over(-15.5f, a);  // back to where a sound at its usual level was
    for (std::size_t s = 0; s < kN; s += kSeg) {
      float e = 0;
      for (std::size_t i = s; i < s + kSeg; ++i) e = std::max(e, 0.0f) + 0.5f * (l[i] * l[i] + r[i] * r[i]);
      env += (e / static_cast<float>(kSeg) - env) * mean;
      const float db = 3.0103f * std::log2(env + 1e-12f);
      float turn;
      if (gentle) {
        turn = scale * follow(db, a, attack, release);
      } else {
        const float cut = scale * over(db, a);
        held += (cut - held) * (cut > held ? attack : release);
        turn = make - held;
      }
      if (settling > 0) {
        --settling;
        const float was = 6.0206f * std::log2(gain);
        turn = std::clamp(turn, was - 0.05f, was + 0.05f);
      }
      const float to = std::exp2(turn / 6.0206f), step = (to - gain) / static_cast<float>(kSeg);
      for (std::size_t i = s; i < s + kSeg; ++i) {
        gain += step;
        l[i] *= gain;
        r[i] *= gain;
      }
      gain = to;
    }
  }
};

/** One of the two places: the effect that plays there, and how much of it is there while it comes or goes. */
struct Place {
  SoundFxKind kind = SoundFxKind::Off, want = SoundFxKind::Off;
  float mix = 0;
  int warm = 0;  // quanta it runs unheard first, so that its delay lines are full when it is let in
  Rotary rotary;
  Drive drive;
  Tremolo tremolo;
  Phaser phaser;
  Ensemble ensemble;
  Compress compress;
  Ring ring[2];

  void rates(double sr) {
    rotary.rates(sr);
    drive.rates(sr);
    tremolo.sr = sr;
    phaser.sr = sr;
    ensemble.rates(sr);
    compress.sr = sr;
  }
  void begin(const SoundFxSpec &s, double bpm) {
    kind = want;
    switch (kind) {
      case SoundFxKind::Rotary: return rotary.start(s, ring);
      case SoundFxKind::Drive: return drive.start(s);
      case SoundFxKind::Tremolo: return tremolo.start(s, bpm);
      case SoundFxKind::Phaser: return phaser.start(s);
      case SoundFxKind::Ensemble: return ensemble.start(s, ring);
      case SoundFxKind::Compress: return compress.start(s);
      default: return;
    }
  }
  void aim(const SoundFxSpec &s) {
    switch (kind) {
      case SoundFxKind::Rotary: return rotary.aim(s);
      case SoundFxKind::Drive: return drive.aim(s);
      case SoundFxKind::Tremolo: return tremolo.aim(s);
      case SoundFxKind::Phaser: return phaser.aim(s);
      case SoundFxKind::Ensemble: return ensemble.aim(s);
      case SoundFxKind::Compress: return compress.aim(s);
      default: return;
    }
  }
  void run(float *l, float *r, float k, double bpm) {
    switch (kind) {
      case SoundFxKind::Rotary: return rotary.process(l, r, ring, k);
      case SoundFxKind::Drive: return drive.process(l, r, k);
      case SoundFxKind::Tremolo: return tremolo.process(l, r, k, bpm);
      case SoundFxKind::Phaser: return phaser.process(l, r, k);
      case SoundFxKind::Ensemble: return ensemble.process(l, r, ring, k);
      case SoundFxKind::Compress: return compress.process(l, r, k);
      default: return;
    }
  }
};

}  // namespace

struct SoundFx::Impl {
  SoundFxSpec spec;
  double bpm = 0, sr = 48000;
  float glide = 0, fade = 0;
  Place place[kSoundFxPlaces];

  void rates(double rate) {
    sr = rate;
    glide = static_cast<float>(1 - std::exp(-static_cast<double>(kN) / (0.03 * sr)));
    fade = static_cast<float>(static_cast<double>(kN) / (0.03 * sr));
    for (Place &p : place) p.rates(sr);
  }
};

SoundFx::SoundFx(const SoundFxSpec &spec, double bpm, double sampleRate) : p_(std::make_unique<Impl>()) {
  p_->rates(sampleRate);
  p_->bpm = bpm;
  p_->spec = spec;
  for (int k = 0; k < kSoundFxPlaces; ++k) {
    Place &p = p_->place[k];
    p.want = spec.at(k);
    p.begin(spec, bpm);
    p.mix = p.kind == SoundFxKind::Off ? 0.0f : 1.0f;
  }
}

SoundFx::~SoundFx() = default;

void SoundFx::set(const SoundFxSpec &spec) {
  p_->spec = spec;
  for (int k = 0; k < kSoundFxPlaces; ++k) {
    p_->place[k].want = spec.at(k);
    p_->place[k].aim(spec);
  }
}

void SoundFx::setTempo(double bpm) { p_->bpm = bpm; }

void SoundFx::setSampleRate(double sampleRate) {
  if (sampleRate != p_->sr) p_->rates(sampleRate);
}

bool SoundFx::on() const {
  for (const Place &p : p_->place)
    if (p.kind != SoundFxKind::Off || p.want != SoundFxKind::Off) return true;
  return false;
}

void SoundFx::idle() {
  for (Place &p : p_->place) {
    if (p.kind != p.want) p.begin(p_->spec, p_->bpm);
    p.mix = p.kind == SoundFxKind::Off ? 0.0f : 1.0f;
    p.warm = 0;
    if (p.kind == SoundFxKind::Rotary) p.rotary.turn();
  }
}

void SoundFx::process(float *left, float *right) {
  for (Place &p : p_->place) {
    if (p.kind != p.want && p.mix <= 0) {
      p.begin(p_->spec, p_->bpm);
      p.warm = static_cast<int>(0.012 * p_->sr / static_cast<double>(kN)) + 1;
    }
    if (p.kind == SoundFxKind::Off) continue;
    const float way = p.kind != p.want ? -p_->fade : p.warm > 0 ? 0 : p_->fade;
    if (p.warm > 0) --p.warm;
    const float to = std::clamp(p.mix + way, 0.0f, 1.0f);
    if (p.mix >= 1 && to >= 1) {
      p.run(left, right, p_->glide, p_->bpm);
      continue;
    }
    float dry[2][kN];
    std::memcpy(dry[0], left, sizeof dry[0]);
    std::memcpy(dry[1], right, sizeof dry[1]);
    p.run(left, right, p_->glide, p_->bpm);
    const float step = (to - p.mix) / static_cast<float>(kN);
    for (std::size_t i = 0; i < kN; ++i) {
      const float m = p.mix + step * static_cast<float>(i + 1);
      left[i] = lerp(dry[0][i], left[i], m);
      right[i] = lerp(dry[1][i], right[i], m);
    }
    p.mix = to;
  }
}

}  // namespace rig::fx
