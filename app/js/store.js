// Worship Rig state model + persistence (SPEC §2, REVIEW 4.9, 6.9). Pure ES module: no DOM, no Web Audio.
//
// State shape (schema 2; UIA, native DECISIONS D3):
//   { schema:2,
//     songs: { [id]: Song }, songOrder: [id],            // library (map + display order)
//     setlists: { [id]: Setlist }, setlistOrder: [id],
//     settings: Settings,                                 // SPEC §2 + setlistIndex (position in current setlist)
//     meta: { factorySeeded, factoryVersion, createdAt, packSongs? } }
// Patch packs (2.x step 1, DECISIONS O-AW-PP): meta.packSongs = { '<slug>:<file>[#n]': {id, hash, sig} } remembers
//   every pack song this library ever took (id = its library song, hash = the pack version it was written from,
//   sig = songFingerprint of what was written). Never pruned: a deleted pack song keeps its entry, so it is never
//   added again (topUpFactory's "once" rule). Absent until a pack song is added.
// Everything returned by get() is deep-frozen; change it only through set()/update()/helpers.
//
// Paths for set(path, value):
//   • §4 parameter grammar → the CURRENT song: 'slots.1.gain', 'fx.reverb.size', 'master.volume', 'drone.gain'
//   • 'song.<field…>' → the current song: 'song.hearIn', 'song.patch.modWheel.target', 'song.drone.mode'
//   • entity paths: 'songs.<id>.name', 'songs.<id>.patch.slots.0.instrument', 'setlists.<id>.songIds',
//     'settings.latency', 'songOrder', 'setlistOrder'
//   • current-song slot aliases (not §4 grammar): 'slots.<i>' (create with a Slot / clear with null),
//     'slots.<i>.instrument' (change the instrument; params reset), 'slots.<i>.muted' (true/false),
//     'slots.<i>.mutedGain' (ui-core compat) — all resolve to 'songs.<cur>.patch.slots.<i>…'
// Values are validated/clamped (params.clamp); invalid writes return false and warn. Numeric params must be finite
// numbers (NaN/Infinity/strings/null are rejected). Path segments that collide with Object.prototype
// ('__proto__', 'constructor', 'toString', …) are rejected.
// Slot mute (SPEC §10): Slot.muted:true + Slot.gainBeforeMute (absent when unmuted); the engine only sees gain (0 while muted).
//   ui-core's convention (gain 0 + mutedGain) is accepted and mirrored: mutedGain === gainBeforeMute while muted.
// Persistence: debounced; a failed save is retried (1 s, 5 s, 30 s, then every 30 s) and flushed on pagehide /
//   visibility hidden. loadInfo.readOnly = true means nothing is written (an unreadable library whose backup
//   could not be written, or a second window — setReadOnly()); onInfo(fn) reports loadInfo changes.
// subscribe((state, changedPaths) => …) is batched per microtask; changedPaths are canonical entity paths
// ('songs.<id>.patch.slots.1.gain', 'songs.<id>.drone.gain', 'settings.view', …).
// Schema 2 (UIA, native DECISIONS D3): Song.patch.slots has 1..MAX_SLOTS (16) entries (a Slot, or null = an empty
//   slot); its length is the song's slot count. Schema 1 had exactly 4, so migrate() keeps a 1.x song's 4 entries
//   byte for byte (a schema-1 array of another length is padded / cut to 4, as 1.x did); new songs start with 4.
//   Slot paths ('slots.<i>…') address i < that song's slot count; addSlot / removeSlot change the count (removeSlot
//   moves later slots down and re-points wheel targets and scenes). D23: insertSlot / moveSlot re-order the slots and
//   carry each slot's wheel targets and scene entries with it (MIDI learn stays positional); an in-memory slot
//   lineage lets a Revert of the patch take the scenes back to the earlier order (noteLayout). Loading a schema-1
//   library that has songs first keeps a copy of it (1.1 cannot read schema 2).
// Kept copies (D8, review E5 M4): `<key>.kept-<ts>.<kind>.s<schema>` hold whole libraries that must never be rotated
//   away: the 1.x text kept at an upgrade ('migration'), a newer library set aside here or by 1.x ('downgrade'; 1.x
//   puts it in the `.backup-` rotation, and the next load moves it here) and the library a restore replaced
//   ('restore'). No count limit; only when storage is full is an earlier state of a still-kept library removed (all
//   its songs and setlists are in a newer copy of its version; D8 skeptic K2), with a notice. keptLibraries() lists
//   them (plus 1.1.1's separate `<key>.1x` library) for "Restore previous library…". onNotice(fn) reports what the
//   UI should say (that, and D9's size warning).
// Trial songs (UI v6 U7a, native DECISIONS D17 "Try it"): startTrial(entry) puts a Song bank song in `songs` under
//   an id `trial:<n>` (isTrialId) so every view and the controller play it like any song, but it is never library
//   state: not in songOrder or any setlist, never persisted (persistNow / exportJSON / keepCurrent write
//   persisted(): no trial song, and the navigation it replaced), never marks the library edited, and a write that
//   only touches a trial song (or selects one) schedules no save. migrate() drops any `trial:` song, so a reload or
//   a library replace ends a trial. endTrial(id) removes it.
import { mod12, transposeSemis } from './shared/music.js';
import { isValidId as isThemeId, DEFAULT_THEME_ID } from './shared/themes.js';
import { normalizeHotkeys } from './shared/hotkeys.js';
import {
  PARAMS, clamp, describe, isOffValue, isValidPath as isValidPath4, defaultSlot, SLOT_COUNT, MAX_SLOTS, slotGainIndex, isLearnable,
} from './shared/params.js';
import { normalizeTouch, PEDAL_CURVES, COMPUTER_KEYBOARD, validDynRange } from './shared/touch-curve.js';
import {
  validCurve, normalizeAdjust, normalizeBalance, validFixed, normalizeLibrary, FIXED_DEFAULT,
} from './shared/velocity-cal.js';
import { normalizeClick, validTimeSig } from './shared/click-math.js';
import { normalizeScenes } from './shared/scenes.js';
import { comeInsFrom } from './shared/come-in.js';
import {
  KEY_FIELDS, keyFieldsOf, validKeyFields, placeKeysOf, placeKeyOf, withPlaceKey, librarySong,
} from './shared/place-keys.js'; // SETS (D102)
import { validPackEntry, packModeOf, songFingerprint, PACK_ID_RE, PACK_ID_MAX } from './shared/patch-packs.js';
import { learnFields, isLearnablePath, isPluginControl } from './shared/learn.js';
import { isAu, auRef } from './shared/audio-units.js'; // AUHOST (D90)
import {
  FACTORY_SONGS, FACTORY_VERSION, FACTORY_SINCE, CATEGORIES, WHEEL_TARGETS, BEND_MODES, DRONE_MODES, defaultFx, defaultDrone, defaultRouting,
  blankSong, factoryById,
} from './presets.js';

// UIA: the store speaks the 2.0 song grammar (slots.0..15); which of them a song has is its patch.slots.length
const isValidPath = (p) => isValidPath4(p, MAX_SLOTS);

export const SCHEMA = 2; // INTERFACE-CHANGE(UIA): 1 → 2 (1..16 slots per song, native DECISIONS D3)
export const STORAGE_KEY = 'rig.v1';
export const INSTRUMENT_TYPES = Object.freeze(['sampler', 'synth', 'organ', 'au']); // au: AUHOST (D90)
export const LATENCIES = Object.freeze(['lowest', 'balanced', 'safe']);
export const VELOCITY_SENS = Object.freeze(['soft', 'normal', 'hard', 'fixed']);
export const VIEWS = Object.freeze(['perform', 'edit']);
/**
 * v11-touch: settings.keyboards (optional; absent until a keyboard is remembered or given a curve) =
 * { [MIDI device name]: { touch?: {shape,min,max,top}, remember?: true } }. touch = the keyboard's own curve, which
 * slots on 'normal' inherit; remember = prefer this device when choosing the "first keyboard" automatically. Keyed by
 * name (Web MIDI ids change when a device is re-plugged). COMPUTER_KEYBOARD is the on-screen + computer keys entry.
 */
export { COMPUTER_KEYBOARD };
export const KEYBOARDS_MAX = 32;
export const KEYBOARD_NAME_MAX = 120;
/** Song categories the UI groups by (factory categories incl. 'synth', plus 'user'). Unknown strings are kept. */
export const SONG_CATEGORIES = Object.freeze([...CATEGORIES, 'user']);
/** Settings that belong to this machine and survive a replace-import. */
// menubar-A (C7): menu-bar mode and low-resource are how this machine runs the app, not library content.
// v11-electron: so are the global hotkeys and the update check (optional; absent = hotkeys off, checking on).
export const DEVICE_LOCAL_SETTINGS = Object.freeze([
  'outputDeviceId', 'padFolder', 'midiInputId', 'midiInputName', 'menuBarMode', 'lowResource', 'audioSleepSec',
  'hotkeys', 'updateCheck',
  // v11-metronome: the click's monitor setup (level, count-in, outputs 3–4) and the MIDI clock port are this rig's
  'click', 'midiClockOut',
  // v11-decisions (Ryan 2026-11-03, checklist Q7): the keyboard curves / "remember" are per MIDI device and stay with
  // each Mac: not exported, a replace-import keeps this Mac's, an incoming library's are dropped
  'keyboards',
  // Ryan 2026-11-20 (hardware batch): the dynamic range is this player's keyboard and room, like the curves
  'dynamicRange',
  // 2.0 (native DECISIONS D1, D2, D4): voices, buffer size and the voice limit are sized for this machine's CPU and
  // audio device, so an imported library never carries another Mac's (or an iPad's) choice
  'polyphony', 'bufferFrames', 'voiceLimit',
  // UIB (DECISIONS D5): "Freeze drone to save CPU" is about this machine's CPU, like the voices above
  'droneFreeze',
  // AUHOST (D90): this Mac's plugins; a library from elsewhere never turns them on
  'audioUnits',
  // OUT (D42): the names of an audio interface's output pairs ("Out 3–4: Pads to FOH") belong to that interface on
  // this machine: per output device id, never taken from a file
  'outputNames',
  // OUTCOMP (D101): the pairs of an interface that go out without the songs' Glue
  'outputComp',
  // SURROUND (D75): how a plugin's music comes out of each audio output of this machine
  'surround',
  // Chord charts (D7; C-SHIP / D33: on by default in 2.0, false = off): this machine's choice; a replace-import never
  // turns it on or off
  'chartView',
  // UI v6 (D22, hidden until Ryan flips it): a preview switch for this machine
  'uiV6',
  // TOUCH2 (D48): the curve library (named velocity curves saved on this device, picked per keyboard), like the
  // keyboards' own curves
  'touchCurves',
  // D24.7: "Esc always panics" is how this player's hands work this machine's keyboard; true or absent (off)
  'escPanics',
  // STEMS (D78): "Each part in its own file" is about this machine's disk: true or absent (off)
  'recordParts',
  // D32 (U-CVD): "Colour-blind colours" is this player's eyes on this screen, like the theme's Auto light: 'rg' |
  // 'by' or absent (Off); an imported library never brings another player's
  'cvd',
]);
/** D32 (U-CVD) settings.cvd: red–green (deutan / protan) or blue–yellow (tritan) instrument colours; absent = Off. */
export const CVD_TYPES = Object.freeze(['rg', 'by']);
/** 2.0 settings.polyphony (D1): voices per sound (slot). Optional; absent = POLYPHONY_DEFAULT. */
export const POLYPHONY_CHOICES = Object.freeze([32, 64, 128]);
export const POLYPHONY_DEFAULT = 64;
/** 2.0 settings.bufferFrames (D2): the audio buffer the host asks the device for. Optional; absent = the default. */
export const BUFFER_FRAMES_CHOICES = Object.freeze([64, 128, 256, 512]);
export const BUFFER_FRAMES_DEFAULT = 128;
/** 2.0 settings.voiceLimit (D4): total live voices across all sounds. Optional; absent = 'auto'. */
export const VOICE_LIMIT_CHOICES = Object.freeze(['auto', 128, 256, 512, 'off']);
export const VOICE_LIMIT_DEFAULT = 'auto';
const SOUND_2_CHOICES = Object.freeze({
  polyphony: POLYPHONY_CHOICES, bufferFrames: BUFFER_FRAMES_CHOICES, voiceLimit: VOICE_LIMIT_CHOICES,
});
/**
 * A valid value for one of the 2.0 Sound settings, else undefined. Numeric strings ("128", from a hand-edited or
 * exported file) are accepted for the numeric choices; anything off the list is refused, never clamped (a buffer of
 * 100 frames is not "almost 128").
 * @param {'polyphony'|'bufferFrames'|'voiceLimit'} key
 * @param {*} v
 * @returns {number|string|undefined}
 */
export function validSound2(key, v) {
  const list = SOUND_2_CHOICES[key];
  if (!list) return undefined;
  if (list.includes(v)) return v;
  const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
  return list.includes(n) ? n : undefined;
}
/**
 * The 2.0 Sound settings with their defaults filled in (the store keeps them absent until the user picks one).
 * @param {object} settings
 * @returns {{polyphony:number, bufferFrames:number, voiceLimit:(number|'auto'|'off')}}
 */
export function sound2Of(settings) {
  const s = settings || {};
  return {
    polyphony: validSound2('polyphony', s.polyphony) ?? POLYPHONY_DEFAULT,
    bufferFrames: validSound2('bufferFrames', s.bufferFrames) ?? BUFFER_FRAMES_DEFAULT,
    voiceLimit: validSound2('voiceLimit', s.voiceLimit) ?? VOICE_LIMIT_DEFAULT,
  };
}
/**
 * Chart view (D7, hidden; CONTRACT_CHANGES "Chart view (D7, hidden)"): song.chart is optional (absent until a chart is
 * added) = `{text, format?, key?, name?}`. `text` is the raw source (ChordPro or plain chord-over-lyrics) and is the
 * only thing stored: the parsed model is derived at view time (views/chart/logic.js). `format` is 'chordpro' | 'plain'
 * (absent = detect at view time), `key` the key the chart is written in when its source names none, `name` the file
 * it came from. Unknown fields are kept. CHART_MAX_CHARS caps `text` (UTF-16 units, what localStorage counts).
 */
export const CHART_MAX_CHARS = 65536;
export const CHART_FORMATS = Object.freeze(['chordpro', 'plain']);
const CHART_KEY_RE = /^[A-G][#b]?m?$/;
const CHART_NAME_MAX = 200;

/**
 * Normalise a song.chart value (migrate, store writes). Idempotent.
 * @param {*} raw
 * @returns {object|null} null = no usable chart (not an object, empty or over CHART_MAX_CHARS)
 */
export function normalizeChart(raw) {
  if (!isObj(raw) || typeof raw.text !== 'string' || !raw.text.trim() || raw.text.length > CHART_MAX_CHARS) return null;
  const out = {};
  for (const [k, v] of Object.entries(raw)) if (!isReservedKey(k)) out[k] = clone(v);
  if (!CHART_FORMATS.includes(out.format)) delete out.format;
  if (hasOwn(out, 'key') && !(typeof out.key === 'string' && CHART_KEY_RE.test(out.key))) delete out.key;
  if (hasOwn(out, 'name')) {
    if (typeof out.name === 'string' && out.name.trim()) out.name = out.name.trim().slice(0, CHART_NAME_MAX);
    else delete out.name;
  }
  return out;
}

/**
 * Why a chart can't be stored, in words for the user (null = it can).
 * @param {*} raw
 * @returns {string|null}
 */
export function chartError(raw) {
  if (!isObj(raw) || typeof raw.text !== 'string' || !raw.text.trim()) return 'The chart is empty.';
  if (raw.text.length > CHART_MAX_CHARS) {
    return `That chart is too large (${Math.ceil(raw.text.length / 1024)} KB). A chart can be at most `
      + `${CHART_MAX_CHARS / 1024} KB.`;
  }
  return null;
}

/**
 * D55 (chart and notes history, Ryan 2026-11-29): a song's chart and notes keep their last versions, so an edit (a
 * helper's from a phone mid-service, or the Mac's own) can be undone, redone or restored. Optional song fields,
 * absent until the first edit after this version:
 *   chartHistory: {pos, list:[{chart:object|null, by:string|null, t:number|null, id, dev?, from?, kind?}, …]}
 *   notesHistory: {pos, list:[{notes:string, by, t, id, dev?, from?, kind?}, …]}           oldest first
 * `list[pos]` is the version the song shows now. `id` names a version for good (review S2: Restore and a step's
 * starting point go by it, never by index); `from` is the version it was made from (S6: Undo goes there); `kind` is
 * 'before' (the version from before the history began, nobody's: N8), 'restore' (S3: never merged) or 'found' (S8:
 * a value the song had that no write recorded). `chart: null` is "no chart" (removed). `by` is the device's name at
 * the Mac (null = this Mac; a remote can't take that name: S4), `dev` the remote's device id, `t` epoch ms (null =
 * from before the history began). Undo / Redo move `pos` and write that version back without a new entry; a save
 * after an Undo is appended (the versions undone stay in the list); Restore appends a copy. Caps: CHART_HISTORY_MAX
 * versions and CHART_HISTORY_MAX_CHARS of JSON per song, NOTES_HISTORY_MAX and NOTES_HISTORY_MAX_CHARS for notes; the
 * oldest go first, never the one shown, the newest or the newest of this Mac's (S5). One device's typed notes within
 * NOTES_MERGE_MS are one version (a write every 300 ms). All histories together keep HISTORY_BUDGET_CHARS, and they
 * are the first thing let go of when the library would pass its restore cap (B1). Versions are dropped by these caps,
 * so "nothing is lost" holds within them only. Song exports, copies, merges and pack songs carry no history (S7).
 */
export const CHART_HISTORY_MAX = 20;
export const CHART_HISTORY_MAX_CHARS = 131072;
export const NOTES_HISTORY_MAX = 10;
export const NOTES_HISTORY_MAX_CHARS = 32768;
export const NOTES_MERGE_MS = 60000;
/** The longest author name an entry keeps (a device name at the Mac is ≤ 40 code points). */
export const HISTORY_BY_MAX = 80;
/** D55: the two histories: their song field, the field they version, caps. */
export const HISTORIES = Object.freeze({
  chart: Object.freeze({ key: 'chartHistory', max: CHART_HISTORY_MAX, chars: CHART_HISTORY_MAX_CHARS, merge: 0 }),
  notes: Object.freeze({ key: 'notesHistory', max: NOTES_HISTORY_MAX, chars: NOTES_HISTORY_MAX_CHARS,
    merge: NOTES_MERGE_MS }),
});

/** One version's value, cleaned (undefined = unusable). */
function historyValue(field, v) {
  if (field === 'chart') return v === null || v === undefined ? null : normalizeChart(v) || undefined;
  return typeof v === 'string' ? v.slice(0, 10000) : undefined;
}
/** The song field's value as a version holds it (no chart = null, no notes = ''). */
const versionOf = (field, v) => historyValue(field, v) ?? (field === 'chart' ? null : '');
/** True when a version holds this value of the song's field. */
export const sameVersion = (field, a, b) => JSON.stringify(versionOf(field, a)) === JSON.stringify(versionOf(field, b));
/**
 * D55 review: the library's histories together keep at most this many characters of JSON. A library under
 * LIBRARY_MAX_CHARS with its histories then still fits LIBRARY_RESTORE_MAX_CHARS, so its own backup restores (D9). The
 * oldest versions across songs go first (B1).
 */
export const HISTORY_BUDGET_CHARS = 500000; // = LIBRARY_RESTORE_MAX_CHARS - LIBRARY_MAX_CHARS (a test checks it)
/** B1: a trim for the budget takes it this far under, so the next few saves don't each trim again. */
export const HISTORY_TRIM_TO = 0.9;
/** B1: a trim for the restore cap frees this much more than the write needs (a backup's envelope, migrate's keys). */
const HISTORY_TRIM_SLACK = 4096;
/** A version's own keys (by, dev, t, id, from, kind) in JSON, at most: what a recorded value costs on top of itself. */
const HISTORY_ENTRY_SLACK = 160;
/** D55 review S2: a version's id ([0-9a-z-], unique in its list). */
const VERSION_ID_RE = /^[0-9a-z-]{1,40}$/;
/** S4: a remote's device id (the server's `d7`). */
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** S3 / S8 / N8: how a version came to be (absent = an edit). */
export const VERSION_KINDS = Object.freeze(['before', 'restore', 'found']);
/** S4: names a remote may not show as: they are this Mac's ("this Mac" is how History names the Mac's versions). */
const RESERVED_AUTHOR_RE = /^(?:this|the|my)?\s*mac$/i;
/**
 * S4: a remote device's name as a version keeps it. A remote named like the Mac gets " (remote)", so History never
 * shows a remote's version as this Mac's.
 * @param {*} name
 * @returns {string|null}
 */
export function authorName(name) {
  if (typeof name !== 'string' || !name.trim()) return null;
  const n = name.trim().replace(/\s+/g, ' ');
  const cut = (s) => s.slice(0, HISTORY_BY_MAX);
  return RESERVED_AUTHOR_RE.test(n) ? cut(`${n.slice(0, HISTORY_BY_MAX - 9)} (remote)`) : cut(n);
}
/** S2: a new version id: its time in base 36, unique in the list (`-2`, `-3`… on a clash; '0' = no time). */
function versionId(list, t) {
  const base = Number.isFinite(t) && t >= 0 ? Math.round(t).toString(36) : '0';
  const have = new Set(list.map((e) => e.id));
  if (!have.has(base)) return base;
  for (let k = 2; ; k += 1) if (!have.has(`${base}-${k}`)) return `${base}-${k}`;
}
/**
 * S5: the versions a cap never drops: the one shown (`pos`), the newest, and the newest of this Mac's (no `dev`: the
 * Mac's own, or the version from before the history), so no run of remote saves can push out every version Ryan made.
 */
function pinnedOf(h) {
  const pin = new Set([h.pos, h.list.length - 1]);
  for (let i = h.list.length - 1; i >= 0; i -= 1) {
    if (!h.list[i].dev) {
      pin.add(i);
      break;
    }
  }
  return pin;
}
/**
 * Drop the oldest versions past the caps (count, then JSON size), never a pinned one (S5). One pass over the list
 * (N6: an imported list of thousands of versions is not shifted one by one).
 */
function capHistory(field, h) {
  const c = HISTORIES[field];
  const n = h.list.length;
  const pin = pinnedOf(h);
  const keep = new Array(n).fill(false);
  let count = 0;
  for (const i of pin) {
    keep[i] = true;
    count += 1;
  }
  for (let i = n - 1; i >= 0 && count < c.max; i -= 1) {
    if (!keep[i]) {
      keep[i] = true;
      count += 1;
    }
  }
  const size = h.list.map((e) => JSON.stringify(e).length + 1);
  let total = 1 + size.reduce((a, s, i) => a + (keep[i] ? s : 0), 0);
  for (let i = 0; i < n && total > c.chars; i += 1) {
    if (keep[i] && !pin.has(i)) {
      keep[i] = false;
      total -= size[i];
    }
  }
  if (count === n && keep.every(Boolean)) return h;
  const list = [];
  let pos = 0;
  for (let i = 0; i < n; i += 1) {
    if (!keep[i]) continue;
    if (i === h.pos) pos = list.length;
    list.push(h.list[i]);
  }
  return { ...h, pos, list };
}
/** N1: unknown fields at the top of a history are kept up to this much JSON (else all of them are dropped). */
const HISTORY_EXTRA_MAX_CHARS = 1024;

/**
 * D55: a song's chartHistory / notesHistory, cleaned (migrate, store writes). Idempotent. Unknown entry fields are
 * kept unless the entry is then over its history's size cap on its own (N1), and unknown top-level fields up to
 * HISTORY_EXTRA_MAX_CHARS. Every entry gets an `id` (S2); `from` (S6), `kind` and `dev` (S4) are kept when valid.
 * Re-review R2-N10: only a crafted or damaged file repeats an id. The first entry keeps it and a later one is given a
 * new one, so a `from` naming that id points at the first (Undo may step there). The store never writes such a list.
 * @param {*} raw
 * @param {'chart'|'notes'} field
 * @returns {{pos:number, list:object[]}|null} null = none (drop the field)
 */
export function normalizeHistory(raw, field) {
  if (!isObj(raw) || !Array.isArray(raw.list) || !HISTORIES[field]) return null;
  const c = HISTORIES[field];
  const list = [];
  const ids = new Set();
  const src = raw.list.length > 4 * c.max ? raw.list.slice(-4 * c.max) : raw.list; // N6: the newest ones decide
  const skipped = raw.list.length - src.length;
  for (const e of src) {
    if (!isObj(e)) continue;
    const value = historyValue(field, e[field]);
    if (value === undefined) continue;
    let out = {};
    for (const [k, v] of Object.entries(e)) if (!isReservedKey(k)) out[k] = clone(v);
    out[field] = value;
    const dev = typeof e.dev === 'string' && DEVICE_ID_RE.test(e.dev) ? e.dev : undefined;
    out.by = dev ? authorName(e.by) : typeof e.by === 'string' && e.by.trim() ? e.by.trim().slice(0, HISTORY_BY_MAX)
      : null;
    if (out.by !== null && !dev && RESERVED_AUTHOR_RE.test(out.by)) out.by = null; // a Mac version, as it says
    out.t = Number.isFinite(e.t) ? e.t : null;
    if (dev) out.dev = dev;
    else delete out.dev;
    if (typeof e.from === 'string' && VERSION_ID_RE.test(e.from)) out.from = e.from;
    else delete out.from;
    if (VERSION_KINDS.includes(e.kind)) out.kind = e.kind;
    else delete out.kind;
    if (JSON.stringify(out).length > c.chars) { // N1: only the known fields of an oversized entry
      out = { [field]: value, by: out.by, t: out.t, ...(dev ? { dev } : {}),
        ...(out.from ? { from: out.from } : {}), ...(out.kind ? { kind: out.kind } : {}) };
    }
    out.id = typeof e.id === 'string' && VERSION_ID_RE.test(e.id) && !ids.has(e.id) ? e.id : versionId(list, out.t);
    ids.add(out.id);
    list.push(out);
  }
  if (!list.length) return null;
  const at = Number.isInteger(raw.pos) ? raw.pos - skipped : list.length - 1;
  const pos = Math.min(list.length - 1, Math.max(0, at));
  const extra = {};
  for (const [k, v] of Object.entries(raw)) if (k !== 'pos' && k !== 'list' && !isReservedKey(k)) extra[k] = clone(v);
  const keepExtra = JSON.stringify(extra).length <= HISTORY_EXTRA_MAX_CHARS ? extra : {};
  return capHistory(field, { ...keepExtra, pos, list });
}

/** A version's index in a history by its id (-1 = not there). */
const indexOfVersion = (h, id) => (typeof id === 'string' ? h.list.findIndex((e) => e.id === id) : -1);

/**
 * D55: the version an undo / redo / restore of a song's history would bring back, or undefined when the op does
 * nothing. Pure. Review S6: Undo goes to the version the one shown was made from (`from`), so after Undo, a save, and
 * Undo again, the version first undone stays undone; Redo goes to the newest version made from the one shown. A
 * version with no `from` (the first, or one from an older file) steps by position. Review S2: Restore names its
 * version by id (`ref`), never by index.
 * @param {object} song
 * @param {'chart'|'notes'} field
 * @param {'undo'|'redo'|'restore'} op
 * @param {string} [ref] restore: the version's id
 * @returns {{value:*, pos:number, id:string}|undefined}
 */
export function historyTarget(song, field, op, ref) {
  const c = HISTORIES[field];
  const h = c && isObj(song) ? song[c.key] : null;
  if (!isObj(h) || !Array.isArray(h.list) || !h.list.length || !Number.isInteger(h.pos) || !h.list[h.pos]) {
    return undefined;
  }
  const cur = h.list[h.pos];
  let pos = -1;
  if (op === 'undo') {
    pos = cur.from !== undefined ? indexOfVersion(h, cur.from) : -1;
    if (pos < 0 || pos === h.pos) pos = h.pos - 1;
  } else if (op === 'redo') {
    for (let i = h.list.length - 1; i >= 0; i -= 1) {
      if (i !== h.pos && h.list[i].from === cur.id) {
        pos = i;
        break;
      }
    }
    if (pos < 0 && h.list[h.pos + 1] && h.list[h.pos + 1].from === undefined) pos = h.pos + 1;
  } else if (op === 'restore') {
    pos = indexOfVersion(h, ref);
    if (pos === h.pos) pos = -1;
  }
  if (!Number.isInteger(pos) || pos < 0 || pos >= h.list.length) return undefined;
  return { value: clone(h.list[pos][field]), pos, id: h.list[pos].id };
}

/** The JSON size of a history (cached: histories are frozen in the state, so an unchanged one is measured once). */
const historyChars = (() => {
  const cache = new WeakMap();
  return (h) => {
    if (!isObj(h)) return 0;
    let n = cache.get(h);
    if (n === undefined) {
      n = JSON.stringify(h).length;
      if (Object.isFrozen(h)) cache.set(h, n);
    }
    return n;
  };
})();
/** B1: every history's JSON together (+ its key), in a library's songs. */
export function historiesChars(songs) {
  let n = 0;
  for (const s of Object.values(songs || {})) {
    if (!isObj(s)) continue;
    for (const c of Object.values(HISTORIES)) if (isObj(s[c.key])) n += historyChars(s[c.key]) + c.key.length + 4;
  }
  return n;
}
/**
 * Re-review R2-S3: the version of a song's history that keeps Ryan's safety net: the newest one this Mac made (no
 * `dev`; the version from before the history counts, a 'found' one doesn't), while the song now shows something else
 * (a remote's chart). Its index, or -1 (none, or the song shows it anyway: then the history needn't keep a copy).
 */
function protectedOf(h, field, current) {
  for (let i = h.list.length - 1; i >= 0; i -= 1) {
    const e = h.list[i];
    if (e.dev || e.kind === 'found') continue;
    return sameVersion(field, e[field], current) ? -1 : i;
  }
  return -1;
}
/**
 * B1: which versions to drop to free `need` characters of a library's histories: first the oldest unpinned
 * versions across every song (by time; those from before the history first), then whole histories, the least
 * recently changed first. `keep` (a song's history and the version ids an op is about to use) is never touched.
 * Re-review R2-S3: with `protectMac` (a remote's write makes the room), a history whose song shows a remote's version
 * keeps its newest Mac version (protectedOf) instead of going whole; if that can't free `need`, `freed < need` and the
 * caller refuses the remote's write. Pure: returns the new histories, the caller writes them (or doesn't: R2-S2).
 * @param {object} songs
 * @param {number} need characters
 * @param {{id:string, key:string, ids:string[]}|null} [keep]
 * @param {{protectMac?:boolean}} [o]
 * @returns {{freed:number, writes:Array<{id:string, key:string, value:(object|undefined)}>}}
 */
export function planHistoryTrim(songs, need, keep = null, { protectMac = false } = {}) {
  const recs = [];
  const units = [];
  for (const [id, s] of Object.entries(songs || {})) {
    if (!isObj(s)) continue;
    for (const [field, c] of Object.entries(HISTORIES)) {
      const h = s[c.key];
      if (!isObj(h) || !Array.isArray(h.list) || !h.list.length) continue;
      const mine = !!keep && keep.id === id && keep.key === c.key;
      const kept = new Set(mine ? keep.ids || [] : []);
      const pin = pinnedOf(h);
      const guard = protectMac ? protectedOf(h, field, s[field]) : -1;
      const rec = { id, key: c.key, field, h, drop: new Set(), mine, guard,
        chars: historyChars(h) + c.key.length + 4 };
      recs.push(rec);
      h.list.forEach((e, i) => {
        if (!pin.has(i) && !kept.has(e.id) && i !== guard) {
          units.push({ rec, i, t: Number.isFinite(e.t) ? e.t : -Infinity, chars: JSON.stringify(e).length + 1 });
        }
      });
    }
  }
  units.sort((a, b) => a.t - b.t);
  let freed = 0;
  for (const u of units) {
    if (freed >= need) break;
    u.rec.drop.add(u.i);
    u.rec.chars -= u.chars;
    freed += u.chars;
  }
  if (freed < need) {
    const newest = (h) => h.list.reduce((a, e) => Math.max(a, Number.isFinite(e.t) ? e.t : -Infinity), -Infinity);
    for (const r of recs.filter((x) => !x.mine).sort((a, b) => newest(a.h) - newest(b.h))) {
      if (freed >= need) break;
      if (r.guard >= 0) { // R2-S3: down to Ryan's version (pos 0: an Undo records the song's chart first, S8)
        const one = { ...r.h, pos: 0, list: [r.h.list[r.guard]] };
        const left = historyChars(one) + r.key.length + 4;
        if (left >= r.chars) continue;
        r.only = one;
        freed += r.chars - left;
        r.chars = left;
      } else {
        r.whole = true;
        freed += r.chars;
      }
    }
  }
  const writes = [];
  for (const r of recs) {
    if (r.whole) writes.push({ id: r.id, key: r.key, value: undefined });
    else if (r.only) writes.push({ id: r.id, key: r.key, value: r.only });
    else if (r.drop.size) {
      const list = [];
      let pos = 0;
      r.h.list.forEach((e, i) => {
        if (r.drop.has(i)) return;
        if (i === r.h.pos) pos = list.length;
        list.push(e);
      });
      writes.push({ id: r.id, key: r.key, value: { ...r.h, pos, list } });
    }
  }
  return { freed, writes };
}
/** S7: a song without its histories (a song export, a copy, a merge import or a pack song starts its own). */
export function withoutHistory(song) {
  if (!isObj(song)) return song;
  const out = { ...song };
  for (const c of Object.values(HISTORIES)) delete out[c.key];
  return out;
}

/** v11-metronome: settings.midiClockOut (optional, absent = off) is a Web MIDI output name; ids change on re-plug. */
export const MIDI_CLOCK_NAME_MAX = 120;
/**
 * Lane S (DECISIONS D6): what a Program Change does when settings.programChange is on: 'cue' (the song waits for GO)
 * or 'switch' (the 1.x jump). settings.programChangeAction is optional. DECISIONS O-AW-3 (review S-cue-go S6): absent
 * with PC on (every 1.x library) = 'switch', so a program-button player keeps the behaviour they had; turning PC on
 * in 2.0 (store.set false → true while absent) writes PC_ACTION_DEFAULT ('cue') explicitly, so new users get cue.
 */
export const PC_ACTIONS = Object.freeze(['cue', 'switch']);
export const PC_ACTION_DEFAULT = 'cue';
/** O-AW-3: what an absent settings.programChangeAction means while PC is on (a 1.x library). */
export const PC_ACTION_LEGACY = 'switch';
/**
 * Lane S: settings.programChangeChannel (optional; absent = any channel) is the one MIDI channel, 0..15 (shown 1..16),
 * whose Program Change picks songs, so another keyboard's patch change can't (S1 audit risk 8).
 * @param {*} v @returns {number|undefined} the valid channel, undefined when `v` is not one
 */
export function validPcChannel(v) {
  return Number.isInteger(v) && v >= 0 && v <= 15 ? v : undefined;
}
/**
 * Lane S: the effective Program Change settings. An absent action reads 'switch' while PC is on (O-AW-3: a 1.x
 * library) and 'cue' while it is off (what turning it on will write, so Settings shows that).
 * @param {object} settings
 * @returns {{on:boolean, channel:number|null, action:'cue'|'switch'}}
 */
export function programChangeOf(settings) {
  const s = settings || {};
  const on = !!s.programChange;
  return {
    on,
    channel: validPcChannel(s.programChangeChannel) ?? null,
    action: PC_ACTIONS.includes(s.programChangeAction) ? s.programChangeAction
      : on ? PC_ACTION_LEGACY : PC_ACTION_DEFAULT,
  };
}
/**
 * TAPGO (Ryan 2026-12-03; DECISIONS D6 amendment): what tapping a song in a setlist or song list does.
 * settings.songTapAction is 'switch' (play it at once, as 1.x) or absent ('cue': D6 "Cue, then Go", the default).
 * A library setting, like programChangeAction (it travels with backups and the full remote reads it); separate from
 * it: Program Change keeps its own choice. 'cue' is never stored (absent means it), so migrate() stays idempotent.
 */
export const SONG_TAP_ACTIONS = Object.freeze(['cue', 'switch']);
export const SONG_TAP_DEFAULT = 'cue';
/**
 * TAPGO: the effective tap action ('cue' unless settings.songTapAction is 'switch').
 * @param {object} settings
 * @returns {'cue'|'switch'}
 */
export function songTapOf(settings) {
  return settings && settings.songTapAction === 'switch' ? 'switch' : SONG_TAP_DEFAULT;
}
/**
 * lowres2: settings.audioSleepSec (optional; absent = AUDIO_SLEEP_DEFAULT_SEC): suspend the audio after this many
 * seconds with nothing to play and no input; 0 = never. Whole seconds 0..AUDIO_SLEEP_MAX_SEC. lowres2-scope (Ryan
 * 2026-09-30): the low-resource idle window only (the controller never sleeps outside low-resource); no Settings UI.
 */
export const AUDIO_SLEEP_DEFAULT_SEC = 30;
export const AUDIO_SLEEP_MAX_SEC = 3600;
/** @param {*} v @returns {number|null} the valid audioSleepSec for `v`, null when it is not a number */
export function validAudioSleepSec(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return Math.min(AUDIO_SLEEP_MAX_SEC, Math.max(0, Math.round(v)));
}
/** @param {object} settings @returns {number} effective audioSleepSec (the default when absent/invalid) */
export function audioSleepSecOf(settings) {
  const v = validAudioSleepSec(settings && settings.audioSleepSec);
  return v === null ? AUDIO_SLEEP_DEFAULT_SEC : v;
}
/** Settings that only move around the library (not an edit of it; round2-shell #2). */
const NAV_SETTINGS = new Set(['currentSongId', 'setlistIndex', 'currentSetlistId', 'libraryKey']);
/** Settings that change how the app looks, not the library (themes-setup): they don't mark it edited. */
const LOOK_SETTINGS = new Set(['theme']);
/** Prefix of a trial song's id (U7a, D17 Try it): never library state (see the header). */
export const TRIAL_PREFIX = 'trial:';
/** @param {*} id @returns {boolean} the id of a trial song (Song bank Try it), never a library song */
export const isTrialId = (id) => typeof id === 'string' && id.startsWith(TRIAL_PREFIX);
/** @param {string} p changed path @returns {boolean} the path is inside a trial song ('songs.trial:1…') */
const isTrialPath = (p) => p.startsWith(`songs.${TRIAL_PREFIX}`);
/** Settings that say which song plays (a trial song's selection is not saved: persisted() puts the old one back). */
const TRIAL_NAV_KEYS = Object.freeze(['currentSongId', 'setlistIndex', 'setlistGap']);
const SELECT_SETTINGS = new Set(TRIAL_NAV_KEYS.map((k) => `settings.${k}`));
/** @param {string} p changed path @returns {boolean} the change edits library content (songs, setlists, settings) */
function isEditPath(p) {
  if (p.startsWith('meta.') || p === 'meta' || p === 'schema') return false;
  if (isTrialPath(p)) return false; // U7a: a trial song is not library content
  if (p.startsWith('settings.')) {
    const k = p.split('.')[1];
    return !NAV_SETTINGS.has(k) && !DEVICE_LOCAL_SETTINGS.includes(k) && !LOOK_SETTINGS.has(k);
  }
  return true;
}

export const DEFAULT_SETTINGS = Object.freeze({
  latency: 'lowest',
  outputDeviceId: 'default',
  monoOutput: false,
  midiInputId: 'first',
  /** Name of the explicitly chosen MIDI input (midi-default): a re-plugged device with a new id is matched by it. */
  midiInputName: null,
  programChange: false,
  pedalInvert: false,
  velocitySens: 'normal',
  midiLearn: Object.freeze({}),
  padFolder: null,
  currentSetlistId: null,
  currentSongId: null,
  setlistIndex: -1,
  /** true = the current entry was removed from the setlist: prev/next are setlistIndex−1 / setlistIndex. */
  setlistGap: false,
  view: 'perform',
  performLock: false,
  computerKeyboard: true,
  // menu-bar mode (docs/menubar-mode.md; C7 menubar-A)
  /** Setlist whose songs are the menu-bar modes (null = the first 3 songs of the current setlist). */
  menuBarSetlistId: null,
  /** Low-resource mode, on by choice (it also turns on by itself while hidden in menu-bar mode). */
  lowResource: false,
  /** Live in the menu bar (Electron: tray, hide-on-close, no Dock icon). */
  menuBarMode: false,
});

export class FutureSchemaError extends Error {
  constructor(schema) {
    super(`Library schema ${schema} is newer than this app (${SCHEMA})`);
    this.name = 'FutureSchemaError';
    this.schema = schema;
  }
}

// ---------------------------------------------------------------------------------------------
// small utils
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const INVALID = Symbol('invalid');
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
/** Keys that must never be used as object keys from user data (prototype pollution / shadowing). */
export const isReservedKey = (k) => typeof k !== 'string' || RESERVED_KEYS.has(k) || Object.prototype.hasOwnProperty.call(Object.prototype, k);
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
/** How many `rig.v1.backup-<ts>` keys are kept in localStorage. */
export const BACKUPS_KEEP = 3;
/**
 * security S2: the largest library (compact JSON characters) an import may leave behind. Chromium's localStorage holds
 * ~5.2 M characters per origin (measured), shared with the backup copies; a bigger library makes every later save
 * fail (QuotaExceededError) until the offending song is deleted. A real library is ~2 KB per song.
 */
export const LIBRARY_MAX_CHARS = 2000000;
/**
 * D9 (review E5 M3): a replace / restore import may bring a library up to 1.25× LIBRARY_MAX_CHARS. Saves are not
 * capped (a library grown past the cap by notes is warned about, not refused), so its own backup must still restore.
 */
export const LIBRARY_RESTORE_MAX_CHARS = Math.round(LIBRARY_MAX_CHARS * 1.25);
/** D9: a save past the cap warns once per store (session), then again at each further 10 % of growth. */
export const SIZE_WARN_STEP = 1.1;
/** D8: the key 1.1.1 keeps its separate 1.x library under while the main key holds a 2.0 library. */
export const SEPARATE_1X_SUFFIX = '.1x';
/** D8: kinds of kept copies (never rotated). */
export const KEPT_KINDS = Object.freeze(['migration', 'downgrade', 'restore']);
/** D8: 'schema 1 → "1.x"', 'schema 2 → "2.0"' (which app version wrote a library). */
export const versionOfSchema = (schema) => (schema === 1 ? '1.x' : schema === 2 ? '2.0' : `schema ${schema}`);
/** E5: top-level fields of an export file / disk backup that are not library state (importJSON drops them). */
export const IMPORT_ENVELOPE_KEYS = Object.freeze(['app', 'kind', 'exportedAt', 'origin']);
/** security S2: deepest nesting an import may have (real exports reach ~8: songs.<id>.patch.slots.<i>.eq.b3.hz). */
export const IMPORT_MAX_DEPTH = 64;
/**
 * D11: Worship Rig 1.1.1 writes this machine's device-local settings into its backups and exports as an optional
 * top-level block, `deviceSettings` = {v, install, settings}. importJSON never keeps it in the state: it hands it to
 * the caller (`result.deviceSettings`), and controller.applyDeviceSettings consumes it (CONTRACT_CHANGES "D11").
 */
export const DEVICE_SETTINGS_KEY = 'deviceSettings';
/**
 * D11: the 1.x device-local settings a block may bring: 1.1's DEVICE_LOCAL_SETTINGS. 2.0's own additions (voices,
 * buffer, voice limit, drone freeze, chart view) are about this machine's CPU and are never taken from a file.
 */
export const DEVICE_BLOCK_SETTINGS = Object.freeze([
  'outputDeviceId', 'padFolder', 'midiInputId', 'midiInputName', 'menuBarMode', 'lowResource', 'audioSleepSec',
  'hotkeys', 'updateCheck', 'click', 'midiClockOut', 'keyboards', 'dynamicRange',
]);
/** D11: the device selections of a block; they apply only when the device or folder is found here (controller). */
export const DEVICE_SELECTIONS = Object.freeze(['outputDeviceId', 'padFolder', 'midiInputId', 'midiInputName',
  'midiClockOut']);
/**
 * D11: the machine marker. 1.1.1 makes a random id once per origin under this key (outside the library). 2.0 Chrome
 * on the same origin reads the same key; native / Electron 2.0 also remember the markers of blocks they took on a
 * same-machine path (KNOWN_INSTALLS_KEY, newest first, at most KNOWN_INSTALLS_MAX).
 */
export const INSTALL_ID_KEY = 'rig.install';
export const KNOWN_INSTALLS_KEY = 'rig.install.known';
export const KNOWN_INSTALLS_MAX = 8;
const INSTALL_ID_RE = /^[0-9a-f]{32}$/;
/** @param {*} v @returns {boolean} `v` is a machine marker as 1.1.1 writes it */
export const validInstallId = (v) => typeof v === 'string' && INSTALL_ID_RE.test(v);

/**
 * D11: one device-local value from a block, checked with this store's own validators. Unknown keys, and values the
 * store would refuse or drop, give undefined. A value equal to the default (or absent) is valid: nothing to apply.
 * @param {string} k
 * @param {*} v
 * @returns {*} the value as the store keeps it, or undefined (invalid)
 */
export function validDeviceSetting(k, v) {
  if (!DEVICE_BLOCK_SETTINGS.includes(k) || v === undefined) return undefined;
  const fn = SETTINGS_VALIDATORS[k];
  if (fn) {
    const r = fn(v);
    if (r === INVALID) return undefined;
    // an Electron pad folder needs its path, an FSA one its name (nothing else can be checked or shown)
    if (k === 'padFolder' && r && r.kind === 'electron' && !(typeof r.path === 'string' && r.path)) return undefined;
    return r;
  }
  const out = normalizeSettings({ [k]: v }, {}, {});
  if (hasOwn(out, k)) return out[k];
  return k === 'dynamicRange' && v === 1 ? 1 : undefined; // 1 is stored as absent (the default)
}

/**
 * D11: read a `deviceSettings` block. Never throws.
 * @param {*} raw
 * @returns {{v:number, install:(string|null), settings:object, dropped:string[]}|null} null = no usable block
 *   (not an object, no settings map, or a version this build does not know). `dropped` = unknown / invalid keys.
 */
export function readDeviceSettings(raw) {
  if (!isObj(raw) || !Number.isInteger(raw.v) || raw.v < 1 || raw.v > 1 || !isObj(raw.settings)) return null;
  const settings = {};
  const dropped = [];
  for (const [k, v] of Object.entries(raw.settings)) {
    const ok = isReservedKey(k) ? undefined : validDeviceSetting(k, v);
    if (ok === undefined) dropped.push(String(k).slice(0, 40));
    else settings[k] = ok;
  }
  return { v: raw.v, install: validInstallId(raw.install) ? raw.install : null, settings, dropped };
}

/**
 * D11 skeptic (DS1): the device-local settings changed on this machine, kept outside the library (per origin, like
 * rig.install) as a JSON array: setting keys, and `keyboards:<name>` per keyboard entry. A value set back to its
 * default looks unset in the library, so this is what keeps a 1.1.1 block from overwriting it.
 */
export const DEVICE_TOUCHED_KEY = 'rig.device.touched';
/** @param {string} name a keyboard name @returns {string} its DEVICE_TOUCHED_KEY entry */
export const touchedKeyboard = (name) => `keyboards:${name}`;

/**
 * D11: is device-local setting `k` still unset in `settings` (absent, or its default) and never changed on this
 * machine? Only these are filled in from a block: a setting changed here is never overwritten, also when it was set
 * back to its default (DS1: `touched`, from store.deviceSettingsTouched()).
 * @param {object} settings
 * @param {string} k
 * @param {Iterable<string>} [touched] the device-local keys changed on this machine
 * @returns {boolean}
 */
export function deviceSettingUnset(settings, k, touched = null) {
  const s = settings || {};
  if (touched) {
    const t = touched instanceof Set ? touched : new Set(touched);
    if (t.has(k === 'midiInputName' ? 'midiInputId' : k)) return false;
  }
  if (k === 'midiInputId' || k === 'midiInputName') return (s.midiInputId ?? 'first') === 'first';
  if (hasOwn(DEFAULT_SETTINGS, k)) return deepEqual(s[k] ?? DEFAULT_SETTINGS[k], DEFAULT_SETTINGS[k]);
  if (k === 'dynamicRange') return s.dynamicRange === undefined || s.dynamicRange === 1;
  return s[k] === undefined;
}

/** Iterative (no recursion, so a hostile file can't blow the stack): does `v` nest deeper than `max`? */
export function nestsDeeperThan(v, max) {
  const stack = [[v, 0]];
  while (stack.length) {
    const [o, d] = stack.pop();
    if (o === null || typeof o !== 'object') continue;
    if (d >= max) return true;
    for (const k of Object.keys(o)) stack.push([o[k], d + 1]);
  }
  return false;
}
/** Retry delays after a failed save (the last one repeats). */
export const PERSIST_RETRY_MS = Object.freeze([1000, 5000, 30000]);

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return Number.isNaN(a) && Number.isNaN(b);
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!Object.prototype.hasOwnProperty.call(b, k) || !deepEqual(a[k], b[k])) return false;
  return true;
}

