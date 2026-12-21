// PLAYNOTES (Rig 2.2, plugin API 1.1 `play`): the controller's plugin note path. A plugin's notes reach the engine
// only through controller.pluginNote, as their own held-note source ('@plugin:<id>': on the 2.0 core a source with no
// keyboard name, so a layer filtered to one of the player's keyboards never plays them), with their engine time
// `when`; onPlayerNote fires for the player's notes and never for a plugin's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MidiInput } from '../../../app/js/midi.js';
import { createController } from '../../../app/js/controller.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, tick } from './helpers.mjs';

function port(id, name) {
  return { id, name, manufacturer: '', type: 'input', state: 'connected', connection: 'closed', onmidimessage: null };
}
async function setup({ native = true, slots = native } = {}) {
  const engine = fakeEngine();
  if (native) {
    engine.maxSlots = 16;
    engine.noteSources = true;
    engine.noteSlots = slots; // PLAYNOTES (D67): the core aims a note at one place
    engine.setLayerInputs = (list) => engine.calls.push(['setLayerInputs', list]);
  }
  const p = port('a', 'Roland FP-10');
  const access = new EventTarget();
  access.inputs = new Map([[p.id, p]]);
  const store = makeStore();
  store.set('settings.midiInputId', 'all');
  const midi = new MidiInput({ nav: { requestMIDIAccess: () => Promise.resolve(access) }, warn: () => {} });
  const ctl = createController({ store, engine, midi, recorder: null, doc: fakeDoc(), nav: null, win: new EventTarget(),
    rig: null, timers: fakeTimers(), now: () => 0 });
  await ctl.start();
  await tick();
  await tick();
  const notes = () => engine.calls.filter((c) => c[0] === 'noteOn' || c[0] === 'noteOff');
  return { engine, midi, ctl, notes };
}

test('pluginNote on the 2.0 core: its own source, no keyboard, with `when`', async () => {
  const { ctl, notes } = await setup();
  const before = notes().length;
  ctl.pluginNote('com.example.amb', true, 60, 50, { when: 12.5 });
  ctl.pluginNote('com.example.amb', false, 60, 0, { when: 14 });
  const got = notes().slice(before);
  assert.deepEqual(got, [
    ['noteOn', 60, 50, { when: 12.5, from: { port: '@plugin:com.example.amb', keyboard: '' } }],
    ['noteOff', 60, { when: 14, from: { port: '@plugin:com.example.amb', keyboard: '' } }],
  ]);
});

test('pluginNote and the player share a note without releasing each other (web engine path)', async () => {
  const { ctl, midi, notes } = await setup({ native: false });
  const before = notes().length;
  midi._inject([0x90, 60, 100], 0, 'a');
  ctl.pluginNote('com.example.amb', true, 60, 50, { when: 1 }); // held by the player: nothing new to the engine
  ctl.pluginNote('com.example.amb', false, 60, 0, { when: 2 }); // the player still holds it: no note-off
  assert.deepEqual(notes().slice(before).map((c) => c[0]), ['noteOn']);
  ctl.pluginNote('com.example.amb', true, 62, 50, { when: 3 });
  assert.deepEqual(notes().at(-1), ['noteOn', 62, 50, { when: 3 }]);
});

test('onPlayerNote: the player\'s notes, never a plugin\'s; a forced note-off reaches the engine after a PANIC', async () => {
  const { ctl, midi, notes } = await setup();
  const heard = [];
  const off = ctl.onPlayerNote((n) => heard.push(n));
  ctl.pluginNote('com.example.amb', true, 64, 50, { when: 5 });
  midi._inject([0x90, 61, 100], 0, 'a');
  assert.deepEqual(heard, [61]);
  ctl.panic();
  const before = notes().length;
  ctl.pluginNote('com.example.amb', false, 64, 0, { when: 5 }); // forgotten by the panic: no force, nothing sent
  assert.equal(notes().length, before);
  ctl.pluginNote('com.example.amb', false, 64, 0, { when: 5, force: true });
  assert.deepEqual(notes().at(-1), ['noteOff', 64, { when: 5, from: { port: '@plugin:com.example.amb', keyboard: '' } }]);
  off();
  midi._inject([0x90, 62, 100], 0, 'a');
  assert.deepEqual(heard, [61]);
});

test('pluginNote with a place (12-21): its own source per place, from.slot to a core that aims', async () => {
  const { ctl, notes } = await setup();
  assert.equal(ctl.canAimPlaces(), true);
  const before = notes().length;
  const P2 = { port: '@plugin:com.example.amb#2', keyboard: '', slot: 2 };
  ctl.pluginNote('com.example.amb', true, 60, 50, { when: 1, place: 2 });
  ctl.pluginNote('com.example.amb', true, 60, 40, { when: 1 }); // the same pitch, not aimed: another source
  ctl.pluginNote('com.example.amb', false, 60, 0, { when: 2, place: 2 });
  ctl.pluginNote('com.example.amb', true, 61, 50, { when: 3, place: 16 }); // not a place: nothing
  ctl.pluginNote('com.example.amb', true, 61, 50, { when: 3, place: 1.5 });
  assert.deepEqual(notes().slice(before), [
    ['noteOn', 60, 50, { when: 1, from: P2 }],
    ['noteOn', 60, 40, { when: 1, from: { port: '@plugin:com.example.amb', keyboard: '' } }],
    ['noteOff', 60, { when: 2, from: P2 }],
  ]);
  ctl.panic();
  ctl.pluginNote('com.example.amb', false, 62, 0, { when: 4, place: 3, force: true });
  assert.deepEqual(notes().at(-1), ['noteOff', 62, { when: 4, from: { ...P2, port: '@plugin:com.example.amb#3',
    slot: 3 } }]);
});

test('pluginNote with a place on an engine that can\'t aim: skipped, never played on every place', async () => {
  for (const o of [{ native: true, slots: false }, { native: false }]) {
    const { ctl, notes } = await setup(o);
    assert.equal(ctl.canAimPlaces(), false);
    const before = notes().length;
    ctl.pluginNote('com.example.amb', true, 60, 50, { when: 1, place: 0 });
    ctl.pluginNote('com.example.amb', false, 60, 0, { when: 2, place: 0, force: true });
    assert.equal(notes().length, before, JSON.stringify(o));
    ctl.pluginNote('com.example.amb', true, 62, 50, { when: 3 }); // not aimed: plays as before
    assert.equal(notes().length, before + 1);
  }
});
