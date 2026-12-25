// SHARE (Rig 2.13, D110): a setlist out as one file and in from one, over the store (shared/share-setlist.js has the rules).
// The dialogs are views/v6/share.js; main.js makes one of these and gives it to the views as ctx.share (never on the phone
// remote: it is not in its ctx).
import { SCHEMA, migrate, nestsDeeperThan, IMPORT_MAX_DEPTH, LIBRARY_MAX_CHARS, isTrialId } from './store.js';
import {
  SETLIST_KIND, SETLIST_EXT, setlistFile, cleanSong, staysBehind, planOf, withStandIns, backToWanted, refKey,
} from './shared/share-setlist.js';
import { songFingerprint } from './shared/patch-packs.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const NOT_ONE = 'That file is not a Worship Rig setlist.';

/**
 * Read a shared setlist: checked, normalised as every song from a file is, and cleaned again (a file written by hand may
 * hold what this app would never have put in it).
 * @param {string} text
 * @returns {{ok:true, doc:{songs:object, set:object, sounds:object}}|{ok:false, error:string}}
 */
export function readSetlistFile(text) {
  if (typeof text !== 'string' || text.length > 4 * LIBRARY_MAX_CHARS) return { ok: false, error: 'That file is too large.' };
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    return { ok: false, error: NOT_ONE };
  }
  if (!isObj(file) || file.kind !== SETLIST_KIND || !isObj(file.shared) || nestsDeeperThan(file, IMPORT_MAX_DEPTH)) {
    return { ok: false, error: NOT_ONE };
  }
  const raw = file.shared;
  if (typeof raw.schema === 'number' && raw.schema > SCHEMA) {
    return { ok: false, error: 'This setlist was made by a newer version of Worship Rig.' };
  }
  let lib;
  try {
    lib = migrate({ schema: raw.schema, songs: raw.songs, songOrder: raw.songOrder, setlists: raw.setlists,
      setlistOrder: raw.setlistOrder });
  } catch {
    return { ok: false, error: NOT_ONE };
  }
  const set = lib.setlists[lib.setlistOrder[0]];
  if (!set || !set.songIds.length) return { ok: false, error: 'There are no songs in that setlist.' };
  const songs = {};
  for (const id of set.songIds) songs[id] ||= cleanSong(lib.songs[id]);
  const sounds = {};
  for (const [k, v] of Object.entries(isObj(raw.sounds) ? raw.sounds : {}).slice(0, 2000)) {
    if (isObj(v) && typeof v.name === 'string') {
      sounds[k] = { name: v.name.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, 80), kind: String(v.kind || '').slice(0, 20) };
    }
  }
  return { ok: true, doc: { songs, set, sounds } };
}

/**
 * @param {object} o
 * @param {object} o.store
 * @param {() => object[]} o.instruments engine.listInstruments()
 * @param {() => boolean} [o.pads] a pads folder is here
 * @param {() => number} [o.now]
 */