function getIn(obj, segs) {
  let o = obj;
  for (const s of segs) {
    if (o === null || typeof o !== 'object') return undefined;
    o = o[s];
  }
  return o;
}

/** Immutable set; new containers are frozen. value === undefined deletes the key. */
function setIn(obj, segs, value) {
  if (segs.length === 0) return value;
  const [head, ...rest] = segs;
  const isArr = Array.isArray(obj);
  const base = obj && typeof obj === 'object' ? obj : {};
  const copy = isArr ? base.slice() : { ...base };
  const key = isArr ? Number(head) : head;
  const next = setIn(base[key], rest, value);
  if (next === undefined && !isArr) delete copy[key];
  else copy[key] = next;
  return Object.freeze(copy);
}

/** Leaf-ish changed paths between two states (arrays of primitives, or of different lengths, are reported whole). */
export function diffPaths(a, b, prefix = '', out = [], depth = 0) {
  if (deepEqual(a, b)) return out;
  const objArrays = Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.some((x) => x && typeof x === 'object');
  if ((!isObj(a) || !isObj(b)) && !objArrays) {
    out.push(prefix);
    return out;
  }
  if (depth > 8) {
    out.push(prefix);
    return out;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) diffPaths(a[k], b[k], prefix ? `${prefix}.${k}` : k, out, depth + 1);
  return out;
}

const int = (v, lo, hi, def) => {
  const n = Number(v);
  if (!Number.isFinite(n) || typeof v === 'boolean' || v === null || v === '') return def;
  return Math.min(hi, Math.max(lo, Math.round(n)));
};
const num = (v, lo, hi, def) => {
  const n = Number(v);
  if (!Number.isFinite(n) || typeof v === 'boolean' || v === null || v === '') return def;
  return Math.min(hi, Math.max(lo, n));
};
const pc = (v, def) => (Number.isFinite(Number(v)) && v !== null && v !== '' && typeof v !== 'boolean' ? mod12(Number(v)) : def);
const oneOf = (v, list, def) => (list.includes(v) ? v : def);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
/**
 * Strict write value for a §4 path (L1): numeric entries accept only finite numbers (then clamp); booleans and
 * enums keep params.clamp's coercion; dynamic instrument params also accept booleans/strings. sustain: a row's
 * `words` ('natural') pass as-is, and null / undefined on an `optional` row resolve to undefined (the field is removed).
 * @returns {*|typeof INVALID}
 */
function strictParam(p, value) {
  const e = describe(p);
  if (!e) return INVALID;
  if (e.unit === 'bool' || e.unit === 'enum') {
    const v = clamp(p, value);
    return isOffValue(p, v) ? undefined : v; // ARP (D76): off = the field is absent
  }
  if (e.unit === 'text') { // SEQ (D106)
    if (value === null || value === undefined) return undefined;
    return !e.valid(value) ? INVALID : isOffValue(p, value) ? undefined : value;
  }
  if (e.dynamic && (typeof value === 'boolean' || typeof value === 'string')) return value;
  if (e.words && e.words.includes(value)) return value;
  if ((e.optional || e.offAbsent) && (value === null || value === undefined)) return undefined;
  if (!finite(value)) return INVALID;
  const v = clamp(p, value);
  if (isOffValue(p, v)) return undefined; // ATTACK (D72): off = the field is absent
  return v === null || v === undefined ? INVALID : v;
}
const bool = (v, def) => (typeof v === 'boolean' ? v : def);
const str = (v, def, max = 200) => (typeof v === 'string' ? v.slice(0, max) : def);

// ---------------------------------------------------------------------------------------------
// normalisers (idempotent; unknown fields preserved)
const SLOT_LEAVES = ['gain', 'pan', 'octave', 'transpose', 'lowNote', 'highNote', 'sustain', 'mono', 'velocityCurve', 'bendEnabled'];
const SEND_KEYS = ['reverb', 'delay', 'chorus'];
/**
 * Slot params from the PARAMS table beyond the leaves and sends (e.g. 'width', 'eq.low', 'eq.high'): optional in a
 * Slot (absent = the engine default), clamped when present. Derived from the table so new strip params need no
 * store change.
 */
const SLOT_EXTRA = PARAMS.filter((e) => e.path.startsWith('slots.<i>.') && !e.dynamic)
  .map((e) => e.path.slice('slots.<i>.'.length))
  .filter((rel) => !SLOT_LEAVES.includes(rel) && !rel.startsWith('sends.'))
  .map((rel) => rel.split('.'));
/** fx.<unit>.<key> / master.<key> entries of the table as [unit, key] (units beyond defaultFx(), e.g. eq/comp, too). */
const FX_ENTRIES = PARAMS.filter((e) => e.path.startsWith('fx.') || e.path.startsWith('master.')).map((e) => {
  const segs = e.path.split('.');
  return segs[0] === 'master' ? ['master', segs[1], e.path] : [segs[1], segs[2], e.path];
});
export function isInstrumentRef(ref) {
  if (isAu(ref)) return auRef(ref) !== null; // AUHOST (D90)
  return isObj(ref) && INSTRUMENT_TYPES.includes(ref.type) && typeof ref.id === 'string' && ref.id.length > 0;
}

function cleanInstrumentParams(p) {
  const out = {};
  if (!isObj(p)) return out;
  for (const [k, v] of Object.entries(p)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || isReservedKey(k)) continue;
    if (typeof v === 'number' ? Number.isFinite(v) : typeof v === 'boolean' || typeof v === 'string') out[k] = v;
  }
  return out;
}

/**
 * KBD (D42): a layer's Keyboard (`slots.<i>.keyboard`, the MIDI device name; absent = Any). Names are kept as the
 * device reports them (the `midiInputId` rebind and settings.keyboards match by name too), up to KEYBOARD_NAME_MAX.
 * @param {*} v
 * @returns {string|null|undefined} the name, null = Any (absent), undefined = refused
 */
export function validLayerKeyboard(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'string' || v.length > KEYBOARD_NAME_MAX || !v.trim()) return undefined;
  return v;
}
/**
 * KBD (D42): a layer's MIDI Channel (`slots.<i>.channel`, 1–16; absent = Any).
 * @param {*} v
 * @returns {number|null|undefined} the channel, null = Any (absent), undefined = refused
 */
export function validLayerChannel(v) {
  if (v === null || v === undefined || v === 0) return null;
  return Number.isInteger(v) && v >= 1 && v <= 16 ? v : undefined;
}

/**
 * TOUCH2 (D48): a layer's Fixed value (`slots.<i>.fixedVelocity`, 1..127, read while velocityCurve is 'fixed';
 * absent = FIXED_DEFAULT 100, the fixed curve of SPEC §2, so a song saved before plays as it did).
 * @param {*} v
 * @returns {number|null|undefined} the value, null = the default (absent), undefined = refused
 */
export function validLayerFixed(v) {
  if (v === null || v === undefined || v === FIXED_DEFAULT) return null;
  return validFixed(v) ?? undefined;
}

/** LEAN (D94): [low, high] as whole keys 0..127, low first; null when it is anything else. */
export function validReach(v) {
  if (!Array.isArray(v) || v.length !== 2 || !v.every((k) => Number.isInteger(k) && k >= 0 && k <= 127)) return null;
  return v[0] <= v[1] ? [v[0], v[1]] : [v[1], v[0]];
}

/**
 * MIDIOUT (D103): the external synth a place plays (`slots.<i>.midiOut`): {port: the output's name, channel 1..16,
 * program? 1..128, bank? 0..16383 (MSB × 128 + LSB; only with a program), only?: true (Rig's own sound is silent)}.
 * @param {*} v
 * @returns {object|null|undefined} null = none (absent), undefined = refused
 */
export function validMidiOut(v) {
  if (v === null || v === undefined) return null;
  if (!isObj(v) || typeof v.port !== 'string' || !v.port.trim() || v.port.length > KEYBOARD_NAME_MAX) return undefined;
  const whole = (x, lo, hi) => (Number.isInteger(x) && x >= lo && x <= hi ? x : null);
  const out = { port: v.port, channel: whole(v.channel, 1, 16) ?? 1 };
  const program = whole(v.program, 1, 128);
  if (program !== null) out.program = program;
  const bank = whole(v.bank, 0, 16383);
  if (program !== null && bank !== null) out.bank = bank;
  if (v.only === true) out.only = true;
  return out;
}

export function normalizeSlot(raw, i) {
  if (!isObj(raw) || !isInstrumentRef(raw.instrument)) return null;
  const inst = auRef(raw.instrument) || { ...raw.instrument, type: raw.instrument.type, id: raw.instrument.id };
  const d = defaultSlot(i, inst);
  const out = { ...d, ...raw, instrument: inst };
  for (const k of SLOT_LEAVES) out[k] = clamp(`slots.${i}.${k}`, raw[k] === undefined ? d[k] : raw[k]);
  if (out.lowNote > out.highNote) [out.lowNote, out.highNote] = [out.highNote, out.lowNote];
  const sends = { ...d.sends, ...(isObj(raw.sends) ? raw.sends : {}) };
  for (const k of SEND_KEYS) sends[k] = clamp(`slots.${i}.sends.${k}`, sends[k]);
  out.sends = sends;
  // OUT (D42): the layer's output pair is optional; Main (1, null) or a bad value is stored as absent
  if (hasOwn(out, 'output')) {
    const o = validOutputPair(out.output);
    if (o === null || o === undefined) delete out.output;
    else out.output = o;
  }
  if (hasOwn(out, 'midiOut')) { // MIDIOUT (D103)
    const m = validMidiOut(raw.midiOut);
    if (m) out.midiOut = m;
    else delete out.midiOut;
  }
  for (const segs of SLOT_EXTRA) {
    const v = getIn(raw, segs);
    if (v === undefined) continue;
    const c = clamp(`slots.${i}.${segs.join('.')}`, v);
    // ATTACK (D72): an offAbsent row at its default (off) stays absent, as an optional row at its null default does
    if (c === null || c === undefined || isOffValue(`slots.${i}.${segs.join('.')}`, c)) {
      if (segs.length === 1) delete out[segs[0]]; // sustain: an optional row at its null default stays absent
      continue;
    }
    // any depth (eq.b3.hz, design/eq/AMENDMENT.md §4): copy each container on the way down, never mutate `raw`
    let o = out;
    for (const s of segs.slice(0, -1)) o = o[s] = { ...(isObj(o[s]) ? o[s] : {}) };
    o[segs[segs.length - 1]] = c;
  }
  // LEAN (D94): the keys whose samples are loaded ahead (slots.<i>.reach); absent = the whole instrument
  if (hasOwn(out, 'reach')) {
    const r = validReach(raw.reach);
    if (r) out.reach = r;
    else delete out.reach;
  }
  out.params = cleanInstrumentParams(raw.params);
  // KBD (D42): Keyboard / Channel are optional; Any (or a bad value from a hand-edited file) is stored as absent.
  // TOUCH2 (D48): so is the Fixed value (absent = 100, today's fixed curve)
  for (const [k, fn] of [['keyboard', validLayerKeyboard], ['channel', validLayerChannel],
    ['fixedVelocity', validLayerFixed]]) {
    if (!hasOwn(out, k)) continue;
    const v = fn(out[k]);
    if (v === null || v === undefined) delete out[k];
    else out[k] = v;
  }
  return normalizeMute(out, raw);
}

/** Canonical mute fields (see header). */
function normalizeMute(out, raw) {
  const fin = (v) => typeof v === 'number' && Number.isFinite(v);
  let before = fin(raw.gainBeforeMute) ? raw.gainBeforeMute : fin(raw.mutedGain) ? raw.mutedGain : null;
  let muted = raw.muted === true || (raw.muted === undefined && out.gain === 0 && before !== null);
  delete out.muted;
  delete out.gainBeforeMute;
  delete out.mutedGain;
  if (muted) {
    if (before === null || before <= 0) before = out.gain > 0 ? out.gain : 0.8;
    before = Math.min(2, Math.max(0, before));
    out.gain = 0;
    out.muted = true;
    out.gainBeforeMute = before;
    out.mutedGain = before;
  }
  return out; // unmuted slots carry no mute fields (muted is absent = false)
}

export function normalizeFx(raw) {
  const def = defaultFx();
  const src = isObj(raw) ? raw : {};
  const out = { ...src };
  for (const unit of Object.keys(def)) out[unit] = { ...def[unit], ...(isObj(src[unit]) ? src[unit] : {}) };
  // clamp every table param that is present (units outside defaultFx(), e.g. eq/comp, stay optional)
  for (const [unit, k, p] of FX_ENTRIES) {
    if (!isObj(out[unit]) || out[unit][k] === undefined) continue;
    if (out[unit] === src[unit]) out[unit] = { ...out[unit] };
    out[unit][k] = clamp(p, out[unit][k]);
    if (isOffValue(p, out[unit][k])) delete out[unit][k]; // ATTACK (D72): off = absent
  }
  return out;
}

/**
 * UIA: a wheel / pedal / volume-knob target for a song with `n` slots: presets.WHEEL_TARGETS without its four slot
 * levels, plus 'slots.<i>.gain' for every i < n. With 4 slots that is exactly WHEEL_TARGETS (1.x).
 * @param {*} t
 * @param {number} [n=SLOT_COUNT]
 * @returns {boolean}
 */
export function isWheelTarget(t, n = SLOT_COUNT) {
  if (typeof t !== 'string') return false;
  if (t.startsWith('slots.')) return slotGainIndex(t, n) !== null;
  return WHEEL_TARGETS.includes(t);
}
/** A valid target for n slots: `t`, else `def`, else 'none' (a 1-slot song has no 'slots.1.gain'). */
const wheelTarget = (t, def, n) => (isWheelTarget(t, n) ? t : isWheelTarget(def, n) ? def : 'none');

function normalizeWheel(raw, defTarget, n = SLOT_COUNT) {
  const w = isObj(raw) ? raw : {};
  const out = {
    ...w, target: wheelTarget(w.target, defTarget, n), min: num(w.min, 0, 1, 0), max: num(w.max, 0, 1, 1),
  };
  // v11-touch: expression.curve is optional ('linear' | 'log'; absent = linear); an unknown value is dropped
  if (out.curve !== undefined && !PEDAL_CURVES.includes(out.curve)) delete out.curve;
  return out;
}

/**
 * UIA: how many slots a stored `slots` value gives a song. Schema 2: its length, 1..MAX_SLOTS (more are cut; none or an
 * empty array = a new song's SLOT_COUNT). Schema 1 (`legacy`): always SLOT_COUNT, padded or cut as 1.x did.
 * @param {*} slots
 * @param {boolean} [legacy]
 * @returns {number}
 */
export function slotCountOf(slots, legacy = false) {
  if (legacy || !Array.isArray(slots) || slots.length === 0) return SLOT_COUNT;
  return Math.min(MAX_SLOTS, slots.length);
}

/**
 * @param {*} raw
 * @param {{legacy?:boolean}} [o] legacy: the patch comes from a schema-1 library (exactly 4 slots)
 * @returns {object}
 */
