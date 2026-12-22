// NEXTSONG (D91): what stays ready round the playing song, Next from the first notes on, Back, the press that came twice,
// skipped songs, "Fade the pads across". Real store and controller, a fake engine that has first notes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController, PRESS_GUARD_MS, BACK_MS } from '../../../app/js/controller.js';
import { MidiInput } from '../../../app/js/midi.js';
import { blankSong } from '../../../app/js/presets.js';
import { defaultSlot } from '../../../app/js/shared/params.js';
import { createStore, memoryStorage, skipOf } from '../../../app/js/store.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, key, tick } from './helpers.mjs';

const settle = async () => {
  for (let i = 0; i < 40; i++) await tick();
};

/** N songs with a sampler of their own (`mb` MB each; the first notes a third) in one set. */
async function rig({ n = 6, mb = 300, capMB = 700, more = () => ({}) } = {}) {
  const store = makeStore();
  const ids = Array.from({ length: n }, (_, i) => {
    const s = blankSong({ name: `S${i}`, tempo: 70 + i, hearIn: i, playIn: i, ...more(i) });
    s.patch.slots = [defaultSlot(0, { type: 'sampler', id: `big${i}` }), defaultSlot(1, { type: 'synth', id: 'warm-pad' })];
    return store.addSong(s, { setlistId: null });
  });
  store.addSetlist('Set', ids, { select: true });
  store.selectSongId(ids[0], 0);
  const engine = fakeEngine();
  const of = (p) => p.slots[0].instrument.id;
  const have = new Map(); // sampler → 'first' | 'all'
  const took = (id, part) => have.set(id, part === 'first' && have.get(id) !== 'all' ? 'first' : 'all');
  engine.firstNotes = true;
  engine.firstNotesReady = (p) => have.has(of(p));
  engine.listInstruments = () => [{ ref: { type: 'synth', id: 'warm-pad' }, group: 'Synth Pads', name: 'Warm Pad' }];
  engine.registry = { samplers: new Map(ids.map((_, i) => [`big${i}`, { layers: [{ samples: [{ url: `big${i}` }] }] }])) };
  engine.cache = { entries: new Map(), failed: new Set(), has: (u) => have.get(u) === 'all' };
  const plain = engine.preload;
  engine.preload = (patches, o = {}) => {
    plain(patches, o);
    patches.forEach((p, i) => took(of(p), o.parts ? o.parts[i] : 'all'));
    return Promise.resolve();
  };
  const prep = engine.prepare;
  engine.prepare = (patch, o) => {
    const r = prep(patch);
    engine.calls[engine.calls.length - 1].push(o);
    took(of(patch), 'all');
    return r;
  };
  engine.estimatePreloadMB = async (patches, { parts } = {}) => {
    const by = new Map();
    patches.forEach((p, i) => by.set(of(p), Math.max(by.get(of(p)) || 0, parts && parts[i] === 'first' ? mb / 3 : mb)));
    return { mb: [...by.values()].reduce((a, b) => a + b, 0), exact: [...by.keys()].every((k) => have.has(k)), capMB };
  };
  const midi = new MidiInput({ nav: null, warn: () => {} });
  midi.access = {};
  const doc = fakeDoc();
  const timers = fakeTimers();
  const clock = { t: 100000 };
  const ctl = createController({ store, engine, midi, recorder: null, doc, nav: null, win: new EventTarget(), rig: null,
    timers, now: () => clock.t, locks: null });
  await ctl.start();
  await settle();
  const pins = () => {
    const last = engine.of('preload').filter((c) => c[2].pin === 'replace').at(-1);
    return last[1].map((p, i) => `${of(p).slice(3)}:${last[2].parts ? last[2].parts[i] : 'all'}`);
  };
  return { store, engine, midi, doc, timers, ctl, ids, clock, have, pins, at: () => store.currentIndex(),
    async go(what, ms = 5000) {
      clock.t += ms;
      const ok = await ctl.press(what);
      await settle();
      return ok;
    } };
}

