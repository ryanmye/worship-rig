// MENU900: My Samples by library, then category, plus search, for the instrument pickers (Edit's "Change instrument"
// menu, views/edit/panels/slot.js; the UI v6 chooser, views/v6/edit/chooser.js, also on the phone / iPad remote).
// Ryan's library is ~900 Sunday Keys instruments, one pack each; one flat "My Samples" list of 900 was not usable.
//
// Only `name` and `group` of a `user:` instrument reach the UI (engine.listInstruments(); the web engine is frozen,
// and the native core's entry must stay the web registry's, test/unit/hostkit/samples-shape.test.mjs). So:
//   - library: the part of the manifest's `group` before a "/" or "›" ("Sunday Keys / Pads"); else the name's
//     trailing "(…)" when a group names that library, or it is a known importer's (SUFFIX_LIBRARIES: "Church Grand
//     (Sunday Keys)", "Steinway (GarageBand)") and at least two user instruments share it; else "My Samples"
//     (menu900-skeptic N2: any shared "(Soft)" made a library);
//   - category: the part after it, or the whole `group` when it has none ("Pads"); none when the engine gave the
//     user default "My Samples", or it only repeats the library (the importer's "GarageBand" group).
// Built-in instruments keep their engine groups (the pickers' own groupOf / groupOrder). Pure, except the recents
// (localStorage, guarded).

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
/** Name suffixes that make a library without a `group` naming it: the converters' and importers' origins. */
export const SUFFIX_LIBRARIES = Object.freeze(['Sunday Keys', 'GarageBand', 'Logic']);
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
 * Where each user instrument sits.
 * @param {object[]} list  listInstruments() entries
 * @returns {Map<string, {library:string, category:string|null, short:string}>} by 'type:id' (user entries only)
 */
export function libraryPlaces(list) {
  const users = (list || []).filter(isUser);
  const suffixCount = new Map();
  const named = new Set(); // libraries a group names: a lone "(Sunday Keys)" joins one
  for (const it of users) {
    const m = SUFFIX.exec(String(it.name || ''));
    if (m) suffixCount.set(m[1].trim(), (suffixCount.get(m[1].trim()) || 0) + 1);
    const parts = typeof it.group === 'string' ? it.group.trim().split(SEP) : [];
    if (parts.length > 1 && parts[0]) named.add(parts[0]);
  }
  const out = new Map();
  for (const it of users) {
    const name = String(it.name || it.ref.id.slice(5));
    const g = typeof it.group === 'string' ? it.group.trim() : '';
    let library = null;
    let category = g && g !== USER_LIBRARY ? g : null;
    const parts = category ? category.split(SEP) : [];
    if (parts.length > 1 && parts[0]) {
      library = parts[0];
      category = parts.slice(1).join(' / ').trim() || null;
    }
    const m = SUFFIX.exec(name);
    const sfx = m ? m[1].trim() : '';
    if (!library && sfx && (named.has(sfx) || (SUFFIX_LIBRARIES.includes(sfx) && suffixCount.get(sfx) >= 2))) {
      library = sfx;
    }
    library = library || USER_LIBRARY;
    if (category && category.toLowerCase() === library.toLowerCase()) category = null; // "GarageBand › GarageBand"
    // the library is the heading: "Church Grand (Sunday Keys)" reads "Church Grand" under "Sunday Keys"
    const short = m && m[1].trim() === library ? name.slice(0, m.index).trim() || name : name;
    out.set(refKey(it.ref), { library, category, short });
  }
  return out;
}

/**
 * The user libraries, A–Z with "My Samples" last; inside each, categories in CATEGORY_ORDER (none → "Other"),
 * instruments A–Z by short name.
 * @param {object[]} list
 * @param {Map} [places] libraryPlaces(list)
 * @returns {Array<{name:string, count:number, categories:Array<{name:string, items:object[]}>}>}
 */
export function userLibraries(list, places = libraryPlaces(list)) {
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
  const byShort = (a, b) => places.get(refKey(a.ref)).short.localeCompare(places.get(refKey(b.ref)).short,
    undefined, { numeric: true, sensitivity: 'base' });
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
 * A search index: one entry per instrument, the text it is found by (name, library, category, its group / kind).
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
    return { it, key, name: name.toLowerCase(), where, hay: `${name} ${where} ${group}`.toLowerCase() };
  });
}

/**
 * Instruments matching every word of `query` (in the name, library or category), best first: the name starts with
 * the query, then a word of the name does, then the name has every word, then only the library / category match.
 * @param {ReturnType<typeof searchIndex>} index
 * @param {string} query
 * @returns {Array<{it:object, key:string, where:string}>} all matches ([] for a blank query)
 */
export function searchInstruments(index, query) {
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
    ranked.push([r, i, e]);
  }
  ranked.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return ranked.map((x) => x[2]);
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
