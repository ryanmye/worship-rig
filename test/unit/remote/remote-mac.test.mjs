// Full remote, step 8 (REMOTE-FULL §4.6, §4.8, §4.11): app/js/remote-mac.js, the Mac side's lifetime and UI, over the
// REAL native-shell/40-bus.js (test/unit/native-shell/fake-shell.mjs) and a real store: remote-host loads only while
// the server runs with Full remote on; messages that arrive while it loads wait; tierOf reads RigBus's map; publish /
// reply reach the shell; the "Edited from" toast and Revert line; the pending-request banner; the screen lock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, memoryStorage } from '../../../app/js/store.js';
import {
  startRemoteMac, requestBanner, REVERT_SELECTOR, EDITED_ATTR, QUEUE_MAX, LINE_CHECK_MS, BANNER_ID, isPanicMessage,
  lateBaseline,
} from '../../../app/js/remote-mac.js';
import * as realHost from '../../../app/js/remote-host.js';
import { loadShell, plain } from '../native-shell/fake-shell.mjs';
import { tick } from '../../phase1/shell/helpers.mjs';
import { El } from './mini-dom.mjs';
import { approvalToast, peekText, revocationToast } from '../../../app/js/remote-mac.js';

const ON = { on: true, v2: true, fullRemote: true, screenLocked: false, devices: [], requests: [], basic: [] };

/** A Revert button and a document whose querySelectorAll answers REVERT_SELECTOR with it. */
function fakeDoc() {
  const attrs = new Map();
  const btn = {
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    hasAttribute: (k) => attrs.has(k),
    removeAttribute: (k) => attrs.delete(k),
  };
  const doc = { buttons: [btn], querySelectorAll: (sel) => (sel === REVERT_SELECTOR ? doc.buttons : []) };
  return { doc, btn };
}

function clock() {
  const q = new Map();
  let id = 0;
  return {
    timers: { setTimeout: (fn) => (q.set(++id, fn), id), clearTimeout: (i) => q.delete(i) },
    run() {
      const fns = [...q.values()];
      q.clear();
      fns.forEach((f) => f());
    },
  };
}

/** A fake remote-host module recording what remote-mac does with it. */
function fakeHostModule() {
  const made = [];
  return {
    made,
    createRemoteHost(opts) {
      const h = { opts, got: [], flushed: 0, disposed: false, editors: new Map(), cleared: [] };
      h.receive = (from, msg) => {
        h.got.push([plain(from), msg]);
        return Promise.resolve(null);
      };
      h.flush = () => {
        h.flushed += 1;
      };
      h.dispose = () => {
        h.disposed = true;
      };
      h.lastEditor = (id) => h.editors.get(id) || null;
      h.clearEditor = (id) => {
        h.cleared.push(id);
        h.editors.delete(id);
      };
      made.push(h);
      return h;
    },
  };
}

function setup(o = {}) {
  let info = o.info || { on: false, fullRemote: false, screenLocked: false };
  const shell = loadShell({ handlers: {
    remoteInfo: () => info,
    remotePublish: () => ({ ok: true }),
    remoteReply: () => ({ ok: true }),
    ...(o.handlers || {}),
  } });
  const store = createStore({ storage: memoryStorage(), requestIdle: null, warn: () => {}, autoFlush: false,
    debounceMs: 0 });
  const controller = new EventTarget();
  if (o.playing) controller.songState = (id) => ({ state: id === o.playing() ? 'playing' : 'idle' }); // D52
  const mod = o.module || fakeHostModule();
  let release = null;
  const gate = o.slowLoad ? new Promise((r) => (release = r)) : null;
  let loads = 0;
  const toasts = [];
  const banners = [];
  const { doc, btn } = fakeDoc();
  doc.createElement = (t) => new El(t); // D52: the chip
  const performRoot = new El('div');
  const ck = clock();
  let changed = o.changed ?? 1;
  const opened = [];
  const rm = startRemoteMac({
    store, controller, rig: shell.win.rig, doc, timers: ck.timers, performRoot,
    toast: (m, k, x) => toasts.push([m, k, x && x.ms]),
    setBanner: (id, b) => banners.push([id, b && { ...b, actions: (b.actions || []).map((a) => a.label) }]),
    openRemoteSettings: () => opened.push('remote'),
    changedCount: () => changed,
    baseline: () => o.baseline || null,
    loadHost: async () => {
      loads += 1;
      if (gate) await gate;
      return mod;
    },
  });
  const push = (i) => {
    info = i;
    shell.win.__rigShell.remoteInfo(JSON.stringify(i));
  };
  return {
    shell, store, controller, mod, rm, toasts, banners, btn, doc, ck, push, opened, performRoot,
    loads: () => loads, release: () => release && release(), setChanged: (n) => (changed = n),
  };
}
const v2 = (s, from, msg) => s.shell.win.__rigShell.remoteV2(JSON.stringify(from), JSON.stringify(msg));

