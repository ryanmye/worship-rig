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

test('set whole: unique "type:id" strings; empty / null = absent; not an array refused', () => {
  const { store } = mk();
  assert.equal(store.set('settings.favoriteInstruments', ['synth:bell', 'synth:bell', 'sampler:user:sk-1']), true);
  assert.deepEqual(store.get().settings.favoriteInstruments, ['synth:bell', 'sampler:user:sk-1'], 'duplicates fold');
  assert.equal(store.set('settings.favoriteInstruments', 'synth:bell'), false, 'not an array');
  assert.equal(store.set('settings.favoriteInstruments.0', 'synth:pad'), false, 'only the whole list');
  store.set('settings.favoriteInstruments', []);
  assert.equal('favoriteInstruments' in store.get().settings, false);
  store.set('settings.favoriteInstruments', ['synth:bell']);
  store.set('settings.favoriteInstruments', null);
  assert.equal('favoriteInstruments' in store.get().settings, false);
  assert.equal(DEVICE_LOCAL_SETTINGS.includes('favoriteInstruments'), false, 'it travels with the library');
  const many = Array.from({ length: FAVORITE_INSTRUMENTS_MAX + 5 }, (_, k) => `sampler:user:p${k}`);
  assert.equal(normalizeFavoriteInstruments(many).length, FAVORITE_INSTRUMENTS_MAX, 'loading keeps the first ones');
});

test('menu900-skeptic R2-N1 / R2-N2: a bad id or a star past the cap refuses the write (store.set false)', () => {
  const { store } = mk();
  const full = Array.from({ length: FAVORITE_INSTRUMENTS_MAX }, (_, k) => `sampler:user:p${k}`);
  assert.equal(store.set('settings.favoriteInstruments', full), true, 'the cap itself fits');
  assert.equal(store.set('settings.favoriteInstruments', [...full, 'synth:bell']), false, 'the 2001st is refused');
  assert.equal(store.get().settings.favoriteInstruments.length, FAVORITE_INSTRUMENTS_MAX, 'and nothing changed');
  for (const bad of ['sampler:/Users/someone/secret', 'synth:has space', 'nope', 'synth:', 'Synth:bell',
    'synth:<b>', `synth:${'x'.repeat(300)}`, 7]) {
    assert.equal(store.set('settings.favoriteInstruments', ['synth:bell', bad]), false, String(bad));
  }
  // R3-N1: a pack made by hand may have a name for an id; it plays, so it can be starred
  for (const ok of ['sampler:user:My Piano', 'sampler:user:Klavier (weich) #2', 'sampler:user:피아노', 'sampler:user:Orgão']) {
    assert.equal(store.set('settings.favoriteInstruments', ['synth:bell', ok]), true, ok);
  }
  for (const bad of ['sampler:user:/Users/someone', 'sampler:user:a/b', 'sampler:user:<b>', 'sampler:user: x',
    'sampler:user:a\nb']) assert.equal(store.set('settings.favoriteInstruments', [bad]), false, bad);
  // loading a crafted backup drops what the setter refuses, keeps the rest
  const raw = JSON.parse(JSON.stringify(store.get()));
  raw.settings.favoriteInstruments = ['sampler:/Users/someone/secret', 'synth:bell', 'organ:gospel'];
  assert.deepEqual(migrate(raw).settings.favoriteInstruments, ['synth:bell', 'organ:gospel']);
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
