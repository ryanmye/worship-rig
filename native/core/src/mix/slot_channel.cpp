// SlotChannel (kind "strip"): fx.js Channel (fx.js:1992-2090) on the audio thread. fader -> wheel -> width (M/S) ->
// SlotEq (SlotEqChains) -> StereoPanner -> out (before the fader: the sound's own effects, when it has any); post-pan sends += out * send gain. Every stage evaluates its params
// once per quantum the way its Web Audio node does, also while the input is silent (Chromium keeps a silent node's
// params running), and the filters keep ringing for 6 s after the last input, then only the params advance.
#include <algorithm>
#include <cmath>
#include <cstring>
#include <memory>
#include <utility>

#include "api/registry.h"
#include "dsp/gain.h"
#include "dsp/panner.h"
#include "mix/slot_channel.h"
#include "mix/slot_channel_api.h"
#include "mix/slot_eq.h"
#include "mix/width.h"
#include "model/patch.h"
#include "surround/fir.h"
#include "time/automation.h"

namespace rig {
namespace {

constexpr double kTailSeconds = 6.0;
// SetEq payloads between two quanta (one per stored EQ row write + the coalesced flush; 43 EQ rows per slot). A
// payload past this bound is leaked (never freed on the audio thread).
constexpr int kPending = 128;

void addToSend(Bus *b, const float (&s)[2][kQ]) {
  if (!b) return;
  if (b->channels == 1) {  // a mixing bus takes the max channel count (Bus::add)
    std::memcpy(b->ch[1], b->ch[0], sizeof b->ch[0]);
    b->channels = 2;
  }
  for (unsigned c = 0; c < 2; ++c)
    for (std::size_t i = 0; i < kQ; ++i) b->ch[c][i] += s[c][i];
}

class SlotChannel final : public Unit {
 public:
  SlotChannel(const SlotPatch &sp, double bpm, double sr)
      : sr_(sr),
        fader_(0.0),
        wheel_(1.0),
        eq_(sp.spec.eq),
        stored_(sp.spec.eq),
        pan_(sp.present ? sp.pan : 0.0),
        slotWidth_(sp.present ? sp.width : 1.0) {
    for (unsigned k = 0; k < kSendBuses; ++k) send_[k].gain() = wa::Param(sp.present ? sp.sends[k] : 0.0);
    double n, w;
    Width::gainsFor(slotWidth_ * widthDefault_, n, w);
    width_.narrow() = wa::Param(n);
    width_.wide() = wa::Param(w);
    if (sp.present && sp.soundFx.any()) fx_ = std::make_unique<fx::SoundFx>(sp.soundFx, bpm, sr);
  }

  // Units are deleted on the control thread (GarbageKind::Unit / graph teardown): payloads not handed back yet go here.
  ~SlotChannel() override {
    for (int i = 0; i < npending_; ++i) delete pending_[i];
    delete placed_;
  }

  void process(const RenderContext &ctx, UnitIO &io) override;
  void apply(const Command &c) override;
  wa::Param *param(std::uint32_t index) override;
  void setSampleRate(double sr) override {
    sr_ = sr;
    if (fx_) fx_->setSampleRate(sr);
  }
  std::uint32_t liveVoices() const override { return tail_ > 0 || (placed_ && placed_->tail > 0) ? 1u : 0u; }
  bool takesPlaced(float &width) const override {
    width = std::clamp(1.0f + static_cast<float>(narrow_), 0.0f, 1.0f);
    return placed_ != nullptr && !(fx_ && fx_->on());  // SOUNDFX (D105): a plugin's voices go through the sound's effects
  }

 private:
  std::int64_t nowFrame(const Command &c) const { return next_ >= 0 ? next_ : c.frame; }
  void setEq(const SlotEqSpec &spec, double when, bool step, std::int64_t now) {
    eq_.set(audition_ ? defaultSlotEqSpec() : spec, when, step, now, sr_);
    if (placed_) placed_->eq.set(audition_ ? defaultSlotEqSpec() : spec, when, step, now, sr_);
  }
  struct Gains {  // this quantum's fader, wheel and sends, for the placed half
    float g[2 + kSendBuses][kQ];
    bool constant[2 + kSendBuses];
  };
  void processPlaced(const Gains &g, const RenderContext &ctx, UnitIO &io);