test('off by default: no remote-host while the server is off or runs without Full remote', async () => {
  const s = setup({ info: { on: true, fullRemote: false } });
  await s.rm.ready;
  assert.equal(s.rm.on, false);
  assert.equal(s.loads(), 0, 'remote-host.js is never requested');
  v2(s, { device: 'd1', tier: 'trusted', now: 'trusted' }, { t: 'op', id: 'c1' });
  s.push({ on: false, fullRemote: true }); // the setting alone does not start it
  await tick();
  assert.equal(s.loads(), 0);
  assert.equal(s.rm.host, null);
  s.rm.dispose();
});

test('Full remote on: loads once, queues what arrives meanwhile; tierOf, publish, reply, screen lock', async () => {
  const s = setup({ slowLoad: true, baseline: { get: () => null, onChange: () => () => {}, revert: () => true } });
  await s.rm.ready;
  s.push(ON);
  s.push({ ...ON, devices: [] }); // a second info while loading: still one load
  assert.equal(s.rm.on, true);
  v2(s, { device: 'd1', tier: 'trusted', name: 'iPhone', now: 'trusted' }, { t: 'op', id: 'c1' });
  v2(s, { device: null }, { t: 'need', what: 'snapshot' });
  for (let i = 0; i < QUEUE_MAX + 5; i++) {
    v2(s, { device: 'd2', tier: 'control', now: 'control' }, { t: 'cmd', id: `x${i}` });
  }
  s.release();
  await s.rm.loaded();
  assert.equal(s.loads(), 1);
  const h = s.mod.made[0];
  assert.equal(s.rm.host, h);
  assert.equal(h.got.length, QUEUE_MAX, 'at most QUEUE_MAX wait');
  assert.deepEqual(h.got[0], [{ device: 'd1', tier: 'trusted', name: 'iPhone', now: 'trusted' },
    '{"t":"op","id":"c1"}']);
  assert.equal(h.got[1][0].device, null, 'server notices too');
  v2(s, { device: 'd1', tier: 'trusted', now: 'trusted' }, { t: 'act', id: 'c9' });
  assert.equal(h.got.length, QUEUE_MAX + 1, 'live once loaded');
  // tierOf: RigBus's map (round 2 N2-5)
  assert.equal(h.opts.tierOf('d1'), 'trusted');
  s.shell.win.__rigShell.remoteTiers('{"d1":"control"}');
  assert.equal(h.opts.tierOf('d1'), 'control', 'a Make control pushed after delivery counts');
  assert.equal(h.opts.tierOf('d2'), null, 'gone from the registry');
  h.opts.publish('{"t":"patch","seq":1}');
  h.opts.reply('d1', '{"t":"ack","id":"c1","ok":true}');
  const calls = s.shell.handler.calls.filter((c) => /^remote(Publish|Reply)$/.test(c.m)).map((c) => [c.m, c.json]);
  assert.deepEqual(calls, [['remotePublish', '{"t":"patch","seq":1}'],
    ['remoteReply', '{"t":"ack","id":"c1","ok":true}']]);
  assert.equal(typeof h.opts.baseline.revert, 'function', 'a late-read ctx.baseline (N5)');
  // R12: the screen lock reads RigBus's state and republishes the ctl at once
  assert.equal(h.opts.screenLocked(), false);
  s.shell.win.__rigShell.remoteScreenLocked(true);
  assert.equal(h.opts.screenLocked(), true);
  assert.equal(h.flushed, 1);
  // off: disposed, and messages are dropped
  s.push({ ...ON, v2: undefined });
  assert.equal(h.disposed, true);
  assert.equal(s.rm.host, null);
  v2(s, { device: 'd1', tier: 'trusted', now: 'trusted' }, { t: 'op', id: 'c10' });
  s.push(ON);
  await s.rm.loaded();
  assert.equal(s.mod.made.length, 2, 'on again: a new host');
  assert.equal(s.mod.made[1].got.length, 0, 'nothing from while it was off');
  s.rm.dispose();
  assert.equal(s.mod.made[1].disposed, true);
});

