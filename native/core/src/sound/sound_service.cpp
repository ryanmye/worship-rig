#include "sound/sound_service.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <limits>

#include "bridge/json_out.h"
#include "model/model.h"
#include "model/perform.h"
#include "yyjson.h"

namespace rig::sound {
namespace {

constexpr std::size_t kFilesMax = 4096;
constexpr double kNan = std::numeric_limits<double>::quiet_NaN();

std::string errorJson(const char *code, const std::string &msg) {
  JsonOut j;
  j.begin().key("error").begin().kv("code", code).kv("message", "sound: " + msg).end().end();
  return j.take();
}
const char *str(const yyjson_val *m, const char *k) {
  yyjson_val *v = yyjson_obj_get(const_cast<yyjson_val *>(m), k);
  return v && yyjson_is_str(v) ? yyjson_get_str(v) : "";
}
double num(const yyjson_val *m, const char *k, double dflt, double lo, double hi) {
  yyjson_val *v = yyjson_obj_get(const_cast<yyjson_val *>(m), k);
  return v && yyjson_is_num(v) && std::isfinite(yyjson_get_num(v)) ? std::clamp(yyjson_get_num(v), lo, hi) : dflt;
}

}  // namespace

SoundServiceImpl::~SoundServiceImpl() {
  {
    std::lock_guard<std::mutex> lk(mu_);
    quit_ = true;
  }
  cv_.notify_all();
  if (worker_.joinable()) worker_.join();
}

const rig_host *SoundServiceImpl::host() const {
  return m_.env().config ? m_.env().config->host : nullptr;
}

// ---- decoding (the worker; offline: pump) ---------------------------------------------------------------------------

bool SoundServiceImpl::decodePass(std::vector<std::shared_ptr<Job>> &jobs, const rig_host *host) {
  bool wrote = false;
  for (auto &j : jobs) {
    Voice &v = *j->voice;
    if (j->over || v.done.load(std::memory_order_acquire)) {
      j->over = true;
      continue;
    }
    auto fail = [&](std::string why) {
      j->error = std::move(why);
      j->failed.store(true, std::memory_order_release);
      j->over = true;
    };
    if (!j->stream) {
      auto s = std::make_unique<SoundStream>();
      std::string err;
      if (!s->open(j->spec, host, &err)) {
        fail(err);
        continue;
      }
      j->period.store(s->periodSec(), std::memory_order_release);
      j->stream = std::move(s);
    }
    const std::uint64_t head = v.head.load(std::memory_order_relaxed);
    const std::uint64_t space = kRingFrames - (head - v.tail.load(std::memory_order_acquire));
    const std::size_t at = static_cast<std::size_t>(head & (kRingFrames - 1));
    // at most a slice each, so one slow file can't let the others run dry
    const std::size_t n = std::min({static_cast<std::size_t>(space), kRingFrames - at, std::size_t{8192}});
    if (n < 1024 && space < 1024) continue;
    const std::size_t got = j->stream->fill(v.ring.get() + at * 2, n);
    v.head.store(head + got, std::memory_order_release);
    wrote = wrote || got > 0;
    if (got == n) continue;
    if (j->stream->failed()) {
      fail("its file can't be read any more");
    } else {
      v.end.store(head + got, std::memory_order_release);
      j->over = true;
    }
  }
  jobs.erase(std::remove_if(jobs.begin(), jobs.end(), [](const auto &j) { return j->over; }), jobs.end());
  return wrote;
}

void SoundServiceImpl::post(std::shared_ptr<Job> job) {
  std::lock_guard<std::mutex> lk(mu_);
  jobs_.push_back(std::move(job));
  if (m_.env().config && m_.env().config->mode == RIG_MODE_OFFLINE) return;  // pump() decodes
  if (!worker_.joinable()) worker_ = std::thread([this] { workerLoop(); });
  cv_.notify_all();
}

void SoundServiceImpl::workerLoop() {
  const rig_host *const h = host();
  std::vector<std::shared_ptr<Job>> mine;
  bool wrote = false;
  for (;;) {
    {
      std::unique_lock<std::mutex> lk(mu_);
      const auto due = [this] { return quit_ || !jobs_.empty(); };
      if (mine.empty()) cv_.wait(lk, due);
      else if (!wrote) cv_.wait_for(lk, std::chrono::milliseconds(50), due);
      if (quit_) return;
      mine.insert(mine.end(), jobs_.begin(), jobs_.end());
      jobs_.clear();
    }
    wrote = decodePass(mine, h);
  }
}

// ---- the op -----------------------------------------------------------------------------------------------------------

std::string SoundServiceImpl::op(const yyjson_val *m) {
  const std::string a = str(m, "action"), ref = str(m, "ref"), owner = str(m, "owner");
  if (a == "file") {
    if (files_.size() >= kFilesMax && !files_.count(ref)) return errorJson("busy", "too many files");
    files_[ref] = File{owner, str(m, "path"), static_cast<std::uint64_t>(num(m, "frames", 0, 0, 1e12))};
    return "{}";
  }
  if (a == "play") return play(m);
  if (a == "set") return set(m);
  const double fade = num(m, "fade", 2, 0, 30);
  if (a == "forget") {  // the owner's run is over
    for (Playing &p : playing_)
      if (p.owner == owner) sendStop(p, std::min(fade, kPanicSec));
    for (auto it = files_.begin(); it != files_.end();) it = it->second.owner == owner ? files_.erase(it) : std::next(it);
    return "{}";
  }
  for (Playing &p : playing_)  // stop: one ref, one owner's, or (neither) all
    if ((ref.empty() || p.ref == ref) && (owner.empty() || p.owner == owner)) sendStop(p, fade);
  return "{}";
}

std::string SoundServiceImpl::play(const yyjson_val *m) {
  const std::string ref = str(m, "ref");
  const auto f = files_.find(ref);
  if (f == files_.end()) return errorJson("bad-request", "no such file");
  if (m_.attachedKind(UnitSlot::MasterChain).empty()) return errorJson("not-started", "audio is not started");
  if (m_.perform().fading()) return errorJson("busy", "a Fade out is running");
  Playing p;
  p.ref = ref;
  p.owner = f->second.owner;
  p.loop = yyjson_is_true(yyjson_obj_get(const_cast<yyjson_val *>(m), "loop"));
  p.gain = num(m, "gain", 1, 0, 1);
  p.room = num(m, "room", 0, 0, 1);
  p.offset = num(m, "offset", 0, 0, kMaxSec);
  const double fade = num(m, "fade", 0, 0, 30);
  readPos(m, p);
  unsigned all = 0, mine = 0;
  for (Playing &o : playing_) {
    if (o.stopping) continue;
    if (o.ref == ref) {
      if (o.loop && p.loop) {
        o.gain = p.gain;
        o.room = p.room;
        sendSet(o.id, o.gain, o.room, fade);
        if (p.placed || p.around) {
          if (p.around && !o.around && aroundFull(nullptr)) return errorJson("busy", "too many sounds from all around");
          const Playing was = o;
          readPos(m, o);
          sendPlace(o, was, num(m, "secs", 0, 0, 120));
        }
        return "{}";
      }
      sendStop(o, 0.3);  // struck again: the last one goes as this one starts
      continue;
    }
    ++all;
    mine += o.owner == p.owner ? 1 : 0;
  }
  if (mine >= kPerOwner || all >= kPlayingMax || playing_.size() >= kVoicesMax)
    return errorJson("busy", "too many sounds at once");
  if (p.around && aroundFull(nullptr)) return errorJson("busy", "too many sounds from all around");
  if (!begin(std::move(p), f->second, fade)) return errorJson("busy", "the audio queue is full");
  m_.wake(kNan);           // as the click: a no-op when awake
  m_.perform().endFade();  // after a Fade out: as the next note
  return "{}";
}

bool SoundServiceImpl::begin(Playing p, const File &f, double fade) {
  if (m_.attachedKind(UnitSlot::Bed).empty() && !m_.attachUnit(UnitSlot::Bed, kKindSound, -1.0)) return false;
  if (!++nextId_) ++nextId_;  // 0 = every voice (SoundOp::Stop)
  p.id = nextId_;
  p.rate = m_.sink().timeBase().sampleRate;
  p.job = std::make_shared<Job>();
  p.job->voice = std::make_shared<Voice>();
  p.job->spec = SoundSpec{f.path, p.loop, p.offset, f.frames, p.rate};
  auto *ref = new VoiceRef();
  ref->v = p.job->voice;
  if (!m_.sendOwned(UnitSlot::Bed, opOf(SoundOp::Start), ref, -1.0, p.id)) return false;
  if (p.placed || p.around) sendPlace(p, Playing{}, 0);
  sendSet(p.id, p.gain, p.room, fade);
  post(p.job);
  playing_.push_back(std::move(p));
  return true;
}

std::string SoundServiceImpl::set(const yyjson_val *m) {
  const std::string ref = str(m, "ref");
  const double fade = num(m, "fade", 0.2, 0, 30);
  bool any = false;
  for (Playing &p : playing_) {
    if (p.stopping || p.ref != ref) continue;
    p.gain = num(m, "gain", p.gain, 0, 1);
    p.room = num(m, "room", p.room, 0, 1);
    sendSet(p.id, p.gain, p.room, fade);
    const Playing was = p;
    if (readPos(m, p)) {  // SURROUND (D75)
      if (p.around && !was.around && aroundFull(&p)) {
        p = was;
        return errorJson("busy", "too many sounds from all around");
      }
      sendPlace(p, was, num(m, "secs", 0, 0, 120));
    }
    any = true;
  }
  return any ? "{\"playing\":true}" : "{\"playing\":false}";
}

bool SoundServiceImpl::readPos(const yyjson_val *m, Playing &p) {
  yyjson_val *v = yyjson_obj_get(const_cast<yyjson_val *>(m), "pos");
  if (v && yyjson_is_str(v) && std::string_view(yyjson_get_str(v)) == "around") {
    p.around = p.loop;  // for beds: a one-shot has no other places to be read from
    p.placed = false;
    return p.loop;
  }
  if (!v || !yyjson_is_obj(v)) return false;
  p.placed = true;
  p.around = false;
  p.pos = surround::clampPos(surround::Pos{num(v, "az", 0, -360, 360), num(v, "el", kNan, -90, 90),
                                           num(v, "dist", kNan, 0, 1000), num(v, "width", kNan, 0, 360)});
  return true;
}

void SoundServiceImpl::sendPlace(Playing &p, const Playing &was, double secs) {
  if (auto *s = m_.service<SurroundService>()) s->placedSound();
  if (p.around && was.around) return;
  if (p.around || !was.placed) {  // another kind of place than it had: the unit crosses over to it
    for (auto &j : p.more) j->voice->done.store(true, std::memory_order_release);  // these readers are done
    p.more.clear();
    auto *ref = new PlaceRef();
    if (p.around) {
      ref->around = std::make_unique<PlaceRef::Around>();
      for (int k = 0; k < PlaceRef::Around::kMore; ++k) {
        auto j = std::make_shared<Job>();
        j->voice = std::make_shared<Voice>();
        j->spec = p.job->spec;
        j->spec.part = 0.25 * (k + 1) + 0.013 * k;
        ref->around->more[k] = j->voice;
        p.more.push_back(j);
        post(std::move(j));
      }
    } else {
      ref->where.jump(p.pos);
    }
    m_.sendOwned(UnitSlot::Bed, opOf(SoundOp::Place), ref, -1.0, p.id);
    return;
  }
  Command c{};
  c.op = opOf(SoundOp::Move);
  c.aux = p.id;
  c.f.a = p.pos.az;
  c.f.b = p.pos.el;
  c.f.c = p.pos.dist;
  c.f.d = p.pos.width;
  c.f.e = secs;
  m_.sendUnitOp(UnitSlot::Bed, c, -1.0);
}

bool SoundServiceImpl::aroundFull(const Playing *but) const {
  unsigned n = 0;
  for (const Playing &p : playing_) n += p.around && !p.stopping && &p != but ? 1u : 0u;
  return n >= kAroundMax;
}

void SoundServiceImpl::sendSet(std::uint32_t id, double gain, double room, double fade) {
  Command c{};
  c.op = opOf(SoundOp::Set);
  c.aux = id;
  c.f.a = gain * kTrim;
  c.f.b = room;
  c.f.c = fade;
  m_.sendUnitOp(UnitSlot::Bed, c, -1.0);
}

void SoundServiceImpl::sendStop(Playing &p, double fade) {
  p.stopping = true;
  Command c{};
  c.op = opOf(SoundOp::Stop);
  c.aux = p.id;
  c.f.c = fade;
  m_.sendUnitOp(UnitSlot::Bed, c, -1.0);
}

void SoundServiceImpl::stopAll(const char *reason, double fade) {
  bool any = false;
  for (Playing &p : playing_) {
    any = any || !p.stopping;
    sendStop(p, fade);  // one already on a long fade is cut too
  }
  if (!any) return;
  JsonOut j;
  j.begin().kv("v", 1).kv("ev", "sound").kv("state", "stopped").kv("reason", reason).end();
  m_.emit(j.take());
}

void SoundServiceImpl::onRateChanged(double sr) {
  // The unit let every voice go as it took the new rate (their rings hold the old one). Each goes on from its place.
  std::vector<Playing> old;
  old.swap(playing_);
  for (Playing &p : old) {
    const Voice &v = *p.job->voice;
    const double played = static_cast<double>(v.tail.load(std::memory_order_acquire)) / p.rate;
    underruns_ += v.underruns.load(std::memory_order_relaxed);
    if (p.stopping || p.rate == sr || p.job->failed.load(std::memory_order_acquire) ||
        (v.done.load(std::memory_order_acquire) && v.natural.load(std::memory_order_relaxed))) {
      playing_.push_back(std::move(p));  // pump() settles it
      continue;
    }
    sendStop(p, kMinRampSec);  // one started just after the change wasn't there to be let go
    Playing n = p;
    n.stopping = false;
    n.offset = SoundStream::position(p.offset, played, p.job->period.load(std::memory_order_acquire), p.loop);
    const File f{p.owner, p.job->spec.path, p.job->spec.maxFrames};
    if (!begin(std::move(n), f, 0.05)) event(p, "error", "the audio queue is full");
  }
}

void SoundServiceImpl::event(const Playing &p, const char *state, const std::string &message) {
  JsonOut j;
  j.begin().kv("v", 1).kv("ev", "sound").kv("state", state).kv("ref", p.ref);
  if (!message.empty()) j.kv("message", message);
  j.end();
  m_.emit(j.take());
}

void SoundServiceImpl::pump(bool offline) {
  if (playing_.empty()) return;
  if (offline) {
    std::vector<std::shared_ptr<Job>> &jobs = jobs_;  // no worker offline
    while (decodePass(jobs, host())) {
    }
  }
  for (std::size_t i = 0; i < playing_.size();) {
    Playing &p = playing_[i];
    const Voice &v = *p.job->voice;
    const bool failed = p.job->failed.load(std::memory_order_acquire);
    const bool done = v.done.load(std::memory_order_acquire);
    if (failed && !p.stopping) {
      event(p, "error", p.job->error);
      sendStop(p, 0.05);
    }
    if (!done) {
      ++i;
      continue;
    }
    if (!p.stopping && v.natural.load(std::memory_order_relaxed)) event(p, "ended", "");
    underruns_ += v.underruns.load(std::memory_order_relaxed);
    for (auto &j : p.more) j->voice->done.store(true, std::memory_order_release);  // SURROUND (D75)
    playing_.erase(playing_.begin() + static_cast<std::ptrdiff_t>(i));
  }
}

std::string SoundServiceImpl::statsFields() {
  if (playing_.empty() && !nextId_) return {};
  std::uint64_t under = underruns_;
  for (const Playing &p : playing_) under += p.job->voice->underruns.load(std::memory_order_relaxed);
  JsonOut j;
  j.kv("sounds", static_cast<double>(playing_.size())).kv("soundUnderruns", static_cast<double>(under));
  j.kv("soundMB", static_cast<double>(playing_.size() * kRingFrames * 2 * sizeof(float)) / 1048576.0);
  return j.take();
}

}  // namespace rig::sound
