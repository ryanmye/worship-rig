// Lane DELSOUNDS: shared/sample-usage.js, the songs a My Samples sound is used in (the warning before Delete sounds),
// over a real store: library order, every slot (UIA up to 16), several sounds per song, scenes never count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, memoryStorage } from '../../../app/js/store.js';
import { FACTORY_SONGS } from '../../../app/js/presets.js';
import { songsUsing, bankSongsUsing, usageText } from '../../../app/js/shared/sample-usage.js';

function lib() {
  const store = createStore({ storage: memoryStorage(), warn: () => {}, requestIdle: null, autoFlush: false });
  store.seedFactory(FACTORY_SONGS);
  return store;
}
/**
 * Put sound `id` on slot `slot` (a whole slot). UI-2: factory songs end at their last instrument now, so the place is
 * made first when the song is shorter.
 */
const use = (store, songId, slot, id) => {
  while (store.get().songs[songId].patch.slots.length <= slot) store.addSlot(songId);
  assert.ok(store.set(`songs.${songId}.patch.slots.${slot}`, { instrument: { type: 'sampler', id }, gain: 0.8 }));
};

test('songsUsing: each sound’s songs in library order, with the slots; unused sounds have an empty list', () => {
  const store = lib();
  const [a, b, c] = store.get().songOrder;
  use(store, c, 0, 'user:sk-grand');
  use(store, a, 1, 'user:sk-grand');
  use(store, a, 3, 'user:sk-grand');
  use(store, b, 2, 'user:sk-pad');
  const m = songsUsing(store.get(), ['user:sk-grand', 'user:sk-pad', 'user:nobody']);
  const s = store.get().songs;
  assert.deepEqual(m.get('user:sk-grand'), [{ id: a, name: s[a].name, slots: [1, 3] },
    { id: c, name: s[c].name, slots: [0] }]);
  assert.deepEqual(m.get('user:sk-pad'), [{ id: b, name: s[b].name, slots: [2] }]);
  assert.deepEqual(m.get('user:nobody'), []);
  assert.deepEqual([...m.keys()], ['user:sk-grand', 'user:sk-pad', 'user:nobody']);
});

test('songsUsing: a song’s 16th slot counts; scenes hold no instruments and never count; odd input is safe', () => {
  const store = lib();
  const id = store.get().songOrder[0];
  while (store.get().songs[id].patch.slots.length < 16) store.addSlot(id);
  use(store, id, 15, 'user:x');
  store.set(`songs.${id}.scenes`, [{ slots: [{ gain: 0.5 }] }]);
  assert.deepEqual(songsUsing(store.get(), ['user:x']).get('user:x').map((e) => e.slots), [[15]]);
  assert.deepEqual([...songsUsing(null, ['user:x'])], [['user:x', []]]);
  assert.deepEqual([...songsUsing({ songs: { s: { patch: { slots: [null, {}] } } } }, ['user:x', 7])],
    [['user:x', []]]);
});

test('usageText: plain words, at most three names', () => {
  assert.equal(usageText([]), 'Not used in any song.');
  assert.equal(usageText([{ name: 'Oceans' }]), 'Used in “Oceans”.');
  assert.equal(usageText([{ name: 'A' }, { name: 'B' }]), 'Used in “A” and “B”.');
  assert.equal(usageText([{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }]),
    'Used in “A”, “B”, “C” and 1 more song.');
  assert.equal(usageText([1, 2, 3, 4, 5].map((n) => ({ name: `S${n}` }))),
    'Used in “S1”, “S2”, “S3” and 2 more songs.');
});

test('songsUsing: a trial song (a Song bank song being tried) is not the library’s and never counts', () => {
  const store = lib();
  const [a] = store.get().songOrder;
  use(store, a, 0, 'user:x');
  const state = store.get();
  const trial = { ...state.songs[a], name: 'Trying' };
  const m = songsUsing({ ...state, songs: { ...state.songs, 'trial:1': trial } }, ['user:x']);
  assert.deepEqual(m.get('user:x').map((e) => e.id), [a]);
});

test('bankSongsUsing: the Song bank songs (not in the library) on each sound, with the slots; odd input is safe', () => {
  const song = (...ids) => ({ patch: { slots: ids.map((id) => (id ? { instrument: { type: 'sampler', id } } : null)) } });
  const bank = [
    { packId: 'p:a.json', name: 'A', song: song(null, 'user:x', 'user:x') },
    { packId: 'p:b.json', name: '', song: song('user:y') },
    { packId: 'p:c.json', name: 'C', song: null },
    null,
  ];
  const m = bankSongsUsing(bank, ['user:x', 'user:y', 'user:z']);
  assert.deepEqual(m.get('user:x'), [{ id: 'p:a.json', name: 'A', slots: [1, 2] }]);
  assert.deepEqual(m.get('user:y'), [{ id: 'p:b.json', name: 'Untitled', slots: [0] }]);
  assert.deepEqual(m.get('user:z'), []);
  assert.deepEqual([...bankSongsUsing(undefined, ['user:x'])], [['user:x', []]]);
});

test('usageText: Song bank songs are named apart from the library’s', () => {
  const bank = [{ name: 'B1' }, { name: 'B2' }];
  assert.equal(usageText([], 3, bank), 'Used in 2 Song bank songs (not in your library).');
  assert.equal(usageText([], 3, bank.slice(1)), 'Used in 1 Song bank song (not in your library).');
  assert.equal(usageText([{ name: 'A' }], 3, bank), 'Used in “A”. Also in 2 Song bank songs.');
  assert.equal(usageText([{ name: 'A' }], 3, []), 'Used in “A”.');
});
