// SETS (D102): the setlist edits of Perform and their Undo (views/v6/sidebar/set-edits.js), over the real store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blankSong } from '../../../app/js/presets.js';
import { createStore, memoryStorage, skipOf } from '../../../app/js/store.js';
import { placeKeyOf } from '../../../app/js/shared/place-keys.js';
import {
  nextPlace, insertSong, removePlace, movePlace, skipPlace, keyPlace, playNext, canUndo, undoEdit, findSongs, songOn,
} from '../../../app/js/views/v6/sidebar/set-edits.js';

const G = { hearIn: 7, playIn: 0, transposeOctave: 0 };
function rig(names = 'ABCDEF', in_ = 'ABCD') {
  const store = createStore({ storage: memoryStorage(), warn: () => {} });
  const id = Object.fromEntries([...names].map((n) => [n, store.addSong(blankSong({ name: n }), { setlistId: null })]));
  const sl = store.addSetlist('Set', [...in_].map((n) => id[n]), { select: true });
  store.selectSongId(id[in_[0]], 0);
  const order = () => store.get().setlists[sl].songIds.map((x) => store.getSong(x).name).join('');
  const at = () => `${store.currentSong().name}${store.currentIndex()}`;
  const next = () => store.getSong(store.neighbors().next?.id)?.name || null;
  return { store, id, sl, order, at, next };
}

test('a song from outside goes in after the playing one, and the set goes on after it', () => {
  const r = rig();
  r.store.selectSongId(r.id.B, 1);
  insertSong(r.store, r.sl, r.id.F, nextPlace(r.store));
  assert.equal(r.order(), 'ABFCD');
  assert.deepEqual([r.at(), r.next()], ['B1', 'F']);
  r.store.selectSongId(r.id.F, 2);
  assert.equal(r.next(), 'C');
});

test('Play next: one to come moves up, one that was played goes in once more with its key, a skipped one plays', () => {
  const r = rig();
  keyPlace(r.store, r.sl, 0, G);
  r.store.selectSongId(r.id.B, 1);
  assert.equal(playNext(r.store, r.sl, 3), 2);
  assert.equal(r.order(), 'ABDC');
  assert.equal(playNext(r.store, r.sl, 0), 2); // A again
  assert.equal(r.order(), 'ABADC');
  assert.equal(songOn(r.store, r.id.A, 2).hearIn, 7);
  assert.equal(r.at(), 'B1');
  assert.equal(playNext(r.store, r.sl, 2), -1, 'it is next already');
  skipPlace(r.store, r.sl, 4, true);
  assert.equal(playNext(r.store, r.sl, 4), 2);
  assert.deepEqual([r.order(), skipOf(r.store.currentSetlist())], ['ABCAD', []]);
  undoEdit(r.store, r.sl); // the move and the mark are one
  assert.deepEqual([r.order(), skipOf(r.store.currentSetlist())], ['ABADC', [4]]);
});

test('Undo takes back every edit, one after the other, with the skip and the key of a removed place', () => {
  const r = rig();
  const start = JSON.stringify(r.store.currentSetlist());
  skipPlace(r.store, r.sl, 2, true);
  keyPlace(r.store, r.sl, 2, G);
  removePlace(r.store, r.sl, 2);
  movePlace(r.store, r.sl, 2, 1);
  insertSong(r.store, r.sl, r.id.E, 0);
  assert.equal(r.order(), 'EADB');
  assert.equal(r.at(), 'A1');
  undoEdit(r.store, r.sl);
  undoEdit(r.store, r.sl);
  undoEdit(r.store, r.sl);
  assert.equal(r.order(), 'ABCD');
  assert.deepEqual(skipOf(r.store.currentSetlist()), [2]);
  assert.deepEqual(placeKeyOf(r.store.currentSetlist(), 2), G);
  undoEdit(r.store, r.sl);
  undoEdit(r.store, r.sl);
  assert.equal(canUndo(r.store, r.sl), false);
  assert.equal(JSON.stringify(r.store.currentSetlist()), start, 'the set of before');
  assert.equal(r.at(), 'A0');
});

test('a set changed elsewhere since is left alone', () => {
  const r = rig();
  movePlace(r.store, r.sl, 1, 2);
  r.store.addToSetlist(r.sl, r.id.F); // a plugin, the phone
  assert.equal(canUndo(r.store, r.sl), false);
  assert.equal(undoEdit(r.store, r.sl), false);
  assert.equal(r.order(), 'ACBDF');
});

test('two letters find a song: the start of its name, of a word, its initials, then anywhere', () => {
  const songs = ['Building Swell', 'Goodness of God', 'Upright + Pad', 'Café Song', 'Swell']
    .map((name, i) => ({ id: `${i}`, name }));
  const f = (q) => findSongs(songs, q).map((s) => s.name);
  assert.deepEqual(f('sw'), ['Swell', 'Building Swell']);
  assert.deepEqual(f('gog'), ['Goodness of God']);
  assert.deepEqual(f('cafe'), ['Café Song']);
  assert.deepEqual(f('righ'), ['Upright + Pad']);
  assert.deepEqual(f('zz'), []);
  assert.equal(f(' ').length, 5);
});
