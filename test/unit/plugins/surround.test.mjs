// SURROUND (Rig 2.5, plugin API 1.4, D75): the page's half: the static checks (surround-vectors.json, which Swift's tests
// run too), a session's spots (createPlayHost), positions of sounds (createSoundHost), and Rig's own setting per audio
// output (store, controller).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLAY_CAPS, SPOT_DISTANCES, checkEvents, checkPos, checkSpots } from '../../../app/js/shared/plugin-play.js';
import { createPlayHost, createSoundHost } from '../../../app/js/plugin-actions.js';
import { DEVICE_LOCAL_SETTINGS, SURROUND_MODES, memoryStorage, normalizeSurround, createStore } from '../../../app/js/store.js';
import { compile } from '../../../tools/plugins/schema-lite.mjs';
import { surroundLine } from '../../../app/js/views/surround-switch.js';
import { createController } from '../../../app/js/controller.js';
import { fakeDoc, fakeEngine, fakeTimers, tick } from '../../phase1/shell/helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const { cases } = JSON.parse(read('native/apple/tests/plugins/surround-vectors.json'));

test('the vectors: the page answers as Swift does', () => {
  let n = 0;
  for (const c of cases) {
    let r;
    if (c.method === 'play.spots') r = checkSpots(c.args);
    else if (c.method === 'play.notes') r = checkEvents(c.args.events);
    else if (c.method === 'surround.set') r = { ok: SURROUND_MODES.includes(c.args.mode), code: 'invalid' };
    else if (!('pos' in c.args) || 'secs' in c.args) continue; // the other fields of a sounds call are Swift's to check
    else r = c.args.pos === 'around' ? { ok: true } : { ...checkPos(c.args.pos), code: 'invalid' };
    n += 1;
    assert.equal(r.ok ? 'ok' : r.code, c.expect, c.name);
    if (c.pos) assert.deepEqual(r.spots ? r.spots[0].pos : r.pos, c.pos, c.name);
  }
  assert.ok(n > 60, `${n} cases`);
});

test('the published schema refuses what Swift refuses, but for one rule it cannot hold', () => {
  const valid = compile(JSON.parse(read('native/docs/plugin-api/messages.schema.json')));
  const differ = cases.filter((c) => valid({ v: 1, t: 'call', id: 1, method: c.method, args: c.args }).valid
    !== (c.expect === 'ok')).map((c) => c.name);
  assert.deepEqual(differ, ['the same id twice']);
});

test('the same numbers and words in Swift', () => {
  const swift = read('native/apple/Sources/Shared/RigPluginPlayPolicy.swift');
  const lets = Object.fromEntries([...swift.matchAll(/static let (\w+) = (-?[0-9.]+)\b/g)].map((m) => [m[1], Number(m[2])]));
  for (const k of ['spotsMax', 'spotSecMin', 'spotSecMax', 'elMin', 'elMax', 'distMin', 'distMax', 'widthMax']) {
    assert.equal(lets[k], PLAY_CAPS[k], k);
  }
  const words = (name) => new RegExp(`static let ${name}: Set<String> = \\[([^\\]]*)\\]`).exec(swift)[1]
    .match(/"([\w.]+)"/g).map((s) => s.slice(1, -1)).sort();
  assert.deepEqual(words('distWords'), Object.keys(SPOT_DISTANCES).sort());
  assert.deepEqual(words('modes'), [...SURROUND_MODES].sort());
});

/** A controller that writes down what the hosts ask of it. */
function fakeController({ surround = true } = {}) {
  const c = new EventTarget();
  Object.assign(c, {
    did: [], mode: 'headphones',
    pluginNote: (...a) => c.did.push(['note', ...a]),
    onPlayerNote: () => () => {},
    canAimPlaces: () => true, canLevelPlugins: () => true, pluginLevel: () => true, canPlaySounds: () => true,
    canSurround: () => surround,
    surroundState: () => ({ available: surround, mode: c.mode, choice: c.mode }),
    pluginSpot: (...a) => { c.did.push(['spot', ...a]); return true; },
    pluginSound: async (action, o) => { c.did.push([action, o]); return { playing: true }; },
  });
  return c;
}
const timers = { setInterval: () => ({ unref() {} }), clearInterval() {} };
const from = { plugin: 'org.example.a', session: 1 };

