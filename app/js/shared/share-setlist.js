// SHARE (Rig 2.13, D110): one file with a setlist for somebody else on the team. Pure: no DOM, no store.
//   {app:'worship-rig', kind:'setlist', schema: OLD_RIGS_REFUSE, songs:{}, exportedAt,
//    shared:{schema, songs:{s1:…}, songOrder, setlists:{set1:…}, setlistOrder, sounds:{'sampler:user:…':{name, kind}}}}
// `shared` has the shape of a library with one setlist and the songs in it, and what every sound is called, for a Rig that
// hasn't got it. The outside is for Rig 2.12 and older, which take any .json for a library and offer to put it in the
// place of their own: they read a schema from the future, say the file was made by a newer version, and change nothing.
//   setlistFile(lib, setlistId, o)  the file's document       (the sender's Rig)
//   planOf(lib, doc, o)             what adding it would do: per song used / new / beside; per missing sound a stand-in
// Personal things stay: a song is copied field by field (SONG_FIELDS), without what belongs to a computer (SLOT_LOCAL),
// a plugin's settings, its history; a text that is a file's path is dropped wherever it is.
import { stageName, humanizeId, kindOf } from './instrument-names.js';
import { songFingerprint } from './patch-packs.js';
import { librarySong, keyFieldsOf, placeKeyOf, placeKeysOf, KEY_FIELDS } from './place-keys.js';

export const SETLIST_KIND = 'setlist';
/** The file's own ending: a double click opens it in Worship Rig (native/apple/project.yml). */
export const SETLIST_EXT = '.rigset';

/** What an older Rig reads as the file's schema (its own is 1 or 2). */
export const OLD_RIGS_REFUSE = 1000;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** What a shared song is made of. Any other field, also one this version doesn't know, stays. */
const SONG_FIELDS = ['name', 'notes', 'playIn', 'hearIn', 'transposeOctave', 'minor', 'tempo', 'timeSig', 'patch', 'drone',
  'scenes', 'snapIn', 'chart', 'category', 'factoryId'];
/** A place's settings that belong to a computer: its keyboards, MIDI and audio outputs. */
const SLOT_LOCAL = ['keyboard', 'channel', 'output', 'midiOut'];
/** The words of the song, as typed (a path in them is the writer's own business). */
const WORDS = new Set(['notes', 'text', 'name']);
const PATH = /^(file:|[a-z]:[\\/]|\\\\|~\/|\/(users|volumes|home|private|library|applications|tmp|var)\/)/i;

/** A deep copy without any text that is a path. */
function withoutPaths(v, key = '') {
  if (typeof v === 'string') return PATH.test(v.trim()) && !WORDS.has(key) ? undefined : v;
  if (Array.isArray(v)) return v.map((x) => withoutPaths(x) ?? null);
  if (!isObj(v)) return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    const y = withoutPaths(x, k);
    if (y !== undefined) out[k] = y;
  }
  return out;
}

export const refKey = (ref) => (isObj(ref) ? `${ref.type}:${ref.id}` : '');
/** The sound a place wants: its own, or the one it stands in for (`wanted`, SHARE). */
const wantedOf = (slot) => (isObj(slot.wanted) && isObj(slot.wanted.instrument) ? slot.wanted : slot);

function cleanSlot(slot) {
  if (!isObj(slot)) return null;
  const out = { ...slot };
  for (const k of [...SLOT_LOCAL, 'wanted']) delete out[k];
  const w = wantedOf(slot);
  const { type, id, name, maker } = w.instrument || {};
  out.instrument = type === 'au' ? { type, id, name, ...(maker ? { maker } : {}) } : { type, id }; // not its settings
  out.params = isObj(w.params) ? { ...w.params } : {};
  return out;
}

/**
 * A song as it is shared: only what is the song's.
 * @param {object} song
 * @param {{words?:boolean}} [o] words: with its notes and chord chart (default)
 */
export function cleanSong(song, { words = true } = {}) {
  const out = {};
  for (const k of SONG_FIELDS) if (song[k] !== undefined) out[k] = song[k];
  if (!words) {
    out.notes = '';
    delete out.chart;
  }
  if (isObj(out.chart)) { // the name is that of the file it came from
    const { name, ...chart } = out.chart;
    out.chart = chart;
  }
  if (isObj(out.patch)) out.patch = { ...out.patch, slots: (out.patch.slots || []).map(cleanSlot) };
  if (isObj(out.drone)) {
    const { output, wanted, ...drone } = out.drone;
    if (isObj(wanted)) drone.instrument = { type: wanted.type, id: wanted.id };
    out.drone = drone;
  }
  return withoutPaths(out);
}

