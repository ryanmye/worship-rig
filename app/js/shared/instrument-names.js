// Instrument names and kinds, from an engine.listInstruments() entry. Pure: views (instrument-groups.js) and the
// plugin `song` topic (plugin-topics.js, PLAYNOTES 2.2 `places`) share them.

/** Stage name for an instrument: library credits in parentheses are dropped ("Grand Piano (Salamander)" → "Grand Piano"). */
export function stageName(name, ref) {
  let s = String(name || '').trim();
  if (!(ref && String(ref.id || '').startsWith('user:'))) s = s.replace(/\s*\((?:Salamander|MusyngKite|FluidR3(?:_GM)?|VSCO[^)]*|Sonatina[^)]*|Versilian[^)]*|Freesound[^)]*|CC0[^)]*|FatBoy[^)]*|[A-Z][A-Za-z]+Kite)\)\s*$/, '');
  if (s === 'Drone Oscillator') s = 'Sub Drone';
  return s;
}

/** An instrument id as words when the list doesn't name it ("warm-pad" → "Warm Pad"). */
export const humanizeId = (id) => String(id || '').replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

// PLAYNOTES (2.2): one short word per picker group (instrument-groups.js INSTRUMENT_GROUPS), and per sampler
// `category` for entries without a known group (My Samples): what a plugin reads to pick a place by sound
const KIND_BY_GROUP = Object.freeze({
  'Piano': 'piano', 'Electric Piano': 'keys', 'Organ': 'organ', 'Synth Pads': 'pad', 'Synth Keys': 'synth',
  'Brass & Leads': 'lead', 'Mallets & Bells': 'bells', 'Guitar & Plucks': 'guitar', 'Guitar': 'guitar', 'Bass': 'bass',
});
const KIND_BY_CATEGORY = Object.freeze({
  piano: 'piano', ep: 'keys', organ: 'organ', pad: 'pad', synth: 'synth', mallet: 'bells', bells: 'bells',
  guitar: 'guitar', pluck: 'guitar', bass: 'bass', strings: 'strings', choir: 'choir',
});
/**
 * The words kindOf answers. SONGMAKE (2.5, plugin API 1.4) added wind, plucked (harp, koto, zither…) and percussion:
 * a plugin takes a word it doesn't know as `other`, which is what those instruments read as before.
 */
export const INSTRUMENT_KINDS = Object.freeze(['piano', 'keys', 'organ', 'pad', 'synth', 'lead', 'bells', 'guitar',
  'bass', 'strings', 'choir', 'wind', 'plucked', 'percussion', 'drone', 'other']);

// SONGMAKE (2.5): My Samples say what they are in their manifest's `group`, "Library / Category" or the category alone
// (instrument-catalog.js libraryPlaces): the category's word, plural or not
const KIND_BY_USER_CATEGORY = Object.freeze({
  'piano': 'piano', 'grand piano': 'piano', 'acoustic piano': 'piano', 'upright piano': 'piano',
  'electric piano': 'keys', 'ep': 'keys', 'key': 'keys', 'organ': 'organ',
  'pad': 'pad', 'synth pad': 'pad', 'ambient pad': 'pad', 'synth': 'synth', 'synth key': 'synth', 'arp': 'synth',
  'lead': 'lead', 'synth lead': 'lead', 'brass': 'lead',
  'bell': 'bells', 'mallet': 'bells', 'guitar': 'guitar', 'bass': 'bass', 'synth bass': 'bass',
  'string': 'strings', 'choir': 'choir', 'vocal': 'choir', 'voice': 'choir', 'vox': 'choir',
  'wind': 'wind', 'woodwind': 'wind', 'pluck': 'plucked', 'plucked': 'plucked', 'plucked string': 'plucked',
  'percussion': 'percussion', 'drum': 'percussion', 'drone': 'drone',
});
const plain = (s) => String(s ?? '').normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase()
  .replace(/\s+/g, ' ').trim();
/** A name that says it is one of the other kinds too ("Flute Pad", "Harp & Strings") stays what its group says. */
const MIXED = new RegExp('\\b(pads?|organs?|leads?|synths?|choirs?|pianos?|keys|guitars?|bells?|chimes?|ambien\\w*'
  + '|textures?|drones?)\\b');
const WIND = new RegExp('\\b(flutes?|flauto|piccolos?|recorders?|clarinets?|oboes?|bassoons?|contrabassoons?'
  + '|sax(es|ophones?)?|ocarinas?|pan ?(pipes?|flutes?)|(tin|penny|irish|low) whistles?|shakuhachi|bansuri|duduk|bagpipes?|didgeridoo'
  + '|english horns?|cor anglais|woodwinds?)\\b');
const PLUCKED = new RegExp('\\b(harps?|autoharp|koto|guzheng|zithers?|dulcimers?|sitars?|shamisen|lyres?|lutes?'
  + '|oud|kora|psaltery|pipa|bouzouki|balalaika|charango)\\b');
const PERCUSSION = new RegExp('\\b(percussion|drums?|drumkit|timpani|shakers?|tambourines?|cymbals?|congas?'
  + '|bongos?|cajon|djembe|taiko|snares?|tabla|maracas|castanets|claves|cowbells?|wood ?blocks?|gongs?)\\b');

/** wind, plucked or percussion when the name says so and nothing else, else null. */
function kindByName(name) {
  const n = plain(name);
  if (!n || MIXED.test(n)) return null;
  if (WIND.test(n) && !/\btape recorder/.test(n)) return 'wind';
  if (PLUCKED.test(n) && !/\b(strings?|(jaw|jews?|mouth|blues) ?harps?)\b/.test(n)) return 'plucked';
  if (PERCUSSION.test(n) && !/\bsteel ?(pan|drum)s?\b/.test(n)) return 'percussion'; // steel drums are bells
  return null;
}

/**
 * One word for what an instrument is: piano, keys, organ, pad, synth, lead, bells, guitar, bass, strings, choir, wind,
 * plucked, percussion, drone or other. The group decides. The name only decides for wind, plucked and percussion, and
 * only where the group has no better word: none at all, or "Guitar", where Rig files its harp and dulcimer, or a
 * library's strings.
 * @param {{ref?:{id?:string}, name?:string, group?:string, category?:string}|null} item a listInstruments() entry
 * @returns {string}
 */
export function kindOf(item) {
  if (!item || typeof item !== 'object') return 'other';
  // a drone voice (the Sub Drone oscillator) is filed under a pad group but plays one held note
  if (/drone/i.test(String(item.name || '')) || /drone/i.test(String(item.ref?.id || ''))) return 'drone';
  const g = typeof item.group === 'string' ? item.group.trim() : '';
  const c = typeof item.category === 'string' ? item.category.trim().toLowerCase() : '';
  const word = (map, key) => (Object.hasOwn(map, key) ? map[key] : null);
  let k = word(KIND_BY_GROUP, g) || word(KIND_BY_CATEGORY, c);
  if (!k && g && String(item.ref?.id || '').startsWith('user:')) {
    const last = g.split(/[/›]/).pop().trim();
    k = word(KIND_BY_GROUP, last) || word(KIND_BY_USER_CATEGORY, plain(last))
      || word(KIND_BY_USER_CATEGORY, plain(last).replace(/s$/, ''));
  }
  if (!k || k === 'guitar' || k === 'strings') return kindByName(item.name) || k || 'other';
  return k;
}
