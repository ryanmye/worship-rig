#include "samples/cache_service.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <filesystem>
#include <map>
#include <set>
#include <thread>

#include "bridge/json_out.h"
#include "io/files.h"
#include "io/wav.h"
#include "samples/resampler.h"
#include "model/model.h"
#include "model/patch.h"
#include "rig/rig_engine.h"
#include "yyjson.h"

namespace rig::samples {
namespace {

const rig_config *cfgOf(rig::Model &m) {
  return m.env().config;
}

bool realtime(const rig_config *c) {
  return c && c->mode == RIG_MODE_REALTIME;
}
bool ipad(const rig_config *c) {
  return c && c->profile == RIG_PROFILE_IPAD;
}

Storage storageOf(const rig_config *c) {
  if (c && c->sample_storage == RIG_SAMPLES_F32) return Storage::F32;
  if (c && c->sample_storage == RIG_SAMPLES_I16) return Storage::I16;
  return ipad(c) ? Storage::I16 : Storage::F32;
}

std::unique_ptr<JobRunner> makeRunner(const rig_config *c) {
  if (!realtime(c)) return std::make_unique<InlineRunner>();
  unsigned n = c->decode_threads;
  if (!n) {
    const unsigned hw = std::thread::hardware_concurrency();
    n = ipad(c) ? 1 : std::max(1u, std::min(2u, hw > 1 ? hw - 1 : 1u));
  }
  return std::make_unique<ThreadPool>(n);
}

HostDecodeFn hostDecoder(const rig_config *c) {
  if (!c || !c->host || !c->host->decode_file) return nullptr;
  const rig_host *h = c->host;
  return [h](const std::string &path, Pcm &out, std::string *err) {
    rig_decoded_audio a{};
    a.struct_size = sizeof a;
    if (h->decode_file(h->user, path.c_str(), &a) != 0 || !a.data || !a.channels || !a.frames) {
      if (err) *err = "host decode failed";
      return false;
    }
    out.sampleRate = a.sample_rate;
    out.channels = a.channels >= 2 ? 2 : 1;
    for (int ch = 0; ch < out.channels; ++ch) out.ch[ch].assign(a.data[ch], a.data[ch] + a.frames);
    if (h->free_decoded) h->free_decoded(h->user, &a);
    return true;
  };
}

BufferCache::Config cacheConfig(const rig_config *c, rig::Model &m, std::function<void(const std::string &)> warn) {
  BufferCache::Config cfg;
  const std::uint64_t mb = c && c->cache_mb ? c->cache_mb : (ipad(c) ? 320u : 700u);
  cfg.capBytes = mb * 1024ull * 1024ull;
  // T00c (D3 memory budget, ARCHITECTURE section 7): hard cap = the cap on the iPad (jetsam: nothing above the
  // budget), 1.5 x the cap on the desktop (referenced buffers may pass the soft cap, as in 1.x, but not without
  // bound: 16 sampler slots can reference > 2 GB of float32 samples).
  cfg.hardCapBytes = ipad(c) ? cfg.capBytes : cfg.capBytes / 2 * 3;
  // FULLER (D83): the Mac's own limit, by its memory (RigHost), never under the default
  if (!ipad(c) && c && c->struct_size >= offsetof(rig_config, cache_hard_mb) + sizeof c->cache_hard_mb)
    cfg.hardCapBytes = std::max<std::uint64_t>(cfg.hardCapBytes, c->cache_hard_mb * std::uint64_t{1024} * 1024);
  cfg.storage = storageOf(c);
  cfg.forceF32 = c && c->sample_storage == RIG_SAMPLES_F32;  // halfmem-skeptic N2: parity is total
  cfg.engineRate = m.env().sampleRate;
  cfg.warn = std::move(warn);
  return cfg;
}

double round1(double x) {
  return std::floor(x * 10 + 0.5) / 10;
}

}  // namespace

struct CacheServiceImpl::PreloadOp {
  std::vector<rig::PatchSpec> patches;
  std::vector<char> parts;  // NEXTSONG: empty = all, in the manifest's order; else 0 = all, 1 = the first notes
  int priority = 1;
  std::vector<SampleJob> jobs;
  std::string pin;
  std::size_t next = 0, inflight = 0;
  int deferred = 0;
  bool advancing = false, finished = false;
  std::function<void(std::string)> done;
};

CacheServiceImpl::CacheServiceImpl(rig::Model &m)
    : model_(m),
      runner_(makeRunner(cfgOf(m))),
      cache_(
          [&] {
            BufferCache::Config c = cacheConfig(cfgOf(m), m, [this](const std::string &s) { warnMsg(s, "decode"); });
            c.warnMemory = [this](const std::string &s) { warnMsg(s, "memory"); };  // T00c
            return c;
          }(),
          [h = hostDecoder(cfgOf(m))](const LoadRequest &rq) { return loadSampleFile(rq, h); }, runner_.get()) {
  const rig_config *c = cfgOf(m);
  if (c && (c->flags & RIG_FLAG_TEST_API))
    if (const char *dir = std::getenv("RIG_SAMPLES_PCM_OVERRIDE")) setPcmOverride(io::cleanPath(dir));
}

void CacheServiceImpl::setPcmOverride(const std::string &dir) {
  HostDecodeFn host = hostDecoder(cfgOf(model_));
  if (dir.empty()) {
    cache_.setLoader([host](const LoadRequest &rq) { return loadSampleFile(rq, host); });
    return;
  }
  cache_.setLoader([dir, host](const LoadRequest &rq) {
    // key = path below ".../samples/" without extension, '/' -> "__" (tools/golden/decode-dump/dump.mjs)
    std::string rel = rq.url;
    const std::size_t at = rel.rfind("/samples/");
    if (at != std::string::npos) rel = rel.substr(at + 9);
    const std::size_t dot = rel.find_last_of('.');
    if (dot != std::string::npos) rel.resize(dot);
    for (std::size_t i = 0; (i = rel.find('/', i)) != std::string::npos;) rel.replace(i, 1, "__");
    std::string file = dir + "/raw" + std::to_string(static_cast<long>(rq.engineRate)) + "/" + rel + ".wav";
    if (!std::filesystem::exists(io::toPath(file))) {  // native/golden/pcm layout: <set>/<note>.wav at the file's own rate
      std::string nested = rel;
      for (std::size_t i = 0; (i = nested.find("__", i)) != std::string::npos;) nested.replace(i, 2, "/");
      file = dir + "/" + nested + ".wav";
    }
    io::WavData w;
    if (!std::filesystem::exists(io::toPath(file)) || !io::readWav(file, w, nullptr) || w.ch.empty() || w.frames() == 0)
      return loadSampleFile(rq, host);
    Pcm pcm;
    pcm.sampleRate = w.sampleRate;
    pcm.channels = w.ch.size() >= 2 ? 2 : 1;
    for (int c = 0; c < pcm.channels; ++c) {
      if (w.sampleRate != rq.engineRate)
        resampleChannel(w.ch[static_cast<std::size_t>(c)], w.sampleRate, rq.engineRate, pcm.ch[c]);
      else
        pcm.ch[c] = std::move(w.ch[static_cast<std::size_t>(c)]);
    }
    LoadOutcome o;
    o.buffer =
        makeStored(processSample(pcm.ch, pcm.channels, rq.engineRate, rq.midi, rq.opts), rq.engineRate, rq.storage);
    o.status = LoadOutcome::Status::Ok;
    return o;
  });
}

CacheServiceImpl::~CacheServiceImpl() {
  runner_.reset();  // join the workers before the cache (their mailbox) goes away
}

void CacheServiceImpl::warnMsg(const std::string &m, const char *code) {
  model_.warn(m, code);
}

// ---- paths, manifests --------------------------------------------------------------------------------------

void CacheServiceImpl::onPaths(const rig::EnginePaths &p) {
  const bool appChanged = !p.appDir.empty() && p.appDir != loadedApp_;
  paths_ = p;
  auto warn = [this](const std::string &s) { warnMsg(s, "manifest"); };
  if (appChanged) {
    loadedApp_ = p.appDir;
    registry_.loadFactory(p.appDir, warn);
    std::vector<std::string> dropped;
    registry_.reloadUser(p.userManifest, warn, dropped);
    for (const auto &kv : registry_.all())
      for (const Layer &L : kv.second.layers)
        for (const SampleRef &s : L.samples) cache_.declareSource(s.url, s.midi, kv.second.decodeOpts);
    return;
  }
  // rig_set_paths re-reads the user manifest even when the path is the same (the Settings rescan after an import)
  if (!p.userManifest.empty()) reloadManifests();
}

bool CacheServiceImpl::reloadManifests() {
  auto warn = [this](const std::string &s) { warnMsg(s, "manifest"); };
  std::vector<std::string> dropped;
  const auto r = registry_.reloadUser(paths_.userManifest, warn, dropped);
  if (r == SampleRegistry::UserResult::Failed) return false;
  // a successful reload clears the failure marks and unreferenced buffers of every user sample path, old and new
  cache_.invalidate(dropped);
  // HALFMEM: the new entries' DecodeOpts (storage) for the estimates of samples not decoded yet (pin budget, `cache
  // estimate`), as onPaths does for the first load
  for (const std::string &id : registry_.userOrder())
    if (const SamplerDef *d = registry_.find(id))
      for (const Layer &L : d->layers)
        for (const SampleRef &s : L.samples) cache_.declareSource(s.url, s.midi, d->decodeOpts);
  refreshPinJobs();
  return true;
}

// halfmem-skeptic S1: the jobs a rewarm decodes (pinJobs_) carry the DecodeOpts of the preload that pinned them. A
// rescan may change a user instrument's storage or maxSec; without this the next rewarm decoded the pinned samples
// with the old opts (float32 after a switch to int16) and wrote them back into the cache's declared sources. A
// long-cap job (the playing song's instrument) moves to the new cap, and its pin with it; a legacy-cap job stays at
// the legacy cap. Ids are not needed: the urls of the new user entries name the jobs.
void CacheServiceImpl::refreshPinJobs() {
  std::map<std::string, const SamplerDef *> byUrl;
  for (const std::string &id : registry_.userOrder())
    if (const SamplerDef *d = registry_.find(id))
      for (const Layer &L : d->layers)
        for (const SampleRef &s : L.samples) byUrl[s.url] = d;
  for (auto &pj : pinJobs_) {
    SampleJob &job = pj.second;
    auto it = byUrl.find(fileOf(job.url));
    if (it == byUrl.end()) continue;
    const bool longCap = job.opts.maxSec > 0;
    job.opts = it->second->decodeOpts;
    if (fileOf(job.url) != job.url) job.opts.storeInt16 = true;  // LEAN (D94)
    if (!longCap) {
      job.opts.maxSec = 0;
      continue;
    }
    const std::string key = cache_.keyOf(job.url, job.midi, job.opts.maxSec);
    if (key == pj.first) continue;
    if (cache_.pins().count(pj.first)) {
      cache_.unpin({pj.first});
      cache_.pinAdd({key});
    }
    pj.first = key;
  }
}

// ---- patches -> keys -----------------------------------------------------------------------------------------

std::vector<rig::PatchSpec> CacheServiceImpl::parsePatches(const yyjson_val *patches) const {
  std::vector<rig::PatchSpec> out;
  auto *arr = const_cast<yyjson_val *>(patches);
  if (!arr || !yyjson_is_arr(arr)) return out;
  std::size_t i, n;
  yyjson_val *v;
  yyjson_arr_foreach(arr, i, n, v) {
    rig::PatchSpec ps;
    std::string err;
    if (rig::parsePatch(v, ps, &err)) out.push_back(std::move(ps));
  }
  return out;
}

// ---- LEAN (D94): what a place needs ------------------------------------------------------------------------------

const SamplerDef *CacheServiceImpl::defOf(const rig::SlotPatch &s) const {
  const SamplerDef *d = s.present && s.instType == "sampler" ? registry_.find(s.instId) : nullptr;
  if (!d || (!s.half && !s.hasReach())) return d;
  DecodeOpts asked = d->decodeOpts;
  asked.storeInt16 = true;
  // no second copy where they are 16-bit anyway (the instrument's own storage, the iPad) or never may be
  const bool half = s.half && cache_.storageFor(d->decodeOpts) != Storage::I16 && cache_.storageFor(asked) == Storage::I16;
  if (!s.hasReach()) return registry_.light(*d, half, 1, 0);
  const int by = 12 * s.octave + s.transpose;
  return registry_.light(*d, half, std::clamp(s.reachLo + by, 0, 127), std::clamp(s.reachHi + by, 0, 127));
}

// ---- NEXTSONG (D91): the first notes ---------------------------------------------------------------------------

std::shared_ptr<PlayedNotes> CacheServiceImpl::startPlayed(const std::string &id) {
  auto &v = played_[id];
  auto now = std::make_shared<PlayedNotes>();
  // the last record that says something stays under the new one
  while (!v.empty() && v.back()->count() < kFirstMinKeys) v.pop_back();
  if (v.size() > 1) v.erase(v.begin());
  v.push_back(now);
  return now;
}

const PlayedNotes *CacheServiceImpl::lastPlayed(const std::string &id) const {
  auto it = played_.find(id);
  if (it == played_.end()) return nullptr;
  for (auto p = it->second.rbegin(); p != it->second.rend(); ++p)
    if ((*p)->count() >= kFirstMinKeys) return p->get();
  return nullptr;
}

std::vector<std::string> CacheServiceImpl::firstLoadKeys(const rig::PatchSpec &patch) const {
  std::vector<std::string> out;
  for (const auto &s : patch.slots) {
    const SamplerDef *def = defOf(s);
    if (!def) continue;
    const std::vector<char> first = firstNotes(*def, lastPlayed(def->id));
    std::size_t k = 0;
    for (const Layer &L : def->layers)
      for (const SampleRef &smp : L.samples)
        if (first[k++] && !cache_.has(smp.url)) out.push_back(cache_.keyOf(smp.url, smp.midi, def->decodeOpts.maxSec));
  }
  return out;
}

namespace {
std::vector<char> partsOf(const yyjson_val *parts, std::size_t n) {
  auto *arr = const_cast<yyjson_val *>(parts);
  if (!arr || !yyjson_is_arr(arr)) return {};
  std::vector<char> out(n, 0);
  for (std::size_t i = 0; i < n; ++i) {
    yyjson_val *v = yyjson_arr_get(arr, i);
    out[i] = v && yyjson_is_str(v) && std::string_view(yyjson_get_str(v)) == "first";
  }
  return out;
}
}  // namespace

CacheServiceImpl::JobList CacheServiceImpl::sampleJobs(const std::vector<rig::PatchSpec> &patches,
                                                       const std::vector<char> &parts) const {
  JobList out;
  std::set<std::string, std::less<>> live;
  for (const auto &s : model_.patch().slots)
    if (s.present && s.instType == "sampler") live.insert(s.instId);
  // NEXTSONG: with parts, a song is gone through twice: the first notes of all its places, then their other samples
  for (std::size_t pass = 0; pass < 2 * patches.size(); ++pass) {
    const std::size_t pi = pass / 2;
    const bool rest = pass % 2;
    if (rest && (parts.empty() || parts[pi])) continue;
    for (const auto &s : patches[pi].slots) {
      if (!s.present || s.instType != "sampler") continue;
      const SamplerDef *def = defOf(s);
      if (!def) continue;
      const std::vector<char> first = parts.empty() ? std::vector<char>{} : firstNotes(*def, lastPlayed(def->id));
      std::size_t fi = 0;
      // sustain (pin budget): an instrument the playing song uses is keyed at its long cap, every other at the
      // legacy 10 s / 16 s cap
      const double maxSec = live.count(def->id) ? def->decodeOpts.maxSec : 0;
      DecodeOpts opts = def->decodeOpts;
      if (def->decodeOpts.maxSec > 0 && !(maxSec > 0)) opts.maxSec = 0;
      for (const Layer &L : def->layers)
        for (const SampleRef &smp : L.samples) {
          if (!parts.empty() && (first[fi++] != 0) == rest) continue;
          SampleJob job;
          job.url = smp.url;
          job.midi = smp.midi;
          job.opts = opts;
          const std::string key = cache_.keyOf(smp.url, smp.midi, maxSec);
          out.keys.push_back(key);
          out.jobs.push_back(std::move(job));
          out.jobKeys.push_back(key);
        }
    }
  }
  return out;
}

std::vector<std::string> CacheServiceImpl::samplerLoadKeys(const rig::PatchSpec &patch) const {
  std::vector<std::string> out;
  for (const auto &s : patch.slots) {
    if (!s.present || s.instType != "sampler") continue;
    const SamplerDef *def = defOf(s);
    if (!def) continue;
    for (const Layer &L : def->layers)
      for (const SampleRef &smp : L.samples) out.push_back(cache_.keyOf(smp.url, smp.midi, def->decodeOpts.maxSec));
  }
  return out;
}

std::vector<std::string> CacheServiceImpl::currentKeys() const {
  return sampleJobs({model_.patch()}).keys;
}

std::vector<std::string> CacheServiceImpl::protectKeys(const std::vector<const rig::PatchSpec *> &patches) const {
  std::set<std::string> out;
  for (const rig::PatchSpec *p : patches) {
    if (!p) continue;
    for (const auto &s : p->slots) {
      if (!s.present || s.instType != "sampler") continue;
      const SamplerDef *def = defOf(s);
      if (!def) continue;
      const double m = def->decodeOpts.maxSec;
      for (const Layer &L : def->layers)
        for (const SampleRef &smp : L.samples) {
          out.insert(smp.url);
          if (m > 0) {
            out.insert(cache_.keyOf(smp.url, smp.midi, m));
            char b[40];
            std::snprintf(b, sizeof b, "%.15g", m);
            out.insert(smp.url + kVariantSep + b);
          }
        }
    }
  }
  return std::vector<std::string>(out.begin(), out.end());
}

void CacheServiceImpl::protectSwitch(const rig::PatchSpec *playing, const rig::PatchSpec *incoming) {
  const auto keys = protectKeys({playing, incoming});
  cache_.protect(keys.data(), keys.size());
}

// ---- pins --------------------------------------------------------------------------------------------------

// T00c pin policy (D3 memory budget): pinned bytes stay within the pin budget, 85 % of the HARD cap (iPad 272 of
// 320 MB; desktop 892 of the 1050 MB hard cap, above the controller's own 600 MB PIN_BUDGET_MB), so pins alone never
// fill the cache and the playing song keeps room (its decodes also push other songs' pins out while it is
// protected). Keys are taken in request order
// (the first patch = the song that plays next) until the budget is spent; the rest stay unpinned (counted in
// pinsDropped, one `memory` warning per preload). Low-resource mode pins the current song only, whatever its size.
std::vector<std::string> CacheServiceImpl::withinPinBudget(const std::vector<std::string> &keys, bool add) {
  double hard = static_cast<double>(cache_.hardCapBytes() ? cache_.hardCapBytes() : cache_.capBytes());
  // FULLER (D83): the room a Mac's memory adds is for the song that plays, not for its neighbours
  const rig_config *c = cfgOf(model_);
  if (c && c->struct_size >= offsetof(rig_config, cache_hard_mb) + sizeof c->cache_hard_mb && c->cache_hard_mb)
    hard = std::min(hard, 1.5 * static_cast<double>(cache_.capBytes()));
  const double budget = 0.85 * hard;
  // T00c review: what is pinned already is counted by its ESTIMATE (stored size once decoded), not pinnedBytes(),
  // which sees decoded pins only: back-to-back `preload {pin:'add'}` calls land before their decodes do.
  double used = 0.0;
  if (add) used = cache_.estimateBytes(std::vector<std::string>(cache_.pins().begin(), cache_.pins().end())).bytes;
  std::vector<std::string> out;
  std::set<std::string> seen;
  int dropped = 0;
  for (const std::string &k : keys) {
    if (!seen.insert(k).second) continue;
    if (add && cache_.pins().count(k)) {  // already pinned and counted
      out.push_back(k);
      continue;
    }
    const double b = cache_.estimateBytes({k}).bytes;
    if (used + b > budget) {
      ++dropped;
      continue;
    }
    used += b;
    out.push_back(k);
  }
  if (dropped) {
    pinsDropped_ += dropped;
    warnMsg(std::to_string(dropped) + " sample(s) stay unpinned: pins are capped at " +
                std::to_string(static_cast<long long>(budget / kMB)) + " MB (85 % of the sample cache's hard cap)",
            "memory");
  }
  return out;
}

void CacheServiceImpl::doPin(const std::vector<std::string> &keys, const std::string &pin) {
  if (lowRes_)
    cache_.setPins(currentKeys());  // low resource: pin policy 'current-only'
  else if (pin == "replace")
    cache_.setPins(withinPinBudget(keys, false));
  else if (pin != "none")
    cache_.pinAdd(withinPinBudget(keys, true));
}

void CacheServiceImpl::setLowResource(bool on) {
  if (on == lowRes_) return;
  lowRes_ = on;
  if (on) {
    lowResSavedPins_.assign(cache_.pins().begin(), cache_.pins().end());
    cache_.setPins(currentKeys());
    cache_.trimUnpinned();
  } else {
    std::vector<std::string> pins = lowResSavedPins_;
    const auto cur = currentKeys();
    pins.insert(pins.end(), cur.begin(), cur.end());
    cache_.setPins(pins);
    lowResSavedPins_.clear();
  }
}

void CacheServiceImpl::rewarmPins() {
  if (rewarming_ || pinJobs_.empty()) return;
  rewarming_ = true;
  rewarmShort_ = false;
  rewarmAt_ = std::chrono::steady_clock::now();
  rewarmRequested_ = 0;
  rewarmFrom(0);
}

// Nearest-pinned first in preload order, while they fit without pushing anything pinned out. Each decode continues
// with the next job from its callback (inline: from the loop below, without recursion).
void CacheServiceImpl::rewarmFrom(std::size_t i) {
  for (; i < pinJobs_.size(); ++i) {
    const std::string key = pinJobs_[i].first;
    const SampleJob job = pinJobs_[i].second;
    if (!cache_.pins().count(key) && !cache_.pins().count(job.url)) continue;
    if (cache_.has(key) || cache_.has(cache_.keyOf(job.url, job.midi, job.opts.maxSec))) continue;
    if (!cache_.roomFor(cache_.estimateBytes({key}).bytes)) {
      rewarmShort_ = true;
      break;
    }
    rewarmInSync_ = true;
    ++rewarmRequested_;
    const std::size_t before = rewarmDone_;
    cache_.requestJob(job, 2, false, [this, i](const SampleBuffer *) {
      if (rewarmInSync_) {
        ++rewarmDone_;  // finished inside requestJob: the loop carries on
        return;
      }
      rewarmFrom(i + 1);  // asynchronous completion (pump): continue from here
    });
    rewarmInSync_ = false;
    if (rewarmDone_ == before) return;  // a worker is decoding: its callback continues
  }
  rewarming_ = false;
  // O-AW-4 (review S-cue-go R7: a pinned decode deferred at the cache cap): a pass that decoded anything reports the
  // pinned samplers, so a song whose samples came back reads "ready" without another preload naming it
  if (rewarmRequested_) {
    rewarmRequested_ = 0;
    emitSamples(pinIds_);
  }
}

// ---- preload -----------------------------------------------------------------------------------------------------

void CacheServiceImpl::advance(const std::shared_ptr<PreloadOp> &op) {
  if (op->advancing) return;
  op->advancing = true;
  while (op->next < op->jobs.size() && op->inflight < 6) {
    const SampleJob &job = op->jobs[op->next++];
    const std::string key = cache_.keyOf(job.url, job.midi, job.opts.maxSec);
    // a warm-up decode never pushes another song's pinned buffers out: with no unpinned room left it waits for
    // rewarmPins (pinned) or is skipped (unpinned)
    const bool held = cache_.has(key) || (key == job.url && !cache_.longOf(job.url).empty());
    if (cache_.hasProtect() && !cache_.isProtected(key) && !held &&
        !cache_.roomFor(cache_.estimateBytes({key}).bytes)) {
      ++op->deferred;
      continue;
    }
    ++op->inflight;
    cache_.requestJob(job, op->priority, false, [this, op](const SampleBuffer *) {
      --op->inflight;
      advance(op);
    });
  }
  op->advancing = false;
  if (!op->finished && op->next >= op->jobs.size() && op->inflight == 0) {
    op->finished = true;
    // keys are recomputed now that the natural lengths are known (a long key of a sample shorter than the legacy cap
    // collapses to the plain URL, which is where its buffer was stored)
    doPin(sampleJobs(op->patches, op->parts).keys, op->pin);
    if (op->deferred) rewarmPins();
    // O-AW-4: the per-instrument state first, so the shim's facade is filled when `preload()` resolves (a deferred
    // sampler reads false here; the rewarm pass that decodes it later sends its own `samples` event)
    emitSamples(samplerIds(op->patches));
    JsonOut j;
    j.begin().kv("decodedMB", cache_.decodedMB()).kv("pinnedMB", cache_.pinnedMB()).kv("deferred", op->deferred).end();
    std::string reply = j.take();
    JsonOut ev;
    ev.begin()
        .kv("v", 1)
        .kv("ev", "load")
        .kv("phase", "preload")
        .kv("decodedMB", cache_.decodedMB())
        .kv("pinnedMB", cache_.pinnedMB())
        .kv("deferred", op->deferred)
        .end();
    model_.emit(ev.take());
    if (op->done) op->done(std::move(reply));
  }
}

void CacheServiceImpl::preloadAsync(const yyjson_val *patches, std::string_view pin,
                                    std::function<void(std::string)> done, const yyjson_val *parts, bool now) {
  auto op = std::make_shared<PreloadOp>();
  op->patches = parsePatches(patches);
  op->parts = partsOf(parts, op->patches.size());
  if (now) op->priority = -1;
  op->pin = pin.empty() || pin == "auto" ? (op->patches.size() > 2 ? "replace" : "add") : std::string(pin);
  op->done = std::move(done);
  JobList jl = sampleJobs(op->patches, op->parts);
  if (!lowRes_) { /* reverb warm-ups belong to the reverb service (preload hook, T04) */
  }
  doPin(jl.keys, op->pin);
  // remembered for rewarmPins (a pinned sample evicted for a switch's headroom comes back later)
  if (op->pin == "replace" || op->pin == "add") {
    if (op->pin == "replace") {
      pinJobs_.clear();
      pinIds_.clear();
    }
    for (const std::string &id : samplerIds(op->patches))
      if (std::find(pinIds_.begin(), pinIds_.end(), id) == pinIds_.end()) pinIds_.push_back(id);
    for (std::size_t i = 0; i < jl.jobs.size(); ++i) {
      bool found = false;
      for (auto &pj : pinJobs_)
        if (pj.first == jl.jobKeys[i]) {
          pj.second = jl.jobs[i];
          found = true;
        }
      if (!found) pinJobs_.emplace_back(jl.jobKeys[i], jl.jobs[i]);
    }
  }
  op->jobs = std::move(jl.jobs);
  ops_.push_back(op);
  advance(op);
  ops_.erase(std::remove_if(ops_.begin(), ops_.end(), [](const auto &o) { return o->finished; }), ops_.end());
}

std::string CacheServiceImpl::preload(const yyjson_val *patches, std::string_view pin) {
  std::string out;
  bool done = false;
  preloadAsync(patches, pin, [&](std::string j) {
    out = std::move(j);
    done = true;
  });
  while (!done) {
    if (pump() == 0) std::this_thread::sleep_for(std::chrono::milliseconds(1));
  }
  return out;
}

std::size_t CacheServiceImpl::pump() {
  const std::size_t n = cache_.pump();
  cache_.collect();
  if (rewarmShort_ && realtime(cfgOf(model_)) && std::chrono::steady_clock::now() - rewarmAt_ > std::chrono::milliseconds(200))
    rewarmPins();
  ops_.erase(std::remove_if(ops_.begin(), ops_.end(), [](const auto &o) { return o->finished; }), ops_.end());
  return n;
}

std::string CacheServiceImpl::estimate(const yyjson_val *patches) {
  return estimate(patches, nullptr);
}

std::string CacheServiceImpl::estimate(const yyjson_val *patches, const yyjson_val *parts) {
  const std::vector<rig::PatchSpec> specs = parsePatches(patches);
  const JobList jl = sampleJobs(specs, partsOf(parts, specs.size()));
  const BufferCache::Estimate e = cache_.estimateBytes(jl.keys);
  JsonOut j;
  j.begin()
      .kv("mb", e.bytes / kMB)
      .kvBool("exact", e.unknown == 0)
      .kv("samples", e.count)
      .kv("capMB", cache_.capMB())
      .end();
  return j.take();
}

std::pair<bool, bool> CacheServiceImpl::statusOf(const rig::PatchSpec &patch, bool firstOnly) const {
  const JobList jl = firstOnly ? sampleJobs({patch}, {1}) : sampleJobs({patch});
  bool ok = true, bad = false;
  for (std::size_t i = 0; i < jl.jobs.size(); ++i) {
    const std::string &url = jl.jobs[i].url;
    const bool isFailed = cache_.failed(url);
    const bool held = cache_.has(jl.keys[i]) || cache_.has(url) || !cache_.longOf(url).empty();
    if (!held && !isFailed) ok = false;
    if (isFailed) bad = true;
  }
  return {ok, bad};
}

std::string CacheServiceImpl::sampleStatus(const yyjson_val *patches) {
  JsonOut loaded, failed, first;
  loaded.beginArray();
  failed.beginArray();
  first.beginArray();
  for (const auto &p : parsePatches(patches)) {
    auto st = statusOf(p);
    bool f = st.first || statusOf(p, true).first;
    // Lane F2: a one-sampler patch (the shim's request shape) tells the shim that sampler's state: it is known now
    const std::vector<std::string> ids = samplerIds({p});
    if (ids.size() == 1) {
      if (!st.first && lightSeen_.count(ids[0])) {  // LEAN (D94)
        const auto l = loadedOf(ids[0]);
        st.first = l.first, f = f || l.second;
      }
      reported_[ids[0]] = {st.first, f};
    }
    loaded.elemBool(st.first);
    failed.elemBool(st.second);
    first.elemBool(f);
  }
  loaded.endArray();
  failed.endArray();
  first.endArray();
  JsonOut j;
  j.begin().kvRaw("loaded", loaded.view()).kvRaw("failed", failed.view()).kvRaw("first", first.view()).end();
  return j.take();
}

// ---- O-AW-4: `load {phase:'samples'}` --------------------------------------------------------------------------
// ENGINE_CONTRACT 6.5 `load` row (SHELL.md G5, review S-cue-go S3): the core pushes per-instrument decoded flags so
// the shim's cache facade (controller.songReady, main.js "Loading n of N") follows the decodes without asking. Sent
// when a preload's decodes are done (before its `load {phase:'preload'}` and its reply), when a prepare's samples
// have settled (bridge opPrepare) and when a rewarm pass of pinned samples ends. Everything runs on the control
// thread (pump / the op handlers); the audio thread is not involved and nothing here takes a lock.

std::vector<std::string> CacheServiceImpl::samplerIds(const std::vector<rig::PatchSpec> &patches) const {
  std::vector<std::string> out;
  for (const auto &p : patches)
    for (const auto &s : p.slots)
      if (s.present && s.instType == "sampler") {
        if (std::find(out.begin(), out.end(), s.instId) == out.end()) out.push_back(s.instId);
        if (s.half || s.hasReach()) noteLight(s);
      }
  return out;
}

std::pair<bool, bool> CacheServiceImpl::loadedOf(const std::string &id) const {
  rig::PatchSpec one;  // a one-slot patch: the shim's own `get sampleStatus` request shape
  one.slots[0].present = true;
  one.slots[0].instType = "sampler";
  one.slots[0].instId = id;
  const bool all = statusOf(one).first;
  std::pair<bool, bool> r{all, all || statusOf(one, true).first};
  // LEAN (D94): the shim asks by instrument. One that a song has in its lighter form is there when that form is
  if (auto it = lightSeen_.find(id); it != lightSeen_.end())
    for (const rig::SlotPatch &s : it->second) {
      if (r.first) break;
      one.slots[0] = s;
      const bool lit = statusOf(one).first;
      r = {lit, r.second || lit || statusOf(one, true).first};
    }
  return r;
}

void CacheServiceImpl::noteLight(const rig::SlotPatch &s) const {
  auto &v = lightSeen_[s.instId];
  const auto same = [&](const rig::SlotPatch &o) {
    return o.half == s.half && o.reachLo == s.reachLo && o.reachHi == s.reachHi && o.octave == s.octave &&
           o.transpose == s.transpose;
  };
  if (std::any_of(v.begin(), v.end(), same)) return;
  if (v.size() >= 8) v.erase(v.begin());
  v.push_back(s);
}

void CacheServiceImpl::emitSamples(const std::vector<std::string> &ids) {
  if (ids.empty()) return;
  JsonOut loaded, first;
  loaded.begin();
  first.begin();
  for (const std::string &id : ids) {
    const auto ok = loadedOf(id);
    reported_[id] = ok;  // Lane F2: the shim's last word for this sampler
    loaded.kvBool(id, ok.first);
    first.kvBool(id, ok.second);
  }
  loaded.end();
  first.end();
  JsonOut ev;
  ev.begin().kv("v", 1).kv("ev", "load").kv("phase", "samples").kvRaw("loaded", loaded.view()).kvRaw("first", first.view()).end();
  model_.emit(ev.take());
}

// ---- Lane F2 (O-AW-F2): `samples` events for eviction, trim and rate changes -----------------------------------
// Review F1 open item 1: a buffer evicted at the cache cap, trimmed under memory pressure or dropped by a rate change
// left the shim's facade on the last `true` (a setlist chip "ready" over cold samples), and a decode that landed
// after a rate change on the last `false` ("loading" until the next preload / prepare). The BufferCache records the
// urls whose entries left the lookup path (deleteEntry, setEngineRate); once per control tick this re-reads the
// known samplers that use one of them (after a rate change: every known sampler, at each tick a decode landed,
// until none is in flight) and reports only those whose state differs from what the shim was last told. Many drops
// in one tick give one event; a buffer dropped and decoded again within the tick gives none. Only the control thread
// runs this (the cache is control-thread state); the audio thread and the decode workers are not involved.

bool CacheServiceImpl::usesAny(const std::string &id, const std::set<std::string> &urls) const {
  if (urls.empty()) return false;
  const SamplerDef *def = registry_.find(id);
  // review F2 K2: an id a rescan removed reads true now (unknown = settled): re-read it, the diff decides
  if (!def) return true;
  for (const Layer &L : def->layers)
    for (const SampleRef &smp : L.samples)
      if (urls.count(smp.url) || urls.count(smp.url + kHalfSep)) return true;
  return false;
}

void CacheServiceImpl::emitSampleChanges() {
  const bool landed = cache_.landed() != seenLanded_;  // a decode at the new rate may have landed
  seenLanded_ = cache_.landed();
  const bool all = rateWatch_ && (rateDirty_ || landed);
  rateDirty_ = false;
  if (rateWatch_ && cache_.inflight() == 0) rateWatch_ = false;  // every decode of the new rate has landed
  if (!all && !cache_.anyDropped()) return;  // the idle tick: two compares
  const std::set<std::string> urls = cache_.takeDropped();
  std::vector<std::string> changed;
  for (const auto &kv : reported_)
    if ((all || usesAny(kv.first, urls)) && loadedOf(kv.first) != kv.second) changed.push_back(kv.first);
  emitSamples(changed);
}

// ---- events from the engine ------------------------------------------------------------------------------------

void CacheServiceImpl::onCommit(const rig::PatchSpec &patch, double) {
  const auto keys = protectKeys({&patch});
  cache_.protect(keys.data(), keys.size());  // the song that now plays: its buffers stay
  if (lowRes_) cache_.setPins(currentKeys());
  rewarmPins();
}

void CacheServiceImpl::onRateChanged(double sr) {
  cache_.setEngineRate(sr);
  // Lane F2: every buffer left the lookup path; decodes that land from now on (a pending plan's samplers rebuilt at
  // the new rate) are re-read too, until none is in flight
  rateWatch_ = rateDirty_ = true;
}

void CacheServiceImpl::onMemoryPressure(int level) {
  cache_.trim(level);
}

namespace {
/** A JS number as JSON.stringify writes it (yyjson writes an integral double as "0.0"; engine-api.json has "0"). */
void addNum(yyjson_mut_doc *doc, yyjson_mut_val *o, const char *key, double v) {
  if (std::isfinite(v) && std::floor(v) == v && std::fabs(v) < 9007199254740992.0)
    yyjson_mut_obj_add_int(doc, o, key, static_cast<int64_t>(v));
  else
    yyjson_mut_obj_add_real(doc, o, key, v);
}
}  // namespace

std::string CacheServiceImpl::userCatalogueJson() {
  // Lane N2: what tools/build-engine-api.mjs writes for a factory sampler (keys sorted, as engine-api.json), from
  // the web registry's entry for a `user:` def (instruments.js _all + sampler.js normalizeManifest params)
  std::string out;
  for (const std::string &id : registry_.userOrder()) {
    const SamplerDef *d = registry_.find(id);
    if (!d) continue;
    int lo = 128, hi = -1, n = 0;
    for (const Layer &L : d->layers) {
      for (const SampleRef &s : L.samples) {
        lo = std::min(lo, s.midi);
        hi = std::max(hi, s.midi);
        ++n;
      }
    }
    yyjson_mut_doc *doc = yyjson_mut_doc_new(nullptr);
    yyjson_mut_val *o = yyjson_mut_obj(doc);
    yyjson_mut_doc_set_root(doc, o);
    // USERKIND (2.13): what the pack calls it, where its group says only "My Samples" (the page's kindOf reads it)
    if (!d->category.empty()) yyjson_mut_obj_add_strncpy(doc, o, "category", d->category.data(), d->category.size());
    if (d->hasDecodeOpts) {
      yyjson_mut_val *dec = yyjson_mut_obj(doc);
      if (d->decodeOpts.hasMaxMonoLoss) addNum(doc, dec, "maxMonoLossDb", d->decodeOpts.maxMonoLossDb);
      if (d->decodeOpts.maxSec > 0) addNum(doc, dec, "maxSec", d->decodeOpts.maxSec);
      yyjson_mut_obj_add_val(doc, o, "decodeOpts", dec);
    } else {
      yyjson_mut_obj_add_null(doc, o, "decodeOpts");
    }
    addNum(doc, o, "gainTrimDb", d->gainTrimDb);
    yyjson_mut_obj_add_strncpy(doc, o, "group", d->group.data(), d->group.size());
    yyjson_mut_obj_add_bool(doc, o, "hidden", false);
    yyjson_mut_obj_add_int(doc, o, "layers", static_cast<int64_t>(d->layers.size()));
    yyjson_mut_obj_add_strncpy(doc, o, "name", d->name.data(), d->name.size());
    yyjson_mut_val *params = yyjson_mut_arr(doc);
    yyjson_mut_val *rel = yyjson_mut_arr_add_obj(doc, params);
    yyjson_mut_obj_add_str(doc, rel, "curve", "log");
    addNum(doc, rel, "default", d->release);
    yyjson_mut_obj_add_str(doc, rel, "key", "release");
    yyjson_mut_obj_add_str(doc, rel, "label", "Release (\xCF\x84)");  // τ
    addNum(doc, rel, "max", kReleaseMax);
    addNum(doc, rel, "min", kReleaseMin);
    yyjson_mut_obj_add_str(doc, rel, "unit", "s");
    yyjson_mut_val *tone = yyjson_mut_arr_add_obj(doc, params);
    yyjson_mut_obj_add_str(doc, tone, "curve", "lin");
    yyjson_mut_obj_add_int(doc, tone, "default", 1);
    yyjson_mut_obj_add_str(doc, tone, "key", "tone");
    yyjson_mut_obj_add_str(doc, tone, "label", "Tone");
    yyjson_mut_obj_add_int(doc, tone, "max", 1);
    yyjson_mut_obj_add_int(doc, tone, "min", 0);
    yyjson_mut_obj_add_str(doc, tone, "unit", "lin");
    yyjson_mut_obj_add_val(doc, o, "params", params);
    yyjson_mut_val *range = yyjson_mut_arr(doc);
    yyjson_mut_arr_add_int(doc, range, lo);
    yyjson_mut_arr_add_int(doc, range, hi);
    yyjson_mut_obj_add_val(doc, o, "range", range);
    yyjson_mut_val *ref = yyjson_mut_obj(doc);
    yyjson_mut_obj_add_strncpy(doc, ref, "id", d->id.data(), d->id.size());
    yyjson_mut_obj_add_str(doc, ref, "type", "sampler");
    yyjson_mut_obj_add_val(doc, o, "ref", ref);
    yyjson_mut_obj_add_int(doc, o, "samples", n);
    if (d->widthDefault != 1) addNum(doc, o, "widthDefault", d->widthDefault);
    std::size_t len = 0;
    char *s = yyjson_mut_write(doc, 0, &len);
    if (s) {
      if (!out.empty()) out.push_back(',');
      out.append(s, len);
      std::free(s);
    }
    yyjson_mut_doc_free(doc);
  }
  return out;
}

std::string CacheServiceImpl::statsFields() {
  JsonOut j;
  j.kv("decodedMB", round1(cache_.decodedMB()))
      .kv("pinnedMB", round1(cache_.pinnedMB()))
      .kv("referencedMB", round1(static_cast<double>(cache_.referencedBytes()) / kMB))
      .kv("capMB", round1(cache_.capMB()))
      .kv("hardCapMB", round1(static_cast<double>(cache_.hardCapBytes()) / kMB))  // T00c
      .kv("pinsDropped", pinsDropped_)
      .kv("capRefused", cache_.capRefused());
  std::string s = j.take();
  return s;
}

}  // namespace rig::samples
