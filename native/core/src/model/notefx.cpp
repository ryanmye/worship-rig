// ARP (D76): Easy Chord and the arpeggiator. See model/notefx.h.
#include "model/notefx.h"

#include <algorithm>
#include <bit>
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

// SEQ (D106): what a step's strength (1..99) does to the key's velocity and to its level; 80 changes nothing
double strengthTouch(int s) { return 0.4 + 0.0075 * s; }
double strengthDb(int s) { return 0.08 * (s - 80); }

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

double NoteFx::chordGain(int notes) { return notes > 1 ? 0.96 / std::sqrt(static_cast<double>(notes)) : 1; }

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
  k.at = t;
  L.keys.push_back(k);
  if (c->arp == kArpOff) sound(ch, L, *c, t);
  else if (L.running) requeue(ch, L, t, fresh || c->chord != kChordOff || (c->arp == kArpPiano && turns(L, *c, t)), false);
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
    if (c && c->keyNote && !L.keys.empty())  // SEQ (D106): the key note goes with the last key
      for (Voice &v : L.voices) v.key = source(L)->id;
    release(ch, L, id, tt, fade);
    if (L.keys.empty() || !c) {
      if (L.running) stop(ch, L, tt, c == nullptr || (c->arpFeel <= 0 && c->arp != kArpPiano));  // else the hand lifts: kRing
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
  if (c.keyNote && (one = source(L)) && one->keyPc >= 0) {  // SEQ (D106); a song without a key: its lowest key
    add(kKeyNoteBase + one->keyPc + one->shift, *one);
    return out;
  }
  one = nullptr;
  if (c.chord != kChordOff && !c.keyNote) {
    if ((one = source(L))) {
      int n[5];
      const int count = chordNotes(one->note, one->keyPc, one->minor, c.chord, c.chordBass, n);
      for (int i = 0; i < count; ++i) add(n[i] + one->shift, *one);
    }
    return out;
  }
  if (c.mono != 0 || c.keyNote) {  // Mono: the lowest or highest key alone (over the octaves: a bass line's octave jumps)
    for (const Key &k : L.keys)
      if (!one || (c.mono == 2 && !c.keyNote ? k.phys > one->phys : k.phys < one->phys)) one = &k;
    if (one) add(one->note + one->shift, *one);
    return out;
  }
  for (const Key &k : L.keys) add(k.note + k.shift, k);
  return out;
}

bool NoteFx::turns(const Line &L, const SlotPatch &c, double t) const {
  if (std::count_if(L.keys.begin(), L.keys.end(), [t](const Key &k) { return k.down && k.at >= t - kTogether; }) > 1)
    return true;
  std::vector<int> sn;
  for (const Tone &x : hand(L, c, t)) sn.push_back(x.sn);
  int root = 0;
  return pianoChord(sn.data(), static_cast<int>(sn.size()), root) >= 2 && root != L.mind.root;
}

std::vector<NoteFx::Tone> NoteFx::hand(const Line &L, const SlotPatch &c, double t) const {
  std::vector<Tone> all = tones(L, c);
  if (all.empty() || c.chord != kChordOff || c.mono != 0 || c.keyNote) return all;
  const double newest = L.keys.back().at;
  double from = newest;
  for (const Key &k : L.keys)
    if (k.at >= newest - kTogether) from = std::min(from, k.at);
  std::vector<Tone> now, old;
  int low = 999;
  for (const Tone &x : all)
    if (x.key->at >= from) now.push_back(x), low = std::min(low, x.sn);
  for (const Tone &x : all)
    if (x.key->at < from && x.key->down) (t >= from + 0.25 || x.sn <= low - 7 ? now : old).push_back(x);
  // an older key still down is a finger that stays or one that is leaving: whichever makes the plainer chord
  std::vector<Tone> best = now;
  int score = -1;
  const std::size_t n = std::min<std::size_t>(old.size(), 5);
  for (std::size_t few = 0; few <= n; ++few)
    for (unsigned set = 0; set < 1u << n; ++set) {
      if (static_cast<std::size_t>(std::popcount(set)) != few) continue;
      std::vector<Tone> with = now;
      for (std::size_t i = 0; i < n; ++i)
        if (set >> i & 1u) with.push_back(old[i]);
      std::vector<int> sn;
      for (const Tone &x : with) sn.push_back(x.sn);
      int root = 0;
      const int fit = pianoChord(sn.data(), static_cast<int>(sn.size()), root);
      if (fit > score) score = fit, best = with;
    }
  return best;
}

// ---- sustained notes (Easy Chord alone; keys still held when the arpeggiator is turned off) -------------------------