test('a session: caps.surround, spots by name, notes in them, and the limit', () => {
  const c = fakeController();
  const h = createPlayHost({ controller: c, timers, now: () => 0, engine: { ctx: { currentTime: 5 } } });
  assert.deepEqual(h.handle(from, { op: 'spots', spots: [{ id: 'a', az: 0 }] }).error, 'stopped');
  assert.deepEqual(h.handle(from, { op: 'start' }).value.surround, { mode: 'headphones' });
  const note = (spot) => h.handle(from, { op: 'notes', events: [{ at: 0, note: 60, vel: 60, dur: 1, place: 2, spot }] });
  assert.equal(note('left').error, 'invalid', 'a spot that is not there: the whole call is refused');
  assert.equal(c.did.length, 0);
  assert.deepEqual(h.handle(from, { op: 'spots', spots: [{ id: 'mid', az: 0 }, { id: 'left', az: -62, dist: 'far' }] }).value,
    { spots: 2 });
  assert.equal(note('left').ok, true);
  h.handle(from, { op: 'spots', spots: [{ id: 'left', az: -90 }], secs: 9 });
  assert.deepEqual(c.did, [
    ['spot', 0, { az: 0, el: 0, dist: 6, width: 16 }, 0],
    ['spot', 1, { az: -62, el: 0, dist: 16, width: 16 }, 0],
    ['note', 'org.example.a', true, 60, 60, { when: 5, place: 2, spot: 1 }],
    ['spot', 1, { az: -90, el: 0, dist: 6, width: 16 }, 9]]);
  const more = Array.from({ length: PLAY_CAPS.spotsMax - 1 }, (_, i) => ({ id: `s${i}`, az: i }));
  const over = h.handle(from, { op: 'spots', spots: more });
  assert.deepEqual([over.ok, over.error], [false, 'too-large'], '17 names in one session');
  assert.equal(h.handle(from, { op: 'spots', spots: more.slice(1) }).value.spots, 16);
  h.handle(from, { op: 'stop' });
  h.handle(from, { op: 'start' });
  assert.equal(note('left').error, 'invalid', 'the next session has its own spots');
  h.dispose();
});

test('an engine without it: no caps.surround, play.spots says so', () => {
  const h = createPlayHost({ controller: fakeController({ surround: false }), timers, now: () => 0 });
  assert.equal('surround' in h.handle(from, { op: 'start' }).value, false);
  assert.equal(h.handle(from, { op: 'spots', spots: [{ id: 'a', az: 0 }] }).error, 'failed');
  h.dispose();
});

test('sounds: a position on play and set; around is for a loop', async () => {
  const c = fakeController();
  const h = createSoundHost({ controller: c, timers, now: () => 0 });
  const play = (o) => h.handle(from, { op: 'play', id: 'rain', ref: 'org.example.a/rain', gain: 1, room: 0, fade: 0, offset: 0, ...o });
  assert.equal((await play({ loop: true, pos: 'around' })).ok, true);
  assert.equal(c.did[0][1].pos, 'around');
  assert.equal((await play({ loop: false, pos: 'around' })).error, 'invalid');
  assert.equal((await play({ loop: false, pos: { az: 300 } })).error, 'invalid');
  assert.equal(c.did.length, 1);
  await play({ loop: false, pos: { az: 90, dist: 'horizon' } });
  assert.deepEqual(c.did[1][1].pos, { az: 90, el: 0, dist: 45, width: 16 });
  assert.equal((await h.handle(from, { op: 'set', id: 'rain', pos: { az: -90 }, secs: 20 })).ok, true);
  assert.deepEqual([c.did[2][1].pos.az, c.did[2][1].secs], [-90, 20]);
  assert.equal((await h.handle(from, { op: 'set', id: 'rain', pos: 'around' })).error, 'invalid', 'a one-shot');
  await play({ loop: false });
  assert.equal('pos' in c.did.at(-1)[1], false, 'as before without one');
  h.dispose();
});

test('the setting: per audio output, on this machine only, Off kept as absent', () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k),
    key: (i) => [...mem.keys()][i] ?? null, get length() { return mem.size; } };
  const store = createStore({ storage });
  store.load?.();
  assert.ok(DEVICE_LOCAL_SETTINGS.includes('surround'));
  assert.equal(store.get().settings.surround, undefined, 'Off by default');
  assert.equal(store.setSurround('phones.1', 'headphones'), true);
  assert.equal(store.setSurround('desk', 'speakers'), true);
  assert.deepEqual(store.get().settings.surround, { 'phones.1': 'headphones', desk: 'speakers' });
  assert.equal(store.setSurround('desk', 'loud'), false);
  assert.equal(store.setSurround('', 'speakers'), false);
  store.setSurround('desk', 'off');
  store.setSurround('phones.1', 'off');
  assert.equal(store.get().settings.surround, undefined);
  assert.deepEqual(normalizeSurround({ a: 'headphones', b: 'off', c: 1, __proto__: 'speakers' }), { a: 'headphones' });
  assert.equal(Object.keys(normalizeSurround(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`d${i}`, 'speakers'])))).length, 32);
  assert.equal(JSON.stringify(store.exportJSON?.() ?? '').includes('surround'), false);
});

