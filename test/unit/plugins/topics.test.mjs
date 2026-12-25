// Lane PL7: an integration's state (rig.get / rig.subscribe → state.<topic>). shared/plugin-topics.js builds each
// topic from remote-host's feed (a phone's view), and plugin-actions.js's `state()` answers Swift and pushes watched
// topics' changes. Swift (RigPluginSession) gates the permission and the rates; these tests cover the page's half.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TOPICS, VALUE_MAX_BYTES, applyFeed, createMirror, topicValue, topicsFor, utf8Bytes,
} from '../../../app/js/shared/plugin-topics.js';
import { createPluginActions } from '../../../app/js/plugin-actions.js';
import { createController } from '../../../app/js/controller.js';
import { MidiInput } from '../../../app/js/midi.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc } from '../../phase1/shell/helpers.mjs';

const lib = (over = {}) => ({
  songs: {
    a: { name: 'Amazing', hearIn: 2, playIn: 0, minor: false, tempo: 72, timeSig: '3/4', notes: 'secret notes',
      chart: { text: 'D G A', format: 'chordpro', key: 'D' } },
    b: { name: 'Blessed', hearIn: 9, playIn: 9, minor: true, tempo: 120, timeSig: '4/4' },
  },
  songOrder: ['a', 'b'],
  setlists: { s1: { name: 'Sunday', songIds: ['b', 'a', 'gone'] } },
  settings: { currentSongId: 'a', currentSetlistId: 's1', setlistIndex: 1, performLock: false },
  ...over,
});
const snap = (l, seq = 1) => JSON.stringify({ t: 'snap', seq, epoch: 'e', lib: l, inst: {}, ctl: null });

test('TOPICS is permissions.md `read` for integrations', () => {
  assert.deepEqual([...TOPICS], ['song', 'setlist', 'snapshot', 'transport', 'lock', 'library.index',
    'library.charts']);
});

test('topic values: fixed fields only (an allowlist), from a snap and a ctl', () => {
  const m = createMirror();
  assert.equal(topicValue('song', m), null, 'no library yet');
  assert.equal(applyFeed(m, snap(lib())), 'snap');
  assert.deepEqual(topicValue('song', m), { id: 'a', name: 'Amazing', key: 'D', tempo: 72, playKey: 'C',
    timeSig: '3/4', index: 1, cued: null, places: [] });
  assert.deepEqual(topicValue('setlist', m), { id: 's1', name: 'Sunday', index: 1, more: false,
    songs: [{ id: 'b', name: 'Blessed', key: 'Am', tempo: 120 }, { id: 'a', name: 'Amazing', key: 'D', tempo: 72 }] });
  assert.deepEqual(topicValue('library.index', m), { more: false, songs: [
    { id: 'a', name: 'Amazing', key: 'D', tempo: 72 }, { id: 'b', name: 'Blessed', key: 'Am', tempo: 120 }] });
  assert.deepEqual(topicValue('library.charts', m), { id: 'a', name: 'Amazing', truncated: false,
    chart: { text: 'D G A', format: 'chordpro', key: 'D' } });
  assert.equal(topicValue('snapshot', m), null, 'no ctl yet');
  assert.equal(applyFeed(m, JSON.stringify({ t: 'ctl', locked: true, scenes: { id: 'a', n: 2, count: 4 },
    status: { click: { on: true, counting: false, available: true, extra: 'x' } }, goTarget: { id: 'b', cued: true },
    secret: 1 })), 'ctl');
  assert.deepEqual(topicValue('snapshot', m), { songId: 'a', n: 2, count: 4 });
  assert.deepEqual(topicValue('transport', m), { click: { on: true, counting: false, available: true }, tempo: 72,
    timeSig: '3/4' });
  assert.deepEqual(topicValue('lock', m), { locked: true });
  assert.equal(topicValue('song', m).cued, 'b');
  // nothing else of the library leaks: notes, settings, ids of other things
  for (const t of TOPICS) assert.ok(!JSON.stringify(topicValue(t, m)).includes('secret'), t);
  assert.equal(topicValue('nope', m), undefined);
});

