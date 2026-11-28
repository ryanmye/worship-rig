// remote-mac-skeptic B1 (REMOTE-FULL §4.11, R12), from the reviewer's PoC screenlock-v1.mjs: with bus v2 on, the
// Mac's screen lock refuses a code-paired token's commands on the v1 paths too (/api/cmd, the v1 WebSocket), as
// Perform Lock does; PANIC still goes. With v2 off the v1 paths are exactly D34. Real native server
// (rig-remote-dev): RIG_REMOTE_DEV=<path>, else the first one built under native/core/build*/; skipped without one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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
const PAGE = path.join(root, 'app/remote/index.html');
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
const STATE = { v: 1, current: { id: 'a', name: 'A', key: 'D' }, modes: [], master: 1, masterDb: 0, droneOn: false,
  droneKey: 'D', audio: 'running', latencyMs: 5, midi: { connected: false, name: null }, lowResource: false,
  recording: false, windowVisible: true, memoryMB: null, locked: false };

async function startDev(v2) {
  const args = ['--any-port', ...(v2 ? ['--v2'] : []), '--page', PAGE];
  const child = spawn(DEV, args, { stdio: ['pipe', 'pipe', 'inherit'] });
  const send = (l) => child.stdin.write(`${l}\n`);
  const s = { child, send, port: null, info: null, cmds: [] };
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    if (line.startsWith('ready ')) s.port = Number(line.slice(6));
    else if (line.startsWith('info ')) s.info = JSON.parse(line.slice(5));
    else if (line.startsWith('cmd ')) s.cmds.push(JSON.parse(line.slice(4)));
  });
  await until(() => s.port, 5000, 'the server');
  send(`state ${JSON.stringify(STATE)}`);
  s.info = null;
  send('info');
  await until(() => s.info, 3000, 'info');
  const res = await fetch(`http://127.0.0.1:${s.port}/api/pair`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: s.info.code }) });
  s.token = (await res.json()).token;
  s.cmd = async (cmd, id) => {
    const r = await fetch(`http://127.0.0.1:${s.port}/api/cmd`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Rig-Token': s.token }, body: JSON.stringify({ id, cmd }) });
    return [r.status, await r.json()];
  };
  return s;
}

test('B1: v2 on, screen locked: v1 /api/cmd and a basic-page WebSocket are refused but PANIC; v2 off: D34',
  { skip, timeout: 30000 }, async () => {
    const s = await startDev(true);
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${s.port}/ws`);
      const msgs = [];
      ws.addEventListener('message', (e) => msgs.push(JSON.parse(e.data)));
      await new Promise((r) => ws.addEventListener('open', r));
      ws.send(JSON.stringify({ auth: s.token }));
      await until(() => msgs.find((m) => m.ready === true), 3000, 'the v1 view');
      s.send('screenlock 1');
      await until(() => msgs.find((m) => m.ready === true && m.locked === true), 3000, 'the view saying locked');
      assert.deepEqual(await s.cmd('nextSong', 'k1'), [200, { id: 'k1', ok: false, error: 'locked' }]);
      ws.send(JSON.stringify({ cmd: 'droneOn', id: 'k2' }));
      assert.deepEqual(await until(() => msgs.find((m) => m.id === 'k2'), 3000, 'k2'),
        { id: 'k2', ok: false, error: 'locked' });
      assert.deepEqual(await s.cmd('panic', 'k3'), [200, { id: 'k3', ok: true }]);
      await until(() => s.cmds.length, 3000, 'the PANIC on the page hook');
      await sleep(100);
      assert.deepEqual(s.cmds.map((c) => c.type), ['panic'], 'nothing but PANIC reached the page');
      s.send('screenlock 0');
      await until(() => msgs.find((m) => m.ready === true && m.locked === false && m.seq > 1), 3000, 'unlocked view');
      assert.deepEqual(await s.cmd('nextSong', 'k4'), [200, { id: 'k4', ok: true }]);
      ws.close();
    } finally {
      s.send('stop');
      s.child.kill();
    }
    const off = await startDev(false);
    try {
      off.send('screenlock 1');
      await sleep(100);
      assert.deepEqual(await off.cmd('nextSong', 'k5'), [200, { id: 'k5', ok: true }], 'v2 off: exactly D34');
    } finally {
      off.send('stop');
      off.child.kill();
    }
  });
