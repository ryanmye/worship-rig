// TOUCH2 (D48) through store → controller → (fake) engine: the shape sliders play one shaped curve, key balance by
// the physical MIDI note before the curve (clamped, never silent by itself), a keyboard's Fixed value, a layer's
// Fixed value (sent as the flat 'custom' curve; absent = the engines' own 'fixed' 100, unchanged), and the store's
// validation of the new fields (refused / dropped, idempotent migrate, device-local: never in an export).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MidiInput } from '../../../app/js/midi.js';
import { createController } from '../../../app/js/controller.js';
import { COMPUTER_KEYBOARD, normalizeKeyboards, migrate, DEVICE_LOCAL_SETTINGS, validDeviceSetting }
  from '../../../app/js/store.js';
import { parseVelocity, compileKeyboard, calVelocity, CAL_PRESETS } from '../../../app/js/shared/velocity-cal.js';
import { compileTouch, touchAt, COMPILED_PRESETS } from '../../../app/js/shared/touch-curve.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, key, tick } from './helpers.mjs';

function port(id, name) {
  return { id, name, manufacturer: '', type: 'input', state: 'connected', connection: 'closed', onmidimessage: null };
}
async function setup(ports, store = makeStore(), engine = fakeEngine()) {
  const access = new EventTarget();
  access.inputs = new Map(ports.map((p) => [p.id, p]));
  const midi = new MidiInput({ nav: { requestMIDIAccess: () => Promise.resolve(access) }, warn: () => {} });
  const doc = fakeDoc();
  const ctl = createController({ store, engine, midi, recorder: null, doc, nav: null, win: new EventTarget(), rig: null,
    timers: fakeTimers(), now: () => 0 });
  await ctl.start();
  await tick();
  return { store, engine, midi, ctl, doc };
}
const FP10 = 'Roland Digital Piano';
const OTHER = 'Keystation 49 MK3';
const CURVE = parseVelocity('Velocity = [0, 1, 18, 32, 50, 108, 127; 0, 0, 30, 57, 84, 127, 127]').curve;
const on = (midi, id, note, vel) => midi._inject([0x90, note, vel], 0, id);
const off = (midi, id, note) => midi._inject([0x80, note, 0], 0, id);
const vels = (engine) => engine.of('noteOn').map((c) => c[2]);

test('nothing set (or every slider / offset at its default): the engine gets what it got before', async () => {
  const store = makeStore();
  store.set('settings.midiInputId', 'all');
  // defaults are stored as absent: the entry is the TOUCH entry it was
  store.setKeyboard(FP10, { velocity: CURVE, adjust: { heavier: 0, loudest: 127 }, balance: { black: 0, keys: {} } });
  assert.deepEqual(store.get().settings.keyboards[FP10], { velocity: CURVE });
  const { engine, midi, ctl } = await setup([port('f', FP10), port('k', OTHER)], store);
  // a song without a Fixed value is prepared exactly as stored
  const prep = engine.of('prepare');
  assert.ok(prep.length > 0);
  assert.deepEqual(prep.at(-1)[2], store.currentSong().patch);
  const want = compileKeyboard({ velocity: CURVE }).cal;
  engine.clear();
  for (let v = 1; v <= 127; v++) on(midi, 'f', 20 + (v % 80), v) || off(midi, 'f', 20 + (v % 80));
  const got = engine.of('noteOn');
  assert.deepEqual(got.map((c) => c[2]), Array.from({ length: 127 }, (_, i) => calVelocity(want, i + 1))
    .filter((v) => v > 0));
  for (const c of got) assert.equal(c.length, 3);
  // a keyboard without an entry: raw velocity, two arguments (Touch Normal)
  engine.clear();
  on(midi, 'k', 60, 33);
  assert.deepEqual(engine.of('noteOn'), [['noteOn', 60, 33]]);
  ctl.dispose();
});

