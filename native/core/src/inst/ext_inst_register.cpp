// AUHOST (D90): unit kind "inst.au" and the "ext" service.
#include "api/registry.h"
#include "inst/ext_inst.h"
#include "inst/ext_service.h"
#include "model/patch.h"

namespace {

/** Pure (env + spec only): SongGraph builds these on its worker, and ahead for the songs around the current one. */
rig::Unit *makeExt(const rig::UnitEnv &env, const rig::UnitSpec &spec) {
  if (!spec.patch || spec.channel < 0 || spec.channel >= rig::kMaxSlots) return nullptr;
  const rig::SlotPatch &sp = spec.patch->slots[spec.channel];
  // without a shell that renders them (a phone's page, another computer) the place keeps its strip and is silent
  return new rig::ext::ExtInstrument(
      env.ext ? env.ext->open(sp.instType, sp.instId, sp.instState, env.sampleRate) : nullptr, env.sampleRate);
}

rig::Service *makeService(rig::Model &m) {
  return new rig::ext::ExtService(m);
}

}  // namespace

void rig_register_inst_ext_inst(rig::Registry &r) {
  r.addUnit(rig::ext::kKindAu, &makeExt);
  r.addService(rig::ext::ExtService::kName, &makeService);
}
