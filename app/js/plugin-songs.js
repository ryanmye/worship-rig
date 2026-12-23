// SONGMAKE (plugin API 1.4, Rig 2.5; rigbuild/playnotes/SONGMAKE.md, SDK spec/api.md §9.10): an integration with
// `permissions.songs` has Rig make the songs it describes (songs.make), reads them back (songs.list, songs.read), takes
// them away (songs.remove) and asks which instruments there are (instruments.find). Swift (RigPluginSongs) checked the
// permission, the kind, the rate, the call's shape and, for `force`, the user's own input just before, and
// stamped `from` ({plugin, name}); this file is the authority on the library.
//
// What a plugin sends never reaches the store as it is: buildSong makes a new Song from the fields it knows, one by
// one, each brought into its PARAMS row's range, and store.putPluginSong normalises that once more. So a call can't make a
// field Rig doesn't know, and no text of it is ever used as a path or an address.
// Never: touch a song the plugin didn't make, a setlist, a snapshot or a setting; select a song.
//
// Loaded on the first call only (main.js), and by Settings › Plugins › <name> for its Remove.
import { mod12, keyName } from './shared/music.js';
import { PARAMS, clamp, isOffValue, MAX_SLOTS } from './shared/params.js';
import { stableStringify, hash53 } from './shared/patch-packs.js';
import { stageName, kindOf, INSTRUMENT_KINDS } from './shared/instrument-names.js';
import { cleanPluginText, cleanPluginName } from './shared/plugin-text.js';
import { libraryPlaces } from './views/components/instrument-catalog.js';
import { parseKey } from './plugin-setlist.js';
import { blankSong } from './presets.js';
import { normalizeSong, validReach } from './store.js';

export const MAX_OWNED = 64;
export const NAME_MAX = 60;
export const NOTES_MAX = 2000;
export const WISHES_MAX = 8;
export const PARAMS_MAX = 64;
export const FIND_MAX = 50;
/** The longest instrument id or name in a wish or a search. */
export const TEXT_MAX = 300;
/** `pack` of Rig's built-in instruments. */
export const BUILT_IN_PACK = 'Worship Rig';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const clone = (v) => JSON.parse(JSON.stringify(v));
const refuse = (error, message) => ({ ok: false, error, message });
class Refusal extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
const bad = (message) => new Refusal('invalid', message);

// ------------------------------------------------------------------------------------------------ the format
const ROWS = new Map(PARAMS.map((e) => [e.path, e]));
/** A place's own names → the rows of `slots.<i>.…`. */
const PLACE_ROWS = Object.freeze({
  level: 'gain', pan: 'pan', width: 'width', octave: 'octave', transpose: 'transpose', velocity: 'velocityCurve',
  mono: 'mono', sustain: 'sustain', pedalHold: 'pedalHold', attack: 'attack', release: 'release',
});
/** Rows with one name more: {sends: {reverb: row, …}, touch: {…}, eq: {low: row, …, b1: {on: row, …}}}. */
const NESTED = {};
for (const e of PARAMS) {
  const m = /^slots\.<i>\.(sends|touch|eq)\.(.+)$/.exec(e.path);
  if (!m) continue;
  const segs = m[2].split('.');
  let o = NESTED[m[1]] ||= {};
  for (const s of segs.slice(0, -1)) o = o[s] ||= {};
  o[segs[segs.length - 1]] = e;
}
const PLACE_KEYS = Object.freeze(['instrument', 'empty', 'muted', 'range', 'reach', 'fixedVelocity', 'params',
  ...Object.keys(PLACE_ROWS), ...Object.keys(NESTED)]);
/** {reverb: {size: row, …, level: row}, …}: `level` is Rig's returnGain. */
const FX_ROWS = {};
/** SHIMMER (D77): not in the format: API 1.4 is out, and Rig 2.5 refuses a song with a field it doesn't know. */
const NOT_IN_FORMAT = new Set(['fx.reverb.shimmer', 'fx.reverb.shimmerFifth']);
for (const e of PARAMS) {
  if (NOT_IN_FORMAT.has(e.path)) continue;
  const m = /^fx\.([a-z]+)\.([A-Za-z]+)$/.exec(e.path);
  if (m) (FX_ROWS[m[1]] ||= {})[m[2] === 'returnGain' ? 'level' : m[2]] = e;
}
const SONG_KEYS = Object.freeze(['key', 'tempo', 'volume', 'notes', 'halfMemory', 'places', 'fx']);
/** A row as Swift checks it: "n" a number, "b" true or false, a list of the words it takes ("#": a number too). */
const shapeOf = (tree) => Object.fromEntries(Object.entries(tree).map(([k, e]) => [k,
  typeof e.path !== 'string' ? shapeOf(e) : e.unit === 'bool' ? 'b' : e.enum ? [...e.enum]
    : e.words ? [...e.words, '#'] : 'n']));