test('shape sliders: one shaped curve before the engine, live; reset = the saved points again', async () => {
  const store = makeStore();
  store.set('settings.midiInputId', 'all');
  store.setKeyboard(FP10, { velocity: CAL_PRESETS.linear });
  const { engine, midi, ctl } = await setup([port('f', FP10)], store);
  const play = (v, n = 60) => {
    engine.clear();
    on(midi, 'f', n, v);
    off(midi, 'f', n);
    return vels(engine)[0] ?? 0;
  };
  assert.equal(play(64), 64);
  store.setKeyboard(FP10, { adjust: { heavier: 25 } });
  await tick();
  assert.equal(play(64), 48, 'Heavier 25 %');
  assert.equal(play(127), 127);
  store.setKeyboard(FP10, { adjust: { spread: -50 } });
  await tick();
  assert.equal(play(1), 32, 'Squeeze 50 %');
  store.setKeyboard(FP10, { adjust: { silentBelow: 30, loudest: 90 } });
  await tick();
  assert.equal(play(29), 0, 'Silent below 30: nothing sent');
  assert.deepEqual(engine.of('noteOff'), [], 'the silent note sends no note-off either');
  assert.equal(play(30), 30);
  assert.equal(play(127), 90, 'Loudest 90');
  assert.deepEqual(store.get().settings.keyboards[FP10].velocity, CAL_PRESETS.linear, 'the points are kept');
  store.setKeyboard(FP10, { adjust: null });
  await tick();
  assert.equal(play(29), 29);
  assert.equal(play(127), 127);
  ctl.dispose();
});

test('key balance: by the physical MIDI note, on the raw velocity before the curve; clamped; per keyboard', async () => {
  const store = makeStore();
  store.set('settings.midiInputId', 'all');
  store.setKeyboard(FP10, { balance: { black: -4, keys: { 60: 10, 61: 2, 62: -20 } } });
  const { engine, midi, ctl } = await setup([port('f', FP10), port('k', OTHER)], store);
  const id = store.currentSong().id;
  store.set(`songs.${id}.patch.slots.0.transpose`, 5); // Rig's transpose comes later (engine): offsets stay on keys
  store.set(`songs.${id}.patch.slots.0.octave`, 1);
  await tick();
  engine.clear();
  on(midi, 'f', 60, 50);
  on(midi, 'f', 61, 50);
  on(midi, 'f', 62, 10);
  on(midi, 'f', 63, 50);
  on(midi, 'f', 64, 125);
  assert.deepEqual(engine.of('noteOn').map((c) => [c[1], c[2]]), [[60, 60], [61, 48], [62, 1], [63, 46], [64, 125]],
    'C4 +10, C#4 +2 −4, D4 −20 (10 → 1: still sounds), D#4 −4 (black), E4 none');
  // the other keyboard has no balance
  engine.clear();
  on(midi, 'k', 70, 50);
  assert.equal(vels(engine)[0], 50);
  // with a curve: balance first, then the curve (a cut-off can still silence a balanced-down note)
  store.setKeyboard(FP10, { velocity: CAL_PRESETS.linear, adjust: { silentBelow: 20 } });
  await tick();
  engine.clear();
  on(midi, 'f', 72, 25);
  off(midi, 'f', 72);
  store.setKeyboard(FP10, { balance: { keys: { 72: -10 } } });
  await tick();
  on(midi, 'f', 72, 25);
  off(midi, 'f', 72);
  assert.deepEqual(vels(engine), [25], '25 − 10 = 15 is under the cut-off');
  // the standard Touch path keeps its setting after the offset
  store.setKeyboard(FP10, { velocity: null, adjust: null });
  store.set('settings.velocitySens', 'hard');
  await tick();
  engine.clear();
  on(midi, 'f', 72, 127);
  assert.equal(vels(engine)[0], Math.round(Math.pow(117 / 127, 1.6) * 127));
  ctl.dispose();
});

test('key balance also on the per-source path (KBD noteSources engine), and never on the computer keys', async () => {
  const store = makeStore();
  store.set('settings.midiInputId', 'all');
  store.setKeyboard(FP10, { balance: { keys: { 60: 7 } } });
  store.setKeyboard(COMPUTER_KEYBOARD, { balance: { keys: { 60: 20 } } }); // hand-edited: ignored
  const e = fakeEngine();
  e.maxSlots = 16;
  e.noteSources = true;
  e.setLayerInputs = () => {};
  const { engine, midi, ctl } = await setup([port('f', FP10)], store, e);
  engine.clear();
  on(midi, 'f', 60, 40);
  ctl.perform.noteOn(60, 40);
  const got = engine.of('noteOn');
  assert.equal(got[0][2], 47);
  assert.equal(got[0][3].from.keyboard, FP10);
  assert.equal(got[1][2], 40, 'the on-screen keys: no balance');
  ctl.dispose();
});

