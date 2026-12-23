// Full remote (D49; REMOTE-FULL §4.6): the Mac-side executor (app/js/remote-host.js) against a real store and a fake
// controller (plus one pass against the real controller). Ops, ids, acks, patches and their order, coalescing,
// dedupe, Edited from, baseline, ctl, snapshot, hidden settings, the meter reader.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, memoryStorage, DEVICE_LOCAL_SETTINGS } from '../../../app/js/store.js';
import {
  createRemoteHost, mirrorState, PATCH_MIN_MS, METER_MS, EDITED_TOAST_MS, BUDGET, feedFrame, LAG_TICK_MS, LAG_MAX_MS,
  LAG_GIVEUP_MS,
  SERIAL_MIN_MS, LAG_CONTROL_MS, SERIAL_CMDS, LIVE_FLAG, METER_SLACK_MS, RET_MAX_CHARS, INST_MAX_CHARS,
  SNAPSHOT_MAX_BYTES,
} from '../../../app/js/remote-host.js';
import { ACTIONS, PAGE_COMMANDS } from '../../../app/js/shared/remote-ops.js';
import { decodeMeters } from '../../../app/js/shared/meter-feed.js';
import { createController } from '../../../app/js/controller.js';
import { MidiInput } from '../../../app/js/midi.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, tick } from '../../phase1/shell/helpers.mjs';

function clock() {
  let t = 1000;
  let id = 0;
  const q = new Map();
  return {
    now: () => t,
    timers: {
      setTimeout: (fn, ms) => (q.set(++id, { fn, at: t + (ms || 0) }), id),
      clearTimeout: (i) => q.delete(i),
    },
    advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = [...q.entries()].filter(([, e]) => e.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        q.delete(due[0]);
        t = Math.max(t, due[1].at);
        due[1].fn();
      }
      t = end;
    },
    pending: () => q.size,
    /** Move the time without running timers (work that takes main-thread time). */
    skip(ms) {
      t += ms;
    },
  };
}

function fakeController(store) {
  const c = new EventTarget();
  c.calls = [];
  const rec = (name, ret) => (...a) => {
    c.calls.push([name, ...a]);
    return typeof ret === 'function' ? ret(...a) : ret;
  };
  for (const n of Object.keys(ACTIONS)) if (!n.includes('.') && n !== 'revert') c[n] = rec(n, true);
  c.selectSong = rec('selectSong', async () => {
    await tick();
    return true;
  });
  c.scenes = { state: () => ({ id: null, n: null, count: 0 }) };
  for (const n of ['go', 'next', 'prev', 'save', 'remove', 'adjust', 'take']) c.scenes[n] = rec(`scenes.${n}`, true);
  c.handleRemoteCommand = rec('handleRemoteCommand', (cmd, tier) => !store.get().settings.performLock
    || cmd.type === 'panic' || tier === 'trusted');
  c.songState = (id) => ({ id, playing: id === store.get().settings.currentSongId });
  c.goTarget = () => null;
  c.trial = () => null;
  c.engineSlots = () => 4;
  c.patchPacks = () => ({ enabled: true, songs: 1, packs: 1, bankSongs: 1, entries: [{ packId: 'p1' }],
    bank: [{ packId: 'p1', pack: 'mine', title: 'One', file: 'one.json', inLibrary: null }],
    packList: [{ slug: 'mine', dir: '/Users/ryan/Music/Worship Rig/Samples/mine' }],
    errors: ['/Users/ryan/Music/Worship Rig/Samples/x: a link outside My Samples'] });
  c.bankSong = (id) => ({ packId: id });
  c.slotLevel = (i) => ({ peak: 0.5 / (i + 1), rms: 0.25 });
  c.onStatus = (cb) => {
    cb({ audio: 'running' });
    return () => {};
  };
  return c;
}

function setup(o = {}) {
  const store = createStore({ storage: memoryStorage(), requestIdle: null, warn: () => {}, autoFlush: false,
    debounceMs: 0 });
  const ck = clock();
  const controller = o.controller ? o.controller(store, ck) : fakeController(store);
  const out = [];
  const replies = [];
  const edited = [];
  const host = createRemoteHost({
    store, controller, engine: o.engine || null, now: o.now ? () => o.now(ck) : () => ck.now(),
    timers: o.timers ? o.timers(ck) : ck.timers,
    publish: (j) => out.push(JSON.parse(j)), reply: (d, j) => replies.push([d, JSON.parse(j)]),
    onEdited: (e) => edited.push(e), baseline: o.baseline, screenLocked: o.screenLocked, macVersion: '2.0.0-test',
    tierOf: o.tierOf || (() => 'trusted'), // the stamp decides (tierOf never raises it); round 2 N2-5: required
    // round 4 S4-2: the governor's busy-time probe on this clock. Lane PL8 M3: by default it is answered at once (an
    // idle main thread), as in tapgo-remote; the real MessageChannel was never answered between these awaits, which
    // read as "no reading" until the governor failed closed. The governor tests pass their own.
    probe: o.probe ? o.probe(ck) : (cb) => cb(),
    pulse: o.pulse, // METER: the native core's ticks
    monoNow: o.monoNow ? o.monoNow(ck) : () => ck.now(), // meter-skeptic-2 N5: the meter gate's clock
  });
  // round 5 B5-2 / round 6 N6-2: the native server stamps each socket's session; dedupe needs it
  const trusted = { device: 'd1', tier: 'trusted', name: "Ryan's iPhone", session: 1 };
  const control = { device: 'd2', tier: 'control', name: 'iPad', session: 2 };
  const id = store.get().settings.currentSongId;
  return { store, controller, ck, out, replies, edited, host, trusted, control, id };
}
const patches = (out) => out.filter((m) => m.t === 'patch');

test('set: a canonical path writes the real store; the patch (tagged) goes out before the ack', async () => {
  const { store, host, out, replies, trusted, id } = setup();
  const path = `songs.${id}.patch.slots.1.gain`;
  const a = await host.receive(trusted, { t: 'op', id: 'c1', op: 'set', path, value: 0.31 });
  assert.deepEqual(a, { t: 'ack', id: 'c1', ok: true });
  assert.equal(store.get().songs[id].patch.slots[1].gain, 0.31);
  const p = patches(out);
  assert.equal(p.length, 1);
  assert.deepEqual(p[0], { t: 'patch', seq: 1, by: 'd1', cause: 'c1', set: [[path, 0.31]], del: [] });
  assert.deepEqual(replies, [['d1', a]]);
  assert.equal(host.seq, 1);
  // the same value again: ok, no patch
  assert.equal((await host.receive(trusted, { t: 'op', id: 'c2', op: 'set', path, value: 0.31 })).ok, true);
  assert.equal(patches(out).length, 1);
});

test('set: aliases, other roots, device-local / nav / view settings and missing values are refused', async () => {
  const { store, host, trusted, id } = setup();
  const before = store.get();
  const cases = [
    ['slots.1.gain', 0.2, 'invalid'], ['master.volume', 0.2, 'invalid'], ['song.name', 'x', 'invalid'],
    ['songOrder', [], 'invalid'], ['meta.edited', true, 'invalid'], ['settings.currentSongId', 'x', 'mac-only'],
    ['settings.view', 'edit', 'mac-only'], ['settings.theme', 'x', 'mac-only'], ['settings.midiLearn', {}, 'mac-only'],
    ...DEVICE_LOCAL_SETTINGS.map((k) => [`settings.${k}`, null, 'mac-only']),
    [`songs.${id}.patch.slots.1.gain`, undefined, 'invalid'],
  ];
  let n = 0;
  for (const [path, value, error] of cases) {
    const msg = { t: 'op', id: `x${n++}`, op: 'set', path };
    if (value !== undefined) msg.value = value;
    const a = await host.receive(trusted, msg);
    assert.equal(a.ok, false, path);
    assert.equal(a.error, error, path);
  }
  assert.equal(store.get(), before);
});

test('set: a refused value is acked invalid with the Mac\'s value; a clamped one is written', async () => {
  const { store, host, trusted, id } = setup();
  const path = `songs.${id}.patch.slots.1.gain`;
  const cur = store.get().songs[id].patch.slots[1].gain;
  const a = await host.receive(trusted, { t: 'op', id: 'c1', op: 'set', path, value: 'loud' });
  assert.deepEqual(a, { t: 'ack', id: 'c1', ok: false, error: 'invalid', ret: { value: cur } });
  const b = await host.receive(trusted, { t: 'op', id: 'c2', op: 'set', path, value: 99 });
  assert.equal(b.ok, true);
  assert.ok(store.get().songs[id].patch.slots[1].gain <= 2);
  const c = await host.receive(trusted, { t: 'op', id: 'c3', op: 'set', path: 'songs.nope.name', value: 'x' });
  assert.equal(c.ok, false);
});

test('control devices: op / act refused (not-trusted); cmd works; under Lock only panic', async () => {
  const { store, controller, host, control, id } = setup();
  const before = store.get();
  const a = await host.receive(control, { t: 'op', id: 'c1', op: 'set', path: `songs.${id}.name`, value: 'x' });
  assert.deepEqual(a, { t: 'ack', id: 'c1', ok: false, error: 'not-trusted' });
  assert.equal((await host.receive(control, { t: 'act', id: 'c2', fn: 'nextSong' })).error, 'not-trusted');
  assert.equal(store.get(), before);
  assert.equal((await host.receive(control, { t: 'cmd', id: 'c3', cmd: 'nextSong' })).ok, true);
  assert.deepEqual(controller.calls.at(-1), ['handleRemoteCommand', { v: 1, type: 'nextSong', via: 'remote' },
    'control']);
  assert.equal((await host.receive(control, { t: 'cmd', id: 'c3b', cmd: 'master' })).error, 'invalid');
  store.set('settings.performLock', true);
  assert.equal((await host.receive(control, { t: 'cmd', id: 'c4', cmd: 'nextSong' })).error, 'locked');
  assert.equal((await host.receive(control, { t: 'cmd', id: 'c5', cmd: 'panic' })).ok, true);
  assert.equal((await host.receive(control, { t: 'cmd', id: 'c6', cmd: 'master' })).error, 'locked',
    'under Lock the gate answers first');
  for (const name of Object.keys(PAGE_COMMANDS)) {
    const r = await host.receive(control, { t: 'cmd', id: `p-${name}`, cmd: name });
    assert.equal(r.ok, name === 'panic', name);
  }
});

test('the screen lock blocks control like Perform Lock; trusted passes both', async () => {
  let locked = true;
  const { host, control, trusted, controller } = setup({ screenLocked: () => locked });
  assert.equal((await host.receive(control, { t: 'cmd', id: 'c1', cmd: 'nextSong' })).error, 'locked');
  assert.equal((await host.receive(trusted, { t: 'cmd', id: 'c2', cmd: 'nextSong' })).ok, true);
  assert.deepEqual(controller.calls.at(-1)[2], 'trusted');
  locked = false;
  assert.equal((await host.receive(control, { t: 'cmd', id: 'c3', cmd: 'nextSong' })).ok, true);
});

test('helpers: ids from the remote; the return value in the ack; bad args / ids / Mac-only refused', async () => {
  const { store, host, trusted, out } = setup();
  const a = await host.receive(trusted, { t: 'op', id: 'c1', op: 'addSong', args: [null, { name: 'Phone song' }],
    ids: ['song_phone0000001'] });
  assert.deepEqual(a, { t: 'ack', id: 'c1', ok: true, ret: 'song_phone0000001' });
  assert.equal(store.get().songs.song_phone0000001.name, 'Phone song');
  const p = patches(out).at(-1);
  assert.equal(p.cause, 'c1');
  assert.ok(p.set.some(([path]) => path === 'songs.song_phone0000001'));
  const refused = [
    { op: 'addSong', args: [null, {}] }, // no id
    { op: 'addSong', args: [null, {}], ids: ['song_phone0000001'] }, // exists
    { op: 'addSong', args: [null, {}], ids: ['song_a1b2c3d4', 'song_a1b2c3d5'] }, // too many
    { op: 'deleteSong', args: ['song_phone0000001'], ids: ['song_x1y2z3w4'] }, // ids for a helper that mints none
    { op: 'removeSlot', args: [null, 1] },
    { op: 'addSong', args: [null, { evil: true }], ids: ['song_b1b2c3d4'] },
    { op: 'nope' }, { op: 'toString' }, { op: '__proto__' },
  ];
  let n = 0;
  for (const m of refused) {
    const r = await host.receive(trusted, { t: 'op', id: `r${n++}`, ...m });
    assert.deepEqual([r.ok, r.error], [false, 'invalid'], JSON.stringify(m));
  }
  for (const op of ['setMidiLearn', 'setKeyboard', 'importJSON', 'setClick', 'seedFactory', 'applyDeviceSettings']) {
    assert.equal((await host.receive(trusted, { t: 'op', id: `m-${op}`, op, args: [] })).error, 'mac-only', op);
  }
  const dup = await host.receive(trusted, { t: 'op', id: 'c9', op: 'duplicateSong', args: ['song_phone0000001'],
    ids: ['song_phone0000002'] });
  assert.equal(dup.ret, 'song_phone0000002');
  const sl = await host.receive(trusted, { t: 'op', id: 'c10', op: 'addSetlist', args: ['Sunday', []],
    ids: ['set_abc12345'] });
  assert.equal(sl.ret, 'set_abc12345');
});

