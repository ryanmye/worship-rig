// SamplerInstrument: the audio-thread half of the sampler (see sampler.h for the node graph it mirrors).
// Sources: app/js/engine/sampler.js (SamplerInstrument), app/js/engine/instruments.js (BasicVoice, BasicAllocator),
// app/js/shared/touch-curve.js (velocityDb), app/js/shared/automation.js (setNow, rampTo, releaseTau,
// stopAfterRelease). Every number JS computes goes through rig::js (bit-identical to V8); the Web Audio nodes are
// the wave-1 Chromium 157.0.8103.78 ports (wa::BufferSource, wa::Biquad / wa::BiquadFilter, wa::Gain, wa::Param).
#include "inst/sampler.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <limits>
#include <memory>

#include "inst/sampler_service.h"
#include "num/js_math.h"
#include "surround/field.h"
#include "time/automation.h"

namespace rig {
namespace {

constexpr double kInf = std::numeric_limits<double>::infinity();
constexpr double kStealFade = 0.02;    // instruments.js STEAL_FADE
constexpr double kAllOffFade = 0.03;   // sampler.js allOff default
constexpr double kDynPivot = 0.75;     // touch-curve.js DYN_PIVOT
constexpr double kDynUpMax = 3;        // touch-curve.js DYN_UP_MAX (TOUCH D43 = 1.1.2)
constexpr double kDynWideSpan = 20;    // touch-curve.js DYN_WIDE_SPAN
constexpr double kTakeReach = 5;        // ALIVE (D99): dB between layers that may stand in for each other
constexpr double kReleaseMin = 0.02, kReleaseMax = 1.5;  // sampler.js RELEASE_RANGE (the param's min / max)

double clampD(double x, double lo, double hi) { return std::min(hi, std::max(lo, x)); }

/** sampler.js BUTTER2_Q = 20·log10(SQRT1_2): a 2-pole Butterworth for a Web Audio lowpass (Q in dB). */
double butter2Q() {
  static const double q = 20 * js::log10(js::kSqrt1_2);
  return q;
}

/** touch-curve.js velocityDb(v01, spanDb, range), operation for operation (TOUCH D43 = 1.1.2 915f496): past 3 the
 *  multi-layer span widens downwards only; spans >= 20 dB (single layer) stop at 3. Ranges <= 3: as before. */
double velocityDb(double v01, double spanDb, double range) {
  if (range == 1) return -spanDb * (1 - v01);
  const double r = std::min(range, kDynUpMax);
  const double base = -spanDb * (1 - v01) + spanDb * (r - 1) * (v01 - kDynPivot);
  if (range <= kDynUpMax || spanDb >= kDynWideSpan) return base;
  return base - spanDb * (range - kDynUpMax) * (1 - v01);  // 1.1.2: downward only past 3
}

}  // namespace

int samplerParamIndex(std::string_view key) {
  if (key == "release") return kSamplerRelease;
  if (key == "tone") return kSamplerTone;
  return -1;
}

SamplerZones::~SamplerZones() {
  if (!leases) return;
  for (const Layer &L : layers)
    for (const Sample &s : L.samples) leases->release(s.buf);
}

SamplerInstrument::SamplerInstrument(const SamplerSetup &s, SamplerZones *zones, double sampleRate)
    : setup_(s),
      zones_(zones),
      sr_(sampleRate),
      release_(clampD(s.release, kReleaseMin, kReleaseMax)),
      tone_(clampD(s.tone, 0, 1)),
      relOverride_(s.releaseOverride > 0 ? s.releaseOverride : 0),
      trim_(static_cast<float>(js::pow(10, s.gainTrimDb / 20))),
      toneLp_(wa::BiquadType::Lowpass, 0, 0, 0) {
  toneLp_.reinit(wa::BiquadType::Lowpass, toneHz(), butter2Q(), 0);
  toneLpPlaced_.reinit(wa::BiquadType::Lowpass, toneHz(), butter2Q(), 0);
  toneLpFar_.reinit(wa::BiquadType::Lowpass, toneHz(), butter2Q(), 0);
}

SamplerInstrument::~SamplerInstrument() {
  for (unsigned i = 0; i < garbageN_; ++i) delete garbage_[i];
  delete zones_;
}

// ---- helpers ------------------------------------------------------------------------------------------------------

double SamplerInstrument::toneHz() const {
  // sampler.js _toneHz: tone 1 (no morph) puts the corner at Nyquist, where Chromium's lowpass is an exact bypass
  const double t = clampD(tone_, 0, 1);
  const double f = 500 * js::pow(40, clampD(t + 0.3 * morph_, 0, 1));
  return f >= 19999 ? sr_ / 2 : f;
}

double SamplerInstrument::timeOf(std::int64_t frame) {
  // before the first render the quantum start is not known yet: the graph applies a command at the start of the
  // quantum that contains its frame (128-frame grid from 0 until a rate change; the first render corrects it)
  if (!rendered_ && frame != kFrameNow && frame >= 0) frame0_ = frame - frame % static_cast<std::int64_t>(kQ);
  // atT(ctx, when): a time in the past (or "now") plays at the current render time
  if (frame == kFrameNow || frame < frame0_) return static_cast<double>(frame0_) / sr_;
  return static_cast<double>(frame) / sr_;
}

void SamplerInstrument::prepParams(Voice &v) {
  v.src.playbackRate().setContextTime(frame0_, sr_);
  v.src.detune().setContextTime(frame0_, sr_);
  v.env.gain().setContextTime(frame0_, sr_);
}

void SamplerInstrument::deferGarbage(Owned *p) {
  if (!p) return;
  if (garbageN_ < std::size(garbage_)) {
    garbage_[garbageN_++] = p;
    return;
  }
  // never on a real path (one payload per command, drained every quantum): more than 8 payloads in one quantum
  // LEAK the previous last entry rather than free on the audio thread
  garbage_[garbageN_ - 1] = p;
}

void SamplerInstrument::rampTone(double t, double tau) {
  for (wa::BiquadFilter *f : {&toneLp_, &toneLpPlaced_, &toneLpFar_}) {
    f->frequency().setContextTime(frame0_, sr_);
    wa::rampTo(f->frequency(), toneHz(), t, tau);
  }
}

SamplerInstrument::Counts SamplerInstrument::counts() const {
  Counts c;
  for (unsigned i = 0; i < Pool::capacity(); ++i) {
    const inst::VoiceState st = pool_.meta(static_cast<int>(i)).state;
    if (st == inst::VoiceState::Held) ++c.held;
    else if (st == inst::VoiceState::Released) ++c.released;
    else if (st == inst::VoiceState::Killed) ++c.killed;
  }
  return c;
}

void SamplerInstrument::setVoiceCap(unsigned cap) {
  pool_.setCap(cap);
}

void SamplerInstrument::setSampleRate(double sr) {
  // buffers keep their own rate (BufferSource repitches by bufferRate / contextRate, as an AudioBuffer of another
  // rate does in Chromium); only the tone corner depends on the context rate (Nyquist bypass at tone 1)
  sr_ = sr;
  toneLp_.frequency().setValue(toneHz());
  toneLpPlaced_.frequency().setValue(toneHz());
  toneLpFar_.frequency().setValue(toneHz());
  // 2.10: and the velocity's corner of a note that is held through the change
  pool_.forEach([&](int, Voice &v) {
    if (!v.useLp) return;
    const wa::BiquadCoeffs c = wa::biquadCoeffs(wa::BiquadType::Lowpass, v.lpHz, butter2Q(), 0, sr);
    for (wa::Biquad &f : v.lp) f.set(c);
  });
}

// ---- voice life (instruments.js BasicVoice; BasicAllocator = inst::VoicePool, StealPolicy::AnyReleased) ------------

void SamplerInstrument::stopVoice(int slot, double t) {
  // BasicVoice._stop: only ever earlier; source.stop(max(t, startedAt))
  Voice &v = pool_.voice(slot);
  if (!(t < v.stopAt)) return;
  v.stopAt = t;
  v.src.stop(std::max(t, pool_.meta(slot).startedAt));
}

double SamplerInstrument::fadeLevel(const Voice &v, double t) {
  if (!(v.fadeLen > 0)) return 1;
  const double x = (std::min(t, v.fadeStop) - v.fadeFrom) / v.fadeLen;
  return x <= 0 ? 0 : x >= 1 ? 1 : js::sin(x * (js::kPi / 2));
}

void SamplerInstrument::applyFadeIn(Voice &v, float *g, bool &constant, std::size_t n) const {
  const double t0 = static_cast<double>(frame0_) / sr_;
  if (t0 >= v.fadeStop) {  // stopped: the level it had reached, under the release
    const float k = static_cast<float>(fadeLevel(v, t0));
    for (std::size_t i = 0; i < (constant ? 1 : n); ++i) g[i] *= k;
    return;
  }
  const double step = (js::kPi / 2) / (v.fadeLen * sr_);
  double a = (t0 - v.fadeFrom) / v.fadeLen * (js::kPi / 2);
  if (a >= js::kPi / 2) {  // done
    v.fadeLen = 0;
    return;
  }
  if (constant) std::fill(g + 1, g + n, g[0]);
  constant = false;
  // sin(a + i step) by rotation, exact again at every quantum
  double s = js::sin(a), c = js::cos(a);
  const double sd = js::sin(step), cd = js::cos(step);
  const double left = (v.fadeStop - t0) * sr_;  // frames until the fade stops
  const std::size_t stop = left < static_cast<double>(n) ? static_cast<std::size_t>(std::ceil(left)) : n;
  for (std::size_t i = 0; i < stop; ++i) {
    g[i] *= static_cast<float>(a <= 0 ? 0 : a >= js::kPi / 2 ? 1 : s);
    const double s1 = s * cd + c * sd;
    c = c * cd - s * sd;
    s = s1;
    a += step;
  }
  if (stop < n) {
    const float k = static_cast<float>(fadeLevel(v, v.fadeStop));
    for (std::size_t i = stop; i < n; ++i) g[i] *= k;
  }
}

void SamplerInstrument::releaseAt(int slot, double t) {
  if (pool_.meta(slot).state != inst::VoiceState::Held) return;
  pool_.markReleased(slot, t);
  Voice &v = pool_.voice(slot);
  if (v.ignoreRelease) return;  // undamped strings ring to the buffer end
  if (setup_.alive.fall > 0) keyUp(slot, t);  // ALIVE (D99)
  // contract 2.3: slots.<i>.release is read AT RELEASE (audio.js _release sets voice.releaseOverride just before
  // noteOff), so a change while the note is held applies to it; a retiring unit keeps the value it last got
  if (relOverride_ > 0) v.releaseOverride = relOverride_;
  const double r = ringTime(v.releaseOverride > 0 ? v.releaseOverride : v.release);  // ALIVE (D99): the pedal half way
  v.fadeStop = std::min(v.fadeStop, t);
  prepParams(v);
  wa::rampTo(v.env.gain(), 0, t, wa::releaseTau(r));
  stopVoice(slot, wa::stopAfterRelease(t, r));
}

void SamplerInstrument::fadeOut(int slot, double t, double fadeSec) {
  if (pool_.meta(slot).state == inst::VoiceState::Free) return;
  const double f = std::max(0.003, fadeSec);
  Voice &v = pool_.voice(slot);
  v.fadeStop = std::min(v.fadeStop, t);
  prepParams(v);
  wa::rampTo(v.env.gain(), 0, t, wa::releaseTau(f));  // setTarget: starts from the real current value
  pool_.markKilled(slot, t);                          // releasedAt = min(releasedAt, t) unless killed already
  stopVoice(slot, wa::stopAfterRelease(t, f));
}

// ---- ALIVE (D99) ---------------------------------------------------------------------------------------------------

double SamplerInstrument::levelAt(double v) const {
  const auto &c = setup_.curve;
  if (c.size() < 2) return c.empty() ? 0 : c[0].second;
  std::size_t i = 1;
  while (i + 1 < c.size() && v > c[i].first) ++i;
  const double dv = c[i].first - c[i - 1].first;
  // past the last middle the line goes on, so the hardest and the softest strike are still their own
  return c[i - 1].second + (dv > 0 ? (v - c[i - 1].first) / dv * (c[i].second - c[i - 1].second) : 0);
}

/** A repeated note's recording: one of the few nearest to its velocity (its layer, the layers of the same velocities, which
 *  are other takes of it (LOOPS, D104), and then the layers beside it if they are close), but never the one the same key had last. `first` for a key's first strike. By the seed. */
const SamplerZones::Layer *SamplerInstrument::pickTake(const SamplerZones::Layer *first, double v, int n,
                                                       const SamplerZones::Sample *&s) {
  struct Take {
    const SamplerZones::Layer *layer = nullptr;
    const SamplerZones::Sample *sample = nullptr;
  } take[samples::kTakesMax];
  unsigned have = 0;
  const auto add = [&](const SamplerZones::Layer *l, const SamplerZones::Sample *x) {
    if (x && x->buf) take[have++] = {l, x};
  };
  add(first, s);
  const SamplerZones::Layer *below = nullptr, *above = nullptr;  // the layers are in order
  for (const auto &l : zones_->layers) {
    if (l.release || &l == first) continue;
    if (l.lo < first->lo) below = &l;
    else if (!above && !(l.lo == first->lo && l.hi == first->hi)) above = &l;
  }
  const bool up = v > (first->lo + first->hi) / 2.0;
  const unsigned want = static_cast<unsigned>(std::clamp(setup_.alive.takes, 1, samples::kTakesMax));
  const int key = s->midi;
  const auto take1 = [&](const SamplerZones::Layer &l) {
    if (have >= want) return;
    for (const auto &x : l.samples)
      if (x.midi == key) return add(&l, &x);  // the same key only: the one next door has another tone
  };
  for (const auto &l : zones_->layers)
    if (&l != first && !l.release && l.lo == first->lo && l.hi == first->hi) take1(l);
  for (const SamplerZones::Layer *l : {up ? above : below, up ? below : above})
    // a layer too far off in loudness is another tone, not another take of this one
    if (l && std::abs(l->level - first->level) <= kTakeReach) take1(*l);
  const SampleBuffer *const last = lastTake_[n];
  const std::uint32_t strike = strikes_[n]++;
  unsigned pick = 0;
  if (last && have > 1) {
    unsigned other[samples::kTakesMax], k = 0;
    for (unsigned i = 0; i < have; ++i)
      if (take[i].sample->buf != last) other[k++] = i;
    std::uint32_t h = setup_.seed * 2654435761u ^ (static_cast<std::uint32_t>(n) << 16) ^ strike * 0x9E3779B1u;
    h = (h ^ (h >> 15)) * 0x85EBCA6Bu;
    h ^= h >> 13;
    if (k) pick = other[h % k];
  }
  if (!have) return first;
  lastTake_[n] = take[pick].sample->buf;
  s = take[pick].sample;
  return take[pick].layer;
}

namespace {
// Where a damper starts to touch and where it is down (CC64 / 127), and how long a string rings while it only just touches
constexpr double kPedalTouch = 28 / 127.0, kPedalClear = 64 / 127.0, kPedalRing = 14;
}  // namespace

/** Seconds to -60 dB with the pedal where it is: the string's own release, longer the farther the damper is off it. */
double SamplerInstrument::ringTime(double release) const {
  if (!setup_.alive.pedal || pedal_ <= kPedalTouch || release >= kPedalRing) return release;
  const double x = std::min(1.0, (pedal_ - kPedalTouch) / (kPedalClear - kPedalTouch));
  return release * js::pow(kPedalRing / release, x);
}

void SamplerInstrument::pedalAt(double depth, std::int64_t frame) {
  const double was = pedal_;
  pedal_ = std::isfinite(depth) ? clampD(depth, 0, 1) : 0;
  const double t = timeOf(frame);
  if (setup_.alive.pedal && was != pedal_) rering(t);
}

/** The notes let go that still ring, at the pedal's new place: caught, or damped after all. */
void SamplerInstrument::rering(double t) {
  pool_.forEach([&](int i, Voice &v) {
    if (pool_.meta(i).state != inst::VoiceState::Released || v.ignoreRelease || v.src.ended()) return;
    const double r = ringTime(v.releaseOverride > 0 ? v.releaseOverride : v.release);
    prepParams(v);
    wa::rampTo(v.env.gain(), 0, t, wa::releaseTau(r));
    v.stopAt = wa::stopAfterRelease(t, r);  // later than before when the pedal caught it
    v.src.stop(std::max(v.stopAt, pool_.meta(i).startedAt));
  });
}

void SamplerInstrument::keyUp(int slot, double t) {
  const auto &m = pool_.meta(slot);
  if (m.tagged || m.spot >= 0 || !zones_ || pedal_ > kPedalTouch) return;  // a damper that is off makes no sound
  const SamplerZones::Layer *L = nullptr;
  for (const auto &l : zones_->layers)
    if (l.release) L = &l;
  if (!L) return;
  const SamplerZones::Sample *s = nullptr;
  for (const auto &x : L->samples)
    if (!s || std::abs(x.midi - m.note) < std::abs(s->midi - m.note)) s = &x;
  // no damper there (the keys above the last one that has a sound), or all of them busy: nothing
  if (!s || !s->buf || m.note > s->midi + 3) return;
  KeyUp *k = nullptr;
  for (KeyUp &x : keyUps_)
    if (!x.on) {
      k = &x;
      break;
    }
  if (!k) return;
  const double held = std::max(0.0, t - m.startedAt);
  const double g = L->level + L->gain + 0.5 * pool_.voice(slot).strike - std::min(24.0, setup_.alive.fall * held);
  k->src = wa::BufferSource(s->buf);
  k->src.playbackRate().setValue(js::pow(2, (m.note - s->midi) / 12.0));
  k->src.start(t);
  k->gain = static_cast<float>(js::pow(10, g / 20)) * m.gain;
  k->step = 0;
  k->on = true;
  ++keyUpsOn_;
}

unsigned SamplerInstrument::keyUps() const { return keyUpsOn_; }

void SamplerInstrument::renderKeyUps(std::int64_t frame0, std::size_t n, float *const *mix) {
  alignas(16) float buf[2][kQ];
  float *bp[2] = {buf[0], buf[1]};
  for (KeyUp &k : keyUps_) {
    if (!k.on) continue;
    k.src.process(frame0, sr_, bp, n);
    const unsigned right = k.src.channels() > 1 ? 1 : 0;
    float g = k.gain;
    for (std::size_t i = 0; i < n; ++i) {
      mix[0][i] += buf[0][i] * g;
      mix[1][i] += buf[right][i] * g;
      g = std::max(0.0f, g + k.step);
    }
    k.gain = g;
    if (k.src.ended() || (k.step < 0 && g <= 0)) {
      k.on = false;
      --keyUpsOn_;
    }
  }
}

// ---- Instrument ---------------------------------------------------------------------------------------------------

void SamplerInstrument::nextNoteFade(double seconds, bool carry) {
  nextFade_ = std::isfinite(seconds) ? clampD(seconds, 0, kNoteFadeMax) : 0;
  nextCarry_ = carry;
}

void SamplerInstrument::noteOn(int note, int vel, float velGain, std::int64_t frame) {
  const double fadeIn = nextFade_;  // ATTACK (D72): this note's alone, also when it makes no voice
  const bool carry = nextCarry_;
  nextFade_ = 0;
  nextCarry_ = false;
  if (!zones_ || zones_->layers.empty()) return;
  const double t = timeOf(frame);
  const int n = std::clamp(note, 0, 127);
  if (setup_.lastNote) setup_.lastNote->store(n, std::memory_order_relaxed);
  // the Model hands the touch-curved velocity as float; a plain vel/127 (the linear curve) is recovered in double
  // so the gain matches the JS bit for bit
  const double lin = std::clamp(vel, 0, 127) / 127.0;
  double v01 = static_cast<float>(lin) == velGain ? lin : static_cast<double>(velGain);
  v01 = std::isfinite(v01) ? clampD(v01, 0, 1) : 0.8;
  // layerFor(round(v01 · 127)): the layer containing it, else the nearest (ties: the lower layer)
  const double v127 = js::round(v01 * 127);
  const SamplerZones::Layer *L = nullptr;
  double bd = kInf;
  for (const auto &layer : zones_->layers) {
    if (layer.release) continue;  // ALIVE (D99)
    const double d = v127 < layer.lo ? layer.lo - v127 : v127 > layer.hi ? v127 - layer.hi : 0;
    if (d < bd) {
      bd = d;
      L = &layer;
    }
  }
  if (!L || L->samples.empty()) return;
  // nearest sampled note (tie: the lower sample, i.e. repitch up)
  const SamplerZones::Sample *s = nullptr;
  for (const auto &x : L->samples)
    if (!s || std::abs(x.midi - n) < std::abs(s->midi - n)) s = &x;
  if (setup_.alive.takes > 1) L = pickTake(L, v01 * 127, n, s);  // ALIVE (D99): not the recording it had last
  if (!s->buf) return;
  if (setup_.played) setup_.played->add(n, static_cast<int>(v127));

  pool_.makeRoom(t, [&](int victim) { fadeOut(victim, t, kStealFade); });
  // every slot busy (spare slots full of fading voices): the oldest fading one is cut (it is within 20 ms of
  // silence); its VoiceEnded is not raised (no RenderContext here), the Model's retire poll sees the count drop
  const int slot = pool_.emplace(n, t, s->buf);
  if (slot < 0) return;
  Voice &v = pool_.voice(slot);
  v.stopAt = kInf;
  v.fadeStop = kInf;
  if (fadeIn > 0) {
    // a mono line goes on from the level it had: only its first note swells in
    const double from = carry && cutAt_ == t ? cutLevel_ : 0;
    if (from < 1) {
      v.fadeLen = fadeIn;
      v.fadeFrom = t - (from > 0 ? std::asin(from) / (js::kPi / 2) * fadeIn : 0);
    }
  }
  v.releaseOverride = 0;  // BasicVoice: unset until the release reads slots.<i>.release
  lastId_ = pool_.idOf(slot);
  lastBuf_ = s->buf;
  v.src.playbackRate().setValue(js::pow(2, (n - s->midi) / 12.0));
  v.src.detune().setValue(bend_ * 100);
  double gDb;
  if (!setup_.curve.empty()) {  // ALIVE (D99): the layers' own levels, joined; the dynamic range setting widens them
    v.strike = static_cast<float>(levelAt(v01 * 127));
    gDb = v.strike - L->level + L->gain + velocityDb(v01, 10, dynRange_) - velocityDb(v01, 10, 1);
    v.useLp = false;
  } else if (setup_.multiLayer) {
    gDb = velocityDb(v01, 10, dynRange_);  // layers carry the dynamics: only a −10 dB span
    v.useLp = false;
  } else {
    gDb = velocityDb(v01, 24, dynRange_);  // single layer: −24 dB span + LPF 2 k → 12 k with velocity
    v.useLp = true;
    v.lpHz = 2000 * js::pow(6, v01);
    const wa::BiquadCoeffs c = wa::biquadCoeffs(wa::BiquadType::Lowpass, v.lpHz, butter2Q(), 0, sr_);
    v.lp[0].set(c);
    v.lp[1].set(c);
  }
  prepParams(v);
  wa::setNow(v.env.gain(), js::pow(10, gDb / 20), t);  // the 2 ms fade-in is baked into the buffer
  v.release = clampD(release_, 0.005, 5) * 6.9;      // params.release is τ; BasicVoice wants time to −60 dB
  v.ignoreRelease = setup_.undampedFrom >= 0 && n >= setup_.undampedFrom;
  if (s->loopTo > s->loopFrom) v.src.setLoop(true, s->loopFrom, s->loopTo);  // LOOPS (D104)
  v.src.start(t);
}

void SamplerInstrument::noteOff(int note, std::int64_t frame, bool forced) {
  (void)forced;  // the pedal lives in the Model: every note-off that reaches the sampler releases
  const double t = timeOf(frame);
  pool_.forEach([&](int i, Voice &) {
    if (pool_.meta(i).state == inst::VoiceState::Held && pool_.meta(i).note == note) releaseAt(i, t);
  });
}

void SamplerInstrument::allNotesOff(std::int64_t frame) {
  const double t = timeOf(frame);
  pool_.forEach([&](int i, Voice &) { fadeOut(i, t, kAllOffFade); });
  for (KeyUp &k : keyUps_)  // ALIVE (D99)
    if (k.on && k.step == 0) k.step = -k.gain / static_cast<float>(kAllOffFade * sr_);
}

void SamplerInstrument::kill() {
  pool_.destroyAll();
  for (KeyUp &k : keyUps_) k.on = false;  // ALIVE (D99)
  keyUpsOn_ = 0;
}

void SamplerInstrument::releaseVoice(VoiceId id, std::int64_t frame, double fadeSec) {
  const double t = timeOf(frame);
  const int slot = pool_.slotOf(id);
  if (slot >= 0) fadeOut(slot, t, fadeSec);
}

void SamplerInstrument::fadeNote(int note, std::int64_t frame, double seconds) {  // INTERFACE-CHANGE(T14) O-W3-1
  const double t = timeOf(frame);
  pool_.fadeNote(note, t, [&](int s) {
    cutAt_ = t;  // ATTACK (D72)
    cutLevel_ = fadeLevel(pool_.voice(s), t);
    fadeOut(s, t, seconds);
  });
}

void SamplerInstrument::refadeNote(int note, std::int64_t frame, std::int64_t killedFrame, double seconds) {
  const int s = pool_.killedSince(note, timeOf(killedFrame));  // INTERFACE-CHANGE(RESTRIKE)
  if (s >= 0) fadeOut(s, timeOf(frame), seconds);
}

bool SamplerInstrument::oldestVoice(bool released, std::int64_t frame, double &at, VoiceId &id) {
  const double t = timeOf(frame);  // the time noteOn's own makeRoom would use
  const int s = released ? pool_.oldestReleased(t) : pool_.oldestPlaying();
  if (s < 0) return false;
  at = released ? pool_.meta(s).releasedAt : pool_.meta(s).startedAt;
  id = pool_.idOf(s);
  return true;
}

void SamplerInstrument::setBend(double semis, std::int64_t frame) {
  bend_ = std::isfinite(semis) ? semis : 0;
  const double t = timeOf(frame);
  pool_.forEach([&](int, Voice &v) {
    prepParams(v);
    wa::rampTo(v.src.detune(), bend_ * 100, t, 0.008);
  });
}

void SamplerInstrument::setParam(std::uint32_t index, double value, double time, double glide) {
  (void)glide;  // sampler.js setParam has no glide: tone is a 15 ms rampTo, release is read at the next note
  if (!std::isfinite(value)) return;
  const double t = std::isfinite(time) && time > nowSec() ? time : nowSec();
  if (index == kSamplerRelease) {
    release_ = clampD(value, kReleaseMin, kReleaseMax);
  } else if (index == kSamplerTone) {
    tone_ = clampD(value, 0, 1);
    rampTone(t, 0.015);
  }
}

void SamplerInstrument::applyModule(const Command &c) {
  switch (static_cast<SamplerOp>(static_cast<std::uint16_t>(c.op))) {
    case SamplerOp::Zones: {
      auto *z = static_cast<SamplerZones *>(static_cast<Owned *>(c.p.ptr));
      if (!z) return;
      if (z->instSeq != setup_.instSeq || c.aux != setup_.instSeq) {
        deferGarbage(z);
        return;
      }
      deferGarbage(zones_);  // its buffers are all in the new table too (sampler_service.cpp): voices keep playing
      zones_ = z;
      return;
    }
    case SamplerOp::ReleaseOverride:
      relOverride_ = std::isfinite(c.f.a) && c.f.a > 0 ? c.f.a : 0;
      return;
    case SamplerOp::Morph: {
      morph_ = std::isfinite(c.f.a) ? clampD(c.f.a, 0, 1) : 0;
      const double t = c.f.b > nowSec() ? c.f.b : nowSec();
      rampTone(t, 0.03);
      return;
    }
    case SamplerOp::DynamicRange:
      dynRange_ = std::isfinite(c.f.a) ? clampD(c.f.a, 1, kDynRangeMax) : 1;  // TOUCH (D43): was 3
      return;
    default:
      if (c.sub == kSubOwnedPayload) deferGarbage(static_cast<Owned *>(c.p.ptr));
      return;
  }
}

// ---- render -------------------------------------------------------------------------------------------------------

void SamplerInstrument::process(const RenderContext &ctx, UnitIO &io) {
  const std::size_t n = kQ;
  frame0_ = ctx.frame0;
  sr_ = ctx.sampleRate;
  rendered_ = true;
  for (unsigned i = 0; i < garbageN_; ++i) giveBack(ctx, garbage_[i]);
  garbageN_ = 0;

  Bus &out = *io.out;
  out.channels = 2;
  float *mix[2] = {out.ch[0], out.ch[1]};
  std::memset(out.ch, 0, sizeof out.ch);

  alignas(16) float buf[2][kQ];
  alignas(16) float g[kQ];
  float *bp[2] = {buf[0], buf[1]};
  beginLevel(ctx);  // ATTACK (D73)
  const float cross = static_cast<float>(static_cast<double>(n) / (inst::SourceLevel::kCross * sr_));
  surround::Field *const field = io.placed ? ctx.field : nullptr;  // SURROUND (D75)
  pool_.forEach([&](int slot, Voice &v) {
    v.src.process(ctx.frame0, sr_, bp, n);
    const unsigned nch = v.src.channels();
    if (v.useLp) {
      wa::Biquad *const lp[1] = {v.lp};
      wa::Biquad::chain(lp, 1, bp, nch, n);
    }
    bool constant = true;
    v.env.values(g, &constant, n, ctx.frame0, sr_);
    if (v.fadeLen > 0) applyFadeIn(v, g, constant, n);  // ATTACK (D72)
    // env GainNode, channelCount 2 explicit ('speakers'): a mono source is up-mixed to both channels first
    float m1 = 0;
    const float m0 = pool_.share(slot, cross, m1);
    const auto draw = [&](float *l, float *r, float *) {
      float *const to[2] = {l, r};
      if (constant) {
        const float k = g[0];
        if (k != 0.0f)
          for (unsigned c = 0; c < 2; ++c) {
            const float *x = buf[nch == 1 ? 0 : c];
            for (std::size_t i = 0; i < n; ++i) to[c][i] += x[i] * k;
          }
      } else {
        for (unsigned c = 0; c < 2; ++c) {
          const float *x = buf[nch == 1 ? 0 : c];
          for (std::size_t i = 0; i < n; ++i) to[c][i] += x[i] * g[i];
        }
      }
    };
    std::int8_t &pair = pool_.pairOf(slot);
    if (!field || (m0 == 0 && m1 == 0)) pair = -1;
    else if (pair < 0) pair = static_cast<std::int8_t>(field->join(this, pool_.meta(slot).spot));
    if (pair >= 0) {
      const surround::Mix &x = field->mix();
      level_.voicePlaced(m0, m1, x.plain0(), x.plain1(), n, mix[0], mix[1], field->bus(pair), draw);
    } else {
      level_.voice(m0, m1, n, mix[0], mix[1], nullptr, pool_.meta(slot).gain, draw);
    }
    if (v.src.ended()) {  // BasicVoice: the source's onended tears the voice down
      AudioEvent e{};
      e.frame = ctx.frame0;
      e.kind = EventKind::VoiceEnded;
      e.f.a = static_cast<double>(static_cast<std::uint16_t>(ctx.self));
      e.f.b = static_cast<double>(pool_.idOf(slot));
      if (ctx.events) ctx.events->push(e);
      pool_.destroy(slot);
    }
  });
  level_.end(n, mix[0], mix[1], nullptr);
  if (keyUpsOn_) renderKeyUps(ctx.frame0, n, mix);  // ALIVE (D99)
  if (io.far && level_.far(n, io.far->ch[0], io.far->ch[1])) {  // AFTERGLOW (D97)
    io.far->channels = 2;
    float *const f[2] = {io.far->ch[0], io.far->ch[1]};
    toneLpFar_.process(f, 2, n, ctx.frame0, sr_);
    if (trim_ != 1.0f)
      for (unsigned c = 0; c < 2; ++c)
        for (std::size_t i = 0; i < n; ++i) f[c][i] *= trim_;
  }
  toneLp_.process(mix, 2, n, ctx.frame0, sr_);
  if (trim_ != 1.0f)
    for (unsigned c = 0; c < 2; ++c)
      for (std::size_t i = 0; i < n; ++i) mix[c][i] *= trim_;
  if (field && field->render(this, io.placedWidth, *io.placed)) {  // SURROUND (D75): the placed ones, the same way
    float *const p[2] = {io.placed->ch[0], io.placed->ch[1]};
    level_.endPlaced(n, p[0], p[1]);
    toneLpPlaced_.process(p, 2, n, ctx.frame0, sr_);
    if (trim_ != 1.0f)
      for (unsigned c = 0; c < 2; ++c)
        for (std::size_t i = 0; i < n; ++i) p[c][i] *= trim_;
  }
  frame0_ = ctx.frame0 + static_cast<std::int64_t>(n);  // "now" for the commands of the next quantum
}

}  // namespace rig
