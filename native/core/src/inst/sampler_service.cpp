// "sampler" service: see sampler_service.h. JS counterparts: SamplerInstrument constructor + _load
// (app/js/engine/sampler.js), AudioEngine._effWidth (app/js/engine/audio.js).
#include "inst/sampler_service.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <mutex>
#include <utility>

#include "mix/slot_channel_api.h"
#include "model/model.h"
#include "model/patch.h"
#include "samples/cache_service.h"
#include "yyjson.h"

namespace rig {
namespace {

std::mutex gEnvMu;
std::vector<std::pair<const UnitEnv *, SamplerService *>> gEnvs;  // one entry per live Model

/** SamplerInstrument constructor: params[key] = Number(initial) clamped into [min, max], else the default. */
double initialParam(yyjson_val *obj, const char *key, double dflt, double lo, double hi) {
  yyjson_val *v = obj ? yyjson_obj_get(obj, key) : nullptr;
  if (!v) return dflt;
  double x;
  if (yyjson_is_num(v)) x = yyjson_get_num(v);
  else if (yyjson_is_bool(v)) x = yyjson_get_bool(v) ? 1 : 0;
  else if (yyjson_is_null(v)) x = 0;  // Number(null) === 0
  else return dflt;
  return std::isfinite(x) ? std::min(hi, std::max(lo, x)) : dflt;
}

}  // namespace

struct SamplerService::Load {
  struct Entry {
    std::size_t layer = 0;
    int midi = 60;
    double loopFrom = 0, loopTo = 0;  // LOOPS (D104)
    std::string key;
    const SampleBuffer *buf = nullptr;  // carries one cache reference (requestJob takeRef)
    samples::SampleJob job;             // FULLER: to ask again
    bool have = false;                  // FULLER: it is in the table the unit has
  };
  std::uint32_t instSeq = 0;
  int channel = 0;
  int pending = 0;
  std::uint64_t commitsAtBuild = 0;  // CORE2A: SamplerService::commits_ when the unit was built
  bool issued = false, cancelled = false;
  std::string name, instId;
  std::vector<SamplerZones::Layer> layers;  // without their samples (def order: sorted by lo)
  std::vector<Entry> entries;
  std::shared_ptr<std::atomic<int>> lastNote;  // FULLER: SamplerSetup::lastNote
  bool asking = false;                         // FULLER: a refill's decodes are on their way
  bool attached = false;                       // NEXTSONG: its unit plays while samples are still on their way
  int tabled = 0;                              // NEXTSONG: `pending` when the last partial table was made
  // LEAN (D94): the instrument as a whole when only a part of it is loaded, and what has been played on this unit
  std::vector<samples::Layer> whole;
  samples::DecodeOpts opts;
  std::shared_ptr<samples::PlayedNotes> played;
  std::uint64_t seenKeys[2] = {0, 0};
  std::uint32_t seenLoud = 0;
};

SamplerService::SamplerService(Model &m) : m_(m), leases_(std::make_shared<SamplerLeases>(nullptr)) {
  std::lock_guard<std::mutex> lk(gEnvMu);
  gEnvs.emplace_back(&m.env(), this);
}

SamplerService::~SamplerService() {
  {
    std::lock_guard<std::mutex> lk(gEnvMu);
    gEnvs.erase(std::remove_if(gEnvs.begin(), gEnvs.end(), [this](const auto &e) { return e.second == this; }),
                gEnvs.end());
  }
  // Services die with the Model in an unspecified order (std::vector element destruction: libstdc++ front to back,
  // libc++ back to front, so on Apple the "cache" service registered after this one is ALREADY destroyed here).
  // Nothing below touches the cache: the references of in-flight loads die with it, and the tables of units the
  // graph deletes after the Model see detached leases.
  leases_->detach();
  for (auto &ld : loads_) ld->cancelled = true;
  for (auto &ld : short_) ld->cancelled = true;
  for (auto &ld : reach_) ld->cancelled = true;
  loads_.clear();
  short_.clear();
  reach_.clear();
  unattached_.clear();
}

SamplerService *SamplerService::forEnv(const UnitEnv *env) {
  std::lock_guard<std::mutex> lk(gEnvMu);
  for (const auto &e : gEnvs)
    if (e.first == env) return e.second;
  return nullptr;
}

samples::CacheServiceImpl *SamplerService::cacheService() {
  auto *cs = dynamic_cast<samples::CacheServiceImpl *>(m_.service(CacheService::kName));
  if (cs && !leases_->cache()) leases_ = std::make_shared<SamplerLeases>(&cs->cache());
  return cs;
}

bool SamplerService::wantsPedal(const std::string &id) {
  const samples::SamplerDef *d = def(id);
  return d && (d->alive.pedal || d->alive.fall > 0);
}

const samples::SamplerDef *SamplerService::def(const std::string &id) {
  samples::CacheServiceImpl *cs = cacheService();
  return cs ? cs->registry().find(id) : nullptr;
}

namespace {
/** LOOPS (D104): where the loop is in the decoded buffer, whose start was trimmed. None in one that was cut before its end:
 *  that has a fade there, so it plays out as ever until the whole one is decoded. */
void loopIn(SamplerZones::Sample &z, double from, double to) {
  const auto *st = static_cast<const samples::Stored *>(z.buf);  // the cache makes no other
  if (!st || !(to > from) || st->capped) return;
  const double a = from - st->onsetTrim, b = to - st->onsetTrim;
  if (a < 0 || b > static_cast<double>(st->frames) / st->sampleRate) return;
  z.loopFrom = a, z.loopTo = b;
}
}  // namespace

SamplerZones *SamplerService::makeTable(Load &ld, bool final) {
  const auto zone = [](const Load::Entry &e, const SampleBuffer *b) {
    SamplerZones::Sample z{e.midi, b};
    loopIn(z, e.loopFrom, e.loopTo);
    return z;
  };
  auto *z = new SamplerZones();
  z->instSeq = ld.instSeq;
  z->leases = leases_;
  samples::CacheServiceImpl *cs = final ? nullptr : cacheService();
  for (std::size_t li = 0; li < ld.layers.size(); ++li) {
    SamplerZones::Layer L = ld.layers[li];
    for (auto &e : ld.entries) {
      if (e.layer != li) continue;
      const SampleBuffer *b = e.buf;
      if (!final && !b && cs && e.key != e.job.url) {
        // NEXTSONG: the same sample decoded shorter (as a neighbour's are) plays until the long one is there
        b = cs->cache().acquire(e.job.url);
        if (b) L.samples.push_back(zone(e, b));
        continue;
      }
      if (!b) continue;
      if (!final) {  // a partial table holds references of its own (the load keeps its ones for the final table)
        b = cs ? cs->cache().acquire(e.key) : nullptr;
        if (b != e.buf) {
          leases_->release(b);
          continue;
        }
      } else {
        e.buf = nullptr;  // the reference moves into the table
        e.have = true;
      }
      L.samples.push_back(zone(e, b));
    }
    std::stable_sort(L.samples.begin(), L.samples.end(),
                     [](const SamplerZones::Sample &a, const SamplerZones::Sample &b) { return a.midi < b.midi; });
    if (!L.samples.empty()) z->layers.push_back(std::move(L));  // sampler.js: layers without samples are dropped
  }
  if (final && z->layers.empty()) m_.warn(ld.name + ": no samples could be loaded.", "decode");
  return z;
}

void SamplerService::finish(const std::shared_ptr<Load> &ld) {
  loads_.erase(std::remove(loads_.begin(), loads_.end(), ld), loads_.end());
  if (ld->cancelled) {
    for (auto &e : ld->entries) leases_->release(e.buf), e.buf = nullptr;
    return;
  }
  if (ld->commitsAtBuild == commits_) {  // CORE2A: its unit is not attached yet (prepared, not committed)
    unattached_.push_back(ld);
    return;
  }
  SamplerZones *z = makeTable(*ld, true);
  ++lateTables_;
  m_.sendOwned(instSlot(static_cast<std::size_t>(ld->channel)), opOf(SamplerOp::Zones), z, -1.0, ld->instSeq);
  keepShort(ld);
}

Unit *SamplerService::build(const UnitEnv &env, const UnitSpec &spec) {
  if (!spec.patch || spec.channel < 0 || spec.channel >= static_cast<int>(std::size(spec.patch->slots)))
    return nullptr;
  const SlotPatch &sp = spec.patch->slots[spec.channel];
  samples::CacheServiceImpl *cs = cacheService();
  const samples::SamplerDef *d = cs ? cs->defOf(sp) : nullptr;  // LEAN (D94): what this song has of it
  if (!d) {
    m_.warn("sampler '" + sp.instId + "' is not in the sample manifest (slot stays silent)", "unsupported");
    return nullptr;
  }
  SamplerSetup s;
  s.multiLayer = std::count_if(d->layers.begin(), d->layers.end(), [](const samples::Layer &l) { return !l.release; }) > 1;
  s.alive = d->alive;  // ALIVE (D99)
  s.seed = env.seed;
  if (d->alive.smooth)
    for (const samples::Layer &l : d->layers)
      if (const double mid = (l.lo + l.hi) / 2.0; !l.release && (s.curve.empty() || s.curve.back().first != mid))
        s.curve.emplace_back(mid, l.level);  // LOOPS (D104): takes of one layer are one point
  s.gainTrimDb = d->gainTrimDb;
  s.undampedFrom = d->undampedFrom;
  s.instSeq = spec.instSeq;
  s.releaseOverride = std::isfinite(sp.release) && sp.release > 0 ? sp.release : 0;
  {
    yyjson_doc *doc = yyjson_read(sp.paramsJson.data(), sp.paramsJson.size(), 0);
    yyjson_val *root = doc ? yyjson_doc_get_root(doc) : nullptr;
    if (root && !yyjson_is_obj(root)) root = nullptr;
    s.release = initialParam(root, "release", d->release, samples::kReleaseMin, samples::kReleaseMax);
    s.tone = initialParam(root, "tone", 1, 0, 1);
    yyjson_doc_free(doc);
  }

  // Loads of an older unit on this channel are NOT cancelled here: a build may come from a prepare that is superseded
  // or not committed yet, and the unit still playing must keep receiving its samples. A late table that reaches a
  // newer unit is rejected by instSeq (SamplerOp::Zones) and comes back as Garbage; onCommit cancels the loads of
  // channels that no longer hold a sampler.
  auto ld = std::make_shared<Load>();
  s.lastNote = ld->lastNote = std::make_shared<std::atomic<int>>(-1);
  const bool rt = m_.env().config && m_.env().config->mode == RIG_MODE_REALTIME;
  // NEXTSONG: the first notes before the others (offline all are decoded here, in the manifest's order)
  const std::vector<char> first = rt ? samples::firstNotes(*d, cs->lastPlayed(d->id)) : std::vector<char>{};
  s.played = cs->startPlayed(d->id);
  ld->commitsAtBuild = commits_;
  ld->instSeq = spec.instSeq;
  ld->channel = spec.channel;
  ld->name = d->name;
  ld->instId = sp.instId;
  ld->opts = d->decodeOpts;
  samples::BufferCache &bc = cs->cache();
  for (std::size_t li = 0; li < d->layers.size(); ++li) {
    {
      const samples::Layer &l = d->layers[li];
      ld->layers.push_back({l.lo, l.hi, {}, l.level, l.gain, l.release});
    }
    for (const auto &smp : d->layers[li].samples) {
      Load::Entry e;
      e.layer = li;
      e.midi = smp.midi;
      e.loopFrom = smp.loopFrom, e.loopTo = smp.loopTo;
      e.key = bc.keyOf(smp.url, smp.midi, d->decodeOpts.maxSec);
      e.job.url = smp.url;
      e.job.midi = smp.midi;
      e.job.opts = d->decodeOpts;
      ld->entries.push_back(std::move(e));
    }
  }
  if (sp.hasReach()) {  // LEAN (D94)
    if (const samples::SamplerDef *all = cs->defOf([&] {
          SlotPatch w = sp;
          w.reachLo = 1, w.reachHi = 0;
          return w;
        }())) {
      ld->whole = all->layers;
      ld->played = s.played;
      reach_.push_back(ld);
    }
  }
  loads_.push_back(ld);
  std::vector<std::size_t> order(ld->entries.size());
  for (std::size_t i = 0; i < order.size(); ++i) order[i] = i;
  if (rt)  // the pool takes the newest request first: the farthest from the middle goes in first
    std::stable_sort(order.begin(), order.end(), [&](std::size_t a, std::size_t b) {
      if (first[a] != first[b]) return first[a] < first[b];
      return std::abs(ld->entries[a].midi - 64) > std::abs(ld->entries[b].midi - 64);
    });
  for (const std::size_t idx : order) {
    const samples::SampleJob job = ld->entries[idx].job;
    ++ld->pending;
    std::weak_ptr<Load> w = ld;
    auto leases = leases_;
    // inline (offline) the callback runs before requestJob returns; realtime on a later pump()
    bc.requestJob(job, rt && first[idx] ? -1 : 0, true, [this, w, leases, idx](const SampleBuffer *b) {
      std::shared_ptr<Load> l = w.lock();
      if (!l || l->cancelled) {
        leases->release(b);
        if (l && --l->pending == 0 && l->issued) finish(l);
        return;
      }
      l->entries[idx].buf = b;
      if (--l->pending == 0 && l->issued) finish(l);
    });
  }
  ld->issued = true;
  SamplerZones *z;
  if (ld->pending == 0) {
    z = makeTable(*ld, true);
    loads_.erase(std::remove(loads_.begin(), loads_.end(), ld), loads_.end());
    keepShort(ld);
  } else {
    ld->tabled = ld->pending;
    z = makeTable(*ld, false);  // what is decoded already plays now; the rest follows (SamplerOp::Zones)
  }
  ++built_;
  return new SamplerInstrument(s, z, env.sampleRate);
}

// ---- NEXTSONG (D91): a sampler that plays while its samples still come -----------------------------------------------

void SamplerService::sendPartial(Load &ld, double when) {
  if (ld.tabled == ld.pending) return;  // nothing new
  ld.tabled = ld.pending;
  ++grown_;
  m_.sendOwned(instSlot(static_cast<std::size_t>(ld.channel)), opOf(SamplerOp::Zones), makeTable(ld, false), when,
               ld.instSeq);
}

void SamplerService::armGrow(double t) {
  if (growArmed_ || std::none_of(loads_.begin(), loads_.end(), [](const auto &l) { return l->attached; })) return;
  growArmed_ = true;
  m_.sink().at(t + 0.1, [this](double tt) { grow(tt); });
}

void SamplerService::grow(double t) {
  growArmed_ = false;
  for (auto &ld : loads_)
    if (ld->attached && !ld->cancelled) sendPartial(*ld, -1.0);
  armGrow(t);
}

// ---- FULLER (D83): samples refused for room ---------------------------------------------------------------------
// A decode that passes the cache's hard cap is refused, so a song chosen while the one before still sounded (or while its
// neighbours were pinned) could keep holes for as long as it played: notes from a sample far away, or none. What is
// missing is asked for again as soon as it fits; the playing song's buffers are protected, so everything else goes first.

/** Its samples that may still come: not the ones that are broken or gone. */
int SamplerService::lacking(const Load &ld) {
  samples::CacheServiceImpl *cs = cacheService();
  if (!cs || ld.cancelled) return 0;
  return static_cast<int>(std::count_if(ld.entries.begin(), ld.entries.end(), [&](const Load::Entry &e) {
    return !e.have && (!cs->cache().failed(e.job.url) || cs->cache().refusedForRoom(e.job.url));
  }));
}

/** Remember a sampler whose table went out without samples the cache had no room for. */
void SamplerService::keepShort(const std::shared_ptr<Load> &ld) {
  samples::CacheServiceImpl *cs = cacheService();
  if (!cs || ld->cancelled) return;
  if (!lacking(*ld)) return;
  if (std::find(short_.begin(), short_.end(), ld) == short_.end()) short_.push_back(ld);
  armRefill(m_.now());
}

void SamplerService::armRefill(double t) {
  if (refillArmed_ || short_.empty()) return;
  refillArmed_ = true;
  m_.sink().at(t + 1.0, [this](double tt) { refill(tt); });
}

void SamplerService::refill(double t) {
  refillArmed_ = false;
  short_.erase(std::remove_if(short_.begin(), short_.end(), [this](const auto &l) { return !l->asking && !lacking(*l); }),
               short_.end());
  samples::CacheServiceImpl *cs = cacheService();
  if (!cs || short_.empty()) return;
  samples::BufferCache &bc = cs->cache();
  struct Ask {
    std::shared_ptr<Load> ld;
    std::size_t entry;
    int far;
  };
  std::vector<Ask> asks;
  for (auto &ld : short_) {
    if (ld->asking) continue;
    const int last = ld->lastNote ? ld->lastNote->load(std::memory_order_relaxed) : -1;
    for (std::size_t i = 0; i < ld->entries.size(); ++i)
      if (!ld->entries[i].have) asks.push_back({ld, i, std::abs(ld->entries[i].midi - (last >= 0 ? last : 60))});
  }
  std::stable_sort(asks.begin(), asks.end(), [](const Ask &a, const Ask &b) { return a.far < b.far; });
  double room = 0;
  std::vector<Ask> now;
  for (Ask &a : asks) {
    const Load::Entry &e = a.ld->entries[a.entry];
    if (!bc.has(e.key)) {
      room += bc.estimateBytes({e.key}).bytes;
      if (!bc.fits(room)) break;  // the nearest first; the rest when there is room
      bc.forgiveCap(e.job.url);
    }
    now.push_back(a);
  }
  for (Ask &a : now) {
    ++a.ld->pending;
    a.ld->asking = true;
  }
  for (Ask &a : now) request(a.ld, a.entry, 0);
  armRefill(t);
}

/** One sample of a unit that plays: decoded and into its next table (`pending` counts it already). */
void SamplerService::request(const std::shared_ptr<Load> &ld, std::size_t idx, int priority) {
  std::weak_ptr<Load> w = ld;
  auto leases = leases_;
  cacheService()->cache().requestJob(ld->entries[idx].job, priority, true, [this, w, leases, idx](const SampleBuffer *b) {
    std::shared_ptr<Load> l = w.lock();
    if (!l) return leases->release(b);
    if (l->cancelled) leases->release(b);
    else l->entries[idx].buf = b;
    if (--l->pending == 0) refillDone(l);
  });
}

// ---- LEAN (D94): a key outside what the song said it would play -----------------------------------------------------

void SamplerService::armReach(double t) {
  if (reachArmed_ || reach_.empty()) return;
  reachArmed_ = true;
  m_.sink().at(t + 0.2, [this](double tt) { lookReach(tt); });
}

void SamplerService::lookReach(double t) {
  reachArmed_ = false;
  // the unit is gone when nobody but the load holds its note
  reach_.erase(std::remove_if(reach_.begin(), reach_.end(),
                              [](const auto &l) { return l->cancelled || l->lastNote.use_count() < 2; }),
               reach_.end());
  samples::CacheServiceImpl *cs = cacheService();
  if (!cs) return;
  for (const auto &ld : reach_) {
    if (ld->pending || ld->commitsAtBuild == commits_) continue;  // its samples are on their way, or it isn't on yet
    const std::uint64_t keys[2] = {ld->played->keys[0].load(std::memory_order_relaxed),
                                   ld->played->keys[1].load(std::memory_order_relaxed)};
    const std::uint32_t loud = ld->played->loud.load(std::memory_order_relaxed);
    if (keys[0] == ld->seenKeys[0] && keys[1] == ld->seenKeys[1] && loud == ld->seenLoud) continue;
    ld->seenKeys[0] = keys[0], ld->seenKeys[1] = keys[1], ld->seenLoud = loud;
    std::vector<char> layers(ld->whole.size(), 0);
    for (int v = 0; v < 128; ++v)
      if (loud >> (v >> 2) & 1)
        if (const int l = samples::layerFor(ld->whole, v); l >= 0) layers[static_cast<std::size_t>(l)] = 1;
    std::vector<std::size_t> add;
    for (std::size_t l = 0; l < layers.size(); ++l)
      for (int k = 0; layers[l] && k < 128; ++k) {
        if (!(keys[k >> 6] >> (k & 63) & 1)) continue;
        const int n = samples::nearestSample(ld->whole[l], k);
        if (n < 0) continue;
        const samples::SampleRef &smp = ld->whole[l].samples[static_cast<std::size_t>(n)];
        if (std::any_of(ld->entries.begin(), ld->entries.end(), [&](const Load::Entry &e) { return e.job.url == smp.url; }))
          continue;
        Load::Entry e;
        e.layer = l;
        e.midi = smp.midi;
        e.loopFrom = smp.loopFrom, e.loopTo = smp.loopTo;
        e.job = {smp.url, smp.midi, ld->opts};
        e.key = cs->cache().keyOf(smp.url, smp.midi, ld->opts.maxSec);
        add.push_back(ld->entries.size());
        ld->entries.push_back(std::move(e));
      }
    if (add.empty()) continue;
    reached_ += add.size();
    ld->pending += static_cast<int>(add.size());
    ld->asking = true;
    for (const std::size_t i : add) request(ld, i, -1);
  }
  armReach(t);
}

/** A refill's decodes have landed: the unit gets a whole table, what it had and what came. */
void SamplerService::refillDone(const std::shared_ptr<Load> &ld) {
  ld->asking = false;
  if (ld->cancelled) {
    for (auto &e : ld->entries) leases_->release(e.buf), e.buf = nullptr;
    return;
  }
  samples::CacheServiceImpl *cs = cacheService();
  const bool came = std::any_of(ld->entries.begin(), ld->entries.end(), [](const auto &e) { return e.buf != nullptr; });
  if (!cs || !came) return;
  for (auto &e : ld->entries)
    if (e.have && !e.buf) e.buf = cs->cache().acquire(e.key);  // the unit's present table holds it: it is there
  SamplerZones *z = makeTable(*ld, true);
  ++refilled_;
  m_.sendOwned(instSlot(static_cast<std::size_t>(ld->channel)), opOf(SamplerOp::Zones), z, -1.0, ld->instSeq);
  if (!lacking(*ld)) short_.erase(std::remove(short_.begin(), short_.end(), ld), short_.end());
  else keepShort(ld);  // LEAN (D94): one that was asked for by a played key and refused for room
}

void SamplerService::onCommit(const PatchSpec &patch, double when) {
  const std::size_t slots = std::size(patch.slots);
  for (auto &ld : loads_) {
    const auto ch = static_cast<std::size_t>(ld->channel);
    if (ch >= slots || !patch.slots[ch].present || patch.slots[ch].instType != "sampler") ld->cancelled = true;
  }
  // CORE2A: the units of this commit are attached now. Tables of loads that finished before go out at the commit's
  // time (after its AttachUnit commands); one whose unit was not part of this commit (a superseded prepare) is
  // refused by instSeq and comes back as Garbage.
  // FULLER: a place that has another sound now lacks nothing of the old one. (One with the same sound in a new unit has a
  // load of its own; a table for the old unit is refused by instSeq, as above.)
  for (auto &ld : short_) {
    const auto ch = static_cast<std::size_t>(ld->channel);
    if (ch >= slots || !patch.slots[ch].present || patch.slots[ch].instId != ld->instId) ld->cancelled = true;
  }
  // NEXTSONG: a unit whose samples are still coming starts with those that are there. (Of two prepares since the last
  // commit the newer one's unit is the one attached; a table for the other is refused by instSeq.)
  for (auto &ld : loads_) {
    if (ld->commitsAtBuild != commits_) {
      if (patch.slots[ld->channel].instId != ld->instId) ld->attached = false;
      continue;
    }
    ld->attached = !ld->cancelled && std::none_of(loads_.begin(), loads_.end(), [&](const auto &o) {
      return o->channel == ld->channel && o->instSeq > ld->instSeq && o->commitsAtBuild == commits_;
    });
    if (ld->attached) sendPartial(*ld, when);
  }
  for (auto &ld : reach_) {  // LEAN (D94)
    const auto ch = static_cast<std::size_t>(ld->channel);
    if (ch >= slots || !patch.slots[ch].present || patch.slots[ch].instId != ld->instId) ld->cancelled = true;
  }
  armGrow(std::max(when, m_.now()));
  armReach(std::max(when, m_.now()));
  ++commits_;
  std::vector<std::shared_ptr<Load>> done;
  done.swap(unattached_);
  for (auto &ld : done) {
    const auto ch = static_cast<std::size_t>(ld->channel);
    if (ch >= slots || !patch.slots[ch].present || patch.slots[ch].instType != "sampler") {
      for (auto &e : ld->entries) leases_->release(e.buf), e.buf = nullptr;
      continue;
    }
    SamplerZones *z = makeTable(*ld, true);
    ++lateTables_;
    m_.sendOwned(instSlot(ch), opOf(SamplerOp::Zones), z, when, ld->instSeq);
    keepShort(ld);
  }
  // audio.js _effWidth: the strip's effective width is the slot width x the instrument's widthDefault, set on a
  // fresh channel at the commit instant (setWidth(.., t, true))
  for (std::size_t i = 0; i < slots; ++i) {
    const SlotPatch &sp = patch.slots[i];
    if (!sp.present || sp.instType != "sampler") continue;
    if (const samples::SamplerDef *d = def(sp.instId)) sendWidthDefault(m_, static_cast<int>(i), d->widthDefault, when);
  }
}

std::string SamplerService::statsFields() {
  int coming = 0;  // NEXTSONG: samples of the playing song still being decoded
  for (const auto &ld : loads_) coming += ld->attached && !ld->cancelled ? ld->pending : 0;
  int lacks = 0;  // FULLER: samples the playing song waits for
  for (const auto &ld : short_) lacks += lacking(*ld);
  return "\"samplersBuilt\":" + std::to_string(built_) + ",\"samplerLateTables\":" + std::to_string(lateTables_) +
         ",\"samplesLacking\":" + std::to_string(lacks) + ",\"samplesRefilled\":" + std::to_string(refilled_) +
         ",\"samplesReached\":" + std::to_string(reached_) + ",\"samplesComing\":" + std::to_string(coming) + ",\"samplerPartialTables\":" + std::to_string(grown_);
}

}  // namespace rig