/** The sounds a song asks for: refs, each once. A drone's pad too. */
export function soundsOf(song) {
  const by = new Map();
  for (const sl of song?.patch?.slots || []) if (isObj(sl) && isObj(sl.instrument)) by.set(refKey(sl.instrument), sl.instrument);
  if (isObj(song?.drone?.instrument) && song.drone.mode === 'synth') by.set(refKey(song.drone.instrument), song.drone.instrument);
  return [...by.values()];
}

/** ref → its entry in engine.listInstruments(). */
const catalogue = (list) => new Map((Array.isArray(list) ? list : []).filter((x) => isObj(x) && isObj(x.ref))
  .map((x) => [refKey(x.ref), x]));

/** Where no list says what a sound is (an Audio Unit, a pack that was removed), its name often does. */
const BY_NAME = Object.entries({
  bass: /\bbass\b/, organ: /\b(organ|hammond|b3|leslie)\b/, keys: /\b(e ?p|e.?piano|rhodes|wurl\w*|electric piano|clav\w*|dx ?7)\b/,
  piano: /\b(piano|grand|upright|steinway|felt|keys)\b/, choir: /\b(choir|vox|vocals?|voices?)\b/,
  strings: /\b(strings?|violins?|violas?|cellos?|orchestra\w*|ensemble)\b/, bells: /\b(bells?|celesta|glock\w*|vibes|vibraphone|chimes?)\b/,
  guitar: /\bguitars?\b/, lead: /\b(leads?|brass|horns?|trumpets?)\b/, pad: /\b(pads?|ambient|swells?|atmos\w*|shimmer)\b/,
  wind: /\b(flutes?|clarinets?|oboes?|woodwinds?|sax\w*)\b/,
});
const kindByName = (name) => BY_NAME.find(([, re]) => re.test(String(name).toLowerCase()))?.[0] || 'other';

/** What a sound is called and what kind it is. `said`: what the song or the file says of it, where the list has none. */
function describe(ref, entry, said) {
  const name = entry ? stageName(entry.name, ref) : said?.name || ref.name || humanizeId(String(ref.id).replace(/^user:/, ''));
  const known = entry ? kindOf(entry) : said?.kind || kindOf({ ref, name });
  return { name: String(name).slice(0, 80), kind: known === 'other' ? kindByName(name) : known };
}

/** Does this Rig bring the sound itself? */
const isRigs = (ref) => ref.type !== 'au' && !String(ref.id).startsWith('user:');

/**
 * The file for one setlist.
 * @param {object} lib  store.get()
 * @param {string} setlistId
 * @param {{instruments?:object[], words?:boolean, schema:number, now:number}} o
 * @returns {object|null}
 */
export function setlistFile(lib, setlistId, o) {
  const sl = lib.setlists[setlistId];
  if (!sl || !sl.songIds.length) return null;
  const ids = new Map(); // library id → the file's
  const songs = {};
  const sounds = {};
  const list = catalogue(o.instruments);
  for (const id of sl.songIds) {
    if (ids.has(id)) continue;
    const key = `s${ids.size + 1}`;
    ids.set(id, key);
    const own = librarySong(lib, id);
    songs[key] = cleanSong(own, o);
    const said = new Map((own.patch?.slots || []).filter((s) => isObj(s?.wanted)).map((s) => [refKey(s.wanted.instrument), s.wanted]));
    for (const ref of soundsOf(songs[key])) sounds[refKey(ref)] = describe(ref, list.get(refKey(ref)), said.get(refKey(ref)));
  }
  const set = { name: sl.name, songIds: sl.songIds.map((id) => ids.get(id)) };
  if (Array.isArray(sl.skip) && sl.skip.length) set.skip = sl.skip.slice();
  const keys = placeKeysOf(sl).map((k) => ({ ...k, id: ids.get(k.id) }));
  if (keys.length) set.keys = keys;
  if (sl.padFade > 0) set.padFade = sl.padFade;
  return { app: 'worship-rig', kind: SETLIST_KIND, schema: OLD_RIGS_REFUSE, songs: {}, exportedAt: new Date(o.now).toISOString(),
    shared: { schema: o.schema, songs, songOrder: Object.keys(songs), setlists: { set1: set }, setlistOrder: ['set1'], sounds } };
}

/** What stays behind, for the sender: the sounds that aren't Rig's own, and in how many songs of the set. */
export function staysBehind(lib, setlistId, instruments) {
  const sl = lib.setlists[setlistId];
  const list = catalogue(instruments);
  const by = new Map();
  let pads = false;
  for (const id of new Set(sl ? sl.songIds : [])) {
    const song = cleanSong(lib.songs[id]);
    if (song.drone?.mode === 'files') pads = true;
    for (const ref of soundsOf(song)) {
      if (isRigs(ref)) continue;
      const k = refKey(ref);
      if (!by.has(k)) by.set(k, { name: describe(ref, list.get(k)).name, songs: 0 });
      by.get(k).songs += 1;
    }
  }
  return { sounds: [...by.values()], pads };
}

