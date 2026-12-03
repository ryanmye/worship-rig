// MENU900: My Samples by library, then category, plus search, for the instrument pickers (Edit's "Change instrument"
// menu, views/edit/panels/slot.js; the UI v6 chooser, views/v6/edit/chooser.js, also on the phone / iPad remote).
// Ryan's library is ~900 Sunday Keys instruments, one pack each; one flat "My Samples" list of 900 was not usable.
//
// Only `name` and `group` of a `user:` instrument reach the UI (engine.listInstruments(); the web engine is frozen,
// and the native core's entry must stay the web registry's, test/unit/hostkit/samples-shape.test.mjs). So:
//   - library: the part of the manifest's `group` before a "/" or "›" ("Sunday Keys / Pads"); else "My Samples".
//     Ryan (2026-12-02): GarageBand / Logic imports stay under My Samples, however many: a name suffix never makes
//     a library (menu900-skeptic N2);
//   - category: the part after it, or the whole `group` when it has none ("Pads"); none when the engine gave the
//     user default "My Samples", or it only repeats the library;
//   - source (Ryan: "mark on each instrument their source"): a known origin in the name's "(…)" (SOURCES), else the
//     group's library, else the pack's folder (when the caller knows it), else none. The suffix the tag shows is left
//     off the visible name ("Steinway (GarageBand)" reads "Steinway" + the tag).
// Built-in instruments keep their engine groups (the pickers' own groupOf / groupOrder) and get no source. Favorites
// (settings.favoriteInstruments, store.js) go first in every group and win search ties. Pure, except the recents
// (localStorage, guarded).

import { FAVORITE_INSTRUMENTS_MAX } from '../../store.js'; // R2-N1: favoritesRefused

/** The library of a user instrument that names none. */
export const USER_LIBRARY = 'My Samples';
/** A library this size or smaller opens unfolded (a few GarageBand imports stay one click away, as before). */
export const SMALL_LIBRARY = 12;
/** Lists longer than this get the Recent group (a small list is quicker to scan than to remember). */
export const BIG_LIST = 60;
/** Rows / tiles drawn at once; the rest come in chunks of this size ("Show more", or scrolling to it). */
export const CHUNK = 100;
const RECENT_KEY = 'worship-rig.recentInstruments';
const RECENT_MAX = 8;

const refKey = (ref) => (ref ? `${ref.type}:${ref.id}` : '');
const isUser = (it) => !!(it && it.ref && String(it.ref.id || '').startsWith('user:'));
const SEP = /\s*[/›]\s*/;
/** Name suffixes that are a source tag: the converter's and the importer's origins (tools/exs/mapping.mjs). */
export const SOURCES = Object.freeze(['Sunday Keys', 'GarageBand', 'Logic']);
const SUFFIX = /\s*\(([^()]+)\)\s*$/;

// categories in a library: the order a keyboard player reaches for them; unknown ones A–Z, then "Other"
const CATEGORY_ORDER = ['piano', 'electric piano', 'ep', 'key', 'organ', 'pad', 'string', 'choir', 'lead', 'synth',
  'arp', 'pluck', 'bell', 'mallet', 'guitar', 'bass', 'drone', 'fx'];
/** @param {string} c @returns {number} */
function categoryRank(c) {
  if (c === 'Other') return 1e3;
  const w = String(c).toLowerCase();
  let i = CATEGORY_ORDER.indexOf(w); // 'bass'
  if (i < 0) i = CATEGORY_ORDER.indexOf(w.replace(/e?s$/, '')); // 'pads', 'keys', 'synthes'
  if (i < 0) i = CATEGORY_ORDER.indexOf(w.replace(/s$/, '')); // 'pianos'
  return i < 0 ? 500 : i;
}

/**
 * Where each user instrument sits, and its source tag.
 * @param {object[]} list  listInstruments() entries
 * @param {Map<string,string>|null} [packOf]  user instrument id (without 'user:') → its pack's folder, when known
 * @returns {Map<string, {library:string, category:string|null, short:string, source:string|null}>} by 'type:id'
 *   (user entries only)
 */
export function libraryPlaces(list, packOf = null) {
  const out = new Map();
  for (const it of list || []) {
    if (!isUser(it)) continue;
    const id = it.ref.id.slice(5);
    const name = String(it.name || id);
    const g = typeof it.group === 'string' ? it.group.trim() : '';
    let library = USER_LIBRARY;
    let category = g && g !== USER_LIBRARY ? g : null;
    const parts = category ? category.split(SEP) : [];
    if (parts.length > 1 && parts[0]) {
      library = parts[0];
      category = parts.slice(1).join(' / ').trim() || null;
    }
    if (category && category.toLowerCase() === library.toLowerCase()) category = null; // "GarageBand / GarageBand"
    const m = SUFFIX.exec(name);
    const sfx = m ? m[1].trim() : '';
    const source = (SOURCES.includes(sfx) && sfx) || (library !== USER_LIBRARY ? library : null)
      || (packOf && packOf.get(id)) || null;
    // the tag shows the origin: "Church Grand (Sunday Keys)" reads "Church Grand" + "Sunday Keys"
    const short = m && sfx === source ? name.slice(0, m.index).trim() || name : name;
    out.set(refKey(it.ref), { library, category, short, source });
  }
  return out;
}