test('what is kept ready: the song, the first notes of the next and the one before, then the whole next, within 600 MB',
  async () => {
    const r = await rig({ mb: 300 });
    assert.deepEqual(r.pins(), ['0:all', '1:all'], 'the first song: the whole next one (600 MB)');
    await r.go('next');
    await r.go('next');
    assert.equal(r.at(), 2);
    assert.deepEqual(r.pins(), ['2:all', '3:first', '1:first', '4:first'], 'both neighbours at once playable before one is whole');
    const s = await rig({ mb: 150 });
    await s.go('next');
    await s.go('next');
    assert.deepEqual(s.pins(), ['2:all', '3:all', '1:all', '4:first', '0:first'], 'then the farther ones');
    const big = await rig({ mb: 700 });
    assert.deepEqual(big.pins(), ['0:all'], 'a song over the budget plays alone, as before');
    const pad = await rig({ mb: 150, capMB: 320 });
    assert.deepEqual(pad.pins(), ['0:all', '1:first', '2:first'], 'the smaller cache of the iPad is not overfilled');
  });

test('Next asks for the first notes alone, and the sign is honest', async () => {
  const r = await rig({ mb: 700 });
  const t = r.ctl.goTarget();
  assert.equal(r.ctl.songState(t.id, t.index).load, 'cold', 'too big to be kept ready: it says so');
  r.engine.clear();
  await r.go('next');
  const pre = r.engine.of('preload')[0];
  assert.deepEqual(pre[2], { pin: 'none', parts: ['first'], now: true });
  const o = r.engine.of('prepare')[0].at(-1);
  assert.deepEqual(o, { first: true, carry: true });
  const s = await rig({ mb: 300 });
  await s.go('next');
  const u = s.ctl.goTarget();
  assert.deepEqual(s.ctl.songState(u.id, u.index), { state: 'ready', load: 'ready', cued: false, going: false, partial: true });
});

test('a press twice within a moment is one, whatever sends it; Prev is never held off; off when wanted', async () => {
  const r = await rig();
  await r.go('next');
  assert.equal(await r.go('next', PRESS_GUARD_MS - 100), false);
  assert.equal(r.at(), 1, 'the second press did nothing');
  await r.go('prev', 100);
  assert.equal(r.at(), 0, 'Prev at once');
  r.store.setMidiLearn('nextSong', { cc: 80, channel: null });
  for (const v of [127, 0, 127, 0]) {
    r.clock.t += 120;
    r.midi._inject([0xb0, 80, v]);
  }
  await settle();
  assert.equal(r.at(), 1, 'a foot switch that bounces');
  r.clock.t += 2000;
  key(r.doc, 'keydown', { code: 'ArrowRight' });
  r.clock.t += 200;
  await settle();
  key(r.doc, 'keydown', { code: 'ArrowRight' });
  await settle();
  assert.equal(r.at(), 2, 'a page turner that sends arrows');
  r.store.set('settings.pressGuard', false);
  assert.equal(r.store.get().settings.pressGuard, false);
  await r.go('next', 100);
  await r.go('next', 100);
  assert.equal(r.at(), 4, 'off: every press counts');
  r.store.set('settings.pressGuard', true);
  assert.equal('pressGuard' in r.store.get().settings, false, 'on is stored as absent');
});

test('Back: the place, the snapshot with its moves and the Revert snapshot, for 15 s; then Prev is Prev', async () => {
  const r = await rig();
  const { ctl, store, ids } = r;
  await r.go('next');
  store.set(`songs.${ids[1]}.patch.slots.0.gain`, 0.3);
  await settle();
  ctl.scenes.save(0);
  ctl.scenes.go(0);
  ctl.scenes.adjust('slots.0.gain', 0.55);
  // a wrong jump: the last song instead of the next
  ctl.cueSong(ids[5], { index: 5 });
  await r.go('go');
  assert.equal(r.at(), 5);
  assert.deepEqual(ctl.status.back, { id: ids[1], index: 1 });
  assert.ok(r.pins().some((p) => p.startsWith('1:')), 'the song one came from stays loaded');
  await r.go('prev', 300);
  assert.equal(r.at(), 1, 'where one was, not the song before the last');
  assert.equal(ctl.scenes.state().n, 0, 'the snapshot plays again');
  assert.equal(ctl.scenes.view(store.getSong(ids[1])).patch.slots[0].gain, 0.55, 'with the move made on it');
  assert.equal(ctl.status.back, null);
  assert.equal(ctl.revertSong(), true, 'Revert still goes to the song as it was before the edit');
  assert.notEqual(store.getSong(ids[1]).patch.slots[0].gain, 0.3);
  // too late
  ctl.cueSong(ids[4], { index: 4 });
  await r.go('go');
  await r.go('prev', BACK_MS + 1);
  assert.equal(r.at(), 3);
});

