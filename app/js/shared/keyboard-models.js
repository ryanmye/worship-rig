// Starter touch curves for common keyboard models (TOUCH3, DECISIONS D51). Pure: no DOM, no Web Audio.
//
// Each entry is a curve someone posted for their own keyboard, copied as numbers only (no text), with where it came
// from, the date, and the keyboard's own touch setting the poster used (null when the post doesn't say). They are
// starting points: none has been checked on real hardware here, and the UI says so (MODEL_CAVEAT). A model with no
// public numeric curve has no entry (IO-2.0 "Lane TOUCH3": a model with no public curve gets none); the lane's
// LANE.md / CONTRACT_CHANGES "TOUCH3 (D51)" list the models searched for and left out.
//
// Matching a MIDI name (Web MIDI / CoreMIDI `name`, plus the port's `manufacturer`) is deliberately strict:
//   - a confident match needs the model's own token ("FP-10", "P-45", "ES110", "KeyLab 88 MkII", …) in the name;
//   - a brand with no model token ("Roland Digital Piano", "CASIO USB-MIDI", "Digital Piano" from Yamaha) is only a
//     family: several models send that name, so Rig offers nothing and the menu picks nothing;
//   - a generic name ("USB MIDI", "MIDI Device", "Digital Piano") matches nothing;
//   - a name that also names another brand, or two different models, matches nothing confidently.
import { validCurve, sameCurve } from './velocity-cal.js';

/** Shown with every starter curve (D51). */
export const MODEL_CAVEAT = 'A starting point, not checked on real hardware.';

/** Brands the matcher knows (a name with another brand's token never matches a model of this table). */
export const BRANDS = Object.freeze(['Roland', 'Yamaha', 'Kawai', 'Casio', 'Arturia', 'Korg', 'M-Audio',
  'Native Instruments', 'Nord', 'Novation', 'Akai', 'Alesis', 'Studiologic', 'Nektar', 'Kurzweil', 'Medeli', 'Donner',
  'Williams', 'Behringer']);
const BRAND_RE = Object.freeze(Object.fromEntries([...new Set(BRANDS)].map((b) => [b,
  new RegExp(`(?<![0-9a-z])${b.replace('-', '-?').replace(' ', '\\s?')}(?![0-9a-z])`, 'i')])));

/** A model token: not inside a longer word or number ("FP-10" is not "FP-100" and not "XFP-10"). */
const tok = (body, suffix = '') => new RegExp(`(?<![0-9a-z])${body}${suffix ? `(?:${suffix})?` : ''}(?![0-9a-z])`, 'i');

const FORUM = 'Pianoteq forum';
/** A forum post: who posted it, when (ISO date), and the topic's query ("id=6745" or a post's "pid=…"). */
const post = (who, date, q) => ({ site: FORUM, who, date, url: `https://forum.modartt.com/viewtopic.php?${q}` });
/**
 * @typedef {{in:number[], out:number[]}} Curve
 * @typedef {Readonly<{id:string, brand:string, model:string, name:string, variant?:string, match:readonly RegExp[],
 *   points:Readonly<Curve>, assumes:string|null, source:Readonly<{site:string, who:string, date:string, url:string}>,
 *   note?:string}>} KeyboardModel
 */
const def = (o) => Object.freeze({
  ...o,
  name: `${o.brand} ${o.model}${o.variant ? ` (${o.variant})` : ''}`,
  match: Object.freeze(o.match),
  points: Object.freeze({ in: Object.freeze(o.points[0]), out: Object.freeze(o.points[1]) }),
  source: Object.freeze(o.source),
});

/**
 * The table, in menu order (by brand). The first entry of a model is the one offered on connection; a second entry
 * of the same model is a variant in the menu only. All curves were read from forum.modartt.com (Pianoteq's forum)
 * on 2026-11-28, each twice (once summarised, once verbatim).
 * @type {readonly KeyboardModel[]}
 */
