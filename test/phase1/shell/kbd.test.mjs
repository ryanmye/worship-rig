// KBD (D42): a layer's Keyboard / Channel. The store fields (slots.<i>.keyboard / slots.<i>.channel, optional), the
// controller's two note paths (the web engine: netted as before; an engine with `noteSources`: every source with its
// {port, keyboard, channel}), the pedal per input, unplugging, and the layer filters it resolves (a keyboard Rig
// doesn't hear plays from any keyboard, with one warning). The engine side is native/core/tests/test_kbd.cpp.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MidiInput } from '../../../app/js/midi.js';
import { createController } from '../../../app/js/controller.js';
import {
  normalizeSlot, migrate, validLayerKeyboard, validLayerChannel, COMPUTER_KEYBOARD,
} from '../../../app/js/store.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, tick } from './helpers.mjs';

const FP = 'Roland FP-10';
const KS = 'Keystation 49 MK3';

function port(id, name) {
  return { id, name, manufacturer: '', type: 'input', state: 'connected', connection: 'closed', onmidimessage: null };
}
function fakeAccess(ports) {
  const a = new EventTarget();
  a.inputs = new Map(ports.map((p) => [p.id, p]));
  a.fire = (p) => {
    const e = new Event('statechange');
    e.port = p;
    a.dispatchEvent(e);
  };
  a.plug = (p) => {
    a.inputs.set(p.id, p);
    p.state = 'connected';
    a.fire(p);
  };
  a.unplug = (p) => {
    p.state = 'disconnected';
    a.fire(p);
  };
  return a;
}
/** An engine like the 2.0 core: 16 slots, noteSources, setLayerInputs. */
function nativeEngine() {
  const e = fakeEngine();
  e.maxSlots = 16;
  e.noteSources = true;
  e.setLayerInputs = (list) => e.calls.push(['setLayerInputs', list]);
  return e;
}
async function setup({ engine = nativeEngine(), ports = [port('a', FP), port('b', KS)], store = makeStore(),
  mode = 'all' } = {}) {
  if (mode) store.set('settings.midiInputId', mode);
  const access = fakeAccess(ports);
  const midi = new MidiInput({ nav: { requestMIDIAccess: () => Promise.resolve(access) }, warn: () => {} });
  const ctl = createController({ store, engine, midi, recorder: null, doc: fakeDoc(), nav: null, win: new EventTarget(),
    rig: null, timers: fakeTimers(), now: () => 0 });
  const warns = [];
  ctl.addEventListener('warn', (e) => warns.push(e.detail.message));
  await ctl.start();
  await tick();
  await tick();
  return { store, engine, midi, ctl, access, warns };
}
const on = (midi, id, note, vel = 100, ch = 0) => midi._inject([0x90 | ch, note, vel], 0, id);
const off = (midi, id, note, ch = 0) => midi._inject([0x80 | ch, note, 0], 0, id);
const ped = (midi, id, down) => midi._inject([0xb0, 64, down ? 127 : 0], 0, id);
const notes = (engine) => engine.calls.filter((c) => ['noteOn', 'noteOff', 'sustain'].includes(c[0]));

test('store: slots.<i>.keyboard / channel are optional, validated, and Any is absent', () => {
  const store = makeStore();
  const song = store.currentSong() || store.get().songs[store.get().songOrder[0]];
  const id = song.id;
  const p = (k) => `songs.${id}.patch.slots.0.${k}`;
  const slot0 = () => store.get().songs[id].patch.slots[0];
  assert.equal('keyboard' in slot0(), false);
  assert.equal('channel' in slot0(), false);
  assert.equal(store.set(p('keyboard'), FP), true);
  assert.equal(store.set(p('channel'), 2), true);
  assert.equal(slot0().keyboard, FP);
  assert.equal(slot0().channel, 2);
  for (const bad of [17, 0.5, '2', -1]) assert.equal(store.set(p('channel'), bad), false, String(bad));
  for (const bad of [7, ' ', 'x'.repeat(121), {}]) assert.equal(store.set(p('keyboard'), bad), false, String(bad));
  assert.equal(slot0().channel, 2, 'refused writes leave it');
  store.set(p('channel'), null);
  store.set(p('keyboard'), '');
  assert.equal('keyboard' in slot0(), false, "'' = Any = absent");
  assert.equal('channel' in slot0(), false);
  store.set(p('channel'), 0);
  assert.equal('channel' in slot0(), false, '0 = Any');
  // normalizeSlot: kept when valid, dropped when not (a hand-edited file), never invented
  const base = { instrument: { type: 'synth', id: 'warm-pad' } };
  assert.equal('keyboard' in normalizeSlot(base, 0), false);
  assert.deepEqual([normalizeSlot({ ...base, keyboard: KS, channel: 16 }, 1)].map((s) => [s.keyboard, s.channel]),
    [[KS, 16]]);
  const junk = normalizeSlot({ ...base, keyboard: 3, channel: 99 }, 1);
  assert.equal('keyboard' in junk || 'channel' in junk, false);
  assert.equal(validLayerKeyboard(null), null);
  assert.equal(validLayerChannel(undefined), null);
  // migrate is idempotent with the fields
  store.set(p('keyboard'), KS);
  const lib = store.get();
  const once = migrate(JSON.parse(JSON.stringify(lib)));
  assert.deepEqual(migrate(JSON.parse(JSON.stringify(once))), once);
  assert.equal(once.songs[id].patch.slots[0].keyboard, KS);
});