test('PLAYNOTES: song.places lists the filled places with the stage name, a kind word and the mute', async () => {
  const { kindOf, INSTRUMENT_KINDS } = await import('../../../app/js/shared/instrument-names.js');
  const slots = [
    { instrument: { type: 'sampler', id: 'grand' }, gain: 1 },
    null,
    { instrument: { type: 'synth', id: 'warm-pad' }, gain: 0, gainBeforeMute: 0.8 },
    { instrument: { type: 'synth', id: 'drone' }, gain: 1 },
    { instrument: { type: 'sampler', id: 'user:my-bells' }, gain: 1, muted: false },
    { gain: 1 }, // no instrument: empty
  ];
  const inst = [
    { ref: { type: 'sampler', id: 'grand' }, name: 'Grand Piano (Salamander)', group: 'Piano', secret: 'x' },
    { ref: { type: 'synth', id: 'warm-pad' }, name: 'Warm Pad', group: 'Synth Pads' },
    { ref: { type: 'synth', id: 'drone' }, name: 'Drone Oscillator', group: 'Synth Pads' },
    { ref: { type: 'sampler', id: 'user:my-bells' }, name: 'My Bells (CC0)', category: 'mallet' },
  ];
  const l = lib();
  l.songs.a.patch = { slots };
  const m = createMirror();
  applyFeed(m, JSON.stringify({ t: 'snap', seq: 1, epoch: 'e', lib: l, inst, ctl: null }));
  assert.deepEqual(topicValue('song', m).places, [
    { place: 0, name: 'Grand Piano', kind: 'piano', group: 'Piano', muted: false },
    { place: 2, name: 'Warm Pad', kind: 'pad', group: 'Synth Pads', muted: true },
    { place: 3, name: 'Sub Drone', kind: 'drone', group: 'Synth Pads', muted: false },
    { place: 4, name: 'My Bells (CC0)', kind: 'bells', group: '', muted: false }, // a user name is kept whole
  ]);
  assert.ok(!JSON.stringify(topicValue('song', m)).includes('secret'));
  // a patch that changes a place's sound changes the topic; a sound the list doesn't know reads as its id
  assert.equal(applyFeed(m, JSON.stringify({ t: 'patch', seq: 2,
    set: [['songs.a.patch.slots.1', { instrument: { type: 'synth', id: 'glass-keys' }, gain: 1 }]] })), 'patch');
  assert.deepEqual(topicValue('song', m).places[1], { place: 1, name: 'Glass Keys', kind: 'other', group: '',
    muted: false });
  for (const [it, k] of [[{ group: 'Electric Piano' }, 'keys'], [{ group: 'Organ' }, 'organ'],
    [{ group: 'Synth Keys' }, 'synth'], [{ group: 'Mallets & Bells' }, 'bells'], [{ category: 'pluck' }, 'guitar'],
    [null, 'other']]) {
    assert.equal(kindOf(it), k);
    assert.ok(INSTRUMENT_KINDS.includes(k));
  }
});

test('a name cut at 200 units never ends in half a surrogate pair (pl7-security-midway S7)', () => {
  const m = createMirror();
  const name = `${'a'.repeat(199)}😀 more`; // the emoji's two units are 199 and 200
  applyFeed(m, snap(lib({ songs: { a: { name, hearIn: 0, tempo: 90 } }, songOrder: ['a'] })));
  for (const t of ['song', 'library.index']) {
    const v = JSON.stringify(topicValue(t, m));
    assert.doesNotThrow(() => encodeURIComponent(v), `${t}: a lone surrogate (Swift can't encode it)`);
  }
  assert.equal(topicValue('song', m).name, 'a'.repeat(199));
  assert.equal(topicValue('song', m).name.length, 199);
});

test('patches in order apply; a gap asks for a new snap; a hostile path changes nothing', () => {
  const m = createMirror();
  applyFeed(m, snap(lib(), 5));
  assert.equal(applyFeed(m, JSON.stringify({ t: 'patch', seq: 6, set: [['settings.currentSongId', 'b']], del: [] })),
    'patch');
  assert.equal(topicValue('song', m).name, 'Blessed');
  assert.equal(applyFeed(m, JSON.stringify({ t: 'patch', seq: 8, set: [['songs.b.name', 'X']] })), 'gap');
  assert.equal(topicValue('song', m).name, 'Blessed', 'a patch out of order is not applied');
  const p = JSON.stringify({ t: 'patch', seq: 7, set: [['__proto__.polluted', 1], ['songs.constructor.x', 1],
    ['songs.b.prototype', 1], ['', 1], ['songs..x', 1]], del: ['__proto__.toString'] });
  assert.equal(applyFeed(m, p), 'patch');
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.toString.call([]), '[object Array]');
  assert.equal(Object.hasOwn(m.lib.songs.b, 'prototype'), false);
  assert.equal(applyFeed(m, '{not json'), null);
  assert.equal(applyFeed(m, JSON.stringify([1])), null);
  assert.deepEqual(topicsFor('ctl'), ['song', 'snapshot', 'transport', 'lock']);
  assert.deepEqual(topicsFor('patch'), [...TOPICS]);
});

