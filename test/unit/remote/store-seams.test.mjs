// Full remote (D49, REMOTE-FULL §4.3, §9 step 2): the store seams the remote's mirror and the Mac's remote-host use:
// canonicalPath, {mirror:true} + applyMirror, withIds. Real store, memory storage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, memoryStorage, STORAGE_KEY } from '../../../app/js/store.js';

const quiet = { requestIdle: null, warn: () => {}, autoFlush: false };
const mac = (o = {}) => createStore({ storage: memoryStorage(), debounceMs: 0, ...quiet, ...o });
const tick = () => new Promise((r) => setTimeout(r, 5));

/** Every alias form the views write (grep of views, CLAUDE.md "Store"), plus canonical and settings paths. */
const CORPUS = [
  'slots.0.gain', 'slots.1.pan', 'slots.1.instrument', 'slots.2.muted', 'slots.0.params.attack', 'master.volume',
  'drone.gain', 'drone.brightness', 'song.name', 'song.tempo', 'song.notes', 'fx.reverb.mix', 'fx.delay.feedback',
  'slots.3', 'settings.theme', 'settings.monoOutput', 'settings.performLock', 'setlistOrder', 'songOrder',
];

test('canonicalPath: aliases resolve against the current song; set(alias) = set(canonical)', () => {
  // D55: the notes written below are history versions with a time; one clock, so the two stores agree
  const now = () => 1_700_000_000_000;
  const a = mac({ now });
  const b = mac({ now });
  const id = a.get().settings.currentSongId;
  assert.ok(id);
  b.importJSON(a.exportJSON(), { replace: true });
  assert.equal(b.get().settings.currentSongId, id);
  assert.equal(a.canonicalPath('slots.1.gain'), `songs.${id}.patch.slots.1.gain`);
  assert.equal(a.canonicalPath('master.volume'), `songs.${id}.patch.fx.master.volume`);
  assert.equal(a.canonicalPath('drone.gain'), `songs.${id}.drone.gain`);
  assert.equal(a.canonicalPath('song.name'), `songs.${id}.name`);
  assert.equal(a.canonicalPath(`songs.${id}.patch.slots.1.gain`), `songs.${id}.patch.slots.1.gain`, 'idempotent');
  assert.equal(a.canonicalPath('settings.theme'), 'settings.theme');
  for (const bad of ['', null, 3, 'songs.__proto__.x', 'settings.constructor', 'a..b']) {
    assert.equal(a.canonicalPath(bad), null, String(bad));
  }
  const values = { brightness: 0.61, gain: 0.42, pan: -0.3, volume: 0.8, name: 'Renamed', tempo: 97, notes: 'hi' };
  for (const p of CORPUS) {
    const c = a.canonicalPath(p);
    assert.ok(c, p);
    assert.equal(a.canonicalPath(c), c, `${p}: canonical is a fixed point`);
    const leaf = p.split('.').pop();
    if (!(leaf in values)) continue;
    a.set(p, values[leaf]);
    b.set(c, values[leaf]);
  }
  assert.deepEqual(b.get().songs[id], a.get().songs[id]);
});

test('canonicalPath: no current song → aliases are null, canonical paths still resolve', () => {
  const s = mac({ seed: false });
  assert.equal(s.get().settings.currentSongId, null);
  assert.equal(s.canonicalPath('slots.1.gain'), null);
  assert.equal(s.canonicalPath('master.volume'), null);
  assert.equal(s.canonicalPath('settings.monoOutput'), 'settings.monoOutput');
});

