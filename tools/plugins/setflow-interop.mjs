#!/usr/bin/env node
// Lane PL8: the SetFlow plugin against a real SetFlow host (interop, not a unit test: it needs a SetFlow checkout).
//
//   node tools/plugins/setflow-interop.mjs --setflow <checkout of andteklin/setflow, npm-installed> [--port 5291]
//                                          [--changes 40]
//
// It starts SetFlow's server from the checkout (its own data folder in a temp dir, so the user's library is never
// touched), loads two songs and a setlist through SetFlow's REST API (charts written here, of our own), starts the
// setlist as the MD, and runs the plugin (plugins/setflow) under the SDK's fake host. The fake host's net.ws.* and
// net.http go to SetFlow for real (Node's WebSocket and fetch); its rig.* methods are the test suite's fake Rig. Then:
// song by title, key, cue, sections → snapshots (timed: the MD's POST /api/session/commands → the plugin's
// scenes.go reaching the fake Rig), vamp swell, end fade, the setlist's next song, SetFlow killed and restarted
// (keep playing, reconnect), the clicker path (approved through SetFlow's own API) and full conductor; and (SetFlow
// 1.1) the sidebar tab, against a fake of Rig's panel.
// Nothing of SetFlow is copied: it is run as a separate process and spoken to over the network only.
// Prints one JSON line with the results; exit 0 when every check passed.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FakeHost } from '../../test/unit/plugins/lib/setflow/fake-host.mjs';
import { fakeRig } from '../../test/unit/plugins/lib/setflow/fake-rig.mjs';
import { fakePanel } from '../../test/unit/plugins/lib/setflow/fake-panel.mjs';
import { MANIFEST, defaults, until, sleep } from '../../test/unit/plugins/lib/setflow/world.mjs';
import { createPlugin } from '../../plugins/setflow/rig-plugin.js';
import { run } from '../../plugins/setflow/lib/plugin.js';

const arg = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const checkout = arg('--setflow');
const port = Number(arg('--port', '5291'));
const CHANGES = Number(arg('--changes', '40'));
if (!checkout || !fs.existsSync(path.join(checkout, 'packages/server/src/main.ts'))) {
  console.error('usage: setflow-interop.mjs --setflow <setflow checkout> [--port N] [--changes N]');
  process.exit(2);
}
const base = `http://127.0.0.1:${port}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'pl8-setflow-'));
const checks = [];
const check = (name, ok, detail = '') => {
  checks.push({ name, ok: !!ok, detail });
  console.error(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
};

// ---- SetFlow, as a child process
let child = null;
async function startSetFlow() {
  child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    cwd: path.join(checkout, 'packages/server'),
    env: { ...process.env, SETFLOW_PORT: String(port), SETFLOW_DATA: data, SETFLOW_WEB: path.join(data, 'no-web') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  await until(() => /SetFlow host is running/.test(out) || child.exitCode !== null, 20000, 'SetFlow to start');
  if (child.exitCode !== null) throw new Error(`SetFlow exited: ${out}`);
}
async function stopSetFlow() {
  if (!child) return;
  const c = child;
  child = null;
  c.kill('SIGTERM');
  await until(() => c.exitCode !== null || c.signalCode !== null, 5000, 'SetFlow to stop');
}
async function api(method, p, body) {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${JSON.stringify(j)}`);
  return j;
}
const MD = 'pl8-md-control';
async function md(type, extra = {}) {
  const s = await api('GET', '/api/session');
  const envelope = { commandId: `md-${Date.now()}-${Math.random()}`, sessionId: s.state.sessionId,
    expectedRevision: s.state.revision, source: 'web', controllerId: s.controllerId, command: { type, ...extra } };
  const at = Date.now();
  const ack = await api('POST', '/api/session/commands', envelope);
  if (!ack.accepted) throw new Error(`${type}: ${ack.message}`);
  return at;
}