test('dedupe: a refusal is not remembered (busv2-review S9): retried after unlock / Allow, it runs', async () => {
  const { store, host, trusted, control, controller } = setup();
  store.set('settings.performLock', true);
  assert.equal((await host.receive(control, { t: 'cmd', id: 'r1', cmd: 'nextSong' })).error, 'locked');
  store.set('settings.performLock', false);
  assert.equal((await host.receive(control, { t: 'cmd', id: 'r1', cmd: 'nextSong' })).ok, true);
  assert.equal(controller.calls.filter((c) => c[0] === 'handleRemoteCommand').length, 1);
  assert.equal((await host.receive(control, { t: 'act', id: 'r2', fn: 'go' })).error, 'not-trusted');
  assert.equal((await host.receive({ ...control, tier: 'trusted' }, { t: 'act', id: 'r2', fn: 'go' })).ok, true);
  assert.equal(controller.calls.filter((c) => c[0] === 'go').length, 1);
  // a refused op (bad args) retried with good ones runs too
  assert.equal((await host.receive(trusted, { t: 'act', id: 'r3', fn: 'transposeBy', args: ['x'] })).ok, false);
  assert.equal((await host.receive(trusted, { t: 'act', id: 'r3', fn: 'transposeBy', args: [1] })).ok, true);
});

test('dedupe: a retried id is answered from the first result, not run again (per device)', async () => {
  const { store, host, trusted, controller } = setup();
  const m = { t: 'op', id: 'same', op: 'addSong', args: [null, { name: 'Once' }], ids: ['song_once0000001'] };
  const a = await host.receive(trusted, m);
  const b = await host.receive(trusted, m);
  assert.deepEqual(b, a);
  assert.equal(Object.values(store.get().songs).filter((s) => s.name === 'Once').length, 1);
  await host.receive(trusted, { t: 'act', id: 'n1', fn: 'nextSong' });
  await host.receive(trusted, { t: 'act', id: 'n1', fn: 'nextSong' });
  await host.receive({ ...trusted, device: 'd9' }, { t: 'act', id: 'n1', fn: 'nextSong' });
  assert.equal(controller.calls.filter((c) => c[0] === 'nextSong').length, 2, 'once per device');
  // round 6 N6-2: without a session (an older native build) nothing is deduped: it runs
  const { session, ...noSession } = trusted;
  assert.equal(session, 1);
  await host.receive(noSession, { t: 'act', id: 'n1', fn: 'nextSong' });
  await host.receive(noSession, { t: 'act', id: 'n1', fn: 'nextSong' });
  assert.equal(controller.calls.filter((c) => c[0] === 'nextSong').length, 4, 'no session: no dedupe');
  // no id: not run (nothing could answer it)
  assert.equal(await host.receive(trusted, { t: 'act', fn: 'nextSong' }), null);
  assert.equal(await host.receive(trusted, { t: 'act', id: 'bad id!', fn: 'nextSong' }), null);
  assert.equal(controller.calls.filter((c) => c[0] === 'nextSong').length, 4);
});

test('act: allowlisted actions with checked args; async results awaited; revert through the baseline', async () => {
  let reverted = 0;
  let canRevert = true;
  const baseline = { get: () => ({ id: 'x', song: { name: 'b' } }), onChange: () => () => {},
    revert: () => (canRevert ? (++reverted, true) : false) };
  const { host, trusted, controller } = setup({ baseline });
  const s = await host.receive(trusted, { t: 'act', id: 'a1', fn: 'selectSong', args: ['song_x', { index: 2 }] });
  assert.deepEqual(s, { t: 'ack', id: 'a1', ok: true, ret: true });
  assert.deepEqual(controller.calls.at(-1), ['selectSong', 'song_x', { index: 2 }]);
  assert.equal((await host.receive(trusted, { t: 'act', id: 'a2', fn: 'selectSong', args: ['x', { when: 1 }] })).error,
    'invalid');
  assert.equal((await host.receive(trusted, { t: 'act', id: 'a3', fn: 'learn' })).error, 'invalid');
  assert.equal((await host.receive(trusted, { t: 'act', id: 'a4', fn: 'scenes.go', args: [1] })).ok, true);
  assert.deepEqual(controller.calls.at(-1), ['scenes.go', 1]);
  assert.equal((await host.receive(trusted, { t: 'act', id: 'a5', fn: 'revert' })).ok, true);
  assert.equal(reverted, 1);
  canRevert = false; // round 5 follow-up: a Revert that did nothing is 'failed', never a silent ok
  assert.equal((await host.receive(trusted, { t: 'act', id: 'a5b', fn: 'revert' })).error, 'failed');
  controller.fadeOutAll = () => {
    throw new Error('boom');
  };
  assert.equal((await host.receive(trusted, { t: 'act', id: 'a6', fn: 'fadeOutAll' })).error, 'failed');
});

test('act revert without a baseline fails cleanly', async () => {
  const { host, trusted } = setup();
  assert.equal((await host.receive(trusted, { t: 'act', id: 'a1', fn: 'revert' })).error, 'failed');
});

test('the Mac\'s own changes are coalesced: at most one patch per 50 ms, tagged mac', async () => {
  const { store, host, ck, out, id } = setup();
  store.set(`songs.${id}.patch.slots.0.gain`, 0.1);
  store.set(`songs.${id}.patch.slots.0.gain`, 0.2);
  store.set(`songs.${id}.name`, 'Mac edit');
  await tick();
  ck.advance(0);
  const p1 = patches(out);
  assert.equal(p1.length, 1);
  assert.equal(p1[0].by, 'mac');
  assert.equal(p1[0].cause, null);
  assert.deepEqual(p1[0].set.map(([p]) => p).sort(), [`songs.${id}.name`, `songs.${id}.patch.slots.0.gain`]);
  assert.equal(p1[0].set.find(([p]) => p.endsWith('gain'))[1], 0.2);
  store.set(`songs.${id}.patch.slots.0.gain`, 0.3);
  await tick();
  ck.advance(PATCH_MIN_MS - 1);
  assert.equal(patches(out).length, 1, 'held for the 50 ms window');
  ck.advance(1);
  assert.equal(patches(out).length, 2);
  assert.equal(patches(out)[1].seq, 2);
  assert.ok(host.seq === 2);
});

test('patches: deletions; device-local settings and view never leave the Mac', async () => {
  const { store, host, out, ck, id } = setup();
  store.setChart(id, { text: '[C]Hi', format: 'chordpro' });
  await tick();
  ck.advance(PATCH_MIN_MS);
  store.setChart(id, null);
  store.set('settings.view', 'edit');
  store.set('settings.padFolder', '/Users/ryan/Pads');
  store.set('settings.midiInputName', 'SL88');
  await tick();
  ck.advance(PATCH_MIN_MS);
  const all = patches(out);
  assert.ok(all.some((p) => p.del.includes(`songs.${id}.chart`)));
  const text = JSON.stringify(out);
  assert.ok(!text.includes('settings.view') && !text.includes('padFolder') && !text.includes('SL88'), text);
  const snap = host.snapshot();
  for (const k of [...DEVICE_LOCAL_SETTINGS, 'view']) assert.ok(!(k in snap.lib.settings), k);
  assert.ok('performLock' in snap.lib.settings && 'monoOutput' in snap.lib.settings);
  assert.deepEqual(mirrorState(store.get()).songs, store.get().songs);
});

test('snapshot: on request (get snapshot / server need), with seq, inst and ctl; published, not acked', async () => {
  const engine = { listInstruments: () => [{ id: 'piano', name: 'Piano' }] };
  const { host, out, replies, control, store, id } = setup({ engine });
  store.set(`songs.${id}.name`, 'Before snap');
  await host.receive(control, { t: 'get', id: 'g1', what: 'snapshot' });
  const s = out.find((m) => m.t === 'snap');
  assert.ok(s);
  assert.equal(s.seq, 1, 'pending patches flushed first, so the snapshot\'s seq is exact');
  assert.equal(s.lib.songs[id].name, 'Before snap');
  assert.deepEqual(s.inst, [{ id: 'piano', name: 'Piano' }]);
  assert.equal(s.ctl.t, 'ctl');
  assert.equal(replies.length, 0);
  await host.receive({ device: null }, { t: 'need', what: 'snapshot' });
  assert.equal(out.filter((m) => m.t === 'snap').length, 2);
});

// MENU900: the instrument list went through jsonRet's 64 K-character ack cap, so a Mac with more than ~85 My Samples
// instruments (the native entry of one is ~430 characters; the built-ins are ~29 K) sent the phones `inst: []`: the
// remote's chooser was empty and every slot read "not available". The list has its own cap now, and past it the
// phones get the instruments that fit (built-ins first, as the engine lists them), never none.
test('snapshot inst: 900 My Samples instruments all reach the remote; past INST_MAX_CHARS a prefix, never []',
  async () => {
    const entry = (k) => ({ ref: { type: 'sampler', id: `user:sk-${k}` }, name: `Sound ${k} (Sunday Keys)`,
      group: 'Sunday Keys / Pads', hidden: false, params: [{ key: 'release', label: 'Release (τ)', min: 0.01, max: 8,
        default: 0.3, unit: 's', curve: 'log' }, { key: 'tone', label: 'Tone', min: 0, max: 1, default: 1,
        unit: 'lin', curve: 'lin' }], decodeOpts: { maxSec: 20 }, gainTrimDb: 0, layers: 3, range: [21, 108],
      samples: 66 });
    let list = Array.from({ length: 900 }, (_, k) => entry(k));
    const engine = { listInstruments: () => list };
    const { host, out, control } = setup({ engine });
    assert.ok(JSON.stringify(list).length > RET_MAX_CHARS, 'the list is over the ack cap');
    await host.receive(control, { t: 'get', id: 'g1', what: 'snapshot' });
    let s = out.filter((m) => m.t === 'snap').at(-1);
    assert.equal(s.inst.length, 900);
    assert.deepEqual(s.inst[899], list[899]);
    list = Array.from({ length: Math.ceil(INST_MAX_CHARS / JSON.stringify(entry(0)).length) + 50 }, (_, k) => entry(k));
    await host.receive(control, { t: 'get', id: 'g2', what: 'snapshot' });
    s = out.filter((m) => m.t === 'snap').at(-1);
    assert.ok(s.inst.length > 0 && s.inst.length < list.length, `${s.inst.length} of ${list.length}`);
    assert.ok(JSON.stringify(s.inst).length <= INST_MAX_CHARS);
    assert.deepEqual(s.inst[0], list[0]);
  });

test('snapshot inst (menu900-skeptic N1): sized from what the library leaves of snapshotMax, so the frame always fits',
  async () => {
    const entry = (k) => ({ ref: { type: 'sampler', id: `user:sk-${k}` }, name: `Klang ${k} (Sunday Keys) ü`,
      group: 'Sunday Keys / Pads', hidden: false, layers: 3, range: [21, 108], samples: 66 });
    const list = Array.from({ length: 2000 }, (_, k) => entry(k));
    const { host, out, control, store } = setup({ engine: { listInstruments: () => list } });
    const get = store.get.bind(store);
    const frame = async (big) => {
      // a library this many UTF-8 bytes bigger (2-byte characters: the byte count, not the character count, binds)
      store.get = () => ({ ...get(), bigText: 'é'.repeat(Math.round(big / 2)) });
      await host.receive(control, { t: 'get', id: `g${big}`, what: 'snapshot' });
      return out.filter((m) => m.t === 'snap').at(-1);
    };
    const bytes = (v) => Buffer.byteLength(JSON.stringify(v));
    let s = await frame(0);
    assert.equal(s.inst.length, 2000, 'a small library: every instrument');
    s = await frame(3.9e6);
    assert.ok(bytes(s) <= SNAPSHOT_MAX_BYTES, `${bytes(s)} bytes`);
    assert.ok(s.inst.length > 0 && s.inst.length < 2000, `${s.inst.length} instruments`);
    assert.deepEqual(s.inst[0], list[0], 'a prefix in the engine\'s order');
    s = await frame(SNAPSHOT_MAX_BYTES - 1000);
    assert.deepEqual(s.inst, [], 'nothing left: no instruments (the library is the server\'s to refuse)');
  });

test('MENU900 favorites: the phones get settings.favoriteInstruments in the snapshot; a phone can\'t write it',
  async () => {
    const { host, out, store, trusted, control } = setup();
    store.set('settings.favoriteInstruments', ['synth:bell', 'sampler:user:sk-1']);
    await host.receive(control, { t: 'get', id: 'g1', what: 'snapshot' });
    assert.deepEqual(out.filter((m) => m.t === 'snap').at(-1).lib.settings.favoriteInstruments,
      ['synth:bell', 'sampler:user:sk-1']);
    const a = await host.receive(trusted, { t: 'op', id: 'f1', op: 'set', path: 'settings.favoriteInstruments',
      value: [] });
    assert.equal(a.ok, false);
    assert.equal(a.error, 'mac-only');
    assert.deepEqual(store.get().settings.favoriteInstruments, ['synth:bell', 'sampler:user:sk-1']);
  });

