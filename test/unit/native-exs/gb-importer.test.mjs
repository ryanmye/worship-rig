// Lane N6b: app/js/native-exs/gb-importer.js, the native importer page's port of importer-host.js + import-worker.mjs,
// in Node over the importer core with the Node adapter made asynchronous and native-only (fake-native.mjs: the
// converter renders convert-ref.mjs's maths to WAV). importer-host.test.mjs's scenarios against the port, and the
// port side by side with importer-host.js (forked worker, fake ffmpeg) on one synthetic library: the same keys, ids,
// counts, refusals and final snapshots, apart from the encoder (native m4a vs ffmpeg mp3) and the size estimates.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { buildLibrary } from '../exs/fake-library.mjs';
import { createImporterCore, sha1Hex } from '../../../tools/exs/core.mjs';
import { createGarageBandImporter, pageWorker, keyMaker, LIMITS } from '../../../app/js/native-exs/gb-importer.js';
import { nativeNodeAdapter } from './fake-native.mjs';

const require = createRequire(import.meta.url);
const host = require('../../../importer-host.js');

let L;
before(() => {
  L = buildLibrary();
});
after(() => L.cleanup());

function makePort({ ms = 0, out = L.out, onProgress, spawn } = {}) {
  const core = createImporterCore(nativeNodeAdapter({ ms }));
  const snaps = [];
  const logs = [];
  const workers = [];
  const imp = createGarageBandImporter({
    spawn: spawn || (() => {
      const w = pageWorker(core);
      workers.push(w);
      return w;
    }),
    keyOf: keyMaker(sha1Hex),
    roots: [L.lib], out: () => out, allowedOut: () => [L.out], cache: L.cache, jobs: 1,
    log: (...a) => logs.push(a.join(' ')),
    onProgress: (s) => {
      snaps.push(s);
      if (onProgress) onProgress(s, imp);
    },
  });
  return { imp, snaps, logs, workers };
}

function makeHost({ out = L.out } = {}) {
  const env = { ...process.env, FFMPEG: L.ffmpeg, AFCONVERT: L.noBin, FAKE_FFMPEG_MS: '0' };
  const snaps = [];
  const imp = host.createGarageBandImporter({
    spawn: () => host.forkWorker(undefined, { env }),
    roots: [L.lib], out: () => out, allowedOut: () => [L.out], cache: L.cache, jobs: 1,
    onProgress: (s) => snaps.push(s),
  });
  return { imp, snaps };
}

const settle = (imp, ms = 20000) => new Promise((resolve, reject) => {
  const t0 = Date.now();
  const tick = setInterval(() => {
    const s = imp.status();
    if (s.state !== 'importing' && !s.busy) {
      clearInterval(tick);
      resolve(s);
    } else if (Date.now() - t0 > ms) {
      clearInterval(tick);
      reject(new Error(`still ${s.state} after ${ms} ms`));
    }
  }, 25);
});

test('LIMITS and keys are importer-host.js\'s', () => {
  assert.deepEqual({ ...LIMITS }, { ...host.LIMITS });
  const p = path.join(L.lib, 'Sampler Instruments', 'Test Grand Piano.exs');
  assert.equal(keyMaker(sha1Hex)(p), host.keyOf(p));
});

test('scan: the same instrument list as importer-host.js (keys, ids, counts), native m4a encoder, no paths',
  async () => {
  const port = makePort().imp;
  const a = await port.scan();
  const b = await makeHost().imp.scan();
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(b.ok, true, JSON.stringify(b));
  const strip = (r) => r.instruments.map(({ estBytes, ...x }) => x);
  assert.deepEqual(strip(a), strip(b));
  assert.deepEqual([a.parseErrors, a.truncated, a.limits, a.out], [b.parseErrors, b.truncated, b.limits, b.out]);
  assert.deepEqual(a.encoder, { encoder: 'native', format: 'm4a', ffmpeg: false, afconvert: false, native: true,
    error: null });
  assert.ok(!JSON.stringify(a.instruments).includes(L.lib), 'no library path in the instrument list');
  assert.equal(port.status().state, 'idle');
  });

test('start: the same refusals as importer-host.js', async () => {
  const M = buildLibrary({ missingStrings: true });
  try {
    const mk = (impl) => impl({ roots: [M.lib], out: () => M.out, cache: M.cache });
    const port = mk((o) => createGarageBandImporter({ ...o, keyOf: keyMaker(sha1Hex),
      spawn: () => pageWorker(createImporterCore(nativeNodeAdapter())) }));
    const env = { ...process.env, FFMPEG: M.ffmpeg, AFCONVERT: M.noBin };
    const ref = mk((o) => host.createGarageBandImporter({ ...o, spawn: () => host.forkWorker(undefined, { env }) }));
    for (const imp of [port, ref]) {
      assert.equal(imp.start(['x']).error, 'unknown-instrument', 'nothing scanned yet');
      const r = await imp.scan();
      const strings = r.instruments.find((i) => i.id === 'test-strings-ensemble');
      assert.equal(strings.found, 0);
      const answers = [imp.start([]), imp.start('abc'), imp.start([strings.key]), imp.start(['../../etc/passwd']),
        imp.start(Array.from({ length: LIMITS.maxPerImport + 1 }, (_, i) => `k${i}`))].map((x) => x.error);
      assert.deepEqual(answers, ['nothing-selected', 'nothing-selected', 'no-samples', 'unknown-instrument',
        'too-many']);
      assert.equal(imp.status().state, 'idle');
    }
  } finally {
    M.cleanup();
  }
});

