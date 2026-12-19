// Full remote, round 5 review (REVIEW-5) on the page core and remote-host: the reviewer's client PoCs
// (round5/client.test.mjs) as tests.
// - B5-2: a reloaded page's ids never collide with the last page's (per-load prefix), and remote-host keys dedupe by
//   the server's socket session and never answers PANIC from dedupe: after a reload, `panic` with the old `c1` runs.
// - S5-1: the QR link's code is disarmed by the first welcome, so a pairing that ends later (`not-paired`) is not
//   undone by it; a removed / forgotten end blocks it (the server now says so even after a sleep: ctest round5).
// - S5-2: an edit lost offline marks the store; the next hello asks for a whole base; phone and Mac agree after it,
//   and the person was told 'not-saved'.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTransport, armQrCode, loadPrefix, TOKEN_KEY } from '../../../app/remote/full/transport.js';
import { createRemoteStore } from '../../../app/remote/full/remote-store.js';
import { createRemoteHost, mirrorState } from '../../../app/js/remote-host.js';
import { createStore, memoryStorage } from '../../../app/js/store.js';
import { fakeClock, fakeStorage, fakeWebSocketClass, fakeFetch } from './full-fakes.mjs';

const tick = () => new Promise((r) => setImmediate(r));
const macStore = () => createStore({ storage: memoryStorage(), requestIdle: null, warn: () => {}, autoFlush: false,
  debounceMs: 0 });

test('B5-2: each page load numbers its requests under its own prefix', () => {
  const ids = [];
  for (let load = 0; load < 2; load++) {
    const WS = fakeWebSocketClass();
    const tr = createTransport({ wsUrl: () => 'ws://x/ws', WebSocket: WS, storage: fakeStorage({ [TOKEN_KEY]: 't' }),
      onMessage: () => {}, timers: fakeClock().timers });
    tr.start();
    WS.last.handshake({ tier: 'trusted' });
    tr.request({ t: 'cmd', cmd: 'panic' });
    tr.request({ t: 'cmd', cmd: 'nextSong' });
    const sent = WS.last.sentOf('cmd').map((m) => m.id);
    for (const id of sent) assert.match(id, /^c[a-z0-9]{8}-\d+$/);
    assert.ok(sent.every((id) => id.length <= 32), 'the server’s id rule');
    ids.push(...sent);
  }
  assert.equal(new Set(ids).size, 4, ids.join(' '));
  assert.notEqual(loadPrefix(), loadPrefix());
});

test('B5-2: remote-host dedupes per socket session and never answers PANIC from dedupe (reload, then panic:c1 runs)',
  async () => {
    const store = macStore();
    const ctl = new EventTarget();
    ctl.scenes = { state: () => null };
    const ran = [];
    ctl.handleRemoteCommand = (c) => (ran.push(c.type), true);
    const replies = [];
    const host = createRemoteHost({ store, controller: ctl, publish: () => {}, reply: (d, j) => replies.push(j),
      tierOf: () => 'trusted' });
    const page1 = { device: 'd1', tier: 'trusted', name: 'Ryan', session: 1 };
    const page2 = { device: 'd1', tier: 'trusted', name: 'Ryan', session: 2 }; // the reloaded page: a new socket
    assert.equal((await host.receive(page1, { t: 'cmd', id: 'c1', cmd: 'nextSong' })).ok, true);
    assert.equal((await host.receive(page2, { t: 'cmd', id: 'c1', cmd: 'panic' })).ok, true);
    assert.deepEqual(ran, ['nextSong', 'panic'], 'the PANIC ran');
    // a retry on the same socket is still answered from its first result (REMOTE.md §2.3)…
    await host.receive(page2, { t: 'cmd', id: 'c2', cmd: 'nextSong' });
    await host.receive(page2, { t: 'cmd', id: 'c2', cmd: 'nextSong' });
    assert.equal(ran.filter((x) => x === 'nextSong').length, 2, 'c2 ran once');
    // …but a PANIC never is, even with the same id on the same socket (it is idempotent: run it)
    await host.receive(page2, { t: 'cmd', id: 'c3', cmd: 'panic' });
    await host.receive(page2, { t: 'cmd', id: 'c3', cmd: 'panic' });
    await host.receive(page2, { t: 'act', id: 'c4', fn: 'panic' });
    await host.receive(page2, { t: 'act', id: 'c4', fn: 'panic' });
    assert.equal(ran.filter((x) => x === 'panic').length, 3, 'cmd panic ×2 ran (act panic goes to controller.panic)');
    // round 6 N6-2: no session (an older native build): never deduped, PANIC included (each runs)
    await host.receive({ device: 'd9', tier: 'trusted', name: 'x' }, { t: 'cmd', id: 'z', cmd: 'prevSong' });
    await host.receive({ device: 'd9', tier: 'trusted', name: 'x' }, { t: 'cmd', id: 'z', cmd: 'prevSong' });
    assert.equal(ran.filter((x) => x === 'prevSong').length, 2);
    await host.receive({ device: 'd9', tier: 'trusted', name: 'x' }, { t: 'cmd', id: 'z', cmd: 'panic' });
    assert.equal(ran.filter((x) => x === 'panic').length, 4);
    host.dispose();
  });

