// SOUNDFX (2.11, D105): the effects of one sound (slots.<i>.fx1, fx2 and their knobs) from the store to the engine: absent =
// off, only the 2.0 core is sent them, a snapshot switches them, a pedal can be learned to the rotary's speed, and Edit's words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MidiInput } from '../../../app/js/midi.js';
import { createController } from '../../../app/js/controller.js';
import { normalizeSong } from '../../../app/js/store.js';
import { FACTORY_SONGS } from '../../../app/js/presets.js';
import { PARAMS, clamp, describe, driveAmountAt, driveTurnOf, isOffValue } from '../../../app/js/shared/params.js';
import { captureScene, applyScene, sceneFieldOf } from '../../../app/js/shared/scenes.js';
import { ccToValue, isLearnablePath, learnLabel, valueToCc } from '../../../app/js/shared/learn.js';
import { STARTS, firstOf, playsSoundFx, soundFxOf, soundFxSummary } from '../../../app/js/views/v6/edit/sound-fx.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, tick } from './helpers.mjs';

const ROWS = PARAMS.filter((e) => e.path.startsWith('slots.<i>.fx'));
const key = (e) => e.path.slice('slots.<i>.'.length);
const slot = (store, i = 0) => store.currentSong().patch.slots[i];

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
  const sent = () => engine.calls.filter((c) => c[0] === 'setParam' && /\.fx/.test(c[1])).map((c) => [c[1], c[2]]);
  return { store, ctl, sent };
}

test('store: every row is absent until set and at its default, kept otherwise; a file with nonsense loads clean', () => {
  const s = makeStore();
  assert.equal(ROWS.length, 18);
  for (const e of ROWS) {
    const k = key(e);
    assert.equal(e.offAbsent && e.native, true, k);
    assert.equal(k in slot(s), false, k);
    const v = e.enum ? e.enum[2] : typeof e.default === 'boolean' ? !e.default : e.min;
    s.set(`slots.0.${k}`, v);
    if (v !== e.default) assert.equal(slot(s)[k], v, k);
    s.set(`slots.0.${k}`, e.default);
    assert.equal(k in slot(s), false, k);
  }
  const raw = JSON.parse(JSON.stringify(FACTORY_SONGS[0]));
  Object.assign(raw.patch.slots[0], { fx1: 'rotary', fx2: 'reverse', fxRotarySpeed: 7, fxDriveAmount: 0.35 });
  const n = normalizeSong(raw, 'x').patch.slots[0];
  assert.deepEqual([n.fx1, 'fx2' in n, n.fxRotarySpeed, 'fxDriveAmount' in n], ['rotary', false, 1, false]);
  for (const f of FACTORY_SONGS) for (const x of f.patch.slots) assert.deepEqual(ROWS.filter((e) => x && key(e) in x), []);
});

test('the 2.0 core gets them, and the off value when one goes; the web engine never does', async () => {
  const { store, sent } = await setup();
  store.set('slots.0.fx1', 'drive');
  await tick();
  store.set('slots.0.fxDriveAmount', 0.6);
  await tick();
  store.set('slots.0.fx1', 'off');
  await tick();
  assert.deepEqual(sent(), [['slots.0.fx1', 'drive'], ['slots.0.fxDriveAmount', 0.6], ['slots.0.fx1', 'off']]);
  const web = await setup(false);
  web.store.set('slots.0.fx1', 'drive');
  await tick();
  assert.deepEqual(web.sent(), []);
});

test('snapshots: which effects play goes with one, their knobs stay the song’s', async () => {
  const { store, ctl, sent } = await setup();
  const id = store.currentSong().id;
  const plain = captureScene(store.currentSong());
  store.set('slots.0.fx1', 'phaser');
  store.set('slots.0.fxPhaserDepth', 0.9);
  const on = captureScene(store.currentSong());
  assert.deepEqual([plain.slots[0].fx1, on.slots[0].fx1, on.slots[0].fx2], ['off', 'phaser', 'off']);
  assert.equal(JSON.stringify(on).includes('fxPhaser'), false);
  assert.equal('fx1' in applyScene(store.currentSong(), plain).patch.slots[0], false);
  store.set(`songs.${id}.scenes`, [plain, on]);
  await tick();
  const from = sent().length;
  ctl.scenes.go(0);
  ctl.scenes.go(1);
  assert.deepEqual(sent().slice(from), [['slots.0.fx1', 'off'], ['slots.0.fx1', 'phaser']]);
  assert.equal(ctl.scenes.take('slots.0.fx1', 'drive'), true, 'a change in Edit goes on top of the snapshot');
  assert.equal(slot(store).fx1, 'phaser');
  assert.equal(ctl.scenes.take('slots.0.fxPhaserDepth', 0.2), false);
  assert.deepEqual(sceneFieldOf(`songs.${id}.patch.slots.1.fx2`), { id, path: 'slots.1.fx2' });
  const old = { ...on, slots: on.slots.map((e) => e && { gain: e.gain }) }; // saved before 2.11: the song's own
  assert.equal(applyScene(store.currentSong(), old).patch.slots[0].fx1, 'phaser');
});

