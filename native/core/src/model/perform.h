// Perform (T14): the perform half of audio.js on the control thread, as real Model state (Model::perform(),
// INTERFACE-CHANGE(T14) in model/model.h). Replaces the STOPGAP(T12) overlay that kept notes in a global map.
//   perform.cpp  notes (split, transpose, touch curves, re-strike), pedal (sustain, pedalHold timers), mono / legato,
//                allNotesOff (panic), fadeOutAll, noteInput / quietFor, the `notes` / `chord` events, state JSON
//   wheels.cpp   wheels (pickup, virtual glide, swell), _applyWheels' FX / drone / master part + macro.wash, the bend
//                modes (pitch, morph, drone-swell, tape), routing / commit hooks (neutral bend, pedal swell)
//   chords.cpp   shared/chords.js chordName + music.js spelling (the held-chord readout)
// JS references are app/js/engine/audio.js line numbers. Notes record the channel ID they were started on (T13): a
// note-off or pedal-up resolves its target through SongGraph::instUnitOf(id) (live Inst<i>, RetireInst<j>, or gone).
//
// Voice addressing (DECISIONS O-W3-1): the Model holds the pedal, so a pedaled voice is still Held in its
// instrument; "fade that one voice" (re-strike 250 ms since RESTRIKE 2.0.2, pedalHold 25 % of the hold, mono
// retrigger 30 ms) is
// Op::FadeNote(sounding note) on the channel's instrument.
#pragma once
#include <cstdint>
#include <map>
#include <memory>
#include <set>
#include <string>
#include <string_view>
#include <vector>

#include "graph/unit.h"
#include "inst/source_level.h"
#include "midi/midi_out.h"
#include "model/notefx.h"
#include "model/patch.h"
#include "runtime/command.h"

struct yyjson_val;

namespace rig {

class Model;
class Sleep;  // model/sleep.h (W3A): audio sleep / wake queueing
struct Routing;
struct Channel;

/** What perform needs from the drone (T16). The "drone" service implements it next to DroneService (multiple
 *  inheritance); while it does not, these calls are no-ops. All on the control thread, `t` = engine seconds. */
class PerformDrone {
 public:
  virtual ~PerformDrone() = default;
  /** audio.js _applyWheels: rampTo(drone.wheel.gain, factor('drone.gain'), t, tc). */
  virtual void droneWheel(double gain, double t, double tc) {
    (void)gain, (void)t, (void)tc;
  }
  /** audio.js _syncPedalSwell -> drone.pedalSwell(on, t) (routing swell.pedal while the sustain pedal is down). */
  virtual void dronePedalSwell(bool on, double t) {
    (void)on, (void)t;
  }
  /** bend mode 'drone-swell': drone.bendSwell(x, t), x in -1..1. */
  virtual void droneBendSwell(double x, double t) {
    (void)x, (void)t;
  }
  /** audio.js _notesChanged -> drone.notesChanged(held, t) (chord follow). `held` = physical notes, ascending. */
  virtual void droneNotesChanged(const std::vector<int> &held, double t) {
    (void)held, (void)t;
  }
  /** audio.js commit -> drone.songChanged({when: t}). */
  virtual void droneSongChanged(double t) { (void)t; }
};

/** The chord readout of shared/chords.js chordName (null = name empty). */
struct ChordInfo {
  std::string name;  // "" = no chord (null)
  int root = 0;
  std::string quality;
  int bass = -1;  // -1 = null
  bool omit5 = false;
};
/** shared/chords.js chordName(pcs, bassPc, pref) (pref: true = 'sharp'). False = null. */
bool chordName(const std::vector<int> &pcs, int bassPc, bool sharp, ChordInfo &out);
/** shared/music.js spellingPreference(pc, minor) === 'sharp'. */
bool spellingSharp(int pc, bool minor);

/** shared/touch-curve.js compileTouch + touchAt. */
struct Touch {
  double g = 1, lo = 0, span = 1, top = 127;
  bool linear = true;
  static Touch compile(double shape, double min, double max, double top);
  static Touch preset(int velocityCurve);  // slots.<i>.velocityCurve enum: soft|normal|hard|fixed|custom
  double at(double vel127) const;
};

/** INTERFACE-CHANGE(KBD, D42): where a note or a pedal came from (`play {from}`): the input (the controller's input
 *  id; '@kb' / '@ui' for the computer keys and the on-screen keys), the keyboard's device name (what a layer's
 *  Keyboard matches) and the MIDI channel 1..16 (0 = none). The pedal belongs to the input (port); notes to the input
 *  and channel. KBD2 (D50): a pedal holds the notes of its keyboard (its device name, so a re-plug keeps it);
 *  '@kb' / '@ui' play every layer. */
struct NoteFrom {
  std::string port, keyboard;
  int channel = 0;
  // INTERFACE-CHANGE(PLAYNOTES, D67): a plugin note aimed at one place (slot 0..kMaxSlots-1; -1 = every place whose
  // key range covers it, as a keyboard plays). Capability "noteSlot", minor 8.
  int slot = -1;
  int spot = -1;  // SURROUND (D75): a plugin's note: its spot round the listener (0..15), -1 = none
};

/** ATTACK (D72 / D73): what a note brings beside its key: its own fade-in (s, NaN = each slot's `attack`) and whether it
 *  is a plugin's (its level is Perform::pluginLevel's). SURROUND (D75): a plugin's note may have a spot. */
struct NoteOwn {
  double fade = NAN;
  bool plugin = false;
  int spot = -1;
};

/** KBD (D42): a layer's input filter (`song {inputs}`), as the controller sends it: an empty keyboard = any keyboard
 *  (also a named one that is not connected: the controller's fallback), channel 0 = any channel. */
struct LayerInput {
  std::string keyboard;
  int channel = 0;
  bool any() const { return keyboard.empty() && channel == 0; }
};

class Perform {
 public:
  explicit Perform(Model &m);
  ~Perform();
  Perform(const Perform &) = delete;
  Perform &operator=(const Perform &) = delete;

