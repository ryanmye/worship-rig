// ATTACK (2.4, D72): slots.<i>.attack (Fade in) and fx.reverb.lowCut / highCut (the Room's cuts) from the store to the
// engine: off is an absent field, only the 2.0 core is ever sent them, presets, snapshots and "Song's own" treat the
// cuts as they treat the rest of the Room; and a plugin note's own fade.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MidiInput } from '../../../app/js/midi.js';
import { createController } from '../../../app/js/controller.js';
import { normalizeSong } from '../../../app/js/store.js';
import { FACTORY_SONGS } from '../../../app/js/presets.js';
import { SPACE_PRESETS, applyPreset, matchPreset } from '../../../app/js/shared/fx-presets.js';
import { captureScene, applyScene, sceneMatches } from '../../../app/js/shared/scenes.js';
import { ccToValue, valueToCc } from '../../../app/js/shared/learn.js';
import { songFxValue } from '../../../app/js/views/v6/perform-lib.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, tick } from './helpers.mjs';

async function setup({ native = true, fades = native } = {}) {
  const store = makeStore();
  const engine = fakeEngine();
  if (native) {
    engine.maxSlots = 16;
    engine.noteSources = engine.noteSlots = true;
    engine.noteFades = fades;
  }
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

test('store: absent by default, clamped when set, absent again at the off value or null; a reload keeps them', () => {
  const s = makeStore();
  const slot = () => s.currentSong().patch.slots[0];
  assert.equal('attack' in slot(), false);
  assert.equal(s.set('slots.0.attack', 2.5), true);
  assert.equal(slot().attack, 2.5);
  s.set('slots.0.attack', 99);
  assert.equal(slot().attack, 8);
  assert.equal(s.set('slots.0.attack', 'slow'), false);
  for (const off of [0, -1, null]) {
    s.set('slots.0.attack', 3);
    assert.equal(s.set('slots.0.attack', off), true, String(off));
    assert.equal('attack' in slot(), false, String(off));
  }
  for (const [k, on, off, past] of [['lowCut', 250, 20, 5], ['highCut', 6000, 20000, 99999]]) {
    assert.equal(k in reverb(s), false, k);
    assert.equal(s.set(`fx.reverb.${k}`, on), true);
    assert.equal(reverb(s)[k], on);
    for (const v of [off, past, null]) {
      s.set(`fx.reverb.${k}`, on);
      assert.equal(s.set(`fx.reverb.${k}`, v), true);
      assert.equal(k in reverb(s), false, `${k} ${v}`);
    }
  }
  const raw = JSON.parse(JSON.stringify(FACTORY_SONGS[0]));
  Object.assign(raw.patch.slots[0], { attack: 4 });
  Object.assign(raw.patch.fx.reverb, { lowCut: 300, highCut: 5000 });
  const n = normalizeSong(raw, 'x');
  assert.deepEqual([n.patch.slots[0].attack, n.patch.fx.reverb.lowCut, n.patch.fx.reverb.highCut], [4, 300, 5000]);
  assert.deepEqual(normalizeSong(JSON.parse(JSON.stringify(n)), 'x'), n, 'idempotent');
  raw.patch.slots[0].attack = 0;
  Object.assign(raw.patch.fx.reverb, { lowCut: 20, highCut: NaN });
  const off = normalizeSong(raw, 'x');
  assert.deepEqual([off.patch.slots[0], off.patch.fx.reverb].map((o) => Object.keys(o)
    .filter((k) => ['attack', 'lowCut', 'highCut'].includes(k))), [[], []]);
});

test('no factory song has the fields (they are the 1.x songs exactly)', () => {
  for (const s of FACTORY_SONGS) {
    assert.equal(/"(attack|lowCut|highCut)"/.test(JSON.stringify({ fx: s.patch.fx, slots: s.patch.slots
      .map((x) => x && { ...x, params: null }) })), false, s.id);
  }
});

test('the 2.0 core gets them, and the off value when a field goes; the web engine never does', async () => {
  const { store, sent } = await setup();
  store.set('slots.0.attack', 3);
  await tick();
  store.set('fx.reverb.lowCut', 250);
  await tick();
  store.set('fx.reverb.highCut', 5000);
  await tick();
  store.set('slots.0.attack', 0);
  await tick();
  store.set('fx.reverb.lowCut', 20);
  await tick();
  store.set(`songs.${store.currentSong().id}.patch.fx.reverb`, { size: 0.4, damp: 0.5, predelay: 0.02, returnGain: 1 });
  await tick();
  assert.deepEqual(sent('slots.0.attack'), [3, 0]);
  assert.deepEqual(sent('fx.reverb.lowCut'), [250, 20]);
  assert.deepEqual(sent('fx.reverb.highCut'), [5000, 20000]);

  // the frozen web engine's setParam takes an unknown fx.reverb row for the return level
  const web = await setup({ native: false });
  web.store.set('slots.0.attack', 3);
  await tick();
  web.store.set('fx.reverb.lowCut', 250);
  await tick();
  web.store.set('fx.reverb.highCut', 5000);
  await tick();
  web.store.set('fx.reverb.highCut', null);
  await tick();
  web.store.set('fx.reverb.damp', 0.31);
  await tick();
  assert.deepEqual(web.engine.calls.filter((c) => c[0] === 'setParam').map((c) => c[1]), ['fx.reverb.damp']);
});

test('presets: a room with a cut is the song’s own; picking a named one takes the cut off and stores nothing', () => {
  const s = makeStore();
  const read = (p) => songFxValue(s.currentSong(), p);
  applyPreset(preset('hall'), (p, v) => s.set(p, v));
  assert.equal(matchPreset(SPACE_PRESETS, read)?.id, 'hall');
  const plain = JSON.stringify(reverb(s));
  assert.equal(/Cut/.test(plain), false);
  s.set('fx.reverb.lowCut', 400);
  assert.equal(matchPreset(SPACE_PRESETS, read), null);
  applyPreset(preset('hall'), (p, v) => s.set(p, v));
  assert.equal(JSON.stringify(reverb(s)), plain);
});

test('snapshots: hold the cuts like the rest of the Room, off included; an old one leaves the song’s', async () => {
  const { store, ctl, sent } = await setup();
  const id = store.currentSong().id;
  store.set('fx.reverb.lowCut', 300);
  const cut = captureScene(store.currentSong());
  store.set('fx.reverb.lowCut', 20);
  const plain = captureScene(store.currentSong());
  assert.equal(cut.fx.reverb.lowCut, 300);
  assert.equal(plain.fx.reverb.lowCut, 20);
  assert.equal(sceneMatches(plain, store.currentSong()), true);
  assert.equal(sceneMatches(cut, store.currentSong()), false);
  assert.equal('lowCut' in applyScene(store.currentSong(), plain).patch.fx.reverb, false, 'off as a song keeps it');
  store.set(`songs.${id}.scenes`, [cut, plain]);
  await tick();
  ctl.scenes.go(0);
  ctl.scenes.go(1);
  assert.deepEqual(sent('fx.reverb.lowCut').slice(-2), [300, 20]);
  // Edit's "Song's own" (the whole room, which has no cut field) on top of the scene with one
  ctl.scenes.go(0);
  assert.equal(ctl.scenes.take(`songs.${id}.patch.fx.reverb`, { ...reverb(store) }), true);
  assert.equal(sent('fx.reverb.lowCut').at(-1), 20);
  // a scene saved before 2.4 has no cut rows
  const { lowCut: _l, highCut: _h, ...oldRoom } = plain.fx.reverb;
  ctl.scenes.go(null);
  store.set('fx.reverb.lowCut', 200);
  store.set(`songs.${id}.scenes`, [{ ...plain, fx: { ...plain.fx, reverb: oldRoom } }]);
  await tick();
  ctl.scenes.go(0);
  assert.equal(ctl.scenes.view(store.currentSong()).patch.fx.reverb.lowCut, 200);
  assert.equal(ctl.scenes.take('fx.reverb.lowCut', 20), true, 'a tap on Hall there is not a song edit');
  assert.equal(reverb(store).lowCut, 200);
  assert.equal(sent('fx.reverb.lowCut').at(-1), 20);
});

test('a learned knob: Fade in runs along its slider (squared), and is off at the bottom', () => {
  assert.equal(ccToValue('slots.0.attack', 0), 0);
  assert.equal(ccToValue('slots.0.attack', 0.5), 2);
  assert.equal(ccToValue('slots.0.attack', 1), 8);
  assert.ok(Math.abs(valueToCc('slots.0.attack', 2) - 0.5) < 1e-12);
  const s = makeStore();
  s.set('fx.reverb.highCut', ccToValue('fx.reverb.highCut', 1)); // 19999.999…
  assert.equal('highCut' in reverb(s), false);
});

test('pluginNote passes a note’s own fade, on the note-on only', async () => {
  const { ctl, engine } = await setup();
  ctl.pluginNote('com.example.amb', true, 60, 50, { when: 1, place: 0, fade: 3 });
  ctl.pluginNote('com.example.amb', true, 62, 50, { fade: 0 });
  ctl.pluginNote('com.example.amb', true, 64, 50, { when: 1 });
  ctl.pluginNote('com.example.amb', false, 60, 0, { when: 2, place: 0, fade: 3 });
  const notes = engine.calls.filter((c) => c[0] === 'noteOn' || c[0] === 'noteOff');
  assert.deepEqual(notes.map((c) => c.at(-1).fade), [3, 0, undefined, undefined]);
  assert.equal(notes[0][3].from.slot, 0);
});

test('pluginLevel: to the 2.0 core only, never into the song; the web engine says no', async () => {
  const { ctl, engine, store } = await setup();
  engine.pluginLevel = (l) => {
    engine.calls.push(['pluginLevel', l]);
    return true;
  };
  assert.equal(ctl.canLevelPlugins(), false, 'a core without noteLevel');
  engine.noteLevels = true;
  const before = JSON.stringify(store.currentSong());
  assert.equal(ctl.canLevelPlugins(), true);
  assert.equal(ctl.pluginLevel({ level: 0.4, secs: 3, place: 1 }), true);
  assert.equal(ctl.pluginLevel(null), true);
  assert.deepEqual(engine.calls.filter((c) => c[0] === 'pluginLevel').map((c) => c[1]),
    [{ level: 0.4, secs: 3, slot: 1, cut: undefined }, null]);
  assert.equal(JSON.stringify(store.currentSong()), before);
  const web = await setup({ native: false });
  assert.equal(web.ctl.canLevelPlugins(), false);
  assert.equal(web.ctl.pluginLevel({ level: 0.4, secs: 3 }), false);
});
