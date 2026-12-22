// SHIMMER (2.6, D77): fx.reverb.shimmer / shimmerFifth from the store to the engine: off is an absent field, only the
// native core is ever sent them, a named room takes them off (or brings its own), snapshots hold them; and a plugin's
// song format (API 1.4, which is out) doesn't have them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MidiInput } from '../../../app/js/midi.js';
import { createController } from '../../../app/js/controller.js';
import { formatShape, parseSong } from '../../../app/js/plugin-songs.js';
import { SPACE_PRESETS, applyPreset, matchPreset } from '../../../app/js/shared/fx-presets.js';
import { captureScene, applyScene } from '../../../app/js/shared/scenes.js';
import { songFxValue } from '../../../app/js/views/v6/perform-lib.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, tick } from './helpers.mjs';

async function setup(native = true) {
  const store = makeStore();
  const engine = fakeEngine();
  if (native) engine.maxSlots = 16;
  const midi = new MidiInput({ nav: null, warn: () => {} });
  midi.access = {};
  const ctl = createController({ store, engine, midi, recorder: null, doc: fakeDoc(), nav: null, win: new EventTarget(),
    rig: null, timers: fakeTimers(), now: () => 0 });
  await ctl.start();
  await tick();
  engine.calls.length = 0;
  const sent = (path) => engine.calls.filter((c) => c[0] === 'setParam' && c[1] === path).map((c) => c[2]);
  return { store, engine, ctl, sent };
}
const reverb = (store) => store.currentSong().patch.fx.reverb;
const preset = (id) => SPACE_PRESETS.find((p) => p.id === id);

test('store: absent by default and at 0, clamped, the fifth is 0 or 1', () => {
  const s = makeStore();
  assert.equal('shimmer' in reverb(s) || 'shimmerFifth' in reverb(s), false);
  s.set('fx.reverb.shimmer', 0.4);
  s.set('fx.reverb.shimmerFifth', 0.8);
  assert.deepEqual([reverb(s).shimmer, reverb(s).shimmerFifth], [0.4, 1]);
  s.set('fx.reverb.shimmer', 9);
  assert.equal(reverb(s).shimmer, 1);
  s.set('fx.reverb.shimmer', 0);
  s.set('fx.reverb.shimmerFifth', 0);
  assert.equal('shimmer' in reverb(s) || 'shimmerFifth' in reverb(s), false);
});

test('the native core gets them, off included; the web engine never does', async () => {
  for (const native of [true, false]) {
    const { store, sent } = await setup(native);
    store.set('fx.reverb.shimmer', 0.5);
    await tick();
    store.set('fx.reverb.shimmerFifth', 1);
    await tick();
    store.set('fx.reverb.shimmer', 0);
    await tick();
    assert.deepEqual(sent('fx.reverb.shimmer'), native ? [0.5, 0] : []);
    assert.deepEqual(sent('fx.reverb.shimmerFifth'), native ? [1] : []);
  }
});

test('rooms: Shimmer, Plate and Chapel bring their own; every other one takes shimmer and cuts off', () => {
  const s = makeStore();
  const read = (p) => songFxValue(s.currentSong(), p);
  const put = (id) => applyPreset(preset(id), (p, v) => s.set(p, v));
  for (const p of SPACE_PRESETS.filter((x) => x.id !== 'dry')) {
    s.set('fx.reverb.shimmerFifth', 1);
    put(p.id);
    assert.equal(matchPreset(SPACE_PRESETS, read)?.id, p.id);
    assert.equal(reverb(s).shimmer, p.id === 'shimmer' ? 0.7 : undefined, p.id);
    assert.equal('shimmerFifth' in reverb(s), false, p.id);
    assert.equal('lowCut' in reverb(s), ['plate', 'chapel', 'shimmer'].includes(p.id), p.id);
  }
  put('hall');
  s.set('fx.reverb.shimmer', 0.3);
  assert.equal(matchPreset(SPACE_PRESETS, read), null);
});

test('a snapshot holds the shimmer; one from before 2.6 leaves the song’s alone', () => {
  const s = makeStore();
  s.set('fx.reverb.shimmer', 0.6);
  const on = captureScene(s.currentSong());
  s.set('fx.reverb.shimmer', 0);
  const off = captureScene(s.currentSong());
  assert.deepEqual([on.fx.reverb.shimmer, off.fx.reverb.shimmer], [0.6, 0]);
  assert.equal(applyScene(s.currentSong(), on).patch.fx.reverb.shimmer, 0.6);
  s.set('fx.reverb.shimmer', 0.2);
  assert.equal('shimmer' in applyScene(s.currentSong(), off).patch.fx.reverb, false);
  const { shimmer: _s, shimmerFifth: _f, ...room } = off.fx.reverb;
  assert.equal(applyScene(s.currentSong(), { ...off, fx: { ...off.fx, reverb: room } }).patch.fx.reverb.shimmer, 0.2);
});

test('a plugin’s song format stays API 1.4: no shimmer', () => {
  assert.deepEqual(Object.keys(formatShape().fx.reverb).filter((k) => /shimmer/.test(k)), []);
  const song = { key: 'C', places: [{ instrument: [{ kind: 'pad' }] }], fx: { reverb: { size: 0.5, shimmer: 0.5 } } };
  assert.throws(() => parseSong(song), /unknown field shimmer/);
});