// ---- the broker, for real: the fake host's net.* methods over Node's WebSocket and fetch
function broker(hostRef) {
  const socks = new Map();
  let n = 0;
  const lan = (url) => {
    const u = new URL(url);
    // the plugin's `host` setting is 127.0.0.1 here: Rig's broker would refuse loopback (PL7), the self-test's
    // loopbackAsLan stands in for that; this harness only checks the port and path the manifest grants
    if (Number(u.port) !== MANIFEST.permissions.net[0].port) throw Object.assign(new Error('port'), { code: 'scope' });
    return u.toString().replace(`:${MANIFEST.permissions.net[0].port}`, `:${port}`);
  };
  return {
    'net.ws.open': ({ url }) => new Promise((resolve, reject) => {
      const ws = new WebSocket(lan(url));
      const sock = `s${++n}`;
      ws.onopen = () => {
        socks.set(sock, ws);
        resolve({ sock });
      };
      ws.onerror = () => reject(Object.assign(new Error('connect failed'), { code: 'failed' }));
      ws.onmessage = (e) => hostRef.host.send({ t: 'event', name: 'net.ws.message',
        data: { sock, text: String(e.data) } });
      ws.onclose = (e) => {
        if (socks.delete(sock)) {
          hostRef.host.send({ t: 'event', name: 'net.ws.closed', data: { sock, code: e.code, reason: e.reason } });
        }
      };
    }),
    'net.ws.send': ({ sock, text }) => {
      const ws = socks.get(sock);
      if (!ws) throw Object.assign(new Error('not open'), { code: 'scope' });
      ws.send(text);
      return null;
    },
    'net.ws.close': ({ sock }) => {
      const ws = socks.get(sock);
      socks.delete(sock);
      if (ws) ws.close();
      return null;
    },
    'net.http': async ({ url, method = 'GET', headers, body }) => {
      const r = await fetch(lan(url), { method, headers, body });
      const text = await r.text();
      if (text.length > 65536) throw Object.assign(new Error('body over 64 KiB'), { code: 'too-large' });
      return { status: r.status, headers: {}, body: text };
    },
  };
}

// charts of our own (not SetFlow's samples): sections as ChordPro comments, which SetFlow reads as section markers
const chart = (title, key, extra = '') => `{title: ${title}}\n{key: ${key}}\n{tempo: 72}\n\n`
  + '{comment: Verse 1}\n[C]Line one of the [G]verse\n\n{comment: Chorus}\n[F]Line of the [C]chorus\n\n'
  + `{comment: Verse 2}\n[C]Another [G]verse\n\n{comment: Bridge}\n[Am]A [F]bridge\n${extra}`;

const pct = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};

