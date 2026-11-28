// Full remote (D49; REMOTE-FULL §4.6): the Mac-side executor (app/js/remote-host.js) against a real store and a fake
// controller (plus one pass against the real controller). Ops, ids, acks, patches and their order, coalescing,
// dedupe, Edited from, baseline, ctl, snapshot, hidden settings, the meter reader.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, memoryStorage, DEVICE_LOCAL_SETTINGS } from '../../../app/js/store.js';
import { createRemoteHost, mirrorState, PATCH_MIN_MS, METER_MS, EDITED_TOAST_MS } from '../../../app/js/remote-host.js';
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
  c.handleCommand = rec('handleCommand', (cmd, o) => !store.get().settings.performLock || cmd.type === 'panic'
    || (o && o.tier === 'trusted'));
  c.songState = (id) => ({ id, playing: id === store.get().settings.currentSongId });
  c.goTarget = () => null;
  c.trial = () => null;
  c.engineSlots = () => 4;
  c.patchPacks = () => ({ ready: true, entries: [{ packId: 'p1' }] });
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
  const controller = o.controller ? o.controller(store) : fakeController(store);
  const ck = clock();
  const out = [];
  const replies = [];
  const edited = [];
  const host = createRemoteHost({
    store, controller, engine: o.engine || null, now: ck.now, timers: ck.timers,
    publish: (j) => out.push(JSON.parse(j)), reply: (d, j) => replies.push([d, JSON.parse(j)]),
    onEdited: (e) => edited.push(e), baseline: o.baseline, screenLocked: o.screenLocked, macVersion: '2.0.0-test',
  });
  const trusted = { device: 'd1', tier: 'trusted', name: "Ryan's iPhone" };
  const control = { device: 'd2', tier: 'control', name: 'iPad' };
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
  assert.deepEqual(controller.calls.at(-1), ['handleCommand', { v: 1, type: 'nextSong', via: 'remote' },
    { tier: 'control' }]);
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
  assert.deepEqual(controller.calls.at(-1)[2], { tier: 'trusted' });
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
  // no id: not run (nothing could answer it)
  assert.equal(await host.receive(trusted, { t: 'act', fn: 'nextSong' }), null);
  assert.equal(await host.receive(trusted, { t: 'act', id: 'bad id!', fn: 'nextSong' }), null);
  assert.equal(controller.calls.filter((c) => c[0] === 'nextSong').length, 2);
});

test('act: allowlisted actions with checked args; async results awaited; revert through the baseline', async () => {
  let reverted = 0;
  const baseline = { get: () => ({ id: 'x', song: { name: 'b' } }), onChange: () => () => {},
    revert: () => ++reverted };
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

test('get packs / bankSong answer in the ack; unknown what is invalid', async () => {
  const { host, control } = setup();
  assert.deepEqual((await host.receive(control, { t: 'get', id: 'g1', what: 'packs' })).ret,
    { ready: true, entries: [{ packId: 'p1' }] });
  assert.deepEqual((await host.receive(control, { t: 'get', id: 'g2', what: 'bankSong', arg: 'p1' })).ret,
    { packId: 'p1' });
  assert.equal((await host.receive(control, { t: 'get', id: 'g3', what: 'library' })).error, 'invalid');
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
  assert.deepEqual(c0.baseline, { id: 'b1', song: { name: 'Base' } });
  assert.deepEqual(c0.status, { audio: 'running' });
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
  assert.equal(out.filter((m) => m.t === 'ctl').at(-1).baseline.id, 'b2');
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
    assert.deepEqual(edited[0], { device: 'd1', name: "Ryan's iPhone", songId: id });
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
    // a Mac edit never toasts
    const n = edited.length;
    store.set(`songs.${id}.patch.slots.0.gain`, 0.9);
    await tick();
    assert.equal(edited.length, n);
  });

test('events are forwarded as ev', async () => {
  const { controller, out } = setup();
  controller.dispatchEvent(new CustomEvent('warn', { detail: { message: 'Audio stalled' } }));
  assert.deepEqual(out.at(-1), { t: 'ev', type: 'warn', detail: { message: 'Audio stalled' } });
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
    await host.receive({ device: null }, { t: 'subs', meters: { rta: true } });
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
    if (name === 'revert') continue;
    const fn = name.startsWith('scenes.') ? ctl.scenes[name.slice(7)] : ctl[name];
    assert.equal(typeof fn, 'function', name);
  }
  const out = [];
  const host = createRemoteHost({ store, controller: ctl, publish: (j) => out.push(j), reply: () => {} });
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