test('every topic fits one 64 KiB event: big lists say `more`, a long chart is cut whole characters', () => {
  const songs = {};
  const order = [];
  for (let i = 0; i < 3000; i++) {
    songs[`s${i}`] = { name: `Song ${i} ${'é'.repeat(40)}`, hearIn: 0, tempo: 100 };
    order.push(`s${i}`);
  }
  songs.s0.chart = { text: '😀'.repeat(40000), format: 'plain' };
  const m = createMirror();
  applyFeed(m, snap(lib({ songs, songOrder: order, setlists: { s1: { name: 'Big', songIds: order } },
    settings: { currentSongId: 's0', currentSetlistId: 's1', setlistIndex: 0 } })));
  for (const t of TOPICS) {
    const v = topicValue(t, m);
    const n = utf8Bytes(JSON.stringify({ v: 1, t: 'event', name: `state.${t}`, data: v }));
    assert.ok(n <= 64 * 1024, `${t}: ${n} bytes`);
  }
  assert.equal(topicValue('library.index', m).more, true);
  assert.equal(topicValue('setlist', m).more, true);
  const c = topicValue('library.charts', m);
  assert.equal(c.truncated, true);
  assert.ok(utf8Bytes(JSON.stringify(c)) <= VALUE_MAX_BYTES);
  assert.ok(!/[\ud800-\udbff]$/.test(c.chart.text), 'no half surrogate pair at the cut');
  assert.equal(utf8Bytes('a€😀'), 1 + 3 + 4);
});

