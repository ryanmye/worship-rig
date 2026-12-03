// MENU900: app/js/views/components/instrument-catalog.js, the pickers' My Samples by library then category, search
// and recents (pure; the pickers' DOM is test/phase2/edit-v2/integration-menu900.test.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  libraryPlaces, userLibraries, searchIndex, searchInstruments, recentInstruments, noteRecentInstrument, USER_LIBRARY,
  favoritesFirst, toggleFavorite,
} from '../../../app/js/views/components/instrument-catalog.js';

const user = (id, name, group = USER_LIBRARY) => ({ ref: { type: 'sampler', id: `user:${id}` }, name, group });
const built = (id, name, group) => ({ ref: { type: 'synth', id }, name, group });

test('library: "<Library> / <Category>" (or ›) in the group, else My Samples (Ryan: no name suffix makes one)', () => {
  const list = [
    built('warm-pad', 'Warm Pad', 'Synth Pads'),
    user('a', 'Church Grand (Sunday Keys)'), // no group: My Samples, tagged by its suffix
    user('b', 'Juno Saw Pad (Sunday Keys)', 'Pads'), // a plain group is its category
    user('c', 'Air Pad', 'Sunday Keys / Pads'),
    user('d', 'Deep Bass', 'Other Lib › Bass'),
    user('e', 'Pad (Warm)'), // not a known source: part of the name
    user('f', 'Steinway', 'Strings'),
  ];
  const p = libraryPlaces(list);
  assert.equal(p.has('synth:warm-pad'), false, 'built-ins keep their engine groups');
  assert.deepEqual(p.get('sampler:user:a'),
    { library: USER_LIBRARY, category: null, short: 'Church Grand', source: 'Sunday Keys' });
  assert.deepEqual(p.get('sampler:user:b'),
    { library: USER_LIBRARY, category: 'Pads', short: 'Juno Saw Pad', source: 'Sunday Keys' });
  assert.deepEqual(p.get('sampler:user:c'),
    { library: 'Sunday Keys', category: 'Pads', short: 'Air Pad', source: 'Sunday Keys' });
  assert.deepEqual(p.get('sampler:user:d'),
    { library: 'Other Lib', category: 'Bass', short: 'Deep Bass', source: 'Other Lib' });
  assert.deepEqual(p.get('sampler:user:e'),
    { library: USER_LIBRARY, category: null, short: 'Pad (Warm)', source: null });
  assert.deepEqual(p.get('sampler:user:f'),
    { library: USER_LIBRARY, category: 'Strings', short: 'Steinway', source: null });
});

test('Ryan (N2): GarageBand / Logic imports stay under My Samples, tagged; "X / X" no category; a pack tags the rest',
  () => {
    const list = [
      user('g1', 'Steinway (GarageBand)', 'Strings'), user('g2', 'Retro Lead (GarageBand)', 'GarageBand'),
      user('g3', 'Rhodes (GarageBand)'), user('l1', 'Analog Pad (Logic)'),
      user('s1', 'Grand (Soft)'), user('s2', 'Pad (Soft)'), // a shared suffix is just part of the names
      user('x1', 'Felt', 'House / House'),
    ];
    const p = libraryPlaces(list, new Map([['s1', 'my-grands'], ['g3', 'gb-rhodes']]));
    assert.deepEqual(p.get('sampler:user:g1'),
      { library: USER_LIBRARY, category: 'Strings', short: 'Steinway', source: 'GarageBand' });
    assert.deepEqual(p.get('sampler:user:g2'),
      { library: USER_LIBRARY, category: 'GarageBand', short: 'Retro Lead', source: 'GarageBand' });
    assert.deepEqual(p.get('sampler:user:g3'),
      { library: USER_LIBRARY, category: null, short: 'Rhodes', source: 'GarageBand' }, 'the suffix beats the folder');
    assert.equal(p.get('sampler:user:l1').source, 'Logic');
    assert.deepEqual(p.get('sampler:user:s1'),
      { library: USER_LIBRARY, category: null, short: 'Grand (Soft)', source: 'my-grands' });
    assert.equal(p.get('sampler:user:s2').source, null, 'no folder known: no tag');
    assert.deepEqual(p.get('sampler:user:x1'), { library: 'House', category: null, short: 'Felt', source: 'House' });
    assert.deepEqual(userLibraries(list, p).map((l) => l.name), ['House', USER_LIBRARY]);
  });

