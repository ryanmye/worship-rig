// Full remote page core (REMOTE-FULL §4.7, §6, §9 step 5): app/remote/full/transport.js against a fake socket and a
// fake clock: pairing, auth → hello (with `have`) → welcome, ids and acks, ping / liveness, reconnect with backoff,
// 4001 with its reason (never auto-pair after 'removed' / 'forgotten': busv2-review S5 / Q3), 4002, 1013 / 1008.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTransport, T, TOKEN_KEY, BLOCK_KEY, CLOSE, pairMessage, endedMessage } from
  '../../../app/remote/full/transport.js';
import { fakeClock, fakeStorage, fakeWebSocketClass, fakeFetch } from './full-fakes.mjs';

function setup(o = {}) {
  const clock = fakeClock();
  const WS = fakeWebSocketClass();
  const storage = o.storage || fakeStorage();
  const msgs = [];
  const states = [];
  let have = o.have ?? null;
  const fetch = fakeFetch(o.pair || ((b) => (b.code === '123456' ? { status: 200, json: { token: 'tok1' } }
    : { status: 403, json: { error: 'wrong-code' } })));
  const tr = createTransport({
    wsUrl: () => 'ws://mac:8450/ws', WebSocket: WS, fetch, storage, name: () => 'Ryan’s iPhone',
    have: () => have, onMessage: (m) => msgs.push(m), timers: clock.timers, now: clock.now,
  });
  tr.addEventListener('state', (e) => states.push(e.detail));
  return { tr, clock, WS, storage, msgs, states, fetch, setHave: (v) => (have = v) };
}
const flush = () => new Promise((r) => setImmediate(r));

test('pair, then auth → hello (name, have) → welcome; the token is kept', async () => {
  const s = setup();
  s.tr.start();
  assert.equal(s.tr.state, 'unpaired', 'no token: pair first');
  assert.equal(s.WS.all.length, 0);
  const bad = await s.tr.pair('000000');
  assert.deepEqual(bad, { ok: false, message: pairMessage('wrong-code', 403) });
  const r = await s.tr.pair('123456');
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(s.fetch.calls.at(-1), { url: '/api/pair', body: { code: '123456' } });
  assert.equal(s.storage.getItem(TOKEN_KEY), 'tok1');
  const ws = s.WS.last;
  assert.equal(ws.url, 'ws://mac:8450/ws');
  assert.equal(s.tr.state, 'connecting');
  ws.open();
  assert.deepEqual(ws.sent, [{ auth: 'tok1' }]);
  ws.recv({ seq: 3, ready: true }); // the v1 view after auth
  ws.recv({ seq: 4, ready: true }); // a second one: hello only once
  assert.deepEqual(ws.sentOf('hello'), [{ t: 'hello', v: 2, have: null, name: 'Ryan’s iPhone' }]);
  ws.recv({ t: 'welcome', v: 2, device: 'd3', tier: 'control', name: 'Ryan’s iPhone', seq: 7, check: null });
  assert.equal(s.tr.state, 'live');
  assert.equal(s.tr.tier, 'control');
  assert.equal(s.tr.device, 'd3');
  ws.recv({ t: 'snap', seq: 7, lib: {} });
  assert.deepEqual(s.msgs.map((m) => m.t), ['snap']);
  // a stored token connects at start
  const t2 = setup({ storage: fakeStorage({ [TOKEN_KEY]: 'tok9' }) });
  t2.tr.start();
  assert.equal(t2.WS.all.length, 1);
  t2.WS.last.open();
  assert.deepEqual(t2.WS.last.sent, [{ auth: 'tok9' }]);
});