test('a skipped song is passed over by Next, Prev, the cue and the loading; it stays with its song in every edit', async () => {
  const r = await rig({ mb: 150 });
  const { store, ctl, ids } = r;
  const sl = () => store.currentSetlist();
  assert.equal(store.setSkip(sl().id, 1, true), true);
  await settle();
  assert.deepEqual(ctl.goTarget(), { id: ids[2], index: 2, cued: false });
  await r.go('next');
  assert.equal(r.at(), 2);
  assert.equal(r.pins().some((p) => p.startsWith('1:')), false, 'not kept ready');
  await r.go('prev', BACK_MS + 1);
  assert.equal(r.at(), 0);
  ctl.cueNext();
  assert.equal(ctl.status.cue.index, 2);
  ctl.clearCue();
  store.moveSong(sl().id, 1, 3);
  assert.deepEqual([sl().skip, sl().songIds[3]], [[3], ids[1]], 'moved');
  store.addToSetlist(sl().id, ids[0], 0);
  assert.deepEqual(sl().skip, [4], 'a song added before it');
  store.removeFromSetlist(sl().id, 2);
  assert.deepEqual(sl().skip, [3], 'one before it removed');
  store.deleteSong(ids[0]); // two places
  assert.deepEqual(sl().skip.map((i) => sl().songIds[i]), [ids[1]], 'a song deleted everywhere');
  store.setSkip(sl().id, sl().songIds.indexOf(ids[1]), false);
  assert.equal('skip' in sl(), false, 'none = absent');
  // a file with a song that is gone, and rubbish
  const lib = JSON.parse(store.exportJSON());
  const f = lib.setlists[sl().id];
  f.songIds = ['gone', ...f.songIds];
  f.skip = [0, 2, 'x', 99];
  f.padFade = 'long';
  const other = createStore({ storage: memoryStorage(), requestIdle: null, warn: () => {}, autoFlush: false });
  other.importJSON(JSON.stringify(lib), { replace: true });
  const got = other.get().setlists[sl().id];
  assert.deepEqual([got.skip, 'padFade' in got], [[1], false]);
  assert.deepEqual(skipOf({ songIds: ['a'], skip: [0, 3] }), [0]);
});

test('the drone goes over with its level; "Fade the pads across" sets its time and the old pads’ release', async () => {
  const drone = { mode: 'synth', gain: 0.8, fade: 3, brightness: 0.5, movement: 0.3, width: 0.7, chordFollow: false,
    continueAcrossSongs: true, minorUsesRelativeMajorFile: true };
  const r = await rig({ more: (i) => ({ drone: { ...drone, gain: i % 2 ? 0.4 : 0.8 } }) });
  r.engine.clear();
  await r.go('next');
  assert.equal(r.engine.of('drone.configure')[0][1].gain, 0.8, 'no jump: the level it has');
  assert.deepEqual(r.engine.of('setParam').filter((c) => c[1].startsWith('drone.')), [['setParam', 'drone.gain', 0.4, { glide: 3 }]]);
  r.store.set(`setlists.${r.store.currentSetlist().id}.padFade`, 8);
  r.engine.clear();
  await r.go('next');
  assert.deepEqual(r.engine.of('drone.setKey')[0][2], { minor: false, fade: 8 });
  assert.equal(r.engine.of('drone.configure')[0][1].fade, 8);
  assert.deepEqual(r.engine.of('setParam').filter((c) => c[1].startsWith('drone.')),
    [['setParam', 'drone.gain', 0.8, { glide: 8 }], ['setParam', 'drone.fade', 3]], 'then the song’s own fade again');
  assert.deepEqual(r.engine.of('prepare')[0].at(-1), { first: true, carry: true, padFade: 8, pads: [1] });
});
