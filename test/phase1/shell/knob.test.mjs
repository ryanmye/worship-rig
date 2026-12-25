// KNOB (2.13, D109): one knob per sound (slots.<i>.knob): the middle is the saved sound and nothing else goes out; what the
// engine is sent is the song's settings with the knob in them, whoever moves them; snapshots, MIDI Learn, older songs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MidiInput } from '../../../app/js/midi.js';
import { createController } from '../../../app/js/controller.js';
import { createKnob } from '../../../app/js/knob.js';
import { normalizeSong } from '../../../app/js/store.js';
import { FACTORY_SONGS } from '../../../app/js/presets.js';
import { captureScene, applyScene, mixOf } from '../../../app/js/shared/scenes.js';
import { isLearnablePath, learnLabel } from '../../../app/js/shared/learn.js';
import { KNOB_KINDS, knobKind, knobLevel, knobOf, knobRows, knobSlot, knobWord } from '../../../app/js/shared/one-knob.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, tick } from './helpers.mjs';

const LIST = JSON.parse(readFileSync(new URL('../../../native/contract/engine-api.json', import.meta.url), 'utf8')).instruments.list;
const metaOf = (ref) => LIST.find((x) => x.ref.type === ref.type && x.ref.id === ref.id) || null;
const slotWith = (type, id, more = {}) => ({ instrument: { type, id }, gain: 0.8, sends: { reverb: 0.25, delay: 0.1, chorus: 0 },
  params: {}, ...more });

async function setup() {
  const store = makeStore();
  const engine = fakeEngine();
  engine.maxSlots = 16;
  engine.noteSources = engine.noteSlots = true;
  engine.listInstruments = () => LIST;
  const midi = new MidiInput({ nav: null, warn: () => {} });
  midi.access = {};
  const ctl = createController({ store, engine, midi, recorder: null, doc: fakeDoc(), nav: null, win: new EventTarget(),
    rig: null, timers: fakeTimers(), now: () => 0 });
  await ctl.start();
  await tick();
  engine.calls.length = 0;
  const sent = () => {
    const out = engine.calls.filter((c) => c[0] === 'setParam').map((c) => [c[1], c[2]]);
    engine.calls.length = 0;
    return out;
  };
  return { store, engine, ctl, sent };
}

test('the field: absent in every song, absent at the middle and near it, -1..1 else', () => {
  const s = makeStore();
  const slot = () => s.currentSong().patch.slots[0];
  assert.equal('knob' in slot(), false);
  for (const f of FACTORY_SONGS) for (const x of f.patch.slots) assert.equal(!!x && 'knob' in x, false, f.id);
  s.set('slots.0.knob', 3);
  assert.equal(slot().knob, 1);
  s.set('slots.0.knob', 0);
  assert.equal('knob' in slot(), false);
  assert.deepEqual([knobOf(0.02), knobOf(-0.5), knobOf(9), knobOf('x'), knobOf(undefined)], [0, -0.5, 1, 0, 0]);
  const raw = JSON.parse(JSON.stringify(FACTORY_SONGS[0]));
  raw.patch.slots[0].knob = -0.4;
  assert.equal(normalizeSong(raw, 'x').patch.slots[0].knob, -0.4, 'a song file keeps it');
  s.set('slots.0.instrument', { type: 'organ', id: 'gospel' });
  s.set('slots.0.knob', 0.5);
  s.set('slots.0.instrument', { type: 'sampler', id: 'ep-rhodes' });
  assert.equal('knob' in slot(), false, 'another sound starts as it is');
});

test('every kind: at the middle the slot itself; to the right brighter, wider and more Room, to the left the other way', () => {
  const seen = new Set();
  for (const meta of LIST) {
    seen.add(knobKind(meta));
    const slot = slotWith(meta.ref.type, meta.ref.id, { width: 0.123456789, params: {} });
    assert.equal(knobSlot(slot, meta), slot);
    const [l, m, r] = [-1, 0, 1].map((k) => knobRows(slot, meta, k));
    assert.deepEqual([m.gain, m.width, m['sends.reverb']], [0.8, 0.123456789, 0.25], 'to the last digit');
    assert.ok(l['sends.reverb'] < 0.25 && r['sends.reverb'] > 0.25, meta.ref.id);
    assert.ok(l.width <= m.width + 1e-6 && r.width >= m.width - 1e-6, meta.ref.id);
    assert.equal(l['eq.b2.type'], 'highshelf');
    assert.ok(l['eq.b2.db'] < 0 && r['eq.b2.db'] > 0 && m['eq.b2.type'] === 'off', meta.ref.id);
    if (m['params.cutoff']) assert.ok(l['params.cutoff'] < m['params.cutoff'] && r['params.cutoff'] >= m['params.cutoff']);
    for (const k of [-1, -0.5, 0.5, 1]) assert.ok(Math.abs(knobLevel(meta, k)) < 7.5, meta.ref.id);
    assert.equal(knobLevel(meta, 0), 0);
  }
  assert.deepEqual([...seen, 'strings'].sort(), [...KNOB_KINDS].sort());
  assert.equal(knobKind(null), 'synth', 'a sound nobody knows');
});

