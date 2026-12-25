// KNOB (2.13, D109): one big knob per sound. slots.<i>.knob, -1..1, absent = 0 = the sound exactly as it is saved. To the
// left a sound gets darker, nearer and smaller, to the right brighter, more open and larger: a little of everything that
// makes that kind of sound so, all of it settings a sound has anyway (its filter or tone, its EQ, width,
// Room, an organ's drive, how a pad comes in), and its level so that it stays as loud. Pure: no DOM, no engine.
//
// The song keeps the settings as they are; the controller (app/js/knob.js) works out what the engine hears. So every page
// of Edit goes on showing what is saved, the middle is the saved sound to the last bit, and an older Rig plays that.
import { clamp, describe } from './params.js';
import { readEq, freeBand, MAX_BANDS } from './eq-math.js';
import { kindOf } from './instrument-names.js';

/**
 * The two ends of each kind. high: dB of a high shelf of its own, in a free band of the EQ, `from` that many Hz (the EQ's
 * high shelf at 6 kHz is above most of what a piano has; without a free band it moves instead); low: dB on the EQ's low
 * shelf; cutoff: octaves on a synth's filter; tone: how much
 * of a sampler's tone (0..1) or of a synth's (0..2) is taken away or added; width: times; room: times, and `roomUp` on top;
 * attack: times (a synth's); fade: seconds a sampled note takes to come in; drive / click: added to an organ's.
 * `words`: what one end is called, as a step towards it ("a little darker").
 */
const KINDS = Object.freeze({
  piano: { words: ['darker', 'brighter'], from: 1600,
    left: { high: -8, low: 1, tone: -0.35, width: 0.7, room: 0.45 }, right: { high: 6, low: -1, width: 1.2, room: 1.3, roomUp: 0.1 } },
  keys: { words: ['warmer', 'brighter'], from: 1200,
    left: { high: -8, low: 1, tone: -0.35, width: 0.75, room: 0.45 },
    right: { high: 7, low: -1.5, tone: 0.4, width: 1.3, room: 1.3, roomUp: 0.1 } },
  organ: { words: ['gentler', 'fuller'], from: 1500,
    left: { high: -4, low: -1, drive: -0.2, click: -0.4, width: 0.8, room: 0.6 },
    right: { high: 4, low: 2, drive: 0.25, click: 0.2, width: 1.2, room: 1.3, roomUp: 0.08 } },
  pad: { words: ['darker', 'wider'], from: 2000,
    left: { high: -2, low: 1, cutoff: -0.9, tone: -0.4, attack: 1.6, width: 0.7, room: 0.5 },
    right: { high: 3, low: -1, cutoff: 1, attack: 0.7, width: 1.35, room: 1.25, roomUp: 0.1 } },
  strings: { words: ['softer', 'bigger'], from: 1600,
    left: { high: -6, low: 0.5, tone: -0.35, fade: 0.12, width: 0.75, room: 0.55 },
    right: { high: 5, low: 1.5, width: 1.3, room: 1.3, roomUp: 0.12 } },
  bass: { words: ['rounder', 'clearer'], from: 700,
    left: { high: -5, low: 1, cutoff: -0.6, tone: -0.4, room: 0.5 }, right: { high: 5, low: -1.5, cutoff: 0.8, width: 1.1, room: 1.1 } },
  bells: { words: ['softer', 'brighter'], from: 1600,
    left: { high: -7, low: 1, tone: -0.35, cutoff: -1, width: 0.75, room: 0.5 },
    right: { high: 6, low: -1, cutoff: 0.8, width: 1.25, room: 1.3, roomUp: 0.12 } },
  synth: { words: ['darker', 'brighter'], from: 1500,
    left: { high: -3, low: 1, cutoff: -0.9, tone: -0.3, width: 0.75, room: 0.5 },
    right: { high: 4, low: -1, cutoff: 0.9, tone: 0.3, width: 1.25, room: 1.3, roomUp: 0.08 } },
});
/** Kinds of shared/instrument-names.js that go with one of these; anything else (an Audio Unit, a sound without a kind) `synth`. */
const LIKE = Object.freeze({ lead: 'synth', guitar: 'bells', plucked: 'bells', choir: 'strings', wind: 'strings', drone: 'pad',
  percussion: 'bells' });
export const KNOB_KINDS = Object.freeze(Object.keys(KINDS));
/** @param {object|null} meta a listInstruments() entry @returns {string} one of KNOB_KINDS */
export function knobKind(meta) {
  const k = kindOf(meta);
  return KINDS[k] ? k : LIKE[k] || 'synth';
}
/** @param {object|null} meta @returns {[string, string]} the words of its ends */
export const knobEnds = (meta) => KINDS[knobKind(meta)].words;

