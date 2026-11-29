// N6a: the importer core loads and runs in a browser page (Chromium here; WKWebView in the native app), with only
// the files the native page will whitelist: tools/exs/{core,posix-path,parser,layout,mapping,buffer-shim,sha1}.mjs. The
// page has no Node (no Buffer, no process: buffer-shim.mjs supplies the Buffer slice parser.mjs uses). A scan and an
// import over the in-memory adapter give the same result in the page as in Node, every request is a 200 and the
// console stays clean. Skipped when Playwright's Chromium is not installed (PLAYWRIGHT_BROWSERS_PATH).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLibrary } from './fake-library.mjs';
import { runScenario } from './core-browser-scenario.mjs';
import * as core from '../../../tools/exs/core.mjs';
import * as parser from '../../../tools/exs/parser.mjs';
import { memoryAdapter } from './memory-adapter.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
/** What the native page's scheme handler serves for the importer (NATIVE-GAPS N6 step 2), plus two test files. */
// EXSID: + sha1 (mapping.mjs's slugify hashes names that lose letters)
const PAGE_MODULES = ['core', 'posix-path', 'parser', 'layout', 'mapping', 'buffer-shim', 'sha1']
  .map((n) => `/tools/exs/${n}.mjs`);
const TEST_MODULES = ['/test/unit/exs/memory-adapter.mjs', '/test/unit/exs/core-browser-scenario.mjs'];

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
  const allow = new Set([...PAGE_MODULES, ...TEST_MODULES]);
  server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x').pathname;
    served.push(u);
    if (u === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end('<!doctype html><meta charset="utf-8"><title>exs core</title><link rel="icon" href="data:,">');
    }
    if (!allow.has(u)) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, { 'content-type': 'text/javascript' });
    res.end(fs.readFileSync(path.join(repo, u)));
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

function libraryData() {
  const files = [];
  const go = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        files.push({ path: p, type: 'dir' });
        go(p);
      } else files.push({ path: p, type: 'file', b64: fs.readFileSync(p).toString('base64') });
    }
  };
  go(L.lib);
  return { files, lib: L.lib, out: L.out, cache: L.cache, repoRoot: repo, home: os.homedir() };
}

test('the core runs in a browser page: same scan, import and manifest as in Node; only whitelisted modules', { timeout: 120000 }, async (t) => {
  if (!browser) return t.skip(why);
  const input = libraryData();
  const inNode = await runScenario({ core, memoryAdapter, parser }, input);
  const page = await browser.newPage();
  const problems = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('response', (r) => r.status() >= 400 && problems.push(`${r.status()} ${r.url()}`));
  await page.goto(base);
  const inPage = await page.evaluate(async (input) => {
    const globals = { Buffer: typeof Buffer, process: typeof process, require: typeof require };
    const shim = await import('/tools/exs/buffer-shim.mjs');
    const before = shim.installBufferShim();
    const mods = {
      core: await import('/tools/exs/core.mjs'),
      parser: await import('/tools/exs/parser.mjs'),
      memoryAdapter: (await import('/test/unit/exs/memory-adapter.mjs')).memoryAdapter,
    };
    const { runScenario } = await import('/test/unit/exs/core-browser-scenario.mjs');
    return { globals, installed: before, r: await runScenario(mods, input) };
  }, input);
  await page.close();
  assert.deepEqual(inPage.globals, { Buffer: 'undefined', process: 'undefined', require: 'undefined' }, 'a page without Node');
  assert.equal(inPage.installed, true);
  assert.deepEqual(problems, []);
  assert.deepEqual(inPage.r, inNode, 'same parse, scan, import, progress and files in the page as in Node');
  assert.equal(inNode.result.ok, true);
  assert.deepEqual(inNode.result.results.map((x) => [x.id, x.ok, x.notes]), [['test-grand-piano', true, 27], ['test-strings-ensemble', true, 7]]);
  assert.equal(Object.keys(inNode.parsed).length, 2);
  assert.match(inNode.badOut.error, /inside the app folder/);
  assert.equal(inNode.sha, core.sha1Hex('worship-rig ✓'));
  const { slugify } = await import('../../../tools/exs/mapping.mjs');
  const NAMES = ['ピアノ', '钢琴', 'Рояль', 'Großer Flügel', 'Piano 钢琴', '🎹', 'Bösendorfer', 'Flügel'];
  assert.deepEqual(inNode.ids.map((c) => c.ids[0]), [...NAMES, ...NAMES].map((n) => slugify(n)));
  assert.equal(inNode.ids[0].ids[0], 'instrument-64c02412');
  assert.deepEqual(inNode.ids.slice(6, 8).map((c) => c.ids[0]), ['bosendorfer', 'flugel']);
  const mods = served.filter((u) => u !== '/').sort();
  assert.deepEqual([...new Set(mods)].sort(), [...PAGE_MODULES, ...TEST_MODULES].sort(), 'the page needed exactly the whitelist');
});

test('sha1Hex = node:crypto sha1 (work-file names, so a 1.x half-done import resumes)', async () => {
  const { createHash } = await import('node:crypto');
  const cases = ['', 'a', 'abc', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'é ✓ 漢', 'y'.repeat(1000)];
  for (const s of cases) assert.equal(core.sha1Hex(s), createHash('sha1').update(s).digest('hex'), JSON.stringify(s.slice(0, 20)));
});
