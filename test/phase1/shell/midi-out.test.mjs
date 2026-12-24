// MIDIOUT (2.11, D103): a place's external synth in the store (slots.<i>.midiOut: optional, set whole, absent = none) and
// the controller (live edits → engine.setMidiOuts on an engine that can; what Edit's row reads). The core's side is
// native/core/tests/test_midi_out.cpp.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../../../app/js/controller.js';
import { normalizeSlot, validMidiOut } from '../../../app/js/store.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, tick } from './helpers.mjs';

test('store: whole numbers in range, a bank only with a program; a bad port is refused, null = absent', () => {
  assert.deepEqual(validMidiOut({ port: 'Juno', channel: 3, program: 12, bank: 645, only: true, extra: 1 }),
    { port: 'Juno', channel: 3, program: 12, bank: 645, only: true });
  assert.deepEqual(validMidiOut({ port: 'Juno', channel: 17, program: 0, bank: 5, only: false }),
    { port: 'Juno', channel: 1 });
  assert.equal(validMidiOut(null), null);
  for (const bad of [{}, { port: '' }, { port: ' ' }, { port: 'x'.repeat(300) }, 'Juno', 3]) {
    assert.equal(validMidiOut(bad), undefined, JSON.stringify(bad));
  }
  const store = makeStore();
  const song = store.currentSong() || store.get().songs[store.get().songOrder[0]];
  const p = `songs.${song.id}.patch.slots.0.midiOut`;
  const slot = () => store.get().songs[song.id].patch.slots[0];
  assert.equal('midiOut' in slot(), false, 'absent until somebody asks');
  assert.equal(store.set(p, { port: 'Juno', channel: 2 }), true);
  assert.deepEqual(slot().midiOut, { port: 'Juno', channel: 2 });
  assert.equal(store.set(p, { port: 5 }), false);
  assert.equal(store.set(`${p}.channel`, 4), false, 'only whole');
  assert.equal(store.set(p, null), true);
  assert.equal('midiOut' in slot(), false);
  // a hand-edited file
  const inst = { type: 'synth', id: 'warm-pad' };
  assert.equal('midiOut' in normalizeSlot({ instrument: inst, midiOut: { channel: 2 } }, 0), false);
  assert.deepEqual(normalizeSlot({ instrument: inst, midiOut: { port: 'Juno' } }, 0).midiOut, { port: 'Juno', channel: 1 });
});

async function setup(can) {
  const store = makeStore();
  const engine = fakeEngine();
  engine.maxSlots = 16;
  if (can) engine.midiOuts = true;
  engine.setMidiOuts = (l) => engine.calls.push(['setMidiOuts', l]);
  const midi = Object.assign(new EventTarget(), { inputs: [], init: async () => ({ ok: true }), select() {},
    access: { outputs: new Map([['1', { id: '1', name: 'Juno', state: 'connected' }],
      ['2', { id: '2', name: 'Gone', state: 'disconnected' }]]) } });
  const ctl = createController({ store, engine, midi, recorder: null, doc: fakeDoc(), nav: null, win: new EventTarget(),
    rig: null, timers: fakeTimers(), now: () => 0 });
  await ctl.start();
  await tick();
  await tick();
  engine.clear();
  return { store, engine, ctl };
}

test('controller: a live edit is sent once, whole; nothing is sent while no place has one', async () => {
  const { store, engine, ctl } = await setup(true);
  const id = store.currentSong().id;
  const p = `songs.${id}.patch.slots.0.midiOut`;
  store.set(`songs.${id}.patch.slots.0.gain`, 0.5);
  await tick();
  assert.equal(engine.of('setMidiOuts').length, 0);
  store.set(p, { port: 'Juno', channel: 2 });
  await tick();
  store.set(`songs.${id}.patch.slots.0.gain`, 0.6);
  await tick();
  store.set(p, null);
  await tick();
  const sent = engine.of('setMidiOuts').map((c) => c[1]);
  assert.deepEqual(sent.map((l) => l[0]), [{ port: 'Juno', channel: 2 }, null]);
  assert.equal(engine.of('prepare').length, 0, 'never a re-prepare: held keys go on');
  assert.deepEqual(ctl.midiOutRouting(), { available: true, ports: ['Juno'] });
  ctl.stop?.();
});

test('controller: an engine without it is told nothing, and Edit has no row', async () => {
  const { store, engine, ctl } = await setup(false);
  store.set(`songs.${store.currentSong().id}.patch.slots.0.midiOut`, { port: 'Juno' });
  await tick();
  assert.equal(engine.of('setMidiOuts').length, 0);
  assert.deepEqual(ctl.midiOutRouting(), { available: false, ports: [] });
  ctl.stop?.();
});