void NoteFx::sound(std::uint32_t ch, Line &L, const SlotPatch &c, double t) {
  const Channel *C = m_.songGraph().channelById(ch);
  const UnitSlot u = m_.songGraph().instUnitOf(ch);
  if (!C || u == UnitSlot::Count) return;
  const std::vector<Tone> want = tones(L, c);
  const std::vector<Voice> had = std::move(L.voices);
  L.voices.clear();
  if (c.keyNote && want.size() == 1 && had.size() == 1 && had[0].sn == want[0].sn) {  // SEQ (D106): it goes on
    L.voices.push_back({had[0].sn, want[0].key->id});
    return;
  }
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
    p_.sendNote(Op::NoteOn, u, x.sn, x.key->v01, t, x.key->vel, fade, false, false, -1,
                c.chord != kChordOff && !c.keyNote ? chordGain(static_cast<int>(want.size())) : 1);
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
      beats_ = {s.t0, s.beat0, s.spb, s.bar0, s.meter.ppb / click::kMidiPpq, s.meter.beats};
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
  const double t = std::max(when, m_.now());
  Beats now = freeBeats(t);
  if (now.spb != beats_.spb || now.quarters != beats_.quarters || now.bar != beats_.bar) {
    now.beat0 = beats_.beat0 + (t - beats_.t0) / beats_.spb;
    now.bar0 = now.quarters != beats_.quarters ? now.beat0 : beats_.bar0;
    beats_ = now;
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
    if (!p_.tapMidi(c, ch)) m_.sink().send(c);  // MIDIOUT (D103)
    return;
  }
  c.target = static_cast<std::uint32_t>(u);
  p_.send(c);
}

void NoteFx::cut(std::uint32_t ch, double t, bool end, double ring) {
  Command c{};
  c.op = Op::StepCut;
  c.aux = end ? 1 : ring > 0 ? 2 : 0;
  c.f.b = std::round(ring * m_.sink().timeBase().sampleRate);
  c.f.a = static_cast<double>(stepId_);  // not the steps sent again after it
  post(ch, c, frameAt(t));
}

NoteFx::Beats NoteFx::freeBeats(double t0) const {
  const SongState &s = m_.song();
  const bool eighths = s.sigDen == 8;
  return {t0, 0, songSpb(), 0, eighths ? 1.5 : 1, eighths ? s.sigNum / 3.0 : static_cast<double>(s.sigNum)};
}

void NoteFx::start(std::uint32_t ch, Line &L, const SlotPatch &c, double t) {
  bool grid = false;  // a grid is there to join: the click's, or another slot's
  if (auto *cs = dynamic_cast<ClickServiceImpl *>(m_.service<ClickService>())) grid = cs->metronome().running();
  for (const auto &[id, o] : lines_) grid = grid || (id != ch && o.running);
  // the rest of a chord comes a few ms after its first key; the first step waits for it (Easy Chord has one key)
  double at = t + (c.chord != kChordOff ? 0 : kGather);
  L.again = 0;
  if (grid) {
    const double s = nextStep(c.arpRate, t);
    if (s - t <= kSnap) {
      at = s;
    } else if (c.arp == kArpSteps) {  // SEQ (D106): into the pattern where it is
      const double step = stepSec(c.arpRate), was = nextStep(c.arpRate, t - step + 1e-4);
      const double left = was <= t ? patternNote(c, was) - (t - was) : 0;
      if (left > 0.25 || (left > 0.03 && t - was < std::min(kFollow, 0.5 * step))) {
        L.again = at;  // a hand a moment late, or a note that goes on for a while: now
        at = was;
      } else {
        at = s;
      }
    }
  } else {
    beats_ = freeBeats(at);  // the first key is beat one
  }
  L.running = true;
  L.pos = 0;
  L.next = at;
  L.lastOn = -1e300;
  L.sent.clear();
  L.last = -1;
  L.serial = 0;
  L.seed = 0x41525021u + 7919u * ++lines0_;
  L.fresh = true;
  const Channel *C = m_.songGraph().channelById(ch);
  const Touch *was = C ? &touched_[C->slot] : nullptr;
  L.touch = was && t - was->at < 2 ? was->level : 0;  // 0: the first step's own
  L.mind = was && t - was->at < 6 ? was->mind : PianoMind{};
  L.figure.reset();
  L.rings.clear();
  pump(ch);
}

void NoteFx::stop(std::uint32_t ch, Line &L, double t, bool end) {
  cut(ch, t, end, kRing);
  L.running = false;
  L.rings.clear();
  L.sent.clear();
  L.gen = ++gen_;
}

