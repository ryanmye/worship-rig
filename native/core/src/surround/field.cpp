#include "surround/field.h"

#include <algorithm>
#include <cmath>
#include <cstring>

#include "num/js_math.h"
#include "surround/fir.h"

namespace rig::surround {

Field::Field(double sr, TableRef *table) : sr_(sr), table_(table) {}

Field::~Field() {
  delete table_;
  for (TableRef *t : old_) delete t;
}

std::uint32_t Field::liveVoices() const {
  std::uint32_t n = 0;
  for (const Pair &p : pairs_) n += p.live ? 1u : 0u;
  return n;
}

void Field::apply(const Command &c) {
  switch (static_cast<FieldOp>(c.op)) {
    case FieldOp::SetMode:
      mode_ = static_cast<Mode>(std::min(c.aux, 2u));
      return;
    case FieldOp::Spot: {
      if (c.aux >= static_cast<std::uint32_t>(kSpots)) return;
      const Pos p = clampPos(Pos{c.f.a, c.f.b, c.f.c, c.f.d});
      const bool heard = std::any_of(std::begin(pairs_), std::end(pairs_), [&](const Pair &x) {
        return x.live && x.spot == static_cast<int>(c.aux);
      });
      if (heard && mix_.on()) spots_[c.aux].to(p, c.f.e, now_);
      else spots_[c.aux].jump(p);
      return;
    }
    case FieldOp::Table: {
      auto *t = static_cast<TableRef *>(static_cast<Owned *>(c.p.ptr));
      if (!t) return;
      ++tables_;
      std::swap(table_, t);
      for (TableRef *&o : old_)
        if (!o) {
          o = t;
          break;
        }  // more than 4 rates in one quantum: leak, never free here
      return;
    }
  }
}

void Field::process(const RenderContext &ctx, UnitIO &) {
  for (TableRef *&o : old_)
    if (o) {
      giveBack(ctx, o);
      o = nullptr;
    }
  now_ = static_cast<double>(ctx.frame0) / sr_;
  const float step = static_cast<float>(static_cast<double>(kQ) / (kModeSec * sr_));
  const auto move = [step](float v, bool up) { return up ? std::min(1.0f, v + step) : std::max(0.0f, v - step); };
  mix_.head0 = head_;
  mix_.speak0 = speak_;
  head_ = move(head_, mode_ == Mode::Headphones);
  speak_ = move(speak_, mode_ == Mode::Speakers);
  if (const float sum = head_ + speak_; sum > 1) {  // turned over in the middle of a turn: never more than whole
    head_ /= sum;
    speak_ /= sum;
  }
  mix_.head1 = head_;
  mix_.speak1 = speak_;
  for (Pair &p : pairs_) {
    if (!p.live) continue;
    // the owner renders its pairs every quantum; one that is gone (or silent long enough) leaves them
    if (!p.used && ++p.idle > kIdle) p.live = false;
    if (p.used) p.idle = 0;
    p.used = false;
  }
}

int Field::join(const void *owner, int spot) {
  if (spot < 0 || spot >= kSpots) return -1;
  int free = -1, again = -1, near = -1;
  double best = 1e9;
  const Pos want = spots_[spot].at(now_);
  for (int i = 0; i < kPairs; ++i) {
    const Pair &p = pairs_[i];
    if (!p.live) {
      if (p.owner == owner && p.spot == spot) again = i;  // it knows this sound's level
      if (free < 0) free = i;
      continue;
    }
    if (p.owner != owner) continue;
    if (p.spot == spot) return i;
    const Pos q = spots_[p.spot].at(now_);
    const double k = js::kPi / 180, c = std::sin(q.el * k) * std::sin(want.el * k) +
                                        std::cos(q.el * k) * std::cos(want.el * k) * std::cos((q.az - want.az) * k);
    if (-c < best) {
      best = -c;
      near = i;
    }
  }
  const int i = again >= 0 ? again : free;
  if (i < 0) return near;
  Pair &p = pairs_[i];
  if (again < 0) p.placer.forget();
  p.owner = owner;
  p.spot = spot;
  p.live = true;
  p.used = false;
  p.idle = 0;
  p.table = tables_;
  p.placer.reset(want);
  return i;
}

float *const *Field::bus(int pair) {
  Pair &p = pairs_[pair];
  if (!p.used) {
    std::memset(p.in, 0, sizeof p.in);
    p.used = true;
  }
  return p.ch;
}

Field::ToRoom Field::toRoom(double metres) const {
  const RoomShare s = roomShare(metres);
  const float speak = head_ + speak_ > 0 ? speak_ / (head_ + speak_) : 0;
  return {s.early / s.direct * (1 - 0.292f * speak), s.late / s.direct};  // speakers: reflections 3 dB down
}

void Field::feed(const float *const ear[2], ToRoom &at, const ToRoom &to) {
  if (!mix_.on()) return;
  if (at.early == 0 && at.late == 0) at = to;  // its first sound: the attack has its reflections
  const ToRoom was = at;
  const float c = std::min(1.0f, static_cast<float>(static_cast<double>(kQ) / (0.05 * sr_)));
  at.early += c * (to.early - at.early);
  at.late += c * (to.late - at.late);
  table_->room.feed(ear, was.early, at.early, was.late, at.late);
}

float Field::aroundSends(bool end) const {
  const float h = end ? mix_.head1 : mix_.head0, s = end ? mix_.speak1 : mix_.speak0;
  return h + s > 0 ? h / (h + s) : mix_.head() ? 1.0f : 0.0f;
}

void Field::finish(const Bus *reverb, const Bus *delay, Bus &out) {
  Room &room = table_->room;
  if (!mix_.on()) {
    roomUsed_ = false;
    return;
  }
  if (!roomUsed_) room.clear();  // what rang when Surround went off is over
  roomUsed_ = true;
  if (reverb) room.spread(*reverb, false);
  if (delay) room.spread(*delay, true);
  Bus y;
  y.clear(2);
  float *const to[2] = {y.ch[0], y.ch[1]};
  room.render(mix_, table(), to);
  out.add(y);
}

bool Field::render(const void *owner, float width, Bus &out) {
  bool any = false;
  double in = 1e-20, direct = 1e-20, early = 0, late = 0;
  for (Pair &p : pairs_) {
    if (!p.live || p.owner != owner) continue;
    if (!p.used) std::memset(p.in, 0, sizeof p.in);
    if (!any) out.clear(2);
    any = true;
    if (p.table != tables_) {
      p.table = tables_;
      p.placer.refresh();
    }
    float *const to[2] = {out.ch[0], out.ch[1]};
    const Pos at = spots_[p.spot].at(now_);
    const RoomShare s = roomShare(at.dist);
    const ToRoom r = toRoom(at.dist);
    p.loud += 0.05 * (static_cast<double>(energy(p.ch[0]) + energy(p.ch[1])) - p.loud);
    in += p.loud;
    direct += p.loud * static_cast<double>(s.direct * s.direct);
    early += p.loud * static_cast<double>(s.direct * s.direct * r.early * r.early);
    late += p.loud * static_cast<double>(s.direct * s.direct * r.late * r.late);
    p.placer.process(p.ch, at, width, s.direct, mix_, table(), sr_, to);
  }
  if (any && in > 1e-19) toRoom_ = {static_cast<float>(std::sqrt(early / direct)), static_cast<float>(std::sqrt(late / direct))};
  return any;
}

}  // namespace rig::surround
