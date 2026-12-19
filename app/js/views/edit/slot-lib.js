// The classic Edit sound panel's (views/edit/panels/slot.js) helpers that the v6 Edit still uses (chooser.js,
// instrument.js). D64 (2.0.2) removed that panel; these moved here unchanged.
import { parseNoteName } from '../../shared/music.js';

/**
 * Menu group order: the engine's group string (listInstruments()[i].group); unknown groups after the known ones
 * (A–Z), 'My Samples' last (includes 'Guitar & Plucks').
 */
export const INSTRUMENT_GROUPS = Object.freeze([
  'Piano', 'Electric Piano', 'Organ', 'Synth Pads', 'Synth Keys', 'Brass & Leads', 'Mallets & Bells',
  'Guitar & Plucks', 'Guitar', 'Bass', 'My Samples',
]);
/** Same words as Settings ▸ Velocity. The mockup's Soft/Hard were not adopted. */
// v11-touch: velocityCurve 'custom' reads "Own": "Custom" is not an Edit word (ux-round2 #5)
export const TOUCH_LABELS = Object.freeze({
  soft: 'Light', normal: 'Normal', hard: 'Heavy', fixed: 'Fixed', custom: 'Own',
});

/** Picker group: the engine's group; a 'pluck' category without one → 'Guitar & Plucks'; user: → 'My Samples'. */
export function groupOf(it) {
  if (it && typeof it.group === 'string' && it.group.trim()) return it.group.trim();
  if (it && it.category === 'pluck') return 'Guitar & Plucks';
  if (it && it.ref && String(it.ref.id || '').startsWith('user:')) return 'My Samples';
  return 'Other';
}
/** Ordered group names for a list (known order, then unknown A–Z with 'Other' last, then 'My Samples'). */
export function groupOrder(list) {
  const present = new Set(list.map(groupOf));
  const known = INSTRUMENT_GROUPS.filter((g) => g !== 'My Samples' && present.has(g));
  const extra = [...present].filter((g) => !INSTRUMENT_GROUPS.includes(g))
    .sort((a, b) => (a === 'Other') - (b === 'Other') || a.localeCompare(b));
  return [...known, ...extra, ...(present.has('My Samples') ? ['My Samples'] : [])];
}
/** "C4", "f#2", "Bb3" or a MIDI number → 0..127, else null. */
export function parseKey(raw) {
  const t = String(raw ?? '').trim();
  if (!t) return null;
  let n = /^-?\d+$/.test(t) ? Number(t) : NaN;
  if (!Number.isInteger(n)) {
    try {
      n = parseNoteName(t.replace(/^([a-g])/, (c) => c.toUpperCase()));
    } catch {
      n = NaN;
    }
  }
  return Number.isInteger(n) && n >= 0 && n <= 127 ? n : null;
}

/** How long the Undo toasts of Remove and of an instrument change stay (round3-edit m3). */
export const UNDO_MS = 8000;
/**
 * D23 (U-MOVE-store review O1): an Undo record holds the index of the slot it was made for, and an instrument move,
 * insert or remove (the v6 Perform's ⋯ / drag, while this Edit stays mounted) inside the Undo's 8 s would put it back
 * into another instrument. The record follows its slot through store.onSlotMap (`u.i` → the new index, -1 when that
 * slot itself was removed) until its toast is gone.
 * @param {object} store
 * Exported for the v6 Edit's copies of these Undos (views/v6/edit/instrument.js; UI6-U5a review R3).
 * @param {{songId:string, i:number}} u
 */
export function followSlot(store, u) {
  if (typeof store?.onSlotMap !== 'function') return;
  const off = store.onSlotMap(({ id, order }) => {
    if (id === u.songId && u.i >= 0) u.i = order.indexOf(u.i);
  });
  setTimeout(off, UNDO_MS + 1000);
}