void NoteFx::requeue(std::uint32_t ch, Line &L, double t, bool restart, bool regrid) {
  const SlotPatch *c = cfg(ch);
  if (!c) return;
  cut(ch, t, false);
  const std::int64_t f = frameAt(t);
  bool popped = false;
  double was = 0;  // when the first step taken back would have sounded
  while (!L.sent.empty() && frameAt(L.sent.back().t) > f) {  // the cut comes after the notes of its own frame
    const Step &x = L.sent.back();
    was = x.t;
    L.next = x.grid;
    L.pos = x.pos;
    L.serial = x.serial;
    L.last = x.last;
    L.touch = x.touch;
    L.fresh = x.fresh;
    L.mind = x.mind;
    L.figure = x.figure;
    L.figure0 = x.figure0;
    L.sent.pop_back();
    popped = true;
  }
  L.lastOn = L.sent.empty() ? -1e300 : L.sent.back().grid;
  if (restart && c->arp != kArpSteps) {  // (a pattern goes on where it is: follow)
    L.pos = 0;
    L.fresh = true;
  }
  // on the grid as it is now, and never two steps closer than half a step
  L.again = 0;
  if (c->arp == kArpSteps) {  // SEQ (D106)
    if (popped && !regrid && L.next < t) L.again = std::max(was, t);  // a swung or late step: still at its time
    // a chord struck finger by finger, some of it taken back above: the rest of the step that has begun
    std::vector<Ring> begun;
    for (const Ring &r : L.rings) {
      if (frameAt(r.on) <= f) begun.push_back(r);
      else if (r.grid <= L.lastOn) {
        sendOne(ch, r.sn, r.key, r.v, r.gain, *c, r.on, r.off);
        begun.push_back(r);
        begun.back().id = static_cast<double>(stepId_);
      }
    }
    L.rings = std::move(begun);
    if (!regrid && !L.rings.empty()) {
      const std::uint32_t turn = L.turn = ++gen_;
      m_.sink().at(t + kSettle, [this, ch, turn](double tt) {
        auto l = lines_.find(ch);
        const SlotPatch *now = cfg(ch);
        if (l != lines_.end() && now && l->second.turn == turn && l->second.running && now->arp == kArpSteps)
          follow(ch, l->second, *now, tt);
      });
    }
  } else if (restart && !regrid && c->arp == kArpPiano) {
    // a hand that comes a moment after the beat: its chord is that beat's, now, not the next step's
    const double soon = t + (c->chord != kChordOff ? 0 : kGather);  // the rest of its fingers
    const bool same = popped && L.next < soon;
    if (same || (t >= L.lastOn && t - L.lastOn < std::min(0.12, 0.35 * stepSec(c->arpRate)))) {
      if (!same) L.next = L.lastOn;
      L.again = soon;
    }
  } else if (!regrid && c->arp == kArpPiano && popped && c->chord == kChordOff && L.next < t + kGather) {
    L.again = t + kGather;  // a key just before a step may be the first of a new chord: the step waits for it
  }
  if (regrid) L.next = nextStep(c->arpRate, std::max(t, L.lastOn + 0.5 * stepSec(c->arpRate)));
  if (regrid && !L.rings.empty()) retime(ch, L, *c, t);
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
  if (L.next < now - kLate && !(L.again > 0)) L.next = nextStep(c->arpRate, now);
  // a timer runs at the quantum it falls in, give or take a rounding error: a step within one quantum of the horizon
  // goes now, and the next look is never at this quantum again (it would be due at once, for ever)
  const double quantum = 128 / m_.sink().timeBase().sampleRate;
  while (L.next <= now + kAhead + quantum) {
    nextStep(c->arpRate, L.next - 1e-4);  // beats_ = the stretch the step lies in
    const Place at = placeOf(L.next);
    const double until = nextStep(c->arpRate, L.next + 0.5 * stepSec(c->arpRate));
    sendStep(ch, L, *c, at, until);
    L.next = std::max(until, L.next + 0.005);
  }
  m_.sink().at(std::max(L.next - kAhead, now + quantum), [this, ch, gen](double) {
    auto l = lines_.find(ch);
    if (l != lines_.end() && l->second.gen == gen) pump(ch);
  });
}

NoteFx::Place NoteFx::placeOf(double t) const {
  constexpr double e = 1e-3;
  const double b = beats_.beat0 + (t - beats_.t0) / beats_.spb - beats_.bar0;
  double in = b - std::floor(b / beats_.bar + e / beats_.bar) * beats_.bar;
  if (in < 0) in = 0;
  const bool beat = std::fabs(in - std::round(in)) < e;
  return {in < e, beat && std::fabs(in - beats_.bar / 2) < e, beat, in};
}

