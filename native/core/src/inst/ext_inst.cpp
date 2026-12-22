#include "inst/ext_inst.h"

#include <algorithm>
#include <cmath>
#include <cstring>

namespace rig::ext {
namespace {
constexpr std::int64_t Q = RIG_QUANTUM_FRAMES;
constexpr std::size_t kMask = rig_ext_source::kRing - 1;
}  // namespace

ExtInstrument::~ExtInstrument() {  // control thread
  if (!s_) return;
  s_->hub->close(s_->id);
  rig_ext_release(s_);
}

/** A command's frame on the source's clock: never before what was sent already (the ring is in order). */
std::int64_t ExtInstrument::localOf(std::int64_t frame) const {
  const std::int64_t at = frame == kFrameNow || engineNext_ == kFrameNow ? local_ : local_ + (frame - engineNext_);
  return std::clamp(at, std::max(local_, lastAt_), std::max(local_ + Q - 1, lastAt_));
}

void ExtInstrument::push(Event::Kind kind, std::int64_t at, std::uint8_t a, std::uint8_t b, std::uint8_t c) {
  if (!s_->events.push(Event{at, epoch_, kind, {a, b, c}})) {
    if (kind == Event::Start) startOwed_ = true;
    else offOwed_ = true;  // it hangs: when it is back, everything off (a lost note-off must not stick)
    return;
  }
  lastAt_ = at;
}

bool ExtInstrument::ready() {
  std::uint32_t epoch = 0;
  if (!s_ || s_->now(&epoch) != State::Ready || epoch == over_) {
    if (epoch_) {
      std::memset(held_, 0, sizeof held_);
      heldCount_ = 0;
      epoch_ = 0;
    }
    return false;
  }
  if (epoch_ == epoch) return true;
  epoch_ = epoch;
  resting_ = startOwed_ = offOwed_ = resetOwed_ = shut_ = gap_ = false;
  gate_ = 1;
  start_ = lastAt_ = local_;
  s_->from.store(local_, std::memory_order_relaxed);
  push(Event::Start, local_);
  controllers(local_);
  return true;
}

/** The first event after a rest: rendering goes on from this quantum. */
void ExtInstrument::rouse() {
  quiet_ = 0;
  if (!resting_) return;
  resting_ = false;
  start_ = local_;
  s_->from.store(local_, std::memory_order_relaxed);
  push(Event::Start, local_);
}

void ExtInstrument::midi(std::int64_t frame, std::uint8_t a, std::uint8_t b, std::uint8_t c) {
  if (!ready()) return;
  rouse();
  push(Event::Midi, localOf(frame), a, b, c);
}

void ExtInstrument::noteOn(int note, int vel, float velGain, std::int64_t frame) {
  const float gain = noteGain_;
  noteGain_ = 1;
  if (!ready() || note < 0 || note > 127) return;
  (void)vel;  // the touch curve is in velGain
  rouse();
  const std::int64_t at = localOf(frame);
  if (shut_ && openAt_ == INT64_MAX) {  // PANIC cut the plugin off: its rest is dropped, and this note is heard from here
    if (resetOwed_) cutOff(at);
    openAt_ = at;
  }
  const int v = std::clamp(static_cast<int>(std::lround(velGain * gain * 127.0f)), 1, 127);
  const auto n = static_cast<std::uint8_t>(note);
  if (held_[n]) push(Event::Midi, at, 0x80, n, 64);
  else ++heldCount_;
  if (held_[n] < 255) ++held_[n];
  push(Event::Midi, at, 0x90, n, static_cast<std::uint8_t>(v));
}

void ExtInstrument::noteOff(int note, std::int64_t frame, bool) {
  if (note < 0 || note > 127 || !held_[note]) return;
  if (--held_[note]) return;  // struck again meanwhile: the newer note goes on
  --heldCount_;
  midi(frame, 0x80, static_cast<std::uint8_t>(note), 64);
}

void ExtInstrument::fadeNote(int note, std::int64_t frame, double) {
  noteOff(note, frame, true);  // a plugin's note ends its own way
}

void ExtInstrument::sustain(bool down, std::int64_t frame) {
  if (down == pedal_) return;
  pedal_ = down;
  midi(frame, 0xb0, 64, down ? 127 : 0);
}

void ExtInstrument::setBendRange(double semis, double range, std::int64_t frame) {
  bend_ = semis;
  if (range > 0) range_ = range;
  if (!ready()) return;
  rouse();
  bendOut(localOf(frame));
}

void ExtInstrument::bendOut(std::int64_t at) {
  if (range_ > 0 && range_ != rangeSent_) {  // RPN 0: the song's range, for a plugin that takes it
    rangeSent_ = range_;
    const auto semis = static_cast<std::uint8_t>(std::clamp(range_, 0.0, 24.0));
    const auto cents = static_cast<std::uint8_t>(std::clamp((range_ - semis) * 100.0, 0.0, 99.0));
    const std::uint8_t rpn[6][2] = {{101, 0}, {100, 0}, {6, semis}, {38, cents}, {101, 127}, {100, 127}};
    for (const auto &m : rpn) push(Event::Midi, at, 0xb0, m[0], m[1]);
  }
  const double x = range_ > 0 ? std::clamp(bend_ / range_, -1.0, 1.0) : 0.0;
  const int v = std::clamp(static_cast<int>(std::lround(8192 + x * (x < 0 ? 8192 : 8191))), 0, 16383);
  push(Event::Midi, at, 0xe0, static_cast<std::uint8_t>(v & 0x7f), static_cast<std::uint8_t>(v >> 7));
}

void ExtInstrument::setParam(std::uint32_t index, double value, double, double) {
  if (index > kExtExpression) return;
  const int v = std::clamp(static_cast<int>(std::lround(value * 127)), 0, 127);
  if (cc_[index] == v) return;
  cc_[index] = v;
  midi(kFrameNow, 0xb0, index == kExtMod ? 1 : 11, static_cast<std::uint8_t>(v));
}

/** Bend, wheels and the pedal as they are, for a plugin that starts afresh. */
void ExtInstrument::controllers(std::int64_t at) {
  rangeSent_ = -1;
  if (range_ > 0) bendOut(at);
  if (cc_[0] >= 0) push(Event::Midi, at, 0xb0, 1, static_cast<std::uint8_t>(cc_[0]));
  if (cc_[1] >= 0) push(Event::Midi, at, 0xb0, 11, static_cast<std::uint8_t>(cc_[1]));
  if (pedal_) push(Event::Midi, at, 0xb0, 64, 127);
}

/** Everything off in the plugin, its echoes too, then the controllers as they are. */
void ExtInstrument::cutOff(std::int64_t at) {
  resetOwed_ = false;
  push(Event::Midi, at, 0xb0, 64, 0);
  push(Event::Midi, at, 0xb0, 123, 0);
  push(Event::Midi, at, 0xb0, 120, 0);
  push(Event::Reset, at);
  controllers(at);
}

void ExtInstrument::quieten(double seconds) {
  std::memset(held_, 0, sizeof held_);
  heldCount_ = 0;
  pedal_ = false;
  if (!ready()) return;
  // the plugin hears of it once the fade is over (process), or before the next note: it may cut its sound at once,
  // which would click inside the fade
  resetOwed_ = !resting_;
  shut_ = true;
  openAt_ = INT64_MAX;
  gateStep_ = 1.0 / std::max(1.0, seconds * sr_);
}

void ExtInstrument::allNotesOff(std::int64_t) {
  quieten(0.03);
}

void ExtInstrument::kill() {
  quieten(0.003);  // "hard stop", short enough to be one and long enough not to click
}

void ExtInstrument::setSampleRate(double sr) {
  if (sr == sr_) return;  // told at every attach
  sr_ = sr;
  if (s_) s_->now(&over_);  // the shell sets the plugin up again (ExtService::onRateChanged); silent until then
  engineNext_ = kFrameNow;
}

void ExtInstrument::process(const RenderContext &ctx, UnitIO &io) {
  Bus &out = *io.out;
  out.channels = 2;
  const std::int64_t q = local_;
  bool have = false;

  if (ready() && !resting_) {
    if (startOwed_ && s_->events.size() < 512) {
      startOwed_ = false;
      push(Event::Start, std::max(q, lastAt_));
    }
    if (offOwed_ && s_->events.size() < 512) {
      offOwed_ = false;
      cutOff(std::max(q, lastAt_));
    }
    if (resetOwed_ && gate_ <= 0) cutOff(std::max(q, lastAt_));
    s_->want.store(q + Q, std::memory_order_release);
    if (s_->wake) s_->wake(s_->wakeArg);

    // the device's buffer, in whole quanta (one more when it isn't a multiple of 128), and what late blocks added
    const unsigned host = std::max(1u, ctx.hostFrames);
    const auto base = static_cast<unsigned>((host + Q - 1) / Q * Q + (host % Q ? Q : 0));
    const unsigned want = std::min<unsigned>(base + extra_, 4096);
    const std::int64_t done = s_->done.load(std::memory_order_acquire);
    auto copy = [&](std::int64_t from, float *l, float *r) {
      for (std::int64_t i = 0; i < Q; ++i) {
        l[i] = s_->ring[0][static_cast<std::size_t>(from + i) & kMask];
        r[i] = s_->ring[1][static_cast<std::size_t>(from + i) & kMask];
      }
    };
    std::int64_t rd = q - want;
    if (rd >= start_) {
      if (done >= rd + Q) {
        have = true;
        copy(rd, out.ch[0], out.ch[1]);
        if (sounding_ && latency_ && latency_ != want && q - latency_ >= start_ && done >= q - latency_ + Q) {
          float l[Q], r[Q];  // the latency moved: from where it read before to where it reads now, over one quantum
          copy(q - latency_, l, r);
          for (int i = 0; i < Q; ++i) {
            const float x = static_cast<float>(i + 1) / Q;
            out.ch[0][i] = l[i] + (out.ch[0][i] - l[i]) * x;
            out.ch[1][i] = r[i] + (out.ch[1][i] - r[i]) * x;
          }
        }
      } else {
        if (!gap_) {  // one gap counts once
          s_->late.fetch_add(1, std::memory_order_relaxed);
          if (lateAt_ != INT64_MIN && q - lateAt_ < static_cast<std::int64_t>(30 * sr_) && extra_ < kMaxExtra) extra_ += Q;
        }
        lateAt_ = q;
      }
      gap_ = !have;
    }
    latency_ = want;
    s_->latency.store(want, std::memory_order_relaxed);

    if (!have && shut_) gate_ = 0;
    if (have && shut_) {  // PANIC: fade, then shut until the next note's own sound arrives
      for (std::int64_t i = 0; i < Q; ++i) {
        if (rd + i >= openAt_) {
          shut_ = false;
          gate_ = 1;
          break;
        }
        gate_ = std::max(0.0, gate_ - gateStep_);
        out.ch[0][i] *= static_cast<float>(gate_);
        out.ch[1][i] *= static_cast<float>(gate_);
      }
    }
  }

  // edges: a gap begins from the last value and ends from silence
  if (have) {
    if (!sounding_)
      for (int i = 0; i < kDeclick; ++i) {
        const float x = static_cast<float>(i) / kDeclick;
        if (gate_ >= 1) out.ch[0][i] *= x, out.ch[1][i] *= x;
      }
    last_[0] = out.ch[0][Q - 1];
    last_[1] = out.ch[1][Q - 1];
  } else {
    out.clear(2);
    if (sounding_)
      for (int c = 0; c < 2; ++c)
        for (int i = 0; i < kDeclick; ++i) out.ch[c][i] = last_[c] * (1.0f - static_cast<float>(i + 1) / kDeclick);
    last_[0] = last_[1] = 0;
  }
  sounding_ = have;

  float peak = 0;
  bool bad = false;
  for (int c = 0; c < 2; ++c)
    for (std::int64_t i = 0; i < Q; ++i) {
      const float a = std::fabs(out.ch[c][i]);
      bad |= !(a < 1e3f);
      peak = std::max(peak, a);
    }
  if (bad) {  // a plugin gone wrong (NaN, infinite, +60 dB): never into the mix
    out.clear(2);
    peak = 0;
    last_[0] = last_[1] = 0;
  }
  quiet_ = peak > kSilence || heldCount_ || pedal_ ? 0 : std::min(quiet_ + 1, 1u << 30);
  const double perSec = sr_ / static_cast<double>(Q);
  const bool retired = isRetireInstSlot(ctx.self) && !heldCount_;
  alone_ = retired ? alone_ + 1 : 0;
  if (alone_ > kRetiredTail * perSec && !shut_ && epoch_) quieten(1.0);
  if (epoch_ && !resting_ && quiet_ > kRestAfter * perSec && !resetOwed_ && !offOwed_ && !startOwed_) resting_ = true;
  // the Graph asks before it renders and leaves a silent instrument out: one that may sound by itself at any moment (a
  // sequencer in the plugin) counts until it rests. A retired one goes as soon as it is quiet
  const bool quiet = isRetireInstSlot(ctx.self) ? quiet_ > 0.25 * perSec : resting_;
  live_ = heldCount_ ? heldCount_ : epoch_ && !quiet ? 1 : 0;

  local_ += Q;
  engineNext_ = ctx.frame0 + Q;
}

}  // namespace rig::ext