test('requests get ids and their acks; offline and timeout resolve; PANIC may carry an id too', async () => {
  const s = setup({ storage: fakeStorage({ [TOKEN_KEY]: 'tok' }) });
  const off = await s.tr.request({ t: 'cmd', cmd: 'nextSong' });
  assert.deepEqual([off.ok, off.error], [false, 'offline'], 'before the welcome');
  s.tr.start();
  const ws = s.WS.last;
  ws.handshake();
  const p1 = s.tr.request({ t: 'cmd', cmd: 'panic' });
  const p2 = s.tr.request({ t: 'op', op: 'set', path: 'songs.a.name', value: 'x' });
  const [m1, m2] = ws.sent.slice(-2);
  assert.match(m1.id, /^c[a-z0-9]{8}-\d+$/); // round 5 B5-2: the load prefix
  assert.notEqual(m1.id, m2.id);
  assert.deepEqual({ ...m1, id: 0 }, { t: 'cmd', cmd: 'panic', id: 0 });
  ws.recv({ t: 'ack', id: m2.id, ok: false, error: 'not-trusted' });
  ws.recv({ t: 'ack', id: m1.id, ok: true });
  assert.deepEqual(await p1, { t: 'ack', id: m1.id, ok: true });
  assert.equal((await p2).error, 'not-trusted');
  const p3 = s.tr.request({ t: 'get', what: 'baseline' });
  s.clock.advance(T.ACK_MS + 1);
  assert.equal((await p3).error, 'timeout');
  // a socket that goes away fails what is still waiting
  const p4 = s.tr.request({ t: 'act', fn: 'go' });
  ws.serverClose(1001, 'idle');
  assert.equal((await p4).error, 'offline');
  assert.equal(s.msgs.length, 0, 'acks are not messages');
});

test('liveness: ping every 10 s; nothing heard for 25 s replaces the socket; reconnects send hello.have', () => {
  const s = setup({ storage: fakeStorage({ [TOKEN_KEY]: 'tok' }), have: 41 });
  s.tr.start();
  const ws = s.WS.last;
  ws.handshake();
  s.clock.advance(T.PING_MS);
  assert.equal(ws.sentOf('ping').length, 1);
  ws.recv({ t: 'pong' });
  s.clock.advance(T.PING_MS);
  assert.equal(ws.sentOf('ping').length, 2);
  s.clock.advance(T.SILENT_MS); // silent since the last pong
  assert.ok(ws.closedByClient, 'the dead socket is closed');
  assert.equal(s.tr.state, 'connecting');
  s.clock.advance(T.BACKOFF_MS[0]);
  const ws2 = s.WS.last;
  assert.notEqual(ws2, ws);
  s.setHave(57);
  ws2.open();
  ws2.recv({ seq: 1, ready: true });
  assert.deepEqual(ws2.sentOf('hello')[0].have, 57, 'catch-up from the base this page holds');
});

test('4001 removed / forgotten: token dropped, blocked (never pairs by itself, also after a restart); a typed code '
  + 'lifts it', async () => {
  for (const reason of ['removed', 'forgotten']) {
    const s = setup({ storage: fakeStorage({ [TOKEN_KEY]: 'tok' }) });
    s.tr.start();
    const ws = s.WS.last;
    ws.handshake();
    ws.recv({ t: 'bye', reason });
    ws.serverClose(CLOSE.NOT_PAIRED, reason);
    assert.equal(s.tr.state, 'blocked', reason);
    assert.equal(s.states.at(-1).message, endedMessage(reason));
    assert.equal(s.storage.getItem(TOKEN_KEY), null);
    assert.equal(s.storage.getItem(BLOCK_KEY), reason);
    s.clock.advance(60000);
    assert.equal(s.WS.all.length, 1, 'no reconnect, no pairing');
    // a reload of the page: still blocked
    const again = setup({ storage: s.storage });
    again.tr.start();
    assert.equal(again.tr.state, 'blocked');
    assert.equal(again.fetch.calls.length, 0);
    // a person enters the code
    assert.deepEqual(await again.tr.pair('123456'), { ok: true });
    assert.equal(again.storage.getItem(BLOCK_KEY), null);
    again.WS.last.handshake();
    assert.equal(again.tr.state, 'live');
  }
});

test('4001 evicted / address-changed / not-paired: unpaired (pair again); the close reason alone is enough', () => {
  for (const reason of ['evicted', 'address-changed', 'not-paired']) {
    const s = setup({ storage: fakeStorage({ [TOKEN_KEY]: 'tok' }) });
    s.tr.start();
    s.WS.last.handshake();
    s.WS.last.serverClose(CLOSE.NOT_PAIRED, reason); // no bye first
    assert.equal(s.tr.state, 'unpaired', reason);
    assert.equal(s.states.at(-1).reason, reason);
    assert.equal(s.storage.getItem(BLOCK_KEY), null);
    assert.equal(s.storage.getItem(TOKEN_KEY), null);
  }
});

