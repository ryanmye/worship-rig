// MENU900: app/js/views/components/instrument-catalog.js, the pickers' My Samples by library then category, search
// and recents (pure; the pickers' DOM is test/phase2/edit-v2/integration-menu900.test.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  libraryPlaces, userLibraries, searchIndex, searchInstruments, recentInstruments, noteRecentInstrument, USER_LIBRARY,
} from '../../../app/js/views/components/instrument-catalog.js';

const user = (id, name, group = USER_LIBRARY) => ({ ref: { type: 'sampler', id: `user:${id}` }, name, group });
const built = (id, name, group) => ({ ref: { type: 'synth', id }, name, group });

test('library: "<Library> / <Category>" (or ›) in the group; else a name suffix two share; else My Samples', () => {
  const list = [
    built('warm-pad', 'Warm Pad', 'Synth Pads'),
    user('a', 'Church Grand (Sunday Keys)'), // no group: the suffix, shared below
    user('b', 'Juno Saw Pad (Sunday Keys)', 'Pads'), // a plain group is its category
    user('c', 'Air Pad', 'Sunday Keys / Pads'),
    user('d', 'Deep Bass', 'Other Lib › Bass'),
    user('e', 'Pad (Warm)'), // a suffix nobody shares is part of the name
    user('f', 'Steinway', 'Strings'),
  ];
  const p = libraryPlaces(list);
  assert.equal(p.has('synth:warm-pad'), false, 'built-ins keep their engine groups');
  assert.deepEqual(p.get('sampler:user:a'), { library: 'Sunday Keys', category: null, short: 'Church Grand' });
  assert.deepEqual(p.get('sampler:user:b'), { library: 'Sunday Keys', category: 'Pads', short: 'Juno Saw Pad' });
  assert.deepEqual(p.get('sampler:user:c'), { library: 'Sunday Keys', category: 'Pads', short: 'Air Pad' });
  assert.deepEqual(p.get('sampler:user:d'), { library: 'Other Lib', category: 'Bass', short: 'Deep Bass' });
  assert.deepEqual(p.get('sampler:user:e'), { library: USER_LIBRARY, category: null, short: 'Pad (Warm)' });
  assert.deepEqual(p.get('sampler:user:f'), { library: USER_LIBRARY, category: 'Strings', short: 'Steinway' });
});

test('menu900-skeptic N2: only a known importer suffix (or one a group names) makes a library; no "X › X"', () => {
  const list = [
    user('s1', 'Grand (Soft)'), user('s2', 'Pad (Soft)'), // shared, but not an importer's: part of the names
    user('g1', 'Steinway (GarageBand)', 'Strings'), user('g2', 'Retro Lead (GarageBand)', 'GarageBand'),
    user('g3', 'Rhodes (GarageBand)'),
    user('l1', 'Analog Pad (Logic)'), user('l2', 'Tines (Logic)'),
    user('n1', 'Air (House)'), user('n2', 'Felt', 'House / Piano'), // a group names "House": the suffix joins it
  ];
  const p = libraryPlaces(list);
  assert.deepEqual(p.get('sampler:user:s1'), { library: USER_LIBRARY, category: null, short: 'Grand (Soft)' });
  assert.deepEqual(p.get('sampler:user:s2'), { library: USER_LIBRARY, category: null, short: 'Pad (Soft)' });
  assert.deepEqual(p.get('sampler:user:g1'), { library: 'GarageBand', category: 'Strings', short: 'Steinway' });
  assert.deepEqual(p.get('sampler:user:g2'), { library: 'GarageBand', category: null, short: 'Retro Lead' });
  assert.deepEqual(p.get('sampler:user:g3'), { library: 'GarageBand', category: null, short: 'Rhodes' });
  assert.deepEqual(p.get('sampler:user:l1'), { library: 'Logic', category: null, short: 'Analog Pad' });
  assert.deepEqual(p.get('sampler:user:n1'), { library: 'House', category: null, short: 'Air' });
  assert.deepEqual(userLibraries(list).map((l) => [l.name, l.categories.map((c) => c.name)]), [
    ['GarageBand', ['Strings', 'Other']], ['House', ['Piano', 'Other']], ['Logic', ['Other']],
    [USER_LIBRARY, ['Other']]]);
  const one = libraryPlaces([user('x', 'Steinway (GarageBand)')]);
  assert.equal(one.get('sampler:user:x').library, USER_LIBRARY, 'one import alone stays in My Samples');
});

