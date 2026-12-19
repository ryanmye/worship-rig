// Full remote page core (REMOTE-FULL §4.4, §4.8, §6, §9 step 5): app/remote/full/remote-controller.js, a fake link:
// D34's set as `cmd` at every tier (PANIC as `cmd panic`), a song change refused 'rate-limited' says 'busy' and is
// never queued (busv2-review round 4 S4-1; Ryan's pending UX default), the other actions as `act` for trusted only,
// getters and events from ctl / ev, the shared Revert baseline (ctl.baseline {id, rev}, `get baseline` trusted only),
// scenes.view / adjust on the mirrored scene state, and the Mac-only members inert.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRemoteController, CMD_MEMBERS, INERT, RATE_LIMITED } from
  '../../../app/remote/full/remote-controller.js';
import { createRemoteStore } from '../../../app/remote/full/remote-store.js';
import { ACTIONS } from '../../../app/js/shared/remote-ops.js';
import { mirrorState } from '../../../app/js/remote-host.js';
import { createStore, memoryStorage } from '../../../app/js/store.js';
import { applyScene } from '../../../app/js/shared/scenes.js';
import { fakeClock, fakeStorage } from './full-fakes.mjs';

const tick = () => new Promise((r) => setImmediate(r));

function setup(tier = 'control') {
  const sent = [];
  const refusals = [];
  const events = [];
  let t = tier;
  const request = (msg) => new Promise((resolve) => sent.push({ msg, resolve }));
  const clock = fakeClock();
  const store = createRemoteStore({ request, tier: () => t, localStorage: fakeStorage(), timers: clock.timers,
    now: clock.now });
  const mac = createStore({ storage: memoryStorage(), requestIdle: null, warn: () => {}, autoFlush: false });
  store.applySnap({ t: 'snap', seq: 1, lib: JSON.parse(JSON.stringify(mirrorState(mac.get()))) });
  store.setTier(t);
  const c = createRemoteController({ request, tier: () => t, store, onRefuse: (e, w) => refusals.push([e, w]) });
  for (const type of ['busy', 'status', 'scene', 'lock', 'songSelected', 'action', 'trial', 'edited']) {
    c.addEventListener(type, (e) => events.push([type, e.detail]));
  }
  return {
    c, sent, refusals, events, mac, store,
    setTier(x) {
      t = x;
      c.onTier();
    },
    async answer(i, ack) {
      sent[i].resolve({ t: 'ack', id: `c${i}`, ...ack });
      await tick();
    },
  };
}

test('D34’s set goes as cmd at every tier; PANIC as cmd panic', async () => {
  for (const tier of ['control', 'trusted']) {
    const s = setup(tier);
    s.c.nextSong();
    s.c.scenes.next();
    s.c.scenes.prev();
    s.c.panic();
    s.c.droneOn();
    s.c.droneOff();
    assert.deepEqual(s.sent.map((x) => x.msg), [
      { t: 'cmd', cmd: 'nextSong' }, { t: 'cmd', cmd: 'nextSnapshot' }, { t: 'cmd', cmd: 'prevSnapshot' },
      { t: 'cmd', cmd: 'panic' }, { t: 'cmd', cmd: 'droneOn' }, { t: 'cmd', cmd: 'droneOff' },
    ], tier);
    await s.answer(0, { ok: true });
    s.c.prevSong();
    assert.deepEqual(s.sent.at(-1).msg, { t: 'cmd', cmd: 'prevSong' });
  }
  assert.deepEqual(Object.values(CMD_MEMBERS).sort(), ['nextSnapshot', 'nextSong', 'panic', 'prevSnapshot',
    'prevSong']);
});

