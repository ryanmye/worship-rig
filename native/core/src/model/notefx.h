// ARP (D76): a slot's note effects, Easy Chord and the arpeggiator (slots.<i>.chord / chordBass / arp / arpRate /
// arpOctaves / arpLength). Control thread, owned by Perform.
//
// Where it sits: Perform decides which keys a slot hears (its range, its keyboard, the pedal, who holds a note) exactly
// as before; a key of a slot with an effect on comes here (keyDown) instead of starting its own voice, and leaves when
// Perform would have let its voice go (keyUp). A key the pedal holds stays in (keyPedal). So the pedal, pedal hold,
// ranges, transpose and Easy Transpose, layers per keyboard, PANIC and Fade out mean here what they mean for any note.
// With both effects off (absent fields) nothing here runs. A plugin's notes never come here.
//
// Easy Chord: one key plays a chord of the song's key, built on the key pressed. A key outside the scale plays the
// chord of the scale note just below it (every such key lies between two scale notes a semitone away). One chord at a
// time: the newest key's; a chord the pedal holds goes when the next one comes. The voicing depends on the key alone,
// so the same key always sounds the same: the chord's notes are folded into the octave from the fourth below the
// song's tonic up, which keeps the notes two chords share where they are. A slot on Mono plays the chord's root.
//
// Arpeggiator: the steps lie on a beat grid in engine seconds: the click's own (ClickGrid) while it runs, else one that
// starts with the first key. They are sent kAhead ahead with their exact frames (sample-accurate, no timer decides when
// a note sounds) and taken back (Op::StepCut) when keys, settings or the tempo change.
//
// Feel (arpFeel): 0 plays the grid as it is, every step alike. Above it the line is played as a pianist plays a broken
// chord: the bar's first beat strongest and exactly on time, the beats lighter, the steps between lighter still and a
// few ms loose; it leans into its top note, eases off a note played twice, and follows how hard the keys were last
// struck over a few steps; notes run into each other, the lowest longest; the pattern comes back to its first note with
// the bar, and now and then a step is left out, turns to another note near by, or (on a beat, not too fast) is two notes.
// Order "steps" (SEQ, D106) plays the slot's own pattern (slots.<i>.steps): each step names a place in the chord, so it
// follows whatever is held. Its place comes from the bar (patternPlace), not from the first key: a new chord goes on where
// the pattern is, and a sounding note that the new chord doesn't have turns into the one it has there (follow). A note
// that goes on over several steps has its NoteOff on the way from the start, as any step's (so nothing can hang); it moves
// when the tempo does.
//
// Key note (slots.<i>.keyNote, SEQ): the slot hears one note, the song's key's, whatever is played: held as long as any key
// is, struck again only when all were up; with an order on, that note repeated.
// Order "piano" doesn't run through the notes at all: it plays bars as a pianist's two hands would, under one pedal
// (model/piano_figure.h). Nothing adds up: every step is placed from the grid, never from the step before. Chance is seeded.
#pragma once
#include <cstdint>
#include <deque>
#include <functional>
#include <map>
#include <memory>
#include <vector>

#include "graph/unit.h"
#include "model/patch.h"
#include "model/piano_figure.h"
#include "num/prng.h"
#include "runtime/command.h"

namespace rig {

class Model;
class Perform;
struct Channel;

/** PARAMS enum orders (app/js/shared/params.js). */
enum ArpOrder : int { kArpOff = 0, kArpUp, kArpDown, kArpUpDown, kArpPlayed, kArpRandom, kArpPiano, kArpSteps };
enum ChordKind : int { kChordOff = 0, kChordTriad, kChordSus2, kChordAdd9, kChordOpen };

class NoteFx {
 public:
  static constexpr double kAhead = 0.1;     // steps are sent this long before they sound
  static constexpr double kGather = 0.015;  // a first key waits this long for the rest of its chord
  static constexpr double kSnap = 0.03;     // a key this little before a step of a running grid plays on the step
  static constexpr double kTogether = 0.12;  // keys pressed within this are one chord
  static constexpr double kRing = 0.25;     // with Feel, the last notes ring this long at the most after the keys are up
  static constexpr double kSettle = 0.035;  // a pattern's sounding notes follow a new chord once the hand is still this long
  static constexpr double kFollow = 0.12;   // … if they have at least this long to go
  static constexpr int kKeyNoteBase = 36;   // the key note: C2..B2, before the slot's octave and transpose
  static constexpr double kNoTempo = 90;    // bpm for a song without a tempo

