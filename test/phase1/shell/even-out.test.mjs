// LEVELS (2.13, D112): "Even out this set": what is suggested, that nothing is written before Apply, one Undo, and that playing
// stops the measuring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MidiInput } from '../../../app/js/midi.js';
import { createController } from '../../../app/js/controller.js';
import { createEvenOut } from '../../../app/js/even-out.js';
import { PHRASE, propose, sayRow, CEILING, MOST } from '../../../app/js/shared/even-out.js';
import { gainToDb } from '../../../app/js/shared/params.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, tick } from './helpers.mjs';

test('the middle of the set is what they go to; close ones stay; at most 6 dB, and never into the ceiling', () => {
  const s = (id, lufs, peak = -20, volume = 0.5) => ({ id, lufs, peak, volume });
  const p = propose([s('a', -19), s('b', -18.4), s('loud', -14), s('quiet', -22.5), s('far', -30), s('spiky', -23, -5),
    { id: 'none', volume: 0.5 }]);
  assert.equal(p.target, -20.75);
  assert.equal(p.spread, 16);
  const by = Object.fromEntries(p.rows.map((r) => [r.id, r.by]));
  assert.deepEqual(by, { a: -1.7, b: -2.4, loud: -6, quiet: 1.8, far: 6, spiky: 2.3, none: 0 });
  assert.equal(MOST, 6);
  const close = propose([s('a', -19), s('b', -19.6), s('c', -20.4)]);
  assert.deepEqual(close.rows.map((r) => r.by), [0, 0, 0]);
  const tight = propose([s('a', -18), s('b', -18), s('c', -22, -3)]).rows[2];
  assert.deepEqual([tight.by, tight.short], [1, true], `its peaks stop at ${CEILING}`);
  const full = propose([s('a', -18), s('b', -18), s('c', -22, -2)]).rows[2];
  assert.deepEqual([full.by, full.short], [0, true]);
  assert.deepEqual([p.rows[2], p.rows[6], full, close.rows[0]].map(sayRow),
    ['6.0 dB quieter', 'not measured', 'quiet, but it can’t go further', 'fine as it is']);
  const top = propose([s('a', -18), s('b', -18), s('c', -24, -20, 1.6)]).rows[2];
  assert.ok(top.to <= 2 && Math.abs(gainToDb(top.to / 1.6) - top.by) < 0.06, 'what the level can take');
  assert.deepEqual(propose([]).rows, []);
});

test('the phrase: every part of a split song has something to play, and it ends', () => {
  const notes = PHRASE.notes.map((n) => n[1]);
  assert.ok(Math.min(...notes) < 36 && Math.max(...notes) >= 74 && notes.length <= 256);
  assert.ok(PHRASE.notes.every(([at, , len, v]) => at + len <= PHRASE.seconds && v > 0 && v < 100));
  assert.equal(PHRASE.pedal.at(-1)[1], 0);
});

async function setup(loud) {
  const store = makeStore();
  const engine = fakeEngine();
  engine.maxSlots = 16;
  engine.measuresLoudness = true;
  const asked = [];
  let hold = null;
  engine.songLoudness = async (patch, phrase) => {
    asked.push([patch, phrase]);
    if (hold) await hold;
    return loud(patch, asked.length);
  };
  engine.stopLoudness = () => engine.calls.push(['stopLoudness']);
  const midi = new MidiInput({ nav: null, warn: () => {} });
  midi.access = {};
  const ctl = createController({ store, engine, midi, recorder: null, doc: fakeDoc(), nav: null, win: new EventTarget(),
    rig: null, timers: fakeTimers(), now: () => 0 });
  await ctl.start();
  await tick();
  const ids = store.get().songOrder.slice(0, 3);
  const set = store.addSetlist('Sunday', [ids[0], ids[1], ids[0], ids[2]]);
  const even = createEvenOut({ store, controller: ctl });
  return { store, engine, ctl, set, ids, even, asked, wait: (p) => { hold = p; } };
}
const vol = (store, id) => store.getSong(id).patch.fx.master.volume;

