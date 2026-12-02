// Full remote (D49; REMOTE-FULL §4.6, §4.7): bus v2 end to end without a page: the real native server
// (rig-remote-dev --v2) between a device (Node's WebSocket, as a phone's browser would talk) and the Mac side
// (app/js/remote-host.js over a real store and the real controller, wired the way 40-bus.js will wire it).
// Needs rig-remote-dev: RIG_REMOTE_DEV=<path> (ctest `unit.hostkit-remote-v2-e2e` sets it), else the first one built
// under native/core/build*/; skipped when there is none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRemoteHost } from '../../../app/js/remote-host.js';
import { createController } from '../../../app/js/controller.js';
import { MidiInput } from '../../../app/js/midi.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc } from '../../phase1/shell/helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
function findDev() {
  if (process.env.RIG_REMOTE_DEV) return process.env.RIG_REMOTE_DEV;
  const core = path.join(root, 'native/core');
  for (const d of fs.readdirSync(core).filter((n) => n.startsWith('build')).sort()) {
    for (const sub of ['', 'release', 'dev-remote', 'debug', 'asan']) {
      const p = path.join(core, d, sub, 'rig-remote-dev');
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}
const DEV = findDev();
const skip = DEV ? false : 'rig-remote-dev not built, or set RIG_REMOTE_DEV';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000, what = 'condition') {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

const busState = (locked) => ({
  v: 1, current: { id: 'a', name: 'A', key: 'D' }, modes: [], master: 1, masterDb: 0, droneOn: false, droneKey: 'D',
  audio: 'running', latencyMs: 5, midi: { connected: false, name: null }, lowResource: false, recording: false,
  windowVisible: true, memoryMB: null, locked,
});

/** The Mac: rig-remote-dev's stdin / stdout around remote-host, a real store and the real controller. */
async function startMac() {
  const child = spawn(DEV, ['--any-port', '--v2'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const send = (line) => child.stdin.write(`${line}\n`);
  const store = makeStore();
  const midi = new MidiInput({ nav: null, warn: () => {} });
  midi.access = {};
  const ctl = createController({ store, engine: fakeEngine(), midi, recorder: null, doc: fakeDoc(), nav: null,
    win: new EventTarget(), rig: null, timers: fakeTimers(), now: () => 0 });
  await ctl.start();
  const host = createRemoteHost({
    store, controller: ctl,
    publish: (json) => send(`v2pub ${json}`),
    reply: (device, json) => send(`v2reply ${device} ${json}`),
    // round 2 N2-5 (required): the Mac reads rig_remote_v2_tier; here the server's stamp at hand-out decides
    tierOf: () => 'trusted',
  });
  let info = null;
  const errors = [];
  let resolveReady;
  const ready = new Promise((r) => (resolveReady = r));
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    if (line.startsWith('ready ')) resolveReady(Number(line.slice(6)));
    else if (line.startsWith('info ')) info = JSON.parse(line.slice(5));
    else if (line.startsWith('error ')) errors.push(line);
    else if (line.startsWith('v2 ')) {
      const { from, msg } = JSON.parse(line.slice(3));
      host.receive(from, msg);
    }
  });
  const port = await Promise.race([ready, sleep(5000).then(() => null)]);
  assert.ok(port, 'rig-remote-dev did not start');
  send(`state ${JSON.stringify(busState(false))}`);
  const mac = {
    port, store, ctl, host, send, errors,
    async info() {
      info = null;
      send('info');
      return until(() => info, 3000, 'info');
    },
    async stop() {
      host.dispose();
      ctl.dispose();
      send('stop');
      await new Promise((r) => child.once('exit', r));
    },
  };
  return mac;
}

/** A device: pair over HTTP, then the WebSocket, auth, hello. */
async function device(mac, name) {
  const { code } = await mac.info();
  const res = await fetch(`http://127.0.0.1:${mac.port}/api/pair`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
  });
  assert.equal(res.status, 200);
  const { token } = await res.json();
  const ws = new WebSocket(`ws://127.0.0.1:${mac.port}/ws`);
  const msgs = [];
  let closed = null;
  ws.addEventListener('message', (e) => msgs.push(JSON.parse(e.data)));
  ws.addEventListener('close', (e) => (closed = e.code));
  await new Promise((r, j) => {
    ws.addEventListener('open', r);
    ws.addEventListener('error', j);
  });
  ws.send(JSON.stringify({ auth: token }));
  await until(() => msgs.find((m) => m.ready !== undefined), 3000, 'v1 view');
  ws.send(JSON.stringify({ t: 'hello', v: 2, name }));
  const welcome = await until(() => msgs.find((m) => m.t === 'welcome'), 3000, 'welcome');
  const d = {
    ws, msgs, welcome, token,
    get closed() {
      return closed;
    },
    send: (m) => ws.send(JSON.stringify(m)),
    find: (pred, what) => until(() => msgs.find(pred), 3000, what),
    ack: (id) => until(() => msgs.find((m) => m.t === 'ack' && m.id === id), 3000, `ack ${id}`),
  };
  return d;
}

test('bus v2 end to end: snapshot, trust with Allow, a remote edit lands on the Mac and its patch comes before the ack',
  { skip, timeout: 60000 }, async () => {
    const mac = await startMac();
    try {
      const phone = await device(mac, "Ryan's iPhone");
      assert.equal(phone.welcome.tier, 'control');
      assert.equal(phone.welcome.device, 'd1');
      // the server asked the Mac for a base; remote-host answered with a snapshot of the real library
      const snap = await phone.find((m) => m.t === 'snap', 'snapshot');
      const id = mac.store.get().settings.currentSongId;
      assert.deepEqual(Object.keys(snap.lib.songs).sort(), Object.keys(mac.store.get().songs).sort());
      assert.ok(!('outputDeviceId' in snap.lib.settings), 'device-local settings stay on the Mac');
      // control: an edit is refused by the server before the Mac sees it
      phone.send({ t: 'op', id: 'e1', op: 'set', path: `songs.${id}.name`, value: 'From phone' });
      assert.equal((await phone.ack('e1')).error, 'not-trusted');
      // a page command works (D34)
      phone.send({ t: 'cmd', id: 'k1', cmd: 'nextSong' });
      assert.equal((await phone.ack('k1')).ok, true);
      // ask for full access; the check number is the same on the device and in Settings
      phone.send({ t: 'trust', want: true });
      const pend = await phone.find((m) => m.t === 'trust' && m.pending, 'pending');
      const info = await mac.info();
      assert.equal(info.pending.check, pend.check);
      assert.equal(info.pending.name, "Ryan's iPhone");
      mac.send(`allow ${info.pending.device} ${info.pending.check}`); // busv2-review S2: the card's number
      await phone.find((m) => m.t === 'tier' && m.tier === 'trusted', 'tier trusted');
      // a trusted edit: the Mac's store changes, the patch (tagged) arrives before the ack
      const cur = mac.store.get().settings.currentSongId;
      phone.send({ t: 'op', id: 'e2', op: 'set', path: `songs.${cur}.patch.slots.0.gain`, value: 0.37 });
      await phone.ack('e2');
      assert.equal(mac.store.get().songs[cur].patch.slots[0].gain, 0.37);
      const pi = phone.msgs.findIndex((m) => m.t === 'patch' && m.cause === 'e2');
      const ai = phone.msgs.findIndex((m) => m.t === 'ack' && m.id === 'e2');
      assert.ok(pi >= 0 && pi < ai, 'patch before ack');
      assert.equal(phone.msgs[pi].by, 'd1');
      assert.deepEqual(phone.msgs[pi].set, [[`songs.${cur}.patch.slots.0.gain`, 0.37]]);
      // a second device (control) sees the same patch stream once it has a base
      const laptop = await device(mac, 'Laptop');
      await laptop.find((m) => m.t === 'snap' || m.t === 'ctl', 'base');
      mac.store.set(`songs.${cur}.name`, 'Mac edit');
      await laptop.find((m) => m.t === 'patch' && m.set.some(([p, v]) => p === `songs.${cur}.name` && v === 'Mac edit'),
        'mac patch on laptop');
      await phone.find((m) => m.t === 'patch' && m.by === 'mac', 'mac patch on phone');
      // Lock: control may only PANIC, trusted works
      mac.store.set('settings.performLock', true);
      mac.send(`state ${JSON.stringify(busState(true))}`);
      await sleep(100);
      laptop.send({ t: 'cmd', id: 'l1', cmd: 'nextSong' });
      assert.equal((await laptop.ack('l1')).error, 'locked');
      laptop.send({ t: 'cmd', id: 'l2', cmd: 'panic' });
      assert.equal((await laptop.ack('l2')).ok, true);
      phone.send({ t: 'act', id: 'a1', fn: 'nextSong' });
      assert.equal((await phone.ack('a1')).ok, true);
      // helpers with remote-minted ids
      phone.send({ t: 'op', id: 'h1', op: 'addSong', args: [null, { name: 'Phone song' }],
        ids: ['song_phone000000001'] });
      assert.equal((await phone.ack('h1')).ret, 'song_phone000000001');
      assert.equal(mac.store.get().songs.song_phone000000001.name, 'Phone song');
      // drop to control, then Remove
      phone.send({ t: 'trust', want: false });
      await phone.find((m) => m.t === 'tier' && m.tier === 'control', 'tier control');
      phone.send({ t: 'op', id: 'e3', op: 'set', path: `songs.${cur}.name`, value: 'x' });
      assert.equal((await phone.ack('e3')).error, 'not-trusted');
      mac.send('remove d1');
      await phone.find((m) => m.t === 'bye' && m.reason === 'removed', 'bye');
      await until(() => phone.closed === 4001, 3000, 'close 4001');
      assert.deepEqual(mac.errors, []);
    } finally {
      await mac.stop();
    }
  });

test('NITS R2-N3: a 64 K-character CJK chart save reaches a device through the real server as patches in a row (it '
  + 'was one 590 KB patch, refused, and every device fell back to a snapshot)', { skip, timeout: 60000 }, async () => {
  const mac = await startMac();
  try {
    const phone = await device(mac, 'Helper');
    await phone.find((m) => m.t === 'snap', 'snapshot');
    phone.send({ t: 'trust', want: true });
    await phone.find((m) => m.t === 'trust' && m.pending, 'pending');
    const info = await mac.info();
    mac.send(`allow ${info.pending.device} ${info.pending.check}`);
    await phone.find((m) => m.t === 'tier' && m.tier === 'trusted', 'tier trusted');
    const id = mac.store.get().songOrder.find((x) => x !== mac.store.get().settings.currentSongId);
    const big = (salt) => (salt + '中'.repeat(65536)).slice(0, 65536);
    mac.store.setChart(id, { text: big('M') }); // the Mac's own version (the remote's save keeps it: pinned)
    await phone.find((m) => m.t === 'patch' && m.set.some(([p]) => p === `songs.${id}.chart`), 'the Mac\'s chart');
    const before = phone.msgs.length;
    const seq0 = Math.max(...phone.msgs.filter((m) => m.t === 'patch').map((m) => m.seq));
    phone.send({ t: 'op', id: 'big1', op: 'setChart', args: [id, { text: big('R') }] });
    assert.equal((await phone.ack('big1')).ok, true);
    const got = phone.msgs.slice(before).filter((m) => m.t === 'patch');
    assert.ok(got.length >= 2, `split into ${got.length} patches`);
    got.forEach((m, i) => assert.equal(m.seq, seq0 + 1 + i, 'no gap'));
    assert.ok(got.some((m) => m.set.some(([p, v]) => p === `songs.${id}.chart` && v.text === big('R'))));
    assert.ok(got.some((m) => m.set.some(([p]) => p.startsWith(`songs.${id}.chartHistory`))));
    assert.ok(!phone.msgs.slice(before).some((m) => m.t === 'snap'), 'no snapshot needed');
    assert.deepEqual(mac.errors, []);
  } finally {
    await mac.stop();
  }
});