  NoteFx(Model &m, Perform &p) : m_(m), p_(p) {}
  NoteFx(const NoteFx &) = delete;
  NoteFx &operator=(const NoteFx &) = delete;

  /** Keys of this slot come here. (Easy Chord on a Mono slot is only another note for the mono line: chordRoot.) */
  static bool takes(const SlotPatch &c) { return c.arp != kArpOff || c.keyNote || (c.chord != kChordOff && c.mono == 0); }
  /** The scale note a key plays the chord of: `note` (sounding) itself, or the one a semitone below it. */
  static int chordRoot(int note, int keyPc, bool minor);
  /** What one note of an Easy Chord plays at, so that the chord is about as loud as the one key was. */
  static double chordGain(int notes);
  /** The chord's sounding notes, ascending; `out` holds up to 5. Returns how many. */
  static int chordNotes(int note, int keyPc, bool minor, int kind, bool bass, int *out);

  /** A key goes down on a slot that takes() it. Returns its id (> 0). */
  std::uint32_t keyDown(const Channel &ch, const SlotPatch &c, int phys, int vel, double v01, double t);
  /** Its key is up, the pedal holds it. */
  void keyPedal(std::uint32_t ch, std::uint32_t id, double t);
  /** Nothing holds it any more; `fade` > 0 (pedal hold): it fades over that long. */
  void keyUp(std::uint32_t ch, std::uint32_t id, double t, double fade = 0);
  /** PANIC, the end of a Fade out: everything goes, also the steps already sent. */
  void clear(double t);
  /** A setting of the slot changed (-1: a song was committed, any slot's). */
  void slotChanged(int slot, double t);
  /** The tempo, the time signature or the click changed. */
  void clockChanged(double t);
  void channelGone(std::uint32_t ch) { lines_.erase(ch); }
  bool idle() const { return lines_.empty(); }
  /** Times the steps were worked out since the start (tests: a bound on the work per step). */
  std::uint64_t pumps() const { return pumps_; }

 private:
  struct Key {
    std::uint32_t id;
    int phys, note, shift;  // note = the key + the song's transpose; shift = the slot's octave and transpose
    int keyPc;  // the song's key when it was pressed
    bool minor;
    int vel;
    double v01;
    bool down = true;  // false: only the pedal holds it
    double at = 0;     // pressed
  };
  struct Voice {
    int sn;
    std::uint32_t key;
  };
  struct Step {
    double t, grid;  // when it sounds; its place on the grid
    // the line before it, to go back to when it is taken back
    std::uint64_t pos, serial;
    int last;
    double touch;
    bool fresh;
    PianoMind mind;
    std::shared_ptr<const PianoFigure> figure;
    double figure0;
  };
  struct Ring {  // SEQ (D106): a sounding note of the pattern
    int sn;
    double id;  // its step number (f.e)
    double grid, on, off;
    int at;  // the pattern's step
    char which;
    double v, gain;
    Key key;
  };
  struct Line {
    std::vector<Ring> rings;
    std::uint32_t turn = 0;     // the newest look at them after a key
    std::vector<Key> keys;      // press order
    std::vector<Voice> voices;  // sounding notes of a slot whose arpeggiator is off
    bool running = false;
    std::uint64_t pos = 0;  // the next step's place in the pattern
    double next = 0, lastOn = -1e300;
    std::deque<Step> sent;
    std::uint32_t gen = 0;
    int last = -1;             // the place in the pattern that played last
    std::uint64_t serial = 0;  // steps since it started: what is left to chance hangs on it (and `seed`), so a step
    std::uint32_t seed = 0;    // that is taken back and sent again is the same step
    double touch = 0;          // how hard it is playing: runs after the keys' own velocities
    bool fresh = true;         // the next step starts a new chord: what still rings of the old one ends there
    double again = 0;          // > 0: the chord came just after this step: it plays now, at this time
    PianoMind mind;            // order "piano" (model/piano_figure.h): what the hands remember, the bar they play
    std::shared_ptr<const PianoFigure> figure;
    double figure0 = 0;  // its first step's place on the grid
    int low = -1;        // the bass it struck last, and when
    double lowAt = -1e300;
  };
  struct Beats {  // one stretch of steady tempo
    double t0 = 0, beat0 = 0, spb = 60 / kNoTempo, bar0 = 0;
    double quarters = 1;  // quarter notes per beat (1.5 in 6/8 and 12/8)
    double bar = 4;       // beats per bar
  };
  struct Place {  // of a step in its bar
    bool down, half, beat;
    double inBar;
  };
  struct Tone {
    int sn;
    const Key *key;
  };

