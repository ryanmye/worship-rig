#include "surround/surround_service.h"

#include "mix/slot_channel_api.h"
#include "model/model.h"
#include "model/song.h"

namespace rig::surround {
namespace {
const char *nameOf(Mode m) {
  return m == Mode::Headphones ? "headphones" : m == Mode::Speakers ? "speakers" : "off";
}
}  // namespace

bool SurroundServiceImpl::available() const {
  return !(m_.env().config && m_.env().config->profile == RIG_PROFILE_IPAD);
}

/** What plays: Mono output turns it off, low-resource mode plays Headphones as Speakers. */
Mode SurroundServiceImpl::wanted() const {
  if (!available() || m_.song().mono) return Mode::Off;
  return asked_ == Mode::Headphones && m_.lowResource() ? Mode::Speakers : asked_;
}

const char *SurroundServiceImpl::configure(std::string_view mode) {
  asked_ = mode == "headphones" ? Mode::Headphones : mode == "speakers" ? Mode::Speakers : Mode::Off;
  update();
  return this->mode();
}

const char *SurroundServiceImpl::mode() const {
  return nameOf(wanted());
}

void SurroundServiceImpl::ensure() {
  if (!m_.attachedKind(UnitSlot::Surround).empty()) return;
  if (!m_.attachUnit(UnitSlot::Surround, kKindSurround, -1.0)) return;
  for (int i = 0; i < kSpots; ++i)
    if (const Spot &s = spots_[static_cast<std::size_t>(i)]; s.set) {
      const double p[4] = {s.pos.az, s.pos.el, s.pos.dist, s.pos.width};
      spot(i, p, 0, -1.0);
    }
}

void SurroundServiceImpl::update() {
  const Mode want = wanted();
  if (want == now_) return;
  now_ = want;
  if (want != Mode::Off) {
    ensure();
    for (auto &[id, has] : channels_) placedStrip(id, has, -1.0);  // before the mode: a note that sounds now crosses over
  }
  Command c{};
  c.op = opOf(FieldOp::SetMode);
  c.aux = static_cast<std::uint32_t>(want);
  m_.sendUnitOp(UnitSlot::Surround, c, -1.0);
  m_.setAround(want == Mode::Headphones && (sounds_ || !channels_.empty()));
}

void SurroundServiceImpl::placedSound() {
  sounds_ = true;
  if (now_ == Mode::Headphones) m_.setAround(true);
}

bool SurroundServiceImpl::spot(int index, const double (&pos)[4], double secs, double when) {
  if (index < 0 || index >= kSpots) return false;
  Spot &s = spots_[static_cast<std::size_t>(index)];
  s.set = true;
  s.pos = clampPos(Pos{pos[0], pos[1], pos[2], pos[3]});
  if (m_.attachedKind(UnitSlot::Surround).empty()) return true;  // ensure() sends it
  Command c{};
  c.op = opOf(FieldOp::Spot);
  c.aux = static_cast<std::uint32_t>(index);
  c.f.a = s.pos.az;
  c.f.b = s.pos.el;
  c.f.c = s.pos.dist;
  c.f.d = s.pos.width;
  c.f.e = secs;
  return m_.sendUnitOp(UnitSlot::Surround, c, when);
}

void SurroundServiceImpl::placedNote(std::uint32_t id, double when) {
  bool &has = channels_[id];
  if (now_ != Mode::Off) placedStrip(id, has, when);
  if (now_ == Mode::Headphones) m_.setAround(true);
}

void SurroundServiceImpl::placedStrip(std::uint32_t id, bool &has, double when) {
  if (has) return;
  const Channel *ch = m_.songGraph().channelById(id);
  if (!ch) return;
  const UnitSlot u = ch->retire >= 0 ? retireStripSlot(static_cast<std::size_t>(ch->retire))
                                     : stripSlot(static_cast<std::size_t>(ch->slot));
  const SlotPatch &cfg = ch->retire >= 0 ? ch->cfg : m_.patch().slots[ch->slot];
  has = sendPlacedStrip(m_, u, cfg.spec.eq, when);
}

void SurroundServiceImpl::onRateChanged(double sr) {
  if (!m_.attachedKind(UnitSlot::Surround).empty())
    m_.sendOwned(UnitSlot::Surround, opOf(FieldOp::Table), new TableRef(sr), -1.0);
}

}  // namespace rig::surround
