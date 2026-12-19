// Full remote page core (REMOTE-FULL §4.3, §6 "RemoteStore", §9 step 5): app/remote/full/remote-store.js over the
// real store module, fed snapshots and patches the way the Mac's remote-host builds them (mirrorState of a real
// store): snapshot via reload, patches in order (a gap asks for a resync), optimistic writes with canonical paths,
// per-path coalescing, rebase over other writers until the ack, refusal rollback, helpers with remote-minted ids the
// Mac reuses (store.withIds), device-local settings (R13), the Lock overlay, and every store method classified.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRemoteStore, READ_METHODS, REFUSED_METHODS, LOCAL_KEY, SLIDER_MS, TEXT_MS } from
  '../../../app/remote/full/remote-store.js';
import { HELPERS } from '../../../app/js/shared/remote-ops.js';
import { mirrorState } from '../../../app/js/remote-host.js';
import { createStore, memoryStorage, TRIAL_PREFIX } from '../../../app/js/store.js';
import { fakeClock, fakeStorage } from './full-fakes.mjs';

const quiet = { requestIdle: null, warn: () => {}, autoFlush: false, debounceMs: 0 };
const macStore = () => createStore({ storage: memoryStorage(), ...quiet });
const tick = () => new Promise((r) => setImmediate(r));
const snapOf = (mac, seq = 5) => ({ t: 'snap', seq, lib: JSON.parse(JSON.stringify(mirrorState(mac.get()))) });

/** A RemoteStore with a fake link: `sent` holds requests; each answers when the test calls answer(i, ack). */
function remote(o = {}) {
  const clock = fakeClock();
  const sent = [];
  const refusals = [];
  let tier = o.tier === undefined ? 'trusted' : o.tier;
  const ls = o.localStorage || fakeStorage();
  const store = createRemoteStore({
    request: (msg) => new Promise((resolve) => sent.push({ msg, resolve })),
    tier: () => tier,
    onRefuse: (e, w) => refusals.push([e, w]),
    localStorage: ls, timers: clock.timers, now: clock.now,
  });
  store.setTier(tier);
  return {
    store, clock, sent, refusals, ls,
    setTier(t) {
      tier = t;
      store.setTier(t);
    },
    answer: async (i, ack) => {
      sent[i].resolve({ t: 'ack', id: `c${i}`, ...ack });
      await tick();
    },
  };
}

test('snapshot via reload: the Mac’s library as the real store reads it; trial songs and nav kept; device-local '
  + 'settings are this device’s', () => {
  const mac = macStore();
  const id = mac.get().settings.currentSongId;
  mac.set('settings.cvd', 'rg'); // the Mac player's colour-blind colours (device-local): never mirrored
  const r = remote();
  const snap = snapOf(mac);
  assert.ok(!('cvd' in snap.lib.settings), 'remote-host leaves device-local keys out');
  const trialId = `${TRIAL_PREFIX}pack-a`;
  snap.lib.songs[trialId] = { ...snap.lib.songs[id], id: trialId, name: 'Trial' };
  snap.lib.settings.currentSongId = trialId;
  assert.equal(r.store.applySnap(snap), true);
  assert.equal(r.store.seq, 5);
  const st = r.store.get();
  assert.deepEqual(Object.keys(st.songs).sort(), [...Object.keys(mac.get().songs), trialId].sort());
  assert.equal(st.settings.currentSongId, trialId, 'nav as the Mac has it, a trial song included');
  assert.equal(r.store.currentSong().name, 'Trial');
  assert.deepEqual(r.store.navIds(), mac.navIds());
  assert.notEqual(st.settings.cvd, 'rg', 'this device’s (absent), not the Mac’s');
  assert.equal(r.store.getSong(id).name, mac.getSong(id).name);
  assert.equal(r.store.applySnap({ t: 'snap', seq: 'x', lib: {} }), false);
});

