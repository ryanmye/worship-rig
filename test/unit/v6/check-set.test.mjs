// CHECK (D111): what "Ready for Sunday?" finds (shared/check-set.js), how it says it, and the facts from a real store
// (check-set.js) with a pretend engine and Mac.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blankSong } from '../../../app/js/presets.js';
import { createStore, memoryStorage } from '../../../app/js/store.js';
import { defaultSlot } from '../../../app/js/shared/params.js';
import { checkSet, wordsOf, someOf, forPhone, FIXES } from '../../../app/js/shared/check-set.js';
import { shapeReturn } from '../../../app/js/shared/remote-ops.js';
import { createCheckSet } from '../../../app/js/check-set.js';
import { audioLamp, midiLamp, readyLamp } from '../../../app/js/lamps.js';

const PIANO = { type: 'sampler', id: 'salamander-piano' };
const PAD = { type: 'synth', id: 'warm-pad' };
/** A store with a set of songs, an engine that has two sounds, a Mac in good health. */
function rig() {
  const store = createStore({ storage: memoryStorage(), warn: () => {}, seed: false });
  const add = (name, x = {}) => {
    const s = blankSong({ name, tempo: 72, ...x });
    s.patch.slots = [defaultSlot(0, PIANO), defaultSlot(1, PAD)];
    return store.addSong(s, { setlistId: null });
  };
  const ids = ['A', 'B', 'C'].map((n) => add(n));
  const set = store.addSetlist('Sunday', ids, { select: true });
  store.selectSongId(ids[0], 0);
  const midi = new EventTarget();
  const mac = { shell: 'native', readiness: async () => mac.says, says: { lowPower: false, freeBytes: 5e10, muted: false } };
  const status = { audio: 'running', instance: 'primary', library: {}, midi: { available: true, connected: true, keyboard: true, inputs: [] }, memory: {}, ready: true };
  const engine = { listInstruments: () => [{ ref: PIANO, name: 'Grand Piano' }, { ref: PAD, name: 'Warm Pad' }], drone: { files: new Map() }, ctx: { state: 'running' } };
  const controller = { status, songReady: () => true, midiOutRouting: () => ({ available: true, ports: [] }) };
  const c = createCheckSet({ store, controller, engine, midi, rig: mac, nav: null });
  const ev = (type, detail) => midi.dispatchEvent(new CustomEvent(type, { detail }));
  const found = async () => (await c.check()).list.map((x) => `${x.level} ${x.id}`);
  const slot = (id, i, k, v) => store.set(`songs.${id}.patch.slots.${i}.${k}`, v);
  return { store, ids, set, add, midi, mac, status, engine, controller, c, ev, found, slot };
}

test('nothing wrong: nothing said', async () => {
  const r = rig();
  const x = await r.c.check();
  assert.deepEqual([x.ok, x.list, x.songs], [true, [], 3]);
});

test('worst first: what silences the service before what is good to know', async () => {
  const r = rig();
  r.slot(r.ids[1], 0, 'instrument', { type: 'sampler', id: 'user:big-grand' });
  r.status.audio = 'stalled';
  r.status.midi.connected = r.status.midi.keyboard = false;
  r.mac.says = { lowPower: true, freeBytes: 2e9, muted: true, battery: { percent: 64 } };
  r.slot(r.ids[2], 1, 'arp', 'up');
  r.store.set(`songs.${r.ids[2]}.tempo`, null);
  assert.deepEqual(await r.found(), ['bad stopped', 'bad muted', 'bad no-keyboard', 'bad missing', 'look tempo', 'look battery', 'look low-power', 'look disk']);
  const { list } = await r.c.check();
  assert.deepEqual(list[3], { id: 'missing', level: 'bad', songs: [r.ids[1]], names: ['Big Grand'], fix: 'sounds' });
});

test('a missing sound counts where it would be heard: on, or on in a snapshot', async () => {
  const r = rig();
  r.slot(r.ids[0], 0, 'instrument', { type: 'sampler', id: 'user:gone' });
  r.slot(r.ids[0], 0, 'muted', true);
  assert.deepEqual(await r.found(), []);
  r.store.set(`songs.${r.ids[0]}.scenes`, [{ slots: [{ gain: 0.8 }, { gain: 0.8 }] }]);
  assert.deepEqual(await r.found(), ['bad missing']);
});