test('switched off while remote-host.js loads: no host is made', async () => {
  const s = setup({ slowLoad: true });
  await s.rm.ready;
  s.push(ON);
  s.push({ on: false, fullRemote: true });
  s.release();
  await s.rm.loaded();
  await tick();
  assert.equal(s.mod.made.length, 0);
  assert.equal(s.rm.host, null);
});

test('Edited from: a toast (the song named when it is not the current one), the Revert line, cleared by Revert',
  async () => {
    const s = setup({ info: ON });
    await s.rm.ready;
    await s.rm.loaded();
    const h = s.mod.made[0];
    const cur = s.store.get().settings.currentSongId;
    const other = s.store.get().songOrder.find((id) => id !== cur);
    h.editors.set(cur, { device: 'd1', name: 'Ryan’s <b>iPhone</b>', at: 0 });
    h.opts.onEdited({ device: 'd1', name: 'Ryan’s <b>iPhone</b>', songId: cur });
    h.opts.onEdited({ device: 'd1', name: 'Ryan’s <b>iPhone</b>', songId: other });
    assert.deepEqual(s.toasts, [['Edited from Ryan’s <b>iPhone</b>', 'info', 3000],
      [`Edited from Ryan’s <b>iPhone</b>: “${s.store.getSong(other).name}”`, 'info', 3000]]);
    assert.equal(s.btn.getAttribute(EDITED_ATTR), 'Last change from Ryan’s <b>iPhone</b>',
      'an attribute CSS draws as text: the name is never parsed as HTML');
    // Perform re-rendered its button: the next store change puts the line back
    const fresh = fakeDoc().btn;
    s.doc.buttons = [fresh];
    s.store.set(`songs.${cur}.patch.slots.0.gain`, 0.42);
    await tick();
    s.ck.run();
    assert.equal(fresh.getAttribute(EDITED_ATTR), 'Last change from Ryan’s <b>iPhone</b>');
    assert.deepEqual(h.cleared, [], 'still changed: the line stays');
    // the Mac's Perform Revert: nothing differs from the snapshot any more
    s.setChanged(0);
    s.store.set(`songs.${cur}.patch.slots.0.gain`, 0.5);
    await tick();
    s.ck.run();
    assert.deepEqual(h.cleared, [cur]);
    assert.equal(fresh.hasAttribute(EDITED_ATTR), false);
    // a song change re-reads the editor of the new song (none)
    h.editors.set(other, { device: 'd2', name: 'iPad', at: 0 });
    s.store.set('settings.currentSongId', other);
    await tick();
    assert.equal(fresh.getAttribute(EDITED_ATTR), 'Last change from iPad');
    s.rm.dispose();
    assert.equal(LINE_CHECK_MS > 0, true);
  });

test('requestBanner: names, counts, Lock wording; none without requests', () => {
  assert.equal(requestBanner(null, false), null);
  assert.equal(requestBanner({ on: true, requests: [] }, false), null);
  assert.equal(requestBanner({ on: false, requests: [{ device: 'd1', name: 'iPhone' }] }, false), null);
  assert.deepEqual(requestBanner({ on: true, requests: [{ device: 'd1', name: 'Ryan’s iPhone', check: 47 }] }, true), {
    text: 'Ryan’s iPhone asks for full access: unlock, then Settings › Mac › Remote.',
    short: 'Ryan’s iPhone asks for full access', kind: 'info', withOpen: false });
  const two = requestBanner({ on: true, requests: [{ device: 'd1', name: 'a' }, { device: 'd2', name: 'b' }] }, false);
  assert.equal(two.text, '2 devices ask for full access: Settings › Mac › Remote.');
  assert.equal(two.withOpen, true);
  assert.equal(requestBanner({ on: true, requests: [{ device: 'd1', name: '  ' }] }, false).short,
    'A phone asks for full access');
});