test('web engine (no noteSources): one note on two keyboards and two pedals go out netted, as before', async () => {
  const engine = fakeEngine();
  const { midi, ctl } = await setup({ engine });
  engine.clear();
  on(midi, 'a', 60, 90);
  on(midi, 'b', 60, 100); // joins: no second note-on
  ped(midi, 'a', true);
  ped(midi, 'b', true); // the sustain is already down
  off(midi, 'a', 60);
  off(midi, 'b', 60);
  ped(midi, 'a', false);
  ped(midi, 'b', false);
  assert.deepEqual(notes(engine), [['noteOn', 60, 90], ['sustain', true], ['noteOff', 60], ['sustain', false]]);
  assert.equal(engine.calls.some((c) => c[0] === 'setLayerInputs'), false);
  assert.equal(ctl.keyboardRouting().available, false, 'Chrome: the pickers stay hidden');
  ctl.dispose();
});

test('noteSources: every source goes out with {port, keyboard, channel}; each input its own pedal', async () => {
  const { engine, midi, ctl } = await setup();
  engine.clear();
  on(midi, 'a', 60, 90);
  on(midi, 'b', 60, 100, 2); // the Keystation on MIDI channel 3
  on(midi, 'b', 60, 100, 2); // a duplicate from the same source stays here
  ped(midi, 'a', true);
  off(midi, 'a', 60);
  off(midi, 'b', 60, 2);
  ped(midi, 'a', false);
  ctl.perform.noteOn(64, 80); // the on-screen keys
  ctl.perform.noteOff(64);
  const fa = { port: 'a', keyboard: FP, channel: 1 };
  const fb = { port: 'b', keyboard: KS, channel: 3 };
  const ui = { port: '@ui', keyboard: COMPUTER_KEYBOARD };
  assert.deepEqual(notes(engine), [
    ['noteOn', 60, 90, { from: fa }],
    ['noteOn', 60, 100, { from: fb }],
    ['sustain', true, { from: { port: 'a', keyboard: FP } }],
    ['noteOff', 60, { from: fa }],
    ['noteOff', 60, { from: fb }],
    ['sustain', false, { from: { port: 'a', keyboard: FP } }],
    ['noteOn', 64, 80, { from: ui }],
    ['noteOff', 64, { from: ui }],
  ]);
  assert.equal(ctl.status.pedal, false);
  ctl.dispose();
});

test('ALIVE (D99): a pedal that says how far down it is; an on/off pedal sends nothing new', async () => {
  const { store, engine, midi, ctl } = await setup();
  engine.pedalDepths = true;
  engine.pedalDepth = (v) => engine.calls.push(['pedalDepth', Math.round(v * 127)]);
  const got = () => engine.calls.filter((c) => c[0] === 'pedalDepth' || c[0] === 'sustain').map((c) => c.slice(0, 2));
  const cc = (id, v) => midi._inject([0xb0, 64, v], 0, id);
  engine.clear();
  ped(midi, 'a', true);
  ped(midi, 'a', false);
  assert.deepEqual(got(), [['sustain', true], ['sustain', false]]);
  engine.clear();
  for (const v of [30, 80, 127, 50, 0]) cc('b', v);
  assert.deepEqual(got(), [['pedalDepth', 30], ['sustain', false], ['pedalDepth', 80], ['sustain', true], ['pedalDepth', 127],
    ['pedalDepth', 50], ['sustain', false], ['pedalDepth', 0]], 'the place comes before the sustain it leads to');
  store.set('settings.pedalInvert', true);
  engine.clear();
  cc('b', 27);
  assert.deepEqual(got()[0], ['pedalDepth', 100]);
  engine.pedalDepths = false;
  engine.clear();
  cc('b', 60);
  assert.equal(got().some((c) => c[0] === 'pedalDepth'), false, 'an older core, or the web engine');
  ctl.dispose();
});