  // ---- contract 1.4 (perform.cpp) -------------------------------------------------------------------------------
  // ATTACK (D72): `fade` (here and below) = the note's own fade-in, seconds; NaN = each slot's `attack`
  bool noteOn(int note, int vel, double when, const yyjson_val *touch, double fade = NAN);
  /** T07 review O7 (W3A): one refcount per pitch across the two note paths, as controller.js heldCount does across
   *  its sources. kSrcApp = the bridge `play` ops (Model::noteOn / noteOff: the shim already nets the UI, computer
   *  keyboard and Web MIDI sources), kSrcDirect = the native MIDI direct path (midi/midi_route.cpp, which nets its
   *  own ports / channels). A note-on while the OTHER path holds the pitch only joins (no second engine noteOn); a
   *  note-off releases only when no other path still holds it. One path alone behaves as before (a repeated note-on
   *  from the same path is a re-strike). */
  enum NoteSrc : std::uint8_t { kSrcApp = 1, kSrcDirect = 2 };
  bool noteOnFrom(std::uint8_t src, int note, int vel, double when, const yyjson_val *touch, double fade = NAN);
  bool noteOffFrom(std::uint8_t src, int note, double when);
  /** noteOn with the keyboard's curve already compiled (null = linear): the sleep queue's replay. */
  bool noteOnTouch(int note, int vel, double when, const Touch *kbd, NoteOwn own = {});
  bool noteOff(int note, double when);
  bool sustain(bool down, double when);
  /** ALIVE (D99): where the pedal is, 0 (up) .. 1 (down), from a keyboard that says so. Holds nothing and lets go of
   *  nothing (`sustain` does); only a sampler whose manifest asks for half pedalling hears it. */
  bool pedalDepth(double x, double when);

