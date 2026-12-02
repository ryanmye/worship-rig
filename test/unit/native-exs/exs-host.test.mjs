// Lane N6b: the native importer page (app/exs-host.html + app/js/native-exs) in Chromium, over a FAKE Swift bridge:
// webkit.messageHandlers.rigExs answered in Node by fake-native.mjs (the primitives over node:fs with the scope
// rules of scope-mirror.mjs, the converter rendering convert-ref.mjs's maths to WAV bytes). The server serves what
// RigSchemeHandler serves: the page, its js/native-exs modules and only the whitelisted /exs/*.mjs. Checks: the page
// starts (config → ready), a scan gives the same list as the port in Node, an import installs both instruments
// (m4a names, manifests) with 1.x's snapshots, Stop reaches the running conversions (convertCancel), the only
// refusals are the S7 lookups (realpath of stored Apple paths), nothing is written outside the home and the cache,
// zero console errors and no HTTP >= 400. Skipped without Playwright's Chromium (PLAYWRIGHT_BROWSERS_PATH).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLibrary } from '../exs/fake-library.mjs';
import { createImporterCore, sha1Hex } from '../../../tools/exs/core.mjs';
import { createGarageBandImporter, pageWorker, keyMaker } from '../../../app/js/native-exs/gb-importer.js';
import { fakeSwiftBridge, nativeNodeAdapter } from './fake-native.mjs';
import { libraryRootsFor } from './scope-mirror.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const EXS = new Set(['core', 'posix-path', 'parser', 'layout', 'mapping', 'buffer-shim', 'sha1']
  .map((n) => `${n}.mjs`));

let chromium = null;
let why = 'Playwright Chromium not installed';
try {
  ({ chromium } = await import('playwright'));
} catch {
  /* skipped */
}
let L;
let server;
let base;
let browser = null;
const served = [];