void NoteFx::sendOne(std::uint32_t ch, int sn, const Key &k, double v01, double gain, const SlotPatch &c, double on,
                     double off) {
  const Channel *C = m_.songGraph().channelById(ch);
  if (!C) return;
  const double fade = Perform::fadeIn(*C, c, NAN);
  const std::int64_t f = frameAt(on);
  Command x{};
  x.op = Op::NoteOn;
  x.sub = static_cast<std::uint16_t>(kNoteStep | (fade > 0 ? kNoteFade : 0) | (gain != 1 ? kNoteGain : 0));
  const int vel = v01 == k.v01 ? k.vel : static_cast<int>(std::lround(k.vel * v01 / std::max(1e-6, k.v01)));
  x.aux = static_cast<std::uint32_t>(sn) | (static_cast<std::uint32_t>(std::clamp(vel, 1, 127)) << 8);
  x.f.a = gain;
  x.f.c = v01 > 0 ? v01 : 1e-30;  // as Perform::sendNote
  x.f.d = fade;
  x.f.e = static_cast<double>(++stepId_);
  post(ch, x, f);
  Command y{};
  y.op = Op::NoteOff;
  y.sub = kNoteStep;
  y.aux = x.aux & 0xff;
  y.f.e = x.f.e;
  post(ch, y, std::max(f + 1, frameAt(off)));
}

void NoteFx::sendPiano(std::uint32_t ch, Line &L, const SlotPatch &c, const std::vector<Tone> &tones, const Place &at,
                       double until, Step &s) {
  const double grid = L.next, step = until - grid, unit = stepSec(c.arpRate), k = 2 * std::clamp(c.arpFeel, 0.0, 1.0);
  const bool first = L.fresh, now = L.again > 0;
  double want = 0;
  for (const Tone &x : tones) want += x.key->v01 / static_cast<double>(tones.size());
  if (!(L.touch > 0)) L.touch = want;
  L.touch += (want - L.touch) * (first ? 0.7 : 0.2);
  // a figure fills a bar, or half of one written in small steps; a new chord starts a new one where it comes
  const double perBar = beats_.bar * beats_.quarters / kQuarters[c.arpRate], here = perBar * at.inBar / beats_.bar;
  const double span = perBar > 9 ? perBar / 2 : perBar;
  const double into = here - span * std::floor((here + 1e-3) / span);
  double place = L.figure ? std::round((grid - L.figure0) / unit) : 0, wait = 0;
  if (first || !L.figure || into < 1e-2 || place > 8.5) {
    std::vector<int> sn;
    for (const Tone &x : tones) sn.push_back(x.sn);
    PianoAsk ask;
    ask.tones = sn.data();
    ask.count = static_cast<int>(sn.size());
    ask.steps = std::max(1, static_cast<int>(std::ceil(span - into - 1e-3)));
    ask.octaves = c.arpOctaves;
    ask.force = L.touch;
    ask.feel = k / 2;
    ask.brisk = unit < 0.24;
    ask.keyPc = tones.front().key->keyPc;
    ask.minor = tones.front().key->minor;
    ask.seed = 0x5049414eu;
    if (first) L.mind.held = 0;
    // a bar on the same chord begins a moment late: a hand that is late with the next one is still in time
    if (!first && k > 0 && at.down) wait = 0.025;
    L.figure = std::make_shared<const PianoFigure>(pianoFigure(ask, L.mind));
    L.figure0 = grid;
    place = 0;
  }
  const double start = now ? L.again : grid + wait;
  s.t = start;
  L.sent.push_back(s);
  bool keep = false;
  if (first && stepId_) {  // the pedal comes up with the new chord and takes it
    Command e{};
    e.op = Op::StepCut;
    e.aux = 1;
    e.f.a = static_cast<double>(stepId_);
    // the same bass, struck a moment ago for the old chord: it is this chord's as well
    if (now && start - L.lowAt < 0.08 && L.figure->notes[0].sn == L.low) e.f.c = L.low + 1;
    keep = e.f.c > 0;
    post(ch, e, frameAt(start));
  }
  // one pedal: everything rings until the chord changes, or a bar and a quarter; a short Note length takes it off sooner
  const double ring = std::clamp((c.arpLength - 0.1) / 0.5, 0.05, 1.0) * 1.25 * beats_.bar * beats_.spb;
  const int most = L.figure->count;
  for (int i = 0; i < most; ++i) {
    const PianoNote &n = L.figure->notes[i];
    const double at0 = n.at - place;
    if (at0 < -1e-3 || at0 >= 1 - 1e-3) continue;
    if (keep && i == 0) continue;
    if (n.at == 0 && i == 0) L.low = n.sn, L.lowAt = start;
    const double on = std::max(start, (place == 0 ? start : grid) + at0 * step + (n.at > 0 || n.late > 0.01f ? k * n.late : 0));
    const double v = std::clamp(1.12 * L.touch * (1 + std::min(1.0, 0.4 + k) * (n.level - 1)), 0.03, 1.0);
    const Key &key = *tones.front().key;
    sendOne(ch, std::clamp(n.sn, 0, 127), key, v, std::pow(10, std::min(1.0, k) * 4 * (n.level - 0.8) / 20), c, on, on + ring);
  }
  L.again = 0;
  L.fresh = false;
  ++L.pos;
  ++L.serial;
  if (const Channel *C = m_.songGraph().channelById(ch)) touched_[C->slot] = {L.touch, start, L.mind};
}