test('MIDI Learn takes the knobs, the rotary’s speed first of all, and not the choices', () => {
  const by = (yes) => ROWS.filter((e) => isLearnablePath(e.path.replace('<i>', '3')) === yes).map(key);
  assert.ok(by(true).includes('fxRotarySpeed'));
  assert.deepEqual(by(false), ['fx1', 'fx2', 'fxDriveCabinet', 'fxTremSync', 'fxTremPan', 'fxCompFeel']);
  assert.match(learnLabel('slots.0.fxRotarySpeed'), /rotary speed$/);
});

test('Edit: which engines have the category, and its line', () => {
  assert.deepEqual([null, {}, { soundFx: false }, { soundFx: true }, { remote: true }].map(playsSoundFx),
    [false, false, false, true, true]);
  assert.deepEqual([null, {}, { fx1: 'off' }, { fx2: 'rotary' }, { fx1: 'drive', fx2: 'rotary' },
    { fx1: 'drive', fx2: 'drive' }].map(soundFxSummary), ['None', 'None', 'None', 'Rotary', 'Drive › Rotary', 'Drive']);
  assert.deepEqual(soundFxOf({ fx1: 'nonsense', fx2: 'phaser' }), ['phaser']);
});

test('D108: what an absent control means stays as in 2.11, for good', () => {
  const then = { fx1: 'off', fx2: 'off', fxRotarySpeed: 0, fxRotaryStrength: 0.6, fxDriveAmount: 0.35, fxDriveTone: 0.5,
    fxDriveCabinet: true, fxTremRate: 4.5, fxTremSync: 'off', fxTremDepth: 0.5, fxTremPan: true, fxPhaserRate: 0.35,
    fxPhaserDepth: 0.6, fxPhaserColor: 0.3, fxEnsembleAmount: 0.5, fxEnsembleRate: 0.5, fxCompAmount: 0.5 };
  for (const [k, v] of Object.entries(then)) assert.equal(describe(`slots.0.${k}`).default, v, k);
  assert.equal(describe('slots.0.fxCompFeel').default, 'quick', '2.11’s compressor');
});

test('D108: a start is written out where it differs from what absent means, and is a value the table takes', () => {
  assert.deepEqual([firstOf('drive', 'keys'), firstOf('drive', 'organ')], [{ fxDriveAmount: 0.25 }, { fxDriveAmount: 0.1 }]);
  assert.deepEqual(firstOf('compress', 'piano'), { fxCompAmount: 0.35, fxCompFeel: 'gentle' });
  for (const k of ['rotary', 'tremolo', 'phaser', 'ensemble']) assert.deepEqual(firstOf(k, 'strings'), {}, `${k} stays as it was`);
  assert.equal(describe('slots.0.fxEnsembleAmount').max, 1);
  assert.equal(JSON.stringify(STARTS).includes('nsemble'), false, 'not suggested on any sound');
  for (const [k, v] of Object.values(STARTS).flat().flatMap((s) => Object.entries(s.fx))) {
    assert.equal(clamp(`slots.0.${k}`, v), v, k);
    assert.equal(isOffValue(`slots.0.${k}`, v), false, `${k} = ${v} says nothing`);
  }
});

test('D108: the drive’s Amount: a quarter is where it was, three quarters 0.38, the ends the ends; a knob does the same', () => {
  assert.deepEqual([0, 0.1, 0.25, 0.75, 1].map((p) => Math.round(driveAmountAt(p) * 1e6) / 1e6), [0, 0.1, 0.25, 0.38, 1]);
  for (let p = 0, last = -1; p <= 1; p += 0.05) {
    assert.ok(driveAmountAt(p) > last);
    last = driveAmountAt(p);
    assert.ok(Math.abs(driveTurnOf(last) - p) < 1e-9, String(p));
  }
  const path = 'slots.0.fxDriveAmount';
  assert.ok(Math.abs(ccToValue(path, 0.75) - 0.38) < 1e-9);
  assert.ok(Math.abs(valueToCc(path, 0.38) - 0.75) < 1e-9);
});
