// Patch parsing (contract 2.2 patch -> RESOLVED structs). FROZEN layout (T00b): units are constructed from these
// structs (api/registry.h UnitSpec::patch), so a field is added only through the orchestrator. Every numeric field
// holds the PARAMS-clamped value (bool 0/1, enum = member index), defaults from the PARAMS table.
#pragma once
#include <cmath>
#include <cstdint>
#include <string>
#include <string_view>

#include "fx/sound_fx_spec.h"
#include "mix/slot_spec.h"

struct yyjson_val;

namespace rig {

struct ParamRow;

/** SEQ (D106): a slot's own step pattern (slots.<i>.steps; the words are app/js/shared/step-pattern.js). */
struct StepPattern {
  static constexpr int kMost = 32;
  struct Step {
    char note = '.';           // 1 2 3 h a o; '.' a rest, '-' the note before goes on
    std::uint8_t strength = 80;  // 1..99, 80 = as the key was struck
    std::uint8_t length = 10;    // tenths of the step, 1..10
  };
  Step at[kMost];
  int count = 0;  // 8, 16 or 32; 0 = none
};
/** False (out untouched) when `text` is not a pattern. */
bool parseSteps(std::string_view text, StepPattern &out);
std::string stepsText(const StepPattern &p);

struct TouchPatch {
  double shape = 1, min = 0, max = 1, top = 127;
};

/** MIDIOUT (D103): the external synth a place plays (`slots.<i>.midiOut`); an empty port = none. */
struct MidiOutPatch {
  std::string port;  // the output's name
  int channel = 0;   // 0..15
  int program = -1;  // 0..127, -1 = leave the synth as it is
  int bank = -1;     // MSB * 128 + LSB, -1 = none
  bool only = false;  // the instrument inside Rig is silent
  bool on() const { return !port.empty(); }
  bool operator==(const MidiOutPatch &) const = default;
};
MidiOutPatch midiOutOf(const yyjson_val *v);

struct SlotPatch {
  bool present = false;
  std::string instType, instId;
  std::string instState, instSong;  // AUHOST (D90): instrument.state (opaque) and .song (whose place it is)
  double gain = 0.8, pan = 0.0;
  int octave = 0, transpose = 0;
  bool sustain = true, bendEnabled = true;
  int mono = 0;           // enum index of slots.<i>.mono (off|lowest|highest)
  int velocityCurve = 1;  // enum index of slots.<i>.velocityCurve
  double sends[3] = {0, 0, 0};  // reverb, delay, chorus (graph/unit.h SendBus order)
  double width = 1.0;
  double release = NAN;    // NaN = instrument's own release
  double pedalHold = 0.0;  // 0 = 'natural', else seconds
  double attack = 0.0;     // ATTACK (D72): fade-in seconds of every note of a sampled instrument (0 = off)
  // ARP (D76): the slot's note effects (model/notefx.h); all off / at these values = absent
  int arp = 0;        // enum index of slots.<i>.arp (off|up|down|updown|played|random|piano|steps)
  int arpRate = 1;    // enum index of slots.<i>.arpRate (1/4|1/8|1/8t|1/16|1/8d)
  int arpOctaves = 1;
  double arpLength = 0.8;
  double arpFeel = 0.5;  // 0 = exact
  int chord = 0;      // enum index of slots.<i>.chord (off|triad|sus2|add9|open)
  bool chordBass = false;
  fx::SoundFxSpec soundFx;  // SOUNDFX (D105): the sound's own effects
  // SEQ (D106)
  StepPattern steps;      // what arp 'steps' plays
  double arpSwing = 0;    // 0..1, 1 = the off-steps come on the triplet
  bool keyNote = false;   // the slot plays the song's key note, whatever is played
  TouchPatch touch;
  bool hasTouch = false;
  std::string paramsJson = "{}";  // slots.<i>.params as JSON text (instrument-specific; T11/T12/T15 parse it)
  int output = 0;  // INTERFACE-CHANGE(OUT) D42: output pair (0 = Main; the song's slots.<i>.output minus 1)
  MidiOutPatch midiOut;  // MIDIOUT (D103)
  // LEAN (D94), off unless the song asks: `patch.halfMemory` keeps a sampler's samples at 16 bits; `slots.<i>.reach`
  // [lo, hi] (keys as played, before octave and transpose) loads those samples only that these keys use, and any other
  // once it is played. reachLo > reachHi = none given.
  bool half = false;
  int reachLo = 1, reachHi = 0;
  bool hasReach() const { return reachLo <= reachHi; }
  SlotSpec spec;                  // lowNote/highNote, EQ spec, test-voice kind (T00 skeleton fields)
};

struct ReverbPatch {
  double size = 0.5, damp = 0.5, predelay = 0.02, returnGain = 1;
  double shimmer = 0, shimmerFifth = 0;  // SHIMMER (D77): 0 = off (nothing in the Room's way); 1 = with a fifth
  double lowCut = 20, highCut = 20000;  // ATTACK (D72): the return's cuts in Hz; 20 / 20000 = off (no filter)
};
struct DelayPatch {
  double time = 0.375;
  int sync = 0;  // enum index of fx.delay.sync (off|1/4|1/8d|1/8)
  double feedback = 0.35;
  bool pingpong = false;
  double tone = 0.5, returnGain = 1;
};
struct ChorusPatch {
  double rate = 0.4, depth = 0.5, returnGain = 1;
};
struct LofiPatch {
  double amount = 0, wow = 0.5, flutter = 0.5, crackle = 0.3, bits = 0.5, tone = 0.5, saturation = 0.5;
};
struct MasterPatch {
  double eqLow = 0, eqMid = 0, eqHigh = 0;  // fx.eq.{low,mid,high} dB
  double compAmount = 0;                    // fx.comp.amount
  double volume = 0.5011872336272722;       // master.volume
};
struct DronePatch {  // drone.* rows (song.drone config; contract 3.9)
  double gain = 0.5011872336272722, width = 0.7, brightness = 0.5, movement = 0.3, fade = 4;
};

/** Sound slots per song (DECISIONS D3; = graph kChannels = RIG_MAX_SLOTS) and the web engine's fixed count. */
inline constexpr int kMaxSlots = 16, kWebSlots = 4;

struct PatchSpec {
  // INTERFACE-CHANGE(T00c) D3: 16 slots (was 4). `slotCount` = entries of the patch's `slots` array (0..16; null
  // entries count, they are empty slots). The skeleton commit keeps max(slotCount, 4) channels, like the web
  // engine's fixed 4, so 4-slot songs render exactly as before.
  SlotPatch slots[kMaxSlots];
  int slotCount = 0;
  ReverbPatch reverb;
  DelayPatch delay;
  ChorusPatch chorus;
  LofiPatch lofi;
  MasterPatch master;
  DronePatch drone;
  std::string routingJson = "{}";  // {modWheel, expression, volume, bend, swell} as normalised JSON (T13/T14)
};

/** NEXTSONG (D91): how a song change treats what still sounds. All off = as before. */
struct SwitchOptions {
  bool carry = false;    // held notes keep their sound (no channel is reused under them with other settings); the old
                         // room rings out at its own level
  double padFade = 0;    // seconds a pad of the old song takes to go once it is let go (0 = its own release)
  std::uint32_t pads = 0;  // the old song's places that are pads, one bit each
};

/** Song-level state outside the patch (contract 1.3 `song` op). */
struct SongState {
  int transpose = 0;
  double tempo = 0;  // bpm; 0 = none
  int sigNum = 4, sigDen = 4;
  int keyPc = -1;  // -1 = no key context
  bool keyMinor = false;
  bool mono = false;
  // INTERFACE-CHANGE(T07): setTimeSig(sig, {newBar}) (controller.js song switch): true only while the Model runs
  // forEachService(onSongState) for that call, false at every other time (T07 review O2).
  bool newBar = false;
  // INTERFACE-CHANGE(T16) O-W3-2 (DECISIONS "Orchestrator decisions for wave 3"): low-resource mode as the services
  // see it (Model::setLowResource sets it, then offers onSongState); the drone service freezes on it (D5).
  bool lowResource = false;
};

/** Resolve a JSON patch object against the PARAMS defaults and clamps. False + err on a non-object patch. */
bool parsePatch(const yyjson_val *patch, PatchSpec &out, std::string *err);

/** Convert a JSON value to the row's numeric domain (bool/enum rows included); false when it has no usable form. */
bool jsonToParamValue(const ParamRow &row, const yyjson_val *v, double &out);

/**
 * Store a clamped row value into the resolved patch (Model::set does this before any module handler runs).
 * `rowPath` is the PARAMS row ("slots.<i>.sends.reverb"), `slot` its slot index or -1. False when the row has no
 * field here (dynamic instrument params, legacy EQ rows: handled by their module).
 */
/** INTERFACE-CHANGE(OUT) D42: a song pair number (JSON; 1 = Main .. graph kOutputPairs) as a core pair index
 *  (0 = Main); absent / invalid = 0. */
int outputPairOf(const yyjson_val *v);

bool storeRow(PatchSpec &p, std::string_view rowPath, int slot, double value);

}  // namespace rig