export const KEYBOARD_MODELS = Object.freeze([
  def({ id: 'roland-fp10', brand: 'Roland', model: 'FP-10', match: [tok('FP-?10')],
    // posted as (x, y) pairs: (0,0)(15,27)(30,47)(50,62)(70,75)(90,90)(127,127)
    points: [[0, 15, 30, 50, 70, 90, 127], [0, 27, 47, 62, 75, 90, 127]], assumes: 'Key Touch Medium',
    source: post('YvesTh', '2021-07-15', 'id=6745') }),
  def({ id: 'roland-fp10-b', brand: 'Roland', model: 'FP-10', variant: 'second curve', match: [tok('FP-?10')],
    points: [[0, 1, 18, 32, 50, 108, 127], [0, 0, 30, 57, 84, 127, 127]], assumes: null,
    source: post('Canon_D', '2022-09-15', 'id=9765') }),
  def({ id: 'roland-fp30', brand: 'Roland', model: 'FP-30', match: [tok('FP-?30')],
    points: [[0, 5, 7, 10, 14, 18, 24, 32, 127], [0, 5, 10, 21, 33, 41, 47, 56, 127]], assumes: 'Key Touch Medium',
    note: 'Made for the FP-30 (not the FP-30X) with Pianoteq’s Dynamics at 50 dB.',
    source: post('Awfa', '2021-11-14', 'id=6745') }),
  def({ id: 'yamaha-p45', brand: 'Yamaha', model: 'P-45', match: [tok('P-?45', 'B')],
    points: [[0, 18, 108, 127], [0, 0, 127, 127]], assumes: 'Touch Medium',
    source: post('Jolivier', '2025-02-21', 'id=4527') }),
  def({ id: 'yamaha-p515', brand: 'Yamaha', model: 'P-515', match: [tok('P-?515', 'B|WH')],
    points: [[0, 8, 18, 31, 50, 74, 104], [0, 5, 15, 30, 54, 86, 127]], assumes: 'Touch Medium (the default)',
    source: post('sigasa', '2021-10-05', 'id=6749') }),
  def({ id: 'kawai-es110', brand: 'Kawai', model: 'ES110', match: [tok('ES-?110')],
    points: [[7, 29, 53, 87, 99, 105, 127], [0, 20, 48, 97, 119, 127, 127]], assumes: null,
    source: post('minor7add9', '2018-11-22', 'id=5226') }),
  def({ id: 'kawai-es100', brand: 'Kawai', model: 'ES100', match: [tok('ES-?100')],
    points: [[0, 16, 32, 48, 64, 80, 96, 111, 127], [0, 10, 28, 50, 72, 93, 112, 124, 127]], assumes: null,
    source: post('jtsn', '2015-02-21', 'id=3298') }),
  def({ id: 'kawai-es7', brand: 'Kawai', model: 'ES7', match: [tok('ES-?7')],
    points: [[0, 5, 26, 51, 83, 112, 127], [0, 0, 32, 64, 96, 124, 127]], assumes: null,
    source: post('sandalholme', '2014-10-08', 'id=3150') }),
  def({ id: 'kawai-mp11se', brand: 'Kawai', model: 'MP11SE', match: [tok('MP-?11\\s?SE')],
    points: [[10, 20, 40, 63, 73, 98, 114, 127], [0, 19, 34, 54, 64, 95, 110, 117]], assumes: null,
    note: 'The poster tops it out at 117.',
    source: post('Stephen_Doonan', '2020-04-04', 'id=7306') }),
  def({ id: 'casio-pxs3000', brand: 'Casio', model: 'PX-S3000', match: [tok('PX-?S\\s?3000', 'BK|WE|RD')],
    points: [[0, 38, 72, 103, 127], [0, 23, 53, 85, 127]], assumes: null,
    source: post('kybdsammer', '2021-11-01', 'id=6631') }),
  def({ id: 'casio-pxs5000', brand: 'Casio', model: 'PX-S5000', match: [tok('PX-?S\\s?5000', 'BK|WE|HM')],
    points: [[1, 25, 127], [1, 35, 127]], assumes: 'Touch Medium (the default)',
    source: post('sigasa', '2023-10-31', 'pid=993458') }),
  def({ id: 'casio-pxs7000', brand: 'Casio', model: 'PX-S7000', match: [tok('PX-?S\\s?7000', 'BK|WE|HM')],
    points: [[0, 10, 127], [0, 30, 127]], assumes: 'Touch Heavy 2',
    source: post('sigasa', '2025-08-02', 'id=12524') }),
  def({ id: 'arturia-keylab88mk2', brand: 'Arturia', model: 'KeyLab 88 MkII',
    // touch3-skeptic S2: Arturia's own pages write both "KeyLab 88 MkII" and "KeyLab mkII 88"
    match: [tok('Key\\s?Lab\\s?(?:88\\s?Mk\\s?(?:II|2)|Mk\\s?(?:II|2)\\s?88)')],
    points: [[0, 14, 27, 37, 52, 72, 98, 113, 127], [1, 8, 24, 41, 65, 85, 106, 118, 127]], assumes: null,
    source: post('decredis', '2019-10-29', 'id=6899') }),
]);