test('the request banner follows info and Perform Lock; Open goes to Settings › Mac › Remote', async () => {
  const s = setup({ info: { ...ON, v2: undefined } });
  await s.rm.ready;
  const last = () => s.banners.filter((b) => b[0] === BANNER_ID).at(-1)[1];
  assert.equal(last(), null);
  s.push({ ...ON, requests: [{ device: 'd1', name: 'iPhone', address: '192.168.1.20', check: 47, sec: 100 }] });
  assert.equal(last().text, 'iPhone asks for full access: Settings › Mac › Remote.');
  assert.deepEqual(last().actions, ['Open']);
  s.store.set('settings.performLock', true);
  await tick();
  assert.equal(last().text, 'iPhone asks for full access: unlock, then Settings › Mac › Remote.');
  assert.deepEqual(last().actions, [], 'Settings is closed under Lock');
  s.push({ ...ON, requests: [] });
  assert.equal(last(), null);
  s.rm.dispose();
});

test('end to end with the real remote-host: a trusted set reaches the store, its patch and ack reach the shell',
  async () => {
    const s = setup({ info: ON, module: realHost });
    await s.rm.ready;
    await s.rm.loaded();
    assert.ok(s.rm.host, 'remote-host started');
    s.shell.win.__rigShell.remoteTiers('{"d1":"trusted"}');
    const id = s.store.get().settings.currentSongId;
    const path = `songs.${id}.patch.slots.1.gain`;
    v2(s, { device: 'd1', tier: 'trusted', name: 'iPhone', now: 'trusted' }, { t: 'op', id: 'c1', op: 'set', path,
      value: 0.33 });
    await tick();
    await tick();
    assert.equal(s.store.get().songs[id].patch.slots[1].gain, 0.33);
    const calls = s.shell.handler.calls.filter((c) => /^remote(Publish|Reply)$/.test(c.m));
    const patch = calls.find((c) => c.m === 'remotePublish' && JSON.parse(c.json).t === 'patch');
    assert.deepEqual(JSON.parse(patch.json).set, [[path, 0.33]]);
    const ack = calls.find((c) => c.m === 'remoteReply');
    assert.equal(ack.device, 'd1');
    assert.deepEqual(JSON.parse(ack.json), { t: 'ack', id: 'c1', ok: true });
    assert.ok(calls.indexOf(patch) < calls.indexOf(ack), 'the patch before its ack (§4.3 rebase)');
    // removed meanwhile (the map no longer has it): dropped, no ack
    s.shell.win.__rigShell.remoteTiers('{}');
    const n = s.shell.handler.calls.length;
    s.rm.host.receive({ device: 'd1', tier: 'trusted' }, { t: 'op', id: 'c2', op: 'set', path, value: 0.5 });
    await tick();
    assert.equal(s.shell.handler.calls.slice(n).filter((c) => c.m === 'remoteReply').length, 0);
    s.rm.dispose();
  });

test('needs rig.remote.onRemote', () => {
  assert.throws(() => startRemoteMac({ store: {}, controller: {}, rig: { remote: {} } }), /onRemote/);
});

