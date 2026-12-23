// DRONEPAD (D62): bake a pad instrument's voicing into seamless loops, one per held note (drone/drone_pad.h).
#include "drone/drone_pad.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstring>
#include <filesystem>
#include <map>

#include "drone/drone_core.h"
#include "inst/instrument.h"
#include "inst/synth.h"
#include "io/files.h"
#include "model/patch.h"
#include "num/js_math.h"
#include "pffft.h"
#include "runtime/rt_guard.h"
#include "samples/resampler.h"

namespace rig::drone {

std::vector<PadBakeNote> padNotes(const PadInst &inst, const std::vector<int> &notes, double vel01) {
  std::vector<PadBakeNote> out;
  if (!inst.synthId.empty()) {  // ruling 1: a synth plays every note at its own pitch
    for (int n : notes) out.push_back(PadBakeNote{n, n, std::string(), {}});
    return out;
  }
  // sampler.cpp noteOn: layerFor(round(v01 * 127)), the layer containing it, else the nearest (ties: the lower layer)
  const double v127 = js::round(std::clamp(vel01, 0.0, 1.0) * 127);
  const PadInst::Layer *L = nullptr;
  double bd = INFINITY;
  for (const PadInst::Layer &layer : inst.layers) {
    if (layer.samples.empty()) continue;  // sampler.js drops empty layers
    const double d = v127 < layer.lo ? layer.lo - v127 : v127 > layer.hi ? v127 - layer.hi : 0;
    if (d < bd) {
      bd = d;
      L = &layer;
    }
  }
  if (!L) return out;
  for (int n : notes) {
    // nearest sampled note (tie: the lower sample, i.e. repitch up); review M8: the others, nearest first, in case
    // it does not decode
    std::vector<const PadInst::Sample *> by;
    for (const PadInst::Sample &x : L->samples)
      if (!x.path.empty()) by.push_back(&x);
    std::stable_sort(by.begin(), by.end(), [n](const PadInst::Sample *a, const PadInst::Sample *b) {
      return std::abs(a->midi - n) < std::abs(b->midi - n);  // samples are sorted by midi: a tie keeps the lower
    });
    if (by.empty()) continue;
    PadBakeNote bn{n, by[0]->midi, by[0]->path, {}};
    for (std::size_t i = 1; i < by.size(); ++i) bn.alts.push_back({by[i]->midi, by[i]->path});
    out.push_back(std::move(bn));
  }
  return out;
}

PadBody padBody(const float *const *ch, int nch, std::size_t frames, double sr) {
  PadBody b;
  const auto blk = static_cast<std::size_t>(std::max(1.0, std::round(kPadBlockSec * sr)));
  const std::size_t nb = frames / blk;
  if (nb == 0 || nch < 1) return b;
  std::vector<double> rms(nb);
  double peak = 0;
  for (std::size_t k = 0; k < nb; ++k) {
    double s = 0;
    for (int c = 0; c < nch; ++c)
      for (std::size_t i = k * blk; i < (k + 1) * blk; ++i) s += static_cast<double>(ch[c][i]) * ch[c][i];
    rms[k] = std::sqrt(s / static_cast<double>(blk * static_cast<std::size_t>(nch)));
    peak = std::max(peak, rms[k]);
  }
  if (!(peak > 0)) return b;
  // the median of the blocks that are not silence (onset gap, tail): the level the file sustains at
  std::vector<double> lv;
  for (double r : rms)
    if (r > peak * 0.01) lv.push_back(r);  // -40 dB under the loudest block
  std::nth_element(lv.begin(), lv.begin() + static_cast<long>(lv.size() / 2), lv.end());
  const double thr = lv[lv.size() / 2] * js::pow(10, kPadBodyDb / 20);
  std::size_t first = nb, last = 0;
  for (std::size_t k = 0; k < nb; ++k)
    if (rms[k] >= thr) {
      if (first == nb) first = k;
      last = k;
    }
  if (first == nb) return b;
  b.start = first * blk + static_cast<std::size_t>(std::llround(kPadSettleSec * sr));
  b.end = (last + 1) * blk;
  return b;
}

std::string padBakeKey(const PadInst &inst, const std::vector<int> &notes, double sampleRate, double speed) {
  std::string k = "pad|" + inst.type + "|" + inst.id + "|";
  for (std::size_t i = 0; i < notes.size(); ++i) k += (i ? "," : "") + std::to_string(notes[i]);
  k += "|" + std::to_string(std::llround(sampleRate));
  // DRONESPEED: the speed is in the key (a speed change is another bake, as a key change is); 1 keeps D62's key
  const double sp = padSpeedOf(speed);
  if (sp != 1) k += "|x" + std::to_string(std::llround(sp * 1000));
  return k;
}

double padSynthSec(double speed, double loopSec, double seamSec, double sr) {
  const double sp = padSpeedOf(speed);
  if (sp == 1) return kPadSynthSec;  // D62's render, exactly
  // the lead before the body (the attack: kPadSynthSec - loop - seam at 1) stays; the body the stretch reads is
  // (loop + seam) x speed, plus the stretch's own margin (its search window, its last segment and a hop)
  const double margin = static_cast<double>(padStretchInputFrames(1, sp, sr)) / sr + kPadStretchHopSec;
  return kPadSynthSec + (loopSec + seamSec) * (sp - 1) + margin;
}

namespace {

struct Src {
  std::vector<float> ch[2];
  int nch = 0;
  PadBody body;
  bool silent = false;
};

std::string baseName(const std::string &p) {
  const std::size_t s = p.find_last_of('/');
  return s == std::string::npos ? p : p.substr(s + 1);
}

}  // namespace

namespace {

/** The garbage a private instrument hands back (voices torn down): kept, then freed after each quantum outside the
 *  render scope (as renderDroneLoop's NullEvents); there is no control thread. */
class FreeEvents final : public EventSink {
 public:
  bool push(const AudioEvent &e) override {
    if (e.kind == EventKind::Garbage && static_cast<GarbageKind>(e.aux) == GarbageKind::Owned)
      owned.push_back(static_cast<Owned *>(e.ptr));
    return true;
  }
  void free() {
    for (Owned *o : owned) delete o;
    owned.clear();
  }
  std::vector<Owned *> owned;
};

}  // namespace

bool padRenderSynthNote(const std::string &synthId, int note, double sr, std::uint32_t seed, double sec,
                        std::vector<float> (&out)[2], std::string *err) {
  // the engine's own factory (kind "inst.synth": synth.js patches, else the synth-extra hook), as slot 0 of a patch
  // holding only it; its rng stream is the slot's ("inst|0|synth|<id>|<note>"), so a render is deterministic
  auto patch = std::make_unique<PatchSpec>();
  SlotPatch &sp = patch->slots[0];
  sp.present = true;
  sp.instType = "synth";
  sp.instId = synthId;
  patch->slotCount = 1;
  const SongState song;
  UnitEnv env;
  env.sampleRate = sr;
  env.seed = seed;
  UnitSpec spec;
  spec.slot = UnitSlot::Inst0;
  spec.channel = 0;
  spec.patch = patch.get();
  spec.song = &song;
  spec.instSeq = static_cast<std::uint32_t>(note);
  std::unique_ptr<Unit> unit(inst::makeSynth(env, spec));
  auto *in = dynamic_cast<Instrument *>(unit.get());
  if (!in) {
    if (err) *err = "the synth " + synthId + " is not available";
    return false;
  }
  const auto frames = static_cast<std::size_t>(std::llround(sec * sr));
  const std::size_t quanta = (frames + kQ - 1) / kQ;
  for (std::vector<float> &v : out) v.assign(quanta * kQ, 0.0f);
  in->noteOn(note, kPadSynthVel, static_cast<float>(kPadVelocity), 0);
  FreeEvents events;
  events.owned.reserve(256);  // pushed inside the render scope: no allocation there
  Bus bus;
  for (std::size_t q = 0; q < quanta; ++q) {
    const auto f0 = static_cast<std::int64_t>(q * kQ);
    RenderContext ctx{f0, sr, q, UnitSlot::Inst0, &events};
    UnitIO io;
    io.out = &bus;
    {
      rt::RenderScope scope;  // FTZ/DAZ as the graph renders (T04 review finding 2)
      unit->process(ctx, io);
    }
    std::memcpy(out[0].data() + q * kQ, bus.ch[0], kQ * sizeof(float));
    std::memcpy(out[1].data() + q * kQ, bus.channels == 2 ? bus.ch[1] : bus.ch[0], kQ * sizeof(float));
    events.free();
  }
  for (std::vector<float> &v : out) v.resize(frames);
  return true;
}

PadParts padParts(const PadBakeRequest &req, const samples::HostDecodeFn &host) {
  PadParts out;
  const double sr = req.sampleRate;
  if (req.notes.empty() || !(sr > 0)) {
    out.error = "no notes";
    return out;
  }
  // DRONESPEED (D63): a speed other than 1 renders (loop + seam) x speed of each note's body at its pitch, then
  // stretches it to the loop and its seam; 1 is D62's path exactly
  const double speed = padSpeedOf(req.speed);
  const bool stretch = speed != 1;
  const double synthSec = padSynthSec(speed, req.loopSec, req.seamSec, sr);
  // each file once, at the engine rate (decodeAudioData's resample, as the sampler hears it), with its body
  std::map<std::string, Src> srcs;
  std::map<std::string, std::string> failed;  // path -> why
  // ruling 1: a synth's note, rendered at its pitch (its own source, keyed "synth|<note>")
  auto render = [&](int note) -> const Src * {
    const std::string key = "synth|" + std::to_string(note);
    if (auto it = srcs.find(key); it != srcs.end()) return &it->second;
    if (failed.count(key)) return nullptr;
    std::vector<float> ch[2];
    std::string why;
    if (!padRenderSynthNote(req.synthId, note, sr, req.seed, synthSec, ch, &why)) {
      failed[key] = why;
      return nullptr;
    }
    Src &s = srcs[key];
    s.nch = 2;
    for (int c = 0; c < 2; ++c) s.ch[c] = std::move(ch[c]);
    const float *p[2] = {s.ch[0].data(), s.ch[1].data()};
    s.body = padBody(p, 2, s.ch[0].size(), sr);
    float peak = 0;
    for (const std::vector<float> &v : s.ch)
      for (float x : v) peak = std::max(peak, std::fabs(x));
    s.silent = peak < 1e-5f;
    out.maxSrcFrames = std::max(out.maxSrcFrames, s.ch[0].size());
    return &s;
  };
  auto load = [&](const std::string &path) -> const Src * {
    if (auto it = srcs.find(path); it != srcs.end()) return &it->second;
    if (failed.count(path)) return nullptr;
    // review M3: a huge file is not read at all, and only the first kPadMaxFileSec of a long one is kept (a pad's
    // body is in its first minute; the parts read at most padPartFrames of it)
    std::error_code ec;
    const std::uintmax_t bytes = std::filesystem::file_size(io::toPath(path), ec);
    if (!ec && bytes > req.maxFileBytes) {
      failed[path] = baseName(path) + " is too large for a drone pad";
      return nullptr;
    }
    samples::DecodeResult r = samples::decodeFile(path, host);
    if (!r.ok() || r.pcm.frames() < 2) {
      failed[path] = "could not decode " + baseName(path);
      return nullptr;
    }
    const auto keep = static_cast<std::size_t>(std::llround(kPadMaxFileSec * r.pcm.sampleRate));
    if (r.pcm.frames() > keep)
      for (std::vector<float> &v : r.pcm.ch)
        if (v.size() > keep) v = std::vector<float>(v.begin(), v.begin() + static_cast<std::ptrdiff_t>(keep));
    Src &s = srcs[path];
    s.nch = std::min(2, r.pcm.channels);
    for (int c = 0; c < s.nch; ++c) {
      samples::resampleChannel(r.pcm.ch[c], r.pcm.sampleRate, sr, s.ch[c]);
      std::vector<float>().swap(r.pcm.ch[c]);  // the decoded copy goes before the next one is made (HALFMEM N3)
    }
    const float *p[2] = {s.ch[0].data(), s.nch > 1 ? s.ch[1].data() : nullptr};
    s.body = padBody(p, s.nch, s.ch[0].size(), sr);
    float peak = 0;
    for (int c = 0; c < s.nch; ++c)
      for (float v : s.ch[c]) peak = std::max(peak, std::fabs(v));
    s.silent = peak < 1e-5f;  // -100 dBFS
    out.maxSrcFrames = std::max(out.maxSrcFrames, s.ch[0].size());
    return &s;
  };
  // review M8: a sample that does not decode gives way to the next nearest that does, as the sampler's zone table
  // holds only the samples that decoded (sampler_service.cpp makeTable)
  // skeptic S8: each note is rendered as soon as its source is there, and a source goes once no later note can use
  // it (as its sample or an alternative): a key held at most one file at a time when its files are all different
  std::size_t held = 0;  // samples of the sources held now
  auto sizeOf = [](const Src &s) { return s.ch[0].size() + s.ch[1].size(); };
  auto laterUse = [&](std::size_t i, const std::string &key) {
    for (std::size_t j = i + 1; j < req.notes.size(); ++j) {
      const PadBakeNote &m = req.notes[j];
      if (m.path == key) return true;
      for (const PadSampleRef &a : m.alts)
        if (a.path == key) return true;
    }
    return false;
  };
  for (std::size_t i = 0; i < req.notes.size(); ++i) {
    const PadBakeNote &n = req.notes[i];
    if (padStale(req)) {
      out.parts.clear();
      out.error = "superseded";
      return out;
    }
    const std::size_t before = srcs.size();
    int sampleMidi = n.sampleMidi;
    const Src *src = nullptr;
    std::string key;
    if (!req.synthId.empty()) {
      sampleMidi = n.note;
      key = "synth|" + std::to_string(n.note);
      src = render(n.note);
      if (!src) {
        out.parts.clear();
        out.error = failed[key];
        return out;
      }
    } else {
      key = n.path;
      src = load(n.path);
      for (std::size_t k = 0; !src && k < n.alts.size(); ++k) {
        sampleMidi = n.alts[k].midi;
        key = n.alts[k].path;
        src = load(key);
      }
      if (!src) {
        out.parts.clear();
        out.error = failed.count(n.path) ? failed[n.path] : "could not decode " + baseName(n.path);
        return out;
      }
    }
    if (srcs.size() > before) {
      held += sizeOf(*src);
      out.peakSrcSamples = std::max(out.peakSrcSamples, held);
    }
    const Src &s = *src;
    const double r = js::pow(2, (n.note - sampleMidi) / 12.0);
    const double span = s.body.end > s.body.start + 1 ? static_cast<double>(s.body.end - s.body.start - 1) : 0;
    const double avail = std::floor(span / r);
    // DRONESPEED: the body as it plays at this speed (what the stretch can make of it)
    const double availOut =
        stretch ? static_cast<double>(padStretchOutputFrames(static_cast<std::size_t>(avail), speed, sr)) : avail;
    if (!(availOut >= 1.5 * kPadMinLoopSec * sr)) {
      out.parts.clear();
      out.error = s.silent ? "the samples are silent" : kPadTooShort;  // review M11
      return out;
    }
    PadPart part;
    part.note = n.note;
    part.bodyStartSec = static_cast<double>(s.body.start) / r / sr / speed;
    part.bodySec = availOut / sr;
    // review M3: only the longest loop and its seam are ever read (padLoopFrames: loopLen + xf <= this), so the note
    // is rendered that far and no further; a long body gives the same loop as before. DRONESPEED: that many frames
    // after the stretch, so (loop + seam) x speed of the body before it (more source above 1, less below)
    const std::size_t outLen =
        std::min(static_cast<std::size_t>(availOut), padPartFrames(sr, req.loopSec, req.seamSec));
    const std::size_t len =
        stretch ? std::min(static_cast<std::size_t>(avail), padStretchInputFrames(outLen, speed, sr)) : outLen;
    const double st = static_cast<double>(s.body.start);
    for (int c = 0; c < 2; ++c) {
      const std::vector<float> &in = s.ch[std::min(c, s.nch - 1)];
      part.ch[c].resize(len);
      // wa::BufferSource at playbackRate r: linear interpolation between neighbouring frames (pos + 1 < body.end)
      for (std::size_t k = 0; k < len; ++k) {
        const double pos = st + static_cast<double>(k) * r;
        const auto j = static_cast<std::size_t>(pos);
        const double f = pos - static_cast<double>(j);
        const double a = in[j], b = in[j + 1];
        part.ch[c][k] = static_cast<float>(a + (b - a) * f);
      }
    }
    if (stretch) {  // DRONESPEED: the motion at `speed`, the pitch kept (WSOLA, drone_stretch.cpp)
      std::vector<float> sv[2];
      PadStretchStats stats;
      if (!padStretch(part.ch, speed, sr, outLen, sv, [&req] { return padStale(req); }, &stats)) {
        out.parts.clear();
        out.error = "superseded";
        return out;
      }
      // review M1: the part at pitch and all the stretch holds (its output and work buffers)
      out.peakStretchSamples = std::max(out.peakStretchSamples, 2 * len + stats.heldSamples);
      for (int c = 0; c < 2; ++c) part.ch[c] = std::move(sv[c]);
      out.stretch.push_back(stats);
    }
    out.parts.push_back(std::move(part));
    if (!laterUse(i, key)) {  // skeptic S8: its last use (a synth note's render is its note's only)
      held -= sizeOf(s);
      srcs.erase(key);
    }
  }
  return out;
}

std::size_t padPartFrames(double sr, double loopSec, double seamSec) {
  // padLoopFrames: loopLen <= llround(loopSec sr), xf = llround(seamSec sr); their sum is at most this
  return static_cast<std::size_t>(std::ceil((loopSec + seamSec) * sr)) + 1;
}

void padLoopFrames(std::size_t avail, double sr, double loopSec, double seamSec, std::size_t &loopLen,
                   std::size_t &xf) {
  xf = static_cast<std::size_t>(std::llround(seamSec * sr));
  loopLen = std::min(static_cast<std::size_t>(std::llround(loopSec * sr)), avail);
  if (loopLen + xf > avail) loopLen = avail > xf ? avail - xf : 0;
  const auto minLoop = static_cast<std::size_t>(std::llround(kPadMinLoopSec * sr));
  if (loopLen < minLoop || xf * 2 > loopLen) {  // a short body: a third of it is the seam
    xf = avail / 3;
    loopLen = avail - xf;
  }
}

namespace {

/** Normalized correlation of x[0, w) with x[L, L + w) at full rate. */
double corrAt(const float *x, std::size_t w, std::size_t L, double e0) {
  double xy = 0, yy = 0;
  for (std::size_t i = 0; i < w; ++i) {
    xy += static_cast<double>(x[i]) * x[L + i];
    yy += static_cast<double>(x[L + i]) * x[L + i];
  }
  return e0 > 0 && yy > 0 ? xy / std::sqrt(e0 * yy) : 0;
}

struct FftBuf {
  float *p = nullptr;
  explicit FftBuf(std::size_t n) : p(static_cast<float *>(pffft_aligned_malloc(n * sizeof(float)))) {
    std::fill(p, p + n, 0.0f);
  }
  ~FftBuf() { pffft_aligned_free(p); }
  FftBuf(const FftBuf &) = delete;
  FftBuf &operator=(const FftBuf &) = delete;
};

}  // namespace

std::vector<PadLoopCandidate> padLoopCandidates(const float *x, std::size_t n, std::size_t xf, std::size_t lmin,
                                                std::size_t lmax, unsigned k) {
  std::vector<PadLoopCandidate> out;
  if (n <= xf || k == 0) return out;
  lmax = std::min(lmax, n - xf);
  lmin = std::min(lmin, lmax);
  double e0 = 0;
  for (std::size_t i = 0; i < xf; ++i) e0 += static_cast<double>(x[i]) * x[i];
  // coarse: the decimated (box-averaged) signal's normalized cross-correlation over every lag, by FFT
  const std::size_t D = kPadSearchDecim, wd = xf / D, l0 = (lmin + D - 1) / D, l1 = lmax / D;
  std::vector<std::size_t> cand;
  if (wd >= 8 && l1 > l0) {
    const std::size_t m = l1 - l0 + wd;  // d[l0, l1 + wd)
    std::size_t N = 32;
    while (N < m + wd) N <<= 1;
    std::vector<float> d(l1 + wd);
    for (std::size_t j = 0; j < d.size(); ++j) {
      float s = 0;
      for (std::size_t q = 0; q < D; ++q) s += x[j * D + q];
      d[j] = s / static_cast<float>(D);
    }
    FftBuf a(N), b(N), ab(N), work(N);
    for (std::size_t i = 0; i < m; ++i) a.p[i] = d[l0 + i];
    for (std::size_t i = 0; i < wd; ++i) b.p[i] = d[wd - 1 - i];  // the head, reversed: convolution = correlation
    PFFFT_Setup *fs = pffft_new_setup(static_cast<int>(N), PFFFT_REAL);
    pffft_transform(fs, a.p, a.p, work.p, PFFFT_FORWARD);
    pffft_transform(fs, b.p, b.p, work.p, PFFFT_FORWARD);
    pffft_zconvolve_accumulate(fs, a.p, b.p, ab.p, 1.0f / static_cast<float>(N));
    pffft_transform(fs, ab.p, ab.p, work.p, PFFFT_BACKWARD);
    pffft_destroy_setup(fs);
    double et = 0;
    for (std::size_t i = 0; i < wd; ++i) et += static_cast<double>(d[i]) * d[i];
    std::vector<double> pre(d.size() + 1, 0.0);  // prefix energy of d
    for (std::size_t j = 0; j < d.size(); ++j) pre[j + 1] = pre[j] + static_cast<double>(d[j]) * d[j];
    std::vector<double> r(l1 - l0 + 1);
    for (std::size_t L = l0; L <= l1; ++L) {
      const double el = pre[L + wd] - pre[L];
      r[L - l0] = et > 0 && el > 0 ? ab.p[(L - l0) + wd - 1] / std::sqrt(et * el) : 0;
    }
    std::vector<std::pair<double, std::size_t>> peaks;
    for (std::size_t i = 0; i < r.size(); ++i) {
      const bool peak = (i == 0 || r[i] >= r[i - 1]) && (i + 1 == r.size() || r[i] >= r[i + 1]);
      if (peak) peaks.push_back({r[i], (l0 + i) * D});
    }
    std::sort(peaks.begin(), peaks.end(), [](const auto &p, const auto &q) {
      return p.first != q.first ? p.first > q.first : p.second < q.second;
    });
    for (std::size_t i = 0; i < peaks.size() && cand.size() < k; ++i) cand.push_back(peaks[i].second);
  } else {
    for (std::size_t L = lmin; L <= lmax && cand.size() < k; L += std::max<std::size_t>(1, (lmax - lmin) / k))
      cand.push_back(L);
  }
  // refine each at full rate (the decimation's +-2 steps)
  for (std::size_t c : cand) {
    const std::size_t a = c > lmin + 2 * D ? c - 2 * D : lmin, b = std::min(lmax, c + 2 * D);
    PadLoopCandidate best{b, -2};
    for (std::size_t L = a; L <= b; ++L) {
      const double v = corrAt(x, xf, L, e0);
      if (v > best.corr || (v == best.corr && L < best.len)) best = {L, v};
    }
    if (std::none_of(out.begin(), out.end(), [&](const PadLoopCandidate &o) { return o.len == best.len; }))
      out.push_back(best);
  }
  std::stable_sort(out.begin(), out.end(),
                   [](const PadLoopCandidate &p, const PadLoopCandidate &q) { return p.corr > q.corr; });
  return out;
}

std::size_t padFindLoop(const float *x, std::size_t n, std::size_t xf, std::size_t lmin, std::size_t lmax,
                        double *corr) {
  const std::vector<PadLoopCandidate> c = padLoopCandidates(x, n, xf, lmin, lmax, 3);
  if (corr) *corr = c.empty() ? 0 : c[0].corr;
  return c.empty() ? n : c[0].len;
}

double padSeamErrorDb(const float *const *ch, int nch, std::size_t loopLen, std::size_t xf, double sr) {
  const std::size_t n = std::min(xf, loopLen / 2);
  const auto w = static_cast<std::size_t>(std::max(1.0, std::round(kPadBlockSec * sr)));
  double worst = 0;
  for (int c = 0; c < nch; ++c) {
    const float *head = ch[c], *tail = ch[c] + loopLen;
    const double rho = seamCorrelation(ch[c], 0, loopLen, n);
    const double step = n > 0 ? (js::kPi / 2) / static_cast<double>(n) : 0;
    for (std::size_t a = 0; a + w <= n; a += w) {
      // the window's sums; the fade gains taken at its centre (a 50 ms window moves x by ~3 degrees of a 1.5 s seam)
      double hh = 0, tt = 0, ht = 0;
      for (std::size_t i = a; i < a + w; ++i) {
        const double h = head[i], t = tail[i];
        hh += h * h;
        tt += t * t;
        ht += h * t;
      }
      const double x = (static_cast<double>(a) + 0.5 * static_cast<double>(w)) * step;
      const double si = std::sin(x), co = std::cos(x);
      const double py = (si * si * hh + co * co * tt + 2 * si * co * ht) / (1 + rho * 2 * si * co);
      const double pr = 0.5 * (hh + tt);
      if (!(pr > 0)) continue;
      const double e = 10 * std::log10(std::max(py, 1e-30) / pr);
      if (std::fabs(e) > std::fabs(worst)) worst = e;
    }
  }
  return worst;
}

PadLoopChoice padChooseLoop(const PadPart &part, double sr, double loopSec, double seamSec) {
  PadLoopChoice r;
  const std::size_t avail = part.ch[0].size();
  std::size_t lmax = 0;
  padLoopFrames(avail, sr, loopSec, seamSec, lmax, r.xf);
  // the search range: at least half the longest loop, so a source loop of up to half of it fits a whole number of
  // times (a loop-extended file repeats exactly every source loop), and no loop repeats sooner than that
  const auto minLoop = static_cast<std::size_t>(std::llround(kPadMinLoopSec * sr));
  const std::size_t lmin = std::min(lmax, std::max(minLoop, lmax / 2));
  std::vector<float> mono(avail);
  for (std::size_t i = 0; i < avail; ++i) mono[i] = 0.5f * (part.ch[0][i] + part.ch[1][i]);
  // the lengths the correlation ranks highest; of those, the one whose seam keeps the level best (a sustained tone
  // whose partials meet out of phase dips mid-seam however well the template correlates as a whole)
  const std::vector<PadLoopCandidate> cands =
      padLoopCandidates(mono.data(), avail, r.xf, lmin, lmax, kPadLoopCandidates);
  const float *chs[2] = {part.ch[0].data(), part.ch[1].data()};
  if (cands.empty()) {
    r.len = lmax;
    r.seamErrDb = padSeamErrorDb(chs, 2, r.len, r.xf, sr);
    return r;
  }
  std::vector<double> errs(cands.size(), 0.0);
  for (std::size_t i = 0; i < cands.size(); ++i)
    if (cands[i].corr >= cands[0].corr - kPadLoopCorrMargin) errs[i] = padSeamErrorDb(chs, 2, cands[i].len, r.xf, sr);
  const std::size_t k = padPickLoop(cands, errs);
  r.len = cands[k].len;
  r.corr = cands[k].corr;
  r.seamErrDb = errs[k];
  return r;
}

std::size_t padPickLoop(const std::vector<PadLoopCandidate> &cands, const std::vector<double> &errDb) {
  std::size_t k = 0;
  for (std::size_t i = 1; i < cands.size() && i < errDb.size(); ++i)
    if (cands[i].corr >= cands[0].corr - kPadLoopCorrMargin && std::fabs(errDb[i]) < std::fabs(errDb[k])) k = i;
  return k;
}

PadBakeResult bakePadLoop(const PadBakeRequest &req, const samples::HostDecodeFn &host) {
  const auto t0 = std::chrono::steady_clock::now();
  PadBakeResult res;
  PadParts pp = padParts(req, host);
  res.speed = padSpeedOf(req.speed);
  if (!pp.error.empty()) {
    res.error = pp.error;
    return res;
  }
  res.stretch = std::move(pp.stretch);
  res.peakStretchSamples = pp.peakStretchSamples;
  const double sr = req.sampleRate;
  double power = 0, peakSum = 0;
  std::vector<std::vector<float>> loops[2];
  for (PadPart &part : pp.parts) {
    if (padStale(req)) {  // review M9
      res.error = "superseded";
      return res;
    }
    const PadLoopChoice ch = padChooseLoop(part, sr, req.loopSec, req.seamSec);
    const std::size_t L = ch.len, xf = ch.xf;
    PadNoteLoop nl;
    nl.note = part.note;
    nl.corr = ch.corr;
    nl.seamErrDb = ch.seamErrDb;
    double peak = 0;
    for (int c = 0; c < 2; ++c) {
      std::vector<float> &v = part.ch[c];
      nl.rho[c] = seamCorrelation(v.data(), 0, L, std::min(xf, L / 2));
      makeSeamlessLoop(v.data(), 0, L, xf);
      // review M2: an exact-size copy (resize keeps the capacity: the loop would hold the whole part, unseen by
      // sb.bytes and by the int16 rule below)
      v = std::vector<float>(v.begin(), v.begin() + static_cast<std::ptrdiff_t>(L));
      for (float s : v) {
        power += static_cast<double>(s) * s / static_cast<double>(2 * L);
        peak = std::max(peak, static_cast<double>(std::fabs(s)));
      }
      loops[c].push_back(std::move(v));
    }
    peakSum += peak;
    nl.loopSec = static_cast<double>(L) / sr;
    nl.seamSec = static_cast<double>(std::min(xf, L / 2)) / sr;
    nl.bodyStartSec = part.bodyStartSec;
    nl.bodySec = part.bodySec;
    res.loops.push_back(nl);
  }
  // level match, the notes summed (their loops are uncorrelated over time: the powers add): the synth drone's RMS,
  // never past -1 dBFS were every note's peak to meet
  double g = power > 0 ? req.targetRms / std::sqrt(power) : 1;
  if (peakSum * g > kPadPeakMax) g = kPadPeakMax / peakSum;
  auto set = std::make_shared<AudioBuf>();
  std::uint64_t f32Bytes = 0;
  for (std::size_t k = 0; k < res.loops.size(); ++k) f32Bytes += loops[0][k].size() * 2 * sizeof(float);
  for (std::size_t k = 0; k < res.loops.size(); ++k) {
    auto part = std::make_shared<AudioBuf>();
    for (int c = 0; c < 2; ++c) {
      for (float &v : loops[c][k]) v = static_cast<float>(v * g);
      part->data[c] = std::move(loops[c][k]);
    }
    const float *chs[2] = {part->data[0].data(), part->data[1].data()};
    const SeamCheck sc = seamCheck(chs, 2, part->data[0].size());
    res.loops[k].seamDelta = sc.seamDelta;
    res.loops[k].bodyDelta = sc.bodyDelta;
    res.loops[k].seamOk = sc.ok;
    res.seamOk = res.seamOk && sc.ok;
    // HALFMEM: a key whose loops pass the pad threshold (float32) is kept int16, as a large pad file is
    if (req.int16MinBytes && f32Bytes >= req.int16MinBytes)
      part->sealInt16(sr);
    else
      part->seal(sr);
    set->sb.bytes += part->sb.bytes;
    set->parts.push_back(std::move(part));
  }
  set->sb.sampleRate = sr;
  res.gain = g;
  res.buffer = std::move(set);
  res.renderMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
  return res;
}

}  // namespace rig::drone
