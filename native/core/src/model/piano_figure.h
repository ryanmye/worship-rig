// ARP (D76): what a pianist's hands do with a held chord in a slow song (slots.<i>.arp "piano"). One bar at a time.
//
// The left hand rolls the root, fifth, octave and tenth, slower or in one quick gesture, and leaves them ringing; the
// right hand answers higher up in a few notes with a top line that keeps the notes two chords share and otherwise moves
// by step, softer notes under it, and rests. How much is played follows how hard the keys were struck. A chord that
// comes back brings its figure back, varied. Bars belong to phrases of four: the line climbs to the third and the fourth
// leaves room. The bar is the plan of one call; what the hands remember from bar to bar is PianoMind.
//
// Pure: no clock, no engine. The same asks give the same notes (seeded).
#pragma once
#include <cstdint>

namespace rig {

struct PianoMind {
  std::uint32_t bars = 0;     // figures played: the phrase
  std::int8_t top = -1;       // the last note of the top line
  std::int8_t inner = -1;     // the last note under it
  std::int8_t figure = -1;    // the last figure
  std::int8_t root = -1;      // the pitch class the last bar stood on
  std::uint8_t held = 0;      // bars on this chord so far
  std::int8_t was[12] = {-1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1};  // the figure each root had last
};

struct PianoAsk {
  const int *tones = nullptr;  // the chord's sounding notes, ascending
  int count = 0;
  int steps = 8;       // steps to fill (a bar, or half of one that is written in small steps)
  int octaves = 1;     // 1..3: how far up the right hand goes
  double force = 0.5;  // 0..1: how hard the keys were struck
  double feel = 0.5;   // 0..1: how freely
  bool brisk = false;  // the steps are short: fewer of them
  int keyPc = -1;
  bool minor = false;
  std::uint32_t seed = 0;
};

struct PianoNote {
  float at;     // steps from the start of the figure (a half: between two steps)
  int sn;
  float level;  // 0..1 of the player's own velocity
  float late;   // seconds off its place, at feel 0.5
};

struct PianoFigure {
  static constexpr int kMax = 16;
  int count = 0;
  PianoNote notes[kMax];
};

/** How plainly these notes are one chord: 3 a triad (or sus2, sus4), 2 with a seventh or ninth, 1 anything else that has
 *  a name, 0 none. `root`: its pitch class (the lowest note's when it has no name). */
int pianoChord(const int *notes, int count, int &root);

PianoFigure pianoFigure(const PianoAsk &ask, PianoMind &mind);

}  // namespace rig
