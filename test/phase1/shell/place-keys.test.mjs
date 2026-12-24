// SETS (D102): a song's key at one place of a setlist (setlists.<id>.keys, shared/place-keys.js): the library's song
// stays as it is, also in files and after a restart; the key follows its place through every edit of the set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blankSong } from '../../../app/js/presets.js';
import { createStore, memoryStorage, STORAGE_KEY } from '../../../app/js/store.js';
import { placeKeyOf, placeKeysOf, withPlaceKey, songAt } from '../../../app/js/shared/place-keys.js';
import { topicValue } from '../../../app/js/shared/plugin-topics.js';
import { createController } from '../../../app/js/controller.js';
import { MidiInput } from '../../../app/js/midi.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, tick } from './helpers.mjs';

const G = { hearIn: 7, playIn: 0, transposeOctave: 0 };
const E = { hearIn: 4, playIn: 4, transposeOctave: 0 };

/** Three songs in C; the first is in the set twice: a b c a. */
function rig(store = makeStore()) {
  const [a, b, c] = ['A', 'B', 'C'].map((name) => store.addSong(blankSong({ name }), { setlistId: null }));
  const id = store.addSetlist('Set', [a, b, c, a], { select: true });
  store.selectSongId(a, 0);
  const sl = () => store.get().setlists[id];
  const key = (at, k) => store.set(`setlists.${id}.keys`, withPlaceKey(sl(), at, k));
  const hears = (at) => songAt(store.get(), sl(), at, sl().songIds[at]).hearIn;
  return { store, a, b, c, id, sl, key, hears, cur: () => store.currentSong() };
}

test('the same song twice in two keys: each place has its own, the library keeps its key', () => {
  const r = rig();
  assert.equal(r.key(3, G), true);
  assert.deepEqual([r.hears(0), r.hears(3)], [0, 7]);
  assert.equal(r.cur().hearIn, 0, 'the playing place is another one');
  assert.equal('libraryKey' in r.store.get().settings, false);
  r.store.selectSongId(r.a, 3);
  assert.equal(r.cur().hearIn, 7, 'what plays is in the place’s key');
  assert.equal(r.hears(0), 0);
  r.store.selectSongId(r.a, 0); // the same song, its other place
  assert.equal(r.cur().hearIn, 0);
  r.store.selectSongId(r.a, 3);
  r.store.selectSongId(r.b, 1);
  assert.equal(r.store.getSong(r.a).hearIn, 0);
  assert.equal(r.store.get().settings.libraryKey, undefined);
});

test('a key for the playing place is heard at once; Key on Perform then changes that place only', () => {
  const r = rig();
  r.key(0, G);
  assert.equal(r.cur().hearIn, 7);
  r.store.set(`songs.${r.a}.hearIn`, 9);
  assert.equal(placeKeyOf(r.sl(), 0).hearIn, 9);
  assert.equal(r.hears(3), 0);
  r.key(0, null); // the song's own key again
  assert.equal(r.cur().hearIn, 0);
  assert.equal('keys' in r.sl(), false);
  r.store.set(`songs.${r.a}.hearIn`, 2); // no key of its own: the song's, as ever
  assert.equal('keys' in r.sl(), false);
  assert.deepEqual([r.hears(0), r.hears(3)], [2, 2]);
});

test('the key follows its place: move, insert, remove, and the song deleted', () => {
  const r = rig();
  r.key(1, E);
  const at = () => placeKeysOf(r.sl()).map((k) => [k.at, k.hearIn]);
  r.store.moveSong(r.id, 1, 2);
  assert.deepEqual(at(), [[2, 4]]);
  r.store.addToSetlist(r.id, r.c, 0);
  assert.deepEqual(at(), [[3, 4]]);
  r.store.removeFromSetlist(r.id, 0);
  assert.deepEqual(at(), [[2, 4]]);
  r.store.deleteSong(r.b);
  assert.equal('keys' in r.sl(), false);
});

test('taking the playing place out of the set doesn’t change the key you hear; the next song puts it back', () => {
  const r = rig();
  r.key(0, G);
  r.store.removeFromSetlist(r.id, 0);
  assert.equal(r.cur().hearIn, 7);
  r.store.set(`songs.${r.a}.hearIn`, 5); // no place any more: a key now is the song's
  r.store.selectSongId(r.b, 0);
  assert.equal(r.store.getSong(r.a).hearIn, 5);
});

test('files have every song in its own key; a restart in the middle of the set goes on in the place’s', () => {
  const storage = memoryStorage();
  const r = rig(makeStore({ storage }));
  r.key(3, G);
  r.store.selectSongId(r.a, 3);
  const file = JSON.parse(r.store.exportJSON());
  assert.equal(file.songs[r.a].hearIn, 0);
  assert.equal('libraryKey' in file.settings, false);
  assert.equal(JSON.parse(r.store.exportSong(r.a)).song.hearIn, 0);
  r.store.persistNow();
  const again = createStore({ storage, warn: () => {} });
  assert.equal(again.currentSong().hearIn, 7);
  again.selectSongId(r.b, 1);
  assert.equal(again.getSong(r.a).hearIn, 0);
  const other = makeStore(); // a backup restored, and the set added to another library
  assert.equal(other.importJSON(JSON.stringify(file), { replace: true }).ok, true);
  assert.equal(other.currentSong().hearIn, 7, 'it opens on that place');
  const third = makeStore();
  const got = third.importJSON(JSON.stringify(file));
  assert.deepEqual(placeKeysOf(third.get().setlists[got.setlistIds.at(-1)]).map((k) => [k.at, k.hearIn]), [[3, 7]]);
  assert.ok(storage.getItem(STORAGE_KEY));
});

test('bad and moved entries mean nothing; a set without keys stays as it was', () => {
  const r = rig();
  const before = JSON.stringify(r.sl());
  assert.equal(r.store.set(`setlists.${r.id}.keys`, [{ at: 1, id: r.a, ...G }, { at: 9, id: r.a, ...G }, { at: 0 }]), false);
  assert.equal(JSON.stringify(r.sl()), before);
  assert.equal(r.store.set('settings.libraryKey', { id: r.a, ...G }), false);
});

test('a plugin reads the place’s key in the set', () => {
  const r = rig();
  r.key(3, G);
  const v = topicValue('setlist', { lib: r.store.get(), ctl: null });
  assert.deepEqual(v.songs.map((s) => s.key), ['C', 'C', 'C', 'G']);
});

test('the engine gets the place’s key with the song, once', async () => {
  const r = rig();
  r.key(1, G);
  const engine = fakeEngine();
  const midi = new MidiInput({ nav: null, warn: () => {} });
  midi.access = {};
  const ctl = createController({ store: r.store, engine, midi, recorder: null, doc: fakeDoc(), nav: null,
    win: new EventTarget(), rig: null, timers: fakeTimers(), now: () => 1000, locks: null });
  await ctl.start();
  for (let i = 0; i < 20; i++) await tick();
  const from = engine.calls.length;
  await ctl.nextSong();
  for (let i = 0; i < 20; i++) await tick();
  const sent = engine.calls.slice(from).filter((c) => c[0] === 'setTranspose').map((c) => c[1]);
  assert.deepEqual(sent, [-5]);
  assert.equal(ctl.status.songId, r.b);
  ctl.dispose?.();
});
