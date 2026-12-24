// T02 helpers around the frozen SlotChannel interface (mix/slot_channel.h): the StripOp payloads and the control-side
// "strip" service (10 ms coalescing of the strip rows, fx.js Coalescer; contract 2.3 "co").
#pragma once
#include <cstdint>
#include <memory>

#include "fx/sound_fx.h"
#include "graph/unit.h"
#include "mix/slot_eq.h"
#include "model/services.h"
#include "surround/field.h"
#include "time/coalescer.h"

namespace rig {

class Model;

/** StripOp::SetEq aux values (the payload type travelling in Command::p.ptr). */
enum SlotEqChangeKind : std::uint32_t {
  kEqChangeSet = 1,    // SlotEqChange: SlotEq.set(spec, when, step) (fx.js Channel.setEq)
  kEqChangeStore = 2,  // SlotEqChange: only record the slot's stored EQ (audio.js cfg.eq, read by eqAudition 'on')
};

/** Payload of StripOp::SetEq with aux = kEqChangeSet. Sent with frame kFrameNow (applied at call time, as the JS). */
struct SlotEqChange : Owned {
  SlotEqSpec spec;   // resolved + stored rows
  double when = 0;   // automation time (s)
  bool step = false;  // fresh channel: set instantly
};

/** SOUNDFX (D105): payload of StripOp::SoundFx. `made` = the effects themselves, for a strip built without any. */
struct SoundFxChange : Owned {
  fx::SoundFxSpec spec;
  std::unique_ptr<fx::SoundFx> made;
};
/** Send SoundFx to the strip of channel `slot` at `when`; `make`: that strip has none yet. */
bool sendSoundFx(Model &m, int slot, const fx::SoundFxSpec &spec, bool make, double when);

/** Send SetEq(spec, when, step) to the strip of channel `slot` (0..15) now. False when no strip is attached. */
bool sendSlotEq(Model &m, int slot, const SlotEqSpec &spec, double when, bool step = false);
/** Record the slot's stored EQ in its strip now (no audible change; what eqAudition 'on' restores). */
bool sendSlotEqStored(Model &m, int slot, const SlotEqSpec &spec);
/** Payload of StripOp::Placed (SURROUND, D75): the strip a plugin's placed voices go through, beside the strip itself:
 *  the same fader, wheel, EQ and sends (the strip's own params drive both), with width and pan at rest, because those
 *  treat the two ears differently and would flatten the picture. */
struct PlacedStrip : Owned {
  explicit PlacedStrip(const SlotEqSpec &spec) : eq(spec) {}
  SlotEqChains eq;
  int tail = 0;
  surround::Field::ToRoom room;  // what the room round the listener gets of it now
};

/** Send Placed to the strip unit `strip` (Strip* or RetireStrip*), whose stored EQ is `eq`. */
bool sendPlacedStrip(Model &m, UnitSlot strip, const SlotEqSpec &eq, double when);
/** Send SetSlotWidth(width, when) to the strip of channel `slot` now. */
bool sendSlotWidth(Model &m, int slot, double width, double when);
/** Send SetWidthDefault(d) (instrument widthDefault; steps the effective width) to the strip of `slot` at `when`. */
bool sendWidthDefault(Model &m, int slot, double widthDefault, double when);

/** Per-engine control state of the strip rows (registered as service "strip"). */
class StripService : public Service {
 public:
  static constexpr const char *kName = "strip";
  explicit StripService(Model &m);
  void onCommit(const PatchSpec &, double when) override;
  Coalescer &coalescer() { return co_; }

 private:
  Model &m_;
  Coalescer co_;
};

}  // namespace rig
