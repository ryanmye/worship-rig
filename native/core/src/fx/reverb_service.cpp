// ReverbPool (see reverb_service.h): the control half of app/js/engine/fx.js Reverb (fx.js:579-1122) and of the
// AudioEngine reverb policy in audio.js (stage in prepare, commitTo in commit, retainReverb, preload warm-ups, the
// low-resource trim). Function names follow the JS ones so the two can be read side by side.
#include "fx/reverb_service.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <limits>

#include "fx/ir_gen.h"
#include "model/model.h"
#include "model/patch.h"
#include "model/perform.h"  // T14: wash-adjusted size, deferral while playing
#include "model/song.h"
#include "rig/rig_engine.h"
#include "yyjson.h"

namespace rig::fx {
namespace {

std::mutex &registryMu() {
  static std::mutex m;
  return m;
}
std::map<const void *, ReverbPool *> &registry() {
  static std::map<const void *, ReverbPool *> r;
  return r;
}

double clampPd(double v) {
  return std::isnan(v) ? 0.0 : std::min(kPredelayMax, std::max(0.0, v));
}

constexpr double kInf = std::numeric_limits<double>::infinity();

}  // namespace

ReverbPool::ReverbPool(Model &m) : m_(m), patchKey_(&m.patch()) {
  const rig_config *cfg = m.env().config;
  offline_ = !cfg || cfg->mode == RIG_MODE_OFFLINE;
  inline_ = offline_;
  seed_ = m.env().seed;
  sr_ = m.env().sampleRate;
  const bool ipad = cfg && cfg->profile == RIG_PROFILE_IPAD;
  maxUnits_ = cfg && cfg->reverb_units_max ? cfg->reverb_units_max : (ipad ? 4u : 10u);  // REVERB_UNITS_MAX
  maxBytes_ = (ipad ? std::size_t(32) : std::size_t(160)) << 20;  // ARCHITECTURE 7: iPad <= 30 MB of reverb
  std::lock_guard<std::mutex> lk(registryMu());
  registry()[patchKey_] = this;
}

ReverbPool::~ReverbPool() {
  {
    std::lock_guard<std::mutex> lk(registryMu());
    auto it = registry().find(patchKey_);
    if (it != registry().end() && it->second == this) registry().erase(it);
  }
  {
    std::lock_guard<std::mutex> lk(mu_);
    stop_ = true;
  }
  cv_.notify_all();
  if (worker_.joinable()) worker_.join();
}

ReverbPool *ReverbPool::forPatch(const PatchSpec *patch) {
  std::lock_guard<std::mutex> lk(registryMu());
  auto it = registry().find(patch);
  return it == registry().end() ? nullptr : it->second;
}

double ReverbPool::now() const {
  return m_.now();
}
double ReverbPool::t(double when) const {
  return m_.timeFor(when);
}
void ReverbPool::at(double time, std::function<void(double)> fn) {
  m_.sink().at(time, std::move(fn));
}

std::string ReverbPool::irKeyFor(double size, double damp) const {
  return irKey(size, damp, sr_);
}

void ReverbPool::setLimits(unsigned maxUnits, std::size_t maxBytes) {
  maxUnits_ = std::max(1u, maxUnits);
  maxBytes_ = maxBytes;
  evict();
}

std::size_t ReverbPool::kernelBytes() const {
  std::size_t b = 0;
  for (const auto &e : pool_) b += e.second.first->bytes();
  return b;
}

std::size_t ReverbPool::bytes() const {  // T00c (T04 finding 1): the cap covers all reverb memory
  std::size_t b = kernelBytes();
  for (const SlotMirror &s : slots_)
    if (s.st != SlotState::Empty) b += s.stateBytes;
  return b;
}

std::vector<std::string> ReverbPool::keys() const {
  std::vector<std::pair<std::uint64_t, std::string>> v;
  for (const auto &e : pool_) v.emplace_back(e.second.second, e.first);
  std::sort(v.begin(), v.end());
  std::vector<std::string> out;
  for (auto &p : v) out.push_back(p.second);
  return out;
}

std::string ReverbPool::activeKey() const {
  return active_ >= 0 ? slots_[active_].key : std::string();
}
std::string ReverbPool::targetKey() const {
  return !target_.empty() ? target_ : activeKey();
}
double ReverbPool::activePredelay() const {
  return active_ >= 0 ? slots_[active_].pdV[slots_[active_].cur] : predelayV_;
}
std::size_t ReverbPool::quietWaiting() const {
  std::size_t n = 0;
  for (const auto &e : inflight_) n += e.second.gated ? 1 : 0;
  return n;
}

// ---- pool -------------------------------------------------------------------------------------------------------

ReverbPool::KernelPtr ReverbPool::cached(const std::string &key) {
  auto it = pool_.find(key);
  if (it == pool_.end()) return nullptr;
  it->second.second = ++tick_;  // _touch
  return it->second.first;
}

ReverbPool::KernelPtr ReverbPool::buildKernel(const std::string &key, double sr, double size, double damp) const {
  return override_ ? override_(key, sr, size, damp) : ReverbKernel::build(sr, seed_, size, damp);
}

ReverbPool::KernelPtr ReverbPool::unitSync(double size, double damp) {
  const std::string key = irKeyFor(size, damp);
  if (KernelPtr k = cached(key)) return k;
  KernelPtr k = buildKernel(key, sr_, size, damp);
  ++builds_;
  newUnit(key, k);
  return k;
}

void ReverbPool::newUnit(const std::string &key, KernelPtr k) {
  pool_[key] = {std::move(k), ++tick_};
  if (!offline_) builtAt_ = now();  // v11-reverb-quiet: a build ends a pause
  evict();
}

bool ReverbPool::busy(const std::string &key) const {
  if (keep_.count(key)) return true;
  for (const SlotMirror &s : slots_)
    if (s.key == key && (s.st == SlotState::Active || s.st == SlotState::Fading)) return true;
  return false;
}

void ReverbPool::releaseSlot(unsigned s) {
  Command c{};
  c.op = opOf(ReverbOp::Release);
  c.aux = s;
  m_.sendUnitOp(UnitSlot::Reverb, c, -1.0);
  slots_[s] = SlotMirror{};
  slots_[s].gen = ++tick_;
}

void ReverbPool::dropKernel(const std::string &key) {
  pool_.erase(key);
  for (unsigned s = 0; s < kReverbSlots; ++s)
    if (slots_[s].key == key && slots_[s].st == SlotState::Idle) releaseSlot(s);
}

void ReverbPool::evict() {
  // T00c (T04 finding 1): over the byte cap, the running state of Idle slots (kept for a quick reactivation) goes
  // first, least recently used first; then kernels (below)
  while (bytes() > maxBytes_) {
    int lru = -1;
    for (unsigned s = 0; s < kReverbSlots; ++s)
      if (slots_[s].st == SlotState::Idle && (lru < 0 || slots_[s].lastUse < slots_[lru].lastUse))
        lru = static_cast<int>(s);
    if (lru < 0) break;
    releaseSlot(static_cast<unsigned>(lru));
  }
  for (const std::string &k : keys())  // spaces built for an earlier device rate are never played again
    if (pool_.at(k).first->sampleRate != sr_ && !busy(k)) dropKernel(k);
  if (retain_) {
    for (const std::string &k : keys())
      if (!busy(k) && !retain_->count(k) && !songKeys_.count(k)) dropKernel(k);
  }
  for (const std::string &k : keys()) {  // LRU order
    if (pool_.size() <= maxUnits_ && bytes() <= maxBytes_) break;
    if (!busy(k)) dropKernel(k);
  }
}

bool ReverbPool::retain(const yyjson_val *patches) {
  if (!unitBuilt_) return false;  // JS: false before start()
  std::set<std::string> keys;
  yyjson_val *arr = const_cast<yyjson_val *>(patches);
  if (arr && yyjson_is_arr(arr)) {
    size_t i, n;
    yyjson_val *v;
    yyjson_arr_foreach(arr, i, n, v) {
      if (!v || !yyjson_is_obj(v)) continue;  // patchStates.filter(Boolean)
      PatchSpec p;
      if (!parsePatch(v, p, nullptr)) continue;
      keys.insert(irKeyFor(p.reverb.size, p.reverb.damp));  // T14: the effective (wash) size
    }
  }
  retain_ = std::move(keys);
  evict();
  return true;
}

// ---- builds -------------------------------------------------------------------------------------------------------

void ReverbPool::workerLoop() {
  for (;;) {
    Job j;
    {
      std::unique_lock<std::mutex> lk(mu_);
      cv_.wait(lk, [&] { return stop_ || !jobs_.empty(); });
      if (stop_) return;
      j = jobs_.front();
      jobs_.erase(jobs_.begin());
      ++running_;
    }
    KernelPtr k = buildKernel(j.key, j.sr, j.size, j.damp);
    {
      std::lock_guard<std::mutex> lk(mu_);
      mailbox_.emplace_back(j.key, std::move(k));
      --running_;
    }
  }
}

void ReverbPool::startJob(const std::string &key, double size, double damp) {
  if (jobKeys_.count(key)) return;
  jobKeys_.insert(key);
  if (inline_) {  // offline engine (simulated realtime policy): build now, deliver as the worker would
    KernelPtr k = buildKernel(key, sr_, size, damp);
    {
      std::lock_guard<std::mutex> lk(mu_);
      mailbox_.emplace_back(key, std::move(k));
    }
    pump();
    return;
  }
  {
    std::lock_guard<std::mutex> lk(mu_);
    jobs_.push_back(Job{key, sr_, size, damp, seed_});
    if (!worker_.joinable()) worker_ = std::thread([this] { workerLoop(); });
  }
  cv_.notify_one();
  armPoll();
}

void ReverbPool::armPoll() {
  if (pollArmed_) return;
  pollArmed_ = true;
  at(now() + kReverbQuietPoll, [this](double) {
    pollArmed_ = false;
    pump();
    if (!jobKeys_.empty()) armPoll();
  });
}

std::size_t ReverbPool::pump() {
  std::vector<std::pair<std::string, KernelPtr>> done;
  {
    std::lock_guard<std::mutex> lk(mu_);
    done.swap(mailbox_);
  }
  for (auto &d : done) {
    jobKeys_.erase(d.first);
    ++builds_;
    auto it = inflight_.find(d.first);
    if (it != inflight_.end()) {
      it->second.kernel = std::move(d.second);
      tryFinish(d.first);
    } else {
      prebuilt_[d.first] = std::move(d.second);
      while (prebuilt_.size() > 2) prebuilt_.erase(prebuilt_.begin());
    }
  }
  return done.size();
}

void ReverbPool::waitBuilds() {
  for (;;) {
    {
      std::lock_guard<std::mutex> lk(mu_);
      if (jobs_.empty() && running_ == 0 && mailbox_.empty()) break;
    }
    if (pump() == 0) std::this_thread::sleep_for(std::chrono::milliseconds(1));
  }
  pump();
}

void ReverbPool::unitAsync(double size, double damp, double quiet, std::function<bool()> need, Done cb) {
  const std::string key = irKeyFor(size, damp);
  if (KernelPtr k = cached(key)) {
    cb(k);
    return;
  }
  if (!need) need = [] { return true; };
  auto it = inflight_.find(key);
  if (it != inflight_.end()) {
    Inflight &r = it->second;
    if (!(quiet > 0)) {
      r.hurried = true;  // prepare / a live edit needs it now: stop waiting for a pause
    } else if (r.gated) {
      // a deferred switch joins a speculative warm-up of the same space: the shortest wait of its callers applies
      r.needs.push_back({quiet, std::move(need)});
      armQuiet(0);
    }
    r.then.push_back(std::move(cb));
    tryFinish(key);
    return;
  }
  Inflight e;
  e.gated = quiet > 0 && gateActive();
  e.needs.push_back({quiet, std::move(need)});
  e.then.push_back(std::move(cb));
  e.seq = ++inflightSeq_;
  inflight_[key] = std::move(e);
  if (offline_) {
    KernelPtr k = buildKernel(key, sr_, size, damp);
    ++builds_;
    inflight_[key].kernel = std::move(k);
    tryFinish(key);
  } else if (auto pb = prebuilt_.find(key); pb != prebuilt_.end()) {
    inflight_[key].kernel = pb->second;
    prebuilt_.erase(pb);
    tryFinish(key);
  } else {
    startJob(key, size, damp);
  }
}

void ReverbPool::tryFinish(const std::string &key) {
  auto it = inflight_.find(key);
  if (it == inflight_.end()) return;
  Inflight &e = it->second;
  if (!e.kernel) return;
  if (e.gated && !e.hurried && !e.claimed) {
    if (!e.queued) {
      e.queued = true;  // the IR is ready: now wait for the pause (_whenQuiet)
      armQuiet(0);
    }
    return;
  }
  Inflight done = std::move(e);
  inflight_.erase(it);
  if (done.claimed && !done.hurried) ++quietBuilds_;
  KernelPtr k;
  if (auto p = pool_.find(key); p != pool_.end()) {
    k = p->second.first;
  } else {
    k = done.kernel;
    newUnit(key, k);
  }
  for (Done &cb : done.then) cb(k);
}

void ReverbPool::finishNull(const std::string &key) {
  auto it = inflight_.find(key);
  if (it == inflight_.end()) return;
  Inflight done = std::move(it->second);
  inflight_.erase(it);
  if (done.kernel) prebuilt_[key] = done.kernel;  // the IR stays computed (JS irCache)
  while (prebuilt_.size() > 2) prebuilt_.erase(prebuilt_.begin());
  for (Done &cb : done.then) cb(nullptr);
}

// ---- quiet gate (v11-reverb-quiet) --------------------------------------------------------------------------------

double ReverbPool::quietNow() const {
  const double q = quietFor_ ? quietFor_() : kInf;
  return std::min(std::isnan(q) ? 0.0 : q, now() - builtAt_);
}

double ReverbPool::waitSec(const Inflight &e) const {
  double q = kInf;
  for (const Need &n : e.needs)
    if (n.q < q && n.f()) q = n.q;
  return q == kInf ? 0 : q;
}

void ReverbPool::armQuiet(double delay) {
  bool any = false;
  for (const auto &e : inflight_) any = any || (e.second.queued && !e.second.claimed);
  if (!any) return;
  const double when = now() + std::max(0.0, delay);
  if (quietArmed_ && quietAt_ <= when + 1e-3) return;
  const std::uint64_t gen = ++quietGen_;
  quietArmed_ = true;
  quietAt_ = when;
  at(when, [this, gen](double) {
    if (gen != quietGen_) return;  // re-armed sooner
    quietArmed_ = false;
    quietAt_ = 1e300;
    quietTick();
  });
}

void ReverbPool::quietTick() {
  std::vector<std::pair<std::uint64_t, std::string>> q;  // waiting entries in arrival order
  for (const auto &e : inflight_)
    if (e.second.queued && !e.second.claimed) q.emplace_back(e.second.seq, e.first);
  std::sort(q.begin(), q.end());
  std::vector<std::pair<std::string, double>> waiting;
  for (const auto &p : q) {
    const double sec = waitSec(inflight_.at(p.second));
    if (sec > 0)
      waiting.emplace_back(p.second, sec);
    else
      finishNull(p.second);  // nobody needs it any more
  }
  const double quiet = quietNow();
  int best = -1;
  for (std::size_t i = 0; i < waiting.size(); ++i) {
    if (quiet < waiting[i].second) continue;
    if (best < 0 || waiting[i].second < waiting[best].second) best = static_cast<int>(i);  // first come on ties
  }
  if (best >= 0) {
    const std::string key = waiting[best].first;
    waiting.erase(waiting.begin() + best);
    builtAt_ = now();  // claimed: a second build waits for a whole window again
    inflight_.at(key).claimed = true;
    tryFinish(key);
  }
  if (waiting.empty()) return;
  double mn = kInf;
  for (const auto &w : waiting) mn = std::min(mn, w.second);
  armQuiet(std::max(kReverbQuietPoll, mn - (best >= 0 ? 0 : quiet)));
}

// ---- which IR plays -----------------------------------------------------------------------------------------------

Unit *ReverbPool::buildReplica() const {  // INTERFACE-CHANGE(OUT) D42
  if (!unitBuilt_) return nullptr;
  auto *u = new ReverbUnit(sr_, m_.patch().reverb.returnGain);
  u->initCuts(cut_[0], cut_[1]);  // ATTACK (D72)
  u->initShimmer(shimmer_[0], shimmer_[1]);
  // out-skeptic F1: every render slot that holds a space gets it, not only the active one. The pool reuses an idle
  // slot with Reactivate (no kernel in the command); a copy that lacked that slot ignored it and kept playing the old
  // space on its pair (song A's space, then B's, then A's again with a layer on Out 3-4: the pair played B's).
  for (unsigned i = 0; i < kReverbSlots; ++i) {
    const SlotMirror &s = slots_[i];
    if (s.st == SlotState::Empty) continue;
    const auto it = pool_.find(s.key);
    if (it == pool_.end() || !it->second.first) continue;
    auto *cu = new ConvUnit(it->second.first, sr_);
    cu->slot = i;
    cu->predelay = s.pdV[s.cur];
    if (static_cast<int>(i) == active_)
      u->installInitial(cu);
    else
      u->installIdle(cu);  // a fading space is parked too: its tail is not copied (the primary's carries it)
  }
  return u;
}

Unit *ReverbPool::buildUnit(const UnitEnv &env, const UnitSpec &spec) {
  sr_ = env.sampleRate;
  seed_ = env.seed;
  const ReverbPatch rp = spec.patch ? spec.patch->reverb : ReverbPatch{};
  size_ = rp.size;
  damp_ = rp.damp;
  predelayV_ = clampPd(rp.predelay);
  for (SlotMirror &s : slots_) {
    s = SlotMirror{};
    s.gen = ++tick_;
  }
  active_ = -1;
  target_.clear();
  unitBuilt_ = true;
  auto *u = new ReverbUnit(sr_, rp.returnGain);
  cut_[0] = rp.lowCut;  // ATTACK (D72)
  cut_[1] = rp.highCut;
  u->initCuts(cut_[0], cut_[1]);
  shimmer_[0] = rp.shimmer;  // SHIMMER (D77)
  shimmer_[1] = rp.shimmerFifth;
  u->initShimmer(shimmer_[0], shimmer_[1]);
  const std::string key = irKeyFor(size_, damp_);
  auto activate0 = [this, key](double p) {
    SlotMirror &m = slots_[0];
    m.key = key;
    m.st = SlotState::Active;
    m.connected = true;
    m.cur = 0;
    m.pdV[0] = m.pdV[1] = p;
    m.lastUse = ++tick_;
    active_ = 0;
  };
  if (offline_ || pool_.count(key)) {  // Reverb.init: offline builds synchronously
    auto *cu = new ConvUnit(unitSync(size_, damp_), sr_);
    cu->slot = 0;
    cu->predelay = predelayV_;
    const std::size_t sb = cu->bytes();
    u->installInitial(cu);
    activate0(predelayV_);
    slots_[0].stateBytes = sb;  // T00c
  } else {
    building_ = u;  // a build that completes inside this call (inline builds) installs directly
    unitAsync(size_, damp_, 0, nullptr, [this, activate0](KernelPtr k) {
      if (!k || active_ >= 0) return;  // a commit already activated something
      auto *cu = new ConvUnit(k, sr_);
      cu->slot = 0;
      cu->when = now();
      cu->predelay = predelayV_;
      const std::size_t sb = cu->bytes();
      if (building_)
        building_->installInitial(cu);
      else
        m_.sendOwned(UnitSlot::Reverb, opOf(ReverbOp::AttachKernel), cu, -1.0);
      activate0(predelayV_);
      slots_[0].stateBytes = sb;  // T00c
    });
    building_ = nullptr;
  }
  return u;
}

ReverbPool::Stage ReverbPool::stage(double size, double damp, bool defer) {
  const std::string key = irKeyFor(size, damp);
  keep_ = {key};
  if (!(active_ >= 0 && slots_[active_].key == key)) {
    if (offline_) {
      unitSync(size, damp);
    } else if (defer && !pool_.count(key)) {
      if (!inflight_.count(key) && !prebuilt_.count(key)) startJob(key, size, damp);  // the IR only (irAsync)
      return Stage{key, size, damp, true};
    } else {
      unitAsync(size, damp, 0, nullptr, [](KernelPtr) {});
    }
  }
  return Stage{key, size, damp, false};
}

void ReverbPool::commitTo(const Stage *st, double predelay, double when) {
  predelayV_ = clampPd(predelay);
  if (st) {
    target_ = st->key;
    ++reqSeq_;  // a live request still in its debounce belongs to the previous song
    songKeys_ = {st->key};
  }
  if (!st || (active_ >= 0 && st->key == slots_[active_].key)) {
    if (st) {
      size_ = st->size;
      damp_ = st->damp;
      if (slowRuns(when)) hurry(when, kReverbFade);  // SNAPTIME: the next song has its room, not half of it
    }
    pdTo(active_, predelayV_, when);
    return;
  }
  auto it = pool_.find(st->key);  // units.get(): no LRU touch
  if (it == pool_.end()) {
    // deferred stage, or evicted between prepare and commit: the async path swaps when it is ready
    if (st->deferred) ++deferredBuilds_;
    request(st->size, st->damp, when - kReverbDebounce, st->deferred, st->ring);
    return;
  }
  swapUnit(st->key, it->second.first, *st, when, ++reqSeq_);
}

int ReverbPool::slotOf(const std::string &key) const {
  for (unsigned s = 0; s < kReverbSlots; ++s)
    if (slots_[s].st != SlotState::Empty && slots_[s].key == key) return static_cast<int>(s);
  return -1;
}

int ReverbPool::pickSlot() const {
  int best = -1;
  for (unsigned s = 0; s < kReverbSlots; ++s)
    if (slots_[s].st == SlotState::Empty) return static_cast<int>(s);
  for (unsigned s = 0; s < kReverbSlots; ++s)  // the idle unit used longest ago
    if (slots_[s].st == SlotState::Idle && (best < 0 || slots_[s].lastUse < slots_[best].lastUse))
      best = static_cast<int>(s);
  if (best >= 0) return best;
  for (unsigned s = 0; s < kReverbSlots; ++s)  // every slot busy: the fade that started first is cut short
    if (static_cast<int>(s) != active_ && (best < 0 || slots_[s].idleAt < slots_[best].idleAt))
      best = static_cast<int>(s);
  return best;
}

void ReverbPool::swapUnit(const std::string &key, KernelPtr k, const Stage &st, double when, std::uint32_t seq,
                          double fade) {
  if (active_ >= 0 && slots_[active_].key == key) {
    pdTo(active_, predelayV_, when);
    return;
  }
  int s = slotOf(key);
  // SNAPTIME (D98): a long crossfade starts, or one is running: the levels are between 0 and 1, so every move starts
  // from where the slot is, and a room still on its way out can come back at once
  const bool slow = fade > kReverbFade || slowRuns(when);
  if (slow) {
    for (unsigned i = 0; i < kReverbSlots; ++i)  // an older room on its way out doesn't linger under the next two
      if (static_cast<int>(i) != active_ && static_cast<int>(i) != s && slots_[i].slow &&
          slots_[i].st == SlotState::Fading && slots_[i].idleAt > when + kReverbFade)
        fadeOutSlow(static_cast<int>(i), when, kReverbFade);
    if (s >= 0 && slots_[s].slow && slots_[s].st == SlotState::Fading && slots_[s].idleAt > when) {
      const int from = active_;
      SlotMirror &b = slots_[s];
      b.st = SlotState::Active;
      b.pdPendingSet = false;
      b.gen = ++tick_;
      b.lastUse = ++tick_;
      active_ = s;
      sendFade(s, when, fade, true);
      pdTo(s, predelayV_, when);
      if (from >= 0) fadeOutSlow(from, when, fade);
      slowEnd_ = when + fade;
      songKeys_.insert(key);
      cached(key);
      size_ = st.size;
      damp_ = st.damp;
      return;
    }
  }
  if (s >= 0 && isRinging(s, when)) {  // NEXTSONG: back to a room that still rings: it opens again as it is
    const int was = active_;
    sendRing(s, when, 1, false);
    SlotMirror &u = slots_[s];
    u.st = SlotState::Active;
    u.connected = true;
    u.ringing = false;
    u.gen = ++tick_;
    u.lastUse = ++tick_;
    active_ = s;
    pdTo(s, predelayV_, when);
    ringOut(was, when, st.level);
    songKeys_.insert(key);
    cached(key);
    size_ = st.size;
    damp_ = st.damp;
    return;
  }
  if (s >= 0 && slots_[s].st == SlotState::Fading && slots_[s].idleAt > when) {
    // the unit we want is still fading out from a previous switch: swap as soon as it is idle
    at(slots_[s].idleAt + 0.001, [this, key, k, st, seq, fade](double tt) {
      if (seq == reqSeq_) swapUnit(key, k, st, tt, seq, fade);
    });
    return;
  }
  const bool ring = st.ring && active_ >= 0;
  const int was = active_, out = ring || slow ? -1 : active_;
  if (s >= 0 && slots_[s].st == SlotState::Idle) {
    Command c{};
    c.op = opOf(ReverbOp::Reactivate);
    c.aux = static_cast<std::uint32_t>(s);
    c.f.a = when;
    c.f.b = fade;
    c.f.c = predelayV_;
    c.f.d = out;
    m_.sendUnitOp(UnitSlot::Reverb, c, -1.0);
  } else {
    s = pickSlot();
    auto *cu = new ConvUnit(std::move(k), sr_);
    cu->slot = static_cast<unsigned>(s);
    cu->when = when;
    cu->fade = fade;
    cu->predelay = predelayV_;
    cu->fadeOutSlot = out;
    const std::size_t sb = cu->bytes();
    m_.sendOwned(UnitSlot::Reverb, opOf(ReverbOp::AttachKernel), cu, -1.0);
    slots_[s].gen = ++tick_;
    slots_[s].stateBytes = sb;  // T00c (T04 finding 1)
  }
  SlotMirror &u = slots_[s];
  u.key = key;
  u.st = SlotState::Active;
  u.connected = true;
  u.cur = 0;
  u.pdV[0] = u.pdV[1] = predelayV_;
  u.pdBusyUntil = 0;
  u.pdPendingSet = false;
  u.lastUse = ++tick_;
  u.ringing = false;
  u.slow = slow;
  if (slow) slowEnd_ = when + fade;
  if (slow && !ring && was >= 0 && was != s) fadeOutSlow(was, when, fade);
  if (ring && was != s) ringOut(was, when, st.level);
  if (out >= 0 && out != s) {
    SlotMirror &o = slots_[out];
    o.st = SlotState::Fading;
    o.idleAt = when + fade + kIdleAfterFade;
    const std::uint64_t gen = o.gen;
    at(o.idleAt, [this, out, gen](double) {
      SlotMirror &m = slots_[out];
      if (m.gen == gen && out != active_ && m.st == SlotState::Fading) {
        m.st = SlotState::Idle;  // the unit disconnected its input itself at this quantum
        m.connected = false;
        evict();
      }
    });
  }
  active_ = s;
  songKeys_.insert(key);  // a macro.wash bucket the song reached stays built while it plays
  cached(key);
  size_ = st.size;
  damp_ = st.damp;
  // T00c review (T04 finding 1): the new slot's state is counted from now on, so make room at once (Idle slots LRU,
  // then idle kernels) instead of only when the fading slot goes Idle: the crossfade itself stays within the cap
  // whenever something is evictable.
  evict();
}

// ---- SNAPTIME (D98): a room change over bars ----------------------------------------------------------------------

void ReverbPool::sendFade(int slot, double when, double secs, bool in) {
  Command c{};
  c.op = opOf(ReverbOp::Fade);
  c.aux = static_cast<std::uint32_t>(slot);
  c.f.a = when;
  c.f.b = secs;
  c.f.c = in ? 1 : 0;
  m_.sendUnitOp(UnitSlot::Reverb, c, -1.0);
}

/** The room in `slot` goes from where its level is to nothing in `secs`, then the slot is idle. */
void ReverbPool::fadeOutSlow(int slot, double when, double secs) {
  SlotMirror &o = slots_[slot];
  sendFade(slot, when, secs, false);
  o.st = SlotState::Fading;
  o.slow = true;
  o.pdPendingSet = false;
  o.idleAt = when + secs + kIdleAfterFade;
  const std::uint64_t gen = o.gen = ++tick_;
  at(o.idleAt, [this, slot, gen](double) {
    SlotMirror &m = slots_[slot];
    if (m.gen != gen || slot == active_ || m.st != SlotState::Fading) return;
    m.st = SlotState::Idle;
    m.connected = m.slow = false;
    evict();
  });
}

/** The long crossfade under way ends in `secs` instead. */
void ReverbPool::hurry(double when, double secs) {
  if (!slowRuns(when) || slowEnd_ <= when + secs || active_ < 0) return;
  slowEnd_ = when + secs;
  sendFade(active_, when, secs, true);
  for (unsigned i = 0; i < kReverbSlots; ++i)
    if (static_cast<int>(i) != active_ && slots_[i].slow && slots_[i].st == SlotState::Fading &&
        slots_[i].idleAt > when + secs)
      fadeOutSlow(static_cast<int>(i), when, secs);
}

void ReverbPool::requestOver(double size, double damp, double when, double over) {
  const std::uint32_t seq = ++reqSeq_;
  target_ = irKeyFor(size, damp);
  const double end = when + over;
  at(when + kReverbJoin, [this, size, damp, seq, end](double tt) {
    if (seq != reqSeq_) return;
    const std::string key = irKeyFor(size, damp);
    if (active_ >= 0 && slots_[active_].key == key) {
      size_ = size;
      damp_ = damp;
      hurry(tt, std::max(kReverbFade, end - tt));
      return;
    }
    const Stage st{key, size, damp, false};
    if (offline_ || pool_.count(key)) {
      swapUnit(key, unitSync(size, damp), st, tt, seq, std::max(kReverbFade, end - tt));
      return;
    }
    songKeys_.insert(key);
    unitAsync(size, damp, 0, nullptr, [this, key, st, seq, end](KernelPtr k) {
      if (k && seq == reqSeq_) swapUnit(key, k, st, now(), seq, std::max(kReverbFade, end - now()));
    });
  });
}

// ---- NEXTSONG (D91): a song change under `carry` ------------------------------------------------------------------

bool ReverbPool::isRinging(int slot, double when) const {
  const SlotMirror &m = slots_[slot];
  return m.st == SlotState::Fading && m.ringing && m.idleAt > when;
}

void ReverbPool::sendRing(int slot, double when, double level, bool close) {
  Command c{};
  c.op = opOf(ReverbOp::Ring);
  c.aux = static_cast<std::uint32_t>(slot);
  c.f.a = when;
  c.f.b = slots_[slot].slow ? 1 : 0;  // SNAPTIME: it rings out at the level its long crossfade had reached
  c.f.c = level;
  c.f.d = close ? 1 : 0;
  m_.sendUnitOp(UnitSlot::Reverb, c, -1.0);
}

/** The room in `slot` gets nothing new and rings to its end. Two at most: an older one goes now, so that the next change
 *  finds a free slot. */
void ReverbPool::ringOut(int slot, double when, double level) {
  auto idleBy = [&](int i, double at_) {
    SlotMirror &o = slots_[i];
    o.st = SlotState::Fading;
    o.ringing = true;
    o.slow = false;
    o.idleAt = at_;
    const std::uint64_t gen = o.gen = ++tick_;
    at(at_, [this, i, gen](double) {
      SlotMirror &m = slots_[i];
      if (m.gen != gen || i == active_ || m.st != SlotState::Fading) return;
      m.st = SlotState::Idle;
      m.connected = m.ringing = false;
      evict();
    });
  };
  int oldest = -1, n = 0;
  for (unsigned i = 0; i < kReverbSlots; ++i) {
    const int k = static_cast<int>(i);
    if (k == slot || k == active_ || !isRinging(k, when)) continue;
    ++n;
    if (oldest < 0 || slots_[k].idleAt < slots_[oldest].idleAt) oldest = k;
  }
  if (n >= 2) {
    sendRing(oldest, when, 0, true);
    idleBy(oldest, when + 0.2);
  }
  slots_[slot].level = level;
  sendRing(slot, when, level, true);
  const auto it = pool_.find(slots_[slot].key);
  const double len = it != pool_.end() && it->second.first ? static_cast<double>(it->second.first->length) / sr_ : 8.0;
  idleBy(slot, when + kRingClosed + kPredelayMax + len);
}

void ReverbPool::sendSetPredelay(int slot, double p, double when, bool immediate) {
  Command c{};
  c.op = opOf(ReverbOp::SetPredelay);
  c.aux = static_cast<std::uint32_t>(slot);
  c.f.a = p;
  c.f.b = when;
  c.f.c = immediate ? 1 : 0;
  m_.sendUnitOp(UnitSlot::Reverb, c, -1.0);
}

void ReverbPool::pdTo(int slot, double p, double when) {
  if (slot < 0) return;
  SlotMirror &u = slots_[slot];
  if (!u.connected) {  // _setUnitPd on a silent unit
    sendSetPredelay(slot, p, when, true);
    u.cur = 0;
    u.pdV[0] = u.pdV[1] = p;
    u.pdBusyUntil = 0;
    u.pdPendingSet = false;
    return;
  }
  if (std::fabs(u.pdV[u.cur] - p) < 1e-6 && !(u.pdBusyUntil > when)) return;
  if (u.pdBusyUntil > when) {
    // a predelay crossfade is still running: apply the latest value once it has finished
    const bool first = !u.pdPendingSet;
    u.pdPending = p;
    u.pdPendingSet = true;
    if (first) {
      const std::uint64_t gen = u.gen;
      at(u.pdBusyUntil, [this, slot, gen](double tt) {
        SlotMirror &m = slots_[slot];
        if (m.gen != gen || !m.pdPendingSet) return;
        const double q = m.pdPending;
        m.pdPendingSet = false;
        if (slot == active_) pdTo(slot, q, tt);
      });
    }
    return;
  }
  if (std::fabs(u.pdV[u.cur] - p) < 1e-6) return;
  const unsigned nx = 1 - u.cur;
  sendSetPredelay(slot, p, when, false);
  u.pdV[nx] = p;
  u.cur = nx;
  u.pdBusyUntil = when + kPredelayFade + 0.005;
}

void ReverbPool::request(double size, double damp, double when, bool quiet, bool ring) {
  const std::uint32_t seq = ++reqSeq_;
  target_ = irKeyFor(size, damp);
  at(when + kReverbDebounce, [this, size, damp, seq, quiet, ring](double tt) {
    if (seq != reqSeq_) return;
    const std::string key = irKeyFor(size, damp);
    if (active_ >= 0 && slots_[active_].key == key) {
      size_ = size;
      damp_ = damp;
      return;
    }
    Stage st{key, size, damp, false};
    st.ring = ring;
    if (offline_ || pool_.count(key)) {
      swapUnit(key, unitSync(size, damp), st, tt, seq);
      return;
    }
    if (!quiet) songKeys_.insert(key);  // a live bucket stays built for the song even if the wheel moves on
    std::function<bool()> need;
    if (quiet) need = [this, seq] { return seq == reqSeq_; };
    unitAsync(size, damp, quiet ? kReverbQuietSec : 0, need, [this, key, st, seq](KernelPtr k) {
      if (k && seq == reqSeq_) swapUnit(key, k, st, now(), seq);
    });
  });
}

void ReverbPool::setPredelay(double seconds, double when) {
  predelayV_ = clampPd(seconds);
  pdTo(active_, predelayV_, t(when));
}

void ReverbPool::ensureBuilt(double size, double damp) {
  if (offline_)
    unitSync(size, damp);
  else
    unitAsync(size, damp, 0, nullptr, [](KernelPtr) {});
}

void ReverbPool::warm(double size, double damp) {
  if (offline_) return;
  const std::string key = irKeyFor(size, damp);
  auto wanted = [this, key] { return !retain_ || retain_->count(key) || songKeys_.count(key); };
  if (!wanted()) return;
  unitAsync(size, damp, kReverbWarmQuietSec, wanted, [](KernelPtr) {});
}

// ---- engine hooks -------------------------------------------------------------------------------------------------

void ReverbPool::onCommit(const PatchSpec &patch, double when) {
  if (!unitBuilt_) return;  // the unit is built from this patch when it is attached
  const double tt = t(when);
  // T14 (audio.js prepare/commit): the EFFECTIVE size (lerp(size, .9, wash) under the committed routing, at the
  // current wheel values), the same space SongGraph::prepare staged; deferred while keys are held (realtime only)
  const double size = m_.perform().stageReverbSize(m_.songGraph().routing(), patch.reverb.size);
  Stage st = stage(size, patch.reverb.damp, m_.perform().playing() && !offline_);
  double glide = 0;
  if (m_.songGraph().carrying()) {  // NEXTSONG (D91): what rings keeps its level against the new return
    const double k = patch.reverb.returnGain > 0.01 ? m_.songGraph().carriedReturn() / patch.reverb.returnGain : 1;
    for (unsigned i = 0; i < kReverbSlots; ++i)
      if (isRinging(static_cast<int>(i), tt)) sendRing(static_cast<int>(i), tt, slots_[i].level *= k, true);
    st.ring = true;
    const bool stays = active_ >= 0 && (st.deferred || slots_[active_].key == st.key);
    st.level = stays ? 1 : k;
    glide = stays ? 1.0 : 0.0;  // the same room, or the old one for as long as keys are held
  }
  commitTo(&st, patch.reverb.predelay, tt);
  m_.moveParam(UnitSlot::Reverb, kReverbReturnGain, patch.reverb.returnGain, when, glide);  // rampTo(ret.gain, …)
  if (patch.reverb.lowCut != cut_[0]) setCut(kReverbLowCut, patch.reverb.lowCut, when);  // ATTACK (D72)
  if (patch.reverb.highCut != cut_[1]) setCut(kReverbHighCut, patch.reverb.highCut, when);
  if (patch.reverb.shimmer != shimmer_[0]) setShimmer(kReverbShimmer, patch.reverb.shimmer, when);  // SHIMMER (D77)
  if (patch.reverb.shimmerFifth != shimmer_[1]) setShimmer(kReverbShimmerFifth, patch.reverb.shimmerFifth, when);
}

void ReverbPool::setShimmer(std::uint32_t param, double v, double when) {
  shimmer_[param == kReverbShimmerFifth ? 1 : 0] = v;
  m_.setParamAt(UnitSlot::Reverb, param, v, when);  // the unit glides itself (ReverbUnit::shimmer)
}

void ReverbPool::setCut(std::uint32_t param, double hz, double when) {
  cut_[param == kReverbHighCut ? 1 : 0] = hz;
  m_.setParamAt(UnitSlot::Reverb, param, hz, when);  // the unit glides and crosses over itself (ReturnCut)
}

void ReverbPool::onRateChanged(double sampleRate) {
  if (sampleRate == sr_) return;
  sr_ = sampleRate;
  // a new context in JS: every space is rebuilt at the new rate; the playing one is replaced at once
  for (const std::string &k : keys())
    if (!busy(k)) dropKernel(k);
  prebuilt_.clear();
  if (!unitBuilt_) return;
  const double size = size_, damp = damp_;
  const Stage st{irKeyFor(size, damp), size, damp, false};
  keep_ = {st.key};
  const std::uint32_t seq = ++reqSeq_;
  target_ = st.key;
  if (offline_) {
    swapUnit(st.key, unitSync(size, damp), st, now(), seq, 0.0);
    return;
  }
  unitAsync(size, damp, 0, nullptr, [this, st, seq](KernelPtr k) {
    if (k && seq == reqSeq_) swapUnit(st.key, k, st, now(), seq, 0.0);
  });
}

void ReverbPool::onMemoryPressure(int level) {
  if (level < 1) return;
  // _trimReverbUnits: drop every unit nothing uses (not active, not fading, not staged)
  for (const std::string &k : keys())
    if (!busy(k)) dropKernel(k);
  prebuilt_.clear();
}

std::string ReverbPool::statsFields() {
  return "\"reverbUnits\":" + std::to_string(pool_.size()) + ",\"reverbQuietWaiting\":" +
         std::to_string(quietWaiting()) + ",\"reverbMB\":" +  // T00c: kernels + slot state
         std::to_string(static_cast<double>(bytes()) / (1024.0 * 1024.0));
}

}  // namespace rig::fx
