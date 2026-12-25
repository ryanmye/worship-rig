// Parameter address grammar + table (SPEC §4, REVIEW 4.2). Used by store.set, engine.setParam, MIDI learn, presets, UI.
// Gains are stored linear 0..2 (fader taper 2·pos³, displayed in dB). Frequencies Hz, times seconds.
import { noteName } from './music.js';
import { TOUCH_RANGE } from './touch-curve.js';
import { STEPS_DEFAULT, STEPS_MAX, validSteps } from './step-pattern.js'; // SEQ (D106)

/**
 * Slots of a new song, and the slots the web engine (app/js/engine, the 1.x oracle) plays: 4 (Keys, Pad, Extra, Bass).
 * Also the default bound of parsePath / isValidPath / expandPaths, which the web engine, the bridge shim and its mock
 * read unchanged (UIA, native DECISIONS D3: the web oracle stays at 4 slots).
 */
export const SLOT_COUNT = 4;
/**
 * UIA (native DECISIONS D3): a 2.0 song has 1..MAX_SLOTS slots; the native core takes all of them. Pass it as the
 * `slotCount` of parsePath / isValidPath / expandPaths for the song grammar (store, controller, UI).
 */
export const MAX_SLOTS = 16; // INTERFACE-CHANGE(UIA): new

/**
 * @typedef {object} ParamEntry
 * @property {string} path     pattern; `<i>` = slot index 0..MAX_SLOTS-1, `<key>` = instrument param key
 * @property {number} [min]
 * @property {number} [max]
 * @property {number|boolean|string|null} default
 * @property {'lin'|'dB-display'|'dB'|'Hz'|'s'|'semis'|'midi'|'bool'|'enum'|'text'} unit  'dB' = a value stored in dB (EQ gains)
 * @property {'lin'|'log'|'square'|'drive'} curve   UI mapping ('drive' = driveAmountAt; 'square' = min + (max - min)·pos²: a time from 0 up); 'dB-display' params use faderTaper() regardless
 * @property {string[]} [enum]
 * @property {(v:*) => boolean} [valid] SEQ (D106), unit 'text' only: the words the row takes (at most `maxLength` characters)
 * @property {number} [step]       1 for integer params
 * @property {string} label
 * @property {boolean} [dynamic]   true for slots.<i>.params.<key> (real range comes from listInstruments())
 * @property {boolean} [optional]  sustain: `default` is null = "the instrument's own"; writing null / undefined removes
 *                                 the field (store), and an absent field means the default
 * @property {boolean} [offAbsent] ATTACK (2.4): `default` means "off" and is stored as an absent field: writing it (or
 *                                 null) removes the field, and an absent field reads as it
 * @property {boolean} [page]      KNOB (2.13): the page's own: never sent to an engine as such, not in the engine contract
 * @property {boolean} [native]    ATTACK (2.4): only the 2.0 core plays it; the controller never sends it to the web
 *                                 engine (app/js/engine is frozen, and its setParam would take an unknown reverb row
 *                                 for the return level)
 * @property {string[]} [words]    sustain: string values a numeric row also accepts as-is ('natural')
 */

const num = (path, min, max, def, unit, curve, label, extra = {}) =>
  Object.freeze({ path, min, max, default: def, unit, curve, label, ...extra });
const bool = (path, def, label, extra = {}) =>
  Object.freeze({ path, min: 0, max: 1, default: def, unit: 'bool', curve: 'lin', label, ...extra });
const enm = (path, values, def, label, extra = {}) =>
  Object.freeze({ path, default: def, unit: 'enum', curve: 'lin', enum: Object.freeze(values.slice()), label, ...extra });

/** SEQ (D106): a short word with a grammar of its own; anything `valid` refuses is a bad value, never coerced. */
const text = (path, valid, maxLength, def, label, extra = {}) =>
  Object.freeze({ path, default: def, unit: 'text', curve: 'lin', valid, maxLength, label, ...extra });

const MINUS6DB = Math.pow(10, -6 / 20);

/** Slot EQ band slots per slot (the WING bus count, design/eq/AMENDMENT.md §1). */
export const EQ_BAND_COUNT = 8;
/** Stored band types (AMENDMENT §2); 'off' = an unused band slot. */
export const EQ_BAND_TYPES = Object.freeze(['off', 'lowshelf', 'peak', 'highshelf', 'notch', 'lowcut', 'highcut']);
/** Default band frequencies: log-spaced from the legacy 120 Hz low shelf (b1) to the 6 kHz high shelf (b8). */
const EQ_BAND_HZ = [120, 210, 370, 640, 1100, 2000, 3400, 6000];

