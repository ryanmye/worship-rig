// SETS (D102): a song's key at one place of a setlist, the library's song left as it is. Pure.
//   setlists.<id>.keys = [{at, id, hearIn, playIn, transposeOctave}]  (sorted by place; absent = every song in its own key)
//   settings.libraryKey = {id, hearIn, playIn, transposeOctave}       (only while such a place plays: the store has put
//     the place's key on the song, so everything that reads the song has the key you hear; this is the song's own)
// `id` is the song the key was chosen for: an entry that no longer sits on its song (a set changed by an older Rig,
// which doesn't move them along) means nothing.

export const KEY_FIELDS = Object.freeze(['hearIn', 'playIn', 'transposeOctave']);
const pc = (v) => Number.isInteger(v) && v >= 0 && v <= 11;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The three key fields of a song or a place's key. */
export const keyFieldsOf = (x) => ({ hearIn: x.hearIn, playIn: x.playIn, transposeOctave: x.transposeOctave || 0 });

/** @param {*} x @returns {object|null} valid key fields, or null */
export function validKeyFields(x) {
  if (!isObj(x) || !pc(x.hearIn) || !pc(x.playIn)) return null;
  const o = Number.isInteger(x.transposeOctave) ? Math.min(1, Math.max(-1, x.transposeOctave)) : 0;
  return { hearIn: x.hearIn, playIn: x.playIn, transposeOctave: o };
}

/**
 * The places of a setlist that have a key of their own, cleaned: one per place, on the song it was chosen for.
 * @param {object|null} sl
 * @returns {{at:number, id:string, hearIn:number, playIn:number, transposeOctave:number}[]}
 */
export function placeKeysOf(sl) {
  if (!isObj(sl) || !Array.isArray(sl.keys) || !Array.isArray(sl.songIds)) return [];
  const by = new Map();
  for (const k of sl.keys) {
    const f = validKeyFields(k);
    if (f && Number.isInteger(k.at) && typeof k.id === 'string' && sl.songIds[k.at] === k.id) {
      by.set(k.at, { at: k.at, id: k.id, ...f });
    }
  }
  return [...by.values()].sort((a, b) => a.at - b.at);
}

/** @returns {{hearIn:number, playIn:number, transposeOctave:number}|null} this place's own key */
export function placeKeyOf(sl, at) {
  const k = placeKeysOf(sl).find((x) => x.at === at);
  return k ? keyFieldsOf(k) : null;
}

/**
 * The value for `setlists.<id>.keys` with this place's key set (null: the song's own key again).
 * @returns {object[]|null} null = none left
 */
export function withPlaceKey(sl, at, key) {
  const out = placeKeysOf(sl).filter((k) => k.at !== at);
  const f = validKeyFields(key);
  if (f && sl.songIds[at]) out.push({ at, id: sl.songIds[at], ...f });
  return out.length ? out.sort((a, b) => a.at - b.at) : null;
}

/** A song with its library key, also while a place's key is on it. The same object when none is. */
export function librarySong(lib, id) {
  const s = isObj(lib?.songs) ? lib.songs[id] : null;
  const own = lib?.settings?.libraryKey;
  return s && isObj(own) && own.id === id ? { ...s, ...keyFieldsOf(own) } : s || null;
}

/**
 * The song at place `at` of a setlist (null = the library list: no places), in the key it has there.
 * @param {object} lib  the store's state (or a mirror of it)
 * @param {object|null} sl
 * @param {number} at
 * @param {string} id   the song there
 * @returns {object|null}
 */
export function songAt(lib, sl, at, id) {
  const s = librarySong(lib, id);
  const k = s && sl && sl.songIds?.[at] === id ? placeKeyOf(sl, at) : null;
  return k ? { ...s, ...k } : s;
}