test('a keyboard’s Fixed value: every note plays it (curve and balance kept underneath), computer keys too', async () => {
  const store = makeStore();
  store.set('settings.midiInputId', 'all');
  store.setKeyboard(FP10, { velocity: CURVE, balance: { black: 5 }, fixed: 77 });
  store.setKeyboard(COMPUTER_KEYBOARD, { fixed: 30 });
  const { engine, midi, ctl, doc } = await setup([port('f', FP10)], store);
  engine.clear();
  for (const v of [1, 20, 64, 127]) on(midi, 'f', 40 + v % 50, v);
  assert.deepEqual(vels(engine), [77, 77, 77, 77], 'even velocity 1, which the curve silences');
  engine.clear();
  ctl.perform.noteOn(70, 10);
  key(doc, 'keydown', { code: 'KeyD' });
  assert.deepEqual(vels(engine), [30, 30]);
  for (const c of engine.of('noteOn')) assert.equal(c.length, 3, 'linear at the engine');
  store.setKeyboard(FP10, { fixed: null });
  await tick();
  engine.clear();
  on(midi, 'f', 61, 64);
  assert.equal(vels(engine)[0], calVelocity(compileKeyboard({ velocity: CURVE }).cal, 69), 'back: +5 black, curve');
  assert.equal(store.setKeyboard(FP10, { fixed: 0 }), false);
  assert.equal(store.setKeyboard(FP10, { fixed: 128 }), false);
  assert.equal(store.setKeyboard(FP10, { fixed: 64.5 }), false);
  ctl.dispose();
});

test('a layer’s Fixed value: sent as the flat custom curve; absent / 100 = the engines’ own fixed, unchanged', async () => {
  const store = makeStore();
  store.setKeyboard(COMPUTER_KEYBOARD, { velocity: { in: [0, 127], out: [0, 40] } }); // the keyboard curve
  const { engine, ctl } = await setup([], store);
  const id = store.currentSong().id;
  const p = (k) => `songs.${id}.patch.slots.0.${k}`;
  assert.equal(store.set(p('velocityCurve'), 'fixed'), true);
  await tick();
  engine.clear();
  assert.equal(store.set(p('fixedVelocity'), 70), true);
  await tick();
  const sp = engine.of('setParam').filter((c) => c[1].startsWith('slots.0.'));
  const val = Object.fromEntries(sp.map((c) => [c[1], c[2]]));
  assert.equal(val['slots.0.velocityCurve'], 'custom');
  assert.equal(val['slots.0.touch.min'], 70 / 127);
  assert.equal(val['slots.0.touch.max'], 70 / 127);
  // the curve the engines evaluate: 70/127 for every velocity, whatever the keyboard's curve sends
  const k = compileTouch({ shape: 1, min: 70 / 127, max: 70 / 127, top: 127 });
  for (const v of [1, 20, 64, 127]) assert.equal(touchAt(k, v), 70 / 127);
  // a re-prepare carries it too, and the store keeps 'fixed' + 70
  assert.deepEqual(store.currentSong().patch.slots[0].velocityCurve, 'fixed');
  // back to the default: 'fixed' again, the slot's own touch rows back to their defaults
  engine.clear();
  store.set(p('fixedVelocity'), 100);
  await tick();
  assert.equal(store.currentSong().patch.slots[0].fixedVelocity, undefined, '100 is stored as absent');
  const back = Object.fromEntries(engine.of('setParam').filter((c) => c[1].startsWith('slots.0.'))
    .map((c) => [c[1], c[2]]));
  assert.equal(back['slots.0.velocityCurve'], 'fixed');
  assert.equal(back['slots.0.touch.min'], 0);
  assert.equal(back['slots.0.touch.max'], 1);
  assert.equal(touchAt(COMPILED_PRESETS.fixed, 5), 100 / 127, 'the engines’ fixed is 100/127, as before');
  // a value on a layer that is not Fixed: kept, not sent
  store.set(p('fixedVelocity'), 50);
  store.set(p('velocityCurve'), 'soft');
  await tick();
  engine.clear();
  store.set(p('gain'), 0.5);
  await tick();
  assert.equal(engine.of('setParam').some((c) => c[1] === 'slots.0.velocityCurve'), false);
  ctl.dispose();
});

test('a layer’s Fixed value in a prepared patch (song switch)', async () => {
  const store = makeStore();
  const { engine, ctl } = await setup([], store);
  const ids = store.get().songOrder;
  const id = ids[1];
  store.set(`songs.${id}.patch.slots.1.velocityCurve`, 'fixed');
  store.set(`songs.${id}.patch.slots.1.fixedVelocity`, 12);
  store.set(`songs.${id}.patch.slots.0.velocityCurve`, 'fixed'); // no value: 100, as before
  engine.clear();
  await ctl.selectSong(id);
  await tick();
  const sent = engine.of('prepare').at(-1)[2];
  assert.equal(sent.slots[1].velocityCurve, 'custom');
  assert.deepEqual(sent.slots[1].touch, { shape: 1, min: 12 / 127, max: 12 / 127, top: 127 });
  assert.equal(sent.slots[0].velocityCurve, 'fixed');
  assert.equal(sent.slots[0], store.getSong(id).patch.slots[0], 'other slots passed through as they are');
  assert.equal(store.getSong(id).patch.slots[1].velocityCurve, 'fixed', 'the store keeps fixed');
  ctl.dispose();
});

