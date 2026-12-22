// STEMS (2.6, D78): what the graph hands the recorder when a take has each part in its own file (rec/parts.h). The graph
// asks the Recorder unit for this once per quantum and calls it only while such a take runs: without one nothing is
// copied and the graph renders exactly what it did.
//
// The tap: a part is a strip's output (after its fader, wheel, EQ and pan) or the drone's own output; Effects is what
// Room, Echo and Chorus (every output pair's, and Surround's room) give back; Sounds is the plugins' recordings; Click is
// there only when the recording has the click. Parts + drone + Effects + Sounds = the mix before Lo-fi and the master.
#pragma once
#include <cstdint>

#include "graph/unit.h"

namespace rig {

/** Tracks 0..15 = the slots (a slot's leaving sounds stay with it). */
enum PartTrack : unsigned {
  kPartDrone = kChannels,
  kPartEffects,
  kPartSounds,
  kPartClick,
  kPartTracks,
};

class PartsTap {
 public:
  /** Audio thread, at the start of a quantum: true while a take with parts runs; clears the quantum's buses. */
  virtual bool beginParts() = 0;
  /** Audio thread: add `bus` to `track`. `own` = the sound of what is set up now (not a leaving channel's). */
  virtual void addPart(unsigned track, const Bus &bus, bool own) = 0;

 protected:
  ~PartsTap() = default;
};

}  // namespace rig