export function createShareSetlist(o) {
  const { store } = o;
  const now = o.now || Date.now;
  const list = () => o.instruments() || [];
  const locked = () => !!store.get().settings.performLock;
  let last = null; // what the last add wrote, for Undo

  return {
    /**
     * @param {string} id
     * @param {{words?:boolean}} [opts] with notes and chord charts
     * @returns {{name:string, text:string}|null}
     */
    file(id, { words = true } = {}) {
      const doc = setlistFile(store.get(), id, { instruments: list(), words, schema: SCHEMA, now: now() });
      if (!doc) return null;
      const name = doc.shared.setlists.set1.name.replace(/[\\/:*?"<>|\p{Cc}]+/gu, '-').trim().slice(0, 80) || 'Setlist';
      return { name: `${name}${SETLIST_EXT}`, text: JSON.stringify(doc, null, 1) };
    },
    behind: (id) => staysBehind(store.get(), id, list()),
    /** Has a song of the set notes or a chart? */
    hasWords: (id) => (store.get().setlists[id]?.songIds || []).some((s) => {
      const x = store.getSong(s);
      return !!x && (!!x.notes.trim() || !!x.chart);
    }),
    /** What is in a file and what adding it would do. */
    look(text) {
      const r = readSetlistFile(text);
      if (!r.ok) return r;
      return { ok: true, doc: r.doc, plan: planOf(store.get(), r.doc, { instruments: list(), pads: !!o.pads?.() }) };
    },
    /**
     * Add it. The library's own songs are never written.
     * @param {object} doc look()'s
     * @param {{open?:boolean}} [opts] open: play it now
     * @returns {{ok:true, setlistId:string, name:string, added:number}|{ok:false, error:string}}
     */
    add(doc, { open = false } = {}) {
      if (locked()) return { ok: false, error: 'Perform lock is on. Unlock to add a setlist.' };
      if (store.loadInfo?.readOnly) return { ok: false, error: 'This window doesn’t save changes.' };
      const plan = planOf(store.get(), doc, { instruments: list(), pads: !!o.pads?.() }); // the library may have changed
      const { currentSetlistId, currentSongId, setlistIndex } = store.get().settings;
      const rec = { songs: [], setlistId: null, was: { currentSetlistId, currentSongId, setlistIndex } };
      const ids = [];
      for (const e of plan.songs) {
        if (e.id) {
          ids.push(e.id);
          continue;
        }
        const id = store.addSong(withStandIns(e.song, plan.missing), { setlistId: null, name: e.as });
        if (!id) { // the library is full (the store has said so): nothing half added
          for (const s of rec.songs) store.deleteSong(s.id);
          return { ok: false, error: 'The library is full, so nothing was added.' };
        }
        rec.songs.push({ id, print: songFingerprint(store.getSong(id)) });
        ids.push(id);
      }
      const at = plan.places.map((p) => ids[p.song]);
      const id = store.addSetlist(plan.setName, at);
      // addSetlist makes a first setlist the current one; what plays now is to stay as it is
      if (!currentSetlistId && store.get().settings.currentSetlistId) store.set('settings.currentSetlistId', null);
      const keys = plan.places.map((p, i) => (p.key ? { at: i, id: at[i], ...p.key } : null)).filter(Boolean);
      if (keys.length) store.set(`setlists.${id}.keys`, keys);
      plan.places.forEach((p, i) => p.skipped && store.setSkip(id, i, true));
      if (doc.set.padFade) store.set(`setlists.${id}.padFade`, doc.set.padFade);
      rec.setlistId = id;
      last = rec;
      if (open) store.setCurrentSetlist(id);
      return { ok: true, setlistId: id, name: plan.setName, added: rec.songs.length };
    },
    /** Take the last add back: the set, and its songs that nobody has changed or used elsewhere since. */
    undo() {
      if (!last || locked()) return false;
      const rec = last;
      last = null;
      const s0 = store.get();
      const { was } = rec;
      const back = s0.settings.currentSetlistId === rec.setlistId;
      if (s0.setlists[rec.setlistId]) store.deleteSetlist(rec.setlistId);
      if (back) {
        if (was.currentSetlistId && s0.setlists[was.currentSetlistId]) store.setCurrentSetlist(was.currentSetlistId);
        if (store.getSong(was.currentSongId)) store.selectSongId(was.currentSongId, was.setlistIndex);
      }
      const used = new Set(Object.values(store.get().setlists).flatMap((x) => x.songIds));
      for (const x of rec.songs) {
        const song = store.getSong(x.id);
        if (song && !used.has(x.id) && songFingerprint(song) === x.print) store.deleteSong(x.id);
      }
      return true;
    },
    /**
     * Sounds that have come since (a pack downloaded, a folder scanned): the places that wanted them get them back.
     * @returns {number} songs changed
     */
    restore() {
      const st = store.get();
      const mine = st.songOrder.map((id) => st.songs[id])
        .filter((s) => s && !isTrialId(s.id) && (s.drone?.wanted || s.patch.slots.some((x) => x?.wanted)));
      if (!mine.length) return 0;
      const here = new Set(list().map((x) => refKey(x.ref)));
      let n = 0;
      for (const song of mine) {
        const r = backToWanted(song, here);
        if (!r) continue;
        for (const { i, slot } of r.slots) store.set(`songs.${song.id}.patch.slots.${i}`, slot);
        if (r.drone) store.set(`songs.${song.id}.drone`, r.drone);
        n += 1;
      }
      return n;
    },
  };
}