test('noteSources: unplugging a keyboard mid-note releases its notes and pedal (the other plays on)', async () => {
  const { engine, midi, ctl, access } = await setup();
  engine.clear();
  ped(midi, 'a', true);
  on(midi, 'a', 60);
  on(midi, 'a', 62, 100, 1);
  on(midi, 'b', 67);
  engine.clear();
  access.unplug(access.inputs.get('a'));
  await tick();
  const got = notes(engine);
  assert.deepEqual(got.filter((c) => c[0] === 'noteOff').map((c) => [c[1], c[2].from.port, c[2].from.channel]).sort(),
    [[60, 'a', 1], [62, 'a', 2]]);
  assert.deepEqual(got.filter((c) => c[0] === 'sustain'), [['sustain', false, { from: { port: 'a', keyboard: FP } }]]);
  assert.equal(got.some((c) => c[0] === 'noteOff' && c[1] === 67), false, "the Keystation's note keeps sounding");
  ctl.dispose();
});

test('layer filters: a listened-to keyboard is sent; a missing one plays from any (one warning)', async () => {
  const store = makeStore();
  const { engine, ctl, warns, access } = await setup({ store, ports: [port('a', FP)] });
  const id = store.currentSong().id;
  const sent = () => engine.of('setLayerInputs').map((c) => c[1].slice(0, 4));
  engine.clear();
  store.set(`songs.${id}.patch.slots.0.keyboard`, FP);
  store.set(`songs.${id}.patch.slots.0.channel`, 2);
  store.set(`songs.${id}.patch.slots.1.keyboard`, KS); // not plugged in
  await tick();
  assert.deepEqual(sent().at(-1), [{ keyboard: FP, channel: 2 }, null, null, null]);
  assert.equal(engine.of('setLayerInputs').at(-1)[1].length, 16);
  assert.equal(warns.filter((w) => w.includes(KS)).length, 1, 'one warning');
  store.set(`songs.${id}.patch.slots.1.channel`, 5);
  await tick();
  assert.deepEqual(sent().at(-1), [{ keyboard: FP, channel: 2 }, { channel: 5 }, null, null], 'its channel still acts');
  assert.equal(warns.filter((w) => w.includes(KS)).length, 1, 'still one');
  // the Keystation is plugged in: its layer listens to it now
  access.plug(port('b', KS));
  await tick();
  assert.deepEqual(sent().at(-1), [{ keyboard: FP, channel: 2 }, { keyboard: KS, channel: 5 }, null, null]);
  const r = ctl.keyboardRouting();
  assert.equal(r.available, true);
  assert.deepEqual(r.inputs.map((x) => x.name).sort(), [FP, KS].sort());
  assert.equal(r.mode, 'all');
  // unplugged again: Any again, and warned again (it was back in between)
  access.unplug(access.inputs.get('b'));
  await tick();
  assert.deepEqual(sent().at(-1), [{ keyboard: FP, channel: 2 }, { channel: 5 }, null, null]);
  assert.equal(warns.filter((w) => w.includes(KS)).length, 2);
  ctl.dispose();
});

test('layer filters: on "First" Rig hears one keyboard, so a layer set to the other plays from any', async () => {
  const store = makeStore();
  const { engine, warns } = await setup({ store, mode: 'first' });
  const id = store.currentSong().id;
  engine.clear();
  store.set(`songs.${id}.patch.slots.0.keyboard`, FP);
  store.set(`songs.${id}.patch.slots.1.keyboard`, KS);
  await tick();
  const last = engine.of('setLayerInputs').at(-1)[1];
  // 'first' listens to one of the two: that one is sent, the other is Any with the All inputs hint
  const heard = last.slice(0, 2).filter(Boolean).map((x) => x.keyboard);
  assert.equal(heard.length, 1);
  const other = heard[0] === FP ? KS : FP;
  assert.equal(warns.filter((w) => w.includes(other) && /All inputs/.test(w)).length, 1);
});