before(async () => {
  L = buildLibrary();
  server = http.createServer((req, res) => {
    const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let file = null;
    if (u === '/exs-host.html') file = path.join(ROOT, 'app/exs-host.html');
    else if (/^\/js\/native-exs\/[a-z-]+\.js$/.test(u)) file = path.join(ROOT, 'app', u);
    else if (u.startsWith('/exs/') && EXS.has(u.slice(5))) file = path.join(ROOT, 'tools/exs', u.slice(5));
    served.push([u, file && fs.existsSync(file) ? 200 : 404]);
    if (!file || !fs.existsSync(file)) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, { 'content-type': u.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript' });
    return res.end(fs.readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  if (chromium) {
    try {
      browser = await chromium.launch({ headless: true });
    } catch (e) {
      why = `Chromium did not start: ${e.message.split('\n')[0]}`;
    }
  }
});

after(async () => {
  await browser?.close();
  server?.close();
  L?.cleanup();
});

/**
 * The importer page with its fake Swift. @param {{ms?: number, home: string}} o
 * @returns {Promise<{page, bridge, snaps: object[], errors: string[], request: Function, settle: Function}>}
 */
async function openPage(o) {
  const scope = { readRoots: libraryRootsFor(L.lib, '/nonexistent'), home: o.home,
    cache: path.join(L.T, 'caches', 'idx.json'), repoRoot: path.join(L.T, 'Resources') };
  fs.mkdirSync(path.dirname(scope.cache), { recursive: true });
  fs.mkdirSync(path.join(scope.repoRoot, 'app'), { recursive: true });
  const snaps = [];
  let readyFn;
  const ready = new Promise((r) => {
    readyFn = r;
  });
  const config = { env: { home: '/nonexistent', pid: 4242, cpus: 4, repoRoot: scope.repoRoot }, roots: scope.readRoots,
    out: scope.home, allowedOut: [scope.home], cache: scope.cache, jobs: 2 };
  const bridge = fakeSwiftBridge(scope, { config, ms: o.ms || 0, onReady: () => readyFn(true),
    onProgress: (s) => snaps.push(s) });
  const page = await browser.newPage();
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.exposeFunction('__fakeSwift', async (json) => JSON.stringify(await bridge.handle(JSON.parse(json))));
  await page.addInitScript(() => {
    window.webkit = { messageHandlers: { rigExs: {
      postMessage: (b) => window.__fakeSwift(JSON.stringify(b)).then((s) => JSON.parse(s)),
    } } };
  });
  await page.goto(`${base}/exs-host.html`);
  await Promise.race([ready, new Promise((_, no) => setTimeout(() => no(new Error('no ready within 10 s')), 10000))]);
  const request = async (m, a) => JSON.parse(await page.evaluate(([mm, aa]) => window.__rigExs.request(mm, aa),
    [m, a || {}]));
  const settle = async (ms = 20000) => {
    const t0 = Date.now();
    for (;;) {
      const s = await request('garageBandStatus');
      if (s.state !== 'importing' && !s.busy) return s;
      if (Date.now() - t0 > ms) throw new Error(`still ${s.state} after ${ms} ms`);
      await new Promise((r) => setTimeout(r, 30));
    }
  };
  return { page, bridge, snaps, errors, request, settle };
}

test('the importer page over a fake Swift: scan = the port in Node; import; scope; no errors', { timeout: 90000 },
  async (t) => {
    if (!browser) return t.skip(why);
    const home = path.join(L.T, 'home', 'Samples');
    const P = await openPage({ home, ms: 2 });
    const scan = await P.request('garageBandScan');
    assert.equal(scan.ok, true, JSON.stringify(scan));
    // the same answer as the port over node:fs in Node (gb-importer.test.mjs ties that one to importer-host.js)
    const node = createGarageBandImporter({
      spawn: () => pageWorker(createImporterCore(nativeNodeAdapter({ env: { home: '/nonexistent' } }))),
      keyOf: keyMaker(sha1Hex), roots: [L.lib], out: () => home, allowedOut: () => [home],
      cache: path.join(L.T, 'caches', 'idx-node.json'), jobs: 2,
    });
    const ref = await node.scan();
    assert.deepEqual(scan, ref);
    assert.deepEqual(scan.instruments.map((i) => [i.name, i.found, i.needed]), [['Test Grand Piano', 27, 27],
      ['Test Strings Ensemble', 7, 7]]);
    assert.equal(scan.encoder.native, true);
    assert.ok(!JSON.stringify(scan.instruments).includes(L.lib), 'no library path in the list (1.x: roots only)');

    // main.js's check, then 1.x's refusals
    assert.deepEqual(await P.request('garageBandImport', { keys: 'x' }), { error: 'bad-request' });
    assert.deepEqual(await P.request('garageBandImport', { keys: ['nope'] }), { error: 'unknown-instrument' });
    const started = await P.request('garageBandImport', { keys: scan.instruments.map((i) => i.key) });
    assert.deepEqual(started, { ok: true, total: 2 });
    const s = await P.settle();
    assert.equal(s.state, 'done', JSON.stringify(s));
    assert.deepEqual([s.imported, s.failed, s.format], [2, 0, 'm4a']);
    assert.deepEqual(s.items.map((i) => [i.name, i.state, i.done, i.files]), [['Test Grand Piano', 'done', 27, 27],
      ['Test Strings Ensemble', 'done', 7, 7]]);
    assert.equal(P.snaps[0].state, 'importing');
    assert.equal(P.snaps.at(-1).state, 'done');
    assert.ok(P.snaps.length < 40, `${P.snaps.length} snapshots`);
    const m = JSON.parse(fs.readFileSync(path.join(home, 'test-grand-piano', 'manifest.json'), 'utf8'));
    assert.equal(m.instruments[0].ext, 'm4a');
    assert.equal(m.instruments[0].license, 'personal-use');
    assert.deepEqual(fs.readdirSync(home).sort(), ['test-grand-piano', 'test-strings-ensemble'], 'no work folder');
    const again = await P.request('garageBandScan');
    assert.ok(again.instruments.every((i) => i.installed));

    // scope: the only refusals are S7's lookups (the fixtures' stored Apple sample paths, outside the roots)
    const ops = new Set(P.bridge.P.violations.map((v) => v.op));
    assert.deepEqual([...ops].filter((op) => op !== 'realpath'), [], JSON.stringify(P.bridge.P.violations.slice(0, 3)));
    for (const w of P.bridge.writes) {
      assert.ok(w.startsWith(`${home}/`) || w === home || w.startsWith(path.join(L.T, 'caches')), w);
    }
    // a page that asks for more is refused by Swift's own rules (here, their mirror)
    const hostile = await P.page.evaluate(() => Promise.all([
      window.webkit.messageHandlers.rigExs.postMessage({ m: 'read', p: '/etc/passwd' }),
      window.webkit.messageHandlers.rigExs.postMessage({ m: 'write', p: '/tmp/x', text: 'x' }),
      window.webkit.messageHandlers.rigExs.postMessage({ m: 'list', p: '/' }),
    ]));
    assert.deepEqual(hostile.map((r) => r.e), ['ESCOPE', 'ESCOPE', 'ESCOPE']);
    assert.deepEqual(P.errors, []);
    assert.deepEqual(served.filter(([, st]) => st >= 400), []);
    await P.page.close();
  });

test('Stop in the page reaches Swift\'s running conversions (convertCancel); nothing is installed', { timeout: 60000 },
  async (t) => {
    if (!browser) return t.skip(why);
    const home = path.join(L.T, 'stop', 'Samples');
    const P = await openPage({ home, ms: 150 });
    const scan = await P.request('garageBandScan');
    await P.request('garageBandImport', { keys: scan.instruments.map((i) => i.key) });
    const t0 = Date.now();
    while (!(P.snaps.some((x) => x.items[0] && x.items[0].done >= 1) && P.bridge.jobs.size > 0)) {
      if (Date.now() - t0 > 15000) throw new Error('no progress');
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(P.bridge.jobs.size > 0, 'a conversion is running in "Swift"');
    assert.deepEqual(await P.request('garageBandCancel'), { ok: true });
    const s = await P.settle();
    assert.equal(s.state, 'cancelled', JSON.stringify(s));
    assert.equal(s.imported, 0);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(P.bridge.jobs.size, 0, 'every running conversion was told to stop');
    assert.deepEqual(fs.readdirSync(home), [], 'no pack, no work folder');
    assert.ok(Date.now() - t0 < 10000);
    assert.deepEqual(P.errors, []);
    await P.page.close();
  });
