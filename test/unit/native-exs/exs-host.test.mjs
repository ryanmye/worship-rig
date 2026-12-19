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
import path from 'node:path';
import { buildLibrary } from '../exs/fake-library.mjs';
import { createImporterCore, sha1Hex } from '../../../tools/exs/core.mjs';
import { createGarageBandImporter, pageWorker, keyMaker } from '../../../app/js/native-exs/gb-importer.js';
import { nativeNodeAdapter } from './fake-native.mjs';
import { startExsServer, openImporterPage } from './page-harness.mjs';

let chromium = null;
let why = 'Playwright Chromium not installed';
try {
  ({ chromium } = await import('playwright'));
} catch {
  /* skipped */
}
let L;
let S;
let browser = null;

before(async () => {
  L = buildLibrary();
  S = await startExsServer();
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
  S?.close();
  L?.cleanup();
});

const openPage = (o) => openImporterPage(browser, S.base, { lib: L.lib, T: L.T, ...o });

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
    assert.deepEqual(S.served.filter(([, st]) => st >= 400), []);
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