test('4002 and network drops reconnect with backoff; 1013 / 1008 wait at least LATER_MS', () => {
  const s = setup({ storage: fakeStorage({ [TOKEN_KEY]: 'tok' }) });
  s.tr.start();
  s.WS.last.open(); // opened, auth never answered
  s.WS.last.serverClose(CLOSE.AUTH_TIMEOUT, 'auth timeout');
  assert.equal(s.tr.state, 'connecting');
  s.clock.advance(T.BACKOFF_MS[0] - 1);
  assert.equal(s.WS.all.length, 1);
  s.clock.advance(1);
  assert.equal(s.WS.all.length, 2);
  s.WS.last.serverClose(1006, ''); // never opened: the next try backs off more
  s.clock.advance(T.BACKOFF_MS[1]);
  assert.equal(s.WS.all.length, 3);
  for (const code of [CLOSE.TRY_LATER, CLOSE.POLICY]) {
    const n = s.WS.all.length;
    s.WS.last.serverClose(code, code === CLOSE.TRY_LATER ? 'full' : 'rate-limited');
    assert.equal(s.tr.state, 'waiting');
    s.clock.advance(T.LATER_MS - 1);
    assert.equal(s.WS.all.length, n, `${code}: not at once`);
    s.clock.advance(T.BACKOFF_MS.at(-1));
    assert.equal(s.WS.all.length, n + 1);
  }
  // a welcome resets the backoff
  s.WS.last.handshake();
  assert.equal(s.tr.state, 'live');
  // no welcome within OPEN_MS: a new socket
  s.WS.last.serverClose(1001, 'idle');
  s.clock.advance(T.BACKOFF_MS[0]);
  const n = s.WS.all.length;
  s.clock.advance(T.OPEN_MS);
  s.clock.advance(T.BACKOFF_MS[1]);
  assert.equal(s.WS.all.length, n + 1);
});

test('tier and trust messages become events; welcome.tier follows a tier message', () => {
  const s = setup({ storage: fakeStorage({ [TOKEN_KEY]: 'tok' }) });
  const seen = [];
  for (const type of ['tier', 'trust', 'welcome']) s.tr.addEventListener(type, (e) => seen.push([type, e.detail]));
  s.tr.start();
  s.WS.last.handshake({ check: 47 });
  s.WS.last.recv({ t: 'trust', pending: true, check: 47, sec: 120 });
  s.WS.last.recv({ t: 'tier', tier: 'trusted' });
  assert.equal(s.tr.tier, 'trusted');
  assert.deepEqual(seen.map((x) => x[0]), ['welcome', 'trust', 'tier']);
  assert.equal(seen[0][1].check, 47);
  assert.equal(s.tr.send({ t: 'trust', want: false }), true);
  assert.deepEqual(s.WS.last.sentOf('trust'), [{ t: 'trust', want: false }]);
  assert.equal(s.msgs.length, 0);
});

test('pairing errors read as the basic page words them; no network = status 0', async () => {
  const s = setup({ pair: () => new Error('offline') });
  assert.deepEqual(await s.tr.pair('123456'), { ok: false, message: pairMessage(null, 0) });
  const t = setup({ pair: () => ({ status: 429, json: { error: 'too-many-tries' },
    headers: { 'Retry-After': '42' } }) });
  assert.equal((await t.tr.pair('123456')).message, 'Too many tries. Wait 42 seconds.');
  await flush();
});

test('views review B1: back in the foreground, a live socket is pinged and kept; a silent one is replaced; a dead one '
  + 'reconnects at once', async () => {
  const s = setup({ storage: fakeStorage({ [TOKEN_KEY]: 'tok1' }) });
  s.tr.start();
  const ws = s.WS.last;
  ws.open();
  ws.recv({ seq: 1, ready: true });
  ws.recv({ t: 'welcome', v: 2, device: 'd1', tier: 'trusted', seq: 1, check: null });
  assert.equal(s.tr.state, 'live');
  assert.equal(s.tr.check(), 'checking');
  assert.equal(ws.sentOf('ping').length, 1, 'a ping, not a drop');
  s.clock.advance(100);
  ws.recv({ t: 'pong' });
  s.clock.advance(T.CHECK_MS);
  assert.equal(s.WS.all.length, 1, 'answered: the same socket');
  assert.equal(s.tr.state, 'live');
  // silent: replaced
  assert.equal(s.tr.check(), 'checking');
  s.clock.advance(T.CHECK_MS + 1);
  assert.equal(s.WS.all.length, 2, 'nothing heard: a new socket');
  assert.equal(s.tr.state, 'connecting');
  // not live: at once
  assert.equal(s.tr.check(), 'reconnect');
  assert.equal(s.WS.all.length, 3);
  await flush();
});