/** Rows `slots.<i>.eq.b<k>.{on,type,hz,db,q}` for k = 1..EQ_BAND_COUNT (AMENDMENT §4). */
function eqBandRows() {
  const rows = [];
  for (let k = 1; k <= EQ_BAND_COUNT; k++) {
    const p = `slots.<i>.eq.b${k}`;
    const edge = k === 1 || k === EQ_BAND_COUNT;
    rows.push(
      bool(`${p}.on`, edge, `Band ${k} on`),
      enm(`${p}.type`, EQ_BAND_TYPES, k === 1 ? 'lowshelf' : k === EQ_BAND_COUNT ? 'highshelf' : 'peak', `Band ${k} type`),
      num(`${p}.hz`, 20, 20000, EQ_BAND_HZ[k - 1], 'Hz', 'log', `Band ${k} Hz`),
      num(`${p}.db`, -15, 15, 0, 'dB', 'lin', `Band ${k} gain`),
      num(`${p}.q`, 0.1, 10, 1, 'lin', 'log', `Band ${k} Q`),
    );
  }
  return rows;
}

/** SOUNDFX (D105): the effects a sound can have of its own, in the core's order (native/core/src/fx/sound_fx_spec.h). */
export const SOUND_FX = Object.freeze(['off', 'rotary', 'drive', 'tremolo', 'phaser', 'ensemble', 'compress']);