/** Is this text a shared setlist? Cheap, for the places that take any Rig file. */
export function isSetlistFile(text) {
  if (typeof text !== 'string' || !/"kind"\s*:\s*"setlist"/.test(text.slice(0, 400))) return false;
  try {
    return JSON.parse(text).kind === SETLIST_KIND;
  } catch {
    return false;
  }
}

/** Sounds of Rig's own that stand in for a kind, the best first; whatever a Rig hasn't got is passed over. */
const STAND_INS = Object.freeze({
  piano: ['sampler:salamander-piano', 'sampler:upright-piano'], keys: ['sampler:ep-rhodes', 'synth:soft-keys'],
  organ: ['organ:soft-pad', 'organ:full'], pad: ['synth:warm-pad'], strings: ['synth:strings'], choir: ['synth:glass-pad'],
  bass: ['synth:sub-bass'], bells: ['sampler:celesta', 'synth:bell'], lead: ['synth:square-lead', 'synth:soft-keys'],
  synth: ['synth:soft-keys'], guitar: ['sampler:steel-guitar', 'sampler:nylon-guitar'], plucked: ['sampler:harp'],
  wind: ['synth:strings'], percussion: ['sampler:marimba'], drone: ['synth:warm-pad'], other: ['synth:warm-pad'],
});
/**
 * The sound that plays instead of one that isn't here.
 * @param {string} kind  instrument-names.js kindOf
 * @param {object[]} instruments engine.listInstruments()
 * @returns {{ref:{type:string,id:string}, name:string}}
 */
export function standIn(kind, instruments) {
  const list = catalogue(instruments);
  const key = [...(STAND_INS[kind] || []), ...STAND_INS.other].find((k) => list.has(k)) || STAND_INS.other[0];
  const i = key.indexOf(':');
  const ref = { type: key.slice(0, i), id: key.slice(i + 1) };
  return { ref, name: describe(ref, list.get(key)).name };
}

/** A song's content alone: not its name, its key, its category, or where it came from. */
function contentOf(song) {
  const { name, category, factoryId, id, notes, chart, ...rest } = cleanSong(song);
  for (const k of KEY_FIELDS) delete rest[k];
  return songFingerprint(rest);
}
const sameWords = (theirs, mine) => {
  const a = cleanSong(theirs);
  const b = cleanSong(mine);
  // words the file has none of are no difference: yours stay
  return (!a.notes || a.notes === b.notes) && (!a.chart || a.chart.text === b.chart?.text);
};
const nameKey = (s) => String(s || '').normalize('NFC').trim().toLowerCase();
/** "Way Maker", also where it was put beside another as "Way Maker (Sunday)". */
const isNamed = (mine, theirs) => {
  const [a, b] = [nameKey(mine), nameKey(theirs)];
  return a === b || (a.startsWith(`${b} (`) && a.endsWith(')'));
};
/** `name`, or "name 2", "name 3" … when it is taken. */
export function freeName(name, taken) {
  const used = new Set([...taken].map(nameKey));
  for (let n = 1; ; n++) {
    const tail = n === 1 ? '' : ` ${n}`;
    const x = `${name.slice(0, 120 - tail.length)}${tail}`;
    if (!used.has(nameKey(x))) return x;
  }
}

/**
 * What adding the file would do. Nothing is written.
 * @param {object} lib  store.get()
 * @param {{songs:object, set:object, sounds:object}} doc  share-setlist.js readSetlistFile()'s
 * @param {{instruments?:object[], pads?:boolean}} o  pads: a pads folder is there
 * @returns {{name:string, setName:string, already:string|null, songs:object[], places:object[], missing:object[],
 *   pads:boolean}}
 *   songs[]: {key, name, how:'yours'|'new'|'beside', id?: the library's, as?: the name it gets, song?}
 *   places[]: {song: index in songs, name, hearIn, minor, skipped, key: the place's key or null}
 *   missing[]: {ref, name, kind, by: {ref, name}, songs: how many}
 */
