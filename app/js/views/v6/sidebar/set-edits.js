// SETS (D102): the setlist edits made on Perform, each with its way back, and finding a song by a few letters.
// Every edit is one of the store's own calls (addToSetlist, removeFromSetlist, moveSong, setSkip, setlists.<id>.keys),
// so the phone can make and undo them too; the playing song's place follows as it does for any edit of the set.
import { skipOf, currentGapOf } from '../../../store.js';
import { placeKeyOf, withPlaceKey, songAt } from '../../../shared/place-keys.js';
import { keyName } from '../../../shared/music.js';

/** How many edits Undo goes back. */
export const UNDO_MAX = 30;
const stacks = new WeakMap(); // store → [{slId, sign, back}]
const stackOf = (store) => stacks.get(store) || stacks.set(store, []).get(store);
const setOf = (store, slId) => store.get().setlists[slId] || null;
/** What an Undo needs to find as it left it: a set changed elsewhere since (a plugin, another screen) is not touched. */
const signOf = (sl) => JSON.stringify([sl?.songIds, skipOf(sl), sl?.keys || null]);

function did(store, slId, back) {
  const st = stackOf(store);
  st.push({ slId, sign: signOf(setOf(store, slId)), back });
  if (st.length > UNDO_MAX) st.shift();
  return true;
}
const setKeys = (store, slId, at, key) =>
  store.set(`setlists.${slId}.keys`, withPlaceKey(setOf(store, slId), at, key));

/** The place right after the playing song of the current set (its top while none of it plays). */
export function nextPlace(store) {
  const sl = store.currentSetlist();
  if (!sl || !sl.songIds.length) return 0;
  const i = store.currentIndex();
  return i >= 0 ? i + 1 : currentGapOf(store.get()) ?? 0;
}

/** Put a song in at a place, with a key of its own there or without. */
export function insertSong(store, slId, songId, at, key = null) {
  if (!store.addToSetlist(slId, songId, at)) return false;
  if (key) setKeys(store, slId, at, key);
  return did(store, slId, () => store.removeFromSetlist(slId, at));
}
/** Take a place out of the set (the song stays in the library). */
export function removePlace(store, slId, at) {
  const sl = setOf(store, slId);
  const songId = sl?.songIds[at];
  const skipped = skipOf(sl).includes(at);
  const key = placeKeyOf(sl, at);
  if (!songId || !store.removeFromSetlist(slId, at)) return false;
  return did(store, slId, () => {
    if (!store.addToSetlist(slId, songId, at)) return;
    if (skipped) store.setSkip(slId, at, true);
    if (key) setKeys(store, slId, at, key);
  });
}
export function movePlace(store, slId, from, to) {
  return store.moveSong(slId, from, to) && did(store, slId, () => store.moveSong(slId, to, from));
}
export function skipPlace(store, slId, at, on) {
  return store.setSkip(slId, at, on) && did(store, slId, () => store.setSkip(slId, at, !on));
}
/** A place's key ({hearIn, playIn, transposeOctave}), or null: the song's own. */
export function keyPlace(store, slId, at, key) {
  const was = placeKeyOf(setOf(store, slId), at);
  return setKeys(store, slId, at, key) && did(store, slId, () => setKeys(store, slId, at, was));
}
/**
 * This place's song plays next: one that is still to come moves up, one that was already played (or plays) goes in
 * once more, in the key it has there.
 * @returns {number} the place it is at now; -1 = nothing to do
 */
export function playNext(store, slId, at) {
  const sl = setOf(store, slId);
  const to = nextPlace(store);
  if (!sl?.songIds[at]) return -1;
  if (at < to) return insertSong(store, slId, sl.songIds[at], to, placeKeyOf(sl, at)) ? to : -1;
  const moved = at > to && movePlace(store, slId, at, to);
  const back = skipOf(setOf(store, slId)).includes(to) && skipPlace(store, slId, to, false);
  if (moved && back) join(store);
  return moved || back ? to : -1;
}
/** The last two edits are one for Undo. */
function join(store) {
  const st = stackOf(store);
  const b = st.pop();
  const a = st.pop();
  st.push({ ...b, back: () => {
    b.back();
    a.back();
  } });
}

/** Can Undo take something back in this set now? */
export function canUndo(store, slId) {
  const e = stackOf(store).at(-1);
  return !!e && e.slId === slId && e.sign === signOf(setOf(store, slId));
}
/** @returns {boolean} the last edit was taken back */
export function undoEdit(store, slId) {
  if (!canUndo(store, slId)) return false;
  const st = stackOf(store);
  const e = st.pop();
  e.back();
  const prev = st.at(-1); // the set is as that edit left it, whatever order its fields came back in
  if (prev && prev.slId === slId) prev.sign = signOf(setOf(store, slId));
  return true;
}

const plain = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
/**
 * Songs whose name fits what was typed, the likeliest first: it starts with it, a word or the initials do ("gog"),
 * it has it somewhere.
 * @param {{id:string, name:string}[]} songs  in the order to keep among equals
 * @param {string} query
 */
export function findSongs(songs, query) {
  const q = plain(query).trim();
  if (!q) return songs;
  const rank = (name) => {
    const n = plain(name);
    if (n.startsWith(q)) return 0;
    const words = n.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    if (words.some((w) => w.startsWith(q))) return 1;
    if (words.map((w) => w[0]).join('').startsWith(q)) return 2;
    return n.includes(q) ? 3 : -1;
  };
  return songs.map((s, i) => ({ s, i, r: rank(s.name) })).filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.s);
}

/** "D · 72": a song's key (as the band hears it) and tempo. */
export const keyAndTempo = (s) => (s
  ? [keyName(s.hearIn, s.minor), Number(s.tempo) > 0 ? String(Math.round(s.tempo)) : ''].filter(Boolean).join(' · ') : '');
/** The song at a place of the list Next and Prev go through, in the key it has there. */
export const songOn = (store, id, at) => {
  const sl = store.currentSetlist();
  return songAt(store.get(), sl && sl.songIds.length ? sl : null, at, id);
};