/** The format's rows and words: RigPluginSongPolicy.swift has this as JSON (test/unit/plugins/songs.test.mjs). */
export const formatShape = () => ({
  place: shapeOf({ ...NESTED,
    ...Object.fromEntries(Object.entries(PLACE_ROWS).map(([k, rel]) => [k, ROWS.get(`slots.<i>.${rel}`)])) }),
  fx: shapeOf(FX_ROWS), kinds: [...INSTRUMENT_KINDS],
});

const only = (o, keys, at) => {
  for (const k of Object.keys(o)) if (!keys.includes(k)) throw bad(`${at}: unknown field ${String(k).slice(0, 40)}`);
};
/** A row's value as the store keeps it: its type must fit, a number is brought into its range (like an import). */
function rowValue(e, v, at) {
  if (e.unit === 'bool') {
    if (typeof v !== 'boolean') throw bad(`${at}: true or false`);
    return v;
  }
  if (e.unit === 'enum') {
    if (!e.enum.includes(v)) throw bad(`${at}: one of ${e.enum.join(', ')}`);
    return v;
  }
  if (e.words && e.words.includes(v)) return v;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw bad(`${at}: a number`);
  return clamp(e.path.replace('<i>', '0'), v);
}
/** {name: value | {…}} by a tree of rows; a value that means "off" is left out, as the store keeps it. */
function rowTree(tree, raw, at) {
  if (!isObj(raw)) throw bad(`${at}: an object`);
  only(raw, Object.keys(tree), at);
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const e = tree[k];
    out[k] = typeof e.path === 'string' ? rowValue(e, v, `${at}.${k}`) : rowTree(e, v, `${at}.${k}`);
  }
  return out;
}

/** Plain text of several lines: controls and what cleanPluginText drops go, line ends stay. */
function cleanNotes(s) {
  return s.replace(/\r\n?/g, '\n').split('\n').map((l) => cleanPluginText(l.replace(/\t/g, ' '), NOTES_MAX)).join('\n')
    .trimEnd();
}

/** One wish: {id?, name?, kind?}, at least one of them. */
function wishOf(w, at) {
  if (!isObj(w)) throw bad(`${at}: {id?, name?, kind?}`);
  only(w, ['id', 'name', 'kind'], at);
  const out = {};
  for (const k of ['id', 'name']) {
    if (w[k] === undefined) continue;
    if (typeof w[k] !== 'string' || !w[k].trim() || w[k].length > TEXT_MAX) {
      throw bad(`${at}.${k}: 1-${TEXT_MAX} characters`);
    }
    out[k] = w[k];
  }
  if (w.kind !== undefined) {
    if (!INSTRUMENT_KINDS.includes(w.kind)) throw bad(`${at}.kind: one of ${INSTRUMENT_KINDS.join(', ')}`);
    out.kind = w.kind;
  }
  if (!Object.keys(out).length) throw bad(`${at}: an id, a name or a kind`);
  return out;
}