  // ---- KBD (D42): notes and pedals with a source (perform.cpp "per-source notes") ---------------------------------
  // The controller sends every source's note-on / note-off and every input's pedal (it no longer nets them itself
  // when the engine has `noteSource`); the netting is here:
  //   - no layer filter set (every layer on Any): note-level netting across sources, exactly controller.js
  //     heldCount / updatePedal (the first source's note-on plays, the last note-off releases, the sustain is the OR
  //     of the inputs' pedals) through the unchanged noteOnTouch / noteOff / sustain: today's sound bit for bit;
  //   - a filter set: a source plays only the layers that accept it (the on-screen keys and the computer keys,
  //     '@ui' / '@kb', play every layer: D50); a layer's voice of a note lives while any accepting source holds it
  //     (the same note on two keyboards never cuts itself off), and a note let go goes under (D50) its own
  //     keyboard's pedal if that keyboard has sent a pedal message since launch, else under any pedal (the sustain
  //     as a whole).
  bool noteOnSrc(const NoteFrom &from, int note, int vel, double when, const yyjson_val *touch, double fade = NAN);
  bool noteOffSrc(const NoteFrom &from, int note, double when);
  bool sustainSrc(const NoteFrom &from, bool down, double when);
  /** `song {inputs}`: one entry per slot (null / absent / {} = Any). A switch to filtered re-checks the pedaled
   *  notes, so none is left under a pedal that no longer holds it. */
  void setLayerInputs(const yyjson_val *inputs, double when);
  bool routed() const { return routed_; }
  const LayerInput &layerInput(int slot) const { return inputs_[slot]; }
  /** Sources (input + channel) holding a note through the source path. */
  std::size_t sourcesHolding(int note) const;
  /** KBD2 (D50): whether the keyboard `name` (a device name; for an input without one, its port) has sent a pedal
   *  message since launch, so its pedal holds its own notes only. */
  bool pedalKnown(const std::string &name) const;

  /** ATTACK (D73, `play {e:'level'}`): the level of a plugin's own notes on a place (-1 = every one), held ones
   *  included, from where it is to `level` (0..1.5) over `secs`; `cut` Hz (1000..20000 = open; NaN = leave it). Never
   *  the player's notes, never the slot's own level. A NaN level: the session is over, back to 1 (settle).
   *  AFTERGLOW (D97): `room` = how much more of them goes to the song's Room (0..1, NaN = leave it). */
  void pluginLevel(int slot, double level, double secs, double cut, double when, double room = NAN);
  void allNotesOff(double when);
  void fadeOutAll(double seconds, double when);
  void noteInput(double when);
  /** audio.js quietFor: 0 while keys / pedal hold, else seconds since the last input (the reverb quiet gate). */
  double quietFor() const;
  bool pedal() const { return pedal_; }
  const std::set<int> &held() const { return held_; }
  std::size_t soundingCount() const { return sounding_.size(); }
  std::size_t pedaledCount() const { return pedaled_.size(); }
  bool faded() const { return fadeSeq_ != 0; }
  /** SOUNDS (D71): a Fade out is on its way down; a plugin's sound may not start. */
  bool fading() const;
  /** SOUNDS (D71): a sound started after a Fade out brings the master back, as the next note would. */
  void endFade();
  std::string runtimeStateJson() const;
  /** CORE2B (PARITY "UI parity" row 3, UIC O2): the tick's `runtime` (contract 6.5): runtimeStateJson plus `swelling`
   *  (audio.js wheelValues().swelling = !!_swell; the shim answers wheelValues() from it). `get state` keeps the
   *  audio.js getRuntimeState() shape (no swelling). */
  std::string tickRuntimeJson() const;
  /** `_debugStats` members: sounding, pedaled, audioSleep, lastWake. */
  void statsFields(std::string &out) const;
  /** Audio sleep / wake and the perform queue while not awake (model/sleep.h, W3A). */
  Sleep &sleeper() { return *sleep_; }
  /** MIDIOUT (D103): the external synths of the song's places (midi/midi_out.h). */
  midi::MidiOut &midiOut() { return out_; }
  /** The song's places have these outputs now (live edits; `v` = an array, null = none). */
  void setMidiOuts(const yyjson_val *v, double when);
  /** The Mac's ports changed. */
  void midiPorts(const midi::PortTable &t);
  /** The place is switched off (its level went to 0): its synth is, too. */
  void midiSilent(int slot, double when);
  /** ARP (D76): Easy Chord and the arpeggiator (model/notefx.h). */
  NoteFx &noteFx() { return fx_; }
  const Sleep &sleeper() const { return *sleep_; }