test('a stand-in from a shared set, files that can’t be read, Audio Units off or gone', async () => {
  const r = rig();
  const [a, b, c] = r.ids;
  r.store.set(`songs.${a}.patch.slots.0`, { ...r.store.getSong(a).patch.slots[0], wanted: { instrument: { type: 'sampler', id: 'user:slow-strings' }, name: 'Slow Strings' } });
  r.engine.registry = { samplers: new Map([[PIANO.id, { layers: [{ samples: [{ url: 'p1' }, { url: 'p2' }] }] }]]) };
  r.engine.cache = { failed: new Set(['p2']) };
  r.slot(c, 1, 'instrument', { type: 'au', id: '00000001-00000002', name: 'Serious Synth' });
  r.controller.audioUnits = { here: true, on: false };
  assert.deepEqual(await r.found(), ['bad units-off', 'bad unread', 'look stand-in']);
  r.controller.audioUnits = { here: true, on: true, load: async () => [{ ref: { type: 'au', id: 'other' } }] };
  r.engine.cache.failed.clear();
  const { list } = await r.c.check();
  assert.deepEqual(list.map((x) => [x.id, x.names]), [['missing', ['Serious Synth']], ['stand-in', ['Slow Strings']]]);
  assert.ok(b);
});

test('songs nobody would hear; pads folder, and a pad in the place’s key; charts only where a set has them', async () => {
  const r = rig();
  const [a, b, c] = r.ids;
  for (const i of [0, 1]) r.slot(a, i, 'muted', true);
  r.store.set(`songs.${b}.patch.fx.master.volume`, 0);
  assert.deepEqual(await r.found(), ['bad silent', 'bad master']);
  r.store.set(`songs.${a}.drone.mode`, 'files'); // the drone alone is music
  r.store.set(`songs.${b}.patch.fx.master.volume`, 0.8);
  assert.deepEqual(await r.found(), ['look pads']);
  r.engine.drone.files = new Map([['0|false', {}], ['9|true', {}]]);
  assert.deepEqual(await r.found(), []);
  r.store.set(`setlists.${r.set}.keys`, [{ at: 0, id: a, hearIn: 7, playIn: 7, transposeOctave: 0 }]);
  assert.deepEqual(await r.found(), ['look pad-keys']);
  r.store.setSkip(r.set, 0, true);
  assert.deepEqual(await r.found(), [], 'a skipped song isn’t played');
  r.store.set(`songs.${c}.chart`, { text: '[C]' });
  assert.deepEqual((await r.c.check()).list.map((x) => [x.id, x.songs]), [['chart', [b]]]);
});

test('still loading: as the lamp says it, with the songs that aren’t there yet', async () => {
  const r = rig();
  r.controller.songReady = (id) => id !== r.ids[2];
  r.status.ready = true; // a big set, loaded as one goes
  assert.deepEqual(await r.found(), []);
  r.status.ready = false;
  assert.deepEqual((await r.c.check()).list, [{ id: 'loading', level: 'look', songs: [r.ids[2]] }]);
});

test('what can’t be read isn’t mentioned; a Mac that doesn’t answer neither', async () => {
  const r = rig();
  r.mac.says = {};
  r.engine.listInstruments = () => [];
  assert.deepEqual(await r.found(), []);
  r.mac.readiness = () => Promise.reject(new Error('gone'));
  assert.deepEqual(await r.found(), []);
});

test('every lamp that isn’t green is in the list, by the lamps’ own rule', async () => {
  const none = { available: true, connected: false, keyboard: false, inputs: [] };
  const off = (reason) => ({ available: false, connected: false, keyboard: false, reason, pending: reason === 'pending' });
  const cases = [
    [{ midi: none }, 'bad no-keyboard'],
    [{ midi: { ...none, connected: true, fallback: true, name: 'Network Session 1' } }, 'bad no-keyboard'],
    [{ midi: off('denied') }, 'bad midi-blocked'], [{ midi: off('unsupported') }, 'bad midi-off'], [{ midi: off('failed') }, 'bad midi-off'],
    [{ midi: off('pending') }, 'bad midi-starting'], [{ midi: {} }, 'bad midi-starting'],
    [{ audio: 'stalled' }, 'bad stopped'], [{ audio: 'suspended' }, 'bad paused'], [{ audio: 'restarting' }, 'bad sound-starting'],
    [{ latencyMs: 52.4 }, 'look delay'], [{ ready: false }, 'look loading'], [{ instance: 'secondary' }, 'bad window'],
    [{ audio: 'asleep' }, undefined], [{ latencyMs: 39 }, undefined],
  ];
  for (const [status, want] of cases) {
    const r = rig();
    Object.assign(r.status, status);
    const green = [midiLamp(r.status.midi), audioLamp(r.status, 'running'), readyLamp(r.status)].every((l) => l.led === 'ok');
    assert.deepEqual([green, await r.found()], [!want, want ? [want] : []], JSON.stringify(status));
  }
  const r = rig();
  r.engine.ctx.state = 'suspended'; // the browser holds it back though the controller still says running
  assert.deepEqual(await r.found(), ['bad paused']);
});

