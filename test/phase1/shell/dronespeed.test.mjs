// DRONESPEED (D63): the pad drone's Speed. The store field (song.drone.padSpeed: optional, 0.5..2, absent = 1x;
// clamped and rounded to 1/1000 as the native core does; not a number = absent / refused; migrate idempotent, unknown
// fields kept) and the controller (every drone configure carries it, 1 when absent; a change of it reconfigures). The
// engine side is native/core/tests/test_drone_speed.cpp; the Edit row, test/phase2/ui-v6-edit/dronepad.tests.mjs
// (its My Pads dot, the last test here).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../../../app/js/controller.js';
import {
  normalizeDrone, normalizeSong, dronePadSpeed, migrate, DRONE_PAD_SPEED_MIN, DRONE_PAD_SPEED_MAX,
} from '../../../app/js/store.js';
import { droneChanges } from '../../../app/js/views/v6/edit/drone.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, tick } from './helpers.mjs';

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

test('store: dronePadSpeed clamps to 0.5..2 and rounds to 1/1000; 1 and null are 1x; anything else is not one', () => {
  assert.equal(DRONE_PAD_SPEED_MIN, 0.5);
  assert.equal(DRONE_PAD_SPEED_MAX, 2);
  assert.equal(dronePadSpeed(1.5), 1.5);
  assert.equal(dronePadSpeed(0.1), 0.5);
  assert.equal(dronePadSpeed(-3), 0.5);
  assert.equal(dronePadSpeed(9), 2);
  assert.equal(dronePadSpeed(1.23456), 1.235);
  assert.equal(dronePadSpeed(1), null, '1x is absent');
  assert.equal(dronePadSpeed(1.0004), null, 'rounds to 1x');
  assert.equal(dronePadSpeed(null), null);
  assert.equal(dronePadSpeed(undefined), null);
  for (const v of ['1.5', true, NaN, Infinity, {}, [1.5]]) assert.equal(dronePadSpeed(v), undefined, String(v));
});

test('store: normalizeDrone keeps a valid padSpeed (clamped); 1, null and non-numbers leave it absent', () => {
  assert.equal(normalizeDrone({ mode: 'synth', padSpeed: 0.75 }).padSpeed, 0.75);
  assert.equal(normalizeDrone({ mode: 'synth', padSpeed: 5 }).padSpeed, 2);
  assert.equal(normalizeDrone({ mode: 'synth', padSpeed: 0 }).padSpeed, 0.5);
  for (const v of [1, null, 'fast', true, NaN]) {
    assert.equal('padSpeed' in normalizeDrone({ mode: 'synth', padSpeed: v }), false, String(v));
  }
  assert.equal('padSpeed' in normalizeDrone({ mode: 'synth' }), false, 'absent by default');
  assert.equal('padSpeed' in normalizeDrone(undefined), false);
});

test('store: migrate stays idempotent with a pad Speed and keeps unknown drone fields; no schema bump', () => {
  const raw = { name: 'Pad song', drone: { mode: 'synth', instrument: PAD, padSpeed: 1.75, futureField: 'kept' } };
  const a = normalizeSong(raw, 's1');
  assert.equal(a.drone.padSpeed, 1.75);
  assert.equal(a.drone.futureField, 'kept');
  assert.deepEqual(normalizeSong(a, 's1'), a, 'idempotent');
  const lib = { schema: 2, songs: { s1: raw, s2: { name: 'Clamped', drone: { mode: 'synth', padSpeed: 4 } } },
    songOrder: ['s1', 's2'] };
  const m1 = migrate(lib);
  const m2 = migrate(JSON.parse(JSON.stringify(m1)));
  assert.deepEqual(m2, m1);
  assert.equal(m1.schema, 2);
  assert.equal(m1.songs.s1.drone.padSpeed, 1.75);
  assert.equal(m1.songs.s2.drone.padSpeed, 2);
});

test('store: songs.<id>.drone.padSpeed and song.drone.padSpeed writes: clamped; null / 1 remove it; others refused',
  () => {
    const store = makeStore();
    const id = cur(store).id;
    store.set('settings.currentSongId', id);
    const p = `songs.${id}.drone.padSpeed`;
    const drone = () => store.get().songs[id].drone;
    assert.equal('padSpeed' in drone(), false);
    assert.equal(store.set(p, 1.5), true);
    assert.equal(drone().padSpeed, 1.5);
    assert.equal(store.set(p, 7), true);
    assert.equal(drone().padSpeed, 2, 'clamped');
    for (const bad of ['1.5', true, NaN, { v: 1 }]) assert.equal(store.set(p, bad), false, String(bad));
    assert.equal(drone().padSpeed, 2, 'refused writes leave it');
    assert.equal(store.set(p, 1), true);
    assert.equal('padSpeed' in drone(), false, '1x is absent');
    assert.equal(store.set('song.drone.padSpeed', 0.6), true, 'the current-song alias (the Edit row writes it)');
    assert.equal(drone().padSpeed, 0.6);
    assert.equal(store.set('song.drone.padSpeed', null), true);
    assert.equal('padSpeed' in drone(), false);
  });