/** Ordered parameter table (SPEC §4). @type {ReadonlyArray<ParamEntry>} */
export const PARAMS = Object.freeze([
  // slots
  num('slots.<i>.gain', 0, 2, 0.8, 'dB-display', 'lin', 'Level'),
  num('slots.<i>.pan', -1, 1, 0, 'lin', 'lin', 'Pan'),
  num('slots.<i>.octave', -2, 2, 0, 'lin', 'lin', 'Octave', { step: 1 }),
  num('slots.<i>.transpose', -12, 12, 0, 'semis', 'lin', 'Transpose', { step: 1 }),
  num('slots.<i>.lowNote', 0, 127, 0, 'midi', 'lin', 'Low note', { step: 1 }),
  num('slots.<i>.highNote', 0, 127, 127, 'midi', 'lin', 'High note', { step: 1 }),
  bool('slots.<i>.sustain', true, 'Sustain pedal'),
  enm('slots.<i>.mono', ['off', 'lowest', 'highest'], 'off', 'Mono'),
  // v11-touch: 'normal' also means "follow this keyboard's own touch curve" (settings.keyboards, set per MIDI device
  // name; none = linear, as before); 'custom' = this slot's slots.<i>.touch.* curve
  enm('slots.<i>.velocityCurve', ['soft', 'normal', 'hard', 'fixed', 'custom'], 'normal', 'Velocity'),
  bool('slots.<i>.bendEnabled', false, 'Pitch bend'),
  num('slots.<i>.sends.reverb', 0, 1, 0, 'lin', 'lin', 'Reverb send'),
  num('slots.<i>.sends.delay', 0, 1, 0, 'lin', 'lin', 'Delay send'),
  num('slots.<i>.sends.chorus', 0, 1, 0, 'lin', 'lin', 'Chorus send'),
  // slot strip (engine-3): mid/side width (× the instrument's own widthDefault; 0 = mono, lows never widened) and the
  // slot EQ (eq.low / eq.high = the low / high shelf gains, unchanged since engine-3), both before the pan
  num('slots.<i>.width', 0, 1.5, 1, 'lin', 'lin', 'Stereo width'),
  num('slots.<i>.eq.low', -12, 12, 0, 'dB', 'lin', 'Low EQ'),
  num('slots.<i>.eq.high', -12, 12, 0, 'dB', 'lin', 'High EQ'),
  // slot EQ bands (design/eq/DECISION.md §2): two path segments only, because store.normalizeSlot nests one level.
  // Chain: low cut → low shelf → bell 1 → bell 2 → high shelf. Hz rows default to today's fixed shelves (120 Hz /
  // 6 kHz), so absent rows = the old 2-band strip. cutHz 20 = off (crossfaded out; a 20 Hz HP is −1.07 dB at A0).
  num('slots.<i>.eq.lowHz', 40, 500, 120, 'Hz', 'log', 'Low shelf Hz'),
  num('slots.<i>.eq.mid1', -12, 12, 0, 'dB', 'lin', 'Bell 1'),
  num('slots.<i>.eq.mid1Hz', 20, 20000, 400, 'Hz', 'log', 'Bell 1 Hz'),
  num('slots.<i>.eq.mid1Q', 0.3, 10, 1, 'lin', 'log', 'Bell 1 width'),
  num('slots.<i>.eq.mid2', -12, 12, 0, 'dB', 'lin', 'Bell 2'),
  num('slots.<i>.eq.mid2Hz', 20, 20000, 2500, 'Hz', 'log', 'Bell 2 Hz'),
  num('slots.<i>.eq.mid2Q', 0.3, 10, 1, 'lin', 'log', 'Bell 2 width'),
  num('slots.<i>.eq.highHz', 1000, 16000, 6000, 'Hz', 'log', 'High shelf Hz'),
  num('slots.<i>.eq.cutHz', 20, 400, 20, 'Hz', 'log', 'Low cut'),
  // WING-style variable bands (design/eq/AMENDMENT.md §4; supersedes the lowHz/mid*/highHz rows above, which the
  // engine still honours for a band that has no b-rows). Three path segments: store.normalizeSlot nests any depth.
  // b1 / b8 default to today's 120 Hz low shelf / 6 kHz high shelf, on, so a song without b-rows (or with eq.low /
  // eq.high only) sounds exactly as before; b2..b7 default off. hiCutHz 20000 = off (like cutHz 20).
  ...eqBandRows(),
  num('slots.<i>.eq.hiCutHz', 200, 20000, 20000, 'Hz', 'log', 'High cut'),
  // sustain (CONTRACT_CHANGES "## sustain"; Edit › slot › Advanced › Sustain). Both optional: absent = today's sound.
  // release: seconds to −60 dB after the key / pedal lets go, for every instrument type (the voice release stage);
  // null = the instrument's own release. pedalHold: how long a note rings under a held pedal: 'natural' = until the
  // pedal lifts / the sample ends, or 2–30 s, then a fade over 25 % of that time.
  num('slots.<i>.release', 0.05, 8, null, 's', 'log', 'Release', { optional: true }),
  num('slots.<i>.pedalHold', 2, 30, 'natural', 's', 'log', 'Pedal hold', { optional: true, words: Object.freeze(['natural']) }),
  // ATTACK (2.4, D72): how long each note takes to fade in (seconds, an equal-power rise from silence, on top of the
  // sound's own attack); sampled instruments only. 0 = off = absent: the sound's own attack, bit for bit.
  num('slots.<i>.attack', 0, 8, 0, 's', 'square', 'Fade in', { offAbsent: true, native: true }),
  // ARP (2.6, D76): the slot's note effects. arp: held keys play one after another in time with the song, in this
  // order; arpRate the step (t = triplet, d = dotted), arpOctaves how far up the pattern repeats, arpLength how much of
  // its step a note fills, arpFeel how far from exact it plays (0 = exact). chord: one key plays a chord of the song's key; chordBass adds its root below. All absent at
  // their default.
  enm('slots.<i>.arp', ['off', 'up', 'down', 'updown', 'played', 'random', 'piano', 'steps'], 'off', 'Arpeggiator',
    { offAbsent: true, native: true }),
  enm('slots.<i>.arpRate', ['1/4', '1/8', '1/8t', '1/16', '1/8d'], '1/8', 'Arpeggiator speed',
    { offAbsent: true, native: true }),
  num('slots.<i>.arpOctaves', 1, 3, 1, 'lin', 'lin', 'Arpeggiator octaves', { step: 1, offAbsent: true, native: true }),
  num('slots.<i>.arpLength', 0.1, 1, 0.8, 'lin', 'lin', 'Arpeggiator note length', { offAbsent: true, native: true }),
  num('slots.<i>.arpFeel', 0, 1, 0.5, 'lin', 'lin', 'Arpeggiator feel', { offAbsent: true, native: true }),
  enm('slots.<i>.chord', ['off', 'triad', 'sus2', 'add9', 'open'], 'off', 'Easy Chord',
    { offAbsent: true, native: true }),
  bool('slots.<i>.chordBass', false, 'Easy Chord bass note', { offAbsent: true, native: true }),
  // SOUNDFX (2.11, D105): up to two effects in a row on the sound, before its level, EQ and sends (native/core/src/fx/
  // sound_fx.h). fx1 / fx2 say which; the other rows are each effect's own knobs, kept when it is off. All absent at their
  // default.
  enm('slots.<i>.fx1', SOUND_FX, 'off', 'Effect 1', { offAbsent: true, native: true }),
  enm('slots.<i>.fx2', SOUND_FX, 'off', 'Effect 2', { offAbsent: true, native: true }),
  num('slots.<i>.fxRotarySpeed', 0, 1, 0, 'lin', 'lin', 'Rotary speed', { offAbsent: true, native: true }),
  num('slots.<i>.fxRotaryStrength', 0, 1, 0.6, 'lin', 'lin', 'Rotary strength', { offAbsent: true, native: true }),
  num('slots.<i>.fxDriveAmount', 0, 1, 0.35, 'lin', 'drive', 'Drive amount', { offAbsent: true, native: true }),
  num('slots.<i>.fxDriveTone', 0, 1, 0.5, 'lin', 'lin', 'Drive tone', { offAbsent: true, native: true }),
  bool('slots.<i>.fxDriveCabinet', true, 'Drive cabinet', { offAbsent: true, native: true }),
  num('slots.<i>.fxTremRate', 0.2, 12, 4.5, 'Hz', 'log', 'Tremolo speed', { offAbsent: true, native: true }),
  enm('slots.<i>.fxTremSync', ['off', '1/2', '1/4', '1/8', '1/8t', '1/16'], 'off', 'Tremolo in time',
    { offAbsent: true, native: true }),
  num('slots.<i>.fxTremDepth', 0, 1, 0.5, 'lin', 'lin', 'Tremolo depth', { offAbsent: true, native: true }),
  bool('slots.<i>.fxTremPan', true, 'Tremolo side to side', { offAbsent: true, native: true }),
  num('slots.<i>.fxPhaserRate', 0.05, 6, 0.35, 'Hz', 'log', 'Phaser speed', { offAbsent: true, native: true }),
  num('slots.<i>.fxPhaserDepth', 0, 1, 0.6, 'lin', 'lin', 'Phaser depth', { offAbsent: true, native: true }),
  num('slots.<i>.fxPhaserColor', 0, 1, 0.3, 'lin', 'lin', 'Phaser color', { offAbsent: true, native: true }),
  num('slots.<i>.fxEnsembleAmount', 0, 1, 0.5, 'lin', 'lin', 'Ensemble amount', { offAbsent: true, native: true }),
  num('slots.<i>.fxEnsembleRate', 0, 1, 0.5, 'lin', 'lin', 'Ensemble speed', { offAbsent: true, native: true }),
  num('slots.<i>.fxCompAmount', 0, 1, 0.5, 'lin', 'lin', 'Compressor amount', { offAbsent: true, native: true }),
  // absent = 2.11's way; Edit writes 'gentle' for a compressor somebody adds (D108)
  enm('slots.<i>.fxCompFeel', ['quick', 'gentle'], 'quick', 'Compressor feel', { offAbsent: true, native: true }),
  // SEQ (D106): what arp 'steps' plays (shared/step-pattern.js), how much its off-steps swing (1 = triplets), and a slot
  // that holds the song's key note, whatever is played
  text('slots.<i>.steps', validSteps, STEPS_MAX, STEPS_DEFAULT, 'Step pattern', { offAbsent: true, native: true }),
  num('slots.<i>.arpSwing', 0, 1, 0, 'lin', 'lin', 'Swing', { offAbsent: true, native: true }),
  bool('slots.<i>.keyNote', false, 'Key note', { offAbsent: true, native: true }),
  // KNOB (2.13, D109): one knob for the whole character of the sound (shared/one-knob.js). 0 = as saved = absent. No engine
  // has this row: the controller turns it into the settings it moves (`page`).
  num('slots.<i>.knob', -1, 1, 0, 'lin', 'lin', 'Tone knob', { offAbsent: true, page: true }),
  // v11-touch: the slot's own touch curve (shared/touch-curve.js), read only while velocityCurve is 'custom'. Absent
  // rows = the defaults (the linear curve), so a slot only carries the ones someone moved.
  num('slots.<i>.touch.shape', TOUCH_RANGE.shape.min, TOUCH_RANGE.shape.max, TOUCH_RANGE.shape.default, 'lin', 'log',
    'Touch shape'),
  num('slots.<i>.touch.min', 0, 1, TOUCH_RANGE.min.default, 'lin', 'lin', 'Softest note'),
  num('slots.<i>.touch.max', 0, 1, TOUCH_RANGE.max.default, 'lin', 'lin', 'Loudest note'),
  num('slots.<i>.touch.top', TOUCH_RANGE.top.min, TOUCH_RANGE.top.max, TOUCH_RANGE.top.default, 'lin', 'lin',
    'Full volume at', { step: 1 }),
  // reverb
  num('fx.reverb.size', 0, 1, 0.5, 'lin', 'lin', 'Reverb size'),
  num('fx.reverb.damp', 0, 1, 0.5, 'lin', 'lin', 'Reverb damping'),
  num('fx.reverb.predelay', 0, 0.2, 0.02, 's', 'lin', 'Pre-delay'),
  num('fx.reverb.returnGain', 0, 2, 1, 'dB-display', 'lin', 'Room level'), // UI-4: was 'Space level'
  // ATTACK (2.4, D72): 12 dB/octave cuts on the room's return; 20 Hz / 20 kHz = off = absent (no filter at all)
  num('fx.reverb.lowCut', 20, 1000, 20, 'Hz', 'log', 'Low cut', { offAbsent: true, native: true }),
  num('fx.reverb.highCut', 500, 20000, 20000, 'Hz', 'log', 'High cut', { offAbsent: true, native: true }),
  // SHIMMER (2.6, D77): how much of the room's tail goes back in an octave up; Fifth (0 / 1) adds a fifth above that
  num('fx.reverb.shimmer', 0, 1, 0, 'lin', 'lin', 'Shimmer', { offAbsent: true, native: true }),
  num('fx.reverb.shimmerFifth', 0, 1, 0, 'lin', 'lin', 'Shimmer fifth', { step: 1, offAbsent: true, native: true }),
  // delay
  num('fx.delay.time', 0.05, 1.5, 0.375, 's', 'log', 'Delay time'),
  num('fx.delay.feedback', 0, 0.9, 0.35, 'lin', 'lin', 'Feedback'),
  bool('fx.delay.pingpong', false, 'Ping-pong'),
  num('fx.delay.tone', 0, 1, 0.5, 'lin', 'lin', 'Delay tone'),
  enm('fx.delay.sync', ['off', '1/4', '1/8d', '1/8'], 'off', 'Tempo sync'),
  num('fx.delay.returnGain', 0, 2, 1, 'dB-display', 'lin', 'Delay level'),
  // chorus
  num('fx.chorus.rate', 0.05, 3, 0.4, 'Hz', 'log', 'Chorus rate'),
  num('fx.chorus.depth', 0, 1, 0.5, 'lin', 'lin', 'Chorus depth'),
  num('fx.chorus.returnGain', 0, 2, 1, 'dB-display', 'lin', 'Chorus level'),
  // lofi (amount 0 = bit-exact bypass)
  num('fx.lofi.amount', 0, 1, 0, 'lin', 'lin', 'Lofi'),
  num('fx.lofi.wow', 0, 1, 0.5, 'lin', 'lin', 'Wow'),
  num('fx.lofi.flutter', 0, 1, 0.5, 'lin', 'lin', 'Flutter'),
  num('fx.lofi.crackle', 0, 1, 0.3, 'lin', 'lin', 'Crackle'),
  num('fx.lofi.bits', 0, 1, 0.5, 'lin', 'lin', 'Bit crush'),
  num('fx.lofi.tone', 0, 1, 0.5, 'lin', 'lin', 'Lofi tone'),
  num('fx.lofi.saturation', 0, 1, 0.5, 'lin', 'lin', 'Saturation'),
  // master EQ (after lofi, before master gain): low shelf 100 Hz, peaking 1 kHz (Q .8), high shelf 8 kHz
  num('fx.eq.low', -12, 12, 0, 'dB', 'lin', 'Master low'),
  num('fx.eq.mid', -12, 12, 0, 'dB', 'lin', 'Master mid'),
  num('fx.eq.high', -12, 12, 0, 'dB', 'lin', 'Master high'),
  // glue compressor (after the master EQ): 0 = bypassed (disconnected), 1 = thr −24 dB, ratio 4, unity at −23 dBFS
  num('fx.comp.amount', 0, 1, 0, 'lin', 'lin', 'Glue'),
  // master (default −6 dB, SPEC §3.1)
  num('master.volume', 0, 2, MINUS6DB, 'dB-display', 'lin', 'Master'),
  // drone
  num('drone.gain', 0, 2, MINUS6DB, 'dB-display', 'lin', 'Drone level'),
  num('drone.brightness', 0, 1, 0.5, 'lin', 'lin', 'Brightness'),
  num('drone.movement', 0, 1, 0.3, 'lin', 'lin', 'Movement'),
  num('drone.width', 0, 1, 0.7, 'lin', 'lin', 'Width'),
  num('drone.fade', 1, 20, 4, 's', 'lin', 'Key fade'),
]);