export function planOf(lib, doc, o = {}) {
  const set = doc.set;
  const mine = lib.songOrder.map((id) => librarySong(lib, id)).filter(Boolean);
  const prints = new Map(); // read when a name fits, once
  const print = (s) => prints.get(s.id) || prints.set(s.id, contentOf(s)).get(s.id);
  const taken = new Set(mine.map((s) => s.name));
  const songs = [];
  const at = new Map();
  for (const key of set.songIds) {
    if (at.has(key)) continue;
    at.set(key, songs.length);
    const song = doc.songs[key];
    const named = mine.filter((s) => isNamed(s.name, song.name) && !!s.minor === !!song.minor);
    const want = named.length ? contentOf(song) : '';
    const same = named.find((s) => print(s) === want && sameWords(song, s));
    if (same) {
      songs.push({ key, name: same.name, how: 'yours', id: same.id, song });
      continue;
    }
    const clash = mine.some((s) => nameKey(s.name) === nameKey(song.name)) || taken.has(song.name);
    const tail = ` (${set.name.slice(0, 40)})`;
    const as = clash ? freeName(`${song.name.slice(0, 120 - tail.length)}${tail}`, taken) : song.name;
    taken.add(as);
    songs.push({ key, name: song.name, how: clash ? 'beside' : 'new', as, song });
  }
  const places = set.songIds.map((key, i) => {
    const e = songs[at.get(key)];
    const want = placeKeyOf(set, i) || (e.id ? keyFieldsOf(e.song) : null);
    const own = keyFieldsOf(e.id ? librarySong(lib, e.id) : e.song);
    const key2 = want && KEY_FIELDS.some((f) => want[f] !== own[f]) ? want : null;
    return { song: at.get(key), name: e.name, hearIn: (key2 || own).hearIn, minor: !!e.song.minor,
      skipped: (set.skip || []).includes(i), key: key2 };
  });
  const list = catalogue(o.instruments);
  const missing = new Map();
  let pads = false;
  for (const e of songs) {
    if (e.id) continue; // your own song: it plays here as it did
    if (e.song.drone?.mode === 'files' && !o.pads) pads = true;
    for (const ref of soundsOf(e.song)) {
      const k = refKey(ref);
      if (list.has(k)) continue;
      if (!missing.has(k)) {
        const d = describe(ref, null, doc.sounds[k]);
        missing.set(k, { ref, ...d, by: standIn(d.kind, o.instruments), songs: 0 });
      }
      missing.get(k).songs += 1;
    }
  }
  // the same set already here: its songs are the plan's, in this order, in these keys
  const ids = places.map((p) => songs[p.song].id || null);
  const sameSet = (n) => [n, n.replace(/ \d+$/, '')].some((x) => nameKey(x) === nameKey(set.name)); // "Sunday 2" too
  const already = ids.every(Boolean) ? Object.values(lib.setlists).find((x) => sameSet(x.name)
    && x.songIds.length === ids.length && x.songIds.every((id, i) => id === ids[i])
    && places.every((p, i) => songAtKey(lib, x, i, ids[i]) === p.hearIn)) : null;
  return { name: set.name, setName: freeName(set.name, Object.values(lib.setlists).map((x) => x.name)),
    already: already ? already.id : null, songs, places, missing: [...missing.values()], pads };
}
const songAtKey = (lib, sl, at, id) => (placeKeyOf(sl, at) || librarySong(lib, id)).hearIn;

/** A song with stand-ins for the sounds that aren't here; each place keeps the one it wants (`wanted`). */
export function withStandIns(song, missing) {
  const by = new Map(missing.map((m) => [refKey(m.ref), m]));
  if (!by.size) return song;
  const out = { ...song, patch: { ...song.patch, slots: song.patch.slots.map((sl) => {
    const m = sl && by.get(refKey(sl.instrument));
    return m ? { ...sl, instrument: { ...m.by.ref }, params: {},
      wanted: { instrument: sl.instrument, params: sl.params || {}, name: m.name, kind: m.kind, by: refKey(m.by.ref) } } : sl;
  }) } };
  const d = song.drone;
  const m = isObj(d?.instrument) && by.get(refKey(d.instrument));
  if (m) {
    const { instrument, ...drone } = d; // without one: Rig's own drone
    out.drone = { ...drone, wanted: { type: instrument.type, id: instrument.id } };
  }
  return out;
}

/**
 * The places of a song whose wanted sound is here now, as they were meant. A place somebody has given another sound since
 * keeps that one.
 * @param {object} song
 * @param {Set<string>} here  refKeys of engine.listInstruments()
 * @returns {{slots:{i:number, slot:object}[], drone:object|null}|null}
 */
export function backToWanted(song, here) {
  const slots = [];
  (song.patch?.slots || []).forEach((sl, i) => {
    const w = sl && sl.wanted;
    if (!isObj(w) || !isObj(w.instrument) || refKey(sl.instrument) !== w.by || !here.has(refKey(w.instrument))) return;
    const { wanted, ...rest } = sl;
    slots.push({ i, slot: { ...rest, instrument: w.instrument, params: isObj(w.params) ? w.params : {} } });
  });
  const w = song.drone?.wanted;
  let drone = null;
  if (isObj(w) && !song.drone.instrument && here.has(refKey(w))) {
    const { wanted, ...rest } = song.drone;
    drone = { ...rest, instrument: { type: w.type, id: w.id } };
  }
  return slots.length || drone ? { slots, drone } : null;
}