async function main() {
  await startSetFlow();
  const head = (await api('GET', '/api/host')).urls;
  const one = await api('POST', '/api/songs', { text: chart('Interop Way', 'E') });
  const two = await api('POST', '/api/songs', { text: chart('Interop Goodness', 'A') });
  const set = await api('POST', '/api/setlists', { name: 'PL8 interop', items: [
    { songId: one.song.id, arrangementId: one.arrangements[0].id, performanceKey: 'F' },
    { songId: two.song.id, arrangementId: two.arrangements[0].id, performanceKey: 'Bb' }] });
  await api('POST', '/api/service/start', { setlistId: set.id, controllerId: MD });

  const rig = fakeRig({ songs: [{ id: 'r-one', name: 'Interop Way', pc: 4, scenes: 3 },
    { id: 'r-two', name: 'Interop Goodness', pc: 9, scenes: 3 }, { id: 'r-x', name: 'Something Else', pc: 2 }],
  current: 'r-x', granted: MANIFEST.permissions.actions });
  const hostRef = {};
  const settings = { ...defaults(), host: '127.0.0.1', vamp: 'swell', endFade: 5 };
  // SetFlow 1.1's sidebar tab: a fake of Rig's panel (PANEL.md), which checks every panel call
  const panel = fakePanel();
  const host = new FakeHost({ methods: { ...rig.methods, ...broker(hostRef), ...panel.methods }, bucket: true,
    checkCall: panel.checkCall,
    autoWelcome: { rig: '2.2.0', grants: { ...MANIFEST.permissions }, settings, limits: {} } });
  hostRef.host = host;
  rig.attach(host);
  const plugin = createPlugin({ id: MANIFEST.id, version: MANIFEST.version, api: MANIFEST.api, channel: host.channel });
  panel.attach(host, plugin);
  panel.shown(true);
  const parts = await run(plugin, { backoff: [500, 1000] });
  const scene = () => rig.st.scene;

  // follow: song by title, key F (+1 from E), cue the second
  await until(() => rig.st.current === 'r-one' && rig.heardKey('r-one') === 'F' && rig.st.cued === 'r-two', 5000,
    'song, key and cue').then(() => check('song by title, key E→F, next song cued', true),
    (e) => check('song by title, key E→F, next song cued', false, e.message));
  // the SetFlow tab (1.1) shows it: the song and SetFlow's key next to Rig's
  await until(() => panel.get('song')?.text === 'Interop Way' && /^Key: F in SetFlow · Rig plays F$/.test(
    panel.get('key')?.text || ''), 3000, 'the tab').then(() => check('the SetFlow tab shows the song and key', true),
    (e) => check('the SetFlow tab shows the song and key', false, `${e.message}: ${JSON.stringify(panel.items)}`));
  await until(() => parts.follower.sf.sections.size === 4, 5000, 'sections').then(
    () => check('sections read from /api/session/content', true,
      [...parts.follower.sf.sections.values()].map((s) => `${s.label}:${s.type}`).join(', ')),
    (e) => check('sections read', false, e.message));

  // sections → snapshots, timed: Verse 1 (1), Chorus (2), Verse 2 (1), Bridge (3), then PREVIOUS back and forth
  const lat = [];
  const want = { verse: 0, chorus: 1, bridge: 2 };
  const order = ['verse', 'chorus', 'verse', 'bridge'];
  let pos = -1;
  let fwd = true;
  for (let i = 0; i < CHANGES; i++) {
    // up and down the song: Verse 1, Chorus, Verse 2, Bridge, back (each step changes the snapshot)
    if (pos === order.length - 1) fwd = false;
    if (pos === 0) fwd = true;
    const before = rig.names('scenes.go').length;
    const t = await md(fwd ? 'NEXT' : 'PREVIOUS');
    pos += fwd ? 1 : -1;
    const target = want[order[pos]];
    try {
      await until(() => scene() === target && rig.names('scenes.go').length > before, 2000, order[pos]);
      lat.push(t0ms(rig, before) - t);
    } catch (e) {
      check(`section ${i}`, false, e.message);
    }
    // 250 ms apart: well under the plugin's own pacing of rig.act (10 a second, api.md §12), so the times are the
    // path's, not the bucket's (a real section lasts seconds)
    await sleep(250);
  }
  check(`${lat.length} section changes reached the fake Rig`, lat.length >= CHANGES * 0.6,
    `MD POST → scenes.go: p50 ${pct(lat, 50)} ms, p95 ${pct(lat, 95)} ms, max ${Math.max(...lat)} ms`);

  // vamp swell, end fade
  await md('VAMP');
  await until(() => rig.st.swell === true, 2000, 'swell').then(() => check('vamp → swell on', true),
    (e) => check('vamp → swell on', false, e.message));
  await md('END');
  await until(() => rig.names('fadeOutAll').length === 1 && rig.st.swell === false, 2000, 'fade').then(
    () => check('end → fadeOutAll(5) and the swell let go, no PANIC', rig.names('panic').length === 0,
      JSON.stringify(rig.names('fadeOutAll')[0].args)),
    (e) => check('end → fade', false, `${e.message} ${JSON.stringify(rig.acts.slice(-4))}`));

  // the setlist's next song: NEXT after the end loads it
  await md('NEXT');
  await until(() => rig.st.current === 'r-two' && rig.heardKey('r-two') === 'Bb', 4000, 'second song').then(
    () => check('setlist next song: selected, A→Bb', true), (e) => check('setlist next song', false, e.message));

  // SetFlow goes away: nothing reaches Rig; it comes back: the plugin reconnects and follows on
  const acts = rig.acts.length;
  await stopSetFlow();
  await until(() => /still playing/.test((host.sent.filter((m) => m.t === 'status').pop() || {}).text || ''), 3000,
    'retrying status').then(() => check('SetFlow killed: status says still playing', true),
    (e) => check('SetFlow killed: status', false, e.message));
  await sleep(1500);
  check('nothing sent to Rig while SetFlow was down', rig.acts.length === acts, `${rig.acts.length - acts} acts`);
  await startSetFlow(); // the same data folder: SetFlow offers to recover the service
  await api('POST', '/api/recovery/resume', { controllerId: MD });
  await until(() => parts.link.state === 'open', 15000, 'reconnect').then(() => check('reconnected', true),
    (e) => check('reconnected', false, e.message));
  await md('NEXT');
  await until(() => scene() === 0, 3000, 'verse after the restart').then(
    () => check('follows after the restart (a new session id: the song re-matched)', true),
    (e) => check('follows after the restart', false, e.message));

  // clicker: the plugin asks, the MD approves through SetFlow's own API, then a press goes as an input
  const press = (name) => host.call('action.invoke', { name });
  host.send({ t: 'event', name: 'settings.changed', data: { ...plugin.settings, control: 'clicker' } });
  const clientId = await until(() => (parts.conductor.asked), 3000, 'clicker request').then(
    async () => {
      await sleep(1300);
      return (await api('GET', '/api/inputs')).pending.map((d) => d.clientId)[0];
    });
  check('clicker: SetFlow lists the plugin as a pending input', !!clientId, clientId);
  await api('POST', '/api/inputs/approve', { controllerId: MD, clientId });
  await until(() => parts.conductor.inputs.approved.has(clientId), 3000, 'approved');
  const r1 = await press('next');
  const after = await api('GET', '/api/session');
  check('clicker NEXT accepted by SetFlow', r1.ok, JSON.stringify(r1));
  check('the MD is still the conductor', after.controllerId === MD, after.controllerId);
  const r2 = await press('end');
  check('clicker END refused by the plugin (needs full conductor)', !r2.ok, r2.error && r2.error.message);

  // full conductor
  host.send({ t: 'event', name: 'settings.changed', data: { ...plugin.settings, control: 'conductor' } });
  await sleep(50);
  const r3 = await press('jump.bridge');
  const s3 = await api('GET', '/api/session');
  check('conductor: took control and jumped to the bridge', r3.ok && s3.controllerId === clientId,
    `${JSON.stringify(r3)} controller ${s3.controllerId}`);
  await until(() => scene() === 2, 3000, 'bridge snapshot').then(() => check('Rig follows its own jump', true),
    (e) => check('Rig follows its own jump', false, e.message));
  const r4 = await press('repeat');
  check('conductor REPEAT accepted', r4.ok, JSON.stringify(r4));

  check('every plugin message valid, never over Rig\'s bucket', host.invalid.length === 0 && !host.overRate.length,
    JSON.stringify(host.invalid.slice(0, 2)));
  const summary = { setflowUrls: head, latencyMs: { n: lat.length, p50: pct(lat, 50), p95: pct(lat, 95),
    max: Math.max(...lat), all: lat }, acts: rig.acts.length, checks };
  console.log(JSON.stringify(summary));
  parts.link.stop();
  return checks.every((c) => c.ok) ? 0 : 1;
}

/** When the scenes.go after index `before` reached the fake Rig (its own clock, ms since the epoch). */
function t0ms(rig, before) {
  const a = rig.names('scenes.go')[before];
  return a ? a.wall : NaN;
}

main().then(async (code) => {
  await stopSetFlow();
  fs.rmSync(data, { recursive: true, force: true });
  process.exit(code);
}, async (e) => {
  console.error(e);
  await stopSetFlow().catch(() => {});
  fs.rmSync(data, { recursive: true, force: true });
  process.exit(1);
});
