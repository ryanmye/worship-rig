// AFTERGLOW (Rig 2.9, plugin API 1.7 `keys`, D97): what a plugin hears of the player's notes, and what it never does. The
// ear (shared/plugin-keys.js), the host on the main page (plugin-actions.js createKeysHost) over the real controller, the
// two additions to play.* (`away`, `room`), and the privacy rules: nothing before it listens, nothing of a plugin's, no
// pedal or controller, nothing kept after PANIC, another song, the end of the run or a stop, and never a word of it
// written anywhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { KEYS_CAPS, bundleFor, createKeysEar } from '../../../app/js/shared/plugin-keys.js';
import { checkAway, checkLevel } from '../../../app/js/shared/plugin-play.js';
import { createKeysHost, createPlayHost, createPluginActions } from '../../../app/js/plugin-actions.js';
import { permissionLines } from '../../../app/js/shared/plugin-sheet.js';
import { MidiInput } from '../../../app/js/midi.js';
import { createController } from '../../../app/js/controller.js';
import { fakeDoc, fakeEngine, fakeTimers, makeStore, tick } from '../../phase1/shell/helpers.mjs';

const swift = fs.readFileSync(new URL('../../../native/apple/Sources/Shared/RigPluginKeysPolicy.swift', import.meta.url), 'utf8');

test('the ear: a note is over when key and pedal have let it go; told a second after it was struck, one bundle a second', () => {
  const e = createKeysEar();
  e.on(60, 71.6, 'a', 10);
  assert.deepEqual(e.take(10), { notes: [], playing: true }, 'it says that somebody plays, not what');
  e.pedal(true, 11);
  e.off(60, 'a', 12);
  assert.equal(e.take(20), null, 'the pedal holds it');
  e.on(60, 50, 'a', 21); // struck again under the pedal
  assert.equal(e.take(21.05), null, 'the rest of a chord may come');
  e.pedal(false, 22);
  e.off(60, 'a', 23);
  const b = e.take(23.12);
  assert.deepEqual(b, { notes: [{ note: 60, vel: 72, at: 10, dur: 11 }, { note: 60, vel: 50, at: 21, dur: 2 }], playing: false });
  assert.deepEqual(bundleFor(b, 23, 20), { now: 3, playing: false, notes: [{ note: 60, vel: 50, at: 1, dur: 2 }] },
    'a note from before it listened stays out');
  assert.equal(e.take(99), null);
  // a short last note: nobody is said to have stopped before it is told
  e.on(72, 60, 'a', 100);
  e.off(72, 'a', 100.2);
  assert.deepEqual(e.take(100.4), { notes: [], playing: true });
  assert.equal(e.take(101.3), null);
  assert.deepEqual(e.take(101.4), { notes: [{ note: 72, vel: 60, at: 100, dur: 100.2 - 100 }], playing: false });
});

test('the ear: two keyboards on one pitch are one note; it never grows; forget leaves nothing', () => {
  const e = createKeysEar();
  e.on(60, 70, 'a', 0);
  e.on(60, 90, 'b', 1);
  e.off(60, 'a', 2);
  e.off(60, 'b', 3);
  assert.deepEqual(e.take(4).notes, [{ note: 60, vel: 70, at: 0, dur: 3 }]);
  for (let i = 0; i < 5000; i++) {
    e.on(i % 128, 60, 'a', 5);
    e.off(i % 128, 'a', 5);
  }
  assert.equal(e.size, KEYS_CAPS.waitingMax);
  assert.equal(e.take(7).notes.length, KEYS_CAPS.notesPerBundle);
  assert.equal(e.take(7.9), null);
  assert.equal(e.take(8).notes.length, KEYS_CAPS.notesPerBundle, 'the rest a second later');
  e.on(40, 60, 'a', 8);
  e.forget();
  assert.equal(e.size, 0);
  assert.equal(e.take(100), null);
});

test('Swift has the same numbers', () => {
  assert.match(swift, new RegExp(`notesPerBundle = ${KEYS_CAPS.notesPerBundle}\\b`));
  assert.match(swift, new RegExp(`durMax = ${KEYS_CAPS.durMax}\\.0`));
  assert.match(swift, new RegExp(`lateSec = ${KEYS_CAPS.lateSec}\\.0`));
});

