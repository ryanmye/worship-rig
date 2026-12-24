#include "midi/midi_out.h"

#include <algorithm>
#include <cmath>
#include <cstring>

#include "bridge/json_out.h"
#include "midi/midi_service.h"
#include "midi/port_table.h"
#include "model/model.h"

namespace rig::midi {
namespace {

constexpr std::uint64_t kEchoNs = 40'000'000, kEchoNoteNs = 250'000'000, kEarlyNs = 2'000'000;
constexpr std::size_t kSentKept = 512;

int cc7(double x) { return static_cast<int>(std::lround(127 * std::clamp(x, 0.0, 1.0))); }

}  // namespace

// ---- where to -----------------------------------------------------------------------------------------------------

int MidiOut::destOf(const MidiOutPatch &o) {
  if (!o.on()) return -1;
  int port = -1;
  for (std::size_t i = 0; i < ports_.size(); ++i)
    if (ports_[i].name == o.port) port = static_cast<int>(i);
  if (port < 0) {
    port = static_cast<int>(ports_.size());
    Port p;
    p.name = o.port;
    if (auto *ms = dynamic_cast<MidiServiceImpl *>(m_.service(MidiService::kName)))
      if (const rig::midi::Port *x = ms->table().byName(o.port, false)) p.id = x->id, p.was = true;
    ports_.push_back(std::move(p));
  }
  for (std::size_t i = 0; i < dests_.size(); ++i)
    if (dests_[i].port == port && dests_[i].channel == o.channel) return static_cast<int>(i);
  Dest d{};
  d.port = port;
  d.channel = o.channel;
  dests_.push_back(d);
  used_ = true;
  return static_cast<int>(dests_.size()) - 1;
}

bool MidiOut::sounding(int dest) const {
  return std::any_of(voices_.begin(), voices_.end(), [dest](const Voice &v) { return v.dest == dest; });
}

bool MidiOut::holds(std::uint32_t ch) const {
  return std::any_of(voices_.begin(), voices_.end(), [ch](const Voice &v) { return v.ch == ch; }) ||
         std::any_of(q_.begin(), q_.end(), [ch](const auto &x) { return x.second.ch == ch; });
}

bool MidiOut::ports(const PortTable &t) {
  bool came = false;
  for (std::size_t i = 0; i < ports_.size(); ++i) {
    Port &p = ports_[i];
    const rig::midi::Port *x = t.byName(p.name, false);
    const std::string id = x ? x->id : std::string();
    if (id == p.id) continue;
    p.id = id;
    p.sent.clear();
    p.echoed.clear();
    for (std::size_t k = 0; k < dests_.size(); ++k) {
      Dest &d = dests_[k];
      if (d.port != static_cast<int>(i)) continue;
      const int dest = static_cast<int>(k);
      // gone: what sounded there can't be told anything. Back: whatever it was left with goes, and it is set up again
      voices_.erase(std::remove_if(voices_.begin(), voices_.end(), [dest](const Voice &v) { return v.dest == dest; }),
                    voices_.end());
      for (auto q = q_.begin(); q != q_.end();) q = q->second.dest == dest ? q_.erase(q) : std::next(q);
      std::memset(d.count, 0, sizeof d.count);
      Dest fresh{};
      fresh.played = d.played;
      fresh.port = d.port;
      fresh.channel = d.channel;
      fresh.wanted = d.wanted;
      d = fresh;
      if (id.empty() || !p.was || !d.played) continue;
      const double now = m_.now();
      raw(dest, now, 0xb0, 64, 0);
      raw(dest, now, 0xb0, 123, 0);
      raw(dest, now, 0xb0, 120, 0);
      raw(dest, now, 0xb0, 121, 0);
      raw(dest, now, 0xe0, 0, 64);
    }
    if (!id.empty()) {
      p.was = true;
      came = true;
    }
  }
  return came;
}

// ---- in -----------------------------------------------------------------------------------------------------------

void MidiOut::push(double t, const Ev &e) {
  if (closed_) return;
  q_.emplace(std::make_pair(t, ++seq_), e);
  if (!pumping_) pump();
}

void MidiOut::raw(int dest, double t, int status, int a, int b) {
  Ev e;
  e.dest = dest;
  e.b[0] = static_cast<std::uint8_t>(status | dests_[static_cast<std::size_t>(dest)].channel);
  e.b[1] = static_cast<std::uint8_t>(a);
  e.b[2] = static_cast<std::uint8_t>(std::max(0, b));
  e.n = b < 0 ? 2 : 3;
  push(t, e);
}

bool MidiOut::command(std::uint32_t ch, const MidiOutPatch &out, bool silent, const Command &c, double t) {
  Ev e;
  e.ch = ch;
  e.sn = static_cast<int>(c.aux & 0xff);
  const bool step = (c.sub & kNoteStep) != 0;
  const auto level = [](double v) {
    return static_cast<std::uint8_t>(std::clamp(static_cast<int>(std::lround(v * 127)), 1, 127));
  };
  switch (c.op) {
    case Op::NoteOn: {
      if ((c.sub & kNotePlugin) || !out.on()) return false;
      if (silent) return out.only;
      e.kind = Kind::On;
      e.dest = destOf(out);
      e.step = step ? c.f.e : 0;
      e.b[0] = level(c.f.c * (c.sub & kNoteGain ? c.f.a : 1));
      push(t, e);
      return out.only;
    }
    case Op::NoteOff:
      if (!used_) return false;
      e.kind = Kind::Off;
      e.step = step ? c.f.e : 0;
      push(t, e);
      return false;
    case Op::FadeNote:
      if (!used_ || (c.aux & kFadeNoteKilled)) return false;
      e.kind = Kind::Off;
      e.any = true;
      push(t, e);
      return false;
    case Op::LegatoTo: {
      const bool on = out.on() && !silent && c.f.b == 0;
      if (!used_ && !on) return false;
      e.kind = Kind::Legato;
      e.dest = on ? destOf(out) : -1;
      e.to = static_cast<int>(c.aux >> 8 & 0xff);
      e.b[0] = level(c.f.a);
      push(t, e);
      return out.on() && out.only && c.f.b == 0;
    }
    case Op::StepCut:
      if (!used_) return false;
      e.kind = Kind::Cut;
      e.step = c.f.a;
      e.end = (c.aux & 1u) != 0;
      e.ring = c.aux & 2u ? c.f.b / m_.sink().timeBase().sampleRate : 0;
      e.keep = c.f.c > 0 ? static_cast<int>(c.f.c) - 1 : -1;
      push(t, e);
      return false;
    default:
      return false;
  }
}

void MidiOut::allOff(double t) {
  if (!used_) return;
  Ev e;
  e.kind = Kind::AllOff;
  push(t, e);
  for (Dest &d : dests_) d.pedal = false;
}

void MidiOut::end(std::uint32_t ch, double t) {
  if (!used_) return;
  Ev e;
  e.kind = Kind::End;
  e.ch = ch;
  push(t, e);
}

void MidiOut::neutral(int dest, double t) {
  Dest &d = dests_[static_cast<std::size_t>(dest)];
  if (d.pedal) raw(dest, t, 0xb0, 64, 0);
  if (d.bend != 8192) raw(dest, t, 0xe0, 0, 64);
  if (d.mod) raw(dest, t, 0xb0, 1, 0);
  if (d.expr != 127) raw(dest, t, 0xb0, 11, 127);
  Dest &x = dests_[static_cast<std::size_t>(dest)];
  x.pedal = false;
  x.bend = 8192;
  x.mod = 0;
  x.expr = 127;
}

void MidiOut::controllers(const Want *w, int n, bool pedal, double t) {
  std::vector<Want> want;
  for (int i = 0; i < n; ++i) {
    if (!w[i].out) continue;
    const auto k = static_cast<std::size_t>(destOf(*w[i].out));
    if (want.size() < dests_.size()) want.resize(dests_.size());
    if (!want[k].out) {
      want[k] = w[i];
      continue;
    }
    want[k].pedal = want[k].pedal || w[i].pedal;  // two places on one channel
    want[k].mod = std::max(want[k].mod, w[i].mod);
    want[k].level = std::max(want[k].level, w[i].level);
    if (w[i].bend != 0) want[k].bend = w[i].bend, want[k].range = w[i].range;
  }
  if (!used_) return;
  want.resize(dests_.size());
  for (std::size_t k = 0; k < dests_.size(); ++k) {
    const int dest = static_cast<int>(k);
    const Want &x = want[k];
    dests_[k].wanted = x.out != nullptr;
    if (!there(dests_[k])) continue;
    if (!x.out) {  // the song has gone on; what still sounds keeps its place under the pedal
      if (!sounding(dest)) {
        neutral(dest, t);
      } else if (dests_[k].pedal && !pedal) {
        dests_[k].pedal = false;
        raw(dest, t, 0xb0, 64, 0);
      }
      continue;
    }
    if (x.pedal != dests_[k].pedal) {
      dests_[k].pedal = x.pedal;
      raw(dest, t, 0xb0, 64, x.pedal ? 127 : 0);
    }
    const int bend = std::clamp(static_cast<int>(std::lround(8192 + x.bend * (x.bend < 0 ? 8192 : 8191))), 0, 16383);
    if (bend != dests_[k].bend) {
      if (x.range > 0 && x.range != dests_[k].range) {  // RPN 0, only when it isn't what synths come with (2)
        dests_[k].range = x.range;
        const int semis = std::clamp(static_cast<int>(x.range), 0, 24);
        const int cents = std::clamp(static_cast<int>(std::lround((x.range - semis) * 100)), 0, 99);
        const int rpn[6][2] = {{101, 0}, {100, 0}, {6, semis}, {38, cents}, {101, 127}, {100, 127}};
        for (const auto &r : rpn) raw(dest, t, 0xb0, r[0], r[1]);
      }
      dests_[k].bend = bend;
      raw(dest, t, 0xe0, bend & 0x7f, bend >> 7);
    }
    if (const int mod = cc7(x.mod); mod != dests_[k].mod) {
      dests_[k].mod = mod;
      raw(dest, t, 0xb0, 1, mod);
    }
    // General MIDI's volume curve: twice the controller is 12 dB
    if (const int expr = cc7(std::sqrt(std::clamp(x.level, 0.0, 1.0))); expr != dests_[k].expr) {
      dests_[k].expr = expr;
      raw(dest, t, 0xb0, 11, expr);
    }
  }
}

void MidiOut::program(const MidiOutPatch &out, double t, bool unsentOnly) {
  const int dest = destOf(out);
  if (dest < 0 || out.program < 0 || !there(dests_[static_cast<std::size_t>(dest)])) return;
  if (unsentOnly && dests_[static_cast<std::size_t>(dest)].program >= 0) return;
  const long want = static_cast<long>(std::max(0, out.bank)) << 7 | out.program;
  if (sounding(dest)) {
    if (dests_[static_cast<std::size_t>(dest)].program == want) return;  // the old song's notes ring on under the same sound
    Ev e;  // many synths leave a note stuck, or change its sound, when the program changes under it
    e.kind = Kind::EndDest;
    e.dest = dest;
    push(t, e);
  }
  if (out.bank >= 0) {
    raw(dest, t, 0xb0, 0, out.bank >> 7);
    raw(dest, t, 0xb0, 32, out.bank & 0x7f);
  }
  raw(dest, t, 0xc0, out.program);
  dests_[static_cast<std::size_t>(dest)].program = want;
}

void MidiOut::close() {
  if (closed_ || !used_) return;
  const double now = m_.now();
  allOff(now);
  for (std::size_t k = 0; k < dests_.size(); ++k) neutral(static_cast<int>(k), now);
  pumping_ = true;
  while (!q_.empty()) {
    const auto it = q_.begin();
    const Ev e = it->second;
    q_.erase(it);
    run(now, e);
  }
  closed_ = true;
}

// ---- out ----------------------------------------------------------------------------------------------------------

void MidiOut::pump() {
  if (pumping_ || q_.empty()) return;
  pumping_ = true;
  const double quantum = 128 / m_.sink().timeBase().sampleRate;  // a timer may run this much early (NoteFx::pump)
  while (!q_.empty() && q_.begin()->first.first <= m_.now() + kAhead + quantum) {
    const auto it = q_.begin();
    const double t = it->first.first;
    const Ev e = it->second;
    q_.erase(it);
    run(t, e);
  }
  pumping_ = false;
  if (q_.empty()) return;
  const double at = std::max(q_.begin()->first.first - kAhead, m_.now() + quantum);
  if (armed_ > m_.now() && armed_ <= at) return;
  armed_ = at;
  m_.sink().at(at, [this](double) {
    armed_ = -1;
    pump();
  });
}

void MidiOut::tick(double seconds) {
  if (!used_) return;
  pump();
  const double now = m_.now();
  if (now != clock_ || clock_ < 0) {
    clock_ = now;
    clockAt_ = seconds;
    return;
  }
  if (seconds - clockAt_ < kStall || q_.empty()) return;
  // the sound has stopped (its output was pulled out): steps still to come won't be played, those that sound end here
  for (auto q = q_.begin(); q != q_.end();)
    q = q->second.kind == Kind::On || q->second.kind == Kind::Legato ? q_.erase(q) : std::next(q);
  pumping_ = true;
  while (!q_.empty()) {
    const auto it = q_.begin();
    const Ev e = it->second;
    q_.erase(it);
    run(now, e);
  }
  pumping_ = false;
}

void MidiOut::strike(int dest, int sn, int vel, double t) {
  Dest &d = dests_[static_cast<std::size_t>(dest)];
  const auto n = static_cast<std::uint8_t>(sn);
  if (d.count[sn]) {
    const std::uint8_t off[3] = {static_cast<std::uint8_t>(0x80 | d.channel), n, 64};
    send(d, off, 3, t);
  }
  ++d.count[sn];
  d.played = true;
  const std::uint8_t on[3] = {static_cast<std::uint8_t>(0x90 | d.channel), n, static_cast<std::uint8_t>(vel)};
  send(d, on, 3, t);
}

void MidiOut::lift(int dest, int sn, double t) {
  Dest &d = dests_[static_cast<std::size_t>(dest)];
  if (!d.count[sn] || --d.count[sn]) return;  // struck again meanwhile: the newer note goes on
  const std::uint8_t off[3] = {static_cast<std::uint8_t>(0x80 | d.channel), static_cast<std::uint8_t>(sn), 64};
  send(d, off, 3, t);
}

void MidiOut::drop(std::size_t i, double t) {
  const Voice v = voices_[i];
  voices_.erase(voices_.begin() + static_cast<std::ptrdiff_t>(i));
  lift(v.dest, v.sn, t);
  if (!dests_[static_cast<std::size_t>(v.dest)].wanted && !sounding(v.dest)) neutral(v.dest, t);
}

void MidiOut::run(double t, const Ev &e) {
  const auto dropAll = [&](auto which) {
    for (std::size_t i = 0; i < voices_.size();) {
      if (which(voices_[i])) drop(i, t);
      else ++i;
    }
  };
  switch (e.kind) {
    case Kind::Raw:
      send(dests_[static_cast<std::size_t>(e.dest)], e.b, e.n, t);
      break;
    case Kind::On:
      if (!there(dests_[static_cast<std::size_t>(e.dest)])) break;  // not there: it can't owe a note-off either
      strike(e.dest, e.sn, e.b[0], t);
      voices_.push_back({e.ch, e.sn, e.dest, e.step});
      break;
    case Kind::Off:
      for (std::size_t i = 0; i < voices_.size(); ++i) {
        const Voice &v = voices_[i];
        if (v.ch != e.ch || v.sn != e.sn || (!e.any && v.step != e.step)) continue;
        drop(i, t);
        break;
      }
      break;
    case Kind::Legato: {  // the new note first, so that a synth in mono glides
      std::size_t was = voices_.size();
      for (std::size_t i = 0; i < voices_.size() && was == voices_.size(); ++i)
        if (voices_[i].ch == e.ch && voices_[i].sn == e.sn) was = i;
      const bool had = was < voices_.size();
      if (had && e.sn == e.to && voices_[was].dest == e.dest) break;  // the same note goes on
      if (e.dest >= 0 && there(dests_[static_cast<std::size_t>(e.dest)])) {
        strike(e.dest, e.to, e.b[0], t);
        voices_.push_back({e.ch, e.to, e.dest, 0});
      }
      if (had) drop(was, t);
      break;
    }
    case Kind::Cut: {
      std::vector<double> gone;
      for (auto q = q_.begin(); q != q_.end();) {  // struck after this moment: never
        if (q->second.kind == Kind::On && q->second.ch == e.ch && q->second.step > 0 && q->second.step <= e.step) {
          gone.push_back(q->second.step);
          q = q_.erase(q);
        } else {
          ++q;
        }
      }
      for (auto q = q_.begin(); q != q_.end();) {
        const Ev &x = q->second;
        q = x.kind == Kind::Off && x.ch == e.ch && std::find(gone.begin(), gone.end(), x.step) != gone.end() && x.step > 0
                ? q_.erase(q)
                : std::next(q);
      }
      if (e.end)
        dropAll([&](const Voice &v) { return v.ch == e.ch && v.step > 0 && v.step <= e.step && v.sn != e.keep; });
      if (e.ring > 0) {
        std::vector<Ev> sooner;
        for (auto q = q_.begin(); q != q_.end();) {
          const Ev &x = q->second;
          if (x.kind == Kind::Off && x.ch == e.ch && x.step > 0 && x.step <= e.step && q->first.first > t + e.ring) {
            sooner.push_back(x);
            q = q_.erase(q);
          } else {
            ++q;
          }
        }
        for (const Ev &x : sooner) q_.emplace(std::make_pair(t + e.ring, ++seq_), x);
      }
      break;
    }
    case Kind::End:
      for (auto q = q_.begin(); q != q_.end();) q = q->second.ch == e.ch ? q_.erase(q) : std::next(q);
      dropAll([&](const Voice &v) { return v.ch == e.ch; });
      break;
    case Kind::EndDest:
      dropAll([&](const Voice &v) { return v.dest == e.dest; });
      break;
    case Kind::AllOff: {
      for (auto q = q_.begin(); q != q_.end();) q = q->second.kind != Kind::Raw ? q_.erase(q) : std::next(q);
      std::vector<Voice> all;
      all.swap(voices_);
      for (const Voice &v : all) lift(v.dest, v.sn, t);
      for (Dest &d : dests_) {
        if (!d.played) continue;
        std::memset(d.count, 0, sizeof d.count);
        for (const int c : {64, 123, 120}) {
          const std::uint8_t b[3] = {static_cast<std::uint8_t>(0xb0 | d.channel), static_cast<std::uint8_t>(c), 0};
          send(d, b, 3, t);
        }
      }
      break;
    }
  }
}

std::uint64_t MidiOut::hostNow() const {
  const rig_host *h = hostOf(m_);
  return h && h->host_time_ns ? h->host_time_ns(h->user) : 0;
}

void MidiOut::send(Dest &d, const std::uint8_t *b, std::size_t n, double t) {
  const rig_host *h = hostOf(m_);
  Port &p = ports_[static_cast<std::size_t>(d.port)];
  if (closed_ || !h || !h->midi_send || p.id.empty()) return;
  const std::uint64_t now = hostNow();
  std::uint64_t at = std::max(hostTimeAtOutput(m_, t), p.last ? p.last + 1000 : 0);  // 1 us apart: the order holds
  if (at <= now) at = 0;
  p.last = std::max(at ? at : now, p.last);
  Port::Sent s{at ? at : now, {b[0], n > 1 ? b[1] : std::uint8_t{0}, n > 2 ? b[2] : std::uint8_t{0}},
               static_cast<std::uint8_t>(n)};
  p.sent.push_back(s);
  if (p.sent.size() > kSentKept) p.sent.pop_front();
  ++sent_;
  h->midi_send(h->user, p.id.c_str(), b, n, at);
}

// ---- our own notes, coming back ---------------------------------------------------------------------------------------
// A keyboard with its MIDI thru on, or a virtual bus that is an output and an input: what we send comes in again and would
// be played again, higher with every turn of a transposed place. A message is taken for an echo when the input has the
// name of an output we use and the very same bytes went there a moment ago. A note-off is one only while a note that came
// back is down: a finger that lets go at that moment must be heard.

bool MidiOut::echo(const std::string &name, const std::uint8_t *b, std::size_t n, std::uint64_t hostNs) {
  if (!used_ || n < 2 || n > 3) return false;
  const std::uint64_t at = hostNs ? hostNs : hostNow();
  for (Port &p : ports_) {
    if (p.name != name) continue;
    const int kind = b[0] & 0xf0;
    const bool on = kind == 0x90 && n > 2 && b[2] > 0, off = kind == 0x80 || (kind == 0x90 && !on);
    const auto key = static_cast<std::uint16_t>((b[0] & 0x0f) << 8 | b[1]);
    if (off) {
      const auto e = std::find(p.echoed.begin(), p.echoed.end(), key);
      if (e == p.echoed.end()) return false;
      const auto s = std::find_if(p.sent.begin(), p.sent.end(), [&](const Port::Sent &x) {
        return (x.b[0] & 0xf0) == 0x80 && (x.b[0] & 0x0f) == (b[0] & 0x0f) && x.b[1] == b[1] && at + kEarlyNs >= x.at;
      });
      if (s == p.sent.end()) return false;  // the finger, not the echo
      p.sent.erase(s);
      p.echoed.erase(e);
      ++echoes_;
      return true;
    }
    const std::uint64_t window = on ? kEchoNoteNs : kEchoNs;
    for (auto s = p.sent.begin(); s != p.sent.end(); ++s) {
      if (s->n != n || std::memcmp(s->b, b, n) != 0) continue;
      if (at + kEarlyNs < s->at || at > s->at + window) continue;
      if (on) p.echoed.push_back(key);
      p.sent.erase(s);
      ++echoes_;
      return true;
    }
    return false;
  }
  return false;
}

std::string MidiOut::statsJson() const {
  JsonOut j;
  j.begin().kv("sent", static_cast<double>(sent_)).kv("owed", static_cast<double>(voices_.size()));
  j.kv("queued", static_cast<double>(q_.size())).kv("echoes", static_cast<double>(echoes_)).end();
  return j.take();
}

}  // namespace rig::midi
