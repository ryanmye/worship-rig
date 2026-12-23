// OUT (D42): a layer's / the drone's output pair and the interface's pair names. The store fields
// (slots.<i>.output, drone.output: optional, 2..8, Main = absent; settings.outputNames device-local; the click's pair
// numbers) and the controller (live edits → engine.setOutputs on an engine with `outputsAvailable` only, the routing
// the pickers read). The engine side is native/core/tests/test_outputs.cpp; the bridge, test/unit/engine-bridge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../../../app/js/controller.js';
import {
  normalizeSlot, normalizeDrone, validOutputPair, normalizeOutputNames, normalizeOutputComp, DEVICE_LOCAL_SETTINGS,
} from '../../../app/js/store.js';
import { normalizeClick } from '../../../app/js/shared/click-math.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, tick } from './helpers.mjs';

/** An engine like the 2.0 core: 16 slots, output pairs on an 8-channel interface. */
function nativeEngine(channels = 8) {
  const e = fakeEngine();
  e.maxSlots = 16;
  e.outputsAvailable = true;
  e.setOutputs = (o) => e.calls.push(['setOutputs', o]);
  e.outputPairs = () => ({ available: true, channels, pairs: Math.floor(channels / 2), deviceId: 'uid-8' });
  return e;
}
async function setup({ engine = nativeEngine(), store = makeStore() } = {}) {
  const ctl = createController({ store, engine, midi: null, recorder: null, doc: fakeDoc(), nav: null,
    win: new EventTarget(), rig: null, timers: fakeTimers(), now: () => 0 });
  await ctl.start();
  await tick();
  await tick();
  return { store, engine, ctl };
}
const cur = (store) => store.currentSong() || store.get().songs[store.get().songOrder[0]];

test('store: slots.<i>.output / drone.output are optional, 2..8, and Main is absent', () => {
  assert.equal(validOutputPair(2), 2);
  assert.equal(validOutputPair(8), 8);
  for (const v of [null, undefined, 1]) assert.equal(validOutputPair(v), null, String(v));
  for (const v of [0, 9, 2.5, '3', -2]) assert.equal(validOutputPair(v), undefined, String(v));
  const store = makeStore();
  const id = cur(store).id;
  const p = `songs.${id}.patch.slots.0.output`;
  const slot0 = () => store.get().songs[id].patch.slots[0];
  assert.equal('output' in slot0(), false);
  assert.equal(store.set(p, 3), true);
  assert.equal(slot0().output, 3);
  for (const bad of [9, 0, 2.5, '2']) assert.equal(store.set(p, bad), false, String(bad));
  assert.equal(slot0().output, 3, 'refused writes leave it');
  assert.equal(store.set(p, 1), true);
  assert.equal('output' in slot0(), false, '1 = Main = absent');
  const d = `songs.${id}.drone.output`;
  assert.equal(store.set(d, 2), true);
  assert.equal(store.get().songs[id].drone.output, 2);
  assert.equal(store.set(d, 12), false);
  assert.equal(store.set(d, null), true);
  assert.equal('output' in store.get().songs[id].drone, false);
  // normalisers: a hand-edited file
  const s = normalizeSlot({ instrument: { type: 'synth', id: 'warm-pad' }, output: 4 }, 0);
  assert.equal(s.output, 4);
  assert.equal('output' in normalizeSlot({ instrument: { type: 'synth', id: 'warm-pad' }, output: 'x' }, 0), false);
  assert.equal(normalizeDrone({ mode: 'synth', output: 5 }).output, 5);
  assert.equal('output' in normalizeDrone({ mode: 'synth', output: 1 }), false);
});

test('store: settings.outputNames is device-local, per interface, trimmed; setOutputName', () => {
  assert.ok(DEVICE_LOCAL_SETTINGS.includes('outputNames'));
  assert.deepEqual(normalizeOutputNames({ a: { 2: '  Pads to FOH ', 9: 'x', 1: 'y', 3: '' }, b: 'no' }),
    { a: { 2: 'Pads to FOH' } });
  const store = makeStore();
  assert.equal(store.setOutputName('uid-8', 2, 'Pads to FOH'), true);
  assert.equal(store.setOutputName('uid-8', 3, 'In-ears'), true);
  assert.equal(store.setOutputName('uid-8', 1, 'Main'), false, 'Main has no name');
  assert.deepEqual(store.get().settings.outputNames, { 'uid-8': { 2: 'Pads to FOH', 3: 'In-ears' } });
  store.setOutputName('uid-8', 2, '');
  store.setOutputName('uid-8', 3, null);
  assert.equal(store.get().settings.outputNames, undefined, 'empty = absent');
});