void NoteFx::sendStep(std::uint32_t ch, Line &L, const SlotPatch &c, const Place &at, double until) {
  std::vector<Tone> one = c.arp == kArpPiano ? hand(L, c, std::max(L.next, L.again)) : tones(L, c), seq;
  if (c.arp != kArpPlayed)
    std::sort(one.begin(), one.end(), [](const Tone &a, const Tone &b) { return a.sn < b.sn; });
  for (int o = 0; o < c.arpOctaves; ++o)
    for (const Tone &x : one)
      if (x.sn + 12 * o <= 127) seq.push_back({x.sn + 12 * o, x.key});
  const double feel = std::clamp(c.arpFeel, 0.0, 1.0), k = 2 * feel;  // 1 at the default
  const double grid = L.next, step = until - grid;
  Mulberry32 r(L.seed + 104729u * static_cast<std::uint32_t>(L.serial));
  Mulberry32 before(L.seed + 104729u * static_cast<std::uint32_t>(L.serial - 1));
  Step s{grid, grid, L.pos, L.serial, L.last, L.touch, L.fresh, L.mind, L.figure, L.figure0};
  L.lastOn = grid;
  const bool first = L.fresh, strong = first || at.down;
  const int n = static_cast<int>(seq.size());
  if (!n) {
    L.sent.push_back(s);
    ++L.pos;
    ++L.serial;
    return;
  }
  if (c.arp == kArpPiano) {
    std::sort(one.begin(), one.end(), [](const Tone &a, const Tone &b) { return a.sn < b.sn; });
    sendPiano(ch, L, c, one, at, until, s);
    return;
  }
  if (c.arp == kArpSteps) {
    sendPattern(ch, L, c, std::move(one), at, until, s);
    return;
  }
  const double perBar = beats_.bar * beats_.quarters / kQuarters[c.arpRate];  // steps
  const double here = at.inBar * beats_.quarters / kQuarters[c.arpRate];      // this one's number in its bar
  const bool shaped = c.arp == kArpUp || c.arp == kArpDown || c.arp == kArpUpDown;
  const bool barwise = feel > 0 && shaped && perBar >= n;  // the pattern comes back with the bar
  if (barwise && at.down) L.pos = 0;
  auto indexAt = [&](std::uint64_t pos) {
    const auto N = static_cast<std::uint64_t>(n);
    if (c.arp == kArpDown) return n - 1 - static_cast<int>(pos % N);
    if (c.arp == kArpUpDown && n > 1) {  // the ends once
      const std::uint64_t p = pos % (2 * N - 2);
      return static_cast<int>(p < N ? p : 2 * N - 2 - p);
    }
    return static_cast<int>(pos % N);
  };
  int i = indexAt(L.pos);
  const double jitter = 2 * r.next() - 1, jitterBefore = 2 * before.next() - 1;
  if (c.arp == kArpRandom) {  // never the same note twice in a row
    const bool again = n > 1 && L.last >= 0 && L.last < n;
    i = std::min(static_cast<int>(r.next() * (again ? n - 1 : n)), n - 1);
    if (again && i >= L.last) ++i;
  }
  bool rest = false;
  int with = -1;
  if (feel > 0) {
    const double chance = r.next(), which = r.next();
    // the bar's last step leads into its first note instead of playing it already
    if (barwise && n > 2 && here > perBar - 1.5 && i == indexAt(0)) i = i == 0 ? 1 : i - 1;
    const bool settled = L.serial > 2 && n > 2;
    if (settled && shaped && !at.beat && chance < 0.09 * k) {
      const int next = indexAt(L.pos + 1), turn = which < 0.7 ? 1 : -1;
      if (step >= 0.2 && which < 0.4) {
        rest = true;
      } else {  // another note near by, not the one before or after
        for (const int to : {i + 2 * turn, i - 2 * turn, i + turn, i - turn})
          if (to >= 0 && to < n && to != L.last && to != next) {
            i = to;
            break;
          }
      }
    } else if (n > 2 && at.beat && step >= 0.2 && L.serial > 0 && chance < (at.down || at.half ? 0.25 : 0.1) * k) {
      with = i + 2 < n ? i + 2 : i - 2;  // two notes together, a third or a fourth and more apart
    }
  }
  const Tone x = seq[static_cast<std::size_t>(i)];
  double v = x.key->v01, gain = 1, on = grid, off = grid + std::max(kMinGate, c.arpLength * step);
  if (feel > 0) {
    // touch: the mean of the keys as they were struck; the line gets there over a few steps
    double want = 0;
    for (const Tone &o : one) want += o.key->v01 / static_cast<double>(one.size());
    if (!(L.touch > 0)) L.touch = want;
    L.touch += (want - L.touch) * 0.35;
    v *= 1 + std::min(1.0, k) * (L.touch / std::max(0.01, want) - 1);
    const double lo = one.front().sn, hi = std::max_element(seq.begin(), seq.end(), [](const Tone &a, const Tone &b) {
                                             return a.sn < b.sn; })->sn;
    Mulberry32 bar(L.seed + 31u * static_cast<std::uint32_t>(static_cast<double>(L.serial) / std::max(1.0, perBar)));
    const double accent = (strong ? 0.12 : at.half ? 0.05 : at.beat ? 0.02 : -0.07) +
                          (hi > lo ? 0.07 * (x.sn - lo) / (hi - lo) : 0) - (i == L.last ? 0.08 : 0) +
                          0.035 * (2 * r.next() - 1) + 0.03 * (2 * bar.next() - 1);
    v = std::clamp(v * (1 + k * accent), 0.03, 1.0);
    gain = std::pow(10, k * (accent * 12 - 0.7) / 20);  // (the notes that run on add about 0.7 dB)
    // time: the bar's first beat (and a chord's first note) exact, the beats close, the rest a little late and loose
    const double lim = std::min(0.02, 0.12 * step), loose = 0.75 * jitter + 0.35 * jitterBefore;
    if (!strong) on += std::clamp(k * (at.beat ? 0.003 * loose : 0.0015 + 0.006 * loose), -lim, lim);
    // length: one note runs into the next, the lowest under a strong beat the longest; a short Note length stays short
    const double run = 0.18 * k * std::clamp((c.arpLength - 0.3) / 0.4, 0.0, 1.0) * (0.85 + 0.3 * r.next());
    off += run * (i == 0 && strong ? 2 : 1);
  }
  s.t = on;
  L.sent.push_back(s);
  if (feel > 0 && first && stepId_) {  // the old chord ends with the new one's first note
    Command e{};
    e.op = Op::StepCut;
    e.aux = 1;
    e.f.a = static_cast<double>(stepId_);
    post(ch, e, frameAt(on));
  }
  if (!rest) sendOne(ch, x.sn, *x.key, v, gain, c, on, off);
  if (with >= 0) {
    const double late = on + 0.004 + 0.008 * r.next();  // two fingers, never quite one
    sendOne(ch, seq[static_cast<std::size_t>(with)].sn, *seq[static_cast<std::size_t>(with)].key, 0.85 * v, 0.75 * gain, c,
            late, off + 0.02);
  }
  if (!rest) L.last = i;
  L.fresh = false;
  ++L.pos;
  ++L.serial;
  if (const Channel *C = m_.songGraph().channelById(ch)) touched_[C->slot] = {feel > 0 ? L.touch : 0, on, L.mind};
}

