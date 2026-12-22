// AUHOST (D90): rig_ext.h's functions and the hub. See ext_source.h.
#include "inst/ext_source.h"

#include <algorithm>
#include <cstring>

namespace rig::ext {

bool Hub::install(const rig_ext_host *h) {
  std::lock_guard<std::recursive_mutex> lk(mu_);
  if (gone_) return false;
  host_ = rig_ext_host{};
  installed_ = h && h->open && h->close;
  if (installed_) std::memcpy(&host_, h, std::min<std::size_t>(h->struct_size, sizeof host_));
  if (installed_ && tempo_ > 0 && host_.tempo) host_.tempo(host_.user, tempo_);
  return installed_ || !h;
}

bool Hub::installed() const {
  std::lock_guard<std::recursive_mutex> lk(mu_);
  return installed_ && !gone_;
}

bool Hub::attached() const {
  std::lock_guard<std::recursive_mutex> lk(mu_);
  return !gone_;
}

rig_ext_source *Hub::open(const std::string &type, const std::string &id, const std::string &state, double sampleRate) {
  std::lock_guard<std::recursive_mutex> lk(mu_);
  if (!installed_ || gone_) return nullptr;
  auto *s = new rig_ext_source();
  s->id = ++nextId_;
  rig_ext_open_info info{};
  info.struct_size = sizeof info;
  info.id = s->id;
  info.type = type.c_str();
  info.instrument = id.c_str();
  info.state = state.c_str();
  info.sample_rate = sampleRate;
  s->hub = shared_from_this();
  host_.open(host_.user, s, &info);
  return s;
}

void Hub::close(std::uint32_t id) {
  std::lock_guard<std::recursive_mutex> lk(mu_);
  if (installed_ && host_.close) host_.close(host_.user, id);
}

void Hub::rate(std::uint32_t id, double sampleRate) {
  std::lock_guard<std::recursive_mutex> lk(mu_);
  if (installed_ && !gone_ && host_.rate) host_.rate(host_.user, id, sampleRate);
}

void Hub::tempo(double bpm) {
  std::lock_guard<std::recursive_mutex> lk(mu_);
  if (bpm == tempo_) return;
  tempo_ = bpm;
  if (installed_ && !gone_ && host_.tempo) host_.tempo(host_.user, bpm);
}

void Hub::changed(std::uint32_t id, std::string state, bool hasState) {
  std::lock_guard<std::recursive_mutex> lk(mu_);
  if (gone_ || !post_) return;
  post_([this, id, text = std::move(state), hasState] {
    if (onChange_) onChange_(id, hasState ? &text : nullptr);
  });
}

void Hub::detach() {
  std::lock_guard<std::recursive_mutex> lk(mu_);
  gone_ = true;
  post_ = nullptr;
}

}  // namespace rig::ext

using rig::ext::Event;
using rig::ext::State;

namespace {
/** The reason as one of the strings the page knows (static storage: the audio side never sees the caller's). */
const char *known(const char *reason) {
  for (const char *k : {"missing", "failed", "crashed", "hung", "off"})
    if (reason && std::strcmp(reason, k) == 0) return k;
  return "failed";
}
/** Behind by more than this, the render thread skips ahead: an instrument that hung must not play it all back. */
constexpr std::int64_t kMaxLag = 8192;
}  // namespace

