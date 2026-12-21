// SETLIST (plugin API 1.1, Rig 2.2; rigbuild/playnotes/SETLIST.md, SDK spec/api.md §9.7): an integration with
// `permissions.setlist` builds a setlist from library songs and may set those songs' keys. Swift (RigPluginSetlist)
// checked the permission, the kind, the rate and the call's shape, and stamped `from` ({plugin, name}); this file is
// the authority on the library: every write goes through store helpers.
//
// Keys reuse Rig's one key system, the song's own hearIn / playIn / transposeOctave (no per-setlist key):
//   hands 'follow' = Perform's key grid (controller.js droneKey): hearIn = key, playIn moves, transpose kept;
//   hands 'keep'   = Perform's transpose: hearIn = key, playIn stays, Easy Transpose takes the difference.
// Never: add / delete / rename songs, change anything on a song but those three fields, touch a setlist this plugin
// didn't make (`setlists.<id>.plugin`), select a setlist or song. One undo level per plugin, page memory only.
import { mod12, transposeSemis, keyName } from './shared/music.js';
import { cleanPluginText, cleanPluginName } from './shared/plugin-text.js';

export const MAX_ITEMS = 100;
export const MAX_OWNED = 20;
export const NAME_MAX = 60;
export const HANDS = Object.freeze(['follow', 'keep']);
const KEY_FIELDS = ['hearIn', 'playIn', 'transposeOctave'];
const LETTER = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const KEY_RE = /^([A-G])([#b]?)(m?)$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const refuse = (error, message) => ({ ok: false, error, message });

/**
 * A key name as Rig writes them ('Eb', 'C#m'), with the other spelling of the same pitch accepted ('D#', 'Gb').
 * @param {*} s
 * @returns {{pc:number, minor:boolean}|null}
 */
export function parseKey(s) {
  if (typeof s !== 'string') return null;
  const m = KEY_RE.exec(s.trim());
  if (!m) return null;
  const pc = mod12(LETTER[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0));
  return { pc, minor: m[3] === 'm' };
}

/**
 * The key fields a song gets for `key` under `hands` (SETLIST.md). The song's `minor` never changes: a key of the
 * other mode is taken as its relative (same notes).
 * @param {{hearIn:number, playIn:number, transposeOctave?:number, minor?:boolean}} song
 * @param {{pc:number, minor:boolean}} key
 * @param {'follow'|'keep'} hands
 * @returns {{hearIn:number, playIn:number, transposeOctave:number}}
 */
export function keyFields(song, key, hands) {
  const songMinor = !!song.minor;
  let hear = key.pc;
  if (key.minor && !songMinor) hear = mod12(key.pc + 3); // Em for a major song → G
  else if (!key.minor && songMinor) hear = mod12(key.pc + 9); // G for a minor song → Em
  const oct = Number.isInteger(song.transposeOctave) ? song.transposeOctave : 0;
  if (hands === 'keep') return { hearIn: hear, playIn: song.playIn, transposeOctave: 0 };
  const semis = transposeSemis(song.playIn, song.hearIn);
  return { hearIn: hear, playIn: mod12(hear - semis), transposeOctave: oct };
}

const pick = (song) => ({ hearIn: song.hearIn, playIn: song.playIn, transposeOctave: song.transposeOctave || 0 });
const same = (a, b) => KEY_FIELDS.every((k) => (a[k] || 0) === (b[k] || 0));

/**
 * @param {object} o
 * @param {object} o.store
 * @param {(text:string, kind?:string, opts?:object) => *} [o.toast]
 * @returns {{call:(from:object, req:object) => object, undo:(plugin:string) => {undone:boolean}}}
 */
export function createPluginSetlist(o) {
  const store = o.store;
  const last = new Map(); // plugin id → its last build's undo record

  /** The checks a call passes before anything is written. @returns {object} {ok:false,…} or the plan */
  function plan(plugin, a) {
    if (!isObj(a)) return refuse('invalid', 'setlist.set needs {name, items}');
    for (const k of Object.keys(a)) {
      if (!['name', 'items', 'hands'].includes(k)) return refuse('invalid', `unknown field ${k}`);
    }
    const name = typeof a.name === 'string' ? cleanPluginText(a.name, NAME_MAX) : '';
    if (!name) return refuse('invalid', 'name: 1-60 characters');
    const hands = a.hands === undefined ? 'follow' : a.hands;
    if (!HANDS.includes(hands)) return refuse('invalid', 'hands: "follow" or "keep"');
    if (!Array.isArray(a.items)) return refuse('invalid', 'items: an array');
    if (a.items.length > MAX_ITEMS) return refuse('too-large', `items: at most ${MAX_ITEMS}`);
    const s = store.get();
    const keys = new Map(); // song id → key name asked
    const songIds = [];
    for (let i = 0; i < a.items.length; i++) {
      const it = a.items[i];
      if (!isObj(it) || Object.keys(it).some((k) => k !== 'song' && k !== 'key')) {
        return refuse('invalid', `items[${i}]: {song, key?}`);
      }
      const id = it.song;
      if (typeof id !== 'string' || !has(s.songs, id) || id.startsWith('trial:')) {
        return refuse('invalid', `items[${i}].song: no such song`);
      }
      if (it.key !== undefined) {
        const k = parseKey(it.key);
        if (!k) return refuse('invalid', `items[${i}].key: a key name like G, Bb or F#m`);
        const n = keyName(k.pc, k.minor);
        if (keys.has(id) && keys.get(id).name !== n) return refuse('invalid', `items[${i}]: the same song in two keys`);
        keys.set(id, { name: n, key: k });
      }
      songIds.push(id);
    }
    const sameName = Object.values(s.setlists).filter((l) => l.name === name);
    const mine = sameName.find((l) => l.plugin === plugin) || null;
    if (!mine && sameName.length) return refuse('busy', `a setlist you made is called "${name}"`);
    if (!mine) {
      const owned = Object.values(s.setlists).filter((l) => l.plugin === plugin).length;
      if (owned >= MAX_OWNED) return refuse('too-large', `this plugin already made ${MAX_OWNED} setlists`);
    }
    return { ok: true, name, hands, songIds, keys, mine };
  }

  function set(from, a) {
    const s0 = store.get();
    if (s0.settings && s0.settings.performLock) return refuse('locked', 'Perform Lock is on');
    if (store.loadInfo && store.loadInfo.readOnly) return refuse('failed', 'the library is read-only');
    const p = plan(from.plugin, a);
    if (!p.ok) return p;
    const rec = { setlistId: null, created: false, prevSongIds: null, songIds: p.songIds, keys: [] };
    // keys first (all checked above); each change is recorded with what it replaced, for Undo
    for (const [id, { key }] of p.keys) {
      const song = store.get().songs[id];
      const before = pick(song);
      const after = keyFields(song, key, p.hands);
      if (same(before, after)) continue;
      for (const f of KEY_FIELDS) if (before[f] !== after[f]) store.set(`songs.${id}.${f}`, after[f]);
      rec.keys.push({ id, before, after: pick(store.get().songs[id]) });
    }
    if (p.mine) {
      rec.setlistId = p.mine.id;
      rec.prevSongIds = p.mine.songIds.slice();
      store.replaceSetlistSongs(p.mine.id, p.songIds);
    } else {
      const cur = store.get().settings.currentSetlistId;
      const id = store.addSetlist(p.name, p.songIds);
      store.set(`setlists.${id}.plugin`, from.plugin);
      // addSetlist makes a first setlist current; a plugin never selects one (SETLIST.md)
      if (store.get().settings.currentSetlistId !== cur) store.set('settings.currentSetlistId', cur);
      rec.setlistId = id;
      rec.created = true;
    }
    rec.songIds = store.get().setlists[rec.setlistId].songIds.slice();
    last.set(from.plugin, rec);
    if (typeof o.toast === 'function') {
      o.toast(`${cleanPluginName(from.name)} built “${p.name}”`, 'info',
        { ms: 8000, action: { label: 'Undo', run: () => undo(from.plugin) } });
    }
    return { ok: true, ret: { id: rec.setlistId, created: rec.created, songs: p.songIds.length, keys: rec.keys.length } };
  }

  /**
   * The plugin's last build, taken back. What the user changed since is left as the user left it.
   * @param {string} plugin
   * @returns {{undone:boolean}}
   */
  function undo(plugin) {
    const rec = last.get(plugin);
    if (!rec) return { undone: false };
    last.delete(plugin);
    const s = store.get();
    for (const k of rec.keys) {
      const song = s.songs[k.id];
      if (!song || !same(pick(song), k.after)) continue; // changed since (by the user): theirs now
      for (const f of KEY_FIELDS) {
        if ((song[f] || 0) !== k.before[f]) store.set(`songs.${k.id}.${f}`, k.before[f]);
      }
    }
    const sl = store.get().setlists[rec.setlistId];
    if (sl && sl.plugin === plugin && JSON.stringify(sl.songIds) === JSON.stringify(rec.songIds)) {
      if (rec.created) store.deleteSetlist(rec.setlistId);
      else store.replaceSetlistSongs(rec.setlistId, rec.prevSongIds);
    }
    return { undone: true };
  }

  /**
   * Swift's call: {op:'set', args} | {op:'undo'}. Never throws.
   * @param {{plugin:string, name?:string}} from stamped by Swift
   * @param {{op:string, args?:object}} req
   * @returns {{ok:boolean, ret?:object, error?:string, message?:string}}
   */
  function call(from, req) {
    if (!isObj(from) || typeof from.plugin !== 'string' || !from.plugin || !isObj(req)) {
      return refuse('invalid', 'bad call');
    }
    try {
      if (req.op === 'set') return set(from, req.args);
      if (req.op === 'undo') return { ok: true, ret: undo(from.plugin) };
      return refuse('invalid', 'unknown op');
    } catch (err) {
      console.warn('[plugins] setlist call failed', err);
      return refuse('failed', 'could not change the library');
    }
  }

  return { call, undo };
}
