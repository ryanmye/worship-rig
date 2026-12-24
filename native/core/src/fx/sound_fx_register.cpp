// SOUNDFX (D105): the rows slots.<i>.fx* (fx/sound_fx_spec.h). A row's change sends the sound's whole set to its strip (10 ms
// per slot, latest wins); the effects themselves travel along the first time. The song's tempo goes to every strip.
#include <string>

#include "api/registry.h"
#include "fx/sound_fx.h"
#include "mix/slot_channel.h"
#include "mix/slot_channel_api.h"
#include "model/model.h"
#include "model/song.h"
#include "time/coalescer.h"

namespace rig::fx {
namespace {

class SoundFxService final : public Service {
 public:
  static constexpr const char *kName = "soundfx";
  explicit SoundFxService(Model &m)
      : m_(m), co_([&m](double at, std::function<void(double)> fn) { m.sink().at(at, std::move(fn)); }) {}
  void onCommit(const PatchSpec &, double when) override {
    co_.cancelAll();  // the commit sent the new song's
    tempo_ = m_.song().tempo;
    sendTempo(when);  // its strips were built before it
  }
  void onSongState(const SongState &s) override {
    if (s.tempo == tempo_) return;
    tempo_ = s.tempo;
    sendTempo(-1.0);
  }
  void changed(int slot, double when) {
    co_.push("slots." + std::to_string(slot) + ".fx", when, [this, slot](double t) {
      m_.songGraph().applySoundFx(slot, m_.patch().slots[slot].soundFx, t);
    });
  }

 private:
  void sendTempo(double when) {
    Command c{};
    c.op = opOf(StripOp::FxTempo);
    c.f.a = tempo_;
    for (int i = 0; i < kMaxSlots; ++i)
      if (m_.songGraph().channel(i).live && m_.songGraph().channel(i).soundFx)
        m_.sendUnitOp(stripSlot(static_cast<std::size_t>(i)), c, when);
  }

  Model &m_;
  Coalescer co_;
  double tempo_ = 0;
};

bool onSet(Model &m, const SetRequest &r) {
  if (r.slot < 0 || r.slot >= kMaxSlots) return false;
  if (auto *s = m.service<SoundFxService>()) s->changed(r.slot, r.when >= 0 ? r.when : m.now());
  return true;
}

}  // namespace
}  // namespace rig::fx

void rig_register_fx_sound_fx(rig::Registry &r) {
  r.addService(rig::fx::SoundFxService::kName, [](rig::Model &m) -> rig::Service * { return new rig::fx::SoundFxService(m); });
  r.addSetHandler("slots.<i>.fx", &rig::fx::onSet);
}