test('a key and the pedal, once heard, stay heard', () => {
  const r = rig();
  const got = [];
  r.c.onHeard((h) => got.push(h));
  r.ev('cc', { cc: 1, value: 3 });
  r.ev('noteon', { note: 60, velocity: 0 });
  assert.deepEqual(r.c.heard(), { key: false, pedal: false });
  r.ev('noteon', { note: 60, velocity: 80 });
  r.ev('noteon', { note: 62, velocity: 80 });
  r.ev('cc', { cc: 64, value: 127 });
  assert.deepEqual(got, [{ key: true, pedal: false }, { key: true, pedal: true }]);
});

test('to a phone go codes, songs and numbers; no name of a sound or a device', async () => {
  const r = rig();
  r.slot(r.ids[1], 0, 'instrument', { type: 'sampler', id: 'user:SECRET-grand' });
  r.mac.says = { battery: { percent: 12 } };
  const sent = shapeReturn('check', JSON.parse(JSON.stringify(await r.c.phone())));
  assert.deepEqual(sent, { ok: false, songs: 3, heard: { key: false, pedal: false }, list: [
    { id: 'missing', level: 'bad', songs: [r.ids[1]], fix: 'sounds' }, { id: 'battery', level: 'bad', n: 12 }] });
  assert.equal(shapeReturn('check', { list: [{ id: 'x y', songs: 1 }, { id: 'ok', level: 'z', path: '/Users/me/x' }] }).list.length, 1);
  assert.deepEqual(Object.keys(FIXES).filter((k) => FIXES[k].phone), ['restart']);
});

test('every finding has words of its own, short ones', () => {
  const songs = Array.from({ length: 5 }, (_, i) => ({ id: `s${i}`, name: `S${i}`, tempo: null, hearIn: 0, drone: { mode: 'files' }, scenes: null,
    patch: { fx: { master: { volume: 0 } }, slots: [{ instrument: { type: 'au', id: 'u', name: 'U' }, gain: 1, arp: 'up', keyboard: 'K', midiOut: { port: 'P' } }] } }));
  songs[4].patch = { fx: {}, slots: [] };
  songs[4].drone = { mode: 'off' };
  const L = (led, why) => ({ led, why });
  const base = { songs, nameOf: () => 'X', instruments: [], ports: [], loading: ['s0'], midi: { inputs: [] }, lamps: { midi: L('ok'), audio: L('bad', 'stalled'), ready: L('warn', 'loading') }, pads: null,
    battery: { percent: 50 }, lowPower: true, freeBytes: 2e9, muted: true, unsaved: true, outputAway: true, latency: 60, unitsOff: true };
  const ids = new Set();
  for (const f of [base, { ...base, window: true }, ...['none', 'denied', 'failed', 'starting'].map((why) => ({ ...base, lamps: { midi: L('bad', why) } })),
    ...['slow', 'suspended', 'restarting'].map((why) => ({ ...base, lamps: { audio: L('warn', why) } })), { ...base, closed: true, battery: { percent: 5 }, freeBytes: 1e8, unitsOff: false, units: [] }]) {
    for (const x of checkSet(f)) {
      ids.add(x.id);
      for (const y of [x, ...forPhone([x])]) {
        const w = wordsOf(y, { song: (i) => i.toUpperCase(), device: 'Mac' });
        assert.notEqual(w.title, 'Something isn’t right', x.id);
        assert.ok(w.title.length <= 48 && !/undefined|NaN/.test(w.title + w.text), `${x.id}: ${w.title} / ${w.text}`);
      }
    }
  }
  assert.ok(ids.size >= 24, [...ids].join());
  assert.equal(someOf(['A', 'B', 'C', 'D', 'E']), 'A, B and 3 more');
});