/**
 * touch3-skeptic S1: a controller's DAW / control-surface port ("KeyLab mkII 88 DAW", Windows' "MIDIIN2 (…)") is the
 * same keyboard's second port: it sends no notes, so it never gets an offer or a guess (the MIDI port does).
 */
const CONTROL_PORT_RE = /(?<![0-9a-z])(?:DAW|MCU|HUI)(?![0-9a-z])|^\s*MIDIIN[2-9]/i;
/**
 * touch3-skeptic S3: the words a port name may hold besides the brand and still say nothing about the model
 * ("Roland Digital Piano", "CASIO USB-MIDI", "Digital Piano Port 1"). A name with anything else left ("Arturia
 * KeyStep 37", "Roland FP-30X") names a model this table doesn't have: nothing, not a family.
 */
const GENERIC_WORD_RE = /^(?:digital|piano|keyboard|usb|midi|ble|bt|bluetooth|port\d{0,2}|device|in|input|\d{1,2})$/i;
/** @param {string} n  a port name @returns {boolean} only the brand and generic words */
function genericName(n) {
  let rest = n;
  for (const re of Object.values(BRAND_RE)) rest = rest.replace(new RegExp(re.source, 'gi'), ' ');
  return rest.split(/[\s\-_()[\]/:,.]+/).filter(Boolean).every((w) => GENERIC_WORD_RE.test(w));
}

/**
 * The model name with its article, for a sentence ("a Roland FP-10", "an Arturia KeyLab 88 MkII").
 * @param {KeyboardModel} model
 * @returns {string}
 */
export function aModel(model) {
  return `${/^[aeiou]/i.test(model.name) ? 'an' : 'a'} ${model.name}`;
}

/**
 * A table entry by id, or null.
 * @param {string} id
 * @returns {KeyboardModel|null}
 */
export function keyboardModel(id) {
  return KEYBOARD_MODELS.find((m) => m.id === id) || null;
}

/** Brands present in the table, in menu order. */
export const MODEL_BRANDS = Object.freeze([...new Set(KEYBOARD_MODELS.map((m) => m.brand))]);

/**
 * What a MIDI port's name says about the keyboard behind it.
 *   - `{kind:'model', model}`: the name carries one model's own token (and no other brand): a confident match;
 *   - `{kind:'family', brand, models}`: a brand the table knows, but no single model (Roland's pianos all send
 *     "Roland Digital Piano"): no offer;
 *   - null: nothing (a generic "USB MIDI", an unknown keyboard, a name naming two brands).
 * @param {string} name  the port name (settings.keyboards key)
 * @param {string} [manufacturer]  the port's manufacturer, when known (Web MIDI `manufacturer`)
 * @returns {{kind:'model', model:KeyboardModel} | {kind:'family', brand:string, models:KeyboardModel[]} | null}
 */