/** Generic entry for per-instrument params; real ranges come from engine.listInstruments(). */
export const INSTRUMENT_PARAM_ENTRY = Object.freeze({
  path: 'slots.<i>.params.<key>',
  dynamic: true,
  min: -Infinity,
  max: Infinity,
  default: null,
  unit: 'lin',
  curve: 'lin',
  label: 'Instrument parameter',
});

const BY_PATTERN = new Map(PARAMS.map((e) => [e.path, e]));
const SLOT_RE = /^slots\.(\d+)\.(.+)$/;
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A slot index as written in a path: no sign, no leading zero ('0'..'15'; '01' is not one). */
const INDEX_RE = /^(0|[1-9]\d?)$/;
const boundOf = (n) => (Number.isInteger(n) ? Math.min(MAX_SLOTS, Math.max(1, n)) : SLOT_COUNT);
/**
 * The grammar's bound: never under SLOT_COUNT (a song's own count is the store's check), so isValidPath / parsePath
 * stay safe as an Array callback (`paths.every(isValidPath)` passes the index as the second argument).
 */
const grammarOf = (n) => Math.max(SLOT_COUNT, boundOf(n));

/**
 * Normalise a concrete path to its table pattern.
 * @param {string} path
 * @param {number} [slotCount=SLOT_COUNT] slot indices below this are valid (SLOT_COUNT..MAX_SLOTS; less reads as 4;
 *   UIA: the default stays the web engine's 4, so app/js/engine and the bridge shim see the grammar they were
 *   written for)
 * @returns {{pattern:string, slot:number|null, key:string|null}|null}
 */