test('withIds: helpers take the given ids, in order; bad / existing / missing ids throw before any write', () => {
  const s = mac();
  const before = s.get();
  const id = s.withIds(['song_abcdef123456'], () => s.addSong(null, { name: 'From the phone' }));
  assert.equal(id, 'song_abcdef123456');
  assert.equal(s.get().songs[id].name, 'From the phone');
  const sl = s.withIds(['set_zz9900aa'], () => s.addSetlist('Sunday'));
  assert.equal(sl, 'set_zz9900aa');
  const dup = s.withIds(['song_dup0000001'], () => s.duplicateSong(id));
  assert.equal(dup, 'song_dup0000001');
  assert.equal(s.get().songs[dup].name, 'From the phone (copy)');
  const after = s.get();
  for (const bad of [['song_ABC123'], ['song_abc'], ['songx_abcdef'], [id], ['song_aaaaaa1', 'song_aaaaaa1'], 'x',
    Array(9).fill(0).map((_, i) => `song_aaaaaa${i}`)]) {
    assert.throws(() => s.withIds(bad, () => s.addSong(null)), RangeError, JSON.stringify(bad));
  }
  assert.throws(() => s.withIds([], () => s.addSong(null)), /no song id/);
  assert.throws(() => s.withIds(['set_abcdef12'], () => s.addSong(null)), /no song id/, 'wrong kind');
  assert.throws(() => s.withIds(['song_abcdef99'], () => s.withIds(['song_abcdef98'], () => 1)), /nested/);
  assert.equal(s.get(), after, 'nothing written by a refused withIds');
  // after withIds the store mints its own ids again
  const own = s.addSong(null);
  assert.ok(own && own !== id && !own.startsWith('song_abcdef'));
  assert.notEqual(before, after);
});

test('withIds: a helper that mints nothing (addSlot) runs normally and ignores the ids', () => {
  const s = mac();
  const id = s.get().settings.currentSongId;
  const n = s.get().songs[id].patch.slots.length;
  s.withIds(['song_unused0001'], () => s.addSlot(id));
  assert.equal(s.get().songs[id].patch.slots.length, n + 1);
  assert.equal(s.get().songs.song_unused0001, undefined);
});

test('mirror: snapshot in through storage + reload, patches through applyMirror, never persisted', async () => {
  const a = mac();
  const storage = memoryStorage();
  const m = createStore({ storage, seed: false, mirror: true, debounceMs: 0, ...quiet });
  storage.setItem(STORAGE_KEY, JSON.stringify(a.get())); // remote-host's snapshot: the state as it is
  assert.ok(m.reload());
  assert.deepEqual(m.get(), a.get());
  m.flush();
  const raw = storage.getItem(STORAGE_KEY);
  const id = a.get().settings.currentSongId;
  const seen = [];
  m.subscribe((_st, paths) => seen.push(paths));
  const p = `songs.${id}.patch.slots.1.gain`;
  assert.ok(m.applyMirror([[p, 0.123], [`songs.${id}.name`, 'Mac name'], ['meta.edited', true]], []));
  assert.equal(m.get().songs[id].patch.slots[1].gain, 0.123);
  assert.ok(Object.isFrozen(m.get().songs[id].patch.slots[1]));
  m.flush();
  assert.deepEqual(seen, [[p, `songs.${id}.name`, 'meta.edited']], 'one notification with every path');
  assert.equal(m.applyMirror([[p, 0.123]]), false, 'unchanged → no notification');
  // deletions
  assert.ok(m.applyMirror([[`songs.${id}.chart`, { text: 'x', format: 'plain' }]]));
  assert.ok(m.applyMirror([], [`songs.${id}.chart`]));
  assert.equal(m.get().songs[id].chart, undefined);
  assert.equal(m.applyMirror([], [`songs.${id}.chart`]), false);
  // raw: no validation (the Mac's patch already carries the validated value), but reserved keys never land
  assert.ok(m.applyMirror([[`songs.${id}.patch.slots.1.gain`, 7]]));
  assert.equal(m.get().songs[id].patch.slots[1].gain, 7);
  assert.equal(m.applyMirror([['songs.__proto__.x', 1], ['a..b', 1], [3, 1]]), false);
  assert.equal({}.x, undefined);
  // the optimistic local write still validates (the remote's own edits)
  assert.ok(m.set(p, 7));
  assert.equal(m.get().songs[id].patch.slots[1].gain <= 2, true);
  await tick();
  assert.equal(m.persistNow(), false, 'a mirror never saves');
  assert.equal(storage.getItem(STORAGE_KEY), raw, 'storage untouched by edits');
});

test('applyMirror refuses on an ordinary store', () => {
  const s = mac();
  const before = s.get();
  assert.equal(s.applyMirror([['settings.theme', 'x']]), false);
  assert.equal(s.get(), before);
});