test('N1: a full load queue never drops a PANIC (it takes the newest other message\'s place, order kept)', async () => {
  const s = setup({ slowLoad: true });
  await s.rm.ready;
  s.push(ON);
  const ctl = { device: 'd2', tier: 'control', now: 'control' };
  for (let i = 0; i < QUEUE_MAX; i++) v2(s, ctl, { t: 'cmd', id: `x${i}` });
  v2(s, { device: 'd2', tier: 'control', now: 'control' }, { t: 'cmd', id: 'late' }); // dropped: full
  v2(s, { device: 'd2', tier: 'control', now: 'control' }, { t: 'cmd', id: 'p1', cmd: 'panic' });
  v2(s, { device: 'd2', tier: 'control', now: 'control' }, { t: 'act', fn: 'panic' }); // the server's trailing copy
  s.release();
  await s.rm.loaded();
  const ids = s.mod.made[0].got.map((g) => JSON.parse(g[1]).id ?? JSON.parse(g[1]).fn);
  assert.equal(ids.length, QUEUE_MAX);
  assert.deepEqual(ids.slice(-3), [`x${QUEUE_MAX - 3}`, 'p1', 'panic'], 'both PANICs, last, in order');
  assert.ok(!ids.includes('late'));
  assert.equal(isPanicMessage('{"t":"cmd","cmd":"panic"}'), true);
  assert.equal(isPanicMessage('{"t":"act","fn":"panic","args":[]}'), true);
  assert.equal(isPanicMessage('{"t":"act","fn":"panic","args":[1]}'), false);
  assert.equal(isPanicMessage('{"t":"cmd","cmd":"nextSong"}'), false);
  assert.equal(isPanicMessage('nope'), false);
  s.rm.dispose();
});

test('N5: lateBaseline reads ctx.baseline on each use; a later one is subscribed; revert throws while none', () => {
  let ctxBaseline = null;
  const lb = lateBaseline(() => ctxBaseline);
  let n = 0;
  lb.onChange(() => (n += 1));
  assert.equal(lb.get(), null);
  assert.throws(() => lb.revert(), /no Revert snapshot/);
  let fire = null;
  let reverted = 0;
  ctxBaseline = { get: () => ({ id: 'a', song: {} }), onChange: (cb) => ((fire = cb), () => (fire = null)),
    revert: () => (reverted += 1) };
  assert.deepEqual(lb.get(), { id: 'a', song: {} });
  assert.equal(n, 1, 'a new baseline counts as a change');
  fire();
  assert.equal(n, 2, 'its own changes reach remote-host');
  lb.revert();
  assert.equal(reverted, 1);
  lb.dispose();
  assert.equal(fire, null, 'unsubscribed');
});

// ---- D52

test('D52: "Allowed by <phone>" toasts when lastApproval.n moves (not for the one already there at start)',
  async () => {
    const la = (n, extra = {}) => ({ ...ON, lastApproval: { n, device: 'd3', name: 'Guest', tier: 'charts', by: 'd1',
      byName: 'Ryan’s iPhone', ...extra } });
    const s = setup({ info: la(2) });
    await s.rm.ready;
    assert.equal(s.toasts.length, 0, 'the approval before this page loaded is not news');
    s.push(la(2));
    assert.equal(s.toasts.length, 0);
    s.push(la(3, { name: 'Laptop', tier: 'trusted' }));
    assert.deepEqual(s.toasts.at(-1), ['Allowed by Ryan’s iPhone: Laptop has full access', 'info', 6000]);
    assert.equal(approvalToast({ n: 1, name: 'G', tier: 'charts', byName: '' }),
      'Allowed by a phone: G has charts & notes');
    s.rm.dispose();
  });

