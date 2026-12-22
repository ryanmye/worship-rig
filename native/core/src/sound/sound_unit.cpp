// SOUNDS (2.3): the audio thread's half of the bed player (sound_voice.h).
#include <algorithm>
#include <cmath>
#include <cstring>

#include "sound/sound_voice.h"

namespace rig::sound {
namespace {
constexpr std::uint32_t kStarveFrames = 256;  // a ring running dry fades out over its last frames
constexpr std::uint32_t kResumeFrames = 512;
constexpr std::uint64_t kPrimeFrames = 2048;      // heard once this much is decoded
constexpr std::uint64_t kRefillFrames = 1u << 14;  // after running dry: once this much is there again
}  // namespace

void SoundUnit::Ramp::to(float t, std::uint32_t frames) {
  target = t;
  left = frames;
  if (!frames) value = t;
  else step = (t - value) / static_cast<float>(frames);
}

SoundUnit::SoundUnit(double sr) : sr_(sr) {
  std::fill(std::begin(need_), std::end(need_), 1.0f);
  std::fill(std::begin(env_), std::end(env_), 1.0f);
  release_ = static_cast<float>(1.0 - std::exp(-1.0 / (0.2 * sr_)));
}

SoundUnit::~SoundUnit() {
  for (Slot &s : slots_) delete s.ref;
  for (VoiceRef *r : refused_) delete r;
}

std::uint32_t SoundUnit::frames(double sec) const {
  const double s = std::isfinite(sec) ? std::min(60.0, std::max(sec, kMinRampSec)) : kMinRampSec;
  return static_cast<std::uint32_t>(s * sr_);
}

std::uint32_t SoundUnit::liveVoices() const {
  std::uint32_t n = 0;
  for (const Slot &s : slots_) n += s.ref ? 1 : 0;
  return n;
}

void SoundUnit::setSampleRate(double sr) {
  sr_ = sr;
  release_ = static_cast<float>(1.0 - std::exp(-1.0 / (0.2 * sr_)));
  // the rings hold the old rate: let them go; the service starts each again at the new rate (onRateChanged)
  for (Slot &s : slots_)
    if (s.ref) {
      s.stopping = true;
      s.gain.to(0, frames(kMinRampSec));
    }
}

void SoundUnit::start(const Command &c) {
  auto *ref = static_cast<VoiceRef *>(static_cast<Owned *>(c.p.ptr));
  for (Slot &s : slots_) {
    if (s.ref) continue;
    s = Slot{};
    s.ref = ref;
    s.id = c.aux;
    s.starve.value = s.starve.target = 1;
    return;
  }
  ref->v->done.store(true, std::memory_order_release);
  for (VoiceRef *&r : refused_)
    if (!r) {
      r = ref;
      return;
    }
  // more than 8 in one quantum with every slot taken: the service's own cap makes this unreachable; leak, never free
}

void SoundUnit::apply(const Command &c) {
  switch (static_cast<SoundOp>(c.op)) {
    case SoundOp::Start:
      return start(c);
    case SoundOp::Set:
      for (Slot &s : slots_) {
        if (!s.ref || s.id != c.aux || s.stopping) continue;
        const std::uint32_t n = frames(c.f.c);
        if (!s.started) s.fade = c.f.c;
        if (std::isfinite(c.f.a)) s.gain.to(static_cast<float>(c.f.a), n);
        if (std::isfinite(c.f.b)) {
          if (s.started) s.room.to(static_cast<float>(c.f.b), n);
          else s.room.to(static_cast<float>(c.f.b), 0);
        }
      }
      return;
    case SoundOp::Stop:
      for (Slot &s : slots_) {
        if (!s.ref || (c.aux && s.id != c.aux)) continue;
        const std::uint32_t n = frames(c.f.c);
        if (s.stopping && s.gain.left <= n) continue;  // already going at least as fast (PANIC still cuts a long fade)
        s.stopping = true;
        s.gain.to(0, n);
      }
      return;
  }
}

void SoundUnit::finish(const RenderContext &ctx, Slot &s, bool natural) {
  VoiceRef *ref = s.ref;
  s.ref = nullptr;
  ref->v->natural.store(natural, std::memory_order_relaxed);
  ref->v->done.store(true, std::memory_order_release);
  giveBack(ctx, ref);
}

bool SoundUnit::play(const RenderContext &ctx, Slot &s) {
  Voice &v = *s.ref->v;
  const std::uint64_t end = v.end.load(std::memory_order_acquire);  // before `head`: an end seen means all is written
  const std::uint64_t head = v.head.load(std::memory_order_acquire);
  std::uint64_t tail = v.tail.load(std::memory_order_relaxed);
  const std::uint64_t avail = head - tail;
  const bool ended = end != kNoEnd;
  if (!s.started) {
    if (s.stopping) {
      finish(ctx, s, false);  // never heard
      return false;
    }
    if (avail < kPrimeFrames && !ended) return false;
    s.started = true;
    const float g = s.gain.target;
    s.gain.value = 0;
    s.gain.to(g, frames(s.fade));
  }
  if (!ended) {
    if (s.starve.target > 0 && avail < kQ + kStarveFrames) {
      s.starve.to(0, static_cast<std::uint32_t>(std::min<std::uint64_t>(kStarveFrames, avail)));
      v.underruns.fetch_add(1, std::memory_order_relaxed);
    } else if (s.starve.target == 0 && avail >= kRefillFrames) {
      s.starve.to(1, kResumeFrames);
    }
  } else if (s.starve.target == 0) {
    s.starve.to(1, kResumeFrames);
  }
  if (s.starve.target == 0 && !s.starve.left) {  // dry: keep the place in the file, let the ramps run
    for (std::size_t i = 0; i < kQ; ++i) {
      s.gain.next();
      s.room.next();
    }
    if (s.stopping && !s.gain.left) finish(ctx, s, false);
    return false;
  }
  const std::size_t n = static_cast<std::size_t>(std::min<std::uint64_t>(kQ, avail));
  const float *ring = v.ring.get();
  for (std::size_t i = 0; i < n; ++i) {
    const std::size_t k = static_cast<std::size_t>((tail + i) & (kRingFrames - 1)) * 2;
    const float g = s.gain.next() * s.starve.next(), r = s.room.next();
    const float l = ring[k] * g, rr = ring[k + 1] * g;
    mix_[0][i] += l;
    mix_[1][i] += rr;
    mix_[2][i] += l * r;
    mix_[3][i] += rr * r;
  }
  tail += n;
  v.tail.store(tail, std::memory_order_release);
  if (ended && tail >= end) finish(ctx, s, true);
  else if (s.stopping && !s.gain.left) finish(ctx, s, false);
  return true;
}

void SoundUnit::limit(float *const *x) {
  for (std::size_t i = 0; i < kQ; ++i) {
    const float pk = std::max(std::fabs(x[0][i]), std::fabs(x[1][i]));
    need_[pos_] = pk > kCeiling ? kCeiling / pk : 1.0f;
    float m = envNow_ + (1.0f - envNow_) * release_;
    if (m > 0.99999f) m = 1.0f;
    for (float g : need_) m = std::min(m, g);
    envNow_ = m;
    envSum_ += static_cast<double>(m) - static_cast<double>(env_[pos_]);
    env_[pos_] = m;
    const unsigned out = (pos_ + 1) % kLook;  // the oldest frame, kLook - 1 behind
    const float g = std::min(1.0f, static_cast<float>(envSum_ / kLook));
    for (unsigned b = 0; b < kBuses; ++b) {
      delay_[b][pos_] = x[b][i];
      x[b][i] = delay_[b][out] * g;
    }
    pos_ = out;
  }
}

void SoundUnit::process(const RenderContext &ctx, UnitIO &io) {
  io.out->clear(2);
  for (VoiceRef *&r : refused_)
    if (r) {
      giveBack(ctx, r);
      r = nullptr;
    }
  bool any = false;
  std::memset(mix_, 0, sizeof mix_);
  for (Slot &s : slots_)
    if (s.ref) any = play(ctx, s) || any;
  if (any) quiet_ = 0;
  else if (quiet_ >= kLook) return;  // nothing plays and the delay line is empty
  else quiet_ += kQ;
  float *x[kBuses] = {mix_[0], mix_[1], mix_[2], mix_[3]};
  limit(x);
  std::memcpy(io.out->ch[0], mix_[0], sizeof mix_[0]);
  std::memcpy(io.out->ch[1], mix_[1], sizeof mix_[1]);
  if (Bus *send = io.sends[kSendReverb]) {
    Bus b;
    b.channels = 2;
    std::memcpy(b.ch[0], mix_[2], sizeof mix_[2]);
    std::memcpy(b.ch[1], mix_[3], sizeof mix_[3]);
    send->add(b);
  }
}

}  // namespace rig::sound