test('get packs / bankSong: trusted only (busv2-review B1 / Q2), answered from an allowlist; unknown is invalid',
  async () => {
    const { host, control, trusted } = setup();
    assert.equal((await host.receive(control, { t: 'get', id: 'g0', what: 'packs' })).error, 'not-trusted');
    assert.equal((await host.receive(control, { t: 'get', id: 'g0b', what: 'bankSong', arg: 'p1' })).error,
      'not-trusted');
    const p = (await host.receive(trusted, { t: 'get', id: 'g1', what: 'packs' })).ret;
    assert.deepEqual(p, { enabled: true, songs: 1, packs: 1, bankSongs: 1, problems: 1,
      bank: [{ packId: 'p1', pack: 'mine', title: 'One', inLibrary: null }] });
    assert.deepEqual((await host.receive(trusted, { t: 'get', id: 'g2', what: 'bankSong', arg: 'p1' })).ret,
      { packId: 'p1' });
    assert.equal((await host.receive(trusted, { t: 'get', id: 'g3', what: 'library' })).error, 'invalid');
    assert.equal((await host.receive(control, { t: 'get', id: 'g4', what: 'library' })).error, 'invalid');
  });

test('ctl: on change, at most every 100 ms; carries lock, screen lock, baseline, edited, version', async () => {
  let onChange = null;
  let base = { id: 'b1', song: { name: 'Base' } };
  const baseline = { get: () => base, onChange: (cb) => ((onChange = cb), () => {}), revert: () => true };
  const { host, ck, out, store, trusted, id } = setup({ baseline });
  const c0 = host.flush();
  assert.equal(c0.t, 'ctl');
  assert.equal(c0.locked, false);
  assert.equal(c0.mac, '2.0.0-test');
  // round 2 S2-3: the ctl names the baseline; its song is a trusted `get baseline`
  assert.deepEqual(c0.baseline, { id: 'b1', rev: 1 });
  assert.deepEqual((await host.receive(trusted, { t: 'get', id: 'gb', what: 'baseline' })).ret,
    { id: 'b1', rev: 1, song: { name: 'Base' } });
  assert.equal((await host.receive({ device: 'd2', tier: 'control' }, { t: 'get', id: 'gb2', what: 'baseline' }))
    .error, 'not-trusted');
  assert.deepEqual(c0.status, { audio: 'running', loading: false, ready: false, recording: false, songId: null,
    cue: null, go: null, back: null, click: { on: false, counting: false, available: false }, lowResource: false,
    library: { readOnly: false } });
  assert.equal(c0.engineSlots, 4);
  store.set('settings.performLock', true);
  await tick();
  ck.advance(100);
  const c1 = out.filter((m) => m.t === 'ctl').at(-1);
  assert.equal(c1.locked, true);
  const n = out.filter((m) => m.t === 'ctl').length;
  ck.advance(500);
  assert.equal(out.filter((m) => m.t === 'ctl').length, n, 'no change, no ctl');
  base = { id: 'b2', song: { name: 'Base 2' } };
  onChange();
  ck.advance(100);
  const b2 = out.filter((m) => m.t === 'ctl').at(-1).baseline;
  assert.equal(b2.id, 'b2');
  assert.ok(b2.rev > 1, 'rev moves (round 3 N3-8: on onChange and on a new id)');
  assert.ok(out.filter((m) => m.t === 'ctl').every((m) => !m.baseline || !('song' in m.baseline)));
  await host.receive(trusted, { t: 'op', id: 'e1', op: 'set', path: `songs.${id}.name`, value: 'From phone' });
  ck.advance(100);
  assert.deepEqual(out.filter((m) => m.t === 'ctl').at(-1).edited, { songId: id, device: 'd1', name: "Ryan's iPhone" });
});

test('Edited from: a toast at most once per device per song per 30 s; the line clears on Revert and song change',
  async () => {
    const baseline = { get: () => null, onChange: () => () => {}, revert: () => true };
    const { host, ck, edited, trusted, id, store, controller } = setup({ baseline });
    const path = `songs.${id}.patch.slots.0.gain`;
    const set = (n, v) => host.receive(trusted, { t: 'op', id: `s${n}`, op: 'set', path, value: v });
    await set(1, 0.1);
    await set(2, 0.2);
    assert.equal(edited.length, 1);
    assert.deepEqual(edited[0], { device: 'd1', name: "Ryan's iPhone", songId: id, chart: false });
    await host.receive({ ...trusted, device: 'd3', name: 'Laptop' }, { t: 'op', id: 'l1', op: 'set',
      path: `songs.${id}.patch.slots.0.gain`, value: 0.3 });
    assert.equal(edited.length, 2, 'another device toasts on its own');
    ck.advance(EDITED_TOAST_MS);
    await set(3, 0.4);
    assert.equal(edited.length, 3);
    assert.equal(host.lastEditor(id).device, 'd1');
    await host.receive(trusted, { t: 'act', id: 'rv', fn: 'revert' });
    assert.equal(host.lastEditor(id), null, 'Revert ends the line');
    await set(4, 0.5);
    assert.ok(host.lastEditor(id));
    controller.dispatchEvent(new CustomEvent('songSelected', { detail: { id: 'other' } }));
    assert.equal(host.lastEditor(id), null, 'a song change ends it');
    // step 8: the controller's own Revert, and the Mac's Perform Revert (remote-mac.js calls clearEditor)
    await set(5, 0.6);
    assert.ok(host.lastEditor(id));
    controller.dispatchEvent(new CustomEvent('action', { detail: { type: 'revertSong', id } }));
    assert.equal(host.lastEditor(id), null, 'controller.revertSong ends it');
    await set(6, 0.7);
    host.clearEditor(id);
    assert.equal(host.lastEditor(id), null, 'clearEditor ends it');
    // a Mac edit never toasts
    const n = edited.length;
    store.set(`songs.${id}.patch.slots.0.gain`, 0.9);
    await tick();
    assert.equal(edited.length, n);
  });

test('events: allowlisted types and fields go out as ev; no warn text, no Mac-only action (B1)', async () => {
  const { controller, out } = setup();
  const evs = () => out.filter((m) => m.t === 'ev');
  controller.dispatchEvent(new CustomEvent('warn', { detail: { message: 'Audio stalled' } }));
  controller.dispatchEvent(new CustomEvent('action', { detail: { type: 'importBackup', path: '/Users/r/x.json' } }));
  controller.dispatchEvent(new CustomEvent('action', { detail: { type: 'deviceSettings', applied: ['midi'] } }));
  assert.equal(evs().length, 0);
  controller.dispatchEvent(new CustomEvent('action', { detail: { type: 'fadeOutAll', seconds: 6, extra: 'x' } }));
  controller.dispatchEvent(new CustomEvent('songSelected', { detail: { id: 'a', songSnapshot: { big: 1 } } }));
  assert.deepEqual(evs(), [{ t: 'ev', type: 'action', detail: { type: 'fadeOutAll', seconds: 6 } },
    { t: 'ev', type: 'songSelected', detail: { id: 'a' } }]);
});

test('meters: the subs union starts a 66 ms reader; nothing subscribed, nothing read; low-resource sends none',
  async () => {
    const reads = { td: 0, fd: 0 };
    const an = (peak) => ({
      frequencyBinCount: 1024,
      getFloatTimeDomainData: (b) => {
        reads.td++;
        b.fill(0);
        b[7] = -peak;
      },
      getFloatFrequencyData: (b) => {
        reads.fd++;
        b.fill(-50);
      },
    });
    const engine = { analyserL: an(0.5), analyserR: an(0.25), ctx: { sampleRate: 48000 } };
    const { host, ck, out, store } = setup({ engine });
    const meters = () => out.filter((m) => m.t === 'm');
    ck.advance(1000);
    assert.equal(meters().length, 0);
    await host.receive({ device: null }, { t: 'subs', meters: { slots: [1], out: true } });
    ck.advance(METER_MS * 3);
    assert.ok(meters().length >= 3);
    const d = decodeMeters(meters().at(-1));
    assert.ok(Math.abs(d.out[0] - 0.5) < 0.02 && Math.abs(d.out[1] - 0.25) < 0.02);
    assert.equal(d.slots.length, 2);
    assert.equal(d.slots[0].peak, 0, 'unsubscribed slot 0 reads the floor');
    assert.ok(Math.abs(d.slots[1].peak - 0.25) < 0.01);
    assert.equal(d.bands, null);
    assert.equal(reads.fd, 0, 'no spectrum read without rta');
    await host.receive({ device: null }, { t: 'subs', meters: { rta: true, rtaBy: ['d1'] } });
    ck.advance(METER_MS);
    assert.ok(reads.fd > 0);
    assert.equal(decodeMeters(meters().at(-1)).bands.length, 96);
    store.set('settings.lowResource', true);
    const n = meters().length;
    ck.advance(METER_MS * 4);
    assert.equal(meters().length, n, 'low-resource: no feed');
    store.set('settings.lowResource', false);
    await host.receive({ device: null }, { t: 'subs', meters: { slots: [] } });
    const m = meters().length;
    ck.advance(METER_MS * 4);
    assert.ok(meters().length <= m + 1);
    assert.equal(ck.pending() <= 2, true, 'the reader stopped');
    assert.equal(await host.receive({ device: null }, { t: 'subs', meters: { slots: [99] } }), null);
  });

test('N8: the spectrum is read only while a device the union names (rtaBy) is trusted now; levels stay for control',
  async () => {
    const reads = { fd: 0 };
    const an = {
      frequencyBinCount: 1024,
      getFloatTimeDomainData: (b) => b.fill(0.1),
      getFloatFrequencyData: (b) => {
        reads.fd++;
        b.fill(-50);
      },
    };
    const tiers = { d1: 'control', d2: 'trusted' };
    const engine = { analyserL: an, analyserR: an, ctx: { sampleRate: 48000 } };
    const { host, ck, out } = setup({ engine, tierOf: (d) => tiers[d] ?? null });
    const meters = () => out.filter((m) => m.t === 'm');
    // no rtaBy (an older server, or a forged union): no spectrum
    await host.receive({ device: null }, { t: 'subs', meters: { rta: true } });
    ck.advance(METER_MS * 3);
    assert.equal(reads.fd, 0);
    assert.equal(meters().length, 0, 'rta alone with nobody trusted: nothing is sent');
    // the union names a control device (its tier dropped meanwhile): no spectrum; its levels still go
    await host.receive({ device: null }, { t: 'subs', meters: { out: true, rta: true, rtaBy: ['d1'] } });
    ck.advance(METER_MS * 3);
    assert.equal(reads.fd, 0, 'the analyser never runs for control');
    assert.ok(meters().length >= 2);
    assert.equal(decodeMeters(meters().at(-1)).bands, null);
    assert.ok(decodeMeters(meters().at(-1)).out);
    // a trusted device: read; Make control at the Mac: reads stop at the next tick, before any new union
    await host.receive({ device: null }, { t: 'subs', meters: { out: true, rta: true, rtaBy: ['d2'] } });
    ck.advance(METER_MS * 2);
    assert.ok(reads.fd > 0);
    assert.equal(decodeMeters(meters().at(-1)).bands.length, 96);
    tiers.d2 = 'control';
    const n = reads.fd;
    ck.advance(METER_MS * 3);
    assert.equal(reads.fd, n);
    assert.equal(decodeMeters(meters().at(-1)).bands, null);
    host.dispose();
  });

test('a device cannot pose as the server (device null is only the server\'s own notices)', async () => {
  const { host, store, id } = setup();
  const before = store.get();
  assert.equal(await host.receive({ device: null }, { t: 'op', id: 'x', op: 'set', path: `songs.${id}.name`,
    value: 'x' }), null);
  assert.equal(store.get(), before);
  assert.equal(await host.receive({ device: 'd1' }, { t: 'op', id: 'y', op: 'set', path: `songs.${id}.name`,
    value: 'x' }).then((a) => a.error), 'invalid', 'no tier → invalid');
});

test('dispose stops timers and listeners', async () => {
  const { host, store, ck, out, id } = setup();
  host.dispose();
  store.set(`songs.${id}.name`, 'After');
  await tick();
  ck.advance(1000);
  assert.equal(out.length, 0);
});

test('real controller: every ACTIONS name exists; trusted cmd passes Lock, control does not', async () => {
  const store = makeStore();
  const engine = fakeEngine();
  const midi = new MidiInput({ nav: null, warn: () => {} });
  midi.access = {};
  const ctl = createController({ store, engine, midi, recorder: null, doc: fakeDoc(), nav: null, win: new EventTarget(),
    rig: null, timers: fakeTimers(), now: () => 0 });
  await ctl.start();
  await tick();
  for (const name of Object.keys(ACTIONS)) {
    if (name === 'revert') continue; // remote-host's own (the baseline)
    const fn = name.startsWith('scenes.') ? ctl.scenes[name.slice(7)] : ctl[name];
    assert.equal(typeof fn, 'function', name);
  }
  const out = [];
  const host = createRemoteHost({ store, controller: ctl, publish: (j) => out.push(j), reply: () => {},
    tierOf: () => 'trusted' });
  store.set('settings.performLock', true);
  for (let i = 0; i < 6; i++) await tick();
  const before = store.currentSong().id;
  const c = await host.receive({ device: 'd2', tier: 'control' }, { t: 'cmd', id: 'c1', cmd: 'nextSong' });
  assert.equal(c.error, 'locked');
  const t = await host.receive({ device: 'd1', tier: 'trusted' }, { t: 'cmd', id: 'c2', cmd: 'nextSong' });
  assert.equal(t.ok, true);
  for (let i = 0; i < 6; i++) await tick();
  assert.notEqual(store.currentSong().id, before);
  host.dispose();
  ctl.dispose();
});