export function normalizePatch(raw, { legacy = false } = {}) {
  const p = isObj(raw) ? raw : {};
  const r = defaultRouting();
  const slots = Array.isArray(p.slots) ? p.slots : [];
  const bend = isObj(p.bend) ? p.bend : {};
  const swell = isObj(p.swell) ? p.swell : {};
  const vol = isObj(p.volume) ? p.volume : {};
  const n = slotCountOf(p.slots, legacy);
  const { halfMemory, ...rest } = p;
  return {
    ...rest,
    ...(halfMemory === true ? { halfMemory } : {}), // LEAN (D94): its samples at 16 bits; absent = as the app keeps them
    slots: Array.from({ length: n }, (_, i) => normalizeSlot(slots[i], i)),
    fx: normalizeFx(p.fx),
    modWheel: normalizeWheel(p.modWheel, r.modWheel.target, n),
    expression: normalizeWheel(p.expression, r.expression.target, n),
    volume: { ...vol, target: wheelTarget(vol.target, r.volume.target, n) },
    bend: { ...bend, mode: oneOf(bend.mode, BEND_MODES, r.bend.mode), range: int(bend.range, 0, 24, r.bend.range) },
    swell: normalizeSwell(swell, r.swell.seconds),
  };
}

/** v11-touch: swell.pedal is optional (true = the sustain pedal also swells the drone; anything else = absent). */
function normalizeSwell(swell, defSeconds) {
  const out = { ...swell, seconds: num(swell.seconds, 1, 60, defSeconds) };
  if (out.pedal !== true) delete out.pedal;
  return out;
}

/** SURROUND (D75): how a plugin's music comes out: as the song is mixed, or around the listener. */
export const SURROUND_MODES = Object.freeze(['off', 'headphones', 'speakers']);
/** Outputs remembered; the oldest choice goes first. */
export const SURROUND_DEVICES_MAX = 32;
/**
 * SURROUND (D75): settings.surround = {[output device id]: 'headphones' | 'speakers'}; an output that isn't in it is Off.
 * @param {*} raw
 * @returns {object|null} null when raw is not an object
 */
export function normalizeSurround(raw) {
  if (!isObj(raw)) return null;
  const list = Object.entries(raw).filter(([dev, mode]) => dev && dev.length <= 256 && !isReservedKey(dev)
    && (mode === 'headphones' || mode === 'speakers'));
  return Object.fromEntries(list.slice(-SURROUND_DEVICES_MAX));
}

/** OUT (D42): output pairs a song can name: 1 = Main (stored as absent), 2 = Out 3–4, … 8 = Out 15–16. */
export const OUTPUT_PAIRS_MAX = 8;
/** OUT (D42): settings.outputNames limits: interfaces remembered, characters per name. */
export const OUTPUT_NAME_DEVICES_MAX = 16;
export const OUTPUT_NAME_MAX = 40;
/**
 * OUT (D42): settings.outputNames = {[output device id]: {[pair 2..8]: name}} ("Out 3–4: Pads to FOH" shows
 * {'2': 'Pads to FOH'}). Names are trimmed; empty names, bad pairs and bad ids are dropped.
 * @param {*} raw
 * @returns {object|null} null when raw is not an object
 */
export function normalizeOutputNames(raw) {
  if (!isObj(raw)) return null;
  const out = {};
  for (const [dev, names] of Object.entries(raw)) {
    if (Object.keys(out).length >= OUTPUT_NAME_DEVICES_MAX) break;
    if (!dev || dev.length > 256 || isReservedKey(dev) || !isObj(names)) continue;
    const m = {};
    for (const [p, name] of Object.entries(names)) {
      const n = Number(p);
      if (String(n) !== p || validOutputPair(n) == null || typeof name !== 'string') continue;
      const t = name.trim().slice(0, OUTPUT_NAME_MAX);
      if (t) m[p] = t;
    }
    if (Object.keys(m).length) out[dev] = m;
  }
  return out;
}
/**
 * OUTCOMP (D101): settings.outputComp = {[output device id]: [pairs 2..8 without the songs' Glue]}; a pair that isn't
 * in it has it, as before 2.10.
 * @param {*} raw
 * @returns {object|null} null when raw is not an object
 */
export function normalizeOutputComp(raw) {
  if (!isObj(raw)) return null;
  const out = {};
  for (const [dev, pairs] of Object.entries(raw)) {
    if (Object.keys(out).length >= OUTPUT_NAME_DEVICES_MAX) break;
    if (!dev || dev.length > 256 || isReservedKey(dev) || !Array.isArray(pairs)) continue;
    const list = [...new Set(pairs)].filter((p) => validOutputPair(p) > 1).sort((x, y) => x - y);
    if (list.length) out[dev] = list;
  }
  return out;
}
/**
 * OUT (D42): a layer's / the drone's output pair (`slots.<i>.output`, `drone.output`).
 * @param {*} v
 * @returns {number|null|undefined} 2..8, null = Main (absent), undefined = refused
 */
export function validOutputPair(v) {
  if (v === null || v === undefined || v === 1) return null;
  return Number.isInteger(v) && v >= 2 && v <= OUTPUT_PAIRS_MAX ? v : undefined;
}

export function normalizeDrone(raw) {
  const d = defaultDrone('off');
  const src = isObj(raw) ? raw : {};
  const out = { ...d, ...src };
  out.mode = oneOf(out.mode, DRONE_MODES, 'off');
  for (const k of ['gain', 'brightness', 'movement', 'width', 'fade']) out[k] = clamp(`drone.${k}`, out[k]);
  for (const k of ['chordFollow', 'continueAcrossSongs', 'minorUsesRelativeMajorFile']) out[k] = bool(out[k], d[k]);
  if (hasOwn(out, 'output')) { // OUT (D42): optional, Main = absent
    const o = validOutputPair(out.output);
    if (o === null || o === undefined) delete out.output;
    else out.output = o;
  }
  if (hasOwn(out, 'instrument')) { // DRONEPAD (D62): optional, the synth drone = absent
    const r = droneInstrument(out.instrument);
    if (r) out.instrument = r;
    else delete out.instrument;
  }
  if (hasOwn(out, 'padSpeed')) { // DRONESPEED (D63): optional, 1x = absent; clamped; not a number = absent
    const v = dronePadSpeed(out.padSpeed);
    if (v === undefined || v === null) delete out.padSpeed;
    else out.padSpeed = v;
  }
  return out;
}

/** DRONESPEED (D63): song.drone.padSpeed's range (the native core's kPadSpeedMin / kPadSpeedMax). */
export const DRONE_PAD_SPEED_MIN = 0.5;
export const DRONE_PAD_SPEED_MAX = 2;
/**
 * DRONESPEED (D63): the pad drone's Speed as stored (`drone.padSpeed`, used while the drone plays a pad instrument):
 * a number clamped to 0.5..2 and rounded to 1/1000 (the native core's resolution, drone_stretch.cpp padSpeedOf).
 * @param {*} v
 * @returns {number|null|undefined} the speed; null = 1x (absent: null, undefined, or 1 after rounding); undefined =
 *   not a number (refused as a write, dropped by normalizeDrone)
 */
export function dronePadSpeed(v) {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  const r = Math.round(Math.min(DRONE_PAD_SPEED_MAX, Math.max(DRONE_PAD_SPEED_MIN, v)) * 1000) / 1000;
  return r === 1 ? null : r;
}

/**
 * DRONEPAD (D62): the pad instrument the drone plays (`drone.instrument`, used while drone.mode is 'synth'): a
 * sampler or synth {type, id} (only those two fields kept), else null (= the synth drone; stored as absent).
 * @param {*} v
 * @returns {{type:string, id:string}|null}
 */
export function droneInstrument(v) {
  if (!isInstrumentRef(v) || (v.type !== 'sampler' && v.type !== 'synth')) return null;
  // review M6: an id past DRONE_INSTRUMENT_MAX UTF-8 bytes is refused (the native core's kPadRefMaxLen clears it)
  if (utf8Len(v.id) > DRONE_INSTRUMENT_MAX) return null;
  return { type: v.type, id: v.id };
}
/** DRONEPAD (review M6): the longest drone instrument id, in UTF-8 bytes (native drone_core.h kPadRefMaxLen). */
export const DRONE_INSTRUMENT_MAX = 256;
const utf8Len = (s) => new TextEncoder().encode(String(s)).length;

/** SONGMAKE (2.5): a plugin id, as RigPluginManifest.idPattern takes it (3 to 64 characters). */
const PLUGIN_ID_RE = /^(?=.{3,64}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
/**
 * SONGMAKE (2.5, plugin API 1.4): the mark on a song a plugin made (plugin-songs.js writes both): `plugin` = its id,
 * `pluginMade` = {name, sig, was}: the plugin's name, the hash of what was written (songSig) and the key, tempo and
 * volume as written. Both optional; a bad id drops both, a bad pluginMade only itself (the song then counts as edited,
 * so the plugin can't write over it unasked). Changes `out`.
 */
function normalizePluginMark(out) {
  if (!hasOwn(out, 'plugin') && !hasOwn(out, 'pluginMade')) return;
  const m = out.pluginMade;
  delete out.pluginMade;
  if (typeof out.plugin !== 'string' || !PLUGIN_ID_RE.test(out.plugin)) {
    delete out.plugin;
    return;
  }
  if (!isObj(m) || typeof m.sig !== 'string' || !/^[0-9a-f]{14}$/.test(m.sig) || !isObj(m.was)) return;
  const w = m.was;
  out.pluginMade = {
    // shown in the song's menu: no control, bidi or invisible characters (no plugin code here: a library is read on
    // hosts without plugins too)
    name: str(m.name, '', 64).replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\u2028\u2029]+/gu, ' ').trim(), sig: m.sig,
    was: {
      hearIn: pc(w.hearIn, 0), playIn: pc(w.playIn, 0), transposeOctave: int(w.transposeOctave, -1, 1, 0),
      minor: bool(w.minor, false), tempo: w.tempo === null || w.tempo === undefined ? null : num(w.tempo, 30, 300, null),
      volume: clamp('master.volume', w.volume),
    },
  };
}
/** SONGMAKE: a copy of a plugin's song is the user's own: no mark. @param {object} song @returns {object} */
export function withoutPluginMark(song) {
  if (!isObj(song)) return song;
  const { plugin, pluginMade, ...rest } = song;
  return rest;
}

/**
 * @param {*} raw
 * @param {string} [id]
 * @param {{legacy?:boolean}} [o] legacy: from a schema-1 library (UIA: exactly 4 slots, as 1.x stored them)
 * @returns {object|null}
 */
export function normalizeSong(raw, id, { legacy = false } = {}) {
  if (!isObj(raw)) return null;
  const out = { ...raw };
  out.id = typeof id === 'string' && id ? id : typeof raw.id === 'string' && raw.id ? raw.id : null;
  out.name = str(raw.name, 'Untitled', 120);
  out.notes = str(raw.notes, '', 10000);
  out.playIn = pc(raw.playIn, 0);
  out.hearIn = pc(raw.hearIn, out.playIn);
  out.transposeOctave = int(raw.transposeOctave, -1, 1, 0);
  out.minor = bool(raw.minor, false);
  out.tempo = raw.tempo === null || raw.tempo === undefined ? null : num(raw.tempo, 30, 300, null);
  // v11-metronome: song.timeSig is optional (absent = 4/4); an unknown signature is dropped
  if (hasOwn(out, 'timeSig') && validTimeSig(out.timeSig) === undefined) delete out.timeSig;
  out.patch = normalizePatch(raw.patch, { legacy });
  out.drone = normalizeDrone(raw.drone);
  // v11-scenes: optional (absent until a scene is saved); an empty or unusable list is dropped, so migrate stays
  // idempotent
  const scenes = normalizeScenes(raw.scenes, out.patch.slots.length); // UIA: one entry per slot (at least 4)
  if (scenes) out.scenes = scenes;
  else delete out.scenes;
  // SNAPTIME (D98): optional, how each snapshot comes in (shared/come-in.js); absent = at once
  if (hasOwn(out, 'snapIn')) {
    const snapIn = comeInsFrom(out.snapIn, scenes ? scenes.length : 0);
    if (snapIn) out.snapIn = snapIn;
    else delete out.snapIn;
  }
  // Chart view (D7): optional, absent until a chart is added; an unusable or oversized one is dropped (idempotent)
  if (hasOwn(out, 'chart')) {
    const chart = normalizeChart(out.chart);
    if (chart) out.chart = chart;
    else delete out.chart;
  }
  normalizePluginMark(out);
  // D55: optional, absent until the first chart / notes edit; an unusable one is dropped (idempotent)
  for (const [field, c] of Object.entries(HISTORIES)) {
    if (!hasOwn(out, c.key)) continue;
    const hist = normalizeHistory(out[c.key], field);
    if (hist) out[c.key] = hist;
    else delete out[c.key];
  }
  return out;
}

/** NEXTSONG (D91): the longest "Fade the pads across" of a set, seconds. */
export const PAD_FADE_MAX = 30;
/**
 * NEXTSONG: the places of a setlist Next and Prev pass over (setlists.<id>.skip; absent = none).
 * @param {object|null} sl
 * @returns {number[]}
 */
export function skipOf(sl) {
  return sl && Array.isArray(sl.skip) ? sl.skip.filter((i) => Number.isInteger(i) && i >= 0 && i < sl.songIds.length) : [];
}
/** SETS (D102): where Next goes on after the playing entry was taken out of its set (null: it is there). */
export function currentGapOf(state) {
  const { setlistGap, setlistIndex: i } = state.settings;
  return setlistGap && Number.isInteger(i) && i >= 0 ? i : null;
}
/** NEXTSONG: a set's "Fade the pads across" in seconds; 0 = off (setlists.<id>.padFade absent). */
export function padFadeOf(sl) {
  const v = sl ? Number(sl.padFade) : 0;
  return v > 0 ? Math.min(PAD_FADE_MAX, v) : 0;
}

function normalizeSetlist(raw, id, songs) {
  if (!isObj(raw)) return null;
  // U7a: never a trial song (Song bank Try it) in a setlist
  const keep = (s) => typeof s === 'string' && songs[s] && !isTrialId(s);
  const all = Array.isArray(raw.songIds) ? raw.songIds : [];
  const out = { ...raw, id, name: str(raw.name, 'Setlist', 120), songIds: all.filter(keep) };
  if ('skip' in out) { // NEXTSONG: the places move up where a song before them is gone
    const at = [];
    let j = 0;
    all.forEach((s, i) => {
      if (!keep(s)) return;
      if (Array.isArray(raw.skip) && raw.skip.includes(i)) at.push(j);
      j++;
    });
    if (at.length) out.skip = at;
    else delete out.skip;
  }
  if ('keys' in out) { // SETS (D102): so do the places' keys
    const at = [];
    let j = 0;
    all.forEach((s, i) => {
      if (!keep(s)) return;
      const k = Array.isArray(raw.keys) && raw.keys.find((x) => isObj(x) && x.at === i);
      if (k) at.push({ ...k, at: j });
      j++;
    });
    const clean = placeKeysOf({ songIds: out.songIds, keys: at });
    if (clean.length) out.keys = clean;
    else delete out.keys;
  }
  if ('padFade' in out) {
    if (typeof raw.padFade === 'number' && padFadeOf(raw)) out.padFade = padFadeOf(raw);
    else delete out.padFade;
  }
  return out;
}

function normalizeMidiLearn(raw) {
  const out = {};
  if (!isObj(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (!isObj(v) || isReservedKey(k)) continue;
    const ch = v.channel === null || v.channel === undefined ? null : int(v.channel, 0, 15, null);
    // 2.x step 5 (O-AW-ML): a learnable path's optional min / max / invert are validated (learnFields); other keys,
    // including unknown ids from a newer version, keep every field as before
    if (Number.isInteger(v.cc) && v.cc >= 0 && v.cc <= 127) out[k] = learnFields(k, { ...v, channel: ch });
    else if (Number.isInteger(v.note) && v.note >= 0 && v.note <= 127) out[k] = learnFields(k, { ...v, channel: ch });
  }
  return out;
}

/**
 * v11-touch: settings.keyboards (see COMPUTER_KEYBOARD). Unknown entry fields are kept; empty entries dropped.
 * TOUCH (D43): an entry's optional `velocity` {in, out} is a calibration curve (shared/velocity-cal.js); one that
 * fails validCurve is dropped (a hand-edited file), never repaired. Idempotent (validCurve of a valid curve is itself).
 * TOUCH2 (D48): optional `adjust` (shape sliders), `balance` (key balance) and `fixed` (1..127), see velocity-cal.js.
 * TOUCH3 (D51): optional `modelOffered` (true, else dropped): the starter-curve offer was shown (keyboard-models.js).
 */
export function normalizeKeyboards(raw) {
  const out = {};
  if (!isObj(raw)) return out;
  for (const [name, v] of Object.entries(raw)) {
    if (Object.keys(out).length >= KEYBOARDS_MAX) break;
    if (!name || name.length > KEYBOARD_NAME_MAX || isReservedKey(name) || !isObj(v)) continue;
    const e = {};
    for (const [k, x] of Object.entries(v)) if (!isReservedKey(k)) e[k] = clone(x);
    if (e.touch !== undefined) {
      if (isObj(e.touch)) e.touch = normalizeTouch(e.touch);
      else delete e.touch;
    }
    if (e.velocity !== undefined) {
      const c = validCurve(e.velocity);
      if (c) e.velocity = c;
      else delete e.velocity;
    }
    // TOUCH2 (D48): the shape sliders, the key balance (clamped, defaults absent) and a Fixed value (1..127, else
    // dropped); idempotent like the rest
    for (const [k, fn] of [['adjust', normalizeAdjust], ['balance', normalizeBalance], ['fixed', validFixed]]) {
      if (e[k] === undefined) continue;
      const v = fn(e[k]);
      if (v === null) delete e[k];
      else e[k] = v;
    }
    if (e.remember !== true) delete e.remember;
    // TOUCH3 (D51): the starter-curve offer was shown for this device (keyboard-models.js starterOffer); only true
    if (e.modelOffered !== true) delete e.modelOffered;
    if (Object.keys(e).length) out[name] = e;
  }
  return out;
}

const SETTINGS_VALIDATORS = {
  latency: (v) => oneOf(v, LATENCIES, INVALID),
  outputDeviceId: (v) => (typeof v === 'string' && v ? v : INVALID),
  monoOutput: (v) => bool(v, INVALID),
  midiInputId: (v) => (typeof v === 'string' && v ? v : INVALID),
  midiInputName: (v) => (v === null ? null : typeof v === 'string' && v ? v : INVALID),
  programChange: (v) => bool(v, INVALID),
  pedalInvert: (v) => bool(v, INVALID),
  velocitySens: (v) => oneOf(v, VELOCITY_SENS, INVALID),
  midiLearn: (v) => (isObj(v) ? normalizeMidiLearn(v) : INVALID),
  padFolder: (v) => (v === null ? null : isObj(v) && (v.kind === 'electron' || v.kind === 'fsa') ? { ...v } : INVALID),
  currentSetlistId: (v) => (v === null || typeof v === 'string' ? v : INVALID),
  currentSongId: (v) => (v === null || typeof v === 'string' ? v : INVALID),
  setlistIndex: (v) => int(v, -1, 1e6, INVALID),
  setlistGap: (v) => bool(v, INVALID),
  view: (v) => oneOf(v, VIEWS, INVALID),
  performLock: (v) => bool(v, INVALID),
  computerKeyboard: (v) => bool(v, INVALID),
  menuBarSetlistId: (v) => (v === null || (typeof v === 'string' && v) ? v : INVALID),
  lowResource: (v) => bool(v, INVALID),
  menuBarMode: (v) => bool(v, INVALID),
};

/** MENU900: the most starred instruments kept (a sane bound; Ryan's library is ~900 plus the built-ins). */
export const FAVORITE_INSTRUMENTS_MAX = 2000;
/**
 * MENU900 (menu900-skeptic R2-N2): a starred instrument, 'type:id' with an id of the engine's and the converters'
 * shape (letters, digits, `:_.-`; `user:` ids are pack slugs), so a crafted backup can't mirror free text to the
 * phones through this field. A sound of My Samples may have a name for an id, in any script ("My Piano", a pack made by
 * hand): the scanners take it and it plays, so it can be starred (menu900-skeptic R3-N1); still no slash and no markup.
 */
export const FAVORITE_INSTRUMENT_RE = new RegExp('^(?:[a-z][a-z0-9-]{0,15}:[A-Za-z0-9][A-Za-z0-9:_.-]{0,279}'
  + "|sampler:user:[\\p{L}\\p{N}][\\p{L}\\p{M}\\p{N} :_.()&'’,+#!-]{0,266})$", 'u');
/**
 * MENU900: settings.favoriteInstruments as stored: unique FAVORITE_INSTRUMENT_RE strings, at most
 * FAVORITE_INSTRUMENTS_MAX (the first kept), in the given order. An id need not be installed: a starred My Samples
 * sound stays starred on a Mac that lacks it.
 * @param {*} v
 * @param {{strict?:boolean}} [o]  strict (store.set): null instead of dropping a bad entry or the ones past the cap
 * @returns {string[]|null} null when `v` is not an array (or, strict, not all of it fits)
 */
export function normalizeFavoriteInstruments(v, { strict = false } = {}) {
  if (!Array.isArray(v)) return null;
  const out = [];
  const seen = new Set();
  for (const x of v) {
    if (typeof x !== 'string' || !FAVORITE_INSTRUMENT_RE.test(x)) {
      if (strict) return null;
      continue;
    }
    if (seen.has(x)) continue;
    if (out.length >= FAVORITE_INSTRUMENTS_MAX) {
      if (strict) return null; // R2-N1: the 2001st star is refused (store.set false), not silently dropped
      break;
    }
    seen.add(x);
    out.push(x);
  }
  return out;
}

function normalizeSettings(raw, songs, setlists) {
  const src = isObj(raw) ? raw : {};
  const out = { ...DEFAULT_SETTINGS };
  for (const [k, v] of Object.entries(src)) if (!isReservedKey(k)) out[k] = v;
  for (const [k, fn] of Object.entries(SETTINGS_VALIDATORS)) {
    const v = fn(out[k]);
    out[k] = v === INVALID ? clone(DEFAULT_SETTINGS[k]) : v;
  }
  if (out.currentSetlistId !== null && !setlists[out.currentSetlistId]) out.currentSetlistId = null;
  if (out.menuBarSetlistId !== null && !setlists[out.menuBarSetlistId]) out.menuBarSetlistId = null; // menubar-A
  if (out.currentSongId !== null && !songs[out.currentSongId]) out.currentSongId = null;
  // themes-setup: settings.theme is optional (absent = DEFAULT_THEME_ID, so no SCHEMA bump); an id that is no longer
  // registered falls back to the default instead of throwing or keeping a dead value
  if (hasOwn(out, 'theme') && out.theme !== undefined && !isThemeId(out.theme)) out.theme = DEFAULT_THEME_ID;
  if (hasOwn(out, 'keyboards')) {
    // v11-touch: optional; an empty or invalid map is dropped (absent = no keyboard has its own settings)
    const kb = normalizeKeyboards(out.keyboards);
    if (Object.keys(kb).length) out.keyboards = kb;
    else delete out.keyboards;
  }
  if (hasOwn(out, 'audioSleepSec')) {
    // lowres2: optional; an invalid value is dropped (absent = the default), never kept
    const v = validAudioSleepSec(out.audioSleepSec);
    if (v === null) delete out.audioSleepSec;
    else out.audioSleepSec = v;
  }
  // v11-electron: optional, absent until set; a bad value is dropped (absent = the default), never kept
  if (hasOwn(out, 'hotkeys')) {
    const v = normalizeHotkeys(out.hotkeys);
    if (v === null) delete out.hotkeys;
    else out.hotkeys = v;
  }
  if (hasOwn(out, 'updateCheck') && typeof out.updateCheck !== 'boolean') delete out.updateCheck;
  // UIB (D5): settings.droneFreeze optional, absent = on (1.x behaviour); a non-boolean is dropped
  if (hasOwn(out, 'droneFreeze') && typeof out.droneFreeze !== 'boolean') delete out.droneFreeze;
  if (hasOwn(out, 'audioUnits') && out.audioUnits !== true) delete out.audioUnits; // AUHOST (D90)
  // TOUCH2 (D48): settings.touchCurves, the curve library: optional; bad entries dropped, empty = absent
  if (hasOwn(out, 'touchCurves')) {
    const lib = normalizeLibrary(out.touchCurves);
    if (lib.length) out.touchCurves = lib;
    else delete out.touchCurves;
  }
  // settings.dynamicRange: optional (absent = 1, today's sound); a bad value is dropped, 1 is stored as absent
  if (hasOwn(out, 'dynamicRange')) {
    const v = validDynRange(out.dynamicRange);
    if (v === null || v === 1) delete out.dynamicRange;
    else out.dynamicRange = v;
  }
  // v11-metronome: settings.click / settings.midiClockOut are optional, absent until set; bad values are dropped
  if (hasOwn(out, 'click')) {
    const c = normalizeClick(out.click);
    if (c && Object.keys(c).length) out.click = c;
    else delete out.click;
  }
  if (hasOwn(out, 'midiClockOut') && validMidiClockOut(out.midiClockOut) === undefined) delete out.midiClockOut;
  // OUT (D42): settings.outputNames optional; normalised, empty = absent
  if (hasOwn(out, 'outputNames')) {
    const n = normalizeOutputNames(out.outputNames);
    if (n && Object.keys(n).length) out.outputNames = n;
    else delete out.outputNames;
  }
  if (hasOwn(out, 'outputComp')) { // OUTCOMP (D101): the same
    const n = normalizeOutputComp(out.outputComp);
    if (n && Object.keys(n).length) out.outputComp = n;
    else delete out.outputComp;
  }
  // SURROUND (D75): settings.surround optional; normalised, empty = absent (Off on every output)
  if (hasOwn(out, 'surround')) {
    const n = normalizeSurround(out.surround);
    if (n && Object.keys(n).length) out.surround = n;
    else delete out.surround;
  }
  // MENU900 (Ryan: a favorites bar): settings.favoriteInstruments, 'type:id' strings; normalised, empty = absent
  if (hasOwn(out, 'favoriteInstruments')) {
    const f = normalizeFavoriteInstruments(out.favoriteInstruments);
    if (f && f.length) out.favoriteInstruments = f;
    else delete out.favoriteInstruments;
  }
  // C-SHIP (D33): settings.chartView is false (off) or absent (on). The hidden 2.0 builds stored `true` for on: it
  // folds to absent (still on), and anything else is dropped (on)
  if (hasOwn(out, 'chartView') && out.chartView !== false) delete out.chartView;
  // UI v6 (D22, UI6-build-plan U1): settings.uiV6 is true or absent (off). D64: kept as stored but never read: v6 is
  // the only layout (2.0.2: the classic screens are gone).
  if (hasOwn(out, 'uiV6') && out.uiV6 !== true) delete out.uiV6;
  // D24.7 "Esc always panics": true or absent (off = today's Esc rule), like uiV6
  if (hasOwn(out, 'escPanics') && out.escPanics !== true) delete out.escPanics;
  // STEMS (D78): true or absent (a recording is one file)
  if (hasOwn(out, 'recordParts') && out.recordParts !== true) delete out.recordParts;
  // D32 (U-CVD): 'rg' | 'by' or absent (Off); anything else is dropped
  if (hasOwn(out, 'cvd') && !CVD_TYPES.includes(out.cvd)) delete out.cvd;
  // Lane S: optional Program Change channel / action; a bad value is dropped (absent = any channel; the action as
  // programChangeOf reads it, O-AW-3). Never filled in here: an imported 1.x library with PC on stays 'switch'.
  if (hasOwn(out, 'programChangeChannel') && validPcChannel(out.programChangeChannel) === undefined) {
    delete out.programChangeChannel;
  }
  if (hasOwn(out, 'programChangeAction') && !PC_ACTIONS.includes(out.programChangeAction)) {
    delete out.programChangeAction;
  }
  // TAPGO: settings.songTapAction is 'switch' or absent (= 'cue'); anything else, 'cue' included, folds to absent
  if (hasOwn(out, 'songTapAction')
    && (!SONG_TAP_ACTIONS.includes(out.songTapAction) || out.songTapAction === SONG_TAP_DEFAULT)) {
    delete out.songTapAction;
  }
  if (hasOwn(out, 'pressGuard') && out.pressGuard !== false) delete out.pressGuard; // NEXTSONG (D91)
  if (hasOwn(out, 'libraryKey')) { // SETS (D102): only while a place's key is on the current song
    const k = validKeyFields(out.libraryKey);
    if (k && songs[out.libraryKey.id]) out.libraryKey = { id: out.libraryKey.id, ...k };
    else delete out.libraryKey;
  }
  // 2.0 Sound (D1, D2, D4): optional, absent = the default (no SCHEMA bump); a value off the list is dropped
  for (const k of Object.keys(SOUND_2_CHOICES)) {
    if (!hasOwn(out, k)) continue;
    const v = validSound2(k, out[k]);
    if (v === undefined) delete out[k];
    else out[k] = v;
  }
  return out;
}

/** v11-metronome: a MIDI output name for settings.midiClockOut, else undefined (= off). */
function validMidiClockOut(v) {
  return typeof v === 'string' && v && v.length <= MIDI_CLOCK_NAME_MAX ? v : undefined;
}

function orderOf(order, map) {
  const seen = new Set();
  const out = [];
  if (Array.isArray(order)) for (const id of order) if (typeof id === 'string' && map[id] && !seen.has(id)) seen.add(id) && out.push(id);
  for (const id of Object.keys(map)) if (!seen.has(id)) out.push(id);
  return out;
}

/**
 * Array form (hand-written files / song arrays) → id map. Missing or duplicate ids get unique ids (`<id>~2`, …);
 * references by id (setlists) keep pointing at the first entry with that id.
 */
function entriesFromArray(arr, prefix) {
  const out = Object.create(null);
  arr.forEach((s, i) => {
    if (!isObj(s)) return;
    let id = typeof s.id === 'string' && s.id && !isReservedKey(s.id) ? s.id : `${prefix}-import${i}`;
    if (id in out) {
      let n = 2;
      while (`${id}~${n}` in out) n += 1;
      id = `${id}~${n}`;
    }
    out[id] = s;
  });
  return out;
}

/**
 * Migrate/normalise a raw state object to schema 2. Idempotent; unknown fields are preserved.
 * Schema 1 → 2 (UIA): every song keeps its 4 slots exactly as 1.x normalised them (`legacy`); nothing else changes.
 * A state without `schema` (hand-written files) is read as schema 1 for its slots (4 per song) and as the current
 * schema otherwise; the store's own drafts carry SCHEMA.
 * @param {object} raw
 * @returns {object} normalised (not frozen) state
 * @throws {FutureSchemaError} schema newer than SCHEMA; {TypeError} not a state object
 */
export function migrate(raw) {
  if (!isObj(raw)) throw new TypeError('migrate: state must be an object');
  const schema = raw.schema === undefined ? SCHEMA : raw.schema;
  if (typeof schema !== 'number' || !Number.isFinite(schema)) throw new TypeError('migrate: bad schema');
  if (schema > SCHEMA) throw new FutureSchemaError(schema);
  // UIA: schema 1, and a state without one (hand-written files, 1.x-era docs), keep exactly 4 slots per song
  const legacy = raw.schema === undefined || schema < 2;
  const out = { ...raw, schema: SCHEMA };
  // D11 skeptic (DS3): 1.1.0 and pre-D11 2.0 keep an imported 1.1.1 file's device block as an unknown top-level field,
  // so it can sit in a stored library (rig.v1, a kept copy). It is another computer's device data, never library
  // state: importJSON reads it from the file itself, and every other path drops it here.
  delete out[DEVICE_SETTINGS_KEY];
  // songs: map (array accepted for hand-written files)
  const songs = {};
  const srcSongs = Array.isArray(raw.songs) ? entriesFromArray(raw.songs, 'song') : isObj(raw.songs) ? raw.songs : {};
  for (const [id, s] of Object.entries(srcSongs)) {
    // U7a: a trial song (Song bank Try it) is never library state; the store's update() puts its own back
    if (!id || id === 'undefined' || isReservedKey(id) || isTrialId(id)) continue;
    const n = normalizeSong(s, id, { legacy });
    if (n) songs[id] = n;
  }
  out.songs = songs;
  out.songOrder = orderOf(raw.songOrder, songs);
  const setlists = {};
  const srcSets = Array.isArray(raw.setlists) ? entriesFromArray(raw.setlists, 'set') : isObj(raw.setlists) ? raw.setlists : {};
  for (const [id, s] of Object.entries(srcSets)) {
    if (!id || id === 'undefined' || isReservedKey(id)) continue;
    const n = normalizeSetlist(s, id, songs);
    if (n) setlists[id] = n;
  }
  out.setlists = setlists;
  out.setlistOrder = orderOf(raw.setlistOrder, setlists);
  out.settings = normalizeSettings(raw.settings, songs, setlists);
  if (out.settings.currentSetlistId === null && out.setlistOrder.length) out.settings.currentSetlistId = out.setlistOrder[0];
  if (out.settings.currentSongId === null) {
    const sl = out.settings.currentSetlistId ? setlists[out.settings.currentSetlistId] : null;
    out.settings.currentSongId = (sl && sl.songIds[0]) || out.songOrder[0] || null;
  }
  const lent = out.settings.libraryKey; // SETS (D102): another song is the current one: that song has its own key again
  if (lent && lent.id !== out.settings.currentSongId) {
    songs[lent.id] = librarySong(out, lent.id);
    delete out.settings.libraryKey;
  }
  const meta = isObj(raw.meta) ? raw.meta : {};
  out.meta = { ...meta, factorySeeded: bool(meta.factorySeeded, out.songOrder.length > 0) };
  // O-AW-PP: optional; unusable entries are dropped, an empty map is dropped (idempotent)
  if (hasOwn(out.meta, 'packSongs')) {
    const recs = normalizePackRecords(out.meta.packSongs);
    if (recs) out.meta.packSongs = recs;
    else delete out.meta.packSongs;
  }
  return out;
}

/**
 * meta.packSongs (O-AW-PP), cleaned: entries keyed by a valid pack id with {id:string, hash:string, sig:string}.
 * @param {*} raw
 * @returns {object|null} null when nothing usable is left
 */
function normalizePackRecords(raw) {
  if (!isObj(raw)) return null;
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (isReservedKey(k) || k.length > PACK_ID_MAX || !PACK_ID_RE.test(k) || !isObj(v)) continue;
    if (typeof v.id !== 'string' || !v.id || typeof v.hash !== 'string' || typeof v.sig !== 'string') continue;
    out[k] = { id: v.id, hash: v.hash, sig: v.sig };
  }
  return Object.keys(out).length ? out : null;
}