test('layer filters: a song switch sends the new song\'s filters; an unchanged list is not re-sent', async () => {
  const store = makeStore();
  const { engine, ctl } = await setup({ store });
  const ids = store.navIds();
  store.set(`songs.${ids[1]}.patch.slots.0.keyboard`, KS);
  engine.clear();
  await ctl.selectSong(ids[1], { index: 1 });
  await tick();
  assert.deepEqual(engine.of('setLayerInputs').at(-1)[1][0], { keyboard: KS });
  const n = engine.of('setLayerInputs').length;
  store.set(`songs.${ids[1]}.patch.slots.0.gain`, 0.5); // a param edit: same filters, nothing sent
  await tick();
  assert.equal(engine.of('setLayerInputs').length, n);
  await ctl.selectSong(ids[0], { index: 0 });
  await tick();
  assert.equal(engine.of('setLayerInputs').at(-1)[1][0], null);
  ctl.dispose();
});

test('kbd-skeptic F1: an audio restart keeps a noteSources engine\'s held notes (the core keeps them too)', async () => {
  const { engine, midi, ctl } = await setup();
  on(midi, 'a', 60, 90);
  ped(midi, 'b', true);
  assert.equal(await ctl.restartAudio(), true);
  engine.clear();
  on(midi, 'b', 60, 70); // the other keyboard: its own source, sent (the core plays or joins it)
  off(midi, 'a', 60); // the key held through the restart still reaches the core
  off(midi, 'b', 60);
  ped(midi, 'b', false);
  const fa = { port: 'a', keyboard: FP, channel: 1 };
  const fb = { port: 'b', keyboard: KS, channel: 1 };
  assert.deepEqual(notes(engine), [
    ['noteOn', 60, 70, { from: fb }],
    ['noteOff', 60, { from: fa }],
    ['noteOff', 60, { from: fb }],
    ['sustain', false, { from: { port: 'b', keyboard: KS } }],
  ]);
  ctl.dispose();
});

test('kbd-skeptic F1: the web engine still forgets held notes at a restart (its graph is new)', async () => {
  const engine = fakeEngine();
  const { midi, ctl } = await setup({ engine });
  on(midi, 'a', 60, 90);
  assert.equal(await ctl.restartAudio(), true);
  engine.clear();
  off(midi, 'a', 60);
  on(midi, 'b', 60, 70);
  assert.deepEqual(notes(engine), [['noteOn', 60, 70]]);
  ctl.dispose();
});

test('KBD2 (D50): a keyboard\'s first CC64 reaches the engine once even when it is "up" (it has a pedal)', async () => {
  const { engine, midi, ctl } = await setup();
  engine.clear();
  const pb = { port: 'b', keyboard: KS };
  ped(midi, 'b', false); // a pedal at rest that reports itself: nothing changes, but the engine learns it has one
  ped(midi, 'b', false); // after that: only changes, as before
  ped(midi, 'b', true);
  ped(midi, 'b', false);
  ped(midi, 'b', false);
  assert.deepEqual(notes(engine), [['sustain', false, { from: pb }], ['sustain', true, { from: pb }],
    ['sustain', false, { from: pb }]]);
  // a first CC64 that is "down" goes out as itself, once
  engine.clear();
  ped(midi, 'a', true);
  ped(midi, 'a', true);
  assert.deepEqual(notes(engine), [['sustain', true, { from: { port: 'a', keyboard: FP } }]]);
  assert.equal(ctl.status.pedal, true);
  ctl.dispose();
});

test('KBD2 (D50): pedalInvert: the first CC64 is still sent once, inverted; a flip only releases', async () => {
  const store = makeStore();
  store.set('settings.pedalInvert', true);
  const { engine, midi, ctl } = await setup({ store });
  engine.clear();
  const pb = { port: 'b', keyboard: KS };
  ped(midi, 'b', true); // raw down = up when inverted: the first CC64, sent as "up"
  ped(midi, 'b', false); // raw up = down
  store.set('settings.pedalInvert', false); // raw up, not inverted: released
  await tick();
  assert.deepEqual(notes(engine), [['sustain', false, { from: pb }], ['sustain', true, { from: pb }],
    ['sustain', false, { from: pb }]]);
  // a keyboard that never sent a CC64 is never reported (so the engine's any-pedal rule holds its notes)
  assert.equal(notes(engine).some((c) => c[2] && c[2].from && c[2].from.port === 'a'), false);
  ctl.dispose();
});

test('KBD2 (D50): the web engine gets no extra pedal call (no first-CC64 "up")', async () => {
  const engine = fakeEngine();
  const { midi, ctl } = await setup({ engine });
  engine.clear();
  ped(midi, 'a', false);
  ped(midi, 'a', true);
  assert.deepEqual(notes(engine), [['sustain', true]]);
  ctl.dispose();
});
