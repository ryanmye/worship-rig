// ARP (D76): Easy Chord and the arpeggiator. See model/notefx.h.
#include "model/notefx.h"

#include <algorithm>
#include <cmath>

#include "click/click_service.h"
#include "model/model.h"
#include "model/perform.h"
#include "model/song.h"

namespace rig {
namespace {

constexpr int kMajor[7] = {0, 2, 4, 5, 7, 9, 11}, kMinor[7] = {0, 2, 3, 5, 7, 8, 10};
constexpr double kQuarters[] = {1, 0.5, 1.0 / 3, 0.25, 0.75};  // slots.<i>.arpRate: 1/4, 1/8, 1/8t, 1/16, 1/8d
constexpr double kEarly = 0.02;    // an event given for later is worked out this long before it
constexpr double kLate = 0.03;     // a step missed by more than this is left out, not played late
constexpr double kMinGate = 0.01;  // the shortest note

int mod12(int n) { return ((n % 12) + 12) % 12; }

/** Scale degree 0..6 of a pitch above the tonic; a pitch outside the scale: the degree below it. */
int degreeOf(int semis, const int *scale) {
  int d = 6;
  while (scale[d] > semis) --d;
  return d;
}

}  // namespace

// ---- Easy Chord ---------------------------------------------------------------------------------------------------

int NoteFx::chordRoot(int note, int keyPc, bool minor) {
  const int *scale = minor ? kMinor : kMajor;
  const int semis = mod12(note - std::max(0, keyPc));
  return note - semis + scale[degreeOf(semis, scale)];
}

int NoteFx::chordNotes(int note, int keyPc, bool minor, int kind, bool bass, int *out) {
  const int *scale = minor ? kMinor : kMajor;
  const int semis = mod12(note - std::max(0, keyPc)), tonic = note - semis;
  const int d = degreeOf(semis, scale);
  auto step = [&](int k) { return scale[(d + k) % 7]; };  // semitones above the tonic, any octave
  // the lowest note of that name at or above `from` (semitones from the tonic)
  auto up = [&](int s, int from) { return tonic + from + mod12(s - from); };
  // a second only a semitone above the root (the 3rd and 7th degree) would only sound wrong: a plain triad there
  const bool second = mod12(step(1) - step(0)) == 2;
  int t[3] = {up(step(0), -5), up(kind == kChordSus2 && second ? step(1) : step(2), -5), up(step(4), -5)};
  std::sort(t, t + 3);
  if (kind == kChordOpen) {
    t[1] += 12;
    std::swap(t[1], t[2]);
  }
  int n = 0;
  if (bass) out[n++] = up(step(0), -17);
  for (const int x : t) out[n++] = x;
  if (kind == kChordAdd9 && second) out[n++] = up(step(1), 5);  // on top, clear of the third
  return n;
}

// ---- keys ---------------------------------------------------------------------------------------------------------

void NoteFx::at(double t, std::function<void(double)> fn) {
  if (t > m_.now() + kEarly) m_.sink().at(t - kEarly, [f = std::move(fn), t](double) { f(t); });
  else fn(t);
}

const SlotPatch *NoteFx::cfg(std::uint32_t ch) const { return p_.cfgOf(ch); }

std::uint32_t NoteFx::keyDown(const Channel &ch, const SlotPatch &c, int phys, int vel, double v01, double t) {
  const Key key{++nextKey_, phys, phys + m_.song().transpose, 12 * c.octave + c.transpose,
              m_.song().keyPc, m_.song().keyMinor, vel, v01};
  at(t, [this, id = ch.id, key](double tt) { addKey(id, key, tt); });
  return key.id;
}

void NoteFx::addKey(std::uint32_t ch, Key k, double t) {
  const SlotPatch *c = cfg(ch);
  if (!c) return;
  Line &L = lines_[ch];
  // the first key after all were let go starts over: what only the pedal held goes. So a pedal carries a pattern or a
  // chord to the next one and never piles them up
  const bool fresh = std::none_of(L.keys.begin(), L.keys.end(), [](const Key &x) { return x.down; });
  L.keys.erase(std::remove_if(L.keys.begin(), L.keys.end(),
                              [&](const Key &x) { return !x.down && (fresh || x.phys == k.phys); }),
               L.keys.end());
  L.keys.push_back(k);
  if (c->arp == kArpOff) sound(ch, L, *c, t);
  else if (L.running) requeue(ch, L, t, fresh || c->chord != kChordOff, false);
  else start(ch, L, *c, t);
}

void NoteFx::keyPedal(std::uint32_t ch, std::uint32_t id, double t) {
  at(t, [this, ch, id](double) {
    auto it = lines_.find(ch);
    if (it == lines_.end()) return;
    for (Key &k : it->second.keys)
      if (k.id == id) k.down = false;
  });
}

void NoteFx::keyUp(std::uint32_t ch, std::uint32_t id, double t, double fade) {
  at(t, [this, ch, id, fade](double tt) {
    auto it = lines_.find(ch);
    if (it == lines_.end()) return;
    Line &L = it->second;
    auto k = std::find_if(L.keys.begin(), L.keys.end(), [id](const Key &x) { return x.id == id; });
    if (k == L.keys.end()) return;  // a new chord has taken its place
    const Key *was = source(L);
    const bool played = was && was->id == id;
    L.keys.erase(k);
    const SlotPatch *c = cfg(ch);
    release(ch, L, id, tt, fade);
    if (L.keys.empty() || !c) {
      if (L.running) stop(ch, L, tt);
      if (L.voices.empty()) lines_.erase(it);
      return;
    }
    if (L.running) requeue(ch, L, tt, played && c->chord != kChordOff, false);
    else if (L.voices.empty() && takes(*c)) sound(ch, L, *c, tt);  // back to the chord of a key still held
  });
}

const NoteFx::Key *NoteFx::source(const Line &L) {
  for (auto k = L.keys.rbegin(); k != L.keys.rend(); ++k)
    if (k->down) return &*k;
  return L.keys.empty() ? nullptr : &L.keys.back();
}

/** What the held keys give, in the order they were pressed (a chord: from the bottom up). */
std::vector<NoteFx::Tone> NoteFx::tones(const Line &L, const SlotPatch &c) const {
  std::vector<Tone> out;
  auto add = [&](int sn, const Key &k) {
    if (sn < 0 || sn > 127) return;
    if (std::none_of(out.begin(), out.end(), [sn](const Tone &x) { return x.sn == sn; })) out.push_back({sn, &k});
  };
  const Key *one = nullptr;
  if (c.chord != kChordOff) {
    if ((one = source(L))) {
      int n[5];
      const int count = chordNotes(one->note, one->keyPc, one->minor, c.chord, c.chordBass, n);
      for (int i = 0; i < count; ++i) add(n[i] + one->shift, *one);
    }
    return out;
  }
  if (c.mono != 0) {  // Mono: the lowest or highest key alone (over the octaves: a bass line's octave jumps)
    for (const Key &k : L.keys)
      if (!one || (c.mono == 2 ? k.phys > one->phys : k.phys < one->phys)) one = &k;
    if (one) add(one->note + one->shift, *one);
    return out;
  }
  for (const Key &k : L.keys) add(k.note + k.shift, k);
  return out;
}

// ---- sustained notes (Easy Chord alone; keys still held when the arpeggiator is turned off) -------------------------

void NoteFx::sound(std::uint32_t ch, Line &L, const SlotPatch &c, double t) {
  const Channel *C = m_.songGraph().channelById(ch);
  const UnitSlot u = m_.songGraph().instUnitOf(ch);
  if (!C || u == UnitSlot::Count) return;
  const std::vector<Tone> want = tones(L, c);
  const std::vector<Voice> had = std::move(L.voices);
  L.voices.clear();
  const double fade = Perform::fadeIn(*C, c, NAN);
  for (const Voice &v : had) {
    if (std::any_of(want.begin(), want.end(), [&](const Tone &x) { return x.sn == v.sn; })) {
      // a note both chords have is struck again as a re-struck pedaled note is (Perform::startSlot): it crosses over
      const double leave = std::max(0.25, fade);
      p_.sendFade(u, v.sn, t, leave);
      if (C->retire < 0) p_.restruck_.push_back({ch, v.sn, t, t + leave});
    } else {
      p_.sendOff(ch, v.sn, t);
    }
  }
  for (const Tone &x : want) {
    if (C->retire < 0) p_.restrikeCap(C->slot, ch, x.sn, t);
    p_.sendNote(Op::NoteOn, u, x.sn, x.key->v01, t, x.key->vel, fade);
    L.voices.push_back({x.sn, x.key->id});
  }
}

void NoteFx::release(std::uint32_t ch, Line &L, std::uint32_t key, double t, double fade) {
  for (std::size_t i = 0; i < L.voices.size();) {
    if (key && L.voices[i].key != key) {
      ++i;
      continue;
    }
    if (fade > 0) p_.sendFade(m_.songGraph().instUnitOf(ch), L.voices[i].sn, t, fade);
    else p_.sendOff(ch, L.voices[i].sn, t);
    L.voices.erase(L.voices.begin() + static_cast<std::ptrdiff_t>(i));
  }
}

// ---- the grid -----------------------------------------------------------------------------------------------------

double NoteFx::songSpb() const {
  const double bpm = m_.song().tempo;
  return 60 / (bpm > 0 ? bpm : kNoTempo);
}

double NoteFx::stepSec(int rate) const { return kQuarters[rate] / beats_.quarters * beats_.spb; }

double NoteFx::nextStep(int rate, double after) {
  const click::ClickGrid *g = nullptr;
  if (auto *cs = dynamic_cast<ClickServiceImpl *>(m_.service<ClickService>())) g = cs->metronome().grid();
  const std::size_t n = g ? g->segments().size() : 1;
  for (std::size_t i = 0;; ++i) {
    if (g) {
      const click::ClickGrid::Segment &s = g->segments()[i];
      beats_ = {s.t0, s.beat0, s.spb, s.bar0, s.meter.ppb / click::kMidiPpq};
    }
    const double end = i + 1 < n ? g->segments()[i + 1].t0 : INFINITY;
    if (after >= end) continue;
    const double x = g ? std::max(after, beats_.t0) : after;
    const double step = kQuarters[rate] / beats_.quarters;
    const double k = std::ceil((beats_.beat0 + (x - beats_.t0) / beats_.spb - beats_.bar0) / step - 1e-6);
    const double t = beats_.t0 + (beats_.bar0 + k * step - beats_.beat0) * beats_.spb;
    if (t < end - 1e-6 || i + 1 >= n) return t;
  }
}

void NoteFx::clockChanged(double when) {
  // the grid without the click goes on from the beat it has reached; the click's own changes at its next free beat
  const double t = std::max(when, m_.now()), spb = songSpb(), quarters = m_.song().sigDen == 8 ? 1.5 : 1;
  if (spb != beats_.spb || quarters != beats_.quarters) {
    const double beat = beats_.beat0 + (t - beats_.t0) / beats_.spb;
    beats_ = {t, beat, spb, quarters != beats_.quarters ? beat : beats_.bar0, quarters};
  }
  for (auto &[ch, L] : lines_)
    if (L.running) requeue(ch, L, t, false, true);
}

// ---- steps --------------------------------------------------------------------------------------------------------

std::int64_t NoteFx::frameAt(double t) const {
  const TimeBase tb = m_.sink().timeBase();
  return std::max(tb.frame, static_cast<std::int64_t>(std::llround(t * tb.sampleRate)));
}

void NoteFx::post(std::uint32_t ch, Command c, std::int64_t frame) {
  // as Perform::sendOff: until the frame a song change moves the instrument at, it is still in its slot
  const SongGraph &sg = m_.songGraph();
  const Channel *C = sg.channelById(ch);
  const UnitSlot u = sg.instUnitOf(ch);
  if (!C || u == UnitSlot::Count) return;
  c.frame = frame;
  if (C->retire >= 0 && sg.occupantFrame(u) > frame) {
    c.target = static_cast<std::uint32_t>(instSlot(static_cast<std::size_t>(C->slot)));
    m_.sink().send(c);
    return;
  }
  c.target = static_cast<std::uint32_t>(u);
  p_.send(c);
}

void NoteFx::cut(std::uint32_t ch, double t, bool end) {
  Command c{};
  c.op = Op::StepCut;
  c.aux = end ? 1 : 0;
  c.f.a = static_cast<double>(stepId_);  // not the steps sent again after it
  post(ch, c, frameAt(t));
}

void NoteFx::start(std::uint32_t ch, Line &L, const SlotPatch &c, double t) {
  bool grid = false;  // a grid is there to join: the click's, or another slot's
  if (auto *cs = dynamic_cast<ClickServiceImpl *>(m_.service<ClickService>())) grid = cs->metronome().running();
  for (const auto &[id, o] : lines_) grid = grid || (id != ch && o.running);
  // the rest of a chord comes a few ms after its first key; the first step waits for it (Easy Chord has one key)
  double at = t + (c.chord != kChordOff ? 0 : kGather);
  if (grid) {
    const double s = nextStep(c.arpRate, t);
    if (s - t <= kSnap) at = s;
  } else {
    beats_ = {at, 0, songSpb(), 0, m_.song().sigDen == 8 ? 1.5 : 1};  // the first key is beat one
  }
  L.running = true;
  L.pos = 0;
  L.next = at;
  L.lastOn = -1e300;
  L.sent.clear();
  pump(ch);
}

void NoteFx::stop(std::uint32_t ch, Line &L, double t) {
  cut(ch, t, true);
  L.running = false;
  L.sent.clear();
  L.gen = ++gen_;
}

void NoteFx::requeue(std::uint32_t ch, Line &L, double t, bool restart, bool regrid) {
  const SlotPatch *c = cfg(ch);
  if (!c) return;
  cut(ch, t, false);
  const std::int64_t f = frameAt(t);
  while (!L.sent.empty() && frameAt(L.sent.back().t) > f) {  // the cut comes after the notes of its own frame
    L.next = L.sent.back().t;
    L.pos = L.sent.back().pos;
    L.sent.pop_back();
  }
  L.lastOn = L.sent.empty() ? -1e300 : L.sent.back().t;
  if (restart) L.pos = 0;
  // on the grid as it is now, and never two steps closer than half a step
  if (regrid) L.next = nextStep(c->arpRate, std::max(t, L.lastOn + 0.5 * stepSec(c->arpRate)));
  pump(ch);
}

void NoteFx::pump(std::uint32_t ch) {
  auto it = lines_.find(ch);
  const SlotPatch *c = cfg(ch);
  if (it == lines_.end() || !c || !it->second.running) return;
  Line &L = it->second;
  const std::uint32_t gen = L.gen = ++gen_;
  ++pumps_;
  const double now = m_.now();
  while (L.sent.size() > 1 && L.sent[1].t < now) L.sent.pop_front();  // the last one played stays (lastOn)
  if (L.next < now - kLate) L.next = nextStep(c->arpRate, now);
  // a timer runs at the quantum it falls in, give or take a rounding error: a step within one quantum of the horizon
  // goes now, and the next look is never at this quantum again (it would be due at once, for ever)
  const double quantum = 128 / m_.sink().timeBase().sampleRate;
  while (L.next <= now + kAhead + quantum) {
    const double half = L.next + 0.5 * stepSec(c->arpRate);
    const double until = nextStep(c->arpRate, half);
    sendStep(ch, L, *c, until);
    L.next = std::max(until, L.next + 0.005);
  }
  m_.sink().at(std::max(L.next - kAhead, now + quantum), [this, ch, gen](double) {
    auto l = lines_.find(ch);
    if (l != lines_.end() && l->second.gen == gen) pump(ch);
  });
}

void NoteFx::sendStep(std::uint32_t ch, Line &L, const SlotPatch &c, double until) {
  const std::vector<Tone> base = tones(L, c);
  std::vector<Tone> seq;
  std::vector<Tone> one = base;
  if (c.arp != kArpPlayed)
    std::sort(one.begin(), one.end(), [](const Tone &a, const Tone &b) { return a.sn < b.sn; });
  for (int o = 0; o < c.arpOctaves; ++o)
    for (const Tone &x : one)
      if (x.sn + 12 * o <= 127) seq.push_back({x.sn + 12 * o, x.key});
  const std::int64_t f = frameAt(L.next);
  L.sent.push_back({L.next, L.pos});
  L.lastOn = L.next;
  if (seq.empty()) {
    ++L.pos;
    return;
  }
  const std::uint64_t n = seq.size();
  std::uint64_t i = L.pos % n;
  switch (c.arp) {
    case kArpDown:
      i = n - 1 - i;
      break;
    case kArpUpDown:  // the ends once
      if (n > 1) {
        i = L.pos % (2 * n - 2);
        if (i >= n) i = 2 * n - 2 - i;
      }
      break;
    case kArpRandom: {  // never the same note twice in a row
      const bool again = n > 1 && L.lastRandom >= 0 && static_cast<std::uint64_t>(L.lastRandom) < n;
      i = std::min<std::uint64_t>(static_cast<std::uint64_t>(rng_.next() * static_cast<double>(again ? n - 1 : n)),
                                  n - 1);
      if (again && i >= static_cast<std::uint64_t>(L.lastRandom)) ++i;
      L.lastRandom = static_cast<int>(i);
      break;
    }
    default:
      break;
  }
  ++L.pos;
  const Tone x = seq[static_cast<std::size_t>(i)];
  const Channel *C = m_.songGraph().channelById(ch);
  if (!C) return;
  const double fade = Perform::fadeIn(*C, c, NAN);
  Command on{};
  on.op = Op::NoteOn;
  on.sub = static_cast<std::uint16_t>(kNoteStep | (fade > 0 ? kNoteFade : 0));
  on.aux = static_cast<std::uint32_t>(x.sn) | (static_cast<std::uint32_t>(std::clamp(x.key->vel, 0, 127)) << 8);
  on.f.c = x.key->v01 > 0 ? x.key->v01 : 1e-30;  // as Perform::sendNote
  on.f.d = fade;
  on.f.e = static_cast<double>(++stepId_);
  post(ch, on, f);
  Command off{};
  off.op = Op::NoteOff;
  off.sub = kNoteStep;
  off.aux = on.aux & 0xff;
  off.f.e = on.f.e;
  post(ch, off, std::max(f + 1, frameAt(L.next + std::max(kMinGate, c.arpLength * (until - L.next)))));
}

// ---- changes under held keys --------------------------------------------------------------------------------------

void NoteFx::slotChanged(int slot, double when) {
  for (auto &[ch, L] : lines_) {
    const Channel *C = m_.songGraph().channelById(ch);
    const SlotPatch *c = cfg(ch);
    if (!C || !c || C->retire >= 0 || (slot >= 0 && C->slot != slot) || L.keys.empty()) continue;
    const double t = std::max(when, m_.now());
    if (c->arp != kArpOff && L.running) {
      requeue(ch, L, t, false, true);
    } else if (c->arp != kArpOff) {
      release(ch, L, 0, t, 0);
      start(ch, L, *c, t);
    } else if (L.running) {  // off: the keys still down go on as notes held
      stop(ch, L, t);
      sound(ch, L, *c, t);
    }
  }
}

void NoteFx::clear(double t) {
  at(t, [this](double tt) {
    if (lines_.empty()) return;
    for (auto &[ch, L] : lines_)
      if (L.running) stop(ch, L, tt);
    lines_.clear();
  });
}

}  // namespace rig