test('how far the ends go: piano, electric piano and guitar a long way, without the hiss; an organ a little', () => {
  const ends = (type, id) => [-1, 1].map((k) => knobRows(slotWith(type, id), metaOf({ type, id }), k));
  for (const id of ['salamander-piano', 'ep-rhodes', 'clean-guitar']) {
    const [l, r] = ends('sampler', id);
    assert.ok(l['eq.b2.db'] <= -11 && l['params.tone'] < 0.5 && l.attack > 0.01 && l['sends.reverb'] < 0.1, id);
    assert.ok(r['eq.b2.db'] >= 9 && r['sends.reverb'] > 0.5, id);
    assert.deepEqual([r['eq.b3.type'], r['eq.b3.hz'], r['eq.b3.db']], ['highshelf', 8000, -5], `${id}: from 8 kHz on less`);
    assert.equal(l['eq.b3.type'], 'off');
  }
  const [l, r] = ends('organ', 'gospel');
  assert.deepEqual([l['eq.b2.db'], r['eq.b2.db'], l['params.drive'], r['params.drive']], [-2, 2, 0.25, 0.475]);
  const [p, q] = ends('synth', 'warm-pad'); // right the first time: as it was
  assert.deepEqual([p['eq.b2.db'], q['eq.b2.db'], q['eq.b3.type'], p.gain, q['params.cutoff']], [-2, 3, 'off', 1.0306, 3600]);
});

test('an EQ of one’s own stays: the knob takes a free band; with none free it moves the high shelf; an old EQ is kept', () => {
  const meta = metaOf({ type: 'sampler', id: 'salamander-piano' });
  const own = { b3: { on: true, type: 'peak', hz: 900, db: -4, q: 2 }, b2: { on: true, type: 'notch', hz: 300, db: 0, q: 3 } };
  const r = knobRows(slotWith('sampler', 'salamander-piano', { eq: own }), meta, 1);
  assert.deepEqual([r['eq.b3.db'], r['eq.b2.type'], r['eq.b4.type']], [-4, 'notch', 'highshelf']);
  const full = Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((k) => [`b${k}`, { on: true, type: k === 8 ? 'highshelf' : 'peak',
    hz: 200 * k, db: 1, q: 1 }]));
  assert.equal(knobRows(slotWith('sampler', 'salamander-piano', { eq: full }), meta, 1)['eq.b8.db'], 10.5);
  const old = knobRows(slotWith('sampler', 'salamander-piano', { eq: { high: 3 } }), meta, 0);
  assert.deepEqual([old['eq.b8.db'], old['eq.high']], [3, 0], 'the shelves of songs from before the bands');
});

test('turning it sends settings, never the knob; back in the middle the saved ones, exactly', async () => {
  const { store, sent } = await setup();
  store.set('slots.0.gain', 0.7);
  await tick();
  assert.deepEqual(sent(), [['slots.0.gain', 0.7]], 'untouched, everything passes as it is');
  store.set('slots.0.knob', -1);
  await tick();
  const left = Object.fromEntries(sent());
  assert.equal('slots.0.knob' in left, false);
  const slot = store.currentSong().patch.slots[0];
  const want = knobRows(slot, metaOf(slot.instrument), -1);
  assert.ok(left['slots.0.params.tone'] < 1 && left['slots.0.eq.b2.db'] < 0);
  assert.equal(left['slots.0.gain'], want.gain);
  assert.equal(store.currentSong().patch.slots[0].gain, 0.7, 'the song keeps its own');
  // a fader while it is turned: only the level goes out, with the knob in it
  store.set('slots.0.gain', 0.5);
  await tick();
  assert.deepEqual(sent(), [['slots.0.gain', knobRows({ ...slot, gain: 0.5 }, metaOf(slot.instrument), -1).gain]]);
  store.set('slots.0.octave', 1);
  await tick();
  assert.deepEqual(sent(), [['slots.0.octave', 1]], 'what it has no hand in');
  store.set('slots.0.knob', 0);
  await tick();
  const back = Object.fromEntries(sent());
  assert.equal(back['slots.0.gain'], 0.5);
  assert.equal(back['slots.0.params.tone'], 1);
  assert.equal(back['slots.0.eq.b2.type'], 'off');
  assert.equal(back['slots.0.sends.reverb'], store.currentSong().patch.slots[0].sends.reverb);
});

