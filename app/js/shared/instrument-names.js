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
/** The words kindOf answers. */
export const INSTRUMENT_KINDS = Object.freeze(['piano', 'keys', 'organ', 'pad', 'synth', 'lead', 'bells', 'guitar',
  'bass', 'strings', 'choir', 'drone', 'other']);

/**
 * One word for what an instrument is: piano, keys, organ, pad, synth, lead, bells, guitar, bass, strings, choir,
 * drone or other.
 * @param {{ref?:{id?:string}, name?:string, group?:string, category?:string}|null} item a listInstruments() entry
 * @returns {string}
 */
export function kindOf(item) {
  if (!item || typeof item !== 'object') return 'other';
  // a drone voice (the Sub Drone oscillator) is filed under a pad group but plays one held note
  if (/drone/i.test(String(item.name || '')) || /drone/i.test(String(item.ref?.id || ''))) return 'drone';
  const g = typeof item.group === 'string' ? item.group.trim() : '';
  if (KIND_BY_GROUP[g]) return KIND_BY_GROUP[g];
  const c = typeof item.category === 'string' ? item.category.trim().toLowerCase() : '';
  if (Object.prototype.hasOwnProperty.call(KIND_BY_CATEGORY, c)) return KIND_BY_CATEGORY[c];
  return 'other';
}