test('store: new fields validated (refused on set, dropped on load), migrate() idempotent, device-local', () => {
  const store = makeStore();
  assert.equal(store.setKeyboard(FP10, { adjust: 3 }), false);
  assert.equal(store.setKeyboard(FP10, { balance: 'x' }), false);
  assert.equal('keyboards' in store.get().settings, false, 'nothing written');
  assert.equal(store.setKeyboard(FP10, { adjust: { heavier: 99, spread: -10.4 }, balance: { keys: { 60: -30 } } }), true);
  assert.deepEqual(store.get().settings.keyboards[FP10], { adjust: { heavier: 25, spread: -10 },
    balance: { keys: { 60: -20 } } });
  const n = normalizeKeyboards({ a: { adjust: 'x', balance: { black: 0 }, fixed: 300, remember: true },
    b: { fixed: 64, adjust: { loudest: 100 } } });
  assert.deepEqual(n, { a: { remember: true }, b: { fixed: 64, adjust: { loudest: 100 } } });
  // the curve library: device-local, set whole, normalised
  assert.ok(DEVICE_LOCAL_SETTINGS.includes('touchCurves'));
  assert.equal(store.set('settings.touchCurves', 'x'), false);
  assert.equal(store.set('settings.touchCurves', [{ name: ' FP-10 soft ', velocity: CURVE }, { name: '', velocity: CURVE }]),
    true);
  assert.deepEqual(store.get().settings.touchCurves, [{ name: 'FP-10 soft', velocity: CURVE }]);
  assert.equal(store.set('settings.touchCurves', []), true);
  assert.equal('touchCurves' in store.get().settings, false, 'empty = absent');
  store.set('settings.touchCurves', [{ name: 'Mine', velocity: CURVE, adjust: { heavier: 5 } }]);
  store.setKeyboard(FP10, { velocity: CURVE, fixed: 90 });
  const id = store.currentSong().id;
  assert.equal(store.set(`songs.${id}.patch.slots.0.fixedVelocity`, 0), false);
  assert.equal(store.set(`songs.${id}.patch.slots.0.fixedVelocity`, 128), false);
  assert.equal(store.set(`songs.${id}.patch.slots.0.fixedVelocity`, 'x'), false);
  assert.equal(store.set(`songs.${id}.patch.slots.0.fixedVelocity`, 64), true);
  const text = store.exportJSON();
  assert.doesNotMatch(text, /Roland|touchCurves|"Mine"|"adjust"|"balance"/, 'device-local: not in a library export');
  assert.match(text, /"fixedVelocity": 64/, 'a layer’s Fixed value travels with its song');
  // 1.1.1's device block can bring keyboards (old fields); the library never comes from a block (2.0-only)
  assert.equal(validDeviceSetting('touchCurves', [{ name: 'x', velocity: CURVE }]), undefined);
  assert.deepEqual(validDeviceSetting('keyboards', { [FP10]: { touch: { shape: 2 }, fixed: 90 } })[FP10].fixed, 90);
  const lib = JSON.parse(JSON.stringify(store.get()));
  lib.settings.keyboards.x = { adjust: { spread: 400 }, balance: { black: 2.6, keys: { 999: 3 } }, fixed: 'a' };
  lib.songs[id].patch.slots[1].fixedVelocity = 1000;
  const once = migrate(lib);
  assert.deepEqual(once.settings.keyboards.x, { adjust: { spread: 50 }, balance: { black: 3 } });
  assert.equal(once.songs[id].patch.slots[0].fixedVelocity, 64);
  assert.equal('fixedVelocity' in once.songs[id].patch.slots[1], false, 'a bad value dropped');
  assert.deepEqual(once.settings.touchCurves, [{ name: 'Mine', velocity: CURVE, adjust: { heavier: 5 } }]);
  const twice = migrate(JSON.parse(JSON.stringify(once)));
  assert.deepEqual(twice.settings, once.settings);
  assert.deepEqual(twice.songs, once.songs);
  store.dispose();
});