export function parsePath(path, slotCount = SLOT_COUNT) { // INTERFACE-CHANGE(UIA): + slotCount
  if (typeof path !== 'string') return null;
  const m = SLOT_RE.exec(path);
  if (!m) return !path.startsWith('slots.') && BY_PATTERN.has(path) ? { pattern: path, slot: null, key: null } : null;
  if (!INDEX_RE.test(m[1]) || Number(m[1]) >= grammarOf(slotCount)) return null;
  const slot = Number(m[1]);
  const rest = m[2];
  if (rest.startsWith('params.')) {
    const key = rest.slice(7);
    return KEY_RE.test(key) ? { pattern: 'slots.<i>.params.<key>', slot, key } : null;
  }
  const pattern = `slots.<i>.${rest}`;
  return BY_PATTERN.has(pattern) ? { pattern, slot, key: null } : null;
}

/**
 * Table entry for a concrete path ('slots.1.gain' → the 'slots.<i>.gain' entry). Every slot index below MAX_SLOTS
 * has the same rows (UIA), so clamp / formatValue work for slots.0..15.
 * @param {string} path
 * @returns {ParamEntry|null}
 */
export function describe(path) {
  const p = parsePath(path, MAX_SLOTS); // INTERFACE-CHANGE(UIA): slots 0..15
  if (!p) return null;
  return p.pattern === INSTRUMENT_PARAM_ENTRY.path ? INSTRUMENT_PARAM_ENTRY : BY_PATTERN.get(p.pattern);
}