test('libraries A–Z, My Samples last; categories in playing order, unknown A–Z, Other last; sounds A–Z', () => {
  const cats = ['Bass', 'Keys', 'Arps', 'Zither', 'Pads', 'Piano', 'Organ', 'Strings', 'Leads', 'Guitar', 'Banjo'];
  const list = [
    ...cats.map((c, k) => user(`s${k}`, `Sound ${10 - k}`, `Sunday Keys / ${c}`)),
    user('n1', 'Sound 2', 'Sunday Keys / Pads'), user('n2', 'Sound 11', 'Sunday Keys / Pads'),
    user('x', 'Loose (Sunday Keys)'), // alone with its suffix, but "Sunday Keys" is a library already
    user('m', 'Mine'), user('z', 'Zed', 'Alpha / Keys'),
  ];
  const libs = userLibraries(list);
  assert.deepEqual(libs.map((l) => [l.name, l.count]), [['Alpha', 1], ['Sunday Keys', 14], [USER_LIBRARY, 1]]);
  assert.deepEqual(libs[1].categories.map((c) => c.name),
    ['Piano', 'Keys', 'Organ', 'Pads', 'Strings', 'Leads', 'Arps', 'Guitar', 'Bass', 'Banjo', 'Zither', 'Other']);
  assert.deepEqual(libs[1].categories.find((c) => c.name === 'Pads').items.map((it) => it.name),
    ['Sound 2', 'Sound 6', 'Sound 11'], 'numeric order');
});

test('search: every word in the name, library or category; name prefix, then a word of it, then the rest', () => {
  const list = [
    built('warm-pad', 'Warm Pad', 'Synth Pads'),
    user('a', 'Saw Warm Pad (Sunday Keys)', 'Sunday Keys / Pads'),
    user('b', 'Warm Dark Pad (Sunday Keys)', 'Sunday Keys / Pads'),
    user('c', 'Glass (Sunday Keys)', 'Sunday Keys / Pads'),
    user('d', 'Felt Piano (Sunday Keys)', 'Sunday Keys / Piano'),
  ];
  const idx = searchIndex(list, libraryPlaces(list));
  const names = (q) => searchInstruments(idx, q).map((e) => e.it.name);
  assert.deepEqual(names('warm'), ['Warm Pad', 'Warm Dark Pad (Sunday Keys)', 'Saw Warm Pad (Sunday Keys)']);
  assert.deepEqual(names('warm pad'), ['Warm Pad', 'Saw Warm Pad (Sunday Keys)', 'Warm Dark Pad (Sunday Keys)']);
  assert.deepEqual(names('sunday piano'), ['Felt Piano (Sunday Keys)']);
  assert.deepEqual(names('PADS glass'), ['Glass (Sunday Keys)'], 'the category, any case');
  assert.deepEqual(names('synth pads'), ['Warm Pad'], 'a built-in by its engine group');
  assert.deepEqual(names('  '), []);
  assert.equal(searchInstruments(idx, 'glass')[0].where, 'Sunday Keys · Pads');
});

test('recents: newest first, no repeats, at most 8; no storage → none', () => {
  const mem = new Map();
  globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)) };
  try {
    for (let k = 0; k < 10; k++) noteRecentInstrument(`sampler:user:${k}`);
    noteRecentInstrument('sampler:user:5');
    assert.deepEqual(recentInstruments(), ['sampler:user:5', 'sampler:user:9', 'sampler:user:8', 'sampler:user:7',
      'sampler:user:6', 'sampler:user:4', 'sampler:user:3', 'sampler:user:2']);
    mem.set('worship-rig.recentInstruments', '{bad');
    assert.deepEqual(recentInstruments(), []);
  } finally {
    delete globalThis.localStorage;
  }
  assert.deepEqual(recentInstruments(), []);
});
