// ARP (2.6, D76): the note effects (slots.<i>.arp, arpRate, arpOctaves, arpLength, chord, chordBass) from the store to
// the engine: absent = off, only the 2.0 core is sent them, and a snapshot switches Easy Chord and the arpeggiator.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MidiInput } from '../../../app/js/midi.js';
import { createController } from '../../../app/js/controller.js';
import { normalizeSong } from '../../../app/js/store.js';
import { FACTORY_SONGS } from '../../../app/js/presets.js';
import { captureScene, applyScene, sceneMatches, sceneHolds, sceneFieldOf, noteFxOf } from '../../../app/js/shared/scenes.js';
import { noteFxWord } from '../../../app/js/views/v6/perform-lib.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, tick } from './helpers.mjs';

const KEYS = ['arp', 'arpRate', 'arpOctaves', 'arpLength', 'arpFeel', 'chord', 'chordBass'];

async function setup(native = true) {
  const store = makeStore();
  const engine = fakeEngine();
  if (native) {
    engine.maxSlots = 16;
    engine.noteSources = engine.noteSlots = true;
  }
  const midi = new MidiInput({ nav: null, warn: () => {} });
  midi.access = {};
  const ctl = createController({ store, engine, midi, recorder: null, doc: fakeDoc(), nav: null, win: new EventTarget(),
    rig: null, timers: fakeTimers(), now: () => 0 });
  await ctl.start();
  await tick();
  engine.calls.length = 0;
  const sent = () => engine.calls.filter((c) => c[0] === 'setParam' && /\.(arp|chord)/.test(c[1]))
    .map((c) => [c[1], c[2]]);
  return { store, engine, ctl, sent };
}
const slot = (store, i = 0) => store.currentSong().patch.slots[i];

test('store: absent by default and at the default value, kept otherwise; a reload keeps them', () => {
  const s = makeStore();
  assert.deepEqual(KEYS.filter((k) => k in slot(s)), []);
  for (const [k, v, off] of [['arp', 'updown', 'off'], ['arpRate', '1/8t', '1/8'], ['arpOctaves', 3, 1],
    ['arpLength', 0.4, 0.8], ['arpFeel', 0, 0.5], ['chord', 'add9', 'off'], ['chordBass', true, false]]) {
    for (const gone of [off, null]) {
      assert.equal(s.set(`slots.0.${k}`, v), true, k);
      assert.equal(slot(s)[k], v);
      assert.equal(s.set(`slots.0.${k}`, gone), true, `${k} ${gone}`);
      assert.equal(k in slot(s), false, `${k} ${gone}`);
    }
  }
  s.set('slots.0.arpOctaves', 9);
  assert.equal(slot(s).arpOctaves, 3);
  const raw = JSON.parse(JSON.stringify(FACTORY_SONGS[0]));
  Object.assign(raw.patch.slots[0], { arp: 'down', arpRate: '1/8', arpOctaves: 2, chord: 'nonsense', chordBass: false });
  const n = normalizeSong(raw, 'x');
  assert.deepEqual(Object.fromEntries(KEYS.filter((k) => k in n.patch.slots[0]).map((k) => [k, n.patch.slots[0][k]])),
    { arp: 'down', arpOctaves: 2 });
  assert.deepEqual(normalizeSong(JSON.parse(JSON.stringify(n)), 'x'), n, 'idempotent');
});

test('no factory song has the fields', () => {
  for (const s of FACTORY_SONGS) {
    for (const x of s.patch.slots) assert.deepEqual(x ? KEYS.filter((k) => k in x) : [], [], s.id);
  }
});

