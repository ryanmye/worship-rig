// UI-22: the song menu's one list. Perform's ⋯ (views/v6/song-menu.js) and Edit's ⋯ Song (views/edit/panels/
// song-header.js) were two menus with different order, words and confirms ("Reset to as saved (hold)" and a hold
// Delete in Perform; Duplicate first, "Reset to factory…" and "Delete song…" behind a dialog in Edit). Both now
// render this list in this order, with these words, and every action that changes or removes the song is a hold
// (the live-safe confirm, as Revert and Lock are). Each view keeps its own markup and runs the actions itself.
// Also here, so both menus behave the same: putting the song back to its Revert snapshot, and Delete's
// backup-first rule (U7c: in the Mac app a backup of the library is written first; if it can't be, nothing is
// deleted).

/**
 * @typedef {object} SongMenuItem
 * @property {string} act      rename | duplicate | setlist | export | revert | reset | delete
 * @property {string} title    the item's words
 * @property {string} [small]  its second line (each view may say more for its state)
 * @property {boolean} [hold]  a press-and-hold item
 * @property {boolean} [factoryOnly]  only for a factory song (it has a factory version)
 * @property {boolean} [danger]
 */

/** @type {ReadonlyArray<Readonly<SongMenuItem>>} */
export const SONG_MENU = Object.freeze([
  { act: 'rename', title: 'Rename…' },
  { act: 'duplicate', title: 'Duplicate', small: 'a copy to change freely' },
  { act: 'setlist', title: 'Add to setlist ▸' },
  { act: 'export', title: 'Export this song…', small: 'one file, to share or keep' },
  { act: 'revert', title: 'Undo changes since it loaded (hold)', small: 'same as Revert', hold: true },
  { act: 'reset', title: 'Reset to factory (hold)', small: 'its factory sound; the key and notes stay', hold: true,
    factoryOnly: true },
  { act: 'delete', title: 'Delete (hold)', hold: true, danger: true },
].map(Object.freeze));

/**
 * The song menu's items for `song`, in order (Reset to factory only for a factory song).
 * @param {object|null} song
 * @returns {SongMenuItem[]}
 */
export function songMenuItems(song) {
  return SONG_MENU.filter((x) => !x.factoryOnly || !!song?.factoryId);
}

/**
 * SONGMAKE (2.5): where a song a plugin made came from, the menu's last line, or null (every other song).
 * @param {object|null} song
 * @returns {string|null}
 */
export function madeByLine(song) {
  if (!song || typeof song.plugin !== 'string') return null;
  return `Made by ${song.pluginMade?.name || song.plugin} (plugin)`; // both cleaned by the store
}

/** Song fields Revert restores (views/v6/perform.js SAVED_FIELDS, controller.revertSong()). */
export const SAVED_FIELDS = Object.freeze(['patch', 'drone', 'tempo', 'hearIn', 'playIn', 'transposeOctave', 'minor']);

/**
 * Put song `id` back to its Revert snapshot `base` (the fields Revert restores; the name and notes stay), and back
 * to the song's own levels when a snapshot plays. Edit's menu runs this against its baseline (Perform's snapshot).
 * @param {object} store
 * @param {object} controller
 * @param {string} id
 * @param {object|null} base  the snapshot song ({id, …fields})
 * @returns {boolean} something changed
 */
export function revertToBase(store, controller, id, base) {
  const cur = id && store.getSong(id);
  if (!base || !cur || base.id !== id) return false;
  let changed = false;
  for (const k of SAVED_FIELDS) {
    if (JSON.stringify(cur[k]) !== JSON.stringify(base[k]) && store.set(`songs.${id}.${k}`, base[k])) changed = true;
  }
  if (controller?.scenes && controller.scenes.state().n !== null) controller.scenes.go(null);
  return changed;
}

/**
 * Delete song `id`, in the Mac app after a backup of the library (controller.backupNow; none for a pristine
 * library: it holds only factory songs). Says what happened in a toast.
 * @param {object} env
 * @param {object} env.store
 * @param {object} env.controller
 * @param {object|null} env.rig     window.rig (the shell that writes backups)
 * @param {(msg:string, kind?:string, o?:object) => any} env.toast
 * @param {() => boolean} env.isLocked
 * @param {Map<string, {dismiss():void}>} [env.notDeleted]  id → its "was not deleted" toast (taken down on success)
 * @param {string} id
 * @returns {Promise<boolean>} deleted
 */
export async function deleteSongBackedUp(env, id) {
  const { store, controller } = env;
  const s = store.getSong(id);
  if (!s || env.isLocked()) return false;
  const backup = hasBackups(env) && !store.pristine;
  if (backup) {
    let r = null;
    try {
      r = await controller.backupNow();
    } catch {
      r = null;
    }
    if (!r || r.error) {
      const note = env.toast(`Could not make a backup first, so “${s.name}” was not deleted. Try again, or Export it `
        + 'first.', 'error', { ms: 5000 });
      if (note && typeof note.dismiss === 'function') env.notDeleted?.set(id, note);
      return false;
    }
    if (!store.getSong(id) || env.isLocked()) return false;
  }
  if (store.deleteSong(id)) {
    env.notDeleted?.get(id)?.dismiss();
    env.notDeleted?.delete(id);
    env.toast(backup
      ? `Deleted “${s.name}”. A backup from just before is in Settings › Library › Import latest backup….`
      : `Deleted “${s.name}”.`, 'ok', { ms: 5000 });
    return true;
  }
  env.toast(`Could not delete “${s.name}”.`, 'error');
  return false;
}

/**
 * Whether Delete writes a backup first (the Mac app's shell has backupNow, and so does the controller).
 * @param {{rig?:object|null, controller:object}} env
 * @returns {boolean}
 */
export function hasBackups(env) {
  return !!env.rig && typeof env.rig.backupNow === 'function' && typeof env.controller?.backupNow === 'function';
}

/** Delete's second line: whether a backup is made first. */
export const deleteSmall = (backups) => (backups ? 'a backup of the library is made first'
  : 'no automatic backup in Chrome: Export it first to keep a copy');