async function world() {
  const engine = fakeEngine();
  Object.assign(engine, { maxSlots: 16, noteSources: true, noteSlots: true, setLayerInputs() {} });
  const p = { id: 'a', name: 'Roland FP-10', manufacturer: '', type: 'input', state: 'connected', connection: 'closed', onmidimessage: null };
  const access = new EventTarget();
  access.inputs = new Map([[p.id, p]]);
  const store = makeStore();
  store.set('settings.midiInputId', 'all');
  const midi = new MidiInput({ nav: { requestMIDIAccess: () => Promise.resolve(access) }, warn: () => {} });
  const ctl = createController({ store, engine, midi, recorder: null, doc: fakeDoc(), nav: null, win: new EventTarget(),
    rig: null, timers: fakeTimers(), now: () => 0 });
  await ctl.start();
  await tick();
  await tick();
  let ms = 0;
  const intervals = new Map();
  let next = 1;
  const events = [];
  const timers = { setInterval: (f) => { intervals.set(next, f); return next++; }, clearInterval: (i) => intervals.delete(i) };
  const host = createKeysHost({ controller: ctl, timers, now: () => ms, emit: (id, session, name, data) => events.push({ id, session, name, data }) });
  return { ctl, midi, store, host, events, intervals, from: { plugin: 'org.example.k', session: 4 },
    send: (...bytes) => midi._inject(bytes, 0, 'a'),
    advance(s) { for (const end = ms + s * 1000; ms < end;) { ms += 100; for (const f of [...intervals.values()]) f(); } } };
}

test('only while it listens, only the player, only notes', async () => {
  const w = await world();
  w.send(0x90, 50, 80);
  w.advance(2);
  assert.equal(w.intervals.size, 0, 'nobody listens: no ear, no timer');
  assert.deepEqual(w.host.handle(w.from, { op: 'listen', on: true }), { ok: true, value: { listening: true, now: 0 } });
  w.send(0x80, 50, 0); // began before
  w.ctl.pluginNote('org.example.b', true, 72, 60, {});
  w.ctl.pluginNote('org.example.b', false, 72, 0, {});
  w.send(0xb0, 1, 90); // wheel, expression, a bend, aftertouch
  w.send(0xb0, 11, 30);
  w.send(0xe0, 0, 100);
  w.send(0xd0, 40);
  w.advance(3);
  assert.deepEqual(w.events, []);
  w.send(0x90, 60, 80);
  w.send(0xb0, 64, 127);
  w.advance(0.5);
  w.send(0x80, 60, 0);
  w.advance(1);
  w.send(0xb0, 64, 0);
  w.advance(3);
  assert.deepEqual(w.events.map((e) => [e.id, e.session, e.name]), [['org.example.k', 4, 'keys.notes'], ['org.example.k', 4, 'keys.notes']]);
  assert.deepEqual(w.events[0].data.notes, [], 'that somebody plays');
  const [n] = w.events[1].data.notes;
  assert.deepEqual(Object.keys(w.events[1].data).sort(), ['notes', 'now', 'playing']);
  assert.deepEqual(Object.keys(n).sort(), ['at', 'dur', 'note', 'vel']);
  assert.equal(n.note, 60);
  assert.ok(Math.abs(n.dur - 1.5) < 0.11, 'as long as the pedal held it');
  assert.ok(w.events[1].data.now - n.at >= 1, 'late');
  w.host.dispose();
});

test('forgotten: on PANIC, on another song, when it stops listening and when its run ends', async () => {
  const w = await world();
  const play = () => { for (const n of [60, 64, 67]) w.send(0x90, n, 80); w.send(0x80, 60, 0); };
  w.host.handle(w.from, { op: 'listen', on: true });
  play();
  assert.equal(w.host.size, 3);
  w.ctl.panic();
  assert.equal(w.host.size, 0);
  assert.deepEqual(w.events.at(-1), { id: 'org.example.k', session: 4, name: 'keys.forget', data: { reason: 'panic' } });
  play();
  const other = w.store.get().library?.order?.[1] ?? Object.keys(w.store.get().songs || {})[1];
  if (other) {
    await w.ctl.selectSong(other);
    await tick();
  } else w.ctl.dispatchEvent(Object.assign(new Event('song'), { detail: { id: 'x' } }));
  assert.equal(w.host.size, 0, 'another song');
  assert.deepEqual(w.events.at(-1).data, { reason: 'song' });
  const heard = w.events.length;
  w.advance(3);
  assert.equal(w.events.slice(heard).flatMap((e) => e.data.notes || []).length, 0, 'nothing of before comes later');
  for (const stop of [{ op: 'listen', on: false }, { op: 'end' }]) {
    w.host.handle(w.from, { op: 'listen', on: true });
    w.send(0x90, 72, 80);
    w.send(0x80, 72, 0);
    assert.ok(w.host.size > 0);
    w.host.handle(w.from, stop);
    assert.equal(w.host.size, 0);
    assert.equal(w.intervals.size, 0, 'the ear is gone');
  }
  w.host.dispose();
});