/** Empty (unseeded) state at the current SCHEMA. */
export function emptyState(now = Date.now()) {
  return migrate({ schema: SCHEMA, songs: {}, setlists: {}, settings: {}, meta: { factorySeeded: false, createdAt: now } });
}

/**
 * Transpose (semitones incl. octave) implied by a song's Play-In/Hear-In/octave (SPEC §2, REVIEW 1.10).
 * @param {{playIn:number, hearIn:number, transposeOctave?:number}} song
 * @returns {number}
 */
export function transposeSemisOf(song) {
  if (!song) return 0;
  return transposeSemis(song.playIn, song.hearIn) + 12 * (song.transposeOctave || 0);
}

/** In-memory Storage-like adapter (node tests, private windows). */
export function memoryStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
    key: (i) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
    keys: () => [...m.keys()],
    _map: m,
  };
}

function defaultStorage() {
  try {
    const ls = globalThis.localStorage;
    if (ls) {
      const probe = '__rig_probe__';
      ls.setItem(probe, '1');
      ls.removeItem(probe);
      return ls;
    }
  } catch {
    /* blocked storage → memory */
  }
  return memoryStorage();
}

/** D49: the ids a remote may hand withIds() (defaultIdGen's are `<prefix>_` + 14 base-36 characters). */
const WITH_IDS_RE = /^(song|set)_[a-z0-9]{6,24}$/;
let idCounter = 0;
function defaultIdGen(prefix) {
  idCounter = (idCounter + 1) % 1296;
  const rand = Math.floor(Math.random() * 36 ** 5).toString(36).padStart(5, '0');
  return `${prefix}_${Date.now().toString(36)}${idCounter.toString(36).padStart(2, '0')}${rand}`;
}

// ---------------------------------------------------------------------------------------------
/**
 * @param {object} [opts]
 * @param {Storage|{getItem,setItem,removeItem}} [opts.storage]  default localStorage (memory if blocked)
 * @param {() => number} [opts.now]
 * @param {string} [opts.key='rig.v1']
 * @param {number} [opts.debounceMs=300]
 * @param {ReadonlyArray<object>} [opts.factory=FACTORY_SONGS]
 * @param {boolean} [opts.seed=true]  seed factory songs on first run
 * @param {(prefix:string) => string} [opts.idGen]
 * @param {{setTimeout:Function, clearTimeout:Function}} [opts.timers]
 * @param {Function|null} [opts.requestIdle]  requestIdleCallback (default global if present)
 * @param {(msg:string)=>void} [opts.warn]
 * @param {boolean} [opts.autoFlush=true]  persist on pagehide / visibility hidden (browser only)
 * @param {boolean} [opts.mirror=false]  full remote (D49, REMOTE-FULL §4.3): a read mirror of another store's library;
 *   never persists, and takes that store's patches through applyMirror()
 */