/**
 * dB that keep a sound as loud, at the left end, half way there, half way right, at the right end, measured by
 * tools/knob/levels.mjs: by kind (My Samples, packs), and by id for the app's own sounds that are more than 0.6 dB off that.
 */
const LEVELS = Object.freeze({
  piano: [0.9, 0.5, -0.4, -1],
  strings: [1.4, 0.8, -1, -2.2], // on the strings and woodwinds packs
  keys: [1.1, 0.6, -1, -2.3],
  bells: [0.6, 0.4, -0.6, -1.7],
  pad: [1.3, 0.6, -0.7, -1.4],
  bass: [-0.3, -0.2, 0.4, 0.9],
  synth: [0.3, 0.2, -0.4, -1],
  organ: [-0.2, -0.3, 0, 0.1],
});
const LEVELS_BY_ID = Object.freeze({
  harpsichord: [1, 0.6, -0.8, -2],
  'ep-rhodes': [0.5, 0.3, -0.4, -0.8],
  clavinet: [2.8, 1.6, -1.8, -4],
  'music-box': [2.1, 1.2, -1.5, -3],
  marimba: [0.2, 0.1, -0.1, -0.5],
  glockenspiel: [3.4, 1.9, -2.2, -4.6],
  'tubular-bells': [2.7, 1.4, -1.5, -3.4],
  'steel-drums': [1.3, 0.8, -0.9, -2],
  'nylon-guitar': [0.3, 0.1, -0.4, -0.8],
  'steel-guitar': [0.1, 0.1, -0.2, -0.6],
  'clean-guitar': [1.7, 0.8, -1.2, -2.7],
  harp: [0.2, 0.1, -0.3, -0.6],
  dulcimer: [1.4, 0.9, -1.2, -2.8],
  kalimba: [0.1, 0, 0, -0.3],
  'warm-pad': [2.2, 1.1, -0.9, -2.1],
  'glass-pad': [1.2, 0.6, -0.3, -0.8],
  'shimmer-pad': [3.3, 1.5, -0.7, -1.2],
  'synth-bass': [-0.3, -0.1, 0.2, 0.2],
  'soft-keys': [-0.4, -0.2, 0.1, -0.2],
  bell: [0.8, 0.5, -0.7, -1.6],
  'dx-epiano': [-0.3, -0.2, 0.1, 0.2],
  'analog-brass': [1.2, 0.5, -0.6, -1.4],
  gospel: [-0.9, -0.4, 0.5, 0.9],
  full: [-0.1, 0.1, -0.2, -0.6],
});

/** This close to the middle is the middle (a finger's last pixel, a pedal's rest). */
export const KNOB_REST = 0.03;
/** @param {*} v a stored or asked for value @returns {number} -1..1, 0 at rest */
export const knobOf = (v) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) >= KNOB_REST
  ? Math.min(1, Math.max(-1, v)) : 0);

/**
 * Where it stands, in words: "As saved", "A little darker", "Darker", "Much darker".
 * @param {number} v @param {object|null} meta @returns {string}
 */
export function knobWord(v, meta) {
  const k = knobOf(v);
  if (!k) return 'As saved';
  const w = knobEnds(meta)[k < 0 ? 0 : 1];
  const far = Math.abs(k);
  const said = far < 0.4 ? `a little ${w}` : far < 0.8 ? w : `much ${w}`;
  return said[0].toUpperCase() + said.slice(1);
}

const lerp = (a, b, x) => a + (b - a) * x;
const round = (v) => Math.round(v * 1e6) / 1e6;
const at = (o, rel) => rel.split('.').reduce((v, k) => (v === null || v === undefined ? undefined : v[k]), o);