async function rig() {
  const store = makeStore();
  const midi = new MidiInput({ nav: null, warn: () => {} });
  midi.access = {};
  const engine = fakeEngine();
  const controller = createController({ store, engine, midi, recorder: null, doc: fakeDoc(), nav: null,
    win: new EventTarget(), rig: null, timers: fakeTimers(), now: () => 0 });
  await controller.start();
  const pending = [];
  const timers = {
    setTimeout: (fn, ms) => (pending.push({ fn, ms }), pending.length),
    clearTimeout: (i) => { if (pending[i - 1]) pending[i - 1].fn = null; },
  };
  const events = [];
  const pa = createPluginActions({ store, controller, engine, toast: () => {}, timers, idleMs: 1000,
    emit: (topic, value) => events.push({ topic, value }) });
  return { store, controller, pa, pending, events, engine };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('plugin-actions state(): get checks Swift\'s stamp, and reads remote-host\'s feed', async () => {
  const { store, pa } = await rig();
  const cur = store.currentSong();
  const r = await pa.state({ read: ['song'] }, { op: 'get', what: 'song' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.value.name, cur.name);
  assert.equal(r.value.id, store.get().settings.currentSongId);
  assert.deepEqual(await pa.state({ read: ['song'] }, { op: 'get', what: 'lock' }), { ok: false,
    error: 'no-permission' });
  assert.deepEqual(await pa.state({}, { op: 'get', what: 'song' }), { ok: false, error: 'no-permission' });
  assert.deepEqual(await pa.state({ read: ['x'] }, { op: 'get', what: 'x' }), { ok: false, error: 'invalid' });
  assert.deepEqual(await pa.state({ read: ['song'] }, { op: 'nope' }), { ok: false, error: 'invalid' });
  assert.deepEqual(await pa.state(null, { op: 'get', what: 'song' }), { ok: false, error: 'invalid' });
  const idx = await pa.state({ read: ['library.index'] }, { op: 'get', what: 'library.index' });
  for (const s of idx.value.songs) assert.deepEqual(Object.keys(s).sort(), ['id', 'key', 'name', 'tempo']);
  pa.dispose();
});

test('USERKIND: My Samples have the kind their pack says, in `group` or in `category`; without either `other`', () => {
  const kinds = [[{ group: 'Box / Pads' }, 'pad'], [{ group: 'Box / Pianos' }, 'piano'], [{ group: 'Strings' }, 'strings'],
    [{ group: 'My Samples', category: 'pad' }, 'pad'], [{ group: 'My Samples', category: 'ep' }, 'keys'],
    [{ group: 'My Samples', category: 'sustain' }, 'other'], [{ group: 'My Samples' }, 'other']];
  const inst = kinds.map(([x], i) => ({ ref: { type: 'sampler', id: `user:s${i}` }, name: `Sound ${i}`, ...x }));
  const l = lib();
  l.songs.a.patch = { slots: inst.map((x) => ({ instrument: x.ref, gain: 1 })) };
  const m = createMirror();
  applyFeed(m, JSON.stringify({ t: 'snap', seq: 1, epoch: 'e', lib: l, inst, ctl: null }));
  assert.deepEqual(topicValue('song', m).places.map((p) => p.kind), kinds.map(([, k]) => k));
});

test('INSTLIST: the list of sounds complete after the plugin started: its places get their names, once, and only when they differ', async () => {
  const { store, controller, pa, events, engine, pending } = await rig();
  const id = store.get().settings.currentSongId;
  const ref = { type: 'sampler', id: 'user:choir-box' };
  store.set(`songs.${id}.patch.slots.0.instrument`, ref);
  const due = () => {
    for (const p of pending.filter((x) => x.fn && x.ms < 1000)) {
      const { fn } = p;
      p.fn = null;
      fn();
    }
  };
  let list = [];
  let asked = 0;
  engine.listInstruments = () => {
    asked += 1;
    return list;
  };
  const name = (v) => v.places.find((p) => p.place === 0).name;
  const w = await pa.state({}, { op: 'watch', topics: ['song', 'setlist'] });
  assert.notEqual(name(w.values.song), 'Evening Choir');
  await wait(400);
  due();
  events.length = 0;
  list = [{ ref, name: 'Evening Choir', group: 'Choir' }];
  for (let i = 0; i < 3; i++) engine.dispatchEvent(new CustomEvent('instruments', { detail: { count: 1 } }));
  await wait(400);
  due();
  assert.deepEqual(events.map((e) => [e.topic, name(e.value)]), [['song', 'Evening Choir']]);
  const got = await pa.state({ read: ['song'] }, { op: 'get', what: 'song' });
  assert.equal(name(got.value), 'Evening Choir');
  events.length = 0;
  engine.dispatchEvent(new CustomEvent('instruments', { detail: { count: 1 } })); // the same list again
  await wait(400);
  due();
  assert.deepEqual(events, []);
  list = [{ ref, name: 'Morning Choir', group: 'Choir' }];
  controller.dispatchEvent(new CustomEvent('user-samples', { detail: {} })); // a Rescan
  await wait(400);
  due();
  assert.deepEqual(events.map((e) => name(e.value)), ['Morning Choir']);
  pa.dispose();
  const n = asked;
  engine.dispatchEvent(new CustomEvent('instruments', { detail: { count: 1 } }));
  due();
  assert.equal(asked, n, 'nothing after dispose');
});

test('plugin-actions state(): watched topics push their changes once each; unwatched ones never', async () => {
  const { store, pa, pending, events } = await rig();
  const w = await pa.state({}, { op: 'watch', topics: ['song', 'lock', 'bogus'] });
  assert.equal(w.ok, true);
  assert.deepEqual(Object.keys(w.values).sort(), ['lock', 'song']);
  assert.deepEqual(pa.watched.sort(), ['lock', 'song']);
  const ids = store.get().songOrder;
  const other = ids.find((id) => id !== store.get().settings.currentSongId);
  store.set('settings.currentSongId', other);
  await wait(150); // remote-host coalesces patches (PATCH_MIN_MS 50)
  const songs = events.filter((e) => e.topic === 'song');
  assert.equal(songs.length, 1, JSON.stringify(events));
  assert.equal(songs[0].value.id, other);
  assert.ok(!events.some((e) => e.topic === 'setlist' || e.topic === 'library.index'), 'unwatched: nothing');
  store.set('settings.performLock', true);
  await wait(150);
  const locks = events.filter((e) => e.topic === 'lock');
  assert.ok(locks.length >= 1 && locks.at(-1).value.locked === true, JSON.stringify(locks));
  // the idle timer keeps the instance while topics are watched
  for (const p of pending.splice(0)) p.fn?.();
  assert.equal(pa.live, true, 'kept while watched');
  // an unwatch: no more events, and the idle timer may end it
  assert.deepEqual(await pa.state({}, { op: 'watch', topics: [] }), { ok: true, values: {} });
  const n = events.length;
  store.set('settings.performLock', false);
  await wait(150);
  assert.equal(events.length, n, 'nothing once unwatched');
  for (const p of pending.splice(0)) p.fn?.();
  assert.equal(pa.live, false, 'disposed when idle and unwatched');
  pa.dispose();
});