  // ---- wheels, bend, swell (wheels.cpp) ---------------------------------------------------------------------------
  void pitchBend(double x, double when);
  bool setWheel(std::string_view source, double value, double when, double glide);
  bool swell(int start, double when);
  std::string wheelValuesJson() const;
  double bend() const { return bend_; }
  /** audio.js _applyWheels(t, tc): SongGraph's strips + morph, then the drone, reverb return, master wheels and
   *  macro.wash (delay feedback, reverb size). */
  void applyWheels(double t, double tc);
  /** AUHOST (D90): slot rows that decide whether an external instrument gets the pedal changed. */
  void externalChanged(double when) { syncExternal(tOf(when)); }
  /** Model::setRouting after SongGraph merged it: neutral bend on a mode change, wheels (tau 30 ms, done by
   *  SongGraph for the strips), pedal swell. */
  void afterRouting(const yyjson_val *r, const std::string &oldBendMode, double when);
  /** Model::commit after SongGraph committed: neutral bend, the FX wheels (30 ms), drone songChanged, pedal swell. */
  void afterCommit(const std::string &oldBendMode, double when);
  /** `slots.<i>.bendEnabled` true in pitch mode: inst.setBend(bend * range) (audio.js _setSlotParam). */
  void bendEnabled(int slot, double when);
  /** audio.js _stageReverbSize under the plan's routing; `playing` = keys held or pedalled (prepare deferral). */
  double stageReverbSize(const Routing &r, double size) const;
  /** fx.js Delay.effectiveFb(): clamp(washFb ?? feedback, 0, 0.9) at the current routing / wheels, recording washFb
   *  as audio.js _applyFx and setParam('fx.delay.feedback') do (`F.delay.washFb = this._washFb()`). For the delay's
   *  applyAll and feedback row (fx/delay_register.cpp sends the raw p.feedback today: reviews/T14.md F1). */
  double delayFeedback();
  bool playing() const { return !sounding_.empty() || !pedaled_.empty(); }

  // ---- hooks --------------------------------------------------------------------------------------------------
  /** A retiring channel was disposed (audio.js _pollRetiring -> _unpedal). */
  void channelDisposed(std::uint32_t channelId);
  /** The audio thread adopted a new rate (T05 R6: the lofi unit is rebuilt without the tape hold). */
  void onRateChanged();