export function createStore(opts = {}) {
  const storage = opts.storage || defaultStorage();
  const now = opts.now || (() => Date.now());
  const key = opts.key || STORAGE_KEY;
  const debounceMs = opts.debounceMs ?? 300;
  const factory = opts.factory || FACTORY_SONGS;
  const baseIdGen = opts.idGen || defaultIdGen;
  // full remote (D49, REMOTE-FULL §4.3): withIds() hands the helpers the ids a remote minted, so the remote's mirror
  // and this store give the new song / setlist the same id. null = mint as usual.
  let idQueue = null;
  function idGen(prefix) {
    if (!idQueue) return baseIdGen(prefix);
    const id = idQueue.shift();
    if (typeof id !== 'string' || !id.startsWith(`${prefix}_`)) throw new RangeError(`withIds: no ${prefix} id given`);
    if ((state.songs && hasOwn(state.songs, id)) || (state.setlists && hasOwn(state.setlists, id))) {
      throw new RangeError(`withIds: ${id} exists`);
    }
    return id;
  }
  const mirror = opts.mirror === true;
  const timers = opts.timers || { setTimeout: (...a) => globalThis.setTimeout(...a), clearTimeout: (id) => globalThis.clearTimeout(id) };
  const requestIdle = opts.requestIdle !== undefined ? opts.requestIdle : typeof globalThis.requestIdleCallback === 'function' ? globalThis.requestIdleCallback.bind(globalThis) : null;
  const warn = opts.warn || ((m) => console.warn(`[store] ${m}`));

  let state;
  const listeners = new Set();
  // D23 slot lineage (see noteLayout)
  const SLOT_HISTORY = 256; // layouts kept per song (evictLayout drops a drag's in-between values first)
  const SLOT_DROPPED = 64; // removed slots whose scene entries are kept for a Revert
  const slotLines = new Map(); // songId → {tokens:number[], seen:Array<{slots, tokens, at}>, dropped:Map<token, entries>}
  let slotToken = 0;
  const slotMapListeners = new Set();
  const pending = new Set();
  let flushQueued = false;
  let persistTimer = null;
  let dirty = false;
  let generation = 0; // round2-shell #3: whole-library replacements (see api.generation)
  let retryTimer = null;
  let retryIdx = 0;
  let readOnlyReason = null; // null | 'backup-failed' | 'second-window' | string
  // U7a (D17 Try it): what the trial's selection replaced ({currentSongId, setlistIndex, setlistGap}), saved in its
  // place by persisted() while a trial song is selected; null when no trial song is in the state
  let trialNav = null;
  let trialSeq = 0;
  let deviceTouched = null; // D11 skeptic DS1: Set of DEVICE_TOUCHED_KEY entries, read on first use
  const info = { status: 'ok', backupKey: null, backupError: null, lastSavedAt: null, persistError: null, persistFailures: 0, readOnly: false, readOnlyReason: null };
  const infoListeners = new Set();
  function infoChanged() {
    info.readOnly = readOnlyReason !== null;
    info.readOnlyReason = readOnlyReason;
    for (const fn of [...infoListeners]) {
      try {
        fn({ ...info });
      } catch (err) {
        warn(`info listener failed: ${err && err.message}`);
      }
    }
  }

  // ---- load
  const backupPrefix = `${key}.backup-`;
  function backupKeys() {
    const out = [];
    try {
      const n = typeof storage.length === 'number' ? storage.length : 0;
      const keys = typeof storage.keys === 'function' ? storage.keys() : Array.from({ length: n }, (_, i) => storage.key(i));
      for (const k of keys) if (typeof k === 'string' && k.startsWith(backupPrefix)) out.push(k);
    } catch {
      /* storage without enumeration: nothing to prune */
    }
    const ts = (k) => Number(k.slice(backupPrefix.length)) || 0;
    return out.sort((a, b) => ts(a) - ts(b) || a.localeCompare(b));
  }
  /**
   * Delete the oldest backup keys so that at most `keep` remain (never `except`). D8: a readable whole library in the
   * rotation is never pruned (load moves it to a kept copy; one is left here only when that move did not fit).
   */
  function pruneBackups(keep, except = null) {
    const ks = backupKeys().filter((k) => k !== except && librarySchemaOf(storage.getItem(k)) === null);
    const room = Math.max(0, keep - (except ? 1 : 0));
    for (const k of ks.slice(0, Math.max(0, ks.length - room))) {
      try {
        storage.removeItem(k);
      } catch {
        /* ignore */
      }
    }
  }
  /** @returns {boolean} true when the raw string is safely stored under a backup key */
  function backupRaw(raw) {
    const k = `${backupPrefix}${now()}`;
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        storage.setItem(k, raw);
        if (storage.getItem(k) !== raw) throw new Error('backup did not read back');
        info.backupKey = k;
        pruneBackups(BACKUPS_KEEP, k);
        return true;
      } catch (err) {
        lastErr = err;
        if (attempt === 0) pruneBackups(BACKUPS_KEEP - 1); // make room (quota) and try once more
      }
    }
    info.backupError = (lastErr && lastErr.message) || String(lastErr);
    warn(`could not write backup ${k}: ${info.backupError}`);
    return false;
  }

  // ---- kept copies (D8)
  const keptPrefix = `${key}.kept-`;
  const KEPT_RE = /^(\d+)\.(migration|downgrade|restore)\.s(\d+)(?:\.\d+)?$/;
  const notices = [];
  const noticeListeners = new Set();
  /** Tell the UI (the controller toasts `message`); held until the first onNotice subscriber (load-time notices). */
  function notice(n) {
    if (!noticeListeners.size) {
      notices.push(n);
      return;
    }
    for (const fn of [...noticeListeners]) {
      try {
        fn(n);
      } catch (err) {
        warn(`notice listener failed: ${err && err.message}`);
      }
    }
  }
  function allKeys() {
    try {
      const n = typeof storage.length === 'number' ? storage.length : 0;
      return typeof storage.keys === 'function' ? storage.keys() : Array.from({ length: n }, (_, i) => storage.key(i));
    } catch {
      return [];
    }
  }
  /** @returns {{key:string, savedAt:number, kind:string, schema:number}[]} oldest first */
  function keptEntries() {
    const out = [];
    for (const k of allKeys()) {
      if (typeof k !== 'string' || !k.startsWith(keptPrefix)) continue;
      const m = KEPT_RE.exec(k.slice(keptPrefix.length));
      if (m) out.push({ key: k, savedAt: Number(m[1]), kind: m[2], schema: Number(m[3]) });
    }
    return out.sort((a, b) => a.savedAt - b.savedAt || a.key.localeCompare(b.key));
  }
  /** Schema of a readable whole library (absent = 1, as migrate() reads it), else null (unreadable / not a library). */
  function librarySchemaOf(text) {
    let doc;
    try {
      doc = JSON.parse(text);
    } catch {
      return null;
    }
    if (!isObj(doc) || !(isObj(doc.songs) || Array.isArray(doc.songs))) return null;
    return typeof doc.schema === 'number' ? doc.schema : 1;
  }
  /** Song and setlist ids of a whole-library text, or null when it is not one (D8 skeptic K2: lineage proxy). */
  function idsOf(text) {
    let doc;
    try {
      doc = typeof text === 'string' ? JSON.parse(text) : text;
    } catch {
      return null;
    }
    if (!isObj(doc)) return null;
    const out = new Set();
    if (Array.isArray(doc.songs)) for (const x of doc.songs) out.add(`s:${isObj(x) ? x.id : x}`);
    else if (isObj(doc.songs)) for (const k of Object.keys(doc.songs)) out.add(`s:${k}`);
    else return null;
    if (isObj(doc.setlists)) for (const k of Object.keys(doc.setlists)) out.add(`l:${k}`);
    return out;
  }
  const covers = (big, small) => !!big && !!small && [...small].every((x) => big.has(x));
  /**
   * D8 quota policy: free space by removing ONE kept copy, oldest first, that is an earlier state of a library that is
   * still kept: every song and setlist it has is in a newer kept copy of the same version (schema), or, for a 2.0
   * copy, in the library saved under the main key and in memory. The newest copy of every version is never removed,
   * and neither is `protect` (the copy a restore is about to bring back).
   * D8 skeptic K2: "superseded" was "any newer copy of the same schema", so a set-aside 2.0 library of 300 songs was
   * removed to make room while a later factory-seed copy of the same version stayed.
   * D8 skeptic K1: without `protect`, keeping the current library before a restore could remove the copy being
   * restored. @returns {object|null} the removed entry
   */
  function removeOneSuperseded(except = null, { protect = null } = {}) {
    const all = keptEntries().filter((e) => e.key !== except);
    const newest = new Map();
    for (const e of all) newest.set(e.schema, e.key); // sorted oldest first: the last one wins
    const ids = new Map();
    const idsAt = (k) => {
      if (!ids.has(k)) {
        let t = null;
        try {
          t = storage.getItem(k);
        } catch {
          t = null;
        }
        ids.set(k, idsOf(t));
      }
      return ids.get(k);
    };
    // the main library: what is stored and what will be stored (a failed write leaves the stored one)
    let main = idsAt(key);
    if (main && state) {
      const live = idsOf(state);
      main = new Set([...main].filter((x) => live && live.has(x)));
    }
    const victim = all.find((e, i) => {
      if (e.key === protect || newest.get(e.schema) === e.key) return false;
      const mine = idsAt(e.key);
      if (!mine) return false;
      if (e.schema === SCHEMA && covers(main, mine)) return true;
      return all.slice(i + 1).some((o) => o.schema === e.schema && covers(idsAt(o.key), mine));
    });
    if (!victim) return null;
    try {
      storage.removeItem(victim.key);
    } catch {
      return null;
    }
    return victim;
  }
  function noticeRemoved(removed, why) {
    if (!removed.length) return;
    const list = removed.map((e) => `${versionOfSchema(e.schema)} from ${new Date(e.savedAt).toLocaleDateString()}`);
    const n = removed.length;
    notice({
      type: 'kept-removed',
      removed: removed.map((e) => ({ key: e.key, schema: e.schema, savedAt: e.savedAt, kind: e.kind })),
      message: `Browser storage was full, so ${n === 1 ? 'an older kept copy' : `${n} older kept copies`} of your `
        + `library (${list.join(', ')}) ${n === 1 ? 'was' : 'were'} removed to ${why}. Every song in `
        + `${n === 1 ? 'it' : 'them'} is in a newer kept copy or your current library. Export your library from `
        + 'Settings to be safe.',
    });
  }
  /**
   * Store `text` as a kept copy. On a quota error, superseded copies (removeOneSuperseded) are removed one at a time
   * (with a notice) until it fits; the newest copy of each version stays.
   * @returns {string|null} the key, or null when it could not be kept
   */
  function keepRaw(text, kind, schema, ts = now(), { protect = null } = {}) {
    let k = `${keptPrefix}${ts}.${kind}.s${schema}`;
    for (let i = 2; storage.getItem(k) !== null; i++) k = `${keptPrefix}${ts}.${kind}.s${schema}.${i}`;
    const removed = [];
    let lastErr = null;
    for (;;) {
      try {
        storage.setItem(k, text);
        if (storage.getItem(k) !== text) throw new Error('kept copy did not read back');
        noticeRemoved(removed, 'keep a new one');
        return k;
      } catch (err) {
        lastErr = err;
        try {
          storage.removeItem(k);
        } catch {
          /* ignore */
        }
        const gone = removeOneSuperseded(k, { protect });
        if (!gone) break;
        removed.push(gone);
      }
    }
    noticeRemoved(removed, 'keep a new one');
    warn(`could not keep a copy of the ${versionOfSchema(schema)} library: ${(lastErr && lastErr.message) || lastErr}`);
    return null;
  }
  /**
   * D8: a whole library in the ordinary `.backup-` rotation (1.x sets a 2.0 library aside there, and 1.x and 2.0
   * before D8 kept migration copies there; 1.1.0 prunes it to 3 per launch) moves to a kept copy, keeping its time.
   * The rotation keeps what is not a readable library (a corrupt text). A text already kept is not kept twice.
   */
  function adoptRotationLibraries() {
    const have = new Set();
    for (const e of keptEntries()) {
      try {
        have.add(storage.getItem(e.key));
      } catch {
        /* ignore */
      }
    }
    for (const k of backupKeys()) {
      let text;
      try {
        text = storage.getItem(k);
      } catch {
        continue;
      }
      if (typeof text !== 'string') continue;
      const schema = librarySchemaOf(text);
      if (schema === null) continue;
      const ts = Number(k.slice(backupPrefix.length)) || now();
      const kept = have.has(text) ? true : keepRaw(text, schema < SCHEMA ? 'migration' : 'downgrade', schema, ts);
      if (!kept) continue; // stays in the rotation; keepRaw warned
      have.add(text);
      try {
        storage.removeItem(k);
      } catch {
        /* the copy is kept; a leftover rotation key is harmless */
      }
      info.adopted = (info.adopted || 0) + 1;
    }
  }
  adoptRotationLibraries(); // D8: before anything below can rotate the `.backup-` keys
  let raw = null;
  let unreadable = null; // the raw string we could not load (kept in memory for an Electron disk backup)
  try {
    raw = storage.getItem(key);
  } catch (err) {
    warn(`storage read failed: ${err && err.message}`);
  }
  if (raw === null || raw === undefined) {
    info.status = 'fresh';
    state = deepFreeze(emptyState(now()));
  } else {
    try {
      const parsed = JSON.parse(raw);
      state = deepFreeze(migrate(parsed));
      // UIA: an older schema with songs in it keeps a copy of itself first (1.1 cannot read schema 2, and this copy is
      // what it would need). Best effort: the upgrade goes ahead without it, and nothing here is shown as an error.
      // D8: the copy is a kept copy (never rotated; 1.1.0 prunes the `.backup-` keys). An untouched 1.x factory seed
      // (1.x seeds one when it sets a 2.0 library aside) holds nothing of the user's and is not kept.
      if (isObj(parsed) && typeof parsed.schema === 'number' && parsed.schema < SCHEMA && isObj(parsed.songs)
        && Object.keys(parsed.songs).length && !(isObj(parsed.meta) && parsed.meta.edited === false)) {
        info.migratedFrom = parsed.schema;
        const k = keepRaw(String(raw), 'migration', parsed.schema);
        if (k) info.migrationBackupKey = k;
        else warn(`could not keep the schema-${parsed.schema} library before upgrading it`);
      }
    } catch (err) {
      info.status = err instanceof FutureSchemaError ? 'future-schema' : 'corrupt';
      unreadable = String(raw);
      // D8: a newer version's library (a downgrade) is a kept copy, never rotated; a corrupt text goes to the rotation
      const keptKey = err instanceof FutureSchemaError ? keepRaw(unreadable, 'downgrade', err.schema) : null;
      if (keptKey) info.backupKey = keptKey;
      if (keptKey || (!(err instanceof FutureSchemaError) && backupRaw(unreadable))) {
        warn(`${info.status === 'corrupt' ? 'saved library is unreadable' : err.message}; starting fresh (backup kept as ${info.backupKey})`);
      } else {
        // H1: never overwrite the only copy. Nothing is written until allowOverwrite() (after an export/disk backup).
        readOnlyReason = 'backup-failed';
        info.readOnly = true;
        info.readOnlyReason = readOnlyReason;
        warn(`${info.status === 'corrupt' ? 'saved library is unreadable' : err.message} and no backup could be written; the saved data is left untouched and changes are NOT saved`);
      }
      state = deepFreeze(emptyState(now()));
    }
  }

  // ---- D11 skeptic DS1: which device-local settings were changed on this machine (outside the library)
  function touchedSet() {
    if (deviceTouched) return deviceTouched;
    deviceTouched = new Set();
    try {
      const a = JSON.parse(storage.getItem(DEVICE_TOUCHED_KEY) || '[]');
      if (Array.isArray(a)) for (const x of a) if (typeof x === 'string' && x.length <= 80) deviceTouched.add(x);
    } catch {
      /* unreadable: nothing known */
    }
    return deviceTouched;
  }
  /**
   * Record the device-local settings a set()/update() changed. midiInputName is not a choice (the controller writes
   * the chosen input's name); a keyboard counts per name, so deleting one here also keeps it deleted.
   */
  function noteDeviceWrites(before, after) {
    const b = (before && before.settings) || {};
    const a = (after && after.settings) || {};
    const t = touchedSet();
    const n = t.size;
    for (const k of DEVICE_BLOCK_SETTINGS) {
      if (k === 'midiInputName' || deepEqual(b[k], a[k])) continue;
      if (k !== 'keyboards') {
        t.add(k);
        continue;
      }
      const kb = isObj(b.keyboards) ? b.keyboards : {};
      const ka = isObj(a.keyboards) ? a.keyboards : {};
      for (const name of new Set([...Object.keys(kb), ...Object.keys(ka)])) {
        if (!deepEqual(kb[name], ka[name])) t.add(touchedKeyboard(name));
      }
    }
    if (t.size === n || readOnlyReason !== null) return; // a read-only window's changes are not saved either
    try {
      const cap = DEVICE_BLOCK_SETTINGS.length + KEYBOARDS_MAX * 2;
      storage.setItem(DEVICE_TOUCHED_KEY, JSON.stringify([...t].slice(-cap)));
    } catch {
      /* storage full: this session still knows */
    }
  }

  // ---- notify / persist
  function flushNotify() {
    flushQueued = false;
    if (!pending.size) return;
    const paths = [...pending];
    pending.clear();
    for (const fn of [...listeners]) {
      try {
        fn(state, paths);
      } catch (err) {
        warn(`subscriber failed: ${err && err.message}`);
      }
    }
  }
  /**
   * round2-shell #2: `meta.edited` is false only on a library this store seeded from an empty one and nobody has
   * changed since (absent = unknown, e.g. a library from before this field: treated as edited). Navigation and
   * device-local settings don't count. `seed` writes (factory seed/top-up) never count.
   */
  function changed(paths, { seed = false } = {}) {
    const lent = state.settings.libraryKey; // SETS (D102): another song is the current one now
    if (lent && lent.id !== state.settings.currentSongId) paths = [...paths, ...giveKeyBack()];
    if (!seed && state.meta.edited === false && paths.some(isEditPath)) {
      state = setIn(state, ['meta', 'edited'], true); // bookkeeping: persisted with this change, not notified
    }
    for (const p of paths) pending.add(p);
    if (!flushQueued) {
      flushQueued = true;
      queueMicrotask(flushNotify);
    }
    // U7a: a write inside a trial song, or the selection of one, changes nothing persisted(): no save is scheduled
    const trialSel = isTrialId(state.settings.currentSongId);
    if (!paths.every((p) => isTrialPath(p) || (trialSel && SELECT_SETTINGS.has(p)))) schedulePersist();
  }
  /** Ids of the trial songs in the state (U7a). */
  const trialIdsOf = (s = state) => Object.keys(s.songs).filter(isTrialId);
  /**
   * U7a: the library as it is saved and exported: no trial song, and while one is selected, the selection it
   * replaced. The same object when there is no trial song.
   * @param {object} [s]
   * @returns {object}
   */
  function persisted(s = state) {
    const ids = trialIdsOf(s);
    if (!ids.length) return s;
    const songs = { ...s.songs };
    for (const id of ids) delete songs[id];
    let { settings } = s;
    if (isTrialId(settings.currentSongId)) {
      const nav = trialNav || { currentSongId: s.songOrder[0] || null };
      settings = { ...settings };
      // the keys the selection had (absent stays absent), so an untouched library saves byte for byte as before
      for (const k of TRIAL_NAV_KEYS) {
        if (hasOwn(nav, k)) settings[k] = nav[k];
        else delete settings[k];
      }
      if (!songs[settings.currentSongId]) settings.currentSongId = s.songOrder[0] || null; // gone meanwhile
    }
    return { ...s, songs, settings };
  }
  function clearRetry() {
    if (retryTimer !== null) timers.clearTimeout(retryTimer);
    retryTimer = null;
  }
  function persistNow() {
    if (persistTimer !== null) timers.clearTimeout(persistTimer);
    persistTimer = null;
    if (!dirty) return true;
    if (mirror) return false; // D49: a mirror is never saved
    if (readOnlyReason !== null) return false; // dirty stays; written after allowOverwrite()/setReadOnly(false)
    clearRetry();
    const json = fitSaved(JSON.stringify(persisted())); // U7a: never a trial song; B1: its backup restores
    try {
      try {
        storage.setItem(key, json);
      } catch (err) {
        // D8 quota policy: an older kept copy that a newer copy of its version supersedes makes room for the library
        const removed = [];
        for (let gone = removeOneSuperseded(); gone; gone = removeOneSuperseded()) {
          removed.push(gone);
          try {
            storage.setItem(key, json);
            noticeRemoved(removed, 'save your changes');
            break;
          } catch {
            /* remove another */
          }
        }
        if (!removed.length || storage.getItem(key) !== json) {
          noticeRemoved(removed, 'save your changes');
          throw err;
        }
      }
      checkSize(json.length);
      dirty = false;
      info.lastSavedAt = now();
      const hadError = info.persistError !== null;
      info.persistError = null;
      info.persistFailures = 0;
      retryIdx = 0;
      if (hadError) infoChanged();
      return true;
    } catch (err) {
      info.persistError = (err && err.message) || String(err);
      info.persistFailures += 1;
      if (info.persistFailures === 1) warn(`could not save library: ${info.persistError}`);
      // M7: retry with backoff even if nothing else changes
      const delay = PERSIST_RETRY_MS[Math.min(retryIdx, PERSIST_RETRY_MS.length - 1)];
      retryIdx += 1;
      retryTimer = timers.setTimeout(() => {
        retryTimer = null;
        persistNow();
      }, delay);
      infoChanged();
      return false;
    }
  }
  /**
   * D55 review B1: the library as saved (and so its backups and exports) fits LIBRARY_RESTORE_MAX_CHARS while it has
   * history to let go of: the oldest versions go first, so the library's own backup always restores (D9). Only a
   * library past that cap without any history left is saved as it is (warned: checkSize).
   * @param {string} json the library as it would be saved
   * @returns {string} the library as it is saved
   */
  function fitSaved(json) {
    if (mirror || json.length <= LIBRARY_RESTORE_MAX_CHARS - HISTORY_TRIM_SLACK) return json;
    const cut = trimHistories(json.length - LIBRARY_RESTORE_MAX_CHARS + 2 * HISTORY_TRIM_SLACK, null,
      { partial: true });
    if (!cut.paths.length) return json;
    changed(cut.paths);
    return JSON.stringify(persisted());
  }
  // D9 (review E5 M3): saves are not capped. Past the cap the user is told once per session, then at +10 % steps.
  let sizeWarnedAt = 0;
  function checkSize(chars) {
    if (chars <= LIBRARY_MAX_CHARS || (sizeWarnedAt && chars < sizeWarnedAt * SIZE_WARN_STEP)) return;
    sizeWarnedAt = chars;
    const mb = (n) => (n / 1e6).toFixed(1);
    notice({
      type: 'library-size', chars, cap: LIBRARY_MAX_CHARS,
      message: `Your library is now ${mb(chars)} MB, more than the ${mb(LIBRARY_MAX_CHARS)} MB it is meant to hold. `
        + `It is still saved, but a backup over ${mb(LIBRARY_RESTORE_MAX_CHARS)} MB cannot be restored. Remove charts `
        + 'or long notes you no longer need, and export the library from Settings.',
    });
  }
  function schedulePersist() {
    dirty = true;
    if (readOnlyReason !== null || mirror) return; // D49: a mirror is never saved
    if (persistTimer !== null) timers.clearTimeout(persistTimer);
    persistTimer = timers.setTimeout(() => {
      persistTimer = null;
      if (requestIdle) requestIdle(() => persistNow(), { timeout: 1000 });
      else persistNow();
    }, debounceMs);
  }
  function commit(next, paths) {
    if (next === state || !paths.length) return false;
    state = next;
    if (trialNav && !trialIdsOf().length) trialNav = null; // U7a: a library replace ended the trial
    changed(paths);
    return true;
  }
  // ---- D55: chart / notes history (normalizeHistory). Who wrote: withAuthor()'s author (a remote's name and device
  // id, remote-host), else null = this Mac. An undo / redo writes a version back with put() (moveHistory), so set()
  // never records it again. Review S1: a mirror (the full remote's) records nothing: the Mac's patch brings its
  // history, so the phone's list is the Mac's (no phantom version, the same ids).
  let author = null; // {name, dev} | null
  let budgetRefused = false; // R2-S3: the last set() was a remote's write refused for the history budget
  let recordKind = null; // S3: 'restore' while historyOp restores (a version of its own, never merged)
  /**
   * Record `after` (the song's new chart / notes) in its history; the first time, `before` too (the version from
   * before the history began, N8: kind 'before', nobody's). S8: when the history's shown version is not what the song
   * had (a write by a path that records nothing, a build without D55), that is recorded first (kind 'found'), so an
   * Undo never loses it. A typed notes edit by the same device within NOTES_MERGE_MS replaces the newest version, if
   * that one was a typed edit too (S3).
   * @returns {string|null} the history's path when it changed
   */
  function recordHistory(id, field, before, after) {
    if (mirror) return null;
    const c = HISTORIES[field];
    const song = state.songs[id];
    if (!song) return null;
    const t = now();
    const h = isObj(song[c.key]) ? { ...song[c.key], list: song[c.key].list.map((e) => ({ ...e })) }
      : { pos: -1, list: [] };
    const push = (val, o) => {
      const shown = h.list[h.pos];
      h.list.push({ [field]: versionOf(field, val), by: o.by ?? null, ...(o.dev ? { dev: o.dev } : {}), t: o.t,
        id: versionId(h.list, o.t), ...(shown && !o.first ? { from: shown.id } : {}),
        ...(o.kind ? { kind: o.kind } : {}) });
      h.pos = h.list.length - 1;
    };
    if (!h.list.length) {
      const had = field === 'chart' ? before !== undefined && before !== null : typeof before === 'string' && before;
      if (had) push(before, { t: null, kind: 'before', first: true });
    } else if (!sameVersion(field, h.list[h.pos][field], before)) {
      push(before, { t, kind: 'found' }); // S8
    }
    const last = h.list[h.list.length - 1];
    const by = author ? author.name : null;
    const dev = author ? author.dev : undefined;
    if (c.merge && !recordKind && last && h.pos === h.list.length - 1 && !last.kind && last.by === by
      && last.dev === dev && Number.isFinite(last.t) && t - last.t < c.merge) {
      h.list[h.list.length - 1] = { ...last, [field]: versionOf(field, after), t }; // the same version (id, from)
    } else {
      push(after, { by, dev, t, kind: recordKind });
    }
    return put(['songs', id, c.key], capHistory(field, h));
  }
  /**
   * B1: drop history (planHistoryTrim: the oldest versions across songs first, then whole histories) until `need`
   * characters are free. History is the first thing to go, the user's own data the last. Re-review R2-S2: unless
   * `partial`, nothing is dropped when the plan can't free `need` (a write refused anyway keeps the history). R2-S3:
   * `protectMac` (a remote's write) keeps each song's newest Mac version (protectedOf).
   * @returns {{freed:number, paths:string[], short:boolean}}
   */
  function trimHistories(need, keep = null, { protectMac = false, partial = false } = {}) {
    if (mirror || !(need > 0)) return { freed: 0, paths: [], short: false };
    const plan = planHistoryTrim(state.songs, need, keep, { protectMac });
    if (plan.freed < need && !partial) return { freed: 0, paths: [], short: true };
    return { freed: plan.freed, paths: plan.writes.map((w) => put(['songs', w.id, w.key], w.value)),
      short: plan.freed < need };
  }
  /** R2-S3: a remote's chart write refused for the history budget (setChart's and a Restore's answer). */
  const historyFull = (name) => ({ ok: false, code: 'history-full', error: `The chart for “${name}” was not saved `
    + 'from this device: the room the library keeps for earlier versions is full, and this Mac’s own versions stay. '
    + 'Save it at the Mac, or remove songs you no longer need.' });
  /** R2-S3: the write being made is a remote's (withAuthor with a device id). */
  const remoteWrite = () => !!(author && author.dev);
  /**
   * B1: keep the histories under HISTORY_BUDGET_CHARS (to HISTORY_TRIM_TO of it). Re-review R2-S3: for a remote's
   * write the Mac's newest version of each song is kept; when the budget can't be met without it, `refused` (set()
   * takes the write back).
   * @returns {{paths:string[], refused:boolean}}
   */
  function fitHistoryBudget() {
    const total = historiesChars(state.songs);
    if (mirror || total <= HISTORY_BUDGET_CHARS) return { paths: [], refused: false };
    const to = total - Math.floor(HISTORY_BUDGET_CHARS * HISTORY_TRIM_TO);
    if (!remoteWrite()) return { paths: trimHistories(to, null, { partial: true }).paths, refused: false };
    let cut = trimHistories(to, null, { protectMac: true });
    if (cut.short) cut = trimHistories(total - HISTORY_BUDGET_CHARS, null, { protectMac: true });
    return { paths: cut.paths, refused: cut.short };
  }
  /**
   * B1: a write that takes the library to `sizeFn()` characters: past LIBRARY_RESTORE_MAX_CHARS the history is
   * trimmed first (notified at once), and only then is the write refused (restoreCapRefusal's notice and words).
   * Re-review R2-S2: only when the trim makes it fit; a write refused anyway lets no history go. R2-S3: a remote's
   * write never takes the Mac's newest version of a song with it.
   * @param {() => number} sizeFn the library's size after the write
   * @param {string} what
   * @param {{id:string, key:string, ids:string[]}|null} [keep]
   * @returns {string|null} the refusal, or null (the write fits)
   */
  function roomFor(sizeFn, what, keep = null) {
    // a mirror trims nothing (the Mac does, and its patch says so): it counts the history the Mac would let go of
    const size = sizeFn() - (mirror ? historiesChars(state.songs) : 0);
    if (size <= LIBRARY_RESTORE_MAX_CHARS) return null;
    const cut = trimHistories(size - LIBRARY_RESTORE_MAX_CHARS + HISTORY_TRIM_SLACK, keep,
      { protectMac: remoteWrite() });
    if (cut.paths.length) {
      changed(cut.paths);
      return restoreCapRefusal(sizeFn(), what);
    }
    return restoreCapRefusal(size, what);
  }
  /** D55: chartHistory / notesHistory (the API's). */
  function historyOp(id, field, op, ref) {
    if (typeof id !== 'string' || !hasOwn(state.songs, id)) {
      return { ok: false, code: 'no-song', error: 'That song is no longer in the library.' };
    }
    if (!['undo', 'redo', 'restore'].includes(op)) return { ok: false, code: 'invalid', error: 'Unknown step.' };
    const c = HISTORIES[field];
    let h = state.songs[id][c.key];
    // S2: an undo / redo names the version it started from (the one shown then); another one shown now is a stale
    // step (another device stepped, or saved, meanwhile): refused, never applied twice
    const shownNow = isObj(h) && h.list[h.pos] ? h.list[h.pos].id : null;
    if (op !== 'restore' && ref !== undefined && ref !== null && shownNow !== ref) {
      return { ok: false, code: 'stale', error: 'The history changed meanwhile: look again, then try again.' };
    }
    // S8: the song shows something its history doesn't: that is a version first, so the step can't lose it
    if (isObj(h) && h.list[h.pos] && !sameVersion(field, h.list[h.pos][field], state.songs[id][field])) {
      const p = recordHistoryFound(id, field);
      if (p) changed([p]);
      h = state.songs[id][c.key];
    }
    const target = historyTarget(state.songs[id], field, op, ref);
    if (!target) {
      return { ok: false, code: 'invalid', error: op === 'undo' ? 'Nothing earlier to go back to.'
        : op === 'redo' ? 'Nothing later to go forward to.' : 'That version is not in the history.' };
    }
    const song = state.songs[id];
    if (field === 'chart' && target.value) {
      // N2: an undo / redo adds no version (only the chart changes); a restore adds one, as setChart's
      const size = () => (op === 'restore' ? chartLibrarySize(id, target.value)
        : JSON.stringify(state).length - JSON.stringify(state.songs[id].chart || null).length
          + JSON.stringify(target.value).length);
      const full = roomFor(size, `The chart for “${song.name}” was not changed`,
        { id, key: c.key, ids: [target.id, h.list[h.pos].id] });
      if (full) return { ok: false, code: 'too-large', error: full };
    }
    if (op === 'restore') { // a new version (recorded by set(), S3: never merged into the last)
      recordKind = 'restore';
      let ok;
      try {
        ok = api.set(`songs.${id}.${field}`, target.value);
      } finally {
        recordKind = null;
      }
      if (!ok && budgetRefused) return historyFull(song.name);
      return { ok: true, changed: ok, pos: state.songs[id][c.key].pos, id: state.songs[id][c.key].list.at(-1).id };
    }
    const pos = indexOfVersion(state.songs[id][c.key], target.id); // a trim above may have moved it
    if (pos < 0) return { ok: false, code: 'invalid', error: 'That version is not in the history.' };
    changed(moveHistory(id, field, pos));
    return { ok: true, changed: true, pos, id: target.id };
  }
  /** S8: the song's current chart / notes as a version of its own (kind 'found', nobody's). @returns {string|null} */
  function recordHistoryFound(id, field) {
    const c = HISTORIES[field];
    const h = state.songs[id][c.key];
    const shown = h.list[h.pos];
    const t = now();
    const list = [...h.list, { [field]: versionOf(field, state.songs[id][field]), by: null, t, id: versionId(h.list, t),
      from: shown.id, kind: 'found' }];
    return put(['songs', id, c.key], capHistory(field, { ...h, pos: list.length - 1, list }));
  }
  /** D55: an undo / redo: the song shows version `pos` again (no new version). @returns {string[]} the paths */
  function moveHistory(id, field, pos) {
    const c = HISTORIES[field];
    const h = state.songs[id][c.key];
    const value = h.list[pos][field];
    const paths = [put(['songs', id, field], field === 'chart' ? (value === null ? undefined : value) : value)];
    paths.push(put(['songs', id, c.key], { ...h, pos }));
    return paths;
  }

  const put = (segs, value) => {
    const sid = segs[0] === 'songs' && typeof segs[1] === 'string' ? segs[1] : null;
    if (sid) noteLayout(sid); // D23: the layout before the write (a Revert snapshot may be this one)
    state = setIn(state, segs, value === undefined ? undefined : deepFreeze(clone(value)));
    if (sid) noteLayout(sid);
    return segs.join('.');
  };

  // ---- D23 slot lineage (in memory, never persisted): which instrument sits where, so a Revert that writes an
  // earlier patch back takes the scenes' slot entries back with it. moveSlot / insertSlot / removeSlot re-point the
  // song's scene entries; Revert (perform.js / v6 / controller.revertSong) only writes `patch`, so without this a
  // reorder + Revert left every scene entry on the wrong instrument (removeSlot + Revert did the same before D23).
  // Each song gets one token per slot (positional writes keep the tokens; the slot ops permute them) and a short
  // history of the slots arrays it had, each with its tokens. A whole patch / slots write equal to a recorded layout
  // with other tokens is that layout coming back: its scenes are re-ordered by token in the same write.
  // (SLOT_HISTORY, slotLines… are declared with the store's state: put() runs during load)
  const freshTokens = (n) => Array.from({ length: n }, () => ++slotToken);
  /** Record the song's current slots array (once per array) with the tokens it has. */
  function noteLayout(id) {
    const s = state.songs && state.songs[id];
    if (!s) {
      slotLines.delete(id);
      return;
    }
    const slots = s.patch.slots;
    let line = slotLines.get(id);
    if (!line) slotLines.set(id, (line = { tokens: freshTokens(slots.length), seen: [], dropped: new Map() }));
    if (line.tokens.length !== slots.length) {
      // a positional count change (a whole slots / patch write, an import): keep the tokens by index
      line.tokens = line.tokens.length > slots.length ? line.tokens.slice(0, slots.length)
        : [...line.tokens, ...freshTokens(slots.length - line.tokens.length)];
    }
    const last = line.seen[line.seen.length - 1];
    if (last && last.slots === slots && last.tokens === line.tokens) return;
    line.seen.push({ slots, tokens: line.tokens, at: now() });
    if (line.seen.length > SLOT_HISTORY) evictLayout(line.seen);
  }
  /**
   * U-MOVE skeptic F1: one recorded layout goes when the history is full. Every slot write records one (a fader drag
   * ≈ 60/s, a learned CC sweep 128), so dropping the oldest lost the pre-move layout after a few seconds of dragging
   * and a Revert was positional again (scenes on the wrong instruments). Kept: the first and last layout of each
   * token run (right after / right before a re-order: what a Revert snapshot most often is) and the newest; of the
   * rest, the one that was current for the shortest time goes (a drag's in-between values), the oldest on a tie.
   */
  function evictLayout(seen) {
    let best = -1;
    let life = Infinity;
    for (let k = 1; k < seen.length - 1; k++) {
      if (seen[k - 1].tokens !== seen[k].tokens || seen[k + 1].tokens !== seen[k].tokens) continue; // a run's end
      const l = seen[k + 1].at - seen[k].at;
      if (l < life) {
        life = l;
        best = k;
      }
    }
    seen.splice(best < 0 ? 0 : best, 1);
  }
  /** The song's slot tokens now (recording its layout first). */
  function tokensOf(id) {
    noteLayout(id);
    const line = slotLines.get(id);
    return line ? line.tokens : [];
  }
  /**
   * The slot ops: song `id`'s slots were rearranged, `order[j]` = the old index of new slot j (-1 = a new slot);
   * `before` = tokensOf(id) taken before the put. Call after the put and before changed().
   */
  function retoken(id, before, order, droppedEntries = null) {
    const line = slotLines.get(id);
    if (!line) return;
    line.tokens = order.map((k) => (k >= 0 ? before[k] : ++slotToken));
    if (droppedEntries) {
      line.dropped.set(droppedEntries.token, droppedEntries.entries);
      if (line.dropped.size > SLOT_DROPPED) line.dropped.delete(line.dropped.keys().next().value);
    }
    line.seen[line.seen.length - 1] = { slots: state.songs[id].patch.slots, tokens: line.tokens, at: now() };
  }
  function emitSlotMap(id, order) {
    for (const fn of [...slotMapListeners]) {
      try {
        fn({ id, order: order.slice() });
      } catch (err) {
        warn(`slot-map listener failed: ${err && err.message}`);
      }
    }
  }
  /**
   * A whole slots array about to be written to song `id`: when it equals a layout the song had with other tokens,
   * the new order by token ({order: new index → current index or -1, tokens}); else null (a positional write).
   */
  function realignFor(id, slots) {
    const line = slotLines.get(id);
    if (!line || !Array.isArray(slots)) return null;
    for (let k = line.seen.length - 1; k >= 0; k--) {
      const e = line.seen[k];
      if (e.slots.length !== slots.length || !deepEqual(e.slots, slots)) continue;
      // skeptic F2: an earlier layout that is a prefix of this one (a Revert after an insert / Duplicate / add at the
      // end) is a re-order too: its scenes are cut to the restored slots, so a later add can't inherit a stale level
      const same = e.tokens.length === line.tokens.length && e.tokens.every((t, j) => t === line.tokens[j]);
      if (e.tokens === line.tokens || same) return null;
      return { tokens: e.tokens, order: e.tokens.map((t) => line.tokens.indexOf(t)) };
    }
    return null;
  }
  /**
   * D23: write song `id` with its slots in `order` (new index → old index; -1 = `fill`, a normalised Slot or null):
   * wheel / pedal / knob slot targets follow their slot, each scene's entries are re-ordered (`sceneFill(j, scene)`
   * for a new slot). One put, one changed(), then the slot-map listeners.
   */
  function rearrange(id, order, fill, sceneFill) {
    const s = state.songs[id];
    const next = clone(s);
    const slots = next.patch.slots;
    next.patch.slots = order.map((k) => (k >= 0 ? slots[k] : clone(fill)));
    const where = (t) => {
      const k = slotGainIndex(t);
      return k === null ? t : `slots.${order.indexOf(k)}.gain`; // every old slot is still there
    };
    for (const key of ['modWheel', 'expression', 'volume']) {
      if (isObj(next.patch[key])) next.patch[key].target = where(next.patch[key].target);
    }
    if (Array.isArray(next.scenes)) next.scenes = scenesBy(next.scenes, order, sceneFill);
    const before = tokensOf(id);
    const p = put(['songs', id], normalizeSong(next, id));
    retoken(id, before, order);
    changed([p]);
    emitSlotMap(id, order);
  }
  /** The song's scenes re-ordered by `order` (new index → old index, -1 = none), `fill(j)` for the -1 entries. */
  const scenesBy = (scenes, order, fill = () => null) => scenes.map((sc) => (isObj(sc) ? {
    ...sc, slots: order.map((k, j) => (k >= 0 ? (Array.isArray(sc.slots) ? sc.slots[k] ?? null : null) : fill(j, sc))),
  } : sc));

  // ---- validation of a single write
  function resolvePath(path) {
    if (typeof path !== 'string' || !path) return null;
    const cur = state.settings.currentSongId;
    let segs;
    if (isValidPath(path)) {
      if (!cur || !state.songs[cur]) return null;
      if (path.startsWith('drone.')) segs = ['songs', cur, 'drone', path.slice(6)];
      else if (path === 'master.volume') segs = ['songs', cur, 'patch', 'fx', 'master', 'volume'];
      else segs = ['songs', cur, 'patch', ...path.split('.')];
    } else if (path.startsWith('song.')) {
      if (!cur || !state.songs[cur]) return null;
      segs = ['songs', cur, ...path.slice(5).split('.')];
    } else if (/^slots\.\d+(\.|$)/.test(path)) {
      // current-song slot aliases: 'slots.<i>', 'slots.<i>.instrument', 'slots.<i>.muted', …
      if (!cur || !state.songs[cur]) return null;
      segs = ['songs', cur, 'patch', ...path.split('.')];
    } else segs = path.split('.');
    if (segs.some((sg) => !sg || isReservedKey(sg))) return null; // L2
    return segs;
  }

  /**
   * CAP (UI6-cship O1; DECISIONS D9 and the orchestrator's O4 note under D33): one size rule for every add, i.e.
   * addSong, duplicateSong, setChart, addPackSong and topUpPacks. An add that leaves the library at `size` characters
   * goes through up to LIBRARY_RESTORE_MAX_CHARS: past LIBRARY_MAX_CHARS it is an ordinary save under D9, so the save
   * warns (checkSize's 'library-size'). Past the restore cap (1.25×) it is refused and writes nothing, and this
   * 'library-full' notice says so (the controller toasts it), so the library's own backup always stays restorable.
   * (The first cuts refused a chart, a Song bank add and a pack top-up past 2 MB, which contradicted D9.)
   * @param {number} size the library's JSON length after the add
   * @param {string} what the message's start: what was not written
   * @returns {string|null} the notice's message when refused; null when the add fits
   */
  function restoreCapRefusal(size, what) {
    if (size <= LIBRARY_RESTORE_MAX_CHARS) return null;
    const mb = (n) => (n / 1e6).toFixed(1);
    // D55 review B1: the history goes first when that makes room (roomFor); re-review R2-S2: when it can't, it stays
    const message = `${what}: the library would be ${mb(size)} MB, and a backup over `
      + `${mb(LIBRARY_RESTORE_MAX_CHARS)} MB cannot be restored. Remove songs, charts or long notes you no longer `
      + 'need first.';
    notice({ type: 'library-full', chars: size, cap: LIBRARY_RESTORE_MAX_CHARS, message });
    return message;
  }

  /**
   * Chart view (D7): the library's JSON length once `chart` is stored on song `id` (it replaces the old one). Only
   * chart writes pay for the JSON size. CAP: refused past LIBRARY_RESTORE_MAX_CHARS (restoreCapRefusal).
   * @returns {number}
   */
  function chartLibrarySize(id, chart) {
    const song = state.songs[id];
    const old = song && song.chart;
    const next = JSON.stringify(chart).length;
    // D55: the chart is also recorded in the song's history (the first time with the one before), which keeps at
    // most CHART_HISTORY_MAX_CHARS, the newest always (an over-estimate by an entry's few keys refuses a hair early)
    const hist = song && song.chartHistory ? historyChars(song.chartHistory) : 0;
    const grow = next + HISTORY_ENTRY_SLACK + (!hist && old ? JSON.stringify(old).length + HISTORY_ENTRY_SLACK : 0);
    const after = Math.min(hist + grow, Math.max(CHART_HISTORY_MAX_CHARS + 64, grow));
    return JSON.stringify(state).length - (old ? JSON.stringify(old).length : 0) + next + (after - hist);
  }

  /**
   * C-SHIP (chart-view review O4): would adding `song` (a new id) take the library past LIBRARY_RESTORE_MAX_CHARS?
   * A 64 KB chart duplicated 29 times passed the 2 MB cap unchecked. The rule is restoreCapRefusal's (CAP). The 64
   * characters stand for the id in songOrder and a setlist.
   * @param {object} song
   * @returns {boolean} true = refused (notice sent, nothing written)
   */
  function songOverflows(song) {
    const grow = JSON.stringify(song).length + 64;
    return roomFor(() => JSON.stringify(state).length + grow, `“${song.name}” was not added`) !== null; // B1
  }

  /** @returns {{segs:string[], value:*}|null} */
  function validate(segs, value) {
    const [root, id, field, ...rest] = segs;
    if (root === 'songs') {
      const song = state.songs[id];
      if (!song) return null;
      if (segs.length === 2) {
        const n = normalizeSong(value, id);
        return n ? { segs, value: n } : null;
      }
      if (field === 'id') return null;
      if (field === 'patch') return validatePatch(segs, song, rest, value);
      if (field === 'drone') {
        if (rest.length === 0) return { segs, value: normalizeDrone(value) };
        const k = rest[0];
        if (rest.length > 1) return null;
        if (k === 'mode') return DRONE_MODES.includes(value) ? { segs, value } : null;
        if (k === 'output') { // OUT (D42): 2..8; null / 1 = Main = absent; anything else is refused
          const o = validOutputPair(value);
          return o === undefined ? null : { segs, value: o === null ? undefined : o };
        }
        if (k === 'instrument') { // DRONEPAD (D62): a sampler / synth ref; null = the synth drone = absent
          if (value === null || value === undefined) return { segs, value: undefined };
          const r = droneInstrument(value);
          return r ? { segs, value: r } : null;
        }
        if (k === 'padSpeed') { // DRONESPEED (D63): a number, clamped; null / 1 = absent; anything else is refused
          const v = dronePadSpeed(value);
          if (v === undefined) return null;
          return { segs, value: v === null ? undefined : v };
        }
        if (['chordFollow', 'continueAcrossSongs', 'minorUsesRelativeMajorFile'].includes(k)) return typeof value === 'boolean' ? { segs, value } : null;
        if (isValidPath(`drone.${k}`)) {
          const v = strictParam(`drone.${k}`, value);
          return v === INVALID ? null : { segs, value: v };
        }
        return { segs, value: clone(value) };
      }
      // v11-scenes: the scenes list is written whole (shared/scenes.js); null / [] removes the field
      if (field === 'scenes') {
        if (rest.length) return null;
        if (value !== null && value !== undefined && !Array.isArray(value)) return null;
        return { segs, value: normalizeScenes(value, song.patch.slots.length) }; // UIA: one entry per slot
      }
      // SNAPTIME (D98): written whole, like the scenes it belongs to; null / [] / all at once removes the field
      if (field === 'snapIn') {
        if (rest.length) return null;
        if (value !== null && value !== undefined && !Array.isArray(value)) return null;
        return { segs, value: comeInsFrom(value, Array.isArray(song.scenes) ? song.scenes.length : 0) };
      }
      // Chart view (D7): written whole (store.setChart says why a write is refused); null / undefined removes it
      if (field === 'chart') {
        if (rest.length) return null;
        if (value === null || value === undefined) return { segs, value: undefined };
        const chart = normalizeChart(value);
        // CAP: past the restore cap a raw write is refused (setChart checks first and says so); B1: once the history
        // that could go has gone
        if (!chart || roomFor(() => chartLibrarySize(id, chart), `The chart for “${song.name}” was not saved`,
          { id, key: 'chartHistory', ids: [] })) return null;
        return { segs, value: chart };
      }
      // D55: a history is written whole and cleaned (store.set records versions itself; this is a restore / import)
      if (field === 'chartHistory' || field === 'notesHistory') {
        if (rest.length) return null;
        if (value === null || value === undefined) return { segs, value: undefined };
        const hist = normalizeHistory(value, field === 'chartHistory' ? 'chart' : 'notes');
        return hist ? { segs, value: hist } : null;
      }
      // SONGMAKE: the mark is only ever taken off here (putPluginSong writes it)
      if (field === 'plugin' || field === 'pluginMade') {
        return rest.length || (value !== null && value !== undefined) ? null : { segs, value: undefined };
      }
      if (rest.length) return { segs, value: clone(value) }; // unknown nested fields
      switch (field) {
        case 'playIn':
        case 'hearIn': {
          const v = pc(value, INVALID);
          return v === INVALID ? null : { segs, value: v };
        }
        case 'transposeOctave':
          return { segs, value: int(value, -1, 1, 0) };
        case 'minor':
          return typeof value === 'boolean' ? { segs, value } : null;
        case 'tempo':
          return value === null ? { segs, value } : Number.isFinite(Number(value)) ? { segs, value: num(value, 30, 300, null) } : null;
        case 'timeSig': {
          // v11-metronome: null / undefined removes it (4/4); an unknown signature is refused
          if (value === null || value === undefined) return { segs, value: undefined };
          const v = validTimeSig(value);
          return v === undefined ? null : { segs, value: v };
        }
        case 'name':
          return typeof value === 'string' ? { segs, value: value.slice(0, 120) } : null;
        case 'notes':
          return typeof value === 'string' ? { segs, value: value.slice(0, 10000) } : null;
        default:
          return { segs, value: clone(value) };
      }
    }
    if (root === 'setlists') {
      const sl = state.setlists[id];
      if (!sl) return null;
      if (segs.length === 2) {
        const n = normalizeSetlist(value, id, state.songs);
        return n ? { segs, value: n } : null;
      }
      if (field === 'id') return null;
      if (field === 'name') return typeof value === 'string' && rest.length === 0 ? { segs, value: value.slice(0, 120) } : null;
      if (field === 'songIds') {
        if (rest.length || !Array.isArray(value)) return null;
        return { segs, value: value.filter((s) => typeof s === 'string' && state.songs[s] && !isTrialId(s)) };
      }
      if (field === 'padFade') return rest.length ? null : { segs, value: padFadeOf({ padFade: value }) || undefined };
      if (field === 'skip') return null; // NEXTSONG: setSkip
      if (field === 'keys') { // SETS (D102): written whole (place-keys.js withPlaceKey); null / [] = absent
        if (rest.length || (value !== null && value !== undefined && !Array.isArray(value))) return null;
        const keys = placeKeysOf({ songIds: sl.songIds, keys: value });
        return { segs, value: keys.length ? keys : undefined };
      }
      return { segs, value: clone(value) };
    }
    if (root === 'settings') {
      if (segs.length === 1) return null;
      const k = segs[1];
      if (k === 'libraryKey') return null; // SETS (D102): the store's own
      if (segs.length > 2) {
        if (k === 'midiLearn') {
          const next = { ...state.settings.midiLearn };
          const cid = segs.slice(2).join('.');
          if (value === null || value === undefined) delete next[cid];
          else next[cid] = value;
          return { segs: ['settings', 'midiLearn'], value: normalizeMidiLearn(next) };
        }
        // keyboards: device names may contain dots, so only the whole map is a path (store.setKeyboard)
        const whole = k === 'theme' || k === 'audioSleepSec' || k === 'hotkeys' || k === 'updateCheck'
          || k === 'keyboards' || k === 'click' || k === 'midiClockOut' || k === 'dynamicRange'
          || k === 'droneFreeze' || k === 'chartView' || k === 'uiV6' || k === 'escPanics' || k === 'cvd'
          || k === 'recordParts' || k === 'audioUnits'
          || k === 'outputNames' || k === 'outputComp' || k === 'surround' || k === 'favoriteInstruments'
          || k === 'programChangeChannel' || k === 'touchCurves'
          || k === 'programChangeAction' || k === 'songTapAction' || k === 'pressGuard' || hasOwn(SOUND_2_CHOICES, k);
        return hasOwn(SETTINGS_VALIDATORS, k) || whole ? null : { segs, value: clone(value) };
      }
      // themes-setup: an unknown theme id is stored as the default (never an error, never a dead id)
      if (k === 'theme') return { segs, value: isThemeId(value) ? value : DEFAULT_THEME_ID };
      if (k === 'keyboards') {
        if (value === null || value === undefined) return { segs, value: undefined };
        if (!isObj(value)) return null;
        const kb = normalizeKeyboards(value);
        return { segs, value: Object.keys(kb).length ? kb : undefined }; // v11-touch: empty = absent
      }
      // TOUCH2 (D48): the curve library is set whole (normalizeLibrary: bad entries dropped); empty = absent
      if (k === 'touchCurves') {
        if (value === null || value === undefined) return { segs, value: undefined };
        if (!Array.isArray(value)) return null;
        const lib = normalizeLibrary(value);
        return { segs, value: lib.length ? lib : undefined };
      }
      if (k === 'audioSleepSec') {
        const v = validAudioSleepSec(value); // lowres2: a number, rounded and clamped; anything else is refused
        return v === null ? null : { segs, value: v };
      }
      // v11-electron: settings.hotkeys is set whole (normalised: every action, canonical accelerators);
      // settings.updateCheck is a boolean
      if (k === 'hotkeys') {
        const v = normalizeHotkeys(value);
        return v === null ? null : { segs, value: v };
      }
      if (k === 'updateCheck') return typeof value === 'boolean' ? { segs, value } : null;
      // MENU900: the starred instruments, set whole; a bad entry or one past the cap refuses the write (R2-N1, R2-N2:
      // store.set false, so the view can say so); duplicates fold; empty = absent
      if (k === 'favoriteInstruments') {
        if (value === null || value === undefined) return { segs, value: undefined };
        const f = normalizeFavoriteInstruments(value, { strict: true });
        if (!f) return null;
        return { segs, value: f.length ? f : undefined };
      }
      // C-SHIP (D33): chord charts are on unless switched off: false = off; true / null = absent (on)
      if (k === 'chartView') {
        if (value === null || value === undefined || value === true) return { segs, value: undefined };
        return value === false ? { segs, value } : null;
      }
      // UI v6 (D22, hidden), "Esc always panics" (D24.7), recordParts (D78): true = on; false / null = absent (off)
      if (k === 'uiV6' || k === 'escPanics' || k === 'recordParts') {
        if (value === null || value === undefined || value === false) return { segs, value: undefined };
        return value === true ? { segs, value } : null;
      }
      // D32 (U-CVD): 'rg' | 'by'; null / false / 'off' = absent (Off); anything else is refused
      if (k === 'cvd') {
        const off = value === null || value === undefined || value === false || value === 'off';
        if (off) return { segs, value: undefined };
        return CVD_TYPES.includes(value) ? { segs, value } : null;
      }
      if (k === 'audioUnits') return { segs, value: value === true ? true : undefined }; // AUHOST (D90): absent = off
      if (k === 'droneFreeze') { // UIB (D5): a boolean; null = back to the default (absent = on)
        if (value === null || value === undefined) return { segs, value: undefined };
        return typeof value === 'boolean' ? { segs, value } : null;
      }
      // Lane S: a channel 0..15 / 'cue' | 'switch'; null = absent (any channel / the action programChangeOf reads)
      if (k === 'programChangeChannel') {
        if (value === null || value === undefined) return { segs, value: undefined };
        const v = validPcChannel(value);
        return v === undefined ? null : { segs, value: v };
      }
      if (k === 'programChangeAction') {
        if (value === null || value === undefined) return { segs, value: undefined };
        return PC_ACTIONS.includes(value) ? { segs, value } : null;
      }
      // TAPGO: 'switch' is stored; 'cue' / null = absent (the default, D6); anything else is refused
      if (k === 'songTapAction') {
        if (value === null || value === undefined || value === SONG_TAP_DEFAULT) return { segs, value: undefined };
        return SONG_TAP_ACTIONS.includes(value) ? { segs, value } : null;
      }
      if (k === 'pressGuard') return { segs, value: value === false ? false : undefined }; // NEXTSONG: on = absent
      if (k === 'dynamicRange') {
        if (value === null || value === undefined) return { segs, value: undefined };
        const v = validDynRange(value); // a number, clamped to 1..6 (TOUCH, D43); 1 = absent (today's sound)
        return v === null ? null : { segs, value: v === 1 ? undefined : v };
      }
      // v11-metronome: settings.click is set whole (normalised; empty = absent); midiClockOut is a name or null (off)
      if (k === 'click') {
        if (value === null || value === undefined) return { segs, value: undefined };
        const c = normalizeClick(value);
        if (!c) return null;
        return { segs, value: Object.keys(c).length ? c : undefined };
      }
      // OUT (D42): settings.outputNames is set whole (store.setOutputName); device ids may contain dots
      if (k === 'outputNames') {
        if (value === null || value === undefined) return { segs, value: undefined };
        const n = normalizeOutputNames(value);
        if (!n) return null;
        return { segs, value: Object.keys(n).length ? n : undefined };
      }
      if (k === 'outputComp') { // OUTCOMP (D101): set whole too (store.setOutputComp)
        if (value === null || value === undefined) return { segs, value: undefined };
        const n = normalizeOutputComp(value);
        if (!n) return null;
        return { segs, value: Object.keys(n).length ? n : undefined };
      }
      if (k === 'surround') { // SURROUND (D75): set whole too (store.setSurround)
        if (value === null || value === undefined) return { segs, value: undefined };
        const n = normalizeSurround(value);
        if (!n) return null;
        return { segs, value: Object.keys(n).length ? n : undefined };
      }
      if (k === 'midiClockOut') {
        if (value === null || value === undefined) return { segs, value: undefined };
        const v = validMidiClockOut(value);
        return v === undefined ? null : { segs, value: v };
      }
      // 2.0 Sound (D1, D2, D4): one of the listed choices (kept as set, the default included); null = back to the
      // default (absent); anything else is refused
      if (hasOwn(SOUND_2_CHOICES, k)) {
        if (value === null || value === undefined) return { segs, value: undefined };
        const v = validSound2(k, value);
        return v === undefined ? null : { segs, value: v };
      }
      const fn = hasOwn(SETTINGS_VALIDATORS, k) ? SETTINGS_VALIDATORS[k] : null;
      if (!fn) return { segs, value: clone(value) }; // unknown settings are allowed (preserved)
      const v = fn(value);
      if (v === INVALID) return null;
      if (k === 'currentSongId' && v !== null && !state.songs[v]) return null;
      if (k === 'currentSetlistId' && v !== null && !state.setlists[v]) return null;
      if (k === 'menuBarSetlistId' && v !== null && !state.setlists[v]) return null; // menubar-A
      return { segs, value: v };
    }
    if ((root === 'songOrder' || root === 'setlistOrder') && segs.length === 1) {
      if (!Array.isArray(value)) return null;
      const map = root === 'songOrder' ? state.songs : state.setlists;
      const ok = (s) => typeof s === 'string' && map[s] && !isTrialId(s); // U7a: a trial song is not in the library
      const seen = new Set(value.filter(ok));
      return { segs, value: [...seen, ...Object.keys(map).filter((s) => ok(s) && !seen.has(s))] };
    }
    if (root === 'meta') return { segs, value: clone(value) };
    return null;
  }

  function validatePatch(segs, song, rest, value) {
    if (rest.length === 0) return { segs, value: normalizePatch(value) };
    const [k, a, b, ...more] = rest;
    if (k === 'slots') {
      // UIA: a whole slots array sets the slot count too (1..MAX_SLOTS); when the count changes the whole patch is
      // written, so wheel targets past the new count go back to their default
      if (rest.length === 1) {
        if (!Array.isArray(value)) return null;
        const next = normalizePatch({ ...song.patch, slots: value });
        if (next.slots.length === song.patch.slots.length) return { segs, value: next.slots };
        return { segs: segs.slice(0, -1), value: next };
      }
      const i = Number(a);
      // UIA: only the song's own slots (addSlot / removeSlot change how many it has)
      if (!Number.isInteger(i) || i < 0 || i >= song.patch.slots.length || String(i) !== a) return null;
      if (rest.length === 2) return { segs, value: value === null ? null : normalizeSlot(value, i) ?? INVALID };
      const slot = song.patch.slots[i];
      if (!slot) return null;
      if (b === 'instrument') {
        const ref = more.length === 0 ? value : { ...slot.instrument, [more[0]]: value };
        if (!isInstrumentRef(ref)) return null;
        const sameInst = ref.type === slot.instrument.type && ref.id === slot.instrument.id;
        const { knob, ...rest } = slot; // KNOB (D109): another sound starts as it is
        const nextSlot = normalizeSlot({ ...rest, instrument: ref, params: sameInst ? slot.params : {},
          ...(sameInst && knob !== undefined ? { knob } : {}) }, i);
        return { segs: segs.slice(0, 5), value: nextSlot };
      }
      if (b === 'params') {
        if (more.length === 0) return { segs, value: cleanInstrumentParams(value) };
        if (more.length > 1) return null;
        const p = `slots.${i}.params.${more[0]}`;
        if (!isValidPath(p)) return null;
        if (value === undefined) return { segs, value: undefined };
        const v = strictParam(p, value);
        return v === INVALID ? null : { segs, value: v };
      }
      if (more.length === 0 && (b === 'gain' || b === 'muted' || b === 'mutedGain' || b === 'gainBeforeMute')) {
        const r = muteWrite(slot, i, b, value);
        if (r === INVALID) return null;
        if (r !== null) return { segs: segs.slice(0, 5), value: r };
      }
      if ((b === 'keyboard' || b === 'channel' || b === 'fixedVelocity') && more.length === 0) {
        // KBD (D42): a name / 1..16; null, '' (and channel 0) = Any = absent; anything else is refused.
        // TOUCH2 (D48): fixedVelocity 1..127; null (and 100, the default) = absent
        const v = b === 'keyboard' ? validLayerKeyboard(value) : b === 'channel' ? validLayerChannel(value)
          : validLayerFixed(value);
        return v === undefined ? null : { segs, value: v === null ? undefined : v };
      }
      if (b === 'midiOut') { // MIDIOUT (D103): set whole
        const m = more.length ? undefined : validMidiOut(value);
        return m === undefined ? null : { segs, value: m === null ? undefined : m };
      }
      if (b === 'output' && more.length === 0) { // OUT (D42): 2..8; null / 1 = Main = absent; else refused
        const o = validOutputPair(value);
        return o === undefined ? null : { segs, value: o === null ? undefined : o };
      }
      if (b === 'sends' && more.length === 0 && rest.length === 3) return isObj(value) ? { segs, value: normalizeSlot({ ...slot, sends: value }, i).sends } : null;
      const p = `slots.${i}.${[b, ...more].join('.')}`;
      if (isValidPath(p)) {
        const v = strictParam(p, value);
        return v === INVALID ? null : { segs, value: v };
      }
      if (SLOT_LEAVES.includes(b)) return null;
      return { segs, value: clone(value) };
    }
    if (k === 'fx') {
      if (rest.length === 1) return { segs, value: normalizeFx(value) };
      if (rest.length === 2) return isObj(value) ? { segs, value: normalizeFx({ ...song.patch.fx, [a]: value })[a] } : null;
      const p = a === 'master' ? `master.${b}` : `fx.${a}.${b}`;
      if (rest.length === 3 && isValidPath(p)) {
        const v = strictParam(p, value);
        return v === INVALID ? null : { segs, value: v };
      }
      return isValidPath(p) ? null : { segs, value: clone(value) };
    }
    const n = song.patch.slots.length; // UIA: the targets this song has (isWheelTarget)
    if (k === 'modWheel' || k === 'expression') {
      if (rest.length === 1) return { segs, value: normalizeWheel(value, defaultRouting()[k].target, n) };
      if (a === 'target') return isWheelTarget(value, n) ? { segs, value } : null;
      if (a === 'min' || a === 'max') return finite(value) ? { segs, value: num(value, 0, 1, 0) } : null;
      if (a === 'curve' && rest.length === 2) {
        // v11-touch: 'linear' is the default, so it is stored as absent
        if (value === null || value === undefined || value === 'linear') return { segs, value: undefined };
        return PEDAL_CURVES.includes(value) ? { segs, value } : null;
      }
      return { segs, value: clone(value) };
    }
    if (k === 'volume') {
      if (rest.length === 1) return isObj(value) && isWheelTarget(value.target, n) ? { segs, value: { ...value } } : null;
      if (a === 'target') return isWheelTarget(value, n) ? { segs, value } : null;
      return { segs, value: clone(value) };
    }
    if (k === 'bend') {
      if (rest.length === 1) return { segs, value: normalizePatch({ bend: value }).bend };
      if (a === 'mode') return BEND_MODES.includes(value) ? { segs, value } : null;
      if (a === 'range') return finite(value) ? { segs, value: int(value, 0, 24, 2) } : null;
      return { segs, value: clone(value) };
    }
    if (k === 'swell') {
      if (rest.length === 1) return { segs, value: normalizePatch({ swell: value }).swell };
      if (a === 'seconds') return finite(value) ? { segs, value: num(value, 1, 60, 8) } : null;
      if (a === 'pedal' && rest.length === 2) {
        // v11-touch: off is stored as absent
        if (value === null || value === undefined || value === false) return { segs, value: undefined };
        return value === true ? { segs, value } : null;
      }
      return { segs, value: clone(value) };
    }
    return { segs, value: clone(value) };
  }

  /**
   * Slot mute bookkeeping for writes to gain / muted / mutedGain / gainBeforeMute.
   * @returns {object|null|typeof INVALID} a whole new slot, null = plain leaf write, INVALID = reject
   */
  function muteWrite(slot, i, field, value) {
    const strip = (o) => {
      const c = { ...o };
      delete c.muted;
      delete c.gainBeforeMute;
      delete c.mutedGain;
      return c;
    };
    const hasBefore = finite(slot.gainBeforeMute) || finite(slot.mutedGain);
    const before = finite(slot.gainBeforeMute) ? slot.gainBeforeMute : finite(slot.mutedGain) ? slot.mutedGain : null;
    if (field === 'gain') {
      const v = strictParam(`slots.${i}.gain`, value);
      if (v === INVALID) return INVALID;
      if (slot.muted) return v > 0 ? { ...strip(slot), gain: v } : null;
      if (hasBefore) return v === 0 ? { ...slot, gain: 0, muted: true, gainBeforeMute: before, mutedGain: before } : { ...strip(slot), gain: v };
      return null;
    }
    if (field === 'muted') {
      if (typeof value !== 'boolean') return INVALID;
      if (value) {
        if (slot.muted) return slot;
        const b = slot.gain > 0 ? slot.gain : before > 0 ? before : 0.8;
        return { ...slot, gain: 0, muted: true, gainBeforeMute: b, mutedGain: b };
      }
      if (!slot.muted) return strip(slot);
      return { ...strip(slot), gain: before > 0 ? before : 0.8 };
    }
    // mutedGain / gainBeforeMute (ui-core compat)
    if (value === undefined || value === null) return strip(slot);
    if (!finite(value) || value < 0) return INVALID;
    const b = Math.min(2, value);
    if (slot.gain === 0) return { ...slot, muted: true, gainBeforeMute: b, mutedGain: b };
    return { ...strip(slot), gainBeforeMute: b, mutedGain: b }; // transitional: gain 0 follows
  }

  /**
   * A library seeded by an older factory version gets the factory songs added since (FACTORY_SINCE), appended to the
   * library (not to any setlist), once: meta.factoryVersion is raised even when nothing is added. Songs whose
   * factoryId is already in the library are skipped. @returns {string[]} new song ids
   */
  function topUpFactory(presets) {
    const have = Number.isFinite(state.meta.factoryVersion) ? state.meta.factoryVersion : 1;
    if (have >= FACTORY_VERSION) return [];
    const known = new Set(Object.values(state.songs).map((s) => s.factoryId).filter(Boolean));
    const ids = [];
    const paths = [];
    for (const p of presets) {
      const fid = p.factoryId || p.id;
      const since = FACTORY_SINCE[fid];
      if (!since || since <= have || known.has(fid)) continue;
      const id = idGen('song');
      paths.push(put(['songs', id], normalizeSong({ ...clone(p), factoryId: fid }, id)));
      ids.push(id);
    }
    if (ids.length) paths.push(put(['songOrder'], [...state.songOrder, ...ids]));
    paths.push(put(['meta', 'factoryVersion'], FACTORY_VERSION));
    changed(paths, { seed: true });
    return ids;
  }

  // ---- patch packs (O-AW-PP)
  const packRecords = () => (isObj(state.meta.packSongs) ? state.meta.packSongs : {});
  /**
   * A pack entry's song, normalised exactly as importJSON reads a song file: the entry's `schema` decides the slot
   * count (none = a 1.x song, 4 slots). @throws {FutureSchemaError} @returns {object|null}
   */
  function packSongOf(e, id) {
    const sch = typeof e.schema === 'number' ? { schema: e.schema } : {};
    const src = clone(e.song);
    if (typeof src.name !== 'string' && e.bank && typeof e.bank.title === 'string') src.name = e.bank.title;
    const lib = migrate({ ...sch, songs: [{ ...src, id: 'pack0' }] });
    const s = lib.songs[lib.songOrder[0]];
    return s ? normalizeSong(withoutHistory({ ...s }), id) : null; // D55 review S7: a pack song has no history here
  }
  const skipLine = (e, why) => `${(e && typeof e.packId === 'string' && e.packId) || '(unknown pack song)'}: ${why}`;
  function tryPackSong(e, id, res) {
    try {
      const s = packSongOf(e, id);
      if (!s) res.skipped.push(skipLine(e, 'no song in it; skipped'));
      return s;
    } catch (err) {
      const why = err instanceof FutureSchemaError
        ? 'made by a newer version of Worship Rig; skipped'
        : 'not a Worship Rig song; skipped';
      res.skipped.push(skipLine(e, why));
      return null;
    }
  }

  // ---- navigation helpers
  function navList(s = state) {
    const sl = s.settings.currentSetlistId ? s.setlists[s.settings.currentSetlistId] : null;
    if (sl && sl.songIds.length) return { ids: sl.songIds, setlist: true };
    return { ids: s.songOrder, setlist: false };
  }
  function currentIndex(s = state) {
    const { ids } = navList(s);
    const cur = s.settings.currentSongId;
    const pos = s.settings.setlistIndex;
    if (s.settings.setlistGap) return -1;
    if (Number.isInteger(pos) && pos >= 0 && ids[pos] === cur) return pos;
    return ids.indexOf(cur);
  }
  /** Nav position incl. the "gap" state (current entry removed: prev = pos−1, next = pos). */
  function navState(s = state) {
    const { ids, setlist } = navList(s);
    const st = s.settings;
    const gap = !!st.setlistGap && Number.isInteger(st.setlistIndex) && st.setlistIndex >= 0;
    return { ids, listId: setlist ? st.currentSetlistId : null, pos: gap ? st.setlistIndex : currentIndex(s), gap };
  }
  function putPos(pos, gap = false) {
    const out = [];
    if (state.settings.setlistIndex !== pos) out.push(put(['settings', 'setlistIndex'], pos));
    if (!!state.settings.setlistGap !== !!gap) out.push(put(['settings', 'setlistGap'], !!gap));
    return out;
  }
  // UI6-U7a skeptic F1: while a trial song is selected, the selection it replaced (trialNav: what persisted() saves
  // and Back returns to) is what a list edit repositions (M4), as it would the selection itself. Before this, an
  // entry removed / moved / inserted before it during a trial left trialNav's setlistIndex on another entry (saved
  // so; Back landed there, or on the first copy of a reprise). The trial song's own position stays -1 (in no list).
  const trialSelected = () => trialNav !== null && isTrialId(state.settings.currentSongId);
  /** The state with the replaced selection in place of a selected trial song's (nav bookkeeping only). */
  function navBase() {
    if (!trialSelected()) return state;
    const t = trialNav;
    return { ...state, settings: { ...state.settings, currentSongId: t.currentSongId, setlistIndex: t.setlistIndex,
      setlistGap: t.setlistGap } };
  }
  /** putPos for the selection a list edit follows: trialNav's while a trial song is selected (no state path). */
  function putNavPos(pos, gap = false) {
    if (!trialSelected()) return putPos(pos, gap);
    if (trialNav.setlistIndex !== pos) trialNav.setlistIndex = pos;
    if (!!trialNav.setlistGap !== !!gap) trialNav.setlistGap = !!gap;
    return [];
  }
  /**
   * M4: keep settings.setlistIndex pointing at the same entry after an edit of `editedListId` (null = library order).
   * `before` = navState(navBase()) before the edit; fn(pos, gap) → {pos, gap}. Call after the list was put().
   */
  function reposition(before, editedListId, fn) {
    const after = navState(navBase());
    if (after.listId !== before.listId) return putNavPos(-1, false); // nav switched library ↔ setlist: indexOf
    if (editedListId !== before.listId) return [];
    if (before.pos < 0) return before.gap ? [] : putNavPos(-1, false);
    const r = fn(before.pos, before.gap);
    return putNavPos(r.pos, r.gap);
  }
  /**
   * NEXTSONG (D91): write a setlist's songs; its skipped places follow the songs, as Perform's position does.
   * @param {string} slId
   * @param {string[]} ids
   * @param {((pos:number, gap:boolean) => {pos:number, gap:boolean})|null} fn  null = the list is another one: none
   * @returns {string[]} changed paths
   */
  function putSongs(slId, ids, fn) {
    const was = skipOf(state.setlists[slId]);
    const had = 'skip' in state.setlists[slId];
    const keys = placeKeysOf(state.setlists[slId]); // SETS (D102): the places' keys too
    const hadKeys = 'keys' in state.setlists[slId];
    const paths = [put(['setlists', slId, 'songIds'], ids)];
    if (hadKeys) {
      const moved = fn ? keys.map((k) => ({ k, r: fn(k.at, false) })).filter((x) => !x.r.gap)
        .map((x) => ({ ...x.k, at: x.r.pos })) : [];
      const now = placeKeysOf({ songIds: ids, keys: moved });
      paths.push(put(['setlists', slId, 'keys'], now.length ? now : undefined));
    }
    if (!had) return paths;
    const now = fn ? was.map((i) => fn(i, false)).filter((r) => !r.gap).map((r) => r.pos).sort((a, b) => a - b) : [];
    paths.push(put(['setlists', slId, 'skip'], now.length ? now : undefined));
    return paths;
  }
  // ---- SETS (D102): a place's own key. While that place plays its key is on the song itself (every reader has the key
  // you hear) and settings.libraryKey keeps the song's own, which comes back with the next selection.
  const lentKey = () => state.settings.libraryKey || null;
  function putSongKey(id, k) {
    return KEY_FIELDS.filter((f) => state.songs[id] && (state.songs[id][f] || 0) !== k[f])
      .map((f) => put(['songs', id, f], k[f]));
  }
  /** The song has its library key again. @returns {string[]} changed paths */
  function giveKeyBack() {
    const own = lentKey();
    return own ? [put(['settings', 'libraryKey'], undefined), ...putSongKey(own.id, own)] : [];
  }
  /** The setlist place that plays, or null (the library list, a trial song, an entry taken out of the set). */
  function playingPlace() {
    const { listId, pos, gap } = navState();
    return listId && pos >= 0 && !gap && !trialSelected() ? { slId: listId, at: pos } : null;
  }
  /** Put the playing place's key on its song, or take it off again. @returns {string[]} changed paths */
  function syncPlaceKey() {
    const id = state.settings.currentSongId;
    const pl = playingPlace();
    const k = pl ? placeKeyOf(state.setlists[pl.slId], pl.at) : null;
    const paths = lentKey() && (lentKey().id !== id || !k) ? giveKeyBack() : [];
    if (!k || !state.songs[id]) return paths;
    if (!lentKey()) paths.push(put(['settings', 'libraryKey'], { id, ...keyFieldsOf(state.songs[id]) }));
    return [...paths, ...putSongKey(id, k)];
  }
  /** A key written to the song while a place's key is on it belongs to that place (none any more: to the song). */
  function keepPlaceKey() {
    const id = lentKey().id;
    const pl = playingPlace();
    const sl = pl && state.setlists[pl.slId];
    if (!sl || !placeKeyOf(sl, pl.at)) return [put(['settings', 'libraryKey'], { id, ...keyFieldsOf(state.songs[id]) })];
    return [put(['setlists', pl.slId, 'keys'], withPlaceKey(sl, pl.at, state.songs[id]))];
  }

  const insertAtPos = (at) => (pos, gap) => ({ pos: (gap ? at < pos : at <= pos) ? pos + 1 : pos, gap });
  const removeAtPos = (idx) => (pos, gap) => {
    if (idx < pos) return { pos: pos - 1, gap };
    if (idx === pos && !gap) return { pos: idx, gap: true };
    return { pos, gap };
  };
  const moveAtPos = (from, at) => (pos, gap) => {
    if (from === pos && !gap) return { pos: at, gap };
    const j = from === pos ? pos : pos > from ? pos - 1 : pos;
    return { pos: j >= at ? j + 1 : j, gap };
  };

  const api = {
    /** @returns {object} current (frozen) state */
    get: () => state,
    /**
     * Load/persist status: {status:'ok'|'fresh'|'corrupt'|'future-schema', backupKey, backupError, lastSavedAt,
     * persistError, persistFailures, readOnly, readOnlyReason}
     */
    /**
     * Incremented each time the whole library is replaced (importJSON {replace:true}, reload()), before subscribers
     * are notified. Songs keep their ids across such a swap; this tells them apart from edits (round2-shell #3).
     */
    get generation() {
      return generation;
    },
    /**
     * True for a factory seed nobody has changed (round2-shell #2: meta.edited === false). Such a library is not
     * worth a disk backup, and a backup of it must never be offered as "a newer library" (M5).
     */
    get pristine() {
      return state.meta.edited === false;
    },
    get loadInfo() {
      return { ...info, readOnly: readOnlyReason !== null, readOnlyReason };
    },
    /** @param {(info:object) => void} fn called when loadInfo changes (save failed/recovered, read-only) @returns unsubscribe */
    onInfo(fn) {
      infoListeners.add(fn);
      return () => infoListeners.delete(fn);
    },
    /**
     * D8/D9: things the user should be told, `{type, message, …}`: 'library-size' (a save past LIBRARY_MAX_CHARS,
     * D9), 'library-full' (an add refused past LIBRARY_RESTORE_MAX_CHARS, CAP), 'kept-removed' (storage was full and
     * superseded kept copies were removed, D8). Notices from before the
     * first subscriber (load time) are delivered to it. The controller toasts `message`.
     * @param {(n:{type:string, message:string}) => void} fn @returns {() => void} unsubscribe
     */
    onNotice(fn) {
      noticeListeners.add(fn);
      for (const n of notices.splice(0)) {
        try {
          fn(n);
        } catch (err) {
          warn(`notice listener failed: ${err && err.message}`);
        }
      }
      return () => noticeListeners.delete(fn);
    },
    /**
     * D8: the previous libraries this browser profile keeps, newest first: kept copies (1.x text kept at an upgrade,
     * a 2.0 library set aside by 1.x or here, the library a restore replaced) and 1.1.1's separate 1.x library.
     * @returns {{key:string, kind:'migration'|'downgrade'|'restore'|'separate', savedAt:number|null, schema:number,
     *   version:string, songs:number, setlists:number, chars:number, restorable:boolean, error?:string}[]}
     *   (check:false skips the dry-run restore of each copy: restorable is then undefined)
     */
    keptLibraries({ check: dry = true } = {}) {
      const rows = keptEntries().map((e) => ({ ...e }));
      const sep = `${key}${SEPARATE_1X_SUFFIX}`;
      let sepText = null;
      try {
        sepText = storage.getItem(sep);
      } catch {
        /* ignore */
      }
      if (typeof sepText === 'string') {
        const schema = librarySchemaOf(sepText);
        if (schema !== null) rows.push({ key: sep, savedAt: null, kind: 'separate', schema });
      }
      const out = [];
      for (const r of rows) {
        let text = null;
        try {
          text = storage.getItem(r.key);
        } catch {
          /* ignore */
        }
        if (typeof text !== 'string') continue;
        let doc = null;
        try {
          doc = JSON.parse(text);
        } catch {
          doc = null;
        }
        const list = doc && doc.songs;
        const songs = Array.isArray(list) ? list.length : isObj(list) ? Object.keys(list).length : 0;
        const row = {
          key: r.key, kind: r.kind, savedAt: r.savedAt, schema: r.schema, version: versionOfSchema(r.schema), songs,
          setlists: doc && isObj(doc.setlists) ? Object.keys(doc.setlists).length : 0, chars: text.length,
        };
        if (dry) {
          const check = doc ? api.importJSON(doc, { replace: true, dryRun: true }) : { ok: false };
          row.restorable = check.ok === true;
          if (!check.ok) row.error = check.error || 'That copy cannot be read.';
        }
        out.push(row);
      }
      return out.sort((a, b) => (b.savedAt ?? Infinity) - (a.savedAt ?? Infinity) || a.key.localeCompare(b.key));
    },
    /**
     * D8: keep the current library as a kept copy ('restore': before a restore replaces it). Synchronous, so the copy
     * is the library exactly as it is replaced. `protect`: a kept key that making room must not remove (the copy the
     * restore brings back; D8 skeptic K1). @returns {{ok:true, key:string} | {ok:false, error:string}}
     */
    keepCurrent(kind = 'restore', { protect = null } = {}) {
      if (!KEPT_KINDS.includes(kind)) return { ok: false, error: 'unknown kind' };
      const k = keepRaw(JSON.stringify(persisted()), kind, SCHEMA, now(), { protect }); // U7a: no trial song
      if (!k) return { ok: false, error: 'Browser storage is full, so the library could not be kept.' };
      return { ok: true, key: k };
    },
    /**
     * D8: replace the library with a kept copy (or 1.1.1's separate library). The copy itself stays kept. The caller
     * (controller.restorePreviousLibrary) keeps the current library first.
     * @returns {{ok:true, songIds:string[], setlistIds:string[]} | {ok:false, error:string}}
     */
    restoreKept(k, { dryRun = false } = {}) {
      const ok = typeof k === 'string' && (k === `${key}${SEPARATE_1X_SUFFIX}` || (k.startsWith(keptPrefix)
        && KEPT_RE.test(k.slice(keptPrefix.length))));
      if (!ok) return { ok: false, error: 'That is not a kept library.' };
      let text = null;
      try {
        text = storage.getItem(k);
      } catch {
        text = null;
      }
      if (typeof text !== 'string') return { ok: false, error: 'That library is no longer kept.' };
      return api.importJSON(text, { replace: true, dryRun });
    },
    /**
     * Read-only mode: edits stay in memory, nothing is written. Used for a second window (H2).
     * setReadOnly(false) writes pending changes (unless the load-time 'backup-failed' lock is still on).
     */
    setReadOnly(on, reason = 'second-window') {
      // round4-controller C4: another reason never replaces the H1 lock, or the matching setReadOnly(false) (second
      // window taking over) would clear it and the next persist would overwrite the only copy of the library
      if (on && readOnlyReason === 'backup-failed') return false;
      const next = on ? String(reason || 'read-only') : readOnlyReason === 'backup-failed' ? 'backup-failed' : null;
      if (next === readOnlyReason) return false;
      readOnlyReason = next;
      if (readOnlyReason === null && dirty) schedulePersist();
      infoChanged();
      return true;
    },
    /** H1: the unreadable library has been saved elsewhere (export / disk backup): allow normal saving again. */
    allowOverwrite() {
      if (readOnlyReason !== 'backup-failed') return false;
      readOnlyReason = null;
      if (dirty) schedulePersist();
      infoChanged();
      return true;
    },
    /** The raw library string that could not be loaded (corrupt / future schema), else null. */
    unreadableRaw: () => unreadable,
    /**
     * Re-read the library from storage (e.g. after another window released the instance lock).
     * @returns {boolean} true when the state changed
     */
    reload() {
      let r;
      try {
        r = storage.getItem(key);
      } catch {
        return false;
      }
      if (r === null || r === undefined) return false;
      let next;
      let parsed;
      try {
        parsed = JSON.parse(r);
        next = migrate(parsed);
      } catch (err) {
        warn(`reload: stored library unreadable (${err && err.message}); keeping the current one`);
        return false;
      }
      // D8 skeptic K3: a second window takes over after a 1.x window saved here; that 1.x library is kept too, as at
      // load (the upgrade below is saved over it). An untouched seed, or a text already kept, is not.
      if (isObj(parsed) && typeof parsed.schema === 'number' && parsed.schema < SCHEMA && isObj(parsed.songs)
        && Object.keys(parsed.songs).length && !(isObj(parsed.meta) && parsed.meta.edited === false)
        && !keptEntries().some((e) => storage.getItem(e.key) === r)) {
        keepRaw(r, 'migration', parsed.schema);
      }
      const paths = diffPaths(state, next);
      if (!paths.length) return false;
      generation += 1;
      slotLines.clear(); // D23: the slot lineage is per library
      state = deepFreeze(next);
      trialNav = null; // U7a: storage never holds a trial song, so a reload ends one
      for (const p of paths) pending.add(p);
      if (!flushQueued) {
        flushQueued = true;
        queueMicrotask(flushNotify);
      }
      return true;
    },

    /**
     * Validated write. See header for path forms.
     * @returns {boolean} true when the state changed
     */
    set(path, value) {
      budgetRefused = false;
      const segs = resolvePath(path);
      if (!segs) {
        warn(`set: cannot resolve "${path}"`);
        return false;
      }
      const v = validate(segs, value);
      if (!v || v.value === INVALID) {
        warn(`set: rejected ${path} = ${JSON.stringify(value)}`);
        return false;
      }
      if (deepEqual(getIn(state, v.segs), v.value)) return false;
      // O-AW-3: Program Change turned on (off → on) with no action stored writes 'cue', so a new 2.0 user gets the
      // safe one; a 1.x library that already has PC on keeps an absent action (= 'switch', programChangeOf)
      const pcOn = v.segs.length === 2 && v.segs[0] === 'settings' && v.segs[1] === 'programChange'
        && v.value === true && !state.settings.programChange && !hasOwn(state.settings, 'programChangeAction');
      const prev = state;
      // D23: a whole patch / slots array that brings back an earlier slot order (Revert) takes the scenes back too
      const sid = v.segs[0] === 'songs' && v.segs[2] === 'patch' && (v.segs.length === 3 || (v.segs.length === 4
        && v.segs[3] === 'slots')) ? v.segs[1] : null;
      if (sid) noteLayout(sid);
      const re = sid ? realignFor(sid, v.segs.length === 3 ? v.value && v.value.slots : v.value) : null;
      const paths = [put(v.segs, v.value)];
      if (re) {
        const line = slotLines.get(sid);
        const song = state.songs[sid];
        if (Array.isArray(song.scenes)) {
          const fill = (j, _sc) => {
            const kept = line.dropped.get(re.tokens[j]);
            // skeptic F3: kept by scene index, so only while the song has as many scenes as at the removal (a scene
            // deleted since would hand scene 1's level to scene 2)
            return kept && kept.length === song.scenes.length ? kept[song.scenes.indexOf(_sc)] ?? null : null;
          };
          paths.push(put(['songs', sid, 'scenes'], normalizeScenes(scenesBy(song.scenes, re.order, fill),
            song.patch.slots.length)));
        }
        line.tokens = re.tokens; // exactly the earlier layout's tokens (a removed slot's comes back as itself)
        line.seen[line.seen.length - 1] = { slots: state.songs[sid].patch.slots, tokens: line.tokens, at: now() };
      }
      if (pcOn) paths.push(put(['settings', 'programChangeAction'], PC_ACTION_DEFAULT));
      if (v.segs[0] === 'settings' && DEVICE_BLOCK_SETTINGS.includes(v.segs[1])) noteDeviceWrites(prev, state); // DS1
      // D55: a song's chart / notes written: the new version goes in its history (in the same change). Review S8: a
      // whole-song write (a trusted remote's raw set, an import onto the id) too, when it changes them
      if (v.segs[0] === 'songs' && (v.segs.length === 2 || (v.segs.length === 3 && HISTORIES[v.segs[2]]))) {
        const sid2 = v.segs[1];
        const fields = v.segs.length === 3 ? [v.segs[2]] : Object.keys(HISTORIES);
        for (const f of fields) {
          const was = prev.songs[sid2] ? prev.songs[sid2][f] : undefined;
          const is = state.songs[sid2] ? state.songs[sid2][f] : undefined;
          if (v.segs.length === 2) {
            const nh = state.songs[sid2] && state.songs[sid2][HISTORIES[f].key];
            if (!prev.songs[sid2] || sameVersion(f, was, is)) continue;
            if (isObj(nh) && nh.list[nh.pos] && sameVersion(f, nh.list[nh.pos][f], is)) continue; // it says so itself
          }
          const hp = recordHistory(sid2, f, was, is);
          if (hp) paths.push(hp);
        }
      }
      // B1: the library's histories stay under their budget (a raw history write included). Re-review R2-S3: a
      // remote's write that could only fit by letting the Mac's own newest versions go is taken back, refused
      if (v.segs[0] === 'songs' && (v.segs.length === 2 || HISTORIES[v.segs[2]] || v.segs[2] === 'chartHistory'
        || v.segs[2] === 'notesHistory')) {
        const fit = fitHistoryBudget();
        if (fit.refused) {
          state = prev;
          budgetRefused = true;
          warn(`set: refused ${path}: the history budget is full of other devices' versions`);
          return false;
        }
        paths.push(...fit.paths);
      }
      // SETS (D102)
      if (v.segs[0] === 'songs' && lentKey()?.id === v.segs[1] && state.songs[v.segs[1]]
        && (v.segs.length === 2 || KEY_FIELDS.includes(v.segs[2]))) paths.push(...keepPlaceKey());
      if (v.segs[0] === 'setlists' && (v.segs[2] === 'keys' || (v.segs.length === 2 && lentKey()))
        && v.segs[1] === state.settings.currentSetlistId) {
        paths.push(...syncPlaceKey());
      }
      changed(paths);
      if (re) emitSlotMap(sid, re.order);
      return true;
    },

    /**
     * Full remote (D49, REMOTE-FULL §4.3): the canonical form of a set() path, i.e. what it resolves to now:
     * current-song aliases (`slots.1.gain`, `master.volume`, `drone.*`, `song.*`, PARAMS paths) become
     * `songs.<id>.…`. A remote sends only canonical paths, so a write lands on the song it was made on even if the
     * Mac switched songs meanwhile. The same rule set() applies (resolvePath); validation may still refuse the write.
     * @param {string} path
     * @returns {string|null} null when the path does not resolve (no current song for an alias, a reserved key)
     */
    canonicalPath(path) {
      const segs = resolvePath(path);
      return segs ? segs.join('.') : null;
    },
    /**
     * Full remote (D49): run a store helper (addSong, duplicateSong, addSetlist, …) with the new ids a remote minted
     * for it, in order, so its mirror and this store agree on them. Each id must match `<prefix>_[a-z0-9]{6,24}`, be
     * unique and be new here; a helper that asks for an id of another kind, or for more ids than given, throws
     * before it writes (every helper mints first). Ids left over are ignored.
     * @template T
     * @param {string[]} ids
     * @param {() => T} fn
     * @returns {T}
     * @throws {RangeError} a bad, repeated or existing id
     */
    withIds(ids, fn) {
      if (!Array.isArray(ids) || ids.length > 8) throw new RangeError('withIds: ids must be an array of up to 8');
      const seen = new Set();
      for (const id of ids) {
        if (typeof id !== 'string' || !WITH_IDS_RE.test(id) || seen.has(id)) throw new RangeError('withIds: bad id');
        if (hasOwn(state.songs, id) || hasOwn(state.setlists, id)) throw new RangeError(`withIds: ${id} exists`);
        seen.add(id);
      }
      if (idQueue) throw new RangeError('withIds: nested');
      idQueue = ids.slice();
      try {
        return fn();
      } finally {
        idQueue = null;
      }
    },
    /**
     * Full remote (D49): take another store's changes as they are, on a store created with `{mirror:true}`: raw
     * writes of canonical paths (no validation and none of set()'s side effects, since the patch already carries
     * their results), then one notification. `set` entries are `[path, value]`; `del` lists paths to remove.
     * @param {Array<[string, *]>} set
     * @param {string[]} [del]
     * @returns {boolean} true when the state changed
     */
    applyMirror(set, del = []) {
      if (!mirror) {
        warn('applyMirror: not a mirror store');
        return false;
      }
      const paths = [];
      const one = (path, value) => {
        const segs = typeof path === 'string' && path ? path.split('.') : null;
        if (!segs || segs.some((sg) => !sg || isReservedKey(sg))) {
          warn(`applyMirror: bad path "${path}"`);
          return;
        }
        if (value !== undefined && deepEqual(getIn(state, segs), value)) return;
        if (value === undefined && getIn(state, segs) === undefined) return;
        paths.push(put(segs, value));
      };
      for (const e of Array.isArray(set) ? set : []) if (Array.isArray(e)) one(e[0], e[1] === undefined ? null : e[1]);
      for (const p of Array.isArray(del) ? del : []) one(p, undefined);
      if (!paths.length) return false;
      changed(paths, { seed: true }); // the Mac's own meta.edited comes in its patches
      return true;
    },

    /**
     * Free-form mutation: fn(draft) edits a deep copy (or returns a replacement). The result is migrated/validated.
     * @returns {boolean} changed
     */
    update(fn) {
      const draft = clone(state);
      const r = fn(draft);
      const src = r && typeof r === 'object' ? r : draft;
      let next;
      try {
        next = migrate(src);
      } catch (err) {
        warn(`update rejected: ${err.message}`);
        return false;
      }
      // U7a: migrate() drops trial songs (never library state); an update keeps the ones it left in place, and the
      // selection of one
      for (const id of trialIdsOf()) {
        if (!isObj(src.songs) || !src.songs[id]) continue;
        next.songs[id] = clone(state.songs[id]);
        if (isObj(src.settings) && src.settings.currentSongId === id) next.settings.currentSongId = id;
      }
      const paths = diffPaths(state, next);
      if (paths.some((p) => p === 'settings' || p.startsWith('settings.'))) noteDeviceWrites(state, next); // DS1
      return commit(deepFreeze(next), paths);
    },

    /** @param {(state, changedPaths:string[]) => void} fn @returns {() => void} unsubscribe */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /**
     * D23: `fn({id, order})` runs synchronously after a write that re-orders song `id`'s slots (insertSlot, moveSlot,
     * removeSlot, and a whole patch / slots write that brings an earlier order back, e.g. Revert). `order[j]` is the
     * old index of new slot j (-1 = a new slot). The controller uses it to move transient per-slot state (a scene's
     * live level moves) with the instruments; the normal subscribe() notification still follows.
     * @param {(e:{id:string, order:number[]}) => void} fn
     * @returns {() => void} unsubscribe
     */
    onSlotMap(fn) {
      slotMapListeners.add(fn);
      return () => slotMapListeners.delete(fn);
    },
    /** Deliver pending notifications synchronously (tests). */
    flush: flushNotify,
    /** Write to storage now (e.g. on pagehide). */
    persistNow,

    // ---- songs
    getSong: (id) => state.songs[id] || null,
    currentSong: () => state.songs[state.settings.currentSongId] || null,
    songsInOrder: () => state.songOrder.map((id) => state.songs[id]),
    transposeSemisOf: (songOrId) => transposeSemisOf(typeof songOrId === 'string' ? state.songs[songOrId] : songOrId),

    /**
     * Add a song (copy of a Song/preset, or a blank song).
     * @param {object} [from]  Song or factory preset (factory ids are kept as `factoryId`)
     * @param {{setlistId?:string|null, index?:number, name?:string, select?:boolean}} [o]
     *        setlistId default = current setlist (null = library only)
     * @returns {string|null} new id; null when the song would take the library past LIBRARY_RESTORE_MAX_CHARS (C-SHIP,
     *          chart-view O4 per D9: past LIBRARY_MAX_CHARS it goes through and the save warns)
     */
    addSong(from, o = {}) {
      const id = idGen('song');
      const src = from ? withoutPluginMark(withoutHistory(clone(from))) : blankSong(); // D55 review S7: its own history
      if (typeof src.id === 'string' && src.id.startsWith('factory:') && !src.factoryId) src.factoryId = src.id;
      const song = normalizeSong({ ...src, name: o.name ?? src.name }, id);
      if (songOverflows(song)) return null; // C-SHIP (chart-view O4): nothing written
      const paths = [];
      paths.push(put(['songs', id], song));
      paths.push(put(['songOrder'], [...state.songOrder, id]));
      const slId = o.setlistId === undefined ? state.settings.currentSetlistId : o.setlistId;
      if (slId && state.setlists[slId]) {
        const ids = state.setlists[slId].songIds.slice();
        const at = Number.isInteger(o.index) ? Math.max(0, Math.min(ids.length, o.index)) : ids.length;
        ids.splice(at, 0, id);
        paths.push(...putSongs(slId, ids, insertAtPos(at)));
      }
      if (o.select || !state.settings.currentSongId) paths.push(put(['settings', 'currentSongId'], id));
      changed(paths);
      return id;
    },

    /** @returns {string|null} id of the copy (inserted after the original in library + current setlist) */
    duplicateSong(id) {
      const s = state.songs[id];
      if (!s || isTrialId(id)) return null; // U7a: a trial song becomes a library song only by keeping it
      const newId = idGen('song');
      const before = navState(navBase()); // U7a skeptic F1
      // D55 review S7: a duplicate starts its own history (the original's versions and their devices stay there)
      const copy = normalizeSong({ ...withoutPluginMark(withoutHistory(clone(s))), name: `${s.name} (copy)` }, newId);
      if (songOverflows(copy)) return null; // C-SHIP (chart-view O4): nothing written
      const paths = [put(['songs', newId], copy)];
      const order = state.songOrder.slice();
      const libAt = order.indexOf(id) + 1;
      order.splice(libAt, 0, newId);
      paths.push(put(['songOrder'], order));
      const slId = state.settings.currentSetlistId;
      const sl = slId && state.setlists[slId];
      let slAt = -1;
      if (sl && sl.songIds.includes(id)) {
        const ids = sl.songIds.slice();
        // after the current entry when the original is the current song (reprise-safe), else after the first copy
        slAt = (before.listId === slId && !before.gap && ids[before.pos] === id ? before.pos : ids.indexOf(id)) + 1;
        ids.splice(slAt, 0, newId);
        paths.push(...putSongs(slId, ids, insertAtPos(slAt)));
      }
      if (before.listId === null) paths.push(...reposition(before, null, insertAtPos(libAt)));
      else if (slAt >= 0) paths.push(...reposition(before, slId, insertAtPos(slAt)));
      changed(paths);
      return newId;
    },

    /** Remove a song from the library and every setlist. @returns {boolean} */
    deleteSong(id) {
      if (!state.songs[id] || isTrialId(id)) return false; // U7a: a trial ends with endTrial (Back)
      const before = navState(navBase()); // U7a skeptic F1
      const removedBefore = (p) => before.ids.slice(0, Math.max(0, p)).filter((s) => s === id).length;
      const wasCurrent = navBase().settings.currentSongId === id; // F1: the song a trial replaced counts as current
      const paths = [put(['songs', id], undefined), put(['songOrder'], state.songOrder.filter((s) => s !== id))];
      for (const slId of state.setlistOrder) {
        const sl = state.setlists[slId];
        if (!sl.songIds.includes(id)) continue;
        paths.push(...putSongs(slId, sl.songIds.filter((s) => s !== id), (pos) => ({
          pos: pos - sl.songIds.slice(0, pos).filter((s) => s === id).length, gap: sl.songIds[pos] === id,
        })));
      }
      const after = navState(navBase());
      if (wasCurrent) {
        // select the song that followed it (M4), at its exact position
        const remaining = after.ids;
        let p = before.pos >= 0 ? before.pos - removedBefore(before.pos) : 0;
        if (after.listId !== before.listId) p = 0;
        p = Math.min(Math.max(0, p), remaining.length - 1);
        const next = remaining[p] || state.songOrder[0] || null;
        // F1: during a trial the song that followed it is what Back returns to (and what is saved); the trial plays on
        if (trialSelected()) trialNav.currentSongId = next;
        else paths.push(put(['settings', 'currentSongId'], next));
        paths.push(...putNavPos(next && remaining[p] === next ? p : -1, false));
      } else {
        paths.push(...reposition(before, before.listId, (pos, gap) => ({ pos: pos - removedBefore(pos), gap })));
      }
      changed(paths);
      return true;
    },

    /**
     * SONGMAKE (2.5, plugin API 1.4): a plugin's song (plugin-songs.js, which decides whose it is), written whole and
     * normalised. An id the library has: in that song's place. Another id: put back (Undo of a removal) at `at` in the
     * library order. No id: a new song at the end. It is never selected and goes in no setlist.
     * @param {object} song a Song with `plugin` and `pluginMade`
     * @param {{at?:number}} [o]
     * @returns {{ok:true, id:string} | {ok:false, error:'read-only'|'full'|'invalid'}} full: the restore cap, said in a
     *   notice (D9)
     */
    putPluginSong(song, { at = state.songOrder.length } = {}) {
      if (mirror || readOnlyReason !== null) return { ok: false, error: 'read-only' };
      if (!isObj(song) || (song.id !== undefined && song.id !== null && (typeof song.id !== 'string' || !song.id
        || isReservedKey(song.id) || isTrialId(song.id)))) return { ok: false, error: 'invalid' };
      const id = song.id || idGen('song');
      const old = hasOwn(state.songs, id) ? state.songs[id] : null;
      const next = normalizeSong(clone(song), id);
      if (!next.plugin) return { ok: false, error: 'invalid' };
      const grow = JSON.stringify(next).length + (old ? -JSON.stringify(old).length : 64);
      const what = `“${next.name}” was not ${old ? 'changed' : 'added'}`;
      if (roomFor(() => JSON.stringify(state).length + grow, what)) {
        return { ok: false, error: 'full' };
      }
      const before = navState(navBase());
      const paths = [put(['songs', id], next)];
      if (!old) {
        const order = state.songOrder.slice();
        const k = Math.max(0, Math.min(order.length, at));
        order.splice(k, 0, id);
        paths.push(put(['songOrder'], order));
        if (before.listId === null) paths.push(...reposition(before, null, insertAtPos(k)));
      }
      changed(paths);
      return { ok: true, id };
    },

    /** Reset a factory-derived song's sound to the factory version (keeps id, name edits are reset; keeps key fields). */
    resetToFactory(id) {
      const s = state.songs[id];
      const f = s && s.factoryId && factoryById(s.factoryId);
      if (!f) return false;
      const next = normalizeSong({ ...clone(f), id, factoryId: s.factoryId, playIn: s.playIn, hearIn: s.hearIn, minor: s.minor, transposeOctave: s.transposeOctave }, id);
      if (deepEqual(next, s)) return false;
      changed([put(['songs', id], next)]);
      return true;
    },

    /**
     * UIA (native DECISIONS D3): append a slot to a song (at most MAX_SLOTS). `slot` = a Slot to put there (normalised
     * with that slot's role defaults, e.g. 'Sound 5'), or null / omitted for an empty slot. Nothing else in the song
     * changes; the new slot's index is the old count.
     * @param {string} [id] song id (default: the current song)
     * @param {object|null} [slot]
     * @returns {number} the new slot's index, or -1 (no such song, already MAX_SLOTS, a bad slot)
     */
    addSlot(id = state.settings.currentSongId, slot = null) {
      const s = state.songs[id];
      if (!s) return -1;
      const i = s.patch.slots.length;
      if (i >= MAX_SLOTS) return -1;
      const v = slot === null || slot === undefined ? null : normalizeSlot(slot, i);
      if (slot && !v) return -1;
      changed([put(['songs', id, 'patch', 'slots'], [...s.patch.slots, v])]);
      return i;
    },

    /**
     * UIA: remove slot `i` from a song (it keeps at least one). Later slots move down one place (their role names and
     * colours are positional: Bass after a removed Pad shows as the Pad); a wheel / pedal / knob target on the removed
     * slot goes back to the song's default target ('none' when that slot is gone too), targets on later slots follow
     * their slot, and every scene drops that slot's entry. MIDI-learn mappings are per position (settings) and stay.
     * @param {string} [id] song id (default: the current song)
     * @param {number} [i] slot index (default: the last slot)
     * @returns {boolean}
     */
    removeSlot(id = state.settings.currentSongId, i) {
      const s = state.songs[id];
      if (!s) return false;
      const n = s.patch.slots.length;
      const at = i === undefined ? n - 1 : i;
      if (n <= 1 || !Number.isInteger(at) || at < 0 || at >= n) return false;
      const next = clone(s);
      next.patch.slots.splice(at, 1);
      const shift = (t) => {
        const j = slotGainIndex(t);
        if (j === null || j < at) return t;
        return j === at ? undefined : `slots.${j - 1}.gain`; // undefined: normalizeWheel picks the default
      };
      for (const k of ['modWheel', 'expression', 'volume']) {
        if (isObj(next.patch[k])) next.patch[k].target = shift(next.patch[k].target);
      }
      // D23: the removed slot's scene entries are kept (in memory) so a Revert that brings the slot back gets them
      const entryAt = (sc) => (isObj(sc) && Array.isArray(sc.slots) ? sc.slots[at] ?? null : null);
      const dropped = Array.isArray(s.scenes) ? s.scenes.map(entryAt) : null;
      if (Array.isArray(next.scenes)) {
        for (const sc of next.scenes) if (isObj(sc) && Array.isArray(sc.slots)) sc.slots.splice(at, 1);
      }
      const before = tokensOf(id);
      const order = Array.from({ length: n }, (_, k) => k).filter((k) => k !== at);
      const p = put(['songs', id], normalizeSong(next, id));
      retoken(id, before, order, dropped ? { token: before[at], entries: dropped } : null);
      changed([p]);
      emitSlotMap(id, order);
      return true;
    },

    /**
     * D23: insert a slot right after slot `after` (-1 = first); later slots move up one place and everything
     * slot-indexed in the song follows its instrument (wheel / pedal / knob targets, each scene's entry). The new
     * slot's scene entries are empty (scenes don't cover it) unless `o.scenesFrom` names a slot whose entries it
     * copies (Duplicate: the copy then follows the scenes like the original). MIDI-learn mappings are positional
     * (settings, D23 / O-AW-ML rule 2) and stay. One write, one notification.
     * @param {string} [id] song id (default: the current song)
     * @param {number} [after] slot index, -1..count-1 (default: the last slot, = addSlot)
     * @param {object|null} [slot] a Slot (Duplicate: a deep copy of slot `after`), or null for an empty slot
     * @param {{scenesFrom?:number}} [o]
     * @returns {number} the new slot's index (after + 1), or -1 (no such song, MAX_SLOTS already, bad args or slot)
     */
    insertSlot(id = state.settings.currentSongId, after, slot = null, o = {}) {
      const s = state.songs[id];
      if (!s) return -1;
      const n = s.patch.slots.length;
      const a = after === undefined ? n - 1 : after;
      if (n >= MAX_SLOTS || !Number.isInteger(a) || a < -1 || a >= n) return -1;
      const at = a + 1;
      const v = slot === null || slot === undefined ? null : normalizeSlot(slot, at);
      if (slot && !v) return -1;
      const from = o && o.scenesFrom;
      if (from !== undefined && from !== null && !(Number.isInteger(from) && from >= 0 && from < n)) return -1;
      const order = Array.from({ length: n + 1 }, (_, j) => (j < at ? j : j === at ? -1 : j - 1));
      const fill = (_, sc) => (Number.isInteger(from) && Array.isArray(sc.slots)
        ? clone(sc.slots[from] ?? null) : null);
      rearrange(id, order, v, fill);
      return at;
    },

    /**
     * D23: move slot `from` to index `to` (the slots between shift by one). Everything slot-indexed in the song
     * travels with the instrument: the slot itself (sound, level, mute, sends, range, EQ, sustain…), each scene's
     * entry and every wheel / pedal / knob target on a slot ('slots.<i>.gain'). Not moved: MIDI-learn mappings
     * (settings.midiLearn, positional by D23 / O-AW-ML rule 2: a learned knob keeps moving "strip i") and colours /
     * role names, which go by position (D15). One write, one notification.
     * @param {string} [id] song id (default: the current song)
     * @param {number} from
     * @param {number} to
     * @returns {boolean} false for bad args, from === to or no such song
     */
    moveSlot(id = state.settings.currentSongId, from, to) {
      const s = state.songs[id];
      if (!s) return false;
      const n = s.patch.slots.length;
      const ok = (i) => Number.isInteger(i) && i >= 0 && i < n;
      if (!ok(from) || !ok(to) || from === to) return false;
      const order = Array.from({ length: n }, (_, k) => k);
      order.splice(from, 1);
      order.splice(to, 0, from);
      rearrange(id, order, null);
      return true;
    },

    // ---- setlists
    /** @returns {string} new setlist id */
    addSetlist(name = 'New Setlist', songIds = [], o = {}) {
      const id = idGen('set');
      const sl = normalizeSetlist({ name, songIds }, id, state.songs);
      const paths = [put(['setlists', id], sl), put(['setlistOrder'], [...state.setlistOrder, id])];
      if (!o.select && !state.settings.currentSetlistId) paths.push(put(['settings', 'currentSetlistId'], id));
      changed(paths);
      if (o.select) api.setCurrentSetlist(id);
      return id;
    },
    deleteSetlist(id) {
      if (!state.setlists[id]) return false;
      const order = state.setlistOrder.filter((s) => s !== id);
      const paths = [put(['setlists', id], undefined), put(['setlistOrder'], order)];
      if (state.settings.currentSetlistId === id) {
        paths.push(put(['settings', 'currentSetlistId'], order[0] || null));
        paths.push(...putNavPos(-1, false)); // F1: a trial's replaced selection too
      }
      // menubar-A: the menu-bar set falls back to the current setlist's first songs
      if (state.settings.menuBarSetlistId === id) paths.push(put(['settings', 'menuBarSetlistId'], null));
      changed(paths);
      return true;
    },
    /** Insert a song into a setlist (duplicates allowed, e.g. a reprise). */
    addToSetlist(setlistId, songId, index) {
      const sl = state.setlists[setlistId];
      if (!sl || !state.songs[songId] || isTrialId(songId)) return false; // U7a: never a trial song
      const before = navState(navBase()); // U7a skeptic F1
      const ids = sl.songIds.slice();
      const at = Number.isInteger(index) ? Math.max(0, Math.min(ids.length, index)) : ids.length;
      ids.splice(at, 0, songId);
      const paths = putSongs(setlistId, ids, insertAtPos(at));
      paths.push(...reposition(before, setlistId, insertAtPos(at)));
      changed(paths);
      return true;
    },
    removeFromSetlist(setlistId, index) {
      const sl = state.setlists[setlistId];
      if (!sl || !Number.isInteger(index) || index < 0 || index >= sl.songIds.length) return false;
      const before = navState(navBase()); // U7a skeptic F1
      const ids = sl.songIds.slice();
      ids.splice(index, 1);
      const paths = putSongs(setlistId, ids, removeAtPos(index));
      paths.push(...reposition(before, setlistId, removeAtPos(index)));
      changed(paths);
      return true;
    },
    /** Reorder within a setlist (setlistId null → the library order). */
    moveSong(setlistId, from, to) {
      const list = setlistId ? state.setlists[setlistId]?.songIds : state.songOrder;
      if (!list || !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= list.length) return false;
      const ids = list.slice();
      const [x] = ids.splice(from, 1);
      const at = Math.max(0, Math.min(ids.length, to));
      ids.splice(at, 0, x);
      if (deepEqual(ids, list)) return false;
      const before = navState(navBase()); // U7a skeptic F1
      const paths = setlistId ? putSongs(setlistId, ids, moveAtPos(from, at)) : [put(['songOrder'], ids)];
      paths.push(...reposition(before, setlistId || null, moveAtPos(from, at)));
      changed(paths);
      return true;
    },
    /**
     * SETLIST (plugin API 1.1): a setlist's whole song list at once. Perform's position follows the current entry:
     * the same song at the same place stays, else its first place in the new list, else a gap where it was.
     * @returns {boolean} false: no such setlist, or nothing changed
     */
    replaceSetlistSongs(setlistId, songIds) {
      const sl = state.setlists[setlistId];
      if (!sl || !Array.isArray(songIds)) return false;
      const ids = songIds.filter((s) => typeof s === 'string' && state.songs[s] && !isTrialId(s));
      if (deepEqual(ids, sl.songIds)) return false;
      const old = sl.songIds;
      const before = navState(navBase());
      const paths = putSongs(setlistId, ids, null);
      paths.push(...reposition(before, setlistId, (pos, gap) => {
        if (gap) return { pos: Math.min(pos, ids.length), gap };
        const cur = old[pos];
        if (ids[pos] === cur) return { pos, gap: false };
        const at = ids.indexOf(cur);
        return at >= 0 ? { pos: at, gap: false } : { pos: Math.min(pos, ids.length), gap: true };
      }));
      changed(paths);
      return true;
    },
    /**
     * NEXTSONG (D91): Next and Prev pass over this place of the setlist, or play it again.
     * @param {string} setlistId
     * @param {number} index
     * @param {boolean} on
     * @returns {boolean} true when something changed
     */
    setSkip(setlistId, index, on) {
      const sl = state.setlists[setlistId];
      if (!sl || !Number.isInteger(index) || index < 0 || index >= sl.songIds.length) return false;
      const was = skipOf(sl);
      if (was.includes(index) === !!on) return false;
      const now = on ? [...was, index].sort((a, b) => a - b) : was.filter((i) => i !== index);
      changed([put(['setlists', setlistId, 'skip'], now.length ? now : undefined)]);
      return true;
    },
    moveSetlist(from, to) {
      const ids = state.setlistOrder.slice();
      if (from < 0 || from >= ids.length) return false;
      const [x] = ids.splice(from, 1);
      ids.splice(Math.max(0, Math.min(ids.length, to)), 0, x);
      changed([put(['setlistOrder'], ids)]);
      return true;
    },
    /** Make a setlist current; if the current song isn't in it, select its first song. */
    setCurrentSetlist(id) {
      if (id !== null && !state.setlists[id]) return false;
      const paths = [put(['settings', 'currentSetlistId'], id), ...putNavPos(-1, false)]; // F1: a trial's too
      const sl = id && state.setlists[id];
      if (sl && sl.songIds.length && !sl.songIds.includes(state.settings.currentSongId)) {
        paths.push(put(['settings', 'currentSongId'], sl.songIds[0]));
        paths.push(put(['settings', 'setlistIndex'], 0));
      }
      changed(paths);
      return true;
    },
    currentSetlist: () => (state.settings.currentSetlistId ? state.setlists[state.settings.currentSetlistId] || null : null),
    /** Ids used for next/prev: the current setlist (if non-empty) else the library order. */
    navIds: () => navList().ids,
    /** Position of the current song in navIds() (−1 if absent). */
    currentIndex: () => currentIndex(),
    /**
     * NEXTSONG (D91): the entry `dir` steps from place `pos`, skipped places passed over.
     * @param {number} pos  -1 = before the first
     * @param {1|-1} dir
     * @returns {{id:string, index:number}|null}
     */
    step(pos, dir) {
      const { ids, setlist } = navList();
      const skip = setlist ? skipOf(api.currentSetlist()) : [];
      let j = pos + dir;
      while (skip.includes(j)) j += dir;
      return j >= 0 && j < ids.length ? { id: ids[j], index: j } : null;
    },
    /** @returns {{index:number, prev:{id,index}|null, next:{id,index}|null}} */
    neighbors() {
      // UI6-U7a skeptic F4: from a trial song, Next / Prev / GO step from the entry it replaced (navBase), not from
      // the top of the list: a trial song is in no list, so Next during a trial went back to the first song
      const nav = navState(navBase());
      if (nav.gap) return { index: -1, gap: nav.pos, prev: api.step(nav.pos, -1), next: api.step(nav.pos - 1, 1) };
      const i = nav.pos;
      if (i < 0) return { index: -1, prev: null, next: api.step(-1, 1) };
      return { index: i, prev: api.step(i, -1), next: api.step(i, 1) };
    },
    next: () => api.neighbors().next?.id ?? null,
    prev: () => api.neighbors().prev?.id ?? null,
    /** Record the current song (and its position in the nav list, for setlists with repeats). */
    selectSongId(id, index) {
      if (!state.songs[id]) return false;
      const { ids } = navList();
      const pos = Number.isInteger(index) && ids[index] === id ? index : ids.indexOf(id);
      const paths = [];
      if (state.settings.currentSongId !== id) paths.push(put(['settings', 'currentSongId'], id));
      paths.push(...putPos(pos, false), ...syncPlaceKey());
      if (!paths.length) return false;
      changed(paths);
      return true;
    },

    /**
     * MIDI Learn mapping for a controlId (ids contain dots, so this is not a set() path). null clears. 2.x step 5
     * (O-AW-ML): a new mapping's id must be a fixed Learn row (params.isLearnable) or a continuous PARAMS path
     * (shared/learn.js isLearnablePath; then `{cc, channel, min?, max?, invert?}`); anything else is refused, so a
     * mapping on 'slots.0.mono' or a mistyped path is never stored. Clearing (null) takes any id.
     */
    setMidiLearn(controlId, mapping) {
      if (typeof controlId !== 'string' || isReservedKey(controlId)) return false;
      if (mapping && mapping.cc === 64) {
        warn('setMidiLearn: CC64 is the sustain pedal and cannot be mapped');
        return false;
      }
      // lane PL7 step 4: `plugin:<id>:<export>` is a button (a note or a CC), like the fixed button rows
      if (mapping && !isLearnable(controlId) && !isLearnablePath(controlId) && !isPluginControl(controlId)) {
        warn(`setMidiLearn: "${controlId}" is not a learnable control or a continuous parameter`);
        return false;
      }
      if (mapping && isLearnablePath(controlId) && !isLearnable(controlId) && !Number.isInteger(mapping.cc)) {
        warn(`setMidiLearn: "${controlId}" takes a CC (a knob, fader or pedal), not a note`);
        return false;
      }
      const next = { ...state.settings.midiLearn };
      if (mapping) next[controlId] = { ...mapping };
      else delete next[controlId];
      return api.set('settings.midiLearn', next);
    },

    /**
     * v11-touch: merge `fields` into one keyboard's entry of settings.keyboards (names contain dots, so this is not a
     * set() path). A field set to null is removed; `fields` null forgets the keyboard. An entry left empty is dropped.
     * @param {string} name  MIDI device name, or COMPUTER_KEYBOARD
     * TOUCH (D43): `velocity` is a calibration curve {in, out}; an invalid one refuses the whole call (false).
     * TOUCH2 (D48): `adjust` (shape sliders), `balance` (key balance), `fixed` (1..127); a wrong type refuses.
     * TOUCH3 (D51): `modelOffered` true = the starter-curve offer was shown for this device (anything else removes it).
     * @param {{touch?:object|null, velocity?:{in:number[], out:number[]}|null, remember?:boolean|null,
     *   adjust?:object|null, balance?:object|null, fixed?:number|null, modelOffered?:boolean|null}|null} fields
     * @returns {boolean} changed
     */
    setKeyboard(name, fields) {
      if (typeof name !== 'string' || !name || name.length > KEYBOARD_NAME_MAX || isReservedKey(name)) return false;
      if (isObj(fields) && fields.velocity !== undefined && fields.velocity !== null && !validCurve(fields.velocity)) {
        return false;
      }
      // TOUCH2 (D48): adjust / balance are objects (normalised; all defaults = removed), fixed a whole 1..127
      if (isObj(fields)) {
        for (const k of ['adjust', 'balance']) {
          if (fields[k] !== undefined && fields[k] !== null && !isObj(fields[k])) return false;
        }
        if (fields.fixed !== undefined && fields.fixed !== null && validFixed(fields.fixed) === null) return false;
        fields = { ...fields };
        if (isObj(fields.adjust)) fields.adjust = normalizeAdjust(fields.adjust);
        if (isObj(fields.balance)) fields.balance = normalizeBalance(fields.balance);
      }
      const next = { ...(state.settings.keyboards || {}) };
      if (fields === null) delete next[name];
      else if (isObj(fields)) {
        const e = { ...(next[name] || {}), ...fields };
        for (const k of Object.keys(e)) {
          if (e[k] === null || e[k] === undefined || ((k === 'remember' || k === 'modelOffered') && e[k] !== true)) {
            delete e[k];
          }
        }
        if (Object.keys(e).length) next[name] = e;
        else delete next[name];
      } else return false;
      return api.set('settings.keyboards', next);
    },

    /**
     * SURROUND (D75): the choice for one audio output (settings.surround; device-local). Off is kept as absent.
     * @param {string} deviceId  the device the engine opened
     * @param {'off'|'headphones'|'speakers'} mode
     * @returns {boolean} changed
     */
    setSurround(deviceId, mode) {
      if (typeof deviceId !== 'string' || !deviceId || deviceId.length > 256 || isReservedKey(deviceId)) return false;
      if (!SURROUND_MODES.includes(mode)) return false;
      const all = { ...(state.settings.surround || {}) };
      delete all[deviceId]; // the latest choice is the last one
      if (mode !== 'off') all[deviceId] = mode;
      return api.set('settings.surround', all);
    },

    /**
     * OUT (D42): name one output pair of one audio interface (settings.outputNames; device-local). '' / null forgets
     * the name.
     * @param {string} deviceId  the output device id (settings.outputDeviceId; 'default' for the system output)
     * @param {number} pair  2..8 (Out 3–4 … Out 15–16)
     * @param {string|null} name
     * @returns {boolean} changed
     */
    setOutputName(deviceId, pair, name) {
      if (typeof deviceId !== 'string' || !deviceId || deviceId.length > 256 || isReservedKey(deviceId)) return false;
      if (validOutputPair(pair) == null) return false;
      const all = { ...(state.settings.outputNames || {}) };
      const m = { ...(all[deviceId] || {}) };
      const t = typeof name === 'string' ? name.trim().slice(0, OUTPUT_NAME_MAX) : '';
      if (t) m[String(pair)] = t;
      else delete m[String(pair)];
      if (Object.keys(m).length) all[deviceId] = m;
      else delete all[deviceId];
      return api.set('settings.outputNames', all);
    },

    /**
     * OUTCOMP (D101): whether one output pair of one audio interface has the songs' Glue (settings.outputComp;
     * device-local). On is kept as absent.
     * @param {string} deviceId
     * @param {number} pair  2..8
     * @param {boolean} on
     * @returns {boolean} changed
     */
    setOutputComp(deviceId, pair, on) {
      if (typeof deviceId !== 'string' || !deviceId || deviceId.length > 256 || isReservedKey(deviceId)) return false;
      if (validOutputPair(pair) == null) return false;
      const all = { ...(state.settings.outputComp || {}) };
      const list = (all[deviceId] || []).filter((p) => p !== pair);
      if (!on) list.push(pair);
      if (list.length) all[deviceId] = list;
      else delete all[deviceId];
      return api.set('settings.outputComp', all);
    },

    /**
     * v11-metronome: merge fields into settings.click (null / undefined removes a field; an empty object = absent).
     * @param {{level?:number, countIn?:number, after?:string, record?:boolean, output?:string}} fields
     * @returns {boolean}
     */
    setClick(fields) {
      if (!isObj(fields)) return false;
      const next = { ...(state.settings.click || {}), ...fields };
      for (const k of Object.keys(next)) if (next[k] === null || next[k] === undefined) delete next[k];
      return api.set('settings.click', next);
    },

    /**
     * Chart view (D7): store, replace or remove (null) a song's chart, with the reason in words when it is refused
     * (empty, over CHART_MAX_CHARS, or a library that would pass LIBRARY_RESTORE_MAX_CHARS: CAP, D9; past
     * LIBRARY_MAX_CHARS it is saved and the save warns).
     * @param {string} id song id
     * @param {{text:string, format?:string, key?:string, name?:string}|null} chart
     * REVIEW-7 N7-3: a refusal also carries `code` ('no-song' | 'invalid' | 'too-large'), so a remote's ack can say
     * which; the song is an own key of `songs` (an inherited name such as `hasOwnProperty` is no song).
     * @returns {{ok:true, changed:boolean} | {ok:false, error:string, code:string}}
     */
    setChart(id, chart) {
      if (typeof id !== 'string' || !hasOwn(state.songs, id)) {
        return { ok: false, code: 'no-song', error: 'That song is no longer in the library.' };
      }
      if (chart === null || chart === undefined) {
        const gone = api.set(`songs.${id}.chart`, null);
        return !gone && budgetRefused ? historyFull(state.songs[id].name) : { ok: true, changed: gone };
      }
      const err = chartError(chart);
      if (err) return { ok: false, code: 'invalid', error: err };
      const n = normalizeChart(chart);
      // CAP: nothing written; the 'library-full' notice says the same
      const what = `The chart for “${state.songs[id].name}” was not saved`;
      const full = roomFor(() => chartLibrarySize(id, n), what, { id, key: 'chartHistory', ids: [] }); // B1
      if (full) return { ok: false, code: 'too-large', error: full };
      const ok = api.set(`songs.${id}.chart`, n);
      return !ok && budgetRefused ? historyFull(state.songs[id].name) : { ok: true, changed: ok };
    },

    /**
     * D55: step through a song's chart history. 'undo' shows the version the one shown was made from, 'redo' the
     * newest one made from the one shown (review S6; no new version: a later save is appended, so the ones undone
     * stay); 'restore' makes version `ref` the newest (a new version, never merged: S3). Review S2: an undo / redo
     * passes the id of the version shown when it was asked (`ref`), and a stale one is refused (`stale`); a restore
     * names its version by id. Under withAuthor() a restore is that device's. The library cap applies as setChart's,
     * after the history that may go has gone (B1).
     * @param {string} id song id
     * @param {'undo'|'redo'|'restore'} op
     * @param {string} [ref] undo / redo: the version shown (optional on the Mac); restore: the version's id
     * @returns {{ok:true, changed:boolean, pos:number, id:string} | {ok:false, error:string, code:string}}
     *   code: 'no-song' | 'invalid' | 'stale' | 'too-large'
     */
    chartHistory(id, op, ref) {
      return historyOp(id, 'chart', op, ref);
    },
    /**
     * D55: the same for a song's notes (notesHistory).
     * @param {string} id
     * @param {'undo'|'redo'|'restore'} op
     * @param {string} [ref]
     * @returns {{ok:true, changed:boolean, pos:number, id:string} | {ok:false, error:string, code:string}}
     */
    notesHistory(id, op, ref) {
      return historyOp(id, 'notes', op, ref);
    },
    /**
     * D55: run `fn` with `who` as the author of the chart / notes versions it records (remote-host: the device that
     * sent the write); outside it they are this Mac's (null). Review S4: `who` is `{name, device}` (a string = a name
     * alone); the device id is kept with the version (`dev`) and the notes merge goes by it, and a remote named like
     * the Mac is shown as "<name> (remote)" (authorName).
     * @template T
     * @param {{name?:string, device?:string}|string|null} who
     * @param {() => T} fn
     * @returns {T}
     */
    withAuthor(who, fn) {
      const was = author;
      const w = typeof who === 'string' ? { name: who } : isObj(who) ? who : null;
      const dev = w && typeof w.device === 'string' && DEVICE_ID_RE.test(w.device) ? w.device : undefined;
      const name = w ? (dev ? authorName(w.name) || dev : authorName(w.name)) : null;
      author = name || dev ? { name, dev } : null;
      try {
        return fn();
      } finally {
        author = was;
      }
    },

    // ---- factory / import / export
    /**
     * Copy factory songs into the library once (new ids, `factoryId` kept) and create a first setlist.
     * @returns {string[]} new song ids ([] if already seeded)
     */
    seedFactory(presets = factory) {
      if (state.meta.factorySeeded) return topUpFactory(presets);
      const pristine = !state.songOrder.length && state.meta.edited === undefined;
      const ids = [];
      const paths = [];
      for (const p of presets) {
        const id = idGen('song');
        const src = clone(p);
        const song = normalizeSong({ ...src, factoryId: src.factoryId || src.id }, id);
        paths.push(put(['songs', id], song));
        ids.push(id);
      }
      paths.push(put(['songOrder'], [...state.songOrder, ...ids]));
      const slId = idGen('set');
      paths.push(put(['setlists', slId], { id: slId, name: 'My Set', songIds: ids.slice() }));
      paths.push(put(['setlistOrder'], [...state.setlistOrder, slId]));
      if (!state.settings.currentSetlistId) paths.push(put(['settings', 'currentSetlistId'], slId));
      if (!state.settings.currentSongId && ids[0]) {
        paths.push(put(['settings', 'currentSongId'], ids[0]));
        paths.push(put(['settings', 'setlistIndex'], 0));
      }
      paths.push(put(['meta', 'factorySeeded'], true));
      paths.push(put(['meta', 'factoryVersion'], FACTORY_VERSION));
      if (pristine) paths.push(put(['meta', 'edited'], false)); // round2-shell #2: an untouched factory library
      changed(paths, { seed: true });
      return ids;
    },

    /**
     * Patch packs, auto mode (O-AW-PP): take the songs of GET /api/user-patches into the library. Idempotent.
     *  - A pack song is added once, at the end of the library order (no setlist), and remembered in meta.packSongs.
     *  - Deleted from the library → remembered, never added again. A pack folder that is gone changes nothing.
     *  - A newer version (entry hash ≠ the one written) replaces the song in place (same id, position, setlists)
     *    only while the song is unedited (its fingerprint still matches); an edited song is never overwritten. An
     *    edited song that already equals the new version (exported back into its pack) is re-recorded, not written
     *    (skeptic PP-2).
     *  - Bank-mode entries are never added here (addPackSong adds one on request); a bank song already in the
     *    library follows the same update / edit / delete rules.
     *  - A bad entry is skipped with a line in `skipped` (and a warning). CAP (D9): a song that takes the library
     *    past LIBRARY_MAX_CHARS goes in and the save warns; one that would take it past LIBRARY_RESTORE_MAX_CHARS is
     *    skipped (a line in `skipped`, one 'library-full' notice per call) and tried again next time.
     * Pack writes are not edits: an untouched factory library stays pristine.
     * @param {object[]} list entries {packId, hash, mode, schema?, song, bank?}
     * @returns {{added:string[], updated:string[], kept:string[], skipped:string[], bank:number}} kept = pack ids
     *   whose newer version was not applied because the song was edited
     */
    topUpPacks(list) {
      const res = { added: [], updated: [], kept: [], skipped: [], bank: 0 };
      if (!Array.isArray(list) || !list.length || readOnlyReason !== null) return res;
      const recs = { ...packRecords() };
      const seen = new Set();
      const paths = [];
      const added = [];
      let relinked = false;
      let size = null;
      // skeptic PP-5: a new record (~packId + 70 chars) is library state too, so it counts against the cap
      const recLen = (packId, id) => packId.length + id.length + 64;
      const full = []; // CAP: {name, size, verb} of each song refused at the restore cap
      const fits = (delta, name, verb) => {
        if (size === null) size = JSON.stringify(state).length;
        if (size + delta > LIBRARY_RESTORE_MAX_CHARS) { // B1: the history goes before a pack song is refused
          // re-review R2-S2: only if that makes it fit (a pack song too big is tried again at every rescan)
          const cut = trimHistories(size + delta - LIBRARY_RESTORE_MAX_CHARS + HISTORY_TRIM_SLACK);
          paths.push(...cut.paths);
          if (cut.paths.length) size = JSON.stringify(state).length;
        }
        if (size + delta > LIBRARY_RESTORE_MAX_CHARS) {
          full.push({ name, size: size + delta, verb });
          return false;
        }
        size += delta;
        return true;
      };
      for (const e of list) {
        if (!validPackEntry(e)) {
          res.skipped.push(skipLine(e, 'not a pack song; skipped'));
          continue;
        }
        if (seen.has(e.packId) || isReservedKey(e.packId)) continue;
        seen.add(e.packId);
        const rec = hasOwn(recs, e.packId) && isObj(recs[e.packId]) ? recs[e.packId] : null;
        if (rec) {
          const cur = state.songs[rec.id];
          if (!cur || rec.hash === e.hash) continue; // deleted (remembered) or unchanged
          if (songFingerprint(cur) !== rec.sig) {
            // skeptic PP-2: edited here, but already equal to this pack version (the player exported the edited song
            // back into its pack file): adopt the version without writing the song, so later versions update again
            const next = tryPackSong(e, rec.id, { skipped: [] });
            if (next && songFingerprint(next) === songFingerprint(cur)) {
              recs[e.packId] = { id: rec.id, hash: e.hash, sig: songFingerprint(cur) };
              relinked = true;
              continue;
            }
            res.kept.push(e.packId); // edited here: never overwritten
            continue;
          }
          const song = tryPackSong(e, rec.id, res);
          if (!song) continue;
          if (!fits(JSON.stringify(song).length - JSON.stringify(cur).length, song.name, 'updated')) {
            res.skipped.push(skipLine(e, 'the library is full; not updated'));
            continue;
          }
          paths.push(put(['songs', rec.id], song));
          recs[e.packId] = { id: rec.id, hash: e.hash, sig: songFingerprint(state.songs[rec.id]) };
          res.updated.push(rec.id);
          continue;
        }
        if (packModeOf(e) === 'bank') {
          res.bank += 1;
          continue;
        }
        const id = idGen('song');
        const song = tryPackSong(e, id, res);
        if (!song) continue;
        if (!fits(JSON.stringify(song).length + id.length + 8 + recLen(e.packId, id), song.name, 'added')) {
          res.skipped.push(skipLine(e, 'the library is full; not added'));
          continue;
        }
        paths.push(put(['songs', id], song));
        recs[e.packId] = { id, hash: e.hash, sig: songFingerprint(state.songs[id]) };
        added.push(id);
      }
      for (const line of res.skipped) warn(`patch pack: ${line}`);
      if (full.length) {
        const verbs = [...new Set(full.map((f) => f.verb))].join(' or ');
        const what = full.length === 1 ? `The patch pack song “${full[0].name}” was not ${verbs}`
          : `${full.length} patch pack songs were not ${verbs}`;
        restoreCapRefusal(Math.max(...full.map((f) => f.size)), what);
      }
      if (!paths.length && !relinked) return res;
      if (added.length) {
        paths.push(put(['songOrder'], [...state.songOrder, ...added]));
        if (!state.settings.currentSongId) paths.push(put(['settings', 'currentSongId'], added[0]));
      }
      paths.push(put(['meta', 'packSongs'], recs));
      changed(paths, { seed: true });
      res.added = added;
      return res;
    },
    /**
     * Song bank (O-AW-PP): add one pack song on request, at the end of the library order, with the same pack id
     * record as topUpPacks (so later versions update it in place while unedited). Already in the library → that
     * song, nothing added. A bank song deleted earlier may be added again: this is an explicit request.
     * @param {object} e a pack entry
     * @param {{select?:boolean}} [o] select: make it the current song
     * @returns {{ok:true, id:string, existing?:true} | {ok:false, error:string, notified?:true}} notified: the error
     *   went out as a 'library-full' notice too (CAP; the controller toasts it), so a view need not toast it again
     */
    addPackSong(e, { select = false } = {}) {
      if (!validPackEntry(e) || isReservedKey(e.packId)) return { ok: false, error: 'That is not a pack song.' };
      if (readOnlyReason !== null) return { ok: false, error: 'The library is read-only right now.' };
      const recs = { ...packRecords() };
      const rec = hasOwn(recs, e.packId) && isObj(recs[e.packId]) ? recs[e.packId] : null;
      if (rec && state.songs[rec.id]) return { ok: true, id: rec.id, existing: true };
      const res = { skipped: [] };
      const id = idGen('song');
      const song = tryPackSong(e, id, res);
      if (!song) return { ok: false, error: res.skipped[0] || 'That song could not be read.' };
      const grow = JSON.stringify(song).length + (rec ? 0 : e.packId.length + id.length + 64); // PP-5: the record
      // CAP (D9): past LIBRARY_MAX_CHARS it is added and the save warns; refused only past the restore cap
      const full = roomFor(() => JSON.stringify(state).length + grow, `“${song.name}” was not added`); // B1
      if (full) return { ok: false, error: full, notified: true }; // notified: the 'library-full' notice is toasted
      const paths = [put(['songs', id], song), put(['songOrder'], [...state.songOrder, id])];
      recs[e.packId] = { id, hash: e.hash, sig: songFingerprint(state.songs[id]) };
      paths.push(put(['meta', 'packSongs'], recs));
      if (select || !state.settings.currentSongId) paths.push(put(['settings', 'currentSongId'], id));
      changed(paths);
      return { ok: true, id };
    },
    /**
     * Pack songs in the library now. @returns {Object<string,string>} pack id → library song id (deleted ones are
     * left out)
     */
    /**
     * U7a (D17): a pack entry's song as the library would take it (the same normalisation as addPackSong), without
     * changing anything. For the Song bank browser's details (instruments, drone, space, echo, chart, snapshots).
     * @param {object} e a pack entry
     * @returns {object|null} a frozen song (id 'preview'), or null when the entry is not usable
     */
    packSongPreview(e) {
      if (!validPackEntry(e)) return null;
      try {
        const s = packSongOf(e, 'preview');
        return s ? deepFreeze(s) : null;
      } catch {
        return null;
      }
    },
    /**
     * U7a (D17 Try it): put a pack entry's song in the state as a trial song (`trial:<n>`, see the header), so it can
     * be selected and played without being added: never in songOrder or a setlist, never saved, exported or backed
     * up, never an edit. The selection it will replace is remembered (only for the first of overlapping trials) and
     * saved in its place while the trial song is selected. Not selected here (the controller selects it).
     * @param {object} e a pack entry
     * @returns {{ok:true, id:string} | {ok:false, error:string}}
     */
    startTrial(e) {
      if (!validPackEntry(e) || isReservedKey(e.packId)) return { ok: false, error: 'That is not a pack song.' };
      const id = `${TRIAL_PREFIX}${++trialSeq}`;
      const res = { skipped: [] };
      const song = tryPackSong(e, id, res);
      if (!song) return { ok: false, error: res.skipped[0] || 'That song could not be read.' };
      if (!trialNav || !isTrialId(state.settings.currentSongId)) {
        const st = state.settings;
        trialNav = {};
        for (const k of TRIAL_NAV_KEYS) if (hasOwn(st, k)) trialNav[k] = st[k];
      }
      changed([put(['songs', id], song)]);
      return { ok: true, id };
    },
    /**
     * U7a: remove a trial song (Back, Keep, or another song took over). The selection must have moved off it first.
     * @param {string} id
     * @returns {boolean} removed
     */
    endTrial(id) {
      if (!isTrialId(id) || !state.songs[id] || state.settings.currentSongId === id) return false;
      changed([put(['songs', id], undefined)]);
      if (!trialIdsOf().length) trialNav = null;
      return true;
    },
    /**
     * UI6-U7a skeptic F1: while a trial song is selected, where Back returns to: the selection it replaced as it is
     * saved (persisted()), kept on its entry through list edits and moved on as M4 when that song is deleted.
     * @returns {{id:string|null, index:number}|null} null when no trial song is selected
     */
    trialReturn() {
      if (!trialSelected()) return null;
      const st = persisted().settings;
      return { id: st.currentSongId ?? null, index: Number.isInteger(st.setlistIndex) ? st.setlistIndex : -1 };
    },
    /** U7a: ids of the trial songs in the state (normally none or one). @returns {string[]} */
    trialIds: () => trialIdsOf(),
    /** U7a: the library as it is saved (no trial song); the state itself when there is none. Read only. */
    persisted: () => persisted(),
    packSongs() {
      const out = {};
      for (const [k, r] of Object.entries(packRecords())) if (r && state.songs[r.id]) out[k] = r.id;
      return out;
    },
    /** @param {string} songId @returns {string|null} the pack id a library song came from */
    packIdOf(songId) {
      for (const [k, r] of Object.entries(packRecords())) if (r && r.id === songId && state.songs[songId]) return k;
      return null;
    },

    /**
     * Whole library as JSON (for export files and Electron auto-backups). Not a pure read (re-review R2-N9): over the
     * restore cap it first lets the oldest chart / notes versions go (fitSaved, notified like any write), so the file
     * it returns always restores (D9). A read-only window's export trims its in-memory history the same way.
     */
    exportJSON({ pretty = true } = {}) {
      fitSaved(JSON.stringify(persisted())); // D55 review B1: the history goes before a backup could stop restoring
      const lib = persisted(); // U7a: a trial song is never exported or backed up
      const own = lib.settings.libraryKey; // SETS (D102): a file has every song in its own key
      const songs = own ? { ...lib.songs, [own.id]: librarySong(lib, own.id) } : lib.songs;
      const { songOrder, setlists, setlistOrder, meta } = lib;
      // security S3: device-local settings stay on this machine. The pad folder's absolute path carries the account
      // name (/Users/<name>/…), and the MIDI/audio device names/ids identify the hardware. Nothing reads them back:
      // a replace-import keeps this machine's values, a merge ignores settings.
      const settings = Object.fromEntries(
        Object.entries(lib.settings).filter(([k]) => !DEVICE_LOCAL_SETTINGS.includes(k) && k !== 'libraryKey'),
      );
      const doc = { app: 'worship-rig', kind: 'library', schema: SCHEMA, exportedAt: new Date(now()).toISOString(), songs, songOrder, setlists, setlistOrder, settings, meta };
      return JSON.stringify(doc, null, pretty ? 2 : 0);
    },
    /** One song as JSON (share a sound). */
    exportSong(id, { pretty = true } = {}) {
      const s = librarySong(state, id); // SETS (D102)
      if (!s) return null;
      // D55 review S7: a shared song leaves its history (earlier notes, device names) here
      const doc = { app: 'worship-rig', kind: 'song', schema: SCHEMA, exportedAt: new Date(now()).toISOString(),
        song: withoutHistory(s) };
      return JSON.stringify(doc, null, pretty ? 2 : 0);
    },

    /**
     * Import a library / song / array of songs.
     * merge (default): songs added with NEW ids; setlists added with remapped ids; settings ignored.
     * replace: the whole library is replaced (device-local settings kept).
     * replacePristine (Lane E5): a whole-library file with songs replaces an untouched factory seed (`pristine`)
     *   instead of merging into it. Merging a 1.x export into a fresh 2.0 seed doubled every factory song, renamed
     *   its setlists "(imported)" and dropped its settings (MIDI Learn, Program Change, theme, …).
     * dryRun (Lane E5): every check, nothing changes (the controller checks a backup before it backs up / replaces).
     * The export envelope (`app`, `kind`, `exportedAt`, the backup's `origin` tag) is not library content and is not
     * kept in the state (E5: it was, so an export → re-import was never deep-equal).
     * @returns {{ok:true, songIds:string[], setlistIds:string[], replaced?:true} | {ok:false, error:string}}
     */
    importJSON(text, { replace = false, replacePristine = false, dryRun = false } = {}) {
      const tooBig = { ok: false, error: 'That file is too large to import: the library can hold about 2 MB of songs.' };
      // security S2: a pretty-printed export is ~2–3× its compact size; anything far beyond the cap isn't parsed.
      // D9: a replace may bring up to LIBRARY_RESTORE_MAX_CHARS (1.25×), so its text may be that much larger too.
      const textCap = 4 * (replace || replacePristine ? LIBRARY_RESTORE_MAX_CHARS : LIBRARY_MAX_CHARS);
      if (typeof text === 'string' && text.length > textCap) return tooBig;
      // security S2: deep nesting made clone/deepFreeze throw RangeError out of importJSON (uncaught in the UI), and a
      // merge could leave earlier songs half-written into the state with no change event
      const notOurs = { ok: false, error: 'That file is not a Worship Rig library or song.' };
      if (typeof text !== 'string' && nestsDeeperThan(text, IMPORT_MAX_DEPTH)) return notOurs;
      let doc;
      try {
        doc = typeof text === 'string' ? JSON.parse(text) : clone(text);
      } catch {
        return { ok: false, error: 'That file is not valid JSON.' };
      }
      if (nestsDeeperThan(doc, IMPORT_MAX_DEPTH)) return notOurs;
      // SHARE (D110): one setlist from somebody else never takes the library's place (share-setlist.js adds it)
      if (isObj(doc) && doc.kind === 'setlist') {
        return { ok: false, error: 'That file is a shared setlist, not a library. Settings › Import… adds it.' };
      }
      let lib;
      let wholeLibrary = false;
      let deviceBlock;
      try {
        if (Array.isArray(doc)) lib = migrate({ songs: doc.map((s, i) => ({ ...s, id: s?.id || `import${i}` })) });
        else if (isObj(doc) && (doc.kind === 'song' || (!doc.songs && isObj(doc.patch)))) {
          const s = doc.kind === 'song' ? doc.song : doc;
          if (!isObj(s)) return { ok: false, error: 'No song found in that file.' };
          if (typeof doc.schema === 'number' && doc.schema > SCHEMA) throw new FutureSchemaError(doc.schema);
          // UIA: a song file's schema decides its slot count (a 2.0 song keeps its 1..16 slots, a 1.x one its 4)
          const sch = typeof doc.schema === 'number' ? { schema: doc.schema } : {};
          lib = migrate({ ...sch, songs: [{ ...s, id: s.id || 'import0' }] });
        } else {
          // E5: any other JSON object (the iPad Files picker offers every .json) is not a library. migrate() makes
          // an empty library out of `{}`, so a replace import of a wrong file emptied the whole library.
          if (!isObj(doc) || !(isObj(doc.songs) || Array.isArray(doc.songs) || doc.kind === 'library')) return notOurs;
          // D11: 1.1.1's device block goes to the caller (applyDeviceSettings), never into the library state (migrate
          // drops it)
          if (hasOwn(doc, DEVICE_SETTINGS_KEY)) deviceBlock = doc[DEVICE_SETTINGS_KEY];
          lib = migrate(doc);
          wholeLibrary = true;
          // E5: the export envelope / backup origin tag (controller.libraryJSON) are not library state
          for (const k of IMPORT_ENVELOPE_KEYS) delete lib[k];
        }
      } catch (err) {
        if (err instanceof FutureSchemaError) return { ok: false, error: 'This file was made by a newer version of Worship Rig.' };
        return { ok: false, error: 'That file is not a Worship Rig library or song.' };
      }
      // E5: a whole library dropped onto an untouched factory seed replaces it (nothing of the user's is lost: the
      // seed is the factory songs, and device-local settings are kept), so its setlists and settings come along
      const asReplace = replace || (replacePristine && wholeLibrary && lib.songOrder.length > 0 && api.pristine);
      if (!lib.songOrder.length && !asReplace) return { ok: false, error: 'No songs found in that file.' };
      // security S2: the library after the import must still fit localStorage (unknown fields are kept, uncapped).
      // D9 (review E5 M3): a whole library replacing this one (a restore) may be up to 1.25× the cap, so a library
      // grown past the cap by edits can still restore its own backup; a merge or a song file still has to fit the cap.
      // D55 review: a merge brings no history (S7), and a file's history goes before the file is refused (B1)
      if (!asReplace) for (const sid of Object.keys(lib.songs)) lib.songs[sid] = withoutHistory(lib.songs[sid]);
      const cap = asReplace && wholeLibrary ? LIBRARY_RESTORE_MAX_CHARS : LIBRARY_MAX_CHARS;
      let after = JSON.stringify(lib).length + (asReplace ? 0 : JSON.stringify(state).length);
      if (after > cap && asReplace) {
        const plan = planHistoryTrim(lib.songs, after - cap + HISTORY_TRIM_SLACK);
        for (const w of plan.writes) {
          lib.songs[w.id] = { ...lib.songs[w.id], [w.key]: w.value };
          if (w.value === undefined) delete lib.songs[w.id][w.key];
        }
        after = JSON.stringify(lib).length;
      }
      // re-review R2-S1: a merge (a song file) is measured with this library's history, so that history goes first,
      // oldest first, when that makes the file fit (a dry run only checks it would)
      if (after > cap && !asReplace) {
        const need = after - cap + HISTORY_TRIM_SLACK;
        const plan = mirror ? { freed: 0, writes: [] } : planHistoryTrim(state.songs, need);
        if (plan.freed >= need) {
          if (!dryRun) changed(plan.writes.map((w) => put(['songs', w.id, w.key], w.value)));
          after = dryRun ? after - plan.freed : JSON.stringify(lib).length + JSON.stringify(state).length;
        }
      }
      if (after > cap) return tooBig;
      if (asReplace) {
        const keep = Object.fromEntries(DEVICE_LOCAL_SETTINGS.map((k) => [k, state.settings[k]]));
        // an imported library is the user's data, whatever it says (round2-shell #2)
        const meta = { ...lib.meta, factorySeeded: true, edited: true };
        const next = migrate({ ...lib, settings: { ...lib.settings, ...keep }, meta });
        const res = { ok: true, songIds: next.songOrder.slice(), setlistIds: next.setlistOrder.slice() };
        if (!replace) res.replaced = true;
        if (deviceBlock !== undefined) res.deviceSettings = deviceBlock;
        if (dryRun) return res;
        generation += 1; // round2-shell #3: read by the controller's onStore (revert snapshot)
        slotLines.clear(); // D23: the slot lineage is per library
        commit(deepFreeze(next), diffPaths(state, next));
        const placed = syncPlaceKey(); // SETS (D102): the place it opens on may have a key of its own
        if (placed.length) changed(placed);
        return res;
      }
      const withBlock = (r) => (deviceBlock !== undefined ? { ...r, deviceSettings: deviceBlock } : r);
      if (dryRun) return withBlock({ ok: true, songIds: lib.songOrder.slice(), setlistIds: lib.setlistOrder.slice() });
      const map = new Map();
      const paths = [];
      const songIds = [];
      for (const oldId of lib.songOrder) {
        const id = idGen('song');
        map.set(oldId, id);
        // D55 review S7: songs merged in start their own history (only a restore / replace keeps the file's)
        paths.push(put(['songs', id], normalizeSong(withoutHistory({ ...lib.songs[oldId] }), id)));
        songIds.push(id);
      }
      paths.push(put(['songOrder'], [...state.songOrder, ...songIds]));
      const names = new Set(Object.values(state.setlists).map((s) => s.name));
      const setlistIds = [];
      for (const oldId of lib.setlistOrder) {
        const sl = lib.setlists[oldId];
        const id = idGen('set');
        const name = names.has(sl.name) ? `${sl.name} (imported)` : sl.name;
        const keys = sl.keys ? { keys: sl.keys.map((k) => ({ ...k, id: map.get(k.id) })) } : {}; // SETS (D102)
        paths.push(put(['setlists', id], { ...sl, id, name, songIds: sl.songIds.map((s) => map.get(s)).filter(Boolean),
          ...keys }));
        setlistIds.push(id);
      }
      if (setlistIds.length) paths.push(put(['setlistOrder'], [...state.setlistOrder, ...setlistIds]));
      if (!state.settings.currentSongId && songIds[0]) paths.push(put(['settings', 'currentSongId'], songIds[0]));
      changed(paths);
      return withBlock({ ok: true, songIds, setlistIds });
    },

    /**
     * D11: fill in device-local settings from a 1.1.1 block. Every value is checked again (validDeviceSetting), and
     * only a setting that is still unset here is written (deviceSettingUnset): a setting changed on this machine is
     * never overwritten. `keyboards` merges per keyboard name (an existing entry wins). Device selections must
     * already have been checked by the caller (controller.applyDeviceSettings). Device-local writes are not edits,
     * so a pristine library stays pristine.
     * @param {object} values {key: value} (DEVICE_BLOCK_SETTINGS keys only)
     * @returns {{applied:string[], kept:string[], dropped:string[]}} kept = already set here; dropped = invalid
     */
    applyDeviceSettings(values) {
      const out = { applied: [], kept: [], dropped: [] };
      if (!isObj(values) || readOnlyReason !== null) return out;
      const paths = [];
      const cur = state.settings;
      const touched = touchedSet(); // DS1: changed here, also back to the default
      for (const [k, raw] of Object.entries(values)) {
        const v = isReservedKey(k) ? undefined : validDeviceSetting(k, raw);
        if (v === undefined) {
          out.dropped.push(k);
          continue;
        }
        if (k === 'keyboards') {
          const have = isObj(cur.keyboards) ? cur.keyboards : {};
          // DS1: a keyboard changed or deleted on this machine is never brought back or changed
          const add = Object.entries(v).filter(([name]) => !hasOwn(have, name) && !touched.has(touchedKeyboard(name)));
          const room = Math.max(0, KEYBOARDS_MAX - Object.keys(have).length);
          if (!add.length || !room) {
            out.kept.push(k);
            continue;
          }
          paths.push(put(['settings', 'keyboards'], { ...have, ...Object.fromEntries(add.slice(0, room)) }));
          out.applied.push(k);
          continue;
        }
        if (!deviceSettingUnset(cur, k, touched)) {
          out.kept.push(k);
          continue;
        }
        const def = hasOwn(DEFAULT_SETTINGS, k) ? DEFAULT_SETTINGS[k] : k === 'dynamicRange' ? 1 : undefined;
        if (v === null || deepEqual(v, def)) continue; // the default: nothing to bring
        paths.push(put(['settings', k], v));
        out.applied.push(k);
      }
      if (paths.length) changed(paths);
      return out;
    },
    /**
     * D11 skeptic DS1: the device-local settings changed on this machine (DEVICE_TOUCHED_KEY entries).
     * @returns {string[]}
     */
    deviceSettingsTouched() {
      return [...touchedSet()];
    },
    /**
     * D11: the machine markers that mean "this computer": this origin's own id (INSTALL_ID_KEY, which 1.1.1 Chrome
     * on the same origin wrote) and the ones remembered from same-machine imports. Never creates an id.
     * @returns {string[]}
     */
    machineMarkers() {
      const out = [];
      try {
        const own = storage.getItem(INSTALL_ID_KEY);
        if (validInstallId(own)) out.push(own);
        const known = JSON.parse(storage.getItem(KNOWN_INSTALLS_KEY) || '[]');
        if (Array.isArray(known)) for (const id of known) if (validInstallId(id) && !out.includes(id)) out.push(id);
      } catch {
        /* unreadable: no markers */
      }
      return out;
    },
    /**
     * D11: remember a block's marker as "this computer" (a same-machine import). Newest first, capped.
     * @param {string} id
     * @returns {boolean} stored
     */
    rememberMachineMarker(id) {
      if (!validInstallId(id)) return false;
      let known = [];
      try {
        const k = JSON.parse(storage.getItem(KNOWN_INSTALLS_KEY) || '[]');
        if (Array.isArray(k)) known = k.filter(validInstallId);
      } catch {
        known = [];
      }
      const next = [id, ...known.filter((x) => x !== id)].slice(0, KNOWN_INSTALLS_MAX);
      try {
        storage.setItem(KNOWN_INSTALLS_KEY, JSON.stringify(next));
        return true;
      } catch {
        return false;
      }
    },

    /** Stop timers (tests). Persists pending changes. */
    dispose() {
      persistNow();
      clearRetry();
      listeners.clear();
      infoListeners.clear();
      if (typeof globalThis.removeEventListener === 'function') globalThis.removeEventListener('pagehide', onPageHide);
      if (globalThis.document && typeof globalThis.document.removeEventListener === 'function') globalThis.document.removeEventListener('visibilitychange', onVisibility);
    },
  };

  const onPageHide = () => persistNow();
  const onVisibility = () => {
    if (globalThis.document && globalThis.document.visibilityState === 'hidden') persistNow();
  };
  if (opts.autoFlush !== false && typeof globalThis.addEventListener === 'function' && typeof globalThis.document !== 'undefined') {
    globalThis.addEventListener('pagehide', onPageHide);
    if (typeof globalThis.document.addEventListener === 'function') globalThis.document.addEventListener('visibilitychange', onVisibility);
  }

  if (info.status !== 'ok' && opts.seed !== false) api.seedFactory();
  else if (info.status !== 'ok') schedulePersist();
  // UIA skeptic: a schema-1 library whose copy was kept is saved back as schema 2 now. Left on disk as schema 1 until
  // the first edit, every launch made another copy and the third pruned older backups (BACKUPS_KEEP) of other kinds.
  else if (info.migrationBackupKey) schedulePersist();
  pending.clear(); // nobody is subscribed yet; the initial state is not a change
  return api;
}

/** SPEC §2 alias: `create({storage})`. */
export const create = createStore;