test('controller: drone configure carries padSpeed (1 when absent); a change of it reconfigures', async () => {
  const { store, engine, ctl } = await setup();
  const id = cur(store).id;
  store.set(`songs.${id}.drone.mode`, 'synth');
  store.set(`songs.${id}.drone.instrument`, PAD);
  await tick();
  const cfgs = () => engine.of('drone.configure').map((c) => c[1]);
  const n0 = cfgs().length;
  assert.ok(n0 > 0);
  assert.equal(cfgs()[n0 - 1].padSpeed, 1, 'absent: 1, so the native core drops a speed it had');
  store.set(`songs.${id}.drone.padSpeed`, 2);
  await tick();
  assert.equal(cfgs().length, n0 + 1);
  assert.equal(cfgs()[n0].padSpeed, 2);
  assert.deepEqual(cfgs()[n0].instrument, PAD);
  store.set(`songs.${id}.drone.gain`, 0.4); // a level move: setParam, no configure
  await tick();
  assert.equal(cfgs().length, n0 + 1);
  assert.equal(engine.of('setParam').some((c) => String(c[0]).includes('padSpeed')), false, 'never a setParam');
  store.set(`songs.${id}.drone.padSpeed`, null);
  await tick();
  assert.equal(cfgs().length, n0 + 2);
  assert.equal(cfgs()[n0 + 1].padSpeed, 1);
  ctl.stop?.();
});

test('controller (review M2): 2x then reset (the key deleted) sends 1; a song with no padSpeed after one at 2x sends 1',
  async () => {
    const { store, engine, ctl } = await setup();
    const ids = store.navIds();
    assert.ok(ids.length >= 2, 'the default library has two songs');
    for (const i of ids.slice(0, 2)) {
      store.set(`songs.${i}.drone.mode`, 'synth');
      store.set(`songs.${i}.drone.instrument`, PAD);
    }
    await tick();
    const last = () => engine.of('drone.configure').at(-1)?.[1];
    // a Speed change alone reconfigures; the reset deletes the key and sends 1 (absent would keep 2x in the core)
    store.set(`songs.${ids[0]}.drone.padSpeed`, 2);
    await tick();
    assert.equal(last().padSpeed, 2);
    const n = engine.of('drone.configure').length;
    store.set(`songs.${ids[0]}.drone.padSpeed`, 1);
    await tick();
    assert.equal('padSpeed' in store.get().songs[ids[0]].drone, false, 'the store deleted the key');
    assert.equal(engine.of('drone.configure').length, n + 1, 'the reset reconfigures');
    assert.equal(last().padSpeed, 1);
    // song A at 2x, then song B (same pad, no padSpeed): B's configure says 1
    store.set(`songs.${ids[0]}.drone.padSpeed`, 2);
    await tick();
    assert.equal(last().padSpeed, 2);
    assert.equal('padSpeed' in store.get().songs[ids[1]].drone, false);
    assert.ok(await ctl.selectSong(ids[1], { index: 1 }));
    await tick();
    assert.equal(ctl._debug().appliedId, ids[1]);
    assert.equal(last().padSpeed, 1, 'song B plays at 1x');
    // and back to A: 2x again
    assert.ok(await ctl.selectSong(ids[0], { index: 0 }));
    await tick();
    assert.equal(last().padSpeed, 2);
    ctl.stop?.();
  });

test('v6 Edit: a pad Speed changed since the song began dots My Pads (and so the Drone tab), nothing else', () => {
  const base = { drone: { mode: 'synth', instrument: PAD } };
  assert.deepEqual([...droneChanges({ drone: { mode: 'synth', instrument: PAD, padSpeed: 1.5 } }, base)], ['pads']);
  assert.deepEqual([...droneChanges({ drone: { mode: 'synth', instrument: PAD } }, base)], []);
  assert.deepEqual([...droneChanges({ drone: { mode: 'synth', instrument: PAD } },
    { drone: { mode: 'synth', instrument: PAD, padSpeed: 0.5 } })], ['pads'], 'set back to 1x');
});