 private:
  struct Entry {
    int slot = -1, sn = -1, phys = -1;
    std::uint32_t ch = 0;  // SongGraph channel id
    bool mono = false;
    std::uint32_t hold = 0;  // pedalHold timer token (0 = none)
    // KBD (D42): `own` = this layer's voice has its own holders (sources, made by a filtered note-on); otherwise every
    // source holding the note holds it (note-level netting). `pedals` = the keyboards (pedal groups, D50) whose
    // pedals hold it (0 = the sustain as a whole: today's rule, and a keyboard that never sent a pedal message). In
    // pedaled_ it goes when the last of them is up. KBD3 (D50 amendment): in sounding_, the pedals of the keyboards
    // that let go of the voice while their pedal was down and another source still held it; they keep holding it.
    bool own = false;
    bool plugin = false;  // ATTACK (D73): the voice is a plugin's (it follows pluginLevel)
    std::uint32_t fx = 0;  // ARP (D76): the key's id in the slot's note effects (NoteFx::keyDown), which play for it
    std::vector<std::uint16_t> pedals;
    std::vector<std::uint16_t> holders;
  };
  struct Src {  // KBD: one source = input + channel
    std::uint16_t port;
    std::string keyboard;
    int channel;
    bool every = false;  // KBD2 (D50): '@kb' / '@ui', the computer and on-screen keys: every layer accepts it
    int slot = -1;       // PLAYNOTES (D67): aimed at this one place only (its range and filter don't apply)
    bool plugin = false;  // ATTACK (D73): a plugin's ('@plugin:…')
  };
  struct MonoNote {
    int phys, sn;
    double v;
    int vel;  // raw velocity (the instrument's velocity layers)
    double fade = 0;      // ATTACK (D72): its fade-in (s)
    bool plugin = false;  // ATTACK (D73)
    int spot = -1;        // SURROUND (D75)
  };
  struct Mono {  // audio.js sc.mono
    std::vector<MonoNote> notes;  // Map insertion order
    bool cur = false;
    int curPhys = -1, curSn = -1;
    bool pedalHold = false;
    std::uint32_t gen = 0;    // a reset (allNotesOff / fadeOutAll) makes a fresh object: stale timers see a new gen
    std::uint32_t curId = 0;  // identity of `cur` (JS object identity: every switch makes a new one)
    // KBD: the keyboards (pedal groups) whose pedals defer the final release (0 = the sustain as a whole); KBD3: all
    // of them, released when the last is up
    std::vector<std::uint16_t> pedals;
  };
  struct WheelGlide {
    double from = 0, to = 0, t0 = 0, dur = 0;
  };
  struct Swell {
    bool up = true;
    double pre = 0, from = 0, to = 1, t0 = 0, dur = 0;
  };
  struct TapeSeg {
    double t0, dur, from, to;
  };
  class ParamOut;
  friend class NoteFx;  // ARP (D76): sends its notes
  friend class Sleep;  // W3A: the `out` ramp (ParamOut), the voices blocker (sounding, pedaled, mono)