test('a song change refused rate-limited says busy (loading…), is not queued; one in flight at a time', async () => {
  assert.equal(RATE_LIMITED.mode, 'hint');
  const s = setup('control');
  const p = s.c.nextSong();
  assert.equal(s.sent.length, 1);
  const again = await s.c.nextSong(); // while the first waits for its ack
  assert.equal(again, false);
  assert.equal(s.sent.length, 1, 'not sent, not queued');
  assert.deepEqual(s.events.at(-1), ['busy', { fn: 'nextSong', why: 'in-flight' }]);
  await s.answer(0, { ok: false, error: 'rate-limited' });
  assert.equal(await p, false);
  assert.deepEqual(s.events.at(-1), ['busy', { fn: 'nextSong', why: 'rate-limited' }]);
  assert.equal(s.refusals.length, 0, 'busy is not a refusal');
  await tick();
  assert.equal(s.sent.length, 1, 'never retried by itself');
  s.c.nextSong(); // the person presses again
  assert.equal(s.sent.length, 2);
  await s.answer(1, { ok: false, error: 'locked' });
  assert.deepEqual(s.refusals.at(-1), ['locked', 'nextSong']);
});

test('the other actions: act for trusted only; a control device is refused here; ret comes back', async () => {
  const s = setup('control');
  assert.equal(await s.c.go(), null);
  assert.deepEqual(s.refusals.at(-1), ['not-trusted', 'go']);
  assert.equal(s.sent.length, 0);
  s.setTier('trusted');
  const g = s.c.go();
  assert.deepEqual(s.sent.at(-1).msg, { t: 'act', fn: 'go', args: [] });
  await s.answer(s.sent.length - 1, { ok: true, ret: true });
  assert.equal(await g, true);
  s.c.selectSong('song_x', { index: 2 });
  assert.deepEqual(s.sent.at(-1).msg, { t: 'act', fn: 'selectSong', args: ['song_x', { index: 2 }] });
  s.c.fadeOutAll(4);
  assert.deepEqual(s.sent.at(-1).msg, { t: 'act', fn: 'fadeOutAll', args: [4] });
  s.c.scenes.go(1);
  assert.deepEqual(s.sent.at(-1).msg, { t: 'act', fn: 'scenes.go', args: [1] });
  for (const name of Object.keys(ACTIONS)) {
    const fn = name.startsWith('scenes.') ? s.c.scenes[name.slice(7)] : name === 'revert' ? s.c.baseline.revert
      : s.c[name];
    assert.equal(typeof fn, 'function', name);
  }
});

test('ctl: status, getters, lock and edited events; ev re-emitted', () => {
  const s = setup('control');
  const status = { audio: 'running', loading: true, ready: true, recording: false, songId: 'a', cue: null,
    go: null, click: { on: false, counting: false, available: true }, lowResource: false,
    library: { readOnly: false } };
  s.c.onCtl({ t: 'ctl', seq: 3, status, songs: { 'a@0': { state: 'current', load: 'ready', cued: false,
    going: false } }, scenes: { id: 'a', n: null, count: 2 }, goTarget: { id: 'b', index: 1, cued: true },
  trial: null, engineSlots: 16, locked: true, screenLocked: false, baseline: null, edited: null, mac: '2.1.0' });
  assert.deepEqual(s.c.status, status);
  assert.deepEqual(s.c.songState('a', 0), { state: 'current', load: 'ready', cued: false, going: false });
  assert.equal(s.c.songState('zz', 4).state, null);
  assert.deepEqual(s.c.goTarget(), { id: 'b', index: 1, cued: true });
  assert.deepEqual(s.c.scenes.state(), { id: 'a', n: null, count: 2 });
  assert.equal(s.c.engineSlots(), 16);
  assert.equal(s.c.songReady('a'), false, 'loading');
  const types = s.events.map((e) => e[0]);
  for (const t of ['status', 'scene', 'lock']) assert.ok(types.includes(t), t);
  assert.deepEqual(s.events.find((e) => e[0] === 'lock')[1], { locked: true, screenLocked: false });
  const n = s.events.length;
  s.c.onCtl({ t: 'ctl', seq: 3, status, scenes: { id: 'a', n: null, count: 2 }, locked: true, screenLocked: false });
  assert.equal(s.events.filter((e) => e[0] === 'status').length, 1, 'no status event without a change');
  assert.ok(s.events.length >= n);
  s.c.onEv({ t: 'ev', type: 'songSelected', detail: { id: 'b' } });
  s.c.onEv({ t: 'ev', type: 'action', detail: { type: 'panic' } });
  assert.deepEqual(s.events.slice(-2), [['songSelected', { id: 'b' }], ['action', { type: 'panic' }]]);
  let got = null;
  const off = s.c.on('songSelected', (d) => (got = d));
  s.c.onEv({ t: 'ev', type: 'songSelected', detail: { id: 'c' } });
  off();
  assert.deepEqual(got, { id: 'c' });
  const st = [];
  s.c.onStatus((x) => st.push(x));
  assert.deepEqual(st, [status], 'onStatus calls at once');
});

