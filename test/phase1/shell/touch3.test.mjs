// TOUCH3 (D51): the store side of the starter curves. settings.keyboards[<name>].modelOffered (true = the
// first-connection offer was shown) is validated like `remember`; a starter curve written through starterWrite is an
// ordinary points curve the controller plays; Undo puts the entry back as it was. Device-local: never exported.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeKeyboards, migrate } from '../../../app/js/store.js';
import { keyboardModel, starterWrite, starterOffer } from '../../../app/js/shared/keyboard-models.js';
import { compileKeyboard, calVelocity } from '../../../app/js/shared/velocity-cal.js';
import { makeStore } from './helpers.mjs';

const kbs = (store) => store.get().settings.keyboards || {};

test('modelOffered: only true is kept (setKeyboard and a hand-edited file), the offer then stays away', () => {
  const store = makeStore();
  assert.equal(store.setKeyboard('FP-10', { modelOffered: true }), true);
  assert.deepEqual(kbs(store)['FP-10'], { modelOffered: true });
  assert.equal(starterOffer('FP-10', kbs(store)['FP-10']), null, 'offered once');
  store.setKeyboard('FP-10', { modelOffered: 'yes' });
  assert.equal(kbs(store)['FP-10'], undefined, 'anything else removes it (and the empty entry)');
  store.setKeyboard('FP-10', { modelOffered: true, remember: true });
  store.setKeyboard('FP-10', { modelOffered: null });
  assert.deepEqual(kbs(store)['FP-10'], { remember: true });
  // a hand-edited file
  assert.deepEqual(normalizeKeyboards({ a: { modelOffered: 1 }, b: { modelOffered: true }, c: { modelOffered: 'x',
    remember: true } }), { b: { modelOffered: true }, c: { remember: true } });
  const raw = { settings: { keyboards: { 'P-45': { modelOffered: true }, x: { modelOffered: false } } } };
  const once = migrate(structuredClone(raw));
  assert.deepEqual(once.settings.keyboards, { 'P-45': { modelOffered: true } });
  assert.deepEqual(migrate(structuredClone(once)).settings.keyboards, once.settings.keyboards, 'idempotent');
});

test('a starter curve is a points curve: written, played, undone; Shape and Balance untouched; never exported', () => {
  const store = makeStore();
  store.setKeyboard('P-45', { modelOffered: true, adjust: { heavier: 10 }, balance: { black: -2 } });
  const before = structuredClone(kbs(store)['P-45']);
  const w = starterWrite(kbs(store)['P-45'], keyboardModel('yamaha-p45'));
  assert.equal(store.setKeyboard('P-45', w.apply), true);
  const e = kbs(store)['P-45'];
  assert.deepEqual(e.velocity, { in: [0, 18, 108, 127], out: [0, 0, 127, 127] });
  assert.deepEqual(e.adjust, before.adjust);
  assert.deepEqual(e.balance, before.balance);
  // the controller's compile of the starter points alone: 18 and under are silent, 108 and over are full
  const k = compileKeyboard({ velocity: e.velocity });
  assert.deepEqual([10, 18, 63, 108, 127].map((v) => calVelocity(k.cal, v)), [0, 0, 64, 127, 127]);
  assert.equal(/modelOffered|P-45/.test(store.exportJSON()), false, 'device-local');
  store.setKeyboard('P-45', w.undo);
  assert.deepEqual(kbs(store)['P-45'], before, 'Undo: as it was');
  // every table curve is accepted by the store (none refused as invalid)
  const s2 = makeStore();
  for (const id of ['roland-fp10', 'roland-fp10-b', 'roland-fp30', 'yamaha-p45', 'yamaha-p515', 'kawai-es110',
    'kawai-es100', 'kawai-es7', 'kawai-mp11se', 'casio-pxs3000', 'casio-pxs5000', 'casio-pxs7000',
    'arturia-keylab88mk2']) {
    assert.equal(s2.setKeyboard(id, starterWrite(null, keyboardModel(id)).apply), true, id);
  }
});