test('the 2.0 core gets them, and the off value when a field goes; the web engine never does', async () => {
  const { store, sent } = await setup();
  store.set('slots.0.arp', 'up');
  await tick();
  store.set('slots.0.arpRate', '1/16');
  await tick();
  store.set('slots.0.arp', 'off');
  await tick();
  store.set('slots.0.arpRate', null);
  await tick();
  assert.deepEqual(sent(), [['slots.0.arp', 'up'], ['slots.0.arpRate', '1/16'], ['slots.0.arp', 'off'],
    ['slots.0.arpRate', '1/8']]);
  const web = await setup(false);
  web.store.set('slots.0.arp', 'up');
  web.store.set('slots.0.chord', 'triad');
  await tick();
  assert.deepEqual(web.sent(), []);
});

test('snapshots: switch both, off included; the other settings stay the song’s; an old snapshot leaves them', async () => {
  const { store, ctl, sent } = await setup();
  const id = store.currentSong().id;
  store.set('slots.0.arpRate', '1/16');
  const plain = captureScene(store.currentSong());
  store.set('slots.0.arp', 'up');
  store.set('slots.1.chord', 'open');
  const on = captureScene(store.currentSong());
  assert.deepEqual([plain.slots[0].arp, on.slots[0].arp, on.slots[1].chord], ['off', 'up', 'open']);
  assert.equal(JSON.stringify(on).includes('arpRate'), false);
  assert.equal(sceneMatches(on, store.currentSong()), true);
  assert.equal(sceneMatches(plain, store.currentSong()), false);
  const off = applyScene(store.currentSong(), plain);
  assert.equal('arp' in off.patch.slots[0] || 'chord' in off.patch.slots[1], false, 'off as a song keeps it');
  store.set(`songs.${id}.scenes`, [plain, on]);
  await tick();
  sent();
  const from = sent().length;
  ctl.scenes.go(0);
  ctl.scenes.go(1);
  assert.deepEqual(sent().slice(from), [['slots.0.arp', 'off'], ['slots.1.chord', 'off'], ['slots.0.arp', 'up'],
    ['slots.1.chord', 'open']]);
  // a move in Edit goes on top of the playing snapshot, not into the song
  assert.equal(ctl.scenes.take('slots.0.arp', 'down'), true);
  assert.equal(slot(store).arp, 'up');
  assert.deepEqual(sent().at(-1), ['slots.0.arp', 'down']);
  assert.equal(ctl.scenes.view(store.currentSong()).patch.slots[0].arp, 'down');
  assert.equal(ctl.scenes.take('slots.0.arpRate', '1/4'), false, 'the speed is the song’s');
  // a fader moved in the same snapshot leaves the effect as it was
  assert.equal(ctl.scenes.adjust('slots.0.gain', 0.3), true);
  assert.equal(ctl.scenes.view(store.currentSong()).patch.slots[0].arp, 'down');
  // one saved before 2.6 has neither
  const old = { ...on, slots: on.slots.map((e) => e && { gain: e.gain, sends: e.sends }) };
  assert.equal(sceneHolds(old, 'slots.0.arp'), false);
  assert.equal(applyScene(store.currentSong(), old).patch.slots[0].arp, 'up');
  assert.deepEqual(sceneFieldOf(`songs.${id}.patch.slots.1.chord`), { id, path: 'slots.1.chord' });
  assert.equal(noteFxOf(store.currentSong())['slots.1.chord'], 'open');
});

test('an edit of the song’s own under a snapshot that holds it is heard', async () => {
  const { store, ctl, sent } = await setup();
  store.set(`songs.${store.currentSong().id}.scenes`, [captureScene(store.currentSong())]);
  await tick();
  ctl.scenes.go(0);
  store.set('slots.0.arp', 'random');
  await tick();
  assert.deepEqual(sent(), [['slots.0.arp', 'random']]);
});

test('the sign on Perform', () => {
  assert.deepEqual([null, {}, { arp: 'off' }, { arp: 'up' }, { chord: 'open' }, { arp: 'up', chord: 'triad' }]
    .map(noteFxWord), ['', '', '', 'Arp', 'Chord', 'Chord + Arp']);
});