// ---- SEQ (D106): the slot's own pattern ---------------------------------------------------------------------------

int NoteFx::patternPlace(int count, int rate, double t, int &used) {
  nextStep(rate, t - 1e-4);  // beats_ = the stretch t lies in
  const double step = kQuarters[rate] / beats_.quarters, perBar = beats_.bar / step, bar = std::round(perBar);
  const double k = std::round((beats_.beat0 + (t - beats_.t0) / beats_.spb - beats_.bar0) / step);
  auto wrap = [](double x, double n) { return x - n * std::floor(x / n); };
  used = count;
  if (std::fabs(perBar - bar) > 1e-6) return static_cast<int>(wrap(k, count));  // dotted steps: over the bar lines
  if (count <= bar) return static_cast<int>(wrap(wrap(k, bar), count));
  used = static_cast<int>(bar * std::floor(count / bar));
  return static_cast<int>(wrap(k, used));
}

double NoteFx::patternNote(const SlotPatch &c, double t) {
  int used = 0;
  const StepPattern &p = c.steps;
  if (!p.count) return 0;
  const int i = patternPlace(p.count, c.arpRate, t, used);
  int from = i, n = 0;
  for (; n < used && p.at[from].note == '-'; ++n) from = (from + used - 1) % used;
  if (p.at[from].note == '.' || p.at[from].note == '-') return 0;
  int last = i, more = 0;
  for (; more < used && p.at[(last + 1) % used].note == '-'; ++more) last = (last + 1) % used;
  return (more + 0.1 * p.at[last].length) * stepSec(c.arpRate);
}