function placeOf(p, at) {
  if (!isObj(p)) throw bad(`${at}: an object`);
  only(p, PLACE_KEYS, at);
  if (!Array.isArray(p.instrument) || !p.instrument.length) throw bad(`${at}.instrument: a list of wishes`);
  if (p.instrument.length > WISHES_MAX) {
    throw new Refusal('too-large', `${at}.instrument: at most ${WISHES_MAX} wishes`);
  }
  const out = { wishes: p.instrument.map((w, i) => wishOf(w, `${at}.instrument[${i}]`)), empty: false, muted: false,
    slot: {}, params: {} };
  for (const k of ['empty', 'muted']) {
    if (p[k] === undefined) continue;
    if (typeof p[k] !== 'boolean') throw bad(`${at}.${k}: true or false`);
    out[k] = p[k];
  }
  // what is left out is the row's own default, never the default of the place's role in Rig (its Bass place is mono)
  for (const [name, rel] of Object.entries(PLACE_ROWS)) {
    const e = ROWS.get(`slots.<i>.${rel}`);
    if (p[name] !== undefined) out.slot[rel] = rowValue(e, p[name], `${at}.${name}`);
    else if (!e.optional && !e.offAbsent && rel !== 'width') out.slot[rel] = e.default;
  }
  out.slot.lowNote = 0;
  out.slot.highNote = 127;
  if (p.range !== undefined) {
    if (!Array.isArray(p.range) || p.range.length !== 2) throw bad(`${at}.range: [low, high]`);
    const r = p.range.map((v, i) => rowValue(ROWS.get(`slots.<i>.${i ? 'high' : 'low'}Note`), v, `${at}.range[${i}]`));
    [out.slot.lowNote, out.slot.highNote] = r[0] <= r[1] ? r : [r[1], r[0]];
  }
  if (p.reach !== undefined) { // LEAN (D94, API 1.6)
    out.slot.reach = validReach(p.reach);
    if (!out.slot.reach) throw bad(`${at}.reach: [low, high], whole keys 0-127`);
  }
  if (p.fixedVelocity !== undefined) {
    const v = p.fixedVelocity;
    if (typeof v !== 'number' || !Number.isFinite(v)) throw bad(`${at}.fixedVelocity: a number`);
    out.slot.fixedVelocity = Math.min(127, Math.max(1, Math.round(v)));
  }
  out.slot.sends = { reverb: 0, delay: 0, chorus: 0,
    ...(p.sends === undefined ? {} : rowTree(NESTED.sends, p.sends, `${at}.sends`)) };
  for (const k of ['touch', 'eq']) if (p[k] !== undefined) out.slot[k] = rowTree(NESTED[k], p[k], `${at}.${k}`);
  if (p.params !== undefined) {
    if (!isObj(p.params)) throw bad(`${at}.params: an object`);
    const all = Object.entries(p.params);
    if (all.length > PARAMS_MAX) throw new Refusal('too-large', `${at}.params: at most ${PARAMS_MAX}`);
    for (const [k, v] of all) {
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k)) throw bad(`${at}.params: a control's key`);
      if (typeof v === 'number' ? !Number.isFinite(v) : typeof v !== 'boolean') {
        throw bad(`${at}.params.${k}: a number, true or false`);
      }
    }
    out.params = Object.fromEntries(all);
  }
  return out;
}

/**
 * A plugin's `song`, checked and read. Throws a Refusal.
 * @param {*} raw
 * @returns {{key:{pc:number, minor:boolean}, tempo:number|null, volume:number, notes:string, places:object[],
 *   fx:object}}
 */
