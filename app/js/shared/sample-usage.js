// Which songs use a My Samples sound (lane DELSOUNDS: Settings › Sounds & Samples › Delete sounds warns before a sound
// goes to the Trash). Pure: no DOM, no store instance.
// A sound is used by a song's slot (`song.patch.slots[i].instrument.id`, `user:<id>`). Scenes / snapshots never hold
// instruments (shared/scenes.js: levels, sends, the drone and the Space / Echo only), so songs are the only users. A
// trial song (store `trial`, not in songOrder) is not the library's and is left out.

/**
 * The library's songs that use each of `ids`, in library order (songOrder, then any song not in it).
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
  for (const k of Object.keys(songs)) if (!seen.has(k)) order.push(k);
  for (const songId of order) {
    const song = songs[songId];
    const slots = song && song.patch && Array.isArray(song.patch.slots) ? song.patch.slots : [];
    const hits = new Map();
    slots.forEach((slot, i) => {
      const ref = slot && slot.instrument && slot.instrument.id;
      if (typeof ref === 'string' && out.has(ref)) hits.set(ref, [...(hits.get(ref) || []), i]);
    });
    for (const [ref, at] of hits) {
      const name = typeof song.name === 'string' && song.name ? song.name : 'Untitled';
      out.get(ref).push({ id: songId, name, slots: at });
    }
  }
  return out;
}

/**
 * "Used in “A”, “B” and 3 more songs." / "Not used in any song."
 * @param {{name:string}[]} songs
 * @param {number} [max] names shown before "and n more"
 * @returns {string}
 */
export function usageText(songs, max = 3) {
  const list = Array.isArray(songs) ? songs : [];
  if (!list.length) return 'Not used in any song.';
  const names = list.slice(0, max).map((s) => `“${s.name}”`);
  const more = list.length - names.length;
  if (more > 0) return `Used in ${names.join(', ')} and ${more} more song${more === 1 ? '' : 's'}.`;
  if (names.length === 1) return `Used in ${names[0]}.`;
  return `Used in ${names.slice(0, -1).join(', ')} and ${names.at(-1)}.`;
}