  bool send(const Command &c);
  /** MIDIOUT (D103): a note command on its way to the instrument of channel `ch`. True: only the synth plays it. */
  bool tapMidi(const Command &c, std::uint32_t ch);
  void syncMidi(double t);
  void midiPrograms(double t, bool unsentOnly);
  double fadeNow(double t) const;
  void fadeStep(std::uint32_t token);
  double tOf(double when) const;
  std::int64_t frameOf(double t) const;
  void sendNote(Op op, UnitSlot u, int sn, double vel01, double t, int vel = 0, double fade = 0, bool carry = false,
                bool plugin = false, int spot = -1, double gain = 1);
  /** SURROUND (D75): the spot of a plugin's note on this channel (-1: none, or an instrument that can't be placed); the
   *  strip is ready for it. */
  int placeNote(const Channel &ch, const NoteOwn &own, double t);
  /** ATTACK (D72): a note's fade-in on a channel: its own, else the slot's `attack`; 0 on anything but a sampler. */
  static double fadeIn(const Channel &ch, const SlotPatch &c, double own);
  void sendFade(UnitSlot u, int sn, double t, double seconds);
  // RESTRIKE (2.0.2): Op::FadeNote with kFadeNoteKilled (the voice of `sn` its re-strike fade started at killedAt)
  void sendRefade(UnitSlot u, int sn, double t, double killedAt, double seconds);
  void restrikeCap(int slot, std::uint32_t ch, int sn, double t);
  const SlotPatch *cfgOf(std::uint32_t ch) const;
  std::string kindOf(std::uint32_t ch) const;
  void release(const Entry &e, double t);
  /** One slot of a note-on (audio.js noteOn's loop body after the split check): false = skipped (out of range). */
  bool startSlot(int i, const Channel &ch, const SlotPatch &c, int n, int vel, const Touch &kbd, double t, Entry &e,
                 NoteOwn own);
  /** One entry of a note-off (audio.js noteOff's loop body): mono, under the pedal, or released. `by` joins e.pedals
   *  when `pedalDown`; the entry is held while e.pedals is not empty (KBD3: also by earlier releasers' pedals). */
  void releaseEntry(Entry &e, int n, double t, bool pedalDown, std::uint16_t by);
  // KBD (D42) internals; `src` / `port` are interned ids (1-based; 0 = none)
  std::uint16_t srcId(const NoteFrom &f, double when);
  std::uint16_t portId(const std::string &port);
  /** KBD2 (D50): the input's keyboard (pedal group) by the name `f` gives it; a change of name moves the input. */
  void nameKeyboard(std::uint16_t port, const NoteFrom &f, double when);
  std::uint16_t groupOf(std::uint16_t port) const;
  bool portDown(std::uint16_t port) const;
  bool groupDown(std::uint16_t group) const;
  bool anyPortDown() const;
  bool accepts(int slot, const LayerInput &in, const Src &s) const;
  /** PLAYNOTES (D67): `note` has voices started the filtered way (held per source). */
  bool ownVoices(int note) const;
  bool pressFiltered(std::uint16_t src, int note, int vel, double when, const Touch *kbd, NoteOwn own = {});
  bool releaseSrc(std::uint16_t src, int note, double when);
  bool sustainPort(std::uint16_t port, bool down, double when);
  /** KBD3: `group`'s pedal (and with `sustainUp` the sustain as a whole, 0) is up: off every still-held voice. */
  void liftHeld(std::uint16_t group, bool sustainUp);
  void releasePedaled(std::uint16_t group, bool sustainUp, double t);
  void repedal(double t);
  /** NoteOff of sounding note `sn` on channel `ch` at t, to the unit that holds it AT t (T13 review O4). */
  void sendOff(std::uint32_t ch, int sn, double t);
  void pedalHold(Entry &e, double t);
  void unpedal(std::size_t i);
  void unpedalAll();
  Mono &mono(std::uint32_t ch);
  void monoOn(const Channel &c, int phys, int sn, double v, int vel, double t, NoteOwn own);
  void monoOff(std::uint32_t ch, int phys, double t, const std::vector<std::uint16_t> &pedals);
  void monoSwitch(std::uint32_t ch, const MonoNote &target, double t);
  bool monoTarget(std::uint32_t ch, const SlotPatch &cfg, MonoNote &out);
  void resetMono();
  void notesChanged(double t);
  void warnOnce(const std::string &message);
  void updateChord(bool force, std::string &chordJson);
  // wheels.cpp
  bool setWheelAt(std::string_view source, double v, double t, bool fromSwell);
  void glideWheel(double to, double t, double dur);
  void glideStep(std::uint32_t seq, double tt);
  void applyFxWheels(double t, double tc);
  void swellStep(std::uint32_t seq, double tt, double tStart);
  void applyBend(double t, const std::string &mode);
  void neutralBend(const std::string &oldMode, double t);
  void tape(double x, double t);
  double tapeAt(double t) const;
  void tapeSeg(double t0, double dur, double from, double to);
  void syncPedalSwell(double t);
  /** AUHOST (D90): what the external instruments get besides notes. Sends only what changed. */
  void syncExternal(double t);
  void emitWheel(std::string_view source, double value);