/**
 * @param {string} path
 * @param {number} [slotCount=SLOT_COUNT] see parsePath (MAX_SLOTS = the 2.0 song grammar)
 * @returns {boolean} true when the path is a valid parameter address (controlIds like 'panic' are not)
 */
export function isValidPath(path, slotCount = SLOT_COUNT) { // INTERFACE-CHANGE(UIA): + slotCount
  return parsePath(path, slotCount) !== null;
}

/**
 * ATTACK (2.4, D72): true when `value` is the off value of an offAbsent row, which the store keeps as an absent field
 * (a knob's or slider's end comes out of a log curve a rounding error away).
 * @param {string} path
 * @param {*} value
 * @returns {boolean}
 */
export function isOffValue(path, value) {
  const e = describe(path);
  if (!e || e.offAbsent !== true) return false;
  if (e.unit === 'enum' || e.unit === 'bool' || e.unit === 'text') return value === e.default; // ARP (D76), SEQ (D106)
  return typeof value === 'number' && Math.abs(value - e.default) <= 1e-6 * Math.max(1, Math.abs(e.default));
}

/**
 * Every concrete non-dynamic path (slot patterns expanded for 0..slotCount-1), in table order.
 * @param {number} [slotCount=SLOT_COUNT]
 * @returns {string[]}
 */
export function expandPaths(slotCount = SLOT_COUNT) { // INTERFACE-CHANGE(UIA): + slotCount
  const n = grammarOf(slotCount);
  const out = [];
  for (const e of PARAMS) {
    if (e.path.includes('<i>')) for (let i = 0; i < n; i++) out.push(e.path.replace('<i>', String(i)));
    else out.push(e.path);
  }
  return out;
}

/**
 * Coerce and clamp a value for a path.
 * numbers: Number(value), NaN → default (dynamic: NaN → null), clamp to [min,max], round when step=1.
 * bool: booleans as-is; numbers → value >= 0.5; 'true'/'on'/'1' → true; else false.
 * enum: a member → itself; a number → enum[clamped round(index)]; else default.
 * text (SEQ, D106): a word the row takes → itself; else default.
 * words (sustain): a numeric row's `words` ('natural') pass as-is; an optional row's null / NaN → its default (null).
 * @param {string} path
 * @param {*} value
 * @returns {number|boolean|string|null}
 * @throws {TypeError} unknown path (check isValidPath first)
 */
export function clamp(path, value) {
  const e = describe(path);
  if (!e) throw new TypeError(`params.clamp: unknown path "${path}"`);
  if (e.unit === 'bool') {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value >= 0.5;
    if (typeof value === 'string') return ['true', 'on', '1'].includes(value.toLowerCase());
    return false;
  }
  if (e.unit === 'enum') {
    if (e.enum.includes(value)) return value;
    if (typeof value === 'number' && Number.isFinite(value)) {
      const i = Math.min(e.enum.length - 1, Math.max(0, Math.round(value)));
      return e.enum[i];
    }
    return e.default;
  }
  if (e.unit === 'text') return e.valid(value) ? value : e.default;
  if (e.dynamic && typeof value === 'boolean') return value;
  if (e.words && e.words.includes(value)) return value;
  let v = typeof value === 'number' ? value : Number(value);
  if (Number.isNaN(v) || value === null || value === undefined || value === '') return e.default;
  v = Math.min(e.max, Math.max(e.min, v));
  if (e.step === 1) v = Math.round(v);
  return v;
}

/**
 * Fader position → linear gain: 2·pos³ (top ≈ +6 dB). pos clamped to 0..1.
 * @param {number} pos01
 * @returns {number} 0..2
 */
export function faderTaper(pos01) {
  const p = Math.min(1, Math.max(0, Number(pos01) || 0));
  return 2 * p * p * p;
}

/**
 * Linear gain → fader position (inverse of faderTaper), clamped 0..1.
 * @param {number} gain
 * @returns {number}
 */
export function inverseTaper(gain) {
  const g = Number(gain);
  if (!(g > 0)) return 0;
  return Math.min(1, Math.cbrt(g / 2));
}

/**
 * D108: how far the drive's Amount (slider or knob) is turned → the stored amount. The overtones a drive adds are nearly all
 * there by 0.5, so 2.11's even scale was rough from its middle on. Up to a quarter the two are the same; three quarters is 0.38.
 * What is stored means what it did.
 * @param {number} pos01
 * @returns {number} 0..1
 */
