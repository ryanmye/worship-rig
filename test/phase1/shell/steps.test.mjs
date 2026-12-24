// SEQ (D106): a place's step pattern (slots.<i>.steps, arpSwing, arp 'steps') and key note from the store to the engine:
// absent = off, only the 2.0 core is sent them, a snapshot switches the pattern, and it goes out and in with a song.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MidiInput } from '../../../app/js/midi.js';
import { createController } from '../../../app/js/controller.js';
import { normalizeSong } from '../../../app/js/store.js';
import { FACTORY_SONGS } from '../../../app/js/presets.js';
import { captureScene, applyScene } from '../../../app/js/shared/scenes.js';
import { STEP_STARTS, STEPS_DEFAULT } from '../../../app/js/shared/step-pattern.js';
import { noteFxWord } from '../../../app/js/views/v6/perform-lib.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, tick } from './helpers.mjs';

const KEYS = ['steps', 'arpSwing', 'keyNote'];
const LINE = STEP_STARTS[4].steps;
const slot = (store, i = 0) => store.currentSong().patch.slots[i];

async function setup(native) {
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
  return { store, ctl, sent: () => engine.calls.filter((c) => c[0] === 'setParam').map((c) => [c[1], c[2]]) };
}

test('store: absent by default and at the default; a bad pattern is refused and changes nothing', () => {
  const s = makeStore();
  assert.deepEqual(KEYS.filter((k) => k in slot(s)), []);
  for (const [k, v, off] of [['steps', LINE, STEPS_DEFAULT], ['arpSwing', 0.4, 0], ['keyNote', true, false]]) {
    for (const gone of [off, null]) {
      s.set(`slots.0.${k}`, v);
      assert.equal(slot(s)[k], v);
      s.set(`slots.0.${k}`, gone);
      assert.equal(k in slot(s), false, `${k} ${gone}`);
    }
  }
  s.set('slots.0.steps', LINE);
  for (const bad of ['', 'x', LINE.slice(4), LINE.repeat(4), 7, true, [LINE]]) {
    assert.equal(s.set('slots.0.steps', bad), false, String(bad));
    assert.equal(slot(s).steps, LINE);
  }
  for (const f of FACTORY_SONGS) for (const x of f.patch.slots) assert.deepEqual(x ? KEYS.filter((k) => k in x) : [], []);
});

test('a song goes out and comes in with it; a hand-edited bad one comes in without', () => {
  const s = makeStore();
  s.set('slots.0.arp', 'steps');
  s.set('slots.0.steps', LINE);
  s.set('slots.1.keyNote', true);
  const out = JSON.parse(s.exportSong(s.currentSong().id));
  const song = out.song || (out.songs && out.songs[0]) || out;
  const again = normalizeSong(JSON.parse(JSON.stringify(song)), 'x');
  assert.deepEqual([again.patch.slots[0].arp, again.patch.slots[0].steps, again.patch.slots[1].keyNote],
    ['steps', LINE, true]);
  assert.deepEqual(normalizeSong(JSON.parse(JSON.stringify(again)), 'x'), again, 'idempotent');
  const bad = JSON.parse(JSON.stringify(song));
  bad.patch.slots[0].steps = 'a80'.repeat(5000);
  assert.equal('steps' in normalizeSong(bad, 'x').patch.slots[0], false);
});

test('the 2.0 core gets them, the web engine never does; a snapshot switches the pattern, not its steps', async () => {
  const { store, sent } = await setup(true);
  const edit = async (s) => {
    s.set('slots.0.arp', 'steps');
    s.set('slots.0.steps', LINE);
    s.set('slots.0.keyNote', true);
    await tick();
    s.set('slots.0.steps', null);
    await tick();
  };
  await edit(store);
  assert.deepEqual(sent().sort(), [['slots.0.arp', 'steps'], ['slots.0.keyNote', true], ['slots.0.steps', LINE],
    ['slots.0.steps', STEPS_DEFAULT]].sort());
  const web = await setup(false);
  await edit(web.store);
  assert.deepEqual(web.sent(), []);
  const on = captureScene(store.currentSong());
  assert.equal(on.slots[0].arp, 'steps');
  assert.equal('steps' in on.slots[0], false);
  store.set('slots.0.arp', 'off');
  assert.equal(applyScene(store.currentSong(), on).patch.slots[0].arp, 'steps');
});

test('the sign on Perform', () => {
  assert.deepEqual([{ arp: 'steps' }, { arp: 'steps', chord: 'open' }].map(noteFxWord), ['Steps', 'Chord + Steps']);
});