/** The EQ as resolved rows ("eq.b8.db": …) with both shelves in; every band is written, so nothing is left to history. */
function eqRows(eq, high, low, from) {
  const bands = readEq(eq).bands.map((b) => ({ ...b }));
  const add = (hz, db) => {
    const k = freeBand({ bands });
    if (k !== null) bands.push({ k, on: true, type: hz > 500 ? 'highshelf' : 'lowshelf', hz, db, q: Math.SQRT1_2 });
    return k !== null;
  };
  const move = (type, by) => {
    const all = bands.filter((b) => b.type === type);
    const b = type === 'highshelf' ? all[all.length - 1] : all[0];
    if (!b) return false;
    b.db = clamp('slots.0.eq.b1.db', (b.on ? b.db : 0) + by);
    b.on = true;
    return true;
  };
  if (high && !add(from, high)) move('highshelf', high);
  if (low && !move('lowshelf', low)) add(120, low);
  const out = {};
  for (let k = 1; k <= MAX_BANDS; k++) {
    const b = bands.find((x) => x.k === k);
    if (!b) {
      out[`eq.b${k}.on`] = false;
      out[`eq.b${k}.type`] = 'off';
    } else for (const f of ['type', 'hz', 'q', 'db', 'on']) out[`eq.b${k}.${f}`] = b[f];
  }
  for (const k of ['low', 'mid1', 'mid2', 'high']) if (eq && eq[k]) out[`eq.${k}`] = 0; // the bands above hold them now
  return out;
}

/** dB on the level at `k` (LEVELS, straight lines in between). */
export function knobLevel(meta, k) {
  const l = LEVELS_BY_ID[meta?.ref?.id] || LEVELS[knobKind(meta)];
  if (!l || !k) return 0;
  const p = [l[0], l[1], 0, l[2], l[3]];
  const x = (k + 1) * 2;
  const n = Math.min(3, Math.floor(x));
  return lerp(p[n], p[n + 1], x - n);
}

/**
 * What the engine hears of the settings the knob has a hand in: slot-relative rows with their values. With the knob at 0
 * they are the slot's own, resolved.
 * @param {object} slot the slot as the song has it (its own `knob` isn't read)
 * @param {object|null} meta its listInstruments() entry
 * @param {number} value the knob
 * @returns {Object<string, number|boolean|string>}
 */
export function knobRows(slot, meta, value) {
  const k = knobOf(value);
  const kind = knobKind(meta);
  const s = KINDS[kind][k < 0 ? 'left' : 'right'];
  const x = Math.abs(k);
  const own = (rel) => at(slot, rel) ?? describe(`slots.0.${rel}`).default;
  const put = {};
  const keep = k ? round : (v) => v; // at rest nothing is touched, not even the last digit
  const cap = (rel, v) => {
    put[rel] = keep(clamp(`slots.0.${rel}`, v));
  };
  put.gain = k ? round(Math.min(2, own('gain') * 10 ** (knobLevel(meta, k) / 20))) : own('gain');
  cap('width', own('width') * lerp(1, s.width ?? 1, x));
  const room = Number(own('sends.reverb')) || 0;
  cap('sends.reverb', room * lerp(1, s.room ?? 1, x) + (s.roomUp || 0) * x);
  if (slot.instrument?.type === 'sampler') cap('attack', own('attack') + (s.fade || 0) * x);
  Object.assign(put, eqRows(slot.eq, (s.high || 0) * x, (s.low || 0) * x, KINDS[kind].from));
  for (const p of (Array.isArray(meta?.params) ? meta.params : [])) {
    const by = { cutoff: s.cutoff, tone: s.tone, attack: s.attack, drive: s.drive, click: s.click }[p.key];
    const both = [KINDS[kind].left, KINDS[kind].right].some((e) => e[p.key] !== undefined);
    if (!both || !Number.isFinite(p.min) || !Number.isFinite(p.max)) continue;
    const v = Number(slot.params?.[p.key] ?? p.default);
    if (!Number.isFinite(v)) continue;
    let to = v;
    if (k && by !== undefined) {
      to = p.key === 'cutoff' ? v * 2 ** (by * x) : p.key === 'attack' ? v * lerp(1, by, x)
        : v + by * x * (p.key === 'tone' ? p.max : 1);
    }
    put[`params.${p.key}`] = keep(Math.min(p.max, Math.max(p.min, to)));
  }
  return put;
}

/** Slot-relative rows → a copy of the slot with them in, and without its `knob`. */
export function withRows(slot, rows) {
  const { knob: _k, ...out } = slot;
  for (const [rel, v] of Object.entries(rows)) {
    const segs = rel.split('.');
    let o = out;
    for (const s of segs.slice(0, -1)) o = o[s] = { ...o[s] };
    o[segs[segs.length - 1]] = v;
  }
  return out;
}

/**
 * The slot as the engine gets it in a song's patch. At rest: the slot itself (without the field).
 * @param {object} slot @param {object|null} meta @returns {object}
 */
export function knobSlot(slot, meta) {
  if (!slot || slot.knob === undefined) return slot;
  if (knobOf(slot.knob)) return withRows(slot, knobRows(slot, meta, slot.knob));
  const { knob: _k, ...rest } = slot;
  return rest;
}