export function driveAmountAt(pos01) {
  const p = Math.min(1, Math.max(0, Number(pos01) || 0));
  return p <= 0.25 ? p : p <= 0.75 ? 0.25 + (p - 0.25) * 0.26 : 0.38 + (p - 0.75) * 2.48;
}

/** Inverse of driveAmountAt. @param {number} amount @returns {number} 0..1 */
export function driveTurnOf(amount) {
  const v = Math.min(1, Math.max(0, Number(amount) || 0));
  return v <= 0.25 ? v : v <= 0.38 ? 0.25 + (v - 0.25) / 0.26 : Math.min(1, 0.75 + (v - 0.38) / 2.48);
}

/**
 * @param {number} g linear gain
 * @returns {number} dB (−Infinity for g <= 0)
 */
export function gainToDb(g) {
  return g > 0 ? 20 * Math.log10(g) : -Infinity;
}

/**
 * @param {number} db
 * @returns {number} linear gain (0 for −Infinity)
 */
export function dbToGain(db) {
  return db === -Infinity ? 0 : Math.pow(10, db / 20);
}

const MINUS = '−';
const signed = (n, digits) => {
  const s = Math.abs(n).toFixed(digits);
  if (Number(s) === 0) return (0).toFixed(digits);
  return (n < 0 ? MINUS : '+') + s;
};

/**
 * Human-readable value for UI labels.
 * gain → "−6.0 dB" / "+3.5 dB" / "0.0 dB" / "−∞ dB"; Hz → "0.40 Hz" / "180 Hz" / "1.8 kHz";
 * s → "350 ms" / "1.20 s"; dB (EQ) → "+3.0 dB" / "0.0 dB"; width → "80%"; bool → "On"/"Off"; semis → "+2 st"; midi → "C4"; pan → "L 50" / "C" / "R 50";
 * octave → "+1"; 0..1 params → "50%"; enum → the value.
 * @param {string} path
 * @param {*} value
 * @returns {string}
 */
export function formatValue(path, value) {
  const e = describe(path);
  if (!e) return String(value);
  switch (e.unit) {
    case 'bool':
      return clamp(path, value) ? 'On' : 'Off';
    case 'enum':
    case 'text':
      return String(clamp(path, value));
    case 'dB-display': {
      const db = gainToDb(Number(value));
      if (db === -Infinity) return `${MINUS}∞ dB`;
      return `${db > -0.05 && db < 0.05 ? '0.0' : signed(db, 1)} dB`;
    }
    case 'Hz': {
      const f = Number(value);
      if (f >= 1000) return `${(f / 1000).toFixed(f >= 10000 ? 0 : 1)} kHz`;
      if (f >= 10) return `${Math.round(f)} Hz`;
      return `${f.toFixed(2)} Hz`;
    }
    case 's': {
      if (e.words && e.words.includes(value)) return value.charAt(0).toUpperCase() + value.slice(1);
      if (value === null || value === undefined) return 'Default'; // an optional row: the instrument's own
      const s = Number(value);
      return s < 1 ? `${Math.round(s * 1000)} ms` : `${s.toFixed(2)} s`;
    }
    case 'dB': {
      const d = Number(value);
      return `${Math.abs(d) < 0.05 ? '0.0' : signed(d, 1)} dB`;
    }
    case 'semis':
      return `${signed(Math.round(Number(value)), 0)} st`;
    case 'midi':
      return noteName(Number(value));
    default: {
      const v = Number(value);
      if (e.path === 'slots.<i>.pan') {
        const pct = Math.round(Math.abs(v) * 100);
        return pct === 0 ? 'C' : `${v < 0 ? 'L' : 'R'} ${pct}`;
      }
      if (e.step === 1) return signed(Math.round(v), 0);
      if (e.path === 'slots.<i>.width') return `${Math.round(v * 100)}%`;
      if (e.min === 0 && e.max === 1) return `${Math.round(v * 100)}%`;
      if (typeof value === 'boolean') return value ? 'On' : 'Off';
      return Number.isFinite(v) ? String(Math.round(v * 100) / 100) : String(value);
    }
  }
}

/**
 * MIDI-learnable controlIds (SPEC §4), the 1.x list in its order (Settings' Learn table rows). UIA: the level of any
 * slot below MAX_SLOTS is learnable too (isLearnable, learnTargets): a learned fader acts on that slot of whichever
 * song plays, and does nothing in a song without it.
 */
export const LEARNABLE = Object.freeze([
  'slots.0.gain', 'slots.1.gain', 'slots.2.gain', 'slots.3.gain',
  'drone.gain', 'fx.reverb.returnGain', 'master.volume',
  'nextSong', 'prevSong', 'panic', 'fadeOutAll', 'swell',
  'nextScene', 'prevScene', // v11-scenes: a footswitch steps the song's scenes
  'go', 'cueNext', 'cuePrev', // Lane S (DECISIONS D6): hands-free "Cue, then Go"
]);
const SLOT_GAIN_RE = /^slots\.(0|[1-9]\d?)\.gain$/;

