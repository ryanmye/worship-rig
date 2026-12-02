// Lane NITS (remote-lane nits, native/docs/reviews/nits-triage.md): R2-N3, a chart save's patch over the native
// server's 512 KB publish limit. remote-host now splits it into ordinary set / del patches in a row; a page (today's
// code, which is also every older page: the pieces are plain writes) applies them and ends with the Mac's state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore, memoryStorage } from '../../../app/js/store.js';
import {
  createRemoteHost, mirrorState, PATCH_MAX_BYTES, splitPatch, utf8Bytes,
} from '../../../app/js/remote-host.js';
import { createRemoteStore } from '../../../app/remote/full/remote-store.js';
import { fakeClock, fakeStorage } from './full-fakes.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const CJK = '中';
const big = (salt, n = 65536) => (salt + CJK.repeat(n)).slice(0, n);

function rig() {
  const store = createStore({ storage: memoryStorage(), requestIdle: null, warn: () => {}, autoFlush: false,
    debounceMs: 0 });
  const clock = { t: 1_000_000 };
  const frames = [];
  const controller = new EventTarget();
  controller.songState = (id) => ({ id, state: 'idle' });
  const host = createRemoteHost({ store, controller, now: () => clock.t, publish: (j) => frames.push(j),
    reply: () => {}, tierOf: () => 'trusted', timers: { setTimeout: () => 0, clearTimeout: () => {} } });
  const songId = store.get().songOrder.find((x) => x !== store.get().settings.currentSongId);
  return { store, host, frames, clock, songId };
}
/** The page as it is (and as it was before this lane: it only knows set / del patches). */
function page(mac, seq) {
  const ck = fakeClock();
  const p = createRemoteStore({ request: () => new Promise(() => {}), tier: () => 'trusted', onRefuse: () => {},
    showing: () => false, confirmLive: () => Promise.resolve(true), macLocked: () => null,
    localStorage: fakeStorage(), timers: ck.timers, now: ck.now });
  p.setTier('trusted');
  assert.equal(p.applySnap({ t: 'snap', seq, lib: JSON.parse(JSON.stringify(mirrorState(mac.get()))) }), true);
  return p;
}
const patchFrames = (frames) => frames.filter((j) => j.startsWith('{"t":"patch"'));

test('NITS R2-N3: PATCH_MAX_BYTES is the native server\'s publishMax (remote_v2.h)', () => {
  const h = fs.readFileSync(path.join(ROOT, 'native/core/src/hostkit/remote_v2.h'), 'utf8');
  const m = /std::size_t publishMax = (\d+) \* (\d+);/.exec(h);
  assert.ok(m, 'publishMax found');
  assert.equal(Number(m[1]) * Number(m[2]), PATCH_MAX_BYTES);
});

test('NITS R2-N3: utf8Bytes counts what Buffer.byteLength does', () => {
  for (const s of ['', 'abc', 'é', CJK.repeat(5), '\u{1F3B5}x', '\ud800', 'a\udc00b', JSON.stringify('\u0001"\\')]) {
    assert.equal(utf8Bytes(s), Buffer.byteLength(s, 'utf8'), JSON.stringify(s));
  }
});

test('NITS R2-N3: a 64 K-character CJK chart save goes out as patches under 512 KB, in seq order, and the page ends '
  + 'with the Mac\'s song', async () => {
  const { store, host, frames, clock, songId: id } = rig();
  store.setChart(id, { text: big('M') }); // the Mac's own version (pinned)
  host.flush();
  const p = page(store, host.seq);
  frames.length = 0;
  const from = { device: 'd9', tier: 'trusted', name: 'Helper', session: 1 };
  clock.t += 60000;
  const a = await host.receive(from, { t: 'op', id: 'c1', op: 'setChart', args: [id, { text: big('R') }] });
  assert.equal(a.ok, true);
  const ps = patchFrames(frames);
  const sizes = ps.map((j) => Buffer.byteLength(j, 'utf8'));
  const total = sizes.reduce((x, y) => x + y, 0);
  assert.ok(total > PATCH_MAX_BYTES, `one patch would be over the limit (${total} B)`);
  assert.ok(ps.length >= 2, `split (${ps.length} patches, ${sizes.join(' + ')} B)`);
  for (const n of sizes) assert.ok(n <= PATCH_MAX_BYTES, `each fits (${n} B)`);
  const msgs = ps.map((j) => JSON.parse(j));
  msgs.forEach((m, i) => {
    assert.equal(m.seq, msgs[0].seq + i, 'consecutive seqs');
    assert.equal(m.by, 'd9');
    assert.equal(m.cause, 'c1');
  });
  assert.equal(host.seq, msgs[msgs.length - 1].seq);
  for (const m of msgs) assert.equal(p.applyPatch(m), 'ok');
  assert.deepEqual(p.get().songs[id], mirrorState(store.get()).songs[id]);
});