test('the Revert baseline (R5): control sees {id, rev} only; trusted fetches the song when the rev moves; revert is '
  + 'act revert', async () => {
  const s = setup('control');
  let changes = 0;
  s.c.baseline.onChange(() => changes++);
  s.c.onCtl({ t: 'ctl', seq: 1, baseline: { id: 'a', rev: 1 } });
  assert.deepEqual(s.c.baseline.ref(), { id: 'a', rev: 1 });
  assert.equal(s.c.baseline.get(), null);
  assert.equal(s.sent.length, 0, 'control never asks (trusted-only get)');
  assert.equal(changes, 1);
  s.setTier('trusted');
  assert.deepEqual(s.sent.at(-1).msg, { t: 'get', what: 'baseline' });
  await s.answer(0, { ok: true, ret: { id: 'a', rev: 1, song: { id: 'a', name: 'A' } } });
  assert.deepEqual(s.c.baseline.get(), { id: 'a', song: { id: 'a', name: 'A' } });
  assert.equal(changes, 2);
  // the Mac took a new snapshot: the old song is no longer the baseline until the new one is in
  s.c.onCtl({ t: 'ctl', seq: 2, baseline: { id: 'a', rev: 2 } });
  assert.equal(s.c.baseline.get(), null);
  assert.equal(s.sent.length, 2);
  // it moved again while the answer was on its way: the stale answer is dropped, asked again
  s.c.onCtl({ t: 'ctl', seq: 3, baseline: { id: 'b', rev: 3 } });
  await s.answer(1, { ok: true, ret: { id: 'a', rev: 2, song: { id: 'a', name: 'old' } } });
  assert.equal(s.c.baseline.get(), null);
  assert.deepEqual(s.sent.at(-1).msg, { t: 'get', what: 'baseline' });
  await s.answer(s.sent.length - 1, { ok: true, ret: { id: 'b', rev: 3, song: { id: 'b', name: 'B' } } });
  assert.equal(s.c.baseline.get().song.name, 'B');
  s.c.baseline.revert();
  assert.deepEqual(s.sent.at(-1).msg, { t: 'act', fn: 'revert', args: [] });
  s.c.revertSong();
  assert.deepEqual(s.sent.at(-1).msg, { t: 'act', fn: 'revert', args: [] });
});

test('scenes: view() applies the playing snapshot; adjust/take only when the snapshot holds the field', async () => {
  const s = setup('trusted');
  const id = s.store.get().settings.currentSongId;
  const song = s.store.getSong(id);
  const scene = { slots: [{ gain: 0.11 }], fx: { reverb: { size: 0.9 } } };
  const p = { t: 'patch', seq: 2, by: 'mac', cause: null, set: [[`songs.${id}.scenes`, [scene]]], del: [] };
  assert.equal(s.store.applyPatch(p), 'ok');
  const withScene = s.store.getSong(id);
  assert.equal(s.c.scenes.view(withScene), withScene, 'no snapshot playing');
  s.c.onCtl({ t: 'ctl', seq: 2, scenes: { id, n: 0, count: 1 } });
  assert.deepEqual(s.c.scenes.view(withScene), applyScene(withScene, withScene.scenes[0]));
  assert.equal(s.c.scenes.adjust('slots.0.gain', 0.3), true);
  assert.deepEqual(s.sent.at(-1).msg, { t: 'act', fn: 'scenes.adjust', args: ['slots.0.gain', 0.3] });
  const n = s.sent.length;
  assert.equal(s.c.scenes.adjust('drone.gain', 0.3), false, 'the song’s own field: the view writes the song');
  assert.equal(s.c.scenes.take(`songs.${id}.patch.fx.reverb.size`, 0.5), true);
  assert.deepEqual(s.sent.at(-1).msg.args, ['fx.reverb.size', 0.5]);
  assert.equal(s.c.scenes.take(`songs.${id}.patch.fx.delay.time`, 0.5), false);
  assert.equal(s.c.scenes.take('songs.other.patch.fx.reverb.size', 0.5), false, 'another song');
  assert.equal(s.sent.length, n + 1);
  s.setTier('control');
  assert.equal(s.c.scenes.adjust('slots.0.gain', 0.3), false);
  assert.ok(song);
});