/**
 * The user libraries, A–Z with "My Samples" last; inside each, categories in CATEGORY_ORDER (none → "Other"),
 * favorites first, then A–Z by short name.
 * @param {object[]} list
 * @param {Map} [places] libraryPlaces(list)
 * @param {Set<string>} [favs] favorite 'type:id's
 * @returns {Array<{name:string, count:number, categories:Array<{name:string, items:object[]}>}>}
 */
export function userLibraries(list, places = libraryPlaces(list), favs = null) {
  const libs = new Map();
  for (const it of list || []) {
    const p = places.get(refKey(it.ref));
    if (!p) continue;
    if (!libs.has(p.library)) libs.set(p.library, new Map());
    const cats = libs.get(p.library);
    const c = p.category || 'Other';
    if (!cats.has(c)) cats.set(c, []);
    cats.get(c).push(it);
  }
  const fav = (it) => (favs && favs.has(refKey(it.ref)) ? 0 : 1);
  const byShort = (a, b) => fav(a) - fav(b) || places.get(refKey(a.ref)).short.localeCompare(
    places.get(refKey(b.ref)).short, undefined, { numeric: true, sensitivity: 'base' });
  return [...libs.keys()]
    .sort((a, b) => (a === USER_LIBRARY) - (b === USER_LIBRARY) || a.localeCompare(b))
    .map((name) => {
      const categories = [...libs.get(name)]
        .sort(([a], [b]) => categoryRank(a) - categoryRank(b) || a.localeCompare(b))
        .map(([c, items]) => ({ name: c, items: items.sort(byShort) }));
      return { name, count: categories.reduce((n, c) => n + c.items.length, 0), categories };
    });
}

/**
 * Favorites first, the rest in the order given (stable): the built-in groups and the Recent group.
 * @param {object[]} items
 * @param {Set<string>|null} favs
 * @returns {object[]}
 */
export function favoritesFirst(items, favs) {
  if (!favs || !favs.size) return items;
  const on = (it) => favs.has(refKey(it.ref));
  return [...items.filter(on), ...items.filter((it) => !on(it))];
}

/**
 * A starred list with `value` added (at the end) or taken out. @param {string[]|undefined} favs @param {string} value
 * @returns {string[]}
 */
export function toggleFavorite(favs, value) {
  const cur = Array.isArray(favs) ? favs : [];
  return cur.includes(value) ? cur.filter((x) => x !== value) : [...cur, value];
}

/**
 * menu900-skeptic R2-N1: what to say when the store refused a star (store.set false).
 * @param {string[]} favs  the favorites as they are
 * @returns {string}
 */
export function favoritesRefused(favs) {
  return (favs || []).length >= FAVORITE_INSTRUMENTS_MAX
    ? `Favorites are full (${FAVORITE_INSTRUMENTS_MAX} sounds). Unstar one to add another.`
    : 'This sound can’t be added to Favorites.';
}

/**
 * A search index: one entry per instrument, the text it is found by (name, source, library, category, its group /
 * kind).
 * @param {object[]} list
 * @param {Map} places  libraryPlaces(list)
 * @param {(it:object) => string} [labelOf]  a built-in instrument's place in words (its group by default; the engine
 *   group is searched as well)
 * @returns {Array<{it:object, key:string, name:string, where:string, hay:string}>}
 */
export function searchIndex(list, places, labelOf = (it) => it.group || '') {
  return (list || []).map((it) => {
    const key = refKey(it.ref);
    const p = places.get(key);
    const name = String(it.name || '');
    const where = p ? [p.library, p.category].filter(Boolean).join(' · ') : String(labelOf(it) || '');
    const group = typeof it.group === 'string' ? it.group : '';
    const source = (p && p.source) || '';
    return { it, key, name: name.toLowerCase(), where, hay: `${name} ${source} ${where} ${group}`.toLowerCase() };
  });
}

/**
 * Instruments matching every word of `query` (in the name, library or category), best first: the name starts with
 * the query, then a word of the name does, then the name has every word, then only the library / category match.
 * A favorite wins a tie (same quality).
 * @param {ReturnType<typeof searchIndex>} index
 * @param {string} query
 * @param {Set<string>|null} [favs] favorite 'type:id's
 * @returns {Array<{it:object, key:string, where:string}>} all matches ([] for a blank query)
 */
export function searchInstruments(index, query, favs = null) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const words = q.split(/\s+/);
  const ranked = [];
  for (let i = 0; i < index.length; i++) {
    const e = index[i];
    if (!words.every((w) => e.hay.includes(w))) continue;
    let r = 3;
    if (e.name.startsWith(q)) r = 0;
    else if (e.name.includes(` ${q}`) || e.name.includes(`(${q}`)) r = 1;
    else if (words.every((w) => e.name.includes(w))) r = 2;
    ranked.push([r, favs && favs.has(e.key) ? 0 : 1, i, e]);
  }
  ranked.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  return ranked.map((x) => x[3]);
}

/** The recently picked instruments ('type:id', newest first). @returns {string[]} */
export function recentInstruments() {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(RECENT_KEY) || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

/** Remember a pick ('type:id') for the Recent group. @param {string} value */
export function noteRecentInstrument(value) {
  if (typeof value !== 'string' || !value) return;
  try {
    const next = [value, ...recentInstruments().filter((x) => x !== value)].slice(0, RECENT_MAX);
    globalThis.localStorage?.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* private mode / full storage: no recents */
  }
}