  Model &m_;
  NoteFx fx_;
  midi::MidiOut out_;  // MIDIOUT (D103)
  // notes (audio.js sounding / held / pedaled / pedal)
  std::map<int, std::vector<Entry>> sounding_;
  std::set<int> held_;
  std::vector<Entry> pedaled_;  // Set insertion order
  // RESTRIKE (2.0.2): audio.js this.restruck, re-struck voices still releasing (oldest first)
  struct Restruck {
    std::uint32_t ch;
    int sn;
    double killedAt, until;
  };
  std::vector<Restruck> restruck_;
  // ATTACK (D73): the plugin's level per place as sent, so a unit that comes later (a changed instrument) starts there
  struct PlaceLevel {
    inst::LevelRamp ramp;
    inst::LevelRamp room{0, 0};  // AFTERGLOW (D97)
    std::uint32_t ch = 0;  // the channel that has it
  };
  PlaceLevel levels_[kMaxSlots];
  void sendLevel(UnitSlot u, std::uint16_t sub, const inst::LevelRamp &r, double secs, double cut, double t);
  /** Before a plugin's note on a channel: the level it has not heard of yet. */
  void syncLevel(int slot, std::uint32_t ch, double t);
  /** The player joins a note a plugin started: the voice is the player's from here. */
  void takeOver(Entry &e, int n, double t);
  /** ARP (D76): the same on a slot with a note effect: the plugin's voice goes and the player's key plays through the
   *  effect. False: no effect there, takeOver it. */
  bool retake(Entry &e, int n, int vel, const Touch &kbd, double t, NoteOwn own);
  /** ARP (D76): only plugins hold the note still: a note effect is the player's and stops with the player's key. */
  bool pluginsOnly(const std::vector<std::uint16_t> &srcs) const;
  std::map<std::uint32_t, Mono> mono_;
  bool pedal_ = false;
  double pedalDownAt_ = 0, inputAt_ = -1e300;
  std::uint32_t nextHold_ = 0, monoGen_ = 0;
  std::uint32_t fadeSeq_ = 0, fadeCount_ = 0;  // fadeOutAll in effect (audio.js _fade) and its generation
  double fadeT0_ = 0, fadeS_ = 0, fadeFrom_ = 1;
  ChordInfo lastChord_;
  std::set<std::string> warned_;  // audio.js _warn(message, once = true)
  // wheels (values in SongGraph::wheel(); audio.js _modOwner / _pickup / _wheelGlide / _swell)
  bool modVirtual_ = false, pickup_ = false, pickupHasLast_ = false;
  double pickupLast_ = 0;
  std::uint32_t glideSeq_ = 0, glideActive_ = 0;
  WheelGlide glide_;
  std::uint32_t swellSeq_ = 0, swellActive_ = 0;
  Swell swell_;
  double washFb_ = NAN;  // fx.delay washFb (NaN = null)
  // bend (audio.js bend / _tapeX / _tapeSegs / _tapeSeq) and the pedal swell
  double bend_ = 0, tapeX_ = 0;
  struct External {  // AUHOST (D90): as last sent, by channel id
    bool pedal = false;
    double range = -1, wheel[2] = {NAN, NAN};
    double depth = 0;  // ALIVE (D99): the pedal, as a sampler that asked was told
  };
  std::map<std::uint32_t, External> external_;
  double depth_ = NAN;  // ALIVE (D99)
  double modMoved_ = NAN, exprMoved_ = NAN;  // the wheels since launch; NaN = never touched
  std::vector<TapeSeg> tapeSegs_;
  std::uint32_t tapeSeq_ = 0;
  bool tapeHeld_ = false, pedalSwell_ = false;
  std::unique_ptr<Sleep> sleep_;  // W3A
  std::uint8_t holders_[128] = {};  // W3A T07 O7: NoteSrc bits holding each physical pitch
  // KBD (D42): layer filters, interned sources / inputs, the sources holding each note, each input's pedal
  LayerInput inputs_[kMaxSlots];
  bool routed_ = false;  // a filter on any slot
  std::vector<Src> srcs_;
  std::map<std::string, std::uint16_t> srcIndex_;  // port '\x1f' channel -> id
  std::vector<std::string> ports_;
  std::map<std::string, std::uint16_t> portIndex_;
  std::vector<char> portPedal_;                      // by port id - 1
  std::map<int, std::vector<std::uint16_t>> noteSrc_;  // physical note -> sources holding it (press order)
  // KBD2 (D50): keyboards (pedal groups, by device name; an input without a name is its own) and which of them have
  // sent a pedal message since launch. Never cleared (panic, fades, song switches, unplugs keep it): it says which
  // hardware has a pedal, not where the pedal is.
  std::vector<std::uint16_t> portGroup_;  // by port id - 1 -> group id (1-based)
  std::vector<std::string> groups_;
  std::map<std::string, std::uint16_t> groupIndex_;
  std::vector<char> groupKnown_;  // by group id - 1
};

/** SongGraph -> perform (song.cpp): |bend| in morph mode (audio.js _morphFor). */
double performBendMorph(const Model &m);

}  // namespace rig