test('D52: the "Chart updated" chip: held chart of the playing song, Peek, Keep, Show (applyPendingChart); none '
  + 'without a host', async () => {
  const s = setup({ info: ON, module: realHost, playing: () => s.store.get().settings.currentSongId });
  await s.rm.ready;
  await s.rm.loaded();
  const id = s.store.get().settings.currentSongId;
  const before = JSON.stringify(s.store.get().songs[id].chart ?? null);
  s.shell.win.__rigShell.remoteTiers('{"d7":"charts"}');
  v2(s, { device: 'd7', tier: 'charts', name: 'Guest <b>', now: 'charts' }, { t: 'op', id: 'h1', op: 'setChart',
    args: [id, { text: '[C]Amazing [G]grace', format: 'chordpro' }] });
  await tick();
  await tick();
  assert.equal(JSON.stringify(s.store.get().songs[id].chart ?? null), before, 'held: the Mac keeps its chart');
  const chip = s.rm.chartChip;
  assert.ok(chip, 'the chip shows');
  assert.equal(chip.parentNode, s.performRoot, 'over Perform');
  const q = (t) => chip.querySelector(`[data-testid="${t}"]`);
  assert.equal(q('chart-chip-text').textContent, 'Chart updated by Guest <b>', 'the name as text');
  q('chart-chip-peek').click();
  assert.equal(s.rm.chartChip.querySelector('[data-testid="chart-chip-peek-text"]').textContent,
    '[C]Amazing [G]grace');
  q('chart-chip-keep').click();
  assert.equal(s.rm.chartChip, null, 'Keep: the chip goes, the chart stays held');
  assert.equal(s.rm.host.pendingCharts().length, 1);
  // a newer edit is a new held copy: the chip comes back; Show writes it at once
  v2(s, { device: 'd7', tier: 'charts', name: 'Guest <b>', now: 'charts' }, { t: 'op', id: 'h2', op: 'setChart',
    args: [id, { text: '[D]Amazing [A]grace', format: 'chordpro' }] });
  await tick();
  await tick();
  assert.ok(s.rm.chartChip);
  s.rm.chartChip.querySelector('[data-testid="chart-chip-show"]').click();
  assert.equal(s.store.get().songs[id].chart.text, '[D]Amazing [A]grace');
  assert.equal(s.rm.chartChip, null);
  assert.equal(peekText(null), 'The new chart is empty: Show removes this song’s chart.');
  // remote off: the host goes, and with it any chip
  v2(s, { device: 'd7', tier: 'charts', name: 'Guest', now: 'charts' }, { t: 'op', id: 'h3', op: 'setChart',
    args: [id, { text: 'x', format: 'chordpro' }] });
  await tick();
  await tick();
  assert.ok(s.rm.chartChip);
  s.push({ on: false });
  assert.equal(s.rm.chartChip, null);
  assert.equal(s.performRoot.children.length, 0);
  s.rm.dispose();
});

// ---- D52 review 7

test('REVIEW-7: lastRevocation toasts (approver-ended names the phone from the info before; approvals-off)',
  async () => {
    const devs = [{ id: 'd1', name: 'Ryan’s iPhone', tier: 'trusted', approvedBy: null },
      { id: 'd3', name: 'Guest', tier: 'charts', approvedBy: 'd1' }];
    const s = setup({ info: { ...ON, devices: devs, lastRevocation: { n: 4, reason: 'approvals-off',
      devices: [{ id: 'd9', name: 'Old' }] } } });
    await s.rm.ready;
    assert.equal(s.toasts.length, 0, 'the one already there at start is not news');
    s.push({ ...ON, devices: [{ ...devs[1], tier: 'control' }], lastRevocation: { n: 5, reason: 'approver-ended',
      devices: [{ id: 'd3', name: 'Guest' }] } });
    assert.deepEqual(s.toasts.at(-1), ['Ryan’s iPhone was removed or timed out: Guest lost access', 'warn', 8000]);
    s.push({ ...ON, devices: [], lastRevocation: { n: 6, reason: 'approvals-off',
      devices: [{ id: 'd4', name: 'A' }, { id: 'd5', name: null }] } });
    assert.deepEqual(s.toasts.at(-1), ['Phones can approve was turned off on this Mac: A, a device lost access', 'warn',
      8000]);
    assert.equal(revocationToast({ n: 1, reason: 'approver-ended', devices: [{ id: 'x', name: 'X' }] }),
      'The phone that allowed them was removed or timed out: X lost access');
    s.rm.dispose();
  });