test('real controller: a cmd refused under Lock and retried with the same id after unlock runs (busv2-review S9)',
  async () => {
    const store = makeStore();
    const midi = new MidiInput({ nav: null, warn: () => {} });
    midi.access = {};
    const ctl = createController({ store, engine: fakeEngine(), midi, recorder: null, doc: fakeDoc(), nav: null,
      win: new EventTarget(), rig: null, timers: fakeTimers(), now: () => 0 });
    await ctl.start();
    await tick();
    const host = createRemoteHost({ store, controller: ctl, publish: () => {}, reply: () => {},
      tierOf: () => 'trusted' });
    const settle = async () => {
      for (let i = 0; i < 4; i++) await tick();
    };
    store.set('settings.performLock', true);
    await settle();
    const a = await host.receive({ device: 'd1', tier: 'control' }, { t: 'cmd', id: 'r1', cmd: 'nextSong' });
    assert.equal(a.error, 'locked');
    store.set('settings.performLock', false);
    await settle();
    const before = store.currentSong().id;
    const b = await host.receive({ device: 'd1', tier: 'control' }, { t: 'cmd', id: 'r1', cmd: 'nextSong' });
    await settle();
    assert.equal(b.ok, true);
    assert.notEqual(store.currentSong().id, before, 'the retry ran');
    host.dispose();
    ctl.dispose();
  });

test('depth and reserved keys (busv2-review S4 / N4): a deep set or helper value is invalid; __proto__ keys dropped',
  async () => {
    const { store, host, trusted, id } = setup();
    const deep = (n) => {
      let v = 1;
      for (let i = 0; i < n; i++) v = { a: v };
      return v;
    };
    const segs = Array.from({ length: 60 }, () => 'a').join('.');
    const before = JSON.stringify(store.get());
    const r1 = await host.receive(trusted, { t: 'op', id: 'd1', op: 'set', path: `songs.${id}.x.${segs}`,
      value: deep(55) });
    assert.deepEqual([r1.ok, r1.error], [false, 'invalid']);
    const r2 = await host.receive(trusted, { t: 'op', id: 'd2', op: 'set', path: `songs.${id}.x`, value: deep(40) });
    assert.equal(r2.error, 'invalid');
    const r3 = await host.receive(trusted, { t: 'op', id: 'd3', op: 'setChart', args: [id, deep(40)] });
    assert.equal(r3.error, 'invalid');
    const r4 = await host.receive(trusted, { t: 'op', id: 'd4', op: 'addSong', args: [{ name: 'Deep', x: deep(40) },
      {}], ids: ['song_deep0000001'] });
    assert.equal(r4.error, 'invalid');
    assert.equal(JSON.stringify(store.get()), before, 'nothing written');
    // within the bound: written
    const ok = await host.receive(trusted, { t: 'op', id: 'd5', op: 'set', path: `songs.${id}.x`, value: deep(20) });
    assert.equal(ok.ok, true);
    // own __proto__ / constructor keys are dropped at every level (JSON.parse makes them data keys)
    const v = JSON.parse('{"ok":1,"__proto__":{"polluted":true},"n":{"constructor":{"prototype":{"p":1}},"k":2}}');
    const r5 = await host.receive(trusted, { t: 'op', id: 'd6', op: 'set', path: `songs.${id}.y`, value: v });
    assert.equal(r5.ok, true);
    const y = store.get().songs[id].y;
    assert.deepEqual(JSON.parse(JSON.stringify(y)), { ok: 1, n: { k: 2 } });
    assert.equal(Object.getPrototypeOf(y), Object.prototype);
    assert.equal({}.polluted, undefined);
  });

test('fadeOutAll seconds from a remote are clamped to 0.1..60 (busv2-review N5)', async () => {
  const { host, trusted, controller } = setup();
  for (const [i, [sent, got]] of [[-1, 0.1], [1e300, 60], [4, 4]].entries()) {
    await host.receive(trusted, { t: 'act', id: `f${i}`, fn: 'fadeOutAll', args: [sent] });
    assert.deepEqual(controller.calls.at(-1), ['fadeOutAll', got]);
  }
  assert.equal((await host.receive(trusted, { t: 'act', id: 'fx', fn: 'fadeOutAll', args: ['6'] })).error, 'invalid');
});

test('tryBankSong / keepTrial get the device tier as their own parameter, never from args (busv2-review Q1)',
  async () => {
    const { host, trusted, controller } = setup();
    await host.receive(trusted, { t: 'act', id: 't1', fn: 'tryBankSong', args: ['gb:a.json'] });
    assert.deepEqual(controller.calls.at(-1), ['tryBankSong', 'gb:a.json', { tier: 'trusted' }]);
    await host.receive(trusted, { t: 'act', id: 't2', fn: 'keepTrial', args: [] });
    assert.deepEqual(controller.calls.at(-1), ['keepTrial', {}, { tier: 'trusted' }]);
    await host.receive(trusted, { t: 'act', id: 't3', fn: 'keepTrial', args: [{ setlistId: 'set_a' }] });
    assert.deepEqual(controller.calls.at(-1), ['keepTrial', { setlistId: 'set_a' }, { tier: 'trusted' }]);
    const n = controller.calls.length;
    assert.equal((await host.receive(trusted, { t: 'act', id: 't4', fn: 'tryBankSong',
      args: ['gb:a.json', { tier: 'trusted' }] })).error, 'invalid', 'an extra arg is refused');
    assert.equal((await host.receive(trusted, { t: 'act', id: 't5', fn: 'keepTrial',
      args: [{ tier: 'trusted' }] })).error, 'invalid', 'an unknown option is refused');
    assert.equal(controller.calls.length, n);
  });

test('tierOf: the tier when the message runs wins over the stamp, never above it; a gone device is dropped (S6)',
  async () => {
    const tiers = { d1: 'trusted' };
    const { store, controller, host, id } = setup({ tierOf: (d) => tiers[d] ?? null });
    const trusted = { device: 'd1', tier: 'trusted', name: 'x' };
    assert.equal((await host.receive(trusted, { t: 'act', id: 'a1', fn: 'go' })).ok, true);
    tiers.d1 = 'control'; // Make control at the Mac while the next message sat in a queue
    assert.equal((await host.receive(trusted, { t: 'act', id: 'a2', fn: 'go' })).error, 'not-trusted');
    const before = store.get().songs[id].name;
    assert.equal((await host.receive(trusted, { t: 'op', id: 'a3', op: 'set', path: `songs.${id}.name`,
      value: 'late' })).error, 'not-trusted');
    assert.equal(store.get().songs[id].name, before);
    tiers.d1 = 'trusted';
    assert.equal((await host.receive({ ...trusted, tier: 'control' }, { t: 'act', id: 'a4', fn: 'go' })).error,
      'not-trusted', 'never raised above the stamp');
    delete tiers.d1; // removed
    assert.equal(await host.receive(trusted, { t: 'act', id: 'a5', fn: 'go' }), null);
    assert.equal(controller.calls.filter((c) => c[0] === 'go').length, 1);
  });

test('round 2 N2-5: createRemoteHost needs tierOf', () => {
  const store = createStore({ storage: memoryStorage(), requestIdle: null, warn: () => {}, autoFlush: false });
  assert.throws(() => createRemoteHost({ store, controller: new EventTarget(), publish: () => {}, reply: () => {} }),
    /tierOf is required/);
});

test('round 2 N2-7: a main-thread budget per device (100 ms/s) and for trusted in all (200 ms/s); PANIC passes',
  async () => {
    const { host, controller, ck, trusted } = setup({
      controller: (store, clk) => {
        const c = fakeController(store);
        c.transposeUp = () => { // each one takes 100 ms of main thread
          c.calls.push(['transposeUp']);
          clk.skip(100);
          return true;
        };
        return c;
      },
    });
    const act = (from, id) => host.receive(from, { t: 'act', id, fn: 'transposeUp' });
    const ran = () => controller.calls.filter((c) => c[0] === 'transposeUp').length;
    const run = async (from, n, tag) => {
      const r = [];
      for (let i = 0; i < n; i++) r.push((await act(from, `${tag}${i}`)).error || 'ok');
      return r;
    };
    // d1: its 200 ms burst (+10 ms refilled per op): 3 run, then refused
    assert.deepEqual(await run(trusted, 5, 'a'), ['ok', 'ok', 'ok', 'rate-limited', 'rate-limited']);
    // PANIC still runs (act and cmd, with or without an id), over budget
    assert.equal((await host.receive(trusted, { t: 'act', id: 'p1', fn: 'panic' })).ok, true);
    assert.equal((await host.receive(trusted, { t: 'cmd', id: 'p2', cmd: 'panic' })).ok, true);
    assert.equal((await host.receive(trusted, { t: 'act', fn: 'panic' })).ok, true);
    assert.equal(controller.calls.filter((c) => c[0] === 'panic').length, 2);
    assert.equal(controller.calls.filter((c) => c[0] === 'handleRemoteCommand').length, 1);
    // d2 has budget of its own left after 2, but the total (400 ms burst, 200 ms/s) has run out
    const d2 = { ...trusted, device: 'd2' };
    assert.deepEqual(await run(d2, 3, 'b'), ['ok', 'ok', 'rate-limited']);
    assert.equal(ran(), 5);
    // the invariant over the run: remote work ≤ the trusted pool's burst + its rate × the time passed (+ one op)
    assert.ok(ran() * 100 <= BUDGET.trustedBurstMs + (BUDGET.trustedMsPerSec * ran() * 100) / 1000 + 100);
    // a second later both run again
    ck.skip(1000);
    assert.equal((await act(trusted, 'a9')).ok, true);
    assert.equal((await act(d2, 'b9')).ok, true);
  });