test('a song that has it is prepared with it, without the field, and goes on from there', async () => {
  const { store, engine, ctl, sent } = await setup();
  const id = store.addSong({ name: 'Turned', patch: { slots: [slotWith('organ', 'gospel', { knob: 1 }), slotWith('synth', 'warm-pad')] } });
  await ctl.selectSong(typeof id === 'string' ? id : id.id);
  const patch = engine.calls.filter((c) => c[0] === 'prepare').at(-1)[2];
  assert.equal('knob' in patch.slots[0], false);
  assert.ok(patch.slots[0].params.drive > 0.35 && patch.slots[0].eq.b2.db > 0);
  assert.equal(patch.slots[1].eq, store.currentSong().patch.slots[1].eq, 'its neighbour is untouched');
  sent();
  store.set('slots.0.sends.reverb', 0.5);
  await tick();
  const out = sent();
  assert.equal(out.length, 1);
  assert.ok(out[0][1] > 0.5);
});

test('snapshots hold where it stands and glide there; one from before leaves the song’s', async () => {
  const { store, ctl, sent } = await setup();
  const id = store.currentSong().id;
  const plain = captureScene(store.currentSong());
  store.set('slots.0.knob', 0.8);
  const turned = captureScene(store.currentSong());
  assert.deepEqual([plain.slots[0].knob, turned.slots[0].knob], [0, 0.8]);
  assert.equal('knob' in applyScene(store.currentSong(), plain).patch.slots[0], false);
  assert.equal(mixOf(store.currentSong())['slots.0.knob'], 0.8, 'moves in steps, like a send');
  const old = { ...plain, slots: plain.slots.map((e) => e && { gain: e.gain }) };
  assert.equal(applyScene(store.currentSong(), old).patch.slots[0].knob, 0.8);
  store.set(`songs.${id}.scenes`, [plain, turned]);
  await tick();
  sent();
  ctl.scenes.go(0);
  assert.equal(ctl.scenes.view(store.currentSong()).patch.slots[0].knob, undefined);
  assert.equal(ctl.scenes.take('slots.0.knob', -0.3), true, 'a turn goes on top of the snapshot');
  assert.equal(store.currentSong().patch.slots[0].knob, 0.8);
  assert.equal(ctl.scenes.view(store.currentSong()).patch.slots[0].knob, -0.3);
  assert.equal(sent().some(([p]) => p.endsWith('.knob')), false);
});

test('a pedal or a knob can have it, and it has words', () => {
  assert.equal(isLearnablePath('slots.3.knob'), true);
  assert.match(learnLabel('slots.0.knob'), /tone knob$/);
  const piano = metaOf({ type: 'sampler', id: 'salamander-piano' });
  assert.deepEqual([0, -0.2, -0.5, 1].map((v) => knobWord(v, piano)), ['As saved', 'A little darker', 'Darker', 'Much brighter']);
});

test('places without a song behind them, and settings before any commit, pass as they are', () => {
  const k = createKnob({ metaOf: () => { throw new Error('no list yet'); } });
  assert.equal(k.expand('slots.0.gain', 1), null);
  assert.equal(k.expand('fx.reverb.size', 1), null);
  assert.deepEqual(k.expand('slots.0.knob', 1), []);
  const patch = { slots: [slotWith('synth', 'x'), null] };
  assert.equal(k.patch(patch), patch);
  k.committed({ slots: [slotWith('synth', 'x', { knob: 0.5 }), null] });
  assert.equal(k.expand('slots.0.width', 0.8).length > 0, true);
  assert.equal(k.expand('slots.1.gain', 1), null);
});