test('never written down: not in the store, the console, the status or an event of Rig’s own', async () => {
  const w = await world();
  const said = [];
  const real = {};
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) {
    real[k] = console[k];
    console[k] = (...a) => said.push(a.join(' '));
  }
  try {
    const before = JSON.stringify(w.store.get());
    w.host.handle(w.from, { op: 'listen', on: true });
    const bad = createKeysHost({ controller: w.ctl, now: () => 0, timers: { setInterval: () => 1, clearInterval() {} },
      emit: () => { throw new Error('note 61 vel 83'); } });
    bad.handle({ plugin: 'org.example.x', session: 1 }, { op: 'listen', on: true });
    w.ctl.onPlayerKeys(() => { throw new Error('note 61 vel 83'); });
    w.send(0x90, 61, 83);
    w.send(0x80, 61, 0);
    w.advance(3);
    w.ctl.panic();
    assert.equal(JSON.stringify(w.store.get()), before);
    assert.doesNotMatch(said.join('\n'), /\b(61|83)\b/);
    bad.dispose();
  } finally {
    Object.assign(console, real);
  }
  // the code that carries it has no way to: no storage, no network, no log of a value
  for (const f of ['app/js/shared/plugin-keys.js', 'native/apple/Sources/Shared/RigPluginHearing.swift', 'native/apple/Sources/Shared/RigPluginKeysPolicy.swift']) {
    const code = fs.readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(code, /NSLog|print\(|console\.|localStorage|UserDefaults|FileManager|write\(|fetch\(/, f);
  }
  w.host.dispose();
});

test('through createPluginActions: nothing is made until somebody listens', async () => {
  const pa = createPluginActions({ store: {}, controller: {}, emitKeys() {} });
  assert.deepEqual(await pa.keys({ plugin: 'org.example.k', session: 1 }, { op: 'end' }), { ok: true, value: { listening: false } });
  assert.equal((await pa.keys({ plugin: 'org.example.k', session: 1 }, { op: 'listen', on: true })).error, 'failed');
  assert.equal((await pa.keys({}, { op: 'listen', on: true })).error, 'invalid');
  pa.dispose();
});

test('away: the notes are gone within its seconds, whoever ends it, and the level is given back once', () => {
  let ms = 0;
  let player;
  const did = [];
  const intervals = new Set();
  const c = { pluginNote: (id, on, note) => did.push([on ? 'on' : 'off', note]), canLevelPlugins: () => true, canRoomPlugins: () => true,
    pluginLevel: (l) => { did.push(['level', l]); return true; }, onPlayerNote: (f) => { player = f; return () => {}; } };
  const h = createPlayHost({ controller: c, now: () => ms, emit() {},
    timers: { setInterval: (f) => { intervals.add(f); return f; }, clearInterval: (f) => intervals.delete(f) } });
  const from = { plugin: 'org.example.k', session: 1 };
  const go = (s) => { for (const end = ms + s * 1000; ms < end;) { ms += 40; for (const f of [...intervals]) f(); } };
  assert.equal(h.handle(from, { op: 'start', away: 9 }).error, 'invalid');
  assert.equal(h.handle(from, { op: 'start', away: 0.4 }).value.room, true);
  h.handle(from, { op: 'notes', events: [{ at: 0, note: 60, vel: 40, dur: 20 }] });
  ms += 3000;
  did.length = 0;
  player(62);
  assert.deepEqual(did, [['level', { level: 0, secs: 0.4 }], ['off', 60]]);
  go(1);
  assert.deepEqual(did.slice(2), [['level', null]]);
  assert.equal(intervals.size, 0);
  // the plugin's own stop; a new session doesn't wait for it
  ms += 3000;
  h.handle(from, { op: 'start', away: 0.4 });
  h.handle(from, { op: 'stop' });
  did.length = 0;
  h.handle(from, { op: 'start' });
  assert.deepEqual(did, [['level', null]]);
  did.length = 0;
  player(62);
  assert.deepEqual(did, [], 'without it, as before');
  h.dispose();
});

test('room and away: their ranges', () => {
  assert.deepEqual(checkLevel({ level: 1, secs: 2, room: 0.6, place: 1 }).value, { level: 1, secs: 2, place: 1, room: 0.6 });
  assert.equal('room' in checkLevel({ level: 1, secs: 2 }).value, false);
  for (const room of [-0.1, 1.1, '1', NaN]) assert.equal(checkLevel({ level: 1, secs: 2, room }).ok, false);
  assert.equal(checkAway(undefined), null);
  assert.equal(checkAway(0.4), null);
  for (const v of [0, 0.05, 6, '1', NaN]) assert.match(checkAway(v), /away is/);
});

test('the sheet says it on a line of its own', () => {
  assert.deepEqual(permissionLines({ keys: true }, 'integration'),
    [{ key: 'keys', text: 'Hear the notes you play, while it listens (not the sound; it can’t go online)' }]);
  assert.deepEqual(permissionLines({ play: true }, 'integration').map((l) => l.key), ['play']);
});
