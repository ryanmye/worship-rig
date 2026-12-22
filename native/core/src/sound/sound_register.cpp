// Registers the bed unit and the "sound" service (SOUNDS, D71).
#include "api/registry.h"
#include "sound/sound_service.h"

namespace {

rig::Unit *makeSound(const rig::UnitEnv &env, const rig::UnitSpec &) {
  return new rig::sound::SoundUnit(env.sampleRate);
}

rig::Service *makeSoundService(rig::Model &m) {
  return new rig::sound::SoundServiceImpl(m);
}

}  // namespace

void rig_register_sound_sound(rig::Registry &r) {
  r.addUnit(rig::sound::kKindSound, &makeSound);
  r.addService(rig::SoundService::kName, &makeSoundService);
}