test('one plain line for each choice', () => {
  assert.equal(surroundLine({ choice: 'off', mode: 'off' }), 'As the song is mixed');
  assert.equal(surroundLine({ choice: 'headphones', mode: 'headphones' }), 'Sounds all around you');
  assert.equal(surroundLine({ choice: 'speakers', mode: 'speakers' }), 'Wide and deep');
  assert.equal(surroundLine({ choice: 'headphones', mode: 'off', mono: true }),
    'Mono output is on. Headphones or Speakers turns it off.');
});

/** A started controller over an engine that can place a plugin's music. `storage`: the library of an earlier start. */
async function started({ storage = memoryStorage(), before = () => {} } = {}) {
  const store = createStore({ storage });
  before(store);
  const engine = fakeEngine();
  let device = 'phones';
  Object.assign(engine, { outputsAvailable: true, surroundAvailable: true,
    outputPairs: () => ({ channels: 2, pairs: 1, deviceId: device }),
    setMono: (on) => engine.calls.push(['setMono', on]),
    setSurround: (m) => engine.calls.push(['setSurround', m]),
    setLowResource: (on) => engine.calls.push(['setLowResource', on]) });
  const ctl = createController({ store, engine, midi: null, recorder: null, doc: fakeDoc(), nav: null,
    win: new EventTarget(), rig: null, timers: fakeTimers(), now: () => 0 });
  const seen = [];
  ctl.addEventListener('surround', (e) => seen.push(e.detail.mode));
  ctl.addEventListener('mono-off', () => seen.push('mono-off'));
  await ctl.start();
  await tick();
  engine.clear();
  seen.length = 0;
  return { store, engine, ctl, seen, storage,
    did: () => engine.calls.filter(([n]) => ['setMono', 'setSurround'].includes(n)),
    output: (id) => { device = id; engine.dispatchEvent(new CustomEvent('statechange', { detail: {} })); } };
}

test('low-resource mode: Headphones is Headphones, chosen in it, chosen before it, with the window hidden, after a start',
  async () => {
    const a = await started();
    a.ctl.setLowResource(true);
    assert.equal(a.ctl.setSurround('headphones'), true);
    await tick();
    assert.deepEqual([a.ctl.surroundState().choice, a.ctl.surroundState().mode], ['headphones', 'headphones']);
    assert.deepEqual(a.did(), [['setSurround', 'headphones']]);
    a.ctl.setLowResource(false);
    a.store.set('settings.menuBarMode', true);
    a.ctl.setWindowVisible(false);
    await tick();
    assert.equal(a.ctl.status.lowResource, true);
    assert.equal(a.ctl.surroundState().mode, 'headphones');
    assert.deepEqual(a.seen, ['headphones'], 'a plugin hears of one change');
    a.ctl.setLowResource(true);
    a.store.persistNow();
    const b = await started({ storage: a.storage });
    assert.equal(b.ctl.status.lowResource, true);
    assert.deepEqual([b.ctl.surroundState().choice, b.ctl.surroundState().mode], ['headphones', 'headphones']);
    a.ctl.dispose();
    b.ctl.dispose();
  });

test('Mono output: a press of Headphones or Speakers turns it off in one step, and nothing else does', async () => {
  const a = await started({ before: (s) => {
    s.setSurround('phones', 'headphones');
    s.set('settings.monoOutput', true);
  } });
  const mono = () => a.store.get().settings.monoOutput;
  assert.deepEqual([mono(), a.ctl.surroundState().mode], [true, 'off'], 'a start with a kept choice leaves it on');
  a.store.setSurround('desk', 'speakers');
  a.output('desk');
  a.output('phones');
  a.ctl.setLowResource(true);
  a.ctl.setSurround('off');
  await tick();
  assert.deepEqual([mono(), a.ctl.surroundState().mode], [true, 'off'], 'neither does another output, nor Off');
  for (const mode of ['headphones', 'speakers', 'speakers']) { // the last: the choice that is kept already
    a.store.set('settings.monoOutput', true);
    await tick();
    a.engine.clear();
    a.seen.length = 0;
    assert.equal(a.ctl.setSurround(mode), true);
    await tick();
    assert.deepEqual([mono(), a.ctl.surroundState().mode], [false, mode]);
    assert.deepEqual(a.did().at(-1), ['setMono', false], 'the core has the choice before Mono output ends');
    assert.deepEqual([...a.seen].sort(), [mode, 'mono-off'].sort());
  }
  a.store.set('settings.monoOutput', true);
  await tick();
  assert.deepEqual([mono(), a.ctl.surroundState().mode], [true, 'off'], 'on again by hand: as before');
  a.ctl.dispose();
});