test('round 2 N2-6: snapshots and patches are written with their head first', async () => {
  const pub = [];
  const store = createStore({ storage: memoryStorage(), requestIdle: null, warn: () => {}, autoFlush: false,
    debounceMs: 0 });
  const host = createRemoteHost({ store, controller: fakeController(store), publish: (j) => pub.push(j),
    reply: () => {}, tierOf: () => 'trusted' });
  await host.receive({ device: null }, { t: 'need', what: 'snapshot' });
  store.set(`songs.${store.get().settings.currentSongId}.name`, 'Head');
  host.flush();
  const snap = pub.find((j) => j.includes('"lib"'));
  const patch = pub.find((j) => j.startsWith('{"t":"patch"'));
  assert.match(snap, /^\{"t":"snap","seq":\d+,"epoch":"[0-9a-f]{12}","lib":/); // switch-on A S2: the epoch next
  assert.match(patch, /^\{"t":"patch","seq":\d+,"by":"mac"/);
  assert.deepEqual(JSON.parse(feedFrame({ t: 'patch', seq: 3 })), { t: 'patch', seq: 3 });
  host.dispose();
});

test('round 3 S3-3: control devices have their own pool (50 ms/s): band phones pressing Next can\'t starve trusted',
  async () => {
    const { host, controller, trusted } = setup({
      controller: (store, clk) => {
        const c = fakeController(store);
        c.handleRemoteCommand = (cmd, tier) => { // a song step with the Mac's re-render: 12 ms each
          c.calls.push(['handleRemoteCommand', cmd, tier]);
          clk.skip(12);
          return true;
        };
        c.transposeBy = (n) => {
          c.calls.push(['transposeBy', n]);
          clk.skip(2);
          return true;
        };
        return c;
      },
    });
    // 8 control phones, 10 Next each, in one go
    let refused = 0;
    for (let d = 0; d < 8; d++) {
      for (let i = 0; i < 10; i++) {
        const a = await host.receive({ device: `c${d}`, tier: 'control', name: 'x' },
          { t: 'cmd', id: `n${d}-${i}`, cmd: 'nextSong' });
        if (a.error === 'rate-limited') refused += 1;
      }
    }
    const ran = controller.calls.filter((c) => c[0] === 'handleRemoteCommand').length;
    assert.ok(ran * 12 <= BUDGET.controlBurstMs + 12 + 12, `control spent ${ran * 12} ms`);
    assert.ok(refused > 0);
    // Ryan's trusted phone is not touched by any of it
    for (let i = 0; i < 20; i++) {
      assert.equal((await host.receive(trusted, { t: 'act', id: `f${i}`, fn: 'transposeBy', args: [1] })).ok, true,
        `trusted edit ${i}`);
    }
    // and control PANIC still runs
    assert.equal((await host.receive({ device: 'c0', tier: 'control' }, { t: 'act', id: 'p', fn: 'panic' })).ok,
      true);
  });

test('round 3 S3-3: one song-changing action in flight per device, until its promise settles', async () => {
  let release;
  const { host, trusted } = setup({
    controller: (store) => {
      const c = fakeController(store);
      c.selectSong = () => new Promise((r) => {
        release = r;
      });
      return c;
    },
  });
  const first = host.receive(trusted, { t: 'act', id: 's1', fn: 'selectSong', args: ['a'] });
  await tick();
  assert.equal((await host.receive(trusted, { t: 'act', id: 's2', fn: 'go' })).error, 'rate-limited');
  assert.equal((await host.receive({ ...trusted, device: 'd9' }, { t: 'act', id: 's3', fn: 'go' })).ok, true,
    'another device is not held back');
  assert.equal((await host.receive(trusted, { t: 'act', id: 's4', fn: 'transposeUp' })).ok, true, 'nor other acts');
  assert.equal((await host.receive(trusted, { t: 'act', id: 's5', fn: 'panic' })).ok, true);
  release(true);
  assert.equal((await first).ok, true);
  assert.equal((await host.receive(trusted, { t: 'act', id: 's6', fn: 'go' })).ok, true);
});

// round 4 S4-2: the probe is a task on the test clock; a timer queued ahead of it at the same time stands for the
// main thread being busy (it moves the clock before the probe runs)
const clockProbe = (ck) => (cb) => ck.timers.setTimeout(cb, 0);
const busy = (ck, at, ms) => ck.timers.setTimeout(() => ck.skip(ms), at);

test('round 3 S3-3 / round 4 S4-1: while the main thread is busy, remote work waits; control at a lower threshold',
  async () => {
    const { host, ck, trusted, control } = setup({ probe: clockProbe });
    assert.equal((await host.receive(trusted, { t: 'act', id: 'a1', fn: 'transposeUp' })).ok, true); // starts it
    busy(ck, LAG_TICK_MS, LAG_CONTROL_MS + 10); // 35 ms busy when the next probe is posted
    ck.advance(LAG_TICK_MS);
    assert.equal((await host.receive(control, { t: 'cmd', id: 'c1', cmd: 'droneOff' })).error, 'rate-limited');
    assert.equal((await host.receive(trusted, { t: 'act', id: 'a2', fn: 'transposeUp' })).ok, true, 'under 50 ms');
    busy(ck, LAG_TICK_MS, LAG_MAX_MS + 30); // 80 ms busy: trusted waits too
    ck.advance(LAG_TICK_MS);
    assert.equal((await host.receive(trusted, { t: 'act', id: 'a3', fn: 'transposeUp' })).error, 'rate-limited');
    assert.equal((await host.receive(trusted, { t: 'cmd', id: 'a4', cmd: 'panic' })).ok, true);
    assert.equal((await host.receive(control, { t: 'cmd', id: 'c2', cmd: 'panic' })).ok, true);
    ck.advance(LAG_TICK_MS); // idle again
    assert.equal((await host.receive(trusted, { t: 'act', id: 'a5', fn: 'transposeUp' })).ok, true);
    assert.equal((await host.receive(control, { t: 'cmd', id: 'c3', cmd: 'droneOff' })).ok, true);
  });

test('round 4 S4-2: timers 1 s late (a throttled, screen-locked page) with an idle main thread: trusted edits all go',
  async () => {
    const { host, ck, trusted } = setup({ probe: clockProbe });
    const r = [];
    for (let i = 0; i < 25; i++) {
      r.push((await host.receive(trusted, { t: 'act', id: `t${i}`, fn: 'transposeUp' })).error || 'ok');
      ck.skip(1000); // nothing ran for a second: the governor's tick is a second late
      ck.advance(0); // …and runs now, late; its probe runs at once (the thread is idle)
    }
    assert.deepEqual([...new Set(r)], ['ok']);
  });

// lane PL8, midway review M3: acts arrive by IPC (evaluateJavaScript / callAsyncJavaScript) and run ahead of a probe
// the page already queued, so a probe can starve while work runs. A probe still out longer than the tier's threshold
// is a lag of that age (fail closed); before, a reading older than LAG_FRESH_MS counted as none, so a probe starved
// past it read as "not lagging". The probe here is held by the test (the main thread never reaches it) and let go.
const heldProbe = (list) => () => (cb) => {
  list.push(cb);
};

// the M3 scenario (below)
async function m3(held) {
  const { host, ck, trusted, control } = setup({ probe: heldProbe(held) });
  assert.equal((await host.receive(trusted, { t: 'act', id: 'b1', fn: 'transposeUp' })).ok, true, 'no reading');
  assert.equal(held.length, 1, 'its probe is out');
  ck.skip(LAG_CONTROL_MS + 5); // 30 ms of IPC work ahead of the probe
  assert.equal((await host.receive(control, { t: 'cmd', id: 'c1', cmd: 'droneOff' })).error, 'rate-limited',
    'control: out past 25 ms');
  assert.equal((await host.receive(trusted, { t: 'act', id: 'b2', fn: 'transposeUp' })).ok, true,
    'trusted: not past 50 ms yet');
  ck.skip(LAG_MAX_MS); // 80 ms
  assert.equal((await host.receive(trusted, { t: 'act', id: 'b3', fn: 'transposeUp' })).error, 'rate-limited');
  ck.skip(400); // starved past LAG_FRESH_MS: still no answer, still lag (it read as none before)
  assert.equal((await host.receive(trusted, { t: 'act', id: 'b4', fn: 'transposeUp' })).error, 'rate-limited');
  assert.equal((await host.receive(trusted, { t: 'cmd', id: 'p1', cmd: 'panic' })).ok, true, 'PANIC still runs');
  assert.equal(held.length, 1, 'one probe at a time');
  held.shift()(); // the main thread gets to it: a 480 ms reading, fresh for LAG_FRESH_MS
  assert.equal((await host.receive(trusted, { t: 'act', id: 'b5', fn: 'transposeUp' })).error, 'rate-limited');
  ck.skip(300); // the reading is stale; a new probe goes out with the next act and is answered at once
  assert.equal((await host.receive(trusted, { t: 'act', id: 'b6', fn: 'transposeUp' })).ok, true, 'idle again');
  held.shift()();
  assert.equal((await host.receive(trusted, { t: 'act', id: 'b7', fn: 'transposeUp' })).ok, true);
}

// PL8B (skeptic R2-2): these refusals are routine (any act queued behind a heavy one makes them), so the probe that is
// starved but answered logs nothing; only a give-up does (the S2 test below)
test('PL8 M3: a probe starved past the threshold reads as lag (fail closed), for the act burst that starves it',
  async () => {
    const held = [];
    const warns = [];
    const warn = console.warn;
    console.warn = (...a) => warns.push(a.join(' '));
    try {
      await m3(held);
    } finally {
      console.warn = warn;
    }
    assert.deepEqual(warns, [], 'a routine fail-closed refusal logs nothing (R2-2)');
  });

// lane PL8, skeptic S2: a probe that is never answered must not wedge the governor (fail closed for good). After
// LAG_GIVEUP_MS it is given up: that act is still refused (a reading of its age), its late answer is ignored, the
// next act posts a fresh probe, and the give-up is logged once per host (PL8B, skeptic R2-2: the give-up, not a
// refusal while a probe is out).
test('PL8 S2: a lost probe is given up after LAG_GIVEUP_MS; the next act probes again; logged once', async () => {
  const held = [];
  let posted = 0;
  // the first probe and a later one are lost (held, never answered unless the test does); the rest are answered at
  // once. Two lost probes, two spells of refusals: still one warning
  const probe = () => (cb) => {
    posted++;
    if (posted === 1 || posted === 20) held.push(cb);
    else cb();
  };
  const warns = [];
  const warn = console.warn;
  console.warn = (...a) => warns.push(a.join(' '));
  try {
    const { host, ck, trusted } = setup({ probe });
    const r = [];
    for (let i = 0; i < 60; i++) { // one act a second for a minute
      r.push((await host.receive(trusted, { t: 'act', id: 's2-' + i, fn: 'transposeUp' })).ok === true);
      ck.skip(1000);
    }
    const refused = r.filter((x) => !x).length;
    assert.ok(refused >= 2 && refused <= 4, `${refused} of 60 refused (want 1 or 2 while each lost probe was out)`);
    assert.ok(posted >= 21, `new probes were posted after the lost ones (posted ${posted})`);
    assert.equal(held.length, 2, 'two probes were lost');
    assert.equal(r[r.length - 1], true, 'the governor works again');
    held.shift()(); // the lost probes' late answers: ignored, not a 60 s reading
    held.shift()();
    assert.equal(host.lag().ms < LAG_GIVEUP_MS * 2, true, `late answer ignored (lag ${host.lag().ms} ms)`);
    assert.equal((await host.receive(trusted, { t: 'act', id: 's2-late', fn: 'transposeUp' })).ok, true);
    // two give-ups, one line (once per host), and it names the give-up (R2-2)
    assert.equal(warns.length, 1, `logged once: ${JSON.stringify(warns)}`);
    assert.match(warns[0],
      /gave up on the lag probe: no answer after \d+ ms \(lost, or the page was blocked that long\)/);
  } finally {
    console.warn = warn;
  }
});

test('PL8 M4: lag() reads the governor: the last reading, its age, the probe out', async () => {
  const held = [];
  const { host, ck, trusted } = setup({ probe: heldProbe(held) });
  assert.deepEqual(host.lag(), { ms: 0, ageMs: Infinity, outMs: null }, 'nothing measured yet');
  await host.receive(trusted, { t: 'act', id: 'l1', fn: 'transposeUp' });
  ck.skip(70);
  assert.deepEqual(host.lag(), { ms: 0, ageMs: Infinity, outMs: 70 });
  held.shift()();
  ck.skip(10);
  assert.deepEqual(host.lag(), { ms: 70, ageMs: 10, outMs: null });
});

test('round 3 S3-1: a control device\'s act panic runs, under Lock and the screen lock too', async () => {
  let screen = false;
  const { store, host, control, controller } = setup({ screenLocked: () => screen });
  for (const [lock, scr] of [[false, false], [true, false], [false, true], [true, true]]) {
    store.set('settings.performLock', lock);
    screen = scr;
    const n = controller.calls.filter((c) => c[0] === 'panic').length;
    assert.equal((await host.receive(control, { t: 'act', id: `p${lock}${scr}`, fn: 'panic', args: [] })).ok, true);
    assert.equal(controller.calls.filter((c) => c[0] === 'panic').length, n + 1);
    assert.equal((await host.receive(control, { t: 'act', id: `g${lock}${scr}`, fn: 'go' })).error, 'not-trusted');
    assert.equal((await host.receive(control, { t: 'act', id: `q${lock}${scr}`, fn: 'panic', args: [1] })).error,
      'not-trusted', 'with args it is an ordinary act');
  }
});

test('round 3 N3-7 / N3-8: no pack names in ctl.trial; the baseline song is serialized only for get baseline',
  async () => {
    let reads = 0;
    const song = { name: 'Base' };
    const watched = new Proxy(song, { get: (o, k) => (k === 'toJSON' ? undefined : (reads++, o[k])) });
    const baseline = { get: () => ({ id: 'b1', song: watched }), onChange: () => () => {}, revert: () => true };
    const { host, trusted } = setup({
      baseline,
      controller: (store) => {
        const c = fakeController(store);
        c.trial = () => ({ id: 'trial:1', packId: 'gb-private:a.json', pack: 'gb-private', title: 'A', key: 'C',
          bpm: 70, playing: true, prev: null });
        return c;
      },
    });
    const c0 = host.flush();
    assert.deepEqual(c0.trial, { id: 'trial:1', title: 'A', artist: null, key: 'C', bpm: 70, playing: true,
      prev: null });
    assert.ok(!JSON.stringify(c0).includes('gb-private'));
    for (let i = 0; i < 5; i++) host.flush();
    assert.equal(reads, 0, 'the ctl never reads the song');
    const g = await host.receive(trusted, { t: 'get', id: 'gb', what: 'baseline' });
    assert.deepEqual(g.ret.song, { name: 'Base' });
    assert.ok(reads > 0);
  });

test('round 3 S3-2: in the server\'s order (PANIC, the queue, PANIC again) a click started just before is off',
  async () => {
    const run = async (msgs) => {
      const store = makeStore();
      const midi = new MidiInput({ nav: null, warn: () => {} });
      midi.access = {};
      const engine = fakeEngine();
      let running = false; // the engine's metronome
      engine.clickStart = () => (running = true);
      engine.clickStop = () => !(running = false);
      engine.clickState = () => ({ running });
      const ctl = createController({ store, engine, midi, recorder: null, doc: fakeDoc(), nav: null,
        win: new EventTarget(), rig: null, timers: fakeTimers(), now: () => 0 });
      await ctl.start();
      store.set(`songs.${store.currentSong().id}.tempo`, 90);
      for (let i = 0; i < 6; i++) await tick();
      const host = createRemoteHost({ store, controller: ctl, publish: () => {}, reply: () => {},
        tierOf: () => 'trusted' });
      for (const m of msgs) {
        await host.receive({ device: 'd1', tier: 'trusted', name: 'x' }, m);
        for (let i = 0; i < 6; i++) await tick();
      }
      const on = running;
      host.dispose();
      ctl.dispose();
      return on;
    };
    const panic = { t: 'cmd', id: 'c3', cmd: 'panic' };
    const click = { t: 'act', id: 'c2', fn: 'startClick', args: [] };
    const drone = { t: 'cmd', id: 'c1', cmd: 'droneOn' };
    assert.equal(await run([panic, drone, click]), true, 'PANIC first alone: the click starts after it');
    assert.equal(await run([panic, drone, click, { t: 'cmd', cmd: 'panic' }]), false, 'PANIC again: it is off');
  });

test('round 3 S3-3: song-changing actions cost at least SERIAL_MIN_MS, so their async work is bounded too',
  async () => {
    const { host, trusted, controller } = setup({
      controller: (store) => {
        const c = fakeController(store);
        c.selectSong = async () => { // what runs between its awaits can't be timed
          await tick();
          c.calls.push(['selectSong']);
          return true;
        };
        return c;
      },
    });
    const r = [];
    for (let i = 0; i < 10; i++) {
      r.push((await host.receive(trusted, { t: 'act', id: `s${i}`, fn: 'selectSong', args: ['a'] })).error || 'ok');
    }
    const ok = r.filter((x) => x === 'ok').length;
    assert.equal(ok, Math.ceil(BUDGET.deviceBurstMs / SERIAL_MIN_MS), r.join());
    assert.equal(controller.calls.filter((c) => c[0] === 'selectSong').length, ok);
  });

test('round 4 S4-1: 3 control phones at 10 Next/s, each switch 40 ms of main thread: no trusted edit is refused',
  async () => {
    let pending = null;
    let switches = 0;
    const { host, ck, trusted, controller } = setup({
      probe: clockProbe,
      controller: (store, clk) => {
        const c = fakeController(store);
        c.handleRemoteCommand = (cmd, tier) => {
          c.calls.push(['handleRemoteCommand', cmd.type, tier]);
          if (cmd.type === 'nextSong') { // the switch runs as one main-thread task after the call
            pending = new Promise((resolve) => clk.timers.setTimeout(() => {
              clk.skip(40);
              switches += 1;
              resolve(true);
            }, 0));
          }
          return true;
        };
        c.switchPromise = () => pending;
        c.transposeBy = (n) => (c.calls.push(['transposeBy', n]), true);
        return c;
      },
    });
    const phones = [0, 1, 2].map((i) => ({ device: `c${i}`, tier: 'control', name: `phone ${i}` }));
    let trustedRefused = 0;
    let controlRefused = 0;
    for (let step = 0; step < 30; step++) { // 3 s in 100 ms steps
      for (const p of phones) {
        const a = await host.receive(p, { t: 'cmd', id: `n${step}`, cmd: 'nextSong' });
        if (!a.ok) controlRefused += 1;
      }
      const e = await host.receive(trusted, { t: 'act', id: `e${step}`, fn: 'transposeBy', args: [1] });
      if (!e.ok) trustedRefused += 1;
      ck.advance(100);
      for (let i = 0; i < 3; i++) await tick();
    }
    assert.equal(trustedRefused, 0);
    assert.ok(controlRefused > 0);
    // control switches ≤ the control pool: its burst + 50 ms/s over 3 s, at 40 ms each (+ one in budget)
    assert.ok(switches * 40 <= BUDGET.controlBurstMs + BUDGET.controlMsPerSec * 3 + 40, `${switches} switches`);
    assert.ok(controller.calls.filter((c) => c[0] === 'transposeBy').length === 30);
  });

test('round 4 S4-1: a D34 cmd song change is held until its switch settles, per device', async () => {
  let release = null;
  const { host, trusted, control } = setup({
    controller: (store) => {
      const c = fakeController(store);
      c.handleRemoteCommand = () => {
        if (!release) c.pending = new Promise((r) => (release = r));
        return true;
      };
      c.switchPromise = () => c.pending || null;
      return c;
    },
  });
  assert.deepEqual([...SERIAL_CMDS], ['nextSong', 'prevSong']);
  assert.equal((await host.receive(control, { t: 'cmd', id: 'a', cmd: 'nextSong' })).ok, true);
  assert.equal((await host.receive(control, { t: 'cmd', id: 'b', cmd: 'prevSong' })).error, 'rate-limited');
  assert.equal((await host.receive(control, { t: 'cmd', id: 'c', cmd: 'droneOn' })).ok, true, 'not a song change');
  assert.equal((await host.receive(control, { t: 'cmd', id: 'p', cmd: 'panic' })).ok, true);
  assert.equal((await host.receive(trusted, { t: 'cmd', id: 'd', cmd: 'nextSong' })).ok, true, 'another device');
  assert.equal((await host.receive(trusted, { t: 'cmd', id: 'd2', cmd: 'nextSong' })).error, 'rate-limited');
  release(true);
  await tick();
  await tick();
  assert.equal((await host.receive(trusted, { t: 'cmd', id: 'e', cmd: 'nextSong' })).ok, true, 'settled: free again');
});

// ---- D52 (Ryan 2026-11-29): the charts level, and a held chart for the song the Mac is playing
function playingSetup(o = {}) {
  let playingId = null;
  const ref = {};
  const r = setup({
    ...o,
    controller: (store) => {
      const c = fakeController(store);
      c.songState = (id) => ({ state: id === playingId ? 'playing' : 'ready', load: 'ready', cued: false,
        going: false });
      c.onStatus = (cb) => { // REVIEW-7 S7-1: the status names the song that plays ("a song change")
        ref.status = cb;
        cb({ audio: 'running' });
        return () => {};
      };
      ref.c = c;
      return c;
    },
  });
  // NITS R2-N2: the Mac's chart view shows settings.currentSongId, which counts as on screen too. The cases here
  // write `id` as a song not on screen, so the Mac's current song starts as another one (the last), and play() moves
  // it, as the real controller does
  const ids = Object.keys(r.store.get().songs);
  r.store.set('settings.currentSongId', ids[ids.length - 1]);
  r.play = (id) => {
    playingId = id;
    r.store.set('settings.currentSongId', id);
    ref.status?.({ audio: 'running', songId: id });
    ref.c.dispatchEvent(new Event('statechange'));
  };
  r.charts = { device: 'd3', tier: 'charts', name: 'Guest', session: 3 };
  return r;
}
const chart = (text) => ({ text, format: 'chordpro' });

test('D52: the charts level sets charts and notes only, under Lock too (S5); tierOf never raises it',
  async () => {
    const { store, host, id, charts } = playingSetup({ tierOf: (d) => (d === 'd3' ? 'charts' : 'trusted') });
    let a = await host.receive(charts, { t: 'op', id: 'k1', op: 'set', path: `songs.${id}.notes`, value: 'Capo 2' });
    assert.equal(a.ok, true);
    assert.equal(store.get().songs[id].notes, 'Capo 2');
    a = await host.receive(charts, { t: 'op', id: 'k2', op: 'setChart', args: [id, chart('{title: X}\n[G]Hi')] });
    assert.equal(a.ok, true);
    assert.equal(store.get().songs[id].chart.text, '{title: X}\n[G]Hi');
    for (const [k, msg] of [['k3', { op: 'set', path: `songs.${id}.name`, value: 'x' }],
      ['k4', { op: 'addSong', args: [null, {}], ids: ['song_x000000000001'] }],
      ['k5', { op: 'set', path: `songs.${id}.patch.slots.0.gain`, value: 0.1 }]]) {
      a = await host.receive(charts, { t: 'op', id: k, ...msg });
      assert.equal(a.error, 'not-trusted', k);
    }
    assert.equal((await host.receive(charts, { t: 'act', id: 'k6', fn: 'go', args: [] })).error, 'not-trusted');
    store.set('settings.performLock', true);
    // Ryan 2026-11-29 (switch-on S5): charts and notes are saved under Lock too; everything else stays refused
    a = await host.receive(charts, { t: 'op', id: 'k7', op: 'set', path: `songs.${id}.notes`, value: 'locked' });
    assert.equal(a.ok, true);
    assert.equal(store.get().songs[id].notes, 'locked');
    a = await host.receive(charts, { t: 'op', id: 'k7b', op: 'set', path: `songs.${id}.name`, value: 'x' });
    assert.equal(a.error, 'not-trusted');
    a = await host.receive(charts, { t: 'cmd', id: 'k7c', cmd: 'nextSong' });
    assert.equal(a.error, 'locked');
    // a message stamped trusted whose device is charts now runs as charts (never above the tier now)
    store.set('settings.performLock', false);
    a = await host.receive({ ...charts, tier: 'trusted' }, { t: 'op', id: 'k8', op: 'set', path: `songs.${id}.name`,
      value: 'x' });
    assert.equal(a.error, 'not-trusted');
  });

// ---- D56 (Ryan 2026-11-30): a chart write to the song on the Mac's screen needs the page's "Update it live?"
test('D56: a chart write to the song on screen without `live` is refused need-confirm (nothing written or sent); '
  + 'with it, written at once, tagged; another song needs nothing; notes never ask', async () => {
  const { store, host, id, out, charts, play } = playingSetup({
    tierOf: (d) => (d === 'd3' ? 'charts' : 'trusted') });
  assert.equal(LIVE_FLAG, 'live');
  store.setChart(id, chart('old'));
  play(id);
  const other = Object.keys(store.get().songs).find((x) => x !== id);
  const shown = () => store.getSong(id).chartHistory.list.at(-1).id;
  host.flush(); // the Mac's own chart above goes out first
  const asks = [
    { op: 'setChart', args: [id, chart('new')] },
    { op: 'set', path: `songs.${id}.chart`, value: chart('new') },
    { op: 'chartHistory', args: [id, 'undo', shown()] },
  ];
  let n = 0;
  for (const m of asks) {
    const before = patches(out).length;
    const a = await host.receive(charts, { t: 'op', id: `a${++n}`, ...m });
    assert.deepEqual(a, { t: 'ack', id: `a${n}`, ok: false, error: 'need-confirm',
      ret: { needConfirm: true, songId: id } }, m.op);
    assert.equal(store.getSong(id).chart.text, 'old', `${m.op}: nothing written`);
    host.flush();
    assert.equal(patches(out).length, before, `${m.op}: nothing published`);
  }
  // confirmed: written at once (no hold, no waiting for the song to end), the patch tagged with the device
  const before = patches(out).length;
  let a = await host.receive(charts, { t: 'op', id: 'l1', op: 'setChart', args: [id, chart('live')], live: true });
  assert.deepEqual(a.ret, { ok: true });
  assert.equal(store.getSong(id).chart.text, 'live');
  assert.ok(patches(out).slice(before).some((x) => x.by === 'd3' && x.set.some(([p]) => p === `songs.${id}.chart`)));
  assert.equal(store.getSong(id).chartHistory.list.at(-1).dev, 'd3');
  a = await host.receive(charts, { t: 'op', id: 'l2', op: 'chartHistory', args: [id, 'undo', shown()], live: true });
  assert.equal(a.ok, true);
  assert.equal(store.getSong(id).chart.text, 'old');
  a = await host.receive(charts, { t: 'op', id: 'l3', op: 'set', path: `songs.${id}.chart`, value: chart('raw'),
    live: true });
  assert.equal(a.ok, true);
  assert.equal(store.getSong(id).chart.text, 'raw');
  // `live` must be true itself
  a = await host.receive(charts, { t: 'op', id: 'l4', op: 'setChart', args: [id, chart('x')], live: 'yes' });
  assert.equal(a.error, 'need-confirm');
  // a song not on screen: at once, no flag needed; a `live` flag there is harmless
  a = await host.receive(charts, { t: 'op', id: 'o1', op: 'setChart', args: [other, chart('other')] });
  assert.equal(a.ok, true);
  a = await host.receive(charts, { t: 'op', id: 'o2', op: 'setChart', args: [other, chart('other 2')], live: true });
  assert.equal(a.ok, true);
  assert.equal(store.getSong(other).chart.text, 'other 2');
  // notes (and their history steps) never ask (Ryan's earlier answer)
  a = await host.receive(charts, { t: 'op', id: 'n1', op: 'set', path: `songs.${id}.notes`, value: 'Capo 2' });
  assert.equal(a.ok, true);
  assert.equal(store.getSong(id).notes, 'Capo 2');
  const nv = store.getSong(id).notesHistory.list.at(-1).id;
  a = await host.receive(charts, { t: 'op', id: 'n2', op: 'notesHistory', args: [id, 'undo', nv] });
  assert.notEqual(a.error, 'need-confirm');
  // the song changes: the old one needs nothing, the new one asks
  play(other);
  assert.equal((await host.receive(charts, { t: 'op', id: 'c1', op: 'setChart', args: [id, chart('after')] })).ok,
    true);
  assert.equal((await host.receive(charts, { t: 'op', id: 'c2', op: 'setChart', args: [other, chart('y')] })).error,
    'need-confirm');
});

test('D56: full access asks too; under Perform Lock and the screen lock a confirmed charts-level write goes at '
  + 'once; D52’s hold is gone (no ctl chartPending, no applyPendingChart, no pendingChart get)', async () => {
  let screen = false;
  const { store, host, id, charts, trusted, play } = playingSetup({
    tierOf: (d) => (d === 'd3' ? 'charts' : 'trusted'), screenLocked: () => screen });
  store.setChart(id, chart('old'));
  play(id);
  let a = await host.receive(trusted, { t: 'op', id: 't1', op: 'setChart', args: [id, chart('ryan')] });
  assert.equal(a.error, 'need-confirm', 'full access is asked as well');
  a = await host.receive(trusted, { t: 'op', id: 't2', op: 'setChart', args: [id, chart('ryan')], live: true });
  assert.equal(a.ok, true);
  store.set('settings.performLock', true);
  a = await host.receive(charts, { t: 'op', id: 'k1', op: 'setChart', args: [id, chart('locked')] });
  assert.equal(a.error, 'need-confirm');
  a = await host.receive(charts, { t: 'op', id: 'k2', op: 'setChart', args: [id, chart('locked')], live: true });
  assert.equal(a.ok, true);
  assert.equal(store.getSong(id).chart.text, 'locked', 'Perform Lock: in place, at once');
  store.set('settings.performLock', false);
  screen = true;
  a = await host.receive(charts, { t: 'op', id: 'k3', op: 'setChart', args: [id, chart('screen')], live: true });
  assert.equal(a.ok, true);
  assert.equal(store.getSong(id).chart.text, 'screen', 'the screen lock: the same');
  screen = false;
  assert.equal(host.flush()?.chartPending, undefined, 'no chartPending in ctl');
  assert.equal(typeof host.pendingCharts, 'undefined');
  assert.equal(typeof host.applyPendingChart, 'undefined');
  assert.equal((await host.receive(trusted, { t: 'act', id: 'q1', fn: 'applyPendingChart', args: [id] })).error,
    'invalid');
  assert.equal((await host.receive(trusted, { t: 'get', id: 'q2', what: 'pendingChart', arg: id })).error,
    'invalid');
  // the server's tier notice still arrives (S7-1's); nothing is held, so it changes nothing
  assert.equal(await host.receive({ device: null }, { t: 'tier', device: 'd3', tier: 'control' }), null);
});

test('D56: a remote’s chart write tells the Mac with `chart: true`, every time (the "Chart updated by" toast); other '
  + 'edits keep R6’s once per 30 s', async () => {
  const { store, host, id, charts, play, edited } = playingSetup({
    tierOf: (d) => (d === 'd3' ? 'charts' : 'trusted') });
  play(id);
  for (const [k, t] of [['e1', 'one'], ['e2', 'two']]) {
    await host.receive(charts, { t: 'op', id: k, op: 'setChart', args: [id, chart(t)], live: true });
  }
  assert.deepEqual(edited.map((e) => [e.songId, e.name, e.chart]), [[id, 'Guest', true], [id, 'Guest', true]]);
  await host.receive(charts, { t: 'op', id: 'e3', op: 'set', path: `songs.${id}.notes`, value: 'n1' });
  await host.receive(charts, { t: 'op', id: 'e4', op: 'set', path: `songs.${id}.notes`, value: 'n2' });
  assert.equal(edited.length, 2, 'notes: within the 30 s of the last toast, no second one');
  assert.equal(store.getSong(id).chart.text, 'two');
});

test('REVIEW-7 PoC: the charts level\'s fence on a real store; N7-3: refusals are errors, inherited names no songs',
  async () => {
    const { store, host, id, charts } = playingSetup({ tierOf: (d) => (d === 'd3' ? 'charts' : 'trusted') });
    const other = Object.keys(store.get().songs).find((x) => x !== id);
    const c = { text: '[C]Amazing [G]grace', format: 'chordpro' };
    const cases = [
      [{ op: 'set', path: `songs.${id}.chart`, value: c }, 'ok'],
      [{ op: 'set', path: `songs.${id}.notes`, value: 'capo 2' }, 'ok'],
      [{ op: 'set', path: `songs.${id}.name`, value: 'X' }, 'not-trusted'],
      [{ op: 'set', path: `songs.${id}.chart.text`, value: 'x' }, 'not-trusted'],
      [{ op: 'set', path: `songs.${id}.patch.fx.master.volume`, value: 0 }, 'not-trusted'],
      [{ op: 'set', path: 'songs.__proto__.chart', value: c }, 'not-trusted'],
      [{ op: 'set', path: 'songs.hasOwnProperty.chart', value: c }, 'invalid'],
      [{ op: 'set', path: 'songs.toString.notes', value: 'x' }, 'invalid'],
      [{ op: 'set', path: 'songs.nosuch_song.chart', value: c }, 'invalid'],
      [{ op: 'set', path: 'settings.performLock', value: false }, 'not-trusted'],
      [{ op: 'set', path: 'slots.0.gain', value: 0 }, 'not-trusted'],
      [{ op: 'setChart', args: [other, c] }, 'ok'],
      [{ op: 'setChart', args: ['hasOwnProperty', c] }, 'invalid'], // N7-3: was ok null
      [{ op: 'setChart', args: ['nosuch_song', c] }, 'invalid'], // N7-3: was ok null
      [{ op: 'setChart', args: [other, { text: '' }] }, 'invalid'], // an empty chart
      [{ op: 'setChart', args: [id, c, 'extra'] }, 'invalid'],
      [{ op: 'setChart', args: [id, c], ids: ['song_aaaaaaa1'] }, 'invalid'],
      [{ op: 'addSong', args: [null, { name: 'x' }], ids: ['song_bbbbbbb1'] }, 'not-trusted'],
      [{ op: 'deleteSong', args: [other] }, 'not-trusted'],
    ];
    let n = 0;
    for (const [m, want] of cases) {
      const a = await host.receive(charts, { t: 'op', id: `o${++n}`, ...m });
      assert.equal(a.ok ? 'ok' : a.error, want, JSON.stringify(m));
    }
    assert.deepEqual((await host.receive(charts, { t: 'op', id: 'ok1', op: 'setChart', args: [other, c] })).ret,
      { ok: true });
    for (const [m, want] of [[{ t: 'act', fn: 'applyPendingChart', args: [id] }, 'not-trusted'],
      [{ t: 'act', fn: 'selectSong', args: [other] }, 'not-trusted'], [{ t: 'get', what: 'packs' }, 'not-trusted'],
      [{ t: 'get', what: 'baseline' }, 'not-trusted'], [{ t: 'get', what: 'pendingChart', arg: id }, 'invalid']]) {
      const a = await host.receive(charts, { id: `x${++n}`, ...m });
      assert.equal(a.ok ? 'ok' : a.error, want, JSON.stringify(m));
    }
    assert.equal(({}).chart, undefined);
    assert.equal(({}).notes, undefined);
    assert.equal(store.setChart('hasOwnProperty', c).code, 'no-song'); // the store: own songs only
    assert.equal(store.setChart(id, { text: '' }).code, 'invalid');
  });

test('N7-6: the charts level spends its own pool, not full access\'s', async () => {
  assert.ok(BUDGET.chartsMsPerSec > 0 && BUDGET.chartsBurstMs <= BUDGET.trustedBurstMs);
  const { store, host, id, ck, charts, trusted } = playingSetup({ tierOf: (d) => (d === 'd3' ? 'charts'
    : 'trusted') });
  store.subscribe(() => ck.skip(60)); // each write takes 60 ms of the main thread
  const res = [];
  for (let i = 0; i < 4; i++) {
    const msg = { t: 'op', id: `p${i}`, op: 'set', path: `songs.${id}.notes`, value: `n${i}` };
    const a = await host.receive(charts, msg);
    res.push(a.ok ? 'ok' : a.error);
    store.flush();
  }
  assert.ok(res.includes('rate-limited'), res.join(','));
  const t = await host.receive(trusted, { t: 'op', id: 't1', op: 'set', path: `songs.${id}.notes`, value: 'Ryan' });
  assert.equal(t.ok, true, 'full access still has its own share');
});

test('switch-on A S2: every snap and ctl carries the feed epoch; a new host (the Mac page reloaded) has another',
  async () => {
    const a = setup();
    const b = setup();
    assert.match(a.host.epoch, /^[0-9a-f]{12}$/);
    assert.notEqual(a.host.epoch, b.host.epoch);
    assert.equal(a.host.snapshot().epoch, a.host.epoch);
    assert.equal(a.host.snapshot().ctl.epoch, a.host.epoch);
    a.store.set('settings.performLock', true); // a ctl field changes: a ctl goes out
    a.host.flush();
    const ctl = a.out.filter((m) => m.t === 'ctl').at(-1);
    assert.ok(ctl);
    assert.equal(ctl.epoch, a.host.epoch);
    a.host.dispose();
    b.host.dispose();
  });

test('D55 review S4 / S2: a remote’s version keeps its device id (one named “this Mac” shows as remote); a stale '
  + 'history step from a remote is refused `stale`, a step with no version `invalid`', async () => {
  const { store, host, id, charts } = playingSetup({
    tierOf: (d) => (d === 'd3' || d === 'd4' ? 'charts' : 'trusted') });
  const spoof = { device: 'd4', tier: 'charts', name: 'this Mac', session: 4 };
  store.setChart(id, chart('Mac’s'));
  let a = await host.receive(spoof, { t: 'op', id: 's1', op: 'setChart', args: [id, chart('spoofed')] });
  assert.equal(a.ok, true);
  const e = store.getSong(id).chartHistory.list.at(-1);
  assert.deepEqual([e.by, e.dev], ['this Mac (remote)', 'd4']);
  await host.receive(charts, { t: 'op', id: 's2', op: 'set', path: `songs.${id}.notes`, value: 'Capo 2' });
  assert.equal(store.getSong(id).notesHistory.list.at(-1).dev, 'd3', 'a raw set too');
  const shown = store.getSong(id).chartHistory.list.at(-1).id;
  a = await host.receive(charts, { t: 'op', id: 's3', op: 'chartHistory', args: [id, 'undo', shown] });
  assert.equal(a.ok, true);
  assert.equal(store.getSong(id).chart.text, 'Mac’s');
  a = await host.receive(spoof, { t: 'op', id: 's4', op: 'chartHistory', args: [id, 'undo', shown] });
  assert.equal(a.error, 'stale', 'the same tap from another phone: not a second step');
  assert.equal(store.getSong(id).chart.text, 'Mac’s');
  a = await host.receive(charts, { t: 'op', id: 's5', op: 'chartHistory', args: [id, 'undo'] });
  assert.equal(a.error, 'invalid');
});

test('re-review N4: the feed carries no notes history (snapshot, a notes write’s patch, a whole song); the chart '
  + 'history goes out', async () => {
  const { store, host, out, trusted, id } = setup();
  store.set(`songs.${id}.notes`, 'Deleted later');
  store.set(`songs.${id}.notes`, '');
  store.setChart(id, { text: '[G]One', format: 'chordpro' });
  assert.ok(store.getSong(id).notesHistory, 'the Mac keeps it');
  host.flush();
  const snap = host.snapshot();
  assert.equal(snap.lib.songs[id].notesHistory, undefined, 'snapshot');
  assert.ok(snap.lib.songs[id].chartHistory, 'the chart history goes out');
  await host.receive(trusted, { t: 'op', id: 'n1', op: 'set', path: `songs.${id}.notes`, value: 'Capo 2' });
  await host.receive(trusted, { t: 'op', id: 'n2', op: 'set', path: `songs.${id}`,
    value: { ...store.getSong(id), name: 'Renamed' } });
  host.flush();
  const text = JSON.stringify(patches(out));
  assert.ok(!text.includes('notesHistory'), 'no patch names it or carries it');
  assert.ok(!text.includes('Deleted later'), 'deleted notes text stays on the Mac');
  assert.ok(store.getSong(id).notesHistory.list.some((e) => e.notes === 'Capo 2'), 'still recorded on the Mac');
});

// METER (CONTRACT_CHANGES "METER: hidden-window meters"): a hidden WKWebView's page timers are throttled (7 of 21
// ticks of a 100 ms timer on the Mac); the core's ticks (evaluateJavaScript) are not.
function meterRig({ throttleMs = 0, withPulse = true, wall } = {}) {
  const an = {
    frequencyBinCount: 1024, getFloatTimeDomainData: (b) => b.fill(0.5), getFloatFrequencyData: (b) => b.fill(-50),
  };
  const engine = { analyserL: an, analyserR: an, ctx: { sampleRate: 48000 } };
  const cbs = new Set();
  const pulse = { subs: 0, offs: 0 };
  const r = setup({
    engine,
    now: wall, // meter-skeptic-2 N5: a wall clock apart from the meter gate's (default: the test clock)
    // a hidden page: no timer fires sooner than throttleMs after it was set
    timers: (ck) => ({
      setTimeout: (fn, ms) => ck.timers.setTimeout(fn, Math.max(ms || 0, throttleMs)),
      clearTimeout: ck.timers.clearTimeout,
    }),
    pulse: withPulse ? (cb) => {
      pulse.subs++;
      cbs.add(cb);
      return () => {
        pulse.offs++;
        cbs.delete(cb);
      };
    } : undefined,
  });
  /** Run `ms` of a 30 Hz core tick stream (33.3 ms apart), timers firing in between. */
  const run = (ms) => {
    const step = 1000 / 30;
    for (let t = 0; t + step <= ms + 1e-9; t += step) {
      r.ck.advance(step);
      for (const cb of [...cbs]) cb();
    }
  };
  const meters = () => r.out.filter((m) => m.t === 'm');
  return { ...r, cbs, pulse, run, meters };
}

test('METER: a throttled page timer (one fire per 330 ms) alone gives about 6 meter frames in 2 s: the bug',
  async () => {
    const m = meterRig({ throttleMs: 330, withPulse: false });
    await m.host.receive({ device: null }, { t: 'subs', meters: { out: true } });
    m.run(2000);
    assert.ok(m.meters().length <= 8, `${m.meters().length} frames`);
  });

test('METER: with the core tick pulse, a throttled page still sends ~15 frames a second, never faster than '
  + 'METER_MS - METER_SLACK_MS apart', async () => {
  const m = meterRig({ throttleMs: 330 });
  await m.host.receive({ device: null }, { t: 'subs', meters: { out: true, slots: [0] } });
  const t0 = m.ck.now();
  const stamps = [];
  const origPush = m.out.push.bind(m.out);
  m.out.push = (x) => (x.t === 'm' && stamps.push(m.ck.now()), origPush(x));
  m.run(2000);
  const n = m.meters().length;
  assert.ok(n >= 28 && n <= 32, `${n} frames in 2 s (want ~30)`);
  for (let i = 1; i < stamps.length; i++) assert.ok(stamps[i] - stamps[i - 1] >= METER_MS - METER_SLACK_MS);
  assert.ok(stamps[0] - t0 < 100, 'the first frame comes at the first tick, not the throttled timer');
  assert.ok(Math.abs(decodeMeters(m.meters().at(-1)).out[0] - 0.5) < 0.02);
});

test('METER: a visible page (timer on time) plus the pulse does not double the rate', async () => {
  const m = meterRig({ throttleMs: 0 });
  await m.host.receive({ device: null }, { t: 'subs', meters: { out: true } });
  m.run(3000);
  const n = m.meters().length;
  // meter-skeptic-2 N1: the bound follows the slack (66 - 16 ms: ≤ 60 in 3 s; was ≤ 54 at a 10 ms slack)
  const cap = Math.floor(3000 / (METER_MS - METER_SLACK_MS));
  assert.ok(n >= 40 && n <= cap, `${n} frames in 3 s (want ≤ ${cap}: 1000 / (METER_MS - METER_SLACK_MS) a second)`);
});

test('METER: the pulse is taken only while a remote subscribes, once, and given back on unsubscribe and dispose; '
  + 'without subscribers a pulse sends nothing', async () => {
  const m = meterRig({ throttleMs: 330 });
  m.run(500);
  assert.equal(m.pulse.subs, 0, 'no phone subscribed: no pulse');
  assert.equal(m.meters().length, 0);
  await m.host.receive({ device: null }, { t: 'subs', meters: { out: true } });
  await m.host.receive({ device: null }, { t: 'subs', meters: { out: true, slots: [1] } });
  assert.equal(m.pulse.subs, 1, 'a changed union keeps the one pulse');
  m.run(500);
  assert.ok(m.meters().length >= 6);
  await m.host.receive({ device: null }, { t: 'subs', meters: { slots: [] } });
  assert.deepEqual([m.pulse.subs, m.pulse.offs, m.cbs.size], [1, 1, 0]);
  const n = m.meters().length;
  m.run(1000);
  assert.ok(m.meters().length <= n + 1);
  await m.host.receive({ device: null }, { t: 'subs', meters: { out: true } });
  assert.equal(m.pulse.subs, 2);
  m.host.dispose();
  assert.deepEqual([m.pulse.offs, m.cbs.size], [2, 0]);
  const k = m.meters().length;
  m.run(500);
  assert.equal(m.meters().length, k, 'nothing after dispose');
});

test('METER: low-resource sends nothing on the pulse either; a pulse source that throws or returns no off is '
  + 'survived', async () => {
  const m = meterRig({ throttleMs: 330 });
  m.store.set('settings.lowResource', true);
  await m.host.receive({ device: null }, { t: 'subs', meters: { out: true } });
  m.run(1000);
  assert.equal(m.meters().length, 0);
  for (const pulse of [() => {
    throw new Error('no pulse');
  }, () => undefined]) {
    const r = setup({ engine: { analyserL: null, analyserR: null }, pulse });
    await r.host.receive({ device: null }, { t: 'subs', meters: { slots: [0] } });
    r.ck.advance(METER_MS * 3);
    assert.ok(r.out.filter((x) => x.t === 'm').length >= 2, 'the timer still runs');
    await r.host.receive({ device: null }, { t: 'subs', meters: { slots: [] } });
    r.host.dispose();
  }
});

test('METER (meter-skeptic-2 N2): a pulse source that returns no unsubscribe is subscribed once, not again on each '
  + '`subs` notice; ignored while nobody subscribes; a throwing source is tried again', async () => {
  const cbs = [];
  const r = setup({ engine: { analyserL: null, analyserR: null }, pulse: (cb) => void cbs.push(cb) });
  const union = (slots) => r.host.receive({ device: null }, { t: 'subs', meters: { slots } });
  for (const s of [[0], [0, 1], [1], [0], [2]]) await union(s);
  assert.equal(cbs.length, 1, `${cbs.length} subscriptions after 5 non-empty notices`);
  await union([]);
  await union([0]);
  assert.equal(cbs.length, 1, 'the one it could not give back is reused');
  await union([]);
  const n = r.out.filter((x) => x.t === 'm').length;
  r.ck.advance(METER_MS * 2);
  cbs[0]();
  assert.equal(r.out.filter((x) => x.t === 'm').length, n, 'nobody subscribed: its calls send nothing');
  r.host.dispose();
  let tries = 0;
  const t = setup({ engine: { analyserL: null, analyserR: null }, pulse: () => {
    tries++;
    throw new Error('not yet');
  } });
  await t.host.receive({ device: null }, { t: 'subs', meters: { slots: [0] } });
  await t.host.receive({ device: null }, { t: 'subs', meters: { slots: [1] } });
  assert.equal(tries, 2, 'a source that threw took nothing: tried again');
  t.host.dispose();
});

test('METER (meter-skeptic S1): a meter clock stepping back does not stall the feed', async () => {
  const m = meterRig({ throttleMs: 330 });
  let shift = 0;
  const base = m.ck.now;
  // the host's `now` and `monoNow` are setup's ck.now; step it back by 60 s after a while, through the clock they
  // read. meter-skeptic-2 N5: performance.now() can't step back, but the gate keeps "negative age is due" for any
  // injected clock, and this pins it
  m.ck.now = () => base() - shift;
  await m.host.receive({ device: null }, { t: 'subs', meters: { out: true } });
  m.run(500);
  shift = 60000;
  const n = m.meters().length;
  m.run(1000);
  assert.ok(m.meters().length - n >= 10, `${m.meters().length - n} frames in the second after the step`);
});

test('METER (meter-skeptic-2 N5): the meter gate reads the monotonic clock, not the wall clock', async () => {
  // the wall clock (o.now) stuck, and jumping back and forth: the feed still runs at ~15/s on monoNow
  for (const wall of [() => 5000, (ck) => (Math.floor(ck.now() / 10) % 2 ? 1e12 : -1e12)]) {
    const m = meterRig({ throttleMs: 330, wall });
    await m.host.receive({ device: null }, { t: 'subs', meters: { out: true } });
    m.run(2000);
    const n = m.meters().length;
    assert.ok(n >= 28 && n <= 32, `${n} frames in 2 s (want ~30)`);
    m.host.dispose();
  }
});

test('METER (meter-skeptic-2 N5): without o.monoNow the gate uses performance.now()', async () => {
  const out = [];
  const cbs = [];
  const store = createStore({ storage: memoryStorage(), requestIdle: null, warn: () => {}, autoFlush: false,
    debounceMs: 0 });
  const host = createRemoteHost({
    store, controller: fakeController(store), now: () => 0, // a wall clock that never moves
    timers: { setTimeout: () => 0, clearTimeout: () => {} }, // no page timer: the pulse alone paces the feed
    publish: (j) => out.push(JSON.parse(j)), reply: () => {}, tierOf: () => 'trusted', pulse: (cb) => {
      cbs.push(cb);
      return () => {};
    },
  });
  await host.receive({ device: null }, { t: 'subs', meters: { slots: [0] } });
  for (let i = 0; i < 3; i++) {
    cbs[0]();
    cbs[0](); // at once again: too soon on any clock
    await new Promise((res) => setTimeout(res, METER_MS + 15));
  }
  assert.equal(out.filter((x) => x.t === 'm').length, 3, 'one frame per pulse burst, METER_MS apart in real time');
  host.dispose();
});

// meter-nits-skeptic N-R1: the test above passes with a `Date.now` default too (its stuck clock is o.now, not
// Date.now), and remote-mac.js passes neither clock, so the default is what runs on the Mac. Pin it: Date.now held
// still, performance.now stepped by hand.
test('METER (meter-nits-skeptic N-R1): the default gate clock is performance.now(), not Date.now()', async () => {
  const realDate = Date.now;
  let mono = 1000;
  const out = [];
  const cbs = [];
  Date.now = () => 5e12; // the wall clock stuck
  globalThis.performance.now = () => mono;
  try {
    const store = createStore({ storage: memoryStorage(), requestIdle: null, warn: () => {}, autoFlush: false,
      debounceMs: 0 });
    const host = createRemoteHost({
      store, controller: fakeController(store), timers: { setTimeout: () => 0, clearTimeout: () => {} },
      publish: (j) => out.push(JSON.parse(j)), reply: () => {}, tierOf: () => 'trusted', pulse: (cb) => {
        cbs.push(cb);
        return () => {};
      },
    });
    await host.receive({ device: null }, { t: 'subs', meters: { slots: [0] } });
    for (let i = 0; i < 3; i++) {
      cbs[0]();
      cbs[0]();
      mono += METER_MS;
    }
    assert.equal(out.filter((x) => x.t === 'm').length, 3, 'one frame per step of performance.now()');
    host.dispose();
  } finally {
    Date.now = realDate;
    delete globalThis.performance.now; // back to Performance.prototype.now
  }
});

// meter-skeptic-2 N1 / meter-skeptic N1: the slack is what keeps a jittery tick stream on every 2nd tick. Ticks
// arrive up to JITTER_MS late (evaluateJavaScript delivery on a busy main thread). A frame on a late tick followed by
// an on-time one two ticks on is 66.7 - 15 = 51.7 ms apart; two adjacent ticks are at most 33.3 + 15 = 48.3 ms
// apart. The gate (METER_MS - METER_SLACK_MS = 50) sits between them: too little slack skips to the 3rd tick (a
// 100 ms hole), too much sends on adjacent ticks.
const JITTER_MS = 15;
test('METER (meter-skeptic-2 N1): ticks up to 15 ms late still send on exactly every 2nd tick: the slack', async () => {
  const m = meterRig({ throttleMs: 1e7 }); // the page timer never fires: the pulse alone paces the feed
  await m.host.receive({ device: null }, { t: 'subs', meters: { out: true } });
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const t0 = m.ck.now();
  const sentOn = [];
  for (let k = 1; k <= 240; k++) { // 8 s of 30 Hz ticks
    const at = t0 + (k * 1000) / 30 + rand() * JITTER_MS;
    m.ck.advance(at - m.ck.now());
    const before = m.meters().length;
    for (const cb of [...m.cbs]) cb();
    if (m.meters().length > before) sentOn.push(k);
  }
  const steps = sentOn.slice(1).map((k, i) => k - sentOn[i]);
  const odd = steps.map((d, i) => [sentOn[i], d]).filter(([, d]) => d !== 2);
  assert.deepEqual(odd, [], `frames not 2 ticks apart ([tick, ticks to the next]); slack ${METER_SLACK_MS} ms`);
  assert.ok(sentOn.length >= 119, `${sentOn.length} frames from 240 ticks`);
});

test('AUHOST (D90): an Audio Unit\'s settings never reach a remote, and none are taken from one', async () => {
  const { store, host, out, trusted, id, ck } = setup();
  const ref = { type: 'au', id: '646c7320-6170706c', name: 'DLSMusicDevice', maker: 'Apple', state: 'z1:U0VDUkVU' };
  const at = `songs.${id}.patch.slots.1`;
  const now = () => store.get().songs[id].patch.slots[1].instrument;
  assert.equal(store.set(`${at}.instrument`, ref), true);
  assert.equal(store.set(`${at}.instrument.state`, 'z1:U0VDUkVUMg=='), true);
  ck.advance(PATCH_MIN_MS * 2);
  store.set(`songs.${id}.patch.slots`, store.get().songs[id].patch.slots.map((s) => ({ ...s, pan: 0.1 })));
  ck.advance(PATCH_MIN_MS * 2);
  host.flush();
  assert.ok(patches(out).length > 0);
  assert.ok(!JSON.stringify(out).includes('z1:'));
  assert.ok(!JSON.stringify(mirrorState(store.get())).includes('z1:'));
  const send = (path, value, n) => host.receive(trusted, { t: 'op', id: `a${n}`, op: 'set', path, value });
  assert.equal((await send(`${at}.instrument.state`, 'z1:RVZJTA==', 1)).ok, false);
  const { state, ...seen } = ref;
  assert.equal((await send(at, { ...store.get().songs[id].patch.slots[1], gain: 0.4, instrument: seen }, 2)).ok, true);
  assert.equal(now().state, 'z1:U0VDUkVUMg==');
  assert.equal((await send(`${at}.instrument`, { ...ref, state: 'z1:RVZJTA==' }, 3)).ok, true);
  assert.equal(now().state, 'z1:U0VDUkVUMg==');
  const copy = await host.receive(trusted, { t: 'op', id: 'a5', op: 'insertSlot',
    args: [id, 2, { ...store.get().songs[id].patch.slots[1], instrument: seen }] });
  assert.equal(copy.ok, true, JSON.stringify(copy));
  assert.equal(store.get().songs[id].patch.slots.filter((s) => s?.instrument.state === 'z1:U0VDUkVUMg==').length, 2,
    'a copy sounds the same');
  const bad = await send(at, { instrument: 7 }, 4);
  assert.ok(!JSON.stringify([bad, out]).includes('z1:'));
});