test('NITS R2-N3: a history over the limit on its own goes as its first versions, then one version per write; every '
  + 'step between is a valid history', () => {
  const { store, host, frames, songId: id } = rig();
  host.flush();
  const p = page(store, host.seq);
  frames.length = 0;
  // three pinned versions (the one shown, the newest, the Mac's newest): ~590 KB of UTF-8 in one history
  const list = [
    { chart: { text: big('A') }, by: 'Phone', dev: 'd3', t: 10, id: 'a' },
    { chart: { text: big('B') }, by: null, t: 20, id: 'b' },
    { chart: { text: big('C') }, by: 'Phone', dev: 'd3', t: 30, id: 'c', from: 'b' },
  ];
  store.set(`songs.${id}.chartHistory`, { pos: 0, list });
  assert.equal(store.getSong(id).chartHistory.list.length, 3, 'the caps keep all three (pinned)');
  host.flush();
  const ps = patchFrames(frames);
  assert.ok(ps.length >= 2, `split (${ps.length})`);
  for (const j of ps) assert.ok(Buffer.byteLength(j, 'utf8') <= PATCH_MAX_BYTES);
  const paths = ps.flatMap((j) => JSON.parse(j).set.map((e) => e[0]));
  assert.ok(paths.some((x) => /\.chartHistory\.list\.\d+$/.test(x)), `by version: ${paths.join(', ')}`);
  for (const j of ps) {
    assert.equal(p.applyPatch(JSON.parse(j)), 'ok');
    const h = p.get().songs[id].chartHistory;
    assert.ok(h && Array.isArray(h.list) && h.list[h.pos], 'list[pos] is there after every patch');
  }
  assert.deepEqual(p.get().songs[id], mirrorState(store.get()).songs[id]);
});

test('NITS R2-N3: splitPatch keeps small patches whole, packs in order, and gives up on a piece too big alone', () => {
  assert.deepEqual(splitPatch([['a', 1], ['b', 2]], ['c']), [{ set: [['a', 1], ['b', 2]], del: ['c'] }]);
  // 'c' (4 B) and 'a' (69 B) share the first patch; 'b' (69 B) would pass 100
  assert.deepEqual(splitPatch([['a', 'x'.repeat(60)], ['b', 'y'.repeat(60)]], ['c'], 100), [
    { set: [['a', 'x'.repeat(60)]], del: ['c'] }, { set: [['b', 'y'.repeat(60)]], del: [] }]);
  assert.equal(splitPatch([['a', 'x'.repeat(200)]], [], 100), null);
  assert.equal(splitPatch([['songs.s1.chartHistory', { pos: 0, list: [{ chart: 'x'.repeat(200) }] }]], [], 100), null);
});

test('NITS R2-N3: a whole song over the limit goes without its chart history, then the history', () => {
  const song = { name: 'S', chart: { text: big('S') }, chartHistory: { pos: 1, list: [
    { chart: { text: big('P') }, by: null, t: 1, id: 'p' }, { chart: { text: big('S') }, by: null, t: 2, id: 's' },
  ] } };
  const parts = splitPatch([['songs.s1', song]], []);
  assert.ok(parts && parts.length >= 2);
  assert.deepEqual(parts[0].set[0], ['songs.s1', { name: 'S', chart: song.chart }]);
  const rest = parts.flatMap((x) => x.set).slice(1);
  assert.equal(rest[0][0], 'songs.s1.chartHistory');
  for (const x of parts) assert.ok(utf8Bytes(JSON.stringify(x)) <= PATCH_MAX_BYTES);
});

test('NITS R2-N2: during a load the Mac\'s screen already shows the new song (settings.currentSongId) while the old '
  + 'one still plays: a chart write to the new song without `live` is asked about (need-confirm)', async () => {
  const store = createStore({ storage: memoryStorage(), requestIdle: null, warn: () => {}, autoFlush: false,
    debounceMs: 0 });
  const [oldId, newId, otherId] = store.get().songOrder;
  const controller = new EventTarget();
  controller.songState = (id) => ({ id, state: id === oldId ? 'playing' : 'ready' }); // appliedId: still the old one
  const host = createRemoteHost({ store, controller, now: () => 1_000_000, publish: () => {}, reply: () => {},
    tierOf: () => 'charts', timers: { setTimeout: () => 0, clearTimeout: () => {} } });
  store.set('settings.currentSongId', newId); // the load started: the chart view shows the new song
  const from = { device: 'd3', tier: 'charts', name: 'Guest', session: 3 };
  const c = (text) => ({ text, format: 'chordpro' });
  let a = await host.receive(from, { t: 'op', id: 'a1', op: 'setChart', args: [newId, c('[G]New')] });
  assert.equal(a.error, 'need-confirm', 'before: written unasked (only the playing song counted)');
  assert.deepEqual(a.ret, { needConfirm: true, songId: newId });
  assert.equal(store.getSong(newId).chart, undefined);
  a = await host.receive(from, { t: 'op', id: 'a2', op: 'setChart', args: [oldId, c('[G]Old')] });
  assert.equal(a.error, 'need-confirm', 'the playing one still asks');
  a = await host.receive(from, { t: 'op', id: 'a3', op: 'setChart', args: [otherId, c('[G]Other')] });
  assert.equal(a.ok, true, 'a song on no screen needs nothing');
  a = await host.receive(from, { t: 'op', id: 'a4', op: 'setChart', args: [newId, c('[G]New')], live: true });
  assert.equal(a.ok, true);
  assert.equal(store.getSong(newId).chart.text, '[G]New');
});