/**
 * UIA: the slot index of a 'slots.<i>.gain' id with i < slotCount, else null (wheel targets, learn ids).
 * @param {string} id
 * @param {number} [slotCount=MAX_SLOTS]
 * @returns {number|null}
 */
export function slotGainIndex(id, slotCount = MAX_SLOTS) {
  const m = SLOT_GAIN_RE.exec(typeof id === 'string' ? id : '');
  return m && Number(m[1]) < boundOf(slotCount) ? Number(m[1]) : null;
}

/**
 * Learnable controlIds for a song with `slotCount` slots: LEARNABLE, then 'slots.4.gain' … for the slots past 4.
 * @param {number} [slotCount=SLOT_COUNT]
 * @returns {string[]}
 */
export function learnTargets(slotCount = SLOT_COUNT) {
  const out = [...LEARNABLE];
  for (let i = SLOT_COUNT; i < boundOf(slotCount); i++) out.push(`slots.${i}.gain`);
  return out;
}

/**
 * @param {string} controlId
 * @returns {boolean}
 */
export function isLearnable(controlId) {
  // INTERFACE-CHANGE(UIA): also 'slots.<i>.gain' for i < 16
  return LEARNABLE.includes(controlId) || slotGainIndex(controlId) !== null;
}

/**
 * @param {string} controlId
 * @returns {boolean} true for momentary actions (nextSong/prevSong/panic/fadeOutAll/swell/nextScene/prevScene,
 *   go/cueNext/cuePrev), false for faders
 */
export function isLearnButton(controlId) {
  return isLearnable(controlId) && !isValidPath(controlId, MAX_SLOTS);
}

/** Per-role slot defaults (roles 0 Keys, 1 Pad, 2 Extra, 3 Bass). */
export const ROLE_DEFAULTS = Object.freeze([
  Object.freeze({ name: 'Keys', color: 'orange', sustain: true, sends: Object.freeze({ reverb: 0.25, delay: 0.1, chorus: 0 }) }),
  Object.freeze({ name: 'Pad', color: 'green', sustain: true, sends: Object.freeze({ reverb: 0.5, delay: 0.15, chorus: 0.4 }) }),
  Object.freeze({ name: 'Extra', color: 'blue', sends: Object.freeze({ reverb: 0.35, delay: 0.2, chorus: 0.2 }) }),
  Object.freeze({ name: 'Bass', color: 'purple', mono: 'lowest', highNote: 59, sends: Object.freeze({ reverb: 0, delay: 0, chorus: 0 }) }),
]);

/**
 * UIA: the role of slot `i`: Keys, Pad, Extra, Bass, then 'Sound 5' … 'Sound 16' with Extra's defaults (a layer
 * that sits in the mix: some Space and Echo, no mono, the whole keyboard). Its colour is the CSS var --slot-<i>
 * (styles.css: slots 5..16 mix the four role colours of the theme).
 * @param {number} i 0..MAX_SLOTS-1
 * @returns {{name:string, color:string, sustain?:boolean, mono?:string, highNote?:number, sends:object}|null}
 */
export function slotRole(i) {
  if (!Number.isInteger(i) || i < 0 || i >= MAX_SLOTS) return null;
  return ROLE_DEFAULTS[i] || Object.freeze({ ...ROLE_DEFAULTS[2], name: `Sound ${i + 1}`, color: `slot-${i}` });
}

/**
 * UIA: the display name of slot `i` ('Keys' … 'Bass', then 'Sound 5' …).
 * @param {number} i
 * @returns {string}
 */
export function slotName(i) {
  return slotRole(i)?.name || `Sound ${Number(i) + 1}`;
}

/**
 * Fresh, fully-populated Slot for a role.
 * @param {number} roleIndex 0..MAX_SLOTS-1 (UIA: 4.. take slotRole's 'Sound n' defaults)
 * @param {{type:'sampler'|'synth'|'organ'|'au', id:string}} instrumentRef
 * @returns {object} Slot (SPEC §2)
 * @throws {RangeError} bad role; {TypeError} bad instrumentRef
 */
export function defaultSlot(roleIndex, instrumentRef) {
  const role = slotRole(roleIndex); // INTERFACE-CHANGE(UIA): roles 0..15 (was 0..3)
  if (!role) throw new RangeError(`defaultSlot: roleIndex must be 0..${MAX_SLOTS - 1}, got ${roleIndex}`);
  if (!instrumentRef || typeof instrumentRef.type !== 'string' || typeof instrumentRef.id !== 'string') {
    throw new TypeError('defaultSlot: instrumentRef must be {type, id}');
  }
  const { type, id } = instrumentRef;
  return {
    instrument: type === 'au' ? { ...instrumentRef } : { type, id }, // AUHOST (D90): with its name
    gain: 0.8,
    pan: 0,
    octave: 0,
    transpose: 0,
    lowNote: 0,
    highNote: role.highNote ?? 127,
    sustain: role.sustain ?? true,
    bendEnabled: type === 'synth' || type === 'organ' || type === 'au',
    mono: role.mono ?? 'off',
    velocityCurve: 'normal',
    sends: { ...role.sends },
    params: {},
  };
}
