// Instrument::apply: core perform opcodes -> Instrument virtuals (inst/instrument.h). Orchestrator-owned.
#include <algorithm>

#include "inst/instrument.h"

namespace rig {

void Instrument::apply(const Command &c) {
  switch (c.op) {
    case Op::NoteOn: {
      const int note = static_cast<int>(c.aux & 0xff), vel = static_cast<int>((c.aux >> 8) & 0xff);
      const double g = c.f.c > 0.0 ? c.f.c : std::clamp(vel, 0, 127) / 127.0;
      if (c.sub & kNoteFade) nextNoteFade(c.f.d, (c.sub & kNoteCarry) != 0);  // INTERFACE-CHANGE(ATTACK) D72
      inst::VoiceTags *const tags = (c.sub & kNotePlugin) ? voiceTags() : nullptr;  // INTERFACE-CHANGE(ATTACK) D73
      if (tags) {
        level_.onNote(levelTime(c.frame));
        tags->tagNext(true, static_cast<int>((c.aux >> 16) & 0xff) - 1);  // SURROUND (D75): its spot, or -1
      }
      inst::VoiceTags *const gained = (c.sub & kNoteGain) ? voiceTags() : nullptr;  // INTERFACE-CHANGE(ARP) D76
      if (gained) gained->gainNext(static_cast<float>(c.f.a));
      else if (c.sub & kNoteGain) nextNoteGain(static_cast<float>(c.f.a));  // INTERFACE-CHANGE(AUHOST) D90
      noteOn(note, vel, static_cast<float>(g), c.frame);
      if (gained) gained->gainNext(1);
      if (tags) tags->tagNext(false, -1);
      break;
    }
    case Op::NoteOff:
      noteOff(static_cast<int>(c.aux & 0xff), c.frame, c.sub == 1);
      break;
    case Op::AllNotesOff:
      allNotesOff(c.frame);
      break;
    case Op::Panic:
      kill();
      break;
    case Op::Sustain:
      if (c.sub == kPedalDepth) pedalAt(c.f.a, c.frame);  // INTERFACE-CHANGE(ALIVE) D99
      else sustain(c.aux != 0, c.frame);
      break;
    case Op::Bend:
      setBendRange(c.f.a, c.f.b, c.frame);
      break;
    case Op::LegatoTo:
      legatoTo(static_cast<int>(c.aux & 0xff), static_cast<int>((c.aux >> 8) & 0xff), c.frame, c.f.c);
      if (inst::VoiceTags *t = voiceTags()) t->retag(static_cast<int>((c.aux >> 8) & 0xff), c.f.b != 0);  // D73
      break;
    case Op::InstParam:
      setParam(c.aux, c.f.a, c.f.b, c.f.c);
      break;
    case Op::ReleaseVoice:
      releaseVoice(c.aux, c.frame, c.f.a);
      break;
    case Op::VoiceCap:  // INTERFACE-CHANGE(T00c) D1
      setVoiceCap(c.aux);
      break;
    case Op::NoteSource:  // INTERFACE-CHANGE(ATTACK) D73
      if (inst::VoiceTags *t = voiceTags()) t->retag(static_cast<int>(c.aux & 0xff), c.sub != 0);
      break;
    case Op::PluginLevel: {
      if (!voiceTags()) break;
      const double t = levelTime(c.frame);
      if (c.sub & kLevelSettle) {
        level_.settle(t);
      } else if (c.sub & kLevelRoom) {  // INTERFACE-CHANGE(AFTERGLOW) D97
        if (c.sub & kLevelFrom)
          level_.moveRoom({c.f.d, c.f.a, inst::kPluginCutOff, inst::kPluginCutOff, t, c.f.b});
        else
          level_.moveRoomFromNow(c.f.a, c.f.b, t);
      } else if (c.sub & kLevelFrom) {
        level_.move({c.f.d, c.f.a, c.f.e, c.f.c, t, c.f.b});
      } else {
        level_.moveFromNow(c.f.a, c.f.b, c.f.c > 0 ? c.f.c : level_.cutTarget(), t);
      }
      break;
    }
    case Op::FadeNote:  // INTERFACE-CHANGE(T14) O-W3-1
      if (c.aux & kFadeNoteKilled)  // INTERFACE-CHANGE(RESTRIKE)
        refadeNote(static_cast<int>(c.aux & 0xff), c.frame, static_cast<std::int64_t>(c.f.b), c.f.a);
      else
        fadeNote(static_cast<int>(c.aux & 0xff), c.frame, c.f.a);
      break;
    default:
      if (isModuleOp(c.op)) applyModule(c);
      break;
  }
}

}  // namespace rig