function qrSetup(token) {
  const WS = fakeWebSocketClass();
  const storage = fakeStorage(token ? { [TOKEN_KEY]: token } : {});
  const fetch = fakeFetch(() => ({ status: 200, json: { token: 'new-token' } }));
  const clock = fakeClock();
  const tr = createTransport({ wsUrl: () => 'ws://x/ws', WebSocket: WS, storage, fetch, onMessage: () => {},
    timers: clock.timers, now: clock.now });
  return { WS, storage, fetch, clock, tr };
}

test('S5-1: the QR code is disarmed by the first welcome: a later not-paired end does not pair by itself', async () => {
  const s = qrSetup('old-token');
  const qr = armQrCode(s.tr, '123456');
  s.tr.start();
  s.WS.last.handshake({ tier: 'trusted' }); // already paired: live, the code unused
  assert.equal(qr.armed, false);
  s.WS.last.serverClose(1006, ''); // the phone sleeps; the Mac removes it meanwhile
  s.clock.advance(1000);
  s.WS.last.open();
  s.WS.last.serverClose(4001, 'not-paired'); // even an old server's reason
  await tick();
  assert.equal(s.tr.state, 'unpaired');
  assert.equal(s.fetch.calls.length, 0, 'no POST /api/pair');
});

test('S5-1: a fresh device pairs once from the link; removed / forgotten block it; evicted only offers', async () => {
  const fresh = qrSetup(null);
  armQrCode(fresh.tr, '123456');
  fresh.tr.start();
  await tick();
  assert.deepEqual(fresh.fetch.calls.map((c) => c.body), [{ code: '123456' }]);
  for (const reason of ['removed', 'forgotten', 'evicted', 'address-changed']) {
    const s = qrSetup('tok');
    s.tr.start();
    s.WS.last.open();
    s.WS.last.serverClose(4001, reason); // before any welcome: the server's reason for a dead token (round 5)
    armQrCode(s.tr, '123456'); // the page reloaded with the link
    s.tr.start();
    await tick();
    assert.equal(s.fetch.calls.length, 0, reason);
  }
});

test('S5-2: an edit lost offline: told "not-saved", the next hello has no `have`, and after the base phone and Mac '
  + 'agree', async () => {
  const mac = macStore();
  const clock = fakeClock();
  let online = true;
  const sent = [];
  const refusals = [];
  const store = createRemoteStore({
    request: async (msg) => {
      sent.push(msg);
      return online ? { t: 'ack', ok: true } : { t: 'ack', ok: false, error: 'offline' };
    },
    tier: () => 'trusted', onRefuse: (e, w) => refusals.push([e, w]), localStorage: fakeStorage(),
    timers: clock.timers, now: clock.now,
  });
  store.setTier('trusted');
  store.applySnap({ t: 'snap', seq: 5, lib: JSON.parse(JSON.stringify(mirrorState(mac.get()))) });
  const sid = mac.get().settings.currentSongId;
  const before = mac.getSong(sid).name;
  online = false;
  store.set(`songs.${sid}.name`, 'Renamed offline');
  clock.advance(1000);
  for (let i = 0; i < 5; i++) await tick();
  assert.deepEqual(refusals.at(-1), ['not-saved', `songs.${sid}.name`], 'the person is told');
  assert.equal(store.needsBase, true);
  // the reconnect's hello (main.js's `have`): a whole base, not a catch-up that would carry nothing for this path
  const WS = fakeWebSocketClass();
  const tr = createTransport({ wsUrl: () => 'ws://x/ws', WebSocket: WS, storage: fakeStorage({ [TOKEN_KEY]: 't' }),
    onMessage: () => {}, timers: clock.timers, have: () => (store.needsBase ? null : store.seq) });
  tr.start();
  WS.last.open();
  WS.last.recv({ seq: 1, ready: true });
  assert.equal(WS.last.sentOf('hello')[0].have, null);
  online = true;
  store.applySnap({ t: 'snap', seq: 9, lib: JSON.parse(JSON.stringify(mirrorState(mac.get()))) });
  assert.equal(store.needsBase, false);
  assert.equal(store.getSong(sid).name, mac.getSong(sid).name, 'phone and Mac agree');
  assert.equal(store.getSong(sid).name, before);
  // and the same edit made again, online, lands
  store.set(`songs.${sid}.name`, 'Renamed online');
  clock.advance(1000);
  await tick();
  assert.deepEqual(sent.at(-1), { t: 'op', op: 'set', path: `songs.${sid}.name`, value: 'Renamed online' });
  // a helper lost offline marks it too
  online = false;
  store.addSong(null, { name: 'Lost' });
  await tick();
  assert.equal(store.needsBase, true);
  assert.equal(refusals.at(-1)[0], 'not-saved');
});