std::vector<NoteFx::Tone> NoteFx::pick(const std::vector<Tone> &tones, char which) {
  if (which == 'a' || tones.empty()) return tones;
  const std::size_t top = tones.size() - 1;  // a chord with fewer notes: its highest
  Tone x = tones[which == 'h' ? top : which == '3' ? std::min<std::size_t>(2, top) : which == '2' ? std::min<std::size_t>(1, top) : 0];
  if (which == 'o' && x.sn + 12 <= 127) x.sn += 12;
  return {x};
}

void NoteFx::sendPattern(std::uint32_t ch, Line &L, const SlotPatch &c, std::vector<Tone> tones, const Place &at,
                         double until, Step &s) {
  const double grid = L.next, step = until - grid, k = 2 * std::clamp(c.arpFeel, 0.0, 1.0), now = m_.now();
  const bool late = L.again > 0, first = L.fresh;
  const StepPattern &p = c.steps;
  std::erase_if(L.rings, [now](const Ring &r) { return r.off < now; });
  int used = 1;
  const int i = p.count ? patternPlace(p.count, c.arpRate, grid, used) : 0;
  Mulberry32 r(L.seed + 104729u * static_cast<std::uint32_t>(L.serial));
  const double jitter = 2 * r.next() - 1;
  // swing: every second eighth or sixteenth of a quarter comes later, at the most on the triplet
  const bool straight = (c.arpRate == 1 || c.arpRate == 3) && beats_.quarters == 1, offbeat = i % 2 == 1;
  const double swing = straight ? std::clamp(c.arpSwing, 0.0, 1.0) * step / 3 : 0;
  double on = grid + (offbeat ? swing : 0);
  if (late) {
    on = L.again;
  } else if (!first && !at.down) {
    const double lim = std::min(0.02, 0.12 * step);
    on += std::clamp(k * (at.beat ? 0.003 * jitter : 0.0015 + 0.005 * jitter), -lim, lim);
  }
  s.t = on;
  L.sent.push_back(s);
  L.again = 0;
  L.fresh = false;
  ++L.pos;
  ++L.serial;
  // the note this step belongs to: a line that starts under one that goes on plays that one
  int from = i;
  for (int n = 0; first && n < used && p.at[from].note == '-'; ++n) from = (from + used - 1) % used;
  const char which = p.at[from].note;
  if (!p.count || which == '.' || which == '-') return;
  const int strength = p.at[from].strength;
  // to the end of its last step, all of it but for that step's length
  int last = i;
  double end = until;
  int more = 0;
  for (; more < used && p.at[(last + 1) % used].note == '-'; ++more) last = (last + 1) % used;
  end += more * step;
  const double length = 0.1 * p.at[last].length;
  const bool toOffbeat = offbeat == (more % 2 == 1);  // the step after it is swung
  double off = end - (1 - length) * step;
  if (length >= 1) off += (toOffbeat ? swing : 0) + 0.012 * std::min(1.0, k);  // into the next note
  else if (offbeat && !more) off = on + length * (end - on);
  if (length < 1) off += k * 0.04 * step * (r.next() - 0.5);
  off = std::max(off, on + kMinGate);
  std::sort(tones.begin(), tones.end(), [](const Tone &a, const Tone &b) { return a.sn < b.sn; });
  double want = 0;
  for (const Tone &x : tones) want += x.key->v01 / static_cast<double>(tones.size());
  if (!(L.touch > 0)) L.touch = want;
  L.touch += (want - L.touch) * 0.5;
  const std::vector<Tone> play = pick(tones, which);
  Mulberry32 bar(L.seed + 31u * static_cast<std::uint32_t>(L.serial / 8));
  const double alive = k * (0.03 * (2 * r.next() - 1) + 0.02 * (2 * bar.next() - 1));
  const double level = std::pow(10, (strengthDb(strength) + 8 * alive) / 20) *
                       (c.chord != kChordOff && !c.keyNote ? chordGain(static_cast<int>(play.size())) : 1);
  if (k > 0 && first && stepId_) {  // what rings of the last chord ends here
    Command e{};
    e.op = Op::StepCut;
    e.aux = 1;
    e.f.a = static_cast<double>(stepId_);
    post(ch, e, frameAt(on));
  }
  double finger = on;
  for (const Tone &x : play) {
    const double v = x.key->v01 * (1 + std::min(1.0, k) * (L.touch / std::max(0.01, want) - 1)) *
                     strengthTouch(strength) * (1 + alive);
    const double v1 = std::clamp(v, 0.03, 1.0);
    sendOne(ch, x.sn, *x.key, v1, level, c, finger, off);
    L.rings.push_back({x.sn, static_cast<double>(stepId_), grid, finger, off, i, which, v1, level, *x.key});
    finger = std::min(finger + k * (0.001 + 0.003 * r.next()), on + 0.015);  // no two fingers land as one
  }
  if (const Channel *C = m_.songGraph().channelById(ch)) touched_[C->slot] = {k > 0 ? L.touch : 0, on, L.mind};
}

