// MIDIOUT (2.11, D103): a place of the song also, or only, plays an external synth (`slots.<i>.midiOut`). Control thread
// only, owned by Perform.
//
// Where it listens: Perform hands every note command to it on its way to the place's instrument (Perform::tapMidi), so
// the synth gets what the instrument gets: after key range, transpose, octave, touch curve, Mono, the pedal's hold,
// Easy Chord and the arpeggiator. A plugin's notes stay inside Rig: they follow a level that MIDI has no word for.
//
// Nothing hangs: what is owed is written down per note, with the port and channel it was struck on, so its note-off
// goes there whatever the song, the setting or the place has become meanwhile. The commands lie in a queue of our own
// and go out when they are due (kAhead), never earlier: what the arpeggiator takes back was never sent.
//
// Time: a message carries the host time at which the same moment of Rig's own sound reaches the output (clockMap), so
// the synth is in time with it. Stamps of one port never go backwards: a note-off can't overtake its note.
#pragma once
#include <cstdint>
#include <deque>
#include <map>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "model/patch.h"
#include "runtime/command.h"

namespace rig {
class Model;
}

namespace rig::midi {

class PortTable;

class MidiOut {
 public:
  static constexpr double kAhead = 0.003;  // s before a message is due that it is handed over
  static constexpr double kStall = 0.3;    // s without the engine's clock moving after which owed note-offs go

  explicit MidiOut(Model &m) : m_(m) {}

  /** False until a song asks for an output: everything else here is behind this one test. */
  bool active() const { return used_; }

  /** What a place (or, `slot` < 0 fields unused) wants its synth's controllers to be. */
  struct Want {
    const MidiOutPatch *out = nullptr;  // null = no output
    bool pedal = false;
    double bend = 0, range = 2;  // -1..1, semitones
    double mod = 0, level = 1;   // 0..1 (level: the wheels on the place's volume and a Fade out; not the fader)
  };

  /** A note command of channel `ch`. True: the instrument inside Rig is not to get it (a place that plays only the synth). */
  bool command(std::uint32_t ch, const MidiOutPatch &out, bool silent, const Command &c, double t);
  /** PANIC and the end of a Fade out: everything off, on every port and channel ever used. */
  void allOff(double t);
  /** The controllers as they should be now; `pedal` = the sustain as a whole. Sends what changed. */
  void controllers(const Want *w, int n, bool pedal, double t);
  /** The song came up (or its setting changed): its program, unless the same one still sounds there. */
  void program(const MidiOutPatch &out, double t, bool unsentOnly = false);
  /** The notes of a channel end now (its output was changed or its place switched off). */
  void end(std::uint32_t ch, double t);
  /** Does channel `ch` still owe a note-off? (A retiring place is kept until it doesn't.) */
  bool holds(std::uint32_t ch) const;
  /** The ports the Mac has changed. True: one we use came (back): programs and controllers are due again. */
  bool ports(const PortTable &t);
  /** Every note off, pedals up, bends straight, and nothing more is sent: the app quits. */
  void close();
  /** Is this message, just arrived at the input `name`, our own, sent back by the device or a virtual bus? */
  bool echo(const std::string &name, const std::uint8_t *b, std::size_t n, std::uint64_t hostNs);

  /** Hands over what is due. */
  void pump();
  /** The control loop's tick: pump, and what is owed when the sound has stopped (`seconds` = wall clock). */
  void tick(double seconds);

  std::size_t owed() const { return voices_.size(); }  // tests
  std::string statsJson() const;

 private:
  struct Port {
    std::string name, id;  // id empty = not there
    bool was = false;      // it has been there
    std::uint64_t last = 0;
    struct Sent {
      std::uint64_t at;
      std::uint8_t b[3], n;
    };
    std::deque<Sent> sent;
    std::vector<std::uint16_t> echoed;  // channel << 8 | note: notes that came back and are held
  };
  struct Dest {
    int port;
    int channel;
    int count[128] = {};
    bool pedal = false, wanted = false, played = false;
    int bend = 8192, mod = 0, expr = 127;  // as sent, or on their way
    double range = 2;
    long program = -1;  // bank << 7 | program
  };
  struct Voice {
    std::uint32_t ch;
    int sn, dest;
    double step;  // the arpeggiator's number, 0 = none
  };
  enum class Kind : std::uint8_t { On, Off, Legato, Cut, AllOff, End, EndDest, Raw };
  struct Ev {
    Kind kind = Kind::Raw;
    std::uint32_t ch = 0;
    int dest = -1, sn = 0, to = 0, keep = -1;
    double step = 0, ring = 0;
    bool end = false, any = false;
    std::uint8_t b[3] = {}, n = 0;  // b[0] = velocity for On / Legato
  };
  using Queue = std::map<std::pair<double, std::uint64_t>, Ev>;

  int destOf(const MidiOutPatch &o);
  bool there(const Dest &d) const { return !ports_[static_cast<std::size_t>(d.port)].id.empty(); }
  bool sounding(int dest) const;
  void push(double t, const Ev &e);
  void raw(int dest, double t, int status, int a, int b = -1);
  void neutral(int dest, double t);
  void run(double t, const Ev &e);
  void strike(int dest, int sn, int vel, double t);
  void lift(int dest, int sn, double t);
  void drop(std::size_t voice, double t);
  void send(Dest &d, const std::uint8_t *b, std::size_t n, double t);
  std::uint64_t hostNow() const;

  Model &m_;
  bool used_ = false, closed_ = false, pumping_ = false;
  std::vector<Port> ports_;
  std::vector<Dest> dests_;
  std::vector<Voice> voices_;
  Queue q_;
  std::uint64_t seq_ = 0, sent_ = 0, echoes_ = 0;
  double armed_ = -1;  // the timer that is set
  double clock_ = -1, clockAt_ = 0;  // tick: the engine's time when it last moved, and when that was
};

}  // namespace rig::midi
