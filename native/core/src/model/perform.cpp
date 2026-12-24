// Perform input (contract 1.4; T14): notes, pedal, mono / legato, pedalHold, re-strike, touch curves, panic,
// fadeOutAll, noteInput / quietFor, the `notes` / `chord` events, and the Model's 1.4 members over model/perform.h.
// Replaces the STOPGAP(T12) overlay (a global map keyed by Model*): the state is Model::perform() now. JS reference:
// app/js/engine/audio.js noteOn .. fadeOutAll (2125-2370), quietFor (1412), touch (186-300).
#include "model/perform.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <iterator>
#include <string>

#include "bridge/json_out.h"
#include "fx/delay_unit.h"
#include "fx/reverb_service.h"
#include "inst/ext_inst.h"  // AUHOST (D90)
#include "inst/sampler.h"
#include "mix/master_chain.h"
#include "model/model.h"
#include "model/perform_internal.h"
#include "model/sleep.h"
#include "model/song.h"
#include "num/js_math.h"
#include "num/js_number.h"
#include "time/automation.h"
#include "yyjson.h"

namespace rig {

using perf::clamp01;

// ---- touch curves (shared/touch-curve.js) ------------------------------------------------------------------------

namespace {
double clampTo(double v, double lo, double hi, double def) {
  return std::isfinite(v) ? std::min(hi, std::max(lo, v)) : def;
}
constexpr double kPedalStuckSec = 30;  // audio.js PEDAL_STUCK_SEC
// RESTRIKE (2.0.2, BACKLOG "Re-strike under the pedal"): audio.js RESTRIKE_RELEASE / RESTRIKE_MAX_VOICES /
// RESTRIKE_CUT. A re-struck pedaled voice releases over kRestrikeRelease (s to -60 dB; was a 30 ms fade; 0.25 is a
// first guess, to be tuned by ear); at most kRestrikeMaxVoices voices of one sounding note per channel, the new one
// included; a further re-strike cuts the oldest re-struck one in kRestrikeCut. Steals and PANIC are unchanged.
constexpr double kRestrikeRelease = 0.25;
constexpr std::size_t kRestrikeMaxVoices = 3;
constexpr double kRestrikeCut = 0.03;
}  // namespace

Touch Touch::compile(double shape, double min, double max, double top) {
  // normalizeTouch + compileTouch: clamped fields, min above max swapped, top a whole velocity
  const double s = clampTo(shape, 0.25, 4, 1), a = clampTo(min, 0, 1, 0), b = clampTo(max, 0, 1, 1);
  const double tp = js::round(clampTo(top, 20, 127, 127));
  Touch t;
  t.g = s;
  t.lo = std::min(a, b);
  t.span = std::max(a, b) - t.lo;
  t.top = tp;
  t.linear = s == 1;
  return t;
}

Touch Touch::preset(int velocityCurve) {
  switch (velocityCurve) {
    case 0:
      return compile(0.6, 0, 1, 127);  // soft
    case 2:
      return compile(1.6, 0, 1, 127);  // hard
    case 3:
      return compile(1, 100.0 / 127, 100.0 / 127, 127);  // fixed
    default:
      return compile(1, 0, 1, 127);  // normal (= the identity)
  }
}

double Touch::at(double vel127) const {
  double x = vel127 / top;  // touchAt: a division, as before (bit-identical for the named curves)
  if (x > 1) x = 1;
  else if (!(x > 0)) x = 0;
  return lo + span * (linear ? x : js::pow(x, g));
}

namespace {
/** noteOn's `touch`: a compiled curve {g, lo, span, top, linear} or a spec {shape, min, max, top} (audio.js
 *  _touchSpec); anything else = linear. */
Touch keyboardTouch(const yyjson_val *touch) {
  yyjson_val *t = const_cast<yyjson_val *>(touch);
  if (!t || !yyjson_is_obj(t)) return Touch::preset(1);
  auto num = [&](const char *k, double def) {
    yyjson_val *v = yyjson_obj_get(t, k);
    return v && yyjson_is_num(v) ? yyjson_get_num(v) : def;
  };
  yyjson_val *g = yyjson_obj_get(t, "g"), *sp = yyjson_obj_get(t, "span");
  if (g && yyjson_is_num(g) && sp && yyjson_is_num(sp)) {  // already compiled (the controller's own objects)
    Touch k;
    k.g = yyjson_get_num(g);
    k.lo = num("lo", 0);
    k.span = yyjson_get_num(sp);
    k.top = num("top", 127);
    yyjson_val *lin = yyjson_obj_get(t, "linear");
    k.linear = lin ? yyjson_is_true(lin) : k.g == 1;
    return k;
  }
  return Touch::compile(num("shape", NAN), num("min", NAN), num("max", NAN), num("top", NAN));
}

/** audio.js _slotTouch: a slot's own curve, or none ('normal' follows the keyboard). */
bool slotTouch(const SlotPatch &c, Touch &out) {
  if (c.velocityCurve == 1) return false;
  if (c.velocityCurve == 4) {
    out = Touch::compile(c.touch.shape, c.touch.min, c.touch.max, c.touch.top);  // custom (absent fields: defaults)
    return true;
  }
  out = Touch::preset(c.velocityCurve);
  return true;
}

/** Instruments with legatoTo (voice.js InstrumentBase: synth.js, synth-extra, organ); the sampler has none. */
bool hasLegato(const std::string &kind) {
  return kind.rfind("inst.", 0) == 0 && kind != kKindSampler && kind != "inst.test" && kind != ext::kKindAu;
}
}  // namespace

// ---- Perform: plumbing -------------------------------------------------------------------------------------------

Perform::Perform(Model &m) : m_(m), fx_(m, *this), out_(m), sleep_(std::make_unique<Sleep>(m, *this)) {
  // v11-reverb-quiet: reverb builds wait for a pause (audio.js fx.env.quietFor = () => this.quietFor())
  if (auto *rp = dynamic_cast<fx::ReverbPool *>(m_.service<ReverbService>()))
    rp->setQuietProbe([this] { return quietFor(); });
}

Perform::~Perform() {
  if (auto *rp = dynamic_cast<fx::ReverbPool *>(m_.service<ReverbService>())) rp->setQuietProbe(nullptr);
}

bool Perform::send(const Command &c) {
  const bool strikes = c.op == Op::NoteOn || c.op == Op::LegatoTo;
  if (c.target < kUnitSlots &&
      (strikes || (out_.active() && (c.op == Op::NoteOff || c.op == Op::FadeNote || c.op == Op::StepCut)))) {
    const auto u = static_cast<UnitSlot>(c.target);
    const SongGraph &sg = m_.songGraph();
    const Channel *C = isInstSlot(u) ? &sg.channel(static_cast<int>(c.target - static_cast<std::uint32_t>(instSlot(0))))
                       : isRetireInstSlot(u)
                           ? &sg.retiring(static_cast<int>(c.target - static_cast<std::uint32_t>(retireInstSlot(0))))
                           : nullptr;
    if (C && C->live && tapMidi(c, C->id)) return true;
  }
  return m_.send(c);  // through the T13 command gate
}

// ---- MIDIOUT (D103): external synths -----------------------------------------------------------------------------

bool Perform::tapMidi(const Command &c, std::uint32_t ch) {
  const SlotPatch *cfg = cfgOf(ch);
  if (!cfg || !(out_.active() || cfg->midiOut.on())) return false;
  const double t = c.frame == kFrameNow ? m_.now() : static_cast<double>(c.frame) / m_.sink().timeBase().sampleRate;
  return out_.command(ch, cfg->midiOut, !(cfg->gain > 0), c, std::max(t, m_.now()));
}

double Perform::fadeNow(double t) const {
  if (!fadeSeq_ || t <= fadeT0_) return fadeSeq_ ? fadeFrom_ : 1;
  if (t >= fadeT0_ + fadeS_) return 0;
  const double f0 = std::max(fadeFrom_, wa::kExpFloor);
  return f0 * js::pow(wa::kExpFloor / f0, (t - fadeT0_) / fadeS_);
}

void Perform::fadeStep(std::uint32_t token) {
  if (fadeSeq_ != token || !out_.active()) return;
  const double now = m_.now();
  syncMidi(now);
  if (now < fadeT0_ + fadeS_) m_.sink().at(now + 0.05, [this, token](double) { fadeStep(token); });
}

void Perform::syncMidi(double t) {
  midi::MidiOut::Want want[kMaxSlots];
  const SongGraph &sg = m_.songGraph();
  const Routing &R = sg.routing();
  bool any = false;
  for (int i = 0; i < kMaxSlots; ++i) {
    const SlotPatch &c = m_.patch().slots[i];
    if (!c.midiOut.on() || !sg.liveChannel(i)) continue;
    any = true;
    midi::MidiOut::Want &w = want[i];
    w.out = &c.midiOut;
    // as syncExternal: where Rig itself lets notes go under a held pedal, the synth must not hold them
    w.pedal = pedal_ && c.sustain && !(c.pedalHold > 0) && c.mono == 0 && !NoteFx::takes(c) && !routed_;
    if (R.bendMode == "pitch" && c.bendEnabled) w.bend = bend_, w.range = R.bendRange;
    if (R.mod.target == "none" && std::isfinite(modMoved_)) w.mod = modMoved_;
    w.level = sg.slotWheelFactor(i) * fadeNow(t);
  }
  if (any || out_.active()) out_.controllers(want, kMaxSlots, pedal_, t);
}

void Perform::midiPrograms(double t, bool unsentOnly) {
  for (int i = 0; i < kMaxSlots; ++i) {
    const MidiOutPatch &o = m_.patch().slots[i].midiOut;
    if (!o.on() || !m_.songGraph().liveChannel(i)) continue;
    bool twice = false;  // two places on one sound of one synth
    for (int k = 0; k < i; ++k) {
      const MidiOutPatch &x = m_.patch().slots[k].midiOut;
      twice = twice || (x.port == o.port && x.channel == o.channel && x.program == o.program && x.bank == o.bank);
    }
    if (!twice) out_.program(o, t, unsentOnly);
  }
}

void Perform::setMidiOuts(const yyjson_val *cv, double when) {
  yyjson_val *v = const_cast<yyjson_val *>(cv);
  const double t = tOf(when);
  bool changed = false;
  for (int i = 0; i < kMaxSlots; ++i) {
    const MidiOutPatch next = midiOutOf(yyjson_is_arr(v) ? yyjson_arr_get(v, static_cast<std::size_t>(i)) : nullptr);
    const MidiOutPatch was = m_.patch().slots[i].midiOut;
    if (next == was) continue;
    changed = true;
    m_.songGraph().setMidiOut(i, next);
    const Channel *ch = m_.songGraph().liveChannel(i);
    if (!ch) continue;
    const bool moved = next.port != was.port || next.channel != was.channel;
    if (moved) out_.end(ch->id, t);
    if (next.on() && (moved || next.program != was.program || next.bank != was.bank)) out_.program(next, t);
  }
  if (changed) syncMidi(t);
}

void Perform::midiPorts(const midi::PortTable &ports) {
  if (!out_.active() || !out_.ports(ports)) return;
  midiPrograms(m_.now(), true);
  syncMidi(m_.now());
}

void Perform::midiSilent(int slot, double when) {
  if (!out_.active()) return;
  if (const Channel *ch = m_.songGraph().liveChannel(slot)) out_.end(ch->id, tOf(when));
}

double Perform::tOf(double when) const {
  const double now = m_.now();  // audio.js _t(when)
  return std::isfinite(when) && when > now ? when : now;
}

std::int64_t Perform::frameOf(double t) const {
  return m_.frameFor(t);
}

double Perform::fadeIn(const Channel &ch, const SlotPatch &c, double own) {
  if (ch.kind != kKindSampler) return 0;
  const double s = std::isfinite(own) ? own : c.attack;
  return s > 0 ? std::min(s, kNoteFadeMax) : 0;
}

int Perform::placeNote(const Channel &ch, const NoteOwn &own, double t) {
  if (!own.plugin || own.spot < 0 || ch.kind != kKindSampler) return -1;
  if (auto *s = m_.service<SurroundService>()) s->placedNote(ch.id, t);
  return own.spot;
}

void Perform::sendNote(Op op, UnitSlot u, int sn, double vel01, double t, int vel, double fade, bool carry,
                       bool plugin, int spot, double gain) {
  if (u == UnitSlot::Count) return;  // the channel was disposed
  Command c{};
  c.op = op;
  c.frame = frameOf(t);
  c.target = static_cast<std::uint32_t>(u);
  c.aux = static_cast<std::uint32_t>(sn & 0xff) | (static_cast<std::uint32_t>(std::clamp(vel, 0, 127)) << 8);
  // f.c = the touch-curved level; a level of exactly 0 (a fixed curve at 0) must not fall back to vel / 127
  if (op == Op::NoteOn) c.f.c = vel01 > 0 ? vel01 : 1e-30;
  if (op == Op::NoteOn && fade > 0) {  // ATTACK (D72)
    c.sub = static_cast<std::uint16_t>(kNoteFade | (carry ? kNoteCarry : 0));
    c.f.d = fade;
  }
  if (op == Op::NoteOn && gain != 1) {  // ARP (D76)
    c.sub = static_cast<std::uint16_t>(c.sub | kNoteGain);
    c.f.a = gain;
  }
  if (op == Op::NoteOn && plugin) {
    c.sub = static_cast<std::uint16_t>(c.sub | kNotePlugin);        // ATTACK (D73)
    if (spot >= 0) c.aux |= static_cast<std::uint32_t>(spot + 1) << 16;  // SURROUND (D75)
  }
  send(c);
}

void Perform::sendFade(UnitSlot u, int sn, double t, double seconds) {
  if (u == UnitSlot::Count) return;
  Command c{};
  c.op = Op::FadeNote;  // INTERFACE-CHANGE(T14) O-W3-1
  c.frame = frameOf(t);
  c.target = static_cast<std::uint32_t>(u);
  c.aux = static_cast<std::uint32_t>(sn & 0xff);
  c.f.a = seconds;
  send(c);
}

void Perform::sendRefade(UnitSlot u, int sn, double t, double killedAt, double seconds) {
  if (u == UnitSlot::Count) return;
  Command c{};
  c.op = Op::FadeNote;  // RESTRIKE: aux kFadeNoteKilled, f.b = the frame its re-strike fade started at
  c.frame = frameOf(t);
  c.target = static_cast<std::uint32_t>(u);
  c.aux = static_cast<std::uint32_t>(sn & 0xff) | kFadeNoteKilled;
  c.f.a = seconds;
  c.f.b = static_cast<double>(frameOf(killedAt));
  send(c);
}

void Perform::restrikeCap(int slot, std::uint32_t ch, int sn, double t) {
  // audio.js _restrikeCap: entries count until their release reaches -60 dB (`until`), by the audio clock only
  if (restruck_.empty()) return;
  restruck_.erase(std::remove_if(restruck_.begin(), restruck_.end(), [t](const Restruck &r) { return !(r.until > t); }),
                  restruck_.end());
  std::size_t n = 0;
  for (const Restruck &r : restruck_)
    if (r.ch == ch && r.sn == sn) ++n;
  while (n + 1 > kRestrikeMaxVoices) {
    auto it = std::find_if(restruck_.begin(), restruck_.end(),
                           [&](const Restruck &r) { return r.ch == ch && r.sn == sn; });
    sendRefade(instSlot(static_cast<std::size_t>(slot)), sn, t, it->killedAt, kRestrikeCut);
    restruck_.erase(it);
    --n;
  }
}

const SlotPatch *Perform::cfgOf(std::uint32_t ch) const {
  const Channel *c = m_.songGraph().channelById(ch);
  if (!c) return nullptr;
  return c->retire >= 0 ? &c->cfg : &m_.patch().slots[c->slot];  // T13: a live channel's cfg is the patch slot
}

std::string Perform::kindOf(std::uint32_t ch) const {
  const Channel *c = m_.songGraph().channelById(ch);
  return c ? c->kind : std::string();
}

void Perform::warnOnce(const std::string &message) {
  if (warned_.insert(message).second) m_.warn(message, "warn");
}

// ---- notes (audio.js noteOn / noteOff / sustain) -----------------------------------------------------------------

bool Perform::noteOn(int note, int vel, double when, const yyjson_val *touch, double fade) {
  const Touch kbd = keyboardTouch(touch);
  return noteOnTouch(note, vel, when, touch ? &kbd : nullptr, NoteOwn{fade, false, -1});
}

bool Perform::noteOnFrom(std::uint8_t src, int note, int vel, double when, const yyjson_val *touch, double fade) {
  if (!(vel > 0)) return noteOffFrom(src, note, when);
  std::uint8_t &h = holders_[std::clamp(note, 0, 127)];
  const bool other = (h & ~src) != 0;
  h = static_cast<std::uint8_t>(h | src);
  if (other) {  // controller.js noteOnFrom: c > 0, the pitch already sounds for another source
    noteInput(when);
    return true;
  }
  return noteOn(note, vel, when, touch, fade);
}

bool Perform::noteOffFrom(std::uint8_t src, int note, double when) {
  std::uint8_t &h = holders_[std::clamp(note, 0, 127)];
  h = static_cast<std::uint8_t>(h & ~src);
  if (h != 0) {  // still held from the other path
    noteInput(when);
    return true;
  }
  return noteOff(note, when);
}

bool Perform::noteOnTouch(int note, int vel, double when, const Touch *kbdTouch, NoteOwn own) {
  noteInput(when);
  SleepCall held{SleepCall::NoteOn, note, vel, false, kbdTouch != nullptr, kbdTouch ? *kbdTouch : Touch{}, 0, own};
  if (sleep_->hold(held)) return true;  // lowres2 (W3A): played at the wake ramp's start
  if (!(vel > 0)) return noteOff(note, when);  // MIDI convention: velocity 0 = note-off
  const double t = tOf(when);
  const int n = std::clamp(note, 0, 127);
  if (fadeSeq_) {  // the next noteOn after fadeOutAll restores the master instantly (5 ms smoothing)
    fadeSeq_ = 0;
    ParamOut g(*this, UnitSlot::MasterChain, kMasterFadeGain);
    wa::rampTo(g, 1.0, t, 0.005);
    syncMidi(t);  // MIDIOUT (D103)
  }
  if (sounding_.count(n)) noteOff(n, t);  // duplicate note-on = re-strike
  held_.insert(n);
  const Touch kbd = kbdTouch ? *kbdTouch : Touch::preset(1);
  std::vector<Entry> entries;
  const SongGraph &sg = m_.songGraph();
  for (int i = 0; i < kMaxSlots; ++i) {
    const Channel *ch = sg.liveChannel(i);  // audio.js `const sc = this.slots[i]`
    if (!ch || !ch->hasInst) continue;
    const SlotPatch &c = m_.patch().slots[i];
    if (n < c.spec.lowNote || n > c.spec.highNote) continue;  // split on the physical note
    Entry e;
    if (startSlot(i, *ch, c, n, vel, kbd, t, e, own)) entries.push_back(std::move(e));
  }
  sounding_[n] = std::move(entries);
  ++m_.stats_.notesOn;
  notesChanged(t);
  return true;
}

bool Perform::startSlot(int i, const Channel &ch, const SlotPatch &c, int n, int vel, const Touch &kbd, double t,
                        Entry &e, NoteOwn own) {
  int heard = n + m_.song().transpose;
  if (c.chord != kChordOff && c.arp == kArpOff && c.mono != 0 && !own.plugin)  // ARP (D76): Mono plays the chord's root
    heard = NoteFx::chordRoot(heard, m_.song().keyPc, m_.song().keyMinor);
  const int sn = heard + 12 * c.octave + c.transpose;
  if (sn < 0 || sn > 127) {
    warnOnce("Note out of range after transpose (slot " + std::to_string(i) + "); skipped.");
    return false;
  }
  Touch st;
  const double v01 = (slotTouch(c, st) ? st : kbd).at(vel);
  e.slot = i;
  e.phys = n;
  e.ch = ch.id;
  if (!own.plugin && NoteFx::takes(c)) {  // ARP (D76)
    e.fx = fx_.keyDown(ch, c, n, vel, v01, t);
    return true;
  }
  const double fade = fadeIn(ch, c, own.fade);  // ATTACK (D72)
  e.plugin = own.plugin;
  if (own.plugin) syncLevel(i, ch.id, t);
  const int spot = placeNote(ch, own, t);
  if (c.mono != 0) {
    monoOn(ch, n, sn, v01, vel, t, NoteOwn{fade, own.plugin, spot});
    e.mono = true;  // sn stays -1 (the mono line owns the sounding note)
    return true;
  }
  // re-strike of a pedaled note on this slot: the old voice releases over kRestrikeRelease (RESTRIKE, 2.0.2; it was
  // a 30 ms fade), then the new one starts (FIFO: the FadeNote reaches the instrument before this NoteOn, so only
  // the pedaled voice fades). ATTACK (D72): under a longer fade-in the old voice takes as long to go as the new one to
  // come, so a re-struck pad crosses over instead of dropping out
  const double leave = std::max(kRestrikeRelease, fade);
  for (std::size_t k = 0; k < pedaled_.size();) {
    if (pedaled_[k].ch == ch.id && pedaled_[k].sn == sn) {
      sendFade(instSlot(static_cast<std::size_t>(i)), sn, t, leave);
      restruck_.push_back({ch.id, sn, t, t + leave});
      unpedal(k);
    } else {
      ++k;
    }
  }
  restrikeCap(i, ch.id, sn, t);
  sendNote(Op::NoteOn, instSlot(static_cast<std::size_t>(i)), sn, v01, t, vel, fade, false, own.plugin, spot);
  e.sn = sn;
  return true;
}

bool Perform::noteOff(int note, double when) {
  noteInput(when);
  if (sleep_->hold(SleepCall{SleepCall::NoteOff, note, 0, false, false, Touch{}, 0})) return true;  // W3A: in order
  const double t = tOf(when);
  const int n = std::clamp(note, 0, 127);
  held_.erase(n);
  auto it = sounding_.find(n);
  if (it != sounding_.end()) {
    std::vector<Entry> entries = std::move(it->second);
    sounding_.erase(it);
    for (Entry &e : entries) {
      e.pedals.clear();  // KBD3: a source-less note-off is today's rule (the sustain as a whole holds it, or not)
      releaseEntry(e, n, t, pedal_, 0);
    }
  }
  ++m_.stats_.notesOff;
  notesChanged(t);
  return true;
}

void Perform::releaseEntry(Entry &e, int n, double t, bool pedalDown, std::uint16_t by) {
  const SlotPatch *cfg = cfgOf(e.ch);
  if (!cfg) return;  // disposed with its instrument
  if (pedalDown && std::find(e.pedals.begin(), e.pedals.end(), by) == e.pedals.end()) e.pedals.push_back(by);
  if (e.mono) {
    monoOff(e.ch, n, t, e.pedals);
  } else if (!e.pedals.empty() && cfg->sustain) {
    if (e.fx) fx_.keyPedal(e.ch, e.fx, t);  // ARP (D76)
    pedalHold(e, t);
  } else {
    release(e, t);
  }
}

void Perform::release(const Entry &e, double t) {
  if (e.fx) {  // ARP (D76)
    fx_.keyUp(e.ch, e.fx, t);
    return;
  }
  // audio.js _release: the slot's `release` reaches the instrument as its release override (T13 sendRelease)
  sendOff(e.ch, e.sn, t);
}

void Perform::sendOff(std::uint32_t ch, int sn, double t) {
  // W3A T13 review O4: a note-off posted between a commit call and its future `when` (out of order) resolves to
  // RetireInst<j>, where the instrument arrives only at the move frame; the gate would hold the release until then.
  // The note is in Inst<slot> until that frame, so it goes there, past the gate (the gate's hold is meant for
  // commands to the NEW occupant of Inst<slot>, which attaches at the same frame).
  const SongGraph &sg = m_.songGraph();
  const UnitSlot u = sg.instUnitOf(ch);
  const Channel *c = sg.channelById(ch);
  if (c && c->retire >= 0 && u != UnitSlot::Count) {
    const std::int64_t f = frameOf(t), now = m_.sink().timeBase().frame;
    if (sg.occupantFrame(u) > std::max(f, now)) {
      Command x{};
      x.op = Op::NoteOff;
      x.frame = std::max(f, now);
      x.target = static_cast<std::uint32_t>(instSlot(static_cast<std::size_t>(c->slot)));
      x.aux = static_cast<std::uint32_t>(sn & 0xff);
      if (out_.active()) tapMidi(x, ch);  // MIDIOUT (D103)
      m_.sink().send(x);  // ungated: the old occupant still holds the note at this frame
      return;
    }
  }
  sendNote(Op::NoteOff, u, sn, 0, t);
}

void Perform::pedalHold(Entry &e, double t) {
  // audio.js _pedalHold: a numeric pedalHold fades the note after that long under the pedal, over 25 % of it
  e.hold = 0;
  const SlotPatch *cfg = cfgOf(e.ch);
  const double hold = cfg ? cfg->pedalHold : 0;
  if (std::isfinite(hold) && hold > 0) {
    const std::uint32_t token = e.hold = ++nextHold_;
    m_.sink().at(t + hold, [this, token, hold](double tt) {
      for (std::size_t k = 0; k < pedaled_.size(); ++k) {
        if (pedaled_[k].hold != token) continue;
        const Entry x = pedaled_[k];
        pedaled_.erase(pedaled_.begin() + static_cast<std::ptrdiff_t>(k));
        if (x.fx) fx_.keyUp(x.ch, x.fx, tt, 0.25 * hold);  // ARP (D76)
        else sendFade(m_.songGraph().instUnitOf(x.ch), x.sn, tt, 0.25 * hold);
        return;
      }
    });
  }
  pedaled_.push_back(e);
}

void Perform::unpedal(std::size_t i) {
  pedaled_.erase(pedaled_.begin() + static_cast<std::ptrdiff_t>(i));  // its pedalHold timer finds nothing
}

void Perform::unpedalAll() {
  pedaled_.clear();
}

bool Perform::sustain(bool down, double when) {
  if (sleep_->hold(SleepCall{SleepCall::Sustain, 0, 0, down, false, Touch{}, 0})) return true;  // lowres2 (W3A)
  noteInput(when);
  const double t = tOf(when);
  if (down == pedal_) return true;
  pedal_ = down;
  if (down) pedalDownAt_ = t;
  syncPedalSwell(t);
  if (!down) {
    for (const Entry &e : pedaled_) release(e, t);
    unpedalAll();
    for (auto &[ch, mo] : mono_) {
      if (!(mo.pedalHold && mo.notes.empty() && mo.cur)) continue;
      sendOff(ch, mo.curSn, t);
      mo.cur = false;
      mo.pedalHold = false;
    }
  }
  return true;
}

// ---- per-source notes (KBD, D42) --------------------------------------------------------------------------------
// controller.js noteOnFrom / noteOffFrom / updatePedal moved here for an engine with `noteSource`: the controller
// sends every source's note and every input's pedal. With no layer filter the netting is the controller's own (the
// first source plays, the last releases, the sustain is the OR of the pedals) and the calls go through the unchanged
// noteOnTouch / noteOff / sustain, so the sound is today's bit for bit. With a filter, see pressFiltered.
//
// KBD2 (D50, Ryan 2026-11-29: "can we detect separate pedals or no? if not then C"): with a filter, a note let go goes
// under its own keyboard's pedal if that keyboard has sent a pedal message (CC64, any value) since launch, else under
// any pedal (the sustain as a whole, pedals 0). A one-pedal rig thus holds everything with its one pedal; a two-pedal
// rig holds each keyboard's notes with its own. A keyboard is a pedal group: the inputs with one device name (a
// re-plug gets a new input id but keeps its name, so it keeps the memory; two identical keyboards share a name, so
// they share the pedal, as they share their layers: kbd-skeptic O4); an input without a name is its own group.
// '@kb' and '@ui' (the computer and the on-screen keys) play every layer, so Edit can audition a layer set to a
// keyboard ("Play every layer"); their pedal group is theirs ('@computer'), under the same rule.
//
// KBD3 (D50 amendment, Ryan 2026-11-29 on kbd2-skeptic question 2, "potentially this could be annoying"): a voice
// that several sources hold (a layer that accepts both keyboards, the same note on both) keeps sounding while any of
// its holders still holds it, by its key or by the pedal D50 gives that keyboard. A holder that lets go while that
// pedal is down leaves the pedal on the voice (Entry::pedals, still in sounding_); the pedal's lift takes it off
// again (releasePedaled), so a pedal pressed later never catches a note its keyboard already let go of. The last
// holder's release puts the voice under every pedal left on it plus its own (if down), and the voice goes when the
// last of those is up. With one pedal, or one keyboard per voice, that is D50 as before.

namespace {
constexpr std::size_t kMaxSources = 4096;  // interned (input, channel) pairs; past it a call plays source-less
bool has(const std::vector<std::uint16_t> &v, std::uint16_t x) {
  return std::find(v.begin(), v.end(), x) != v.end();
}
void drop(std::vector<std::uint16_t> &v, std::uint16_t x) {
  v.erase(std::remove(v.begin(), v.end(), x), v.end());
}
}  // namespace

std::uint16_t Perform::portId(const std::string &port) {
  auto it = portIndex_.find(port);
  if (it != portIndex_.end()) return it->second;
  if (ports_.size() >= kMaxSources) return 0;
  ports_.push_back(port);
  portPedal_.push_back(0);
  portGroup_.push_back(0);  // named by the first call that brings it (nameKeyboard)
  const auto id = static_cast<std::uint16_t>(ports_.size());
  portIndex_.emplace(port, id);
  return id;
}

void Perform::nameKeyboard(std::uint16_t port, const NoteFrom &f, double when) {
  // the group key: the device name, or (no name: the controller had no 'devices' event yet) the input itself
  std::string key = f.keyboard.empty() ? std::string("\x1f") + ports_[port - 1u] : f.keyboard;
  const std::uint16_t old = portGroup_[port - 1u];
  if (old && groups_[old - 1u] == key) return;
  std::uint16_t g = 0;
  if (auto it = groupIndex_.find(key); it != groupIndex_.end()) {
    g = it->second;
  } else {
    if (groups_.size() >= kMaxSources) return;  // keeps its old group (or none: the sustain as a whole)
    groups_.push_back(key);
    groupKnown_.push_back(0);
    g = static_cast<std::uint16_t>(groups_.size());
    groupIndex_.emplace(std::move(key), g);
  }
  portGroup_[port - 1u] = g;
  if (!old) return;
  // a renamed input (its name came late, or the id now names another device): a pedal it sent unnamed counts for
  // the name; a pedal it holds down moves along, and what the old group held goes if nothing holds it now
  if (groupKnown_[old - 1u] && groups_[old - 1u][0] == '\x1f') groupKnown_[g - 1u] = 1;
  if (routed_ && portDown(port) && !groupDown(old)) releasePedaled(old, false, tOf(when));
}

std::uint16_t Perform::groupOf(std::uint16_t port) const {
  return port && port <= portGroup_.size() ? portGroup_[port - 1u] : 0;
}

bool Perform::pedalKnown(const std::string &name) const {
  auto it = groupIndex_.find(name);
  return it != groupIndex_.end() && groupKnown_[it->second - 1u] != 0;
}

std::uint16_t Perform::srcId(const NoteFrom &f, double when) {
  const int ch = f.channel >= 1 && f.channel <= 16 ? f.channel : 0;
  const int slot = f.slot >= 0 && f.slot < kMaxSlots ? f.slot : -1;
  std::string key = f.port;
  key += '\x1f';
  key += std::to_string(ch);
  if (slot >= 0) {  // PLAYNOTES (D67): each aimed place is its own source
    key += '\x1f';
    key += std::to_string(slot);
  }
  auto it = srcIndex_.find(key);
  if (it != srcIndex_.end()) {
    Src &s = srcs_[it->second - 1u];
    if (s.keyboard != f.keyboard) {  // the name an input id has can change (re-plug)
      s.keyboard = f.keyboard;
      nameKeyboard(s.port, f, when);
    }
    return it->second;
  }
  if (srcs_.size() >= kMaxSources) return 0;
  const std::uint16_t port = portId(f.port);
  if (!port) return 0;
  nameKeyboard(port, f, when);
  srcs_.push_back(Src{port, f.keyboard, ch, f.port == "@kb" || f.port == "@ui", slot,
                      f.port.rfind("@plugin:", 0) == 0});
  const auto id = static_cast<std::uint16_t>(srcs_.size());
  srcIndex_.emplace(std::move(key), id);
  return id;
}

bool Perform::portDown(std::uint16_t port) const {
  return port && port <= portPedal_.size() && portPedal_[port - 1u] != 0;
}

bool Perform::groupDown(std::uint16_t group) const {
  if (!group) return false;
  for (std::size_t k = 0; k < portGroup_.size(); ++k)
    if (portGroup_[k] == group && portPedal_[k] != 0) return true;
  return false;
}

bool Perform::anyPortDown() const {
  return std::any_of(portPedal_.begin(), portPedal_.end(), [](char d) { return d != 0; });
}

bool Perform::accepts(int slot, const LayerInput &in, const Src &s) const {
  if (s.slot >= 0) return slot == s.slot;  // PLAYNOTES (D67): a plugin note aimed at one place, whatever its filter
  if (s.every) return true;  // KBD2 (D50): the on-screen / computer keys preview every layer
  return (in.keyboard.empty() || in.keyboard == s.keyboard) && (in.channel == 0 || in.channel == s.channel);
}

bool Perform::ownVoices(int note) const {
  auto it = sounding_.find(note);
  return it != sounding_.end() &&
         std::any_of(it->second.begin(), it->second.end(), [](const Entry &e) { return e.own; });
}

std::size_t Perform::sourcesHolding(int note) const {
  auto it = noteSrc_.find(note);
  return it == noteSrc_.end() ? 0 : it->second.size();
}

bool Perform::noteOnSrc(const NoteFrom &from, int note, int vel, double when, const yyjson_val *touch, double fade) {
  const std::uint16_t s = srcId(from, when);
  if (!s) return noteOn(note, vel, when, touch, fade);  // past kMaxSources: source-less, as before KBD
  if (!(vel > 0)) return noteOffSrc(from, note, when);  // MIDI convention: velocity 0 = note-off
  const int n = std::clamp(note, 0, 127);
  std::vector<std::uint16_t> &ns = noteSrc_[n];
  const Touch kbd = keyboardTouch(touch);
  const NoteOwn own{fade, srcs_[s - 1u].plugin, from.spot};  // ATTACK (D72, D73), SURROUND (D75)
  // PLAYNOTES (D67): a note aimed at one place, or any note that meets one (its voices, or an aimed source holding the
  // note on an empty place) while no filters are on, goes the filtered way: per layer, held by its sources, so neither sounds on the other's places
  const bool aimed = srcs_[s - 1u].slot >= 0 ||
                     (!routed_ && (ownVoices(n) || std::any_of(ns.begin(), ns.end(), [&](std::uint16_t x) {
                                     return srcs_[x - 1u].slot >= 0;  // an aimed note holds it (maybe silently)
                                   })));
  if (has(ns, s)) {
    // the controller drops a duplicate note-on from the same source, so one here means the two lost step (the
    // controller cleared its notes at a restart): strike again, as a source-less duplicate does (audio.js noteOn)
    if (!routed_ && !aimed) return ns.size() == 1 ? noteOnTouch(n, vel, when, touch ? &kbd : nullptr, own) : true;
    releaseSrc(s, n, when);
  }
  if (routed_ || aimed) return pressFiltered(s, n, vel, when, touch ? &kbd : nullptr, own);
  const bool first = ns.empty();
  ns.push_back(s);
  if (!first) {  // controller.js heldCount > 0: the note already sounds for another source; this one joins it
    auto it = sounding_.find(n);
    if (it != sounding_.end())
      for (Entry &e : it->second) {
        if (e.plugin && !own.plugin && !retake(e, n, vel, kbd, tOf(when), own))
          takeOver(e, n, tOf(when));  // ATTACK (D73)
        if (e.own) e.holders.push_back(s);  // a filtered voice still sounding from before the filters went away
      }
    return true;
  }
  return noteOnTouch(n, vel, when, touch ? &kbd : nullptr, own);
}

bool Perform::pressFiltered(std::uint16_t s, int n, int vel, double when, const Touch *kbdTouch, NoteOwn own) {
  noteInput(when);
  SleepCall held{SleepCall::NoteOn, n, vel, false, kbdTouch != nullptr, kbdTouch ? *kbdTouch : Touch{}, s, own};
  if (sleep_->hold(held)) return true;  // played at the wake ramp's start, in order (W3A)
  const double t = tOf(when);
  if (fadeSeq_) {  // as noteOnTouch: the next noteOn after fadeOutAll restores the master instantly
    fadeSeq_ = 0;
    ParamOut g(*this, UnitSlot::MasterChain, kMasterFadeGain);
    wa::rampTo(g, 1.0, t, 0.005);
    syncMidi(t);  // MIDIOUT (D103)
  }
  std::vector<std::uint16_t> &ns = noteSrc_[n];
  std::vector<Entry> &entries = sounding_[n];
  // voices started without filters were held by every source of the note: give them those holders now, so this
  // source (which may not reach their layers) does not hold them too
  for (Entry &e : entries)
    if (!e.own) {
      e.own = true;
      e.holders = ns;
    }
  ns.push_back(s);
  held_.insert(n);
  const Touch kbd = kbdTouch ? *kbdTouch : Touch::preset(1);
  const Src &src = srcs_[s - 1u];
  const SongGraph &sg = m_.songGraph();
  for (int i = 0; i < kMaxSlots; ++i) {
    const Channel *ch = sg.liveChannel(i);
    if (!ch || !ch->hasInst) continue;
    if (!accepts(i, inputs_[i], src)) continue;  // this layer listens to another keyboard / channel
    const SlotPatch &c = m_.patch().slots[i];
    // PLAYNOTES (D67): a note aimed at this place plays whatever its key range (the plugin chose the place)
    if (src.slot < 0 && (n < c.spec.lowNote || n > c.spec.highNote)) continue;
    auto same = std::find_if(entries.begin(), entries.end(), [&](const Entry &e) { return e.ch == ch->id; });
    if (same != entries.end()) {  // another source holds this note on this layer: one voice, held by both
      if (same->plugin && !own.plugin && !retake(*same, n, vel, kbd, t, own)) takeOver(*same, n, t);  // ATTACK (D73)
      same->holders.push_back(s);
      continue;
    }
    Entry e;
    if (!startSlot(i, *ch, c, n, vel, kbd, t, e, own)) continue;
    e.own = true;
    e.holders.push_back(s);
    entries.push_back(std::move(e));
  }
  ++m_.stats_.notesOn;
  notesChanged(t);
  return true;
}

bool Perform::noteOffSrc(const NoteFrom &from, int note, double when) {
  const std::uint16_t s = srcId(from, when);
  if (!s) return noteOff(note, when);
  return releaseSrc(s, std::clamp(note, 0, 127), when);
}

bool Perform::releaseSrc(std::uint16_t s, int n, double when) {
  auto it = noteSrc_.find(n);
  if (it == noteSrc_.end() || !has(it->second, s)) return true;  // not held by this source: nothing to do
  std::vector<std::uint16_t> &ns = it->second;
  drop(ns, s);
  auto snd = sounding_.find(n);
  const bool own = snd != sounding_.end() &&
                   std::any_of(snd->second.begin(), snd->second.end(), [](const Entry &e) { return e.own; });
  if (!own) {  // note-level netting (no filters): the last source's note-off is today's noteOff
    if (!ns.empty()) {
      if (snd != sounding_.end() && pluginsOnly(ns))  // ARP (D76)
        for (std::size_t k = 0; k < snd->second.size();) {
          if (!snd->second[k].fx) {
            ++k;
            continue;
          }
          Entry x = std::move(snd->second[k]);
          snd->second.erase(snd->second.begin() + static_cast<std::ptrdiff_t>(k));
          x.pedals.clear();
          releaseEntry(x, n, tOf(when), pedal_, 0);
        }
      return true;
    }
    noteSrc_.erase(it);
    return noteOff(n, when);
  }
  noteInput(when);
  const double t = tOf(when);
  // D50: under its keyboard's own pedal once that keyboard has sent one, else under any pedal (the sustain as a
  // whole); with filters gone again, under the sustain as a whole (today's rule)
  const std::uint16_t g = groupOf(srcs_[s - 1u].port);
  const bool ownPedal = routed_ && g && groupKnown_[g - 1u] != 0;
  const bool down = ownPedal ? groupDown(g) : pedal_;
  const std::uint16_t by = ownPedal ? g : std::uint16_t{0};
  std::vector<Entry> &entries = snd->second;
  for (std::size_t k = 0; k < entries.size();) {
    Entry &e = entries[k];
    const bool held = !e.own || has(e.holders, s);  // this source held this layer's voice
    if (e.own) drop(e.holders, s);
    // the last source of the note releases whatever is left (holders are always among the note's sources)
    const bool last = ns.empty() || (e.own && e.holders.empty()) ||
                      (e.fx && pluginsOnly(e.own ? e.holders : ns));  // ARP (D76)
    if (!last) {
      // KBD3 (D50 amendment): another source still holds the voice; this keyboard's pedal, if down, holds it too
      if (routed_ && held && down && !has(e.pedals, by)) e.pedals.push_back(by);
      ++k;
      continue;
    }
    Entry x = std::move(e);
    entries.erase(entries.begin() + static_cast<std::ptrdiff_t>(k));
    if (!routed_) x.pedals.clear();  // filters gone: today's rule, the sustain as a whole (the OR of every pedal)
    releaseEntry(x, n, t, down, by);
  }
  if (ns.empty()) {
    noteSrc_.erase(it);
    sounding_.erase(snd);
    held_.erase(n);
  }
  ++m_.stats_.notesOff;
  notesChanged(t);
  return true;
}

bool Perform::sustainSrc(const NoteFrom &from, bool down, double when) {
  const std::uint16_t p = portId(from.port);
  if (!p) return sustain(down, when);
  nameKeyboard(p, from, when);
  // D50: this keyboard has a pedal (any pedal message counts, also one that changes nothing: the controller sends a
  // keyboard's first CC64 even when it is "up"); remembered whether or not filters are on, so they find it known
  if (const std::uint16_t g = groupOf(p)) groupKnown_[g - 1u] = 1;
  return sustainPort(p, down, when);
}

bool Perform::sustainPort(std::uint16_t p, bool down, double when) {
  if (portDown(p) == down) return true;
  if (!routed_) {  // controller.js updatePedal: the sustain is the OR of the inputs' pedals, sent when it changes
    portPedal_[p - 1u] = down ? 1 : 0;
    const bool any = anyPortDown();
    // kbd3-skeptic F1: a KBD3 pedal left on a still-held voice comes off at its lift here too, so a pedal lifted and
    // pressed again while filters are off no longer holds that voice once they are back (it rang until that pedal's
    // next lift). Sends nothing: an unrouted release ignores these pedals (releaseSrc / noteOff clear them).
    if (!down && !groupDown(groupOf(p))) liftHeld(groupOf(p), !any);
    return any == pedal_ ? true : sustain(any, when);
  }
  if (sleep_->hold(SleepCall{SleepCall::Sustain, 0, 0, down, false, Touch{}, p})) return true;
  noteInput(when);
  const double t = tOf(when);
  portPedal_[p - 1u] = down ? 1 : 0;
  const bool any = anyPortDown();
  if (any != pedal_) {  // the pedal readout, pedal swell and quietFor follow the sustain as a whole
    pedal_ = any;
    if (any) pedalDownAt_ = t;
    syncPedalSwell(t);
  }
  // D50: what this keyboard's pedal held goes once none of its inputs holds it down (two identical keyboards share
  // one); with the sustain as a whole up, also what any pedal held (pedals 0)
  if (!down && !groupDown(groupOf(p))) releasePedaled(groupOf(p), !any, t);
  return true;
}

namespace {
/** KBD3: take the pedals `gone` says are up off `pedals`; true when that emptied it (the last pedal holding it). */
template <class F>
bool liftPedals(std::vector<std::uint16_t> &pedals, F gone) {
  const std::size_t before = pedals.size();
  pedals.erase(std::remove_if(pedals.begin(), pedals.end(), gone), pedals.end());
  return pedals.size() != before && pedals.empty();
}
}  // namespace

void Perform::liftHeld(std::uint16_t group, bool sustainUp) {
  auto mine = [&](std::uint16_t owner) { return (owner != 0 && owner == group) || (sustainUp && owner == 0); };
  for (auto &[n, entries] : sounding_)
    for (Entry &e : entries) liftPedals(e.pedals, mine);
}

void Perform::releasePedaled(std::uint16_t group, bool sustainUp, double t) {
  // this keyboard's pedal is up; with the sustain as a whole up, also any pedal (pedals 0). KBD3: a voice goes when
  // the last pedal holding it is up, so another holder's pedal still down keeps it
  auto mine = [&](std::uint16_t owner) { return (owner != 0 && owner == group) || (sustainUp && owner == 0); };
  liftHeld(group, sustainUp);  // KBD3: keyboards that let go of a still-held voice: their pedal holds no more
  for (std::size_t k = 0; k < pedaled_.size();) {
    if (!liftPedals(pedaled_[k].pedals, mine)) {
      ++k;
      continue;
    }
    const Entry e = pedaled_[k];
    unpedal(k);
    release(e, t);
  }
  for (auto &[ch, mo] : mono_) {
    if (!(mo.pedalHold && mo.notes.empty() && mo.cur) || !liftPedals(mo.pedals, mine)) continue;
    sendOff(ch, mo.curSn, t);
    mo.cur = false;
    mo.pedalHold = false;
  }
}

void Perform::repedal(double t) {
  // filters came on: a note under a keyboard's pedal that is up now (it went up while the sustain as a whole held)
  // would wait for that keyboard's next press; release it (KBD3: once no pedal left on it is down)
  auto up = [&](std::uint16_t o) { return o != 0 && !groupDown(o); };
  // KBD3: the pedals left on still-held voices while filters were off (nothing lifted them then); 0 = the sustain
  auto stale = [&](std::uint16_t o) { return o == 0 ? !pedal_ : !groupDown(o); };
  for (auto &[n, entries] : sounding_)
    for (Entry &e : entries) liftPedals(e.pedals, stale);
  for (std::size_t k = 0; k < pedaled_.size();) {
    if (!liftPedals(pedaled_[k].pedals, up)) {
      ++k;
      continue;
    }
    const Entry e = pedaled_[k];
    unpedal(k);
    release(e, t);
  }
  for (auto &[ch, mo] : mono_) {
    if (!(mo.pedalHold && mo.notes.empty() && mo.cur) || !liftPedals(mo.pedals, up)) continue;
    sendOff(ch, mo.curSn, t);
    mo.cur = false;
    mo.pedalHold = false;
  }
}

void Perform::setLayerInputs(const yyjson_val *cinputs, double when) {
  yyjson_val *arr = const_cast<yyjson_val *>(cinputs);
  bool any = false;
  for (int i = 0; i < kMaxSlots; ++i) {
    LayerInput in;
    yyjson_val *v = yyjson_is_arr(arr) ? yyjson_arr_get(arr, static_cast<std::size_t>(i)) : nullptr;
    if (v && yyjson_is_obj(v)) {
      if (yyjson_val *k = yyjson_obj_get(v, "keyboard"); yyjson_is_str(k)) in.keyboard = yyjson_get_str(k);
      if (in.keyboard.size() > 256) in.keyboard.clear();  // not a device name: Any
      if (yyjson_val *c = yyjson_obj_get(v, "channel"); yyjson_is_num(c)) {
        const double d = yyjson_get_num(c);
        if (d >= 1 && d <= 16 && d == std::floor(d)) in.channel = static_cast<int>(d);
      }
    }
    any = any || !in.any();
    inputs_[i] = std::move(in);
  }
  const bool was = routed_;
  routed_ = any;
  if (routed_ && !was) repedal(tOf(when));
  syncExternal(tOf(when));  // AUHOST (D90)
}

// ---- mono (audio.js _monoTarget / _monoSwitch / _monoOn / _monoOff) ----------------------------------------------

Perform::Mono &Perform::mono(std::uint32_t ch) {
  auto it = mono_.find(ch);
  if (it == mono_.end()) {
    it = mono_.emplace(ch, Mono{}).first;
    it->second.gen = ++monoGen_;
  }
  return it->second;
}

bool Perform::monoTarget(std::uint32_t ch, const SlotPatch &cfg, MonoNote &out) {
  const Mono &M = mono(ch);
  bool any = false;
  for (const MonoNote &x : M.notes) {
    if (!any || (cfg.mono == 2 ? x.phys > out.phys : x.phys < out.phys)) out = x;
    any = true;
  }
  return any;
}

void Perform::monoSwitch(std::uint32_t ch, const MonoNote &target, double t) {
  Mono &M = mono(ch);
  M.pedalHold = false;
  const UnitSlot u = m_.songGraph().instUnitOf(ch);
  if (M.cur && hasLegato(kindOf(ch))) {  // a held current voice glides (instrument legato, 30 ms class)
    // MONO (T14 review; e2-skeptic "for Ryan" 1): audio.js glides only while `cur.voice.state === 'held'`. Whether
    // the voice cap or the D4 limit stole it is known only on the audio thread, so the command carries the strike
    // too: the graph plays NoteOn(target) instead when the unit holds no Held voice of curSn (graph.cpp). The
    // fade of the stolen voice is left out: it is already fading (Killed), and FadeNote touches only Held voices.
    Command c{};
    c.op = Op::LegatoTo;
    c.sub = kLegatoOrStrike;
    c.frame = frameOf(t);
    c.target = static_cast<std::uint32_t>(u);
    c.aux = static_cast<std::uint32_t>(M.curSn & 0xff) | (static_cast<std::uint32_t>(target.sn & 0xff) << 8) |
            (static_cast<std::uint32_t>(std::clamp(target.vel, 0, 127)) << 16);
    c.f.a = target.v > 0 ? target.v : 1e-30;  // as sendNote: a level of exactly 0 must not fall back to vel / 127
    c.f.b = target.plugin ? 1 : 0;  // ATTACK (D73)
    c.f.c = 0;  // the instrument's own glide
    if (u != UnitSlot::Count) send(c);
    M.curPhys = target.phys;
    M.curSn = target.sn;
    M.curId = ++nextHold_;
    return;
  }
  if (M.cur) sendFade(u, M.curSn, t, 0.03);  // legato retrigger: 30 ms crossfade
  // (a retiring channel's mono line keeps playing: audio.js _monoOff -> _monoSwitch on sc, a targeted NoteOn)
  // ATTACK (D72): a mono line swells in once; its next notes go on from the level it has reached (`carry`)
  sendNote(Op::NoteOn, u, target.sn, target.v, t, target.vel, target.fade, M.cur, target.plugin, target.spot);
  M.cur = true;
  M.curPhys = target.phys;
  M.curSn = target.sn;
  M.curId = ++nextHold_;
}

void Perform::monoOn(const Channel &c, int phys, int sn, double v, int vel, double t, NoteOwn own) {
  Mono &M = mono(c.id);
  bool found = false;
  for (MonoNote &x : M.notes)
    if (x.phys == phys) {  // Map.set: an existing key keeps its place
      x.sn = sn;
      x.v = v;
      x.vel = vel;
      x.fade = own.fade;
      x.plugin = own.plugin;
      x.spot = own.spot;
      found = true;
    }
  if (!found) M.notes.push_back({phys, sn, v, vel, own.fade, own.plugin, own.spot});
  MonoNote target{};
  monoTarget(c.id, m_.patch().slots[c.slot], target);
  if (!M.cur || M.curPhys != target.phys || M.pedalHold) monoSwitch(c.id, target, t);
}

void Perform::monoOff(std::uint32_t ch, int phys, double t, const std::vector<std::uint16_t> &pedals) {
  Mono &M = mono(ch);
  M.notes.erase(std::remove_if(M.notes.begin(), M.notes.end(), [phys](const MonoNote &x) { return x.phys == phys; }),
                M.notes.end());
  if (!M.cur || M.curPhys != phys) return;
  const SlotPatch *cfg = cfgOf(ch);
  if (!cfg) return;
  if (!M.notes.empty()) {
    MonoNote target{};
    monoTarget(ch, *cfg, target);
    monoSwitch(ch, target, t);
    return;
  }
  if (!pedals.empty() && cfg->sustain) {
    M.pedalHold = true;  // the pedal only defers the final release
    M.pedals = pedals;   // KBD: whose pedals (D50: keyboards' pedal groups; 0 = the sustain as a whole; KBD3: all)
    const double hold = cfg->pedalHold;
    if (std::isfinite(hold) && hold > 0) {  // a numeric pedalHold fades the held mono note too
      const std::uint32_t gen = M.gen, cur = M.curId;
      m_.sink().at(t + hold, [this, ch, gen, cur, hold](double tt) {
        auto it = mono_.find(ch);
        if (it == mono_.end()) return;
        Mono &m = it->second;
        if (m.gen != gen || !m.pedalHold || !m.cur || m.curId != cur) return;  // a stale timer does nothing
        sendFade(m_.songGraph().instUnitOf(ch), m.curSn, tt, 0.25 * hold);
        m.cur = false;
        m.pedalHold = false;
      });
    }
    return;
  }
  sendOff(ch, M.curSn, t);
  M.cur = false;
}

// ---- ATTACK (D73): the level of a plugin's own notes --------------------------------------------------------------

void Perform::sendLevel(UnitSlot u, std::uint16_t sub, const inst::LevelRamp &r, double secs, double cut, double t) {
  if (u == UnitSlot::Count) return;
  Command c{};
  c.op = Op::PluginLevel;
  c.sub = sub;
  c.frame = frameOf(t);
  c.target = static_cast<std::uint32_t>(u);
  c.f.a = r.to;
  c.f.b = secs;
  c.f.c = cut;
  c.f.d = r.from;
  c.f.e = r.cutFrom;
  send(c);
}

void Perform::pluginLevel(int slot, double level, double secs, double cut, double when, double room) {
  const double t = tOf(when);
  const SongGraph &sg = m_.songGraph();
  const bool settle = !std::isfinite(level);
  const double s = std::clamp(std::isfinite(secs) ? secs : 1.0, inst::kPluginLevelSecMin, inst::kPluginLevelSecMax);
  for (int i = 0; i < kMaxSlots; ++i) {
    if (slot >= 0 && slot != i) continue;
    PlaceLevel &p = levels_[i];
    inst::LevelRamp r;  // settled: 1, open
    if (!settle) {
      r.from = p.ramp.level(t);
      r.to = std::clamp(level, 0.0, inst::kPluginLevelMax);
      r.cutFrom = p.ramp.cut(t);
      r.cutTo = std::isfinite(cut) ? std::clamp(cut, inst::kPluginCutMin, inst::kPluginCutOff) : p.ramp.cutTo;
      r.t0 = t;
      r.dur = s;
    }
    p.ramp = r;
    const bool roomy = !settle && std::isfinite(room);  // AFTERGLOW (D97)
    if (settle) p.room = inst::LevelRamp{0, 0};
    if (roomy) {
      p.room.from = p.room.level(t);
      p.room.to = std::clamp(room, 0.0, inst::kPluginRoomMax);
      p.room.t0 = t;
      p.room.dur = s;
    }
    const std::uint16_t sub = settle ? kLevelSettle : std::uint16_t{0};
    p.ch = 0;
    if (const Channel *ch = sg.liveChannel(i); ch && ch->hasInst) {
      p.ch = ch->id;
      sendLevel(sg.instUnitOf(ch->id), sub, r, r.dur, r.cutTo, t);
      if (roomy) sendLevel(sg.instUnitOf(ch->id), kLevelRoom, p.room, s, 0, t);
    }
    // notes still ringing on the instrument this place had before
    for (int j = 0; j < static_cast<int>(kRetiring); ++j)
      if (const Channel &o = sg.retiring(j); o.live && o.hasInst && o.slot == i)
        sendLevel(sg.instUnitOf(o.id), sub, r, r.dur, r.cutTo, t);
  }
}

void Perform::syncLevel(int slot, std::uint32_t ch, double t) {
  PlaceLevel &p = levels_[slot];
  if (p.ch == ch) return;
  p.ch = ch;
  if (p.room.to != 0 || !p.room.done(t)) {  // AFTERGLOW (D97)
    inst::LevelRamp f = p.room;
    f.from = p.room.level(t);
    sendLevel(m_.songGraph().instUnitOf(ch), kLevelRoom | kLevelFrom, f, std::max(0.0, f.t0 + f.dur - t), 0, t);
  }
  if (p.ramp.atRest(t)) return;  // a new unit is at rest
  inst::LevelRamp r = p.ramp;
  r.from = p.ramp.level(t);
  r.cutFrom = p.ramp.cut(t);
  r.t0 = t;
  r.dur = std::max(0.0, p.ramp.t0 + p.ramp.dur - t);
  sendLevel(m_.songGraph().instUnitOf(ch), kLevelFrom, r, r.dur, r.cutTo, t);
}

void Perform::takeOver(Entry &e, int n, double t) {
  e.plugin = false;
  int sn = e.sn;
  if (e.mono) {
    Mono &M = mono(e.ch);
    for (MonoNote &x : M.notes)
      if (x.phys == n) x.plugin = false;
    if (!M.cur || M.curPhys != n) return;
    sn = M.curSn;
  }
  const UnitSlot u = m_.songGraph().instUnitOf(e.ch);
  if (u == UnitSlot::Count) return;
  Command c{};
  c.op = Op::NoteSource;
  c.frame = frameOf(t);
  c.target = static_cast<std::uint32_t>(u);
  c.aux = static_cast<std::uint32_t>(sn & 0xff);
  send(c);
}

bool Perform::pluginsOnly(const std::vector<std::uint16_t> &srcs) const {
  return std::all_of(srcs.begin(), srcs.end(), [this](std::uint16_t s) { return srcs_[s - 1u].plugin; });
}

bool Perform::retake(Entry &e, int n, int vel, const Touch &kbd, double t, NoteOwn own) {
  const Channel *ch = m_.songGraph().liveChannel(e.slot);
  if (!ch || ch->id != e.ch || !NoteFx::takes(m_.patch().slots[e.slot])) return false;
  Entry was = e, now;
  was.pedals.clear();
  releaseEntry(was, n, t, false, 0);  // first: the effect may play the same note
  startSlot(e.slot, *ch, m_.patch().slots[e.slot], n, vel, kbd, t, now, own);
  now.own = e.own;
  now.holders = std::move(e.holders);
  e = std::move(now);
  return true;
}

void Perform::resetMono() {
  mono_.clear();  // fresh objects per channel (created on use, with a new gen)
}

// ---- panic and fade (audio.js allNotesOff / fadeOutAll) ----------------------------------------------------------

void Perform::allNotesOff(double when) {
  const double t = tOf(when);
  fx_.clear(t);  // ARP (D76)
  Command c{};
  c.op = Op::AllNotesOff;  // 30 ms fade of every voice, slots and retiring channels (graph routing of kAllSlots)
  c.frame = frameOf(t);
  c.target = kAllSlots;
  send(c);
  out_.allOff(t);  // MIDIOUT (D103)
  resetMono();
  sounding_.clear();
  unpedalAll();
  restruck_.clear();
  held_.clear();
  std::fill(std::begin(holders_), std::end(holders_), std::uint8_t{0});  // W3A T07 O7 (controller panic clears too)
  noteSrc_.clear();  // KBD (D42): every source's notes and pedal (controller panic clears heldBySrc / pedalBySrc)
  std::fill(portPedal_.begin(), portPedal_.end(), char{0});
  pedal_ = false;
  depth_ = NAN;  // ALIVE (D99): up for Rig, wherever the foot is, until the pedal moves again
  syncPedalSwell(t);
  swellActive_ = 0;
  const std::string mode = m_.songGraph().routing().bendMode;
  bend_ = 0;
  applyBend(t, mode);
  syncMidi(t);  // MIDIOUT (D103)
  fx::sendDelayPanic(m_, t);
  if (auto *s = m_.service<SoundService>()) s->stopAll("panic", 0.03);  // SOUNDS (D71)
  pluginLevel(-1, NAN, 0, NAN, t);  // ATTACK (D73)
  notesChanged(t);
}

void Perform::fadeOutAll(double seconds, double when) {
  const double t = tOf(when);
  const double s = std::max(0.05, std::isfinite(seconds) && seconds != 0 ? seconds : 6.0);  // Number(s) || 6
  double from = 1;
  if (fadeSeq_) {  // fadeGain.gain.value now: the running exponential glide (floor 1e-4) evaluated at now
    const double now = m_.now();
    const double f0 = std::max(fadeFrom_, wa::kExpFloor);
    if (now <= fadeT0_) from = fadeFrom_;
    else if (now >= fadeT0_ + fadeS_) from = 0;
    else from = f0 * js::pow(wa::kExpFloor / f0, (now - fadeT0_) / fadeS_);
  }
  fadeSeq_ = ++fadeCount_;
  fadeT0_ = t;
  fadeS_ = s;
  fadeFrom_ = from;
  ParamOut g(*this, UnitSlot::MasterChain, kMasterFadeGain);
  wa::glideFrom(g, from, 0.0, t, s);
  const std::uint32_t token = fadeSeq_;
  if (out_.active()) m_.sink().at(t, [this, token](double) { fadeStep(token); });  // MIDIOUT (D103)
  m_.sink().at(t + s, [this, token](double tt) {
    if (fadeSeq_ != token) return;
    fx_.clear(tt);  // ARP (D76)
    Command c{};
    c.op = Op::AllNotesOff;
    c.frame = frameOf(tt);
    c.target = kAllSlots;
    send(c);
    out_.allOff(tt);  // MIDIOUT (D103)
    syncMidi(tt);
    resetMono();
    sounding_.clear();
    unpedalAll();
    restruck_.clear();
    // SOUNDS (D71): silent now, and they must not come back with the next note's master level
    if (auto *snd = m_.service<SoundService>()) snd->stopAll("fade", 0);
    pluginLevel(-1, NAN, 0, NAN, tt);  // ATTACK (D73)
  });
}

bool Perform::fading() const {
  return fadeSeq_ && m_.now() < fadeT0_ + fadeS_;
}

void Perform::endFade() {
  if (!fadeSeq_) return;
  fadeSeq_ = 0;
  ParamOut g(*this, UnitSlot::MasterChain, kMasterFadeGain);
  wa::rampTo(g, 1.0, m_.now(), 0.005);
  syncMidi(m_.now());  // MIDIOUT (D103)
}

void Perform::noteInput(double when) {
  const double t = tOf(when);
  if (t > inputAt_) inputAt_ = t;
}

double Perform::quietFor() const {
  const double now = m_.now();
  if (!sounding_.empty()) return 0;
  if ((pedal_ || !pedaled_.empty()) && now - pedalDownAt_ < kPedalStuckSec) return 0;
  return std::max(0.0, now - inputAt_);
}

// ---- events and state --------------------------------------------------------------------------------------------

void Perform::updateChord(bool force, std::string &chordJson) {
  // audio.js _updateChord: 2 notes that aren't a fifth -> null -> keep the previous readout while notes are held
  ChordInfo next;
  if (!held_.empty()) {
    std::vector<int> pcs;
    for (int n : held_) pcs.push_back(n % 12);
    const bool sharp = m_.song().keyPc >= 0 && spellingSharp(m_.song().keyPc, m_.song().keyMinor);
    if (!chordName(pcs, *held_.begin() % 12, sharp, next)) next = lastChord_;
  }
  if (!force && next.name == lastChord_.name) return;
  lastChord_ = next;
  JsonOut j;
  if (next.name.empty()) {
    chordJson = "null";
    return;
  }
  j.begin().kv("name", next.name).kv("root", next.root).kv("quality", next.quality);
  if (next.bass >= 0) j.kv("bass", next.bass);
  else j.kvRaw("bass", "null");
  if (next.omit5) j.kvBool("omit5", true);
  j.end();
  chordJson = j.take();
}

void Perform::notesChanged(double t) {
  std::string chord;
  updateChord(false, chord);
  JsonOut j;
  j.begin().kv("v", 1).kv("ev", "notes").key("held").beginArray();
  std::vector<int> held(held_.begin(), held_.end());
  for (int n : held) j.elem(n);
  j.endArray();
  if (!chord.empty()) j.kvRaw("chord", chord);
  j.end();
  m_.emit(j.take());
  if (auto *d = dynamic_cast<PerformDrone *>(m_.service("drone"))) d->droneNotesChanged(held, t);
}

std::string Perform::runtimeStateJson() const {
  const WheelValues &w = const_cast<Model &>(m_).songGraph().wheel();
  JsonOut j;
  j.begin().key("wheel").begin().kvRaw("mod", js::numberToString(w.mod)).kvRaw("expr", js::numberToString(w.expr));
  j.kvRaw("vol", js::numberToString(w.vol)).end();
  j.kv("modOwner", modVirtual_ ? "virtual" : "hw").kvBool("faded", fadeSeq_ != 0).end();
  return j.take();
}

std::string Perform::tickRuntimeJson() const {
  // CORE2B: same members as runtimeStateJson + swelling (wheelValuesJson's rule), one object for the tick
  const WheelValues &w = const_cast<Model &>(m_).songGraph().wheel();
  JsonOut j;
  j.begin().key("wheel").begin().kvRaw("mod", js::numberToString(w.mod)).kvRaw("expr", js::numberToString(w.expr));
  j.kvRaw("vol", js::numberToString(w.vol)).end();
  j.kv("modOwner", modVirtual_ ? "virtual" : "hw").kvBool("faded", fadeSeq_ != 0);
  j.kvBool("swelling", swellActive_ != 0).end();
  return j.take();
}

void Perform::statsFields(std::string &out) const {
  out += ",\"sounding\":" + std::to_string(sounding_.size()) + ",\"pedaled\":" + std::to_string(pedaled_.size());
  sleep_->statsFields(out);  // W3A: audioSleep, lastWake
}

void Perform::channelDisposed(std::uint32_t channelId) {
  // audio.js _pollRetiring -> _unpedal(e) for the disposed channel's pedaled notes; its mono state goes with it
  pedaled_.erase(std::remove_if(pedaled_.begin(), pedaled_.end(),
                                [channelId](const Entry &e) { return e.ch == channelId; }),
                 pedaled_.end());
  mono_.erase(channelId);
  fx_.channelGone(channelId);  // ARP (D76)
  external_.erase(channelId);  // AUHOST (D90)
  out_.end(channelId, m_.now());  // MIDIOUT (D103)
  if (auto *s = m_.service<SurroundService>()) s->channelGone(channelId);
}

// ---- Model contract 1.4 members ------------------------------------------------------------------------------------

bool Model::noteOn(int note, int vel, double when, const yyjson_val *touch, double fade) {
  return perf_->noteOnFrom(Perform::kSrcApp, note, vel, when, touch, fade);  // W3A T07 O7
}
void Model::pluginLevel(int slot, double level, double secs, double cut, double when, double room) {
  perf_->pluginLevel(slot, level, secs, cut, when, room);  // INTERFACE-CHANGE(ATTACK) D73
}
bool Model::noteOff(int note, double when) {
  return perf_->noteOffFrom(Perform::kSrcApp, note, when);
}
bool Model::sustain(bool down, double when) {
  return perf_->sustain(down, when);
}
bool Model::noteOnSrc(const NoteFrom &from, int note, int vel, double when, const yyjson_val *touch,
                      double fade) {
  return perf_->noteOnSrc(from, note, vel, when, touch, fade);  // INTERFACE-CHANGE(KBD, D42)
}
bool Model::noteOffSrc(const NoteFrom &from, int note, double when) {
  return perf_->noteOffSrc(from, note, when);
}
bool Model::sustainSrc(const NoteFrom &from, bool down, double when) {
  return perf_->sustainSrc(from, down, when);
}
void Model::setLayerInputs(const yyjson_val *inputs, double when) {
  perf_->setLayerInputs(inputs, when);
}
void Model::pitchBend(double x, double when) {
  perf_->pitchBend(x, when);
}
bool Model::setWheel(std::string_view source, double value, double when, double glide) {
  return perf_->setWheel(source, value, when, glide);
}
bool Model::swell(int start, double when) {
  return perf_->swell(start, when);
}
void Model::allNotesOff(double when) {
  perf_->allNotesOff(when);
}
void Model::fadeOutAll(double seconds, double when) {
  perf_->fadeOutAll(seconds, when);
}
void Model::noteInput(double when) {
  perf_->noteInput(when);
}
std::string Model::wheelValuesJson() const {
  return perf_->wheelValuesJson();
}
std::string Model::runtimeStateJson() const {
  return perf_->runtimeStateJson();
}

// T13 hooks (model/song.h): the retire poll disposed a channel; ~Model (the state is a Model member now: T12 O5)
void performChannelDisposed(const Model &m, std::uint32_t channelId) {
  const_cast<Model &>(m).perform().channelDisposed(channelId);
}
void performForget(const Model &) {}

}  // namespace rig
