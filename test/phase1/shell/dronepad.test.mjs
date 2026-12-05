// DRONEPAD (D62): the drone's pad instrument. The store field (song.drone.instrument: optional {type, id}, a sampler
// or a synth; absent = the synth drone; migrate idempotent, unknown fields kept) and the controller (every drone
// configure carries it, null = none; a change of it reconfigures, a level move does not). The engine side is
// native/core/tests/test_drone_pad.cpp; the web engine's fallback, test/phase1/engine/suites.mjs dronePadFallback;
// the Edit choice and the browser note, test/phase2/ui-v6-edit/dronepad.tests.mjs (the note's engine test here).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../../../app/js/controller.js';
import {
  normalizeDrone, normalizeSong, droneInstrument, migrate, DRONE_INSTRUMENT_MAX,
} from '../../../app/js/store.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, tick } from './helpers.mjs';
import { browserEngine } from '../../../app/js/views/v6/edit/drone.js';
import { createRemoteEngine } from '../../../app/remote/full/remote-engine.js';

const PAD = { type: 'sampler', id: 'user:test-pad' };
const cur = (store) => store.currentSong() || store.get().songs[store.get().songOrder[0]];
async function setup({ engine = fakeEngine(), store = makeStore() } = {}) {
  const ctl = createController({ store, engine, midi: null, recorder: null, doc: fakeDoc(), nav: null,
    win: new EventTarget(), rig: null, timers: fakeTimers(), now: () => 0 });
  await ctl.start();
  await tick();
  await tick();
  return { store, engine, ctl };
}

test('store: drone.instrument is optional, a sampler / synth {type, id}; anything else is absent', () => {
  assert.deepEqual(droneInstrument(PAD), PAD);
  assert.deepEqual(droneInstrument({ type: 'synth', id: 'warm-pad', name: 'x', params: { a: 1 } }),
    { type: 'synth', id: 'warm-pad' }, 'only type and id are kept');
  for (const v of [null, undefined, 'warm-pad', { type: 'organ', id: 'gospel' }, { type: 'sampler' },
    { type: 'sampler', id: '' }, { type: 'nope', id: 'x' }, [PAD]]) {
    assert.equal(droneInstrument(v), null, JSON.stringify(v));
  }
  assert.deepEqual(normalizeDrone({ mode: 'synth', instrument: PAD }).instrument, PAD);
  assert.equal('instrument' in normalizeDrone({ mode: 'synth' }), false, 'absent unless set');
  assert.equal('instrument' in normalizeDrone({ mode: 'synth', instrument: null }), false);
  assert.equal('instrument' in normalizeDrone({ mode: 'synth', instrument: { type: 'organ', id: 'x' } }), false);
});

test('store: review M6 — a drone instrument id past 256 UTF-8 bytes is refused (the native core clears it)', () => {
  assert.equal(DRONE_INSTRUMENT_MAX, 256);
  const ok = { type: 'sampler', id: `user:${'a'.repeat(251)}` }; // 256 bytes
  assert.deepEqual(droneInstrument(ok), ok);
  assert.equal(droneInstrument({ type: 'sampler', id: `${ok.id}b` }), null);
  assert.equal(droneInstrument({ type: 'sampler', id: 'é'.repeat(129) }), null, '258 bytes in 129 characters');
  assert.equal('instrument' in normalizeDrone({ mode: 'synth', instrument: { type: 'synth', id: 'x'.repeat(5e6) } }),
    false);
  const store = makeStore();
  const id = store.get().songOrder[0];
  assert.equal(store.set(`songs.${id}.drone.instrument`, { type: 'sampler', id: 'x'.repeat(257) }), false);
  assert.equal(store.set(`songs.${id}.drone.instrument`, ok), true);
  assert.deepEqual(store.get().songs[id].drone.instrument, ok);
});

test('store: migrate stays idempotent with a pad drone and keeps unknown drone fields', () => {
  const raw = { name: 'Pad song', drone: { mode: 'synth', instrument: { ...PAD, extra: 1 }, futureField: 'kept' } };
  const a = normalizeSong(raw, 's1');
  assert.deepEqual(a.drone.instrument, PAD);
  assert.equal(a.drone.futureField, 'kept');
  assert.deepEqual(normalizeSong(a, 's1'), a, 'idempotent');
  const lib = { schema: 2, songs: { s1: raw }, songOrder: ['s1'] };
  const m1 = migrate(lib);
  const m2 = migrate(JSON.parse(JSON.stringify(m1)));
  assert.deepEqual(m2, m1);
  assert.deepEqual(m1.songs.s1.drone.instrument, PAD);
});

test('store: songs.<id>.drone.instrument writes: a ref, null removes it, anything else is refused', () => {
  const store = makeStore();
  const id = cur(store).id;
  const p = `songs.${id}.drone.instrument`;
  const drone = () => store.get().songs[id].drone;
  assert.equal('instrument' in drone(), false);
  assert.equal(store.set(p, { ...PAD, name: 'dropped' }), true);
  assert.deepEqual(drone().instrument, PAD);
  for (const bad of ['x', { type: 'organ', id: 'gospel' }, { type: 'sampler' }, 3]) {
    assert.equal(store.set(p, bad), false, JSON.stringify(bad));
  }
  assert.deepEqual(drone().instrument, PAD, 'refused writes leave it');
  assert.equal(store.set(`${p}.id`, 'user:other'), false, 'written whole only');
  assert.equal(store.set(p, null), true);
  assert.equal('instrument' in drone(), false);
});

test('controller: drone configure carries the pad instrument (null = none); a change of it reconfigures', async () => {
  const { store, engine, ctl } = await setup();
  const id = cur(store).id;
  store.set(`songs.${id}.drone.mode`, 'synth');
  await tick();
  const cfgs = () => engine.of('drone.configure').map((c) => c[1]);
  const n0 = cfgs().length;
  assert.ok(n0 > 0);
  assert.equal(cfgs()[n0 - 1].instrument, null, 'no pad: null, so the native core drops one it had');
  store.set(`songs.${id}.drone.instrument`, PAD);
  await tick();
  assert.equal(cfgs().length, n0 + 1);
  assert.deepEqual(cfgs()[n0].instrument, PAD);
  assert.equal(cfgs()[n0].mode, 'synth');
  store.set(`songs.${id}.drone.gain`, 0.4); // a level move: setParam, no configure
  await tick();
  assert.equal(cfgs().length, n0 + 1);
  store.set(`songs.${id}.drone.mode`, 'files');
  await tick();
  assert.deepEqual(cfgs()[n0 + 1].instrument, PAD, 'kept with My Pads (used again when back on synth)');
  store.set(`songs.${id}.drone.instrument`, null);
  await tick();
  assert.equal(cfgs().length, n0 + 3);
  assert.equal(cfgs()[n0 + 2].instrument, null);
  ctl.stop?.();
});

test('Edit (skeptic S5): the browser note is for the web engine only, not the native bridge or the full remote', () => {
  assert.equal(browserEngine(fakeEngine()), true, 'the web engine plays the synth drone in place of the pad');
  assert.equal(browserEngine(createRemoteEngine()), false, 'the full remote: the Mac it drives plays the pad');
  const bridge = { _req: () => null, _link: { request: () => null } };
  assert.equal(browserEngine(bridge), false, 'the native bridge plays the pad');
  assert.equal(browserEngine(null), false);
});