test('patches in order; a gap or an old feed is refused (resync); whole settings keep this device’s keys', () => {
  const mac = macStore();
  const id = mac.get().settings.currentSongId;
  const r = remote();
  assert.equal(r.store.applyPatch({ t: 'patch', seq: 1, set: [] }), 'no-base');
  r.store.applySnap(snapOf(mac, 10));
  r.store.set('settings.theme', 'ember');
  let notified = 0;
  r.store.subscribe(() => notified++);
  assert.equal(r.store.applyPatch({ t: 'patch', seq: 11, by: 'mac', cause: null,
    set: [[`songs.${id}.name`, 'From the Mac']], del: [] }), 'ok');
  assert.equal(r.store.getSong(id).name, 'From the Mac');
  assert.equal(r.store.applyPatch({ t: 'patch', seq: 13, set: [] }), 'gap');
  assert.equal(r.store.applyPatch({ t: 'patch', seq: 11, set: [] }), 'stale');
  assert.equal(r.store.seq, 11);
  const settings = { ...mirrorState(mac.get()).settings, monoOutput: true };
  assert.equal(r.store.applyPatch({ t: 'patch', seq: 12, set: [['settings', settings]], del: [] }), 'ok');
  assert.equal(r.store.get().settings.monoOutput, true);
  assert.equal(r.store.get().settings.theme, 'ember', 'ours stays ours');
  assert.equal(r.store.applyPatch({ t: 'patch', seq: 13, set: [['settings.theme', 'studio']], del: [] }), 'ok');
  assert.equal(r.store.get().settings.theme, 'ember', 'a theme this device chose: the Mac’s is ignored');
  assert.equal(r.store.checkSeq(13), 'ok');
  assert.equal(r.store.checkSeq(15), 'gap');
  return tick().then(() => assert.ok(notified >= 1));
});

test('writes: refused locally as the table refuses them (tier, nav, settings allowlist, offline); canonical paths '
  + 'out; device-local settings stay here', async () => {
  const mac = macStore();
  const id = mac.get().settings.currentSongId;
  const r = remote({ tier: 'control' });
  r.store.applySnap(snapOf(mac));
  assert.equal(r.store.set('slots.0.gain', 0.3), false);
  assert.deepEqual(r.refusals.at(-1), ['not-trusted', `songs.${id}.patch.slots.0.gain`]);
  assert.equal(r.sent.length, 0);
  assert.notEqual(r.store.getSong(id).patch.slots[0].gain, 0.3, 'nothing applied');
  r.setTier(null);
  assert.equal(r.store.set('slots.0.gain', 0.3), false);
  assert.equal(r.refusals.at(-1)[0], 'offline');
  r.setTier('trusted');
  assert.equal(r.store.set('settings.currentSongId', 'x'), false);
  assert.equal(r.refusals.at(-1)[0], 'mac-only', 'nav only through the controller');
  assert.equal(r.store.set('settings.latency', 'safe'), false);
  assert.equal(r.refusals.at(-1)[0], 'mac-only', 'not in the settings allowlist');
  // device-local (R13): applied, kept in localStorage, never sent, back after a snapshot
  assert.equal(r.store.set('settings.theme', 'studio'), true);
  assert.equal(r.store.set('settings.view', 'edit'), true);
  assert.equal(r.sent.length, 0);
  assert.deepEqual(JSON.parse(r.ls.getItem(LOCAL_KEY)), { theme: 'studio', view: 'edit' });
  r.store.applySnap(snapOf(mac, 6));
  assert.equal(r.store.get().settings.theme, 'studio');
  assert.equal(r.store.get().settings.view, 'edit');
  const fresh = remote({ localStorage: r.ls });
  fresh.store.applySnap(snapOf(mac));
  assert.equal(fresh.store.get().settings.theme, 'studio', 'a reload keeps this device’s look');
  // a trusted write: optimistic, canonical, clamped as the store keeps it
  assert.equal(r.store.set('slots.0.gain', 0.42), true);
  assert.equal(r.store.getSong(id).patch.slots[0].gain, 0.42);
  assert.deepEqual(r.sent.at(-1).msg, { t: 'op', op: 'set', path: `songs.${id}.patch.slots.0.gain`, value: 0.42 });
  assert.equal(r.store.set('master.volume', 7), true);
  const vol = r.store.getSong(id).patch.fx.master.volume;
  assert.equal(vol, 2, 'clamped by the real validation (0..2)');
  assert.deepEqual(r.sent.at(-1).msg, { t: 'op', op: 'set', path: `songs.${id}.patch.fx.master.volume`, value: vol });
  assert.equal(r.store.set('settings.monoOutput', true), true);
  assert.equal(r.sent.at(-1).msg.path, 'settings.monoOutput');
  const n0 = r.sent.length;
  assert.equal(r.store.set('slots.0.gain', 'loud'), false, 'the real validation refuses it');
  assert.equal(r.sent.length, n0, 'and nothing is sent');
});