test('import: progress snapshots, done, m4a files and manifests; one operation at a time; same final shape',
  async () => {
  const out = path.join(L.out, 'port');
  fs.mkdirSync(out, { recursive: true });
  const { imp, snaps } = makePort({ ms: 3, out });
  const r = await imp.scan();
  assert.deepEqual(imp.start(r.instruments.map((i) => i.key)), { ok: true, total: 2 });
  assert.equal(imp.start(r.instruments.map((i) => i.key)).error, 'busy');
  assert.equal((await imp.scan()).error, 'busy');
  const s = await settle(imp);
  assert.equal(s.state, 'done', JSON.stringify(s));
  assert.deepEqual([s.imported, s.failed, s.total, s.format], [2, 0, 2, 'm4a']);
  assert.deepEqual(s.items.map((i) => [i.name, i.state, i.done, i.files, i.notes]), [
    ['Test Grand Piano', 'done', 27, 27, 27], ['Test Strings Ensemble', 'done', 7, 7, 7]]);
  assert.equal(snaps[0].state, 'importing');
  assert.ok(snaps.some((x) => x.items[0].state === 'converting' && x.items[0].done > 0 && x.items[0].done < 27));
  assert.equal(snaps.at(-1).state, 'done');
  assert.ok(snaps.length < 40, `${snaps.length} snapshots`);
  const m = JSON.parse(fs.readFileSync(path.join(out, 'test-grand-piano', 'manifest.json'), 'utf8'));
  assert.equal(m.instruments[0].ext, 'm4a');
  const layer = m.instruments[0].layers[0];
  assert.ok(fs.existsSync(path.join(out, 'test-grand-piano', layer.dir, `${layer.notes[0]}.m4a`)));
  assert.deepEqual(fs.readdirSync(out).sort(), ['test-grand-piano', 'test-strings-ensemble'], 'no work folder left');

  // importer-host.js on the same selection: the same snapshot apart from times, format and the encoder's naming
  const hostOut = path.join(L.out, 'host');
  fs.mkdirSync(hostOut, { recursive: true });
  const h = makeHost({ out: hostOut });
  const hr = await h.imp.scan();
  h.imp.start(hr.instruments.map((i) => i.key));
  const hs = await settle(h.imp);
  const norm = (x) => ({ ...x, startedAt: 0, finishedAt: 0, format: null });
  assert.deepEqual(norm(s), norm(hs));
  assert.deepEqual(snaps.map((x) => x.state).filter((v, i, a) => a[i - 1] !== v),
    h.snaps.map((x) => x.state).filter((v, i, a) => a[i - 1] !== v));
  const again = await imp.scan();
  assert.ok(again.instruments.every((i) => i.installed), 'a scan after the import says installed');
  });

test('cancel: Stop mid-import → cancelled, nothing installed, no work folder', async () => {
  const out = path.join(L.out, 'stop');
  fs.mkdirSync(out, { recursive: true });
  let asked = false;
  const { imp } = makePort({
    ms: 80, out,
    onProgress: (s, i) => {
      if (!asked && s.items[0] && s.items[0].done >= 2) {
        asked = true;
        assert.deepEqual(i.cancel(), { ok: true });
      }
    },
  });
  const r = await imp.scan();
  imp.start(r.instruments.map((i) => i.key));
  const t0 = Date.now();
  const s = await settle(imp);
  assert.equal(s.state, 'cancelled', JSON.stringify(s));
  assert.equal(s.imported, 0);
  assert.deepEqual(s.items.map((i) => i.state), ['cancelled', 'cancelled']);
  assert.ok(Date.now() - t0 < 4000, `${Date.now() - t0} ms`);
  await new Promise((res) => setTimeout(res, 300)); // the core removes the work folder after the abort
  assert.deepEqual(fs.readdirSync(out), []);
  assert.equal(imp.cancel().ok, false, 'nothing left to stop');
});

test('a worker that dies mid-import → failed / worker-exit; the next scan works', async () => {
  const out = path.join(L.out, 'crash');
  fs.mkdirSync(out, { recursive: true });
  let killed = false;
  const { imp, workers } = makePort({
    ms: 60, out,
    onProgress: (s) => {
      if (!killed && s.items[0] && s.items[0].done >= 1) {
        killed = true;
        workers.at(-1).kill(); // the page's WebContent process going away mid-run
      }
    },
  });
  const r = await imp.scan();
  imp.start([r.instruments[0].key]);
  const s = await settle(imp);
  assert.equal(s.state, 'failed');
  assert.equal(s.error, 'worker-exit');
  assert.equal((await imp.scan()).ok, true);
  imp.dispose();
});

test('the core refuses an output folder outside the My Samples roots', async () => {
  const { imp } = makePort({ out: path.join(L.T, 'outside-roots') });
  const r = await imp.scan();
  imp.start([r.instruments[0].key]);
  const s = await settle(imp);
  assert.equal(s.state, 'failed');
  assert.equal(s.error, 'bad-out');
  assert.ok(!fs.existsSync(path.join(L.T, 'outside-roots', 'test-grand-piano')));
});
