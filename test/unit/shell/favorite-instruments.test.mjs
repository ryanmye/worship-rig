// MENU900 (Ryan: "a favorites bar for instruments"): settings.favoriteInstruments in the store: validated, kept by
// migrate and a reload, carried by a backup (library content, not device-local), and what the pickers read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createStore, memoryStorage, migrate, normalizeFavoriteInstruments, DEVICE_LOCAL_SETTINGS, FAVORITE_INSTRUMENTS_MAX,
} from '../../../app/js/store.js';

const mk = (storage = memoryStorage()) => ({
  storage, store: createStore({ storage, requestIdle: null, warn: () => {}, autoFlush: false, debounceMs: 0 }),
});

test('set whole: unique "type:id" strings, bad entries dropped; empty / null = absent; not an array refused', () => {
  const { store } = mk();
  assert.equal(store.set('settings.favoriteInstruments', ['synth:bell', 7, 'nope', 'synth:bell', 'sampler:user:sk-1']),
    true);
  assert.deepEqual(store.get().settings.favoriteInstruments, ['synth:bell', 'sampler:user:sk-1']);
  assert.equal(store.set('settings.favoriteInstruments', 'synth:bell'), false, 'not an array');
  assert.equal(store.set('settings.favoriteInstruments.0', 'synth:pad'), false, 'only the whole list');
  store.set('settings.favoriteInstruments', []);
  assert.equal('favoriteInstruments' in store.get().settings, false);
  store.set('settings.favoriteInstruments', ['synth:bell']);
  store.set('settings.favoriteInstruments', null);
  assert.equal('favoriteInstruments' in store.get().settings, false);
  assert.equal(DEVICE_LOCAL_SETTINGS.includes('favoriteInstruments'), false, 'it travels with the library');
  const many = Array.from({ length: FAVORITE_INSTRUMENTS_MAX + 5 }, (_, k) => `sampler:user:p${k}`);
  assert.equal(normalizeFavoriteInstruments(many).length, FAVORITE_INSTRUMENTS_MAX);
});

test('kept by a reload and by migrate; a bad stored value is dropped on load', () => {
  const a = mk();
  a.store.set('settings.favoriteInstruments', ['synth:bell', 'organ:gospel']);
  a.store.dispose(); // persists
  const b = mk(a.storage);
  assert.deepEqual(b.store.get().settings.favoriteInstruments, ['synth:bell', 'organ:gospel'], 'after a reload');
  const raw = JSON.parse(JSON.stringify(b.store.get()));
  assert.deepEqual(migrate(raw).settings.favoriteInstruments, ['synth:bell', 'organ:gospel'], 'migrate keeps it');
  raw.settings.favoriteInstruments = 'synth:bell';
  assert.equal('favoriteInstruments' in migrate(raw).settings, false, 'a bad value is dropped');
});

test('a backup carries it to another library', () => {
  const a = mk();
  a.store.set('settings.favoriteInstruments', ['synth:bell']);
  const json = a.store.exportJSON();
  const b = mk();
  const r = b.store.importJSON(json, { replace: true });
  assert.ok(r && r.ok !== false, JSON.stringify(r));
  assert.deepEqual(b.store.get().settings.favoriteInstruments, ['synth:bell']);
});