void NoteFx::moveOff(std::uint32_t ch, Ring &r, double t, double off) {
  Command c{};
  c.op = Op::StepCut;
  c.aux = 4;
  c.f.a = r.id;
  c.f.b = static_cast<double>(std::max(frameAt(off), frameAt(r.on) + 1));
  post(ch, c, frameAt(t));
  r.off = off;
}

/** The hand holds another chord: a sounding note it doesn't have turns into the one it has in that place, one it has
 *  sounds on. */
void NoteFx::follow(std::uint32_t ch, Line &L, const SlotPatch &c, double t) {
  std::vector<Tone> all = tones(L, c);
  if (all.empty()) return;
  std::sort(all.begin(), all.end(), [](const Tone &a, const Tone &b) { return a.sn < b.sn; });
  std::vector<Ring> next, old = std::move(L.rings);
  L.rings.clear();
  for (std::size_t a = 0; a < old.size();) {
    std::size_t b = a;
    while (b < old.size() && old[b].grid == old[a].grid) ++b;
    const Ring lead = old[a];
    if (lead.on > t || lead.off < t + kFollow) {  // not begun, or nearly over: as it is
      next.insert(next.end(), old.begin() + static_cast<std::ptrdiff_t>(a), old.begin() + static_cast<std::ptrdiff_t>(b));
      a = b;
      continue;
    }
    const std::vector<Tone> want = pick(all, lead.which);
    for (std::size_t i = a; i < b; ++i) {
      if (std::any_of(want.begin(), want.end(), [&](const Tone &x) { return x.sn == old[i].sn; })) next.push_back(old[i]);
      else moveOff(ch, old[i], t, t);
    }
    for (const Tone &x : want) {
      if (std::any_of(old.begin() + static_cast<std::ptrdiff_t>(a), old.begin() + static_cast<std::ptrdiff_t>(b),
                      [&](const Ring &r) { return r.sn == x.sn; }))
        continue;
      const int s = lead.at < c.steps.count ? c.steps.at[lead.at].strength : 80;
      const double v = std::clamp(x.key->v01 * strengthTouch(s), 0.03, 1.0);
      sendOne(ch, x.sn, *x.key, v, lead.gain, c, t, lead.off);
      next.push_back({x.sn, static_cast<double>(stepId_), lead.grid, t, lead.off, lead.at, lead.which, v, lead.gain, *x.key});
    }
    a = b;
  }
  L.rings = std::move(next);
}

/** The grid or the pattern changed: the notes that sound end where it has the next one now. */
void NoteFx::retime(std::uint32_t ch, Line &L, const SlotPatch &c, double t) {
  double end = L.next;
  int last = -1, used = 1;
  if (c.arp == kArpSteps && c.steps.count) {
    for (int n = 0; n < used; ++n) {
      const int i = patternPlace(c.steps.count, c.arpRate, end, used);
      if (c.steps.at[i].note != '-') break;
      last = i;
      end = nextStep(c.arpRate, end + 0.5 * stepSec(c.arpRate));
    }
  }
  for (Ring &r : L.rings) {
    if (r.off <= t) continue;
    const int i = last >= 0 ? last : r.at;
    const double length = c.arp == kArpSteps && i < c.steps.count ? 0.1 * c.steps.at[i].length : 1;
    moveOff(ch, r, t, std::max(t, end - (1 - length) * stepSec(c.arpRate)));
  }
  if (c.arp != kArpSteps) L.rings.clear();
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
      stop(ch, L, t, true);
      sound(ch, L, *c, t);
    }
  }
}

void NoteFx::clear(double t) {
  at(t, [this](double tt) {
    if (lines_.empty()) return;
    for (auto &[ch, L] : lines_)
      if (L.running) stop(ch, L, tt, true);
    lines_.clear();
  });
}

}  // namespace rig