export function parseSong(raw) {
  if (!isObj(raw)) throw bad('song: an object');
  only(raw, SONG_KEYS, 'song');
  const out = { key: { pc: 0, minor: false }, tempo: null, volume: ROWS.get('master.volume').default, notes: '',
    places: [], fx: {} };
  if (raw.key !== undefined) {
    out.key = parseKey(raw.key);
    if (!out.key) throw bad('song.key: a key name like G, Bb or F#m');
  }
  if (raw.tempo !== undefined && raw.tempo !== null) {
    if (typeof raw.tempo !== 'number' || !Number.isFinite(raw.tempo)) throw bad('song.tempo: a number');
    out.tempo = Math.min(300, Math.max(30, raw.tempo));
  }
  if (raw.volume !== undefined) out.volume = rowValue(ROWS.get('master.volume'), raw.volume, 'song.volume');
  if (raw.notes !== undefined) {
    if (typeof raw.notes !== 'string') throw bad('song.notes: text');
    if (raw.notes.length > NOTES_MAX) throw new Refusal('too-large', `song.notes: at most ${NOTES_MAX} characters`);
    out.notes = cleanNotes(raw.notes);
  }
  if (raw.halfMemory !== undefined) { // LEAN (D94, API 1.6)
    if (typeof raw.halfMemory !== 'boolean') throw bad('song.halfMemory: true or false');
    out.halfMemory = raw.halfMemory;
  }
  if (!Array.isArray(raw.places) || !raw.places.length) throw bad(`song.places: 1-${MAX_SLOTS} places`);
  if (raw.places.length > MAX_SLOTS) throw new Refusal('too-large', `song.places: at most ${MAX_SLOTS}`);
  out.places = raw.places.map((p, i) => placeOf(p, `places[${i}]`));
  if (raw.fx !== undefined) {
    if (!isObj(raw.fx)) throw bad('song.fx: an object');
    only(raw.fx, Object.keys(FX_ROWS), 'fx');
    for (const [unit, v] of Object.entries(raw.fx)) out.fx[unit] = rowTree(FX_ROWS[unit], v, `fx.${unit}`);
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ instruments
/** A name as wishes and searches compare it: no accents, no case, single spaces. */
export const foldName = (s) => String(s ?? '').normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase()
  .replace(/\s+/g, ' ').trim();
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * engine.listInstruments() as a plugin sees it, in the order wishes prefer: Rig's own in Rig's order, then the user's
 * by name, then by id. A name is found by all its spellings: whole, as Perform shows it, and without a source tag.
 * @param {object[]} list
 * @param {Map<string,string>|null} [packOf] user instrument id (without 'user:') → its folder
 * @returns {Array<{id:string, ref:object, name:string, kind:string, pack:string, names:string[], params:object[]}>}
 */
export function catalogOf(list, packOf = null) {
  const entries = (Array.isArray(list) ? list : []).filter((e) => isObj(e) && isObj(e.ref)
    && typeof e.ref.type === 'string' && typeof e.ref.id === 'string');
  const places = libraryPlaces(entries);
  const own = [];
  const user = [];
  for (const e of entries) {
    const id = `${e.ref.type}:${e.ref.id}`;
    const p = places.get(id);
    const name = cleanPluginText(p ? p.short : stageName(e.name || e.ref.id, e.ref), 80) || id;
    const pack = p ? cleanPluginText(p.source || packOf?.get(e.ref.id.slice(5)) || p.library, 64) : BUILT_IN_PACK;
    const names = [...new Set([foldName(name), foldName(e.name), foldName(stageName(e.name, e.ref))])].filter(Boolean);
    (p ? user : own).push({ id, ref: { type: e.ref.type, id: e.ref.id }, name, kind: kindOf(e), pack, names,
      params: Array.isArray(e.params) ? e.params : [] });
  }
  user.sort((a, b) => cmp(a.names[0], b.names[0]) || cmp(a.id, b.id));
  return [...own, ...user];
}

/**
 * The instrument for a place's wishes: the first wish's id, then its name, then its kind, then the next wish.
 * @param {object[]} wishes
 * @param {ReturnType<typeof catalogOf>} catalog
 * @returns {{it:object, by:'id'|'name'|'kind', wish:number}|null}
 */
export function resolveWishes(wishes, catalog) {
  for (let i = 0; i < wishes.length; i++) {
    const w = wishes[i];
    const by = (how, test) => {
      const it = catalog.find(test);
      return it ? { it, by: how, wish: i } : null;
    };
    const name = w.name === undefined ? '' : foldName(w.name);
    const r = (w.id !== undefined && by('id', (x) => x.id === w.id))
      || (name && by('name', (x) => x.names.includes(name)))
      || (w.kind !== undefined && by('kind', (x) => x.kind === w.kind));
    if (r) return r;
  }
  return null;
}
/** The first wish was met: by its id or name, or by its kind when that is all it asked for. */
const metFirst = (r, wishes) => !!r && r.wish === 0
  && (r.by !== 'kind' || (wishes[0].id === undefined && wishes[0].name === undefined));

/** Search: every word of `name` in the name, an exact name first, then one that starts with it. */
export function findInstruments(catalog, { name, kind, limit = FIND_MAX }) {
  const q = name === undefined ? '' : foldName(name);
  const words = q ? q.split(' ') : [];
  const rank = (x) => (!q ? 0 : x.names.includes(q) ? 0 : x.names.some((n) => n.startsWith(q)) ? 1 : 2);
  const hits = catalog.map((x, i) => ({ x, i, r: rank(x) }))
    .filter(({ x }) => (kind === undefined || x.kind === kind)
      && (!words.length || x.names.some((n) => words.every((w) => n.includes(w)))))
    .sort((a, b) => a.r - b.r || a.i - b.i);
  return {
    instruments: hits.slice(0, limit).map(({ x }) => ({ id: x.id, name: x.name, kind: x.kind, pack: x.pack })),
    more: hits.length > limit,
  };
}

/** The instrument's own controls among `params`, each in its range. */
function fitParams(params, it) {
  const out = {};
  for (const [k, v] of Object.entries(params)) {
    const d = it.params.find((x) => isObj(x) && x.key === k);
    if (!d) continue;
    if (typeof v !== typeof d.default) continue;
    if (typeof v === 'boolean') {
      out[k] = v;
      continue;
    }
    const n = Math.min(Number.isFinite(d.max) ? d.max : v, Math.max(Number.isFinite(d.min) ? d.min : v, v));
    out[k] = d.step === 1 ? Math.round(n) : n;
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ building, reading
/**
 * The Song for a parsed format, with the instruments that are here.
 * @param {string} name
 * @param {ReturnType<typeof parseSong>} p
 * @param {ReturnType<typeof catalogOf>} catalog
 * @returns {{song:object, missing:object[], filled:number}}
 */
export function buildSong(name, p, catalog) {
  const missing = [];
  let filled = 0;
  const slots = p.places.map((pl, place) => {
    if (pl.empty) return null;
    const r = resolveWishes(pl.wishes, catalog);
    const first = metFirst(r, pl.wishes);
    if (!first) {
      const m = { place, wanted: pl.wishes[0] };
      if (r) m.used = { id: r.it.id, name: r.it.name, kind: r.it.kind, by: r.by };
      missing.push(m);
    }
    if (!r) return null;
    filled += 1;
    const slot = { instrument: { ...r.it.ref }, ...pl.slot, bendEnabled: r.it.ref.type !== 'sampler',
      params: first ? fitParams(pl.params, r.it) : {} };
    // muted: the store's own form, the level kept beside it
    if (pl.muted) Object.assign(slot, { gain: 0, muted: true, gainBeforeMute: slot.gain });
    return slot;
  });
  const song = blankSong({ name, notes: p.notes, playIn: p.key.pc, hearIn: p.key.pc, minor: p.key.minor,
    tempo: p.tempo });
  delete song.id;
  song.patch.slots = slots;
  if (p.halfMemory) song.patch.halfMemory = true;
  song.patch.fx.master.volume = p.volume;
  for (const [unit, vals] of Object.entries(p.fx)) {
    const u = song.patch.fx[unit] ||= {};
    for (const [k, v] of Object.entries(vals)) {
      if (!isOffValue(FX_ROWS[unit][k].path, v)) u[k === 'level' ? 'returnGain' : k] = v;
    }
  }
  return { song, missing, filled };
}

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
function readTree(tree, v) {
  const out = {};
  if (!isObj(v)) return out;
  for (const [k, e] of Object.entries(tree)) {
    const x = v[k];
    if (typeof e.path === 'string') {
      if (x !== undefined && x !== null) out[k] = x;
    } else if (isObj(x)) out[k] = readTree(e, x);
  }
  return out;
}
/**
 * A library song in the plugin format, as it is now. What the format has no word for is left out.
 * @param {object} song
 * @param {ReturnType<typeof catalogOf>} catalog
 * @returns {object}
 */
export function readSong(song, catalog) {
  const byId = new Map(catalog.map((x) => [x.id, x]));
  const places = song.patch.slots.map((s) => {
    if (!s) return { instrument: [{ kind: 'other' }], empty: true };
    const id = `${s.instrument.type}:${s.instrument.id}`;
    const it = byId.get(id);
    const out = { instrument: [it ? { id, name: it.name, kind: it.kind } : { id }] };
    for (const [name, rel] of Object.entries(PLACE_ROWS)) {
      if (s[rel] !== undefined && s[rel] !== null) out[name] = s[rel];
    }
    if (s.muted === true) Object.assign(out, { level: s.gainBeforeMute, muted: true });
    out.range = [s.lowNote, s.highNote];
    if (s.reach) out.reach = [...s.reach];
    if (s.fixedVelocity !== undefined) out.fixedVelocity = s.fixedVelocity;
    out.sends = readTree(NESTED.sends, s.sends);
    for (const k of ['touch', 'eq']) if (isObj(s[k])) out[k] = readTree(NESTED[k], s[k]);
    const params = Object.fromEntries(Object.entries(s.params || {}).filter(([, v]) => typeof v !== 'string'));
    if (Object.keys(params).length) out.params = params;
    return out;
  });
  const fx = {};
  for (const [unit, rows] of Object.entries(FX_ROWS)) {
    const v = song.patch.fx[unit];
    if (!isObj(v)) continue;
    const u = readTree(rows, { ...v, level: v.returnGain });
    if (Object.keys(u).length) fx[unit] = u;
  }
  return {
    key: keyName(mod12(song.hearIn), !!song.minor), tempo: song.tempo ?? null, volume: song.patch.fx.master.volume,
    // the user's own notes may be longer than the format's
    notes: song.notes.slice(0, NOTES_MAX), ...(song.patch.halfMemory ? { halfMemory: true } : {}), places, fx,
  };
}

// ------------------------------------------------------------------------------------------------ whose, and edited
const MOVING = Object.freeze(['hearIn', 'playIn', 'transposeOctave', 'minor']);
/** What playing moves by itself: the key, the tempo, the master volume. @returns {object} pluginMade.was */
export const movingOf = (song) => ({
  hearIn: song.hearIn, playIn: song.playIn, transposeOctave: song.transposeOctave || 0, minor: !!song.minor,
  tempo: song.tempo ?? null, volume: song.patch.fx.master.volume,
});
/**
 * The hash of everything in a song that counts as the user's edit: all of it but the id, the mark, movingOf's fields
 * and the drone (a plugin has no say in it, and a replace keeps it).
 */
export function songSig(song) {
  const { id, plugin, pluginMade, tempo, drone, ...rest } = song;
  for (const k of MOVING) delete rest[k];
  const { master, ...fx } = rest.patch.fx;
  const { volume, ...others } = master || {};
  return hash53(stableStringify({ ...rest, patch: { ...rest.patch, fx: { ...fx, master: others } } }));
}
/** The user has changed this plugin's song since the plugin wrote it (or nobody can tell). */
export const isEdited = (song) => !isObj(song.pluginMade) || song.pluginMade.sig !== songSig(song);

/** `next` with what the user has moved in `cur` since the plugin wrote it (key, tempo, volume), and cur's drone. */
function keepMoved(next, cur, was) {
  const out = { ...next, drone: cur.drone };
  if (!isObj(was)) return out;
  const now = movingOf(cur);
  if (MOVING.some((k) => now[k] !== was[k])) Object.assign(out, pick(now, MOVING));
  if (now.tempo !== was.tempo) out.tempo = now.tempo;
  if (now.volume !== was.volume) out.patch = withVolume(out.patch, now.volume);
  return out;
}
const withVolume = (patch, volume) => ({ ...patch, fx: { ...patch.fx, master: { ...patch.fx.master, volume } } });

/** A plugin's songs, in library order. @param {object} state @param {string} plugin @returns {object[]} */
export const songsOf = (state, plugin) => state.songOrder.map((id) => state.songs[id])
  .filter((s) => s && s.plugin === plugin);

const LOCKED = 'Perform Lock is on';
/** Messages of one plugin this close together are one, with one Undo (LAST28, 2.8): after an update it may renew them all. */
export const TOGETHER_MS = 10000;
/**
 * Take a plugin's song out of the library, with an Undo that puts it back where it was, setlists too. For the plugin's
 * songs.remove, and for Remove on its page in Settings (which also removes one the user has edited).
 * @param {{store:object, toast?:Function}} o
 * @param {string} id
 * @param {(text:string, undo:() => boolean) => void} [offer] another way to say it
 * @returns {boolean}
 */
export function removePluginSong({ store, toast }, id, offer = (text, undo) => offerUndo({ store, toast }, text, undo)) {
  const s0 = store.get();
  const song = s0.songs[id];
  if (!song || !song.plugin || s0.settings.performLock || store.loadInfo?.readOnly) return false;
  const at = s0.songOrder.indexOf(id);
  const lists = Object.values(s0.setlists).filter((l) => l.songIds.includes(id)).map((l) => ({ id: l.id,
    before: l.songIds, after: l.songIds.filter((x) => x !== id) }));
  if (!store.deleteSong(id)) return false;
  offer(`Removed “${song.name}” from your library`, () => {
    if (store.get().songs[id]) return false;
    if (!store.putPluginSong(song, { at }).ok) return false;
    for (const l of lists) {
      const cur = store.get().setlists[l.id];
      if (cur && JSON.stringify(cur.songIds) === JSON.stringify(l.after)) store.replaceSetlistSongs(l.id, l.before);
    }
    return true;
  });
  return true;
}

/** The toast with Undo. `undo` answers false when the user has changed the song since: it stays, and that is said. */
function offerUndo({ store, toast }, text, undo) {
  if (typeof toast !== 'function') return;
  const run = () => {
    if (store.get().settings.performLock) return toast(`Not undone: ${LOCKED}.`, 'warn');
    if (!undo()) toast('Not undone: the song has changed since.', 'warn');
    return undefined;
  };
  toast(text, 'info', { ms: 8000, action: { label: 'Undo', run } });
}

const songsText = (n) => `${n} song${n === 1 ? '' : 's'}`;
/** "Moods updated 3 songs, added 2 and removed 1". @param {string} by @param {Map<string, {verb:string}>} songs */
function togetherText(by, songs) {
  const n = { updated: 0, added: 0, removed: 0 };
  for (const s of songs.values()) n[s.verb] += 1;
  const parts = Object.entries(n).filter(([, k]) => k)
    .map(([verb, k], i) => `${verb} ${i ? k : songsText(k)}`);
  return `${by} ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]}`;
}

/**
 * @param {object} o
 * @param {object} o.store
 * @param {() => object[]} o.instruments engine.listInstruments()
 * @param {Promise<*>} [o.ready] the instrument list is complete (My Samples too)
 * @param {() => Promise<Map<string,string>>} [o.packs] controller.userSamplePacks
 * @param {(text:string, kind?:string, opts?:object) => *} [o.toast]
 * @param {() => number} [o.now] ms, for tests
 * @returns {{call:(from:object, req:object) => Promise<object>}}
 */
export function createPluginSongs(o) {
  const { store } = o;
  const now = o.now || (() => Date.now());
  /** plugin id → its open message: {by, at, songs: id → {name, verb}, undos, handle} (tell). */
  const together = new Map();

  /**
   * Say what a plugin did to a song, with Undo. More of the same plugin within TOGETHER_MS goes into the message that is
   * up: one count, one Undo for all, the last change first. A song the user has changed since is left alone, and named.
   * `alone`: what the user pressed for just now (force) keeps a message, and an Undo, of its own.
   */
  function tell(from, { id, name, verb, text, undo, alone = false }) {
    if (typeof o.toast !== 'function') return;
    const by = cleanPluginName(from.name);
    let g = together.get(from.plugin);
    if (alone || !g || now() - g.at > TOGETHER_MS) {
      g = { by, songs: new Map(), undos: [], handle: null };
      if (alone) together.delete(from.plugin);
      else together.set(from.plugin, g);
    }
    g.at = now();
    const was = g.songs.get(id);
    const kept = !!was && was.verb === 'added' && verb === 'updated';
    g.songs.set(id, { name, verb: kept ? 'added' : verb });
    g.undos.push({ id, undo });
    const words = g.songs.size > 1 ? togetherText(by, g.songs) : kept ? g.text : text;
    g.text = words;
    if (g.handle?.update?.(words)) return;
    const mine = g;
    g.handle = o.toast(words, 'info', { ms: 8000, action: { label: 'Undo', run: () => undoAll(from.plugin, mine) } });
  }

  function undoAll(plugin, g) {
    if (store.get().settings.performLock) return o.toast(`Not undone: ${LOCKED}.`, 'warn');
    if (together.get(plugin) === g) together.delete(plugin);
    const stayed = new Set();
    for (const u of g.undos.splice(0).reverse()) if (!u.undo()) stayed.add(u.id);
    if (!stayed.size) return undefined;
    const names = [...g.songs].filter(([id]) => stayed.has(id)).map(([, s]) => `“${s.name}”`);
    const all = stayed.size === g.songs.size;
    const which = names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`
      : names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
    return o.toast(all && names.length === 1 ? 'Not undone: the song has changed since.'
      : all ? 'Not undone: the songs have changed since.'
        : `Undone, but not for ${which}: changed since.`, 'warn');
  }
  const readOnly = () => !!(store.loadInfo && store.loadInfo.readOnly);

  function catalog(packOf = null) {
    const c = catalogOf(o.instruments(), packOf);
    if (!c.length) throw new Refusal('failed', 'the instruments are not loaded yet: try again in a moment');
    return c;
  }
  /** No write under Perform Lock or in a read-only window. */
  function writable() {
    if (store.get().settings.performLock) throw new Refusal('locked', LOCKED);
    if (readOnly()) throw new Refusal('failed', 'the library is read-only');
  }
  function mine(from, id) {
    const s = typeof id === 'string' && has(store.get().songs, id) ? store.get().songs[id] : null;
    if (!s || s.plugin !== from.plugin) throw bad('id: no such song of this plugin');
    return s;
  }
  function put(song) {
    const r = store.putPluginSong(song);
    if (!r.ok) {
      throw r.error === 'full' ? new Refusal('too-large', 'the library is full')
        : new Refusal('failed', 'the library could not be changed');
    }
    return r.id;
  }

  function make(from, a) {
    writable();
    only(a, ['name', 'song', 'force'], 'songs.make');
    const name = typeof a.name === 'string' ? cleanPluginText(a.name, NAME_MAX) : '';
    if (!name) throw bad(`name: 1-${NAME_MAX} characters`);
    if (a.force !== undefined && typeof a.force !== 'boolean') throw bad('force: true or false');
    const parsed = parseSong(a.song);
    const state = store.get();
    const named = state.songOrder.map((id) => state.songs[id]).filter((s) => s.name === name);
    const cur = named.find((s) => s.plugin === from.plugin) || null;
    if (!cur && named.length) throw new Refusal('busy', `another song in the library is called "${name}"`);
    if (!cur && songsOf(state, from.plugin).length >= MAX_OWNED) {
      throw new Refusal('too-large', `this plugin already made ${MAX_OWNED} songs`);
    }
    if (cur && isEdited(cur) && a.force !== true) throw new Refusal('edited', `the user has changed "${name}"`);
    const built = buildSong(name, parsed, catalog());
    if (!built.filled) return { id: null, created: false, missing: built.missing };
    const by = cleanPluginName(from.name);
    let next = { ...built.song, plugin: from.plugin };
    const was = movingOf(next);
    if (cur) {
      next = keepMoved({ ...next, id: cur.id }, cur, a.force === true ? null : cur.pluginMade.was);
    }
    // the hash is of the song as the store keeps it, so it is written in two steps, both before anyone is told
    next.pluginMade = { name: by, sig: '0'.repeat(14), was };
    const probe = normalizeSong(next, cur ? cur.id : 'new');
    probe.pluginMade.sig = songSig(probe);
    if (cur && stableStringify(probe) === stableStringify(cur)) {
      return { id: cur.id, created: false, missing: built.missing };
    }
    const id = put(cur ? probe : { ...probe, id: null });
    const after = store.get().songs[id];
    tell(from, { id, name, verb: cur ? 'updated' : 'added', alone: a.force === true,
      text: cur ? `${by} updated “${name}”` : `${by} added “${name}” to your library`, undo: () => {
      const is = store.get().songs[id];
      if (!is || is.plugin !== from.plugin || isEdited(is)
        || is.pluginMade.sig !== after.pluginMade.sig) return false;
      if (!cur) return store.deleteSong(id);
      // exactly the song before, but for a key, tempo, volume or drone moved since
      const back = keepMoved(cur, is, movingOf(after));
      return store.putPluginSong(back).ok;
    } });
    return { id, created: !cur, missing: built.missing };
  }

  function remove(from, a) {
    writable();
    only(a, ['id'], 'songs.remove');
    const s = mine(from, a.id);
    if (isEdited(s)) throw new Refusal('edited', `the user has changed "${s.name}"`);
    const state = store.get();
    if (state.settings.currentSongId === s.id) throw new Refusal('busy', `"${s.name}" is the song on Perform now`);
    const list = Object.values(state.setlists).find((l) => l.songIds.includes(s.id) && l.plugin !== from.plugin);
    if (list) throw new Refusal('busy', `"${s.name}" is in a setlist this plugin didn't make`);
    if (!removePluginSong(o, s.id, (text, undo) => tell(from, { id: s.id, name: s.name, verb: 'removed', text, undo }))) throw new Refusal('failed', 'the library could not be changed');
    return null;
  }

  function read(from, a) {
    only(a, ['id'], 'songs.read');
    const s = mine(from, a.id);
    return { id: s.id, name: s.name, edited: isEdited(s), song: clone(readSong(s, catalog())) };
  }

  function list(from, a) {
    only(a, [], 'songs.list');
    return { songs: songsOf(store.get(), from.plugin).map((s) => ({ id: s.id, name: s.name, edited: isEdited(s) })),
      max: MAX_OWNED };
  }

  async function find(a) {
    only(a, ['name', 'kind', 'limit'], 'instruments.find');
    if (a.name !== undefined && (typeof a.name !== 'string' || !a.name.trim() || a.name.length > TEXT_MAX)) {
      throw bad(`name: 1-${TEXT_MAX} characters`);
    }
    if (a.kind !== undefined && !INSTRUMENT_KINDS.includes(a.kind)) {
      throw bad(`kind: one of ${INSTRUMENT_KINDS.join(', ')}`);
    }
    if (a.limit !== undefined && !(Number.isInteger(a.limit) && a.limit >= 1 && a.limit <= FIND_MAX)) {
      throw bad(`limit: 1-${FIND_MAX}`);
    }
    const packOf = await Promise.resolve(o.packs?.()).catch(() => null);
    return findInstruments(catalog(packOf instanceof Map ? packOf : null), a);
  }

  /**
   * Swift's call: {op: 'make' | 'list' | 'read' | 'remove' | 'find', args}. Never throws.
   * @param {{plugin:string, name?:string}} from stamped by Swift
   * @param {{op:string, args?:object}} req
   * @returns {Promise<{ok:boolean, ret?:*, error?:string, message?:string}>}
   */
  async function call(from, req) {
    if (!isObj(from) || typeof from.plugin !== 'string' || !from.plugin || !isObj(req)) {
      return refuse('invalid', 'bad call');
    }
    const args = req.args === undefined ? {} : req.args;
    if (!isObj(args)) return refuse('invalid', 'args: an object');
    try {
      // at launch: before My Samples are listed they would read as missing
      await Promise.resolve(o.ready).catch(() => null);
      switch (req.op) {
        case 'make': return { ok: true, ret: make(from, args) };
        case 'remove': return { ok: true, ret: remove(from, args) };
        case 'read': return { ok: true, ret: read(from, args) };
        case 'list': return { ok: true, ret: list(from, args) };
        case 'find': return { ok: true, ret: await find(args) };
        default: return refuse('invalid', 'unknown op');
      }
    } catch (err) {
      if (err instanceof Refusal) return refuse(err.code, err.message);
      console.warn('[plugins] songs call failed', err);
      return refuse('failed', 'could not change the library');
    }
  }
  return { call };
}