test('libraries A–Z, My Samples last; categories in playing order, unknown A–Z, Other last; favorites, A–Z', () => {
  const cats = ['Bass', 'Keys', 'Arps', 'Zither', 'Pads', 'Piano', 'Organ', 'Strings', 'Leads', 'Guitar', 'Banjo'];
  const list = [
    ...cats.map((c, k) => user(`s${k}`, `Sound ${10 - k}`, `Sunday Keys / ${c}`)),
    user('n1', 'Sound 2', 'Sunday Keys / Pads'), user('n2', 'Sound 11', 'Sunday Keys / Pads'),
    user('x', 'Loose (Sunday Keys)'), // no group: My Samples
    user('m', 'Mine'), user('z', 'Zed', 'Alpha / Keys'),
  ];
  const libs = userLibraries(list);
  assert.deepEqual(libs.map((l) => [l.name, l.count]), [['Alpha', 1], ['Sunday Keys', 13], [USER_LIBRARY, 2]]);
  assert.deepEqual(libs[1].categories.map((c) => c.name),
    ['Piano', 'Keys', 'Organ', 'Pads', 'Strings', 'Leads', 'Arps', 'Guitar', 'Bass', 'Banjo', 'Zither']);
  assert.deepEqual(libs[1].categories.find((c) => c.name === 'Pads').items.map((it) => it.name),
    ['Sound 2', 'Sound 6', 'Sound 11'], 'numeric order');
  const starred = userLibraries(list, libraryPlaces(list), new Set(['sampler:user:n2']));
  assert.deepEqual(starred[1].categories.find((c) => c.name === 'Pads').items.map((it) => it.name),
    ['Sound 11', 'Sound 2', 'Sound 6'], 'a favorite first');
  assert.deepEqual(favoritesFirst([built('a', 'A'), built('b', 'B'), built('c', 'C')], new Set(['synth:c']))
    .map((it) => it.name), ['C', 'A', 'B']);
  assert.deepEqual(toggleFavorite(['synth:a'], 'synth:b'), ['synth:a', 'synth:b']);
  assert.deepEqual(toggleFavorite(['synth:a', 'synth:b'], 'synth:a'), ['synth:b']);
  assert.deepEqual(toggleFavorite(undefined, 'synth:a'), ['synth:a']);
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
  const tagged = [user('g', 'Steinway (GarageBand)', 'Strings'), user('h', 'Steinway Hall'), user('k', 'Keys (Logic)')];
  const t = searchIndex(tagged, libraryPlaces(tagged));
  assert.deepEqual(searchInstruments(t, 'garageband').map((e) => e.it.name), ['Steinway (GarageBand)'], 'the tag');
  assert.deepEqual(searchInstruments(t, 'logic').map((e) => e.it.name), ['Keys (Logic)']);
  assert.deepEqual(searchInstruments(t, 'steinway').map((e) => e.it.name), ['Steinway (GarageBand)', 'Steinway Hall']);
  assert.deepEqual(searchInstruments(t, 'steinway', new Set(['sampler:user:h'])).map((e) => e.it.name),
    ['Steinway Hall', 'Steinway (GarageBand)'], 'a favorite wins a tie');
  assert.deepEqual(searchInstruments(idx, 'warm', new Set(['sampler:user:a'])).map((e) => e.it.name),
    ['Warm Pad', 'Warm Dark Pad (Sunday Keys)', 'Saw Warm Pad (Sunday Keys)'], 'not a better match');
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