test('coalescing: a slider sends ≤ 20/s plus its last value; text 300 ms after the last change', () => {
  const mac = macStore();
  const id = mac.get().settings.currentSongId;
  const r = remote();
  r.store.applySnap(snapOf(mac));
  for (let k = 1; k <= 10; k++) {
    r.store.set('slots.0.gain', k / 20);
    r.clock.advance(4); // 10 moves in 40 ms
  }
  const gains = () => r.sent.filter((s) => s.msg.path.endsWith('slots.0.gain')).map((s) => s.msg.value);
  assert.deepEqual(gains(), [0.05], 'the first at once');
  r.clock.advance(SLIDER_MS);
  assert.deepEqual(gains(), [0.05, 0.5], 'then the newest, once');
  r.clock.advance(1000);
  assert.equal(gains().length, 2);
  for (const t of ['H', 'He', 'Hel', 'Hell', 'Hello']) {
    r.store.set(`songs.${id}.notes`, t);
    r.clock.advance(100);
  }
  const notes = () => r.sent.filter((s) => s.msg.path === `songs.${id}.notes`).map((s) => s.msg.value);
  assert.deepEqual(notes(), []);
  r.clock.advance(TEXT_MS);
  assert.deepEqual(notes(), ['Hello']);
});

test('rebase: an edit in flight stays over another writer’s patch until its ack; a refusal puts the Mac’s value '
  + 'back', async () => {
  const mac = macStore();
  const id = mac.get().settings.currentSongId;
  const path = `songs.${id}.patch.slots.0.gain`;
  const r = remote();
  r.store.applySnap(snapOf(mac, 20));
  r.store.set(path, 0.6);
  assert.equal(r.sent.length, 1);
  // another device's write lands first on the Mac
  r.store.applyPatch({ t: 'patch', seq: 21, by: 'd2', cause: 'x', set: [[path, 0.1]], del: [] });
  assert.equal(r.store.getSong(id).patch.slots[0].gain, 0.6, 'ours stays on top while in flight');
  assert.deepEqual(r.store.inflight(), [path]);
  // ours lands (its patch, then its ack): the Mac's order wins from now on
  r.store.applyPatch({ t: 'patch', seq: 22, by: 'd1', cause: 'c0', set: [[path, 0.6]], del: [] });
  await r.answer(0, { ok: true });
  assert.deepEqual(r.store.inflight(), []);
  r.store.applyPatch({ t: 'patch', seq: 23, by: 'd2', cause: 'y', set: [[path, 0.2]], del: [] });
  assert.equal(r.store.getSong(id).patch.slots[0].gain, 0.2);
  // refused (the Mac locked this device down meanwhile): the Mac's value comes back with the ack
  r.clock.advance(SLIDER_MS);
  r.store.set(path, 0.9);
  assert.equal(r.store.getSong(id).patch.slots[0].gain, 0.9);
  await r.answer(1, { ok: false, error: 'not-trusted', ret: { value: 0.2 } });
  assert.equal(r.store.getSong(id).patch.slots[0].gain, 0.2);
  assert.deepEqual(r.refusals.at(-1), ['not-trusted', path]);
  // refused without the value: ask for a snapshot
  r.clock.advance(SLIDER_MS);
  r.store.set(path, 0.7);
  await r.answer(2, { ok: false, error: 'invalid' });
  assert.deepEqual(r.sent.at(-1).msg, { t: 'get', what: 'snapshot' });
  await r.answer(3, { ok: false, error: 'rate-limited' });
  r.clock.advance(6000);
  assert.deepEqual(r.sent.at(-1).msg, { t: 'get', what: 'snapshot' }, 'tried again after the 5 s budget');
  assert.equal(r.sent.length, 5);
});