test('OUTCOMP (D101): Glue per output pair is kept per interface and reaches the core when the interface is the one', async () => {
  assert.ok(DEVICE_LOCAL_SETTINGS.includes('outputComp'));
  assert.deepEqual(normalizeOutputComp({ a: [3, 2, 3, 1, 9, '4'], b: [], c: 'x' }), { a: [2, 3] });
  const engine = nativeEngine();
  let deviceId = 'uid-8';
  engine.outputPairs = () => ({ available: true, channels: 8, pairs: 4, deviceId });
  const sent = [];
  engine.setCompOff = (p) => sent.push(p);
  const { store, ctl } = await setup({ engine });
  assert.equal('compOff' in ctl.outputRouting(), false, 'a core that cannot');
  store.setOutputComp('uid-8', 3, false);
  await tick();
  assert.deepEqual(sent, []);
  store.setOutputComp('uid-8', 3, true);
  assert.equal(store.get().settings.outputComp, undefined, 'on = absent');

  engine.outputComp = true;
  store.setOutputComp('uid-8', 3, false);
  store.setOutputComp('uid-8', 2, false);
  assert.equal(store.setOutputComp('uid-8', 1, false), false, 'Main keeps the song’s own');
  await tick();
  assert.deepEqual(sent.at(-1), [2, 3]);
  assert.deepEqual(ctl.outputRouting().compOff, [2, 3]);
  deviceId = 'other';
  engine.dispatchEvent(new CustomEvent('statechange', { detail: { state: 'running' } }));
  assert.deepEqual(sent.at(-1), [], 'another interface has its own');
  deviceId = 'uid-8';
  engine.dispatchEvent(new CustomEvent('statechange', { detail: { state: 'running' } }));
  assert.deepEqual(sent.at(-1), [2, 3]);
  ctl.stop?.();
});

test('click-math: the click takes pair numbers 3..8 natively; "aux" stays 3–4', () => {
  assert.equal(normalizeClick({ output: 5 }).output, 5);
  assert.equal(normalizeClick({ output: 'aux' }).output, 'aux');
  assert.equal('output' in normalizeClick({ output: 2 }), false, "2 is written as 'aux'");
  assert.equal('output' in normalizeClick({ output: 9 }), false);
});

test('controller: a live Output edit goes to engine.setOutputs (layers + drone), once per change', async () => {
  const { store, engine, ctl } = await setup();
  const id = cur(store).id;
  await tick();
  engine.clear();
  store.set(`songs.${id}.patch.slots.1.output`, 2);
  await tick();
  store.set(`songs.${id}.drone.output`, 3);
  await tick();
  store.set(`songs.${id}.patch.slots.0.gain`, 0.5); // not an output change: nothing more is sent
  await tick();
  const outs = engine.of('setOutputs').map((c) => c[1]);
  assert.equal(outs.length, 2);
  assert.equal(outs[0].slots[1], 2);
  assert.equal(outs[0].drone, null);
  assert.equal(outs[1].drone, 3);
  assert.equal(engine.of('prepare').length, 0, 'never a re-prepare');
  const r = ctl.outputRouting();
  assert.deepEqual({ ...r, names: undefined }, { available: true, channels: 8, pairs: 4, deviceId: 'uid-8',
    names: undefined });
  store.setOutputName('uid-8', 2, 'Pads to FOH');
  assert.deepEqual(ctl.outputRouting().names, { 2: 'Pads to FOH' });
  ctl.stop?.();
});

test('controller: the web engine (no outputsAvailable) never gets setOutputs; the pickers are hidden', async () => {
  const engine = fakeEngine();
  const { store, ctl } = await setup({ engine });
  const id = cur(store).id;
  store.set(`songs.${id}.patch.slots.1.output`, 2);
  await tick();
  assert.equal(engine.of('setOutputs').length, 0);
  assert.equal(ctl.outputRouting().available, false);
  ctl.stop?.();
});