test('REVIEW-7 chip: "Waits until Lock is off", the replacing author, a drop hides it, Show false says why',
  async () => {
    let list = [];
    let applyResult = false;
    const mod = { createRemoteHost(opts) {
      const h = { opts, receive: async () => null, flush() {}, dispose() {}, lastEditor: () => null,
        clearEditor() {}, pendingCharts: () => list.slice(), pendingChart: () => ({ value: { text: 'x' } }),
        applyPendingChart: () => applyResult };
      mod.h = h;
      return h;
    } };
    const s = setup({ info: ON, module: mod });
    await s.rm.ready;
    await s.rm.loaded();
    const cur = s.store.get().settings.currentSongId;
    const fire = (state, extra = {}) => mod.h.opts.onChartPending({ songId: cur, state, ...extra, pending: list });
    list = [{ songId: cur, by: 'd5', name: 'Guest', at: 1, waiting: 'unlock' }];
    fire('held');
    const q = (t) => s.rm.chartChip && s.rm.chartChip.querySelector(`[data-testid="${t}"]`);
    assert.equal(q('chart-chip-waiting').textContent, 'Waits until Lock is off');
    list = [{ songId: cur, by: 'd1', name: 'Ryan’s iPhone', at: 2, waiting: 'song' }];
    fire('replaced', { replacedBy: 'd1', replacedByName: 'Ryan’s iPhone' });
    assert.equal(q('chart-chip-text').textContent, 'Chart updated by Ryan’s iPhone', 'the new author');
    assert.equal(q('chart-chip-waiting'), null);
    q('chart-chip-show').click(); // the author fell meanwhile: false
    assert.deepEqual(s.toasts.at(-1), ['The author no longer has access: the new chart was not written.', 'warn',
      6000]);
    list = [];
    fire('dropped', { reason: 'author-gone' });
    assert.equal(s.rm.chartChip, null, 'a drop takes the chip away');
    s.rm.dispose();
  });

test('lane D52-ui3: the approver-ended toast names lastRevocation.byName first, then the info before, then generic',
  async () => {
    const devs = [{ id: 'd1', name: 'Old name', tier: 'trusted', approvedBy: null },
      { id: 'd3', name: 'Guest', tier: 'charts', approvedBy: 'd1' }];
    const s = setup({ info: { ...ON, devices: devs } });
    await s.rm.ready;
    // the core's by / byName win over the info before (the phone may have been renamed, or be gone from both)
    s.push({ ...ON, devices: [], lastRevocation: { n: 1, reason: 'approver-ended', by: 'd1', byName: 'Ryan’s iPhone',
      devices: [{ id: 'd3', name: 'Guest' }, { id: 'd4', name: 'Bass' }] } });
    assert.deepEqual(s.toasts.at(-1), ['Ryan’s iPhone was removed or timed out: Guest, Bass lost access', 'warn',
      8000]);
    // an older core (no byName): `by` looked up in the info before
    assert.equal(revocationToast({ n: 2, reason: 'approver-ended', by: 'd1', devices: [{ id: 'd9', name: 'X' }] },
      devs), 'Old name was removed or timed out: X lost access');
    // the switch: the Mac's own
    assert.equal(revocationToast({ n: 3, reason: 'approvals-off', by: null, byName: null,
      devices: [{ id: 'd3', name: 'Guest' }] }), 'Phones can approve was turned off on this Mac: Guest lost access');
    // a name with invisibles is cleaned (cleanName); an empty one falls back
    assert.equal(revocationToast({ n: 4, reason: 'approver-ended', byName: '', devices: [{ id: 'd3', name: 'G' }] }),
      'The phone that allowed them was removed or timed out: G lost access');
    s.rm.dispose();
  });

test('review B S7: the request banner says the scope asked for', () => {
  const r = (scope) => ({ device: 'd1', name: 'Guest', ...(scope ? { scope } : {}) });
  assert.equal(requestBanner({ on: true, requests: [r('charts')] }, false).text,
    'Guest asks for charts & notes: Settings › Mac › Remote.');
  assert.equal(requestBanner({ on: true, requests: [r('charts')] }, true).short, 'Guest asks for charts & notes');
  assert.equal(requestBanner({ on: true, requests: [r()] }, false).short, 'Guest asks for full access',
    'absent = full (D52)');
  assert.equal(requestBanner({ on: true, requests: [r('charts'), r('full')] }, false).short,
    '2 devices ask for access');
  assert.equal(requestBanner({ on: true, requests: [r('charts'), r('charts')] }, false).short,
    '2 devices ask for charts & notes');
});