test('helpers: run on the mirror with ids minted here; the Mac runs them with the same ids (withIds); a refusal '
  + 'resyncs; Mac-only methods are refused', async () => {
  const mac = macStore();
  const r = remote();
  r.store.applySnap(snapOf(mac));
  const id = r.store.addSong(null, { name: 'From the phone' });
  assert.match(id, /^song_[a-z0-9]{6,24}$/);
  assert.equal(r.store.getSong(id).name, 'From the phone');
  const m = r.sent.at(-1).msg;
  assert.equal(m.t, 'op');
  assert.equal(m.op, 'addSong');
  assert.deepEqual(m.ids, [id]);
  const macId = mac.withIds(m.ids, () => mac.addSong(...m.args));
  assert.equal(macId, id, 'the same id on both sides');
  assert.equal(mac.getSong(id).name, 'From the phone');
  // views review S7: helpers go one at a time, each after the last one's ack
  await r.answer(r.sent.length - 1, { ok: true });
  const setId = r.store.addSetlist('Sunday', [id]);
  const m2 = r.sent.at(-1).msg;
  assert.match(setId, /^set_[a-z0-9]{6,24}$/);
  assert.equal(mac.withIds(m2.ids, () => mac.addSetlist(...m2.args)), setId);
  await r.answer(r.sent.length - 1, { ok: true });
  const k = r.store.addSlot(id);
  assert.equal(r.sent.at(-1).msg.op, 'addSlot');
  assert.equal(r.sent.at(-1).msg.ids, undefined, 'no ids for a helper that mints none');
  assert.equal(typeof k, 'number');
  const before = r.sent.length;
  await r.answer(before - 1, { ok: false, error: 'failed' });
  assert.deepEqual(r.sent.at(-1).msg, { t: 'get', what: 'snapshot' }, 'the Mac did not: take its library again');
  // bad args are refused here, nothing sent
  const n = r.sent.length;
  assert.equal(r.store.moveSong('x', 'not-an-int', 2), false);
  assert.equal(r.sent.length, n);
  assert.equal(r.refusals.at(-1)[0], 'invalid');
  for (const name of ['importJSON', 'setMidiLearn', 'setKeyboard', 'setClick', 'seedFactory', 'topUpPacks',
    'applyDeviceSettings', 'selectSongId', 'next', 'prev', 'startTrial', 'withIds', 'applyMirror', 'update']) {
    assert.equal(r.store[name]('x'), null, name);
    assert.deepEqual(r.refusals.at(-1), ['mac-only', name]);
  }
  assert.equal(r.sent.length, n);
  // a control device: refused, the mirror unchanged
  r.setTier('control');
  const count = Object.keys(r.store.get().songs).length;
  assert.equal(r.store.addSong(null, { name: 'no' }), null);
  assert.equal(Object.keys(r.store.get().songs).length, count);
});

test('Lock overlay: a trusted device’s views see performLock:false, the header the real Lock; control sees it; a '
  + 'tier change re-notifies', async () => {
  const mac = macStore();
  mac.set('settings.performLock', true);
  const r = remote({ tier: 'control' });
  r.store.applySnap(snapOf(mac));
  assert.equal(r.store.get().settings.performLock, true);
  assert.equal(r.store.loadInfo.readOnly, true, 'control: the mirror is read-only');
  const seen = [];
  r.store.subscribe((st, paths) => seen.push([st.settings.performLock, paths]));
  r.setTier('trusted');
  assert.equal(r.store.get().settings.performLock, false);
  assert.equal(r.store.rawLocked(), true);
  assert.equal(r.store.loadInfo.readOnly, false);
  assert.deepEqual(seen.at(-1), [false, ['settings.performLock']]);
  // the Lock button writes the real setting
  assert.equal(r.store.set('settings.performLock', false), true);
  assert.deepEqual(r.sent.at(-1).msg, { t: 'op', op: 'set', path: 'settings.performLock', value: false });
  assert.equal(r.store.rawLocked(), false);
  await tick();
});

test('every store method is classified: read, forwarded helper, refused or set (a new one fails here)', () => {
  const s = createStore({ storage: memoryStorage(), seed: false, ...quiet });
  const fns = Object.keys(Object.getOwnPropertyDescriptors(s)).filter((k) => typeof s[k] === 'function');
  const known = new Set([...READ_METHODS, ...Object.keys(HELPERS), ...REFUSED_METHODS, 'set']);
  assert.deepEqual(fns.filter((k) => !known.has(k)), [], 'classify these in remote-store.js');
  const r = remote();
  for (const k of fns) assert.equal(typeof r.store[k], 'function', k);
  for (const k of READ_METHODS) assert.ok(!REFUSED_METHODS.includes(k) && !(k in HELPERS), k);
});

