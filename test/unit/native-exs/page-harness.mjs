// Lane N6b test harness: the native importer page (app/exs-host.html) in a browser over a FAKE Swift bridge
// (fake-native.mjs), served the way RigSchemeHandler serves it: the page, its js/native-exs modules and only the
// whitelisted /exs/*.mjs. Shared by exs-host.test.mjs (unit) and test/phase2/native-shell/native-shell.pw.mjs (the
// Settings flow over the polyfill, with Node standing in for RigImporter's relay).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeSwiftBridge } from './fake-native.mjs';
import { libraryRootsFor } from './scope-mirror.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
/** RigSchemeHandler.exsModules */
export const EXS = new Set(['core', 'posix-path', 'parser', 'layout', 'mapping', 'buffer-shim', 'sha1']
  .map((n) => `${n}.mjs`));

/**
 * @returns {Promise<{base: string, served: Array<[string, number]>, close: () => void}>}
 */
export async function startExsServer() {
  const served = [];
  const server = http.createServer((req, res) => {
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
  return { base: `http://127.0.0.1:${server.address().port}`, served, close: () => server.close() };
}

/**
 * The importer page with its fake Swift (RigImporter's config: roots = [lib], out = home, the cache under T).
 * @param {import('playwright').Browser} browser
 * @param {string} base  startExsServer().base
 * @param {{lib: string, T: string, home: string, ms?: number, onProgress?: (snap: object) => void}} o
 * @returns {Promise<{page, bridge, snaps: object[], errors: string[], request: Function, settle: Function}>}
 */
export async function openImporterPage(browser, base, o) {
  const scope = { readRoots: libraryRootsFor(o.lib, '/nonexistent'), home: o.home,
    cache: path.join(o.T, 'caches', 'idx.json'), repoRoot: path.join(o.T, 'Resources') };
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
    onProgress: (s) => {
      snaps.push(s);
      if (o.onProgress) o.onProgress(s);
    } });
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
