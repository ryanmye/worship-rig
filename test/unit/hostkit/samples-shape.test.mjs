// n2-skeptic: the core's `get instruments` entry for each `user:` sampler (CacheService::userCatalogueJson, lane N2)
// against the ORACLE: the web engine's registry (app/js/engine/instruments.js + sampler.js normalizeManifest) loading
// the same packs through server.js's scan, with the fields native/contract/tools/build-engine-api.mjs writes for a
// factory sampler. Packs with clamped release / gainTrim / widthDefault, a category group, an explicit group,
// decodeOpts, a files map, MIDI-number notes, and '#', '%', '?' in the root and pack folder names. Generated WAVs.
// Opt-in like samples-devhost.test.mjs: RIG_DEVHOST=1 (or a rig-devhost path) after building native/devhost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startDevhost, devhostBinary } from '../engine-bridge/devhost-proc.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const enabled = !!process.env.RIG_DEVHOST && !!devhostBinary();
const skip = enabled ? false : 'opt-in: set RIG_DEVHOST=1 (or a rig-devhost path) after building native/devhost';

test('get instruments: each user: entry and the order are the web registry\'s', { skip, timeout: 120000 }, async () => {
  const require = createRequire(import.meta.url);
  const server = require(path.join(repo, 'server.js'));
  const devhost = devhostBinary();
  const savedFetch = globalThis.fetch;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'n2 shape é-')));
  const root = path.join(dir, 'Samples #1 50% ?x');
  const put = (f, d) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, d); };
  function wav() {
    const n = 4800; const b = Buffer.alloc(44 + n * 2);
    b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8, 'latin1');
    b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(48000, 24);
    b.writeUInt32LE(96000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36, 'latin1');
    b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(9000 * Math.sin(i / 7)), 44 + i * 2);
    return b;
  }
  const packs = {
    'Plain': [{ id: 'plain', ext: 'wav', layers: [{ dir: 'a', notes: ['C4'] }] }],
    'Rich #2 %41': [{ id: 'rich', name: 'Rich Ü', category: 'bass', release: 0.7, gainTrim: 2.5, widthDefault: 0.6,
      maxMonoLossDb: 4, maxSec: 12, ext: 'wav', layers: [{ vel: [0, 63], dir: 'p q', notes: ['C2', 48, 'F#3'] },
        { vel: [64, 127], dir: 'f', notes: ['C2'] }] }],
    'Clamp': [{ id: 'clamp', name: 'Clamp', group: 'Pads Mine', release: 9, gainTrim: 99, widthDefault: 3,
      ext: 'wav', layers: [{ dir: 'z', notes: ['A0', 'C8'] }] }],
    'Files': [{ id: 'files', ext: 'wav', layers: [{ files: { C4: 'x/c.wav', 62: 'x/d.wav' } }] }],
    'Width1': [{ id: 'w1', widthDefault: 1, release: 0.123456789, ext: 'wav', layers: [{ dir: 'w', notes: [60] }] }],
  };
  for (const [slug, list] of Object.entries(packs)) {
    put(path.join(root, slug, 'manifest.json'), JSON.stringify({ instruments: list }));
    for (const inst of list) {
      for (const L of inst.layers) {
        if (L.files) for (const rel of Object.values(L.files)) put(path.join(root, slug, rel), wav());
        else for (const n of L.notes) put(path.join(root, slug, L.dir, `${n}.wav`), wav());
      }
    }
  }

  // web side
  const scan = await server.scanUserSamples([root], 'tok');
  const userBody = { app: 'worship-rig', kind: 'user-samples', instruments: scan.instruments };
  const APP = path.join(repo, 'app');
  globalThis.fetch = async (u) => {
    const url = new URL(String(u));
    if (url.pathname.endsWith('/api/health')) {
      const text = JSON.stringify({ ok: true, userSamples: true });
      return { ok: true, status: 200, json: async () => JSON.parse(text), text: async () => text };
    }
    if (url.pathname === '/api/user-samples/manifest.json') {
      const text = JSON.stringify(userBody);
      return { ok: true, status: 200, json: async () => JSON.parse(text), text: async () => text };
    }
    const p = path.join(APP, url.pathname.replace(/^\/+/, ''));
    const ok = fs.existsSync(p);
    const text = ok ? fs.readFileSync(p, 'utf8') : '';
    return { ok, status: ok ? 200 : 404, json: async () => JSON.parse(text), text: async () => text };
  };
  const { InstrumentRegistry } = await import(pathToFileURL(path.join(APP, 'js/engine/instruments.js')));
  const r = new InstrumentRegistry({ manifestUrls: ['http://app/samples/manifest.json',
    'http://app/api/user-samples/manifest.json'], bufferCache: {}, gainTrimsUrl: 'http://app/js/engine/gain-trims.json',
  warn: () => {} });
  await r.init();
  const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v);
  const web = [];
  const webOrder = [];
  for (const e of r._all()) {
    webOrder.push(`${e.ref.type}:${e.ref.id}`);
    if (!String(e.ref.id).startsWith('user:')) continue;
    const x = { ref: e.ref, name: e.name, group: e.group, hidden: !!e.hidden, params: e.params };
    if (e.widthDefault !== undefined) x.widthDefault = e.widthDefault;
    const d = r.samplers.get(e.ref.id);
    let lo = Infinity; let hi = -Infinity; let n = 0;
    for (const L of d.layers) for (const s of L.samples) { lo = Math.min(lo, s.midi); hi = Math.max(hi, s.midi); n++; }
    Object.assign(x, { range: [lo, hi], samples: n, layers: d.layers.length, decodeOpts: d.decodeOpts ?? null,
      gainTrimDb: d.gainTrim ?? d.gainTrimDb ?? null });
    web.push(sortKeys(x));
  }

  // native side
  const host = await startDevhost({ bin: devhost, extra: ['--user-samples', root] });
  const ws = new WebSocket(host.wsUrl);
  const list = await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('no reply')), 15000);
    ws.onopen = () => { ws.send(JSON.stringify({ v: 1, op: 'hello', id: 1, protocol: 1, app: 'probe', caps: [] }));
      ws.send(JSON.stringify({ v: 1, op: 'get', what: 'instruments', id: 7 })); };
    ws.onmessage = (m) => {
      const msgs = [JSON.parse(m.data)].flat(5);
      for (const x of msgs) if (x && (x.id === 7 || x.re === 7)) { clearTimeout(t); resolve(x.result ?? x); }
    };
  });
  ws.close();
  await host.stop();
  const nat = (Array.isArray(list) ? list : []).filter((e) => String(e.ref?.id).startsWith('user:')).map(sortKeys);
  const natOrder = (Array.isArray(list) ? list : []).map((e) => `${e.ref.type}:${e.ref.id}`);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(web.length, 5, 'the web registry loaded the 5 packs');
  assert.deepEqual(nat, web, 'each user: entry as the web registry gives it (build-engine-api.mjs fields)');
  assert.equal(natOrder.join(' '), webOrder.join(' '), 'the same order: user: samplers after the factory samplers');
  globalThis.fetch = savedFetch;
});