test('a run: each song once, nothing written before Apply, one by one or all, and one Undo', async () => {
  const lufs = [-18, -14, -22];
  const { store, ids, even, set, asked } = await setup((_p, n) => ({ lufs: lufs[n - 1], peak: -12 }));
  const was = ids.map((id) => vol(store, id));
  const before = JSON.stringify(store.get().songs);
  const run = even.run(set, () => {});
  await run.go();
  assert.equal(asked.length, 3, 'the song that comes twice once');
  assert.deepEqual(asked[0][1].notes, PHRASE.notes);
  assert.deepEqual([asked[0][0].halfMemory, asked[0][0].slots[0].reach], [true, [31, 74]], 'only the samples it needs');
  assert.equal('reach' in store.getSong(ids[0]).patch.slots[0], false);
  assert.equal(run.done, true);
  assert.equal(JSON.stringify(store.get().songs), before, 'nothing before Apply');
  assert.deepEqual(run.plan().rows.map((r) => r.by), [0, -4, 4]);
  assert.equal(run.apply([ids[2]]), 1);
  assert.ok(Math.abs(gainToDb(vol(store, ids[2]) / was[2]) - 4) < 1e-6);
  assert.equal(vol(store, ids[1]), was[1]);
  assert.equal(run.apply(), 1, 'the rest');
  assert.equal(run.undo(), 2);
  assert.deepEqual(ids.map((id) => vol(store, id)), was);
  // a level somebody moved since stays theirs, both ways
  run.apply();
  store.set(`songs.${ids[1]}.patch.fx.master.volume`, 0.123);
  assert.equal(run.undo(), 1);
  assert.equal(vol(store, ids[1]), 0.123);
  store.set('settings.performLock', true);
  assert.equal(run.apply(), 0, 'nothing under Lock');
});

test('playing stops it, and it goes on where it was; not while something is held', async () => {
  const x = await setup((_p, n) => ({ lufs: -18 - n, peak: -12 }));
  let go = null;
  const said = [];
  const run = x.even.run(x.set, () => said.push(run.stopped || run.measuring));
  x.wait(new Promise((r) => { go = r; }));
  const p = run.go();
  assert.equal(run.measuring, x.ids[0]);
  x.engine.dispatchEvent(new CustomEvent('notes', { detail: { held: new Set([60]) } }));
  assert.equal(run.stopped, 'played');
  assert.equal(x.engine.of('stopLoudness').length, 1);
  go();
  await p;
  assert.equal(run.done, false);
  assert.equal(run.songs[0].lufs, undefined, 'an answer that comes late isn’t taken');
  x.wait(null);
  await run.go();
  assert.equal(run.done, true);
  x.ctl.perform.noteOn(60, 90);
  const again = x.even.run(x.set, () => {});
  await again.go();
  assert.equal(again.stopped, 'busy');
});

test('songs that can’t be measured say so; a failure can be tried again; an engine without it has none', async () => {
  let fail = true;
  const x = await setup((_p, n) => {
    if (n === 2 && fail) throw new Error('no');
    return n === 1 ? {} : { lufs: -20, peak: -12 };
  });
  x.store.set(`songs.${x.ids[2]}.patch.slots.0.instrument`, { type: 'au', id: 'aumu:abcd:efgh', name: 'X' });
  const run = x.even.run(x.set, () => {});
  const warnings = console.warn;
  console.warn = () => {};
  await run.go();
  console.warn = warnings;
  assert.equal(run.stopped, 'failed');
  assert.equal(run.songs[0].silent, 'nothing');
  fail = false;
  await run.go();
  assert.equal(run.done, true);
  assert.equal(x.ctl.canMeasureLoudness(), true);
  x.engine.measuresLoudness = false;
  assert.equal(x.ctl.canMeasureLoudness(), false);
  assert.equal(await x.ctl.songLoudness(x.ids[0]), null);
});