test('Mac-only members are inert; on-screen notes, wheels and bend do nothing', () => {
  const s = setup('trusted');
  for (const [k, v] of Object.entries(INERT)) assert.deepEqual(s.c[k](), v, k);
  for (const k of ['noteOn', 'noteOff', 'sustain', 'bend', 'wheel', 'nudgeWheel', 'expression', 'releaseAll']) {
    assert.equal(s.c.perform[k](60), undefined, k);
  }
  assert.equal(s.c.slotLevel(0), null);
  assert.equal(s.c.patchPacks(), null);
  assert.equal(s.c.kbOctave, 0);
  assert.equal(s.sent.length, 0, 'nothing reached the Mac');
});

test('TAPGO: tapSong follows the Mac’s settings.songTapAction (mirrored) with the existing acts; no new wire op',
  async () => {
    assert.equal('tapSong' in ACTIONS, false, 'not a remote-ops action: the native server lists stay as they are');
    const s = setup('trusted');
    const acts = () => s.sent.map((x) => x.msg).filter((m) => m.t === 'act');
    // cue (absent, D6): a tap cues; on the cued entry it clears, or GOes for a key
    const t1 = s.c.tapSong('song_b', { index: 1 });
    await tick();
    assert.deepEqual(acts().at(-1), { t: 'act', fn: 'cueSong', args: ['song_b', { index: 1 }] });
    await s.answer(s.sent.length - 1, { ok: true, ret: true });
    assert.equal(await t1, true);
    s.c.onCtl({ t: 'ctl', seq: 4, songs: { 'song_b@1': { state: 'cued', load: 'ready', cued: true, going: false } } });
    s.c.tapSong('song_b', { index: 1 });
    await tick();
    assert.deepEqual(acts().at(-1), { t: 'act', fn: 'clearCue', args: [] });
    s.c.tapSong('song_b', { index: 1, key: true });
    await tick();
    assert.deepEqual(acts().at(-1), { t: 'act', fn: 'go', args: [] });
    const n = acts().length;
    // switch: cueSong, then GO once it is cued (the Mac's tapSong in two acts)
    s.mac.set('settings.songTapAction', 'switch');
    s.store.applySnap({ t: 'snap', seq: 2, lib: JSON.parse(JSON.stringify(mirrorState(s.mac.get()))) });
    assert.equal(s.store.get().settings.songTapAction, 'switch', 'mirrored');
    const t2 = s.c.tapSong('song_c', { index: 2 });
    await tick();
    assert.deepEqual(acts().slice(n), [{ t: 'act', fn: 'cueSong', args: ['song_c', { index: 2 }] }]);
    await s.answer(s.sent.length - 1, { ok: true, ret: true });
    await tick();
    assert.deepEqual(acts().at(-1), { t: 'act', fn: 'go', args: [] });
    await s.answer(s.sent.length - 1, { ok: true, ret: true });
    assert.equal(await t2, true);
    // the playing song: cueSong answers false (it clears the cue on the Mac), and nothing more is sent
    const m = acts().length;
    const t3 = s.c.tapSong('song_a', { index: 0 });
    await tick();
    await s.answer(s.sent.length - 1, { ok: true, ret: false });
    assert.equal(await t3, false);
    assert.deepEqual(acts().slice(m), [{ t: 'act', fn: 'cueSong', args: ['song_a', { index: 0 }] }]);
    // a control device: refused, as cueSong is
    const c = setup('control');
    assert.equal(await c.c.tapSong('song_b', { index: 1 }), null);
    assert.deepEqual(c.refusals.at(-1), ['not-trusted', 'cueSong']);
  });