extern "C" {

uint32_t rig_ext_ready(rig_ext_source *s, void (*wake)(void *), void *arg, uint32_t ownLatency) {
  if (!s || !wake || !s->hub->attached()) return 0;
  std::uint32_t epoch = 0;
  {
    std::lock_guard<std::mutex> lk(s->readyMu);
    s->now(&epoch);
    epoch = ((epoch + 1) & 0x3fffffffu) ? epoch + 1 : 1;
    if (!s->wake) {
      s->wakeArg = arg;
      s->wake = wake;
    }
    s->ownLatency.store(ownLatency, std::memory_order_relaxed);
    s->reason.store("", std::memory_order_relaxed);
    s->state.store(rig_ext_source::pack(State::Ready, epoch), std::memory_order_release);
  }
  s->hub->changed(s->id, {}, false);
  return epoch;
}

void rig_ext_failed(rig_ext_source *s, const char *reason) {
  if (!s) return;
  {
    std::lock_guard<std::mutex> lk(s->readyMu);
    std::uint32_t epoch = 0;
    s->now(&epoch);
    s->reason.store(known(reason), std::memory_order_relaxed);
    s->state.store(rig_ext_source::pack(State::Failed, epoch), std::memory_order_release);
  }
  s->hub->changed(s->id, {}, false);
}

void rig_ext_state(rig_ext_source *s, const char *state) {
  if (s) s->hub->changed(s->id, state ? state : "", true);
}

int rig_ext_next(rig_ext_source *s, uint32_t epoch, rig_ext_block *b) {
  std::uint32_t cur = 0;
  if (s->now(&cur) != State::Ready || cur != epoch) return -1;
  if (s->workerEpoch != epoch) {
    s->workerEpoch = epoch;
    s->started = false;
  }
  b->frames = b->event_count = 0;
  const std::int64_t want = s->want.load(std::memory_order_acquire);
  auto more = [&] { return s->hasPeek || (s->hasPeek = s->events.pop(s->peek)); };
  while (!s->started && more()) {  // events of an epoch that is over are dropped here
    if (s->peek.kind == Event::Start && s->peek.epoch == epoch) break;
    s->hasPeek = false;
  }
  while (more() && s->peek.kind == Event::Start) {  // begin, or go on after a rest: from here
    if (s->peek.epoch == epoch) {
      s->pos = s->peek.frame;
      s->started = true;
    }
    s->hasPeek = false;
  }
  if (!s->started) return 0;
  if (want - s->pos > kMaxLag) s->pos = want - RIG_EXT_MAX_FRAMES;
  std::int64_t end = std::min<std::int64_t>(want, s->pos + RIG_EXT_MAX_FRAMES);
  if (end <= s->pos) return 0;
  while (b->event_count < RIG_EXT_MAX_EVENTS && more()) {
    if (s->peek.kind == Event::Start || s->peek.frame >= end) break;
    rig_ext_event &e = b->events[b->event_count++];
    e.offset = static_cast<std::uint32_t>(std::max<std::int64_t>(0, s->peek.frame - s->pos));
    e.reset = s->peek.kind == Event::Reset;
    std::memcpy(e.bytes, s->peek.bytes, sizeof e.bytes);
    s->hasPeek = false;
  }
  s->blockAt = s->pos;
  b->frames = s->blockFrames = static_cast<std::uint32_t>(end - s->pos);
  s->pos = end;
  return 1;
}

void rig_ext_push(rig_ext_source *s, uint32_t epoch, const float *left, const float *right) {
  std::uint32_t cur = 0;
  if (s->now(&cur) != State::Ready || cur != epoch || !left || !right) return;
  constexpr std::size_t kMask = rig_ext_source::kRing - 1;
  for (std::uint32_t i = 0; i < s->blockFrames; ++i) {
    const std::size_t k = static_cast<std::size_t>(s->blockAt + i) & kMask;
    s->ring[0][k] = left[i];
    s->ring[1][k] = right[i];
  }
  s->done.store(s->blockAt + s->blockFrames, std::memory_order_release);
  s->rendered.fetch_add(s->blockFrames, std::memory_order_relaxed);
}

void rig_ext_get_stats(const rig_ext_source *s, rig_ext_stats *out) {
  if (!s || !out) return;
  rig_ext_stats st{};
  st.struct_size = static_cast<uint32_t>(std::min<std::size_t>(out->struct_size, sizeof st));
  st.latency = s->latency.load(std::memory_order_relaxed);
  st.late = s->late.load(std::memory_order_relaxed);
  st.rendered = s->rendered.load(std::memory_order_relaxed);
  const std::int64_t have = std::max(s->done.load(std::memory_order_acquire), s->from.load(std::memory_order_relaxed));
  const std::int64_t behind = s->want.load(std::memory_order_relaxed) - have;
  st.behind = static_cast<uint32_t>(std::clamp<std::int64_t>(behind, 0, UINT32_MAX));
  std::memcpy(out, &st, st.struct_size);
}

void rig_ext_release(rig_ext_source *s) {
  if (s && s->refs.fetch_sub(1, std::memory_order_acq_rel) == 1) delete s;
}

}  // extern "C"