export function matchKeyboard(name, manufacturer = '') {
  // touch3-skeptic S4: compare in one form (fullwidth letters, typographic hyphens / dashes and minus as ASCII)
  const n = typeof name === 'string' ? name.normalize('NFKC').replace(/[\u2010-\u2015\u2212]/g, '-') : '';
  if (!n || n.startsWith('@')) return null; // '@computer': the on-screen and computer keys
  if (CONTROL_PORT_RE.test(n)) return null; // touch3-skeptic S1
  const text = `${n} ${typeof manufacturer === 'string' ? manufacturer : ''}`;
  const brands = Object.keys(BRAND_RE).filter((b) => BRAND_RE[b].test(text));
  if (brands.length > 1) return null;
  // the model token must be in the name itself (a manufacturer string names a company, not a model)
  const hits = KEYBOARD_MODELS.filter((m) => m.match.some((re) => re.test(n))
    && (!brands.length || brands[0] === m.brand));
  const models = [...new Set(hits.map((m) => `${m.brand} ${m.model}`))];
  if (models.length === 1) return { kind: 'model', model: hits[0] };
  // a family: two of the table's models of one brand, or a brand with only generic words (touch3-skeptic S3)
  const brand = models.length > 1 ? [...new Set(hits.map((m) => m.brand))] : genericName(n) ? brands : [];
  if (brand.length === 1 && MODEL_BRANDS.includes(brand[0])) {
    return { kind: 'family', brand: brand[0], models: KEYBOARD_MODELS.filter((m) => m.brand === brand[0]) };
  }
  return null;
}

/**
 * The model to offer when this keyboard connects, or null: only a confident match, only for a keyboard that plays
 * no curve of its own yet (no points, no older curve, no Fixed), and only once per device (`modelOffered`, saved when
 * the offer is shown).
 * @param {string} name
 * @param {object|null|undefined} entry  settings.keyboards[name]
 * @param {string} [manufacturer]
 * @returns {KeyboardModel|null}
 */
export function starterOffer(name, entry, manufacturer = '') {
  const e = entry && typeof entry === 'object' ? entry : {};
  if (e.modelOffered === true || e.velocity || e.touch || e.fixed !== undefined) return null;
  const m = matchKeyboard(name, manufacturer);
  return m && m.kind === 'model' ? m.model : null;
}

/**
 * The store.setKeyboard() fields that put a model's curve on a keyboard, and the fields that undo it. Only the
 * curve changes: the Shape sliders (`adjust`), the key balance and Fixed stay as they are (IO-2.0 "Lane TOUCH3").
 * @param {object|null|undefined} entry  settings.keyboards[name] before
 * @param {KeyboardModel} model
 * @returns {{apply:{velocity:Curve, touch:null}, undo:{velocity:Curve|null, touch:object|null}}}
 */
export function starterWrite(entry, model) {
  const e = entry && typeof entry === 'object' ? entry : {};
  const copy = (c) => ({ in: c.in.slice(), out: c.out.slice() });
  return {
    apply: { velocity: copy(model.points), touch: null },
    undo: {
      velocity: e.velocity ? copy(e.velocity) : null,
      touch: e.touch && typeof e.touch === 'object' ? { ...e.touch } : null,
    },
  };
}

/**
 * The table entry whose curve this is, or null (the keyboard row's summary names it).
 * @param {Curve|null|undefined} curve
 * @returns {KeyboardModel|null}
 */
export function modelOfCurve(curve) {
  if (!curve) return null;
  return KEYBOARD_MODELS.find((m) => sameCurve(m.points, curve)) || null;
}

/**
 * Where a curve came from, for the UI: "From YvesTh on the Pianoteq forum, 2021-07-15. A starting point, not checked
 * on real hardware."
 * @param {KeyboardModel} model
 * @returns {string}
 */
export function modelSourceText(model) {
  return `From ${model.source.who} on the ${model.source.site}, ${model.source.date}. ${MODEL_CAVEAT}`;
}

/**
 * The keyboard's own touch setting the curve was made with, for the UI.
 * @param {KeyboardModel} model
 * @returns {string}
 */
export function modelAssumesText(model) {
  return model.assumes
    ? `Made with the keyboard’s own touch at ${model.assumes}: set it there first.`
    : 'The post doesn’t say which of the keyboard’s own touch settings it was made with: start from its default.';
}

/** Every table curve, checked (unit tests; a bad row would be refused by store.setKeyboard). */
export function checkTable() {
  return KEYBOARD_MODELS.map((m) => ({ id: m.id, ok: !!validCurve(m.points) }));
}
