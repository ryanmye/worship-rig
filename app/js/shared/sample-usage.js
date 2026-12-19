// Which songs use a My Samples sound (lane DELSOUNDS: Settings › Sounds & Samples › Delete sounds warns before a sound
// goes to the Trash). Pure: no DOM, no store instance.
// A sound is used by a song's slot (`song.patch.slots[i].instrument.id`, `user:<id>`). Scenes / snapshots never hold
// instruments (shared/scenes.js: levels, sends, the drone and the Space / Echo only), so songs are the only users:
// the library's (patch-pack songs added to it included) and, apart, the Song bank songs not added (skeptic N5;
// controller.bankSongs). A trial song (store `trial:<n>`, a bank song being tried, not in songOrder) is not the
// library's and is left out: its bank entry is counted instead.

const TRIAL_PREFIX = 'trial:'; // store.js isTrialId (shared/ stays free of the store)

/** The slots of `song` on each of `out`'s ids, as a Map ref → slot indexes. */
function slotHits(song, out) {
  const slots = song && song.patch && Array.isArray(song.patch.slots) ? song.patch.slots : [];
  const hits = new Map();
  slots.forEach((slot, i) => {
    const ref = slot && slot.instrument && slot.instrument.id;
    if (typeof ref === 'string' && out.has(ref)) hits.set(ref, [...(hits.get(ref) || []), i]);
  });
  return hits;
}

/**
 * The library's songs that use each of `ids`, in library order (songOrder, then any song not in it; never a trial
 * song).
 * @param {object} state store.get()
 * @param {string[]} ids `user:<id>` refs
 * @returns {Map<string, {id:string, name:string, slots:number[]}[]>} one entry per id (an empty list when unused)
 */
export function songsUsing(state, ids) {
  const out = new Map();
  for (const id of ids || []) if (typeof id === 'string') out.set(id, []);
  const songs = state && state.songs && typeof state.songs === 'object' ? state.songs : {};
  const order = Array.isArray(state && state.songOrder) ? state.songOrder.filter((k) => Object.hasOwn(songs, k)) : [];
  const seen = new Set(order);
  for (const k of Object.keys(songs)) if (!seen.has(k) && !k.startsWith(TRIAL_PREFIX)) order.push(k);
  for (const songId of order) {
    const song = songs[songId];
    for (const [ref, at] of slotHits(song, out)) {
      const name = typeof song.name === 'string' && song.name ? song.name : 'Untitled';
      out.get(ref).push({ id: songId, name, slots: at });
    }
  }
  return out;
}

/**
 * The Song bank songs (not in the library) that use each of `ids`.
 * @param {{packId:string, name?:string, song:object}[]} bank controller.bankSongs()
 * @param {string[]} ids `user:<id>` refs
 * @returns {Map<string, {id:string, name:string, slots:number[]}[]>} one entry per id (an empty list when unused)
 */
export function bankSongsUsing(bank, ids) {
  const out = new Map();
  for (const id of ids || []) if (typeof id === 'string') out.set(id, []);
  for (const e of Array.isArray(bank) ? bank : []) {
    if (!e || typeof e !== 'object') continue;
    for (const [ref, at] of slotHits(e.song, out)) {
      out.get(ref).push({ id: String(e.packId), name: typeof e.name === 'string' && e.name ? e.name : 'Untitled',
        slots: at });
    }
  }
  return out;
}

/**
 * "Used in “A”, “B” and 3 more songs." / "Not used in any song.", plus the Song bank songs (not in the library).
 * @param {{name:string}[]} songs the library's
 * @param {number} [max] names shown before "and n more"
 * @param {object[]} [bank] Song bank songs using it
 * @returns {string}
 */
export function usageText(songs, max = 3, bank = []) {
  const list = Array.isArray(songs) ? songs : [];
  const nb = Array.isArray(bank) ? bank.length : 0;
  const banked = `${nb} Song bank song${nb === 1 ? '' : 's'}`;
  if (!list.length) return nb ? `Used in ${banked} (not in your library).` : 'Not used in any song.';
  const names = list.slice(0, max).map((s) => `“${s.name}”`);
  const more = list.length - names.length;
  let text;
  if (more > 0) text = `Used in ${names.join(', ')} and ${more} more song${more === 1 ? '' : 's'}.`;
  else if (names.length === 1) text = `Used in ${names[0]}.`;
  else text = `Used in ${names.slice(0, -1).join(', ')} and ${names.at(-1)}.`;
  return nb ? `${text} Also in ${banked}.` : text;
}