  double sr_;
  wa::Gain fader_, wheel_;
  Width width_;
  SlotEqChains eq_;
  SlotEqSpec stored_;  // the song's EQ (kept while auditioned flat)
  bool audition_ = false;
  wa::StereoPanner pan_;
  wa::Gain send_[kSendBuses];
  double slotWidth_, widthDefault_ = 1.0;
  unsigned channels_ = 1;
  int tail_ = 0;
  std::int64_t next_ = -1;  // first frame of the next quantum (the context time commands are applied at)
  PlacedStrip *placed_ = nullptr;  // SURROUND (D75)
  std::unique_ptr<fx::SoundFx> fx_;  // SOUNDFX (D105): null = the strip as it always was
  double narrow_ = 0;              // the width's narrowing as last rendered (-1..0)
  Owned *pending_[kPending] = {};
  int npending_ = 0;
};

wa::Param *SlotChannel::param(std::uint32_t index) {
  switch (index) {
    case kStripFader:
      return &fader_.gain();
    case kStripPan:
      return &pan_.pan();
    case kStripWheel:
      return &wheel_.gain();
    case kStripWidthNarrow:
      return &width_.narrow();
    case kStripWidthWide:
      return &width_.wide();
    case kStripSendReverb:
    case kStripSendDelay:
    case kStripSendChorus:
      return &send_[index - kStripSendReverb].gain();
    default:
      return nullptr;
  }
}

void SlotChannel::apply(const Command &c) {
  const std::int64_t now = nowFrame(c);
  if (c.op == opOf(StripOp::SetEq)) {
    Owned *o = c.sub == kSubOwnedPayload ? static_cast<Owned *>(c.p.ptr) : nullptr;
    if ((c.aux == kEqChangeSet || c.aux == kEqChangeStore) && o) {
      const auto *p = static_cast<const SlotEqChange *>(o);
      stored_ = p->spec;
      if (c.aux == kEqChangeSet) setEq(stored_, p->when, p->step, now);
    }
    if (o) {
      if (npending_ < kPending) pending_[npending_++] = o;  // handed back in process() (it has the event sink)
    }
  } else if (c.op == opOf(StripOp::Placed)) {  // SURROUND (D75)
    Owned *o = c.sub == kSubOwnedPayload ? static_cast<Owned *>(c.p.ptr) : nullptr;
    if (!o) return;
    if (placed_ && npending_ < kPending) pending_[npending_++] = placed_;
    placed_ = static_cast<PlacedStrip *>(o);
    if (audition_) placed_->eq.set(defaultSlotEqSpec(), static_cast<double>(now) / sr_, true, now, sr_);
  } else if (c.op == opOf(StripOp::SoundFx)) {  // SOUNDFX (D105)
    Owned *o = c.sub == kSubOwnedPayload ? static_cast<Owned *>(c.p.ptr) : nullptr;
    if (!o) return;
    auto *p = static_cast<SoundFxChange *>(o);
    if (!fx_ && p->made) {
      fx_ = std::move(p->made);  // the empty one goes back with the payload
      fx_->setSampleRate(sr_);
    }
    if (fx_) fx_->set(p->spec);
    if (npending_ < kPending) pending_[npending_++] = o;
  } else if (c.op == opOf(StripOp::FxTempo)) {
    if (fx_) fx_->setTempo(c.f.a);
  } else if (c.op == opOf(StripOp::EqAudition)) {  // contract 1.3 eqAudition (audio.js:1272)
    const bool bypass = c.aux == 1;
    if (bypass == audition_) return;
    audition_ = bypass;
    setEq(stored_, c.f.b >= 0.0 ? c.f.b : static_cast<double>(now) / sr_, false, now);
  } else if (c.op == opOf(StripOp::SetWidthDefault)) {
    widthDefault_ = c.f.a;
    width_.setWidth(slotWidth_ * widthDefault_, static_cast<double>(c.frame) / sr_, true, now, sr_);
  } else if (c.op == opOf(StripOp::SetSlotWidth)) {
    slotWidth_ = c.f.a;
    width_.setWidth(slotWidth_ * widthDefault_, c.f.b, false, now, sr_);
  }
}

void SlotChannel::process(const RenderContext &ctx, UnitIO &io) {
  for (int i = 0; i < npending_; ++i) giveBack(ctx, pending_[i]);
  npending_ = 0;
  next_ = ctx.frame0 + static_cast<std::int64_t>(kQ);
  const std::int64_t f0 = ctx.frame0;
  const double sr = ctx.sampleRate;
  Bus &out = *io.out;
  out.channels = 2;
  float x[2][kQ];
  if (io.in) {
    channels_ = io.in->channels >= 2 ? 2u : 1u;
    for (unsigned c = 0; c < channels_; ++c) std::memcpy(x[c], io.in->ch[c], sizeof x[c]);
    tail_ = static_cast<int>(kTailSeconds * sr / static_cast<double>(kQ));
  } else {
    // No live source (no voice, injection over): in Web Audio the strip input then has no active connection and
    // reads as MONO silence; a stereo chain re-initialises its biquads (BiquadFilterHandler, zero state), a mono
    // one rings out (eq-notch-b, eq-lowcut-c: the stereo impulse response stops when the stimulus ends).
    std::memset(x, 0, sizeof x);
    channels_ = 1;
    if (tail_ > 0) --tail_;
  }
  float *ch[2] = {x[0], x[1]};
  if (fx_) {  // SOUNDFX (D105)
    if (io.in || tail_ > 0) {
      // the strip has two sides from now on (the filters after it would start over at a change); a mono sound comes in at
      // the level the panner gives it in the middle
      if (channels_ == 1)
        for (std::size_t i = 0; i < kQ; ++i) x[1][i] = x[0][i] *= 0.70710678f;
      channels_ = 2;
      fx_->process(x[0], x[1]);
    } else {
      fx_->idle();
    }
  }
  Gains gains;
  const auto values = [&](std::size_t k, wa::Gain &g) { g.values(gains.g[k], &gains.constant[k], kQ, f0, sr); };
  if (!io.in && tail_ <= 0) {  // silent and rung out: params only (Chromium ProcessOnlyAudioParams), timers run
    values(0, fader_);
    values(1, wheel_);
    width_.advance(kQ, f0, sr);
    eq_.advance(kQ, f0, sr);
    pan_.advance(kQ, f0, sr);
    for (std::size_t k = 0; k < kSendBuses; ++k) values(2 + k, send_[k]);
    narrow_ = width_.narrow().intrinsic();
    out.clear(2);
    if (placed_) processPlaced(gains, ctx, io);
    return;
  }
  values(0, fader_);
  wa::Gain::apply(gains.g[0], gains.constant[0], ch, ch, channels_, kQ);
  values(1, wheel_);
  wa::Gain::apply(gains.g[1], gains.constant[1], ch, ch, channels_, kQ);
  width_.process(ch, channels_, kQ, f0, sr);
  eq_.process(ch, channels_, kQ, f0, sr);
  pan_.process(ch, channels_, out.ch[0], out.ch[1], kQ, f0, sr);
  narrow_ = width_.narrow().intrinsic();
  float *o2[2] = {out.ch[0], out.ch[1]};
  for (unsigned k = 0; k < kSendBuses; ++k) {
    float s[2][kQ];
    float *sp[2] = {s[0], s[1]};
    values(2 + k, send_[k]);
    wa::Gain::apply(gains.g[2 + k], gains.constant[2 + k], o2, sp, 2, kQ);
    addToSend(io.sends[k], s);
  }
  if (io.far) {  // AFTERGLOW (D97): the fader and the wheel hold for it too
    float *f[2] = {io.far->ch[0], io.far->ch[1]};
    for (std::size_t k = 0; k < 2; ++k) wa::Gain::apply(gains.g[k], gains.constant[k], f, f, 2, kQ);
    addToSend(io.sends[kSendReverb], io.far->ch);
  }
  if (placed_) processPlaced(gains, ctx, io);
}

/** SURROUND (D75): the placed voices: fader -> wheel -> EQ -> out and sends, added to what the strip made. */
void SlotChannel::processPlaced(const Gains &g, const RenderContext &ctx, UnitIO &io) {
  PlacedStrip &p = *placed_;
  if (io.placed) {
    p.tail = static_cast<int>(kTailSeconds * ctx.sampleRate / static_cast<double>(kQ));
  } else if (p.tail <= 0 || --p.tail <= 0) {
    p.eq.advance(kQ, ctx.frame0, ctx.sampleRate);
    return;
  }
  float x[2][kQ];
  if (io.placed) std::memcpy(x, io.placed->ch, sizeof x);
  else std::memset(x, 0, sizeof x);
  float *ch[2] = {x[0], x[1]};
  for (int k = 0; k < 2; ++k) wa::Gain::apply(g.g[k], g.constant[k], ch, ch, 2, kQ);
  p.eq.process(ch, 2, kQ, ctx.frame0, ctx.sampleRate);
  for (unsigned c = 0; c < 2; ++c)
    for (std::size_t i = 0; i < kQ; ++i) io.out->ch[c][i] += x[c][i];
  for (unsigned k = 0; k < kSendBuses; ++k) {
    float s[2][kQ];
    float *sp[2] = {s[0], s[1]};
    wa::Gain::apply(g.g[2 + k], g.constant[2 + k], ch, sp, 2, kQ);
    if (io.placedSends[k] && ctx.field) {  // in headphones the Room and Echo of what is placed come from all around
      const float a = ctx.field->aroundSends(false), b = ctx.field->aroundSends(true);
      Bus &to = *io.placedSends[k];
      for (unsigned c = 0; c < 2; ++c) {
        surround::addRamp(s[c], a, b, to.ch[c]);
        const float st = (b - a) / static_cast<float>(kQ);
        for (std::size_t i = 0; i < kQ; ++i) s[c][i] *= 1 - a - st * static_cast<float>(i + 1);
      }
    }
    addToSend(io.sends[k], s);
  }
  if (ctx.field) {
    const float *const ear[2] = {ch[0], ch[1]};
    ctx.field->feed(ear, p.room, io.placed ? ctx.field->toRoom() : p.room);
  }
}

}  // namespace

Unit *makeSlotChannel(const UnitEnv &env, const UnitSpec &spec) {
  if (!spec.patch || spec.channel < 0 || spec.channel >= static_cast<int>(kChannels)) return nullptr;  // T00c D3
  (void)defaultSlotEqSpec();  // its function-local static is built here, never first on the audio thread (audition)
  return new SlotChannel(spec.patch->slots[spec.channel], spec.song ? spec.song->tempo : 0, env.sampleRate);
}

}  // namespace rig