test('D52 page 2 follow-up: a resync (the Mac\'s cached snapshot + the patches since) replays no song change; the '
  + 'song moves once, to a newer one', async () => {
  const mac = macStore();
  const ids = mac.songsInOrder().map((x) => x.id);
  assert.ok(ids.length >= 4);
  const r = remote();
  const cached = snapOf(mac, 10); // the Mac's snapshot cache: song 0 current
  r.store.applySnap(cached);
  const nav = (i) => ({ t: 'patch', by: 'mac', cause: null, set: [['settings.currentSongId', ids[i]]], del: [] });
  const ring = [];
  for (let i = 1; i <= 3; i++) { // the Mac moves song 0 → 1 → 2 → 3 (and edits a name on the way)
    const p = { ...nav(i), seq: 10 + i };
    if (i === 2) p.set.push([`songs.${ids[0]}.name`, 'Renamed']);
    ring.push(p);
    assert.equal(r.store.applyPatch(p), 'ok');
  }
  assert.equal(r.store.get().settings.currentSongId, ids[3]);
  await tick();
  // a refused op asks for a resync; the server answers with the cached snapshot (seq 10) and the ring (11..13), then
  // one newer song change (14)
  const seen = [];
  r.store.subscribe((st) => seen.push(st.settings.currentSongId));
  r.store.resync();
  assert.deepEqual(r.sent.at(-1).msg, { t: 'get', what: 'snapshot' });
  assert.equal(r.store.applySnap(cached), true);
  await tick(); // each frame is its own task on the page: the views hear each step
  for (const p of ring) {
    assert.equal(r.store.applyPatch(p), 'ok');
    await tick();
  }
  assert.ok(seen.length > 0);
  assert.ok(seen.every((s) => s === ids[3]), `no song change replayed: ${seen.join(',')}`);
  assert.equal(r.store.getSong(ids[0]).name, 'Renamed', 'the other edits in the catch-up still land');
  assert.equal(r.store.applyPatch({ ...nav(1), seq: 14 }), 'ok'); // past the mirror's seq: a real song change
  await tick();
  assert.equal(r.store.get().settings.currentSongId, ids[1]);
  assert.equal(seen.at(-1), ids[1]);
  // a base that is not a resync's (a new hello) applies its nav as before
  const fresh = snapOf(mac, 3);
  fresh.lib.settings.currentSongId = ids[2];
  r.store.applySnap(fresh);
  assert.equal(r.store.get().settings.currentSongId, ids[2]);
});

// ---- switch-on review A S2 (its resync-reload.test.mjs PoC, made a case): a Mac page reload is a new feed
test('switch-on A S2: after a Mac page reload (seq starts again) the phone takes the new feed\'s nav and follows it',
  async () => {
    const mac = macStore();
    const ids = mac.songsInOrder().map((x) => x.id);
    const r = remote();
    mac.set('settings.currentSongId', ids[0]);
    assert.equal(r.store.applySnap({ ...snapOf(mac, 500), epoch: 'feedA' }), true); // a long-lived feed
    // the Mac page reloads (remote-host anew: seq 1 again, another epoch); the Mac is on song 1
    mac.set('settings.currentSongId', ids[1]);
    const p1 = { t: 'patch', seq: 1, by: 'mac', cause: null, set: [['settings.currentSongId', ids[1]]], del: [] };
    assert.equal(r.store.applyPatch(p1), 'stale');
    assert.equal(r.store.needsBase, true, 'a seq below ours: another feed');
    r.store.resync();
    assert.deepEqual(r.sent.at(-1).msg, { t: 'get', what: 'snapshot' });
    assert.equal(r.store.applySnap({ ...snapOf(mac, 2), epoch: 'feedB' }), true);
    await tick();
    assert.equal(r.store.get().settings.currentSongId, ids[1], 'the new base\'s nav');
    for (const [seq, i] of [[3, 2], [4, 3]]) {
      const p = { t: 'patch', seq, by: 'mac', cause: null, set: [['settings.currentSongId', ids[i]]], del: [] };
      assert.equal(r.store.applyPatch(p), 'ok');
      await tick();
    }
    assert.equal(r.store.get().settings.currentSongId, ids[3], 'the phone follows the new feed (the PoC: song 0)');
  });

test('switch-on A S2: the epoch alone decides (a ctl or a resync base of another feed is taken whole, nav included)',
  async () => {
    const mac = macStore();
    const ids = mac.songsInOrder().map((x) => x.id);
    const r = remote();
    mac.set('settings.currentSongId', ids[0]);
    r.store.applySnap({ ...snapOf(mac, 50), epoch: 'feedA' });
    assert.equal(r.store.checkEpoch('feedA'), 'ok');
    assert.equal(r.store.checkEpoch(undefined), 'ok', 'an older Mac sends none');
    // a refused op resyncs; meanwhile the Mac page reloaded: its base is seq 3 of feedB (≤ 50, but not our feed)
    r.store.resync();
    mac.set('settings.currentSongId', ids[2]);
    r.store.applySnap({ ...snapOf(mac, 3), epoch: 'feedB' });
    assert.equal(r.store.get().settings.currentSongId, ids[2], 'not the old nav kept for feedA');
    assert.equal(r.store.applyPatch({ t: 'patch', seq: 4, set: [['settings.currentSongId', ids[3]]], del: [] }), 'ok');
    assert.equal(r.store.get().settings.currentSongId, ids[3]);
    // a ctl of yet another feed: a whole base is needed
    assert.equal(r.store.checkEpoch('feedC'), 'gap');
    assert.equal(r.store.needsBase, true);
  });
