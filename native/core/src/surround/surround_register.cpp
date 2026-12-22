// Registers the surround unit and its service (SURROUND, D75).
#include "api/registry.h"
#include "surround/surround_service.h"

namespace {

rig::Unit *makeField(const rig::UnitEnv &env, const rig::UnitSpec &) {
  return new rig::surround::Field(env.sampleRate, new rig::surround::TableRef(env.sampleRate));
}

rig::Service *makeSurroundService(rig::Model &m) {
  return new rig::surround::SurroundServiceImpl(m);
}

}  // namespace

void rig_register_surround_surround(rig::Registry &r) {
  r.addUnit(rig::surround::kKindSurround, &makeField);
  r.addService(rig::SurroundService::kName, &makeSurroundService);
}