  /** Runs fn(t) now, or (an event given for later) shortly before t, in the order of the calls. */
  void at(double t, std::function<void(double)> fn);
  const SlotPatch *cfg(std::uint32_t ch) const;
  static const Key *source(const Line &L);  // the key whose chord plays
  std::vector<Tone> tones(const Line &L, const SlotPatch &c) const;
  /** Order "piano": the chord the hand means at t. New keys take the place of older ones that are being let go, but a
   *  finger may stay on a note both chords have (what makes the plainer chord), and an old key far below is the bass. */
  std::vector<Tone> hand(const Line &L, const SlotPatch &c, double t) const;
  bool turns(const Line &L, const SlotPatch &c, double t) const;  // the key just added makes it another chord
  void addKey(std::uint32_t ch, Key k, double t);
  // sustained notes
  void sound(std::uint32_t ch, Line &L, const SlotPatch &c, double t);
  void release(std::uint32_t ch, Line &L, std::uint32_t key, double t, double fade);
  // steps
  void start(std::uint32_t ch, Line &L, const SlotPatch &c, double t);
  void stop(std::uint32_t ch, Line &L, double t, bool end);
  void requeue(std::uint32_t ch, Line &L, double t, bool restart, bool regrid);
  void pump(std::uint32_t ch);
  void sendStep(std::uint32_t ch, Line &L, const SlotPatch &c, const Place &at, double until);
  void sendPiano(std::uint32_t ch, Line &L, const SlotPatch &c, const std::vector<Tone> &tones, const Place &at,
                 double until, Step &s);
  // SEQ (D106)
  /** The step a pattern of `count` steps has at grid time t; `used` = the steps it plays before it starts again. A
   *  pattern starts with a bar: one longer than the bar plays as many whole bars as it has. */
  int patternPlace(int count, int rate, double t, int &used);
  void sendPattern(std::uint32_t ch, Line &L, const SlotPatch &c, std::vector<Tone> tones, const Place &at, double until,
                   Step &s);
  /** Seconds the note that plays at grid time t still has from there (0: a rest). */
  double patternNote(const SlotPatch &c, double t);
  static std::vector<Tone> pick(const std::vector<Tone> &tones, char which);  // tones ascending
  void follow(std::uint32_t ch, Line &L, const SlotPatch &c, double t);
  void retime(std::uint32_t ch, Line &L, const SlotPatch &c, double t);
  void moveOff(std::uint32_t ch, Ring &r, double t, double off);
  void sendOne(std::uint32_t ch, int sn, const Key &k, double v01, double gain, const SlotPatch &c, double on,
               double off);
  Beats freeBeats(double t0) const;
  Place placeOf(double t) const;
  void cut(std::uint32_t ch, double t, bool end, double ring = 0);
  std::int64_t frameAt(double t) const;
  void post(std::uint32_t ch, Command c, std::int64_t frame);
  // the grid
  double songSpb() const;
  double nextStep(int rate, double after);
  double stepSec(int rate) const;

  Model &m_;
  Perform &p_;
  std::map<std::uint32_t, Line> lines_;  // by SongGraph channel id: a song change leaves a held line on its instrument
  Beats beats_;                          // the grid without the click; while the click runs, its present stretch
  std::uint32_t nextKey_ = 0, gen_ = 0;
  std::uint64_t stepId_ = 0, pumps_ = 0;
  std::uint32_t lines0_ = 0;  // lines started
  struct Touch {
    double level = 0, at = -1e300;
    PianoMind mind;
  };
  Touch touched_[kMaxSlots];  // how hard each place's last line played, for the next chord
};

}  // namespace rig
