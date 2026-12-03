// Lane DELSOUNDS: shared/sample-usage.js, the songs a My Samples sound is used in (the warning before Delete sounds),
// over a real store: library order, every slot (UIA up to 16), several sounds per song, scenes never count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, memoryStorage } from '../../../app/js/store.js';
import { FACTORY_SONGS } from '../../../app/js/presets.js';
import { songsUsing, usageText } from '../../../app/js/shared/sample-usage.js';

function lib() {
  const store = createStore({ storage: memoryStorage(), warn: () => {}, requestIdle: null, autoFlush: false });
  store.seedFactory(FACTORY_SONGS);
  return store;
}
/** Put sound `id` on slot `slot` (a whole slot: factory songs have empty ones). */
const use = (store, songId, slot, id) => assert.ok(store.set(`songs.${songId}.patch.slots.${slot}`,
  { instrument: { type: 'sampler', id }, gain: 0.8 }));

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
